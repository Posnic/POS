'use strict';

const { ObjectId } = require('mongodb');
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  capabilityAllowed: () => true,
  getPreferences: async () => ({ allowed_actions: ['sale_checkout'] }),
  scope: (req) => ({ branch_id: String(req.tenantContext.branchId) }),
  previousAnswer: jest.fn(),
  saveMessage: jest.fn(async () => 'payment-chat'),
}));
jest.mock('../../../src/services/ai-assist-invoice-list', () => ({ canRead: () => true }));
jest.mock('../../../src/services/ai-assist-operator', () => ({ allowed: () => true }));
jest.mock('../../../src/services/ai-assist-access', () => ({ requireMode: jest.fn() }));
jest.mock('../../../src/services/ai-assist-recorded-sales', () => ({
  receiptSessionDates: jest.fn(),
}));

const platform = require('../../../src/services/ask-posnic-platform.service');
const sync = require('../../../src/services/invoice-sync');
const { proposal } = require('../../../src/services/ai-assist-invoice-payment');
const oldSecret = process.env.SESSION_SECRET;
let req, sale, invoice, find;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.SESSION_SECRET = require('node:crypto').randomBytes(32).toString('hex');
  invoice = { _id: new ObjectId(), invoice_id: 'REV-1', sale_id: new ObjectId() };
  sale = {
    _id: invoice.sale_id,
    sales_total: 200,
    payment_status: 'Partial',
    payment_pending: 120,
    currencyCode: 'INR',
  };
  find = jest.fn(() => ({ limit: () => ({ toArray: async () => [invoice] }) }));
  req = {
    user: {},
    body: { conversation_id: 'payment-chat' },
    tenantContext: { branchId: new ObjectId(), licenseId: new ObjectId() },
    db: { collection: () => ({ find }) },
  };
  jest.spyOn(sync, 'loadInvoiceSale').mockResolvedValue(sale);
  jest.spyOn(sync, 'paymentReviewIssue').mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (oldSecret == null) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = oldSecret;
});

async function reply(draft, text) {
  platform.previousAnswer.mockResolvedValue({ invoice_payment_draft: Object.freeze(draft) });
  return proposal(req, text);
}

test.each([
  [{ payoff: true, method: 'Card' }, '35.75 by UPI', 3575, 'UPI'],
  [{ payoff: true, method: 'Cash' }, 'twenty rupees and five paise', 2005, 'Cash'],
  [{ amount: 35.75, method: 'Card' }, 'the remaining balance', 12000, 'Card'],
  [{ amount: 35.75, method: 'Card' }, 'cash', 3575, 'Cash'],
  [{ payoff: true }, 'bank transfer', 12000, 'Bank transfer'],
  [{ payoff: true, amount: 90 }, 'one by cheque', 100, 'Cheque'],
  [{ payoff: true, amount: 90 }, 'full balance by UPI', 12000, 'UPI'],
])(
  'resolves %j followed by %s before signing a single instruction',
  async (prior, change, amount, method) => {
    const first = await reply(prior, change);
    expect(find).not.toHaveBeenCalled();
    const draft = first.invoice_payment_draft;
    expect(draft.payoff && draft.amount != null).toBeFalsy();
    const review = await reply(draft, 'invoice REV-1');
    expect(review.collection).toMatchObject({ amount, method, due: 12000, number: 'REV-1' });
    expect(review.presentation.rows).toEqual([
      [method, 'INR ' + (amount / 100).toFixed(2), 'INR ' + ((12000 - amount) / 100).toFixed(2)],
    ]);
    expect(find).toHaveBeenCalledWith({
      branch_id: req.tenantContext.branchId,
      license: req.tenantContext.licenseId,
      invoice_id: 'REV-1',
    });
    expect(review.invoice_payment_review).toBeTruthy();
    const stored = platform.saveMessage.mock.calls.at(-1)[3];
    expect(stored.invoice_payment_review).toBeUndefined();
    expect(stored.collection).toBeUndefined();
    expect(stored.invoice_payment_source.sale).toBe(String(sale._id));
    expect(review.invoice_payment_source).toBeUndefined();
  }
);

test('older contradictory drafts need an explicit amount before a review', async () => {
  const prompt = await reply({ payoff: true, amount: 30, method: 'Cash' }, 'invoice REV-1');
  expect(prompt.answer).toMatch(/How much/);
  expect(prompt.invoice_payment_review).toBeUndefined();
  const review = await reply(prompt.invoice_payment_draft, '15');
  expect(review.collection).toMatchObject({ amount: 1500, method: 'Cash' });
});

test.each(['0', '120.01'])(
  'invalid correction %s cannot fall back to the full balance',
  async (value) => {
    const changed = await reply({ payoff: true, method: 'Cash' }, value);
    const prompt = await reply(changed.invoice_payment_draft, 'invoice REV-1');
    expect(prompt.invoice_payment_review).toBeUndefined();
    expect(prompt.invoice_payment_draft.amount).toBeUndefined();
    expect(prompt.invoice_payment_draft.payoff).toBeUndefined();
  }
);

test('an explicit rupee constraint survives a correction on a foreign invoice', async () => {
  sale.currencyCode = 'USD';
  const changed = await reply({ amount: 30, currency: 'INR', method: 'Cash' }, 'full balance');
  const prompt = await reply(changed.invoice_payment_draft, 'invoice REV-1');
  expect(prompt.answer).toMatch(/currency differs/);
  expect(prompt.invoice_payment_review).toBeUndefined();
});
