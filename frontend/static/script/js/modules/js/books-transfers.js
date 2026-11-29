'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createBooksTransfers=factory;})(globalThis,function({container,request,currentScope,language=()=> 'en'}){
 const doc=container.ownerDocument,scope=JSON.stringify(currentScope()),t=(en,ar)=>language()==='ar'?ar:en;
 let closed=false,busy=false,rows=null,message='',offset=0;
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const node=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};
 function button(label,action,id){const b=node('button',label);b.type='button';b.className='btn btn-outline-primary mr-2 mt-2';b.disabled=busy;b.dataset.action=id;b.onclick=action;return b;}
 async function read(){
  const result=await request('GET','books-pairing/source-queue');if(!current())return;
  if(result?.type!=='success'||!Array.isArray(result.data)||result.data.length>1000)throw Error();
  const ids=new Set();for(const r of result.data){if(!r||typeof r.id!=='string'||! /^[a-f0-9]{64}$/.test(r.id)||ids.has(r.id)||!['pending','received'].includes(r.state)||!['objectId','string'].includes(r.sourceId?.kind)||typeof r.sourceId.value!=='string'||typeof r.connectionId!=='string'||typeof r.revision!=='string'||(r.state==='received'&&!r.receipt))throw Error();ids.add(r.id);}
  rows=result.data;offset=Math.min(offset,Math.max(0,rows.filter(r=>r.state==='pending').length-1));
 }
 async function work(action){if(!current()||busy)return;busy=true;message='';render();try{await action();}catch{if(current()){rows=null;message=t('The result is not confirmed. Read the saved queue before trying again.','لم تُؤكد النتيجة. اقرأ قائمة الطلبات المحفوظة قبل المحاولة مجددًا.');}}finally{busy=false;render();}}
 function render(){
  if(!current())return;container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';container.style.textAlign=language()==='ar'?'right':'left';container.style.overflowWrap='anywhere';container.className='border rounded p-3 mb-3';container.append(node('h4',t('Books transfers','التحويلات إلى بوكس')),node('p',t('Sending originals to Books creates no accounting entries.','إرسال الأصول إلى بوكس لا يُنشئ قيودًا محاسبية.')));
  container.append(button(t('Read saved queue','قراءة قائمة الطلبات المحفوظة'),()=>work(read),'refresh'));
  if(rows){const pending=rows.filter(r=>r.state==='pending');container.append(node('p',t('Pending: ','المعلقة: ')+pending.length+' · '+t('Receipts confirmed: ','إيصالات مؤكدة: ')+(rows.length-pending.length)));
   const row=pending[offset];if(row){
    const reference=node('bdi',row.saleNumber||row.sourceId.value);reference.style.overflowWrap='anywhere';container.append(node('h5',t('Next saved original','الأصل المحفوظ التالي')),reference);
    const details=node('details','');details.append(node('summary',t('Request details','تفاصيل الطلب')));for(const value of [row.commandId,row.connectionId,row.revision]){const p=node('p',value);p.dir='ltr';p.style.overflowWrap='anywhere';details.append(p);}container.append(details);
    const label=node('label',''),consent=node('input','');consent.type='checkbox';consent.style.flexShrink='0';label.style.display='flex';label.style.gap='8px';label.style.alignItems='baseline';label.style.marginBlock='12px';label.append(consent,doc.createTextNode(t('Send this saved original to Books for review.','إرسال هذا الأصل المحفوظ إلى بوكس للمراجعة.')));container.append(label);
    const send=button(t('Send original','إرسال الأصل'),()=>{if(!consent.checked)return;void work(async()=>{const result=await request('POST','books-pairing/source-queue/deliver',{confirmed:true,id:row.id});if(!current())return;if(result?.type!=='success')throw Error();await read();if(!current())return;if(rows?.find(saved=>saved.id===row.id)?.state!=='received')throw Error();message=t('Saved receipt confirmed for ','تم تأكيد الإيصال المحفوظ لـ ')+row.sourceId.value;});},'send');send.disabled=true;consent.onchange=()=>{send.disabled=busy||!consent.checked;};container.append(send);
    if(offset>0)container.append(button(t('Previous request','الطلب السابق'),()=>{offset--;render();},'previous'));
    if(offset+1<pending.length)container.append(button(t('Next request','الطلب التالي'),()=>{offset++;render();},'next'));
   }else container.append(node('p',t('No pending transfers.','لا توجد تحويلات معلقة.')));
  }
  const status=node('p',message|| (busy?t('Checking…','جارٍ التحقق…'):''));status.setAttribute('role','status');container.append(status);
 }
 render();return {load:()=>work(read),close(){closed=true;container.replaceChildren();}};
});
