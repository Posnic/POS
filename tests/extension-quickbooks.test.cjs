'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare, receiptId } = require('../examples/extensions/quickbooks-practice.cjs');
const shop = 'demo-shop',
  company = 'demo-company';
const source = {
  shop,
  company,
  eventId: 'demo-sale',
  date: '2026-11-01',
  settled: true,
  amountMinor: 1999,
  currency: 'USD',
  taxMinor: 0,
  kind: 'sale',
  item: 'demo-item',
  itemId: '51',
  account: 'demo-account',
  accountId: '27',
};
const job = {
  jobId: 'demo-company:demo-sale',
  document: {
    kind: 'SalesReceipt',
    amountMinor: 1999,
    currency: 'USD',
    item: 'demo-item',
    account: 'demo-account',
  },
};
const refund = {
  jobId: 'demo-company:demo-refund',
  document: { ...job.document, kind: 'RefundReceipt', saleId: job.jobId, amountMinor: 1 },
};
const credit = {
  ...source,
  eventId: 'demo-refund',
  date: '2026-11-03',
  kind: 'refund',
  saleId: 'demo-sale',
  amountMinor: 1,
};
const request = prepare(shop, company, job, source);
const reversal = prepare(shop, company, refund, credit);

test('reviewed events produce stable QuickBooks practice requests in decimal USD', () => {
  assert.deepEqual(request, {
    company,
    entity: 'SalesReceipt',
    requestId: 'posnic-fe6b8f3d9b426964a11cea6b71fbf58d51bec7b4',
    body: {
      DocNumber: 'PN-fe6b8f3d9b426964a1',
      TxnDate: '2026-11-01',
      CurrencyRef: { value: 'USD' },
      DepositToAccountRef: { value: '27' },
      Line: [
        {
          DetailType: 'SalesItemLineDetail',
          Amount: 19.99,
          SalesItemLineDetail: {
            ItemRef: { value: '51' },
            Qty: 1,
            UnitPrice: 19.99,
            TaxCodeRef: { value: 'NON' },
          },
        },
      ],
    },
  });
  assert.equal(reversal.entity, 'RefundReceipt');
  assert.equal(reversal.body.Line[0].Amount, 0.01);
  assert.equal(reversal.body.Line[0].SalesItemLineDetail.UnitPrice, 0.01);
  assert.equal(reversal.body.TxnDate, '2026-11-03');
  assert.equal(reversal.body.DepositToAccountRef.value, '27');
  assert.equal(reversal.body.LinkedTxn, undefined);
  assert.notEqual(request.requestId, reversal.requestId);
  assert.deepEqual(prepare(shop, company, refund, credit), reversal);
  assert.notEqual(
    prepare('demo-other', company, job, { ...source, shop: 'demo-other' }).requestId,
    request.requestId
  );
});

test('unsettled, missing, changed and unsupported source evidence stops a practice export', () => {
  assert.throws(() => prepare(shop, company, job, null));
  for (const change of [
    { shop: 'demo-other' },
    { company: 'demo-elsewhere' },
    { eventId: 'demo-unknown' },
    { settled: false },
    { kind: 'refund' },
    { date: '2026-02-29' },
    { date: '11/01/2026' },
    { currency: 'EUR' },
    { amountMinor: 2000 },
    { taxMinor: 1 },
    { taxMinor: undefined },
    { itemId: '' },
    { accountId: null },
    { account: 'demo-different' },
    { item: 'demo-new' },
    { saleId: 'demo-extra' },
  ])
    assert.throws(() => prepare(shop, company, job, { ...source, ...change }));
  for (const saleId of [undefined, 'demo-wrong', 'demo-refund'])
    assert.throws(() => prepare(shop, company, refund, { ...credit, saleId }));
});

