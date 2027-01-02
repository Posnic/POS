const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
function setup() {
 const dom=new JSDOM('<input type="checkbox" id="messaging_wa_enabled"><input id="messaging_wa_mode" value="web"><input id="messaging_wa_device"><button id="whatsapp_connect_btn"></button><div id="messaging_wa_readiness"></div>',{runScripts:'outside-only'});
 const w=dom.window, puts=[],posts=[]; w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js','utf8'));
 w.setInterval=()=>1;w.clearInterval=()=>{};
 w.PosnicPro={i18n:{t:(_k,v)=>v},local:{get:()=> 'branch'},alert(){},put:(p,ok,fail)=>puts.push({p,ok,fail}),post:(p)=>posts.push(p),get(){}};
 for(const file of ['messaging','whatsapp'])w.eval(fs.readFileSync('frontend/static/script/js/modules/js/'+file+'.js','utf8'));
 w.PosnicPro.messaging.settingsLoaded=true;w.PosnicPro.messaging.can=()=>true;
 return {dom,w,puts,posts,wa:w.PosnicPro.whatsapp,$:w.$};
}
test('Connect enables and persists scan sending before initializing, without saving other settings',()=>{
 const {dom,w,puts,posts,wa,$}=setup();try {
 wa.connect();wa.connect();assert.equal(puts.length,1);assert.equal(posts.length,0);
 assert.deepEqual(JSON.parse(puts[0].p.data),{whatsapp_enabled:true,whatsapp_mode:'web',whatsapp_device_id:'posnic'});
 assert.equal(puts[0].p.url,'messaging/settings');assert.equal($('#messaging_wa_enabled').prop('checked'),false);
 puts[0].ok({type:'success',data:{whatsapp_enabled:true}});
 assert.equal($('#messaging_wa_enabled').prop('checked'),true);assert.equal(posts.length,1);assert.equal(posts[0].url,'whatsapp/initialize');
 assert.doesNotMatch($('#messaging_wa_readiness').text(),/Sending is off/);
 // A later status refresh must never re-enable a switch the user turned off.
 $('#messaging_wa_enabled').prop('checked',false);wa.checkStatus(true);assert.equal(puts.length,1);
 }finally{dom.window.close();}
});
test('failed settings save does not start QR and allows a retry',()=>{
 const {dom,puts,posts,wa,$}=setup();try {
 wa.connect();puts[0].fail();assert.equal(posts.length,0);assert.equal($('#messaging_wa_enabled').prop('checked'),false);assert.equal(wa.connectPending,false);
 wa.connect();puts[1].ok({type:'error',message:'Forbidden'});assert.equal(posts.length,0);assert.equal(wa.connectPending,false);
 }finally{dom.window.close();}
});
test('loading or denied settings cannot enable WhatsApp',()=>{
 const {dom,w,puts,posts,wa}=setup();try {
 w.PosnicPro.messaging.settingsLoaded=false;wa.connect();assert.equal(puts.length,0);
 w.PosnicPro.messaging.settingsLoaded=true;w.PosnicPro.messaging.can=()=>false;wa.connect();assert.equal(puts.length,0);assert.equal(posts.length,0);
 }finally{dom.window.close();}
});

test('automatic receipt is independent from manual sharing, loads persisted state and reverts on failure',()=>{
 const {dom,w,wa,$}=setup();try {
  $('body').append('<input type="checkbox" id="whatsapp_receipt"><input type="checkbox" id="whatsapp_auto_receipt" disabled>');
  w.PosnicPro.get=(_,ok)=>ok({type:'success',data:{whatsapp_receipt:false,whatsapp_auto_receipt:true}});
  wa.loadWhatsAppReceipt();
  const auto=$('#whatsapp_auto_receipt');
  assert.equal(auto.prop('checked'),true);
  assert.equal(auto.prop('disabled'),false);
  auto.prop('checked',false);
  w.PosnicPro.post=(p,ok,fail)=>{
    assert.deepEqual({...p.data},{whatsapp_auto_receipt:0});
    assert.equal(auto.prop('disabled'),true);
    fail();
  };
  wa.toggleWhatsAppReceipt('whatsapp_auto_receipt');
  assert.equal(auto.prop('checked'),true);
  assert.equal(auto.prop('disabled'),false);
  assert.equal($('#whatsapp_receipt').prop('checked'),false);
 }finally{dom.window.close();}
});
