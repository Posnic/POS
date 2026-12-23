const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
function setup(branches = [{id:'a',name:'Main'},{id:'b',name:'City'}]) {
  const dom = new JSDOM('<div id="wording-editor"></div>', {runScripts:'outside-only'});
  const state = {revision:1,profiles:[{id:'p',draft:{name:'Shop',locale:'en',rules:[{from:'Item',to:'Product'}],overrides:{'posnic.a':'Special'}},revisions:[]}],assignments:{a:{en:{profileId:'p'}},b:{en:{profileId:'p'}}}};
  const requests=[];
  dom.window.confirm=()=>true;
  dom.window.PosnicPro={ authority: require('./helpers/ui-authority'),local:{get:()=> 'super_admin'},i18n:{t:(_,v)=>v},get:(url,cb)=>{
    requests.push(url);
    cb({type:'success',data:url.endsWith('/labels')?[{id:'posnic.a',english:'A',module:'Core'}]:{state,writable:true,locales:['en','ta'],branches}});
  },put:(req,cb)=>{
    const body=JSON.parse(req.data);requests.push(body);
    let p=state.profiles.find(p=>p.id===body.id);if(!p){p={id:'copy',revisions:[]};state.profiles.push(p);}p.draft=body;state.revision++;cb({type:'success',data:state});
  },post:(req,cb)=>{const body=JSON.parse(req.data);requests.push({url:req.url,...body});state.revision++;if(req.url.endsWith('/remove')){state.profiles.find(p=>p.id===body.id).deletedAt='today';state.assignments={};}cb({type:'success',data:state});}};
  dom.window.eval(fs.readFileSync('frontend/static/script/js/modules/js/wording-editor.js','utf8'));dom.window.PosnicPro.wordingEditor.open();
  const q=s=>dom.window.document.querySelector(s), event=(s,type)=>q(s).dispatchEvent(new dom.window.Event(type,{bubbles:true}));
  return {dom,q,event,requests};
}
test('catalog loads only on Advanced, added wording stays first, and branch selection is independent',()=>{
  const {dom,q,event,requests}=setup();
  assert.deepEqual(requests,['settings/wording?catalog=0']);assert.equal(q('#wording-search'),null);
  assert.equal(dom.window.document.querySelectorAll('[data-branch]:checked').length,2);
  q('[data-branch="b"]').checked=false;event('[data-branch="b"]','change');
  q('#wording-tab-advanced').click();q('#wording-tab-words').click();q('#wording-tab-advanced').click();
  assert.equal(requests.filter(x=>x==='settings/wording/labels').length,1);
  assert.match(q('#wording-added').textContent,/Item → Product/);assert.equal(q('[data-added-word]').value,'Special');
  q('#wording-publish').click();assert.deepEqual(requests.at(-1).branches,['a']);dom.window.close();
});
test('duplicate starts unassigned, rename saves and delete explains persisted assignments',()=>{
  const {dom,q,event,requests}=setup();q('#wording-rename').click();
  q('#wording-name').value='Renamed';q('#wording-profile-save').click();assert.equal(requests.at(-1).name,'Renamed');
  q('#wording-duplicate').click();q('#wording-profile-save').click();assert.equal(dom.window.document.querySelectorAll('[data-branch]:checked').length,0);
  q('#wording-publish').click();assert.equal(requests.at(-2).name,'Renamed copy');assert.deepEqual(requests.at(-1).branches,[]);
  q('#wording-profile').value='p';event('#wording-profile','change');q('#wording-delete').click();assert.match(q('#wording-delete-impact').textContent,/Main, City/);
  q('#wording-delete-no').click();assert.equal(requests.some(x=>x.url?.endsWith('/remove')),false);
  q('#wording-delete').click();q('#wording-delete-yes').click();assert.equal(requests.at(-1).url,'settings/wording/remove');assert.match(q('#wording-notice').textContent,/deleted/);dom.window.close();
});


test('single accessible branch is implicit when saving, while multiple branches show the selector',()=>{
  const single=setup([{id:'a',name:'Main'}]);
  assert.equal(single.q('#wording-branch-picker').hidden,true);
  single.q('#wording-new').click();
  single.q('#wording-name').value='New shop';single.q('#wording-profile-save').click();
  single.q('#wording-publish').click();
  assert.deepEqual(single.requests.at(-1).branches,['a']);
  single.dom.window.close();
  const multiple=setup();assert.equal(multiple.q('#wording-branch-picker').hidden,false);multiple.dom.window.close();
});


