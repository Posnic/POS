'use strict';
// Reopen only the synthetic Mongo fixture in a new process, with no live credentials.
const assert = require('node:assert/strict');
const { MongoClient } = require('mongodb');
const { loadVerifiedDirectory } = require('../../api/src/services/extension-package-loader');
const access = require('../../api/src/services/extension-access');
const { sandboxTill } = require('../../examples/extensions/quickbooks-sandbox-till.cjs');
const { sandboxOutbox } = require('../../examples/extensions/quickbooks-sandbox.cjs');

async function rehearse({ uri, directory, publicKey, actor, binding, stale, eventId }) {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/$/);
  const client = await MongoClient.connect(uri);
  try {
    const db = client.db('quickbooks_till_a');
    const journalDb = client.db('quickbooks_sandbox');
    const verified = loadVerifiedDirectory(directory, publicKey);
    const descriptor = { ...verified.descriptor, packageDigest: verified.packageDigest };
    const till = sandboxTill({ db, journalDb, descriptor, binding, currentActor: () => actor });
    const row = await db.collection('extension_installations').findOne(access.key(binding, descriptor));
    assert.equal(row.accessConsent.revoked, true);
    await assert.rejects(access.save(db, binding, descriptor, actor, stale),
      { code: 'extension_access_revision_conflict' });
    await assert.rejects(access.save(db, binding, descriptor, actor, {
      ...stale, expectedRevision: row.accessRevision, policyDigest: '0'.repeat(64),
    }), { code: 'extension_access_review_stale' });
    let attempts = 0;
    const unexpected = () => { attempts++; throw Error('Unexpected external operation'); };
    const outbox = sandboxOutbox({
      db: journalDb, shop: binding.shop, company: binding.company, realmId: binding.realmId,
      authorization: unexpected, readEvent: unexpected, fetcher: unexpected,
      checkAccess: () => till.assertAccess(binding, 'sandbox.export'),
    });
    await assert.rejects(outbox.replay(till, eventId), { code: 'extension_access_approval_required' });
    await assert.rejects(outbox.reconcile(till), { code: 'extension_access_approval_required' });
    assert.equal(attempts, 0);
  } finally {
    await client.close();
  }
}
process.once('message', input => {
  rehearse(input).catch(error => {
    console.error(error);
    process.exitCode = 1;
  }).finally(() => process.disconnect());
});
