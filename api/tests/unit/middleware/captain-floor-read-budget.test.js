'use strict';
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const ctx = require('../../../src/db/tenant-context');
const { perAvailabilityKey, perShopKey } = require('../../../src/middleware/rate-limit-key');
const secret = crypto.randomBytes(32).toString('hex');
const session = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const claims = {
  id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
  branch_id: 'cccccccccccccccccccccccc',
  captain_session: session,
  device_id: 'captain-' + 'd'.repeat(40),
};
const req = (token, extra = {}) => ({
  method: 'GET',
  path: '/sales/getListKot',
  ip: '203.0.113.9',
  headers: { authorization: 'Bearer ' + token },
  ...extra,
});
const key = (request, value = secret) =>
  ctx.runWithTenant(
    {
      tenantDb: 'synthetic_shop',
      db: {},
      secrets: { JWT_SECRET: value },
    },
    () => perAvailabilityKey(request)
  );

test('paired phones behind one IP have separate read allowances and renewal keeps the same one', () => {
  const first = jwt.sign(claims, secret, { expiresIn: 900 });
  const renewed = jwt.sign({ ...claims, renewal: 2 }, secret, { expiresIn: 900 });
  const second = jwt.sign({ ...claims, device_id: 'captain-' + 'e'.repeat(40) }, secret, {
    expiresIn: 900,
  });
  expect(key(req(first))).not.toBe(key(req(second)));
  expect(key(req(first))).toBe(key(req(renewed)));
  const reapproved = jwt.sign({ ...claims, captain_session: 'eeeeeeeeeeeeeeeeeeeeeeee' }, secret, {
    expiresIn: 900,
  });
  expect(key(req(first))).toBe(key(req(reapproved)));
});

test('password sign-in without a pairing session or selected branch has a stable signed device allowance', () => {
  const passwordClaims = {
    ...claims,
    captain_session: undefined,
    branch_id: '',
    device_id: 'legacy-phone-0001',
  };
  const token = jwt.sign(passwordClaims, secret, { expiresIn: 900 });
  expect(key(req(token))).not.toBe(perShopKey(req(token)));
  expect(key(req(token))).toBe(
    key(
      req(token, {
        headers: { authorization: 'Bearer ' + token, 'x-device-id': 'spoofed-device-0002' },
      })
    )
  );
  const peer = jwt.sign({ ...passwordClaims, device_id: 'legacy-phone-0002' }, secret, {
    expiresIn: 900,
  });
  expect(key(req(token))).not.toBe(key(req(peer)));
});

test('a read cannot consume the shared write budget; writes and pairing retain their existing key', () => {
  const token = jwt.sign(claims, secret, { expiresIn: 900 });
  for (const route of ['/sales/qrOrder', '/captain/v1/pair', '/captain/v1/refresh']) {
    const request = req(token, { method: 'POST', path: route });
    expect(key(request)).toBe(perShopKey(request));
  }
  expect(key(req(token))).not.toBe(key(req(token, { method: 'POST' })));
});

test('unpaired, expired, altered, foreign and missing credentials keep the original allowance', () => {
  const signed = jwt.sign(claims, secret, { expiresIn: 900 });
  const invalid = [
    '',
    signed.slice(0, -8) + 'invalid0',
    jwt.sign(claims, secret, { expiresIn: -1 }),
    jwt.sign(claims, crypto.randomBytes(32).toString('hex')),
    jwt.sign({ ...claims, captain_session: 'invalid' }, secret),
    jwt.sign({ ...claims, device_id: undefined }, secret),
    jwt.sign({ ...claims, id: undefined }, secret),
    jwt.sign({ ...claims, branch_id: 'invalid' }, secret),
  ];
  for (const token of invalid) expect(key(req(token))).toBe(perShopKey(req(token)));
  expect(key(req(signed), crypto.randomBytes(32).toString('hex'))).toBe(perShopKey(req(signed)));
  expect(key(req(signed, { path: '/users/verify' }))).toBe(perShopKey(req(signed)));
});


test('the real Captain floor POST shares its handset read allowance with GET', () => {
  const token = jwt.sign(claims, secret, { expiresIn: 900 });
  const get = req(token, { path: '/sales/getTablesWithActiveOrders' });
  const post = req(token, { method: 'POST', path: '/sales/getTablesWithActiveOrders' });
  expect(key(post)).toBe(key(get));
  expect(key(post)).not.toBe(perShopKey(post));
  const peer = jwt.sign({ ...claims, device_id: 'captain-peer-0002' }, secret, { expiresIn: 900 });
  expect(key(post)).not.toBe(key(req(peer, { method: 'POST', path: post.path })));
  for (const route of ['/captain/v1/tables', '/sales/qrOrder', '/sales/getListKot']) {
    const write = req(token, { method: 'POST', path: route });
    expect(key(write)).toBe(perShopKey(write));
  }
  for (const invalid of ['', jwt.sign(claims, secret, { expiresIn: -1 })]) {
    const untrusted = req(invalid, { method: 'POST', path: post.path });
    expect(key(untrusted)).toBe(perShopKey(untrusted));
  }
});
