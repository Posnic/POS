'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classify } = require('../../scripts/setup-status');
const expected = { db: 'Posnic', target: '127.0.0.1:27017/Posnic' };
async function status({ marker, file, present = true, state, target = expected, offline } = {}) {
  const core = {
    check(value, reason) { if (!value) throw new Error(reason); },
    address() { return { local: true, ...target }; },
    connect(dest, callback) {
      if (offline) throw new Error('unavailable');
      return callback({ admin: () => ({ listDatabases: async () => ({
        databases: present ? [{ name: dest.db }] : [],
      }) }) });
    },
    inspect() {
      if (state === 'partial') throw new Error('review required');
      return state === 'shop' ? { owner: {}, branch: {} } : null;
    },
  };
  return classify(core, { env: { POSNIC_SETUP_COMPLETE: marker } }, expected, file);
}
test('eligible inspected target is offered setup', async () => {
  assert.equal(await status(), 'empty');
});
test('initialized and repeated updates use normal login', async () => {
  for (const marker of ['', '1'])
    assert.equal(await status({ marker, state: 'shop' }), 'ready');
});
test('missing, changed, previously initialized, unavailable and partial targets stop', async () => {
  for (const control of [{ present: false }, { marker: '1' }, { file: true },
    { offline: true }, { state: 'partial' }, { target: { ...expected, local: false } },
    { target: { ...expected, target: '127.0.0.1:27018/Posnic' } }, { target: { db: 'Other' } }])
    await assert.rejects(status(control));
});
