'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { AssetUpdater } = require('../src/asset-updater');
const { stageExtensionArchive } = require('../api/src/services/extension-installation');
const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
async function sample(t, connector = false, archiveOnly = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'accounting-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(__dirname, '../examples/extensions/accounting-fixture');
  const metadata = require(path.join(folder, 'extension.json'));
  const variant = connector
    ? require('../examples/extensions/accounting-practice-connector.cjs').connectorManifest(
        metadata
      )
    : metadata;
  const { id, version } = variant;
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const manifest = { kind: 'extension:' + id, version, files: [] };
  const zip = require('archiver')('zip'),
    chunks = [];
  zip.on('data', (chunk) => chunks.push(chunk));
  const done = require('node:events').once(zip, 'end');
  for (const name of [
    'extension.json',
    'state.json',
    'worker.cjs',
    'index.html',
    'review.js',
    'review.css',
  ]) {
    let bytes = fs.readFileSync(path.join(folder, name));
    if (connector && name === 'extension.json') bytes = Buffer.from(JSON.stringify(variant));
    if (connector && name === 'review.js')
      bytes = Buffer.concat([
        Buffer.from("'use strict';\nconst practiceConnectorEnabled = true;\n"),
        bytes,
      ]);
    manifest.files.push({ path: name, sha256: AssetUpdater.hash(bytes) });
    zip.append(bytes, { name });
  }
  manifest.signature = crypto
    .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey)
    .toString('base64');
  zip.append(JSON.stringify(manifest), { name: 'manifest.json' });
  await zip.finalize();
  await done;
  if (archiveOnly) return { id, version, root, publicKey, bytes: Buffer.concat(chunks) };
  const staged = await stageExtensionArchive(Buffer.concat(chunks), { root, publicKey });
  const { descriptor, packageDigest } = loadVerifiedDirectory(staged.directory, publicKey);
  return { ...descriptor, packageDigest };
}
test('build, verify and run the accounting sample without external access', async (t) => {
  const descriptor = await sample(t);
  let state = descriptor.initialState;
  const company = 'demo-company',
    eventId = 'demo-sale';
  async function run(type, options = {}) {
    const plan = await descriptor.plan({ state, command: { type, company, eventId, ...options } });
    assert.deepEqual(plan.effects, []);
    state = await descriptor.finalize(plan.state, []);
    return plan.result;
  }
  const sale = { settled: true, kind: 'sale', currency: 'USD', cents: 500 };
  const connection = { consent: true, item: 'demo-item', account: 'demo-account' };
  await assert.rejects(run('connect', { ...connection, consent: false }), /demo company/);
  await run('connect', connection);
  await assert.rejects(run('preview', { ...sale, settled: false }), /demo company/);
  await run('preview', sale);
  assert.equal((await run('preview', { ...sale, till: 'second' })).duplicate, true);
  await assert.rejects(run('preview', { ...sale, cents: 399 }), /demo company/);
  await assert.rejects(run('flush', { online: true }), /demo company/);
  await run('approve', { confirmed: true });
  assert.equal((await run('flush')).offline, true);
  assert.equal(state.receipts.length, 0);
  assert.equal((await run('flush', { online: true, simulateLostReply: true })).uncertain, true);
  const earlyRefund = {
    ...sale,
    kind: 'refund',
    saleId: eventId,
    eventId: 'demo-refund',
    cents: 300,
  };
  await assert.rejects(run('preview', earlyRefund), /demo company/);
  const saved = structuredClone(state);
  for (const receipts of [
    [],
    [...saved.receipts, ...saved.receipts],
    [{ ...saved.receipts[0], document: { ...saved.receipts[0].document, amountMinor: 499 } }],
  ]) {
    state = structuredClone({ ...saved, receipts });
    const result = await run('flush', { online: true });
    assert.equal(receipts.length ? result.conflict : result.unresolved, true);
    assert.equal(state.jobs[0].status, 'uncertain');
    assert.deepEqual(state.receipts, receipts);
    await assert.rejects(run('approve', { confirmed: true }), /demo company/);
  }
  state = saved;
  await run('disconnect');
  await assert.rejects(run('flush', { online: true }), /demo company/);
  await run('connect', { ...connection, company: 'demo-other' });
  await assert.rejects(run('flush', { online: true }), /demo company/);
  await run('connect', connection);
  assert.equal((await run('flush', { online: true })).reconciled, true);
  const refund = { ...sale, kind: 'refund', saleId: eventId, eventId: 'demo-refund', cents: 300 };
  await run('connect', { ...connection, account: 'demo-changed' });
  await assert.rejects(run('preview', refund), /demo company/);
  await run('connect', connection);
  await run('preview', refund);
  await assert.rejects(run('preview', { ...refund, eventId: 'demo-more' }), /demo company/);
  await run('approve', { eventId: refund.eventId, confirmed: true });
  const sendRefund = { eventId: refund.eventId, online: true };
  assert.equal((await run('flush', { ...sendRefund, simulateBeforeWrite: true })).uncertain, true);
  assert.equal(state.receipts.length, 1);
  await assert.rejects(
    run('preview', { ...refund, eventId: 'demo-extra', cents: 100 }),
    /demo company/
  );
  assert.equal((await run('flush', sendRefund)).needsApproval, true);
  await assert.rejects(run('flush', sendRefund), /demo company/);
  await run('approve', { eventId: refund.eventId, confirmed: true });
  assert.equal((await run('flush', { ...sendRefund, simulateLostReply: true })).uncertain, true);
  assert.equal((await run('flush', sendRefund)).reconciled, true);
  await run('flush', sendRefund);
  await assert.rejects(
    run('preview', { ...refund, eventId: 'demo-extra', cents: 201 }),
    /demo company/
  );
  await run('preview', { ...refund, eventId: 'demo-extra', cents: 200 });
  assert.deepEqual(
    state.receipts.map((r) => r.document.kind),
    ['SalesReceipt', 'RefundReceipt']
  );
});
test('independent till databases replay only one sale and enforce a shared refund balance', async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const { readNamespace, executeNamespace } = require('../api/src/services/extension-namespace');
  const { practiceOutbox } = require('../examples/extensions/accounting-practice-outbox.cjs');
  const descriptor = await sample(t);
  const mongo = await MongoMemoryServer.create();
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await mongo.stop();
  });
  async function database(name) {
    const client = await MongoClient.connect(mongo.getUri());
    clients.push(client);
    return client.db(name);
  }
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const company = 'demo-company';
  const mapping = { consent: true, item: 'demo-item', account: 'demo-account' };
  const event = 'demo-sale';
  async function till(name, worker = descriptor) {
    const db = await database(name);
    const actor = { userId: new ObjectId(), permissions: ['read', 'write', 'manage'] };
    const read = () => readNamespace(db, scope, worker, actor);
    async function run(command, revision) {
      return executeNamespace(
        db,
        scope,
        worker,
        actor,
        {
          requestKey: crypto.randomUUID(),
          expectedRevision: revision ?? (await read()).revision,
          command: { company, ...command },
        },
        {}
      );
    }
    const preview = (eventId, cents, saleId) =>
      run({
        type: 'preview',
        eventId,
        settled: true,
        currency: 'USD',
        cents,
        ...(saleId ? { kind: 'refund', saleId } : { kind: 'sale' }),
      });
    const approve = (eventId) => run({ type: 'approve', eventId, confirmed: true });
    const acknowledge = (company, eventId, revision) =>
      run({ type: 'flush', company, eventId, online: true }, revision);
    await run({ type: 'connect', ...mapping });
    return { read, run, preview, approve, acknowledge, actor, db };
  }
  const a = await till('practice_till_a');
  const b = await till('practice_till_b');
  const shared = await database('practice_coordinator');
  const receipts = shared.collection('practice_provider_receipts');
  // Independent synthetic event feed. Amounts and dates do not come from
  // the queued documents or the simulated provider's response.
  const events = new Map(
    [
      ['demo-sale', 2500],
      ['demo-second', 600],
      ['demo-stopped', 125],
      ['demo-amount', 350],
      ['demo-disconnect', 900],
      ['demo-shared-refund', 500, event],
      ['demo-early-refund', 100, event],
      ['demo-refund-a', 1500, event],
      ['demo-refund-b', 1500, event],
    ].map(([eventId, amountMinor, saleId]) => [
      eventId,
      {
        eventId,
        amountMinor,
        company,
        shop: 'demo-shop',
        settled: true,
        taxMinor: 0,
        currency: 'USD',
        item: 'demo-item',
        itemId: '51',
        account: 'demo-account',
        accountId: '27',
        ...(saleId
          ? { saleId, kind: 'refund', date: '2026-11-02' }
          : { kind: 'sale', date: '2026-11-01' }),
      },
    ])
  );
  const coordinator = (db) => practiceOutbox(db, 'demo-shop', company, (id) => events.get(id));
  const one = coordinator(shared);
  const two = coordinator(await database('practice_coordinator'));
  await one.connect(mapping);
  await a.preview(event, 2500);
  await assert.rejects(one.replay(a, event), /Approval/);
  await a.approve(event);
  await b.preview(event, 2500);
  await b.approve(event);
  assert.equal(await one.replay(a, event, { offline: true }), 'offline');
  assert.equal(await receipts.countDocuments(), 0);
  assert.equal(await one.replay(a, event, { loseReply: true }), 'uncertain');
  assert.equal((await a.read()).state.receipts.length, 0);
  await two.disconnect();
  await assert.rejects(one.replay(a, event), /disconnected/);
  await two.connect({ ...mapping, item: 'demo-changed' });
  await assert.rejects(one.replay(a, event), /mapping/);
  await two.connect(mapping);
  events.get(event).accountId = '29';
  await assert.rejects(two.replay(b, event), /Event conflict/);
  events.get(event).accountId = '27';
  assert.equal(await two.replay(b, event), 'posted');
  assert.equal(await coordinator(shared).replay(a, event), 'posted');
  assert.equal(await receipts.countDocuments(), 1);
  for (const local of [a, b]) assert.equal((await local.read()).state.receipts.length, 1);

  // Both local ledgers approve the same refund offline. Until a matching
  // receipt is found the shared reservation blocks any other refund.
  const sharedRefund = 'demo-shared-refund';
  await Promise.all([a, b].map((local) => local.preview(sharedRefund, 500, event)));
  await Promise.all([a, b].map((local) => local.approve(sharedRefund)));
  assert.equal(await one.replay(a, sharedRefund, { loseReply: true }), 'uncertain');
  const c = await till('practice_till_c');
  await c.preview(event, 2500);
  await c.approve(event);
  assert.equal(await one.replay(c, event), 'posted');
  await c.preview('demo-early-refund', 100, event);
  await c.approve('demo-early-refund');
  await assert.rejects(two.replay(c, 'demo-early-refund'), /pending refund/);
  assert.equal(await two.replay(b, sharedRefund), 'posted');
  assert.equal(await one.replay(a, sharedRefund), 'posted');
  assert.equal(await receipts.countDocuments({ jobId: company + ':' + sharedRefund }), 1);

  // Settlement evidence can change after a sale or earlier credit was
  // posted. Do not reserve another refund until the discrepancy is resolved.
  const before = await receipts.countDocuments();
  events.get(event).settled = false;
  await assert.rejects(two.replay(c, 'demo-early-refund'), /settled demo event/);
  events.get(event).settled = true;
  events.get(sharedRefund).accountId = '33';
  await assert.rejects(two.replay(c, 'demo-early-refund'), /Original settlement changed/);
  events.get(sharedRefund).accountId = '27';
  assert.equal(await receipts.countDocuments(), before);
  assert.equal(
    await shared.collection('practice_export_journal').countDocuments({
      'jobs.jobId': company + ':demo-early-refund',
    }),
    0
  );

  const refunds = ['demo-refund-a', 'demo-refund-b'];
  await Promise.all([a.preview(refunds[0], 1500, event), b.preview(refunds[1], 1500, event)]);
  await Promise.all([a.approve(refunds[0]), b.approve(refunds[1])]);
  const race = await Promise.allSettled([one.replay(a, refunds[0]), two.replay(b, refunds[1])]);
  assert.equal(race.filter((r) => r.value === 'posted').length, 1);
  const loser = race.findIndex((r) => r.status === 'rejected');
  assert.match(race[loser].reason.message, /shared balance|pending refund/);
  await assert.rejects(one.replay([a, b][loser], refunds[loser]), /shared balance/);
  const credits = await receipts
    .find({ 'provider.response.RefundReceipt': { $exists: true } })
    .toArray();
  assert.equal(credits.length, 2);
  assert.equal(
    credits.reduce((total, row) => total + row.provider.response.RefundReceipt.TotalAmt, 0),
    20
  );

  const next = 'demo-second';
  for (const local of [a, b]) {
    await local.preview(next, 600);
    await local.approve(next);
  }
  const replies = await Promise.all([one.replay(a, next), two.replay(b, next)]);
  assert.ok(replies.includes('posted'));
  for (const local of [a, b]) assert.equal(await one.replay(local, next), 'posted');
  assert.equal(await receipts.countDocuments({ jobId: company + ':' + next }), 1);
  const uncertain = 'demo-stopped';
  await a.preview(uncertain, 125);
  await a.approve(uncertain);
  assert.equal(await one.replay(a, uncertain, { stopBeforeWrite: true }), 'uncertain');
  assert.equal(await two.replay(a, uncertain), 'uncertain');
  assert.equal(await receipts.countDocuments(), 4);

  // A changed amount for an already claimed event cannot reuse its receipt.
  const altered = 'demo-amount';
  await a.preview(altered, 350);
  await b.preview(altered, 450);
  for (const local of [a, b]) await local.approve(altered);
  assert.equal(await one.replay(a, altered), 'posted');
  await assert.rejects(two.replay(b, altered), /Event conflict/);
  assert.equal(await receipts.countDocuments({ jobId: company + ':' + altered }), 1);

  // Disconnect after the provider write but before the local acknowledgement.
  // The old local revision must fail. Reconnecting reconciles the same receipt.
  const interrupted = 'demo-disconnect';
  await a.preview(interrupted, 900);
  await a.approve(interrupted);
  const switching = {
    ...a,
    async acknowledge(...args) {
      await a.run({ type: 'disconnect' });
      return a.acknowledge(...args);
    },
  };
  await assert.rejects(one.replay(switching, interrupted), /revision_conflict/);
  await assert.rejects(one.replay(a, interrupted), /disconnected/);
  await a.run({ type: 'connect', ...mapping });
  assert.equal(await two.replay(a, interrupted), 'posted');
  const key = { jobId: company + ':' + interrupted };
  assert.equal(await receipts.countDocuments(key), 1);

  // Pause one reader after its snapshot while the other till completes the
  // same event. Its later receipt lookup must not report a false orphan.
  const concurrent = 'demo-race';
  events.set(concurrent, { ...events.get(event), eventId: concurrent });
  for (const local of [a, b]) {
    await local.preview(concurrent, 2500);
    await local.approve(concurrent);
  }
  const journal = shared.collection('practice_export_journal');
  const afterSnapshot = (pause) =>
    coordinator({
      collection(name) {
        if (name !== 'practice_export_journal') return shared.collection(name);
        let first = true;
        return {
          updateOne: journal.updateOne.bind(journal),
          async findOne(...args) {
            const snapshot = await journal.findOne(...args);
            if (first) {
              first = false;
              await pause();
            }
            return snapshot;
          },
        };
      },
    });
  const delayed = afterSnapshot(async () => {
    assert.equal(await two.replay(b, concurrent), 'posted');
  });
  assert.equal(await delayed.replay(a, concurrent), 'posted');
  const raceKey = { jobId: company + ':' + concurrent };
  assert.equal(await receipts.countDocuments(raceKey), 1);

  // A matching provider record with no shared claim is a real conflict.
  const otherJournal = await database('practice_missing_journal');
  const orphan = coordinator(otherJournal);
  await orphan.connect(mapping);
  await otherJournal
    .collection('practice_provider_receipts')
    .insertOne(await receipts.findOne(raceKey));
  await c.preview(concurrent, 2500);
  await c.approve(concurrent);
  await assert.rejects(orphan.replay(c, concurrent), /Receipt without a journal entry/);
  assert.equal(await otherJournal.collection('practice_provider_receipts').countDocuments(), 1);

  // A different till has already posted this sale. Disconnecting the
  // shared company during readback must still pause local acknowledgement.
  const paused = afterSnapshot(() => two.disconnect());
  await assert.rejects(paused.replay(c, concurrent), /disconnected/);
  const pending = (await c.read()).state.jobs.find((job) => job.jobId === raceKey.jobId);
  assert.equal(pending.status, 'queued');
  await two.connect(mapping);
  const reconnect = async () => {
    await two.disconnect();
    await two.connect(mapping);
  };
  await assert.rejects(afterSnapshot(reconnect).replay(c, concurrent), /disconnected/);
  assert.equal((await c.read()).state.jobs.find((j) => j.jobId === raceKey.jobId).status, 'queued');
  assert.equal(await receipts.countDocuments(raceKey), 1);
  // Change the evidence after the first provider read but before the
  // duplicate-ID lookup returns. A queued till must not accept stale data.
  const duringMatch = (pause) =>
    coordinator({
      collection(name) {
        if (name !== 'practice_provider_receipts') return shared.collection(name);
        let first = true;
        return {
          find: receipts.find.bind(receipts),
          async findOne(...args) {
            const result = await receipts.findOne(...args);
            if (first) {
              first = false;
              await pause();
            }
            return result;
          },
        };
      },
    });
  const unsettled = duringMatch(() => {
    events.get(concurrent).settled = false;
  });
  await assert.rejects(unsettled.replay(c, concurrent), /settled demo event/);
  events.get(concurrent).settled = true;
  const amountPath = 'provider.response.SalesReceipt.TotalAmt';
  const changed = duringMatch(() => receipts.updateOne(raceKey, { $set: { [amountPath]: 24 } }));
  await assert.rejects(changed.replay(c, concurrent), /Receipt conflict/);
  assert.equal((await c.read()).state.jobs.find((j) => j.jobId === raceKey.jobId).status, 'queued');
  assert.equal(await receipts.countDocuments(raceKey), 1);
  await receipts.updateOne(raceKey, { $set: { [amountPath]: 25 } });
  assert.equal(await one.replay(c, concurrent), 'posted');
  assert.equal(await receipts.countDocuments(raceKey), 1);

  // Disconnect or correct a settlement after the shared reservation,
  // before the provider receives anything. No uncertain send has occurred.
  const beforeSend = 'demo-before-send';
  const beforeKey = { jobId: company + ':' + beforeSend };
  events.set(beforeSend, {
    ...events.get(sharedRefund),
    eventId: beforeSend,
    saleId: concurrent,
    amountMinor: 100,
  });
  await a.preview(beforeSend, 100, concurrent);
  await a.approve(beforeSend);
  // Losing the claim race to a reconnect cannot silently reuse the new consent.
  await assert.rejects(afterSnapshot(reconnect).replay(a, beforeSend), /disconnected/);
  assert.equal(await receipts.countDocuments(beforeKey), 0);
  assert.equal(await journal.countDocuments({ 'jobs.jobId': beforeKey.jobId }), 0);
  const afterClaim = (pause) =>
    coordinator({
      collection(name) {
        if (name !== 'practice_export_journal') return shared.collection(name);
        return {
          findOne: journal.findOne.bind(journal),
          async updateOne(filter, change, ...args) {
            const result = await journal.updateOne(filter, change, ...args);
            if (result.modifiedCount && change.$push?.jobs) await pause();
            return result;
          },
        };
      },
    });
  for (const [pause, reason] of [
    [() => two.disconnect(), /Company disconnected/],
    [
      async () => {
        await two.disconnect();
        await two.connect(mapping);
      },
      /Company disconnected/,
    ],
    [() => a.run({ type: 'disconnect' }), /Till disconnected/],
    [
      () => {
        events.get(beforeSend).settled = false;
      },
      /settled demo event/,
    ],
    [
      () => {
        events.get(concurrent).settled = false;
      },
      /settled demo event/,
    ],
  ]) {
    await assert.rejects(afterClaim(pause).replay(a, beforeSend), reason);
    assert.equal(await receipts.countDocuments(beforeKey), 0);
    assert.equal(await journal.countDocuments({ 'jobs.jobId': beforeKey.jobId }), 0);
    assert.equal(await journal.countDocuments({ 'jobs.jobId': company + ':' + uncertain }), 1);
    events.get(beforeSend).settled = events.get(concurrent).settled = true;
    await two.connect(mapping);
    await a.run({ type: 'connect', ...mapping });
  }
  assert.equal(await one.replay(a, beforeSend, { loseReply: true }), 'uncertain');
  // With a lost response there is no journal receipt ID yet. A second
  // matching amount cannot silently replace the first observed receipt.
  const refundPath = 'provider.response.RefundReceipt.Id';
  const refundId = (await receipts.findOne(beforeKey)).provider.response.RefundReceipt.Id;
  const replaced = duringMatch(() =>
    receipts.updateOne(beforeKey, { $set: { [refundPath]: 'demo-replacement' } })
  );
  await assert.rejects(replaced.replay(a, beforeSend), /Receipt conflict/);
  const claim = (await journal.findOne({ 'jobs.jobId': beforeKey.jobId })).jobs.find(
    (entry) => entry.jobId === beforeKey.jobId
  );
  assert.equal(claim.posted, false);
  assert.equal(claim.receiptId, undefined);
  assert.equal((await a.read()).state.jobs.find((j) => j.jobId === beforeKey.jobId).status, 'queued');
  await receipts.updateOne(beforeKey, { $set: { [refundPath]: refundId } });
  assert.equal(await two.replay(a, beforeSend), 'posted');
  assert.equal(await receipts.countDocuments(beforeKey), 1);

  // The shared balance includes credits issued at other tills. A correction
  // between claim and dispatch must release only the new unsent reservation.
  const early = 'demo-early-refund';
  const earlyKey = { jobId: company + ':' + early };
  const earlier = await receipts.findOne({ jobId: company + ':' + sharedRefund });
  await assert.rejects(
    afterClaim(() => {
      events.get(sharedRefund).settled = false;
    }).replay(c, early),
    /settled demo event/
  );
  events.get(sharedRefund).settled = true;
  await assert.rejects(
    afterClaim(() =>
      receipts.updateOne(
        { _id: earlier._id },
        { $inc: { 'provider.response.RefundReceipt.TotalAmt': 1 } }
      )
    ).replay(c, early),
    /Receipt conflict/
  );
  assert.equal(await journal.countDocuments({ 'jobs.jobId': earlyKey.jobId }), 0);
  assert.equal(await receipts.countDocuments(earlyKey), 0);
  await receipts.updateOne({ _id: earlier._id }, { $set: { provider: earlier.provider } });
  assert.equal(await one.replay(c, early, { loseReply: true }), 'uncertain');

  // Auditing never acknowledges or sends, including a lost response.
  const report = await two.reconcile();
  const statusOf = (rows, id) => rows.find((row) => row.jobId === company + ':' + id).status;
  assert.equal(statusOf(report, early), 'awaiting-acknowledgement');
  assert.equal(statusOf(report, uncertain), 'uncertain');
  assert.equal(statusOf(report, event), 'matched');
  assert.equal(statusOf(report, sharedRefund), 'matched');
  assert.equal(statusOf(await orphan.reconcile(), concurrent), 'orphan');
  assert.deepEqual(await one.reconcile(), report);
  assert.equal(await receipts.countDocuments(earlyKey), 1);
  // Provider readback and settlement can change independently of the journal.
  // Never return a clean scan built from an obsolete earlier row.
  const duringScan = (change) => {
    let once = true;
    return practiceOutbox(shared, 'demo-shop', company, async (id) => {
      if (id === early && once) {
        once = false;
        await change();
      }
      return events.get(id);
    });
  };
  const snapshot = await journal.findOne({ 'jobs.jobId': earlyKey.jobId });
  const creditKey = { _id: earlier._id };
  await assert.rejects(
    duringScan(() => receipts.updateOne(creditKey, {
      $inc: { 'provider.response.RefundReceipt.TotalAmt': 1 },
    })).reconcile(),
    /receipts changed during reconciliation/
  );
  assert.equal(statusOf(await one.reconcile(), sharedRefund), 'conflict');
  await receipts.updateOne(creditKey, { $set: { provider: earlier.provider } });
  await assert.rejects(
    duringScan(() => { events.get(event).settled = false; }).reconcile(),
    /events changed during reconciliation/
  );
  assert.equal(statusOf(await one.reconcile(), event), 'conflict');
  events.get(event).settled = true;
  assert.deepEqual(await journal.findOne({ _id: snapshot._id }), snapshot);
  assert.deepEqual(await one.reconcile(), report);
  // A lost reply does not authorize acknowledging a refund against a
  // changed sale or an earlier credit whose settlement was reversed.
  for (const dependency of [event, sharedRefund]) {
    events.get(dependency).settled = false;
    assert.equal(statusOf(await one.reconcile(), early), 'conflict');
    await assert.rejects(two.replay(c, early), /settled demo event/);
    assert.equal(await receipts.countDocuments(earlyKey), 1);
    assert.equal(
      (await c.read()).state.jobs.find((job) => job.jobId === earlyKey.jobId).status,
      'queued'
    );
    events.get(dependency).settled = true;
  }
  assert.deepEqual(await one.reconcile(), report);
  // A later problem must not prevent acknowledgement of an earlier credit.
  events.get(early).settled = false;
  assert.equal(await one.replay(a, sharedRefund), 'posted');
  assert.equal(statusOf(await one.reconcile(), sharedRefund), 'matched');
  events.get(early).settled = true;
  // Two different refunds cannot share a provider identity, even when both
  // response bodies separately match and the new claim lost its reply.
  const lost = await receipts.findOne(earlyKey);
  const idField = 'provider.response.RefundReceipt.Id';
  await receipts.updateOne(earlyKey, {
    $set: { [idField]: earlier.provider.response.RefundReceipt.Id },
  });
  const collisions = await one.reconcile();
  for (const id of [early, sharedRefund]) assert.equal(statusOf(collisions, id), 'duplicate');
  await assert.rejects(two.replay(c, early), /Receipt conflict/);
  assert.equal(await receipts.countDocuments(earlyKey), 1);
  assert.equal(
    (await c.read()).state.jobs.find((job) => job.jobId === earlyKey.jobId).status,
    'queued'
  );
  await receipts.updateOne(earlyKey, { $set: { provider: lost.provider } });
  // Another company can use the same receipt ID independently.
  const unrelated = await receipts.insertOne({
    ...lost,
    _id: undefined,
    scope: 'demo-other-company',
  });
  assert.deepEqual(await one.reconcile(), report);
  assert.equal(await two.replay(c, early), 'posted');
  await receipts.deleteOne({ _id: unrelated.insertedId });
  assert.equal(statusOf(await one.reconcile(), early), 'matched');
  events.get(early).settled = false;
  assert.equal(statusOf(await one.reconcile(), early), 'conflict');
  events.get(early).settled = true;
  await two.disconnect();
  await assert.rejects(one.reconcile(), /disconnected/);
  await two.connect(mapping);
  await assert.rejects(afterSnapshot(() => two.disconnect()).reconcile(), /changed/);
  await two.connect(mapping);

  // Conflicting or duplicate provider evidence needs human review.
  const { _id, ...copy } = await receipts.findOne(key);
  await receipts.updateOne({ _id }, { $set: { 'provider.response.SalesReceipt.Id': 'different' } });
  await assert.rejects(one.replay(a, interrupted), /Receipt conflict/);
  await receipts.updateOne({ _id }, { $set: { provider: copy.provider } });
  await receipts.updateOne({ _id }, { $inc: { 'provider.response.SalesReceipt.TotalAmt': 1 } });
  await assert.rejects(one.replay(a, interrupted), /Receipt conflict/);
  await receipts.updateOne({ _id }, { $set: { provider: copy.provider } });
  await receipts.insertOne(copy);
  await assert.rejects(one.replay(a, interrupted), /Receipt conflict/);
  assert.equal(await receipts.countDocuments(key), 2);
  assert.equal(statusOf(await one.reconcile(), interrupted), 'duplicate');
  await receipts.deleteMany(key);
  assert.equal(statusOf(await one.reconcile(), interrupted), 'missing');

  const linked = await sample(t, true);
  const isolated = await database('practice_connector');
  const outbox = coordinator(isolated);
  await outbox.connect(mapping);
  await require('./helpers/extension-accounting-transport.cjs')({
    db: isolated,
    uri: mongo.getUri(),
    descriptor: linked,
    scope,
    till: await till('practice_linked_till', linked),
    events,
    outbox,
  });
});

