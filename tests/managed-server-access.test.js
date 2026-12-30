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

test('an occupied terminal port retries only while the local server is open', t => {
  const { EventEmitter } = require('node:events');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'listener-test-'));
  const file = path.join(dir, 'profile.json');
  fs.writeFileSync(file, JSON.stringify({ managed: true, devicePolicy: { deviceType: 'branch_server' } }));
  const previous = process.env;
  t.after(() => {
    process.env = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env = {
    ...previous, POSNIC_MANAGED_PROFILE: file, POSNIC_LAN_TLS_HOST: '127.0.0.1',
    POSNIC_LAN_TLS_PORT: '14433', POSNIC_LAN_TLS_CERT: file, POSNIC_LAN_TLS_KEY: file, POSNIC_LAN_TLS_CA: file
  };
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(require('node:https'), 'createServer', () => Object.assign(new EventEmitter(), {
    starts: 0,
    listen(port, host) {
      assert.equal(port, 14433);
      assert.equal(host, '127.0.0.1');
      this.starts++;
    },
    close() { this.emit('close'); },
    closeAllConnections() {}
  }));
  const local = new EventEmitter();
  const active = lan.start({}, local);
  active.emit('error', { code: 'EADDRINUSE' });
  assert.equal(active.starts, 1);
  t.mock.timers.tick(1000);
  assert.equal(active.starts, 2);
  active.emit('error', { code: 'EADDRNOTAVAIL' });
  local.emit('close');
  t.mock.timers.tick(60000);
  assert.equal(active.starts, 2);
  const denied = lan.start({}, local);
  denied.emit('error', { code: 'EACCES' });
  t.mock.timers.tick(60000);
  assert.equal(denied.starts, 1);
  assert.equal(local.listenerCount('close'), 0);
  const busy = lan.start({}, local);
  for (const delay of [1000, 3000, 10000, 60000]) {
    busy.emit('error', { code: 'EADDRINUSE' });
    t.mock.timers.tick(delay);
  }
  assert.equal(busy.starts, 4);
  assert.equal(local.listenerCount('close'), 0);
  local.emit('close');
});
