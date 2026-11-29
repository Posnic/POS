'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createBooksSaleReview=factory;})(globalThis,function({container,saleId,request,currentScope,language=()=> 'en',openTransfers}){
 const doc=container.ownerDocument,scope=JSON.stringify(currentScope()),t=(en,ar)=>language()==='ar'?ar:en;let busy=false,closed=false,record=null,message='',queued=false;
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const node=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};
 function button(text,action,id){const b=node('button',text);b.type='button';b.className='btn btn-outline-primary mr-2 mt-2';b.disabled=busy;b.onclick=action;b.dataset.action=id;return b;}
 async function work(action){if(!current()||busy)return;busy=true;render();try{await action();}catch{if(current()){record=null;message=t('The result is not confirmed. Check Books transfers for a saved original before reviewing again.','لم تُؤكد النتيجة. تحقق من تحويلات بوكس بحثًا عن أصل محفوظ قبل المراجعة مجددًا.');}}finally{busy=false;render();}}
 async function review(){
  if(! /^[a-f0-9]{24}$/.test(saleId))throw Error();const response=await request('GET','books-pairing/sources/objectId/'+saleId);if(!current())return;
  const r=response?.data;if(response.type!=='success'||r?.sourceId?.kind!=='objectId'||r.sourceId.value!==saleId||typeof r.revision!=='string'||! /^[a-f0-9]{64}$/.test(r.revision)||typeof r.sourceJson!=='string')throw Error();
  const source=JSON.parse(r.sourceJson);if(source.sourceId?.kind!=='objectId'||source.sourceId.value!==saleId)throw Error();record=r;queued=false;message='';
 }
 function render(){if(!current())return;container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';container.style.textAlign=language()==='ar'?'right':'left';container.style.overflowWrap='anywhere';container.className='border rounded p-3 m-3';container.append(node('h4',t('Books sale review','مراجعة المبيعة لبوكس')),node('p',t('Queueing retains this version locally. Sending and accounting review are separate steps.','تحتفظ الإضافة إلى القائمة بهذا الإصدار محليًا. الإرسال والمراجعة المحاسبية خطوتان منفصلتان.')));
  if(!queued)container.append(button(t('Review sale for Books','مراجعة المبيعة لبوكس'),()=>work(review),'review'));
  if(record&&!queued){const values=JSON.parse(record.sourceJson).values||{};container.append(node('h5',String(values.sales_id||saleId)));if(typeof values.sales_total==='number'||typeof values.sales_total==='string')container.append(node('p',String(values.sales_total)+' '+(typeof values.currencyCode==='string'?values.currencyCode:'')));
   const details=node('details',''),bytes=node('pre',record.sourceJson);bytes.dir='ltr';bytes.style.whiteSpace='pre-wrap';bytes.style.overflowWrap='anywhere';details.append(node('summary',t('Original evidence','المستند الأصلي')),bytes);container.append(details);
   const label=node('label',''),consent=node('input','');consent.type='checkbox';consent.style.flexShrink='0';label.style.display='flex';label.style.gap='8px';label.style.alignItems='baseline';label.style.marginBlock='12px';label.append(consent,doc.createTextNode(t('Queue this reviewed version for Books.','إضافة هذا الإصدار الذي تمت مراجعته إلى قائمة بوكس.')));container.append(label);
   const save=button(t('Queue reviewed sale','إضافة المبيعة التي تمت مراجعتها'),()=>{if(!consent.checked)return;const held=record;void work(async()=>{const result=await request('POST','books-pairing/sources/queue',{confirmed:true,sourceId:held.sourceId,expectedRevision:held.revision});if(!current())return;const r=result?.data;if(result.type!=='success'||!r||!['pending','received'].includes(r.state)||r.sourceId?.kind!==held.sourceId.kind||r.sourceId?.value!==held.sourceId.value||r.revision!==held.revision)throw Error();queued=true;record=null;message=t('Original retained in Books transfers.','تم الاحتفاظ بالأصل في تحويلات بوكس.');});},'queue');save.disabled=true;consent.onchange=()=>{save.disabled=busy||!consent.checked;};container.append(save);
  }
  container.append(button(t('Open Books transfers','فتح تحويلات بوكس'),()=>{if(current())openTransfers();},'transfers'));const status=node('p',message);status.setAttribute('role','status');container.append(status);
 }
 render();return {close(){closed=true;container.replaceChildren();}};
});
