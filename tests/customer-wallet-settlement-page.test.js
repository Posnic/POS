'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom'),jquery=require('jquery'),{randomUUID}=require('node:crypto');
const install=require('../frontend/static/script/js/modules/js/customer-wallet-settlement-page'),createStore=require('../frontend/static/script/js/modules/js/customer-wallet-settlements'),createRecovery=require('../frontend/static/script/js/modules/js/customer-wallet-settlement-recovery');
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function fixture(){
 const dom=new JSDOM(fs.readFileSync('frontend/modals/customer.html','utf8'),{runScripts:'outside-only'}),w=dom.window,$=jquery(w);w.$=$;$.fn.autocomplete=function(){return this;};
 let branch='branch',customerId='abcdef0123456789abcdef01',response,delay;
 w.PosnicPro={lazyPhoneInput:()=>{},local:{get:key=>key==='userid'?'cashier':key==='branch_id'?branch:key==='currencySign'?'AED':''},i18n:{t:(_k,f)=>f}};
 w.eval(fs.readFileSync('frontend/static/script/js/modules/js/customers.js','utf8'));const P=w.PosnicPro;
 const customer={_id:customerId,license:'shop',branch_id:branch,balance:100},sale={_id:'abcdef0123456789abcdef02',sales_id:'S-1 <img src=x>',payment_pending:65,partial_balance:40};
 const sends=[],reads=[],alerts=[];P.alert=(...args)=>alerts.push(args);
 P.get=(options,ok,fail)=>{reads.push(options);if(options.url.endsWith('/wallet-settlement-context'))return ok({type:'success',data:{authority:'books-11111111-1111-4111-8111-111111111111',licenseId:'shop',branchId:branch,userId:'cashier',customerId}});if(options.url.includes('wallet-settlements'))return response?ok(response):fail({});if(options.url==='customers/customerPaymentDetails'){if(delay)return delay(ok);return ok({type:'success',data:{wallet:100,sales:[sale]}});}ok({type:'success',data:customer});};
 P.request=(options,ok,fail)=>{sends.push(options);response?ok(response):fail({});};
 const data=new Map();let tail=Promise.resolve();const store=createStore({storage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},locks:{request(k,o,fn){const next=tail.then(fn);tail=next.catch(()=>{});return next;}},randomUUID});
 const installed=install({P,$,document:w.document,store,createRecovery,getCustomerId:()=>customerId});
 return {dom,w,$,P,customer,sale,sends,reads,alerts,store,installed,setResponse:r=>response=r,setBranch:b=>branch=b,setCustomer:c=>customerId=c,setDelay:fn=>delay=fn};
}
test('customer selection uses retained settlement and refreshes only on request',async()=>{
 const f=fixture();try{
 await f.P.closesalesdetails.closesalesdetailsTable();const checkbox=f.w.document.querySelector('#listpayment input');assert.equal(checkbox.checked,false);assert.equal(f.w.document.querySelector('#listpayment img'),null);
 checkbox.checked=true;checkbox.dispatchEvent(new f.w.Event('change'));await f.P.closesalesdetails.paymentClose();assert.equal(f.sends.length,1);
 const body=JSON.parse(f.sends[0].data);assert.deepEqual(body.request.sales,[{id:f.sale._id,amount:65,paidamount:40}]);assert.equal(f.$('#walletsubmitbutton').prop('disabled'),true);
 await f.P.closesalesdetails.closesalesdetailsTable();assert.equal(f.sends.length,1);assert.equal(f.$('#listpayment input').prop('disabled'),true);
 const commandId=f.sends[0].url.split('?')[0].split('/').at(-1);f.setResponse({type:'success',data:{authority:'books-11111111-1111-4111-8111-111111111111',state:'saved',commandId,request:body.request,sales:[f.sale._id],balance:0}});
 f.w.document.querySelector('[data-action=check]').click();await tick();await tick();assert.equal(f.$('#walletsubmitbutton').prop('disabled'),true);
 const before=f.reads.length;f.w.document.querySelector('[data-action=refresh]').click();await tick();await tick();assert.equal(f.reads.length,before+3);assert.equal(f.$('#listpayment input').prop('disabled'),false);
 }finally{f.installed.uninstall();f.dom.window.close();}
});
test('branch change and stale customer response cannot send or replace a selection',async()=>{
 const f=fixture();try{
 await f.P.closesalesdetails.closesalesdetailsTable();f.setBranch('other');await f.P.closesalesdetails.paymentClose();assert.equal(f.sends.length,0);
 f.setBranch('branch');let resolve;f.setDelay(ok=>resolve=ok);const loading=f.P.closesalesdetails.closesalesdetailsTable();await tick();f.setCustomer('abcdef0123456789abcdef03');resolve({type:'success',data:{wallet:100,sales:[f.sale]}});await loading;
 await f.P.closesalesdetails.paymentClose();assert.equal(f.sends.length,0);assert.equal(f.$('#walletsubmitbutton').prop('disabled'),true);
 }finally{f.installed.uninstall();f.dom.window.close();}
});


test('retained recovery stays accessible when the current sale list cannot load',async()=>{
 const f=fixture();try{
 await f.P.closesalesdetails.closesalesdetailsTable();const checkbox=f.w.document.querySelector('#listpayment input');checkbox.checked=true;checkbox.dispatchEvent(new f.w.Event('change'));
 await f.P.closesalesdetails.paymentClose();const body=JSON.parse(f.sends[0].data),commandId=f.sends[0].url.split('?')[0].split('/').at(-1);
 f.$('.customer-payment-details').hide();f.setDelay(ok=>ok({type:'error',message:'List unavailable'}));await f.P.closesalesdetails.closesalesdetailsTable();
 assert.notEqual(f.$('.customer-payment-details').css('display'),'none');assert.equal(f.$('#listpayment input').length,0);assert.equal(f.$('.closedsale_details_wallet').text(),'—');
 assert.ok(f.w.document.querySelector('[data-action=check]'));assert.equal(f.sends.length,1);
 f.setResponse({type:'success',data:{authority:'books-11111111-1111-4111-8111-111111111111',state:'saved',commandId,request:body.request,sales:[f.sale._id],balance:0}});
 f.w.document.querySelector('[data-action=check]').click();await tick();await tick();
 assert.ok(f.w.document.querySelector('[data-action=refresh]'));assert.equal(f.sends.length,1);
 assert.equal(f.$('#walletsubmitbutton').prop('disabled'),true);
 }finally{f.installed.uninstall();f.dom.window.close();}
});
