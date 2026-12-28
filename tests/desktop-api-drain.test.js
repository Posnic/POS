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
