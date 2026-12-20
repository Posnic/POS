'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { openWizard } = require('../../scripts/setup-server');
const core = require('../../scripts/setup-database');
const { randomBytes } = require('node:crypto');
const secret = () => randomBytes(10).toString('hex');
test('local setup workflow', async (t) => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  const client = await MongoClient.connect(mongo.getUri());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-first-'));
  const children = [];
  t.after(async () => {
    for (const s of children) {
      s.close();
      s.closeAllConnections();
    }
    await client.close();
    await mongo.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const owner = { name: 'Test Owner', email: 'operator@example.test', password: secret() };
  const shop = {
    shop: 'Fixture Market',
    country: 'India',
    zone: 'Asia/Kolkata',
    currency: 'INR',
    lang: 'Français',
    demo: false,
  };
  const folder = () => fs.mkdtempSync(path.join(root, 'case-'));
  const address = (db, mode = 'new') => ({
    db,
    mode,
    host: '127.0.0.1',
    port: new URL(mongo.getUri()).port,
  });
  async function launch(dir = folder(), start = async () => true) {
    const { server, code } = await openWizard({ folder: dir, port: 0, start });
    children.push(server);
    const origin = 'http://127.0.0.1:' + server.address().port;
    let token = '';
    async function post(op, body = {}, from = origin) {
      const res = await fetch(origin + '/setup/' + op, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: from,
          'X-Setup': token,
          Connection: 'close',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      assert(!JSON.stringify(data).includes(owner.password));
      return { status: res.status, ...data };
    }
    assert.equal((await post('test', address('other'))).status, 403);
    assert.equal((await post('unlock', { code }, 'https://example.invalid')).status, 403);
    const entry = await post('unlock', { code });
    if (entry.status === 200) token = entry.session;
    return { dir, post, entry, server };
  }
  const snapshot = async (db) =>
    JSON.stringify(
      await Promise.all(
        (await db.listCollections().toArray()).map((c) => db.collection(c.name).find().toArray()),
      ),
    );
  await t.test('invalid, missing, unreachable and nonempty targets fail safely', async () => {
    const { post } = await launch();
    assert.equal((await post('test', address('missing', 'existing'))).status, 400);
    assert.equal((await post('test', address('admin'))).status, 400);
    assert.match((await post('test', { ...address('bad'), port: '1' })).message, /reach MongoDB/);
    for (const [name, collection] of [
      ['foreign', 'invoices'],
      ['partial', 'items'],
      ['locked', 'source_setup'],
    ]) {
      const db = client.db(name);
      await db.collection(collection).insertOne({ fixture: true });
      const before = await snapshot(db);
      assert.equal((await post('test', address(name, 'existing'))).status, 400);
      assert.ok(before === (await snapshot(db)));
    }
  });
  await t.test(
    'login-first migration ledger alone is safe, unexpected rows and partial state stop setup',
    async () => {
      const { runMigrations } = require('../src/db/migrations');
      const registry = require('../src/db/migrations/index.js');
      const db = client.db('loginfirst');
      await runMigrations(db, registry);
      for (const n of [
        'business_inbox',
        'business_notification_preferences',
        'cashregister',
        'pos_search_history',
        'items',
        'receivings',
        'variants',
        'customers',
        'users',
        'sales',
        'activitylogs',
        'branches',
        'categories',
        'invoices',
        'purchase_orders',
        'quotes',
        'suppliers',
      ]) {
        if (!(await db.listCollections({ name: n }).hasNext())) await db.createCollection(n);
      }
      const { post } = await launch();
      const before = await snapshot(db);
      const probe = () => post('test', address('loginfirst', 'existing'));
      assert.equal((await probe()).status, 200);
      assert.ok(before === (await snapshot(db)));
      for (const name of ['ask_posnic_conversations', 'ask_posnic_feedback']) {
        if (!(await db.listCollections({ name }).hasNext())) await db.createCollection(name);
        assert.equal((await probe()).status, 200);
        const marker = await db.collection(name).insertOne({ fixture: true });
        assert.equal((await probe()).status, 400);
        await db.collection(name).deleteOne({ _id: marker.insertedId });
      }
      await db.createCollection('unrelated_empty');
      assert.equal((await probe()).status, 400);
      await db.collection('unrelated_empty').drop();
      const ledger = db.collection('schema_migrations');
      const first = await ledger.findOne({});
      await ledger.deleteOne({ _id: first._id });
      assert.equal((await probe()).status, 400);
      await ledger.insertOne({ ...first, description: 'unrecognized' });
      assert.equal((await probe()).status, 400);
      await ledger.replaceOne({ _id: first._id }, first);
      await ledger.insertOne({ ...first, _id: 'future' });
      assert.equal((await probe()).status, 400);
      await ledger.deleteOne({ _id: 'future' });
      assert.equal((await probe()).status, 200);
      assert.equal((await post('owner', owner)).status, 200);
      await db.collection('sales').insertOne({ fixture: true });
      const changed = await snapshot(db);
      assert.equal((await post('install', shop)).status, 400);
      assert.equal((await probe()).status, 400);
      assert.ok(changed === (await snapshot(db)));
    },
  );
  for (const demo of [false, true])
    await t.test(
      demo ? 'empty database and product samples' : 'new clean shop and concurrent commit',
      async () => {
        const name = demo ? 'empty' : 'clean',
          db = client.db(name);
        if (demo) await db.createCollection('customers');
        const { post, dir } = await launch();
        const before = await snapshot(db);
        const checked = await post('test', address(name, demo ? 'existing' : 'new'));
        assert.equal(checked.status, 200, checked.message);
        assert.equal(checked.existing, false);
        assert.equal((await post('owner', owner)).status, 200);
        assert.ok(before === (await snapshot(db)));
        assert.equal((await post('install', { ...shop, demo, zone: 'Bad/Zone' })).status, 400);
        const results = await Promise.all([
          post('install', { ...shop, demo }),
          post('install', { ...shop, demo }),
        ]);
        assert.deepEqual(
          results.map((r) => r.status).sort(),
          [200, 409],
          results.map((r) => r.message).join(' '),
        );
        const record = await core.inspect(db);
        assert.equal(record.owner.firstname, owner.name);
        assert.equal(record.owner.preferredLanguage, 'fr');
        assert.equal(record.branch.time_zone, shop.zone);
        assert.equal(await db.collection('users').countDocuments(), 1);
        assert.equal(await db.collection('branches').countDocuments(), 1);
        assert.equal((await db.collection('items').countDocuments()) > 0, demo);
        assert.equal(await db.collection('sales').countDocuments(), 0);
        assert.equal(await db.collection('purchases').countDocuments(), 0);
        assert.throws(() => core.config(dir), /already complete/);
        const beforeRepeat = await snapshot(db);
        await assert.rejects(launch(dir), /already complete/);
        assert.ok(beforeRepeat === (await snapshot(db)));
        const current = fs.readFileSync(path.join(dir, '.env'), 'utf8');
        assert(!current.includes(owner.password));
        const copy = folder(),
          saved = path.join(copy, '.env');
        fs.writeFileSync(saved, current.replace('POSNIC_SETUP_COMPLETE=1', 'EXAMPLE=keep'), {
          mode: 0o600,
        });
        // A previous installation may already contain completed sales and additional staff.
        await db.collection('sales').insertOne({
          license: record.owner.license,
          branch_id: record.branch._id,
          sale_no: 'FIXTURE-SAVED',
          payment_status: 'Paid',
          sales_total: 25.25,
        });
        await db.collection('users').insertOne({
          license: record.owner.license,
          usertype: 'cashier',
          activate: false,
          email: 'staff@example.test',
        });
        const retained = await snapshot(db);
        const reconnect = await launch(copy);
        assert.equal((await reconnect.post('test', { mode: 'saved' })).existing, true);
        assert.equal((await reconnect.post('owner', { ...owner, password: secret() })).status, 400);
        assert.equal((await reconnect.post('install')).status, 400);
        assert.equal((await reconnect.post('owner', owner)).status, 200);
        assert.equal((await reconnect.post('install')).status, 200);
        await assert.rejects(launch(copy), /already complete/);
        assert.ok(retained === (await snapshot(db)));
        assert.ok(fs.readFileSync(saved, 'utf8').includes('EXAMPLE=keep'));
        assert.ok(
          fs.readFileSync(saved + '.setup-backup', 'utf8') ===
            current.replace('POSNIC_SETUP_COMPLETE=1', 'EXAMPLE=keep'),
        );
        await db.collection('branches').updateOne({}, { $set: { source_setup_version: '999' } });
        await assert.rejects(core.inspect(db), /version differs/);
      },
    );
  await t.test('failed service launch closes setup and retains the completed shop', async () => {
    const dir = folder();
    const { post, server } = await launch(dir, async () => {
      throw Error('synthetic launch failure');
    });
    assert.equal((await post('test', address('startup'))).status, 200);
    assert.equal((await post('owner', owner)).status, 200);
    const result = await post('install', shop);
    assert.equal(result.status, 200);
    assert.equal(result.ready, false);
    assert.equal(server.listening, false);
    const original = core.read(path.join(dir, '.env'));
    await assert.rejects(launch(dir), /already complete/);
    assert.ok(core.read(path.join(dir, '.env')) === original);
    const db = client.db('startup');
    assert.equal(await db.collection('users').countDocuments(), 1);
    assert.equal(await db.collection('branches').countDocuments(), 1);
  });
  await t.test(
    'interrupted branch write retains the first owner and prevents another attempt',
    async () => {
      const repo = require('../src/repositories/install.repository');
      const original = repo.prototype.insertBranch;
      const db = client.db('paused'),
        first = await launch();
      assert.equal((await first.post('test', address('paused'))).status, 200);
      assert.equal((await first.post('owner', owner)).status, 200);
      const log = console.error;
      try {
        console.error = () => {};
        repo.prototype.insertBranch = async () => {
          throw Error('synthetic interruption');
        };
        assert.equal((await first.post('install', shop)).status, 400);
      } finally {
        repo.prototype.insertBranch = original;
        console.error = log;
      }
      assert.equal(await db.collection('users').countDocuments(), 1);
      assert.equal(await db.collection('branches').countDocuments(), 0);
      assert.equal(await db.collection('source_setup').countDocuments(), 1);
      assert(!fs.existsSync(path.join(first.dir, '.env')));
      const before = await snapshot(db),
        again = await launch();
      assert.equal((await again.post('test', address('paused', 'existing'))).status, 400);
      assert.equal((await first.post('install', shop)).status, 400);
      assert.ok(before === (await snapshot(db)));
    },
  );
  await t.test(
    'unwritable path and interrupted configuration replacement preserve original',
    () => {
      const dir = folder(),
        file = path.join(dir, '.env');
      fs.writeFileSync(file, '', { mode: 0o600 });
      assert.throws(() => core.config(dir), /Preserve/);
      fs.unlinkSync(file);
      const cfg = core.config(dir);
      const originalRename = fs.renameSync;
      try {
        fs.renameSync = () => {
          throw Error('write interrupted');
        };
        assert.throws(() => core.save(cfg, mongo.getUri('newshop')), /interrupted/);
      } finally {
        fs.renameSync = originalRename;
      }
      assert(!fs.existsSync(file));
      core.save(cfg, mongo.getUri('newshop'));
      assert.throws(() => core.config(dir), /already complete/);
      const copied = path.join(dir, 'config-link');
      fs.linkSync(file, copied);
      try {
        assert.throws(() => core.read(file), /Preserve/);
      } finally {
        fs.unlinkSync(copied);
      }
      assert.ok(core.read(file));
      const orig = fs.openSync;
      const noWrite = folder();
      try {
        fs.openSync = (file, flags, ...rest) => {
          if (typeof flags === 'number' && !(flags & fs.constants.O_CREAT)) return orig(file, flags, ...rest);
          throw Error('denied');
        };
        assert.throws(() => core.config(noWrite), /not writable/);
      } finally {
        fs.openSync = orig;
      }
    },
  );
});
