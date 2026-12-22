const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const {create}=require('../frontend/static/script/js/modules/js/order-journal');
const source=fs.readFileSync('frontend/static/script/js/modules/js/order-recovery.js','utf8');
function app(header=false){
 const dom=new JSDOM('<div id="sales_new"><h4 class="page-title">Sale</h4></div>',{url:'https://shop.test',runScripts:'outside-only'});
 const w=dom.window;if(header)w.document.querySelector('#sales_new').insertAdjacentHTML('beforeend','<div id="sale-header-actions"><button id="billing_outlets_open">Billing outlets</button></div>');w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const scope={server:'shop',branch:'branch',user:'staff'};
 const journal=create(w.localStorage,()=>scope);
 const entry=journal.save({idempotencyKey:'request-1',table_number:'T1',sales_total:200,items:[{item_name:'<img src=x onerror=alert(1)>',item_quantity:2,item_note:'no salt'}]});
 const calls=[],alerts=[];
 w.PosnicPro={sales:{submissionJournal:()=>journal,guardDiscountApproval:(params,proceed)=>proceed()},alert:(...args)=>alerts.push(args),post:(...args)=>calls.push(args)};
 w.$=fn=>fn();w.eval(source);
 return {dom,w,scope,journal,entry,calls,alerts,recovery:w.PosnicPro.orderRecovery};
}
test('Classic keeps a split exchange pending until both amounts and directions agree',()=>{
 const a=app();
 const split={refund:{Cash:15.25,Card:64.75},payment:{Cash:40,Card:30},
    cash:{direction:'collect',difference:24.75},card:{direction:'refund',difference:34.75}};
 const command=a.journal.save({idempotencyKey:'split-exchange',exchangeReturn:{id:'bill',method:'Cash, Card'},
    originalNumber:'B1',exchangeCredit:80,sales_total:70,exchangeSplit:split,direction:'refund',difference:10});
 a.recovery.show();
 assert.match(a.w.document.querySelector('dialog').textContent,/Check cash and terminal/);
 for(const [i,value] of [undefined,{...split,cash:split.card},{...split,payment:split.refund},split].entries()){
    a.recovery.retry(command);
    assert.equal(a.calls[i][0].url,'sales/modern/exchange-status');
    a.calls[i][1]({type:'success',data:{_id:'new',original_id:'bill',price:70,credit:80,return_id:'r',
        manualCard:true,split:value,direction:'refund',difference:10}});
    assert.equal(a.journal.pending().length,i===3?1:2);
 }
 a.dom.window.close();
});

test('wallet exchange recovery checks the original account amounts before clearing a pending command',()=>{
 const a=app();
 const split={refund:{Cash:0,Wallet:40},payment:{Cash:10,Wallet:60},
    cash:{direction:'collect',difference:10},wallet:{direction:'collect',difference:20}};
 const command=a.journal.save({idempotencyKey:'wallet-exchange',exchangeReturn:{id:'bill',method:'Wallet'},
    originalNumber:'B1',exchangeCredit:40,sales_total:70,exchangeSplit:split,direction:'collect',difference:30});
 a.recovery.show();
 assert.match(a.w.document.querySelector('dialog').textContent,/original wallet/);
 for(const [i,value] of [{...split,wallet:split.cash},{...split,payment:{Wallet:50,Cash:20}},split].entries()){
    a.recovery.retry(command);
    assert.equal(a.calls[i][0].url,'sales/modern/exchange-status');
    a.calls[i][1]({type:'success',data:{_id:'new',original_id:'bill',price:70,credit:40,return_id:'r',
        split:value,direction:'collect',difference:30}});
    assert.equal(a.journal.pending().length,i===2?1:2);
 }
 a.dom.window.close();
});

test('manual card exchange recovery requires matching method and refund credit',()=>{
 const a=app();
 const command=a.journal.save({idempotencyKey:'manual-exchange',exchangeReturn:{id:'bill',method:'Card'},
    originalNumber:'B1',exchangeCredit:40,sales_total:70,cardRefundConfirmed:true,cardPaymentConfirmed:true});
 a.recovery.show();
 assert.match(a.w.document.querySelector('dialog').textContent,/Do not repeat/);
 for(const [i,data] of [{credit:40},{credit:30,manualCard:true},{credit:40,manualCard:true}].entries()){
    a.recovery.retry(command);
    assert.equal(a.calls[i][0].url,'sales/modern/exchange-status');
    a.calls[i][1]({type:'success',data:{_id:'replacement',original_id:'bill',price:70,return_id:'r',...data}});
    assert.equal(a.journal.pending().length,i===2?1:2);
 }
 a.dom.window.close();
});

