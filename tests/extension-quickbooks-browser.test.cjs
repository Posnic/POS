'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { sandboxOAuth } = require('../examples/extensions/quickbooks-sandbox-oauth.cjs');

const origin = 'https://supervisor.example.test';
const callback = '/quickbooks/callback';
const start = callback + '/start';
const binding = {
  extensionId: 'example.quickbooks-sandbox', packageDigest: 'a'.repeat(64),
  license: '1'.repeat(24), branchId: '2'.repeat(24), userId: '3'.repeat(24),
  shop: 'demo-shop', company: 'demo-company', realmId: '123456',
};

test('sandbox browser redirect binds manager and company, clears callback data and rejects replay', async t => {
  let manager = { binding, sessionId: 'fixture-manager-session' };
  const calls = [];
  const oauth = sandboxOAuth({
    binding, clientId: 'fixture', clientSecret: 'synthetic-secret', redirectUri: origin + callback,
    assertAccess: async () => true,
    fetcher: async (url, options) => {
      calls.push({ url, body: options.body });
      return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh',
        token_type: 'bearer', expires_in: 3600, x_refresh_token_expires_in: 8640000 });
    },
  });
  for (const path of ['//other.example', '/settings?next=other', callback, start])
    assert.throws(() => oauth.browserRoutes(() => manager, path));
  const routes = oauth.browserRoutes(req => req.headers.cookie === 'session=fixture' ? manager : null, '/settings');
  async function listen(app) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
  }
  const app = express();
  const provider = express();
  const local = await listen(app);
  const consent = await listen(provider);
  let reply;
  const redirects = [];
  let providerReceivedSession = false;
  // Model an HTTPS frontend with a private loopback backend. Never follow a
  // provider URL on the network. Capture the original 303 before mapping it.
  app.use((req, res, next) => {
    if (req.headers.host === new URL(local).host) req.headers.host = new URL(origin).host;
    if (req.headers.origin === local) req.headers.origin = origin;
    const write = res.writeHead;
    res.writeHead = function (status, headers) {
      if (status !== 303) return write.apply(this, arguments);
      const url = new URL(headers.Location);
      redirects.push({ status, url, cache: res.getHeader('Cache-Control'),
        referrer: res.getHeader('Referrer-Policy') });
      const base = url.origin === origin ? local : consent;
      return write.call(this, status, { Location: base + url.pathname + url.search });
    };
    next();
  });
  app.post(start, routes.start);
  app.get(callback, routes.callback);
  app.get('/settings', (_, res) => res.send(
    '<form method="post" action="' + start + '"><button>Connect</button></form>'));
  provider.get('/connect/oauth2', (req, res) => {
    providerReceivedSession = Boolean(req.headers.cookie);
    reply = callback + '?code=synthetic-code&realmId=' + binding.realmId +
      '&state=' + encodeURIComponent(req.query.state);
    res.send('<a href="' + local + reply + '">Allow</a>');
  });
  const headers = { origin, cookie: 'session=fixture' };
  async function rejectRequest(path, method, change = {}) {
    const response = await fetch(local + path, {
      method, headers: { ...headers, ...change }, redirect: 'manual',
    });
    await response.body?.cancel();
    assert.equal(response.status, 303);
    assert.equal(redirects.at(-1).url.href, origin + '/settings?quickbooks=retry');
  }
  await rejectRequest(start, 'POST', { origin: 'https://other.example' });
  await rejectRequest(start, 'POST', { cookie: '' });
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.context().addCookies([{ domain: '127.0.0.1', path: '/quickbooks', name: 'session', value: 'fixture', httpOnly: true,
    sameSite: 'Lax' }]);
  await page.goto(local + '/settings');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByRole('link', { name: 'Allow' }).waitFor();
  assert.equal(providerReceivedSession, false);
  const auth = redirects.at(-1).url;
  assert.equal(auth.origin + auth.pathname, 'https://appcenter.intuit.com/connect/oauth2');
  assert.equal(auth.searchParams.get('redirect_uri'), origin + callback);
  assert.equal(await page.evaluate(() => document.referrer), '');
  const original = manager;
  for (const other of [null, { ...original, sessionId: 'another-manager-session' },
    { ...original, binding: { ...binding, branchId: '4'.repeat(24) } }]) {
    manager = other;
    await rejectRequest(reply, 'GET');
  }
  manager = original;
  await rejectRequest(reply + '&state=duplicate', 'GET');
  assert.equal(calls.length, 0);
  await page.getByRole('link', { name: 'Allow' }).click();
  await page.waitForURL(local + '/settings?quickbooks=connected');
  assert.equal(await page.evaluate(() => document.referrer), '');
  assert.equal(redirects.at(-1).url.href, origin + '/settings?quickbooks=connected');
  for (const response of redirects) {
    assert.equal(response.status, 303);
    assert.equal(response.cache, 'no-store');
    assert.equal(response.referrer, 'no-referrer');
    assert.doesNotMatch(response.url.href, /synthetic-code|synthetic-secret|fixture-access|fixture-refresh/);
  }
  await rejectRequest(reply, 'GET');
  assert.equal(calls.length, 1);
  assert.equal(new URLSearchParams(calls[0].body).get('code'), 'synthetic-code');
});
