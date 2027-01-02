'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare, receiptId } = require('../examples/extensions/quickbooks-practice.cjs');
const shop = 'demo-shop',
  company = 'demo-company';
const source = {
  shop,
  company,
  eventId: 'demo-sale',
  date: '2026-11-01',
  settled: true,
  amountMinor: 1999,
  currency: 'USD',
  taxMinor: 0,
  kind: 'sale',
  item: 'demo-item',
  itemId: '51',
  account: 'demo-account',
  accountId: '27',
};
const job = {
  jobId: 'demo-company:demo-sale',
  document: {
    kind: 'SalesReceipt',
    amountMinor: 1999,
    currency: 'USD',
    item: 'demo-item',
    account: 'demo-account',
  },
};
const refund = {
  jobId: 'demo-company:demo-refund',
  document: { ...job.document, kind: 'RefundReceipt', saleId: job.jobId, amountMinor: 1 },
};
const credit = {
  ...source,
  eventId: 'demo-refund',
  date: '2026-11-03',
  kind: 'refund',
  saleId: 'demo-sale',
  amountMinor: 1,
};
const request = prepare(shop, company, job, source);
const reversal = prepare(shop, company, refund, credit);

test('reviewed events produce stable QuickBooks practice requests in decimal USD', () => {
  assert.deepEqual(request, {
    company,
    entity: 'SalesReceipt',
    requestId: 'posnic-fe6b8f3d9b426964a11cea6b71fbf58d51bec7b4',
    body: {
      DocNumber: 'PN-fe6b8f3d9b426964a1',
      TxnDate: '2026-11-01',
      CurrencyRef: { value: 'USD' },
      DepositToAccountRef: { value: '27' },
      Line: [
        {
          DetailType: 'SalesItemLineDetail',
          Amount: 19.99,
          SalesItemLineDetail: {
            ItemRef: { value: '51' },
            Qty: 1,
            UnitPrice: 19.99,
            TaxCodeRef: { value: 'NON' },
          },
        },
      ],
    },
  });
  assert.equal(reversal.entity, 'RefundReceipt');
  assert.equal(reversal.body.Line[0].Amount, 0.01);
  assert.equal(reversal.body.Line[0].SalesItemLineDetail.UnitPrice, 0.01);
  assert.equal(reversal.body.TxnDate, '2026-11-03');
  assert.equal(reversal.body.DepositToAccountRef.value, '27');
  assert.equal(reversal.body.LinkedTxn, undefined);
  assert.notEqual(request.requestId, reversal.requestId);
  assert.deepEqual(prepare(shop, company, refund, credit), reversal);
  assert.notEqual(
    prepare('demo-other', company, job, { ...source, shop: 'demo-other' }).requestId,
    request.requestId
  );
});

test('unsettled, missing, changed and unsupported source evidence stops a practice export', () => {
  assert.throws(() => prepare(shop, company, job, null));
  for (const change of [
    { shop: 'demo-other' },
    { company: 'demo-elsewhere' },
    { eventId: 'demo-unknown' },
    { settled: false },
    { kind: 'refund' },
    { date: '2026-02-29' },
    { date: '11/01/2026' },
    { currency: 'EUR' },
    { amountMinor: 2000 },
    { taxMinor: 1 },
    { taxMinor: undefined },
    { itemId: '' },
    { accountId: null },
    { account: 'demo-different' },
    { item: 'demo-new' },
    { saleId: 'demo-extra' },
  ])
    assert.throws(() => prepare(shop, company, job, { ...source, ...change }));
  for (const saleId of [undefined, 'demo-wrong', 'demo-refund'])
    assert.throws(() => prepare(shop, company, refund, { ...credit, saleId }));
});

test('an independently constructed refund response must match the reviewed request and recorded ID', () => {
  const result = {
    company,
    response: {
      RefundReceipt: {
        Id: '741',
        DocNumber: 'PN-5ff73e77010cb0edcc',
        TxnDate: '2026-11-03',
        DepositToAccountRef: { name: 'Practice bank', value: '27' },
        CurrencyRef: { value: 'USD' },
        TotalAmt: 0.01,
        TxnTaxDetail: { TotalTax: 0 },
        Line: [
          {
            Id: '1',
            DetailType: 'SalesItemLineDetail',
            Amount: 0.01,
            SalesItemLineDetail: {
              ItemRef: { name: 'Practice item', value: '51' },
              Qty: 1,
              UnitPrice: 0.01,
              TaxCodeRef: { value: 'NON' },
            },
          },
          { DetailType: 'SubTotalLineDetail', Amount: 0.01 },
        ],
      },
    },
  };
  assert.equal(receiptId(reversal, result), '741');
  assert.equal(receiptId(reversal, result, '741'), '741');
  assert.throws(() => receiptId(reversal, result, '742'), /Receipt conflict/);
  assert.throws(() => receiptId(request, result), /Receipt conflict/);
  assert.throws(
    () => receiptId(reversal, { ...result, company: 'demo-other' }),
    /Receipt conflict/
  );
  for (const mutate of [
    (r) => delete r.Id,
    (r) => (r.TotalAmt = 0.02),
    (r) => (r.TxnTaxDetail.TotalTax = 0.01),
    (r) => (r.DocNumber = 'other'),
    (r) => (r.CurrencyRef.value = 'CAD'),
    (r) => (r.TxnDate = '2026-11-01'),
    (r) => (r.DepositToAccountRef.value = '99'),
    (r) => (r.Line[0].SalesItemLineDetail.ItemRef.value = '98'),
    (r) => (r.Line[0].SalesItemLineDetail.Qty = 2),
    (r) => (r.Line[0].SalesItemLineDetail.TaxCodeRef.value = 'TAX'),
    (r) => (r.Line[1].Amount = 1),
    (r) => r.Line.push(r.Line[0]),
    (r) => (r.Line = []),
  ]) {
    const copy = structuredClone(result);
    mutate(copy.response.RefundReceipt);
    assert.throws(() => receiptId(reversal, copy), /Receipt conflict/);
  }
});

const sandboxTest = { skip: !process.env.MONGOMS_SYSTEM_BINARY, timeout: 90000 };
test('sandbox transport binds the company, reconciles lost replies and never posts twice',
  sandboxTest, t => exerciseTransport(t, false));
test('pending refund survives a failed receipt write, provider outage and two till retries',
  sandboxTest, t => exerciseTransport(t, true));

