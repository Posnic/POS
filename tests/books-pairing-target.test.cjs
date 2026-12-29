'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {resolve}=require('../src/books-pairing-target');
test('normal POS packages ignore development issuer overrides',()=>{
 const developmentOrigin='https://example.invalid';
 for(const mode of [undefined,'development','other'])assert.equal(resolve({packaged:true,mode,developmentOrigin}),null);
 assert.deepEqual(resolve({packaged:false,developmentOrigin}),{origin:developmentOrigin});
});
test('local mode refuses missing, disabled, malformed and non-local host records',t=>{
 const appData=fs.mkdtempSync(path.join(os.tmpdir(),'pairing-target-'));
 const directory=path.join(appData,'Posnic Books Local Web'),file=path.join(directory,'desktop-local-host.json');
 fs.mkdirSync(directory);
 t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(directory);fs.rmdirSync(appData);});
 const read=()=>resolve({packaged:true,mode:'local-paired',appData,developmentOrigin:'https://example.invalid'});
 assert.throws(read);
 for(const origin of ['http://127.0.0.1:43940','https://127.0.0.1:43980','https://127.0.0.1:43940@outside.invalid','https://localhost:43940']){
  fs.writeFileSync(file,JSON.stringify({config:{enabled:true,origin},ca:'-----BEGIN CERTIFICATE-----'}));
  assert.throws(read,/Invalid local Books host/);
 }
 fs.writeFileSync(file,JSON.stringify({config:{enabled:false,origin:'https://127.0.0.1:43940'},ca:'-----BEGIN CERTIFICATE-----'}));
 assert.throws(read,/Invalid local Books host/);
 fs.writeFileSync(file,'x'.repeat(32769));assert.throws(read,/Invalid Books host file/);
});
test('desktop package includes connector modules and local accounting reader dependencies',()=>{
 const {files}=require('../package.json').build;
 const seen=new Set();
 function visit(name){
  if(seen.has(name))return;
  seen.add(name);
  assert.ok(files.includes(name)||(files.includes('src/books-*.js')&&/^src\/books-[^/]+\.js$/.test(name)),name);
  const code=fs.readFileSync(path.resolve(__dirname,'..',name),'utf8');
  for(const [,dep] of code.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)){
   visit(path.posix.join(path.posix.dirname(name),dep.endsWith('.js')?dep:dep+'.js'));
  }
 }
 for(const file of fs.readdirSync(path.resolve(__dirname,'../src')).filter(name=>/^books-.*\.js$/.test(name)))visit('src/'+file);
 visit('api/src/v1/accounting-export.js');
 assert.ok(seen.has('api/src/v1/accounting-source.js'));
});
