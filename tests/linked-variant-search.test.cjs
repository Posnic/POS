const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('searching for linked variants requires item read and write and opens without submitting', () => {
  const root = path.resolve(__dirname, '../frontend');
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'layouts/header.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://example.test/dashboard.html'
  });
  const w = dom.window, d = w.document;
  try {
    w.HTMLDialogElement.prototype.showModal = function(){ this.setAttribute('open',''); };
    w.HTMLDialogElement.prototype.close = function(){ this.removeAttribute('open'); };
    w.hasher = {setHash:hash=>{ w.location.hash='#/'+hash; }};
    const item = {read:true,write:true};
    let opened=0;
    w.PosnicPro = {authority:require('./helpers/ui-authority'),local:{get:()=>null},userACL:{item},
      i18n:{t:(_,fallback)=>fallback},linkedVariants:{open:()=>opened++},get:()=>{},post:()=>{}};
    w.eval(fs.readFileSync(path.join(root,'static/script/js/core/command-palette.js'),'utf8'));
    const search = ()=>{
      d.getElementById('posnic-header-search').click();
      const input=d.getElementById('cmdk-input');
      input.value='linked variants';
      input.dispatchEvent(new w.Event('input'));
      return [...d.querySelectorAll('#cmdk-list [role=option]')];
    };
    const rows=search();
    assert.equal(rows.length,1);
    assert.equal(opened,0);
    rows[0].click();
    assert.equal(opened,1);
    assert.equal(w.location.hash,'#/items');
    for(const key of ['read','write']){
      item[key]=false;
      assert.equal(search().length,0);
      w.PosnicPro.palette.close();
      item[key]=true;
    }
  } finally { w.close(); }
});
