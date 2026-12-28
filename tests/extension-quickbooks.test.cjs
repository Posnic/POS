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