async function exerciseTransport(t, pressure) {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient } = require('mongodb');
  const { sandboxOutbox } = require('../examples/extensions/quickbooks-sandbox.cjs');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('quickbooks_sandbox');
  const grant = { shop, company, environment: 'sandbox', realmId: '123456',
    accessToken: 'synthetic-only', expiresAt: Date.now() + 120000 };
  const docs = new Map(), writes = [], calls = [];
  const { ObjectId } = require('mongodb');
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const branch = { license:new ObjectId(scope.license), branchId:new ObjectId(scope.branchId) };
  const ledger = client.db('practice'), saleId = new ObjectId(), returnId = new ObjectId();
  const records = ledger.collection('practice_pos_receipts');
  await ledger.collection('branches').insertOne({ _id:branch.branchId, license:branch.license,
    currency:'USD', time_zone:'America/New_York' });
  await records.insertOne({ _id:saleId, license:branch.license, branch_id:branch.branchId,
    payment_status:'Paid', sale_process:'Add', currencyCode:'USD', currencyDigits:2,
    sales_total:25, items_total:25, tax:0, date:new Date('2026-11-02T03:30:00Z') });
  const readEvent = require('../examples/extensions/accounting-practice-settlement.cjs')
    .settlementReader(ledger, branch, saleId, returnId);
  const source = await readEvent('demo-sale-1');
  assert.equal(source.amountMinor, 2500);
  for (const flag of ['deleted', 'is_deleted', 'training', 'is_training']) {
    for (const value of [true, 1, 'true', 'unknown', [false]]) {
      await records.updateOne({ _id: saleId }, { $set: { [flag]: value } });
      assert.equal(await readEvent('demo-sale-1'), null);
    }
    await records.updateOne({ _id: saleId }, { $set: { [flag]: '0' } });
    assert.deepEqual(await readEvent('demo-sale-1'), source);
    await records.updateOne({ _id: saleId }, { $unset: { [flag]: '' } });
  }
  const job = { jobId:company + ':' + source.eventId, document:{
    kind:'SalesReceipt', amountMinor:2500, currency:'USD', item:'demo-item', account:'demo-account',
  } };
  const request = prepare(shop, company, job, source);
  let credit, reversal;
  let fault;
  async function fetcher(url, options) {
    calls.push({ url, method: options.method });
    const target = new URL(url);
    assert.equal(target.origin, 'https://sandbox-quickbooks.api.intuit.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-only');
    assert.ok(!url.includes('synthetic-only'));
    if (options.method === 'POST') {
      const expected = writes.length ? reversal : request;
      writes.push(target.searchParams.get('requestid'));
      assert.equal(target.pathname, '/v3/company/123456/' + expected.entity.toLowerCase());
      assert.deepEqual(JSON.parse(options.body), expected.body);
      const row = { ...expected.body, Id: String(40 + writes.length),
        TotalAmt: expected.body.Line[0].Amount, TxnTaxDetail: { TotalTax: 0 } };
      docs.set(row.DocNumber, row);
      // A provider error with the same wording as a local preflight denial
      // still follows an attempted POST and must keep the claim.
      if (writes.length === 1) throw Error('Sandbox authorization denied before dispatch');
      return Response.json({ [expected.entity]: row });
    }
    assert.equal(target.pathname, '/v3/company/123456/query');
    const [, entity, doc] = /^SELECT \* FROM (SalesReceipt|RefundReceipt) WHERE DocNumber = '(PN-[0-9a-f]{18})' MAXRESULTS 2$/.exec(target.searchParams.get('query'));
    if (fault) return fault();
    const row = docs.get(doc);
    return Response.json({ QueryResponse: row ? { [entity]: [row], startPosition: 1, maxResults: 1 } : {} });
  }
  const config = { db, shop, company, realmId: grant.realmId, authorization: () => grant,
    readEvent, fetcher, checkAccess: async () => true };
  const mapping = { id: company, account: source.account, item: source.item };
  assert.throws(() => sandboxOutbox({ ...config, db: client.db('practice') }), /configuration/);
  assert.throws(() => sandboxOutbox({ ...config, checkAccess: undefined }), /configuration/);
  const first = sandboxOutbox(config), second = sandboxOutbox(config);

  const { listenSandbox } = require('../examples/extensions/accounting-practice-connector.cjs');
  const { requestConnector } = require('../api/src/services/extension-connector');
  const fs = require('node:fs'), path = require('node:path');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qbo-binding-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const secret = require('node:crypto').randomBytes(32), secretFile = path.join(directory, 'grant');
  fs.writeFileSync(secretFile, secret);
  const { buildSandboxArchive } = require('../examples/extensions/quickbooks-sandbox-package.cjs');
  const { stageExtensionArchive } = require('../api/src/services/extension-installation');
  const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
  const { privateKey, publicKey } = require('node:crypto').generateKeyPairSync('ed25519');
  const bytes = await buildSandboxArchive(privateKey);
  assert.ok(bytes.equals(await buildSandboxArchive(privateKey)));
  const zip = await require('jszip').loadAsync(bytes);
  assert.equal(JSON.parse(await zip.file('extension.json').async('string')).version, '1.0.0-pilot.3');
  assert.deepEqual(Object.keys(zip.files).sort(), [
    'extension.json', 'index.html', 'manifest.json', 'review.css', 'review.js', 'state.json', 'worker.cjs',
  ]);
  const staged = await stageExtensionArchive(bytes, { root: directory, publicKey });
  const loaded = loadVerifiedDirectory(staged.directory, publicKey);
  let descriptor = { ...loaded.descriptor, packageDigest: loaded.packageDigest };
  assert.equal(descriptor.id, 'example.quickbooks-sandbox');
  assert.equal(descriptor.commands.flush, undefined);
  assert.equal(descriptor.connectorOperations['practice.export'], undefined);
  assert.match(descriptor.accessPolicy.permissions.find(p => p.id === 'reports.export').purpose, /Intuit sandbox/);
  assert.match(await zip.file('index.html').async('string'), /Export sends approved receipts/);
  const actor = { userId: '3'.repeat(24), permissions: ['read', 'write', 'manage'] };
  const binding = { ...scope, userId: actor.userId, shop, company, realmId: config.realmId,
    extensionId: descriptor.id, packageDigest: descriptor.packageDigest };
  const { sandboxTill } = require('../examples/extensions/quickbooks-sandbox-till.cjs');
  const access = require('../api/src/services/extension-access');
  const { executeNamespace } = require('../api/src/services/extension-namespace');
  const key = access.key(scope, descriptor);
  let manager = actor, page, frame;
  const operations = [];
  async function installPilot(local) {
    const { dashboard, upload } = require('./helpers/extension-accounting-dashboard.cjs');
    const root = path.join(directory, 'installed');
    fs.mkdirSync(root);
    const saved = process.env;
    process.env = { ...saved, POSNIC_EXTENSIONS_ROOT: root,
      POSNIC_EXTENSIONS_PUBLIC_KEY: publicKey.export({ format:'pem', type:'spki' }),
      POSNIC_EXTENSION_CONNECTORS_FILE: path.join(directory, 'connector.json') };
    t.after(() => { process.env = saved; });
    delete process.env.POSNIC_EXTENSION_UPDATE_FEED;
    delete process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID;
    // Substitute only the test issuer and envelope source. Check the real
    // review signature, expiration and exact archive binding on each read.
    const review = require('../api/src/services/extension-release-review');
    const signed = await require('../scripts/sign-extension-reviews.cjs').signReviews({
      document: {
        kind: 'posnic-extension-reviews-v2',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        releases: [{ id: descriptor.id, version: descriptor.version, source: 'archive',
          sha256: staged.sha256, execution: 'trusted-node-v1', status: 'approved' }],
      },
      privateKey, publicKey, loadArchive: () => bytes,
    });
    t.mock.method(review, 'approvals', () => review.verifyReview(signed, publicKey, Date.now()));
    const registry = require('../api/src/services/extension-runtime');
    t.after(() => registry.clear());
    const app = require('express')();
    const auth = 'Bearer demo-' + actor.userId;
    app.use(require('express').json());
    app.get('/', (req, res) => res.sendFile(path.resolve('frontend/modules/extensions.html')));
    app.use('/extensions', require('../api/src/routes/extensions.routes').createRouter({
      registry,
      operator: {
        async revalidateOperator(req) {
          if (req.get('Authorization') !== auth) throw Error('Sandbox session ended');
          return { _id: new ObjectId(actor.userId), usertype: 'owner' };
        },
      },
      authenticate(req, res, next) {
        if (req.get('Authorization') !== auth) return res.sendStatus(401);
        req.db = local;
        req.tenantContext = { licenseId:key.license, branchId:key.branch_id };
        req.user = { _id:new ObjectId(actor.userId), usertype:'owner' };
        if (req.path.endsWith('/connector')) operations.push(req.body.operation);
        next();
      },
    }));
    const server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    page = await require('./helpers/extension-renderer.cjs').renderer(t, { width:1100, height:960 });
    page.setDefaultTimeout(9000);
    await dashboard(page, server, auth, scope);
    descriptor = await upload(t, page, { license:key.license, branchId:key.branch_id }, local,
      { root, publicKey, bytes, id:descriptor.id, version:descriptor.version }, {
        filename:'quickbooks-sandbox.zip', permission:/Send approved synthetic sales and refunds/,
        title:'QuickBooks Online sandbox', screenshot:'QuickBooks-sandbox-install.png',
      });
    assert.equal(descriptor.packageDigest, binding.packageDigest);
  }
  async function action(name, message) {
    await frame.getByRole('button', { name, exact:true }).press('Enter');
    await frame.getByText(message, { exact:true }).waitFor();
  }
  async function newTill(name) {
    const local = client.db('quickbooks_till_' + name);
    await local.collection('branches').insertOne({ _id: key.branch_id, license: key.license });
    const installations = local.collection('extension_installations');
    if (name === 'a' && !pressure && process.env.PLAYWRIGHT_MODULE) await installPilot(local);
    else await installations.insertOne({ ...key, enabled: true, packageDigest: descriptor.packageDigest,
      accessConsent: {
        packageDigest: descriptor.packageDigest,
        policyDigest: require('../src/extension-access-policy').digest(descriptor.accessPolicy),
        permissions: descriptor.accessPolicy.permissions.map(p => p.id),
      },
    });
    const open = () => sandboxTill({ db: local, journalDb: db, descriptor, binding, currentActor: () => manager });
    const till = open();
    async function run(command) {
      return executeNamespace(local, scope, descriptor, actor, {
        requestKey: require('node:crypto').randomUUID(), expectedRevision: (await till.read()).revision,
        command: { company, ...command },
      }, access.guardedExecutor({}, local, { scope, descriptor }));
    }
    async function queue(event) {
      await run({ type: 'preview', eventId: event.eventId, settled: true, currency: event.currency,
        cents: event.amountMinor, kind: event.kind, ...(event === credit ? {saleId:source.eventId} : {}) });
      await run({ type: 'approve', eventId: event.eventId, confirmed: true });
    }
    if (name === 'a' && page) {
      await page.evaluate(id => PosnicPro.extensions.showDetails(id), descriptor.id);
      frame = page.frameLocator('iframe');
      await action('Use sandbox mapping', 'Sandbox mapping selected.');
      await action('Preview paid sale · $25.00', 'Review the amount and mapping before approval.');
      await action('Approve export', 'Approved. The receipt is queued.');
    } else {
      await run({ type: 'connect', consent: true, item: source.item, account: source.account });
      await queue(source);
    }
    return { ...till, run, queue, open, installations };
  }
  const a = await newTill('a'), b = await newTill('b');
  await assert.rejects(a.run({ type:'acknowledge', eventId:source.eventId,
    context: { sandboxReceipt: { jobId: job.jobId, receiptId:'41' } } }));
  manager = { ...actor, permissions: ['read'] };
  await assert.rejects(a.read(), /access unavailable/);
  manager = actor;
  await a.installations.updateOne(key, { $set: { 'accessConsent.revoked': true } });
  await assert.rejects(a.read());
  await a.installations.updateOne(key, { $unset: { 'accessConsent.revoked': '' } });
  await assert.rejects(a.acknowledge(company, source.eventId, 3, '41', 1), /receipt mismatch/);
  await first.connect({ ...mapping, consent: true });
  assert.equal(await first.replay(a, source.eventId, {offline:true}), 'offline');
  for (const verdict of [false, undefined, null, 'yes']) {
    const blocked = sandboxOutbox({ ...config, checkAccess: async () => verdict });
    await assert.rejects(blocked.replay(a, source.eventId), /Sandbox access unavailable/);
  }
  assert.equal(calls.length, 0);
  grant.environment = 'production';
  await assert.rejects(first.replay(a, source.eventId), /Reconnect/);
  grant.environment = 'sandbox';
  grant.realmId = '987';
  await assert.rejects(first.replay(a, source.eventId), /Reconnect/);
  grant.realmId = config.realmId;
  const expiry = grant.expiresAt;
  grant.expiresAt = Date.now() - 1;
  await assert.rejects(first.replay(a, source.eventId), /Reconnect/);
  grant.expiresAt = expiry;
  assert.equal(calls.length, 0);
  let approved = true;
  Object.assign(grant, binding);
  const oauthCalls = [];
  const session = 'synthetic-manager-session';
  const redirectUri = 'https://sandbox.example.test/callback';
  const { openSandboxOAuth } = require('../examples/extensions/quickbooks-sandbox-oauth.cjs');
  const storage = { db, key:require('node:crypto').randomBytes(32) };
  const openGrant = () => openSandboxOAuth({
    binding, clientId:'fixture', clientSecret:'fake-client-secret', redirectUri,
    assertAccess: async (owner, operation) => approved && a.assertAccess(owner, operation),
    fetcher:async (url, input) => {
      oauthCalls.push(url);
      if (url.endsWith('revoke')) {
        assert.deepEqual(JSON.parse(input.body), {token:'fake-refresh-token'});
        return new Response('');
      }
      return Response.json({ access_token:'synthetic-only', refresh_token:'fake-refresh-token',
        token_type:'bearer', expires_in:3600, x_refresh_token_expires_in:8640000 });
    },
  }, storage);
  let oauth = await openGrant();
  const options = {
    db, binding, secret, till: a, readEvent: config.readEvent,
    sandbox: {
      authorization: () => ({...oauth.authorization(), branchId:grant.branchId}), fetcher,
      assertAccess: (...args) => oauth.assertAccess(...args),
    },
  };
  await assert.rejects(listenSandbox({ ...options, binding: { ...binding, extensionId: 'example.accounting' } }));
  const service = await listenSandbox(options);
  t.after(() => { service.closeAllConnections(); service.close(); });
  const endpoint = 'http://127.0.0.1:' + service.address().port + '/v1/requests';
  const send = (eventId, overrides = {}) => requestConnector({
    descriptor, scope, actor,
    input: eventId ? { operation: 'sandbox.export', payload: {eventId} } :
      { operation: 'sandbox.reconcile', payload: {} },
    load: async () => [{ ...binding, secretFile, endpoint, enabled: true }], ...overrides,
  });
  const denied = { code: 'extension_connector_failed' };
  await assert.rejects(send(source.eventId), denied);
  const consent = new URL(await oauth.begin(session));
  await oauth.complete(session, redirectUri + '?code=synthetic&realmId=' + binding.realmId +
    '&state=' + consent.searchParams.get('state'));
  assert.equal(oauthCalls.length, 1);
  oauth = await openGrant();
  assert.throws(oauth.authorization);
  assert.doesNotMatch(JSON.stringify(await db.collection('sandbox_oauth_grants').findOne()),
    /fake-refresh-token|fake-client-secret|synthetic-only/);
  await assert.rejects(send(source.eventId, {actor: {...actor, permissions:['read']}}),
    { code: 'extension_connector_permission_denied' });
  await assert.rejects(send(source.eventId, {actor: {...actor, userId: '4'.repeat(24)}}), denied);
  await assert.rejects(send(source.eventId, {input:{operation:'sandbox.export',
    payload:{eventId:source.eventId, realmId:'123456'}}}), denied);
  approved = false;
  await assert.rejects(send(source.eventId), denied);
  approved = true;
  grant.branchId = '5'.repeat(24);
  await assert.rejects(send(source.eventId), denied);
  grant.branchId = scope.branchId;
  assert.equal(calls.length, 0);
  for (const bad of [
    () => Response.redirect('https://example.test/', 302),
    () => new Response('synthetic-only', {status:401}),
    () => Response.json({ Fault: {message:'synthetic-only'} }),
    () => Response.json({ QueryResponse: { RefundReceipt: [] } }),
    () => Response.json({ QueryResponse: { totalCount: 1 } }),
  ]) {
    fault = bad;
    await assert.rejects(first.replay(a, source.eventId), /Sandbox query unavailable|Invalid sandbox/);
  }
  fault = undefined;
  // After a clean lookup, access can expire between the claim and the POST.
  // A later attempt must still be possible if no write left the supervisor.
  const journal = db.collection('sandbox_export_journal');
  for (const reason of ['access', 'expiry']) {
    let checkedClaim = false;
    const interrupted = sandboxOutbox({ ...config, async checkAccess() {
      if (!(await journal.findOne({ 'jobs.jobId': job.jobId }))) return true;
      checkedClaim = true;
      if (reason === 'access') throw Error('synthetic access change');
      grant.expiresAt = Date.now() - 1;
      return true;
    } });
    try {
      await assert.rejects(interrupted.replay(a, source.eventId), /Sandbox authorization required/);
    } finally {
      grant.expiresAt = expiry;
    }
    assert.equal(checkedClaim, true);
    assert.deepEqual(writes, []);
    assert.deepEqual((await journal.findOne()).jobs, []);
  }
  // A manager can revoke the queued export while the last settlement
  // read is waiting, after the connector already checked the writer.
  const local = client.db('quickbooks_till_a');
  const approval = async () => ({
    packageDigest: descriptor.packageDigest,
    policyDigest: require('../src/extension-access-policy').digest(descriptor.accessPolicy),
    expectedRevision: (await a.installations.findOne(key)).accessRevision || 0,
    permissions: descriptor.accessPolicy.permissions.map(p => p.id),
  });
  const decide = input => access.save(local, scope, descriptor, actor, input);
  const queued = await a.read();
  const priorDecision = await approval();
  let reserved = false, revoked = false;
  const interrupted = sandboxOutbox({
    ...config,
    async checkAccess() {
      const allowed = await a.assertAccess(binding, 'sandbox.export');
      reserved = !!await journal.findOne({ 'jobs.jobId': job.jobId });
      return allowed;
    },
    async readEvent(id) {
      const event = await readEvent(id);
      if (reserved && !revoked) {
        await decide({ ...priorDecision, revoke: true });
        revoked = true;
      }
      return event;
    },
  });
  const dispatch = await interrupted.replay(a, source.eventId).catch(error => error);
  assert.equal(revoked, true);
  assert.deepEqual(writes, []);
  assert.match(dispatch.message, /Sandbox authorization required/);
  assert.deepEqual((await journal.findOne()).jobs, []);
  await assert.rejects(decide(priorDecision), { code: 'extension_access_revision_conflict' });
  await decide(await approval());
  assert.deepEqual(await a.read(), queued);
  let captured;
  const outcome = await send(source.eventId, {fetcher: async (url, input) => {
    captured = {method: input.method, headers: input.headers, body: input.body};
    return fetch(url, input);
  }});
  assert.deepEqual(outcome, {status:'uncertain'});
  assert.equal((await fetch(endpoint, captured)).status, 403);
  assert.deepEqual(writes, [request.requestId]);
  // An accepted write with a lost reply must stay claimed through restart,
  // even when the original user tries to replay an older consent decision.
  const uncertain = await journal.findOne();
  const stale = await approval();
  await decide({ ...stale, revoke: true });
  const restart = require('node:child_process').fork(require.resolve('./helpers/quickbooks-restart.cjs'), [], {
    env: Object.fromEntries(['NODE_PATH', 'SystemRoot', 'PATH', 'TEMP', 'TMP']
      .filter(key => process.env[key]).map(key => [key, process.env[key]])),
    timeout: 20000, windowsHide: true,
  });
  const finished = require('node:events').once(restart, 'exit');
  restart.send({ uri: mongo.getUri(), directory: staged.directory,
    publicKey: publicKey.export({ format:'pem', type:'spki' }), actor, binding, stale,
    eventId: source.eventId });
  assert.deepEqual(await finished, [0, null]);
  assert.deepEqual(await journal.findOne(), uncertain);
  assert.deepEqual(writes, [request.requestId]);
  await decide(await approval());
  assert.deepEqual(await a.open().read(), queued);
  const original = docs.get(request.body.DocNumber);
  fault = () => Response.json({ QueryResponse: { SalesReceipt: [original, original] } });
  await assert.rejects(second.replay(b, source.eventId), /Receipt conflict/);
  fault = () => {
    grant.accessToken = 'rotated';
    return Response.json({ QueryResponse: { SalesReceipt: [original] } });
  };
  await assert.rejects(first.replay(a, source.eventId), /Sandbox query unavailable/);
  assert.equal((await a.read()).state.jobs[0].status, 'queued');
  grant.accessToken = 'synthetic-only';
  fault = undefined;
  docs.clear();
  assert.equal(await second.replay(b, source.eventId), 'uncertain');
  docs.set(request.body.DocNumber, original);
  assert.equal((await first.reconcile())[0].status, 'awaiting-acknowledgement');
  assert.equal(await second.replay(b, source.eventId), 'posted');
  await assert.rejects(a.acknowledge(company, source.eventId, 3, '99', 1), /receipt mismatch/);
  await assert.rejects(a.acknowledge(company, source.eventId, 3, '41', 2), /receipt mismatch/);
  await assert.rejects(a.acknowledge(company, source.eventId, 2, '41', 1), /extension_revision_conflict/);
  await a.installations.updateOne(key, { $set: { enabled: false } });
  await assert.rejects(a.acknowledge(company, source.eventId, 3, '41', 1), /extension_access_revoked/);
  await a.installations.updateOne(key, { $set: { enabled: true } });
  assert.equal((await a.read()).state.jobs[0].status, 'queued');
  if (page) {
    fs.writeFileSync(process.env.POSNIC_EXTENSION_CONNECTORS_FILE,
      JSON.stringify([{ ...binding, secretFile, endpoint, enabled:true }]), { flag:'wx', mode:0o600 });
    await frame.getByText(/Export sends approved receipts/).waitFor();
    await frame.getByRole('button', {name:'Disconnect this till', exact:true}).waitFor();
    await frame.getByRole('button', {name:'Export to QuickBooks sandbox'}).last().press('Enter');
    await frame.getByText('Receipt verified in the connected Intuit sandbox company.').waitFor();
  }
  assert.equal(await first.replay(a, source.eventId), 'posted');
  const date = new Date('2026-11-03T16:00:00Z'), ref = 'RFS' + returnId.toHexString();
  await records.updateOne({ _id:saleId }, { $set: {
    sale_process:'PartialReturn', items_total:20, refund_reconciliation_pending:true,
    items_return:[{ returnArray:{ returnId:ref, returnDate:date, itemsTotalAmount:5, returnObjId:returnId } }],
    return_refund_transactions:[{ return_id:ref, return_obj_id:returnId, created_at:date, amount:5 }],
  } });
  assert.equal(await readEvent('demo-refund-2'), null);
  await records.updateOne({ _id:saleId }, { $unset:{ refund_reconciliation_pending:'' } });
  credit = await readEvent('demo-refund-2');
  assert.equal(credit.amountMinor, 500);
  reversal = prepare(shop, company, { jobId:company + ':' + credit.eventId,
    document:{ ...job.document, kind:'RefundReceipt', saleId:job.jobId, amountMinor:500 } }, credit);
  if (page) {
    await action('Preview refund · $5.00', 'Review the refund against its original sale.');
    await action('Approve export', 'Approved. The receipt is queued.');
  } else await a.queue(credit);
  await b.queue(credit);
  const saleClaims = (await journal.findOne()).jobs;
  assert.equal(saleClaims.length, 1);
  assert.equal(saleClaims[0].receiptId, '41');
  let originalRechecked = false;
  const deniedRefund = sandboxOutbox({ ...config,
    async fetcher(url, options) {
      const result = await fetcher(url, options);
      if (options.method === 'GET' && (await journal.findOne()).jobs.length === 2)
        originalRechecked = true;
      return result;
    },
    async checkAccess() {
      if (originalRechecked) throw Error('synthetic refund access change');
      return true;
    },
  });
  await assert.rejects(deniedRefund.replay(a, credit.eventId), /Sandbox authorization required/);
  assert.equal(originalRechecked, true);
  assert.deepEqual((await journal.findOne()).jobs, saleClaims);
  assert.deepEqual(writes, [request.requestId]);
  if (pressure) {
    const before = await records.findOne({ _id: saleId });
    const pending = await a.read();
    const update = journal.updateOne.bind(journal);
    let refused = 0;
    const failure = t.mock.method(journal, 'updateOne', async (filter, change, ...args) => {
      if (change.$set?.['jobs.$.receiptId'] === '42') {
        refused++;
        throw Object.assign(Error('Synthetic storage pressure'), { code: 'ENOSPC' });
      }
      return update(filter, change, ...args);
    });
    // Inject only into this supervisor's journal. Both tills use the same
    // MongoDB data, and the replacement supervisor opens a fresh collection.
    const constrained = sandboxOutbox({ ...config, db: {
      databaseName: db.databaseName,
      collection: name => name === 'sandbox_export_journal' ? journal : db.collection(name),
    } });
    try {
      assert.equal(await constrained.replay(a, credit.eventId), 'uncertain');
      assert.equal(refused, 1);
    } finally {
      failure.mock.restore();
    }
    const held = await journal.findOne();
    assert.equal(held.jobs.length, 2);
    assert.deepEqual(held.jobs[0], saleClaims[0]);
    assert.equal(held.jobs[1].posted, false);
    assert.equal(held.jobs[1].receiptId, undefined);
    assert.equal(held.jobs[1].request.requestId, reversal.requestId);
    assert.deepEqual(writes, [request.requestId, reversal.requestId]);
    fault = () => new Response('', { status: 503 });
    try {
      await Promise.all([a, b].map(till => assert.rejects(
        sandboxOutbox(config).replay(till.open(), credit.eventId), /Sandbox query unavailable/
      )));
      assert.deepEqual(await journal.findOne(), held);
      assert.deepEqual(await a.open().read(), pending);
      assert.deepEqual(await records.findOne({ _id: saleId }), before);
      assert.deepEqual(writes, [request.requestId, reversal.requestId]);
    } finally {
      fault = undefined;
    }
    assert.equal((await sandboxOutbox(config).reconcile(a.open()))[1].status, 'awaiting-acknowledgement');
  }
  const priorRefund = await records.findOne({ _id: saleId });
  const verified = 'Receipt verified in the connected Intuit sandbox company.';
  const unconfirmed = 'Receipt unconfirmed. Reconcile receipts before retrying.';
  await Promise.all([
    page ? action('Export to QuickBooks sandbox', /Receipt verified in the connected|Receipt unconfirmed\./)
      : send(credit.eventId),
    second.replay(b, credit.eventId),
  ]);
  assert.equal(await second.replay(b, credit.eventId), 'posted');
  let retried = false;
  if (!page) await send(credit.eventId);
  else if (await frame.getByText(unconfirmed, { exact:true }).isVisible()) {
    await action('Reconcile receipts', /awaiting local confirmation/);
    await action('Export to QuickBooks sandbox', verified);
    retried = true;
  }
  for (const till of [a,b]) {
    const saved = await till.open().read();
    assert.equal(saved.revision, 7);
    assert.deepEqual(saved.state.receipts.map(r => r.receiptId), ['41','42']);
  }
  assert.deepEqual(writes, [request.requestId, reversal.requestId]);
  assert.deepEqual((await send()).map(r => r.status), ['matched','matched']);
  assert.deepEqual(await records.findOne({ _id: saleId }), priorRefund);
  const settled = (await journal.findOne()).jobs;
  assert.deepEqual(settled.map(j => [j.posted, j.receiptId, j.document.amountMinor]),
    [[true, '41', 2500], [true, '42', 500]]);
  if (page) {
    await frame.getByRole('button', {name:'Refresh'}).press('Enter');
    await frame.locator('#message:empty').waitFor({ state:'attached' });
    await frame.getByText(/Refund · .* · Posted/).waitFor();
    await action('Reconcile receipts', '2 sandbox receipts matched.');
    assert.equal(await frame.getByText(/No connection to Intuit|Post to simulator/).count(), 0);
    await frame.getByText('Available to refund · $20.00').waitFor();
    assert.deepEqual(operations, ['sandbox.export', 'sandbox.export',
      ...(retried ? ['sandbox.reconcile', 'sandbox.export'] : []), 'sandbox.reconcile']);
    if (process.env.PRINT_EVIDENCE_DIR) await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'QuickBooks-sandbox.png'), fullPage:true,
    });
    if (!retried) {
      const complete = await journal.findOne();
      const selector = { _id: complete._id };
      const writesBefore = [...writes];
      try {
        await journal.replaceOne(selector, { ...complete, jobs: complete.jobs.slice(0, 1) });
        await frame.getByRole('button', { name: 'Reconcile receipts' }).press('Enter');
        const status = frame.getByRole('status');
        await status.filter({ hasText: 'demo-refund-2' }).waitFor();
        const warning = await status.innerText();
        assert.match(warning, /Missing from the shared journal/);
        assert.match(warning, /Pause exports/);
        assert.match(warning, /every till/);
        assert.match(warning, /Do not resend/);
        assert.doesNotMatch(warning, /orphan|receipts matched/);
        // Keep the recovery message readable in a narrow till window.
        const fits = await status.evaluate(element => {
          const original = element.style.cssText;
          try {
            element.style.width = '280px';
            element.style.fontSize = '200%';
            element.dir = 'rtl';
            return element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight;
          } finally {
            element.style.cssText = original;
            element.removeAttribute('dir');
          }
        });
        assert.equal(fits, true);
        assert.deepEqual(writes, writesBefore);
      } finally {
        await journal.replaceOne(selector, complete);
      }
      await action('Reconcile receipts', '2 sandbox receipts matched.');
      assert.deepEqual(writes, writesBefore);
    }
  }
  const beforeDisconnect = calls.length;
  await oauth.disconnect();
  assert.equal(await db.collection('sandbox_oauth_grants').countDocuments(), 0);
  oauth = await openGrant();
  await assert.rejects(send(source.eventId), denied);
  assert.equal(calls.length, beforeDisconnect);
  assert.equal(oauthCalls.length, 2);
  assert.equal(oauthCalls[1], 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke');
  for (const collection of [db.collection('sandbox_export_journal'),
    client.db('quickbooks_till_a').collection('extension_namespaces')]) {
    assert.doesNotMatch(JSON.stringify(await collection.findOne()),
      /fake-refresh-token|fake-client-secret|synthetic-only/);
  }
  docs.get(reversal.body.DocNumber).Id = '99';
  await assert.rejects(first.replay(a, credit.eventId), /Receipt conflict/);
  assert.equal((await first.reconcile())[1].status, 'conflict');
  assert.equal(JSON.stringify(await db.collection('sandbox_export_journal').findOne()).includes(grant.accessToken), false);
  await first.disconnect();
  const count = calls.length;
  await assert.rejects(second.replay(b, source.eventId), /disconnected/);
  assert.equal(calls.length, count);
  assert.equal(writes.length, 2);
}

