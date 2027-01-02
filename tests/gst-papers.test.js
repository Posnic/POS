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

for (const client of ['desktop', 'web']) test(client + ' GSTR-2B downloads recheck purchases and decisions without repeating a review', async () => {
  const { window } = new JSDOM(fs.readFileSync('frontend/modules/taxSummaryReport.html', 'utf8'), {
    runScripts: 'outside-only',
  });
  try {
    const $ = (window.$ = jquery(window));
    const core = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js', 'utf8');
    const start = core.indexOf('gstPapers: function');
    const requests = [];
    const downloads = [];
    let branch = 'north';
    if (client === 'desktop') window.electronAPI = {};
    window.URL.createObjectURL = () => 'blob:synthetic';
    window.URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = function () {
      downloads.push(this.download);
    };
    const app = (window.PosnicPro = {
      userACL: { report: { read: true, write: true } },
      local: { get: (key) => (key === 'country_setting' ? 'IN' : branch) },
      i18n: { t: (_, fallback) => fallback },
      post: (opts, cb, fail) => requests.push({ url: opts.url, body: JSON.parse(opts.data), cb, fail }),
    });
    window.eval('PosnicPro.taxsummaryreport={' + core.slice(start, core.indexOf('_last:', start)) + '};');
    app.taxsummaryreport.gstPapers();
    $('#gst-period').val('2026-04');
    $('<div id="header_branch_switcher">').appendTo('body');
    $('#gst-registration-wide').prop('checked', true);
    Object.defineProperty($('#gst-statement')[0], 'files', {
      value: [{ size: 2, text: async () => '{}' }],
    });
    const paper = {
      filingReady: false,
      scope: { registrationId: 'Synthetic' },
      choices: ['deferred'],
      gstr2b: { batch: 'first', events: [], rows: [{ key: 'A1', status: 'matched' }] },
    };
    const show = async () => {
      $('#gst-prepare').trigger('click');
      await new Promise(setImmediate);
      requests.shift().cb({ data: paper });
    };
    const save = () => $('#gst-download').trigger('click');
    await show();
    $('#gst-tables select').last().val('deferred');
    $('#gst-tables input').val('Check source');
    $('#gst-tables button').trigger('click');
    await new Promise(setImmediate);
    const review = requests.shift();
    assert.equal(review.body.review.choice, 'deferred');
    const reviewed = { ...paper, gstr2b: { ...paper.gstr2b, events: [{ decision: 'deferred' }] } };
    review.cb({ data: reviewed });
    save();
    save();
    assert.deepEqual(downloads, []);
    assert.equal(requests.length, 1);
    const check = requests.shift();
    assert.equal(check.url, review.url);
    assert.match(check.url, /outlets=registration/);
    assert.deepEqual(check.body, { month: '2026-04', statement: '{}', yearly: false });
    check.cb({ data: { ...reviewed, gstr2b: { ...reviewed.gstr2b, batch: 'changed' } } });
    assert.match($('#gst-messages').text(), /Refresh/);
    assert.equal($('#gst-download').prop('hidden'), true);
    await show();
    save();
    requests.shift().cb({ data: reviewed });
    assert.equal($('#gst-download').prop('hidden'), true);
    await show();
    save();
    requests.shift().cb({ data: { filingReady: false } });
    assert.equal($('#gst-download').prop('hidden'), true);
    await show();
    save();
    requests.shift().fail({ status: 403 });
    assert.match($('#gst-messages').text(), /permission/);
    await show();
    save();
    branch = 'south';
    requests.shift().cb({ data: paper });
    branch = 'north';
    await show();
    save();
    $('#gst-period').trigger('change');
    requests.shift().cb({ data: paper });
    assert.deepEqual(downloads, []);
    await show();
    save();
    requests.shift().cb({ data: paper });
    assert.deepEqual(downloads, ['GST-review-2026-04.json']);
    app.taxsummaryreport.gstPapers();
    $('#gst-year').trigger('click');
    requests.shift().cb({ data: { ...paper, gstr2b: undefined } });
    save();
    assert.equal(requests.length, 0);
    assert.equal(downloads.length, 2);

    // A prepared export must not survive loss of report access.
    app.userACL.report.read = false;
    save();
    assert.equal(downloads.length, 2);
    assert.equal($('#gst-tables').text(), '');
    assert.equal($('#gst-download').prop('hidden'), true);
    $('#gst-prepare').trigger('click');
    await new Promise(setImmediate);
    assert.equal(requests.length, 0);

    const restore = () => {
      app.userACL.report.read = app.userACL.report.write = true;
      app.taxsummaryreport.gstPapers();
    };
    restore();
    await show();
    save();
    app.userACL.report.read = false;
    requests.shift().cb({ data: paper });
    assert.equal(downloads.length, 2);
    assert.equal($('#gst-tables').text(), '');

    restore();
    $('#gst-year').trigger('click');
    app.userACL.report.read = false;
    requests.shift().cb({ data: paper });
    assert.equal($('#gst-download').prop('hidden'), true);
    assert.equal($('#gst-tables').text(), '');

    restore();
    await show();
    $('#gst-tables select').last().val('deferred');
    $('#gst-tables input').val('Check source');
    $('#gst-tables button').trigger('click');
    app.userACL.report.write = false;
    await new Promise(setImmediate);
    assert.equal(requests.length, 0);
    assert.equal($('#gst-tables button').length, 0);
    await show();
    assert.equal($('#gst-tables button').length, 0);
    save();
    requests.shift().cb({ data: paper });
    assert.equal(downloads.length, 3);
  } finally {
    window.close();
  }
});
