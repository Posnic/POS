'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createBooksTransfers=factory;})(globalThis,function({container,request,currentScope,language=()=> 'en',canBackup=()=>false}){
 const doc=container.ownerDocument,scope=JSON.stringify(currentScope()),t=(en,ar)=>language()==='ar'?ar:en;
 let recovery=null,recoveryOpen=false,recoveryComparison=null,pendingSelection=null,pendingMessage="";
 let backupOpen=false,backupMode='export';
 let evidenceMode='export',retention=null,retentionOpen=false;
 let closed=false,busy=false,rows=null,message='',offset=0,capacity=null,capacityUnavailable=false;
 const current=()=>!closed&&container.isConnected&&JSON.stringify(currentScope())===scope;
 const node=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};
 function button(label,action,id){const b=node('button',label);b.type='button';b.className='btn btn-outline-primary mr-2 mt-2';b.disabled=busy;b.dataset.action=id;b.onclick=action;return b;}
 async function readCapacity(){
  capacity=null;capacityUnavailable=false;
  try{const result=await request('GET','books-pairing/source-capacity');if(!current())return;
   const c=result?.data,integer=n=>Number.isSafeInteger(n)&&n>=0;
   if(result?.type!=='success'||!c||!['originals','pending','storedBytes','reservedReceiptBytes'].every(k=>integer(c[k]))||c.pending>c.originals||!c.limits||!['originals','bytes','originalBytes','receiptBytes'].every(k=>integer(c.limits[k])&&c.limits[k]>0)||c.reservedReceiptBytes!==c.pending*c.limits.receiptBytes)throw Error();capacity=c;
  }catch{if(current())capacityUnavailable=true;}
 }
 async function read(){
  retention=null;
  capacity=null;capacityUnavailable=false;
  const result=await request('GET','books-pairing/source-queue');if(!current())return;
  if(result?.type!=='success'||!Array.isArray(result.data)||result.data.length>1000)throw Error();
  const ids=new Set();for(const r of result.data){if(!r||typeof r.id!=='string'||! /^[a-f0-9]{64}$/.test(r.id)||ids.has(r.id)||!['pending','received'].includes(r.state)||!['objectId','string'].includes(r.sourceId?.kind)||typeof r.sourceId.value!=='string'||typeof r.connectionId!=='string'||typeof r.revision!=='string'||(r.state==='received'&&!r.receipt))throw Error();ids.add(r.id);}
  rows=result.data;offset=Math.min(offset,Math.max(0,rows.filter(r=>r.state==='pending').length-1));
 }
 async function work(action){if(!current()||busy)return;busy=true;message='';render();try{await action();}catch{if(current()){rows=null;message=t('The result is not confirmed. Read the saved queue before trying again.','لم تُؤكد النتيجة. اقرأ قائمة الطلبات المحفوظة قبل المحاولة مجددًا.');}}finally{busy=false;render();}}
 function recoveryCommand(){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;const h=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);}
 function pendingRecoveryPanel(){
  const panel=node('section','');panel.dataset.role='recovery-pending';
  const pending=recoveryComparison.connections.flatMap(row=>(row.pending||[]).map(item=>({...item,shop:row.shop,workspaceId:row.workspaceId})));
  if(!pending.length)return panel;
  panel.append(node('h3',t('Check pending transfers','التحقق من التحويلات المعلقة')),node('p',t('Choose an original request from this backup. Nothing is sent again.','اختر طلبًا أصليًا من هذه النسخة. لن يُعاد إرسال شيء.')));
  const form=node('form',''),select=node('select',''),selectLabel=node('label',t('Pending transfer','التحويل المعلق'));select.name='transfer';select.className='form-control';select.disabled=busy;selectLabel.className='d-block';
  pending.forEach((row,index)=>{const option=node('option',row.sourceId.value+' · '+row.workspaceId);option.value=String(index);select.append(option);});select.value=String(Math.max(0,pending.findIndex(row=>row.shop+row.id===pendingSelection)));select.onchange=()=>{const row=pending[Number(select.value)];pendingSelection=row.shop+row.id;pendingMessage='';render();};selectLabel.append(select);form.append(selectLabel);
  const label=node('label',t('Backup password','كلمة مرور النسخة')),password=node('input','');label.className='d-block';password.name='password';password.type='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.disabled=busy;password.className='form-control';label.append(password);form.append(label);
  const confirmLabel=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.required=true;confirmed.disabled=busy;confirmLabel.className='d-flex my-3';confirmLabel.style.gap='8px';confirmLabel.style.alignItems='baseline';confirmLabel.append(confirmed,doc.createTextNode(t('Check this request using my owner access.','التحقق من هذا الطلب باستخدام صلاحياتي كمالك.')));form.append(confirmLabel);
  const action=node('button',t('Check saved result','التحقق من النتيجة المحفوظة'));action.type='submit';action.className='btn btn-outline-primary';action.disabled=true;confirmed.onchange=()=>{action.disabled=busy||!confirmed.checked;};form.append(action);
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy||!canBackup()||!confirmed.checked||password.value.length<12)return;
   const row=pending[Number(select.value)],bundleHash=recovery.bundleHash,passphrase=password.value;if(!row)return;pendingSelection=row.shop+row.id;pendingMessage='';password.value='';confirmed.checked=false;recoveryOpen=true;
   void work(async()=>{try{const response=await request('POST','books-pairing/connector-recovery/check-pending',{confirmed:true,bundleHash,shop:row.shop,id:row.id,passphrase});if(!current())return;
    const saved=response?.data;if(response?.type!=='success'||saved?.state!=='pending_checked_held'||saved.bundleHash!==bundleHash||saved.shop!==row.shop||saved.id!==row.id||!['receipt_found','request_not_received'].includes(saved.result?.state))throw Error();
    pendingMessage=saved.result.state==='receipt_found'?t('Receipt verified and saved. Recovery stays paused; no transfer was resent.','تم التحقق من الإيصال وحفظه. تبقى الاستعادة متوقفة؛ لم يُعد إرسال أي تحويل.'):t('Books has no receipt for this exact request. Result saved for review; recovery stays paused.','لا يوجد لدى بوكس إيصال لهذا الطلب المحدد. حُفظت النتيجة للمراجعة؛ تبقى الاستعادة متوقفة.');
   }catch{if(current())pendingMessage=t('Result not confirmed. Check the same transfer again to verify the saved result.','لم تتأكد النتيجة. تحقق من التحويل نفسه مجددًا للتحقق من النتيجة المحفوظة.');}});
  };const result=node('p',pendingMessage);result.setAttribute('role','status');panel.append(form,result,node('p',t('A missing request does not prove the sale was never received under another request.','عدم وجود هذا الطلب لا يثبت أن البيع لم يُستلم ضمن طلب آخر.')));return panel;
 }
 function recoveryPanel(){
  const panel=node('details','');panel.dataset.role='connector-recovery';panel.open=recoveryOpen;panel.ontoggle=()=>{recoveryOpen=panel.open;};
  const heading=node('summary',t('Recover Books connection','استعادة اتصال بوكس'));heading.id='books_connector_recovery';panel.append(heading);
  panel.append(node('p',t('Review your connector backup or check a saved recovery. The separate copy stays paused; your current POS profile is unchanged.','راجع نسخة الموصل أو تحقق من استعادة محفوظة. تبقى النسخة المنفصلة متوقفة ولا يتغير ملف نقطة البيع الحالي.')));
  const completed=recovery?.recovery?.state==='prepared_held';
  if(recovery)panel.append(node('p',t('Branches reviewed: ','الفروع التي تمت مراجعتها: ')+recovery.shops.length));
  if(completed)panel.append(node('p',t('Recovery copy verified and paused. Owner and server checks are still required before activation.','تم التحقق من نسخة الاستعادة وهي متوقفة. لا تزال فحوص المالك والخادم مطلوبة قبل التفعيل.')));
  if(completed){
   panel.append(button(t('Sign in as Books owner','تسجيل الدخول كمالك بوكس'),()=>{if(!canBackup())return;recoveryComparison=null;pendingMessage='';pendingSelection=null;void work(async()=>{try{const response=await request('POST','books-pairing/connector-recovery/owner',{confirmed:true,language:language()==='ar'?'ar':'en'});if(!current())return;if(response?.type!=='success'||response.data?.state!=='owner_window_open')throw Error();message=t('Sign in in the Books window, then return here. Keep that window open while checking.','سجّل الدخول في نافذة بوكس ثم عد إلى هنا. أبقِ النافذة مفتوحة أثناء الفحص.');}catch{if(current())message=t('Owner sign-in could not be opened. Check your access and try again.','تعذر فتح تسجيل دخول المالك. تحقق من صلاحيتك وحاول مجددًا.');}});},'recovery-owner'));
   panel.append(node('p',t('Closing the Books window clears this recovery session.','إغلاق نافذة بوكس يمسح جلسة الاستعادة.')));
  }
  if(recoveryComparison){const reasons={connections_missing_from_backup:t('Connections are missing from this backup.','توجد اتصالات غير موجودة في هذه النسخة.'),active_replacement:t('A replacement connection is still active.','لا يزال اتصال بديل نشطًا.'),pending_pairing_approval:t('A replacement is awaiting owner approval.','ينتظر اتصال بديل موافقة المالك.'),receipt_history_mismatch:t('Saved receipts do not match Books records.','لا تتطابق الإيصالات المحفوظة مع سجلات بوكس.'),pending_originals:t('Pending transfers need their saved results checked.','تحتاج التحويلات المعلقة إلى التحقق من نتائجها المحفوظة.')};
   const result=node('section','');result.dataset.role='recovery-comparison';result.append(node('p',recoveryComparison.matched?t('Records match this check. Recovery remains paused; activation checks are still required.','تتطابق السجلات في هذا الفحص. تبقى الاستعادة متوقفة وتظل فحوص التفعيل مطلوبة.'):t('Recovery remains paused. Review these differences:','تبقى الاستعادة متوقفة. راجع هذه الاختلافات:')));for(const reason of new Set(recoveryComparison.connections.flatMap(row=>row.reasons)))result.append(node('p',reasons[reason]));panel.append(result,pendingRecoveryPanel());
  }
  const form=node('form',''),label=node('label',t('Backup password','كلمة مرور النسخة')),password=node('input','');label.className='d-block';password.type='password';password.name='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.className='form-control';password.disabled=busy;label.append(password);form.append(label);
  const confirmLabel=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.required=true;confirmed.disabled=busy;confirmLabel.className='d-flex my-3';confirmLabel.style.gap='8px';confirmLabel.style.alignItems='baseline';confirmLabel.append(confirmed,doc.createTextNode(recovery&&!completed?t('Keep collection and sending off for every restored branch. Preserve original requests as evidence.','إبقاء الجمع والإرسال متوقفين لكل الفروع المستعادة. الاحتفاظ بالطلبات الأصلية كدليل.'):t('Review this backup using my owner access.','مراجعة هذه النسخة باستخدام صلاحياتي كمالك.')));form.append(confirmLabel);
  const action=node('button',completed?t('Compare with Books records','المقارنة مع سجلات بوكس'):recovery?t('Prepare paused copy','تجهيز نسخة متوقفة'):t('Choose backup and review','اختيار النسخة ومراجعتها'));action.type='submit';action.className='btn btn-outline-primary mt-2';action.disabled=true;confirmed.onchange=()=>{action.disabled=busy||!confirmed.checked;};form.append(action);
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy||!canBackup()||!confirmed.checked||password.value.length<12)return;
   const original=recovery,comparing=completed,passphrase=password.value;recoveryComparison=null;pendingMessage='';pendingSelection=null;password.value='';confirmed.checked=false;recoveryOpen=true;
   void work(async()=>{try{
    const body=comparing?{confirmed:true,passphrase,bundleHash:original.bundleHash}:original?{confirmed:true,passphrase,bundleHash:original.bundleHash,reviewHash:original.reviewHash,commandId:original.commandId}:{confirmed:true,passphrase};
    const result=await request('POST','books-pairing/connector-recovery/'+(comparing?'compare':original?'prepare':'review'),body);if(!current())return;if(result?.type!=='success')throw Error();const value=result.data;
    if(comparing){const reasons=['connections_missing_from_backup','active_replacement','pending_pairing_approval','receipt_history_mismatch','pending_originals'];if(value?.state!=='comparison_held'||value.bundleHash!==original.bundleHash||typeof value.matched!=='boolean'||!Array.isArray(value.connections)||!value.connections.length||!value.connections.every(row=>Array.isArray(row.reasons)&&row.reasons.every(reason=>reasons.includes(reason))&&typeof row.shop==='string'&&/^[a-f0-9]{64}$/.test(row.shop)&&typeof row.workspaceId==='string'&&Array.isArray(row.pending)&&row.pending.every(item=>/^[a-f0-9]{64}$/.test(item?.id)&&/^[a-f0-9]{64}$/.test(item?.revision)&&['objectId','string'].includes(item?.sourceId?.kind)&&typeof item.sourceId.value==='string'))||value.matched!==value.connections.every(row=>row.reasons.length===0))throw Error();recoveryComparison=value;return;}
    if(value?.state==='cancelled'){recovery=null;message=t('Cancelled. No recovery prepared by this request.','تم الإلغاء. لم يجهز هذا الطلب استعادة.');return;}
    const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
    const prepared=(v,bundle)=>v?.state==='prepared_held'&&v.sourceBundleHash===bundle&&hex(v.manifestHash)&&uuid(v.choiceCommandId)&&Number.isSafeInteger(v.shops)&&v.shops>0&&Number.isSafeInteger(v.files)&&v.files>0;
    if(original){if(!prepared(value,original.bundleHash)||value.choiceCommandId!==original.commandId||value.shops!==original.shops.length)throw Error();recovery={...original,recovery:value};}
    else{if(value?.state!=='reviewed'||!hex(value.bundleHash)||!hex(value.reviewHash)||!Array.isArray(value.shops)||!value.shops.length||value.shops.length>1000||!value.shops.every(row=>hex(row?.shop))||new Set(value.shops.map(row=>row.shop)).size!==value.shops.length)throw Error();
     const saved=value.recovery;if(saved!==null&&!(saved?.state==='choice_saved'&&uuid(saved.commandId))&&!(prepared(saved,value.bundleHash)&&saved.shops===value.shops.length))throw Error();
     recovery={...value,commandId:saved?.commandId||saved?.choiceCommandId||recoveryCommand()};
    }
   }catch{if(current()){recovery=null;message=t('Recovery is not confirmed. Choose the same backup again to check its saved result. Keep the original installation and files.','لم يتم تأكيد الاستعادة. اختر النسخة نفسها مجددًا للتحقق من النتيجة المحفوظة. احتفظ بالتثبيت والملفات الأصلية.');}}});
  };if(completed&&recoveryComparison){const repeat=node('details','');repeat.append(node('summary',t('Compare backup again','مقارنة النسخة مجددًا')),form);panel.append(repeat);}else panel.append(form);if(recovery)panel.append(button(t('Review a backup again','مراجعة نسخة مجددًا'),()=>{recovery=null;recoveryComparison=null;render();},'recovery-review-again'));return panel;
 }
 function backupPanel(){
  const panel=node('details','');panel.dataset.role='connector-backup';panel.open=backupOpen;panel.ontoggle=()=>{backupOpen=panel.open;};
  const heading=node('summary',t('Save connector backup','حفظ نسخة احتياطية للموصل'));heading.id='books_connector_backup';panel.append(heading);
  panel.append(node('p',t('Includes the connector identity and records for all connected branches in the current POS shop profile. Owner access must cover every shop. Before saving, stop automatic collection and sending. Your POS database needs its own backup.','يشمل هوية الموصل وسجلات جميع الفروع المتصلة في ملف متجر نقطة البيع الحالي. يجب أن تغطي صلاحية المالك كل متجر. قبل الحفظ، أوقف الجمع والإرسال التلقائيين. تحتاج قاعدة بيانات نقطة البيع إلى نسخة منفصلة.')));
  const form=node('form',''),modeLabel=node('label',t('Backup action','إجراء النسخة')),mode=node('select','');mode.name='operation';mode.disabled=busy;mode.className='form-control';modeLabel.className='d-block';
  for(const [value,en,ar] of [['export','Save new backup','حفظ نسخة جديدة'],['check','Check saved backup','التحقق من النسخة المحفوظة']]){const option=node('option',t(en,ar));option.value=value;mode.append(option);}mode.value=backupMode;modeLabel.append(mode);form.append(modeLabel);
  mode.onchange=()=>{backupMode=mode.value;backupOpen=true;render();};
  const field=(name,title)=>{const label=node('label',title),input=node('input','');label.className='d-block';input.name=name;input.type='password';input.autocomplete='new-password';input.required=true;input.minLength=12;input.maxLength=256;input.className='form-control';input.disabled=busy;label.append(input);form.append(label);return input;};
  const password=field('password',t('Backup password · at least 12 characters','كلمة مرور النسخة · 12 حرفًا على الأقل')),repeat=field('repeat',t('Repeat password','تأكيد كلمة المرور'));
  if(backupMode==='check'){repeat.required=false;repeat.parentElement.remove();}
  const label=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.required=true;confirmed.disabled=busy;label.className='d-flex my-3';label.style.gap='8px';label.style.alignItems='baseline';label.append(confirmed,doc.createTextNode(t('I will keep this file and its password safely.','سأحتفظ بهذا الملف وكلمة مروره بأمان.')));form.append(label);
  const action=node('button',backupMode==='check'?t('Choose saved backup and check','اختيار النسخة المحفوظة والتحقق منها'):t('Choose file and save backup','اختيار الملف وحفظ النسخة'));action.type='submit';action.className='btn btn-outline-primary mt-2';action.disabled=busy;form.append(action);
  password.oninput=repeat.oninput=()=>repeat.setCustomValidity('');
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy||!canBackup()||!confirmed.checked)return;
   if(password.value.length<12||backupMode==='export'&&password.value!==repeat.value){repeat.setCustomValidity(t('Passwords must match and contain at least 12 characters.','يجب أن تتطابق كلمتا المرور وأن تتكونا من 12 حرفًا على الأقل.'));repeat.reportValidity();return;}
   const passphrase=password.value,checking=backupMode==='check';password.value='';repeat.value='';confirmed.checked=false;backupOpen=true;
   void work(async()=>{try{
    const result=await request('POST','books-pairing/connector-backup/'+(checking?'check':'export'),{confirmed:true,passphrase});if(!current())return;
    if(result?.type!=='success')throw Error();const value=result.data;if(value?.state==='cancelled'){message=t('Cancelled. No backup saved.','تم الإلغاء. لم يتم حفظ نسخة.');return;}
    if(value?.state!=='verified'||!['files','shops','bytes'].every(k=>Number.isSafeInteger(value[k])&&value[k]>0)||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256))throw Error();
    message=(checking?t('Saved backup verified. Shops: ','تم التحقق من النسخة المحفوظة. المتاجر: '):t('Backup saved, reopened and verified. Shops: ','تم حفظ النسخة وإعادة فتحها والتحقق منها. المتاجر: '))+value.shops+t('. Keep this file and password safely.','. احتفظ بالملف وكلمة المرور بأمان.');
   }catch{if(current())message=checking?t('The saved backup could not be verified. Check the file, password and owner access for every included shop. Nothing was restored.','تعذر التحقق من النسخة المحفوظة. تحقق من الملف وكلمة المرور وصلاحية المالك لكل متجر مشمول. لم تتم استعادة شيء.'):t('Backup is not confirmed. Check owner access for every shop and stop collection and sending. A file may exist; it will not be overwritten. Keep the original installation.','لم يتم تأكيد النسخة. تحقق من صلاحية المالك لكل متجر وأوقف الجمع والإرسال. قد يوجد ملف ولن تتم الكتابة فوقه. احتفظ بالتثبيت الأصلي.');}});
  };panel.append(form);
  const scopeDetails=node('details',''),scopeHeading=node('summary',t('Confirm an older connection for backups','تأكيد اتصال قديم للنسخ الاحتياطي'));scopeHeading.id='books_backup_scope';scopeDetails.append(scopeHeading,node('p',t('Check the shop and branch selected in POS. Confirming records their scope without changing the original pairing or transfers.','تحقق من المتجر والفرع المحددين في نقطة البيع. يسجل التأكيد نطاقهما دون تغيير الاقتران الأصلي أو التحويلات.')));
  const scopeLabel=node('label',''),scopeConfirmed=node('input','');scopeConfirmed.type='checkbox';scopeConfirmed.disabled=busy;scopeLabel.className='d-flex my-3';scopeLabel.style.gap='8px';scopeLabel.append(scopeConfirmed,doc.createTextNode(t('I am the owner and have selected the correct shop and branch.','أنا المالك وقد حددت المتجر والفرع الصحيحين.')));
  const confirmScope=button(t('Confirm selected shop','تأكيد المتجر المحدد'),()=>{if(!current()||busy||!canBackup()||!scopeConfirmed.checked)return;scopeConfirmed.checked=false;backupOpen=true;void work(async()=>{try{const result=await request('POST','books-pairing/connector-backup/confirm-scope',{confirmed:true});if(!current())return;if(result?.type!=='success'||result.data?.state!=='confirmed')throw Error();message=t('Selected shop confirmed for backups. Original pairing unchanged.','تم تأكيد المتجر المحدد للنسخ الاحتياطي. الاقتران الأصلي دون تغيير.');}catch{if(current())message=t('Shop confirmation is not complete. Check owner access and the original connection, then try again.','لم يكتمل تأكيد المتجر. تحقق من صلاحية المالك والاتصال الأصلي ثم حاول مجددًا.');}});},'backup-confirm-scope');confirmScope.disabled=true;scopeConfirmed.onchange=()=>{confirmScope.disabled=busy||!scopeConfirmed.checked;};scopeDetails.append(scopeLabel,confirmScope);panel.append(scopeDetails);return panel;
 }
 function retentionPanel(){
  const panel=node('details','');panel.dataset.role='retention';panel.open=retentionOpen;panel.ontoggle=()=>{retentionOpen=panel.open;};
  const heading=node('summary',t('Review queue retention','مراجعة الاحتفاظ بالقائمة'));heading.id='books_transfer_retention';panel.append(heading);
  panel.append(node('p',t('Turn off automatic collection and sending first. Choose a verified archive. Pending originals stay here. Keep the archive, password and installation identity safely.','أوقف الجمع والإرسال التلقائيين أولًا. اختر أرشيفًا تم التحقق منه. تبقى الأصول المعلقة هنا. احتفظ بالأرشيف وكلمة المرور وهوية التثبيت بأمان.')));
  const form=node('form',''),label=node('label',t('Archive password','كلمة مرور الأرشيف')),password=node('input','');password.type='password';password.name='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.className='form-control';password.disabled=busy;label.className='d-block';label.append(password);form.append(label);
  const pending=retention?.recovery.filter(row=>row.state==='cleanup_pending')||[],ids=pending.length?pending.slice(0,20).map(row=>row.id):retention?.eligible.map(row=>row.id)||[];
  if(retention){panel.append(node('p',t('Ready for cleanup: ','جاهزة للتنظيف: ')+retention.eligible.length+' · '+t('Pending originals kept: ','الأصول المعلقة المحفوظة: ')+retention.pendingKept),node('p',t('Not covered by received archive evidence: ','غير مشمولة بأدلة أرشيف مستلمة: ')+(retention.missingFromArchive+retention.archivePending)),node('p',t('Unfinished cleanup: ','تنظيف غير مكتمل: ')+pending.length+' · '+t('Already retained in archive: ','محفوظة في الأرشيف بالفعل: ')+retention.recovery.filter(row=>row.state==='retained_in_archive').length));}
  const consentLabel=node('label',''),consent=node('input','');consent.type='checkbox';consent.name='confirmed';consent.disabled=busy;consentLabel.className='d-flex my-3';consentLabel.style.gap='8px';consentLabel.style.alignItems='baseline';consentLabel.append(consent,doc.createTextNode(t('I have checked the archive and can keep it safely. Remove only the reviewed received copies from this queue.','تحققت من الأرشيف ويمكنني الاحتفاظ به بأمان. أزل فقط النسخ المستلمة التي تمت مراجعتها من هذه القائمة.')));
  if(retention&&ids.length)form.append(consentLabel);
  const action=node('button',retention?(pending.length?t('Finish reviewed cleanup','إكمال التنظيف المُراجع'):t('Confirm reviewed cleanup','تأكيد التنظيف المُراجع')):t('Choose archive and review','اختيار الأرشيف ومراجعته'));action.type='submit';action.className='btn btn-outline-primary mt-2';action.disabled=busy||!!retention;form.append(action);consent.onchange=()=>{action.disabled=busy||!ids.length||!consent.checked;};
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy||password.value.length<12||retention&&(!ids.length||!consent.checked))return;
   const original=retention,passphrase=password.value;password.value='';retentionOpen=true;
   void work(async()=>{try{
    const operation=original?(pending.length?'resume':'apply'):'review',body=original?{confirmed:true,passphrase,archiveHash:original.archiveHash,...(pending.length?{ids}:{reviewHash:original.reviewHash})}:{confirmed:true,passphrase};
    const result=await request('POST','books-pairing/source-retention/'+operation,body);if(!current())return;
    if(result?.type!=='success')throw Error();const value=result.data;if(value?.state==='cancelled'){message=t('Cancelled. No cleanup performed by this request.','تم الإلغاء. لم ينفذ هذا الطلب أي تنظيف.');return;}
    const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),unique=list=>Array.isArray(list)&&list.length<=1000&&list.every(r=>hex(r?.id))&&new Set(list.map(r=>r.id)).size===list.length;
    if(!original){if(value?.state!=='reviewed'||!hex(value.archiveHash)||!hex(value.reviewHash)||!unique(value.eligible)||!unique(value.recovery)||value.recovery.some(r=>!['cleanup_pending','retained_in_archive'].includes(r.state))||!['pendingKept','missingFromArchive','archivePending'].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=1000))throw Error();retention=value;return;}
    if(value?.state!=='retained'||value.archiveHash!==original.archiveHash||operation==='apply'&&value.reviewHash!==original.reviewHash||!Array.isArray(value.ids)||JSON.stringify([...value.ids].sort())!==JSON.stringify([...ids].sort()))throw Error();
    retention=null;await read();message=t('Reviewed cleanup confirmed. Pending originals remain. Reopen the archive to check its saved retention status.','تم تأكيد التنظيف المُراجع. تبقى الأصول المعلقة. أعد فتح الأرشيف للتحقق من حالة الاحتفاظ المحفوظة.');
   }catch{if(current()){retention=null;message=t('Cleanup is not confirmed. Reopen the same archive to review saved results and unfinished cleanup. Do not delete files manually.','لم يتم تأكيد التنظيف. أعد فتح الأرشيف نفسه لمراجعة النتائج المحفوظة والتنظيف غير المكتمل. لا تحذف الملفات يدويًا.');}}});
  };
  panel.append(form);if(retention)panel.append(button(t('Review archive again','مراجعة الأرشيف مجددًا'),()=>{retention=null;render();},'retention-review-again'));
  return panel;
 }
 function render(){
  if(!current())return;container.replaceChildren();container.dir=language()==='ar'?'rtl':'ltr';container.style.textAlign=language()==='ar'?'right':'left';container.style.overflowWrap='anywhere';container.className='border rounded p-3 mb-3';container.append(node('h4',t('Books transfers','التحويلات إلى بوكس')),node('p',t('Sending originals to Books creates no accounting entries.','إرسال الأصول إلى بوكس لا يُنشئ قيودًا محاسبية.')));
  container.append(button(t('Read saved queue','قراءة قائمة الطلبات المحفوظة'),()=>work(read),'refresh'));
  const storageButton=button(t('Check transfer storage','التحقق من تخزين التحويلات'),()=>work(readCapacity),'capacity');storageButton.id='books_transfer_capacity';container.append(storageButton);
  if(capacity){const format=new Intl.NumberFormat(language()==='ar'?'ar-AE':'en-AE',{maximumFractionDigits:1}),size=n=>n>0&&n<1048576?format.format(n/1024)+' KiB':format.format(n/1048576)+' MiB';
   const info=node('section','');info.dataset.role='capacity';info.append(node('h5',t('Transfer storage','تخزين التحويلات')),node('p',t('Retained originals: ','الأصول المحتفظ بها: ')+format.format(capacity.originals)+' / '+format.format(capacity.limits.originals)),node('p',t('Stored size: ','الحجم المخزّن: ')+size(capacity.storedBytes)+' / '+size(capacity.limits.bytes)),node('p',t('Reserved for receipts: ','مساحة محجوزة للإيصالات: ')+size(capacity.reservedReceiptBytes)));
   const full=capacity.originals>=capacity.limits.originals||capacity.storedBytes+capacity.reservedReceiptBytes+capacity.limits.receiptBytes>=capacity.limits.bytes;
   info.append(node('p',full?t('New collection is at its limit. Originals are kept. Pending transfers can still be attempted.','بلغ جمع الأصول الجديدة الحد الأقصى. يتم الاحتفاظ بالأصول. لا يزال بإمكانك محاولة إرسال الطلبات المعلقة.'):t('Space is available within the queue allowance. This does not measure free disk space; a large original may still need more room.','تتوفر مساحة ضمن الحد المخصص للقائمة. هذا لا يقيس المساحة الحرة على القرص؛ وقد يحتاج أصل كبير إلى مساحة إضافية.')));container.append(info);
  }else if(capacityUnavailable)container.append(node('p',t('Storage could not be confirmed. Check again; saved originals are kept.','تعذر تأكيد التخزين. تحقق مجددًا؛ يتم الاحتفاظ بالأصول المحفوظة.')));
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
  const exportPanel=node('details','');exportPanel.dataset.role='export';
  const exportHeading=node('summary',t('Save transfer evidence','حفظ أدلة التحويلات'));exportHeading.id='books_transfer_export';exportPanel.append(exportHeading);
  exportPanel.append(node('p',t('Save an encrypted copy of originals and receipts. This does not free queue space or replace a full backup. Keep the password and this installation identity safely.','احفظ نسخة مشفرة من الأصول والإيصالات. لا يحرر ذلك مساحة القائمة ولا يحل محل النسخة الاحتياطية الكاملة. احتفظ بكلمة المرور وهوية هذا التثبيت بأمان.')));
  const form=node('form','');const modeLabel=node('label',t('Evidence action','إجراء الأدلة')),mode=node('select','');mode.name='operation';mode.className='form-control';mode.disabled=busy;
  for(const [value,title] of [['export',t('Save new evidence','حفظ أدلة جديدة')],['check',t('Check saved evidence','التحقق من الأدلة المحفوظة')]]){const option=node('option',title);option.value=value;mode.append(option);}mode.value=evidenceMode;modeLabel.className='d-block';modeLabel.append(mode);form.append(modeLabel);
  const passwordField=(name,title)=>{const label=node('label',title),input=node('input','');input.type='password';input.name=name;input.minLength=12;input.maxLength=256;input.required=true;input.autocomplete='new-password';input.className='form-control';input.disabled=busy;label.className='d-block';label.append(input);form.append(label);return input;};
  const password=passwordField('password',t('Archive password (at least 12 characters)','كلمة مرور الأرشيف (12 حرفًا على الأقل)'));
  const repeat=passwordField('repeat',t('Repeat password','تأكيد كلمة المرور'));
  const save=node('button',evidenceMode==='check'?t('Choose saved file and check','اختيار الملف المحفوظ والتحقق منه'):t('Choose file and save','اختيار الملف وحفظه'));save.type='submit';save.className='btn btn-outline-primary mt-2';save.disabled=busy;form.append(save);
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy)return;
   if(password.value.length<12||password.value!==repeat.value){repeat.setCustomValidity(t('Passwords must match and contain at least 12 characters.','يجب أن تتطابق كلمتا المرور وأن تتكونا من 12 حرفًا على الأقل.'));repeat.reportValidity();return;}
   const passphrase=password.value,checking=mode.value==='check';password.value='';repeat.value='';
   void work(async()=>{
    try{const result=await request('POST','books-pairing/source-evidence/'+(checking?'check':'export'),{confirmed:true,passphrase});if(!current())return;
     if(result?.type!=='success')throw Error();const value=result.data;
     if(value?.state==='cancelled'){message=t('Cancelled. No file saved.','تم الإلغاء. لم يتم حفظ ملف.');return;}
     if(value?.state!=='verified'||!Number.isSafeInteger(value.originals)||value.originals<0||!Number.isSafeInteger(value.pending)||value.pending<0||value.pending>value.originals||!Number.isSafeInteger(value.bytes)||value.bytes<1||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256))throw Error();
     message=checking?t('Selected evidence verified. Historical originals: ','تم التحقق من الأدلة المحددة. الأصول التاريخية: ')+value.originals+t('. Queue unchanged.','. القائمة دون تغيير.'):t('Saved file reopened and verified. Originals: ','تمت إعادة فتح الملف المحفوظ والتحقق منه. الأصول: ')+value.originals+t('. Queue unchanged.','. القائمة دون تغيير.');
    }catch{if(current())message=checking?t('This file could not be verified. Check the password, file and original installation. Queue unchanged.','تعذر التحقق من هذا الملف. تحقق من كلمة المرور والملف والتثبيت الأصلي. القائمة دون تغيير.'):t('The export could not be confirmed. Keep the queue unchanged and do not rely on the selected file. A saved file may exist; it will not be overwritten.','تعذر تأكيد التصدير. احتفظ بالقائمة دون تغيير ولا تعتمد على الملف المحدد. قد يوجد ملف محفوظ ولن تتم الكتابة فوقه.');}
   });
  };
  mode.onchange=()=>{evidenceMode=mode.value;save.textContent=mode.value==='check'?t('Choose saved file and check','اختيار الملف المحفوظ والتحقق منه'):t('Choose file and save','اختيار الملف وحفظه');};
  repeat.oninput=()=>repeat.setCustomValidity('');password.oninput=()=>repeat.setCustomValidity('');
  exportPanel.append(form);container.append(exportPanel);
  container.append(retentionPanel());
  if(canBackup())container.append(backupPanel(),recoveryPanel());
  const status=node('p',message|| (busy?t('Checking…','جارٍ التحقق…'):''));status.setAttribute('role','status');container.append(status);
 }
 render();return {load:()=>work(read),close(){closed=true;container.replaceChildren();}};
});
