'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const cached = require('../src/services/counter-cache');

test('a sync refresh cannot lose a cashier reply or undo another response', async (t) => {
  const server = await MongoMemoryServer.create({
    instance: { ip: '127.0.0.1' },
    binary: process.env.MONGOMS_SYSTEM_BINARY
      ? { systemBinary: process.env.MONGOMS_SYSTEM_BINARY }
      : {},
  });
  t.after(() => server.stop());
  const client = await MongoClient.connect(server.getUri());
  try {
    const sync = client.db('training').collection('_posnic_sync');
    const bound = { tenantDb: 'posnic_t_training', deviceId: 'training', revision: 2 };
    const key = 'branch-register';
    const id = '1'.repeat(24);
    const session = '2'.repeat(24);
    const actor = '3'.repeat(24);
    const message = {
      id,
      text: 'Delivery',
      createdAt: Date.now(),
      closedAt: null,
      acknowledgedAt: null,
    };
    const scope = { _id: '__counter:2:' + key };
    const send = (store, action) =>
      cached(store, { method: 'POST', body: { id, session, action } }, bound, key, session, actor);
    const run = async (action, change, expected) => {
      await sync.replaceOne(
        scope,
        {
          ...bound,
          type: 'counter-v1',
          key,
          activeUntil: new Date(Date.now() + 120000),
          fetchedAt: new Date(Date.now() - 1000),
          messages: [message],
          responses: [],
        },
        { upsert: true }
      );
      const result = await send(
        {
          findOne: async (query) => {
            const before = await sync.findOne(query);
            await sync.updateOne(scope, { $set: change });
            return before;
          },
          updateOne: sync.updateOne.bind(sync),
        },
        action
      );
      assert.equal(result.queued, expected);
      const row = await sync.findOne(scope);
      assert.deepEqual(row.responses, expected ? [{ id, session, actor, action }] : []);
    };
    await t.test('unchanged content refreshed during an acknowledgement', () =>
      run('acknowledge', { fetchedAt: new Date() }, true)
    );
    await t.test('same timestamp, already acknowledged', () =>
      run('acknowledge', { 'messages.0.acknowledgedAt': Date.now() }, false)
    );
    await t.test('same timestamp, already closed', () =>
      run('close', { 'messages.0.closedAt': Date.now() }, false)
    );
    await t.test('different content, removed entry or expired data', async () => {
      await run('close', { 'messages.0.text': 'Replacement' }, false);
      await run('close', { messages: [] }, false);
      await run('close', { fetchedAt: new Date(Date.now() - 86401000) }, false);
    });
    await t.test(
      'Revision changes, reassignment and a future clock cannot accept a response',
      async () => {
        await run('acknowledge', { revision: 3 }, false);
        await run('close', { deviceId: 'another' }, false);
        await run('close', { fetchedAt: new Date(Date.now() + 360000) }, false);
      }
    );
    await t.test('only one concurrent response is stored', async () => {
      await run('close', { messages: [] }, false);
      await sync.updateOne(scope, { $set: { messages: [message] } });
      const answers = await Promise.all([send(sync, 'close'), send(sync, 'acknowledge')]);
      assert.equal(answers.filter((answer) => answer?.queued).length, 1);
      assert.equal((await sync.findOne(scope)).responses.length, 1);
    });
    await t.test(
      'unanswered pages skip closed, acknowledged and locally queued replies',
      async () => {
        const make = (n) => ({ ...message, id: String(n).padStart(24, '0') });
        const messages = Array.from({ length: 24 }, (_, i) => make(24 - i));
        messages[0].closedAt = Date.now();
        messages[1].acknowledgedAt = Date.now();
        await sync.updateOne(scope, {
          $set: { messages, responses: [{ id: make(22).id, action: 'close' }] },
        });
        const read = (query) => cached(sync, { method: 'GET', query }, bound, key, session, actor);
        const page = await read({ unanswered: '1' });
        assert.equal(page.messages.length, 20);
        assert.equal(page.messages[0].id, make(21).id);
        assert.equal(page.next, make(2).id);
        const last = await read({ unanswered: '1', before: page.next, session });
        assert.deepEqual(
          last.messages.map((m) => m.id),
          [make(1).id]
        );
        assert.equal(last.next, null);
        assert.equal((await read({})).messages[0].id, make(24).id);
      }
    );
    await t.test('a closed message can still be acknowledged once', async () => {
      await run('acknowledge', { 'messages.0.closedAt': Date.now() }, true);
      assert.equal(await send(sync, 'acknowledge'), null);
    });
  } finally {
    await client.close();
  }
});