test('an independently constructed refund response must match the reviewed request and recorded ID', () => {
  const result = {
    company,
    response: {
      RefundReceipt: {
        Id: '741',
        DocNumber: 'PN-5ff73e77010cb0edcc',
        TxnDate: '2026-11-03',
        DepositToAccountRef: { name: 'Practice bank', value: '27' },
        CurrencyRef: { value: 'USD' },
        TotalAmt: 0.01,
        TxnTaxDetail: { TotalTax: 0 },
        Line: [
          {
            Id: '1',
            DetailType: 'SalesItemLineDetail',
            Amount: 0.01,
            SalesItemLineDetail: {
              ItemRef: { name: 'Practice item', value: '51' },
              Qty: 1,
              UnitPrice: 0.01,
              TaxCodeRef: { value: 'NON' },
            },
          },
          { DetailType: 'SubTotalLineDetail', Amount: 0.01 },
        ],
      },
    },
  };
  assert.equal(receiptId(reversal, result), '741');
  assert.equal(receiptId(reversal, result, '741'), '741');
  assert.throws(() => receiptId(reversal, result, '742'), /Receipt conflict/);
  assert.throws(() => receiptId(request, result), /Receipt conflict/);
  assert.throws(
    () => receiptId(reversal, { ...result, company: 'demo-other' }),
    /Receipt conflict/
  );
  for (const mutate of [
    (r) => delete r.Id,
    (r) => (r.TotalAmt = 0.02),
    (r) => (r.TxnTaxDetail.TotalTax = 0.01),
    (r) => (r.DocNumber = 'other'),
    (r) => (r.CurrencyRef.value = 'CAD'),
    (r) => (r.TxnDate = '2026-11-01'),
    (r) => (r.DepositToAccountRef.value = '99'),
    (r) => (r.Line[0].SalesItemLineDetail.ItemRef.value = '98'),
    (r) => (r.Line[0].SalesItemLineDetail.Qty = 2),
    (r) => (r.Line[0].SalesItemLineDetail.TaxCodeRef.value = 'TAX'),
    (r) => (r.Line[1].Amount = 1),
    (r) => r.Line.push(r.Line[0]),
    (r) => (r.Line = []),
  ]) {
    const copy = structuredClone(result);
    mutate(copy.response.RefundReceipt);
    assert.throws(() => receiptId(reversal, copy), /Receipt conflict/);
  }
});

