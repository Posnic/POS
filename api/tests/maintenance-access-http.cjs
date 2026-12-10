/* Run with node --test. Use MONGOMS_SYSTEM_BINARY for an installed MongoDB. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createMaintenanceAccess, runMaintenanceAction } = require('../../src/maintenance-access');
const BackupManager = require('../../src/backup-manager');

test('client owner controls a technical credential over the desktop API', async t => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  const mongo = await MongoMemoryServer.create();
  t.after(() => mongo.stop());
  process.env.MONGODB_URI = mongo.getUri('maintenance_test');
  await mongoose.connect(process.env.MONGODB_URI);
  t.after(() => mongoose.disconnect());
  const app = require('../app');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-http-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const manager = new BackupManager({
    userDataPath: dir, dbName: 'maintenance_test', getMongoUri: () => process.env.MONGODB_URI
  });
  const destination = fs.mkdtempSync(path.join(dir, 'owner-backups-'));
  manager.grantBackupPath(destination);
  manager.saveConfig({ path: destination });
  let updateSchedule;
  const updateService = {
    saveConfig: patch => { updateSchedule = patch; return { success: true }; },
    quitAndInstall: async () => ({ success: true })
  };
  app.locals.maintenanceAccess = createMaintenanceAccess(dir, (action, input) => {
    calls.push(action);
    return runMaintenanceAction({ manager, updateService, version: 'test' }, action, input);
  });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const id = () => new mongoose.Types.ObjectId();
  const license = id(), branch = id();
  const password = crypto.randomBytes(20).toString('hex');
  const passwordHash = await bcrypt.hash(password, 4);
  await mongoose.connection.db.collection('branches').insertOne({ _id: branch, license });
  async function account(usertype) {
    const _id = id();
    await mongoose.connection.db.collection('users').insertOne({
      _id, license, usertype, username: usertype, email: usertype + '@example.test', activate: true,
      branch_access: [{ branch_id: branch }], password: passwordHash
    });
    return jwt.sign({ id: String(_id) }, process.env.JWT_SECRET, { expiresIn: '5m' });
  }
  const owner = await account('super_admin');
  const admin = await account('admin');
  const post = (suffix, token, body = {}) => fetch(origin + '/api/maintenance/' + suffix, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const grant = { password, email: 'tech@example.test' };
  assert.equal((await fetch(origin + '/api/maintenance/panel')).status, 200);
  assert.equal((await post('owner/issue', admin, grant)).status, 403);
  assert.equal((await post('owner/issue', owner, { ...grant, password: 'incorrect' })).status, 403);
  const issued = await post('owner/issue', owner, grant);
  assert.equal(issued.status, 200);
  const { credential } = await issued.json();
  for (const route of ['sales', 'expenses', 'dashboard', 'reports', 'users', 'roles']) {
    assert.equal((await fetch(origin + '/api/' + route, { headers: { Authorization: 'Bearer ' + credential } })).status, 403);
  }
  const backup = await post('actions/backup', credential);
  assert.equal(backup.status, 200);
  assert.deepEqual(await backup.json(), { success: true });
  assert.equal(fs.readdirSync(destination).length, 1);
  const manifest = JSON.parse(fs.readFileSync(path.join(destination, fs.readdirSync(destination)[0], 'manifest.json')));
  assert.equal(manifest.dbName, 'maintenance_test');
  const schedule = await post('actions/update-schedule', credential, { frequency: 'weekly', channel: 'beta' });
  assert.equal(schedule.status, 200);
  assert.deepEqual(updateSchedule, { autoCheck: true, checkFrequency: 'weekly' });
  assert.equal((await post('owner/elevate', credential, { minutes: 15 })).status, 403);
  assert.equal((await post('actions/install-update', credential)).status, 403);
  assert.equal((await post('owner/elevate', owner, { password, minutes: 15 })).status, 200);
  assert.equal((await post('actions/install-update', credential)).status, 200);
  assert.equal((await post('owner/revoke', owner, { password })).status, 200);
  assert.equal((await post('actions/backup', credential)).status, 401);
  assert.deepEqual(calls, ['backup', 'update-schedule', 'install-update']);
});
