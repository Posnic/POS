'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stageExtensionArchive } = require('../src/services/extension-installation');
const { AssetUpdater } = require('../../src/asset-updater');
const { readExtensionArchive, MAX_ARCHIVE_BYTES } = require('../src/services/extension-archive');
const keys = crypto.generateKeyPairSync('ed25519');
const options = { publicKey: keys.publicKey, capabilities: ['namespace.commands.v1'] };

// Small ZIP fixture writer: deliberately permits malformed metadata for
// boundary tests. Production packaging must not use this helper.
function zip(entries) {
  const local = [],
    central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name),
      body = entry.body || Buffer.from('x');
    const method = entry.method ?? 8;
    const compressed = method === 8 ? zlib.deflateRawSync(body) : body;
    const header = Buffer.alloc(30),
      directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(entry.flags || 0, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(zlib.crc32(body), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(entry.declaredSize ?? body.length, 22);
    header.writeUInt16LE(name.length, 26);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(0x0314, 4);
    header.copy(directory, 6, 4, 30);
    directory.writeUInt32LE(entry.attributes ?? (0o100644 << 16) >>> 0, 38);
    directory.writeUInt32LE(offset, 42);
    local.push(header, name, compressed);
    central.push(directory, name);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
function signedEntries(extra = [], overrides = {}) {
  const metadata = {
    id: 'posnic.example',
    version: '1.0.0',
    manifestVersion: 1,
    apiVersion: 1,
    entrypoint: 'worker.cjs',
    initialState: 'state.json',
    commands: { 'payment.confirmCash': ['write'] },
    requiredCapabilities: ['namespace.commands.v1'],
    ...overrides,
  };
  const entries = [
    { name: 'extension.json', body: Buffer.from(JSON.stringify(metadata)) },
    { name: 'state.json', body: Buffer.from('{}') },
    { name: 'worker.cjs', body: Buffer.from('module.exports = {};') },
    ...extra,
  ];
  const manifest = {
    kind: 'extension:posnic.example',
    version: metadata.version,
    files: entries.map((entry) => ({ path: entry.name, sha256: AssetUpdater.hash(entry.body) })),
  };
  manifest.signature = crypto
    .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), keys.privateKey)
    .toString('base64');
  return [...entries, { name: 'manifest.json', body: Buffer.from(JSON.stringify(manifest)) }];
}
test('a verified upgrade can replace an obsolete page contract but refuses tampered files', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-upgrade-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { id, version, packageDigest } = await stageExtensionArchive(zip(signedEntries()), { root, ...options });
  const old = signedEntries([], { version: '0.9.0', contributes: { page: 'legacy' } });
  const directory = path.join(root, id, 'versions', '0.9.0');
  fs.mkdirSync(directory);
  for (const entry of old) fs.writeFileSync(path.join(directory, entry.name), entry.body);
  const current = path.join(root, id, 'current');
  fs.writeFileSync(current, '0.9.0');
  const { activateStagedVersion } = require('../src/services/extension-activation');
  let migration;
  const db = { collection: () => ({
    find: () => ({ toArray: async () => [] }),
    updateMany: async (filter, update) => { migration = { filter, update }; }
  }) };
  const apply = () => activateStagedVersion({ root, id, version, db, ...options });
  await assert.rejects(stageExtensionArchive(zip(old), { root, ...options }), /extension_page_contribution_invalid/);
  fs.writeFileSync(path.join(directory, 'worker.cjs'), 'changed');
  await assert.rejects(apply(), /extension_hash_invalid/);
  assert.equal(fs.readFileSync(current, 'utf8'), '0.9.0');
  fs.writeFileSync(path.join(directory, 'worker.cjs'), old.find(e => e.name === 'worker.cjs').body);
  await apply();
  assert.equal(migration.filter.packageDigest, AssetUpdater.hash(old.at(-1).body));
  assert.equal(migration.update.$set.packageDigest, packageDigest);
  assert.equal(fs.readFileSync(current, 'utf8').trim(), version);
});
test('a signed compressed ZIP verifies completely without extracting or executing it', async () => {
  const result = await readExtensionArchive(zip(signedEntries()), options);
  assert.equal(result.metadata.id, 'posnic.example');
  assert.equal(result.contents.get('worker.cjs').toString(), 'module.exports = {};');
  assert.equal(result.contents.size, 3);
  assert.match(result.packageDigest, /^[a-f0-9]{64}$/);
});

