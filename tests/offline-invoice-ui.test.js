'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const jquery = require('jquery');

test('offline invoice requires permission and deliberate confirmation of the same saved revision', () => {
 const html=fs.readFileSync('frontend/modules/gstReadiness.html','utf8');
 const core=fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
 const {window}=new JSDOM(html,{runScripts:'outside-only'});
 try {
 const $=window.$=jquery(window), pending=[], downloads=[];
 window.URL.createObjectURL=()=> 'blob:test';
 window.HTMLAnchorElement.prototype.click=function(){downloads.push(this.download);};
 const app=window.PosnicPro={local:{get:()=> 'branch'},userACL:{report:{read:true}},i18n:{t:(_,v)=>v},post:(opts,cb)=>pending.push({body:JSON.parse(opts.data),cb})};
 const at=core.indexOf('offlineInvoice: function');
 window.eval('PosnicPro.gstreadiness={'+core.slice(at,core.indexOf('_esc: function',at))+'};');
 const enter=app.gstreadiness.offlineInvoice;
 enter();assert.equal($('#offline-invoice').prop('hidden'),true);
 app.userACL.sales={read:true};enter();
 const check=()=>{$('#offline-invoice-no').val('IN/1').trigger('input');$('#offline-invoice-check').trigger('click');};
 check();enter();
 const response={data:{revision:'original',status:'blocked',findings:[{message:'<img src=x>'}],fields:{city:'Old'}}};
 pending.shift().cb(response);assert.equal($('#offline-invoice-fields input').length,0);
 check();pending.shift().cb(response);
 assert.equal($('#offline-invoice-result img').length,0);
 $('input[name=city]').val('New');
 $('#offline-invoice-save').trigger('click');
 const attempt=pending.shift();
 assert.equal(attempt.body.prepareOffline,true);
 assert.equal(attempt.body.revision,'original');
 assert.equal(attempt.body.corrections.city,'New');
 assert.equal(attempt.body.confirm,true);
 assert.equal(downloads.length,0);
 attempt.cb({data:{status:'ready',json:'{}',guidance:'Review'}});
 assert.deepEqual(downloads,['invoice-IN_1.json']);
 }finally{window.close();}
});
