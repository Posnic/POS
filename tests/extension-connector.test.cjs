'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { connectorOperations, requestConnector, MAX_RESPONSE } = require('../api/src/services/extension-connector');
const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
const descriptor = { id: 'example.delivery', packageDigest: 'a'.repeat(64), connectorOperations: connectorOperations({ 'orders.list': ['read'], 'orders.save': ['write'] }) };
const actor = { userId: '3'.repeat(24), permissions: ['read'] };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'connector-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const secret = crypto.randomBytes(32), secretFile = path.join(root, 'secret');
  await fs.writeFile(secretFile, secret);
  const grant = { enabled: true, extensionId: descriptor.id, packageDigest: descriptor.packageDigest, ...scope, endpoint: 'http://127.0.0.1:45678/v1/requests', secretFile };
  let calls = 0;
  const args = { descriptor, actor, scope, input: { operation: 'orders.list', payload: { search: 'tea' } }, load: async () => [grant], fetcher: async (url, options) => {
    calls++;
    assert.equal(url, grant.endpoint);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['x-posnic-signature'], crypto.createHmac('sha256', secret).update(options.body).digest('hex'));
    const body = JSON.parse(options.body);
    assert.deepEqual(body.scope, scope);
    assert.deepEqual(body.actor, actor);
    assert.equal(body.extensionId, descriptor.id);
    assert.equal(body.packageDigest, descriptor.packageDigest);
    assert.equal(Object.hasOwn(body, 'db'), false);
    return Response.json({ requestId: body.requestId, result: { orders: [] } });
  } };
  return { args, grant, calls: () => calls };
}

test('signed operation permissions reject malformed declarations', () => {
  for (const value of [null, [], {}, { a: ['read'] }, { 'orders.list': [] }, { 'orders.list': ['root'] }])
    assert.throws(() => connectorOperations(value), /contract_invalid/);
  assert.deepEqual([...connectorOperations({ 'orders.save': ['write'] })['orders.save']], ['read', 'write']);
});

test('connector receives only signed scope and a bounded operation, without host credentials', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await requestConnector(f.args), { orders: [] });
  assert.equal(f.calls(), 1);
});

test('unknown operations and insufficient staff permissions make no connector call', async (t) => {
  const f = await fixture(t);
  for (const input of [{ operation: 'orders.save' }, { operation: 'constructor' }, { operation: 'orders.list', url: 'http://evil.test' }])
    await assert.rejects(requestConnector({ ...f.args, input }), /forbidden|permission_denied/);
  assert.equal(f.calls(), 0);
});

test('tenant, branch, package changes and disabled or duplicate grants fail closed', async (t) => {
  const f = await fixture(t);
  for (const change of [{ license: '4'.repeat(24) }, { branchId: '4'.repeat(24) }, { packageDigest: 'b'.repeat(64) }, { extensionId: 'other.extension' }, { enabled: false }])
    await assert.rejects(requestConnector({ ...f.args, load: async () => [{ ...f.grant, ...change }] }), /not_provisioned/);
  await assert.rejects(requestConnector({ ...f.args, load: async () => [f.grant, f.grant] }), /not_provisioned/);
  assert.equal(f.calls(), 0);
});

test('transport cannot reach arbitrary hosts, redirects, credentials or paths', async (t) => {
  const f = await fixture(t);
  for (const endpoint of ['https://example.test/v1/requests', 'http://127.0.0.1:80/admin', 'http://user:pass@127.0.0.1:80/v1/requests', 'http://127.0.0.1:80/v1/requests?url=x', 'file:///etc/passwd'])
    await assert.rejects(requestConnector({ ...f.args, load: async () => [{ ...f.grant, endpoint }] }), /configuration_invalid/);
  assert.equal(f.calls(), 0);
});

test('oversized, mismatched and failed responses never reach the UI; failures are not retried', async (t) => {
  const f = await fixture(t);
  for (const fetcher of [
    async () => new Response('x', { status: 503 }),
    async () => Response.json({ requestId: 'wrong', result: {} }),
    async () => new Response('x'.repeat(MAX_RESPONSE + 1), { headers: { 'content-type': 'application/json' } }),
  ]) await assert.rejects(requestConnector({ ...f.args, fetcher }), /connector_/);
  let calls = 0;
  await assert.rejects(requestConnector({ ...f.args, fetcher: async () => { calls++; throw Error('secret transport detail'); } }), /extension_connector_unavailable/);
  assert.equal(calls, 1);
});

test('synthetic dispatch accepted before timeout requires readback without another booking', async t => {
  const f = await fixture(t);
  const connector = { ...descriptor, connectorOperations: connectorOperations({
    'delivery.book': ['write'], 'delivery.status': ['read'],
  }) };
  const scopeActor = { ...actor, permissions: ['read', 'write'] };
  const payload = { order: 'SYNTHETIC-ORDER-1' };
  const bookings = [];
  const ids = new Set();
  const fetcher = async (url, options) => {
    const request = JSON.parse(options.body);
    assert.equal(url, f.grant.endpoint);
    assert.deepEqual(request.scope, scope);
    assert.deepEqual(request.payload, payload);
    assert.equal(ids.has(request.requestId), false);
    ids.add(request.requestId);
    if (request.operation === 'delivery.book') {
      bookings.push({ order: request.payload.order, status: 'accepted' });
      return new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(Error('Synthetic receipt lost')), { once: true });
      });
    }
    assert.equal(request.operation, 'delivery.status');
    return Response.json({ requestId: request.requestId, result: bookings.find(b => b.order === payload.order) });
  };
  const send = operation => requestConnector({ ...f.args, descriptor: connector, actor: scopeActor,
    input: { operation, payload }, fetcher });
  await assert.rejects(send('delivery.book'), {
    code: 'extension_connector_unavailable', outcomeUnknown: true,
  });
  assert.deepEqual(await send('delivery.status'), { order: payload.order, status: 'accepted' });
  assert.equal(bookings.length, 1);
  assert.equal(ids.size, 2);
});

