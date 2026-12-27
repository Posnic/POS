'use strict';

const sync = require('../../../src/services/invoice-sync');
const { review } = require('../../../src/helpers/counter-invoice-payments');

const access = { buyers: true, write: true, currencyCode: 'INR', digits: 2 };
const scope = { branchId: 'shop-a', licenseId: 'license-a' };
const dates = [new Date('2026-03-09T22:15:00Z'), new Date('2026-03-10T11:00:00Z')];

function setup() {
  const payments = ['Cash', 'Card'].map((method, i) => ({
    method,
    amount: [10.25, 27.75][i],
    request_id: 'id' + i,
    date: dates[i],
    reference: 'private',
    note: 'private',
    by: 'private',
  }));
  const money = { currencyCode: 'INR', currencyDigits: 2 };
  const doc = {
    ...money,
    _id: 'inv',
    sale_id: 'sale',
    customer_id: 'buyer',
    status: 'paid',
    total: 38,
    sale_total: 38,
    paid_amount: 38,
    balance: 0,
    payments,
    payment_revision: 2,
  };
  const sale = {
    ...money,
    _id: 'sale',
    source_invoice_id: 'inv',
    customer_id: 'buyer',
    sale_process: 'Add',
    payment_status: 'Paid',
    payment_pending: 0,
    sales_total: 38,
    invoice_payment_receipts: payments.map((p) => ({
      requestId: p.request_id,
      amount: p.amount,
      input: { method: p.method },
      date: p.date,
      by: 'private',
    })),
  };
  const load = jest.spyOn(sync, 'loadInvoiceSale').mockResolvedValue(sale);
  return { doc, sale, load };
}
afterEach(() => jest.restoreAllMocks());

test('only exposes confirmed method, date and amount in reverse posting order', async () => {
  const { doc, load } = setup();
  expect(await review(doc, access, scope)).toEqual({
    receipts: [
      { method: 'Card', amount: 27.75, date: dates[1] },
      { method: 'Cash', amount: 10.25, date: dates[0] },
    ],
  });
  expect(load).toHaveBeenCalledWith('sale', 'inv', scope);
  expect(load).toHaveBeenCalledTimes(1);
});
test.each(['buyers', 'write'])('without %s access the linked sale is never loaded', async (key) => {
  const { doc, load } = setup();
  expect(await review(doc, { ...access, [key]: false }, scope)).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
});
test.each([
  ['wrong buyer', (_, s) => (s.customer_id = 'other')],
  ['wrong source', (_, s) => (s.source_invoice_id = 'other')],
  ['unconfirmed', (_, s) => (s.invoice_payment_pending = 'id1')],
  ['returned item', (_, s) => (s.items_return_total = 1)],
  ['missing payment', (d) => d.payments.pop()],
  ['duplicate', (_, s) => (s.invoice_payment_receipts[1].requestId = 'id0')],
  ['currency changed', (d) => (d.currencyCode = 'EUR')],
  ['method changed', (d) => (d.payments[0].method = 'Cheque')],
  ['revision changed', (d) => (d.payment_revision = 1)],
  ['amount changed', (d) => (d.payments[0].amount = 9)],
  [
    'uncounted payment',
    (d, s) => {
      d.payments[0].amount = 9;
      s.invoice_payment_receipts[0].amount = 9;
    },
  ],
  ['date missing', (_, s) => delete s.invoice_payment_receipts[1].date],
])('suppresses the breakdown for %s', async (_, change) => {
  const { doc, sale } = setup();
  change(doc, sale);
  expect((await review(doc, access, scope))?.receipts).toBeUndefined();
});
