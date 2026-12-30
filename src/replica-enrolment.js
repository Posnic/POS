'use strict';
const {isDeepStrictEqual} = require('node:util');

function conflict() {
  throw Object.assign(new Error('This computer’s branch assignment could not be verified. Open a separate empty profile or contact the shop owner.'),{code:'LOCAL_SHOP_CONFLICT'});
}

async function isEmpty(db, collections) {
  if (!Array.isArray(collections) || !['sales','branches','users','items'].every(name=>collections.includes(name))) return false;
  for (const name of [...new Set([...collections,'purchases','_posnic_sync','sync_outbox'])]) {
    if (await db.collection(name).findOne({}, {projection:{_id:1}})) return false;
  }
  return true;
}

function checkedIds(values) {
  if (!Array.isArray(values) || values.length>500 || new Set(values).size!==values.length ||
      values.some(id=>typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id))) conflict();
  return values.slice();
}

// Build a bounded local record from the enrollment schema. Never persist
// arbitrary fields supplied by either server response.
function localPolicy(p) {
  if (!Number.isSafeInteger(p?.revision) || p.revision<1 ||
      !Array.isArray(p.registers) || p.registers.length>500) conflict();
  const operating=checkedIds(p.operating);
  const offline=checkedIds(p.offline);
  if (!offline.length || !offline.every(id=>operating.includes(id))) conflict();
  const seen=new Set();
  let total=0;
  const registers=p.registers.map(row=>{
    if (!row || !operating.includes(row.branchId) || seen.has(row.branchId)) conflict();
    seen.add(row.branchId);
    const ids=checkedIds(row.ids);
    total+=ids.length;
    if (total>500) conflict();
    return {branchId:row.branchId,ids};
  });
  const deviceType=p.deviceType;
  if (!['connected_desktop','branch_server','business_server'].includes(deviceType) ||
      (deviceType==='branch_server' && offline.length!==1) ||
      (deviceType!=='connected_desktop' && !isDeepStrictEqual(operating,offline))) conflict();
  const result={version:1,revision:p.revision,deviceType,mode:'selected',operating,offline,registers};
  if (!isDeepStrictEqual(result,p)) conflict();
  return result;
}

function verifyPolicy(activation,identity) {
  if (!Object.hasOwn(identity,'devicePolicy') && !Object.hasOwn(activation,'devicePolicy')) return null;
  const policy=localPolicy(identity.devicePolicy);
  const branches=checkedIds(identity.branchIds);
  if (!isDeepStrictEqual(activation.devicePolicy,policy) || branches.length!==policy.offline.length ||
      !branches.every(id=>policy.offline.includes(id))) conflict();
  return policy;
}

function profileBinding(tenantDb,deviceId,policy) {
  if (typeof tenantDb!=='string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(tenantDb)) conflict();
  if (policy===null) return {tenantDb};
  if (typeof deviceId!=='string' || !/^[a-z0-9-]{1,80}$/i.test(deviceId)) conflict();
  return {tenantDb,managed:true,deviceId,devicePolicy:localPolicy(policy)};
}

function verifyResume(saved, deviceId, policy) {
  if (!saved || saved.deviceId!==deviceId || !isDeepStrictEqual(saved.devicePolicy,policy)) conflict();
}

// The local format contains only ASCII identifiers, integers, fixed keys
// and JSON punctuation. Reject escapes, whitespace and non-ASCII bytes.
// Encode only characters from this alphabet, never a response body.
const bindingAlphabet='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"{}[]:,';
function encodeBinding(record) {
  const text=JSON.stringify(record);
  if (!text || text.length>65536) conflict();
  const bytes=Buffer.alloc(text.length);
  for (let i=0;i<text.length;i++) {
    const index=bindingAlphabet.indexOf(text[i]);
    if (index<0) conflict();
    bytes[i]=bindingAlphabet.charCodeAt(index);
  }
  if (!isDeepStrictEqual(JSON.parse(bytes.toString('ascii')),record)) conflict();
  return bytes;
}

// Keep the identity within the desktop connector's read limit. Commit the
// binding before activating the agent and never replace an existing profile.
function persistBinding(fs,file,tenantDb,deviceId,policy) {
  const expected=profileBinding(tenantDb,deviceId,policy);
  const data=encodeBinding(expected);
  const flags=require('node:fs').constants;
  let fd,created=false;
  try {
    try {
      fd=fs.openSync(file,'wx+',0o600);
      created=true;
    } catch (error) {
      if (error.code!=='EEXIST') throw error;
      fd=fs.openSync(file,flags.O_RDONLY | (flags.O_NOFOLLOW || 0) | (flags.O_NONBLOCK || 0));
    }
    if (created) {
      fs.writeFileSync(fd,data);
      fs.fsyncSync(fd);
    }
    // NTFS file identifiers can exceed the exact range of a JS number.
    const stat=fs.fstatSync(fd,{bigint:true});
    if (!stat.isFile() || stat.size<1n || stat.size>65536n) conflict();
    const bytes=Buffer.alloc(Number(stat.size));
    if (fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length) conflict();
    if (created && !bytes.equals(data)) conflict();
    const saved=JSON.parse(bytes.toString('utf8'));
    if (saved?.tenantDb!==expected.tenantDb ||
        ((hasAssignment(saved) || policy) && !isDeepStrictEqual(saved,expected))) conflict();
    const current=fs.lstatSync(file,{bigint:true});
    if (!current.isFile() || current.dev!==stat.dev || current.ino!==stat.ino ||
        current.size!==stat.size) conflict();
  } finally {
    if (fd!==undefined) fs.closeSync(fd);
  }
}

function readOptional(file) {
  try { return JSON.parse(require('node:fs').readFileSync(file,'utf8')); }
  catch (error) { if (error.code==='ENOENT') return undefined; throw error; }
}

function hasAssignment(binding) {
  return binding!=null && ['managed','devicePolicy'].some(key=>Object.hasOwn(binding,key));
}

// A reset or interrupted restore can leave only one of the two files. Never
// interpret a missing identity as permission to open every local branch.
function managedAtStartup(identityFile,configFile) {
  try {
    const binding=readOptional(identityFile);
    if (hasAssignment(binding)) return true;
    return hasAssignment(readOptional(configFile));
  } catch { return true; }
}

// Offline billing can use a prepared identity while the cloud connection is
// unavailable. Starting replication requires both records to agree.
function verifySyncProfile(identityFile,config) {
  const binding=readOptional(identityFile);
  if (!hasAssignment(binding) && !hasAssignment(config)) return;
  if (binding?.managed!==true || !config?.devicePolicy) conflict();
  const expected=profileBinding(binding.tenantDb,config.deviceId,config.devicePolicy);
  if (!isDeepStrictEqual(expected,binding)) conflict();
}

module.exports={isEmpty,verifyPolicy,verifyResume,profileBinding,persistBinding,managedAtStartup,verifySyncProfile};
