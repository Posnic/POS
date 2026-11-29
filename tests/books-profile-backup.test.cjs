 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
test('shop profile switching keeps connector identities and backups isolated',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const root=fs.mkdtempSync(path.join(os.tmpdir(),'profile-backup-'));
 const {ShopProfiles}=require('../src/shop-profiles'),profiles=new ShopProfiles(root),other=profiles.add(),key=crypto.randomBytes(32);
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(text){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(text),c.final(),c.getAuthTag()]);},decryptString(bytes){const d=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(-16));return Buffer.concat([d.update(bytes.subarray(12,-16)),d.final()]).toString();}};
 const scopes=[{databaseName:'original-shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},{databaseName:'other-shop',licenseId:'c'.repeat(24),branchId:'d'.repeat(24)}],identities=[],files=[];
 for(const [index,id] of ['original',other].entries()){
  profiles.activate(id);const reopened=new ShopProfiles(root),directory=reopened.directory(reopened.state.active);assert.equal(directory,profiles.directory(id));fs.mkdirSync(directory,{recursive:true});
  const file=path.join(root,'backup-'+index+'.posbooks'),host=require('../src/books-pairing-host').create({directory,safeStorage,origin:'https://books.example.invalid',chooseConnectorBackupFile:async()=>file});
  host.prepare(scopes[index],{issuer:'https://books.example.invalid',workspaceId:'workspace-'+index,commandId:crypto.randomUUID(),secret:'pospair_'+crypto.randomBytes(32).toString('hex')});identities.push(host.inspect(scopes[index]).identity);
  const saved=await host.exportConnectorBackup({passphrase:'test-profile-backup-password'},{readScopes:()=>host.backupScopes(),authorize:async values=>{assert.deepEqual(values,[scopes[index]]);}});assert.equal(saved.shops,1);
  const backup=require('../src/books-connector-backup'),review=backup.reviewFile(file,'test-profile-backup-password');assert.deepEqual(review.scopes,[scopes[index]]);assert.equal(review.summary.sha256,saved.sha256);
  files.push(backup.open(fs.readFileSync(file),'test-profile-backup-password'));await host.stopSourceDispatchers();
 }
 assert.notEqual(identities[0].installationId,identities[1].installationId);
 assert.notEqual(files[0].files.find(row=>row.kind==='identity').sha256,files[1].files.find(row=>row.kind==='identity').sha256);
 profiles.activate('original');const reopened=new ShopProfiles(root),host=require('../src/books-pairing-host').create({directory:reopened.directory(reopened.state.active),safeStorage,origin:'https://books.example.invalid'});
 assert.deepEqual(host.inspect(scopes[0]).identity,identities[0]);assert.deepEqual(host.backupScopes(),[scopes[0]]);await host.stopSourceDispatchers();
});