test('exchange recovery reads status only and drops both approval credentials',()=>{
 const a=app();
 const command=a.journal.save({idempotencyKey:'exchange-id',exchangeReturn:{id:'bill'},sales_total:60,
   originalNumber:'B1',refundApproval:'one-use',discountApproval:'single-use'});
 assert.equal(command.payload.refundApproval,undefined);
 assert.equal(command.payload.discountApproval,undefined);
 a.w.PosnicPro.sales.guardDiscountApproval=()=>assert.fail('No approval for checking status');
 a.recovery.retry(command);
 assert.equal(a.calls[0][0].url,'sales/modern/exchange-status');
 a.calls[0][1]({type:'success',data:{_id:'wrong',original_id:'other',price:60,return_id:'r'}});
 assert.equal(a.journal.pending().length,2);
 a.recovery.retry(command);
 a.calls[1][1]({type:'success',data:{_id:'new',original_id:'bill',price:60,return_id:'r'}});
 assert.equal(a.journal.pending().length,1);
 a.dom.window.close();
});

test('review renders stored values as text and retries the exact payload only once',()=>{
 const a=app();a.recovery.show();
 assert.equal(a.w.document.querySelectorAll('img').length,0);
 assert.match(a.w.document.querySelector('dialog').textContent,/no salt/);
 a.recovery.retry(a.entry);a.recovery.retry(a.entry);
 assert.equal(a.calls.length,1);assert.deepEqual(JSON.parse(a.calls[0][0].data),a.entry.payload);
 a.calls[0][1]({type:'success',data:{_id:'sale-1'}});
 assert.equal(a.journal.pending().length,0);assert.equal(a.w.document.querySelector('#desktop-pending-orders').hidden,true);
 a.dom.window.close();
});
test('failed retry leaves the original record available for another attempt',()=>{
 const a=app();a.recovery.retry(a.entry);a.calls[0][2]();
 assert.equal(a.journal.pending().length,1);a.recovery.retry(a.entry);assert.equal(a.calls.length,2);a.dom.window.close();
});

test('confirmed no-write rejection releases pending retry and preserves its rejected payload',()=>{
 const a=app();let resets=0;a.w.PosnicPro.sales.resetOrderRequest=()=>{resets++;};
 a.recovery.show();a.recovery.retry(a.entry);
 a.calls[0][2]({responseJSON:{type:'error',data:{submission_outcome:'not_saved',request_id:a.entry.id}}});
 assert.equal(a.journal.pending().length,0);assert.equal(resets,1);
 assert.match(a.w.document.querySelector('dialog').textContent,/No pending submissions/);
 a.dom.window.close();
});
test('account change while manager approval is open prevents submission',()=>{
 const a=app();let approval;
 a.w.PosnicPro.sales.guardDiscountApproval=(params,proceed)=>{approval=proceed;};
 a.recovery.retry(a.entry);a.scope.user='other';approval();
 assert.equal(a.calls.length,0);a.scope.user='staff';assert.equal(a.journal.pending().length,1);a.dom.window.close();
});
test('normal sale submission in flight cannot be resent from recovery',()=>{
 const a=app();a.w.PosnicPro.sales.submissionInProgress=true;a.recovery.retry(a.entry);assert.equal(a.calls.length,0);a.dom.window.close();
});

test('recovery uses localized labels and readable inherited headings in RTL',()=>{
 const a=app();a.w.document.documentElement.dir='rtl';
 a.w.PosnicPro.i18n={t:(key,fallback)=>key==='lang_pending_submissions'?'طلبات معلقة':fallback};
 a.recovery.show();const dialog=a.w.document.querySelector('dialog');
 assert.equal(dialog.dir,'rtl');assert.equal(dialog.querySelector('h4').textContent,'طلبات معلقة');
 assert.equal(dialog.querySelector('h4').style.color,'inherit');
 assert.equal(dialog.querySelector('button').style.minHeight,'44px');a.dom.window.close();
});

