'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createBooksCloudPairing=factory;})(globalThis,function({container,request,currentScope,language=()=> 'en'}){
 const doc=container.ownerDocument,scope=JSON.stringify(currentScope()),t=(a,b)=>language()==='ar'?b:a;
 let busy=false,closed=false,details=null,state='checking';
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const node=(tag,value)=>{const n=doc.createElement(tag);n.textContent=value;return n;};
 function button(label,action,id){const b=node('button',label);b.type='button';b.className='btn btn-outline-primary mt-2 mr-2';b.disabled=busy;b.dataset.action=id;b.onclick=action;return b;}
 function render(){
  if(!current())return;container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';container.className='border rounded p-3 mb-3';container.append(node('h4',t('Books cloud pairing','ربط بوكس السحابي')));
  const messages={checking:['Checking saved pairing…','جارٍ التحقق من الربط المحفوظ…'],unavailable:['Cloud pairing is unavailable on this installation. Existing POS functions remain available.','الربط السحابي غير متاح في هذا التثبيت. تبقى وظائف نقطة البيع الحالية متاحة.'],unknown:['The reply is not confirmed. Check the saved request before trying again.','لم يُؤكد الرد. تحقق من الطلب المحفوظ قبل المحاولة مجددًا.'],empty:['Paste the private invitation from your Books workspace owner.','الصق الدعوة الخاصة من مالك مساحة العمل في بوكس.'],pending:['Original invitation saved. Sending requests owner approval; no sales are transferred.','حُفظت الدعوة الأصلية. الإرسال يطلب موافقة المالك؛ ولا تُنقل المبيعات.'],awaiting_owner:['Ask the Books owner to compare the shop, branch and key fingerprint, then approve.','اطلب من مالك بوكس مقارنة المتجر والفرع وبصمة المفتاح ثم الموافقة.'],approved:['Pairing approved. Source transfer is not enabled yet.','تمت الموافقة على الربط. نقل سجلات المصدر غير مفعّل بعد.'],revoked:['The Books owner revoked this connection. The original request is retained.','ألغى مالك بوكس هذا الاتصال. تم الاحتفاظ بالطلب الأصلي.'],cancelled:['The invitation was cancelled. The original request is retained.','أُلغيت الدعوة. تم الاحتفاظ بالطلب الأصلي.'],expired:['The invitation expired. The original request is retained.','انتهت صلاحية الدعوة. تم الاحتفاظ بالطلب الأصلي.'],awaiting_submission:['Books has not saved this claim. You can send the original request.','لم يحفظ بوكس هذا الطلب. يمكنك إرسال الطلب الأصلي.']};
  const status=node('p',t(...messages[state]));status.setAttribute('role','status');container.append(status);
  if(details?.shop){for(const [label,value] of [[t('Shop','المتجر'),details.shop.licenseId],[t('Branch','الفرع'),details.shop.branchId],[t('Key fingerprint','بصمة المفتاح'),details.identity?.publicKeyHash]])if(value){const p=node('p',label+': '),b=node('bdi',value);b.style.overflowWrap='anywhere';p.append(b);container.append(p);}}
  if(state==='empty'){
   const label=node('label',t('Private invitation','الدعوة الخاصة')),input=node('textarea','');input.className='form-control';input.dir='ltr';input.rows=4;input.maxLength=2048;input.dataset.action='invitation';label.append(input);container.append(label);
   const consent=node('label',''),check=node('input','');check.type='checkbox';check.className='mr-2';consent.append(check,doc.createTextNode(t('Use this shop and branch for this invitation.','استخدام هذا المتجر والفرع لهذه الدعوة.')));container.append(consent);
   const save=button(t('Save invitation','حفظ الدعوة'),()=>{if(!current()||!check.checked)return;let invitation;try{invitation=JSON.parse(input.value);}catch{status.textContent=t('Paste the complete invitation from Books.','الصق الدعوة كاملة من بوكس.');return;}void run('prepare',{confirmed:true,invitation});},'prepare');save.disabled=true;check.onchange=()=>{save.disabled=busy||!check.checked;};container.append(save);
  }
  if(['pending','awaiting_submission'].includes(state))container.append(button(t('Send original request','إرسال الطلب الأصلي'),()=>run('submit',{confirmed:true}),'submit'));
  if(!['empty','unavailable','checking'].includes(state))container.append(button(t('Check with Books','التحقق مع بوكس'),()=>run('check',{confirmed:true}),'remote'));
  if(['cancelled','expired','revoked'].includes(state)&&details?.request?.commandId){
   const label=node('label',''),consent=node('input','');consent.type='checkbox';
   label.append(consent,doc.createTextNode(t('Keep the original and start another invitation.','الاحتفاظ بالأصل وبدء دعوة أخرى.')));container.append(label);
   const replace=button(t('Check and start another','التحقق وبدء دعوة أخرى'),()=>{if(consent.checked)void run('retire',{confirmed:true,commandId:details.request.commandId});},'retire');
   replace.disabled=true;consent.onchange=()=>{replace.disabled=busy||!consent.checked;};container.append(replace);
  }
  container.append(button(t('Read saved local request','قراءة الطلب المحلي المحفوظ'),()=>run(),'local'));
 }
 async function run(action,body){
  if(!current()||busy)return;busy=true;render();
  try{
   const result=await request(action?'POST':'GET','books-pairing'+(action?'/'+action:''),body);if(!current())return;
   if(result?.type!=='success'){state=action?'unknown':'unavailable';return;}
   if(!action||action==='prepare'||action==='retire'){
    const saved=action?await request('GET','books-pairing'):result;if(!current())return;
    if(saved?.type!=='success'||!saved.data?.request||!['empty','pending','awaiting_owner'].includes(saved.data.request.status))throw Error();
    details=saved.data;state=details.request.status;
   }else{if(!['awaiting_owner','awaiting_submission','approved','revoked','cancelled','expired'].includes(result.data?.status))throw Error();state=result.data.status;}
  }catch{if(current())state='unknown';}finally{busy=false;render();}
 }
 return {load:()=>run(),close(){closed=true;container.replaceChildren();}};
});
