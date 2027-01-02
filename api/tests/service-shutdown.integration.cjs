'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { shutdownHandler } = require('../src/utils/service-shutdown');

test('a second stop waits for outstanding HTTP writes and closes each pool once', async () => {
  const events = [];
  let drain;
  const stop = shutdownHandler({ close(cb) { drain = cb; events.push('stop accepting'); } },
    ['session', 'native', 'base', 'mongoose'].map(key => async () => events.push(key)),
    ok => events.push(ok));
  const first = stop();
  assert.equal(first, stop());
  await Promise.resolve();
  assert.deepEqual(events, ['stop accepting']);
  events.push('write completed');
  drain();
  await first;
  await stop();
  assert.deepEqual(events, ['stop accepting', 'write completed', 'session', 'native', 'base', 'mongoose', true]);
});
test('one cleanup rejection does not suppress other releases or report success', async () => {
  const events = [];
  await shutdownHandler({ close(cb) { cb(); } },
    [() => { throw new Error('failed'); }, async () => events.push('released')],
    ok => events.push(ok))();
  assert.deepEqual(events, ['released', false]);
});
test('failed HTTP drain does not close pools under active requests', async () => {
  const events = [];
  await shutdownHandler({ close(cb) { cb(new Error('failed')); } },
    [() => events.push('released')], ok => events.push(ok))();
  assert.deepEqual(events, [false]);
});

test('open dashboards end on stop, late streams cannot hold ordinary HTTP writes open', async t => {
  const bus = require('../src/realtime/event-bus');
  t.after(() => bus.resetForTests());
  const events = [];
  for (const db of ['a', 'a', 'b']) {
    assert.ok(bus.subscribe(db, { end() { events.push(db); } }).ok);
  }
  let drained;
  const stop = shutdownHandler({ close(cb) { drained = cb; } },
    [() => events.push('database closed')], ok => events.push(ok), bus.beginDrain);
  const done = stop();
  assert.equal(stop(), done);
  assert.equal(bus.subscriberCount('a'), 0);
  assert.equal(bus.subscriberCount('b'), 0);
  assert.equal(bus.subscribe('a', {}).reason, 'draining');
  assert.deepEqual(events, ['a', 'a', 'b']);
  events.push('sale completed');
  drained();
  await done;
  assert.deepEqual(events, ['a', 'a', 'b', 'sale completed', 'database closed', true]);
});

test('consuming an HTTP GET leaves its response subscribed until drain or disconnect', async t => {
  const bus = require('../src/realtime/event-bus');
  const http = require('node:http');
  const { Duplex } = require('node:stream');
  const { once } = require('node:events');
  t.after(() => bus.resetForTests());
  let response;
  const server = http.createServer((req, res) => {
    response = res;
    bus.subscribe('shop', res);
    res.write('retry: 3000\n\n');
    req.resume();
  });
  const socket = new Duplex({ read() {}, write(chunk, encoding, done) { done(); } });
  t.after(() => socket.destroy());
  // Feed the native HTTP parser in memory without opening a listening socket.
  server.emit('connection', socket);
  const incoming = once(server, 'request');
  socket.push('GET /events HTTP/1.1\r\nHost: localhost\r\n\r\n');
  const [req] = await incoming;
  if (!req.closed) await once(req, 'close');
  assert.equal(response.writableEnded, false);
  assert.equal(bus.publish('shop', { type: 'change', entity: 'items' }), 1);
  bus.beginDrain();
  assert.equal(response.writableEnded, true);
  assert.equal(bus.subscriberCount('shop'), 0);
});

test('a disconnected response releases its slot without removing a newer subscriber', () => {
  const bus = require('../src/realtime/event-bus');
  const { EventEmitter } = require('node:events');
  const old = new EventEmitter();
  bus.subscribe('shop', old);
  old.emit('close');
  assert.equal(bus.subscriberCount('shop'), 0);
  const current = new EventEmitter();
  bus.subscribe('shop', current);
  old.emit('close');
  assert.equal(bus.subscriberCount('shop'), 1);
  current.emit('close');
  bus.resetForTests();
});

test('a retry on the original HTTP socket cannot keep shutdown alive', async t => {
  const bus = require('../src/realtime/event-bus');
  const { Duplex } = require('node:stream');
  const { once } = require('node:events');
  t.after(() => bus.resetForTests());
  let wire = '';
  const socket = new Duplex({ read() {}, write(c, enc, done) { wire += c; done(); } });
  t.after(() => socket.destroy());
  const server = require('node:http').createServer((req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    const sub = bus.subscribe('shop', res);
    res.flushHeaders();
    if (!sub.ok) res.end('retry: 3000\n\n');
    else res.write('retry: 3000\n\n');
  });
  server.emit('connection', socket);
  const request = 'GET /events HTTP/1.1\r\nHost: localhost\r\n\r\n';
  const first = once(server, 'request');
  socket.push(request);
  await first;
  bus.beginDrain();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.writable, true);
  socket.push(request);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(wire, /Connection: close/i);
  assert.equal(socket.writableEnded, true);
  assert.equal(bus.subscriberCount('shop'), 0);
});
