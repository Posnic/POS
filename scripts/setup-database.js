'use strict';
// Local source installation only. No HTTP route in the shop API loads this module.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('node:module').createRequire(path.resolve(__dirname, '../api/package.json'));
const { MongoClient, ObjectId } = api('mongodb');
const dotenv = api('dotenv');
const version = require('../package.json').version;
const languages = {
  English: 'en',
  Français: 'fr',
  Español: 'es',
  العربية: 'ar',
  हिन्दी: 'hi',
  தமிழ்: 'ta',
};
const hex = (n) => crypto.randomBytes(n).toString('hex');
const interrupted =
  'Setup is incomplete. Preserve this database and configuration for administrator review. Do not reset them.';
const invalid =
  'Check the server, port and database name. Use a single MongoDB address and TLS for a remote server.';
class Notice extends Error {}
function check(ok, reason) {
  if (!ok) throw new Notice(reason);
}
function durable(folder) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(folder, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function read(file) {
  let fd;
  const unsafe = 'Preserve api/.env. Check its ownership, private permissions and contents before continuing.';
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ENOENT' && !fs.lstatSync(file, { throwIfNoEntry: false })) return null;
    throw new Notice(unsafe);
  }
  try {
    const st = fs.fstatSync(fd);
    // Windows has no O_NOFOLLOW. Verify the opened handle against the named entry.
    const named = fs.lstatSync(file);
    check(
      named.isFile() && named.dev === st.dev && named.ino === st.ino &&
        st.isFile() && st.nlink === 1 && st.size > 0 && st.size < 131072 &&
        (process.platform === 'win32' || (st.uid === process.getuid() && !(st.mode & 0o077))),
      unsafe,
    );
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}
function write(file, text) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  durable(path.dirname(file));
}
function config(folder, inspectOnly = false) {
  const file = path.join(folder, '.env'),
    original = read(file);
  const env = dotenv.parse(original || '');
  check(
    (inspectOnly && env.POSNIC_SETUP_COMPLETE === '1') || !env.POSNIC_SETUP_COMPLETE,
    'Setup is already complete. Start Posnic and sign in normally.',
  );
  if (original !== null) {
    check(
      [
        'JWT_SECRET',
        'SESSION_SECRET',
        'ENCRYPTION_KEY',
        'ENCRYPTION_IV',
        'MONGODB_URI',
        'PORT',
      ].every((k) => env[k]?.trim()) &&
        original.split(/\r?\n/).filter((x) => /^\s*(?:export\s+)?MONGODB_URI\s*=/.test(x))
          .length === 1,
      'Configuration is incomplete. Preserve the file and restore a verified backup.',
    );
  }
  const port = env.PORT || '3000';
  check(
    /^\d+$/.test(port) && +port >= 1024 && +port <= 65535 && +port !== 4319,
    'Choose an available application port above 1023 other than 4319.',
  );
  check(
    !process.env.MONGODB_URI || process.env.MONGODB_URI === env.MONGODB_URI,
    'The service and configuration point to different databases. Check the environment.',
  );
  check(!fs.existsSync(path.join(folder, '.env.setup-backup')) || original !== null, interrupted);
  const probe = path.join(folder, '.setup-check-' + hex(8));
  try {
    write(probe, 'ok');
    fs.unlinkSync(probe);
  } catch {
    throw new Notice('The API folder is not writable. Check the service account and disk space.');
  }
  return { env, file, original, port };
}
function save(cfg, uri) {
  const { file, original, port } = cfg;
  check(read(file) === original, interrupted);
  let text = original;
  if (original !== null) {
    const backup = file + '.setup-backup';
    if (read(backup) === null) write(backup, original);
    check(read(backup) === original, interrupted);
  } else {
    const keys = {
      JWT_SECRET: 48,
      SESSION_SECRET: 48,
      ENCRYPTION_KEY: 16,
      ENCRYPTION_IV: 8,
      KIOSK_API_KEY: 32,
      POSNIC_KEY: 24,
      POSNIC_SECRET: 24,
    };
    text =
      Object.entries(keys)
        .map(([k, n]) => k + '=' + hex(n))
        .join('\n') +
      '\nPORT=' +
      port +
      '\nNODE_ENV=production\nHOST=127.0.0.1\nMONGODB_URI=' +
      uri +
      '\n';
  }
  text += '\nPOSNIC_SETUP_COMPLETE=1\n';
  check(dotenv.parse(text).MONGODB_URI === uri, interrupted);
  const tmp = file + '.setup-' + hex(10);
  write(tmp, text);
  check(read(file) === original, interrupted);
  fs.renameSync(tmp, file);
  durable(path.dirname(file));
  check(read(file) === text, interrupted);
}
function address(uri) {
  check(typeof uri === 'string' && uri.length <= 2048 && !/[\s#'"\\]/.test(uri), invalid);
  let u;
  try {
    u = new URL(uri);
  } catch {
    throw new Notice(invalid);
  }
  const db = u.pathname.slice(1);
  const local = ['127.0.0.1', 'localhost'].includes(u.hostname);
  check(
    u.protocol === 'mongodb:' &&
      /^[a-zA-Z0-9.-]+$/.test(u.hostname) &&
      /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(db) &&
      !['admin', 'config', 'local'].includes(db.toLowerCase()) &&
      (!u.port || (+u.port > 0 && +u.port <= 65535)) &&
      [...u.searchParams].every(
        ([key, value]) =>
          (key === 'tls' && value === 'true') || (key === 'authSource' && /^[\w-]+$/.test(value)),
      ) &&
      (local || u.searchParams.get('tls') === 'true'),
    invalid,
  );
  return { uri, db, local, target: u.hostname + ':' + (u.port || 27017) + '/' + db };
}
function targetOf(body, cfg) {
  if (cfg.env.MONGODB_URI) {
    check(
      body.mode === 'saved',
      'This server already has a configuration. Use the configured database.',
    );
    return address(cfg.env.MONGODB_URI);
  }
  check(['new', 'existing'].includes(body.mode), invalid);
  const host = body.mode === 'new' ? '127.0.0.1' : body.host;
  check(
    typeof host === 'string' && /^[a-zA-Z0-9.-]+$/.test(host) && /^\d{1,5}$/.test(body.port),
    invalid,
  );
  const remote = !['127.0.0.1', 'localhost'].includes(host);
  const uri =
    body.uri || 'mongodb://' + host + ':' + body.port + '/' + body.db + (remote ? '?tls=true' : '');
  const out = address(uri);
  check(out.db === body.db && (body.mode !== 'new' || out.local), invalid);
  return out;
}
async function inspect(db, ignoreClaim = false) {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  if (!ignoreClaim && names.includes('source_setup'))
    check(!(await db.collection('source_setup').findOne({})), interrupted);
  const nonempty = [];
  for (const name of names) {
    if (name === 'source_setup') continue;
    if (await db.collection(name).findOne({}, { projection: { _id: 1 } })) nonempty.push(name);
  }
  // An initial API start builds indexes and records migrations before showing login.
  // Treat only this exact, completed bootstrap as empty. Never run a migration here.
  if (nonempty.length === 1 && nonempty[0] === 'schema_migrations') {
    const startup = new Set([
      'schema_migrations',
      'activitylogs',
      'branches',
      'business_inbox',
      'business_notification_preferences',
      'cashregister',
      'categories',
      'customers',
      'invoices',
      'items',
      'pos_search_history',
      'purchase_orders',
      'quotes',
      'receivings',
      'sales',
      'suppliers',
      'users',
      'variants',
    ]);
    // Retention can build either index on startup. The nonempty check above
    // still rejects any conversation or feedback document, even one.
    const optionalIndexes = new Set(['ask_posnic_conversations', 'ask_posnic_feedback']);
    check(
      names.every((n) => n === 'source_setup' || startup.has(n) || optionalIndexes.has(n)) &&
        [...startup].every((n) => names.includes(n)),
      interrupted,
    );
    const registry = api('./src/db/migrations/index.js');
    const rows = await db
      .collection('schema_migrations')
      .find({})
      .limit(registry.length + 1)
      .toArray();
    check(
      rows.length === registry.length &&
        rows.every(
          (row) =>
            Object.keys(row).length === 3 &&
            row.applied_at instanceof Date &&
            Number.isFinite(row.applied_at.getTime()) &&
            registry.some((m) => m.id === row._id && m.description === row.description),
        ),
      interrupted,
    );
    return null;
  }
  if (!nonempty.length) {
    check(
      names.every((n) =>
        [
          'source_setup',
          'users',
          'branches',
          'items',
          'sales',
          'customers',
          'suppliers',
          'sessions',
        ].includes(n),
      ),
      'Unrecognized collections. Select an empty database with no unrelated tables.',
    );
    return null;
  }
  check(nonempty.includes('users') && nonempty.includes('branches'), interrupted);
  const owners = await db.collection('users').find({ usertype: 'super_admin' }).limit(2).toArray();
  const owner = owners[0],
    branches = await db.collection('branches').find({}).limit(2).toArray();
  const branch = branches[0];
  check(
    owners.length === 1 &&
      branches.length === 1 &&
      owner.activate === true &&
      owner.password &&
      owner.email &&
      branch.branch_name &&
      owner.license instanceof ObjectId &&
      owner.license.equals(branch.license) &&
      Array.isArray(owner.branch_access) &&
      owner.branch_access.length === 1 &&
      branch._id.equals(owner.branch_access[0].branch_id) &&
      (await db.collection('users').countDocuments({ license: { $ne: owner.license } })) === 0 &&
      (await db.collection('customers').findOne({ license: owner.license })) &&
      (await db.collection('unit').findOne({ license: owner.license })),
    'Administrator or shop records are incomplete or ambiguous. Preserve the database and request review.',
  );
  check(
    [branch.source_setup_version, branch.schemaVersion, branch.db_version, branch.version].every(
      (v) => v == null || v === version,
    ),
    'The shop version differs. Use the matching Posnic version.',
  );
  return { owner, branch };
}
async function connect(target, action) {
  let client;
  try {
    client = new MongoClient(target.uri, {
      serverSelectionTimeoutMS: 3500,
      connectTimeoutMS: 3000,
      directConnection: true,
      writeConcern: { w: 1, j: true },
    });
    await client.connect();
    await client.db().command({ ping: 1 });
  } catch (e) {
    await client?.close();
    throw new Notice(
      e.code === 18
        ? 'MongoDB rejected the configuration. Check the database account.'
        : 'Cannot reach MongoDB. Start the service and check the server, port and TLS settings.',
    );
  }
  try {
    return await action(client.db(), client);
  } finally {
    await client.close();
  }
}
async function authenticate(db, owner, email, password) {
  // Run the product's existing authentication service against this connection only.
  const Base = api('./src/models/base.model');
  Base.database = db;
  Base.mongoClient = db.client;
  Base._connectedUri = null;
  const auth = Object.create(api('./src/services/user.service'));
  auth.repository = {
    findOne: async (query) => {
      const hits = await db.collection('users').find(query).limit(2).toArray();
      return hits.length === 1 ? hits[0] : null;
    },
  };
  const result = await auth.authenticateUser(email, password);
  check(
    result.status === true &&
      result.data.activate === true &&
      owner._id.equals(result.data._id) &&
      result.data.usertype === 'super_admin',
    'Administrator sign-in failed. Use the active shop owner account.',
  );
}
function details(data) {
  const plain = (v) =>
    typeof v === 'string' && v.trim() && !/[<>\x00-\x1f]/.test(v) && v.length <= 80;
  check(
    plain(data.shop) &&
      data.shop.trim().length >= 3 &&
      plain(data.country) &&
      Object.hasOwn(languages, data.lang) &&
      Intl.supportedValuesOf('currency').includes(data.currency) &&
      typeof data.demo === 'boolean',
    'Check the shop, country, supported language and three-letter currency.',
  );
  try {
    check(typeof data.zone === 'string' && data.zone.length < 80, '');
    new Intl.DateTimeFormat('en', { timeZone: data.zone });
  } catch {
    throw new Notice('Select a valid time zone.');
  }
}
async function provision(db, client, account, data) {
  const Base = api('./src/models/base.model');
  Base.database = db;
  Base.mongoClient = client;
  Base._connectedUri = null;
  const Install = api('./src/services/install.service');
  const service = new Install();
  const lock = db.collection('source_setup');
  const claim = { _id: 'first-shop', attempt: new ObjectId(), started: new Date() };
  try {
    await lock.insertOne(claim);
  } catch {
    throw new Notice(interrupted);
  }
  check(!(await inspect(db, true)), interrupted);
  const license = new ObjectId();
  const repository = service.repository;
  const user = repository.insertUser.bind(repository),
    branch = repository.insertBranch.bind(repository);
  repository.insertUser = (record) => user({ ...record, preferredLanguage: languages[data.lang] });
  repository.insertBranch = (record) =>
    branch({
      ...record,
      languge: languages[data.lang],
      source_setup_version: version,
      first_run_done: true,
      first_run_decided: true,
      module_demo_data_enable: data.demo,
    });
  // The normal demo also seeds historic trading activity. This opt-in is catalogue only.
  service._insertDemoActivity = async () => {};
  const result = await service.processInstallation(
    {
      register_companyname: data.shop.trim(),
      register_firstname: account.name,
      register_username: account.email,
      register_useremail: account.email,
      register_currency: data.currency,
      register_country: data.country.trim(),
      register_timezone: data.zone,
      register_state: '',
      register_license: String(license),
      register_demo: data.demo,
      register_userpasswordhash: account.hash,
    },
    { owner: null, recovery: null },
  );
  check(result.status === true, interrupted);
  const saved = await inspect(db, true);
  check(
    saved?.owner.license.equals(license) &&
      saved.owner.password === account.hash &&
      (await db.collection('users').countDocuments()) === 1 &&
      !(await db.collection('sales').countDocuments()) &&
      !(await db.collection('purchases').countDocuments()),
    interrupted,
  );
  const items = await db.collection('items').countDocuments();
  check(
    data.demo
      ? items > 0 &&
          items === (await db.collection('items').countDocuments({ demo_pack: { $exists: true } }))
      : !items,
    interrupted,
  );
  check((await lock.deleteOne(claim)).deletedCount === 1, interrupted);
}
module.exports = {
  config,
  address,
  targetOf,
  inspect,
  connect,
  authenticate,
  provision,
  details,
  save,
  check,
  Notice,
  hex,
  languages,
  read,
};
