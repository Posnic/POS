const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const store = require('../src/credentials-store');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-credential-startup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, store.CREDENTIALS_FILE);
  const keystore = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
    decryptString: value => value.toString(),
  };
  store.write([file], { username: 'fixture', password: 'fictional-password' }, dir, keystore);
  return { dir, file, keystore };
}

function loadSetup(dir, keystore, isolated = false) {
  let databaseConnections = 0;
  const exports = {};
  const context = {
    module: { exports }, exports, __dirname: isolated ? path.join(dir, 'src') : path.resolve(__dirname, '../src'),
    console: { log() {}, warn() {}, error() {} },
    process: { env: { POSNIC_ISOLATED_SHOP: isolated ? '1' : '0', MONGODB_URI: 'mongodb://unrelated.invalid/another-shop' } },
    require(name) {
      if (name === 'electron') return { app: { isPackaged: !isolated, getPath: () => dir } };
      if (name === 'mongodb' || name.endsWith(path.join('node_modules', 'mongodb'))) {
        return { MongoClient: class { constructor() { databaseConnections++; } } };
      }
      if (name === './credentials-store') return {
        ...store, read: (paths, base) => store.read(paths, base, keystore),
      };
      return require(name);
    },
  };
  // Module initialization is inside startServer's awaited startup path.
  const run = () => vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../src/setup-mongodb.js'), 'utf8'), context
  );
  return { run, connections: () => databaseConnections, context };
}

test('lost OS key stops startup before anonymous or environment fallback and preserves files', t => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file);
  const keyBefore = fs.readFileSync(path.join(f.dir, store.KEY_FILE));
  const startup = loadSetup(f.dir, { ...f.keystore, decryptString() { throw Error('OS unwrap failed'); } });
  assert.throws(startup.run, error => {
    assert.equal(error.code, 'LOCAL_DATABASE_CREDENTIALS_UNREADABLE');
    assert.match(error.message, /Do not delete/);
    assert.match(error.message, /shop password will not fix/);
    return true;
  });
  assert.equal(startup.connections(), 0);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.deepEqual(fs.readFileSync(path.join(f.dir, store.KEY_FILE)), keyBefore);
});

test('missing key does not create a replacement while reading an encrypted installation', t => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.dir, store.KEY_FILE));
  const before = fs.readFileSync(f.file);
  assert.throws(() => store.read([f.file], f.dir, f.keystore), /key is missing/);
  assert.equal(store.hasKey(f.dir), false);
  assert.deepEqual(fs.readFileSync(f.file), before);
});

test('healthy existing installation still selects its authenticated URI', async t => {
  const f = fixture(t);
  const startup = loadSetup(f.dir, f.keystore);
  startup.run();
  const result = await startup.context.module.exports.setupMongoDB();
  assert.equal(result.needsWizard, false);
  assert.equal(result.success, true);
  assert.equal(new URL(result.mongoUri).username, 'fixture');
  assert.equal(new URL(result.mongoUri).hostname, '127.0.0.1');
});

test('a development shop reopens with its own encrypted database credentials', async t => {
  const f = fixture(t);
  const startup = loadSetup(f.dir, f.keystore, true);
  startup.run();
  const result = await startup.context.module.exports.setupMongoDB();
  assert.equal(result.needsWizard, false);
  assert.equal(result.success, true);
  assert.equal(new URL(result.mongoUri).username, 'fixture');
  assert.equal(startup.connections(), 0);
});

test('an isolated shop never searches the checkout for another shop’s credentials', t => {
  const f = fixture(t);
  const startup = loadSetup(f.dir, f.keystore, true);
  const original = startup.context.require;
  const searches = [];
  startup.context.require = name => name === './credentials-store'
    ? { read(paths, base) { searches.push([Array.from(paths), base]); return null; } }
    : original(name);
  startup.run();
  assert.deepEqual(searches, [[[f.file], f.dir]]);
});
