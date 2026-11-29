 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),express=require('node:module').createRequire(require('node:path').resolve(__dirname,'../api/package.json'))('express'),{ObjectId}=require('mongodb');
test('backup HTTP action refreshes owner authority and refuses renderer paths and foreign shop coverage',async()=>{
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)};
 let mode='owner',authCalls=0,selections=0,saves=0;
 const app=express();const user={_id:new ObjectId(),license:new ObjectId(scope.licenseId),usertype:'admin',branch_access:[],access:{sales:{read:true},branch:{write:true}}};
 const host={confirmBackupScope(){return {state:'confirmed'};},inspect(){},prepare(){},submit(){},check(){},backupScopes(){return mode==='foreign'?[scope,{...scope,databaseName:'other-shop'}]:[scope];},async exportConnectorBackup(input,adapters){const scopes=await adapters.readScopes();await adapters.authorize(scopes);selections++;if(mode==='cancel')return {state:'cancelled'};if(mode==='revoke')user.usertype='cashier';await adapters.authorize(scopes);saves++;return {state:'verified',files:3,shops:1,bytes:200,sha256:'c'.repeat(64)};}};
 require('../api/src/services/books-pairing-runtime').attach(app,host);
 const protect=(req,res,next)=>{authCalls++;req.db={databaseName:scope.databaseName};req.user=user;req.tenantContext={validated:true,licenseId:new ObjectId(scope.licenseId),branchId:new ObjectId(scope.branchId)};if(mode==='token')req.isScopedApiToken=true;next();};
 app.use('/books',require('../api/src/routes/books-pairing').createRouter({protect}));const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const post=async (body,action='export')=>{const response=await fetch('http://127.0.0.1:'+server.address().port+'/books/connector-backup/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};};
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
  mode='cancel';response=await post(input);assert.equal(response.body.data.state,'cancelled');assert.equal(saves,1);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
