'use strict';

const { ObjectId } = require('mongodb');
const retain = require('../../../src/services/exchange-return-only');
const { signApproval } = require('../../../src/utils/approval-token.util');

function fixture() {
  const branch = { license: new ObjectId(), branch_id: new ObjectId() };
  const actor = String(new ObjectId()), register = String(new ObjectId());
  const original = String(new ObjectId()), replacement = new ObjectId(), returnId = String(new ObjectId());
  const saved = { state: 'cash_review', register, actor, original, replacement, credit: 36,
    originalNumber: 'B1', returnNumber: 'R1', returnId };
  const input = { exchangeReturn: { id: original }, originalNumber: 'B1', exchangeCredit: 36,
    idempotencyKey: 'cash-return-only', sales_total: 34.99 };
  const scope = { register: { id: register }, userId: actor, deviceId: 'A' };
  const row = { returnObjId: new ObjectId(returnId), returnId: 'R1', cashregister_id: register,
    itemsTotalAmount: 36, exchange: { replacement_id: String(replacement), price: 34.99, currencyDigits: 2 } };
  const sale = { _id: new ObjectId(original), sales_total: 72, multi_payment: { Cash: 72 },
    items_return: [{ returnArray: row }], cashregister_id: register, updated_date: new Date() };
  const drawer = { sales_id: original, multi_payment: { Cash: 36 }, register_amount: 36, registerItems_return_total: 36 };
  const state = { drawer, sale, row, scope, saved, input };
  const update = jest.fn().mockResolvedValue({ matchedCount: 1 });
  const db = { collection: name => ({ updateOne: update, findOne: async query => {
    expect(query).toMatchObject(branch);
    if (name === 'cashregister') {
      expect(query).toMatchObject({ register_status: 'Opened', lock_device_id: 'A', _id: new ObjectId(register) });
      return { register_sales: [drawer] };
    }
    expect(name).toBe('sales');
    if (query._id.equals(replacement)) return state.peer;
    return sale;
  } }) };
  const approve = (extra = {}) => {
    input.refundApproval = signApproval({ cashier_user_id: actor, entity_id: returnId,
      approved_by_user_id: String(new ObjectId()), action: 'refund', ...extra });
  };
  const run = operation => retain({ db, branch, scope, saved, input, operation,
    identity: { _id: 'local' }, uncertain: () => ({ status: 409 }) });
  return Object.assign(state, { run, update, approve });
}

test('retaining a cash return requires a manager approval for this exact return and cashier', async () => {
  const f = fixture();
  expect((await f.run('return-only')).status).toBe(409);
  for (const other of [{ cashier_user_id: 'other' }, { entity_id: f.saved.original }, { action: 'discount_apply' }]) {
    f.approve(other);
    expect((await f.run('return-only')).status).toBe(409);
  }
  f.approve();
  for (const mode of ['status', 'links', 'points', true]) {
    expect((await f.run(mode)).body.data.submission_outcome).toBe('cash_review');
  }
  expect(f.update).not.toHaveBeenCalled();
  expect((await f.run('return-only')).body.data.return_only).toBe(true);
  expect(f.update).toHaveBeenCalledTimes(2);
  const [query, mutation] = f.update.mock.calls[0];
  expect(query.items_return.$elemMatch.returnArray).toEqual(f.row);
  expect(mutation.$unset).toEqual({ 'items_return.$.returnArray.exchange': '' });
  expect(JSON.stringify(mutation)).not.toContain(f.input.refundApproval);
  f.row.exchange_resolution = mutation.$set['items_return.$.returnArray.exchange_resolution'];
  delete f.row.exchange;
  expect((await f.run('status')).body.data.return_only).toBe(true);
  expect(f.update).toHaveBeenCalledTimes(2);
});

test.each([
  ['replacement exists', f => { f.peer = {}; }],
  ['card', f => { f.row.manual_refund_method = 'Card'; }],
  ['wallet', f => { f.sale.wallet_amount = 1; }],
  ['points claim', f => { f.row.exchange.points = { earned: 1 }; }],
  ['stock review', f => { f.row.review_required = ['stock']; }],
  ['different shift', f => { f.scope.register.id = 'elsewhere'; }],
  ['different register amount', f => { f.drawer.register_amount = 37; }],
  ['different tender', f => { f.drawer.multi_payment = { Card: 36 }; }],
  ['other replacement', f => { f.row.exchange.replacement_id = 'elsewhere'; }],
  ['another return', f => { f.row.returnId = 'different'; }],
])('keeps the request open with %s', async (_, change) => {
  const f = fixture();
  f.approve();
  change(f);
  expect((await f.run('return-only')).status).toBe(409);
  expect(f.update).not.toHaveBeenCalled();
});

function manual() {
  const f = fixture();
  f.scope.manualMethods = ['Card'];
  f.saved.state = 'terminal_review';
  f.saved.terminal = { refundCard: 36, refundCash: 0, paymentCard: 34.99, paymentCash: 0 };
  f.input.exchangeReturn.method = 'Card';
  f.input.cardRefundConfirmed = true;
  f.input.cardPaymentConfirmed = true;
  f.row.manual_refund_method = 'Card';
  Object.assign(f.sale, { multi_payment: { Card: 72 }, manual_card_amount: 72, payment_mode: 'Card' });
  f.drawer.multi_payment = { Card: 36 };
  return f;
}

test('manual reconciliation needs matching external amounts and a separate manager approval', async () => {
  const f = manual();
  f.input.terminalReview = f.saved.terminal;
  expect((await f.run('return-only')).status).toBe(409);
  f.approve();
  for (const mode of ['status', 'points', 'links', true])
    expect((await f.run(mode)).body.data.submission_outcome).toBe('terminal_review');
  for (const review of [undefined, {}, { ...f.saved.terminal, paymentCard: 0 }, { ...f.saved.terminal, refundCard: 35 }]) {
    f.input.terminalReview = review;
    expect((await f.run('return-only')).status).toBe(409);
  }
  expect(f.update).not.toHaveBeenCalled();
  f.input.terminalReview = f.saved.terminal;
  expect((await f.run('return-only')).body.data.terminal).toEqual(f.saved.terminal);
  expect(f.update).toHaveBeenCalledTimes(2);
  const audit = f.update.mock.calls[0][1].$set['items_return.$.returnArray.exchange_resolution'];
  expect(audit.terminal_review).toEqual(f.saved.terminal);
  expect(JSON.stringify(audit)).not.toContain(f.input.refundApproval);
});

test.each([
  ['manual card disabled', f => { f.scope.manualMethods = []; }],
  ['no manual stamp', f => { delete f.sale.manual_card_amount; }],
  ['original tender changed', f => { f.sale.multi_payment = { Cash: 72 }; }],
  ['wrong register tender', f => { f.drawer.multi_payment = { Cash: 36 }; }],
  ['corrected payment', f => { f.sale.payment_corrections = [{}]; }],
  ['refund not confirmed', f => { delete f.input.cardRefundConfirmed; }],
  ['replacement not confirmed', f => { delete f.input.cardPaymentConfirmed; }],
  ['missing refund method', f => { delete f.row.manual_refund_method; }],
])('no manual reconciliation with %s', async (_, change) => {
  const f = manual();
  f.input.terminalReview = f.saved.terminal;
  f.approve();
  change(f);
  expect((await f.run('return-only')).status).toBe(409);
  expect(f.update).not.toHaveBeenCalled();
});
