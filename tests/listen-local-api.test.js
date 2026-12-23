const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { listenLocalApi } = require('../src/listen-local-api');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-bind-'));
  const file = path.join(directory, '.ports.json');
  fs.writeFileSync(file, JSON.stringify({ mongoPort: 47373, apiPort: 5555, appName: 'test' }));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, file };
}
function server(t, body) {
  const instance = http.createServer((req, res) => res.end(body));
  t.after(() => new Promise(resolve => instance.listening ? instance.close(resolve) : resolve()));
  return instance;
}
function response(port) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}`, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

test('a port taken after startup selection falls back without replacing the other app', async t => {
  const { directory, file } = fixture(t);
  const first = server(t, 'other shop');
  await new Promise(resolve => first.listen(0, resolve));
  const occupied = first.address().port;
  const own = server(t, 'this shop');
  const env = {};
  const actual = await listenLocalApi(own, { port: occupied, userDataPath: directory, env, warn() {} });
  assert.notEqual(actual, occupied);
  assert.equal(env.PORT, String(actual));
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { mongoPort: 47373, apiPort: actual, appName: 'test' });
  assert.equal(await response(occupied), 'other shop');
  assert.equal(await response(actual), 'this shop');
  assert.equal(own.listenerCount('error'), 0);
});

test('two profiles starting together both acquire distinct live listeners', async t => {
  const a = fixture(t), b = fixture(t), one = server(t, 'one'), two = server(t, 'two');
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const actual = await Promise.all([
    listenLocalApi(one, { port, userDataPath: a.directory, env: {}, warn() {} }),
    listenLocalApi(two, { port, userDataPath: b.directory, env: {}, warn() {} }),
  ]);
  assert.notEqual(actual[0], actual[1]);
  assert.ok(actual.includes(port));
  assert.equal(await response(actual[0]), 'one');
  assert.equal(await response(actual[1]), 'two');
});

test('non-conflict errors are surfaced without retry or changing the configured port', async () => {
  const instance = new EventEmitter();
  let attempts = 0;
  instance.listen = () => {
    attempts++;
    process.nextTick(() => instance.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' })));
  };
  const env = { PORT: '5555' };
  await assert.rejects(listenLocalApi(instance, { port: 5555, env }), { code: 'EACCES' });
  assert.equal(attempts, 1);
  assert.equal(env.PORT, '5555');
  assert.equal(instance.listenerCount('listening'), 0);
});

test('a saved-port write failure does not discard a successfully bound listener', async t => {
  const { directory } = fixture(t);
  const first = server(t, 'first'), second = server(t, 'second');
  await new Promise(resolve => first.listen(0, resolve));
  const warnings = [];
  const actual = await listenLocalApi(second, {
    port: first.address().port, userDataPath: path.join(directory, 'missing'),
    env: {}, warn: (...args) => warnings.push(args),
  });
  assert.equal(await response(actual), 'second');
  assert.equal(warnings.length, 2);
});
