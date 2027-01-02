'use strict';
const { EventEmitter } = require('node:events');
jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn() }));
const BaseModel = require('../../../src/models/base.model');
const budget = require('../../../src/services/ai-budget');
const metrics = require('../../../src/services/ask-posnic-metrics.service');

beforeEach(() => jest.clearAllMocks());

test('cost attribution follows the final report across overlapping requests and late writes', async () => {
  const updateOne = jest.fn().mockResolvedValue({});
  BaseModel.getDb.mockResolvedValue({
    collection: () => ({ createIndex: jest.fn().mockResolvedValue('index'), updateOne }),
  });
  const writes = [];
  const pending = [];
  const cost = (licenseId, tokens) =>
    metrics.record(
      { licenseId },
      'cost',
      { calls: 1, tokens_in: tokens, tokens_out: 2, cost_microminor: tokens * 3 },
      { currency: 'INR', payer: 'posnic' }
    );
  for (const [index, intent] of [
    'recent_sales',
    'inventory_health',
    'private.intent',
    'closed',
  ].entries()) {
    const res = Object.assign(new EventEmitter(), { statusCode: 200, json: jest.fn() });
    metrics.observe({ tenantContext: { licenseId: 'shop' } }, res, () => {
      writes.push(cost('shop', index + 1));
      if (index === 0) writes.push(cost('another', 99));
      if (index === 1)
        writes.push(new Promise((done) => res.once('delayed', done)).then(() => cost('shop', 20)));
    });
    pending.push(() => {
      if (intent === 'closed') res.emit('close');
      else res.json({ type: 'success', data: { intent, answer: 'private' } });
      res.emit('finish');
      res.emit('delayed');
    });
  }
  pending.reverse().forEach((reply) => reply());
  await Promise.all(writes);
  const costs = updateOne.mock.calls
    .map(([, write]) => write)
    .filter((w) => w.$setOnInsert.kind === 'cost');
  expect(costs).toHaveLength(6);
  const groups = {
    1: 'Sales',
    2: 'Inventory',
    3: 'Unclassified',
    4: 'Unclassified',
    20: 'Inventory',
    99: 'OutsideChat',
  };
  for (const { $inc: inc, $setOnInsert: meta } of costs) {
    const key = 'by_domain.' + groups[inc.tokens_in] + '.';
    expect(meta.license).toBe(inc.tokens_in === 99 ? 'another' : 'shop');
    for (const field of ['calls', 'tokens_in', 'tokens_out', 'cost_microminor'])
      expect(inc[key + field]).toBe(inc[field]);
    expect(Object.keys(inc).filter((k) => k.startsWith('by_domain.'))).toHaveLength(4);
  }
  expect(JSON.stringify(updateOne.mock.calls)).not.toMatch(/private|recent_sales|inventory_health/);
});

test('response observer counts only the outcome and elapsed time, without retaining the body', async () => {
  const updateOne = jest.fn().mockResolvedValue({});
  BaseModel.getDb.mockResolvedValue({
    collection: () => ({ createIndex: jest.fn().mockResolvedValue('index'), updateOne }),
  });
  for (const [statusCode, body, key] of [
    [200, { type: 'success', data: { verified: false, answer: 'private' } }, 'unanswered'],
    [200, { type: 'success', data: { verified: true } }, 'answered'],
    [403, { type: 'error' }, 'rejected'],
    [500, { type: 'error' }, 'failed'],
  ]) {
    const res = Object.assign(new EventEmitter(), { statusCode, json: jest.fn() }),
      next = jest.fn();
    metrics.observe(
      { user: { license: 'shop', id: 'private-user' }, body: { question: 'private-question' } },
      res,
      next
    );
    res.json(body);
    res.emit('finish');
    await new Promise((resolve) => setImmediate(resolve));
    expect(next).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls.at(-1)[1].$inc).toMatchObject({ requests: 1, [key]: 1 });
  }
  expect(JSON.stringify(updateOne.mock.calls)).not.toMatch(/private|question|answer"/);
});

test('shutdown waits for outstanding counters without blocking the reply', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const updateOne = jest.fn().mockReturnValue(promise);
  BaseModel.getDb.mockResolvedValue({
    collection: () => ({ createIndex: jest.fn().mockResolvedValue('index'), updateOne }),
  });
  const json = jest.fn();
  const res = Object.assign(new EventEmitter(), { statusCode: 200, json });
  metrics.observe({ user: { license: 'shop' } }, res, () => {});
  res.json({ type: 'success', data: { intent: 'recent_sales' } });
  expect(json).toHaveBeenCalledTimes(1);
  res.emit('finish');
  let drained = false;
  const waiting = metrics.drainRequests().then(() => {
    drained = true;
  });
  await new Promise((done) => setImmediate(done));
  expect(updateOne).toHaveBeenCalledTimes(1);
  expect(drained).toBe(false);
  resolve({});
  await waiting;
  expect(drained).toBe(true);
});

