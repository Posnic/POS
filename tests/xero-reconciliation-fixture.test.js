'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/xero/reconciliation.json');

// Review the synthetic CSV columns only. This is not a payment processor.
function mapSale({ customer, items }) {
  if (!customer?.id || !customer.name?.trim()) return { error: 'missing_contact' };
  const contact = { key: customer.id, name: customer.name, email: customer.email ?? '' };
  const lines = [];
  let total = 0;
  for (const { sku, quantity, unit_price, tax_rate } of items) {
    if (!Object.hasOwn(fixture.tax_labels, tax_rate)) return { error: 'unmapped_tax' };
    const amount = quantity * unit_price;
    const tax_amount = Math.round(amount * tax_rate / 100);
    lines.push({
      item: sku, quantity, unit_amount: unit_price, tax: fixture.tax_labels[tax_rate], tax_amount,
    });
    total += amount + tax_amount;
  }
  return { contact, lines, total };
}

test('synthetic contacts and invoice lines preserve mapped rates and omit invalid sales', () => {
  assert.equal(fixture.synthetic, true);
  assert.equal(fixture.unit, 'cents');
  assert.deepEqual(new Set(fixture.sales.flatMap(s => s.expected.lines?.map(l => l.tax) ?? [])),
    new Set(['DEMO-REDUCED', 'DEMO-STANDARD']));
  const missingEmail = fixture.sales.find(s => !s.customer.email && s.expected.contact);
  assert.equal(mapSale(missingEmail).contact.email, '');
  const accepted = [];
  for (const sale of fixture.sales) {
    const result = mapSale(sale);
    assert.deepEqual(result, sale.expected, sale.reference);
    if (!result.error) accepted.push([sale.reference, result.total, fixture.currency]);
  }
  assert.deepEqual(accepted, fixture.exports.map(e => [e.reference, e.amount, e.currency]));
});

test('later payment examples match each full invoice once and leave disputed events unapplied', () => {
  const invoices = new Map(fixture.exports.map(row => [row.invoice, row]));
  assert.equal(invoices.size, fixture.exports.length);
  const matches = new Map();
  const paid = new Set();
  function reconcile({ id, invoice, reference, currency, amount }) {
    const row = invoices.get(invoice);
    if (!row) return 'unknown_invoice';
    if (row.reference !== reference) return 'reference_mismatch';
    if (row.currency !== currency) return 'currency_mismatch';
    if (row.amount !== amount) return 'amount_mismatch';
    if (matches.has(id)) return matches.get(id) === invoice ? 'duplicate' : 'conflicting_event';
    if (paid.has(invoice)) return 'already_paid';
    matches.set(id, invoice);
    paid.add(invoice);
    return 'matched';
  }
  for (const event of fixture.later_events) {
    const count = paid.size;
    assert.equal(reconcile(event), event.expected, event.id);
    assert.equal(paid.size, count + Number(event.expected === 'matched'));
  }
  assert.deepEqual([...matches], [['P5', 'EXT-A'], ['P7', 'EXT-B']]);
});
