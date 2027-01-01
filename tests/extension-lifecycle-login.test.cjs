'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { createRouter } = require('../api/src/routes/extensions.routes');
const queue = require('../api/src/services/extension-install-queue');

const descriptor = {
  id: 'example.lifecycle', version: '1.0.0', packageDigest: 'd'.repeat(64), initialState: {},
};
const installation = { ...descriptor, extensionId: descriptor.id, enabled: true };
const owner = { _id: 'a'.repeat(24), usertype: 'owner' };
const branchId = 'b'.repeat(24), licenseId = 'c'.repeat(24);

for (const action of ['enabled', 'disabled', 'removed', 'restored', 'emergency', 'recovery']) {
  test('lifecycle rechecks the manager and current installation / ' + action, async t => {
    let row, decision, lookups, policies, events, writes, checks, payments;
    const emergency = action === 'emergency';
    const recovery = emergency || action === 'recovery';
    const install = action === 'removed' || action === 'restored';
    const constrained = action === 'disabled' || action === 'removed';
    const namespaces = {
      find: () => ({ project: () => ({ toArray: async () => row ? [row] : [] }) }),
      async findOne() {
        const snapshot = structuredClone(row);
        if (decision === 'stale' && lookups === 1 && row.lifecycle.generation === 6)
          row.lifecycle.generation++;
        return snapshot;
      },
      async insertOne(doc) {
        if (decision === 'firstRace') {
          row = { lifecycle: { installed: true, enabled: true, generation: 1 }, data: { other: true } };
          throw Object.assign(Error('concurrent insert'), { code: 11000 });
        }
        writes++;
        row = doc;
      },
      async updateOne(filter, op) {
        if (op.$unset) delete row.lifecycleAuditPending;
        else {
          assert.equal(filter['lifecycle.generation'], row.lifecycle.generation);
          writes++;
          Object.assign(row, op.$set);
        }
        return { modifiedCount: 1 };
      },
    };
    const tables = {
      branches: { findOne: async () => ({ branch_name: 'Synthetic' }) },
      extension_installations: {
        find: () => ({ toArray: async () => [installation] }),
        async findOne(filter) {
          lookups++;
          if (lookups === 2) {
            assert.equal(filter.packageDigest, descriptor.packageDigest);
            assert.equal(filter.enabled, true);
            assert.equal(String(filter.license), licenseId);
            assert.equal(String(filter.branch_id), branchId);
            if (decision === 'withdrawn') return null;
          }
          if (decision === 'quarantined')
            return { ...installation, quarantinedDigests: [descriptor.packageDigest] };
          return installation;
        },
      },
      extension_namespaces: namespaces,
      extension_device_assignments: { async findOne() {
        policies++;
        return recovery || (decision === 'required' && policies === 2) ? { mode: 'required' } : null;
      } },
      extension_payments: { async findOne() { payments++; return decision === 'unresolved' ? {} : null; } },
      extension_lifecycle_events: { async updateOne(filter, op) {
        if (decision === 'firstInterrupted') throw Error('synthetic archive interruption');
        events.push(op.$setOnInsert);
      } },
    };
    t.mock.method(queue, 'configuration', () => { throw Error('package storage unavailable'); });
    t.mock.method(require('../api/src/services/extension-release-review'), 'assertAllowed', () => {});
    const app = express();
    app.use(express.json());
    app.use(createRouter({
      registry: { get: () => descriptor },
      authenticate(req, res, next) {
        req.user = owner;
        req.tenantContext = { branchId, licenseId };
        req.db = { collection: name => tables[name] };
        next();
      },
      operator: { async revalidateOperator() {
        checks++;
        if (decision === 'outage') throw Error('private-session-detail');
        if (decision === 'demoted' || decision === 'firstDenied')
          return { ...owner, usertype: 'cashier' };
        return owner;
      } },
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = 'http://127.0.0.1:' + server.address().port + '/';
    const path = recovery ? 'installation/' + action : descriptor.id + (install ? '/installed' : '/enabled');
    for (decision of ['demoted', 'outage', 'withdrawn', 'firstDenied', 'pending', 'quarantined',
      ...(constrained ? ['required'] : []), ...(emergency ? ['stale', 'first', 'firstRace', 'firstInterrupted'] : []),
      ...(action === 'removed' ? ['unresolved'] : []), 'valid']) {
      writes = lookups = policies = checks = payments = 0;
      events = [];
      row = decision.startsWith('first') ? null : {
        extensionId: descriptor.id, data: { preserved: true },
        lifecycle: { installed: action !== 'restored', enabled: !['enabled', 'restored'].includes(action), generation: 6 },
      };
      if (decision === 'pending') row.pending = { operationId: 'keep-this' };
      const body = recovery ? { id: descriptor.id, action: 'disable' }
        : install ? { installed: action === 'restored', retainData: true } : { enabled: action === 'enabled' };
      if (emergency) {
        const inventory = await (await fetch(base + path)).json();
        body.confirmation = inventory.items[0].confirmation;
      }
      const response = await fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const text = await response.text();
      if (decision === 'firstInterrupted') {
        assert.ok(response.status >= 500);
        assert.equal(writes, 1);
        assert.equal(row.lifecycle.enabled, false);
        assert.equal(row.lifecycleAuditPending.action, 'disabled');
        assert.equal(events.length, 0);
        decision = 'retry';
        const inventory = await (await fetch(base + path)).json();
        assert.equal(inventory.items[0].enabled, false);
        body.confirmation = inventory.items[0].confirmation;
        const retry = await fetch(base + path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        assert.equal(retry.status, 200, await retry.text());
        assert.equal(writes, 1);
        assert.equal(events.length, 1);
        assert.equal(events[0].generation, 1);
        assert.equal(row.lifecycleAuditPending, undefined);
        continue;
      }
      if (decision === 'pending') assert.equal(row.pending.operationId, 'keep-this');
      if (decision === 'firstRace') assert.deepEqual(row.data, { other: true });
      const valid = decision === 'valid' || decision === 'first' ||
        (decision === 'quarantined' && (recovery || constrained));
      const conflict = ['required', 'unresolved', 'stale', 'firstRace', 'pending'].includes(decision);
      assert.equal(response.status, valid ? 200 : conflict ? 409 : 403, decision + ' ' + text);
      assert.doesNotMatch(text, /private-session-detail/);
      assert.equal(writes, Number(valid));
      assert.equal(events.length, Number(valid));
      if (action === 'removed') assert.equal(payments, Number(decision !== 'pending'));
      if (decision === 'valid') assert.equal(checks, 1);
      if (valid) {
        assert.equal(events[0].action, recovery ? 'disabled' : action);
        assert.equal(row.lifecycle.enabled, action === 'enabled');
        assert.equal(row.lifecycle.installed, action !== 'removed');
        assert.deepEqual(row.data, decision === 'first' ? undefined : { preserved: true });
      }
    }
  });
}
