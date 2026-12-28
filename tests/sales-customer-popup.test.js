const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const jquery=require('jquery');
const source=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
function setup(){
 const dom=new JSDOM(fs.readFileSync('frontend/modules/sales_write.html','utf8'),{runScripts:'outside-only'});
 const w=dom.window,$=jquery(w);w.$=$;
 const calls=[];
 w.PosnicPro={i18n:{t(key,fallback){return fallback;}},sales:{renderRecentCustomers(){},updateCustomerChip(){},applyCustomerPick(d){calls.push(d);}},request(p,ok,fail){calls.push({p,ok,fail});}};
 const a=source.indexOf('PosnicPro.sales.setCustomerPopup =');
 w.eval(source.slice(a,source.indexOf('// Customer popover:',a)));
 return {dom,w,$,calls};
}
test('customer name stays beside item search and details opens separately',()=>{
 const {dom,w,$}=setup();try{
 w.PosnicPro.sales.updateCustomerGst=()=>{};
 assert.equal($('#sales_new_customer_name').closest('.sales-search-toolbar').length,1);
 assert.equal($('#sales_customer_popup #sales_new_customer_name').length,0);
 $('#sales_new_customer_name').val('Prasad').trigger('input');
 assert.equal($('#sales_customer_search').prop('hidden'),false);
 $('#sales_customer_btn').trigger('click');
 assert.equal($('#sales_customer_btn').attr('aria-expanded'),'true');
 assert.equal($('#sales_customer_search').prop('hidden'),true);
 assert.equal(w.document.activeElement.id,'sales_new_customer_phone');
 $('#sales_new_customer_phone').trigger($.Event('keydown',{key:'Escape'}));
 assert.equal($('#sales_customer_btn').attr('aria-expanded'),'false');
 }finally{dom.window.close();}
});
test('entering optional new customer details performs no write before sale save',()=>{
 const {dom,w,$,calls}=setup();try{
 w.PosnicPro.sales.updateCustomerGst=()=>{};
 $('#sales_new_customer_name').val('New customer');$('#sales_customer_add_new').trigger('click');
 $('#sales_new_customer_phone').val('9876543210');$('#sales_customer_done').trigger('click');
 assert.equal(calls.length,0);assert.equal($('#sales_new_customer_name').val(),'New customer');
 assert.equal($('#sales_new_customer_phone').val(),'9876543210');
 assert.equal($('#sales_customer_btn').attr('aria-expanded'),'false');
 }finally{dom.window.close();}
});

test('a quick customer edit invalidates the old choices before Escape, Enter or a late reply',async()=>{
 const {dom,w,$,calls}=setup();
 try{
  w.jQuery=$;
  const requests=[];
  w.PosnicPro.get=(params,reply)=>requests.push({params,reply});
  w.eval(fs.readFileSync('frontend/static/script/js/jQuery-Autocomplete.min.js','utf8'));
  const start=source.indexOf('/******** START SALES SEARCH CUSTOMER FUNCTION ONLINE');
  const end=source.indexOf('/******** END SALES SEARCH CUSTOMER FUNCTION ONLINE',start);
  assert.ok(start>0&&end>start);
  w.eval(source.slice(start,end));
  await new Promise(resolve=>$(resolve));
  const field=$('#sales_new_customer_name').trigger('focus');
  const type=text=>field.val(text).trigger('input');
  const key=(name,which)=>field.trigger($.Event('keydown',{key:name,which}));
  const pause=()=>new Promise(resolve=>setTimeout(resolve,160));
  const results={suggestions:[{name:'QA William',phone:'0000'}]};
  type('QA Will');await pause();
  requests[0].reply(results);
  const picker=field.autocomplete();
  assert.equal(picker.visible,true);
  type('QA Willow');
  key('Escape',27);
  assert.equal(field.val(),'QA Willow');
  assert.equal(picker.visible,false);
  await pause();
  assert.equal(requests.length,1);
  key('ArrowDown',40);
  assert.equal($('#sales_customer_search').prop('hidden'),false);
  assert.equal(requests[1].params.data,'query=QA%20Willow');
  key('Escape',27);
  requests[1].reply(results);
  assert.equal(picker.visible,false);
  type('QA W');await pause();
  type('QA Wi');
  requests[2].reply(results);
  assert.equal(picker.visible,false);
  key('ArrowDown',40);key('Enter',13);
  assert.equal(calls.length,0);
  await pause();
  requests[3].reply(results);
  assert.equal(picker.visible,true);
  key('ArrowDown',40);key('Enter',13);
  assert.deepEqual(calls,[results.suggestions[0]]);
 }finally{dom.window.close();}
});
