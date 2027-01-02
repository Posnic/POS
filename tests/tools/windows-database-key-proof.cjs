// Run with Node, POSNIC_TEST_ELECTRON, POSNIC_TEST_MONGOD and
// POSNIC_TEST_MONGO_DRIVER set to local test binaries/modules. Creates only a
// new fictional database under TEMP; does not change Windows credentials.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const store = require('../../src/credentials-store');
const password = 'FictionalDatabaseTest_123';

async function electronStage() {
  const { app, safeStorage } = require('electron');
  const [stage, base, port] = process.argv.slice(2);
  assert.ok(path.basename(base).startsWith('posnic-key-proof-'));
  assert.equal(fs.readFileSync(path.join(base, 'fixture-marker'), 'utf8'), 'fictional-only');
  app.setPath('userData', base);
  await app.whenReady();
  try {
    const file = path.join(base, store.CREDENTIALS_FILE);
    if (stage === 'write') {
      store.write([file], { username: 'fixture_service', password,
        uri: `mongodb://127.0.0.1:${port}/PosnicPro?authSource=admin` }, base, safeStorage);
      assert.equal(JSON.parse(fs.readFileSync(path.join(base, store.KEY_FILE))).scheme, 'safeStorage');
      assert.ok(fs.existsSync(path.join(base, '.database-key.windows.json')));
    }
    const credentials = store.read([file], base, safeStorage);
    assert.equal(credentials.password, password);
    const { MongoClient } = require(process.env.POSNIC_TEST_MONGO_DRIVER);
    const client = new MongoClient(credentials.uri);
    try {
      await client.connect();
      assert.equal((await client.db().collection('users').findOne({ _id: 'owner' })).password, 'unchanged-owner-password-hash');
      assert.equal((await client.db().collection('sales').findOne({ _id: 'sale' })).total, 19);
      assert.equal((await client.db().collection('products').findOne({ _id: 'item' })).stock, 3);
    } finally { await client.close(); }
    fs.writeFileSync(path.join(base, stage + '-passed.json'), JSON.stringify({ authenticated: true, ownerPasswordUnchanged: true, recordsUnchanged: true, realSafeStorage: true }));
    app.exit(0);
  } catch (error) { console.error(error.message); app.exit(1); }
}

async function proof() {
  const { MongoClient } = require(process.env.POSNIC_TEST_MONGO_DRIVER);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-key-proof-'));
  fs.writeFileSync(path.join(base, 'fixture-marker'), 'fictional-only');
  const data = path.join(base, 'data'); fs.mkdirSync(data);
  const server = require('node:net').createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve));
  async function start(auth) {
    const args = ['--dbpath', data, '--bind_ip', '127.0.0.1', '--port', String(port), '--logpath', path.join(base, 'mongo.log'), '--logappend'];
    if (auth) args.push('--auth');
    const child = spawn(process.env.POSNIC_TEST_MONGOD, args, { windowsHide: true, stdio: 'ignore' });
    const client = new MongoClient(`mongodb://127.0.0.1:${port}/admin`, { serverSelectionTimeoutMS: 500,
      ...(auth ? { auth: { username: 'fixture_service', password }, authSource: 'admin' } : {}) });
    for (let i = 0; i < 60; i++) {
      try { await client.connect(); await client.db().command({ ping: 1 }); return { child, client }; }
      catch { if (child.exitCode !== null) throw Error('MongoDB exited'); await wait(250); }
    }
    child.kill(); await client.close(); throw Error('MongoDB readiness timed out');
  }
  async function stop(run) {
    try { await run.client.db('admin').command({ shutdown: 1 }); } catch {}
    await run.client.close();
    for (let i = 0; i < 100 && run.child.exitCode === null; i++) await wait(100);
    if (run.child.exitCode === null) { run.child.kill(); throw Error('MongoDB did not stop'); }
  }
  async function stage(name) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(process.env.POSNIC_TEST_ELECTRON, [__filename, name, base, String(port)], { env, windowsHide: true, stdio: 'ignore' });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    assert.equal(code, 0, name + ' Electron process');
    assert.equal(JSON.parse(fs.readFileSync(path.join(base, name + '-passed.json'))).authenticated, true);
  }
  let run = await start(false);
  try {
    await run.client.db().command({ createUser: 'fixture_service', pwd: password, roles: [{ role: 'root', db: 'admin' }] });
    await run.client.db('PosnicPro').collection('users').insertOne({ _id: 'owner', password: 'unchanged-owner-password-hash' });
    await run.client.db('PosnicPro').collection('sales').insertOne({ _id: 'sale', total: 19 });
    await run.client.db('PosnicPro').collection('products').insertOne({ _id: 'item', stock: 3 });
  } finally { await stop(run); }
  run = await start(true);
  try { await stage('write'); } finally { await stop(run); }
  const original = fs.readFileSync(path.join(base, store.CREDENTIALS_FILE));
  // Simulate loss of the old user-bound key, not a real OS password change.
  fs.writeFileSync(path.join(base, store.KEY_FILE), JSON.stringify({ v: 1, scheme: 'safeStorage', value: Buffer.from('unavailable-old-windows-key').toString('base64') }));
  run = await start(true);
  try { await stage('read-after-key-loss'); } finally { await stop(run); }
  assert.deepEqual(fs.readFileSync(path.join(base, store.CREDENTIALS_FILE)), original);
  console.log('PASS: separate real Electron processes and authenticated MongoDB restart after simulated user-key loss; unchanged database credential, owner password, sale and stock. ' + base);
}

if (process.versions.electron) electronStage().catch(error => { console.error(error.message); require('electron').app.exit(1); });
else proof().catch(error => { console.error(error); process.exitCode = 1; });
