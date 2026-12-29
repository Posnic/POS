 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),express=require('node:module').createRequire(require('node:path').resolve(__dirname,'../api/package.json'))('express'),{ObjectId}=require('mongodb');
test('backup HTTP action refreshes owner authority and refuses renderer paths and foreign shop coverage',async()=>{
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)};
 let mode='owner',authCalls=0,selections=0,saves=0;
 const app=express();const user={_id:new ObjectId(),license:new ObjectId(scope.licenseId),usertype:'admin',branch_access:[],access:{sales:{read:true},branch:{write:true}}};
 const host={confirmBackupScope(){return {state:'confirmed'};},inspect(){},prepare(){},submit(){},check(){},backupScopes(){return mode==='foreign'?[scope,{...scope,databaseName:'other-shop'}]:[scope];},async exportConnectorBackup(input,adapters){const scopes=await adapters.readScopes();await adapters.authorize(scopes);selections++;if(mode==='cancel')return {state:'cancelled'};if(mode==='revoke')user.usertype='cashier';await adapters.authorize(scopes);saves++;return {state:'verified',files:3,shops:1,bytes:200,sha256:'c'.repeat(64)};}};
 let recoveryCalls=0,ownerOpens=0;host.openRecoveryOwner=async input=>{ownerOpens++;assert.equal(input.language,'ar');return {state:'owner_window_open'};};
 for(const action of ['reviewConnectorRecovery','prepareConnectorRecovery','compareConnectorRecovery','checkPendingConnectorRecovery','reconcileConnectorRecovery','replacementConnectorRecovery','approvalConnectorRecovery','coverageConnectorRecovery','activationConnectorRecovery'])host[action]=async(input,adapters)=>{
  recoveryCalls++;if(mode==='revoke')user.usertype='cashier';await adapters.authorize(host.backupScopes());
  return {state:action==='reviewConnectorRecovery'?'reviewed':'prepared_held',...(action==='reviewConnectorRecovery'?{shops:[{shop:require('node:crypto').createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex')}]}:{})};
 };
 require('../api/src/services/books-pairing-runtime').attach(app,host);
 const protect=(req,res,next)=>{authCalls++;req.db={databaseName:scope.databaseName,collection:name=>{assert.equal(name,'branches');return {findOne:async(query,options)=>{assert.equal(query._id.toHexString(),scope.branchId);assert.equal(query.license.$in[0].toHexString(),scope.licenseId);assert.deepEqual(options.projection,{branch_name:1});if(mode==='name-revoke')user.usertype='cashier';return mode==='missing-name'?null:{branch_name:'Dubai Marina'};}};}};req.user=user;req.tenantContext={validated:true,licenseId:new ObjectId(scope.licenseId),branchId:new ObjectId(scope.branchId)};if(mode==='token')req.isScopedApiToken=true;next();};
 app.use('/books',require('../api/src/routes/books-pairing').createRouter({protect}));const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const post=async (body,action='export')=>{const response=await fetch('http://127.0.0.1:'+server.address().port+'/books/'+(action.startsWith('recovery/')?'connector-recovery/'+action.slice(9):'connector-backup/'+action),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};};
 const input={confirmed:true,passphrase:'long-test-password-only'};
 try{
  let response=await post({...input,path:'C:/unauthorized.posbooks'});assert.equal(response.status,400);assert.equal(selections,0);
  response=await post({...input,confirmed:false});assert.equal(response.status,400);assert.equal(selections,0);
  response=await post(input);assert.equal(response.status,200);assert.equal(response.body.data.state,'verified');assert.equal(response.cache,'no-store');assert.equal(saves,1);assert.ok(authCalls>=5);
  for(const denied of ['foreign','token']){mode=denied;const before=selections;response=await post(input);assert.equal(response.status,403);assert.equal(selections,before);}
  mode='revoke';response=await post(input);assert.equal(response.status,403);assert.equal(saves,1);user.usertype='admin';
  mode='owner';response=await post({confirmed:true},'confirm-scope');assert.equal(response.status,200);assert.equal(response.body.data.state,'confirmed');
  user.usertype='cashier';response=await post({confirmed:true},'confirm-scope');assert.equal(response.status,403);user.usertype='admin';
  response=await post({confirmed:true,scope:{databaseName:'other'}},'confirm-scope');assert.equal(response.status,400);
  mode='owner';response=await post(input,'recovery/review');assert.equal(response.status,200);assert.equal(response.body.data.state,'reviewed');assert.equal(response.cache,'no-store');assert.equal(response.body.data.shops[0].branchName,'Dubai Marina');mode='missing-name';assert.equal((await post(input,'recovery/review')).body.data.shops[0].branchName,null);mode='name-revoke';assert.equal((await post(input,'recovery/review')).status,403);user.usertype='admin';mode='owner';
  const prepare={...input,bundleHash:'d'.repeat(64),reviewHash:'e'.repeat(64),commandId:require('node:crypto').randomUUID()};
  response=await post(prepare,'recovery/prepare');assert.equal(response.status,200);assert.equal(response.body.data.state,'prepared_held');
  response=await post({confirmed:true,language:'ar'},'recovery/owner');assert.equal(response.status,200);assert.equal(ownerOpens,1);response=await post({confirmed:true,language:'ar',origin:'https://other.invalid'},'recovery/owner');assert.equal(response.status,400);user.usertype='cashier';response=await post({confirmed:true,language:'ar'},'recovery/owner');assert.equal(response.status,403);assert.equal(ownerOpens,1);user.usertype='admin';
  response=await post({...input,bundleHash:'d'.repeat(64)},'recovery/compare');assert.equal(response.status,200);response=await post({...input,bundleHash:'d'.repeat(64),token:'untrusted'},'recovery/compare');assert.equal(response.status,400);
  const pending={...input,bundleHash:'d'.repeat(64),shop:'e'.repeat(64),id:'f'.repeat(64)};
  response=await post(pending,'recovery/check-pending');assert.equal(response.status,200);assert.equal(response.cache,'no-store');
  const pendingCalls=recoveryCalls;
  for(const invalid of [{...pending,confirmed:false},{...pending,id:'../outside'},{...pending,shop:'invalid'},{...pending,envelope:{}},{...pending,token:'untrusted'}]){assert.equal((await post(invalid,'recovery/check-pending')).status,400);}
  assert.equal(recoveryCalls,pendingCalls);
  for(const denied of ['foreign','token','revoke']){mode=denied;assert.equal((await post(pending,'recovery/check-pending')).status,403);user.usertype='admin';}mode='owner';
  const reconcile={...input,bundleHash:'d'.repeat(64),operation:'prepare'};assert.equal((await post(reconcile,'recovery/reconcile')).status,200);assert.equal((await post({...reconcile,operation:'check'},'recovery/reconcile')).status,200);assert.equal((await post({...reconcile,operation:'compare'},'recovery/reconcile')).status,200);
  for(const invalid of [{...reconcile,operation:'activate'},{...reconcile,confirmed:false},{...reconcile,path:'C:/active'},{...reconcile,token:'untrusted'}])assert.equal((await post(invalid,'recovery/reconcile')).status,400);
  for(const denied of ['foreign','token','revoke']){mode=denied;assert.equal((await post(reconcile,'recovery/reconcile')).status,403);user.usertype='admin';}mode='owner';
  const replacement={...input,bundleHash:'d'.repeat(64),reviewHash:'e'.repeat(64),shop:'f'.repeat(64),workspaceId:'workspace',operation:'inspect'};
  const approval={...input,bundleHash:replacement.bundleHash,reviewHash:replacement.reviewHash,operation:'review'};
  for(const [route,body] of [['replacement',replacement],['approval',approval]]){
   assert.equal((await post(body,'recovery/'+route)).status,200);
   for(const extra of [{confirmed:false},{operation:'activate'},{path:'C:/active'},{reviewHash:'../bad'},{token:'untrusted'}])assert.equal((await post({...body,...extra},'recovery/'+route)).status,400);
   for(const denied of ['foreign','token','revoke']){mode=denied;assert.equal((await post(body,'recovery/'+route)).status,403);user.usertype='admin';}mode='owner';
  }
  const invitation={workspaceId:'workspace',commandId:require('node:crypto').randomUUID(),secret:'pospair_'+'a'.repeat(64)};
  assert.equal((await post({...replacement,operation:'prepare',invitation},'recovery/replacement')).status,200);
  assert.equal((await post({...replacement,operation:'prepare',invitation:{...invitation,workspaceId:'wrong'}},'recovery/replacement')).status,400);
  assert.equal((await post({...replacement,operation:'submit'},'recovery/replacement')).status,200);
  for(const operation of ['save','submit','check'])assert.equal((await post({...approval,operation,intentHash:'a'.repeat(64)},'recovery/approval')).status,200);
  const coverage={...input,bundleHash:replacement.bundleHash,operation:'review'};
  for(const operation of ['review','check'])assert.equal((await post({...coverage,operation},'recovery/coverage')).status,200);
  const coverageSave={...coverage,operation:'save',commandId:require('node:crypto').randomUUID(),reviewHash:'a'.repeat(64),businessDataReviewed:true,offlineWorkReviewed:true,branchesReviewed:true};
  assert.equal((await post(coverageSave,'recovery/coverage')).status,200);
  for(const extra of [{confirmed:false},{operation:'activate'},{path:'C:/active'},{offlineWorkReviewed:false},{commandId:'bad'},{reviewHash:'../bad'},{token:'untrusted'}])assert.equal((await post({...coverageSave,...extra},'recovery/coverage')).status,400);
  for(const denied of ['foreign','token','revoke']){mode=denied;assert.equal((await post(coverageSave,'recovery/coverage')).status,403);user.usertype='admin';}mode='owner';
  const activation={...coverage,operation:'submit',coverageHash:'d'.repeat(64)};
  for(const operation of ['check','submit','install'])assert.equal((await post({...activation,operation},'recovery/activation')).status,200);
  for(const extra of [{confirmed:false},{operation:'save'},{path:'C:/active'},{branches:[]},{commandId:'bad'},{coverageHash:'../bad'},{token:'untrusted'}])assert.equal((await post({...activation,...extra},'recovery/activation')).status,400);
  for(const denied of ['foreign','token','revoke']){mode=denied;assert.equal((await post(activation,'recovery/activation')).status,403);user.usertype='admin';}mode='owner';
  const called=recoveryCalls;
  for(const invalid of [{...prepare,confirmed:false},{...prepare,path:'C:/active-profile'},{...prepare,commandId:'bad'},{...prepare,bundleHash:'../outside'}]){response=await post(invalid,'recovery/prepare');assert.equal(response.status,400);}
  assert.equal(recoveryCalls,called);
  for(const denied of ['foreign','token','revoke']){mode=denied;response=await post(prepare,'recovery/prepare');assert.equal(response.status,403);user.usertype='admin';}
  mode='cancel';response=await post(input);assert.equal(response.body.data.state,'cancelled');assert.equal(saves,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
