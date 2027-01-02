'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { zip } = require('../../tests/helpers/extension-zip.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stageExtensionArchive } = require('../src/services/extension-installation');
const { AssetUpdater } = require('../../src/asset-updater');
const { readExtensionArchive, MAX_ARCHIVE_BYTES } = require('../src/services/extension-archive');
const keys = crypto.generateKeyPairSync('ed25519');
const options = { publicKey: keys.publicKey, capabilities: ['namespace.commands.v1'] };

function signedEntries(extra = [], consent = false, dependency, fields = {}) {
  const metadata = {
    id: 'posnic.example',
    version: '1.0.0',
    manifestVersion: 1,
    apiVersion: 1,
    entrypoint: 'worker.cjs',
    initialState: 'state.json',
    commands: { 'payment.confirmCash': ['write'] },
    requiredCapabilities: ['namespace.commands.v1'],
    ...fields,
  };
  if (dependency) {
    metadata.desktopConnector = dependency;
    metadata.requiredCapabilities.push('desktop.connectors.v1');
  }
  if (consent) {
    metadata.requiredCapabilities.push('access.consent.v1');
    metadata.accessPolicy = {
      version: 1, destinations: [],
      permissions: [{id:'state.read', required:true, purpose:'Read records for this shop.'}],
      commands: {'payment.confirmCash':['state.read']},
    };
  }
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
test('legacy signed page slug opens only its own verified view under the host header', async t => {
  const { loadVerifiedDirectory } = require('../src/services/extension-package-loader');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-view-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ui = { html: 'index.html', css: 'view.css', script: 'view.js' };
  const files = Object.values(ui).map(name => ({ name, body: Buffer.from('/* fixture */') }));
  const entries = signedEntries(files, false, undefined, {
    ui, contributes: { menu: 'sales', page: 'example' },
  });
  const archive = await readExtensionArchive(zip(entries), options);
  for (const { name, body } of entries) fs.writeFileSync(path.join(root, name), body);
  const load = () => loadVerifiedDirectory(root, keys.publicKey, options.capabilities);
  const { descriptor, packageDigest } = load();
  assert.equal(packageDigest, archive.packageDigest);
  assert.equal(descriptor.id, 'posnic.example');
  assert.equal(descriptor.menu, 'sales');
  assert.deepEqual(descriptor.page, { header: 'host' });
  assert.equal(Object.isFrozen(descriptor.page), true);
  assert.equal(descriptor.view.html, '/* fixture */');
  assert.equal(archive.metadata.contributes.page, 'example');
  assert.throws(() => loadVerifiedDirectory(root, keys.publicKey, []), { code: 'extension_incompatible' });
  fs.writeFileSync(path.join(root, 'view.js'), 'changed');
  assert.throws(load, { code: 'extension_hash_invalid' });
});

test('a signed compressed ZIP verifies completely without extracting or executing it', async () => {
  const result = await readExtensionArchive(zip(signedEntries()), options);
  assert.equal(result.metadata.id, 'posnic.example');
  assert.equal(result.contents.get('worker.cjs').toString(), 'module.exports = {};');
  assert.equal(result.contents.size, 3);
  assert.match(result.packageDigest, /^[a-f0-9]{64}$/);
});

for (const [privateRelease, consent] of [[false,false],[true,false],[true,true]]) test((consent ? 'permissioned private' : privateRelease ? 'private' : 'public') + (consent ? ' update waits for approval before queuing' : ' update queues without changing its current pointer'), async (t) => {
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
  let bytes = zip(signedEntries([], consent));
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
  // A broader catalogue entry cannot relax the signed package restriction.
  const originalBytes = bytes;
  const originalUrl = data.extensions[0].url;
  bytes = zip(signedEntries([], consent, undefined, { posnicVersions: '>=999.0.0' }));
  data.extensions[0].sha256 = AssetUpdater.hash(bytes);
  if (privateRelease) data.extensions[0].url = originalUrl.replace(AssetUpdater.hash(originalBytes), data.extensions[0].sha256);
  await assert.rejects(updates.install(installed.id, {
    license: 'a'.repeat(24), branchId: 'b'.repeat(24),
  }, registry), { code: 'extension_incompatible' });
  assert.equal(fs.readFileSync(path.join(root, installed.id, 'current'), 'utf8'), '0.9.0');
  assert.equal(fs.existsSync(path.join(root, installed.id, 'versions')), false);
  assert.equal(fs.existsSync(path.join(root, '.activation-request.json')), false);
  bytes = originalBytes;
  data.extensions[0].sha256 = AssetUpdater.hash(bytes);
  data.extensions[0].url = originalUrl;
  const result=await updates.install(installed.id,{license:'a'.repeat(24),branchId:'b'.repeat(24)},registry);
  if (consent) {
    assert.equal(result.restartRequired, false);
    assert.equal(result.accessReview.permissions[0].id, 'state.read');
    assert.match(result.packageDigest, /^[a-f0-9]{64}$/);
    assert.equal(fs.existsSync(path.join(root,'.activation-request.json')),false);
    assert.equal(fs.readFileSync(path.join(root,'posnic.example','current'),'utf8'),'0.9.0');
    return;
  }
  assert.equal(result.restartRequired,true);
  assert.equal(fs.readFileSync(path.join(root,'posnic.example','current'),'utf8'),'0.9.0');
  const pending=JSON.parse(fs.readFileSync(path.join(root,'.activation-request.json')));
  assert.equal(pending.version,'1.0.0');assert.equal(pending.branchId,'b'.repeat(24));
  await assert.rejects(updates.install(installed.id,{license:'a'.repeat(24),branchId:'b'.repeat(24)},registry),/queued/);
  assert.equal(pending.privateUpdate, privateRelease ? AssetUpdater.hash(bytes) : undefined);
  const { verifyPending } = require('../src/services/extension-marketplace');
  await verifyPending(pending, [], pending.privateUpdate);
  global.fetch = async () => Response.json({ catalogues: [] });
  if (privateRelease) {
    await assert.rejects(verifyPending(pending, [], pending.privateUpdate), {
      code: 'extension_assignment_changed',
    });
    global.fetch = async () => { throw Error('offline'); };
    await assert.rejects(verifyPending(pending, [], pending.privateUpdate), {
      code: 'extension_assignment_offline',
    });
  } else {
    await verifyPending(pending, [], pending.privateUpdate);
  }
  assert.equal(downloads,3);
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
  const files = good.filter((entry) => entry.name !== 'manifest.json');
  await assert.rejects(readExtensionArchive(zip(files), options), {
    code: 'extension_manifest_missing',
    status: 422,
    message: /no package manifest/,
  });
  await assert.rejects(
    readExtensionArchive(zip([...files, { name: 'manifest.json', body: Buffer.from('{}') }]), options),
    { code: 'extension_manifest_invalid', status: 422, message: /manifest is invalid/ }
  );
  await assert.rejects(readExtensionArchive(zip(good), { ...options, publicKey: 'invalid' }), {
    code: 'extension_signature-error',
    status: 422,
    message: /could not be verified/,
  });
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
    await assert.rejects(queue.queue({
      ...input,
      beforeQueue: async (descriptor) => {
        assert.equal(descriptor.id, installed.id);
        assert.equal(descriptor.packageDigest, installed.packageDigest);
        throw new Error('consent refused');
      },
    }), /consent refused/);
    assert.equal(queue.read(root), null);
    const result = await queue.queue({ ...input, beforeQueue: async () => {} });
    assert.deepEqual(result, {
      sourceVersion: 1,
      id: installed.id,
      version: installed.version,
      license: input.scope.license,
      branchId: input.scope.branchId,
      packageDigest: installed.packageDigest,
    });
    assert.deepEqual(queue.read(root), result);
    assert.deepEqual(queue.queue(input), result);
    // A pre-channel direct queue has no ZIP digest. On a paired host it
    // must wait for a fresh review instead of trusting a version match.
    const { sourceVersion, ...legacy } = result;
    const filename = path.join(root, '.activation-request.json');
    fs.writeFileSync(filename, JSON.stringify({ ...legacy, sourceVersion: 2 }));
    assert.throws(() => queue.read(root), /extension_install_queue_invalid/);
    fs.writeFileSync(filename, JSON.stringify(legacy));
    const db = {
      collection(name) {
        return {
          findOne: async () => name === 'branches' ? { _id: input.scope.branchId } : null,
          find: () => ({ toArray: async () => [] }),
        };
      },
    };
    await assert.rejects(
      queue.apply({ root, publicKey: keys.publicKey, db, desktopPolicy: 'paired' }),
      { code: 'extension_assignment_changed' }
    );
    assert.deepEqual(queue.read(root), legacy);
    assert.equal(await queue.reviewPending(db, root, legacy), 'review-required');
    assert.equal(fs.existsSync(path.join(root, installed.id, 'current')), false);
    assert.equal(fs.existsSync(path.join(root, installed.id, 'activation.pending.json')), false);
    queue.cancel({ root, scope: input.scope });
    assert.equal(queue.read(root), null);
  } finally {
    assert.equal(
      path.dirname(path.resolve(directory)),
      path.resolve(os.tmpdir()),
      'unsafe cleanup'
    );
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('staging rejects undeclared archives, nested dependencies and inconsistent directories before writes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nested-extension-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dependency = { name:'shipping', version:'1.0.0',
    archive:'desktop/connector.zip', manifest:'desktop/connector.json' };
  const config = { ...options, root, capabilities: [...options.capabilities, 'desktop.connectors.v1'] };
  const script = { name: 'src/index.js', body: Buffer.from('module.exports = {};') };
  const inner = zip([script]);
  const bundle = (entries, expected = entries) => {
    const manifest = { version: dependency.version, kind:'connector:shipping',
      files: expected.map(item => ({ path:item.name, sha256: AssetUpdater.hash(item.body) })) };
    manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)),
      keys.privateKey).toString('base64');
    return zip(signedEntries([
      { name: dependency.archive, body: zip(entries) },
      { name: dependency.manifest, body: Buffer.from(JSON.stringify(manifest)) },
    ], false, dependency));
  };
  const fixture = extras => zip(signedEntries(extras));
  for (const [bytes, code] of [
    [fixture([{ name: 'assets/second.ZIP', body: inner }]), 'extension_archive_nested'],
    [fixture([{ name: 'assets/second.bin', body: inner }]), 'extension_archive_nested'],
    [fixture([{ name: dependency.archive, body: inner }]), 'extension_archive_nested'],
    [fixture([{ name: 'Views/a.js', body: script.body }, { name: 'views/b.js', body: script.body }]),
      'extension_archive_path_invalid'],
    [bundle([script, { name: 'data.bin', body: inner }]), 'extension_archive_nested'],
    [bundle([script, { name: 'other.js', body: script.body }], [script]), 'extension_desktop_bundle_invalid'],
    [bundle([{ ...script, body: Buffer.from('changed') }], [script]), 'extension_desktop_bundle_invalid'],
    [bundle([{ ...script, attributes: (0o120777 << 16) >>> 0 }]), 'extension_archive_special_file'],
    [bundle([{ name: 'COM2.js', body: script.body }]), 'extension_archive_path_invalid'],
    [bundle([script, script]), 'extension_archive_path_invalid'],
    [bundle([{ ...script, body: Buffer.alloc(20 * 1024 * 1024) }]), 'extension_archive_expansion_limit'],
    [fixture([]).subarray(0, -3), 'extension_archive_invalid'],
  ]) {
    await assert.rejects(stageExtensionArchive(bytes, config), { code });
    assert.deepEqual(fs.readdirSync(root), []);
  }
  const approved = await stageExtensionArchive(bundle([script]), config);
  assert.equal(approved.existing, false);
  assert.deepEqual(fs.readdirSync(path.join(approved.directory, 'desktop')).sort(),
    ['connector.json', 'connector.zip']);
  assert.equal(fs.existsSync(path.join(root, approved.id, 'current')), false);
});

