const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
function setup(){const dom=new JSDOM(fs.readFileSync('frontend/modules/settings_write.html','utf8'),{runScripts:'outside-only'});const w=dom.window;w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js','utf8'));w.PosnicPro={i18n:{t:(k,t)=>t}};w.eval(fs.readFileSync('frontend/static/script/js/modules/js/email-providers.js','utf8'));return {dom,w,$:w.$,p:w.PosnicPro.emailProviders};}
test('provider presets, ports, APIs and Microsoft setup are distinct',()=>{const {dom,$,p}=setup();p.load({});assert.equal($('#email_provider').val(),'platform');assert.ok($('#email_smtp_fields').css('display')==='none');$('#email_provider').val('brevo').trigger('change');assert.equal($('#email_smtp_host').val(),'smtp-relay.brevo.com');assert.equal($('#email_method option').length,2);$('#email_method').val('api').trigger('change');assert.equal($('#email_smtp_fields').css('display'),'none');assert.notEqual($('#email_api_fields').css('display'),'none');assert.match($('#email_provider_help').text(),/outbound IP/);$('#email_provider').val('outlook').trigger('change');assert.notEqual($('#email_oauth_fields').css('display'),'none');assert.equal($('#email_smtp_password').closest('.form-group').css('display'),'none');$('#email_smtp_port').val('465').trigger('change');assert.equal($('#email_encryption').val(),'tls');dom.window.close();});
test('loading an existing account preserves custom host and secure port',()=>{const {dom,$,p}=setup();p.load({email_smtp_host:'private.example.com',email_smtp_port:'2465',email_smtp_secure:true,email_smtp_username:'user',secrets_configured:{email_smtp_password:true}});assert.equal($('#email_provider').val(),'custom');assert.equal($('#email_smtp_host').val(),'private.example.com');assert.equal($('#email_smtp_port').val(),'2465');assert.equal($('#email_encryption').val(),'tls');assert.equal($('#email_smtp_password').val(),'');assert.match($('#email_smtp_password').attr('placeholder'),/Saved/);p.mount();assert.equal($('#email_provider').length,1);dom.window.close();});
test('all help links are external HTTPS with opener protection and no invented shared host',()=>{const {dom,$,p}=setup();p.mount();for(const key of Object.keys(p.catalog)){$('#email_provider').val(key).trigger('change');$('#email_provider_help a').each(function(){assert.match($(this).attr('href'),/^https:/);assert.match($(this).attr('rel'),/noopener/);});}$('#email_provider').val('hosting').trigger('change');assert.equal($('#email_smtp_host').val(),'');dom.window.close();});

test('Core refresh requests provider settings only with Messaging management access',()=>{
  const {dom,w,$,p}=setup();
  try {
    const requests=[];
    w.PosnicPro.get=url=>requests.push(url);
    p.fetch();
    w.PosnicPro.messaging={can:()=>false};
    p.fetch();
    assert.deepEqual(requests,[]);
    assert.equal($('#email_provider').length,0);
    w.PosnicPro.messaging.can=action=>action==='manage_settings';
    p.fetch();
    assert.deepEqual(requests,['messaging/email']);
    assert.equal($('#email_provider').length,1);
  } finally { dom.window.close(); }
});

test('Mailkube is an email API only, with its setup steps and the source-IP note', () => {
  const {dom,$,p}=setup();
  try {
    p.load({});
    $('#email_provider').val('mailkube').trigger('change');
    assert.equal($('#email_method option').map((i,o)=>o.value).get().join(),'api');
    assert.equal($('#email_method_label').css('display'),'none');
    assert.notEqual($('#email_api_fields').css('display'),'none');
    assert.equal($('#email_smtp_fields').css('display'),'none');
    assert.match($('#email_provider_help').text(),/verified domain/);
    assert.match($('#email_provider_help').text(),/source IPs/);
    assert.match($('#email_provider_help').text(),/outbound IP/);
    $('#email_api_key').val('mk_test_not_a_key');
    assert.equal(p.values().email_provider,'mailkube');
    assert.equal(p.values().email_method,'api');
  } finally { dom.window.close(); }
});
test('a saved Mailkube account keeps its key hidden, and switching provider clears the key field',()=>{
  const {dom,$,p}=setup();
  try {
    p.load({email_provider:'mailkube',email_method:'api',secrets_configured:{email_api_key:true}});
    assert.equal($('#email_provider').val(),'mailkube');
    assert.equal($('#email_method').val(),'api');
    assert.equal($('#email_api_key').val(),'');
    assert.match($('#email_api_key').attr('placeholder'),/Saved/);
    $('#email_provider').val('brevo').trigger('change');
    $('#email_api_key').val('typed-for-brevo');
    $('#email_provider').val('mailkube').trigger('change');
    assert.equal($('#email_api_key').val(),'');
    assert.match($('#email_api_key').attr('placeholder'),/Enter credentials/);
  } finally { dom.window.close(); }
});