// Exercise actual reservation filters against a single synthetic document. The
// in-memory adapter cannot establish MongoDB durability or process isolation.
async function delayedTransport(database) {
  const { createRequire } = require('node:module');
  const api = createRequire(require.resolve('../api/package.json'));
  const sift = createRequire(api.resolve('mongoose'))('sift').default;
  const { sandboxOutbox } = require('../examples/extensions/quickbooks-sandbox.cjs');
  const mapping = { id: company, item: source.item, account: source.account };
  const state = { company: mapping, receipts: [], jobs: [job, refund].map(j => ({ ...j, status: 'queued' })) };
  const f = { revision: 1, writes: [], receipts: new Map(), acknowledgements: [], visible: true };
  const journal = {
    async findOne(filter) {
      return f.row && sift(filter)(f.row) ? structuredClone(f.row) : null;
    },
    async updateOne(filter, update, options) {
      if (!f.row && options?.upsert) f.row = { ...filter, ...update.$setOnInsert };
      if (!sift(filter)(f.row)) return { acknowledged: true, modifiedCount: 0 };
      const row = f.row;
      if (update.$push) row.jobs.push(structuredClone(update.$push.jobs));
      if (update.$pull) row.jobs = row.jobs.filter(j => !sift(update.$pull.jobs)(j));
      for (const [key, value] of Object.entries(update.$inc || {})) row[key] = (row[key] || 0) + value;
      for (const [key, value] of Object.entries(update.$set || {})) {
        if (!key.startsWith('jobs.$.')) row[key] = value;
        else {
          const id = filter['jobs.jobId'] || filter.jobs.$elemMatch.jobId;
          row.jobs.find(j => j.jobId === id)[key.slice(7)] = value;
        }
      }
      return { acknowledged: !f.loseJournalAck, modifiedCount: 1 };
    },
  };
  f.till = {
    async read() { return { revision: f.revision, state: structuredClone(state) }; },
    async acknowledge(id, event, revision, receipt, connectionRevision) {
      assert.equal(id, company);
      assert.equal(revision, f.revision++);
      assert.equal(connectionRevision, database ? (await database().collection('sandbox_export_journal').findOne()).connectionRevision : f.row.connectionRevision);
      const entry = state.jobs.find(j => j.jobId === company + ':' + event);
      entry.status = 'posted';
      state.receipts.push({ jobId: entry.jobId, document: structuredClone(entry.document), receiptId: receipt });
      f.acknowledgements.push(receipt);
      return { posted: true };
    },
  };
  f.open = () => sandboxOutbox({
    db: database ? database() : { databaseName: 'quickbooks_sandbox', collection: () => journal },
    shop, company, realmId: '5678',
    authorization: () => ({ environment: 'sandbox', realmId: '5678', shop, company,
      expiresAt: Date.now() + 60000, accessToken: 'synthetic-only' }),
    readEvent: async id => id === source.eventId ? { ...source, settled: !f.corrected } :
      id === credit.eventId ? credit : f.extraEvent,
    checkAccess: async () => {
      if (f.pause && f.row.jobs.length) {
        const pause = f.pause;
        delete f.pause;
        await pause();
      }
      return true;
    },
    async fetcher(url, options) {
      if (options.method === 'POST') {
        const body = JSON.parse(options.body);
        const row = { ...body, TotalAmt: body.Line[0].Amount, TxnTaxDetail: { TotalTax: 0 },
          Id: String(101 + f.writes.length) };
        f.writes.push(new URL(url).searchParams.get('requestid'));
        f.receipts.set(body.DocNumber, row);
        throw new DOMException('synthetic lost acknowledgement', 'TimeoutError');
      }
      const query = new URL(url).searchParams.get('query');
      const [, entity, number] = /FROM (\w+) WHERE DocNumber = '([^']+)'/.exec(query);
      if (f.beforeRefund && f.row.jobs.length === 2) {
        // Inject the correction once, even when dispatch rechecks the provider.
        f.pause = f.beforeRefund;
        delete f.beforeRefund;
      }
      const row = f.visible && f.receipts.get(number);
      if (row && f.onReceipt) await f.onReceipt(entity);
      return Response.json({ QueryResponse: row ? { [entity]: [row] } : {} });
    },
  });
  f.connect = () => f.open().connect({ ...mapping, consent: true });
  await f.connect();
  return f;
}

