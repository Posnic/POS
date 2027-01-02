"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { portIsFree } = require("../src/local-ports");

test("API availability probe refuses a port held by a wildcard listener", async () => {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, resolve);
  });
  const port = listener.address().port;
  try {
    assert.equal(await portIsFree(port), false);
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
  assert.equal(await portIsFree(port), true);
});

test("database availability probe also refuses an IPv4 loopback listener", async () => {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  try {
    assert.equal(await portIsFree(listener.address().port), false);
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
});

test("an explicit data profile cannot attach to another profiles database", async () => {
  const Manager = require("../src/mongodb-manager");
  const manager = new Manager();
  manager.checkBundledMongoExists = () => true;
  manager.isPortOpen = async () => true;
  manager._ownsRunningMongo = () => false;
  const previous = process.env.POSNIC_USER_DATA;
  process.env.POSNIC_USER_DATA = "test-isolation";
  try {
    await assert.rejects(manager.start(), { code: "MONGODB_PROFILE_MISMATCH" });
    assert.equal(manager.isRunning, false);
    assert.equal(manager.usingExternal, false);
  } finally {
    if (previous === undefined) delete process.env.POSNIC_USER_DATA;
    else process.env.POSNIC_USER_DATA = previous;
  }
});

test("two running shops cannot select the same occupied sync status port", async () => {
  const { resolveSyncStatusPort } = require("../src/local-ports");
  const ports = { mongoPort: 47570, apiPort: 42570 };
  const assigned = await resolveSyncStatusPort(ports);
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(assigned, "127.0.0.1", resolve);
  });
  try {
    const other = await resolveSyncStatusPort(ports);
    assert.notEqual(other, assigned);
    assert.equal(await portIsFree(other), true);
  } finally {
    await new Promise(resolve => listener.close(resolve));
  }
});

 test('occupied saved ports are reassigned without connecting to the other listener', async () => {
  const fs=require('fs'),os=require('os'),path=require('path');
  const {resolveLocalPorts}=require('../src/local-ports');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'posnic-port-test-'));
  const servers=[net.createServer(),net.createServer()];
  try {
    for(const server of servers) await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const saved={mongoPort:servers[0].address().port,apiPort:servers[1].address().port};
    fs.writeFileSync(path.join(root,'.ports.json'),JSON.stringify(saved));
    const resolved=await resolveLocalPorts({appName:'isolated port test',userDataPath:root,ownsMongo:async()=>false});
    assert.notEqual(resolved.mongoPort,saved.mongoPort);assert.notEqual(resolved.apiPort,saved.apiPort);
    assert.equal(await portIsFree(resolved.mongoPort),true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.ports.json'))).mongoPort,resolved.mongoPort);
    fs.writeFileSync(path.join(root,'.ports.json'),JSON.stringify(saved));
    const owned=await resolveLocalPorts({appName:'isolated port test',userDataPath:root,ownsMongo:async p=>p===saved.mongoPort});
    assert.equal(owned.mongoPort,saved.mongoPort);
  } finally {for(const server of servers)await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});}
 });
 test('default-profile launches also refuse another shops database',async()=>{
  const Manager=require('../src/mongodb-manager');const manager=new Manager();
  manager.checkBundledMongoExists=()=>true;manager.isPortOpen=async()=>true;manager._ownsRunningMongo=async()=>false;
  await assert.rejects(manager.start(),{code:'MONGODB_PROFILE_MISMATCH'});
  assert.equal(manager.usingExternal,false);
 });

test("explicit profiles choose separate startup ranges and leave primary discovery alone", async t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { resolveLocalPorts, DISCOVERY_PORT, derive, MONGO_BASE, API_BASE } = require("../src/local-ports");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "till-ports-"));
  const options = name => ({ appName: "Test", userDataPath: path.join(root, name), isolated: true });
  const first = options("north");
  // Select two distinct ranges so the fixture is stable under random temp roots.
  const start = (profile, base) => derive(JSON.stringify([profile.appName, profile.userDataPath]), base);
  let second;
  for (let i = 0; i < 50; i++) {
    const other = options("south" + i);
    if ([MONGO_BASE, API_BASE].every(base => Math.abs(start(first, base) - start(other, base)) > 40)) {
      second = other;
      break;
    }
  }
  assert.ok(second);
  t.after(() => {
    for (const profile of [first, second]) {
      fs.rmSync(path.join(profile.userDataPath, ".ports.json"), { force: true });
      if (fs.existsSync(profile.userDataPath)) fs.rmdirSync(profile.userDataPath);
    }
    fs.rmdirSync(root);
  });
  const [a, b] = await Promise.all([resolveLocalPorts(first), resolveLocalPorts(second)]);
  assert.notEqual(a.apiPort, DISCOVERY_PORT);
  assert.notEqual(b.apiPort, DISCOVERY_PORT);
  assert.notEqual(a.apiPort, b.apiPort);
  assert.notEqual(a.mongoPort, b.mongoPort);
  fs.writeFileSync(path.join(first.userDataPath, ".ports.json"), JSON.stringify({ ...a, apiPort: DISCOVERY_PORT }));
  const restart = await resolveLocalPorts(first);
  assert.equal(restart.mongoPort, a.mongoPort);
  assert.equal(restart.apiPort, a.apiPort);
});

test("Windows can reserve the whole preferred sync block without preventing startup", async t => {
  const { resolveSyncStatusPort } = require("../src/local-ports");
  const { EventEmitter } = require("node:events");
  const attempts = [];
  t.mock.method(net, "createServer", () => {
    const server = new EventEmitter();
    server.listen = ({ port, host }) => {
      attempts.push([port, host]);
      if (port >= 50924 && port <= 51123) server.emit("error", new Error("EACCES"));
      else server.emit("listening");
    };
    server.close = done => done();
    return server;
  });

  for (const mongoPort of [47030, 47074]) {
    const port = await resolveSyncStatusPort({ mongoPort, apiPort: 42074 });
    assert.ok(port > 51123 && port < 52000);
    assert.deepEqual(attempts.slice(-2), [[port, undefined], [port, "127.0.0.1"]]);
  }
});

test("sync status allocation still stops when all candidates are unavailable", async t => {
  const { resolveSyncStatusPort } = require("../src/local-ports");
  let attempts = 0;
  t.mock.method(net.Server.prototype, "listen", function () {
    attempts++;
    this.emit("error", new Error("EADDRINUSE"));
    return this;
  });
  await assert.rejects(resolveSyncStatusPort({ mongoPort: 47899, apiPort: 42899 }), { code: "NO_FREE_PORT" });
  assert.ok(attempts > 0 && attempts <= 80);
});
