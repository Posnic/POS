const { test } = require('node:test');
const a = require('node:assert/strict');
const { reporter } = require('../../diagnostics/reporter.cjs');
const { validate } = require('../../diagnostics/contract.cjs');
const vault = () => ({ profiles: new Map() });
const data = { country: 'IN', edition: 'Paid', build: '4.1', sales: 1, assist: 0, other: 0 };
test('disabled, AI alone, declined, restricted and other shop have no effects', () => {
  const v = vault();
  for (const [enabled, owner] of [
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const r = reporter(v, 'A', () => owner, enabled);
    if (!r.offer()) a.throws(() => r.decide(['usage'], 'assist', 1));
    else r.decide([], 'assist', 1);
    let calls = 0;
    r.sample('hardware', () => calls++, 1);
    r.flush(
      {
        enroll() {
          calls++;
        },
      },
      1,
    );
    a.equal(calls, 0);
    a.equal(v.root, undefined);
    a.equal(r.offer(), false);
  }
  const r = reporter(v, 'B', () => true, true);
  r.decide(['usage'], 'assist', 1);
  a.equal(v.profiles.get('A').scope, undefined);
  const root = v.root;
  const next = reporter(v, 'B', () => true, true);
  a.equal(next.offer(), false);
  next.decide(['crash'], 'future', 2);
  a.ok(next.sample('usage', () => data, 1));
  a.equal(root, v.root);
  a.equal(
    next.sample('crash', () => a.fail(), 1),
    undefined,
  );
  next.decide([], 'settings', 3);
  a.deepEqual(next.preview(), []);
  a.equal(v.root, undefined);
});
test('bounded daily queue and strict body', () => {
  const r = reporter(vault(), 'shop', () => true, true);
  r.decide(['usage'], 'assist', 1);
  for (let day = 1; day <= 30; day++) r.sample('usage', () => data, day);
  a.equal(r.preview().length, 7);
  const [x] = r.preview();
  for (const k of [
    'invoice',
    'email',
    'stack',
    'message',
    'path',
    'phone',
    'machineId',
    'ip',
    'token',
  ])
    a.throws(() => validate({ ...x, data: { ...data, [k]: 'synthetic' } }));
  a.throws(() => validate({ ...x, event_source: 'sync' }));
  a.throws(() => validate({ ...x, data: { ...data, country: 'address' } }));
});

test('only local commits count and cloud linking changes no identity', () => {
  const { committed } = require('../../diagnostics/producer.cjs');
  const v = vault(),
    r = reporter(v, 'shop', () => true, true);
  r.decide(['usage'], 'assist', 1);
  const scope = v.profiles.get('shop').scope;
  const config = () => ({ country: 'IN', edition: 'Community', build: '4.1' });
  committed(r, 1, config);
  const linked = reporter(v, 'shop', () => true, true);
  const x = committed(linked, 1, () => ({ ...config(), edition: 'Paid' }));
  a.equal(x.data.sales, 2);
  a.equal(x.revision, 2);
  a.equal(v.profiles.get('shop').scope, scope);
  a.equal(linked.preview().length, 1);
});