for (const change of ['disconnect', 'reconnect', 'till', 'settlement']) {
  test('sandbox dispatch rechecks ' + change + ' after waiting for access', async () => {
    const f = await delayedTransport();
    f.pause = async () => {
      if (change === 'till') f.revision++;
      else if (change === 'settlement') f.corrected = true;
      else {
        await f.open().disconnect();
        if (change === 'reconnect') await f.connect();
      }
    };
    await assert.rejects(f.open().replay(f.till, source.eventId), /Sandbox authorization required/);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.row.jobs, []);
    assert.deepEqual(f.acknowledgements, []);
  });
}

test('accepted sale and refund timeouts survive delayed visibility and outbox reopening', async () => {
  const f = await delayedTransport();
  for (const [index, event] of [source, credit].entries()) {
    const replay = () => f.open().replay(f.till, event.eventId);
    assert.equal(await replay(), 'uncertain');
    f.visible = false;
    assert.deepEqual(await Promise.all([replay(), replay()]), ['uncertain', 'uncertain']);
    assert.equal(f.writes.length, index + 1);
    assert.equal(f.acknowledgements.length, index);
    assert.equal(f.row.jobs[index].posted, false);
    f.visible = true;
    assert.equal(await replay(), 'posted');
    assert.equal(await replay(), 'posted');
  }
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(f.acknowledgements, ['101', '102']);
  assert.deepEqual(await f.open().reconcile(f.till), [job, refund].map(j => ({ jobId: j.jobId, status: 'matched' })));
  assert.equal(JSON.stringify(f.row).includes('synthetic-only'), false);
});

