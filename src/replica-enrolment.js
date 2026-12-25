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

function verifyPolicy(activation,identity) {
  if (!Object.hasOwn(identity,'devicePolicy') && !Object.hasOwn(activation,'devicePolicy')) return null;
  const p=identity.devicePolicy;
  if (!p || !isDeepStrictEqual(activation.devicePolicy,p) ||
      p.version!==1 || p.deviceType!=='connected_desktop' || p.mode!=='selected' ||
      !Number.isSafeInteger(p.revision) || p.revision<1 || !Array.isArray(p.offline) ||
      !p.offline.length || p.offline.length>500 || new Set(p.offline).size!==p.offline.length ||
      !Array.isArray(p.operating) || !Array.isArray(p.registers) || !Array.isArray(identity.branchIds) ||
      p.offline.length!==identity.branchIds.length ||
      p.offline.some(id=>typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id) ||
        !identity.branchIds.includes(id) || !p.operating.includes(id))) conflict();
  return p;
}

function verifyResume(saved, deviceId, policy) {
  if (!saved || saved.deviceId!==deviceId || !isDeepStrictEqual(saved.devicePolicy,policy)) conflict();
}

module.exports={isEmpty,verifyPolicy,verifyResume};
