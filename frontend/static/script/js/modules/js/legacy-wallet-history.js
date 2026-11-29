'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createLegacyWalletHistory=factory;})(globalThis,function({container:host,request,currentScope,customerId,language=()=> 'en',detail=globalThis.createLegacyWalletReview}){
 const doc=host.ownerDocument,scope=JSON.stringify(currentScope()),root=doc.createElement('section');host.append(root);
 let closed=false,serial=0,viewer=null,filters={q:'',date:''},page=1;
 const t=(en,ar)=>language()==='ar'?ar:en,node=(tag,text)=>{const el=doc.createElement(tag);el.textContent=text;if(tag==='h3')el.style.cssText='font-size:20px;line-height:1.4;margin-bottom:16px';return el;};
 const current=()=>!closed&&root.isConnected&&scope===JSON.stringify(currentScope());
 root.dir=language()==='ar'?'rtl':'ltr';root.className='border rounded p-3 mb-3';root.append(node('h3',t('Saved wallet settlements','تسويات المحفظة المحفوظة')));
 const form=node('form','');form.style.cssText='display:flex;flex-wrap:wrap;gap:12px;align-items:end';
 const field=(text,ar,type)=>{const label=node('label',t(text,ar)),input=node('input','');input.type=type;input.className='form-control';label.append(input);form.append(label);return input;};
 const query=field('Sale reference or request ID','مرجع البيع أو رقم الطلب','search');query.maxLength=128;
 const date=field('Request date (UAE)','تاريخ الطلب (الإمارات)','date');
 const search=node('button',t('Search','بحث'));search.type='submit';search.className='btn btn-primary';form.append(search);
 const clear=node('button',t('Clear','مسح'));clear.type='button';clear.className='btn btn-outline-secondary';form.append(clear);root.append(form);
 const status=node('p','');status.setAttribute('role','status');root.append(status);
 const rows=node('div',''),pager=node('div',''),selected=node('div','');root.append(rows,pager,selected);
 function closeDetail(){viewer?.close();viewer=null;selected.replaceChildren();}
 async function load(next=1){
  if(!current()){root.remove();return;}const ticket=++serial;page=next;rows.replaceChildren();pager.replaceChildren();closeDetail();status.textContent=t('Checking saved requests…','جارٍ التحقق من الطلبات المحفوظة…');
  try{
   const params=new URLSearchParams({...filters,customer:customerId,page:String(page)});const reply=await request('GET','wallet-settlements?'+params);
   if(!current()){root.remove();return;}if(ticket!==serial)return;
   const data=reply?.type==='success'&&reply.data;
   if(!data||!Array.isArray(data.rows)||!Number.isInteger(data.total)||data.total<0||data.page!==page||data.pageSize!==20)throw Error('Unavailable');
   status.textContent=data.total?t('Requests: ','الطلبات: ')+data.total+t(' · newest first',' · الأحدث أولاً'):t('No saved requests match.','لا توجد طلبات محفوظة مطابقة.');
   const format=new Intl.DateTimeFormat(language()==='ar'?'ar-AE':'en-AE',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Dubai'});
   for(const item of data.rows){
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.id)||!Array.isArray(item.sales)||!Number.isFinite(Date.parse(item.requestedAt)))throw Error('Unavailable');
    const button=node('button','');
    const references=node('bdi',item.sales.map(s=>s.reference).join(', '));references.style.display='block';references.style.fontWeight='600';
    const customer=node('bdi',item.customer);customer.style.display='block';
    const requested=node('small',format.format(new Date(item.requestedAt)));requested.style.display='block';
    button.append(references,customer,requested);button.type='button';button.className='btn btn-outline-secondary d-block mb-2';button.style.cssText='width:100%;text-align:start;white-space:normal;overflow-wrap:anywhere';
    button.onclick=()=>{if(!current()){root.remove();return;}closeDetail();viewer=detail({container:selected,request,currentScope,language,requestId:item.id});viewer.load();};rows.append(button);
   }
   const nav=(label,ar,target,disabled)=>{const b=node('button',t(label,ar));b.type='button';b.className='btn btn-outline-secondary mr-2';b.disabled=disabled;b.onclick=()=>load(target);pager.append(b);};
   nav('Previous','السابق',page-1,page===1);nav('Next','التالي',page+1,page*20>=data.total);
  }catch{if(current()&&ticket===serial){rows.replaceChildren();pager.replaceChildren();status.textContent=t('Cannot read saved requests. Check the current business and branch, then search again.','تعذر قراءة الطلبات المحفوظة. تحقق من الشركة والفرع الحاليين، ثم ابحث مجدداً.');}}
 }
 form.onsubmit=e=>{e.preventDefault();filters={q:query.value.trim(),date:date.value};load(1);};clear.onclick=()=>{query.value='';date.value='';filters={q:'',date:''};load(1);};
 return {load,close(){closed=true;serial++;closeDetail();root.remove();}};
});
