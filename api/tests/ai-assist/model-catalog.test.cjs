'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { catalog } = require('../../src/services/ai-assist-shop-models');

function discover(body, role = 'owner') {
  return catalog(
    { body, assistAccess: { cloud: true }, user: { usertype: role } },
    { set() { return this; }, json(value) { this.value = value; return value; } }
  );
}

test('OpenRouter discovery lists text models and sends no provider credential', async (t) => {
  let result;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://openrouter.ai/api/v1/models');
    assert.deepEqual(options.headers, {});
    return Response.json({data: [{id:'example/chat',name:'Chat'}, {id:'example/image',architecture:{output_modalities:['image']}}]});
  });
  await catalog({body:{provider:'openrouter',key:'unused'},assistAccess:{cloud:true},user:{role:'owner'}},
    {set(){ return this; },json(value){result=value.data;}});
  assert.deepEqual(result,[{id:'example/chat',label:'Chat'}]);
  await assert.rejects(discover({provider:'openrouter'}, 'cashier'), {statusCode:403});
});

test('private discovery uses the selected provider and follows model pagination', async (t) => {
  t.mock.method(require('../../src/config/demo-mode'),'isDemoMode',()=>false);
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
  await assert.rejects(discover({provider:'openai'}),{statusCode:400});
  await assert.rejects(discover({provider:'compatible',key:'fixture',endpoint:'https://unconfigured.invalid/chat/completions'}),{statusCode:400});
});
