'use strict';
// Local US, USD, single-line, non-taxable practice data only. No HTTP client.
const { createHash, randomUUID } = require('node:crypto');
const demo = (value) => typeof value === 'string' && /^demo-[A-Za-z0-9-]{1,35}$/.test(value);
const ref = (value) => typeof value === 'string' && /^[1-9][0-9]{0,14}$/.test(value);
function check(condition) {
  if (!condition) throw Error('Check the settled demo event and QuickBooks mapping');
}

function prepare(shop, company, job, source) {
  const d = job.document;
  check(
    demo(shop) &&
      demo(company) &&
      demo(source?.eventId) &&
      job.jobId === company + ':' + source.eventId &&
      source.shop === shop &&
      source.company === company &&
      source.settled === true &&
      source.taxMinor === 0 &&
      source.currency === 'USD' &&
      d.currency === source.currency &&
      source.amountMinor === d.amountMinor &&
      Number.isSafeInteger(d.amountMinor) &&
      d.amountMinor > 0 &&
      d.amountMinor <= 100000000 &&
      source.item === d.item &&
      source.account === d.account &&
      demo(d.item) &&
      demo(d.account) &&
      ref(source.itemId) &&
      ref(source.accountId)
  );
  const date = source.date;
  check(
    typeof date === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date
  );
  const refund = d.kind === 'RefundReceipt';
  if (refund) {
    check(
      source.kind === 'refund' &&
        demo(source.saleId) &&
        source.saleId !== source.eventId &&
        d.saleId === company + ':' + source.saleId
    );
  } else {
    check(
      d.kind === 'SalesReceipt' &&
        source.kind === 'sale' &&
        d.saleId === undefined &&
        source.saleId === undefined
    );
  }
  // A changed payload for this event must conflict with the original claim.
  const digest = createHash('sha256')
    .update(JSON.stringify([shop, company, job.jobId]))
    .digest('hex');
  const amount = d.amountMinor / 100;
  return {
    company,
    entity: d.kind,
    requestId: 'posnic-' + digest.slice(0, 40),
    body: {
      DocNumber: 'PN-' + digest.slice(0, 18),
      TxnDate: date,
      CurrencyRef: { value: 'USD' },
      DepositToAccountRef: { value: source.accountId },
      Line: [
        {
          DetailType: 'SalesItemLineDetail',
          Amount: amount,
          SalesItemLineDetail: {
            ItemRef: { value: source.itemId },
            Qty: 1,
            UnitPrice: amount,
            TaxCodeRef: { value: 'NON' },
          },
        },
      ],
    },
  };
}

// Simulate a readback after the provider assigns an ID and adds a subtotal.
function simulateReceipt(request) {
  const body = structuredClone(request.body);
  const total = body.Line[0].Amount;
  body.Line.push({ DetailType: 'SubTotalLineDetail', Amount: total, SubTotalLineDetail: {} });
  return {
    company: request.company,
    response: {
      [request.entity]: {
        ...body,
        Id: randomUUID(),
        TotalAmt: total,
        TxnTaxDetail: { TotalTax: 0 },
      },
    },
  };
}

function receiptId(request, result, recordedId) {
  const row = result?.response?.[request.entity];
  const body = request.body;
  const lines = row?.Line;
  const detail = lines?.[0]?.SalesItemLineDetail;
  const expected = body.Line[0];
  if (
    result?.company !== request.company ||
    !row ||
    result.response.Fault ||
    result.response[request.entity === 'SalesReceipt' ? 'RefundReceipt' : 'SalesReceipt'] ||
    typeof row.Id !== 'string' ||
    !row.Id.trim() ||
    (recordedId !== undefined && row.Id !== recordedId) ||
    row.DocNumber !== body.DocNumber ||
    row.TxnDate !== body.TxnDate ||
    row.CurrencyRef?.value !== body.CurrencyRef.value ||
    row.DepositToAccountRef?.value !== body.DepositToAccountRef.value ||
    row.TotalAmt !== expected.Amount ||
    row.TxnTaxDetail?.TotalTax !== 0 ||
    !Array.isArray(lines) ||
    ![1, 2].includes(lines.length) ||
    (lines.length === 2 &&
      (lines[1]?.DetailType !== 'SubTotalLineDetail' || lines[1]?.Amount !== expected.Amount)) ||
    lines[0]?.DetailType !== expected.DetailType ||
    lines[0]?.Amount !== expected.Amount ||
    detail?.ItemRef?.value !== expected.SalesItemLineDetail.ItemRef.value ||
    detail?.Qty !== 1 ||
    detail?.UnitPrice !== expected.Amount ||
    detail?.TaxCodeRef?.value !== 'NON'
  )
    throw Error('Receipt conflict');
  return row.Id;
}

module.exports = { prepare, simulateReceipt, receiptId };
