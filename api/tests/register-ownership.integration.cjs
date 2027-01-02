'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
process.env.NODE_ENV = 'test';
const BaseModel = require('../src/models/base.model');

test('local shift ownership and simultaneous till handoff', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    BaseModel.database = null;
    await client.close();
    await mongo.stop();
  });
  await client.connect();
  BaseModel.database = client.db('training');
  const RegisterRepository = require('../src/repositories/register.repository');
  const shifts = BaseModel.database.collection('cashregister');
  const branchId = new ObjectId();
  const licenseId = new ObjectId();
  const actor = new ObjectId();
  const model = {
    branchId,
    licenseId,
    user: { _id: actor, username: 'cashier', usertype: 'staff' },
    getCollection: async (name) => {
      if (name === 'sales') return BaseModel.database.collection(name);
      if (name === 'branches') return BaseModel.database.collection(name);
      if (name === 'users') return BaseModel.database.collection(name);
      assert.equal(name, 'cashregister');
      return shifts;
    },
  };
  const repo = new RegisterRepository(model);
  const open = (id, device, target = repo) =>
    target.registeraddInsert({
      register_Id: String(id),
      opening_float: '40',
      lock_device_id: device,
      register_name: 'Training',
    });
  const register = new ObjectId();
  const branches = BaseModel.database.collection('branches');
  await branches.insertOne({ _id: branchId, license: licenseId, cash_register_enable: true });
  const users = BaseModel.database.collection('users');
  await users.insertOne({ _id: actor, license: licenseId, registers: [register] });
  await t.test('register assignment is enforced at open even with a stale chooser', async () => {
    assert.equal((await open(new ObjectId(), 'denied')).statusCode, 403);
    assert.equal(await shifts.countDocuments(), 0);
  });
  await t.test('opening cash follows outlet precision and cannot be overwritten', async () => {
    for (const [currencyCode, currencyDigits, valid, invalid] of [
      ['JPY', 0, '0', '0.01'], ['USD', 2, '1.25', '1.251'], ['KWD', 3, '1.005', '1.0051'],
    ]) {
      const id = new ObjectId();
      await users.updateOne({ _id: actor }, { $push: { registers: id } });
      await branches.updateOne({ _id: branchId }, { $set: { currencyCode, currencyDigits } });
      const start = (opening_float, may_open) => repo.registeraddInsert({ may_open,
        register_Id: String(id), opening_float, lock_device_id: 'precision',
      });
      for (const value of [invalid, '-5', '10x']) assert.equal((await start(value)).statusCode, 400);
      assert.equal((await start(valid, false)).statusCode, 403);
      const opened = await start(valid);
      assert.equal((await start('900', false)).data, opened.data);
      assert.equal(opened.status, true);
      assert.equal((await start('900')).data, opened.data);
      const key = { _id: new ObjectId(opened.data) };
      const fields = { cash_register_id: opened.data, lock_device_id: 'precision' };
      assert.equal((await repo.registerUpdateList({ ...fields, opening_float: '900' })).status, false);
      const row = await shifts.findOne(key);
      assert.equal(row.opening_float, Number(valid));
      assert.equal(row.currencyDigits, currencyDigits);
      const count = countedAmount => repo.registerCountedAmount({
        register_row_Id: opened.data, lock_device_id: 'precision', payment_Type: 'Cash', countedAmount
      });
      assert.equal((await count(valid)).status,true);
      for(const input of [invalid, '', ' ', false, null, [], '1e2', '0x10', '-1']){
        assert.equal((await count(input)).statusCode,400, 'invalid count '+JSON.stringify(input));
      }
      const movement = await repo.registerInOutDetail({ ...fields, in_amount: invalid, movement_id:'test-precision-movement' });
      assert.equal(movement.statusCode,400);
      assert.deepEqual((await shifts.findOne(key)).countedAmount,[{paymenttype:'Cash',value:Number(valid)}]);
      assert.equal((await count(Number(valid) + 1)).status, true);
      for (const closing_reason of [' ', 'x'.repeat(501)]) {
        const refused = await repo.registercloseUpdate({ ...fields, require_close_reason: true, closing_reason });
        assert.equal(refused.statusCode, 409);
        assert.equal((await shifts.findOne(key)).register_status, 'Opened');
      }
      assert.equal((await count(valid)).status, true);
      const otherDevice = { ...fields, request_user_role: 'manager', lock_device_id: 'review' };
      assert.equal((await repo.registercloseUpdate(otherDevice)).statusCode, 409);
      assert.equal((await shifts.findOne(key)).register_status, 'Opened');
      const stale = await repo.registercloseUpdate({...fields,reviewed_cash:{expected: Number(valid)+1,counted:Number(valid)}});
      assert.equal(stale.statusCode,409);
      assert.equal((await shifts.findOne(key)).register_status,'Opened');
      const closed = await repo.registercloseUpdate({...fields,reviewed_cash:{expected:Number(valid),counted:Number(valid)}});
      assert.equal(closed.data.closing_counted,Number(valid));
      assert.equal(closed.data.over_short,0);
      assert.equal(closed.data.closing_expected, Number(valid));
      const history = new RegisterRepository({ ...model, ownSessionsOnly: true, timeZone: 'UTC',
        getSelectFields: () => ({}) });
      const read = () => history.getCashRegisterModel(opened.data);
      const before = await read();
      assert.equal(before.status, true);
      assert.equal(before.data.reconciliation.digits, currencyDigits);
      // A later change to a source journal cannot rewrite a closed summary.
      await shifts.updateOne(key, { $push: { register_sales: { register_amount: 50, register_paymentmode: 'Cash' } } });
      assert.deepEqual((await read()).data.reconciliation, before.data.reconciliation);
      const range = await history.getRegisterReportDetailsPage({
        register_id: String(id), starting_date: new Date(0), ending_date: new Date('2099-12-31'),
      });
      assert.equal(range.data.common_details.expected_cash, Number(valid));
      assert.equal(range.data.common_details.difference, 0);
      const other = new RegisterRepository({ ...model, ownSessionsOnly: true,
        user: { _id: new ObjectId() }, getSelectFields: () => ({}) });
      assert.equal((await other.getCashRegisterModel(opened.data)).status, false);
      // The ownership fixtures below independently assert the total collection size.
      assert.equal((await shifts.deleteOne({ ...key, register_status: 'Closed', register_id: id })).deletedCount, 1);
    }
    await branches.updateOne({ _id: branchId }, { $unset: { currencyCode: '', currencyDigits: '' } });
    await users.updateOne({ _id: actor }, { $set: { registers: [register] } });
  });
  const first = await open(register, 'one');
  assert.equal(first.status, true);
  const key = { _id: new ObjectId(first.data) };
  const validate = (device, scope, target = repo) =>
    target.validateSessionOwner(first.data, actor, device, scope);
  await t.test('wrong outlet, licence and cashier are refused', async () => {
    assert.equal((await validate('one', { branchId: new ObjectId() })).status, false);
    assert.equal((await validate('one', { licenseId: new ObjectId() })).status, false);
    assert.equal(
      (await repo.validateSessionOwner(first.data, new ObjectId(), 'one')).status,
      false
    );
    assert.equal((await validate('one')).status, true);
  });
  await t.test(
    'assignment changes apply to the active drawer without changing the lock',
    async () => {
      const before = await shifts.findOne(key);
      for (const change of [
        { registers: [new ObjectId()] },
        { registers: 'invalid' },
        { registers: [], disabled: true },
      ]) {
        await users.updateOne({ _id: actor }, { $set: change });
        assert.equal((await validate('one')).status, false);
        assert.equal((await open(register, 'two')).statusCode, 403);
        assert.deepEqual(await shifts.findOne(key), before);
      }
      await users.updateOne({ _id: actor }, { $set: { registers: [register], disabled: false } });
      assert.equal((await validate('one')).status, true);
    }
  );
  await t.test('disabled and removed drawers cannot be opened or resumed', async () => {
    const before = await shifts.findOne(key);
    for (const state of [
      { cash_register_enable: false },
      { cash_register_enable: true, register: [] },
    ]) {
      await branches.updateOne({ _id: branchId }, { $set: state });
      assert.equal((await open(register, 'two')).statusCode, 403);
      assert.deepEqual(await shifts.findOne(key), before);
    }
    await branches.updateOne({ _id: branchId }, { $unset: { register: '' } });
  });
  await t.test('imported shifts cannot be used, transferred or closed', async () => {
    for (const src of ['remote', 'other-till']) {
      await shifts.updateOne(key, { $set: { _syncMeta: { src } } });
      const before = await shifts.findOne(key);
      assert.equal((await validate('one')).status, false);
      assert.equal((await open(register, 'two')).status, false);
      assert.equal(
        (
          await repo.registercloseUpdate({
            cash_register_id: first.data,
            request_user_role: 'manager',
          })
        ).status,
        false
      );
      assert.deepEqual(await shifts.findOne(key), before);
    }
    await shifts.updateOne(key, { $unset: { _syncMeta: '' } });
  });
  // Both reads see exactly the same version. Only the database write decides the winner.
  function simultaneous() {
    let release,
      count = 0;
    const ready = new Promise((resolve) => {
      release = resolve;
    });
    const wrapped = Object.create(shifts);
    wrapped.findOne = async (filter) => {
      const row = await shifts.findOne(filter);
      if (++count === 2) release();
      await ready;
      return row;
    };
    wrapped.updateOne = shifts.updateOne.bind(shifts);
    wrapped.createIndex = shifts.createIndex.bind(shifts);
    return new RegisterRepository({
      ...model,
      getCollection: async (name) =>
        name === 'cashregister' ? wrapped : model.getCollection(name),
    });
  }
  const reserve = (sale = new ObjectId()) =>
    repo.reserveCheckout({
      registerId: first.data,
      branchId,
      licenseId,
      userId: actor,
      deviceId: 'one',
      sale,
      entry: { register_amount: 42, register_paymentmode: 'Cash' },
    });
  const close = { cash_register_id: first.data, lock_device_id: 'one' };
  await t.test(
    'an interrupted insert fences close and handoff until confirmed or cancelled',
    async () => {
      await branches.updateOne({ _id: branchId }, { $set: { cash_register_enable: false } });
      assert.equal(await reserve(), null);
      await branches.updateOne({ _id: branchId }, { $set: { cash_register_enable: true } });
      const attempt = await reserve();
      assert.ok(attempt);
      assert.equal((await repo.registercloseUpdate(close)).statusCode, 409);
      assert.equal((await open(register, 'two')).statusCode, 409);
      assert.equal((await attempt.cancel()).matchedCount, 1);
      assert.equal((await attempt.finish('late')).matchedCount, 0);
      assert.equal((await shifts.findOne(key)).register_sales.length, 0);
    }
  );
  await t.test(
    'recovery posts one saved tender despite competing close and writer retries',
    async () => {
      const sale = new ObjectId();
      const writer = await reserve(sale);
      assert.equal(await reserve(sale), null);
      const sales = BaseModel.database.collection('sales');
      await sales.insertOne({
        _id: sale,
        license: licenseId,
        branch_id: new ObjectId(),
        cashregister_id: first.data,
        sales_id: 'foreign',
      });
      assert.equal((await repo.registercloseUpdate(close)).statusCode, 409);
      assert.equal((await shifts.findOne(key)).register_sales.length, 0);
      await sales.updateOne({ _id: sale }, { $set: { branch_id: branchId, sales_id: 'A-1' } });
      const competitors = simultaneous();
      const results = await Promise.all([
        competitors.registercloseUpdate(close),
        competitors.registercloseUpdate(close),
      ]);
      assert.ok(results.every((r) => r.statusCode === 409));
      assert.equal((await writer.finish('A-1')).matchedCount, 0);
      const row = await shifts.findOne(key);
      assert.equal(row.register_sales.length, 1);
      assert.equal(row.register_sales[0].sale_no, 'A-1');
      assert.equal(row.checkout_locks.length, 0);
      assert.equal(repo._expectedCashAtClose(row), 82);
    }
  );
  await t.test('close refuses a stale count when a complete checkout races the write', async () => {
    const wrapped = Object.create(shifts);
    wrapped.findOne = shifts.findOne.bind(shifts);
    wrapped.updateOne = async (...args) => {
      const writer = await reserve();
      assert.equal((await writer.finish('A-2')).matchedCount, 1);
      return shifts.updateOne(...args);
    };
    const closer = new RegisterRepository({
      ...model,
      getCollection: async (name) =>
        name === 'cashregister' ? wrapped : model.getCollection(name),
    });
    assert.equal((await closer.registercloseUpdate(close)).status, false);
    const row = await shifts.findOne(key);
    assert.equal(row.register_status, 'Opened');
    assert.equal(repo._expectedCashAtClose(row), 124);
  });
  await t.test('one resume wins and the float and audit trail survive', async () => {
    const race = simultaneous();
    const results = await Promise.all(['two', 'three'].map((d) => open(register, d, race)));
    assert.equal(results.filter((r) => r.status).length, 1);
    const saved = await shifts.findOne(key);
    assert.equal(saved.opening_float, 40);
    assert.equal(saved.device_transfers.length, 1);
    assert.equal(saved.device_transfers[0].from, 'one');
    assert.equal(saved.device_transfers[0].to, saved.lock_device_id);
    assert.equal((await validate('one')).status, false);
    assert.equal((await validate(saved.lock_device_id)).status, true);
  });
  await t.test(
    'preview leaves unclaimed shifts alone and one device acquires the lock',
    async () => {
      await shifts.updateOne(key, { $unset: { lock_device_id: '' } });
      assert.equal((await validate('preview', { acquire: false })).status, true);
      assert.equal((await shifts.findOne(key)).lock_device_id, undefined);
      const race = simultaneous();
      const results = await Promise.all(['four', 'five'].map((d) => validate(d, {}, race)));
      assert.equal(results.filter((r) => r.status).length, 1);
      const saved = await shifts.findOne(key);
      assert.equal(saved.lock_device_id, results[0].status ? 'four' : 'five');
      assert.equal(await shifts.countDocuments(), 1);
    }
  );

  await t.test(
    'a stale resume cannot reopen a closed drawer or claim a replacement shift',
    async () => {
      const stale = {
        register_Id: String(register),
        resume_session_id: first.data,
        lock_device_id: 'six',
      };
      assert.equal(
        (
          await repo.registercloseUpdate({
            cash_register_id: first.data,
            request_user_role: 'manager',
            closing_reason: 'Review after device replacement',
          })
        ).status,
        true
      );
      const closed = await shifts.findOne(key);
      assert.equal(closed.closing_override, true);
      assert.equal(closed.closing_reason, 'Review after device replacement');
      assert.equal((await repo.registeraddInsert(stale)).status, false);
      assert.equal(await shifts.countDocuments(), 1);
      const fresh = await open(register, 'replacement');
      assert.equal(fresh.status, true);
      assert.equal((await repo.registeraddInsert(stale)).status, false);
      assert.equal(
        (await shifts.findOne({ _id: new ObjectId(fresh.data) })).lock_device_id,
        'replacement'
      );
    }
  );

  await t.test(
    'duplicate open shifts block arbitrary handoff and new drawer creation',
    async () => {
      await shifts.dropIndex('one_open_session_per_register');
      const row = await shifts.findOne({ lock_device_id: 'replacement' });
      await shifts.insertOne({ ...row, _id: new ObjectId() });
      assert.equal((await open(register, 'six')).status, false);
      await users.updateOne({ _id: actor }, { $set: { registers: [] } });
      assert.equal((await open(new ObjectId(), 'seven')).statusCode, 409);
      assert.equal(await shifts.countDocuments({ lock_device_id: 'replacement' }), 2);
      assert.equal(await shifts.countDocuments(), 3);
    }
  );
  async function movementSession(extra = {}) {
    const row = { _id: new ObjectId(), branch_id: branchId, license: licenseId,
      register_id: new ObjectId(), current_user_id: actor, lock_device_id: 'movement-test',
      currencyCode: 'USD', currencyDigits: 2, register_status: 'Opened', opening_float: 40, ...extra };
    await shifts.insertOne(row);
    const fields = { cash_register_id: String(row._id), lock_device_id: row.lock_device_id };
    return {
      add: data => repo.registerInOutDetail({ ...fields, ...data }),
      remove: data => repo.deleteCashInOut({ register_id: fields.cash_register_id,
        lock_device_id: fields.lock_device_id, index: 0, ...data }),
      read: () => shifts.findOne({ _id: row._id }),
    };
  }
  await t.test('lost correction response never removes the next entry or revives the original', async () => {
    const { add, remove, read } = await movementSession();
    const first = { movement_id: 'deposit-first-123', in_amount: 5 };
    const next = { movement_id: 'deposit-other-123', in_amount: 5 };
    for (const entry of [first, next]) assert.equal((await add(entry)).status, true);
    const correction = { movement_id: first.movement_id, movement_revision: 0 };
    assert.equal((await remove(correction)).status, true);
    const stale = await remove(correction);
    assert.equal(stale.statusCode, 409);
    assert.match(stale.message, /Register changed/);
    assert.deepEqual((await read()).cashInOutDetail.map(x => x.movement_id), [next.movement_id]);
    assert.equal((await remove({})).statusCode, 409);
    const repost = await add(first);
    assert.equal(repost.statusCode, 409);
    assert.match(repost.message, /Register changed/);
    const row = await read();
    assert.equal(repo._expectedCashAtClose(row), 45);
    assert.equal(row.cashMovementVoids.length, 1);
    assert.equal(row.cashMovementVoids[0].entry.movement_id, first.movement_id);
    assert.deepEqual(row.cashMovementVoids[0].actor_id, actor);
    assert.ok(row.cashMovementVoids[0].voided_at instanceof Date);
    assert.equal((await remove({ movement_revision: 1, movement_id: first.movement_id })).statusCode, 409);
    assert.equal((await remove({ movement_revision: 1, movement_id: next.movement_id })).status, true);
    assert.equal(repo._expectedCashAtClose(await read()), 40);
  });
  await t.test('legacy rows require a fresh position after concurrent corrections', async () => {
    const { remove, read } = await movementSession({ cashInOutDetail: [{ cashin_amount: 2 }, { cashin_amount: 3 }] });
    const results = await Promise.all([remove({}), remove({})]);
    assert.equal(results.filter(x => x.status).length, 1);
    assert.equal((await remove({})).statusCode, 409);
    assert.equal(repo._expectedCashAtClose(await read()), 43);
    assert.equal((await remove({ movement_revision: 1 })).status, true);
  });
  await t.test('a new deposit retains historical aggregate movements', async () => {
    const { add, read, remove } = await movementSession({ cashin_amount: 5, cashout_amount: 2 });
    assert.equal((await add({ in_amount: 1 })).status, true);
    assert.equal(repo._expectedCashAtClose(await read()), 44);
    assert.equal((await remove({})).statusCode, 409);
  });
  await t.test('an exact payout against combined funds uses minor units', async () => {
    const { add, read, remove } = await movementSession({ opening_float: 0.1 });
    assert.equal((await add({ in_amount: 0.7, out_amount: 0.8 })).status, true);
    assert.equal(repo._expectedCashAtClose(await read()), 0);
    assert.equal((await add({ out_amount: 0.01 })).statusCode, 409);
    assert.equal((await remove({ type: 'in', lock_device_id: 'wrong' })).statusCode, 409);
    assert.equal((await remove({ type: 'out' })).status, true);
    const row = await read();
    assert.equal(repo._expectedCashAtClose(row), 0.8);
    assert.equal(row.cashMovementVoids[0].type, 'out');
    assert.equal((await remove({ type: 'out', movement_revision: 1 })).statusCode, 409);
    assert.equal((await remove({ type: 'in', movement_revision: 1 })).status, true);
    assert.equal(repo._expectedCashAtClose(await read()), 0.1);
  });
});
