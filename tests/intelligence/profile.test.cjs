const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('../../diagnostics/host.cjs');
const { bridge } = require('../../diagnostics/bridge.cjs');
const { binding } = require('../../diagnostics/adapter.cjs');
const { validateProfile } = require('../../diagnostics/profile.cjs');
const shop = {
  name: 'Example Shop 1',
  type: 'retail',
  email: 'shop1@example.invalid',
  phone: '+12025550101',
  address: '1 Example Street',
  ip: '192.0.2.1',
  country: 'US',
};
test('package includes isolated host and protected storage, no production provider', () => {
  const files = require('../../package.json').build.files;
  assert.ok(files.includes('diagnostics/*.cjs') && require('../../package.json').build.extraResources.some(entry => entry.to === 'local-crypto.js'));
  assert.equal(binding(), null);
  assert.equal(install({ identity: assert.fail, readShop: assert.fail }), null);
});
test('consent, local preview, restart, profile isolation, restricted disclosure and offline withdrawal', () => {
  const profile = 'example',
    callbacks = new Map(),
    view = { mainFrame: { url: 'http://localhost:5050/public/dashboard.html' } };
  let vault = { profiles: new Map() },
    now = 1800000000000,
    alarm,
    role = 'owner',
    active = profile,
    online = true;
  const calls = [],
    reads = [];
  const options = {
    profile,
    synthetic: true,
    origin: 'http://localhost:5050',
    windowFor: () => ({ webContents: view }),
    ipcMain: { handle: (k, f) => callbacks.set(k, f), removeHandler: (k) => callbacks.delete(k) },
    persistence: {
      load: () => structuredClone(vault),
      save: (v) => {
        vault = structuredClone(v);
      },
    },
    identity: () => ({ profile: active, role }),
    clock: () => now,
    random: () => 0,
    scheduler: {
      setTimeout(f) {
        alarm = f;
        return 1;
      },
      clearTimeout() {
        alarm = null;
      },
    },
    service: {
      enroll(...args) {
        calls.push('enroll');
        return args[1];
      },
      accept(token, body) {
        validateProfile(JSON.parse(body));
        calls.push('accept');
      },
      revoke() {
        calls.push('delete');
        if (!online) throw Error();
      },
    },
    readShop() {
      reads.push('shop');
      return shop;
    },
    readEquipment() {
      reads.push('equipment');
      return {
        os: 'Windows',
        printers: [{ family: 'TM-T20', queue: 'sensitive', attempts: 42 }, { family: 'TSP100' }],
      };
    },
  };
  const api = bridge({
    invoke: (k, ...args) =>
      callbacks.get(k)({ sender: view, senderFrame: view.mainFrame }, ...args),
  });
  let host = install(options);
  host.refresh();
  assert.equal(api.review().offer, true);
  assert.equal(vault.root, undefined);
  assert.deepEqual([calls, reads], [[], []]);
  api.choose([], 'assist');
  api.choose(['shop'], 'future');
  assert.equal(api.review().offer, false);
  assert.deepEqual([calls, reads], [[], []]);
  role = 'staff';
  assert.throws(() => api.choose(['shop'], 'settings'));
  role = 'owner';
  active = 'different';
  assert.throws(api.review);
  active = profile;
  assert.throws(() => api.choose(['usage'], 'settings'));
  const initial = api.choose(['equipment'], 'settings');
  assert.deepEqual(reads, ['equipment']);
  assert.equal(initial.pending[0].data.printers.length, 2);
  assert.doesNotMatch(JSON.stringify(initial.pending), /sensitive|attempts|sales|email|backup/);
  const result = api.choose(['equipment', 'shop'], 'settings');
  assert.equal(result.pending.length, 2);
  assert.deepEqual(calls, []);
  host.close();
  host = install(options);
  assert.deepEqual(api.review().pending, result.pending);
  now += 86400000;
  alarm();
  assert.deepEqual(calls, ['enroll', 'accept', 'enroll', 'accept']);
  online = false;
  api.choose([], 'settings');
  alarm();
  assert.equal(api.review().deletionPending, true);
  assert.equal(vault.root, undefined);
  const readCount = reads.length;
  host.refresh();
  assert.equal(reads.length, readCount);
  online = true;
  now += 10000;
  alarm();
  assert.equal(alarm, null);
  assert.equal(api.review().deletionPending, false);
  assert.deepEqual(calls.slice(4), ['delete', 'delete', 'delete']);
  host.close();
});
