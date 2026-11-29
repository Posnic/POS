'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createLegacyWalletReview=factory;})(globalThis,function({container:host,request,currentScope,requestId,language=()=> 'en'}){
 const doc=host.ownerDocument,scope=JSON.stringify(currentScope()),container=doc.createElement('section');host.append(container);let closed=false,busy=false,data=null;
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const t=(en,ar)=>language()==='ar'?ar:en;
 const node=(tag,value)=>{const el=doc.createElement(tag);el.textContent=value;if(tag==='h3')el.style.cssText='font-size:20px;line-height:1.4;margin-bottom:16px';if(tag==='h4')el.style.cssText='font-size:18px;line-height:1.4';return el;};
 function render(){
  if(!current()){container.remove();return;}container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';container.className='border rounded p-3';
  container.append(node('h3',t('Check a saved wallet settlement','التحقق من تسوية محفظة محفوظة')));
  const states={review:['Settlement needs review','تحتاج التسوية إلى مراجعة','Keep this request for support to review. Some steps may already be saved.','احتفظ بهذا الطلب لمراجعته مع الدعم. قد تكون بعض الخطوات محفوظة بالفعل.'],completed:['Settlement completed','اكتملت التسوية','The original request has a saved completion result.','للطلب الأصلي نتيجة إكمال محفوظة.'],release_pending:['Result saved; a reservation remains','حُفظت النتيجة ولا يزال الحجز قائماً','Contact support to check the remaining reservation. Do not repeat the settlement.','تواصل مع الدعم للتحقق من الحجز المتبقي. لا تكرر التسوية.'],stopped:['Settlement did not start','لم تبدأ التسوية','The original request stopped before settlement began.','توقف الطلب الأصلي قبل بدء التسوية.'],unavailable:['Cannot verify this request','تعذر التحقق من هذا الطلب','Check your business and branch, then try again. Nothing has been changed.','تحقق من الشركة والفرع، ثم حاول مجدداً. لم يتم تغيير أي شيء.']};
  const copy=states[data?.state]||states.unavailable;
  const status=node('div','');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  if(busy)status.append(node('p',t('Checking saved result…','جارٍ التحقق من النتيجة المحفوظة…')));
  else status.append(node('h4',t(copy[0],copy[1])),node('p',t(copy[2],copy[3])));
  container.append(status);
  if(data&&!busy){
   const details=node('dl','');details.style.overflowWrap='anywhere';
   const field=(en,ar,value)=>{const term=node('dt',t(en,ar)),description=node('dd',''),isolated=node('bdi',value);description.append(isolated);description.style.marginBottom='16px';details.append(term,description);};
   const amount=n=>new Intl.NumberFormat(language()==='ar'?'ar-AE':'en-AE',{maximumFractionDigits:20}).format(n);
   field('Customer','العميل',data.customer);
   field('Original wallet balance','رصيد المحفظة الأصلي',amount(data.balanceBefore));
   if(data.savedBalance!==null)field('Saved balance after settlement (not current balance)','الرصيد المحفوظ بعد التسوية (ليس الرصيد الحالي)',amount(data.savedBalance));field('Original sales','المبيعات الأصلية',data.sales.map(s=>s.reference+' · '+amount(s.amount)).join(', '));
   const format=new Intl.DateTimeFormat(language()==='ar'?'ar-AE':'en-AE',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Dubai'});
   field('Requested (UAE time)','وقت الطلب (الإمارات)',format.format(new Date(data.requestedAt)));
   if(data.completedAt)field('Completed (UAE time)','وقت الإكمال (الإمارات)',format.format(new Date(data.completedAt)));
   field('Request reference','مرجع الطلب',data.id);container.append(details);
  }
  const check=node('button',t('Check saved result','التحقق من النتيجة المحفوظة'));check.type='button';check.className='btn btn-primary';check.disabled=busy;check.onclick=load;container.append(check);
  container.append(node('p',t('Support is online, with guided remote-desktop help. Checking does not repeat settlement or release reservations.','الدعم عبر الإنترنت مع مساعدة موجّهة عبر سطح المكتب البعيد. التحقق لا يكرر التسوية ولا يحرر الحجوزات.')));
 }
 function valid(value){return value&&value.id===requestId&&['review','completed','release_pending','stopped'].includes(value.state)&&typeof value.customer==='string'&&Number.isFinite(value.balanceBefore)&&value.balanceBefore>=0&&
  (['completed','release_pending'].includes(value.state)?Number.isFinite(value.savedBalance)&&value.savedBalance>=0:value.savedBalance===null)&&
  Array.isArray(value.sales)&&value.sales.length>0&&value.sales.length<=1000&&value.sales.every(s=>typeof s.id==='string'&&typeof s.reference==='string'&&Number.isFinite(s.amount)&&s.amount>0)&&
  typeof value.requestedAt==='string'&&Number.isFinite(Date.parse(value.requestedAt))&&
  (['completed','release_pending'].includes(value.state)?typeof value.completedAt==='string'&&Number.isFinite(Date.parse(value.completedAt)):value.completedAt===null);}
 async function load(){
  if(!current()){container.remove();return;}if(busy)return;busy=true;data=null;render();
  try{if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId))return;
   const response=await request('GET','wallet-settlements/'+requestId);
   if(current()&&response?.type==='success'&&valid(response.data))data=response.data;
  }catch{data=null;}finally{busy=false;render();}
 }
 return {load,close(){closed=true;data=null;container.remove();}};
});
