'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const jquery = require('jquery');

test('Tax Summary searches every row, escapes names and ignores stale responses', () => {
  const html = fs.readFileSync('frontend/modules/taxSummaryReport.html', 'utf8');
  const core = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js', 'utf8');
  const {window} = new JSDOM(html,{runScripts:'outside-only'});
  try {
    const $ = window.$ = jquery(window);
    const requests=[];
    window.PosnicPro = {local:{get:()=> 'branch'},i18n:{t:(_,v)=>v},userACL:{report:{read:true}},get:(url,cb)=>requests.push({url,cb})};
    window.eval(core.slice(core.indexOf('PosnicPro.taxsummaryreport = {'),core.indexOf('/* Roster week view')));
    const report=window.PosnicPro.taxsummaryreport;
    report.compliance('2026-01-01','2026-01-31');
    report.compliance('2026-02-01','2026-02-28');
    assert.match(requests[1].url,/from=2026-02-01&through=2026-02-28/);
    const rows=Array.from({length:80},(_,i)=>({number:String(i+1),party:i===79?'<img src=x>':'Party'}));
    const result={scope:{registrationId:'Example',currency:'INR',branchIds:['branch']},period:{timezone:'Asia/Kolkata'},review:'draft',observedTotals:{},coverage:[],registers:{sales:rows},exceptions:[],movements:[],excluded:[],breakdown:[],hsn:[],reconciliation:[]};
    requests[1].cb({data:result});
    requests[0].cb({data:null});
    assert.match($('#tax-pack-status').text(),/Example/);
    const sales=$('#tax-pack-tables details').filter((_,el)=>$(el).find('summary').text().startsWith('sales'));
    assert.equal(sales.find('tbody tr').length,50);
    sales.find('input').val('img').trigger('input');
    assert.equal(sales.find('tbody tr').length,1);
    assert.match(sales.text(),/<img src=x>/);
    assert.equal(sales.find('img').length,0);
    sales.find('input').val('').trigger('input');
    assert.equal(sales.find('tbody tr').length,50);
    assert.equal($('#tax-pack-review').prop('hidden'),true);
  } finally { window.close(); }
});
