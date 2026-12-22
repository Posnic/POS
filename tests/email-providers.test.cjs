const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
test('startup requests email settings only with the messaging management grant', () => {
  const {dom,w,p,$}=setup();
  try {
    const calls=[];
    w.PosnicPro.get=(url,complete)=>{calls.push(url);complete({type:'success',data:{}});};
    p.fetch();
    assert.deepEqual(calls,[]);
    w.PosnicPro.messaging={can:action=>action==='read'};
    p.fetch();
    assert.deepEqual(calls,[]);
    assert.equal($('#email_provider').length,0);
    w.PosnicPro.messaging.can=action=>action==='manage_settings';
    p.fetch();
    assert.deepEqual(calls,['messaging/email']);
    assert.equal($('#email_provider').length,1);
  } finally {
    dom.window.close();
  }
});
function setup(){const dom=new JSDOM(fs.readFileSync('frontend/modules/settings_write.html','utf8'),{runScripts:'outside-only'});const w=dom.window;w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js','utf8'));w.PosnicPro={i18n:{t:(k,t)=>t}};w.eval(fs.readFileSync('frontend/static/script/js/modules/js/email-providers.js','utf8'));return {dom,w,$:w.$,p:w.PosnicPro.emailProviders};}
test('provider presets, ports, APIs and Microsoft setup are distinct',()=>{const {dom,$,p}=setup();p.load({});assert.equal($('#email_provider').val(),'platform');assert.ok($('#email_smtp_fields').css('display')==='none');$('#email_provider').val('brevo').trigger('change');assert.equal($('#email_smtp_host').val(),'smtp-relay.brevo.com');assert.equal($('#email_method option').length,2);$('#email_method').val('api').trigger('change');assert.equal($('#email_smtp_fields').css('display'),'none');assert.notEqual($('#email_api_fields').css('display'),'none');assert.match($('#email_provider_help').text(),/outbound IP/);$('#email_provider').val('outlook').trigger('change');assert.notEqual($('#email_oauth_fields').css('display'),'none');assert.equal($('#email_smtp_password').closest('.form-group').css('display'),'none');$('#email_smtp_port').val('465').trigger('change');assert.equal($('#email_encryption').val(),'tls');dom.window.close();});
test('loading an existing account preserves custom host and secure port',()=>{const {dom,$,p}=setup();p.load({email_smtp_host:'private.example.com',email_smtp_port:'2465',email_smtp_secure:true,email_smtp_username:'user',secrets_configured:{email_smtp_password:true}});assert.equal($('#email_provider').val(),'custom');assert.equal($('#email_smtp_host').val(),'private.example.com');assert.equal($('#email_smtp_port').val(),'2465');assert.equal($('#email_encryption').val(),'tls');assert.equal($('#email_smtp_password').val(),'');assert.match($('#email_smtp_password').attr('placeholder'),/Saved/);p.mount();assert.equal($('#email_provider').length,1);dom.window.close();});
test('all help links are external HTTPS with opener protection and no invented shared host',()=>{const {dom,$,p}=setup();p.mount();for(const key of Object.keys(p.catalog)){$('#email_provider').val(key).trigger('change');$('#email_provider_help a').each(function(){assert.match($(this).attr('href'),/^https:/);assert.match($(this).attr('rel'),/noopener/);});}$('#email_provider').val('hosting').trigger('change');assert.equal($('#email_smtp_host').val(),'');dom.window.close();});
