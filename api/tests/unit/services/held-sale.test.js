'use strict';

const { ObjectId } = require('mongodb');
const { reviewOrSettle } = require('../../../src/services/held-sale');

function fixture(fields = {}, visible = true, transaction = null) {
  const scope = { userId: new ObjectId(), licenseId: new ObjectId(), branchId: new ObjectId(), branchSettings: {} };
  const bill = {
    _id: new ObjectId(), license: scope.licenseId, branch_id: scope.branchId,
    sale_process: 'Hold', payment_status: 'Unpaid', sales_total: 40, payment_pending: 40,
    items: [{ item_id: new ObjectId(), item_name: 'Bread', item_quantity: 1, total_amount: 40 }],
    ...fields,
  };
  const sales = {
    findOne: jest.fn(async where => String(where.branch_id) === String(bill.branch_id) &&
      String(where.license) === String(bill.license) && String(where._id) === String(bill._id) ? bill : null),
    aggregate: jest.fn(() => ({ toArray: async () => visible ? [bill] : [] })),
  };
  const team = { people: [], mode: 'optional' };
  const items = { find: jest.fn(() => ({ toArray: async () => [] })) };
  const db = { collection: name => name === 'sales' ? sales : name === 'items' ? items : {
    findOne: async () => name === 'settings' ? team : transaction,
  } };
  const process = jest.fn(async () => ({ status: false }));
  const review = input => reviewOrSettle(db, scope, { settle_hold: String(bill._id), ...input }, false, process);
  const settle = input => reviewOrSettle(db, scope, {
    settle_hold: String(bill._id), idempotencyKey: 'request', sales_total: 40, ...input,
  }, true, process);
  return { scope, bill, review, settle, process, team, items };
}

test.each([
  { table_id: 'T1' }, { captain_payment_plan: 'P' }, { partial_balance: 10 },
  { payment_pending: 30 }, { multi_payment: { Card: 1 } }, { wallet_amount: 1 },
  { coupon_code: 'code' }, { items: [] }, { tip_amount: 1 }, { cashregister_id: 'R' },
])('requires Classic for %j', async fields => {
  const f = fixture(fields);
  const { body } = await f.review();
  expect(body.eligible).toBe(false);
  expect((await f.settle({ revision: body.revision })).status).toBe(409);
  expect(f.process).not.toHaveBeenCalled();
});

test('excludes hidden, foreign and ledger-backed sales', async () => {
  expect((await fixture({}, false).review()).status).toBe(409);
  expect((await fixture({}, true, {}).review()).body.eligible).toBe(false);
  for (const field of ['branchId', 'licenseId']) {
    const f = fixture();
    f.scope[field] = new ObjectId();
    expect((await f.review()).status).toBe(404);
  }
});

test('parked attribution remains on the original seller and cannot follow a reused code', async () => {
  const seller = { id: 'person-7', name: 'Original', code: 'S7' };
  const f = fixture({ salesperson_credit: seller });
  expect((await f.review()).body).toMatchObject({ eligible: false });
  expect((await f.review()).body).not.toHaveProperty('salesperson');
  f.scope.branchSettings.sales_team_enable = true;
  f.team.people.push({ ...seller, active: true });
  const { body } = await f.review();
  expect(body).toMatchObject({ eligible: true, salesperson: 'Original' });
  expect(body).not.toHaveProperty('salesperson_credit');
  f.team.people[0].id = 'replacement';
  expect((await f.settle({ revision: body.revision })).status).toBe(409);
  f.team.people[0].id = seller.id;
  f.team.people[0].active = false;
  expect((await f.settle({ revision: body.revision })).status).toBe(409);
  expect(f.process).not.toHaveBeenCalled();
});

test('a newly required seller prevents unassigned held settlement', async () => {
  const f = fixture();
  f.scope.branchSettings.sales_team_enable = true;
  const { body } = await f.review();
  expect(body.eligible).toBe(true);
  f.team.mode = 'required';
  expect((await f.settle({ revision: body.revision })).status).toBe(409);
  expect(f.process).not.toHaveBeenCalled();
});

