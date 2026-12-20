'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const bcrypt = require('bcryptjs');

test('local source installer provisions one owner and preserves an existing shop', async (t) => {
  const mongo = await MongoMemoryServer.create();
  t.after(() => mongo.stop());
  const client = await MongoClient.connect(mongo.getUri());
  t.after(() => client.close());
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'posnic-first-shop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.mkdir(path.join(root, 'api'));
  const api = path.resolve(__dirname, '..');
  for (const name of ['node_modules', 'src']) {
    await fs.symlink(path.join(api, name), path.join(root, 'api', name), 'junction');
  }
  await fs.copyFile(path.join(api, 'package.json'), path.join(root, 'api/package.json'));
  const script = path.join(root, 'scripts/setup-shop.js');
  await fs.copyFile(path.resolve(api, '../scripts/setup-shop.js'), script);
  const cred = path.join(root, 'owner.txt');
  const configure = (uri) => fs.writeFile(path.join(root, 'api/.env'), 'MONGODB_URI=' + uri);
  const env = { ...process.env };
  delete env.MONGODB_URI;
  async function install(email, file = cred, args = []) {
    const proc = spawn(
      process.execPath,
      [...args, script, '--credentials-file', file, 'Source shop', email, 'USD'],
      { env, cwd: root, windowsHide: true }
    );
    let log = '';
    proc.stdout.on('data', (chunk) => {
      log += chunk;
    });
    proc.stderr.on('data', (chunk) => {
      log += chunk;
    });
    const code = await new Promise((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', resolve);
    });
    return { code, log };
  }
  await configure(mongo.getUri('empty'));
  const db = client.db('empty');
  const runs = await Promise.all([
    install('first@example.invalid'),
    install('second@example.invalid'),
  ]);
  assert.ok(runs.some((r) => r.code === 0));
  const users = await db.collection('users').find({}).toArray();
  assert.equal(users.length, 1);
  assert.equal(users[0].usertype, 'super_admin');
  assert.equal(await db.collection('branches').countDocuments(), 1);
  const branch = await db.collection('branches').findOne();
  assert.equal(String(users[0].license), String(branch.license));
  assert.equal(String(users[0].branch_access[0].branch_id), String(branch._id));
  for (const name of ['items', 'sales'])
    assert.equal(await db.collection(name).countDocuments(), 0);
  const saved = await fs.readFile(cred, 'utf8');
  const password = saved.match(/^Initial password: ([\w-]{20})$/m)[1];
  assert.ok(saved.includes(users[0].email));
  assert.ok(await bcrypt.compare(Buffer.from(password).toString('base64'), users[0].password));
  for (const run of runs) assert.equal(run.log.includes(password), false);
  if (process.platform !== 'win32') assert.equal((await fs.stat(cred)).mode & 0o777, 0o600);
  const again = await install('other@example.invalid');
  assert.equal(again.code, 0);
  assert.equal(await fs.readFile(cred, 'utf8'), saved);
  assert.deepEqual(await db.collection('users').find({}).toArray(), users);
  // Verify the new installation-owner check against the actual provisioned
  // hash and a distinct working employee credential in the same branch.
  const mongoose = require('mongoose');
  await mongoose.connect(mongo.getUri('empty'), { autoIndex: false });
  t.after(() => mongoose.disconnect());
  const confirmOwner = require('../src/middleware/confirm-installation-owner');
  const employeePassword = require('node:crypto').randomBytes(15).toString('base64url');
  const employee = {
    email: 'staff@example.invalid', username: 'staff', usertype: 'user',
    password: await bcrypt.hash(Buffer.from(employeePassword).toString('base64'), 10),
    activate: true, isActive: true, access: { sales: { read: true } },
    license: branch.license, branch_access: users[0].branch_access,
  };
  await db.collection('users').insertOne(employee);
  const owner = await confirmOwner({ user: users[0], body: { password } });
  assert.ok(owner._id.equals(users[0]._id));
  assert.equal(await owner.correctPassword(employeePassword, employee.password), true);
  await assert.rejects(
    confirmOwner({ user: employee, body: { password: employeePassword } }),
    { status: 403 }
  );
  await assert.rejects(
    confirmOwner({ user: users[0], body: { password: employeePassword } }),
    { status: 403 }
  );
  const existing = await db.collection('users').find().toArray();
  assert.equal((await install('preserve@example.invalid')).code, 0);
  assert.deepEqual(await db.collection('users').find().toArray(), existing);
  assert.deepEqual(await db.collection('branches').findOne(), branch);
  // Even after the operator moves the initial file to a password safe, upgrades cannot reissue it.
  await fs.unlink(cred);
  assert.equal((await install('another@example.invalid')).code, 0);
  await assert.rejects(fs.readFile(cred), { code: 'ENOENT' });

  await configure(mongo.getUri('independent'));
  const independentFile = path.join(root, 'independent-owner.txt');
  const independentRun = await install('first@example.invalid', independentFile);
  assert.equal(independentRun.code, 0);
  const independentText = await fs.readFile(independentFile, 'utf8');
  assert.equal(independentText.includes(password), false);
  const generated = independentText.match(/^Initial password: ([\w-]{20})$/m)[1];
  assert.equal(independentRun.log.includes(generated), false);
  for (const name of [
    'users',
    'branches',
    'sales',
    'items',
    'customers',
    'suppliers',
    'cashregister',
    'purchases',
  ]) {
    const partial = client.db('partial_' + name);
    await configure(mongo.getUri(partial.databaseName));
    await partial.collection(name).insertOne({ existing: true });
    const target = path.join(root, 'unused-' + name);
    assert.notEqual((await install('new@example.invalid', target)).code, 0);
    await assert.rejects(fs.stat(target), { code: 'ENOENT' });
    assert.ok(await partial.collection(name).findOne({ existing: true }));
  }
  // Kill the disposable setup process after the owner was inserted but before
  // branch creation. A rerun must neither replace credentials nor add a user.
  const crash = client.db('crash');
  await configure(mongo.getUri('crash'));
  const interrupt = path.join(root, 'interrupt.cjs');
  await fs.writeFile(
    interrupt,
    "require('./api/src/services/install.service').prototype._createBranch = () => process.exit(73);"
  );
  const firstFile = path.join(root, 'partial.txt');
  const secondFile = path.join(root, 'replacement.txt');
  const stopped = await install('partial@example.invalid', firstFile, ['--require', interrupt]);
  assert.equal(stopped.code, 73);
  const original = await fs.readFile(firstFile, 'utf8');
  const pending = await crash.collection('source_setup').findOne({ _id: 'first-shop' });
  assert.equal(typeof pending?.salt === 'string' && pending.salt.length === 32, true);
  assert.equal(typeof pending?.prepared === 'string' && pending.prepared.length === 64, true);
  assert.equal(JSON.stringify(pending).includes(original.match(/^Initial password: ([\w-]{20})$/m)[1]), false);
  const partialUsers = await crash.collection('users').find().toArray();
  assert.equal(partialUsers.length, 1);
  assert.equal(await crash.collection('branches').countDocuments(), 0);
  const retry = await install('other@example.invalid', secondFile);
  assert.notEqual(retry.code, 0);
  assert.match(retry.log, /interrupted/);
  assert.equal(await fs.readFile(firstFile, 'utf8'), original);
  await assert.rejects(fs.stat(secondFile), { code: 'ENOENT' });
  assert.deepEqual(await crash.collection('users').find().toArray(), partialUsers);
  assert.equal(await crash.collection('branches').countDocuments(), 0);
  assert.equal(await crash.collection('source_setup').countDocuments(), 1);

  await fs.appendFile(firstFile, 'invalid');
  assert.notEqual((await install('partial@example.invalid', firstFile)).code, 0);
  assert.deepEqual(await crash.collection('users').find().toArray(), partialUsers);
  await fs.writeFile(firstFile, original);
  const attempts = await Promise.all([
    install('partial@example.invalid', firstFile),
    install('partial@example.invalid', firstFile),
  ]);
  assert.ok(attempts.some(r => r.code === 0));
  const [restored] = await crash.collection('users').find().toArray();
  assert.equal(await crash.collection('users').countDocuments(), 1);
  assert.equal(await crash.collection('branches').countDocuments(), 1);
  assert.equal(await crash.collection('source_setup').countDocuments(), 0);
  assert.deepEqual(restored._id, partialUsers[0]._id);
  assert.equal(restored.password, partialUsers[0].password);
  assert.deepEqual(restored.localRecovery, partialUsers[0].localRecovery);
  assert.equal(await fs.readFile(firstFile, 'utf8'), original);
  assert.deepEqual(restored.branch_access[0].branch_id.toString(),
    (await crash.collection('branches').findOne())._id.toString());

  const later = client.db('later');
  await configure(mongo.getUri('later'));
  await fs.writeFile(interrupt,
    "require('./api/src/services/install.service').prototype._updateUserBranchAccess = () => process.exit(73);");
  const lateFile = path.join(root, 'later.txt');
  assert.equal((await install('later@example.invalid', lateFile, ['--require', interrupt])).code, 73);
  const left = await later.collection('users').findOne();
  assert.notEqual((await install('later@example.invalid', lateFile)).code, 0);
  assert.deepEqual(await later.collection('users').findOne(), left);
  assert.equal(await later.collection('branches').countDocuments(), 1);

  await configure(mongo.getUri('interrupted'));
  const interrupted = client.db('interrupted');
  await interrupted
    .collection('source_setup')
    .insertOne({ _id: 'first-shop', started: new Date() });
  await interrupted.collection('users').insertOne({ username: 'partial' });
  await interrupted.collection('branches').insertOne({ branch_name: 'partial' });
  const resumed = await install('another@example.invalid', path.join(root, 'interrupted.txt'));
  assert.notEqual(resumed.code, 0);
  assert.match(resumed.log, /interrupted/);
  assert.equal(await interrupted.collection('users').countDocuments(), 1);
});