test('deleting the last profile returns to create-only state and cancel does not recreate it',()=>{
 const {dom,q,requests}=setup();q('#wording-delete').click();q('#wording-delete-yes').click();
 assert.ok(q('#wording-create'));assert.equal(q('#wording-publish'),null);assert.equal(q('#wording-tab-advanced'),null);assert.equal(q('#wording-profile-title'),null);
 const count=requests.length;q('#wording-create').click();q('#wording-profile-save').click();assert.equal(requests.length,count);assert.match(q('#wording-form-notice').textContent,/name/);
 q('#wording-profile-cancel').click();assert.ok(q('#wording-create'));assert.equal(requests.length,count);dom.window.close();
});

test('renaming preserves pending branch selection',()=>{
 const {dom,q,event}=setup();q('[data-branch="b"]').checked=false;event('[data-branch="b"]','change');
 q('#wording-rename').click();q('#wording-name').value='Renamed';q('#wording-profile-save').click();
 assert.equal(q('[data-branch="b"]').checked,false);assert.match(q('#wording-notice').textContent,/Unsaved/);dom.window.close();
});

test('renaming and duplicating an empty profile omit the blank editor row',()=>{
 const {dom,q,event,requests}=setup();q('[data-remove-rule]').click();
 q('#wording-rename').click();q('#wording-name').value='Empty';q('#wording-profile-save').click();
 assert.deepEqual(requests.at(-1).rules,[]);
 q('#wording-duplicate').click();q('#wording-profile-save').click();assert.deepEqual(requests.at(-1).rules,[]);dom.window.close();
});

test('profile dialogs preserve unsaved wording when cancelled',()=>{
 const {dom,q,event,requests}=setup();q('[data-rule][data-field="to"]').value='Goods';event('[data-rule][data-field="to"]','input');
 q('#wording-manage').click();assert.ok(q('#wording-manager').hasAttribute('open'));
 q('#wording-rename').click();assert.equal(q('[data-rule][data-field="to"]').value,'Goods');
 q('#wording-profile-cancel').click();assert.equal(q('#wording-name'),null);assert.equal(q('[data-rule][data-field="to"]').value,'Goods');
 assert.equal(requests.filter(x=>typeof x==='object').length,0);dom.window.close();
});

test('suggestions add related forms once without publishing and preserve existing custom wording',()=>{
 const {dom,q,event,requests}=setup();q('[data-suggestion="0"]').click();
 assert.equal(dom.window.document.querySelectorAll('[data-rule][data-field="from"]').length,2);
 assert.match(q('[data-suggestion="0"]').textContent,/Added/);q('[data-suggestion="0"]').click();
 assert.equal(dom.window.document.querySelectorAll('[data-rule][data-field="from"]').length,2);
 q('[data-suggestion="1"]').click();assert.equal(dom.window.document.querySelectorAll('[data-rule][data-field="from"]').length,2);
 q('[data-rule="0"][data-field="to"]').value='Goods';event('[data-rule="0"][data-field="to"]','input');q('[data-suggestion="0"]').click();
 assert.equal(q('[data-rule="0"][data-field="to"]').value,'Goods');assert.match(q('#wording-notice').textContent,/nothing was replaced/);
 q('[data-suggestion="2"]').click();assert.equal(dom.window.document.querySelectorAll('[data-rule][data-field="from"]').length,5);
 assert.equal(requests.filter(x=>typeof x==='object').length,0);assert.equal(q('[data-rule][data-field="from"]').getAttribute('list'),'wording-known-words');
 dom.window.close();
});

test('English suggestions are not inserted into a different base language',()=>{
 const {dom,q}=setup();q('#wording-new').click();q('#wording-name').value='Tamil';q('#wording-create-locale').value='ta';q('#wording-profile-save').click();
 assert.equal(q('#wording-suggestions').hidden,true);assert.equal(q('[data-suggestion]'),null);dom.window.close();
});

test('additional suggestions include plurals and do not overwrite a competing customer preference',()=>{
 const {dom,q,requests}=setup();q('[data-suggestion="3"]').click();q('[data-suggestion="4"]').click();
 const values=Array.from(dom.window.document.querySelectorAll('[data-rule][data-field="to"]')).map(e=>e.value);
 assert.ok(values.includes('Guest'));assert.ok(values.includes('Guests'));assert.equal(values.includes('Client'),false);
 q('[data-suggestion="5"]').click();q('[data-suggestion="6"]').click();q('[data-suggestion="7"]').click();
 const replacements=Array.from(dom.window.document.querySelectorAll('[data-rule][data-field="to"]')).map(e=>e.value);
 for(const word of ['Vendor','Vendors','Staff member','Staff members','Qty'])assert.ok(replacements.includes(word));
 assert.equal(requests.filter(x=>typeof x==='object').length,0);dom.window.close();
});