test('changed price or note invalidates the review', async () => {
  const f = fixture();
  const { revision } = (await f.review()).body;
  expect((await f.settle({ revision, sales_total: 39 })).status).toBe(409);
  f.bill.sales_description = 'Changed';
  expect((await f.settle({ revision })).status).toBe(409);
  expect(f.process).not.toHaveBeenCalled();
});

test('server lines and exact cash win, only the same actor and request can replay a receipt', async () => {
  const f = fixture();
  const { revision, items, eligible } = (await f.review()).body;
  expect(eligible).toBe(true);
  expect(items[0]).not.toHaveProperty('item_id');
  f.process.mockImplementationOnce(async (payload, id, mode, scope, { heldCash }) => {
    expect(payload.payment_mode).toBe('Cash');
    expect(payload.items[0].item_quantity).toBe(1);
    expect(mode).toBe('Edit');
    expect(id).toBe(String(f.bill._id));
    Object.assign(f.bill, { payment_status: 'Paid', hold_settlement_id: heldCash.receipt });
    return { status: false };
  });
  const concurrent = await f.settle({ revision, items: [], payment_mode: 'Card' });
  expect(concurrent.status).toBe(200);
  expect(concurrent.body.data.duplicate).toBe(true);
  const replay = await f.settle({ revision });
  expect(replay.status).toBe(200);
  expect(replay.body.data.duplicate).toBe(true);
  expect((await f.settle({ revision, idempotencyKey: 'other' })).status).toBe(409);
  f.scope.userId = new ObjectId();
  expect((await f.settle({ revision })).status).toBe(409);
  expect(f.process).toHaveBeenCalledTimes(1);
});

test.each([[], [0], [-1], [100001], [1.0001], [true], ['2'], [1, 1], [1.5]])(
  'rejects invalid or mismatched quantities %j before pricing', async (...values) => {
    const f = fixture();
    f.bill.items[0].unit_conversion = { whole_units: true };
    const { revision } = (await f.review()).body;
    expect((await f.review({ revision, quantities: values })).status).toBe(422);
    expect(f.process).not.toHaveBeenCalled();
  }
);

test('quantity pricing uses the saved line, rejects stale revisions and binds the confirmation to the quote', async () => {
  const f = fixture();
  const { revision } = (await f.review()).body;
  const quantities = [2.5];
  const priced = { header: { salesTotalForDoc: 100 }, items: [{ name: 'Bread', quantity: 2.5, total: 100 }] };
  f.process.mockResolvedValueOnce({ status: true, data: priced });
  expect((await f.review({ revision: 'old', quantities })).status).toBe(409);
  expect(f.process).not.toHaveBeenCalled();
  const { body } = await f.review({ revision, quantities, items: [], customer_id: 'other' });
  expect(body.total).toBe(100);
  expect(body.items[0].item_quantity).toBe(2.5);
  const [payload, id, mode, scope, options] = f.process.mock.calls[0];
  expect(options.preview).toBe(true);
  expect(scope).toBe(f.scope);
  expect(id).toBe(String(f.bill._id));
  expect(mode).toBe('Edit');
  expect(payload.customer_id).toBe('');
  expect(payload.items[0].item_id).toBe(String(f.bill.items[0].item_id));
  expect(payload.items[0].item_quantity).toBe(2.5);
  const input = { revision, quantities, sales_total: 100 };
  expect((await f.settle(input)).status).toBe(422);
  f.process.mockImplementationOnce(async (data, saleId, operation, context, { heldCash }) => {
    expect(heldCash.pricing).toBe(body.pricing);
    expect(data.multi_payment).toEqual({ Cash: 100 });
    Object.assign(f.bill, { payment_status: 'Paid', hold_settlement_id: heldCash.receipt });
    return { status: true };
  });
  input.pricing = body.pricing;
  expect((await f.settle(input)).status).toBe(200);
  expect((await f.settle(input)).status).toBe(200);
  expect((await f.settle({ ...input, quantities: [2] })).status).toBe(409);
  expect(f.process).toHaveBeenCalledTimes(2);
});

