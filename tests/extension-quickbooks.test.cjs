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

test('sandbox transport binds the company, reconciles lost replies and never posts twice', {
  skip: !process.env.MONGOMS_SYSTEM_BINARY, timeout: 60000,
}, async t => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient } = require('mongodb');
  const { sandboxOutbox } = require('../examples/extensions/quickbooks-sandbox.cjs');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('quickbooks_sandbox');
  const grant = { shop, company, environment: 'sandbox', realmId: '123456',
    accessToken: 'synthetic-only', expiresAt: Date.now() + 60000 };
  const docs = new Map(), writes = [], calls = [], events = new Map([[source.eventId, source], [credit.eventId, credit]]);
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
      if (writes.length === 1) throw Error('lost response synthetic-only');
      return Response.json({ [expected.entity]: row });
    }
    assert.equal(target.pathname, '/v3/company/123456/query');
    const [, entity, doc] = /^SELECT \* FROM (SalesReceipt|RefundReceipt) WHERE DocNumber = '(PN-[0-9a-f]{18})' MAXRESULTS 2$/.exec(target.searchParams.get('query'));
    if (fault) return fault();
    const row = docs.get(doc);
    return Response.json({ QueryResponse: row ? { [entity]: [row], startPosition: 1, maxResults: 1 } : {} });
  }
  const config = { db, shop, company, realmId: grant.realmId, authorization: () => grant,
    readEvent: async id => events.get(id), fetcher };
  const mapping = { id: company, account: source.account, item: source.item };
  assert.throws(() => sandboxOutbox({ ...config, db: client.db('practice') }), /configuration/);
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
  assert.deepEqual(Object.keys(zip.files).sort(), [
    'extension.json', 'index.html', 'manifest.json', 'review.css', 'review.js', 'state.json', 'worker.cjs',
  ]);
  const staged = await stageExtensionArchive(bytes, { root: directory, publicKey });
  const loaded = loadVerifiedDirectory(staged.directory, publicKey);
  const descriptor = { ...loaded.descriptor, packageDigest: loaded.packageDigest };
  assert.equal(descriptor.id, 'example.quickbooks-sandbox');
  assert.equal(descriptor.commands.flush, undefined);
  assert.equal(descriptor.connectorOperations['practice.export'], undefined);
  assert.match(descriptor.accessPolicy.permissions.find(p => p.id === 'reports.export').purpose, /Intuit sandbox/);
  assert.match(await zip.file('index.html').async('string'), /Export sends approved receipts/);
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const actor = { userId: '3'.repeat(24), permissions: ['read', 'write', 'manage'] };
  const binding = { ...scope, userId: actor.userId, shop, company, realmId: config.realmId,
    extensionId: descriptor.id, packageDigest: descriptor.packageDigest };
  const { sandboxTill } = require('../examples/extensions/quickbooks-sandbox-till.cjs');
  const access = require('../api/src/services/extension-access');
  const { executeNamespace } = require('../api/src/services/extension-namespace');
  const key = access.key(scope, descriptor);
  let manager = actor;
  async function newTill(name) {
    const local = client.db('quickbooks_till_' + name);
    await local.collection('branches').insertOne({ _id: key.branch_id, license: key.license });
    const installations = local.collection('extension_installations');
    await installations.insertOne({ ...key, enabled: true, packageDigest: descriptor.packageDigest,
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
    await run({ type: 'connect', consent: true, item: source.item, account: source.account });
    await queue(source);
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
  const options = {
    db, binding, secret, till: a, readEvent: config.readEvent,
    sandbox: {
      authorization: config.authorization, fetcher,
      assertAccess: async (owner, operation) => approved &&
        a.assertAccess(owner, operation),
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
  let captured;
  const outcome = await send(source.eventId, {fetcher: async (url, input) => {
    captured = {method: input.method, headers: input.headers, body: input.body};
    return fetch(url, input);
  }});
  assert.deepEqual(outcome, {status:'uncertain'});
  assert.equal((await fetch(endpoint, captured)).status, 403);
  assert.deepEqual(writes, [request.requestId]);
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
  let page;
  if (process.env.PLAYWRIGHT_MODULE) {
    page = await require('./helpers/extension-renderer.cjs').renderer(t, {width: 1000, height: 800});
    page.setDefaultTimeout(7000);
    await page.setContent(await zip.file('index.html').async('string'));
    await page.addStyleTag({content: await zip.file('review.css').async('string')});
    await page.addScriptTag({content: await zip.file('review.js').async('string')});
    // Bridge the signed page to the isolated POS namespace. The request
    // still passes through the POS client and signed loopback listener.
    await page.exposeFunction('bridge', async ({method, input}) => {
      if (method === 'bootstrap') return {
        namespace: await a.read(), capabilities: { permissions: ['read','manage'] },
      };
      assert.equal(method, 'connector');
      return send(null, {input});
    });
    await page.evaluate(() => {
      const ports = new MessageChannel();
      ports.port1.onmessage = async ({data}) => {
        const result = await window.bridge(data);
        ports.port1.postMessage({id:data.id, ok:true, result});
      };
      window.postMessage({type:'posnic-extension-connect'}, '*', [ports.port2]);
    });
    await page.getByText(/Export sends approved receipts/).waitFor();
    await page.getByRole('button', {name:'Disconnect this till', exact:true}).waitFor();
    await page.getByRole('button', {name:'Export to QuickBooks sandbox'}).last().press('Enter');
    await page.getByText('Receipt verified in the connected Intuit sandbox company.').waitFor();
  }
  assert.equal(await first.replay(a, source.eventId), 'posted');
  await Promise.all([a.queue(credit), b.queue(credit)]);
  await Promise.all([send(credit.eventId), second.replay(b, credit.eventId)]);
  assert.equal(await second.replay(b, credit.eventId), 'posted');
  await send(credit.eventId);
  for (const till of [a,b]) {
    const saved = await till.open().read();
    assert.equal(saved.revision, 7);
    assert.deepEqual(saved.state.receipts.map(r => r.receiptId), ['41','42']);
  }
  assert.deepEqual(writes, [request.requestId, reversal.requestId]);
  assert.deepEqual((await send()).map(r => r.status), ['matched','matched']);
  if (page) {
    await page.getByRole('button', {name:'Refresh'}).click();
    await page.getByText(/Refund · .* · Posted/).waitFor();
    await page.getByRole('button', {name:'Reconcile receipts'}).click();
    await page.getByText('2 sandbox receipts matched.').waitFor();
    assert.equal(await page.getByText(/No connection to Intuit|Post to simulator/).count(), 0);
    if (process.env.PRINT_EVIDENCE_DIR) await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'QuickBooks-sandbox.png'), fullPage:true,
    });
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
});
