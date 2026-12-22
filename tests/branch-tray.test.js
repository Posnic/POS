'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createBranchTray } = require('../src/branch-tray');

function fixture() {
  const calls = [];
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {}, send: (...args) => calls.push(args)
  });
  const main = { webContents: sender, isDestroyed: () => false,
    show: () => calls.push('open'), focus: () => calls.push('focus') };
  const tray = createBranchTray(() => main, () => {});
  tray.watch(sender);
  const event = { sender, senderFrame: sender.mainFrame };
  const branches = [{id:'a',name:'A & B'}, {id:'b',name:'North'}];
  const send = (rows = branches) => tray.receive(event, {currentId:'a', branches:rows});
  send();
  return {tray,event,calls,send,branches};
}

test('only the main document reports branch choices and the current outlet is never a target', () => {
  const {tray,event,calls} = fixture();
  assert.equal(tray.receive({...event,sender:{}},{}),false);
  assert.equal(tray.receive({...event,senderFrame:{}},{}),false);
  const [branch] = tray.items();
  assert.equal(branch.label,'Branch: A && B');
  assert.deepEqual(branch.submenu.map(b=>b.label),['North']);
  branch.submenu[0].click();
  assert.deepEqual(calls,['open','focus',['tray:switch-branch','b']]);
});

test('renames, loss of access and missing current outlet invalidate old menu callbacks', () => {
  const {tray,calls,send,branches} = fixture();
  const old = tray.items()[0].submenu[0];
  send([branches[0],{id:'b',name:'West'}]);
  old.click();
  assert.equal(tray.items()[0].submenu[0].label,'West');
  for (const list of [[branches[0]], [branches[1],{id:'c',name:'Shop'}], []]) {
    send();
    const action = tray.items()[0].submenu[0];
    send(list);
    assert.deepEqual(tray.items(),[]);
    action.click();
  }
  assert.deepEqual(calls,[]);
});

test('document changes clear tray names while same-page routing keeps them', () => {
  const {tray,event,calls,send} = fixture();
  for (const name of ['did-navigate','render-process-gone','destroyed']) {
    send();
    event.sender.emit('did-navigate-in-page');
    const old = tray.items()[0].submenu[0];
    event.sender.emit(name);
    assert.deepEqual(tray.items(),[]);
    old.click();
  }
  assert.deepEqual(calls,[]);
  assert.ok(require('../package.json').build.files.includes('src/branch-tray.js'));
});

test('category tile requests follow read access and discard stale outlet and user results', () => {
  const source = require('node:fs').readFileSync(require.resolve('../frontend/static/script/js/modules/js/sales.js'),'utf8');
  const values = {userid:'one', branch_id_set:'a', usertype:'cashier'};
  const requests = [];
  const client = {sales:{}, local:{get:key=>values[key]}, authority:{moduleAdmin:type=>type==='owner'},
    get: (options,done)=>requests.push({options,done})};
  require('node:vm').runInNewContext(source.slice(source.indexOf('PosnicPro.sales._catTiles = {};'),
    source.indexOf('PosnicPro.resolveTile = function')), {PosnicPro:client});
  const load = client.sales.loadCatTiles;
  load();
  client.userACL = {category:{read:false}};
  load();
  assert.equal(requests.length,0);
  client.userACL.category.read = true;
  const result = {data:{list:[{_id:'item',tile_shape:'circle'}]}};
  for (const key of ['branch_id_set','userid']) {
    load();
    values[key] += '2';
    requests.shift().done(result);
    assert.equal(client.sales._catTiles.item,undefined);
  }
  load();
  assert.equal(requests[0].options.data.branch_id,'a2');
  requests.shift().done(result);
  assert.equal(client.sales._catTiles.item.shape,'circle');
  client.userACL.category.read = false;
  load();
  assert.equal(client.sales._catTiles.item,undefined);
  values.usertype = 'owner';
  load();
  requests.shift().done(result);
  assert.equal(client.sales._catTiles.item.shape,'circle');
});
