const { test } = require('node:test');
const a = require('node:assert/strict');
const { seal, restore } = require('../../diagnostics/vault.cjs');
const { randomBytes } = require('node:crypto');
const { reporter } = require('../../diagnostics/reporter.cjs');
test('encrypted offline upgrade, no backfill, retry and reconnect', () => {
  const v = { profiles: new Map() },
    key = randomBytes(32);
  const r = reporter(v, 'A', () => true, true);
  r.sample('crash', () => a.fail(), 0);
  r.decide(['crash'], 'assist', 86400000);
  r.sample('crash', () => a.fail(), 0);
  r.sample('crash', () => ({ sessions: 3, renderer: 1, process: 0 }), 1);
  const bytes = seal(v, key);
  a.ok(!bytes.includes(v.root));
  a.throws(() => restore(bytes, randomBytes(32)));
  const upgraded = restore(bytes, key);
  a.equal(upgraded.root, v.root);
  const client = reporter(upgraded, 'A', () => true, true);
  let attempts = 0;
  const service = {
    enroll() {
      attempts++;
      if (attempts === 1) throw Error();
      return 'synthetic';
    },
    accept() {
      attempts++;
    },
  };
  client.flush(service, 86400000);
  client.flush(service, 86400001);
  a.equal(attempts, 1);
  client.flush(service, 86401001);
  a.equal(attempts, 3);
  a.deepEqual(reporter(restore(seal(upgraded, key), key), 'A', () => true, true).preview(), []);
});
