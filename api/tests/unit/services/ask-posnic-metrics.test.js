'use strict';
jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn() }));
const BaseModel = require('../../../src/models/base.model');
const budget = require('../../../src/services/ai-budget');
const metrics = require('../../../src/services/ask-posnic-metrics.service');

beforeEach(() => jest.clearAllMocks());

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
    const res = { statusCode, json: jest.fn() },
      next = jest.fn();
    metrics.observe(
      { user: { license: 'shop', id: 'private-user' }, body: { question: 'private-question' } },
      res,
      next
    );
    res.json(body);
    await new Promise((resolve) => setImmediate(resolve));
    expect(next).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls.at(-1)[1].$inc).toMatchObject({ requests: 1, [key]: 1 });
  }
  expect(JSON.stringify(updateOne.mock.calls)).not.toMatch(/private|question|answer"/);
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
  const updateOne=jest.fn().mockResolvedValue({});
  BaseModel.getDb.mockResolvedValue({collection:()=>({
    createIndex:jest.fn().mockResolvedValue('index'),updateOne,findOne:async()=>null,
  })});
  const context={licenseId:'shop',branchId:'branch'};
  const features=['assist_report_routing','assist_feature_discovery','assist_pdf_lines','assist_ocr_text'];
  for(const feature of features){
    await metrics.providerCall(feature,context,async()=>({text:'private'}));
    await budget.record({feature,model:'gpt-4o-mini',tokensIn:100,tokensOut:20,payer:'posnic'},context);
  }
  await metrics.providerCall('assist_report_routing',context,async()=>({text:''}));
  await new Promise(resolve=>setImmediate(resolve));
  const writes=updateOne.mock.calls.map(c=>c[1]);
  const counted=kind=>writes.filter(w=>w.$setOnInsert?.kind===kind);
  expect(counted('provider')).toHaveLength(5);
  expect(counted('provider').at(-1).$inc.failed).toBe(1);
  expect(counted('cost')).toHaveLength(4);
  for(const row of counted('cost')){
    expect(row.$inc).toMatchObject({calls:1,tokens_in:100,tokens_out:20});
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
  expect(updateOne.mock.calls.map(c => Object.keys(c[1].$inc).filter(k => k.startsWith('latency_ms.'))))
    .toEqual([['latency_ms.10'], ['latency_ms.25'], ['latency_ms.50'], ['latency_ms.overflow'], []]);
  const rows = [
    {kind:'request',requests:50,latency_ms:{25:50}},
    {kind:'request',requests:50,latency_ms:{100:45,500:3,overflow:2}},
    {kind:'request',requests:7},
    {kind:'request',requests:2,latency_ms:{10:3}},
    {kind:'provider',calls:1,latency_ms:{10:1}},
  ];
  expect(metrics.latencySummary(rows,'request')).toEqual({total:109,sampled:100,upperMs:[25,100,'overflow']});
  expect(metrics.latencySummary(rows,'provider')).toEqual({total:1,sampled:1,upperMs:[10,10,10]});
  expect(metrics.latencySummary([],'provider')).toEqual({total:0,sampled:0,upperMs:[null,null,null]});
});
