'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createSaleDeletionReview=factory;})(globalThis,function({container:host,request,currentScope,requestId,language=()=> 'en'}){
 const doc=host.ownerDocument,scope=JSON.stringify(currentScope()),container=doc.createElement('section');host.append(container);let closed=false,busy=false,data=null;
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const t=(en,ar)=>language()==='ar'?ar:en;
 const node=(tag,value)=>{const el=doc.createElement(tag);el.textContent=value;return el;};
 function render(){
  if(!current()){container.remove();return;}container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';container.className='border rounded p-3';
  container.append(node('h3',t('Check a saved deletion','التحقق من حذف محفوظ')));
  const states={review:['Cleanup was interrupted','توقفت عملية التنظيف','Keep this request for support to review. Some steps may already be saved.','احتفظ بهذا الطلب لمراجعته مع الدعم. قد تكون بعض الخطوات محفوظة بالفعل.'],completed:['Deletion completed','اكتمل الحذف','The original request has a saved completion result.','للطلب الأصلي نتيجة إكمال محفوظة.'],release_pending:['Deletion saved; customer still held','حُفظ الحذف ولا يزال حساب العميل معلّقاً','Contact support to check the remaining reservation. Do not repeat the deletion.','تواصل مع الدعم للتحقق من الحجز المتبقي. لا تكرر الحذف.'],stopped:['Deletion did not start','لم يبدأ الحذف','The original request stopped before cleanup began.','توقف الطلب الأصلي قبل بدء التنظيف.'],unavailable:['Cannot verify this request','تعذر التحقق من هذا الطلب','Check your business and branch, then try again. Nothing has been changed.','تحقق من الشركة والفرع، ثم حاول مجدداً. لم يتم تغيير أي شيء.']};
  const copy=states[data?.state]||states.unavailable;
  const status=node('div','');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  if(busy)status.append(node('p',t('Checking saved result…','جارٍ التحقق من النتيجة المحفوظة…')));
  else status.append(node('h4',t(copy[0],copy[1])),node('p',t(copy[2],copy[3])));
  container.append(status);
  if(data&&!busy){
   const details=node('dl','');details.style.overflowWrap='anywhere';
   const field=(en,ar,value)=>{details.append(node('dt',t(en,ar)),node('dd',value));};
   field('Customer','العميل',data.customer);field('Original sales','المبيعات الأصلية',data.sales.map(s=>s.reference).join(', '));
   const format=new Intl.DateTimeFormat(language()==='ar'?'ar-AE':'en-AE',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Dubai'});
   field('Requested (UAE time)','وقت الطلب (الإمارات)',format.format(new Date(data.requestedAt)));
   if(data.completedAt)field('Completed (UAE time)','وقت الإكمال (الإمارات)',format.format(new Date(data.completedAt)));
   field('Request reference','مرجع الطلب',data.id);container.append(details);
  }
  const check=node('button',t('Check saved result','التحقق من النتيجة المحفوظة'));check.type='button';check.className='btn btn-primary';check.disabled=busy;check.onclick=load;container.append(check);
  container.append(node('p',t('Support is online, with guided remote-desktop help. Checking does not repeat deletion or release money.','الدعم عبر الإنترنت مع مساعدة موجّهة عبر سطح المكتب البعيد. التحقق لا يكرر الحذف ولا يحرر الأموال.')));
 }
 function valid(value){return value&&value.id===requestId&&['review','completed','release_pending','stopped'].includes(value.state)&&typeof value.customer==='string'&&
  Array.isArray(value.sales)&&value.sales.length>0&&value.sales.length<=1000&&value.sales.every(s=>typeof s.id==='string'&&typeof s.reference==='string')&&
  typeof value.requestedAt==='string'&&Number.isFinite(Date.parse(value.requestedAt))&&
  (['completed','release_pending'].includes(value.state)?typeof value.completedAt==='string'&&Number.isFinite(Date.parse(value.completedAt)):value.completedAt===null);}
 async function load(){
  if(!current()){container.remove();return;}if(busy)return;busy=true;data=null;render();
  try{if(!/^[a-f0-9]{24}$/.test(requestId))return;
   const response=await request('GET','sale-deletions/'+requestId);
   if(current()&&response?.type==='success'&&valid(response.data))data=response.data;
  }catch{data=null;}finally{busy=false;render();}
 }
 return {load,close(){closed=true;data=null;container.remove();}};
});
