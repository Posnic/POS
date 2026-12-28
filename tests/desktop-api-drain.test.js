'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');
const vm = require('node:vm');

function stopDesktop(server) {
  const events = new EventEmitter();
  const app = fs.readFileSync(require.resolve('../api/app'), 'utf8');
  const hook = app.slice(app.indexOf('const { subscribe: sseSubscribe'), app.indexOf('const { protect: sseProtect'));
  const context = vm.createContext({
    process: events, global: { apiServer: server }, setInterval, clearInterval,
    SHUTDOWN_TIMEOUTS: { apiServer: 4000 },
    require: require('node:module').createRequire(require.resolve('../api/app')),
  });
  vm.runInContext(hook, context);
  const main = fs.readFileSync(require.resolve('../src/main'), 'utf8');
  return vm.runInContext(main.match(/function closeApiServer\(\) \{[\s\S]*?\n\}/)[0] +
    '\ncloseApiServer()', context);
}

test('desktop stops admitting late streams while closing the API', async t => {
  const bus = require('../api/src/realtime/event-bus');
  t.after(() => bus.resetForTests());
  await stopDesktop({ close(done) { done(); } });
  const res = new EventEmitter();
  assert.equal(bus.subscribe('training', res).reason, 'draining');
});

test('desktop finishes an active write and closes its newly idle socket', async t => {
  const bus = require('../api/src/realtime/event-bus');
  t.after(() => bus.resetForTests());
  const server = http.createServer();
  server.keepAliveTimeout = 8000;
  const agent = new http.Agent({keepAlive:true});
  t.after(() => { agent.destroy(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const incoming = once(server, 'request');
  const req = http.get({hostname:'127.0.0.1',port:server.address().port,agent});
  const response = once(req, 'response');
  const [,res] = await incoming;
  const stopping = stopDesktop(server);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(res.destroyed, false);
  res.end('saved');
  const [reply] = await response;
  let value = '';
  for await (const chunk of reply) value += chunk;
  assert.equal(value, 'saved');
  let timer;
  try {
    await Promise.race([stopping, new Promise((_,reject) => {
      timer = setTimeout(() => reject(Error('idle connection blocked shutdown')), 1500);
    })]);
  } finally { clearTimeout(timer); }
});

test('desktop releases an unused browser preconnection but finishes a partially received request', async t => {
  const net = require('node:net');
  const bus = require('../api/src/realtime/event-bus');
  const { listenLocalApi } = require('../src/listen-local-api');
  const server = http.createServer((req, res) => res.end('received'));
  const listen = server.listen.bind(server);
  server.listen = port => listen(port, '127.0.0.1');
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'drain-'));
  t.after(() => fs.rmdirSync(dir));
  const port = await listenLocalApi(server, { port: 0, env: {}, userDataPath: dir, warn() {} });
  const idle = net.connect(port, '127.0.0.1');
  const active = net.connect(port, '127.0.0.1');
  t.after(() => { idle.destroy(); active.destroy(); server.close(); bus.resetForTests(); });
  const firstBytes = new Promise(resolve => server.on('connection', socket => socket.once('data', resolve)));
  await Promise.all([once(idle, 'connect'), once(active, 'connect')]);
  active.write('POST /checkout HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n');
  await firstBytes;
  const stopped = stopDesktop(server);
  const reply = once(active, 'data');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(active.destroyed, false);
  active.end('Content-Length: 0\r\n\r\n');
  assert.match((await reply)[0].toString(), /received/);
  let timer;
  try {
    await Promise.race([stopped, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('unused connection held the API open')), 1200);
    })]);
  } finally { clearTimeout(timer); }
});
