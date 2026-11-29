'use strict';
// Explicit page installer. Registration remains gated on all-writer acceptance.
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.installCustomerWalletSettlementPage=factory;})(globalThis,function({P,$,document,store,createRecovery,getCustomerId}){
 const page=P.closesalesdetails,original={load:page.closesalesdetailsTable,pay:page.paymentClose,select:page.checkboxSelectOne};
 let sequence=0,active=null,view=null,closed=false;
 const id=value=>String(value?.$oid||value||''),user=()=>id(P.local.get('userid')),branch=()=>id(P.local.get('branch_id'));
 const t=(en,ar)=>document.documentElement.lang==='ar'?ar:en;
 const current=()=>!closed&&active&&id(getCustomerId())===active.customerId&&user()===active.userId&&branch()===active.branchId?active:null;
 const get=(url,data)=>new Promise((resolve,reject)=>P.get({url,data:data||{}},resolve,reject));
 const request=(method,url,body)=>method==='GET'?get(url):new Promise((resolve,reject)=>P.request({method,url,data:JSON.stringify(body)},resolve,reject));
 const controls=()=>$('#listpayment input,#walletsubmitbutton');
 const message=()=>P.alert('error',t('The original settlement needs review. No replacement was sent.','تحتاج التسوية الأصلية إلى مراجعة. لم يتم إرسال طلب بديل.'));
 function container(){let node=document.getElementById('customer_wallet_settlement_recovery');if(!node){node=document.createElement('section');node.id='customer_wallet_settlement_recovery';node.className='border rounded p-3 mt-2';document.getElementById('walletsubmitbutton').parentNode.append(node);}return node;}
 function freeze(){controls().prop('disabled',true);}
 async function load(){
  const ticket=++sequence,customerId=id(getCustomerId()),actor=user(),selectedBranch=branch();active=null;view?.close();view=null;freeze();page.partialy_checkbox=[];
  try{
   const customer=await get('customers/'+encodeURIComponent(customerId));
   if(closed||ticket!==sequence||customerId!==id(getCustomerId())||actor!==user()||selectedBranch!==branch())return;
   if(customer?.type!=='success'||id(customer.data?._id)!==customerId||id(customer.data?.branch_id)!==selectedBranch)throw Error('Customer unavailable');
   const identity=await get('customers/'+encodeURIComponent(customerId)+'/wallet-settlement-context');
   if(closed||ticket!==sequence||customerId!==id(getCustomerId())||actor!==user()||selectedBranch!==branch())return;
   const expected={licenseId:id(customer.data.license),branchId:selectedBranch,userId:actor,customerId};
   if(identity?.type!=='success'||Object.entries(expected).some(([key,value])=>identity.data?.[key]!==value)||
      !/^books-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(identity.data?.authority||''))throw Error('Installation unavailable');
   active={...expected,authority:identity.data.authority};const scope={...active};
   const labels={};
   // Recovery depends on the authenticated customer and retained original,
   // not on successfully reloading today's open-sale list.
   view=createRecovery({container:container(),scope,store,request,currentScope:current,language:()=>document.documentElement.lang,saleLabels:labels,onComplete:()=>freeze(),onRefresh:()=>{if(current())load();}});
   view.reopen();$('.customer-payment-details').show();$('.customer-payment-details-hide').hide();
   document.getElementById('listpayment').replaceChildren();$('.closedsale_details_wallet').text('—');
   const details=await get('customers/customerPaymentDetails',{customer_id:customerId});
   if(ticket!==sequence||JSON.stringify(current())!==JSON.stringify(scope))return;
   if(details?.type!=='success'||!Array.isArray(details.data?.sales)||typeof details.data.wallet!=='number'||!Number.isFinite(details.data.wallet))throw Error('Ledger unavailable');
   const list=document.getElementById('listpayment');list.replaceChildren();const allowed=new Map();
   $('.closedsale_details_wallet').text(String(P.local.get('currencySign')||'')+' '+details.data.wallet.toFixed(2));
   for(const sale of details.data.sales){
    const saleId=id(sale._id);if(!/^[a-f0-9]{24}$/.test(saleId)||allowed.has(saleId)||typeof sale.payment_pending!=='number'||!Number.isFinite(sale.payment_pending)||sale.payment_pending<=0||typeof sale.partial_balance!=='number'||!Number.isFinite(sale.partial_balance)||sale.partial_balance<0)throw Error('Sale selection differs');
    allowed.set(saleId,{id:saleId,amount:sale.payment_pending,paidamount:sale.partial_balance});labels[saleId]=String(sale.sales_id||saleId);
    const row=document.createElement('li'),label=document.createElement('label'),check=document.createElement('input');check.type='checkbox';check.dataset.saleId=saleId;
    label.append(check,document.createTextNode(' '+labels[saleId]+' · '+sale.payment_pending));row.append(label);list.append(row);
    check.onchange=()=>{if(!current()||ticket!==sequence){freeze();return;}try{if(store.load(scope)){freeze();return;}page.partialy_checkbox=[...list.querySelectorAll('input:checked')].map(input=>({...allowed.get(input.dataset.saleId)}));$('#walletsubmitbutton').prop('disabled',page.partialy_checkbox.length===0);}catch{freeze();message();}};
   }
   $('.customer-payment-details').show();$('.customer-payment-details-hide').toggle(!allowed.size);$('#walletamount').toggle(details.data.wallet<=0);
   page.walletbalance=page.fixedwalletbalance=details.data.wallet;
   view.reopen();if(store.load(scope))freeze();else{$('#listpayment input').prop('disabled',details.data.wallet<=0);$('#walletsubmitbutton').prop('disabled',true);}
  }catch{if(ticket===sequence&&!closed){freeze();message();}}
 }
 page.closesalesdetailsTable=load;
 page.paymentClose=async function(){
  if(!view||!current()){message();return false;}if(!page.partialy_checkbox.length){P.alert('error',t('Select a sale.','حدد عملية بيع.'));return false;}const selection={sales:page.partialy_checkbox.map(row=>({...row}))};freeze();
  await view.submit(selection);
 };
 page.checkboxSelectOne=function(){message();};
 return {close(){sequence++;active=null;view?.close();view=null;freeze();},uninstall(){this.close();closed=true;page.closesalesdetailsTable=original.load;page.paymentClose=original.pay;page.checkboxSelectOne=original.select;}};
});