for (const privateRelease of [false, true]) test((privateRelease ? 'private' : 'public') + ' published update downloads, verifies and queues an installed extension without changing its current pointer', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-feed-install-'));
  const originalFetch = global.fetch;
  const names = ['POSNIC_EXTENSIONS_ROOT','POSNIC_EXTENSIONS_PUBLIC_KEY','POSNIC_EXTENSION_UPDATE_FEED','POSNIC_EXTENSION_CLOUD_CONFIG'];
  const before = names.map(name => process.env[name]);
  t.after(() => {
    global.fetch = originalFetch;
    names.forEach((name,index) => { if (before[index] === undefined) delete process.env[name]; else process.env[name] = before[index]; });
    fs.rmSync(root,{recursive:true,force:true});
  });
  process.env.POSNIC_EXTENSIONS_ROOT = root;
  process.env.POSNIC_EXTENSIONS_PUBLIC_KEY = keys.publicKey.export({type:'spki',format:'pem'});
  process.env.POSNIC_EXTENSION_UPDATE_FEED = 'https://updates.example.test/feed';
  const bytes = zip(signedEntries());
  const data = {schemaVersion:1,expiresAt:new Date(Date.now()+86400000).toISOString(),extensions:[{id:'posnic.example',version:'1.0.0',url:'https://updates.example.test/package.zip',sha256:AssetUpdater.hash(bytes),posnicVersions:'>=1.0.0'}],appReleases:[]};
  delete process.env.POSNIC_EXTENSION_CLOUD_CONFIG;
  if (privateRelease) {
    process.env.POSNIC_EXTENSION_CLOUD_CONFIG=path.join(root,'posnic-cloud.json');
    fs.writeFileSync(process.env.POSNIC_EXTENSION_CLOUD_CONFIG,JSON.stringify({gatewayUrl:'https://updates.example.test',deviceId:'test-till',deviceToken:'private-test-token'}));
    data.extensions[0].url='https://updates.example.test/v1/extension-releases/posnic.example/'+AssetUpdater.hash(bytes)+'/bundle';
  }
  function envelope() { const payload=JSON.stringify(data); const signed={payload,signature:crypto.sign(null,Buffer.from(payload),keys.privateKey).toString('base64')};return JSON.stringify(privateRelease ? {catalogues:[signed]} : signed); }
  let downloads=0;
  global.fetch=async (url,settings)=>{if(privateRelease)assert.equal(settings.headers.authorization,'Bearer private-test-token');if(url===data.extensions[0].url){downloads++;return new Response(bytes);}return new Response(envelope());};
  fs.mkdirSync(path.join(root,'posnic.example'));
  fs.writeFileSync(path.join(root,'posnic.example','current'),'0.9.0');
  const installed={id:'posnic.example',version:'0.9.0'};
  const registry={list:()=>[installed],get:id=>id===installed.id?installed:null};
  const updates=require('../src/services/extension-updates');
  assert.equal((await updates.check(registry))[0].compatible,true);
  data.extensions[0].sha256='0'.repeat(64);
  await assert.rejects(updates.install(installed.id,{license:'a'.repeat(24),branchId:'b'.repeat(24)},registry),/verification failed/);
  assert.equal(fs.existsSync(path.join(root,'.activation-request.json')),false);
  data.extensions[0].sha256=AssetUpdater.hash(bytes);
  const result=await updates.install(installed.id,{license:'a'.repeat(24),branchId:'b'.repeat(24)},registry);
  assert.equal(result.restartRequired,true);
  assert.equal(fs.readFileSync(path.join(root,'posnic.example','current'),'utf8'),'0.9.0');
  const pending=JSON.parse(fs.readFileSync(path.join(root,'.activation-request.json')));
  assert.equal(pending.version,'1.0.0');assert.equal(pending.branchId,'b'.repeat(24));
  await assert.rejects(updates.install(installed.id,{license:'a'.repeat(24),branchId:'b'.repeat(24)},registry),/queued/);
  assert.equal(downloads,2);
});
for (const name of [
  '../outside.cjs',
  'C:/outside.cjs',
  'dir\\bad.cjs',
  'CON.txt',
  'worker.CJS',
  'worker.cjs/nested',
]) {
  test(`reject unsafe or colliding archive name: ${name}`, async () => {
    await assert.rejects(readExtensionArchive(zip([...signedEntries(), { name }]), options));
  });
}
test('duplicates, symlinks, encrypted entries and unsupported compression are rejected', async () => {
  for (const extra of [
    { name: 'worker.cjs' },
    { name: 'link', attributes: (0o120777 << 16) >>> 0 },
    { name: 'device', attributes: (0o020666 << 16) >>> 0 },
    { name: 'secret', flags: 1 },
    { name: 'unsupported', method: 99 },
  ])
    await assert.rejects(readExtensionArchive(zip([...signedEntries(), extra]), options));
});
test('compressed expansion and input limits are enforced before staging', async () => {
  await assert.rejects(readExtensionArchive(Buffer.alloc(MAX_ARCHIVE_BYTES + 1), options), {
    code: 'extension_archive_size_invalid',
  });
  await assert.rejects(
    readExtensionArchive(
      zip([
        ...signedEntries(),
        {
          name: 'bomb',
          body: Buffer.alloc(21 * 1024 * 1024),
        },
      ]),
      options
    ),
    { code: 'extension_archive_expansion_limit' }
  );
  await assert.rejects(
    readExtensionArchive(
      zip([
        ...signedEntries(),
        {
          name: 'lying',
          body: Buffer.alloc(2 * 1024 * 1024),
          declaredSize: 1,
        },
      ]),
      options
    )
  );
});
test('truncated, unsigned, tampered and incompatible packages never pass the archive boundary', async () => {
  const good = signedEntries();
  await assert.rejects(readExtensionArchive(zip(good).subarray(0, -8), options));
  await assert.rejects(readExtensionArchive(zip(good), { ...options, capabilities: [] }), {
    code: 'extension_incompatible',
  });
  const bad = good.map((entry) =>
    entry.name === 'worker.cjs' ? { ...entry, body: Buffer.from('changed') } : entry
  );
  await assert.rejects(readExtensionArchive(zip(bad), options), { code: 'extension_hash_invalid' });
  await assert.rejects(
    readExtensionArchive(zip(good), {
      ...options,
      publicKey: crypto.generateKeyPairSync('ed25519').publicKey,
    })
  );
});

