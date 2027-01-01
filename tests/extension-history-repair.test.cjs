'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { publicKey, privateKey, id, version } = require('./helpers/extension-github-fixture.cjs');

test('only a fresh centrally signed decision can repair a stopped installation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-history-'));
  const history = path.join(root, '.review-history');
  const file = path.join(root, 'decisions.json');
  const current = path.join(history, 'current.json');
  const pending = path.join(history, 'pending.json');
  const env = process.env;
  process.env = { ...env, POSNIC_EXTENSIONS_ROOT: root, POSNIC_EXTENSION_REVIEWS_FILE: file };
  t.after(() => {
    process.env = env;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const storage = require('../src/extension-file');
  const pinned = path.resolve(__dirname, '../src/extension-signing-key.pub');
  const read = storage.readExtensionFile;
  t.mock.method(storage, 'readExtensionFile', (name, limit) =>
    name === pinned ? publicKey.export({ format: 'pem', type: 'spki' }) : read(name, limit));
  const review = require('../api/src/services/extension-release-review');
  const { signReviews } = require('../scripts/sign-extension-reviews.cjs');
  const { maintainHistory } = require('../api/src/services/extension-history-repair');
  const { acquireRuntimeLock } = require('../api/src/services/extension-runtime-lock');
  const request = () => maintainHistory(root, 'request-history-repair');
  const repair = () => maintainHistory(root, 'repair-history');
  const cli = command => spawnSync(process.execPath,
    [path.resolve(__dirname, '../api/scripts/extensions.cjs'), command], {
      windowsHide: true, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, POSNIC_ENV_FILE: path.join(root, 'unused'),
        POSNIC_EXTENSIONS_PUBLIC_KEY: publicKey.export({ format: 'pem', type: 'spki' }) },
    });
  const realNow = Date.now;
  let clock = realNow() - 10000;
  t.mock.method(Date, 'now', () => clock);
  const denied = { id, version, sha256: 'a'.repeat(64), status: 'blocked', source: 'archive' };
  const issue = async (historyRecovery, now = clock) => {
    const envelope = await signReviews({ publicKey, privateKey, now,
      document: { kind: 'posnic-extension-reviews-v2', historyRecovery,
        expiresAt: new Date(now + 2 * 86400000).toISOString(), releases: [denied] } });
    fs.writeFileSync(file, JSON.stringify(envelope));
    return envelope;
  };
  await assert.rejects(issue('not-a-code'));
  const original = await issue();
  assert.deepEqual(review.approvals(), [denied]);
  await assert.rejects(request());
  const previous = fs.readFileSync(current, 'utf8');
  fs.writeFileSync(pending, '{"issued":');
  const lock = await acquireRuntimeLock(root);
  try { await assert.rejects(request(), { code: 'extension_runtime_in_use' }); }
  finally { await lock.release(); }
  assert.equal(review.approvals(), null);
  const result = cli('request-history-repair');
  assert.equal(result.status, 0);
  const message = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(message), ['historyRecovery']);
  assert.match(message.historyRecovery, /^[0-9a-f]{64}$/);
  clock = realNow();
  const draft = await issue(message.historyRecovery);
  // The package key supplied in the environment is not a review signing key.
  const refused = cli('repair-history');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /History repair refused/);
  assert.ok(!refused.stderr.includes(root));
  await request();
  await assert.rejects(repair());
  fs.writeFileSync(file, JSON.stringify({ ...draft, signature: 'invalid' }));
  await assert.rejects(repair());
  const { historyRecovery } = await request();
  await issue(historyRecovery, clock - 1);
  await assert.rejects(repair());
  const decision = await issue(historyRecovery);
  const sibling = path.join(root, 'sibling');
  const siblingHistory = path.join(sibling, '.review-history');
  fs.mkdirSync(siblingHistory, { recursive: true });
  fs.writeFileSync(path.join(siblingHistory, 'current.json'), previous);
  fs.writeFileSync(path.join(siblingHistory, 'pending.json'), '{"issued":');
  const siblingRequest = await maintainHistory(sibling, 'request-history-repair');
  assert.notEqual(siblingRequest.historyRecovery, historyRecovery);
  await assert.rejects(maintainHistory(sibling, 'repair-history'));
  assert.equal(fs.readFileSync(path.join(siblingHistory, 'current.json'), 'utf8'), previous);
  fs.writeFileSync(pending, 'changed');
  await assert.rejects(repair());
  fs.writeFileSync(pending, '{"issued":');
  assert.equal(fs.readFileSync(current, 'utf8'), previous);
  assert.equal(review.approvals(), null);
  assert.deepEqual(await repair(), { repaired: true, preflightRequired: true });
  assert.deepEqual(review.approvals(), [denied]);
  assert.equal(fs.existsSync(pending), false);
  const evidence = path.join(history, 'repair-' + historyRecovery);
  assert.equal(fs.readFileSync(path.join(evidence, 'pending.json'), 'utf8'), '{"issued":');
  const audit = JSON.parse(fs.readFileSync(path.join(evidence, 'evidence.json')));
  assert.equal(Buffer.from(audit.previous, 'base64').toString(), previous);
  await assert.rejects(repair());
  fs.writeFileSync(file, JSON.stringify(original));
  assert.equal(review.approvals(), null);
  const other = path.join(root, 'other');
  assert.throws(() => review.verifyReview(decision, publicKey, clock, { root: other }));
  assert.equal(fs.existsSync(other), false);

  // A valid interrupted decision is a lower bound even when not yet published.
  fs.writeFileSync(pending, JSON.stringify({ issued: clock + 3, observed: clock + 3, digest: 'b'.repeat(64) }));
  const future = await request();
  await issue(future.historyRecovery, clock);
  await assert.rejects(repair());
  clock += 4;
  await issue(future.historyRecovery);
  await repair();
  assert.deepEqual(review.approvals(), [denied]);
  fs.writeFileSync(current, '{');
  const lost = await request();
  await issue(lost.historyRecovery);
  clock += 86400000;
  await assert.rejects(repair());
  const next = await request();
  await issue(next.historyRecovery);
  const sync = t.mock.method(fs, 'fsyncSync', () => {
    throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
  });
  await assert.rejects(repair(), { code: 'ENOSPC' });
  sync.mock.restore();
  assert.equal(review.approvals(), null);
  await assert.rejects(repair());
  const final = await request();
  await issue(final.historyRecovery);
  await repair();
  assert.deepEqual(review.approvals(), [denied]);
  clock += 1;
  await issue();
  assert.deepEqual(review.approvals(), [denied]);
});
