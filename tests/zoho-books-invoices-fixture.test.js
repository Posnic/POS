'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/zoho-books/invoices.json');

// An offline check of the example spreadsheet rows. Never contact a provider.
function review(sale) {
  let subtotal = 0, discount = 0, tax = 0;
  const lines = sale.items.map(item => {
    const gross = item.quantity * item.unit_price;
    const amount = gross - item.discount;
    const split = item.cgst > 0 || item.sgst > 0;
    const component = Math.round(amount * item.tax_rate / (split ? 200 : 100));
    assert.deepEqual([item.cgst, item.sgst, item.igst],
      split ? [component, component, 0] : [0, 0, component]);
    subtotal += gross;
    discount += item.discount;
    tax += item.cgst + item.sgst + item.igst;
    return {
      sku: item.sku, quantity: item.quantity, rate: item.unit_price, discount: item.discount,
      tax: 'DEMO-' + (split ? 'SPLIT-' : 'IGST-') + item.tax_rate, amount,
    };
  });
  assert.equal(subtotal, sale.subtotal);
  assert.equal(discount, sale.discount);
  assert.equal(tax, sale.tax_amount);
  const total = subtotal - discount + tax + sale.round_off;
  if (total !== sale.sales_total) {
    return { reason: 'total_mismatch', expected: total, reported: sale.sales_total };
  }
  const paid = sale.payments.reduce((sum, p) => sum + p.amount, 0);
  assert.ok(paid >= 0 && paid <= total);
  const status = paid === total ? 'Paid' : paid ? 'Partial' : 'Unpaid';
  assert.equal(status, sale.payment_status);
  return {
    invoice_number: sale.sales_id, invoice_date: sale.date, contact: sale.customer.name,
    lines, tax_amount: tax, adjustment: sale.round_off, total, status, balance: total - paid,
  };
}

test('Zoho review preserves line discounts, tax splits, signed rounding and outstanding balance', () => {
  assert.equal(fixture.synthetic, true);
  assert.equal(fixture.currency, 'INR');
  assert.equal(fixture.unit, 'paise');
  const accepted = fixture.cases.filter(c => c.zoho_review);
  assert.deepEqual(accepted.map(c => c.sale.payment_status), ['Paid', 'Partial']);
  for (const { sale, zoho_review } of accepted) assert.deepEqual(review(sale), zoho_review);
});

test('a one-paisa difference rejects the invoice instead of changing its adjustment', () => {
  const rejected = fixture.cases.find(c => c.rejection);
  assert.equal(rejected.zoho_review, null);
  assert.deepEqual(review(rejected.sale), rejected.rejection);
  assert.equal(rejected.rejection.reported - rejected.rejection.expected, 1);
});
