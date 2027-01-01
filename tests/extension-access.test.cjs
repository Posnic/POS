'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../src/extension-access-policy');
const grants=require('../api/src/services/extension-access');
const accessPolicy=policy.normalize({version:1,permissions:[
  {id:'orders.read',required:true,purpose:'Read saved orders'},
  {id:'orders.split',required:false,purpose:'Split parcels'},
],commands:{},connectorOperations:{read:['orders.read'],split:['orders.split']},destinations:[]},
{commands:{},connectorOperations:{read:['read'],split:['write']}});
const descriptor={id:'example.orders',packageDigest:'a'.repeat(64),accessPolicy};
const grant={packageDigest:descriptor.packageDigest,policyDigest:policy.digest(accessPolicy),permissions:['orders.read']};
test('optional external writes require their own saved grant',()=>{
  grants.authorize(descriptor,{accessConsent:grant},['orders.read']);
  assert.throws(()=>grants.authorize(descriptor,{accessConsent:grant},['orders.split']),{code:'extension_access_not_granted'});
});
test('changed packages and revoked access cannot reuse approval',()=>{
  for(const changed of [{...grant,revoked:true},{...grant,packageDigest:'b'.repeat(64)},{...grant,policyDigest:'stale'}])
    assert.throws(()=>grants.authorize(descriptor,{accessConsent:changed},['orders.read']),{code:'extension_access_approval_required'});
  assert.throws(()=>grants.authorize({id:descriptor.id},{accessConsent:grant}),{code:'extension_access_downgrade_denied'});
});
test('a release withdrawal stops an active grant before the next protected effect', async t => {
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const sha256 = 'c'.repeat(64);
  const row = { accessConsent: { ...grant, archiveReview: { sha256, status: 'approved' } } };
  const db = { collection: () => ({ findOne: async () => row }) };
  let decisions = [];
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals', () => decisions);
  grants.authorize(descriptor, row, ['orders.read']);
  for (const match of [{ sha256 }, { packageDigest: descriptor.packageDigest }]) {
    decisions = [{ status: 'blocked', ...match }];
    await assert.rejects(grants.assertCurrent(db, scope, descriptor, ['orders.read']),
      { code: 'extension_release_withdrawn' });
  }
  decisions = [{ status: 'blocked', sha256: 'd'.repeat(64) }];
  await grants.assertCurrent(db, scope, descriptor, ['orders.read']);
});
test('commands must declare their required access',()=>{
  assert.deepEqual(grants.routeRequirements(descriptor,{method:'POST',path:'/connector',body:{operation:'split'}}),['orders.split']);
  assert.throws(()=>grants.routeRequirements(descriptor,{method:'POST',path:'/connector',body:{operation:'unknown'}}),{code:'extension_access_operation_undeclared'});
});
test('current shop and branch are checked again before an effect',async()=>{
  const scope={license:'1'.repeat(24),branchId:'2'.repeat(24)};
  const queries=[];
  const db={collection:name=>({findOne:async query=>{queries.push({name,query});return name==='extension_installations'?{accessConsent:grant}:null;}})};
  await grants.assertCurrent(db,scope,descriptor,['orders.read']);
  assert.equal(String(queries[0].query.license),scope.license);
  assert.equal(String(queries[0].query.branch_id),scope.branchId);
  assert.equal(queries[0].query.enabled,true);
  await assert.rejects(grants.assertCurrent({collection:()=>({findOne:async()=>null})},scope,descriptor,['orders.read']),{code:'extension_access_revoked'});
});

test('a branch quarantine overrides current, pending and legacy runtime authority', async () => {
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const row = { enabled: true, packageDigest: descriptor.packageDigest, accessConsent: grant,
    accessRevision: 1, pendingAccessConsent: { ...grant, revision: 1 },
    quarantinedDigests: [descriptor.packageDigest] };
  const db = { collection: () => ({ findOne: async () => row }) };
  const denied = { code: 'extension_version_quarantined' };
  await assert.rejects(grants.assertCurrent(db, scope, descriptor, ['orders.read']), denied);
  assert.throws(() => grants.authorize({ ...descriptor, accessPolicy: null },
    { ...row, accessConsent: null }), denied);
  assert.equal(grants.pendingGrant(descriptor, row), undefined);
  assert.equal(grants.approvedDigest(row), null);
  await assert.rejects(grants.save(db, scope, descriptor,
    { userId: 'c'.repeat(24), permissions: ['manage'] },
    { ...grant, expectedRevision: 1 }), denied);
  let revoked;
  const revokeDB = { collection: () => ({
    findOne: async () => row,
    async updateOne(filter, update) {
      assert.equal(filter.quarantinedDigests, undefined);
      revoked = update.$set.accessConsent.revoked;
      return { matchedCount: 1 };
    },
  }) };
  await grants.save(revokeDB, scope, descriptor, { userId: 'c'.repeat(24), permissions: ['manage'] },
    { ...grant, expectedRevision: 1, revoke: true });
  assert.equal(revoked, true);
  const sibling = { ...scope, branchId: '3'.repeat(24) };
  const paired = { collection(name) {
    return { async findOne(query) {
      if (name === 'extension_namespaces') return null;
      assert.equal(String(query.license), scope.license);
      return String(query.branch_id) === sibling.branchId ? { ...row, quarantinedDigests: [] } : row;
    } };
  } };
  await grants.assertCurrent(paired, sibling, descriptor, ['orders.read']);
  await assert.rejects(grants.assertCurrent(paired, scope, descriptor, ['orders.read']), denied);
  row.quarantinedDigests = ['b'.repeat(64)];
  await grants.assertCurrent(db, scope, descriptor, ['orders.read']);
  assert.equal(grants.pendingGrant(descriptor, row).revision, 1);
  assert.equal(grants.approvedDigest(row), descriptor.packageDigest);
});
