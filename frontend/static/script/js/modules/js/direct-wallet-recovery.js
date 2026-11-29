'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createDirectWalletRecovery=factory;})(globalThis,function({container:host,scope,currentScope,request,storage=globalThis.localStorage,locks=globalThis.navigator?.locks,uuid=()=>globalThis.crypto.randomUUID(),language=()=> 'en',onSaved=()=>{}}){
 const document=host.ownerDocument,root=document.createElement('section'),identity=JSON.stringify(scope),key='posnic:direct-wallet:v1:'+identity;host.append(root);
 let record=null,state='empty',busy=false,closed=false;
 const current=()=>!closed&&root.isConnected&&JSON.stringify(currentScope())===identity;
 const t=(en,ar)=>language()==='ar'?ar:en;
 const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
 function valid(value){return value&&value.version===1&&JSON.stringify(value.scope)===identity&&['add','delete'].includes(value.kind)&&value.body&&value.body.requestId===value.id&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.id)&&(value.kind==='add'?value.body.id:value.body.customer_id)===scope.customerId&&(!value.result||(value.result.state==='saved'&&Number.isFinite(value.result.balance)));}
 function load(){const text=storage.getItem(key);if(text===null)return null;const value=JSON.parse(text);if(!valid(value))throw Error('Invalid original');return value;}
 function otherServerOriginal(){
  const prefix='posnic:direct-wallet:v1:';
  for(let i=0;i<storage.length;i++){
   const candidate=storage.key(i);if(!candidate?.startsWith(prefix)||candidate===key)continue;
   const other=JSON.parse(candidate.slice(prefix.length));
   if(other.actorId===scope.actorId&&other.customerId===scope.customerId&&other.branchId===scope.branchId&&other.server!==scope.server)return true;
  }
  return false;
 }
 function save(value){storage.setItem(key,JSON.stringify(value));if(JSON.stringify(load())!==JSON.stringify(value))throw Error('Original was not saved');}
 function same(){if(JSON.stringify(load())!==JSON.stringify(record))throw Error('Original changed');}
 async function exclusive(action){if(!locks?.request)throw Error('Safe browser locking unavailable');return locks.request('posnic:direct-wallet-lock:'+JSON.stringify([scope.actorId,scope.branchId,scope.customerId]),{mode:'exclusive'},action);}
 function render(){
  if(!current()){root.remove();return;}root.replaceChildren();root.dir=language()==='ar'?'rtl':'ltr';root.className='border rounded p-3 my-3';
  const title=node('h3',t('Original wallet entry','قيد المحفظة الأصلي'));title.style.cssText='font-size:20px;line-height:1.4';root.append(title);
  if(record){const detail=node('p','');detail.append(node('bdi',record.kind==='add'?String(record.body.amount):String(record.body.id)));detail.prepend(document.createTextNode(record.kind==='add'?t('Original amount: ','المبلغ الأصلي: '):t('Original entry: ','القيد الأصلي: ')));root.append(detail);}
  const messages={empty:t('No unfinished entry is saved in this browser.','لا يوجد قيد غير مكتمل محفوظ في هذا المتصفح.'),unknown:t('Check the saved result before trying again.','تحقق من النتيجة المحفوظة قبل إعادة المحاولة.'),missing:t('No result was found on this server. You may retry the unchanged original request.','لم يُعثر على نتيجة في هذا الخادم. يمكنك إعادة إرسال الطلب الأصلي دون تغيير.'),review:t('The original entry needs review. Contact online support; do not submit a replacement.','القيد الأصلي يحتاج إلى مراجعة. تواصل مع الدعم عبر الإنترنت ولا ترسل طلباً بديلاً.'),saved:t('Original entry saved. This is its saved balance, not today’s balance: ','حُفظ القيد الأصلي. هذا رصيده المحفوظ وليس الرصيد الحالي: ')+(record?.result?.balance??''),storage:t('The original request could not be stored or verified. No replacement was sent.','تعذر حفظ الطلب الأصلي أو التحقق منه. لم يُرسل طلب بديل.')};
  const status=node('p',busy?t('Checking the original entry…','جارٍ التحقق من القيد الأصلي…'):messages[state]);status.setAttribute('role','status');root.append(status);
  const button=(en,ar,name,fn)=>{const b=node('button',t(en,ar));b.type='button';b.className='btn btn-outline-secondary mr-2 mb-2';b.disabled=busy;b.dataset.action=name;b.onclick=fn;root.append(b);};
  if(record&&state!=='storage'&&state!=='saved')button('Check saved result','التحقق من النتيجة المحفوظة','check',()=>perform('check'));
  if(state==='missing')button('Retry original entry','إعادة إرسال القيد الأصلي','retry',()=>perform('send'));
  if(state==='saved')button('Done','تم','done',acknowledge);
 }
 async function finish(balance){
  if(!Number.isFinite(balance)||balance<0)throw Error('Invalid saved result');same();record={...record,result:{state:'saved',balance}};save(record);state='saved';onSaved({balance,kind:record.kind});
 }
 async function perform(action){
  if(!current()||busy||!record)return;busy=true;render();
  try{await exclusive(async()=>{
   if(!current())return;same();if(record.result){state='saved';return;}
   const reply=await request(action==='check'?'GET':record.kind==='add'?'POST':'DELETE',action==='check'?'wallet-entries/'+scope.customerId+'/'+record.id:record.kind==='add'?'customers/transaction':'customers/deleteTransaction',action==='check'?undefined:record.body);
   if(!current())return;same();if(reply?.type!=='success')throw Error('Unconfirmed');
   if(action==='send'){await finish(reply.data);return;}
   const value=reply.data;if(value?.id!==record.id||value.customerId!==scope.customerId||!['missing','review','saved'].includes(value.state))throw Error('Wrong original');
   if(value.state!=='missing'&&value.operation!==record.kind)throw Error('Wrong operation');
   if(value.state==='saved')await finish(value.savedBalance);else state=value.state==='missing'&&(!record.body.serverInstance||value.serverInstance!==record.body.serverInstance)?'review':value.state;
  });}catch{if(current())state='unknown';}finally{busy=false;render();}
 }
 async function acknowledge(){if(!current()||busy||state!=='saved')return;busy=true;try{await exclusive(async()=>{if(!current())return;same();if(!record.result)throw Error('Not complete');storage.removeItem(key);if(storage.getItem(key)!==null)throw Error('Not removed');record=null;state='empty';});}catch{state='storage';}finally{busy=false;render();}}
 return {reopen(){if(!current())return;try{record=load();state=record?.result?'saved':record?'unknown':'empty';}catch{state='storage';}render();},
  async submit(kind,body){if(!current()||busy)return;busy=true;let created=false;try{await exclusive(async()=>{if(!current())return;record=load();if(!record){if(otherServerOriginal())throw Error('Original request belongs to another server');if(!['add','delete'].includes(kind)||!scope.customerId||!scope.actorId||!scope.branchId||!scope.server)throw Error('Scope missing');const context=await request('GET','wallet-entries/'+scope.customerId+'/context');if(!current())return;
   const serverInstance=context?.type==='success'&&context.data?.customerId===scope.customerId&&context.data.serverInstance;
   if(typeof serverInstance!=='string'||!/^wallet-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(serverInstance))throw Error('Server context unavailable');
   const id=uuid();record={version:1,scope,kind,id,body:JSON.parse(JSON.stringify({...body,requestId:id,requestVersion:2,serverInstance}))};if(!valid(record))throw Error('Invalid request');save(record);created=true;}state=record.result?'saved':'unknown';});}catch{state='storage';}finally{busy=false;render();}if(created&&current())await perform('send');},
  check:()=>perform('check'),close(){closed=true;root.remove();}
 };
});