test('sandbox transport binds the company, reconciles lost replies and never posts twice', {
  skip: !process.env.MONGOMS_SYSTEM_BINARY, timeout: 35000,
}, async t => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient } = require('mongodb');
  const { sandboxOutbox } = require('../examples/extensions/quickbooks-sandbox.cjs');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('quickbooks_sandbox');
  const grant = { shop, company, environment: 'sandbox', realmId: '123456',
    accessToken: 'synthetic-only', expiresAt: Date.now() + 60000 };
  const docs = new Map(), writes = [], calls = [], events = new Map([[source.eventId, source], [credit.eventId, credit]]);
  let fault;
  async function fetcher(url, options) {
    calls.push({ url, method: options.method });
    const target = new URL(url);
    assert.equal(target.origin, 'https://sandbox-quickbooks.api.intuit.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-only');
    assert.ok(!url.includes('synthetic-only'));
    if (options.method === 'POST') {
      const expected = writes.length ? reversal : request;
      writes.push(target.searchParams.get('requestid'));
      assert.equal(target.pathname, '/v3/company/123456/' + expected.entity.toLowerCase());
      assert.deepEqual(JSON.parse(options.body), expected.body);
      const row = { ...expected.body, Id: String(40 + writes.length),
        TotalAmt: expected.body.Line[0].Amount, TxnTaxDetail: { TotalTax: 0 } };
      docs.set(row.DocNumber, row);
      if (writes.length === 1) throw Error('lost response synthetic-only');
      return Response.json({ [expected.entity]: row });
    }
    assert.equal(target.pathname, '/v3/company/123456/query');
    const [, entity, doc] = /^SELECT \* FROM (SalesReceipt|RefundReceipt) WHERE DocNumber = '(PN-[0-9a-f]{18})' MAXRESULTS 2$/.exec(target.searchParams.get('query'));
    if (fault) return fault();
    const row = docs.get(doc);
    return Response.json({ QueryResponse: row ? { [entity]: [row], startPosition: 1, maxResults: 1 } : {} });
  }
  const config = { db, shop, company, realmId: grant.realmId, authorization: () => grant,
    readEvent: async id => events.get(id), fetcher };
  const mapping = { id: company, account: source.account, item: source.item };
  assert.throws(() => sandboxOutbox({ ...config, db: client.db('practice') }), /configuration/);
  const first = sandboxOutbox(config), second = sandboxOutbox(config);
  const newTill = () => {
    const state = { company: mapping, jobs: [job, refund].map(j => ({ ...j, status: 'queued' })) };
    return {
      read: async () => ({ revision: 1, state: structuredClone(state) }),
      acknowledge: async (_, eventId) => {
        state.jobs.find(j => j.jobId === company + ':' + eventId).status = 'posted';
        return { posted: true };
      },
    };
  };
  const a = newTill(), b = newTill();
  await first.connect({ ...mapping, consent: true });
  assert.equal(await first.replay(a, source.eventId, {offline:true}), 'offline');
  grant.environment = 'production';
  await assert.rejects(first.replay(a, source.eventId), /Reconnect/);
  grant.environment = 'sandbox';
  grant.realmId = '987';
  await assert.rejects(first.replay(a, source.eventId), /Reconnect/);
  grant.realmId = config.realmId;
  const expiry = grant.expiresAt;
  grant.expiresAt = Date.now() - 1;
  await assert.rejects(first.replay(a, source.eventId), /Reconnect/);
  grant.expiresAt = expiry;
  assert.equal(calls.length, 0);
  for (const bad of [
    () => Response.redirect('https://example.test/', 302),
    () => new Response('synthetic-only', {status:401}),
    () => Response.json({ Fault: {message:'synthetic-only'} }),
    () => Response.json({ QueryResponse: { RefundReceipt: [] } }),
    () => Response.json({ QueryResponse: { totalCount: 1 } }),
  ]) {
    fault = bad;
    await assert.rejects(first.replay(a, source.eventId), /Sandbox query unavailable|Invalid sandbox/);
  }
  fault = undefined;
  assert.equal(await first.replay(a, source.eventId), 'uncertain');
  assert.deepEqual(writes, [request.requestId]);
  const original = docs.get(request.body.DocNumber);
  fault = () => Response.json({ QueryResponse: { SalesReceipt: [original, original] } });
  await assert.rejects(second.replay(b, source.eventId), /Receipt conflict/);
  fault = () => {
    grant.accessToken = 'rotated';
    return Response.json({ QueryResponse: { SalesReceipt: [original] } });
  };
  await assert.rejects(first.replay(a, source.eventId), /Sandbox query unavailable/);
  assert.equal((await a.read()).state.jobs[0].status, 'queued');
  grant.accessToken = 'synthetic-only';
  fault = undefined;
  docs.clear();
  assert.equal(await second.replay(b, source.eventId), 'uncertain');
  docs.set(request.body.DocNumber, original);
  assert.equal((await first.reconcile())[0].status, 'awaiting-acknowledgement');
  assert.equal(await second.replay(b, source.eventId), 'posted');
  assert.equal(await first.replay(a, source.eventId), 'posted');
  await Promise.all([first.replay(a, credit.eventId), second.replay(b, credit.eventId)]);
  assert.equal(await second.replay(b, credit.eventId), 'posted');
  assert.deepEqual(writes, [request.requestId, reversal.requestId]);
  assert.deepEqual((await first.reconcile()).map(r => r.status), ['matched','matched']);
  docs.get(reversal.body.DocNumber).Id = '99';
  await assert.rejects(first.replay(a, credit.eventId), /Receipt conflict/);
  assert.equal((await first.reconcile())[1].status, 'conflict');
  assert.equal(JSON.stringify(await db.collection('sandbox_export_journal').findOne()).includes(grant.accessToken), false);
  await first.disconnect();
  const count = calls.length;
  await assert.rejects(second.replay(b, source.eventId), /disconnected/);
  assert.equal(calls.length, count);
  assert.equal(writes.length, 2);
});
