'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const github = require('../api/src/services/extension-github');
const queue = require('../api/src/services/extension-install-queue');
const { clientId, repository } = require('./helpers/extension-github-fixture.cjs');

async function fixture(t) {
  const f = { calls: [], now: 0 };
  const source = github.createSource({
    clientId, now: () => f.now, reviews: () => [],
    fetcher: async url => {
      f.calls.push(url);
      if (url.endsWith('/device/code')) {
        f.event?.('code');
        return Response.json({
          device_code: 'synthetic-device', user_code: 'TEST-CODE', interval: 5, expires_in: 600,
        });
      }
      if (url.endsWith('/access_token')) {
        f.event?.('token');
        return Response.json({ access_token: 'synthetic-provider-credential' });
      }
      assert.ok(url.endsWith('/releases?per_page=20'));
      f.event?.('list');
      return Response.json([]);
    },
  });
  t.mock.method(github, 'createSource', () => source);
  t.mock.method(queue, 'configuration', () => ({}));
  const app = express();
  app.use(express.json());
  app.use(require('../api/src/routes/extensions.routes').createRouter({
    authenticate(req, res, next) {
      req.user = { _id: (req.get('actor') || 'a').repeat(24), usertype: 'owner' };
      req.tenantContext = {
        licenseId: (req.get('license') || 'b').repeat(24),
        branchId: (req.get('branch') || 'c').repeat(24),
      };
      req.db = { databaseName: req.get('shop') || 'synthetic', collection(name) {
        assert.equal(name, 'branches');
        return { findOne: async () => ({}) };
      } };
      next();
    },
    operator: {
      operatorLogin(req) {
        if (req.get('session')) return { sessionID: req.get('session') };
        if (req.get('login')) return { digest: req.get('login').repeat(64) };
        return null;
      },
      async revalidateOperator(req) {
        if (f.outage) throw Error('synthetic-private-detail');
        if (f.demoted) return { _id: req.user._id, usertype: 'cashier' };
        return req.user;
      },
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  f.call = async (headers, action, ref) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/installation/github', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ref, repository, login: 'ignored' }),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    assert.doesNotMatch(text, /synthetic-provider-credential|synthetic-device|synthetic-private-detail/);
    return { status: response.status, ...JSON.parse(text) };
  };
  return f;
}

for (const original of [{ session: 'first' }, { login: 'd' }]) {
  test('GitHub device references cannot cross a login, manager, shop, license or branch / ' +
    Object.keys(original)[0], async t => {
    const f = await fixture(t);
    assert.equal((await f.call({}, 'start')).status, 403);
    assert.equal(f.calls.length, 0);
    const other = original.login ? { login: 'e' } : { session: 'second' };
    const first = await f.call(original, 'start');
    const second = await f.call(other, 'start');
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.notEqual(first.ref, second.ref);
    f.now += 6000;
    const count = f.calls.length;
    for (const headers of [other, { ...original, actor: 'd' }, { ...original, shop: 'other' },
      { ...original, license: 'a' }, { ...original, branch: 'f' }]) {
      for (const action of ['list', 'stage', 'disconnect']) {
        const denied = await f.call(headers, action, first.ref);
        assert.equal(denied.error.code, 'extension_github_reconnect');
      }
    }
    assert.equal(f.calls.length, count);
    assert.equal((await f.call(original, 'list', first.ref)).status, 200);
    assert.equal((await f.call(other, 'disconnect', second.ref)).disconnected, true);
    assert.equal((await f.call(original, 'disconnect', first.ref)).disconnected, true);
  });
}

test('loss of live manager access during a provider request discards the connection', async t => {
  const f = await fixture(t);
  const login = { session: 'primary' };
  f.event = phase => { if (phase === 'code') f.outage = true; };
  const rejected = await f.call(login, 'start');
  assert.equal(rejected.error.code, 'extension_github_reconnect');
  assert.equal(rejected.code, undefined);
  f.outage = false;
  f.event = undefined;
  for (const at of ['token', 'list']) {
    const { ref } = await f.call(login, 'start');
    assert.ok(ref);
    f.now += 6000;
    const before = f.calls.length;
    f.event = phase => { if (phase === at) f.demoted = true; };
    const denied = await f.call(login, 'list', ref);
    assert.equal(denied.error.code, 'extension_github_reconnect');
    assert.equal(denied.assets, undefined);
    f.demoted = false;
    assert.equal((await f.call(login, 'list', ref)).error.code, 'extension_github_reconnect');
    assert.equal(f.calls.length - before, at === 'token' ? 1 : 2);
  }
});