for (const posted of [false, true]) {
  test('refund replay rejects a same-revision journal replacement during lookup, posted=' + posted, async () => {
    const f = await delayedTransport();
    const replay = event => f.open().replay(f.till, event.eventId);
    assert.equal(await replay(source), 'uncertain');
    assert.equal(await replay(source), 'posted');
    assert.equal(await replay(credit), 'uncertain');
    if (posted) assert.equal(await replay(credit), 'posted');
    const original = structuredClone(f.row);
    const local = await f.till.read();
    f.onReceipt = async entity => {
      if (entity !== 'RefundReceipt') return;
      delete f.onReceipt;
      f.row.jobs[1].receiptId = '999';
    };
    await assert.rejects(replay(credit), /Receipt conflict|journal changed/);
    assert.equal(f.row.jobs[1].receiptId, '999');
    assert.equal(f.row.jobs[1].posted, posted);
    assert.deepEqual(await f.till.read(), local);
    f.row = original;
    assert.equal(await replay(credit), 'posted');
    assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
    assert.deepEqual(f.acknowledgements, ['101', '102']);
  });
}

test('a refund claim lost during the last lookup cannot turn replay into a new dispatch', async () => {
  const f = await delayedTransport();
  const replay = event => f.open().replay(f.till, event.eventId);
  assert.equal(await replay(source), 'uncertain');
  assert.equal(await replay(source), 'posted');
  assert.equal(await replay(credit), 'uncertain');
  const saved = structuredClone(f.row);
  let reads = 0;
  f.onReceipt = async entity => {
    if (entity !== 'RefundReceipt' || ++reads !== 2) return;
    f.row.jobs.pop();
    f.receipts.delete(reversal.body.DocNumber);
  };
  const receipt = f.receipts.get(reversal.body.DocNumber);
  await assert.rejects(replay(credit), /journal changed/);
  assert.equal(reads, 2);
  assert.equal(f.row.jobs.length, 1);
  assert.deepEqual(f.acknowledgements, ['101']);
  f.row = saved;
  f.receipts.set(reversal.body.DocNumber, receipt);
  assert.equal(await replay(credit), 'posted');
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(f.acknowledgements, ['101', '102']);
});

