'use strict';
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory;else root.createBooksTransfers=factory;})(globalThis,function({container,request,currentScope,language=()=> 'en',canBackup=()=>false}){
 const doc=container.ownerDocument,scope=JSON.stringify(currentScope()),t=(en,ar)=>language()==='ar'?ar:en;
 let recovery=null,recoveryOpen=false,recoveryComparison=null,pendingSelection=null,pendingMessage="";
 let reconcileMode='prepare',reconcileMessage='',reconcileResult=null,reconcileOpen=false;
 let replacementReview=null,replacementSelection=0,replacementState=null,replacementMessage='',preparedBranches=new Set(),replacementResume=false;
 let approvalReview=null,approvalOutcome=null,approvalMessage='';
 let activation=null,coverageReview=null,coverageSaved=null,coverageMessage='',coverageCommand=null,coverageUnknown=false,coverageKey=null;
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
 function activationPanel(){
  const saved=coverageSaved,panel=node('section','');
  panel.dataset.role='recovery-activation';
  panel.append(node('h3',t('Activate branches in Books','تفعيل الفروع في بوكس')));
  const state=activation?.saved===saved?activation.state:'check';
  const submit=state==='missing',install=state==='activated',confirm=submit||install;
  const messages={
   check:t('Check for a saved activation first. Transfers stay paused.','تحقق من وجود تفعيل محفوظ أولاً. تبقى التحويلات متوقفة.'),
   missing:t('No activation found. Books will verify all approved branches together.','لا يوجد تفعيل محفوظ. سيتحقق بوكس من جميع الفروع المعتمدة معًا.'),
   activated:t('Activated in Books. Stop collection and sending first. POS will keep your previous connector profile and check it against the backup.','تم التفعيل في بوكس. أوقف الجمع والإرسال أولاً. ستحتفظ نقطة البيع بملف الاتصال السابق وتطابقه مع النسخة الاحتياطية.'),
   restart_required:t('Selection saved. Restart POS, then open Books transfers. Collection and sending each need your permission.','حُفظ الاختيار. أعد تشغيل نقطة البيع ثم افتح التحويلات إلى بوكس. يتطلب كل من الجمع والإرسال إذنك.'),
   selected:t('This POS is using the recovered connections. Review collection and sending separately for each branch.','تستخدم نقطة البيع الاتصالات المستعادة. راجع إعدادات الجمع والإرسال لكل فرع على حدة.'),
   uncertain:t('Profile switch unconfirmed. Check the saved result. If the original profile changed, keep it and review the latest backup.','لم يتأكد تبديل الملف. تحقق من النتيجة المحفوظة. إذا تغير الملف الأصلي فاحتفظ به وراجع أحدث نسخة احتياطية.'),
   unknown:t('Activation is unconfirmed. Check the backup password, owner sign-in and each branch approval. Check the saved result before trying again.','لم يتأكد التفعيل. راجع كلمة مرور النسخة وتسجيل دخول المالك وموافقة كل فرع. تحقق من النتيجة المحفوظة قبل إعادة المحاولة.')
  };
  const status=node('p',messages[state]);status.setAttribute('role','status');status.tabIndex=-1;panel.append(status);
  if(['selected','restart_required'].includes(state))return panel;
  const form=node('form',''),label=node('label',t('Backup password','كلمة مرور النسخة الاحتياطية')),password=node('input','');
  label.className='d-block';password.type='password';password.name='password';password.autocomplete='off';password.className='form-control';
  password.minLength=12;password.maxLength=256;password.required=true;password.disabled=busy;label.append(password);form.append(label);
  const confirmed=node('input',''),action=node('button',install?t('Use on this POS','استخدام على نقطة البيع هذه'):submit?t('Activate in Books','تفعيل في بوكس'):t('Check activation','التحقق من التفعيل'));
  if(confirm){
   const consent=node('label','');consent.className='d-flex my-3';consent.style.gap='8px';
   confirmed.type='checkbox';confirmed.name='confirmed';confirmed.disabled=busy;confirmed.required=true;
   consent.append(confirmed,doc.createTextNode(install?t('Switch all listed branches after restarting POS. Leave collection and sending off.','بدّل اتصالات جميع الفروع المدرجة بعد إعادة تشغيل نقطة البيع. اترك الجمع والإرسال متوقفين.'):t('Activate all listed branches without starting transfers.','تفعيل جميع الفروع المدرجة دون بدء التحويلات.')));
   form.append(consent);confirmed.onchange=()=>action.disabled=busy||!confirmed.checked;
  }
  action.type='submit';action.className='btn btn-primary';action.disabled=busy||confirm;form.append(action);panel.append(form);
  form.onsubmit=async event=>{
   event.preventDefault();
   if(!form.isConnected||!current()||busy||!canBackup()||coverageSaved!==saved||password.value.length<12||confirm&&!confirmed.checked)return;
   const body={operation:install?'install':submit?'submit':'check',bundleHash:saved.sourceBundleHash,coverageHash:saved.reviewHash,passphrase:password.value,confirmed:true};
   password.value='';confirmed.checked=false;activation=null;
   await work(async()=>{
    let next=install?'uncertain':'unknown';
    try{
     const response=await request('POST','books-pairing/connector-recovery/activation',body),value=response?.data;
     if(response?.type!=='success'||value?.commandId!==saved.commandId||!/^[a-f0-9]{64}$/.test(value.requestHash))throw Error();
     if(!confirm&&value.state==='missing')next='missing';
     else if(value.version==='posnic.books-recovery-activation/1'&&value.state==='activated'&&Array.isArray(value.connectionIds)&&
       value.connectionIds.length===saved.branchCount&&new Set(value.connectionIds).size===saved.branchCount&&
       value.connectionIds.every(id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id))&&
       replacementReview.branches.every(row=>row.workspaceId===value.workspaceId))next=['restart_required','selected'].includes(value.profile)?value.profile:'activated';
    }catch{ /* Leave only the check action available on uncertain outcomes. */ }
    if(current()&&coverageSaved===saved)activation={saved,state:next};
   });
   if(current())container.querySelector('[data-role=recovery-activation] [role=status]')?.focus();
  };
  return panel;
 }
 function coveragePanel(){
  const key=recovery.bundleHash+replacementReview.manifestHash;if(key!==coverageKey){coverageKey=key;coverageReview=null;coverageSaved=null;activation=null;coverageMessage='';coverageCommand=null;coverageUnknown=false;}
  const panel=node('section','');panel.dataset.role='recovery-coverage';panel.append(node('h3',t('Review recovery coverage','مراجعة نطاق الاستعادة')),node('p',t('Books cannot detect sales that were never sent or work missing from an older POS backup. Check your business data before reconnecting.','لا يمكن لبوكس اكتشاف مبيعات لم تُرسل أو أعمال مفقودة من نسخة قديمة لنقطة البيع. راجع بيانات أعمالك قبل إعادة الاتصال.')));
  const branches=node('ul','');for(const shop of recovery.shops)branches.append(node('li',shop.branchName||t('Branch ','الفرع ')+shop.shop.slice(0,8)));panel.append(branches);
  const form=node('form',''),label=node('label',t('Backup password','كلمة مرور النسخة الاحتياطية')),password=node('input','');label.className='d-block';password.name='password';password.type='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.disabled=busy;password.className='form-control';label.append(password);form.append(label);
  const checks=[];
  if(coverageReview&&!coverageSaved)for(const [name,en,ar] of [['businessDataReviewed','I checked that the restored POS business data is the version we intend to use.','تحققت من أن بيانات أعمال نقطة البيع المستعادة هي النسخة التي نريد استخدامها.'],['offlineWorkReviewed','I accounted for newer sales, returns and payments, including offline work and other tills.','راجعت المبيعات والمرتجعات والمدفوعات الأحدث، بما فيها الأعمال دون اتصال وعلى أجهزة أخرى.'],['branchesReviewed','I checked every listed branch and resolved any missing work.','راجعت كل فرع مدرج وعالجت أي أعمال مفقودة.']]){const line=node('label',''),check=node('input','');check.type='checkbox';check.name=name;check.disabled=busy;line.className='d-flex my-3';line.style.gap='8px';line.style.alignItems='baseline';line.append(check,doc.createTextNode(t(en,ar)));form.append(line);checks.push(check);}
  const action=node('button',coverageReview?t('Save my review','حفظ مراجعتي'):t('Review backup coverage','مراجعة نطاق النسخة'));action.type='submit';action.className='btn btn-outline-primary';const update=()=>{action.disabled=busy||!!coverageSaved||coverageUnknown||!!coverageReview&&!checks.every(c=>c.checked);};for(const check of checks)check.onchange=update;update();form.append(action);
  async function perform(operation){
   if(!current()||busy||!canBackup()||password.value.length<12||operation==='save'&&(!coverageReview||coverageUnknown||coverageSaved||!checks.every(c=>c.checked)))return;
   const passphrase=password.value,originalKey=coverageKey,reviewed=coverageReview;password.value='';for(const check of checks)check.checked=false;coverageSaved=null;activation=null;coverageMessage='';
   await work(async()=>{try{
    const body={confirmed:true,bundleHash:recovery.bundleHash,passphrase,operation};if(operation==='save'){coverageCommand=coverageCommand||recoveryCommand();Object.assign(body,{commandId:coverageCommand,reviewHash:reviewed.reviewHash,businessDataReviewed:true,offlineWorkReviewed:true,branchesReviewed:true});coverageUnknown=true;}
    const response=await request('POST','books-pairing/connector-recovery/coverage',body);if(!current()||coverageKey!==originalKey)return;const value=response?.data;if(response?.type!=='success')throw Error();
    const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(operation==='review'){
     if(value?.state!=='coverage_review'||!hex(value.reviewHash)||value.sourceBundleHash!==recovery.bundleHash||value.manifestHash!==replacementReview.manifestHash||!Array.isArray(value.scopes)||value.scopes.length!==recovery.shops.length)throw Error();coverageReview=value;
    }
    const saved=operation==='review'?value.saved:value;
    if(saved?.state==='coverage_saved'){
     if(saved.reviewHash!==coverageReview?.reviewHash||saved.sourceBundleHash!==recovery.bundleHash||saved.manifestHash!==replacementReview.manifestHash||saved.branchCount!==recovery.shops.length||typeof saved.commandId!=='string'||! /^[a-f0-9-]{36}$/.test(saved.commandId)||coverageCommand&&saved.commandId!==coverageCommand)throw Error();coverageSaved=saved;coverageCommand=saved.commandId;coverageUnknown=false;coverageMessage=t('Your review is saved. Transfers remain paused until every branch and connection passes activation checks.','حُفظت مراجعتك. تبقى التحويلات متوقفة حتى اجتياز كل فرع واتصال فحوص التفعيل.');
    }else if(operation==='review'&&saved===null||operation==='check'&&saved?.state==='coverage_missing'&&saved.reviewHash===coverageReview?.reviewHash){coverageUnknown=false;coverageMessage=t('No saved review found. Complete the checklist when you are ready.','لم تُعثر على مراجعة محفوظة. أكمل القائمة عندما تكون مستعدًا.');}else throw Error();
   }catch{if(current()){coverageSaved=null;activation=null;coverageUnknown=!!reviewed;coverageMessage=t('Result not confirmed. Check the saved review before trying again. If review has not loaded, review the same backup again.','لم تتأكد النتيجة. تحقق من المراجعة المحفوظة قبل المحاولة مجددًا. إذا لم تُحمّل المراجعة، فراجع النسخة نفسها مجددًا.');}}});
  }
  form.onsubmit=event=>{event.preventDefault();void perform(coverageReview?'save':'review');};if(coverageReview)form.append(button(t('Check saved review','التحقق من المراجعة المحفوظة'),()=>{void perform('check');},'recovery-coverage-check'));
  const status=node('p',coverageMessage);status.setAttribute('role','status');panel.append(form,status,node('p',t('This confirmation is specific to this backup and checked records. It does not start transfers or prove that no work is missing.','يقتصر هذا التأكيد على هذه النسخة وسجلاتها المفحوصة. ولا يبدأ التحويلات أو يثبت عدم وجود أعمال مفقودة.')));return panel;
 }
 function approvalPanel(selected){
  const panel=node('section','');panel.dataset.role='recovery-approval';panel.append(node('h3',t('Check and approve','التحقق والموافقة')),node('p',t('Review this branch and new device before approving. Transfers stay stopped.','راجع هذا الفرع والجهاز الجديد قبل الموافقة. تبقى التحويلات متوقفة.')));
  const form=node('form',''),label=node('label',t('Backup password','كلمة مرور النسخة الاحتياطية')),password=node('input','');label.className='d-block';password.type='password';password.name='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.className='form-control';password.disabled=busy;label.append(password);form.append(label);
  const consent=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.disabled=busy;consent.className='d-flex my-3';consent.style.gap='8px';consent.append(confirmed,doc.createTextNode(approvalReview?t('I checked this branch and new device. Approve the replacement.','تحققت من هذا الفرع والجهاز الجديد. الموافقة على البديل.'):t('Review this device using my owner access.','مراجعة هذا الجهاز باستخدام صلاحياتي كمالك.')));form.append(consent);
  const action=node('button',approvalReview?t('Approve replacement','الموافقة على البديل'):t('Review replacement','مراجعة البديل'));action.type='submit';action.className='btn btn-outline-primary';action.disabled=true;confirmed.onchange=()=>{action.disabled=busy||!confirmed.checked||!!approvalOutcome;};form.append(action);
  async function perform(operation){
   if(!form.isConnected||!current()||busy||!canBackup()||password.value.length<12||operation!=='check'&&!confirmed.checked||operation==='check'&&!approvalReview)return;
   const original=replacementState.claim,passphrase=password.value,reviewed=approvalReview;password.value='';confirmed.checked=false;approvalOutcome=null;approvalMessage='';
   await work(async()=>{try{
    const call=async(op)=>{const body={confirmed:true,bundleHash:recovery.bundleHash,reviewHash:selected.review.reviewHash,operation:op,passphrase};if(op!=='review')body.intentHash=reviewed.intentHash;const response=await request('POST','books-pairing/connector-recovery/approval',body);if(!current()||response?.type!=='success')throw Error();return response.data;};
    if(operation==='review'){const value=await call('review');if(value?.state!=='approval_reviewed'||! /^[a-f0-9]{64}$/.test(value.intentHash)||value.workspaceId!==selected.workspaceId||value.sourceBundleHash!==recovery.bundleHash||value.manifestHash!==replacementReview.manifestHash||!['installationId','publicKeyHash','licenseId','branchId'].every(key=>value.device?.[key]===original.device[key]))throw Error();approvalReview=value;approvalMessage=t('Device and recovery copy verified. Confirm separately to approve.','تم التحقق من الجهاز ونسخة الاستعادة. أكد بشكل منفصل للموافقة.');return;}
    if(operation==='submit'){const saved=await call('save');if(saved?.state!=='approval_intent_saved'||saved.intentHash!==reviewed.intentHash)throw Error();}
    const value=await call(operation),connection=value?.connection;
    if(operation==='check'&&value?.state==='missing'&&value.commandId===original.binding.commandId&&/^[a-f0-9]{64}$/.test(value.requestHash)){approvalMessage=t('No approval found for the original request. Review before explicitly trying again.','لم يُعثر على موافقة للطلب الأصلي. راجع قبل المحاولة مجددًا بشكل صريح.');return;}
    if(value?.version!=='posnic.books-recovery-approval/1'||!['approved','revoked'].includes(value.state)||value.commandId!==original.binding.commandId||value.sourceBundleHash!==recovery.bundleHash||value.manifestHash!==reviewed.manifestHash||value.reviewHash!==selected.review.reviewHash||! /^[a-f0-9]{64}$/.test(value.requestHash)||connection?.id!==original.binding.connectionId||connection.workspaceId!==selected.workspaceId||connection.claimHash!==original.claimHash||connection.status!==(value.state==='approved'?'active':'revoked')||!['installationId','publicKeyHash','licenseId','branchId'].every(key=>connection[key]===original.device[key]))throw Error();
    approvalOutcome=value.state;approvalMessage=value.state==='approved'?t('Approval found. Transfers remain paused until activation is completed.','وُجدت الموافقة. تبقى التحويلات متوقفة حتى اكتمال التفعيل.'):t('This replacement was revoked. Transfers remain stopped.','أُلغي هذا البديل. تبقى التحويلات متوقفة.');
   }catch{if(current()){approvalOutcome=null;approvalMessage=reviewed?t('Result not confirmed. Check the saved approval before trying again.','لم تتأكد النتيجة. تحقق من الموافقة المحفوظة قبل المحاولة مجددًا.'):t('Review not confirmed. Review the same connection again.','لم تتأكد المراجعة. راجع الاتصال نفسه مجددًا.');}}});
  }
  form.onsubmit=event=>{event.preventDefault();if(!approvalOutcome)void perform(approvalReview?'submit':'review');};if(approvalReview)form.append(button(t('Check saved approval','التحقق من الموافقة المحفوظة'),()=>{void perform('check');},'recovery-approval-check'));
  const status=node('p',approvalMessage);status.setAttribute('role','status');panel.append(form,status);return panel;
 }
 function replacementPanel(){
  const panel=node('section','');panel.dataset.role='recovery-replacement';
  const unique=replacementReview.branches,selected=unique[replacementSelection];
  if(!selected)return panel;
  panel.append(node('h3',t('Reconnect a branch','إعادة ربط فرع')));
  const form=node('form',''),picker=node('div',''),label=node('strong',t('Recovered branch','الفرع المستعاد'));
  const names=unique.map(row=>recovery.shops.find(shop=>shop.shop===row.shop)?.branchName?.trim()||t('Branch name unavailable','اسم الفرع غير متاح'));
  const title=i=>names[i]+(names.indexOf(names[i])!==names.lastIndexOf(names[i])?' · '+unique[i].shop.slice(0,8)+' · '+unique[i].workspaceId:'');
  const trigger=button(title(replacementSelection),toggle,'recovery-branch');
  function style(b){b.className='btn btn-outline-secondary w-100';Object.assign(b.style,{textAlign:'start',minHeight:'44px',whiteSpace:'normal'});}
  style(trigger);trigger.setAttribute('aria-label',label.textContent+' · '+trigger.textContent);
  trigger.setAttribute('aria-expanded','false');trigger.disabled=busy||unique.length===1;
  if(unique.length===1)Object.assign(trigger.style,{opacity:'1',color:'inherit',borderColor:'transparent',fontWeight:'600',paddingInline:'0'});
  if(unique.length>1)trigger.append(doc.createTextNode(' ▾'));
  const menu=node('div',''),search=node('input',''),list=node('div','');
  search.type='search';search.className='form-control';search.placeholder=t('Find a branch','ابحث عن فرع');search.setAttribute('aria-label',search.placeholder);
  list.style.maxHeight='14rem';list.style.overflowY='auto';
  menu.hidden=true;menu.append(search,list);picker.append(label,trigger,menu);panel.append(picker);
  function toggle(){
   menu.hidden=!menu.hidden;trigger.setAttribute('aria-expanded',String(!menu.hidden));
   if(menu.hidden){trigger.focus();return;}
   search.value='';filter();search.focus();
  }
  function select(index){
   if(busy||!current()||!picker.isConnected||!canBackup())return;
   if(index===replacementSelection){toggle();return;}
   replacementSelection=index;replacementState=null;replacementMessage='';
   replacementResume=preparedBranches.has(unique[index].review.reviewHash);
   approvalReview=null;approvalOutcome=null;approvalMessage='';
   render();container.querySelector('[data-action=recovery-branch]')?.focus();
  }
  function filter(){
   list.replaceChildren();
   unique.forEach((row,index)=>{
    if(!title(index).toLowerCase().includes(search.value.trim().toLowerCase()))return;
    const option=button(title(index),()=>select(index),'choose-branch');style(option);
    option.setAttribute('aria-pressed',String(index===replacementSelection));
    if(preparedBranches.has(row.review.reviewHash))option.append(doc.createTextNode(t(' · Saved',' · محفوظ')));
    list.append(option);
   });
   if(!list.childElementCount){const empty=node('p',t('No matching branches','لا توجد فروع مطابقة'));empty.setAttribute('role','status');list.append(empty);}
  }
  search.oninput=filter;
  picker.onkeydown=event=>{
   if(event.isComposing||busy)return;
   if(event.key==='Escape'&&!menu.hidden){event.preventDefault();event.stopPropagation();toggle();return;}
   if(event.key==='Enter'&&event.target===search){event.preventDefault();list.querySelector('button')?.click();return;}
   if(!['ArrowDown','ArrowUp'].includes(event.key))return;
   event.preventDefault();if(menu.hidden)toggle();
   const items=Array.from(list.querySelectorAll('button')),i=items.indexOf(event.target);
   if(items.length)items[i<0?(event.key==='ArrowDown'?0:items.length-1):(i+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
  };
  picker.onfocusout=event=>{if(event.relatedTarget&&!picker.contains(event.relatedTarget)&&!menu.hidden){menu.hidden=true;trigger.setAttribute('aria-expanded','false');}};
  let invitation;if(!replacementState&&!replacementResume){const label=node('label',t('Private invitation from Books','الدعوة الخاصة من بوكس'));label.className='d-block';invitation=node('textarea','');invitation.name='invitation';invitation.className='form-control';invitation.rows=4;invitation.dir='ltr';invitation.maxLength=2048;invitation.disabled=busy;label.append(invitation);form.append(label);}
  if(replacementState?.claim){const label=node('p',t('New device code','رمز الجهاز الجديد')),code=node('code',replacementState.claim.device.publicKeyHash);code.dir='ltr';Object.assign(code.style,{overflowWrap:'anywhere',color:'inherit',display:'block',textAlign:'start',unicodeBidi:'isolate'});panel.append(label,code);}
  const passwordLabel=node('label',t('Backup password','كلمة مرور النسخة الاحتياطية')),password=node('input','');passwordLabel.className='d-block';password.name='password';password.type='password';password.minLength=12;password.maxLength=256;password.required=true;password.autocomplete='off';password.className='form-control';password.disabled=busy;passwordLabel.append(password);form.append(passwordLabel);
  const confirmLabel=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.disabled=busy;confirmLabel.className='d-flex my-3';confirmLabel.style.gap='8px';confirmLabel.append(confirmed,doc.createTextNode(t('I checked the branch. Keep transfers stopped.','تحققت من الفرع. إبقاء التحويلات متوقفة.')));form.append(confirmLabel);
  const submitted=replacementState?.request?.status==='awaiting_owner',action=node('button',replacementResume?t('Check prepared connection','التحقق من الاتصال المجهز'):replacementState?t('Send original connection request','إرسال طلب الاتصال الأصلي'):t('Prepare connection','تجهيز الاتصال'));action.type='submit';action.className='btn btn-outline-primary';action.disabled=true;confirmed.onchange=()=>{action.disabled=busy||!confirmed.checked||submitted;};form.append(action);
  async function perform(operation){
   if(!form.isConnected||!current()||busy||!canBackup()||password.value.length<12||operation!=='inspect'&&!confirmed.checked)return;
   const body={confirmed:true,bundleHash:recovery.bundleHash,reviewHash:selected.review.reviewHash,workspaceId:selected.workspaceId,shop:selected.shop,operation,passphrase:password.value};
   if(operation==='prepare'){try{const value=JSON.parse(invitation.value);if(!value||Object.keys(value).sort().join(',')!=='commandId,issuer,secret,workspaceId'||value.workspaceId!==selected.workspaceId)throw Error();const origin=new URL(value.issuer);if(origin.protocol!=='https:'||origin.origin!==value.issuer)throw Error();body.invitation={workspaceId:value.workspaceId,commandId:value.commandId,secret:value.secret};}catch{password.value='';confirmed.checked=false;replacementMessage=t('Paste the private invitation for this Books workspace.','الصق الدعوة الخاصة لمساحة العمل هذه في بوكس.');render();return;}}
   password.value='';if(invitation)invitation.value='';confirmed.checked=false;replacementMessage='';preparedBranches.add(selected.review.reviewHash);
   await work(async()=>{try{const response=await request('POST','books-pairing/connector-recovery/replacement',body);if(!current())return;const value=response?.data,claim=value?.claim;
    if(response?.type!=='success'||value?.state!=='replacement_prepared_held'||claim?.binding?.workspaceId!==selected.workspaceId||! /^[a-f0-9]{64}$/.test(claim?.device?.publicKeyHash)||!selected.review.connections.some(row=>row.licenseId===claim.device.licenseId&&row.branchId===claim.device.branchId)||!['pending','awaiting_owner'].includes(value.request?.status)||value.request.commandId!==claim.binding.commandId||value.request.workspaceId!==selected.workspaceId||replacementState?.claim&&JSON.stringify(replacementState.claim)!==JSON.stringify(claim))throw Error();
    replacementState=value;replacementResume=false;replacementMessage=value.request.status==='awaiting_owner'?t('Books received the connection request. Owner approval is still required. Transfers remain stopped.','استلم بوكس طلب الاتصال. لا تزال موافقة المالك مطلوبة. تبقى التحويلات متوقفة.'):t('Prepared connection found. Review the device before sending the original request.','وُجد الاتصال المجهز. راجع الجهاز قبل إرسال الطلب الأصلي.');
   }catch{if(current()){replacementResume=true;replacementState=null;replacementMessage=t('Result not confirmed. Check the prepared connection before trying again.','لم تتأكد النتيجة. تحقق من الاتصال المجهز قبل المحاولة مجددًا.');}}});
  }
  form.onsubmit=event=>{event.preventDefault();if(!submitted)void perform(replacementResume?'inspect':replacementState?'submit':'prepare');};const check=button(t('Check prepared connection','التحقق من الاتصال المجهز'),()=>{void perform('inspect');},'recovery-replacement-check');form.append(check);
  const status=node('p',replacementMessage);status.setAttribute('role','status');
  if(!submitted)panel.append(form);
  panel.append(status);if(submitted)panel.append(approvalPanel(selected));return panel;
 }
 function reconciliationPanel(){
  const panel=node('details','');panel.dataset.role='recovery-reconcile';panel.open=reconcileOpen;panel.ontoggle=()=>{reconcileOpen=panel.open;};panel.append(node('summary',t('Update the paused copy','تحديث النسخة المتوقفة')),node('p',t('Recheck pending requests with Books and carry verified receipts into a separate copy. Your original backup and earlier copy stay unchanged.','أعد التحقق من الطلبات المعلقة لدى بوكس وانقل الإيصالات المتحقق منها إلى نسخة منفصلة. تبقى النسخة الأصلية والنسخة السابقة دون تغيير.')));
  const form=node('form',''),mode=node('select',''),modeLabel=node('label',t('Recovery action','إجراء الاستعادة'));modeLabel.className='d-block';mode.name='operation';mode.className='form-control';mode.disabled=busy;
  for(const [value,en,ar] of [['prepare','Prepare updated copy','تجهيز النسخة المحدثة'],['check','Check prepared copy','التحقق من النسخة المجهزة'],['compare','Compare updated copy','مقارنة النسخة المحدثة']]){const option=node('option',t(en,ar));option.value=value;mode.append(option);}mode.value=reconcileMode;mode.onchange=()=>{reconcileMode=mode.value;reconcileMessage='';reconcileResult=null;reconcileOpen=true;render();};modeLabel.append(mode);form.append(modeLabel);
  const label=node('label',t('Backup password','كلمة مرور النسخة')),password=node('input','');label.className='d-block';password.name='password';password.type='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.disabled=busy;password.className='form-control';label.append(password);form.append(label);
  const confirmLabel=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.required=true;confirmed.disabled=busy;confirmLabel.className='d-flex my-3';confirmLabel.style.gap='8px';confirmLabel.style.alignItems='baseline';confirmLabel.append(confirmed,doc.createTextNode(t('Recheck pending requests and keep collection and sending off.','إعادة التحقق من الطلبات المعلقة وإبقاء الجمع والإرسال متوقفين.')));form.append(confirmLabel);
  const action=node('button',reconcileMode==='compare'?t('Compare updated copy','مقارنة النسخة المحدثة'):reconcileMode==='check'?t('Check prepared copy','التحقق من النسخة المجهزة'):t('Prepare updated copy','تجهيز النسخة المحدثة'));action.type='submit';action.className='btn btn-outline-primary';action.disabled=true;confirmed.onchange=()=>{action.disabled=busy||!confirmed.checked;};form.append(action);
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy||!canBackup()||!confirmed.checked||password.value.length<12)return;const original=recovery,passphrase=password.value,operation=reconcileMode;password.value='';confirmed.checked=false;reconcileOpen=true;reconcileMessage='';reconcileResult=null;replacementReview=null;replacementState=null;replacementMessage='';preparedBranches=new Set();replacementResume=false;approvalReview=null;approvalOutcome=null;approvalMessage='';
   void work(async()=>{try{const response=await request('POST','books-pairing/connector-recovery/reconcile',{confirmed:true,bundleHash:original.bundleHash,passphrase,operation});if(!current())return;const value=response?.data,integer=n=>Number.isSafeInteger(n)&&n>=0;
    if(operation==='compare'){
     const reasons={connections_missing_from_backup:t('Connections are missing from this backup.','توجد اتصالات غير موجودة في هذه النسخة.'),active_replacement:t('A replacement connection is still active.','لا يزال اتصال بديل نشطًا.'),pending_pairing_approval:t('A replacement is awaiting owner approval.','ينتظر اتصال بديل موافقة المالك.'),receipt_history_mismatch:t('Saved receipts do not match Books records.','لا تتطابق الإيصالات المحفوظة مع سجلات بوكس.'),pending_originals:t('Some original requests remain unresolved.','لا تزال بعض الطلبات الأصلية دون حسم.')};
     if(response?.type!=='success'||value?.state!=='reconciled_comparison_held'||value.sourceBundleHash!==original.bundleHash||value.choiceCommandId!==original.commandId||! /^[a-f0-9]{64}$/.test(value.manifestHash)||typeof value.matched!=='boolean'||!Array.isArray(value.connections)||!value.connections.length||!value.connections.every(row=>Array.isArray(row.reasons)&&row.reasons.every(reason=>Object.hasOwn(reasons,reason)))||value.matched!==value.connections.every(row=>row.reasons.length===0))throw Error();
     if(value.matched&&Array.isArray(value.serverReviews)&&value.serverReviews.length&&value.serverReviews.every(row=>row.state==='reviewed_held'&&typeof row.workspaceId==='string'&&/^[a-f0-9]{64}$/.test(row.reviewHash)&&Array.isArray(row.connections))&&value.connections.every(row=>typeof row.workspaceId==='string'&&/^[a-f0-9]{64}$/.test(row.shop))){
      const branches=[];
      for(const row of value.connections){
       const matches=value.serverReviews.filter(review=>review.workspaceId===row.workspaceId&&(!row.connectionId||review.connections.some(c=>c.connectionId===row.connectionId)));
       if(matches.length!==1)throw Error();
       if(!branches.some(b=>b.shop===row.shop&&b.workspaceId===row.workspaceId))branches.push({...row,review:matches[0]});
      }
      replacementSelection=0;replacementReview={manifestHash:value.manifestHash,branches};
     }
     reconcileMessage=value.matched?t('Updated copy matches Books records in this check. Recovery remains paused; activation checks are still required.','تتطابق النسخة المحدثة مع سجلات بوكس في هذا الفحص. تبقى الاستعادة متوقفة؛ لا تزال فحوص التفعيل مطلوبة.'):t('Updated copy does not match Books records. ','لا تتطابق النسخة المحدثة مع سجلات بوكس. ')+[...new Set(value.connections.flatMap(row=>row.reasons))].map(reason=>reasons[reason]).join(' ');return;
    }
    if(response?.type!=='success'||value?.state!=='reconciled_held'||value.sourceBundleHash!==original.bundleHash||value.choiceCommandId!==original.commandId||! /^[a-f0-9]{64}$/.test(value.manifestHash)||!integer(value.receiptsAdded)||!integer(value.pending)||value.shops!==original.shops.length||!integer(value.files)||value.files<1)throw Error();reconcileResult=value;reconcileMode='compare';
   }catch{if(current()){reconcileMode='check';reconcileMessage=t('Result not confirmed. Check the prepared copy before trying to prepare again. Incomplete copies are left unchanged.','لم تتأكد النتيجة. تحقق من النسخة المجهزة قبل محاولة التجهيز مجددًا. تُترك النسخ غير المكتملة دون تغيير.');}}});
  };const result=node('p',reconcileResult?t('Updated copy verified. Receipts added: ','تم التحقق من النسخة المحدثة. الإيصالات المضافة: ')+reconcileResult.receiptsAdded+t('. Pending requests: ','. الطلبات المعلقة: ')+reconcileResult.pending:reconcileMessage);result.setAttribute('role','status');panel.append(form,result,node('p',t('Recovery remains paused. Activation checks are still required; no transfers are resent or accounting entries posted.','تبقى الاستعادة متوقفة. لا تزال فحوص التفعيل مطلوبة؛ لا يُعاد إرسال التحويلات ولا تُسجل قيود محاسبية.')));return panel;
 }
 function recoveryPanel(){
  const panel=node('details','');panel.dataset.role='connector-recovery';panel.open=recoveryOpen;panel.ontoggle=()=>{recoveryOpen=panel.open;};
  const heading=node('summary',t('Recover Books connection','استعادة اتصال بوكس'));heading.id='books_connector_recovery';panel.append(heading);
  panel.append(node('p',t('Review your connector backup or check a saved recovery. The separate copy stays paused; your current POS profile is unchanged.','راجع نسخة الموصل أو تحقق من استعادة محفوظة. تبقى النسخة المنفصلة متوقفة ولا يتغير ملف نقطة البيع الحالي.')));
  const completed=recovery?.recovery?.state==='prepared_held';
  if(recovery)panel.append(node('p',t('Branches reviewed: ','الفروع التي تمت مراجعتها: ')+recovery.shops.length));
  if(completed)panel.append(node('p',t('Recovery copy verified and paused. Owner and server checks are still required before activation.','تم التحقق من نسخة الاستعادة وهي متوقفة. لا تزال فحوص المالك والخادم مطلوبة قبل التفعيل.')));
  if(completed){
   panel.append(button(t('Sign in as Books owner','تسجيل الدخول كمالك بوكس'),()=>{if(!canBackup())return;coverageSaved=null;activation=null;coverageMessage='';recoveryComparison=null;if(replacementReview){replacementResume=!!replacementState||replacementResume;replacementState=null;}approvalReview=null;approvalOutcome=null;approvalMessage='';pendingMessage='';pendingSelection=null;void work(async()=>{try{const response=await request('POST','books-pairing/connector-recovery/owner',{confirmed:true,language:language()==='ar'?'ar':'en'});if(!current())return;if(response?.type!=='success'||response.data?.state!=='owner_window_open')throw Error();message=t('Sign in in the Books window, then return here. Keep that window open while checking.','سجّل الدخول في نافذة بوكس ثم عد إلى هنا. أبقِ النافذة مفتوحة أثناء الفحص.');}catch{if(current())message=t('Owner sign-in could not be opened. Check your access and try again.','تعذر فتح تسجيل دخول المالك. تحقق من صلاحيتك وحاول مجددًا.');}});},'recovery-owner'));
   panel.append(node('p',t('Closing the Books window clears this recovery session.','إغلاق نافذة بوكس يمسح جلسة الاستعادة.')));
  }
  if(recoveryComparison){const reasons={connections_missing_from_backup:t('Connections are missing from this backup.','توجد اتصالات غير موجودة في هذه النسخة.'),active_replacement:t('A replacement connection is still active.','لا يزال اتصال بديل نشطًا.'),pending_pairing_approval:t('A replacement is awaiting owner approval.','ينتظر اتصال بديل موافقة المالك.'),receipt_history_mismatch:t('Saved receipts do not match Books records.','لا تتطابق الإيصالات المحفوظة مع سجلات بوكس.'),pending_originals:t('Pending transfers need their saved results checked.','تحتاج التحويلات المعلقة إلى التحقق من نتائجها المحفوظة.')};
   const result=node('section','');result.dataset.role='recovery-comparison';result.append(node('p',recoveryComparison.matched?t('Records match this check. Recovery remains paused; activation checks are still required.','تتطابق السجلات في هذا الفحص. تبقى الاستعادة متوقفة وتظل فحوص التفعيل مطلوبة.'):t('Recovery remains paused. Review these differences:','تبقى الاستعادة متوقفة. راجع هذه الاختلافات:')));for(const reason of new Set(recoveryComparison.connections.flatMap(row=>row.reasons)))result.append(node('p',reasons[reason]));panel.append(result,pendingRecoveryPanel(),reconciliationPanel());
  }
  if(replacementReview){panel.append(replacementPanel(),coveragePanel());if(coverageSaved)panel.append(activationPanel());}
  const form=node('form',''),label=node('label',t('Backup password','كلمة مرور النسخة')),password=node('input','');label.className='d-block';password.type='password';password.name='password';password.required=true;password.minLength=12;password.maxLength=256;password.autocomplete='off';password.className='form-control';password.disabled=busy;label.append(password);form.append(label);
  const confirmLabel=node('label',''),confirmed=node('input','');confirmed.type='checkbox';confirmed.name='confirmed';confirmed.required=true;confirmed.disabled=busy;confirmLabel.className='d-flex my-3';confirmLabel.style.gap='8px';confirmLabel.style.alignItems='baseline';confirmLabel.append(confirmed,doc.createTextNode(recovery&&!completed?t('Keep collection and sending off for every restored branch. Preserve original requests as evidence.','إبقاء الجمع والإرسال متوقفين لكل الفروع المستعادة. الاحتفاظ بالطلبات الأصلية كدليل.'):t('Review this backup using my owner access.','مراجعة هذه النسخة باستخدام صلاحياتي كمالك.')));form.append(confirmLabel);
  const action=node('button',completed?t('Compare with Books records','المقارنة مع سجلات بوكس'):recovery?t('Prepare paused copy','تجهيز نسخة متوقفة'):t('Choose backup and review','اختيار النسخة ومراجعتها'));action.type='submit';action.className='btn btn-outline-primary mt-2';action.disabled=true;confirmed.onchange=()=>{action.disabled=busy||!confirmed.checked;};form.append(action);
  form.onsubmit=event=>{event.preventDefault();if(!current()||busy||!canBackup()||!confirmed.checked||password.value.length<12)return;
   const original=recovery,comparing=completed,passphrase=password.value;recoveryComparison=null;replacementReview=null;replacementState=null;replacementMessage='';preparedBranches=new Set();replacementResume=false;approvalReview=null;approvalOutcome=null;approvalMessage='';pendingMessage='';pendingSelection=null;reconcileResult=null;reconcileMessage='';password.value='';confirmed.checked=false;recoveryOpen=true;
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
     const savedBranches=value.replacements??(value.replacement?[value.replacement]:[]);
     const pending=value.remainingReviews??[];
     if(!Array.isArray(savedBranches)||!Array.isArray(pending)||pending.length&&!savedBranches.length)throw Error();
     if(savedBranches.length){
      const branches=[...savedBranches,...pending],manifestHash=branches[0].manifestHash;
      if(!hex(manifestHash)||new Set(branches.map(row=>row.shop)).size!==branches.length||new Set(branches.map(row=>row.reviewHash)).size!==branches.length)throw Error();
      for(const row of branches){
       if(!value.shops.some(shop=>shop.shop===row.shop)||row.manifestHash!==manifestHash||!hex(row.reviewHash)||row.review?.state!=='reviewed_held'||row.review.reviewHash!==row.reviewHash||row.review.workspaceId!==row.workspaceId||!Array.isArray(row.review.connections)||!row.review.connections.length)throw Error();
      }
      if(savedBranches.some(row=>row.state!=='replacement_selection_saved'))throw Error();
      preparedBranches=new Set(savedBranches.map(row=>row.reviewHash));
      replacementReview={manifestHash,branches};replacementSelection=0;replacementResume=true;
      replacementMessage=t('Saved connection selected. Sign in as Books owner and check it before continuing.','تم تحديد الاتصال المحفوظ. سجّل الدخول كمالك بوكس وتحقق منه قبل المتابعة.');
     }
    }
   }catch{if(current()){recovery=null;message=t('Recovery is not confirmed. Choose the same backup again to check its saved result. Keep the original installation and files.','لم يتم تأكيد الاستعادة. اختر النسخة نفسها مجددًا للتحقق من النتيجة المحفوظة. احتفظ بالتثبيت والملفات الأصلية.');}}});
  };if(completed&&recoveryComparison){const repeat=node('details','');repeat.append(node('summary',t('Compare backup again','مقارنة النسخة مجددًا')),form);panel.append(repeat);}else panel.append(form);if(recovery)panel.append(button(t('Review a backup again','مراجعة نسخة مجددًا'),()=>{recovery=null;recoveryComparison=null;replacementReview=null;replacementState=null;replacementSelection=0;replacementResume=false;preparedBranches=new Set();replacementMessage='';approvalReview=null;approvalOutcome=null;approvalMessage='';coverageKey=null;render();},'recovery-review-again'));return panel;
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