test('signed host, API and manifest limits reject an upload before any staging or branch changes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-host-'));
  const previous = process.env;
  process.env = { ...previous, POSNIC_DESKTOP_VERSION: '1.10.0',
    POSNIC_EXTENSIONS_ROOT: root,
    POSNIC_EXTENSIONS_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }) };
  t.after(() => {
    process.env = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const express = require('express');
  const app = express();
  const reads = [];
  app.use(require('../src/routes/extensions.routes').createRouter({
    authenticate(req, res, next) {
      req.user = { usertype: 'owner' };
      req.tenantContext = { branchId: 'b'.repeat(24), licenseId: 'a'.repeat(24) };
      req.db = { collection(name) {
        reads.push(name);
        return { findOne: async () => ({}) };
      } };
      next();
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await require('node:events').once(server, 'listening');
  for (const fields of [
    { manifestVersion: 2 }, { apiVersion: 2 }, { id: ['posnic.example'] },
    ...['>=2.0.0', '<1.10.0', null, [], {}, '', '  ', 'invalid', '>=2 || ', '1'.repeat(257)]
      .map(posnicVersions => ({ posnicVersions })),
  ]) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/installation/stage', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: zip(signedEntries([], false, undefined, fields)),
    });
    assert.equal(response.status, 422);
    const { error } = await response.json();
    assert.equal(error.code, 'extension_incompatible');
    assert.match(error.message, /Choose a compatible release/);
    assert.deepEqual(fs.readdirSync(root), []);
  }
  assert.ok(reads.length > 0 && reads.every(name => name === 'branches'));
});

test('a host downgrade keeps the previous release active and refuses queued or installed incompatible code', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-downgrade-'));
  const previous = process.env;
  process.env = { ...previous, POSNIC_DESKTOP_VERSION: '2.0.0' };
  t.after(() => {
    process.env = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const queue = require('../src/services/extension-install-queue');
  const loader = require('../src/services/extension-package-loader');
  const runtime = require('../src/services/extension-runtime');
  const config = { root, publicKey: keys.publicKey };
  process.env.POSNIC_EXTENSIONS_ROOT = root;
  process.env.POSNIC_EXTENSIONS_PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const prior = await stageExtensionArchive(zip(signedEntries([], true)), config);
  const current = path.join(root, prior.id, 'current');
  fs.writeFileSync(current, prior.version);
  const next = await stageExtensionArchive(zip(signedEntries([], false, undefined,
    { version: '1.1.0', posnicVersions: '>=2.0.0 <3' })), config);
  t.mock.method(require('../src/services/extension-release-review'), 'approvals', () =>
    [prior, next].map(({ id, version, packageDigest }) =>
      ({ id, version, packageDigest, status: 'approved', execution: 'trusted-node-v1' })));
  const input = { ...config, id: next.id, version: next.version,
    scope: { license: 'a'.repeat(24), branchId: 'b'.repeat(24) } };
  const pending = queue.queue(input);
  process.env.POSNIC_DESKTOP_VERSION = '1.10.0';
  let accesses = 0;
  const db = { collection() { accesses++; throw Error('unexpected database access'); } };
  assert.throws(() => queue.queue(input), { code: 'extension_incompatible' });
  await assert.rejects(queue.apply({ ...config, db }), { code: 'extension_incompatible' });
  const startup = await loader.initializeInstalledExtensions({ ...config, db });
  try {
    assert.deepEqual(startup.loaded, [prior.id]);
    assert.deepEqual(startup.failures, [{ code: 'extension_incompatible' }]);
    assert.equal(runtime.get(prior.id).version, prior.version);
    assert.equal(fs.readFileSync(current, 'utf8'), prior.version);
    assert.deepEqual(queue.read(root), pending);
    assert.equal(accesses, 0);
  } finally { await startup.release(); }
  assert.throws(() => queue.cancel({ root, scope: { ...input.scope, branchId: 'c'.repeat(24) } }),
    /extension_install_scope_mismatch/);
  assert.deepEqual(queue.read(root), pending);
  queue.cancel(input);
  assert.equal(queue.read(root), null);
  assert.equal(fs.readFileSync(current, 'utf8'), prior.version);
  const previousPointer = path.join(root, prior.id, 'previous');
  const recovery = require('../src/services/extension-recovery');
  const row = { version: prior.version, packageDigest: prior.packageDigest,
    enabled: true, accessHistory: [{ packageDigest: prior.packageDigest }] };
  const recoveryDb = { collection(name) {
    if (name === 'extension_installations') return { findOne: async () => row };
    if (name === 'extension_namespaces')
      return {
        findOne: async () => ({ lifecycle: { enabled: false, installed: true } }),
        find: () => ({ toArray: async () => [] }),
      };
    if (name === 'extension_release_pins') return { findOne: async () => null };
    throw Error('Unexpected recovery access');
  } };
  const reviewPrevious = () => recovery.recover(recoveryDb, input.scope, 'c'.repeat(24),
    { id: prior.id, action: 'previous' });
  fs.writeFileSync(previousPointer, next.version);
  await assert.rejects(reviewPrevious(), { code: 'extension_incompatible' });
  assert.equal(fs.readFileSync(current, 'utf8'), prior.version);
  fs.writeFileSync(previousPointer, prior.version);
  fs.writeFileSync(current, next.version);
  Object.assign(row, { version: next.version, packageDigest: next.packageDigest });
  const incompatible = await loader.initializeInstalledExtensions(config);
  try {
    assert.deepEqual(incompatible.loaded, []);
    assert.deepEqual(incompatible.failures, [{ id: next.id, code: 'extension_incompatible' }]);
    assert.equal(runtime.get(next.id), null);
  } finally { await incompatible.release(); }
  const restore = await reviewPrevious();
  assert.equal(restore.recovery, true);
  assert.equal(restore.packageDigest, prior.packageDigest);
  assert.equal(restore.currentDigest, next.packageDigest);
  assert.equal(fs.readFileSync(current, 'utf8'), next.version);
  assert.equal(queue.read(root), null);
  delete process.env.POSNIC_DESKTOP_VERSION;
  const apiVersion = require('../package.json').version;
  const server = zip(signedEntries([], false, undefined, { posnicVersions: apiVersion }));
  assert.equal((await readExtensionArchive(server, options)).metadata.id, prior.id);
});
