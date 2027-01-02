'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const jquery = require('jquery');
test('India monthly and annual drafts reject stale responses and require a deliberate review',()=>{
 const {window}=new JSDOM(fs.readFileSync('frontend/modules/taxSummaryReport.html','utf8'),{runScripts:'outside-only'});
 try{
 const $=window.$=jquery(window);
 const core=fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
 const start=core.indexOf('gstPapers: function');
 const requests=[];
 const app=window.PosnicPro={userACL:{report:{read:true}},local:{get:k=>k==='country_setting'?'IN':'branch'},i18n:{t:(_,v)=>v},post:(options,cb,fail)=>requests.push({body:JSON.parse(options.data),cb,fail})};
 window.eval('PosnicPro.taxsummaryreport={'+core.slice(start,core.indexOf('_last:',start))+'};');
 app.taxsummaryreport.gstPapers();
 $('#gst-prepare').trigger('click');
 assert.match($('#gst-messages').text(),/Month.*Required/);
 assert.equal(window.document.activeElement.id,'gst-period');
 assert.equal(requests.length,0);
 for(const [status,hint] of [[403,/permission/],[409,/Refresh/],[422,/GSTIN.*INR.*Timezone/],[500,/Try again/]]){
  $('#gst-period').val('2026-04');$('#gst-prepare').trigger('click');
  requests.shift().fail({status,responseJSON:{message:'<img src=x>'}});
  assert.match($('#gst-messages').text(),hint);
  assert.equal($('#gst-messages img').length,0);
  assert.equal($('#gst-download').prop('hidden'),true);
 }
 $('#gst-prepare').trigger('click');
 $('#gst-period').val('2026-05').trigger('change');
 requests.shift().fail({status:422});
 assert.equal($('#gst-messages').text(),'');
 const paper={filingReady:false,scope:{registrationId:'Synthetic'},sourceWarning:'<img src=x>',gstr2b:{batch:'original',rows:[{key:'inv',status:'matched'}]},choices:['deferred']};
 const show=()=>{app.taxsummaryreport.gstPapers();$('#gst-period').val('2026-04');$('#gst-prepare').trigger('click');};
 show();$('#gst-period').val('2026-05').trigger('change');requests.shift().cb({data:paper});
 assert.equal($('#gst-tables').text(),'');
 show();requests.shift().cb({data:paper});
 assert.equal($('#gst-tables button').length,0);assert.equal($('#gst-messages img').length,0);
 app.userACL.report.write=true;show();requests.shift().cb({data:paper});
 $('#gst-tables button').trigger('click');assert.equal(requests.length,0);
 $('#gst-tables select').last().val('deferred');$('#gst-tables input').val('Check evidence');$('#gst-tables button').trigger('click');
 assert.deepEqual(requests.shift().body.review,{key:'inv',choice:'deferred',reason:'Check evidence',batch:'original'});
 $('#gst-year').trigger('click');assert.equal(requests.shift().body.yearly,true);
 }finally{window.close();}
});
