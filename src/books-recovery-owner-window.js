 'use strict';
const {randomUUID}=require('node:crypto');
function fail(){throw Object.assign(new Error('Open the Books owner sign-in window'),{code:'books_recovery_owner_access_required'});}
function create({origin,BrowserWindow,session,parent,configureSession}){
 const target=new URL(origin);if(target.protocol!=='https:'||target.origin!==origin||typeof BrowserWindow!=='function'||typeof session?.fromPartition!=='function')fail();
 let win=null,ownerSession=null,ending=null,ended=false;
 const allowed=url=>{try{return new URL(url).origin===origin;}catch{return false;}};
 function cleanup(){if(ending)return ending;ended=true;ending=(async()=>{if(ownerSession){await ownerSession.closeAllConnections();await ownerSession.clearStorageData();await ownerSession.clearCache();await ownerSession.clearAuthCache();}})();return ending;}
 async function open({language='en'}={}){
  if(ended)fail();if(win&&!win.isDestroyed()){win.show();win.focus();return {state:'owner_window_open'};}
  if(!['en','ar'].includes(language))fail();
  ownerSession=session.fromPartition('books-recovery-'+randomUUID(),{cache:false});
  configureSession?.(ownerSession);
  ownerSession.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));ownerSession.setPermissionCheckHandler(()=>false);
  ownerSession.on('will-download',event=>event.preventDefault());
  ownerSession.webRequest.onBeforeRequest({urls:['*://*/*']},(details,callback)=>callback({cancel:!allowed(details.url)}));
  win=new BrowserWindow({width:900,height:760,show:false,...(parent?{parent}:{}),webPreferences:{session:ownerSession,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  for(const event of ['will-navigate','will-redirect'])win.webContents.on(event,(e,url)=>{if(!allowed(url))e.preventDefault();});
  win.on('closed',()=>{void cleanup().catch(()=>{});});
  try{await win.loadURL(origin+(language==='ar'?'/account/ar/?signin=1':'/account/?signin=1'));if(ended||win.isDestroyed())fail();win.show();return {state:'owner_window_open'};}catch(error){if(!win.isDestroyed())win.destroy();await cleanup();throw error;}
 }
 const client=require('./books-recovery-owner-client').create({origin,fetch:async(url,options)=>{if(ended||!win||win.isDestroyed()||!ownerSession||!allowed(url))fail();const response=await ownerSession.fetch(url,options);if(ended){await response.body?.cancel();fail();}return response;}});
 async function close(){if(win&&!win.isDestroyed())win.destroy();await cleanup();}
 return Object.freeze({origin,get closed(){return ended;},open,close,readInventory:client.readInventory,readSource:client.readSource,readReview:client.readReview,approveRecovery:client.approveRecovery,checkRecoveryApproval:client.checkRecoveryApproval,activateRecovery:client.activateRecovery,checkRecoveryActivation:client.checkRecoveryActivation});
}
module.exports={create};
