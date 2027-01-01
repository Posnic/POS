'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {declaration,stage,provision,prepare}=require('../src/extension-desktop-connector');
const dependency={name:'sample-shipping',version:'1.2.3',archive:'desktop/connector.zip',manifest:'desktop/connector.json'};
const input={cloud:{deviceToken:'test-only',deviceId:'device',gatewayUrl:'https://gateway.test'},identity:{tenantDb:'shop'},extensionId:'example.sample-shipping',packageDigest:'a'.repeat(64),branchId:'b'.repeat(24)};
const result={tenantDb:'shop',cloudDeviceId:'device',extensionId:input.extensionId,packageDigest:input.packageDigest,branchId:input.branchId};
test('dependency declaration cannot inject URLs, traversal or install hooks',()=>{
 assert.deepEqual(declaration(dependency),dependency);
 for(const extra of [{archive:'../file.zip'},{url:'https://bad.test'},{postInstall:'run'},{name:'../escape'}])assert.throws(()=>declaration({...dependency,...extra}));
});
test('provision uses existing authenticated device and verifies every scope',async()=>{
 const fetcher=async(url,options)=>{assert.equal(url.href,'https://gateway.test/v1/extension-desktop/setup');assert.equal(options.headers.authorization,'Bearer test-only');assert.equal(options.redirect,'error');return Response.json(result);};
 assert.deepEqual(await provision({...input,fetcher}),result);
 for(const key of ['tenantDb','cloudDeviceId','extensionId','packageDigest','branchId'])await assert.rejects(provision({...input,fetcher:async()=>Response.json({...result,[key]:'wrong'})}),/scope_mismatch/);
 await assert.rejects(provision({...input,fetcher:async()=>new Response('x'.repeat(32769))}),/setup_invalid/);
});
test('native connector requires independent trusted signature',()=>{
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'connector-stage-'));
 try{
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
 const manifest={kind:'connector:sample-shipping',version:'1.2.3',files:[{path:'src/index.js',sha256:'a'.repeat(64)}]};
 manifest.signature=crypto.sign(null,Buffer.from(`version=${manifest.version}\nkind=${manifest.kind}\nsrc/index.js:${'a'.repeat(64)}`),privateKey).toString('base64');
 const args={profile,dependency,archive:Buffer.from('504b03040000','hex'),manifest,publicKey};
 stage(args);assert.ok(fs.existsSync(path.join(profile,'connector-runtime/incoming/sample-shipping/1.2.3/manifest.json')));
 assert.throws(()=>stage({...args,manifest:{...manifest,signature:Buffer.alloc(64).toString('base64')}}),/signature_invalid/);
 }finally{fs.rmSync(profile,{recursive:true,force:true});}
});
test('missing consent prevents setup and network access',async()=>{
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'connector-consent-'));let calls=0;
 try{const outcomes=await prepare({profile,publicKey:'unused',descriptors:[{id:input.extensionId,packageDigest:input.packageDigest,desktopConnector:dependency,accessPolicy:{permissions:[]}}],db:{collection:()=>({find:()=>({toArray:async()=>[{enabled:true}]})})},fetcher:async()=>{calls++;throw Error('must not call');}});
 assert.equal(calls,0);assert.equal(outcomes[0].state,'setup-required');assert.ok(!fs.existsSync(path.join(profile,'extension-connectors.json')));
 }finally{fs.rmSync(profile,{recursive:true,force:true});}
});