test('only a finished response counts as delivered and each request settles once', async () => {
  const updateOne = jest.fn().mockResolvedValue({});
  BaseModel.getDb.mockResolvedValue({
    collection: () => ({ createIndex: jest.fn().mockResolvedValue('index'), updateOne }),
  });
  const body = { type: 'success', data: { intent: 'recent_sales', answer: 'private' } };
  for (const events of [
    ['close', 'json', 'finish'],
    ['json', 'close', 'finish'],
    ['close'],
    ['finish', 'close'],
    ['json', 'finish', 'close'],
  ]) {
    const res = Object.assign(new EventEmitter(), { statusCode: 200, json: jest.fn() });
    metrics.observe({ user: { license: 'shop' } }, res, () => {});
    for (const event of events) {
      if (event === 'json') res.json(body);
      else res.emit(event);
    }
    expect(res.listenerCount('finish') + res.listenerCount('close')).toBe(0);
  }
  await new Promise((resolve) => setImmediate(resolve));
  const updates = updateOne.mock.calls.map(([, write]) => write.$inc);
  expect(updates).toHaveLength(5);
  for (const inc of updates.slice(0, 4))
    expect(inc).toMatchObject({ requests: 1, failed: 1, 'by_domain.Unclassified.failed': 1 });
  expect(updates[4]).toMatchObject({ requests: 1, answered: 1, 'by_domain.Sales.answered': 1 });
  expect(JSON.stringify(updates)).not.toMatch(/private|recent_sales/);
});

test('provider failure keeps its original error and successful calls preserve their result', async () => {
  const updateOne = jest.fn().mockResolvedValue({});
  BaseModel.getDb.mockResolvedValue({
    collection: () => ({ createIndex: jest.fn().mockResolvedValue('index'), updateOne }),
  });
  const error = new Error('sensitive provider response');
  await expect(
    metrics.providerCall('ask_posnic_help', { licenseId: 'shop' }, async () => {
      throw error;
    })
  ).rejects.toBe(error);
  const answer = { text: 'private answer' };
  await expect(
    metrics.providerCall('ask_posnic_help', { licenseId: 'shop' }, async () => answer)
  ).resolves.toBe(answer);
  await new Promise((resolve) => setImmediate(resolve));
  expect(updateOne.mock.calls.map((call) => call[1].$inc)).toEqual([
    expect.objectContaining({ calls: 1, failed: 1 }),
    expect.objectContaining({ calls: 1, succeeded: 1 }),
  ]);
  expect(JSON.stringify(updateOne.mock.calls)).not.toMatch(/sensitive|private/);
  await metrics.providerCall('voice', {}, async () => answer);
  expect(updateOne).toHaveBeenCalledTimes(2);
});

test('telemetry failure cannot fail an answer and invalid inputs never enter counters', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  BaseModel.getDb.mockRejectedValue(new Error('db unavailable'));
  await expect(
    metrics.record({ licenseId: 'shop' }, 'request', { requests: 1 })
  ).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledWith('[ask-posnic] operational counters unavailable');
  warn.mockRestore();
  const db = { collection: jest.fn() };
  await metrics.write(db, {}, 'request', { requests: 1 });
  await metrics.write(db, { licenseId: 'shop' }, 'request', {
    requests: Infinity,
    prompt: 'private',
    failed: -1,
  });
  await metrics.write(db, { licenseId: 'shop' }, 'cost', { calls: 1 }, { currency: 'bad' });
  expect(db.collection).not.toHaveBeenCalled();
});