test('a changed earlier refund blocks the second till after a lost local acknowledgement', async () => {
  const f = await delayedTransport();
  const first = event => f.open().replay(f.till, event.eventId);
  assert.equal(await first(source), 'uncertain');
  assert.equal(await first(source), 'posted');
  assert.equal(await first(credit), 'uncertain');
  const acknowledge = f.till.acknowledge;
  f.till.acknowledge = async () => { throw Error('lost local acknowledgement'); };
  await assert.rejects(first(credit), /lost local acknowledgement/);
  f.till.acknowledge = acknowledge;
  assert.equal(f.row.jobs[1].posted, true);
  assert.deepEqual(f.acknowledgements, ['101']);

  const balance = { ...credit, eventId: 'demo-balance', amountMinor: source.amountMinor - credit.amountMinor };
  const entry = { jobId: company + ':' + balance.eventId, status: 'queued',
    document: { ...refund.document, amountMinor: balance.amountMinor } };
  f.extraEvent = balance;
  const state = { company: (await f.till.read()).state.company, jobs: [entry], receipts: [] };
  const other = {
    async read() { return { revision: 1 + state.receipts.length, state: structuredClone(state) }; },
    async acknowledge(id, eventId, revision, receiptId) {
      assert.deepEqual([id, eventId, revision, receiptId], [company, balance.eventId, 1, '103']);
      entry.status = 'posted';
      state.receipts.push({ jobId: entry.jobId, document: entry.document, receiptId });
      return { posted: true };
    },
  };
  const next = () => f.open().replay(other, balance.eventId);
  const prior = structuredClone(f.row.jobs);
  // The first refund already consumes a cent even though its till did not
  // receive the acknowledgement. The other till cannot refund the full sale.
  balance.amountMinor++;
  entry.document.amountMinor++;
  await assert.rejects(next(), /Refund exceeds the shared balance/);
  assert.deepEqual(f.row.jobs, prior);
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  balance.amountMinor--;
  entry.document.amountMinor--;
  const earlier = f.receipts.get(reversal.body.DocNumber);
  let changed = false;
  f.onReceipt = entity => {
    if (entity === 'RefundReceipt' && f.row.jobs.length === 3 && !changed) {
      f.pause = () => { earlier.TotalAmt = 0; changed = true; };
    }
  };
  await assert.rejects(next(), /Sandbox authorization required/);
  assert.equal(changed, true);
  assert.deepEqual(f.row.jobs, prior);
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(state.receipts, []);
  assert.equal((await f.open().reconcile(other))[1].status, 'conflict');

  earlier.TotalAmt = credit.amountMinor / 100;
  delete f.onReceipt;
  assert.equal(await next(), 'uncertain');
  assert.equal(await next(), 'posted');
  assert.equal(await first(credit), 'posted');
  assert.equal(await next(), 'posted');
  assert.deepEqual(f.acknowledgements, ['101', '102']);
  assert.equal(state.receipts.length, 1);
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId, prepare(shop, company, entry, balance).requestId]);
  assert.deepEqual((await f.open().reconcile(other)).map(row => row.status), ['matched', 'matched', 'matched']);
});

