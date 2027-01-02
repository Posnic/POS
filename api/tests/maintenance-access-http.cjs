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
  const db = mongoose.connection.db;
  const other = id(), external = id(), otherLicense = id();
  await db.collection('branches').insertMany([{ _id: other, license }, { _id: external, license: otherLicense }]);
  const staffId = id(), shared = id(), outsider = id();
  await db.collection('users').insertMany([
    { _id: staffId, license, usertype: 'cashier', firstname: 'Local', branch_access: [{ branch_id: branch }] },
    { _id: shared, license, usertype: 'cashier', firstname: 'Shared', branch_access: [{ branch_id: branch }, { branch_id: other }] },
    { _id: outsider, license: otherLicense, usertype: 'cashier', firstname: 'Other', branch_access: [{ branch_id: external }] }
  ]);
  const branchPost = (path, token, body = {}) => fetch(origin + '/api/branch-administration/' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const branchGrant = { email: 'manager@example.test', password };
  const apiRequest = (path, method = 'GET', body) => fetch(origin + '/api/' + path, {
    method, headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  assert.equal((await apiRequest('branches/' + other)).status, 404);
  assert.equal((await apiRequest('branches/exportBranches', 'POST', [String(other)])).status, 403);
  assert.equal((await apiRequest('roles', 'POST', { name: 'Company role' })).status, 403);
  assert.equal((await apiRequest('users/getUserDetails?id=' + outsider)).status, 404);
  assert.equal((await apiRequest('users/getUserDetails?id=' + shared)).status, 404);
  assert.equal((await apiRequest('users/getUserDetails?id=' + staffId)).status, 200);
  const staffExport = await apiRequest('users/exportUsers', 'POST', [String(staffId), String(outsider)]);
  assert.equal(staffExport.status, 200);
  assert.deepEqual((await staffExport.json()).data.map(row => String(row._id)), [String(staffId)]);
  const issue = 'owner/' + branch + '/issue';
  assert.equal((await branchPost(issue, admin, branchGrant)).status, 403);
  assert.equal((await branchPost('owner/' + external + '/issue', owner, branchGrant)).status, 403);
  const issuedBranch = await branchPost(issue, owner, branchGrant);
  assert.equal(issuedBranch.status, 200);
  const { credential: branchKey, role } = await issuedBranch.json();
  assert.equal(role, 'branch_admin');
  assert.equal((await branchPost('actions/owner', branchKey)).status, 403);
  assert.equal((await branchPost('actions/view', owner)).status, 403);
  const ownerBranches = await fetch(origin + '/api/branches/getBranchList', { headers: { Authorization: 'Bearer ' + owner } });
  assert.deepEqual(new Set((await ownerBranches.json()).data.map(row => row.id)), new Set([String(branch), String(other)]));
  const view = await (await branchPost('actions/view', branchKey, { branch: other })).json();
  assert.equal(view.branch._id, String(branch));
  assert.deepEqual(view.staff.map(row => row._id), [String(staffId)]);
  assert.equal((await branchPost('actions/staff', branchKey, { id: String(shared), first: 'x', last: '', active: true, registers: [] })).status, 403);
  assert.equal((await branchPost('actions/staff', branchKey, { id: String(outsider), first: 'x', last: '', active: true, registers: [] })).status, 403);
  assert.equal((await branchPost('actions/staff', branchKey, { id: String(staffId), first: 'Local staff', last: '', active: true, registers: [] })).status, 200);
  assert.equal((await branchPost('actions/register', branchKey, { name: 'Front' })).status, 200);
  assert.equal((await branchPost('actions/register', branchKey, { name: 'Front' })).status, 400);
  const register = (await db.collection('branches').findOne({ _id: branch })).register[0].register_id;
  const staffEdit = { id: String(staffId), first: 'Local', last: 'Cashier', active: false, registers: [String(register)] };
  assert.equal((await branchPost('actions/staff', branchKey, { ...staffEdit, registers: [String(id())] })).status, 400);
  assert.equal((await branchPost('actions/staff', branchKey, staffEdit)).status, 200);
  const changed = await db.collection('users').findOne({ _id: staffId });
  assert.equal(changed.activate, false);
  assert.equal(String(changed.registers[0].register_id), String(register));
  assert.equal((await branchPost('actions/settings', branchKey, { address: 'Front counter', phone: '0123', branch: other })).status, 200);
  assert.equal((await db.collection('branches').findOne({ _id: other })).printing_address, undefined);
  assert.equal((await branchPost('actions/sales-summary', branchKey)).status, 403);
  for (const path of ['sales', 'roles', 'users', 'branches', 'reports', 'maintenance/actions/backup']) {
    assert.equal((await fetch(origin + '/api/' + path, { headers: { Authorization: 'Bearer ' + branchKey } })).status, 403);
  }
  const replaced = await branchPost(issue, owner, { ...branchGrant, financials: true });
  const newKey = (await replaced.json()).credential;
  assert.equal((await branchPost('actions/view', branchKey)).status, 403);
  await db.collection('sales').insertMany([branch, other, external].map((bid, i) => ({
    license: i === 2 ? otherLicense : license, branch_id: bid, date: new Date(), sale_process: 'Add', sales_total: 25
  })));
  assert.deepEqual(await (await branchPost('actions/sales-summary', newKey)).json(), { count: 1, amount: 25 });
  assert.equal((await branchPost('owner/' + branch + '/revoke', owner, branchGrant)).status, 200);
  assert.equal((await branchPost('actions/view', newKey)).status, 403);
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
