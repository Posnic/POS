'use strict';
// Supervisor only. Supply a verified descriptor and a live POS identity resolver.
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const access = require('../../api/src/services/extension-access');
const { readNamespace, executeNamespace } = require('../../api/src/services/extension-namespace');

function sandboxTill({ db, journalDb, descriptor, binding, currentActor }) {
  const scope = { ...binding };
  if (!/^quickbooks_till_[a-z0-9_]+$/.test(db.databaseName) ||
      journalDb.databaseName !== 'quickbooks_sandbox' ||
      descriptor.id !== 'example.quickbooks-sandbox' || descriptor.id !== scope.extensionId ||
      !descriptor.packageDigest || descriptor.packageDigest !== scope.packageDigest ||
      !descriptor.accessPolicy?.commands.acknowledge || typeof currentActor !== 'function')
    throw Error('Invalid sandbox till');
  const key = access.key(scope, descriptor);
  async function authorize(owner, operation) {
    const required = descriptor.accessPolicy.connectorOperations[operation];
    if (!Array.isArray(required) || !Object.keys(scope).every(k => owner[k] === scope[k]))
      throw Error('Sandbox scope changed');
    const actor = await currentActor({ ...scope });
    if (!actor || actor.userId !== scope.userId ||
        !['read', 'manage'].every(p => actor.permissions?.includes(p)) ||
        !await db.collection('branches').findOne({ _id: key.branch_id, license: key.license }))
      throw Error('Sandbox access unavailable');
    await access.assertCurrent(db, scope, descriptor, required);
    return actor;
  }

  async function acknowledge(company, eventId, revision, receiptId, connectionRevision) {
    const actor = await authorize(scope, 'sandbox.export');
    const jobId = company + ':' + eventId;
    if (company !== scope.company || typeof receiptId !== 'string' || !receiptId ||
        !Number.isSafeInteger(connectionRevision)) throw Error('Invalid sandbox evidence');
    async function evidence(state) {
      const row = await journalDb.collection('sandbox_export_journal').findOne({
        _id: JSON.stringify([scope.shop, company]), realmId: scope.realmId, connected: true,
        connectionRevision, item: state.company?.item, account: state.company?.account,
      });
      const entries = row?.jobs.filter(j => j.jobId === jobId);
      const local = state.jobs.filter(j => j.jobId === jobId);
      if (state.company?.id !== company || entries?.length !== 1 || local.length !== 1 ||
          local[0].status !== 'queued' || entries[0].posted !== true ||
          !entries[0].request || entries[0].receiptId !== receiptId ||
          !isDeepStrictEqual(entries[0].document, local[0].document))
        throw Error('Sandbox receipt mismatch');
    }
    const guard = access.guardedExecutor({}, db, { scope, descriptor });
    return executeNamespace(db, scope, descriptor, actor, {
      requestKey: randomUUID(), expectedRevision: revision,
      command: { type: 'acknowledge', company, eventId },
    }, {
      async authorizeCommand(command) {
        await guard.authorizeCommand(command);
        await authorize(scope, 'sandbox.export');
        await evidence((await readNamespace(db, scope, descriptor, actor)).state);
      },
      async prepareContext({ state }) {
        await evidence(state);
        return { sandboxReceipt: { jobId, receiptId } };
      },
    });
  }
  return {
    acknowledge,
    async assertAccess(owner, operation) { await authorize(owner, operation); return true; },
    async read() {
      return readNamespace(db, scope, descriptor, await authorize(scope, 'sandbox.reconcile'));
    },
  };
}
module.exports = { sandboxTill };