test('two tills review the same synthetic company through the signed frame and durable branch namespace', (t) =>
  browserFlow(t, false));
test('signed accounting frame exports and reconciles through the host connector route', (t) =>
  browserFlow(t, true));
async function browserFlow(t, linked) {
  let descriptor = await sample(t, linked, linked);
  if (linked) {
    const saved = process.env;
    process.env = {
      ...saved,
      POSNIC_EXTENSIONS_ROOT: descriptor.root,
      POSNIC_EXTENSIONS_PUBLIC_KEY: descriptor.publicKey.export({ format: 'pem', type: 'spki' }),
    };
    t.after(() => {
      process.env = saved;
    });
    delete process.env.POSNIC_EXTENSION_UPDATE_FEED;
    delete process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID;
    t.mock.method(require('../api/src/services/extension-release-review'), 'approvals', () => []);
  }
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const { readNamespace, executeNamespace } = require('../api/src/services/extension-namespace');
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  let client, browser;
  t.after(async () => {
    await browser?.close();
    await client?.close();
    await mongo.stop();
  });
  client = await MongoClient.connect(mongo.getUri());
  const db = client.db('practice');
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  browser = await chromium.launch({ headless: true });
  const errors = [];
  const actor = { userId: new ObjectId(), permissions: ['read', 'write', 'manage'] };
  const read = () => readNamespace(db, scope, descriptor, actor);
  const app = require('express')();
  app.use(require('express').json());
  const sessions = new Map();
  const registry = require('../api/src/services/extension-runtime');
  if (!linked) registry.registerVerified(descriptor, descriptor.packageDigest);
  t.after(() => registry.clear());
  app.use(
    '/extensions',
    require('../api/src/routes/extensions.routes').createRouter({
      registry,
      authenticate(req, res, next) {
        const user = sessions.get(req.get('Authorization'));
        if (!user) return res.sendStatus(401);
        req.db = db;
        req.tenantContext = { licenseId: scope.license, branchId: scope.branchId };
        req.user = {
          _id: user.userId,
          usertype: user.permissions.includes('manage') ? 'owner' : 'cashier',
          access: { extensions: { read: true } },
        };
        next();
      },
    })
  );
  await db.collection('branches').insertOne({
    _id: scope.branchId,
    license: scope.license,
    currency: 'USD',
    time_zone: 'America/New_York',
  });
  if (!linked) {
    const grant = {
      packageDigest: descriptor.packageDigest,
      policyDigest: require('../src/extension-access-policy').digest(descriptor.accessPolicy),
      permissions: descriptor.accessPolicy.permissions.map((p) => p.id),
    };
    await db.collection('extension_installations').insertOne({
      license: scope.license,
      branch_id: scope.branchId,
      extensionId: descriptor.id,
      packageDigest: descriptor.packageDigest,
      enabled: true,
      accessConsent: grant,
    });
  }
  if (linked)
    app.get('/', (req, res) => res.sendFile(path.resolve('frontend/modules/extensions.html')));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function till(user) {
    const auth = 'Bearer demo-' + user.userId;
    sessions.set(auth, user);
    async function api(endpoint, input) {
      const response = await fetch(
        'http://127.0.0.1:' +
          server.address().port +
          '/extensions/' +
          descriptor.id +
          '/' +
          endpoint,
        {
          method: input ? 'POST' : 'GET',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json',
            'Idempotency-Key': input?.requestKey || 'demo-accounting-read',
          },
          body: input
            ? JSON.stringify(
                endpoint === 'connector'
                  ? input
                  : { command: input.command, expectedRevision: input.expectedRevision }
              )
            : undefined,
        }
      );
      const data = await response.json();
      if (!response.ok) throw Error(data.error.code);
      return data;
    }

    const viewport = { width: 960, height: 810 };
    const page =
      linked && user === actor
        ? await require('./helpers/extension-renderer.cjs').renderer(t, viewport)
        : await browser.newPage({ viewport });
    page.setDefaultTimeout(9000);
    page.on('pageerror', (e) => errors.push(e.message));
    if (linked) {
      const origin = 'http://127.0.0.1:' + server.address().port;
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue({ headers: { ...route.request().headers(), authorization: auth } })
          : route.abort()
      );
      await page.goto(origin);
      await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
      await page.evaluate((branch) => {
        window.$ = (selector) => ({
          hide() {
            document.querySelectorAll(selector).forEach((n) => (n.style.display = 'none'));
          },
          show() {
            document.querySelectorAll(selector).forEach((n) => (n.style.display = 'block'));
          },
        });
        window.PosnicPro = {
          HideSideBarModal() {},
          local: { get: () => branch },
          i18n: { t: (key, fallback) => fallback },
          async request(p, done, fail) {
            const res = await fetch('/' + p.url.replace('extensions/v1', 'extensions'), {
              method: p.method,
              body: p.data,
              headers: {
                'Content-Type': p.contentType || 'application/json',
                'Idempotency-Key': p.idempotencyKey || 'demo-read',
              },
            });
            const data = await res.json();
            if (res.ok) done(data);
            else fail({ responseJSON: data });
          },
        };
      }, String(scope.branchId));
      await page.addScriptTag({ path: 'frontend/static/script/js/core/extension-frame.js' });
      await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
      if (user === actor) {
        const { root, publicKey, bytes, id, version } = descriptor;
        const queue = require('../api/src/services/extension-install-queue');
        const loader = require('../api/src/services/extension-package-loader');
        const action = (name) => page.getByRole('button', { name, exact: true });
        await page.evaluate(() => PosnicPro.extensions.showDataTablePage('upload'));
        await page.locator('#px-upload[open] input[type=file]').setInputFiles({
          name: 'accounting-practice.zip',
          mimeType: 'application/zip',
          buffer: bytes,
        });
        // Enter can be delivered before Electron finishes dispatching the
        // file change. Wait for the visible ready state before pressing it.
        await page.getByText('Package selected. Ready to verify.', { exact: true }).waitFor();
        const verify = action('Verify package');
        assert.ok(await verify.isEnabled());
        await verify.press('Enter');
        await page.getByText(/Not reviewed by Posnic. Only continue/).waitFor();
        await page.getByText(/Send reviewed demo event IDs/).waitFor();
        const permissions = page.locator('#px-upload fieldset');
        assert.equal(await permissions.evaluate((el) => el === document.activeElement), true);
        const apply = action('Apply on next restart');
        const description = await permissions.getAttribute('aria-description');
        assert.ok(description.includes(id + ' ' + version));
        assert.match(description, /Not reviewed by Posnic\. Only continue/);
        assert.equal(await apply.getAttribute('aria-description'), description);
        await permissions.press('Tab');
        assert.equal(await apply.evaluate((el) => el === document.activeElement), true);
        if (!process.env.POSNIC_TEST_EXTENSION_ELECTRON) {
          const session = await page.context().newCDPSession(page);
          try {
            const { nodes } = await session.send('Accessibility.getFullAXTree');
            for (const [role, name] of [
              ['group', 'Access for this shop'],
              ['button', 'Apply on next restart'],
            ]) {
              const node = nodes.find((n) => n.role?.value === role && n.name?.value === name);
              assert.equal(node?.description?.value, description);
            }
          } finally {
            await session.detach();
          }
        }
        assert.equal(queue.read(root), null);
        assert.equal(
          await db.collection('extension_installations').countDocuments({ extensionId: id }),
          0
        );
        const required = page.locator('input[type=checkbox]:checked:disabled');
        assert.equal(await required.count(), 3);
        if (process.env.PRINT_EVIDENCE_DIR)
          await page.screenshot({
            path: path.join(process.env.PRINT_EVIDENCE_DIR, 'QuickBooks-install.png'),
            fullPage: true,
          });
        await action('Apply on next restart').press('Enter');
        await action('Cancel queued installation').waitFor();
        const pending = queue.read(root);
        assert.equal(pending.id, id);
        assert.ok(!registry.get(id));
        const started = await loader.initializeInstalledExtensions({ root, publicKey, db });
        if (started.release) t.after(() => started.release());
        assert.deepEqual(started.failures, []);
        assert.deepEqual(started.loaded, [id]);
        descriptor = registry.get(id);
        assert.equal(descriptor.packageDigest, pending.packageDigest);
        const installed = await db.collection('extension_installations').findOne({
          extensionId: id,
          license: scope.license,
          branch_id: scope.branchId,
        });
        assert.equal(installed.enabled, true);
        assert.equal(installed.accessConsent.packageDigest, pending.packageDigest);
        assert.deepEqual(installed.accessConsent.archiveReview, {
          status: 'unreviewed',
          sha256: AssetUpdater.hash(bytes),
        });
        assert.deepEqual(installed.accessConsent.permissions.slice().sort(), [
          'reports.export',
          'state.read',
          'state.write',
        ]);
        await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installed'));
        await page
          .getByRole('link', { name: 'Accounting practice · ' + version, exact: true })
          .press('Enter');
        await page.waitForURL('**/#/extensions/' + id);
      }
      await page.evaluate((id) => PosnicPro.extensions.showDetails(id), descriptor.id);
    } else {
      const { view } = await api('view');
      await api('state');
      await page.route('**/*', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' })
      );
      await page.goto('http://localhost/');
      await page.addScriptTag({ path: 'frontend/static/script/js/core/extension-frame.js' });
      await page.exposeFunction('bridge', async (method, input) => {
        if (method === 'bootstrap')
          return {
            namespace: await api('state'),
            capabilities: await api('capabilities'),
          };
        assert.equal(method, 'command');
        return api('commands', input);
      });
      await page.evaluate(
        ({ id, view }) => {
          window.PosnicExtensionFrame.mount({
            container: document.querySelector('main'),
            extensionId: id,
            view,
            request: window.bridge,
          });
        },
        { id: descriptor.id, view }
      );
    }
    const frame = page.frameLocator('iframe');
    const button = (name) => frame.getByRole('button', { name, exact: true });
    const click = async (name, expected) => {
      if (linked && user === actor && process.env.POSNIC_TEST_EXTENSION_ELECTRON)
        await button(name).press('Enter');
      else await button(name).click();
      await frame.getByText(expected, { exact: true }).first().waitFor();
    };
    return { page, frame, button, click, api };
  }
  const a = await till(actor);
  await a.click('Connect demo company', 'Practice company connected.');
  await a.click('Preview paid sale · $25.00', 'Review the amount and mapping before approval.');
  const reader = { userId: new ObjectId(), permissions: ['read'] };
  const readOnly = await till(reader);
  await readOnly.frame.getByText(/Needs approval/).waitFor();
  assert.equal(await readOnly.frame.getByRole('button').count(), 1);
  await assert.rejects(
    executeNamespace(
      db,
      scope,
      descriptor,
      reader,
      { requestKey: 'practice-command-01', expectedRevision: 2, command: { type: 'approve' } },
      {}
    ),
    /forbidden/
  );
  await a.click('Approve export', 'Approved. The receipt is queued.');
  if (linked) {
    const company = 'demo-company';
    const shared = client.db('practice_connector');
    const saleId = new ObjectId(), returnId = new ObjectId();
    const records = db.collection('practice_pos_receipts');
    const sale = {
      _id: saleId, license: scope.license, branch_id: scope.branchId, sale_process: 'Add',
      payment_status: 'Pending', date: new Date('2026-11-02T03:30:00Z'),
      sales_total: 25, items_total: 25, tax: 0, currencyCode: 'USD', currencyDigits: 2,
    };
    await records.insertOne(sale);
    const { settlementReader } = require('../examples/extensions/accounting-practice-settlement.cjs');
    const readEvent = settlementReader(db, scope, saleId, returnId);
    const outbox = require('../examples/extensions/accounting-practice-outbox.cjs').practiceOutbox(
      shared,
      'demo-shop',
      company,
      readEvent
    );
    await outbox.connect({ consent: true, item: 'demo-item', account: 'demo-account' });
    const acknowledge = (company, eventId, expectedRevision) =>
      executeNamespace(
        db,
        scope,
        descriptor,
        actor,
        {
          requestKey: crypto.randomUUID(),
          expectedRevision,
          command: { type: 'flush', company, eventId, online: true },
        },
        {}
      );
    let onSaleRead;
    await require('./helpers/extension-accounting-transport.cjs')({
      db: shared,
      uri: mongo.getUri(),
      descriptor,
      scope,
      events: {
        async get(id) {
          if (id === 'demo-sale-1' && onSaleRead) {
            const change = onSaleRead;
            onSaleRead = undefined;
            await change();
          }
          return readEvent(id);
        },
      },
      outbox,
      till: { actor, db, read, acknowledge },
      async browserCheck(receipts) {
        assert.equal(await a.button('Post to simulator').count(), 0);
        await assert.rejects(
          readOnly.api('connector', {
            operation: 'practice.export',
            payload: { eventId: 'demo-sale-1' },
          }),
          /permission|denied/
        );
        assert.equal(await receipts.countDocuments(), 0);
        const posted = 'Posted to the practice company through the local connector.';
        await a.click('Reconcile receipts', 'No practice receipts to reconcile.');
        const blockedExport = async (count) => {
          const before = await read();
          await a.click('Export through connector', /Refresh to review the latest records/);
          assert.equal(await receipts.countDocuments(), count);
          assert.deepEqual(await read(), before);
          await a.click('Refresh', /Export through connector/);
          await a.frame.locator('#message:empty').waitFor({ state: 'attached' });
        };
        await blockedExport(0);
        await records.updateOne({ _id: saleId }, { $set: { payment_status: 'Paid' } });
        assert.equal((await readEvent('demo-sale-1')).date, '2026-11-01');
        assert.equal(await readEvent('demo-refund-2'), null);
        assert.throws(() => settlementReader(shared, scope, saleId, returnId), /practice database/);
        const branches = db.collection('branches');
        await branches.updateOne({ _id: scope.branchId }, { $set: { license: new ObjectId() } });
        assert.equal(await readEvent('demo-sale-1'), null);
        await branches.updateOne({ _id: scope.branchId }, { $set: { license: scope.license } });
        for (const bad of [
          { is_training: 'true' }, { deleted: 1 }, { tax: 1 }, { currencyCode: 'CAD' },
          { currencyDigits: 3 }, { sales_total: 25.001 }, { sale_process: 'Void' },
        ]) {
          await records.updateOne({ _id: saleId }, { $set: bad });
          assert.equal(await readEvent('demo-sale-1'), null);
          await records.replaceOne({ _id: saleId }, { ...sale, payment_status: 'Paid' });
        }
        assert.equal(await settlementReader(db, { ...scope, branchId: new ObjectId() }, saleId, returnId)('demo-sale-1'), null);
        assert.equal(await settlementReader(db, { ...scope, license: new ObjectId() }, saleId, returnId)('demo-sale-1'), null);
        await a.click('Export through connector', posted);
        await a.click('Reconcile receipts', '1 practice receipt matched.');
        await a.click('Preview refund · $5.00', 'Review the refund against its original sale.');
        await a.click('Approve export', 'Approved. The receipt is queued.');
        const stamp = new Date('2026-11-02T16:00:00Z');
        const ref = 'RFS' + returnId.toHexString();
        await records.updateOne({ _id: saleId }, { $set: {
          sale_process: 'PartialReturn', items_total: 20,
          refund_reconciliation_pending: { return_id: ref },
          items_return: [{ returnArray: {
            returnId: ref, returnObjId: returnId, returnDate: stamp, itemsTotalAmount: 5,
          } }],
          return_refund_transactions: [{
            return_id: ref, return_obj_id: returnId, created_at: stamp, amount: 5,
          }],
        } });
        await blockedExport(1);
        await records.updateOne({ _id: saleId }, {
          $unset: { refund_reconciliation_pending: '' },
          $set: { 'return_refund_transactions.0.amount': 6 },
        });
        await blockedExport(1);
        await records.updateOne({ _id: saleId }, { $set: { 'return_refund_transactions.0.amount': 5 } });
        assert.equal((await readEvent('demo-sale-1')).amountMinor, 2500);
        assert.equal((await readEvent('demo-refund-2')).amountMinor, 500);
        const valid = await records.findOne({ _id: saleId });
        for (const bad of [
          { return_refund_transactions: [] },
          { return_refund_transactions: Array(2).fill(valid.return_refund_transactions[0]) },
          { items_return: Array(2).fill(valid.items_return[0]) },
          { 'return_refund_transactions.0.return_id': 'wrong' },
          { 'return_refund_transactions.0.created_at': new Date(+stamp + 1) },
          { 'items_return.0.returnArray.returnObjId': new ObjectId() },
          { items_total: 19.99 },
        ]) {
          await records.updateOne({ _id: saleId }, { $set: bad });
          assert.equal(await readEvent('demo-refund-2'), null);
          await records.replaceOne({ _id: saleId }, valid);
        }
        await records.updateOne({ _id: saleId }, { $set: {
          sale_process: 'FullReturn', items_total: 0,
          'items_return.0.returnArray.itemsTotalAmount': 25,
          'return_refund_transactions.0.amount': 25,
        } });
        assert.equal((await readEvent('demo-refund-2')).amountMinor, 2500);
        // The approved $5 refund cannot silently become a $25 refund.
        await blockedExport(1);
        await records.replaceOne({ _id: saleId }, valid);
        await a.click('Export through connector', posted);
        await a.click('Reconcile receipts', '2 practice receipts matched.');
        await a.frame.getByText('$20.00', { exact: true }).waitFor();
        assert.equal(await receipts.countDocuments(), 2);
        assert.equal((await read()).state.receipts.length, 2);
        if (process.env.PRINT_EVIDENCE_DIR)
          await a.page.screenshot({
            path: path.join(process.env.PRINT_EVIDENCE_DIR, 'QuickBooks-connector.png'),
          });
        // Another session disconnects and reconnects to the same company
        // while the connector reads evidence. The old report is stale.
        const changeCompany = async (command) =>
          executeNamespace(
            db,
            scope,
            descriptor,
            actor,
            { requestKey: crypto.randomUUID(), expectedRevision: (await read()).revision, command },
            {}
          );
        const reconnect = async () => {
          await changeCompany({ type: 'disconnect' });
          await changeCompany({
            type: 'connect', company, consent: true, item: 'demo-item', account: 'demo-account',
          });
        };
        onSaleRead = reconnect;
        await a.click('Reconcile receipts', /Refresh to review the latest records/);
        assert.equal(onSaleRead, undefined);
        assert.equal(await a.button('Reconcile receipts').isDisabled(), true);
        await a.click('Refresh', /Reconcile receipts/);
        await a.frame.locator('#message:empty').waitFor({ state: 'attached' });
        // A valid connector report for a newer till revision must also
        // be discarded if the manager clicked on a stale page.
        await reconnect();
        await a.click('Reconcile receipts', /The branch changed during reconciliation/);
        await a.click('Refresh', /Reconcile receipts/);
        await a.frame.locator('#message:empty').waitFor({ state: 'attached' });
        await a.click('Reconcile receipts', '2 practice receipts matched.');
        assert.equal(await receipts.countDocuments(), 2);
        const before = await read();
        // Change a provider row after the child connector reads its snapshot.
        // The signed page must discard the old success and require a refresh.
        onSaleRead = () => receipts.updateOne(
          { jobId: company + ':demo-refund-2' },
          { $inc: { 'provider.response.RefundReceipt.TotalAmt': 1 } }
        );
        await a.click('Reconcile receipts', /Refresh to review the latest records/);
        assert.equal(onSaleRead, undefined);
        assert.equal(await a.button('Reconcile receipts').isDisabled(), true);
        assert.deepEqual(await read(), before);
        await a.click('Refresh', /Reconcile receipts/);
        await a.frame.locator('#message:empty').waitFor({ state: 'attached' });
        await a.click(
          'Reconcile receipts',
          'Check these practice receipts: demo-company:demo-refund-2 · conflict'
        );
        assert.equal(await receipts.countDocuments(), 2);
        assert.deepEqual(await read(), before);
      },
    });
    assert.deepEqual(errors, []);
    return;
  }
  await a.click('Simulate offline', 'Offline. The receipt remains queued.');
  assert.equal((await read()).state.receipts.length, 0);
  await a.click('Simulate lost reply', 'Response lost. Reconcile before retrying.');
  await a.click('Disconnect', 'Disconnected. The queue is preserved.');
  await a.click('Connect demo company', 'Practice company connected.');
  await a.click('Reconcile', 'Matched the existing receipt. No duplicate posted.');
  await a.click('Preview refund · $5.00', 'Review the refund against its original sale.');
  await a.click('Approve export', 'Approved. The receipt is queued.');
  await a.click('Simulate timeout before posting', 'No reply. Reconcile before retrying.');
  assert.equal((await read()).state.receipts.length, 1);
  assert.equal(await a.button('Post to simulator').count(), 0);
  assert.equal(await a.button('Preview refund · $5.00').count(), 0);
  await a.click(
    'Reconcile',
    'The simulator confirmed it did not accept this export. Review and approve it again.'
  );
  assert.equal((await read()).state.receipts.length, 1);
  await a.click('Approve export', 'Approved. The receipt is queued.');
  const b = await till({ ...actor, userId: new ObjectId() });
  await b.button('Post to simulator').waitFor();
  await Promise.all([a.button('Post to simulator').click(), b.button('Post to simulator').click()]);
  await Promise.all(
    [a, b].map((till) =>
      till.frame
        .getByRole('status')
        .filter({ hasText: /Posted to the practice company|Refresh to review/ })
        .waitFor()
    )
  );
  const outcomes = await Promise.all(
    [a, b].map((till) => till.frame.getByRole('status').innerText())
  );
  assert.equal(outcomes.filter((s) => s.includes('Posted to the practice company')).length, 1);
  assert.match(
    outcomes.find((s) => s.includes('Refresh')),
    /Another till changed this queue/
  );
  const final = await read();
  assert.equal(final.state.receipts.length, 2);
  assert.equal(final.revision, 14);
  assert.equal(
    (await readNamespace(db, { ...scope, branchId: new ObjectId() }, descriptor, actor)).state.jobs
      .length,
    0
  );
  await a.click('Refresh', '$20.00');
  await a.frame.getByText('Available to refund · $20.00').waitFor();
  await a.button('Preview refund · $5.00').waitFor();
  if (process.env.PRINT_EVIDENCE_DIR)
    await a.page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-accounting.png'),
    });
  await a.click('Preview refund · $5.00', 'Review the refund against its original sale.');
  await a.click('Approve export', 'Approved. The receipt is queued.');
  await a.click('Simulate lost reply', 'Response lost. Reconcile before retrying.');
  assert.equal(await a.button('Preview refund · $5.00').count(), 0);
  await a.frame.getByText('Available to refund · $15.00').waitFor();
  assert.equal((await read()).state.receipts.length, 3);
  if (process.env.PRINT_EVIDENCE_DIR)
    await a.page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-refund-hold.png'),
    });
  await b.click('Refresh', 'Refund · $5.00 · Check receipt before retrying');
  await b.click('Reconcile', 'Matched the existing receipt. No duplicate posted.');
  await b.frame.getByText('$15.00', { exact: true }).waitFor();
  const settled = await read();
  assert.equal(settled.revision, 18);
  assert.equal(settled.state.receipts.length, 3);
  assert.equal(new Set(settled.state.receipts.map((r) => r.jobId)).size, 3);
  assert.ok(settled.state.jobs.every((j) => j.status === 'posted'));
  for (const refund of settled.state.receipts.slice(1))
    assert.equal(refund.document.saleId, settled.state.receipts[0].jobId);
  await db
    .collection('extension_installations')
    .updateOne({ extensionId: descriptor.id }, { $set: { 'accessConsent.revoked': true } });
  await assert.rejects(a.api('state'), /approval_required/i);
  assert.deepEqual(errors, []);
}
