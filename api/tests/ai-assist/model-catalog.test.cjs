'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
// Discovery tests use stubbed access checks and must never start a database connection.
const Base = require('../../src/models/base.model');
test.mock.method(Base.prototype, 'initializeDB', async () => {});
test.after(() => test.mock.restoreAll());
const { catalog } = require('../../src/services/ai-assist-shop-models');

function request(body, role = 'owner') {
  return {
    body, assistAccess: { cloud: true },
    tenantContext: { licenseId: 'shop', branchId: 'outlet' },
    user: { _id: 'operator', usertype: role },
  };
}

// Keep the catalog's post-fetch checks active while isolating the external services.
function authorize(t) {
  const beta = require('../../src/services/ai-assist-beta');
  t.mock.method(beta, 'access', async () => ({ cloud: true }));
  t.mock.method(beta, 'enabled', async (branch, license) => {
    assert.deepEqual([branch, license], ['outlet', 'shop']);
    return true;
  });
  t.mock.method(require('../../src/middleware/auth'), 'revalidateOperator', async req => req.user);
  return t.mock.method(require('../../src/services/ai-assist-access'), 'requireMode', async (req, mode) => {
    assert.equal(req.user._id, 'operator');
    assert.equal(mode, 'settings');
  });
}

function discover(body, role = 'owner') {
  return catalog(
    request(body, role),
    { set() { return this; }, json(value) { this.value = value; return value; } }
  );
}

test('OpenRouter discovery lists text models and sends no provider credential', async (t) => {
  const check = authorize(t);
  let result;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://openrouter.ai/api/v1/models');
    assert.deepEqual(options.headers, {});
    return Response.json({data: [{id:'example/chat',name:'Chat'}, {id:'example/image',architecture:{output_modalities:['image']}}]});
  });
  await catalog(request({provider:'openrouter',key:'unused'}),
    {set(){ return this; },json(value){result=value.data;}});
  assert.equal(check.mock.callCount(), 1);
  assert.deepEqual(result,[{id:'example/chat',label:'Chat'}]);
  await assert.rejects(discover({provider:'openrouter'}, 'cashier'), {statusCode:403});
});

test('private discovery uses the selected provider and follows model pagination', async (t) => {
  t.mock.method(require('../../src/config/demo-mode'),'isDemoMode',()=>false);
  const check = authorize(t);
  let pages=0;
  t.mock.method(global,'fetch',async (url,options)=>{
    assert.equal(url.origin,'https://api.anthropic.com');
    assert.equal(options.headers['x-api-key'],'fixture');
    assert.equal(options.redirect,'error');
    assert.equal(url.searchParams.get('after_id'),pages ? 'first' : null);
    pages++;
    return Response.json({data:[{id:'model-'+pages}],has_more:pages===1,last_id:'first'});
  });
  await discover({provider:'anthropic',key:'fixture'});
  assert.equal(pages,2);
  assert.equal(check.mock.callCount(), 2);
  await assert.rejects(discover({provider:'openai'}),{statusCode:400});
  await assert.rejects(discover({provider:'compatible',key:'fixture',endpoint:'https://unconfigured.invalid/chat/completions'}),{statusCode:400});
});

test('catalog stops pagination and withholds results when settings access is revoked', async t => {
  const check = authorize(t);
  t.mock.method(require('../../src/config/demo-mode'), 'isDemoMode', () => false);
  const provider = t.mock.method(global, 'fetch', async () => {
    const page = provider.mock.callCount() + 1;
    if (page === 2) {
      check.mock.mockImplementation(async () => {
        throw Object.assign(new Error('Settings access revoked'), { statusCode: 403 });
      });
    }
    return Response.json({ data: [{ id: 'example-' + page }], has_more: true, last_id: 'p' + page });
  });
  const send = t.mock.fn();
  await assert.rejects(catalog(request({ provider: 'anthropic', key: 'fixture' }),
    { set() { return this; }, json: send }), { statusCode: 403 });
  assert.equal(provider.mock.callCount(), 2);
  assert.equal(send.mock.callCount(), 0);
});
