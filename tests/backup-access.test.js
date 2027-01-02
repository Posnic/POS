'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const BackupManager = require('../src/backup-manager');

const localAccess = [
  'sessions', 'user_sessions', 'shadow_login_tokens', 'branch_admin_grants',
  'owner_grants', 'business_device_grants', 'business_authorizations',
  'business_sessions', 'business_push_devices', 'captain_sessions',
  'captain_pair_codes', 'mobile_pair_codes', 'kitchen_device_codes', 'registry_sessions'
];
const businessData = ['users', 'sales', 'items', '_local_parked_stock', 'sync_outbox'];

test('a desktop backup omits login state and pairing approvals, retaining users and stock receipts', () => {
  const manager = new BackupManager();
  for (const name of localAccess) {
    assert.equal(manager._includedCollection({name, type:'collection'}), false, name);
  }
  for (const name of businessData) {
    assert.equal(manager._includedCollection({name, type:'collection'}), true, name);
  }
});

for (const replace of [false, true]) {
  test('legacy archive cannot import temporary access during ' + (replace ? 'replace' : 'keep'), async () => {
    const manager = new BackupManager();
    const read = [];
    const db = {
      listCollections: () => ({next: async () => null}),
      async createCollection(name) {return this.collection(name);},
      collection(name) {
        assert.ok(!localAccess.includes(name));
        return {
          async *find() { yield { _id: 1 }; },
          drop: async () => {},
          insertMany: async docs => ({insertedCount: docs.length}),
          rename: async target => assert.ok(businessData.includes(target)),
          findOne: async () => null,
          countDocuments: async () => 0,
        };
      },
    };
    const result = await manager._writeRestore(db, [...localAccess, ...businessData].map(name=>({name})),
      ({name})=>{read.push(name);return [{_id:1}];}, replace);
    assert.deepEqual(read, businessData);
    assert.equal(result.length, businessData.length);
    assert.ok(result.every(row => !row.error && row.documents === 1));
  });
}