test('invalid delivery acknowledgements are uncertain while reads retain normal errors', async t => {
  const f = await fixture(t);
  for (const fetcher of [
    async () => new Response('error', { status: 503 }),
    async () => Response.json({ requestId: 'not-the-request', result: { success: true } }),
    async () => { throw Object.assign(Error('private diagnostic'), { code: 'extension_connector_fake' }); },
  ]) {
    for (const write of [true, false]) {
      await assert.rejects(requestConnector({ ...f.args, fetcher, actor: { ...actor, permissions: ['read', 'write'] },
        input: { operation: write ? 'orders.save' : 'orders.list' } }), error => {
        assert.equal(error.outcomeUnknown === true, write);
        assert.doesNotMatch(error.message, /private diagnostic/);
        return true;
      });
    }
  }
});

for (const lost of [false, true]) test('uncertain delivery status reaches the isolated frame, lost response=' + lost, {
  skip: !process.env.PLAYWRIGHT_MODULE,
}, async t => {
  const page = await require('./helpers/extension-renderer.cjs').renderer(t, { width: 900, height: 740 });
  page.setDefaultTimeout(5000);
  await page.goto(require('node:url').pathToFileURL(path.resolve('frontend/modules/extensions.html')).href);
  await page.evaluate(lost => {
    window.$ = () => ({ hide() {}, show() {} });
    window.calls = 0;
    window.PosnicPro = {
      HideSideBarModal() {}, local: { get: () => 'example' },
      request(params, done, fail) {
        if (params.url === 'extensions/v1') return done({ extensions: [] });
        if (params.url.endsWith('/view')) return done({
          displayName: 'Synthetic dispatch',
          view: { html: '<output></output>', css: '', script: `
            addEventListener('message', event => {
              const port = event.ports[0];
              port.onmessage = result => document.querySelector('output').textContent =
                JSON.stringify(result.data.error);
              port.postMessage({id:'one', method:'connector', input:{operation:'delivery.book'}});
            }, { once:true });` },
        });
        if (params.url.endsWith('/connector')) {
          window.calls++;
          if (lost) return fail({ status: 0 });
          fail({ responseJSON: { error: { code: 'extension_connector_unavailable',
            message: 'Check the booking first.', outcomeUnknown: true, detail: 'internal-only' } } });
        }
      },
    };
  }, lost);
  await page.addScriptTag({ path: path.resolve('frontend/static/script/js/core/extension-frame.js') });
  await page.addScriptTag({ path: path.resolve('frontend/static/script/js/modules/js/extensions.js') });
  await page.evaluate(() => PosnicPro.extensions.showDetails('example.delivery'));
  assert.equal(await page.locator('iframe').count(), 1, await page.locator('#extensions_status').textContent());
  const output = page.frameLocator('iframe').locator('output').filter({ hasText: 'outcomeUnknown' });
  assert.deepEqual(JSON.parse(await output.textContent()), lost ? {
    code: 'EXTENSION_CONNECTION_FAILED', outcomeUnknown: true,
    message: 'The connector response was lost. Check the original action before trying again.',
  } : {
    code: 'extension_connector_unavailable', message: 'Check the booking first.', outcomeUnknown: true,
  });
  assert.equal(await page.evaluate(() => window.calls), 1);
});

test('database transport binds branch and digest, never reads a file or falls back',async t=>{
 const key=crypto.randomBytes(32),secret=crypto.randomBytes(32);
 const old=process.env.POSNIC_EXTENSION_GRANT_KEK;
 t.after(()=>{if(old===undefined)delete process.env.POSNIC_EXTENSION_GRANT_KEK;else process.env.POSNIC_EXTENSION_GRANT_KEK=old;});
 process.env.POSNIC_EXTENSION_GRANT_KEK=key.toString('base64');
 let record;
 const db={collection:()=>({replaceOne:async(q,v)=>{record={...q,...v};},findOne:async q=>record?._id===q._id&&record.enabled?record:null})};
 const store=require('../api/src/services/extension-grants').grants(db,key);
 const binding={...scope,extensionId:descriptor.id,packageDigest:descriptor.packageDigest};
 await store.save(binding,secret);
 assert.ok(!JSON.stringify(record).includes(secret.toString('base64')));
 const args={descriptor,actor,scope,db,input:{operation:'orders.list'},load:()=>assert.fail(),fetcher:async(url,opts)=>{
 assert.match(url,/^http:\/\/127\.0\.0\.1:48610\/installed\/[a-f0-9]{64}\/v1\/requests$/);
 assert.equal(opts.headers['x-posnic-signature'],crypto.createHmac('sha256',secret).update(opts.body).digest('hex'));
 return Response.json({requestId:JSON.parse(opts.body).requestId,result:true});}};
 assert.equal(await requestConnector(args),true);
 await assert.rejects(requestConnector({...args,scope:{...scope,branchId:'9'.repeat(24)}}),/not_provisioned/);
 await assert.rejects(requestConnector({...args,descriptor:{...descriptor,packageDigest:'b'.repeat(64)}}),/not_provisioned/);
 record.enabled=false;await assert.rejects(requestConnector(args),/not_provisioned/);
 record.enabled=true;record.tag='';await assert.rejects(requestConnector(args),/not_provisioned/);
});
