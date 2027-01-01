'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { openSandboxOAuth } = require('../examples/extensions/quickbooks-sandbox-oauth.cjs');

test('same supervisor reads wait for the local grant write acknowledgement', async () => {
  const { openVault } = require('../examples/extensions/quickbooks-sandbox-vault.cjs');
  let row, acknowledge, committed;
  const visible = new Promise(resolve => { committed = resolve; });
  const records = {
    async findOne() { return row; },
    async insertOne(value) {
      row = value;
      committed();
      await new Promise(resolve => { acknowledge = resolve; });
    },
  };
  const db = { databaseName: 'quickbooks_sandbox', collection: () => records };
  const vault = await openVault({ db, key: randomBytes(32) }, { realmId: 'demo' }, 'fixture', 'local');
  const saving = vault.save({ status: 'active' });
  await visible;
  const pending = Promise.allSettled(Array.from({ length: 8 }, () => vault.current()));
  await new Promise(resolve => setImmediate(resolve));
  acknowledge();
  await saving;
  for (const result of await pending) assert.equal(result.status, 'fulfilled');
  // A change made by a different supervisor still invalidates this instance.
  row = null;
  await assert.rejects(vault.current(), /storage unavailable/);
});

test('encrypted sandbox grants survive restart without replaying refresh or restoring revoked access', {
  skip: !process.env.MONGOMS_SYSTEM_BINARY, timeout: 45000,
}, async t => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient } = require('mongodb');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('quickbooks_sandbox'), key = randomBytes(32);
  const records = db.collection('sandbox_oauth_grants');
  const binding = { extensionId:'example.quickbooks-sandbox', packageDigest:'a'.repeat(64),
    license:'1'.repeat(24), branchId:'2'.repeat(24), userId:'3'.repeat(24),
    shop:'demo-shop', company:'demo-company', realmId:'123456' };
  const redirectUri = 'https://supervisor.example.test/quickbooks/callback';
  const session = 'synthetic-owner-session';
  let allowed = true, time = 1000000, revokeFails = true, loseReply = false;
  const calls = [];
  const config = { binding, clientId:'fixture', clientSecret:'secret-only', redirectUri,
    assertAccess:async () => allowed, now:() => time,
    fetcher:async (url, init) => {
      calls.push(init.body);
      if (url.endsWith('revoke')) return new Response('', {status:revokeFails ? 503 : 200});
      if (loseReply) throw Error('lost');
      return Response.json({ access_token:'synthetic-access-' + calls.length,
        refresh_token:'synthetic-refresh-' + calls.length + '-' + 'x'.repeat(400),
        token_type:'bearer', expires_in:3600, x_refresh_token_expires_in:8640000 });
    },
  };
  const open = () => openSandboxOAuth(config, {db,key});
  const connect = async service => {
    const url = new URL(await service.begin(session));
    await service.complete(session, redirectUri + '?code=sample&realmId=123456&state=' +
      url.searchParams.get('state'));
  };
  const ensure = service => service.assertAccess(binding, 'sandbox.export');
  const candidates = await Promise.all([open(), open()]);
  const starts = await Promise.allSettled(candidates.map(connect));
  assert.equal(starts.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(calls.length, 1);
  const first = candidates[starts.findIndex(r => r.status === 'fulfilled')];
  const row = await records.findOne();
  assert.deepEqual(Object.keys(row).sort(), ['_id','nonce','payload','tag']);
  assert.doesNotMatch(JSON.stringify(row), /synthetic-|demo-shop|secret-only|demo-company/);
  await assert.rejects(openSandboxOAuth(config, {db,key:randomBytes(32)}), /storage unavailable/);
  await assert.rejects(openSandboxOAuth(config, {db:client.db('practice'),key}));
  for (const field of ['userId','branchId','license','company','shop','packageDigest'])
    await assert.rejects(openSandboxOAuth({...config, binding:{...binding,
      [field]:'b'.repeat(binding[field].length)}}, {db,key}), /storage unavailable/);
  await records.updateOne({}, { $set:{ tag:Buffer.alloc(16).toString('base64') } });
  await assert.rejects(open(), /storage unavailable/);
  await records.replaceOne({}, row);
  const second = await open();
  assert.throws(second.authorization);
  allowed = false;
  await assert.rejects(ensure(second));
  assert.throws(second.authorization);
  allowed = true;
  await ensure(second);
  assert.equal(second.authorization().accessToken, 'synthetic-access-1');
  assert.equal(calls.length, 1);

  time += 3550000;
  const concurrent = await Promise.allSettled([ensure(first), ensure(second)]);
  assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(calls.length, 2);
  const stale = concurrent[0].status === 'fulfilled' ? second : first;
  await assert.rejects(ensure(stale));
  assert.throws(stale.authorization);
  await assert.rejects(stale.disconnect());
  assert.equal(calls.length, 2);
  const third = await open();
  await ensure(third);
  assert.equal(third.authorization().accessToken, 'synthetic-access-2');
  time += 3550000;
  await Promise.all(Array.from({length:8}, () => ensure(third)));
  assert.equal(calls.length, 3);
  assert.match(new URLSearchParams(calls[2]).get('refresh_token'), /^synthetic-refresh-2-/);
  await assert.rejects(third.disconnect());
  const fourth = await open();
  await assert.rejects(ensure(fourth));
  await assert.rejects(fourth.begin(session));
  assert.throws(fourth.authorization);
  revokeFails = false;
  await fourth.disconnect();
  assert.equal(calls[3], calls[4]);
  assert.match(JSON.parse(calls[4]).token, /^synthetic-refresh-3-/);
  assert.equal(await records.countDocuments(), 0);

  // Simulate a supervisor loss after the provider accepts a refresh but
  // before the replacement is written. A second process sees revoke-only.
  const interrupted = await open();
  await connect(interrupted);
  time += 3550000;
  const originalFetcher = config.fetcher;
  let inFlight, resume;
  const blocked = new Promise(resolve => { inFlight = resolve; });
  const held = await openSandboxOAuth({ ...config, fetcher:async (...args) => {
    const result = await originalFetcher(...args);
    if (args[0].endsWith('revoke')) return result;
    inFlight();
    await new Promise(resolve => { resume = resolve; });
    return result;
  } }, {db,key});
  const refreshing = ensure(held);
  await blocked;
  const during = await open();
  await assert.rejects(ensure(during));
  await assert.rejects(during.begin(session));
  assert.throws(during.authorization);
  assert.equal(calls.length, 7);
  resume();
  await refreshing;
  await assert.rejects(during.disconnect());
  await held.disconnect();
  assert.equal(await records.countDocuments(), 0);
  const fifth = await open();
  await connect(fifth);
  time += 3550000;
  loseReply = true;
  await assert.rejects(ensure(fifth));
  const recovered = await open();
  await assert.rejects(ensure(recovered));
  assert.equal(calls.length, 10);
  await recovered.disconnect();
  assert.equal(await records.countDocuments(), 0);
});