test('pending recovery sits before Billing outlets outside the sale heading',()=>{
 const a=app(true);const parent=a.w.document.getElementById('sale-header-actions');
 assert.deepEqual([...parent.children].map(x=>x.id),['desktop-pending-orders','billing_outlets_open']);
 assert.equal(a.w.document.querySelector('.page-title button'),null);
 a.dom.window.close();
});

test('parked cart recovery keeps its original route and request identity',()=>{
 const a=app();
 const held=a.journal.save({hold_request:true,idempotencyKey:'park-1',items:[],sales_total:40});
 a.recovery.show();
 assert.match(a.w.document.querySelector('dialog').textContent,/Hold sale/);
 a.recovery.retry(held);
 assert.equal(a.calls[0][0].url,'sales/hold');
 assert.deepEqual(JSON.parse(a.calls[0][0].data),held.payload);
 a.recovery.retry(a.entry);
 assert.equal(a.calls[1][0].url,'sales');
 a.dom.window.close();
});

test('settlement recovery never creates a new sale or parks another cart',()=>{
 const a=app();
 const payment=a.journal.save({settle_hold:'64f8f2f4c2b9c0a1e4b55555',revision:'review',
  idempotencyKey:'payment-1',items:[],sales_total:40,sale_number:'H-734',attemptedAt:1704096000000});
 a.recovery.show();
 const dialog=a.w.document.querySelector('dialog').textContent;
 assert.match(dialog,/Payment #H-734/);
 assert.match(dialog,/Do not collect payment again/);
 assert.ok(dialog.includes(new Date(payment.payload.attemptedAt).toLocaleString()));
 assert.equal(a.calls.length,0);
 a.recovery.retry(payment);
 assert.equal(a.calls[0][0].url,'sales/modern/hold-settle');
 assert.deepEqual(JSON.parse(a.calls[0][0].data),payment.payload);
 a.dom.window.close();
});

test('balance recovery preserves the receipt, amount and original request',()=>{
 const a=app();
 const payment=a.journal.save({settle_balance:'64f8f2f4c2b9c0a1e4b55555',revision:'review',
  sale_number:'SALE-008',idempotencyKey:'payment-2',sales_total:28});
 a.recovery.show();
 assert.match(a.w.document.querySelector('dialog').textContent,/Payment #SALE-008/);
 a.recovery.retry(payment);
 assert.equal(a.calls[0][0].url,'sales/modern/balance-settle');
 assert.deepEqual(JSON.parse(a.calls[0][0].data),payment.payload);
 a.dom.window.close();
});

test('Classic confirms a retained cash refund only for the original receipt and request',()=>{
 const a=app();
 const command=a.journal.save({idempotencyKey:'retain-exchange',exchangeReturn:{id:'bill'},
    originalNumber:'B1',exchangeCredit:36,sales_total:34.99,direction:'refund',difference:1.01});
 const data={return_only:true,_id:'bill',original_id:'bill',sale_number:'B1',credit:36,
    request_id:command.id,return_id:'R1'};
 for(const [i,change] of [{credit:35},{_id:'other'},{request_id:'other'},{return_id:''},{sale_number:'B2'},{}].entries()){
    a.recovery.retry(command);
    assert.equal(a.calls[i][0].url,'sales/modern/exchange-status');
    a.calls[i][1]({type:'success',data:{...data,...change}});
    assert.equal(a.journal.pending().length,i===5?1:2);
 }
 assert.equal(a.journal.matchesExchange({...command.payload,exchangeReturn:{id:'bill',method:'Wallet'}},data),false);
 a.dom.window.close();
});

test('retained wallet refund requires the exact original cash and wallet credit',()=>{
 const a=app();
 const command=a.journal.save({idempotencyKey:'retain-wallet',exchangeReturn:{id:'bill',method:'Wallet'},
    originalNumber:'B1',exchangeCredit:40,exchangeSplit:{refund:{Cash:25,Wallet:15},wallet:{}},sales_total:70});
 const data={return_only:true,_id:'bill',original_id:'bill',sale_number:'B1',credit:40,
    request_id:command.id,return_id:'R1'};
 for(const [i,allocation] of [undefined,{Wallet:40,Cash:0},{Cash:25,Wallet:15}].entries()){
    a.recovery.retry(command);
    assert.equal(a.calls[i][0].url,'sales/modern/exchange-status');
    a.calls[i][1]({type:'success',data:{...data,allocation}});
    assert.equal(a.journal.pending().length,i===2?1:2);
 }
 a.dom.window.close();
});

test('Classic retains a pending manual exchange until the failed payment and refund both match',()=>{
 const a=app();
 const command=a.journal.save({idempotencyKey:'retain-split',exchangeReturn:{id:'bill',method:'Cash, Card'},
    originalNumber:'B1',exchangeCredit:80,exchangeSplit:{refund:{Cash:15.25,Card:64.75},
        payment:{Cash:40,Card:30},card:{}},sales_total:70});
 const terminal={refundCard:64.75,refundCash:15.25,paymentCard:30,paymentCash:40};
 const data={return_only:true,_id:'bill',original_id:'bill',sale_number:'B1',credit:80,
    request_id:command.id,return_id:'R1',allocation:command.payload.exchangeSplit.refund,terminal};
 for(const [i,patch] of [{terminal:null},{allocation:{Cash:80,Card:0}},{terminal:{...terminal,paymentCard:0}},{}].entries()){
    a.recovery.retry(command);
    assert.equal(a.calls[i][0].url,'sales/modern/exchange-status');
    a.calls[i][1]({type:'success',data:{...data,...patch}});
    assert.equal(a.journal.pending().length,i===3?1:2);
 }
 a.dom.window.close();
});

test('confirmed payment warnings stay visible without offering a second collection',()=>{
 const a=app();
 const doc=a.w.document;
 const second=a.journal.save({idempotencyKey:'held',settle_hold:'sale-2',sales_total:45});
 a.recovery.show();
 a.recovery.retry(second);
 a.calls[0][1]({type:'success',data:{_id:'sale-2',sale_number:'<img src=x>',register_review_required:true,duplicate:true}});
 assert.equal(doc.querySelector('dialog img'),null);
 assert.equal(doc.querySelector('dialog bdi').textContent,'#<img src=x>');
 assert.equal(doc.activeElement,doc.querySelector('dialog [role=alert]'));
 assert.equal(a.journal.pending().length,1);
 assert.equal(doc.querySelectorAll('dialog section button').length,1);
 a.recovery.retry(a.entry);
 a.calls[1][1]({type:'success',data:{_id:'sale-1',sale_number:'B2',collection_review_required:true}});
 assert.equal(a.journal.pending().length,0);
 assert.equal(doc.querySelectorAll('dialog [role=alert]').length,2);
 assert.match(doc.querySelector('dialog').textContent,/Check the Cash Register entry/);
 assert.match(doc.querySelector('dialog').textContent,/Check the customer balance/);
 assert.equal(doc.querySelector('dialog section button'),null);
 assert.deepEqual(a.alerts,[]);
 a.w.dispatchEvent(new a.w.Event('storage'));
 assert.equal(doc.querySelectorAll('dialog [role=alert]').length,2);
 a.scope.branch='elsewhere';
 a.w.dispatchEvent(new a.w.Event('storage'));
 assert.equal(doc.querySelector('dialog bdi'),null);
 a.dom.window.close();
});

test('a late response after closing recovery warns without exposing raw receipt markup',()=>{
 const a=app();
 a.recovery.show();
 a.recovery.retry(a.entry);
 a.w.document.querySelector('dialog').close();
 a.calls[0][1]({type:'success',data:{_id:'sale-1',sale_number:'<img>',register_review_required:true}});
 assert.deepEqual(a.alerts,[['warning','Sale saved. Check the Cash Register entry. Do not charge again.']]);
 assert.equal(a.journal.pending().length,0);
 a.recovery.show();
 assert.equal(a.w.document.querySelector('dialog [role=alert]'),null);
 a.dom.window.close();
});

test('changing cashier while waiting cannot expose a receipt or confirm the previous journal',()=>{
 const a=app();
 a.recovery.show();
 a.recovery.retry(a.entry);
 a.scope.user='other';
 a.calls[0][1]({type:'success',data:{_id:'sale-1',sale_number:'private',register_review_required:true}});
 assert.doesNotMatch(a.w.document.querySelector('dialog').textContent,/private/);
 assert.equal(a.alerts[0][0],'error');
 a.scope.user='staff';
 assert.equal(a.journal.pending().length,1);
 a.dom.window.close();
});
