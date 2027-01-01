'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sandboxOAuth } = require('../examples/extensions/quickbooks-sandbox-oauth.cjs');
const binding = { extensionId:'example.quickbooks-sandbox', packageDigest:'a'.repeat(64),
  license:'1'.repeat(24), branchId:'2'.repeat(24), userId:'3'.repeat(24),
  shop:'demo-shop', company:'demo-company', realmId:'123456' };
const redirectUri = 'https://supervisor.example.test/quickbooks/callback';
const session = 'synthetic-owner-session';
const response = n => Response.json({ access_token:'access-' + n, refresh_token:'refresh-' + n,
  token_type:'bearer', expires_in:3600, x_refresh_token_expires_in:8640000 });
function fixture() {
  const f = { calls:[], allowed:true, time:1000000 };
  f.client = sandboxOAuth({
    binding, clientId:'fixture', clientSecret:'test-only', redirectUri,
    assertAccess:async () => f.allowed, now:() => f.time,
    fetcher:async (url, init) => {
      f.calls.push({url, ...init});
      if (f.override) return f.override(url, init);
      return url.endsWith('revoke') ? new Response('') : response(f.calls.length);
    },
  });
  f.callback = async () => {
    const url = new URL(await f.client.begin(session));
    assert.equal(url.origin + url.pathname, 'https://appcenter.intuit.com/connect/oauth2');
    assert.equal(url.searchParams.get('scope'), 'com.intuit.quickbooks.accounting');
    assert.equal(url.searchParams.get('redirect_uri'), redirectUri);
    assert.equal(url.href.includes('test-only'), false);
    return redirectUri + '?code=sample&realmId=123456&state=' + url.searchParams.get('state');
  };
  f.connect = async () => f.client.complete(session, await f.callback());
  f.ensure = () => f.client.assertAccess(binding, 'sandbox.export');
  return f;
}

test('Intuit callbacks are bound to the original session, state, company and exact redirect', async () => {
  const f = fixture();
  const url = await f.callback();
  await assert.rejects(f.client.complete('another-owner-session', url));
  for (const other of [url + '0', url + '&state=duplicate', url + '#fragment',
    url.replace('supervisor.', 'other.'), url.replace('https:', 'http:')])
    await assert.rejects(f.client.complete(session, other));
  f.time += 300000;
  await assert.rejects(f.client.complete(session, url));
  for (const mutate of [s => s + '&error=denied', s => s + '&code=two',
    s => s.replace('123456', '999999'), s => s + '&realmId=123456']) {
    const next = await f.callback();
    await assert.rejects(f.client.complete(session, mutate(next)));
    await assert.rejects(f.client.complete(session, next));
  }
  assert.equal(f.calls.length, 0);
  const fresh = await f.callback();
  const attempts = await Promise.allSettled([1,2].map(() => f.client.complete(session, fresh)));
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer');
  assert.equal(f.calls[0].redirect, 'error');
  assert.equal(f.calls[0].headers.Authorization, 'Basic ' + Buffer.from('fixture:test-only').toString('base64'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(f.calls[0].body)),
    { grant_type:'authorization_code', code:'sample', redirect_uri:redirectUri });
  await assert.rejects(f.client.assertAccess({...binding, branchId:'9'.repeat(24)}, 'sandbox.export'));
  f.allowed = false;
  await assert.rejects(f.ensure());
});

test('parallel requests share token rotation and disconnect revokes only the latest grant', async () => {
  const f = fixture();
  await f.connect();
  f.time += 3550000;
  await Promise.all(Array.from({length:12}, f.ensure));
  assert.equal(f.calls.length, 2);
  assert.equal(new URLSearchParams(f.calls[1].body).get('refresh_token'), 'refresh-1');
  assert.deepEqual(f.client.authorization(), {...binding, environment:'sandbox',
    accessToken:'access-2', expiresAt:f.time + 3600000 });
  await Promise.all([f.client.disconnect(), f.client.disconnect()]);
  assert.throws(f.client.authorization);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].url, 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke');
  assert.deepEqual(JSON.parse(f.calls[2].body), {token:'refresh-2'});
});

test('disconnect during rotation cannot restore access and failed revocation can be retried', async () => {
  const f = fixture();
  await f.connect();
  f.time += 3600000;
  let release;
  f.override = () => new Promise(resolve => { release = resolve; });
  const rotation = assert.rejects(f.ensure());
  await new Promise(resolve => setImmediate(resolve));
  const stop = f.client.disconnect();
  assert.throws(f.client.authorization);
  f.override = () => new Response('sensitive', {status:503});
  release(response(2));
  await rotation;
  await assert.rejects(stop, /^Error: Reconnect the approved sandbox company$/);
  await assert.rejects(f.callback());
  f.override = null;
  await f.client.disconnect();
  assert.deepEqual(f.calls.slice(-2).map(c => JSON.parse(c.body).token), ['refresh-2','refresh-2']);
  assert.throws(f.client.authorization);
});

test('a long provider lifetime is capped and no expired refresh token is sent', async () => {
  const f = fixture();
  f.override = () => Response.json({ access_token:'access', refresh_token:'refresh',
    token_type:'Bearer', expires_in:3600, x_refresh_token_expires_in:8726400 });
  await f.connect();
  f.time += 8640000000;
  await assert.rejects(f.ensure());
  assert.throws(f.client.authorization);
  assert.equal(f.calls.length, 1);
});

test('lost approval during authorization leaves no usable grant and allows revocation', async () => {
  const f = fixture();
  f.override = () => { f.allowed = false; return response(1); };
  await assert.rejects(f.connect());
  assert.throws(f.client.authorization);
  f.override = null;
  await f.client.disconnect();
  assert.deepEqual(JSON.parse(f.calls[1].body), {token:'refresh-1'});
});

test('invalid provider replies cannot leak tokens or become a usable grant', async () => {
  for (const reply of [() => Response.redirect('https://example.test/'),
    () => Response.json({error:'sensitive'}, {status:400}), () => new Response('x'.repeat(33000)),
    () => Response.json({access_token:'sensitive'}), () => { throw Error('sensitive'); }]) {
    const f = fixture();
    f.override = reply;
    await assert.rejects(f.connect(), /^Error: Reconnect the approved sandbox company$/);
    assert.throws(f.client.authorization);
    assert.equal(f.calls.length, 1);
  }
});