test('a restored journal cannot hide a refund recorded on the till', async () => {
  const f = await delayedTransport();
  for (const event of [source, credit]) {
    assert.equal(await f.open().replay(f.till, event.eventId), 'uncertain');
    assert.equal(await f.open().replay(f.till, event.eventId), 'posted');
  }
  const complete = structuredClone(f.row);
  f.row.jobs.pop();
  const restored = structuredClone(f.row);
  const read = f.till.read;
  const next = { ...credit, eventId: 'demo-after-restore', amountMinor: source.amountMinor };
  f.extraEvent = next;
  const queued = { jobId: company + ':' + next.eventId, status: 'queued',
    document: { ...refund.document, amountMinor: next.amountMinor } };
  f.till.read = async () => {
    const local = await read();
    local.state.jobs.push(structuredClone(queued));
    return local;
  };
  const replay = () => f.open().replay(f.till, next.eventId);
  await assert.rejects(replay(), /Receipt conflict/);
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(f.row, restored);
  assert.deepEqual(await f.open().reconcile(f.till), [
    { jobId: job.jobId, status: 'matched' },
    { jobId: refund.jobId, status: 'orphan' },
  ]);
  for (const missing of ['jobs', 'receipts']) {
    f.till.read = async () => {
      const local = await read();
      local.state[missing].pop();
      return local;
    };
    assert.equal((await f.open().reconcile(f.till)).at(-1).status, 'orphan');
  }
  f.till.read = async () => {
    const local = await read();
    local.state.jobs.push(queued, { ...queued, jobId: 'demo-other:demo-sale', status: 'posted' });
    local.state.receipts.push({ jobId: 'demo-other:demo-sale', receiptId: 'other' });
    return local;
  };
  f.row = complete;
  await assert.rejects(replay(), /Refund exceeds the shared balance/);
  assert.deepEqual((await f.open().reconcile(f.till)).map(r => r.status), ['matched', 'matched']);
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(f.acknowledgements, ['101', '102']);
});

test('correction to the original settlement during refund access check prevents the credit', async () => {
  const f = await delayedTransport();
  assert.equal(await f.open().replay(f.till, source.eventId), 'uncertain');
  assert.equal(await f.open().replay(f.till, source.eventId), 'posted');
  const sale = structuredClone(f.row.jobs[0]);
  f.beforeRefund = () => { f.corrected = true; };
  await assert.rejects(f.open().replay(f.till, credit.eventId), /Sandbox authorization required/);
  assert.equal(f.corrected, true);
  assert.deepEqual(f.writes, [request.requestId]);
  assert.deepEqual(f.row.jobs, [sale]);
  assert.deepEqual(f.acknowledgements, ['101']);
  assert.equal(f.pause, undefined);
  f.corrected = false;
  assert.equal(await f.open().replay(f.till, credit.eventId), 'uncertain');
  assert.equal(await f.open().replay(f.till, credit.eventId), 'posted');
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
});

test('disconnect after acceptance preserves the uncertain claim across renewed consent', async () => {
  const f = await delayedTransport();
  const replay = () => f.open().replay(f.till, source.eventId);
  assert.equal(await replay(), 'uncertain');
  const claims = structuredClone(f.row.jobs);
  f.visible = false;
  await f.open().disconnect();
  await assert.rejects(replay(), /disconnected/);
  await f.connect();
  assert.equal(await replay(), 'uncertain');
  assert.deepEqual(f.row.jobs, claims);
  assert.deepEqual(f.acknowledgements, []);
  f.visible = true;
  assert.equal(await replay(), 'posted');
  assert.deepEqual(f.writes, [request.requestId]);
  assert.deepEqual(f.acknowledgements, ['101']);
});

for (const event of [source, credit]) {
  test('corrected settlement during final ' + event.kind + ' lookup preserves the claim', async () => {
    const f = await delayedTransport();
    const replay = () => f.open().replay(f.till, event.eventId);
    if (event === credit) {
      assert.equal(await f.open().replay(f.till, source.eventId), 'uncertain');
      assert.equal(await f.open().replay(f.till, source.eventId), 'posted');
    }
    assert.equal(await replay(), 'uncertain');
    const claims = structuredClone(f.row.jobs);
    const writes = [...f.writes];
    const acknowledgements = [...f.acknowledgements];
    let seen = 0;
    f.onReceipt = entity => {
      if (entity === claims.at(-1).document.kind && ++seen === 2) f.corrected = true;
    };
    await assert.rejects(replay(), /settled demo event|settlement changed/);
    assert.equal(seen, 2);
    assert.deepEqual(f.row.jobs, claims);
    assert.deepEqual(f.acknowledgements, acknowledgements);
    delete f.onReceipt;
    f.corrected = false;
    await f.open().disconnect();
    await assert.rejects(replay(), /disconnected/);
    await f.connect();
    assert.equal(await replay(), 'posted');
    assert.deepEqual(f.writes, writes);
    assert.deepEqual(f.acknowledgements, [...acknowledgements, event === source ? '101' : '102']);
  });
}

