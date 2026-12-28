const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const jquery=require('jquery');
const sales=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
const settings=fs.readFileSync('frontend/static/script/js/modules/js/settings.js','utf8');
function env(html='') {
 const dom=new JSDOM(html,{runScripts:'outside-only'});const w=dom.window;w.$=jquery(w);
 w.PosnicPro={sales:{},i18n:{t:(k,f)=>f},local:{get:k=>k==='general_settings'?JSON.stringify({module_credit_enable:true}):'EGP'},get:()=>{},post:()=>{},alert:()=>{}};
 return {dom,w,$:w.$};
}
test('previous account balance shows signed ledger values, does not overwrite tender, and ignores stale customer replies',()=>{
 const {dom,w,$}=env('<input id="sales_new_customer_id"><input id="Partial_amount" value="175"><div class="sale-customer-account"></div><div class="sale-customer-account"></div>');
 try {
  const a=sales.indexOf('PosnicPro.sales.refreshCustomerAccount =');
  w.eval(sales.slice(a,sales.indexOf('PosnicPro.sales.applyCustomerPick =',a)));
  const calls=[];w.PosnicPro.get=(p,ok,fail)=>calls.push({p,ok,fail});
  const first='a'.repeat(24),second='b'.repeat(24);
  $('#sales_new_customer_id').val(first);w.PosnicPro.sales.refreshCustomerAccount();
  $('#sales_new_customer_id').val(second);w.PosnicPro.sales.refreshCustomerAccount();
  calls[0].ok({type:'success',data:{pending:100,wallet:0}});
  assert.doesNotMatch($('.sale-customer-account').text(),/100/);
  calls[1].ok({type:'success',data:{pending:-5,wallet:0}});
  assert.match($('.sale-customer-account').first().text(),/EGP -5.00/);
  assert.equal($('.sale-customer-account a').first().attr('href'),'#/customers/'+second);
  assert.equal($('#Partial_amount').val(),'175');
  w.PosnicPro.sales.refreshCustomerAccount();calls[2].fail();
  assert.match($('.sale-customer-account').text(),/unavailable/);
 } finally {dom.window.close();}
});
test('disabled customer credit skips the ledger request and rejects late replies after a toggle or branch change',()=>{
 const {dom,w,$}=env('<input id="sales_new_customer_id"><div class="sale-customer-account">old balance</div>');
 try {
  let enabled=false,branch='one';const calls=[];
  w.PosnicPro.local.get=k=>k==='general_settings'?JSON.stringify({module_credit_enable:enabled}):k==='branch_id_set'?branch:'GBP';
  w.PosnicPro.get=(p,ok,fail)=>calls.push({ok,fail});
  const a=sales.indexOf('PosnicPro.sales.refreshCustomerAccount =');
  w.eval(sales.slice(a,sales.indexOf('PosnicPro.sales.applyCustomerPick =',a)));
  $('#sales_new_customer_id').val('a'.repeat(24));
  w.PosnicPro.sales.refreshCustomerAccount();
  assert.equal(calls.length,0);assert.equal($('.sale-customer-account').css('display'),'none');
  enabled=true;w.PosnicPro.sales.refreshCustomerAccount();
  enabled=false;w.PosnicPro.sales.refreshCustomerAccount();
  calls[0].ok({type:'success',data:{pending:99,wallet:0}});calls[0].fail();
  assert.equal($('.sale-customer-account').css('display'),'none');assert.equal($('.sale-customer-account').text(),'');
  enabled=true;w.PosnicPro.sales.refreshCustomerAccount();branch='two';
  calls[1].ok({type:'success',data:{pending:88,wallet:0}});
  assert.doesNotMatch($('.sale-customer-account').text(),/88/);
 } finally {dom.window.close();}
});

test('customer ledger is opt-in when settings are absent, invalid or not boolean true',()=>{
 const {dom,w,$}=env('<input id="sales_new_customer_id"><div class="sale-customer-account">old balance</div>');
 try {
  const a=sales.indexOf('PosnicPro.sales.refreshCustomerAccount =');
  w.eval(sales.slice(a,sales.indexOf('PosnicPro.sales.applyCustomerPick =',a)));
  $('#sales_new_customer_id').val('a'.repeat(24));
  let calls=0;w.PosnicPro.get=()=>calls++;
  for (const value of [null,'{}','invalid','null','{"module_credit_enable":false}','{"module_credit_enable":"false"}']) {
   w.PosnicPro.local.get=k=>k==='general_settings'?value:'branch';
   w.PosnicPro.sales.refreshCustomerAccount();
   assert.equal(calls,0);assert.equal($('.sale-customer-account').css('display'),'none');
  }
 } finally {dom.window.close();}
});

