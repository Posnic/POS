'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createBooksInstallationSetup=factory;})(globalThis,function({container,request,currentScope,language=()=> 'en'}){
 const doc=container.ownerDocument,scope=JSON.stringify(currentScope());let state='checking',busy=false,closed=false,consent=false;
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const t=(en,ar)=>language()==='ar'?ar:en;
 const text=(tag,value)=>{const node=doc.createElement(tag);node.textContent=value;return node;};
 function render(){
  if(!current())return;container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';
  container.className='border rounded p-3 mb-3';container.append(text('h4',t('Prepare this installation','تجهيز هذا التثبيت')));
  const copy={checking:['Checking saved status…','جارٍ التحقق من الحالة المحفوظة…'],unprepared:['Create a protected identity on this computer. This step does not connect a Books business or enable payment recording.','أنشئ هوية محمية على هذا الكمبيوتر. هذه الخطوة لا تربط شركة في بوكس ولا تفعّل تسجيل المدفوعات.'],prepared:['This installation is prepared. Business connection and payment recording are not enabled yet.','تم تجهيز هذا التثبيت. لم يتم تفعيل ربط الشركة أو تسجيل المدفوعات بعد.'],unknown:['The reply did not arrive. Preparation may have finished. Check the saved status before trying again.','لم يصل الرد. ربما اكتمل التجهيز. تحقق من الحالة المحفوظة قبل إعادة المحاولة.'],held:['We cannot read the protected identity. Keep the original files and contact support; do not reset the identity.','لا يمكننا قراءة الهوية المحمية. احتفظ بالملفات الأصلية وتواصل مع الدعم؛ لا تعِد تعيين الهوية.'],restart:['Restart POS, then check again. Existing requests remain with their original installation.','أعد تشغيل نقطة البيع ثم تحقق مجدداً. تبقى الطلبات الحالية مرتبطة بالتثبيت الأصلي.'],denied:['You need permission to manage branch settings.','تحتاج إلى إذن لإدارة إعدادات الفرع.']}[state];
  const status=text('p',busy?t('Checking saved status…','جارٍ التحقق من الحالة المحفوظة…'):t(...copy));status.setAttribute('role','status');status.setAttribute('aria-live','polite');container.append(status);
  let button;
  if(state==='unprepared'){
   const label=text('label',''),input=doc.createElement('input');input.type='checkbox';input.checked=consent;input.disabled=busy;input.dataset.action='consent';input.className='mr-2';
   input.onchange=()=>{if(!current()||busy)return;consent=input.checked;button.disabled=!consent;};
   label.append(input,doc.createTextNode(t('Prepare this computer for the Books connection.','جهّز هذا الكمبيوتر للاتصال ببوكس.')));container.append(label);
  }
  if(state!=='denied'){
   button=text('button',state==='unprepared'?t('Prepare installation','تجهيز التثبيت'):t('Check saved status','التحقق من الحالة المحفوظة'));button.type='button';button.className='btn btn-primary d-block mt-2';button.dataset.action=state==='unprepared'?'prepare':'check';button.disabled=busy||(state==='unprepared'&&!consent);button.onclick=()=>run(state==='unprepared');container.append(button);
  }
  container.append(text('p',t('Setup and support are online, including guided remote-desktop help.','الإعداد والدعم عبر الإنترنت، بما في ذلك المساعدة الموجّهة عبر سطح المكتب البعيد.')));
 }
 async function run(prepare=false){
  if(!current()||busy||(prepare&&(state!=='unprepared'||!consent)))return;
  busy=true;render();
  try{
   const response=await request(prepare?'POST':'GET','books-installation',prepare?{confirmed:true}:undefined);
   if(!current())return;const result=response?.type==='success'&&response.data;
   if(result?.state==='unprepared'&&!prepare)state='unprepared';
   else if(result?.state==='prepared'&&/^books-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(result.authority||''))state='prepared';
   else state=response?.code==='restart_required'?'restart':response?.code==='access_denied'?'denied':'held';
  }catch{if(current())state='unknown';}
  finally{busy=false;consent=false;render();}
 }
 return {load:()=>run(),close(){closed=true;container.replaceChildren();}};
});