for (const event of [source, credit]) {
  test('posted ' + event.kind + ' replay requires the same till after provider lookup', async () => {
    const f = await delayedTransport();
    for (const prior of event === credit ? [source, credit] : [source]) {
      assert.equal(await f.open().replay(f.till, prior.eventId), 'uncertain');
      assert.equal(await f.open().replay(f.till, prior.eventId), 'posted');
    }
    const journal = structuredClone(f.row);
    const writes = [...f.writes];
    const acknowledgements = [...f.acknowledgements];
    const replay = () => f.open().replay(f.till, event.eventId);
    const originalRead = f.till.read;
    for (const change of ['revision', 'busy', 'mapping', 'job']) {
      let changed = false;
      f.onReceipt = entity => { if (entity === journal.jobs.at(-1).document.kind) changed = true; };
      f.till.read = async () => {
        const local = await originalRead();
        if (changed) {
          if (change === 'revision') ++local.revision;
          if (change === 'busy') local.busy = true;
          if (change === 'mapping') local.state.company.account = 'demo-other';
          if (change === 'job') local.state.jobs.find(j => j.jobId === journal.jobs.at(-1).jobId).status = 'queued';
        }
        return local;
      };
      await assert.rejects(replay(), /Till disconnected or changed/, change);
      assert.equal(changed, true);
      f.till.read = originalRead;
      delete f.onReceipt;
      assert.equal(await replay(), 'posted');
      assert.deepEqual(f.row, journal);
      assert.deepEqual(f.writes, writes);
      assert.deepEqual(f.acknowledgements, acknowledgements);
    }
  });
}

test('reconciliation refuses a settlement correction during its last provider read', async () => {
  const f = await delayedTransport();
  assert.equal(await f.open().replay(f.till, source.eventId), 'uncertain');
  assert.equal(await f.open().replay(f.till, source.eventId), 'posted');
  let seen = 0;
  f.onReceipt = () => { if (++seen === 2) f.corrected = true; };
  await assert.rejects(f.open().reconcile(f.till), /events changed/);
  assert.equal(seen, 2);
  assert.deepEqual(f.writes, [request.requestId]);
  assert.deepEqual(f.acknowledgements, ['101']);
});

for (const event of [source, credit]) {
  test('sandbox ' + event.kind + ' requires consistent local receipt evidence', async () => {
    const f = await delayedTransport();
    const replay = () => f.open().replay(f.till, event.eventId);
    for (const prior of event === credit ? [source, credit] : [source]) {
      assert.equal(await f.open().replay(f.till, prior.eventId), 'uncertain');
      assert.equal(await f.open().replay(f.till, prior.eventId), 'posted');
    }
    const read = f.till.read;
    const writes = [...f.writes];
    const journal = structuredClone(f.row);
    const acks = [...f.acknowledgements];
    for (const change of ['missing', 'duplicate', 'identity', 'amount', 'job']) {
      f.till.read = async () => {
        const local = await read();
        const records = local.state.receipts;
        if (change === 'missing') records.pop();
        if (change === 'duplicate') records.push(structuredClone(records.at(-1)));
        if (change === 'identity') records.at(-1).receiptId = 'unrelated';
        if (change === 'amount') ++records.at(-1).document.amountMinor;
        if (change === 'job') ++local.state.jobs.find(j => j.jobId === records.at(-1).jobId).document.amountMinor;
        return local;
      };
      assert.equal((await f.open().reconcile(f.till)).at(-1).status, 'conflict', change);
      await assert.rejects(replay(), /Receipt conflict|Event conflict/, change);
      if (event === source)
        await assert.rejects(f.open().replay(f.till, credit.eventId), /Receipt conflict/, change);
      assert.deepEqual(f.row, journal);
      assert.deepEqual(f.writes, writes);
      assert.deepEqual(f.acknowledgements, acks);
    }
    f.till.read = read;
    assert.equal((await f.open().reconcile(f.till)).at(-1).status, 'matched');
    assert.equal(await replay(), 'posted');
    assert.deepEqual(f.writes, writes);
  });
}

test('a local receipt change during sandbox reconciliation invalidates the report even at the same revision', async () => {
  const f = await delayedTransport();
  const replay = () => f.open().replay(f.till, source.eventId);
  assert.equal(await replay(), 'uncertain');
  assert.equal(await replay(), 'posted');
  const read = f.till.read;
  let changed = false;
  f.onReceipt = () => { changed = true; };
  f.till.read = async () => {
    const local = await read();
    if (changed) local.state.receipts[0].receiptId = 'unrelated';
    return local;
  };
  await assert.rejects(f.open().reconcile(f.till), /Till changed during reconciliation/);
  changed = false;
  await assert.rejects(replay(), /Till disconnected or changed/);
  assert.deepEqual(f.writes, [request.requestId]);
  assert.deepEqual(f.acknowledgements, ['101']);
});

test('unacknowledged reservation prevents dispatch and stays uncertain on retry', async () => {
  const f = await delayedTransport();
  f.loseJournalAck = true;
  await assert.rejects(f.open().replay(f.till, source.eventId), /journal acknowledgement required/);
  f.loseJournalAck = false;
  assert.equal(await f.open().replay(f.till, source.eventId), 'uncertain');
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.acknowledgements, []);
});

test('sale and refund claims survive database restart before provider visibility', sandboxTest, async t => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient } = require('mongodb');
  const mongo = await MongoMemoryServer.create({ instance: { storageEngine: 'wiredTiger' } });
  const concerns = [];
  let client;
  t.after(async () => { await client?.close(); await mongo.stop(); });
  async function connect() {
    client = await MongoClient.connect(mongo.getUri(), { monitorCommands: true });
    client.on('commandStarted', ({ command }) => {
      if (command.update === 'sandbox_export_journal') concerns.push(command.writeConcern);
    });
  }
  await connect();
  const database = () => client.db('quickbooks_sandbox');
  const f = await delayedTransport(database);
  for (const [index, event] of [source, credit].entries()) {
    const replay = () => f.open().replay(f.till, event.eventId);
    assert.equal(await replay(), 'uncertain');
    f.visible = false;
    await client.close();
    await mongo.stop({ doCleanup: false });
    await mongo.start();
    await connect();
    const row = await database().collection('sandbox_export_journal').findOne();
    assert.equal(row.jobs.length, index + 1);
    assert.equal(row.jobs[index].posted, false);
    assert.deepEqual(await Promise.all([replay(), replay()]), ['uncertain', 'uncertain']);
    assert.equal(f.writes.length, index + 1);
    assert.equal(f.acknowledgements.length, index);
    f.visible = true;
    assert.equal(await replay(), 'posted');
    assert.equal(await replay(), 'posted');
  }
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(f.acknowledgements, ['101', '102']);
  assert.deepEqual(await f.open().reconcile(f.till),
    [job, refund].map(j => ({ jobId: j.jobId, status: 'matched' })));
  // Replace the journal with a same-revision copy missing its last credit
  // while the final remote receipts are being checked.
  const ledger = () => database().collection('sandbox_export_journal');
  const complete = await ledger().findOne();
  const partial = { ...complete, jobs: complete.jobs.slice(0, 1) };
  const restore = row => ledger().replaceOne({ _id: complete._id }, row,
    { writeConcern: { w: 'majority', j: true } });
  let scans = 0;
  f.onReceipt = async () => {
    if (++scans === 4) await restore(partial);
  };
  await assert.rejects(f.open().reconcile(f.till), /journal changed/);
  assert.equal(scans, 4);
  delete f.onReceipt;
  await client.close();
  await mongo.stop({ doCleanup: false });
  await mongo.start();
  await connect();
  assert.deepEqual(await f.open().reconcile(f.till), [
    { jobId: job.jobId, status: 'matched' },
    { jobId: refund.jobId, status: 'orphan' },
  ]);
  await assert.rejects(f.open().replay(f.till, credit.eventId), /Receipt conflict/);
  assert.deepEqual(await ledger().findOne(), partial);
  await restore(complete);
  assert.deepEqual((await f.open().reconcile(f.till)).map(r => r.status), ['matched', 'matched']);
  assert.deepEqual(f.writes, [request.requestId, reversal.requestId]);
  assert.deepEqual(f.acknowledgements, ['101', '102']);
  await f.open().disconnect();
  assert.equal(concerns.length, 8);
  for (const concern of concerns) assert.deepEqual(concern, { w: 'majority', j: true });
});