test('missing product discounts render zero and valid percentage/amount discounts remain intact',()=>{
 const {dom,w}=env();
 try {
  const a=sales.indexOf('        // Imported/catalogue products');
  const b=sales.indexOf('        /*',a);
  for(const [fields,display,discount] of [[{},'0%',0],[{discount_percentage:'10'},'10%',2],[{discount_amount:'3'},'EGP3',3]]) {
   w.params={selling_price:20,...fields};w.eval(sales.slice(a,b));
   assert.equal(w.discountDisplay,display);assert.equal(w.Discount,discount);
  }
 } finally {dom.window.close();}
});

test('cart quantity counts units rather than lines and handles fractional quantities',()=>{
 const {dom,w,$}=env('<span class="sale-cart-quantity"></span><span class="sale-cart-lines"></span>');
 try {
  const a=sales.indexOf('        var cartQuantity =');const b=sales.indexOf('        var addSalesSubTotal',a);
  w.PosnicPro.sales.addLineTable=[{item_id:'a',item_quantity:1},{item_id:'b',item_quantity:1},{item_id:'c',item_quantity:3}];w.eval(sales.slice(a,b));
  assert.equal($('.sale-cart-quantity').text(),'5');assert.equal($('.sale-cart-lines').text(),'3');
  w.PosnicPro.sales.addLineTable=[{item_id:'a',item_quantity:0.1},{item_id:'b',item_quantity:0.2}];w.eval(sales.slice(a,b));assert.equal($('.sale-cart-quantity').text(),'0.3');
  w.PosnicPro.sales.addLineTable=[{item_id:'',item_quantity:undefined}];w.eval(sales.slice(a,b));assert.equal($('.sale-cart-lines').text(),'0');assert.equal($('.sale-cart-quantity').text(),'0');
  w.PosnicPro.sales.addLineTable=[];w.eval(sales.slice(a,b));assert.equal($('.sale-cart-quantity').text(),'0');
 } finally {dom.window.close();}
});
test('price list uses explicit item selection, clears stale IDs and refuses unresolved or duplicate rows',()=>{
 const {dom,w,$}=env();
 try {
  $.fn.modal=function(){return this;};let options;
  $.fn.autocomplete=function(o){options=o;return this;};
  const alerts=[],requests=[];w.PosnicPro.alert=(...a)=>alerts.push(a);w.PosnicPro.post=(p)=>requests.push(p);
  const a=settings.indexOf('PosnicPro.pricelists =');w.eval(settings.slice(a,settings.indexOf("$(document).on('click', '.pl-edit-btn'",a)));
  w.PosnicPro.pricelists.openEditor();$('#pl_ov_add').trigger('click');
  const input=$('.pl-ov-name');input.trigger('focus');input.val('Arabic item').trigger('input');$('.pl-ov-price').val('20');
  w.PosnicPro.pricelists.save();assert.equal(requests.length,0);assert.equal(alerts.length,1);
  let search;w.PosnicPro.get=(p,ok)=>{search=p;ok({suggestions:[{item_id:'real-id',item_name:'Arabic item'}]});};
  options.lookup('شاي & coffee',r=>assert.equal(r.suggestions.length,1));
  assert.match(search.url,/getOnlineItemsAjaxList/);assert.ok(search.data.includes(encodeURIComponent('شاي & coffee')));
  options.onSelect({value:'Arabic item',data:{item_id:'real-id'}});w.PosnicPro.pricelists.save();
  assert.equal(JSON.parse(requests[0].data).item_overrides[0].item_id,'real-id');
  input.val('Different item').trigger('input');w.PosnicPro.pricelists.save();assert.equal(requests.length,1);
  options.onSelect({value:'Arabic item',data:{item_id:'real-id'}});$('#pl_edit_overrides').append($('.pl-ov-row').clone(true));
  w.PosnicPro.pricelists.save();assert.equal(requests.length,1);
 } finally {dom.window.close();}
});


test('typing a bill-only name clears the selected account and personal details without creating a customer', () => {
 const fields=['id','name','phone','email','address','state','country','gst_type','gst_number','partial_balance'];
 const {dom,w,$}=env(fields.map(f=>'<input id="sales_new_customer_'+f+'" value="old">').join('')+'<input id="customer_current_balance" value="50">');
 try {
  w.PosnicPro.local.set=()=>{};
  let cleared=0;w.PosnicPro.loyalty={tillClear:()=>cleared++};
  w.PosnicPro.sales.refreshCustomerAccount=()=>{};
  const a=sales.indexOf('// A typed name is a sale snapshot');
  w.eval(sales.slice(a,sales.indexOf("$('#sales_new_customer_name').click",a)));
  $('#sales_new_customer_name').val('Bharat visitor').trigger('input');
  assert.equal($('#sales_new_customer_name').val(),'Bharat visitor');
  for(const f of fields.filter(f=>f!=='name')) assert.equal($('#sales_new_customer_'+f).val(),'');
  assert.equal($('#customer_current_balance').val(),'');assert.equal(cleared,1);
  $('#sales_new_customer_phone').val('12345');
  $('#sales_new_customer_name').val('Bharat visitor 2').trigger('input');
  assert.equal($('#sales_new_customer_phone').val(),'12345','bill-only details survive further typing');
 } finally {dom.window.close();}
});


