const test = require('node:test');
const a = require('node:assert/strict');
const { runtime } = require('../../diagnostics/runtime.cjs');
const { inventory } = require('../../diagnostics/inventory.cjs');
test('hardware is gated and redacted before persistence, grants survive upgrades', () => {
  const state = { profiles: new Map() };
  let reads = 0;
  const r = runtime({
    enabled: true,
    identity: () => ({ profile: 'shop', role: 'owner' }),
    persistence: { load: () => state, save: () => {} },
    clock: () => 86400000,
  });
  const events = r.events('shop');
  const read = () => {
    reads++;
    return {
      hostname: 'private',
      freeGiB: 0.2,
      coreCount: 8,
      displayCount: 2,
      backupAgeDays: 10,
      printers: [
        {
          family: 'TM-T20',
          driver: 'private',
          queue: 'private',
          attempts: 3,
          failed: 1,
          state: 'active',
        },
      ],
    };
  };
  events.inventory(read);
  a.equal(reads, 0);
  r.choose('shop', ['hardware'], 'assist');
  events.inventory(read);
  events.inventory(read);
  const [x] = r.review('shop').pending;
  a.equal(x.revision, 1);
  a.equal(x.data.disk, 'critical');
  a.equal(x.data.cores, '5+');
  a.equal(x.data.printers[0].driver, 'unknown');
  a.equal(x.data.printers[0].confirmed, 0);
  a.ok(!JSON.stringify(x).includes('private'));
  r.choose('shop', [], 'settings');
  events.inventory(read);
  a.equal(reads, 2);
  a.equal(state.root, undefined);
  a.deepEqual(r.review('shop').pending, []);
  r.stop();
});
test('canonical inventory ignores printer order and unknown names', () => {
  const printers = [{ family: 'generic' }, { family: 'TM-T20' }];
  a.deepEqual(
    inventory({ printers }),
    inventory({ printers: printers.reverse(), queue: 'private' }),
  );
});
