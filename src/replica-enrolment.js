'use strict';
const {isDeepStrictEqual} = require('node:util');

function conflict() {
  throw Object.assign(new Error('This computer’s branch assignment could not be verified. Open a separate empty profile or contact the shop owner.'),{code:'LOCAL_SHOP_CONFLICT'});
}

async function isEmpty(db, collections) {
  if (!Array.isArray(collections) || !['sales','branches','users','items'].every(name=>collections.includes(name))) return false;
  for (const name of [...new Set([...collections,'purchases','_posnic_sync'])]) {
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
  const result={version:1,revision:p.revision,deviceType:'connected_desktop',mode:'selected',operating,offline,registers};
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

module.exports={isEmpty,verifyPolicy,verifyResume,profileBinding};