test('a late default-customer lookup cannot replace a typed or chosen customer', () => {
 const source=fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
 const start=source.indexOf('defaultcustomerSet: function () {');
 const callback=source.indexOf('PosnicPro.get(params, function (response)',start);
 const end=source.indexOf("}, function () { /* same: absent default",callback);
 const {dom,w,$}=env('<input id="sales_new_customer_name" value="Typed customer"><input id="sales_new_customer_id" value="chosen">');
 try {
  w.PosnicPro.local.set=()=>{};
  w.PosnicPro.get=(_p,done)=>done({type:'success',data:{customer:{customer_id:'default',customer_name:'Walk-in'}}});
  w.eval("var params={}, requestedBranch=PosnicPro.local.get('branch_id_set');"+source.slice(callback,end)+'});');
  assert.equal($('#sales_new_customer_name').val(),'Typed customer');
  assert.equal($('#sales_new_customer_id').val(),'chosen');
 } finally {dom.window.close();}
});


test('zero customer balance stays hidden even with credit enabled',()=>{
 const {dom,w,$}=env('<input id="sales_new_customer_id"><div class="sale-customer-account">old balance</div>');
 try {
  const a=sales.indexOf('PosnicPro.sales.refreshCustomerAccount =');
  w.eval(sales.slice(a,sales.indexOf('PosnicPro.sales.applyCustomerPick =',a)));
  $('#sales_new_customer_id').val('a'.repeat(24));
  w.PosnicPro.get=(p,ok)=>ok({type:'success',data:{pending:0,wallet:0}});
  w.PosnicPro.sales.refreshCustomerAccount();
  assert.equal($('.sale-customer-account').text(),'');
  assert.equal($('.sale-customer-account').css('display'),'none');
 } finally {dom.window.close();}
});

test('wallet tender waits for a matching outlet balance and keeps cash independent', () => {
 const {dom,w,$}=env('<input id="sales_new_customer_id"><input id="Partial_amount" value="17.400">'+
  '<input id="customer_current_balance" value="30"><input id="wallet_balance" type="checkbox" checked>'+
  '<span class="walletbalance">30</span><div class="sale-customer-account"></div>');
 try {
  const a=sales.indexOf('PosnicPro.sales.refreshCustomerAccount =');
  w.eval(sales.slice(a,sales.indexOf('PosnicPro.sales.applyCustomerPick =',a)));
  const calls=[];
  let outlet='first';
  w.PosnicPro.local.get=k=>k==='general_settings'?'{"module_credit_enable":true}':k==='branch_id_set'?outlet:'KWD';
  w.PosnicPro.sales.currencyDigits=3;
  w.PosnicPro.get=(params,ok,fail)=>calls.push({params,ok,fail});
  const refresh=w.PosnicPro.sales.refreshCustomerAccount;
  const verified={type:'success',data:{wallet:3.125,pending:0.001,currencyDigits:3,currencyCode:'KWD'}};
  const locked=()=>{
   assert.equal($('#wallet_balance').prop('disabled'),true);
   assert.equal($('#wallet_balance').prop('checked'),false);
   assert.equal($('#customer_current_balance').val(),'0');
   assert.equal($('#Partial_amount').val(),'17.400');
  };
  $('#sales_new_customer_id').val('a'.repeat(24));
  refresh();
  locked();
  assert.equal(calls[0].params.data.history,'checkout');
  outlet='second';
  calls.shift().ok(verified);
  locked();
  refresh();
  calls.shift().fail({responseJSON:{code:'WALLET_HISTORY_MISMATCH'}});
  locked();
  assert.match($('.sale-customer-account').text(),/original till/);
  for(const invalid of [{currencyDigits:2},{currencySymbol:'$',currencyCode:'USD'},{wallet:null},{currencyDigits:undefined}]) {
   refresh();
   calls.shift().ok({type:'success',data:{...verified.data,...invalid}});
   locked();
  }
  refresh();
  calls.shift().ok(verified);
  assert.equal($('#wallet_balance').prop('disabled'),false);
  assert.equal($('#wallet_balance').prop('checked'),false);
  assert.equal($('#customer_current_balance').val(),'3.125');
  assert.equal($('.walletbalance').text(),'3.125');
  assert.match($('.sale-customer-account').text(),/KWD 0.001/);
  $('#wallet_balance').prop('checked',true);
  $('#sales_new_customer_id').val('b'.repeat(24));
  refresh();
  calls.shift().fail({responseJSON:{code:'WALLET_UNIT_CONFLICT'}});
  locked();
  assert.equal($('.walletbalance').text(),'—');
  assert.match($('.sale-customer-account').text(), /Currency.*Needs review/);
  const retry=$('.sale-customer-account button');
  assert.equal(retry.attr('type'),'button');
  retry.trigger('click');
  retry.trigger('click');
  assert.equal(calls.length,1);
  calls.shift().fail({status:403});
  assert.equal($('.sale-customer-account button').length,0);
  locked();
 } finally {dom.window.close();}
});
