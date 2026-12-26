'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const lan=require('../api/src/utils/lan-terminal');

test('managed servers require encrypted terminals and standalone tills keep their existing LAN path', t=>{
  const previous=process.env.POSNIC_MANAGED_PROFILE;
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'terminal-scope-'));
  t.after(()=>{
    if(previous===undefined)delete process.env.POSNIC_MANAGED_PROFILE;
    else process.env.POSNIC_MANAGED_PROFILE=previous;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const external={remoteAddress:'192.0.2.3'};
  delete process.env.POSNIC_MANAGED_PROFILE;
  assert.equal(lan.allowPlain(external),true);
  const file=process.env.POSNIC_MANAGED_PROFILE=path.join(dir,'profile.json');
  assert.equal(lan.allowPlain(external),false);
  for(const deviceType of ['branch_server','business_server','connected_desktop']){
    fs.writeFileSync(file,JSON.stringify({managed:true,devicePolicy:{deviceType}}));
    assert.equal(lan.allowPlain(external),deviceType==='connected_desktop');
    for(const remoteAddress of ['::1','::ffff:127.0.0.1','127.0.0.1'])
      assert.equal(lan.allowPlain({remoteAddress}),true);
  }
  assert.equal(lan.approved(),false);
});
