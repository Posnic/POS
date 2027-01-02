'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname,'../frontend',file),'utf8');

test('expiry report keeps the requested window across pagination and excludes stale responses', () => {
  const dom = new JSDOM(read('modules/expiryReport.html'),{runScripts:'outside-only'});
  try {
    const w = dom.window;
    const $ = w.$ = require('jquery')(w);
    const requests = [];
    const pos = w.PosnicPro = {
      HideSideBarModal(){},listFilter:{reportPopup(){}},local:{get:()=>1},
      i18n:{t:(key,label)=>label},get:(params,done)=>requests.push({...params,done})
    };
    w.eval(read('static/script/js/modules/js/item-settings-report.js'));
    const open = (from,through) => pos.expiryreport.showDataTablePage('expiryreport',{from,through});
    open('2026-12-01','2026-12-31');
    assert.equal(requests[0].url,'items/expiryReport');
    assert.equal(requests[0].data.period,'dates');
    assert.match($('#expiry_applied').text(),/2026-12-01.*2026-12-31/);
    pos.expiryreport.load(2);
    assert.equal(requests[1].data.page,2);
    assert.equal(requests[1].data.from,'2026-12-01');
    assert.equal(requests[1].data.through,'2026-12-31');
    open('2026-02-30','2026-12-31');
    assert.equal(requests.length,2);
    requests[1].done({type:'success',data:{page:2,total:1,rows:[{name:'stale'}]}});
    assert.equal($('#expiry_report_rows').text(),'');
    open('2026-12-31','2026-12-01');
    assert.equal(requests.length,2);
    $('#expiry_report_from').val('2026-11-30').trigger('change');
    assert.equal(requests[2].data.from,'2026-11-30');
    open('','2026-12-31');
    assert.equal(requests[3].data.from,'');
    $('#expiry_applied button').first().trigger('click');
    assert.equal(requests[4].data.period,'all');
    assert.equal(requests[4].data.through,undefined);
  } finally { dom.window.close(); }
});