test('routing, feature discovery and file inference count provider outcomes and operational costs', async () => {
  const updateOne = jest.fn().mockResolvedValue({});
  BaseModel.getDb.mockResolvedValue({
    collection: () => ({
      createIndex: jest.fn().mockResolvedValue('index'),
      updateOne,
      findOne: async () => null,
    }),
  });
  const context = { licenseId: 'shop', branchId: 'branch' };
  const features = [
    'assist_report_routing',
    'assist_feature_discovery',
    'assist_pdf_lines',
    'assist_ocr_text',
  ];
  for (const feature of features) {
    await metrics.providerCall(feature, context, async () => ({ text: 'private' }));
    await budget.record(
      { feature, model: 'gpt-4o-mini', tokensIn: 100, tokensOut: 20, payer: 'posnic' },
      context
    );
  }
  await metrics.providerCall('assist_report_routing', context, async () => ({ text: '' }));
  await new Promise((resolve) => setImmediate(resolve));
  const writes = updateOne.mock.calls.map((c) => c[1]);
  const counted = (kind) => writes.filter((w) => w.$setOnInsert?.kind === kind);
  expect(counted('provider')).toHaveLength(5);
  expect(counted('provider').at(-1).$inc.failed).toBe(1);
  expect(counted('cost')).toHaveLength(4);
  for (const row of counted('cost')) {
    expect(row.$inc).toMatchObject({ calls: 1, tokens_in: 100, tokens_out: 20 });
    expect(row.$inc.cost_microminor).toBeGreaterThan(0);
    expect(row.$setOnInsert.payer).toBe('posnic');
  }
  expect(JSON.stringify(writes)).not.toContain('private');
});

test('latency bounds distinguish stages, legacy rows, empty periods and timeouts', async () => {
  const updateOne = jest.fn().mockResolvedValue({});
  const db = { collection: () => ({ createIndex: jest.fn(), updateOne }) };
  for (const duration_ms of [0, 25, 26, 120001]) {
    await metrics.write(db, { licenseId: 'shop' }, 'request', { requests: 1, duration_ms });
  }
  await metrics.write(db, { licenseId: 'shop' }, 'provider', { calls: 4, duration_ms: 250 });
  expect(
    updateOne.mock.calls.map((c) =>
      Object.keys(c[1].$inc).filter((k) => k.startsWith('latency_ms.'))
    )
  ).toEqual([['latency_ms.10'], ['latency_ms.25'], ['latency_ms.50'], ['latency_ms.overflow'], []]);
  const rows = [
    { kind: 'request', requests: 50, latency_ms: { 25: 50 } },
    { kind: 'request', requests: 50, latency_ms: { 100: 45, 500: 3, overflow: 2 } },
    { kind: 'request', requests: 7 },
    { kind: 'request', requests: 2, latency_ms: { 10: 3 } },
    { kind: 'provider', calls: 1, latency_ms: { 10: 1 } },
  ];
  expect(metrics.latencySummary(rows, 'request')).toEqual({
    total: 109,
    sampled: 100,
    upperMs: [25, 100, 'overflow'],
  });
  expect(metrics.latencySummary(rows, 'provider')).toEqual({
    total: 1,
    sampled: 1,
    upperMs: [10, 10, 10],
  });
  expect(metrics.latencySummary([], 'provider')).toEqual({
    total: 0,
    sampled: 0,
    upperMs: [null, null, null],
  });
});

test('domain latency keeps partial coverage visible and excludes unrelated observations', () => {
  const rows = [
    {
      kind: 'request',
      requests: 100,
      latency_ms: { 500: 100 },
      by_domain: { Sales: { requests: 90 }, Inventory: { requests: 10 } },
    },
    {
      kind: 'request',
      requests: 3,
      latency_ms: { 50: 2, 100: 1 },
      by_domain: {
        Sales: { requests: 2, latency_ms: { 50: 2 } },
        Inventory: { requests: 1, latency_ms: { 100: 1 } },
      },
    },
    {
      kind: 'provider',
      calls: 2,
      by_domain: { Sales: { calls: 2, latency_ms: { 25: 1, overflow: 1 } } },
    },
    { kind: 'provider', calls: 1, by_domain: { Sales: { calls: 1, latency_ms: { 10: 2 } } } },
    { kind: 'provider', calls: 9 },
  ];
  expect(metrics.latencySummary(rows, 'request', 'Sales')).toEqual({
    total: 92,
    sampled: 2,
    upperMs: [50, 50, 50],
  });
  expect(metrics.latencySummary(rows, 'request', 'Inventory')).toEqual({
    total: 11,
    sampled: 1,
    upperMs: [100, 100, 100],
  });
  expect(metrics.latencySummary(rows, 'provider', 'Sales')).toEqual({
    total: 3,
    sampled: 2,
    upperMs: [25, 'overflow', 'overflow'],
  });
  expect(metrics.latencySummary(rows, 'provider', 'Inventory')).toEqual({
    total: 0,
    sampled: 0,
    upperMs: [null, null, null],
  });
  expect(() => metrics.latencySummary(rows, 'request', 'Unregistered')).toThrow(/domain/);
});
