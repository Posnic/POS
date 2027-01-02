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

function taxSession(t) {
    const html = fs.readFileSync('frontend/modules/taxSummaryReport.html', 'utf8');
    const core = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js', 'utf8');
    const {window} = new JSDOM(html,{runScripts:'outside-only'});
    t.after(() => window.close());
    const $ = window.$ = jquery(window);
    const gets = [], posts = [], rights = {read:true, write:true};
    const state = {branch:'one'};
    window.PosnicPro = {
        local:{get:()=>state.branch}, i18n:{t:(_,fallback)=>fallback}, userACL:{report:rights},
        get:(url,cb)=>gets.push({url,cb}), post:(body,cb)=>posts.push({body,cb})
    };
    window.eval(core.slice(core.indexOf('PosnicPro.taxsummaryreport = {'),core.indexOf('/* Roster week view')));
    const run = () => window.PosnicPro.taxsummaryreport.compliance('2026-01-01','2026-01-31');
    const render = () => gets.at(-1).cb({data:{
        scope:{registrationId:'Synthetic',currency:'INR',branchIds:['one']},period:{timezone:'Asia/Kolkata'},
        fingerprint:'test',review:'draft',observedTotals:{},coverage:[],registers:{sales:[{number:'QA-123'}]},
        exceptions:[],movements:[],excluded:[],breakdown:[],hsn:[],reconciliation:[]
    }});
    return {$,rights,state,gets,posts,run,render};
}

test('Tax Summary drops a late result after loss of report access and allows a fresh read', t => {
    const {$,rights,gets,run,render}=taxSession(t);
    run();
    rights.read=false;
    render();
    assert.equal($('#tax-pack').prop('hidden'),true);
    assert.equal($('#tax-pack-tables').text(),'');
    assert.match($('#tax-pack-status').text(),/permission/);
    run();
    assert.equal(gets.length,1);
    rights.read=true;
    run();
    render();
    assert.match($('#tax-pack-tables').text(),/QA-123/);
});

test('Tax Summary requires current write access for review but only read for export', t => {
    const {$,rights,posts,run,render}=taxSession(t);
    run();
    render();
    rights.write=false;
    $('#tax-pack-review').trigger('click');
    assert.equal(posts.length,0);
    assert.equal($('#tax-pack-review').prop('hidden'),true);
    $('[data-tax-pack="xlsx"]').trigger('click');
    assert.equal(posts.length,1);
    assert.equal(JSON.parse(posts[0].body.data).format,'xlsx');
    rights.read=false;
    $('[data-tax-pack="pdf"]').trigger('click');
    assert.equal(posts.length,1);
    assert.equal($('#tax-pack-tables').text(),'');
});

test('Tax Summary stops an in-flight file and invalidates the old report after read revocation', t => {
    const {$,rights,gets,posts,run,render}=taxSession(t);
    run();
    render();
    $('[data-tax-pack="pdf"]').trigger('click');
    posts[0].cb({data:{id:'job'}});
    gets[1].cb({data:{state:'ready',fingerprint:'test',parts:2}});
    rights.read=false;
    gets[2].cb({data:{part:0,data:'YQ=='}});
    assert.equal(gets.length,3);
    assert.equal($('#tax-pack').prop('hidden'),true);
    rights.read=true;
    $('[data-tax-pack="pdf"]').trigger('click');
    assert.equal(posts.length,1);
});

test('A changed branch cannot review or export the previous tax report', t => {
    const {$,state,posts,run,render}=taxSession(t);
    run();
    render();
    state.branch='two';
    $('#tax-pack-review').trigger('click');
    $('[data-tax-pack="pdf"]').trigger('click');
    assert.equal(posts.length,0);
});
