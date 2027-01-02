'use strict';
// Companion for the accounting practice worker. Runs outside the signed ZIP.
// No remote client, credentials, real POS sales or production collection names.
const { isDeepStrictEqual: same } = require('node:util');
const quickbooks = require('./quickbooks-practice.cjs');
const demo = (value) => typeof value === 'string' && /^demo-[a-zA-Z0-9-]{1,35}$/.test(value);
function requireDemo(condition, reason) {
  if (!condition) throw Error(reason);
}

// One small company journal lets the simulator reserve a refund and claim its
// event in one compare-and-swap, even on a standalone MongoDB test server.
function practiceOutbox(db, shop, company, readEvent, sandbox) {
  requireDemo(demo(shop) && demo(company), 'Invalid demo scope');
  const journal = db.collection(sandbox ? 'sandbox_export_journal' : 'practice_export_journal');
  const receipts = db.collection('practice_provider_receipts');
  const key = JSON.stringify([shop, company]);
  const scope = sandbox ? { _id: key, realmId: sandbox.realmId } : { _id: key };
  // Provider acceptance can outlive this process. Require durable consent,
  // reservations and receipt transitions before advancing either side.
  const writeConcern = { w: 'majority', j: true };
  async function updateJournal(filter, change, options) {
    const result = await journal.updateOne(filter, change, { ...options, writeConcern });
    requireDemo(result.acknowledged === true, 'Accounting journal acknowledgement required');
    return result;
  }
  async function connect({ consent, item, account }) {
    requireDemo(consent === true && demo(item) && demo(account), 'Demo consent required');
    await updateJournal(
      scope,
      {
        $set: { connected: true, item, account },
        $inc: { revision: 1, connectionRevision: 1 },
        $setOnInsert: { jobs: [] },
      },
      { upsert: true }
    );
  }
  async function disconnect() {
    await updateJournal(
      scope,
      { $set: { connected: false }, $inc: { revision: 1, connectionRevision: 1 } }
    );
  }
  async function match(job) {
    const rows = sandbox ? await sandbox.lookup(job) :
      await receipts.find({ scope: key, jobId: job.jobId }).limit(2).toArray();
    if (!rows.length) return false;
    requireDemo(
      rows.length === 1 && job.request && (!job.posted || job.receiptId),
      'Receipt conflict'
    );
    const id = quickbooks.receiptId(job.request, rows[0].provider, job.receiptId);
    if (sandbox) {
      const other = await journal.findOne({ ...scope, jobs: { $elemMatch: {
        jobId: { $ne: job.jobId }, 'request.entity': job.request.entity, receiptId: id,
      } } });
      requireDemo(!other, 'Receipt conflict');
      return id;
    }
    const other = await receipts.findOne({
      scope: key,
      _id: { $ne: rows[0]._id },
      ['provider.response.' + job.request.entity + '.Id']: id,
    });
    requireDemo(!other, 'Receipt conflict');
    return id;
  }
  async function verifyOriginal(job) {
    // Refunds depend on the original settlement and every earlier credit.
    // Never calculate the balance from an obsolete event snapshot alone.
    const source = await readEvent(job.jobId.slice(company.length + 1));
    requireDemo(
      same(job.request, quickbooks.prepare(shop, company, job, source)),
      'Original settlement changed'
    );
  }
  // A company journal can include jobs from other tills. Where this till
  // records a posting, require its own receipt to agree with the journal.
  function verifyLocal(state, claim) {
    if (!sandbox || !state) return;
    requireDemo(Array.isArray(state.jobs) && Array.isArray(state.receipts), 'Receipt conflict');
    const jobs = state.jobs.filter(row => row.jobId === claim.jobId);
    const receipts = state.receipts.filter(row => row.jobId === claim.jobId);
    if (!jobs.length && !receipts.length) return;
    requireDemo(jobs.length === 1 && same(jobs[0].document, claim.document), 'Receipt conflict');
    if (jobs[0].status === 'queued' && !receipts.length) return;
    requireDemo(
      jobs[0].status === 'posted' && claim.posted && claim.receiptId &&
        receipts.length === 1 && receipts[0].receiptId === claim.receiptId &&
        same(receipts[0].document, claim.document),
      'Receipt conflict'
    );
  }
  // Restoring an older company journal can remove a confirmed sale or refund.
  // A till can prove a posting is missing, but must never reconstruct it by
  // sending the payment again. Ignore previews and other companies on this till.
  function missingClaims(state, claims) {
    if (!sandbox || !state) return [];
    requireDemo(Array.isArray(state.jobs) && Array.isArray(state.receipts), 'Receipt conflict');
    const missing = new Set();
    for (const row of [...state.jobs.filter(j => j.status === 'posted'), ...state.receipts]) {
      if (typeof row.jobId !== 'string' || !row.jobId.startsWith(company + ':')) continue;
      requireDemo(demo(row.jobId.slice(company.length + 1)), 'Receipt conflict');
      if (!claims.has(row.jobId)) missing.add(row.jobId);
    }
    return [...missing];
  }
  async function reconcile(till) {
    const current = await journal.findOne(scope);
    requireDemo(current?.connected, 'Company disconnected');
    // Standalone journal audits have no till. A connector report must
    // belong to the same active till mapping throughout the scan.
    let snapshot;
    async function tillRevision() {
      const local = await till.read();
      const mapping = local.state?.company;
      requireDemo(
        !local.busy &&
          Number.isSafeInteger(local.revision) &&
          mapping?.id === company &&
          mapping.item === current.item &&
          mapping.account === current.account,
        'Till disconnected or mapping changed'
      );
      if (sandbox) {
        if (snapshot) requireDemo(same(snapshot, local.state), 'Till changed during reconciliation');
        else snapshot = structuredClone(local.state);
      }
      return local.revision;
    }
    const revision = till && (await tillRevision());
    async function readReceipts() {
      if (!sandbox) return receipts.find({ scope: key }).sort({ _id: 1 }).limit(201).toArray();
      // Query only document numbers reserved by this practice company.
      const rows = [];
      for (const job of current.jobs) {
        requireDemo(await journal.findOne({ ...scope, connected: true, revision: current.revision },
          { projection: { _id: 1 } }), 'Sandbox journal changed');
        rows.push(...await sandbox.lookup(job));
      }
      return rows;
    }
    const records = await readReceipts();
    const evidence = new Map();
    requireDemo(records.length <= 200, 'Check the practice receipt volume');
    const claims = new Map(current.jobs.map((entry) => [entry.jobId, entry]));
    const ids = new Set([
      ...claims.keys(), ...records.map((row) => row.jobId), ...missingClaims(snapshot, claims),
    ]);
    const duplicateJobs = new Set();
    const owners = new Map();
    for (const record of records) {
      for (const type of ['SalesReceipt', 'RefundReceipt']) {
        const id = record.provider?.response?.[type]?.Id;
        if (typeof id !== 'string' || !id.trim()) continue;
        const identity = type + ':' + id;
        if (owners.has(identity)) {
          duplicateJobs.add(owners.get(identity));
          duplicateJobs.add(record.jobId);
        } else owners.set(identity, record.jobId);
      }
    }
    // Journal insertion order is claim order. A refund needs a matched
    // sale and every preceding credit for that sale, never a later one.
    const balances = new Map();
    const report = [];
    for (const jobId of ids) {
      const job = claims.get(jobId);
      const rows = records.filter((row) => row.jobId === jobId);
      let status;
      if (rows.length > 1 || duplicateJobs.has(jobId)) status = 'duplicate';
      else if (!job) status = 'orphan';
      else if (!rows.length) status = job.posted ? 'missing' : 'uncertain';
      else {
        const eventId = jobId.slice(company.length + 1);
        const source = structuredClone(await readEvent(eventId));
        evidence.set(eventId, source);
        try {
          verifyLocal(snapshot, job);
          requireDemo(!job.posted || job.receiptId, 'Receipt conflict');
          requireDemo(same(job.request, quickbooks.prepare(shop, company, job, source)), 'Event conflict');
          quickbooks.receiptId(job.request, rows[0].provider, job.receiptId);
          status = job.posted ? 'matched' : 'awaiting-acknowledgement';
        } catch {
          status = 'conflict';
        }
      }
      if (job?.document.kind === 'SalesReceipt' && status === 'matched') {
        balances.set(jobId, job.document.amountMinor);
      } else if (job?.document.kind === 'RefundReceipt') {
        const { saleId, amountMinor } = job.document;
        const remaining = balances.get(saleId);
        if (status === 'matched' || status === 'awaiting-acknowledgement') {
          if (remaining === undefined || remaining < amountMinor) status = 'conflict';
        }
        if (status === 'matched') balances.set(saleId, remaining - amountMinor);
        else balances.delete(saleId);
      }
      report.push({ jobId, status });
    }
    // A lost reply can leave a provider write without a journal revision.
    // Reject stale evidence instead of reporting a reconciled balance.
    requireDemo(same(records, await readReceipts()), 'Practice receipts changed during reconciliation');
    if (till) requireDemo((await tillRevision()) === revision, 'Till changed during reconciliation');
    // A provider scan can span a local payment correction.
    for (const [eventId, source] of evidence) {
      requireDemo(same(source, await readEvent(eventId)), 'Practice events changed during reconciliation');
    }
    // A restored copy can reuse the revision number with different claims.
    const latest = await journal.findOne(
      { ...scope, connected: true, revision: current.revision },
      sandbox ? {} : { projection: { _id: 1 } }
    );
    requireDemo(latest && (!sandbox || same(latest, current)),
      'Practice journal changed during reconciliation');
    return report;
  }
  async function replay(till, eventId, simulation = {}) {
    requireDemo(demo(eventId), 'Invalid demo event');
    const { state, revision, busy } = await till.read();
    requireDemo(!busy && state.company?.id === company, 'Till disconnected or busy');
    const jobId = company + ':' + eventId;
    const job = state.jobs.find((j) => j.jobId === jobId);
    requireDemo(job && ['queued', 'posted'].includes(job.status), 'Approval required');
    const { document } = job;
    const { item, account, currency, amountMinor, kind, saleId } = document;
    requireDemo(
      demo(item) &&
        demo(account) &&
        item === state.company.item &&
        account === state.company.account &&
        currency === 'USD' &&
        Number.isSafeInteger(amountMinor) &&
        amountMinor > 0 &&
        amountMinor <= 100000000 &&
        (kind === 'SalesReceipt'
          ? saleId === undefined
          : kind === 'RefundReceipt' &&
            typeof saleId === 'string' &&
            saleId.startsWith(company + ':') &&
            demo(saleId.slice(company.length + 1))),
      'Invalid document or mapping'
    );
    if (simulation.offline) return 'offline';
    async function verifyTill() {
      const local = await till.read();
      requireDemo(
        !local.busy && local.revision === revision && same(local.state.company, state.company) &&
          same(local.state.jobs.filter(entry => entry.jobId === jobId), [job]) &&
          (!sandbox || same(local.state, state)),
        'Till disconnected or changed'
      );
    }
    // Another till may advance the journal while this attempt is waiting.
    // A new connection is a different consent decision, even for the same mapping.
    let connectionRevision;
    let claimSeen = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const current = await journal.findOne(scope);
      if (attempt === 0) connectionRevision = current?.connectionRevision;
      requireDemo(
        current?.connected &&
          current.item === item &&
          current.account === account &&
          current.connectionRevision === connectionRevision,
        'Company disconnected or mapping changed'
      );
      if (sandbox) {
        const claims = new Set(current.jobs.map(entry => entry.jobId));
        requireDemo(!missingClaims(state, claims).length, 'Receipt conflict');
      }
      const source = await readEvent(eventId);
      // A restore can replace receipt evidence without advancing the revision.
      // Bind both reservation and acknowledgement to the snapshot we reviewed.
      const expected = {
        ...scope, revision: current.revision, connectionRevision, connected: true,
        ...(sandbox && { item, account, jobs: current.jobs }),
      };
      const prior = current.jobs.find((j) => j.jobId === jobId);
      // Once a claim is known, a concurrent restore must not turn this
      // reconciliation into a new send if provider visibility also drops.
      if (sandbox && claimSeen && !prior) throw Error('Practice journal changed during replay');
      if (prior) claimSeen = true;
      verifyLocal(state, prior || { jobId, document });
      if (prior) {
        requireDemo(same(prior.document, document), 'Event conflict');
        // Absence is inconclusive even if the original writer disappeared.
        requireDemo(
          same(prior.request, quickbooks.prepare(shop, company, job, source)),
          'Event conflict'
        );
        const receiptId = await match(prior);
        if (!receiptId) return 'uncertain';
        await checkBalance();
        // Reading the receipt and checking earlier credits can span a
        // settlement correction. Compare both sources again before either
        // acknowledgement, including the first ID seen after a lost reply.
        await verifyOriginal(prior);
        const confirmed = await match(prior);
        if (!confirmed) return 'uncertain';
        requireDemo(confirmed === receiptId, 'Receipt conflict');
        // The final remote lookup can outlast the settlement it verifies.
        // Keep the reservation open if the sale or earlier credits changed.
        await verifySettlements(prior);
        // Already-posted jobs skip the revision-checked till acknowledgement.
        // A provider lookup can outlast the mapping or the local job it read.
        if (job.status === 'posted') await verifyTill();
        if (!prior.posted) {
          const result = await updateJournal(
            { ...expected, 'jobs.jobId': jobId },
            {
              $set: { 'jobs.$.posted': true, 'jobs.$.receiptId': receiptId },
              $inc: { revision: 1 },
            }
          );
          if (!result.modifiedCount) continue;
        } else if (!(await journal.findOne(expected, { projection: { _id: 1 } }))) {
          // The shared connection or mapping changed during receipt lookup.
          continue;
        }
        if (job.status !== 'posted') {
          const result = sandbox
            ? await till.acknowledge(company, eventId, revision, receiptId, connectionRevision)
            : await till.acknowledge(company, eventId, revision);
          requireDemo(result.posted === true, 'Check the local receipt');
        }
        return 'posted';
      }
      requireDemo(
        job.status === 'queued' && current.jobs.length < 100,
        'Check the practice journal'
      );
      const request = quickbooks.prepare(shop, company, job, source);
      if (await match({ ...job, request })) {
        // A second till can claim and post between the journal read and
        // receipt lookup. Reconcile its claim through the normal checks.
        const latest = await journal.findOne(scope);
        if (latest?.jobs.some((entry) => entry.jobId === jobId)) continue;
        throw Error('Receipt without a journal entry');
      }
      async function verifySettlements(target) {
        if (saleId) {
          for (const entry of current.jobs) {
            if (entry.jobId === jobId) break;
            if (entry.jobId === saleId || entry.document.saleId === saleId)
              await verifyOriginal(entry);
          }
        }
        await verifyOriginal(target);
      }
      async function checkBalance() {
        if (!saleId) return;
        const sale = current.jobs.find((j) => j.jobId === saleId);
        requireDemo(
          sale?.posted &&
            sale.document.kind === 'SalesReceipt' &&
            sale.document.item === item &&
            sale.document.account === account &&
            sale.request?.body.DepositToAccountRef.value === source.accountId &&
            sale.request.body.Line[0].SalesItemLineDetail.ItemRef.value === source.itemId &&
            sale.request.body.TxnDate <= source.date &&
            (await match(sale)),
          'Original sale is not confirmed'
        );
        verifyLocal(state, sale);
        await verifyOriginal(sale);
        let remaining = sale.document.amountMinor;
        for (const refund of current.jobs.filter((j) => j.document.saleId === saleId)) {
          if (refund.jobId === jobId) break;
          requireDemo(refund.posted && (await match(refund)), 'Reconcile the pending refund');
          verifyLocal(state, refund);
          await verifyOriginal(refund);
          remaining -= refund.document.amountMinor;
        }
        requireDemo(amountMinor <= remaining, 'Refund exceeds the shared balance');
      }
      await checkBalance();
      const reservation = { jobId, claimRevision: current.revision + 1, posted: false };
      const claim = await updateJournal(expected, {
        $push: { jobs: { ...reservation, document, request } },
        $inc: { revision: 1 },
      });
      if (!claim.modifiedCount) continue;
      claimSeen = true;
      if (simulation.stopBeforeWrite) return 'uncertain';
      const releaseUnsent = () => updateJournal(
        { ...scope, jobs: { $elemMatch: reservation } },
        { $pull: { jobs: reservation }, $inc: { revision: 1 } }
      );
      async function confirmDispatch() {
        // The export grant can take time to resolve after reservation. A
        // provider-side correction is invisible to the local event feed.
        if (sandbox && saleId) await checkBalance();
        await verifyTill();
        // Access and till reads can both wait. Verify the original settlement
        // and earlier credits again before checking the exact live reservation.
        await verifySettlements({ jobId, document, request });
        const live = await journal.findOne({
          ...scope,
          connected: true,
          connectionRevision: current.connectionRevision,
          item,
          account,
          jobs: { $elemMatch: reservation },
        }, { projection: { _id: 1 } });
        requireDemo(live, 'Company disconnected or mapping changed');
      }
      try {
        // Evidence and consent may change while the shared reservation is made.
        // A reconnect with the same mapping is a new authorization decision.
        await verifyOriginal({ jobId, document, request });
        await checkBalance();
        // Sandbox writes run this check inside the supervisor, after its
        // asynchronous authorization step and before entering provider I/O.
        if (!sandbox) await confirmDispatch();
      } catch (error) {
        // Only this writer knows it has not attempted a send. Never release
        // an earlier uncertain claim or a claim after entering provider I/O.
        await releaseUnsent();
        throw error;
      }
      if (sandbox) {
        // No write retry after a timeout, malformed reply or lost authorization.
        // Later replay must use the deterministic document lookup above.
        try {
          const receiptId = await sandbox.create(request, confirmDispatch);
          const pinned = await updateJournal(
            { ...scope, jobs: { $elemMatch: reservation } },
            { $set: { 'jobs.$.receiptId': receiptId }, $inc: { revision: 1 } }
          );
          if (!pinned.modifiedCount) return 'uncertain';
        } catch (error) {
          if (sandbox.notSent && error === sandbox.notSent) {
            await releaseUnsent();
            throw Error('Sandbox authorization required');
          }
          return 'uncertain';
        }
        continue;
      }
      // Only the winning claimant can reach this simulated provider. The
      // receipt collection deliberately has no event uniqueness constraint.
      const inserted = await receipts.insertOne({
        scope: key,
        jobId,
        provider: quickbooks.simulateReceipt(request),
      }, { writeConcern });
      requireDemo(inserted.acknowledged === true, 'Practice receipt acknowledgement required');
      if (simulation.loseReply) return 'uncertain';
    }
    return 'uncertain';
  }
  return { connect, disconnect, replay, reconcile };
}
module.exports = { practiceOutbox };
