'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
process.env.NODE_ENV = 'test';
const BaseModel = require('../src/models/base.model');
const inbox = require('../src/services/counter-messages');
const { getRequestDeviceId } = require('../src/utils/device-id.util');

test('counter replies follow the local register and its current device', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    BaseModel.database = null;
    await client.close();
    await mongo.stop();
  });
  await client.connect();
  delete process.env.POSNIC_MANAGED_PROFILE;
  process.env.POSNIC_COUNTER_MESSAGES_DB = 'posnic_t_inbox';
  const db = client.db(process.env.POSNIC_COUNTER_MESSAGES_DB);
  BaseModel.database = db;
  const RegisterRepository = require('../src/repositories/register.repository');
  const branchId = new ObjectId(),
    licenseId = new ObjectId(),
    actor = new ObjectId();
  const a = new ObjectId(),
    b = new ObjectId();
  const user = { _id: actor, username: 'Training', usertype: 'staff' };
  await db.collection('branches').insertOne({
    _id: branchId,
    license: licenseId,
    cash_register_enable: true,
    register: [a, b].map((register_id) => ({ register_id })),
  });
  await db.collection('users').insertOne({
    ...user,
    license: licenseId,
    activate: true,
    branch_access: [{ branch_id: branchId }],
    registers: [a, b],
  });
  const model = { user, branchId, licenseId, getCollection: async (name) => db.collection(name) };
  const repo = new RegisterRepository(model);
  const req = (device) => ({
    user,
    headers: { 'x-device-id': device },
    tenantContext: { validated: true, branchId, licenseId },
  });
  const open = async (id, device) => {
    const result = await repo.registeraddInsert({
      register_Id: String(id),
      register_name: 'Training',
      opening_float: '40',
      lock_device_id: getRequestDeviceId(req(device)),
    });
    assert.equal(result.status, true, result.message);
    return String(result.data);
  };
  const first = await open(a, 'north');
  const second = await open(b, 'south');
  assert.notEqual(first, second);
  const messages = db.collection('counter_messages');
  const send = async (...ids) =>
    String(
      (
        await messages.insertOne({
          text: 'Training notice',
          createdAt: new Date(),
          recipients: ids.map((id) => ({ key: branchId + '-' + id })),
        })
      ).insertedId
    );
  const shared = await send(a, b);
  const onlyA = await send(a);
  const read = (device, query = {}) => inbox(model, { ...req(device), method: 'GET', query });
  const reply = (device, session, id, action = 'acknowledge') =>
    inbox(model, { ...req(device), method: 'POST', body: { session, id, action } });
  assert.deepEqual(await read('north', { pending: '1' }), { session: first, pending: 2 });
  assert.deepEqual(
    (await read('south')).messages.map((m) => m.id),
    [shared]
  );
  assert.equal(await read('south', { session: first }), null);
  const deliver = (device, session, ids) =>
    inbox(model, { ...req(device), method: 'POST', body: { session, ids, action: 'deliver' } });
  assert.equal(await deliver('north', second, [shared]), null);
  assert.equal(await deliver('north', first, [shared, null]), null);
  assert.equal(await deliver('north', first, Array(21).fill(shared)), null);
  assert.equal(
    (await read('north')).messages.every((m) => m.confirmDelivery),
    true
  );
  const targets = async () => (await messages.findOne({ _id: new ObjectId(shared) })).recipients;
  assert.equal((await targets())[0].deliveredAt, undefined);
  assert.deepEqual(await deliver('north', first, [shared, onlyA]), { received: true });
  const initial = await targets();
  assert.ok(initial[0].deliveredAt instanceof Date);
  assert.equal(initial[1].deliveredAt, undefined);
  await deliver('north', first, [shared]);
  assert.deepEqual(await targets(), initial);
  assert.equal(
    (await read('north')).messages.some((m) => m.confirmDelivery),
    false
  );
  assert.equal((await read('south')).messages[0].confirmDelivery, true);
  assert.deepEqual(await read('north', { pending: '1' }), { session: first, pending: 2 });
  assert.deepEqual(await reply('south', second, onlyA), { recorded: false });
  assert.equal(await reply('south', first, shared), null);
  const replies = await Promise.all([reply('north', first, shared), reply('north', first, shared)]);
  assert.equal(replies.filter((x) => x.recorded).length, 1);
  assert.deepEqual(await read('south', { pending: '1' }), { session: second, pending: 1 });
  assert.deepEqual(await reply('south', second, shared, 'close'), { recorded: true });
  assert.equal((await read('south', { pending: '1' })).pending, 0);
  assert.deepEqual((await read('south', { unanswered: '1' })).messages, []);
  assert.deepEqual(
    (await read('north', { unanswered: '1' })).messages.map((m) => m.id),
    [onlyA]
  );
  assert.equal(await read('north', { unanswered: '1', session: second }), null);
  assert.equal((await read('south')).messages[0].id, shared);
  const saved = await messages.findOne({ _id: new ObjectId(shared) });
  assert.equal(saved.recipients[0].acknowledgedSession, first);
  assert.equal(saved.recipients[1].closedSession, second);
  assert.equal(saved.recipients[1].acknowledgedAt, undefined);
  assert.equal(await open(a, 'replacement'), first);
  assert.equal(await read('north'), null);
  assert.equal(await reply('north', first, onlyA), null);
  assert.deepEqual(await read('replacement', { pending: '1' }), { session: first, pending: 1 });
  await db.collection('users').updateOne({ _id: actor }, { $set: { registers: [b] } });
  assert.equal(await read('replacement'), null);
  assert.equal(await reply('replacement', first, onlyA), null);
  assert.equal((await read('south')).session, second);
  await db
    .collection('cashregister')
    .updateOne({ _id: new ObjectId(second) }, { $set: { '_syncMeta.src': 'remote' } });
  assert.equal(await read('south'), null);
});
