'use strict';
// Run separately from the short regression suite with a disposable local MongoDB binary.
const test = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { practiceOutbox } = require('../examples/extensions/accounting-practice-outbox.cjs');

test('1000 synthetic accounting events reconcile after reordering, lost replies and duplicate delivery',
  { timeout: 300000 }, async t => {
    assert.ok(process.env.MONGOMS_SYSTEM_BINARY, 'Supply an existing local mongod binary');
    process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
    const server = await MongoMemoryServer.create({ binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY } });
    t.after(() => server.stop());
    const client = await MongoClient.connect(server.getUri());
    t.after(() => client.close());
    const db = client.db('practice');
    const receipts = db.collection('practice_provider_receipts');
    const seed = 20261229;
    let random = seed;
    function shuffle(values) {
      const result = values.slice();
      for (let i = result.length - 1; i > 0; i--) {
        random = (Math.imul(1664525, random) + 1013904223) >>> 0;
        const j = Math.floor((random / 4294967296) * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
      return result;
    }
    const counts = { seed, duplicates: 0, lost: 0, offline: 0, deferred: 0, matched: 0, netCents: 0 };
    // Each practice journal supports 100 jobs. Keep all ten companies in one database.
    for (let n = 0; n < 10; n++) {
      const shop = 'demo-shop-' + n, company = 'demo-company-' + n;
      const mapping = { item: 'demo-item', account: 'demo-account' };
      const events = new Map(), expected = new Map(), jobs = [];
      for (let i = 0; i < 100; i++) {
        const refund = i >= 80;
        const eventId = 'demo-event-' + i;
        const saleId = 'demo-event-' + (i - 80);
        const amountMinor = refund ? 50 + i : 500 + 10 * n + i;
        const jobId = company + ':' + eventId;
        expected.set(jobId, refund ? -amountMinor : amountMinor);
        events.set(eventId, { shop, company, eventId, ...mapping, amountMinor, currency: 'USD',
          date: refund ? '2026-12-02' : '2026-12-01', settled: true, taxMinor: 0,
          kind: refund ? 'refund' : 'sale', ...(refund ? { saleId } : {}), itemId: '51', accountId: '27' });
        jobs.push({ jobId, status: 'queued', document: { ...mapping, amountMinor, currency: 'USD',
          kind: refund ? 'RefundReceipt' : 'SalesReceipt',
          ...(refund ? { saleId: company + ':' + saleId } : {}) } });
      }
      let revision = 0;
      const till = {
        read: async () => ({ state: { company: { id: company, ...mapping }, jobs }, revision }),
        async acknowledge(owner, event, current) {
          assert.equal(owner, company);
          assert.equal(current, revision);
          const job = jobs.find(row => row.jobId === company + ':' + event);
          assert.equal(job.status, 'queued');
          job.status = 'posted';
          revision++;
          return { posted: true };
        },
      };
      const open = () => practiceOutbox(db, shop, company, key => structuredClone(events.get(key)));
      let outbox = open();
      await outbox.connect({ consent: true, ...mapping });
      const order = shuffle([...events.keys()]);
      const delayed = [];
      for (const [index, key] of order.entries()) {
        const source = events.get(key);
        if (source.saleId && jobs.find(j => j.jobId === company + ':' + source.saleId).status !== 'posted') {
          await assert.rejects(outbox.replay(till, key), /Original sale is not confirmed/);
          counts.deferred++;
          delayed.push(key);
          continue;
        }
        if (index % 10 === 0) {
          assert.equal(await outbox.replay(till, key, { offline: true }), 'offline');
          counts.offline++;
        }
        if (index % 9 === 0) {
          assert.equal(await outbox.replay(till, key, { loseReply: true }), 'uncertain');
          counts.lost++;
          outbox = open();
        }
        assert.equal(await outbox.replay(till, key), 'posted');
      }
      for (const key of delayed) assert.equal(await outbox.replay(till, key), 'posted');
      for (const key of shuffle(order)) {
        assert.equal(await outbox.replay(till, key), 'posted');
        counts.duplicates++;
      }
      assert.equal(revision, 100);
      const report = await outbox.reconcile(till);
      assert.equal(report.length, 100);
      assert.ok(report.every(row => row.status === 'matched'));
      const actual = new Map();
      for (const row of await receipts.find({ scope: JSON.stringify([shop, company]) }).toArray()) {
        const { SalesReceipt, RefundReceipt } = row.provider.response;
        assert.ok(Boolean(SalesReceipt) !== Boolean(RefundReceipt));
        assert.ok(!actual.has(row.jobId));
        const cents = Math.round((SalesReceipt || RefundReceipt).TotalAmt * 100);
        actual.set(row.jobId, RefundReceipt ? -cents : cents);
      }
      assert.deepEqual(actual, expected);
      counts.matched += actual.size;
      counts.netCents += [...actual.values()].reduce((a, b) => a + b, 0);
      t.diagnostic('Reconciled ' + counts.matched + ' events');
    }
    assert.equal(await receipts.countDocuments(), 1000);
    assert.equal(counts.duplicates, 1000);
    assert.ok(counts.lost && counts.offline && counts.deferred);
    t.diagnostic(JSON.stringify(counts));
  });
