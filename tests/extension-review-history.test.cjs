'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { publicKey, privateKey, id, version, zip } = require('./helpers/extension-github-fixture.cjs');
const { verifyReview } = require('../api/src/services/extension-release-review');
function signed(issued, expires, releases = [], kind = 'posnic-extension-reviews-v2') {
  const payload = JSON.stringify({ kind, issuedAt: new Date(issued), expiresAt: new Date(expires), releases });
  return { payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64') };
}
function folder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('offline clock checks reject future, expired, replayed and conflicting signed approvals', t => {
  const root = folder(t);
  const first = signed(100, 500000);
  const withdrawn = signed(200, 300000, [{ status: 'blocked', id }]);
  const check = (envelope, now, readOnly = false) =>
    verifyReview(envelope, publicKey, now, { root, readOnly });
  assert.throws(() => check(first, 99));
  assert.throws(() => check(signed(100, 100 + 31 * 86400000), 101));
  assert.throws(() => check({ ...first, signature: 'invalid' }, 101));
  assert.deepEqual(check(first, 100, true), []);
  assert.deepEqual(fs.readdirSync(root), []);
  check(first, 100);
  check(first, 75000);
  assert.throws(() => check(first, 500));
  assert.equal(check(withdrawn, 76000)[0].status, 'blocked');
  assert.throws(() => check(first, 77000));
  assert.throws(() => check(signed(200, 300000), 77000));
  assert.throws(() => check(signed(220, 300000, [], 'posnic-extension-reviews-v1'), 77000));
  assert.throws(() => check(withdrawn, 300000));
  assert.throws(() => check(withdrawn, 299999));
  assert.deepEqual(check(signed(300001, 400000), 300002), []);
  const dir = path.join(root, '.review-history');
  const saved = fs.readFileSync(path.join(dir, 'current.json'), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), ['digest','issued','observed']);
  assert.deepEqual(fs.readdirSync(dir), ['current.json']);
  fs.writeFileSync(path.join(dir, 'current.json'), '{');
  assert.throws(() => check(first, 300003));
});

test('interrupted checkpoint cannot silently restore earlier trust', t => {
  const root = folder(t);
  const first = signed(100, 500000);
  const check = envelope => verifyReview(envelope, publicKey, 500, { root });
  check(first);
  const sync = t.mock.method(fs, 'fsyncSync', () => {
    throw Object.assign(Error('full'), { code: 'ENOSPC' });
  });
  assert.throws(() => check(signed(200, 500000)), { code: 'ENOSPC' });
  sync.mock.restore();
  assert.throws(() => check(first));
  assert.throws(() => check(signed(300, 500000)));
  assert.ok(fs.existsSync(path.join(root, '.review-history', 'pending.json')));
});

test('a fresh host process rechecks the signed list against durable withdrawal history', async t => {
  const root = folder(t);
  const bytes = await zip();
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const release = { id, version, sha256, source: 'archive', status: 'approved', execution: 'trusted-node-v1' };
  const { signReviews } = require('../scripts/sign-extension-reviews.cjs');
  const issue = (now, entry) => signReviews({ now, publicKey, privateKey,
    document: { kind: 'posnic-extension-reviews-v2', expiresAt: new Date(900000).toISOString(), releases: [entry] },
    loadArchive: () => bytes });
  const active = await issue(50, release);
  const [{ packageDigest }] = verifyReview(active, publicKey, 100);
  const withdrawn = await issue(100, { ...release, execution: undefined, status: 'blocked', packageDigest });
  const modulePath = require.resolve('../api/src/services/extension-release-review');
  const script = `
    const { verifyReview } = require(process.argv[1]);
    const { root, key, envelope } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    try { console.log(verifyReview(envelope, key, 200, { root })[0].status); }
    catch { console.log('refused'); }
  `;
  for (const [envelope, expected] of [[active,'approved'],[withdrawn,'blocked'],[active,'refused']]) {
    const child = require('node:child_process').spawnSync(process.execPath, ['-e', script, modulePath], {
      windowsHide: true, encoding: 'utf8', timeout: 10000,
      input: JSON.stringify({ root, envelope, key: publicKey.export({ format:'pem', type:'spki' }) }),
    });
    assert.equal(child.status, 0);
    assert.equal(child.stdout.trim(), expected);
  }
});