test('offline staging is immutable, repeatable and does not activate or replace an installed version', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-install-test-'));
  try {
    const root = path.join(directory, 'extensions');
    const bytes = zip(signedEntries());
    const first = await stageExtensionArchive(bytes, { ...options, root });
    assert.equal(first.existing, false);
    assert.equal(fs.existsSync(path.join(root, 'posnic.example', 'current')), false);
    assert.equal(
      fs.readFileSync(path.join(first.directory, 'worker.cjs'), 'utf8'),
      'module.exports = {};'
    );
    fs.writeFileSync(path.join(root, 'posnic.example', 'current'), 'previous-compatible-version');
    const second = await stageExtensionArchive(bytes, { ...options, root });
    assert.equal(second.existing, true);
    assert.equal(second.packageDigest, first.packageDigest);
    await assert.rejects(
      stageExtensionArchive(
        zip(signedEntries([{ name: 'extra.js', body: Buffer.from('another build') }])),
        { ...options, root }
      ),
      { code: 'extension_version_already_exists' }
    );
    assert.equal(
      fs.readFileSync(path.join(root, 'posnic.example', 'current'), 'utf8'),
      'previous-compatible-version'
    );
    assert.deepEqual(fs.readdirSync(root), ['posnic.example']);
    assert.equal(fs.existsSync(path.join(first.directory, 'extra.js')), false);
  } finally {
    assert.equal(
      path.dirname(path.resolve(directory)),
      path.resolve(os.tmpdir()),
      'unsafe cleanup'
    );
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('invalid archive cannot create installation directories, and linked targets are refused', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-install-test-'));
  try {
    const root = path.join(directory, 'extensions');
    await assert.rejects(stageExtensionArchive(Buffer.from('not a zip'), { ...options, root }));
    assert.equal(fs.existsSync(root), false);
    const outside = path.join(directory, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, root, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(stageExtensionArchive(zip(signedEntries()), { ...options, root }), {
      code: 'extension_install_directory_invalid',
    });
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    assert.equal(
      path.dirname(path.resolve(directory)),
      path.resolve(os.tmpdir()),
      'unsafe cleanup'
    );
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('activation queue persists only a verified package identity and rejects parameter tampering', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-queue-test-'));
  try {
    const root = path.join(directory, 'extensions');
    const installed = await stageExtensionArchive(zip(signedEntries()), { ...options, root });
    const queue = require('../src/services/extension-install-queue');
    const input = {
      root,
      publicKey: keys.publicKey,
      id: installed.id,
      version: installed.version,
      scope: { license: 'a'.repeat(24), branchId: 'b'.repeat(24) },
    };
    for (const patch of [
      { id: [installed.id] },
      { version: [installed.version] },
      { id: '../outside' },
    ]) {
      assert.throws(() => queue.queue({ ...input, ...patch }), /extension_install_queue_invalid/);
    }
    assert.equal(fs.existsSync(path.join(root, '.activation-request.json')), false);
    const result = queue.queue(input);
    assert.deepEqual(result, {
      id: installed.id,
      version: installed.version,
      license: input.scope.license,
      branchId: input.scope.branchId,
      packageDigest: installed.packageDigest,
    });
    assert.deepEqual(queue.read(root), result);
    assert.deepEqual(queue.queue(input), result);
  } finally {
    assert.equal(
      path.dirname(path.resolve(directory)),
      path.resolve(os.tmpdir()),
      'unsafe cleanup'
    );
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('failed startup is visible only to the owning shop and clears on a successful retry', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { id, version } = await stageExtensionArchive(zip(signedEntries()), { root, ...options });
  const queue = require('../src/services/extension-install-queue');
  const scope = { license: 'a'.repeat(24), branchId: 'b'.repeat(24) };
  const input = { root, ...options, id, version, scope };
  queue.queue(input);
  let pending = true;
  const db = { collection: () => ({
    findOne: async () => ({}),
    find: () => ({ toArray: async () => pending ? [{ pending: {} }] : [] }),
    updateOne: async () => {},
  }) };
  await assert.rejects(queue.apply({ ...input, db }), /extension_activation_operation_pending/);
  const error = queue.status(root, scope).pending.error;
  assert.equal(error.code, 'extension_activation_operation_pending');
  assert.equal(error.retryable, true);
  assert.equal(queue.status(root, { ...scope, branchId: 'c'.repeat(24) }).pending, null);
  assert.equal(queue.status(root, { ...scope, license: 'c'.repeat(24) }).pending, null);
  queue.recordFailure(root, queue.read(root), new Error('private location/user'));
  assert.equal(queue.status(root, scope).pending.error.retryable, false);
  assert.doesNotMatch(JSON.stringify(queue.status(root, scope)), /private location/);
  queue.cancel(input);
  queue.queue(input);
  assert.equal(queue.status(root, scope).pending.error, undefined);
  await assert.rejects(queue.apply({ ...input, db }), /extension_activation_operation_pending/);
  pending = false;
  await queue.apply({ ...input, db });
  assert.equal(queue.status(root, scope).busy, false);
  assert.equal(fs.readFileSync(path.join(root, id, 'current'), 'utf8').trim(), version);
});
