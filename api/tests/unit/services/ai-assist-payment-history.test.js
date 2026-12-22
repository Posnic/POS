'use strict';
const { ObjectId } = require('mongodb');
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  capabilityAllowed: (prefs) => prefs.actions,
}));
jest.mock('../../../src/services/ai-assist-invoice-list', () => ({
  canRead: (req) => req.user.read,
}));
jest.mock('../../../src/services/ai-assist-operator', () => ({ allowed: (user) => user.write }));
jest.mock('../../../src/services/ai-assist-recorded-sales', () => ({
  receiptSessionDates: jest.fn(),
}));
const { receiptSessionDates } = require('../../../src/services/ai-assist-recorded-sales');
const { savedPaymentAccess } = require('../../../src/services/ai-assist-invoice-payment');

function fixture() {
  const branchId = new ObjectId(),
    licenseId = new ObjectId(),
    id = new ObjectId(),
    saleId = new ObjectId(),
    customer = new ObjectId();
  const invoice = { _id: id, invoice_id: 'A-123', sale_id: saleId, customer_id: customer };
  const sale = { _id: saleId, customer_id: customer, source_invoice_id: id };
  const invoices = { find: jest.fn(() => ({ toArray: async () => [invoice] })) };
  const sales = { find: jest.fn(() => ({ toArray: async () => [sale] })) };
  const req = {
    db: { collection: jest.fn((name) => ({ invoices, sales })[name]) },
    tenantContext: { branchId, licenseId },
    user: { read: true, write: true, access: { sales: {} } },
    assistAccess: { cloud: true },
    assistFeatureValues: {},
  };
  const prefs = { actions: true, allowed_actions: ['sale_checkout'] };
  const source = {
    sale: String(saleId),
    linked: true,
    customer: String(customer),
    number: 'A-123',
  };
  const review = {
    intent: 'invoice_payment_review',
    invoice_id: String(id),
    invoice_payment_source: source,
  };
  const prompt = {
    intent: 'invoice_payment_details',
    invoice_payment_draft: { id: String(id) },
    invoice_payment_source: source,
  };
  const other = { intent: 'help' };
  const check = (...messages) =>
    savedPaymentAccess(
      req,
      prefs,
      messages.map((payload) => ({ messages: [{ role: 'assistant', payload }] }))
    );
  return { req, prefs, invoice, sale, invoices, sales, review, prompt, other, check };
}

test('a page of mixed messages checks each original invoice and sale once', async () => {
  const { check, req, invoice, sale, invoices, sales, review, prompt, other } = fixture();
  const older = { ...prompt, invoice_payment_source: undefined };
  const changed = {
    ...review,
    invoice_payment_source: { ...review.invoice_payment_source, number: 'A-999' },
  };
  const allowed = await check(review, prompt, older, changed, other);
  expect([review, prompt, older, changed, other].map(allowed)).toEqual([
    true,
    true,
    false,
    false,
    true,
  ]);
  const { branchId, licenseId } = req.tenantContext;
  for (const [table, id] of [
    [invoices, invoice._id],
    [sales, sale._id],
  ]) {
    expect(table.find).toHaveBeenCalledTimes(1);
    expect(table.find.mock.calls[0][0]).toEqual({
      _id: { $in: [id] },
      branch_id: branchId,
      license: licenseId,
    });
  }
});

test.each(['cloud', 'read', 'write', 'feature', 'actions', 'checkout', 'session'])(
  'missing %s prevents payment history reads',
  async (reason) => {
    const { check, req, prefs, review, prompt, other } = fixture();
    if (reason === 'cloud') req.assistAccess.cloud = false;
    if (reason === 'read' || reason === 'write') req.user[reason] = false;
    if (reason === 'feature') req.assistFeatureValues.invoices_enable = false;
    if (reason === 'actions') prefs.actions = false;
    if (reason === 'checkout') prefs.allowed_actions = [];
    if (reason === 'session') {
      req.user.access.sales.session_filter = true;
      receiptSessionDates.mockResolvedValueOnce(null);
    }
    const allowed = await check(review, prompt, other);
    expect([review, prompt, other].map(allowed)).toEqual([false, false, true]);
    expect(req.db.collection).not.toHaveBeenCalled();
  }
);

test('a record without an original reverse link stays readable only while unlinked', async () => {
  const { check, sale, review } = fixture();
  review.invoice_payment_source.linked = false;
  delete sale.source_invoice_id;
  expect((await check(review))(review)).toBe(true);
  sale.source_invoice_id = new ObjectId();
  expect((await check(review))(review)).toBe(false);
});

test('an unselected question requires no lookup and cannot authorize another review', async () => {
  const { check, req, prompt, review } = fixture();
  const question = { intent: 'invoice_payment_details', invoice_payment_draft: { method: 'Cash' } };
  delete prompt.invoice_payment_source;
  review.invoice_id = 'invalid';
  const incomplete = { ...question, invoice_payment_draft: { binding: 'previous' } };
  const allowed = await check(question, prompt, review, incomplete);
  expect([question, prompt, review, incomplete].map(allowed)).toEqual([true, false, false, false]);
  expect(req.db.collection).not.toHaveBeenCalled();
});