test('approved setup binds the registered grant to the signed connector version', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-approval-'));
  t.after(() => fs.rmSync(profile, {recursive: true, force: true}));
  const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
  const {AssetUpdater} = require('../src/asset-updater');
  const manifest = {
    kind: 'connector:' + dependency.name, version: dependency.version,
    files: [{path: 'src/index.js', sha256: 'a'.repeat(64)}],
  };
  manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey).toString('base64');
  fs.mkdirSync(path.join(profile, 'desktop'));
  fs.writeFileSync(path.join(profile, dependency.manifest), JSON.stringify(manifest));
  fs.writeFileSync(path.join(profile, dependency.archive), Buffer.from('504b03040000', 'hex'));
  fs.writeFileSync(path.join(profile, 'posnic-cloud.json'), JSON.stringify(input.cloud));
  fs.writeFileSync(path.join(profile, 'cloud-shop-identity.json'), JSON.stringify(input.identity));
  const accessPolicy = {permissions: [{id: 'background.run', required: true}]};
  const installation = {
    license: '1'.repeat(24), branch_id: input.branchId, enabled: true,
    accessConsent: {
      packageDigest: input.packageDigest, permissions: ['background.run'],
      policyDigest: require('../src/extension-access-policy').digest(accessPolicy),
    },
  };
  let record, secret, grant, disabled = false;
  const options = {
    profile, publicKey,
    descriptors: [{id: input.extensionId, packageDigest: input.packageDigest,
      assertRelease() {}, accessPolicy, desktopConnector: dependency, packageDirectory: profile}],
    db: {collection: (name) => ({
      find: () => ({toArray: async () => [installation]}),
      replaceOne: async (_, value) => { record = value; },
      findOne: async () => name === 'branches' ? {} : name === 'extension_installations'
        ? installation : name === 'extension_namespaces'
          ? (disabled ? { lifecycle: { enabled: false } } : null) : record,
    })},
    storage: {
      isEncryptionAvailable: () => true,
      encryptString: value => { secret = value; return Buffer.from('fixture'); },
      decryptString: () => secret,
    },
    fetcher: async () => Response.json({...result, connector: dependency.name, settings: {
      deviceId: crypto.randomUUID(), deviceSecret: 'a'.repeat(64), storeCode: 'sample',
      relayEndpoint: 'https://gateway.test/v1/desktop-provider',
      requestEndpoint: 'https://gateway.test/v1/desktop-requests',
    }}),
    register(name, value) { assert.equal(name, dependency.name); grant = value; },
  };
  const owner = options.descriptors[0];
  const second = {...owner, id: 'example.second'};
  for (const descriptors of [[owner, second], [second, owner]]) {
    let calls = 0;
    const conflicts = await prepare({...options, descriptors, fetcher: async () => { calls++; }});
    assert.deepEqual(conflicts, descriptors.map(({id}) => ({
      id, state: 'setup-required', code: 'extension_desktop_name_conflict',
    })));
    assert.equal(calls, 0);
    assert.equal(record, undefined);
    assert.ok(!grant);
  }
  const interrupted = await prepare({...options, fetcher: async () => {
    const response = await options.fetcher();
    disabled = true;
    return response;
  }});
  assert.equal(interrupted[0].state, 'disabled');
  assert.equal(record, undefined);
  assert.ok(!grant);
  disabled = false;
  const collection = options.db.collection;
  options.db.collection = name => ({
    ...collection(name),
    find: query => ({toArray: async () => query.extensionId === owner.id ? [installation] : []}),
  });
  options.descriptors = [owner, second];
  assert.deepEqual(await prepare(options), [{id: owner.id, state: 'ready'}]);
  assert.ok(grant.config());
  grant.revoke();
  options.db.collection = name => ({
    ...collection(name),
    findOne: async query => name === 'extension_namespaces' && query.extensionId === second.id
      ? { lifecycle: { installed: false, enabled: false } } : collection(name).findOne(query),
  });
  options.descriptors = [second, owner];
  const outcomes = await prepare(options);
  t.after(() => grant?.revoke());
  assert.deepEqual(outcomes, [{id: input.extensionId, state: 'ready'}]);
  assert.equal(grant.connectorVersion, dependency.version);
  assert.equal(grant.connectorDigest, AssetUpdater.hash(AssetUpdater.signedPayload(manifest)));
  assert.equal(grant.config().settings.binding.branchId, input.branchId);
  grant.revoke();
  assert.equal(grant.config(), null);
});

test('an unavailable desktop status file does not abort connector startup', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-status-'));
  t.after(() => fs.rmSync(profile, {recursive: true, force: true}));
  fs.mkdirSync(path.join(profile, 'extension-desktop-status.json'));
  const outcomes = await prepare({
    profile,
    descriptors: [{id: input.extensionId, desktopConnector: dependency}],
    db: {collection: () => ({
      find: () => ({toArray: async () => ['1', '2'].map(n => ({
        license: '3'.repeat(24), branch_id: n.repeat(24),
      }))}),
      findOne: async () => null,
    })},
  });
  assert.deepEqual(outcomes, [{
    id: input.extensionId, state: 'setup-required', code: 'extension_desktop_branch_selection_required',
  }]);
  assert.deepEqual(fs.readdirSync(profile), ['extension-desktop-status.json']);
});

test('malformed device credentials cannot reach the gateway', async () => {
  let calls = 0;
  await assert.rejects(provision({
    ...input, cloud: { ...input.cloud, deviceToken: 'invalid\r\nheader' },
    fetcher: async () => { calls++; },
  }), /Invalid device credentials/);
  assert.equal(calls, 0);
});