test('an interrupted edit stays bound to the exact cashier, original pricing, quantities and request', async () => {
  const f = fixture();
  const { revision } = (await f.review()).body;
  const input = { revision, pricing: 'a'.repeat(64), quantities: [3], sales_total: 120 };
  f.process.mockImplementationOnce(async (data, id, mode, scope, { heldCash }) => {
    f.bill.hold_edit_pending = { receipt: heldCash.receipt };
    return { status: false };
  });
  const uncertain = async result => {
    const response = await result;
    expect(response.status).toBe(503);
    expect(response.body.data?.submission_outcome).toBeUndefined();
  };
  await uncertain(f.settle(input));
  await uncertain(f.review());
  for (const changed of [{ idempotencyKey: 'other' }, { pricing: 'b'.repeat(64) },
    { quantities: [4] }, { sales_total: 80 }, { revision: 'other' }])
    await uncertain(f.settle({ ...input, ...changed }));
  const owner = f.scope.userId;
  f.scope.userId = new ObjectId();
  await uncertain(f.settle(input));
  f.scope.userId = owner;
  f.scope.registerUnavailable = true;
  await uncertain(f.settle(input));
  expect(f.process).toHaveBeenCalledTimes(1);
  f.scope.registerUnavailable = false;
  f.process.mockResolvedValueOnce({ status: true });
  expect((await f.settle(input)).status).toBe(200);
  expect(f.process).toHaveBeenCalledTimes(2);
});

test('both a racing confirmation and its retry flag a missing drawer row', async () => {
  const register_id = String(new ObjectId());
  const f = fixture({ cashregister_id: register_id });
  f.scope.register = { id: register_id };
  const { revision } = (await f.review({ register_id })).body;
  f.process.mockImplementationOnce(async (payload, id, mode, scope, { heldCash }) => {
    Object.assign(f.bill, { payment_status: 'Paid', hold_settlement_id: heldCash.receipt });
    return { status: false };
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await f.settle({ register_id, revision });
    expect(result.body.data).toMatchObject({ duplicate: true, register_review_required: true });
  }
  expect(f.process).toHaveBeenCalledTimes(1);
});

test('a held payment stays on its original shift and lost replies resolve after transfer', async () => {
  const f = fixture({ cashregister_id: 'shift' });
  f.scope.register = { id: 'other' };
  expect((await f.review({ register_id: 'other' })).body.eligible).toBe(false);
  f.scope.register = { id: 'shift' };
  const { revision, eligible } = (await f.review({ register_id: 'shift' })).body;
  expect(eligible).toBe(true);
  const input = { revision, register_id: 'shift' };
  f.scope.registerUnavailable = true;
  expect((await f.settle(input)).status).toBe(409);
  expect(f.process).not.toHaveBeenCalled();
  f.scope.registerUnavailable = false;
  f.process.mockImplementationOnce(async (payload, id, mode, scope, { heldCash }) => {
    expect(payload.register_id).toBe('shift');
    Object.assign(f.bill, { payment_status: 'Paid', hold_settlement_id: heldCash.receipt });
    return { status: true };
  });
  expect((await f.settle(input)).status).toBe(200);
  f.scope.registerUnavailable = true;
  expect((await f.settle(input)).status).toBe(200);
  expect((await f.settle({ ...input, register_id: 'other' })).status).toBe(409);
  expect(f.process).toHaveBeenCalledTimes(1);
});

test('review requires matching tracking in the current shop and outlet', async () => {
  const f = fixture();
  const item = f.bill.items[0];
  item.track_inventory = false;
  expect((await f.review()).body).toMatchObject({ eligible: false, trackingChanged: true });
  expect(f.items.find).toHaveBeenCalledWith({
    _id: { $in: [item.item_id] }, license: f.scope.licenseId, 'branch_access.branch_id': f.scope.branchId,
  }, { projection: { track_inventory: 1 } });
  for (const flag of [true, false]) {
    f.items.find.mockReturnValue({ toArray: async () => [{ _id: item.item_id, track_inventory: flag }] });
    expect((await f.review()).body.eligible).toBe(!flag);
  }
  f.process.mockResolvedValue({ status: false, message: 'Tracking changed', data: { code: 'held_tracking_changed' } });
  const { revision } = (await f.review()).body;
  expect((await f.review({ revision, quantities: [2] })).status).toBe(409);
  expect(await f.settle({ revision })).toMatchObject({
    status: 409, body: { data: { code: 'held_tracking_changed', submission_outcome: 'not_saved' } },
  });
});
