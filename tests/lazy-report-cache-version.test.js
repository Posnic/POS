const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildServiceWorker } = require('../frontend/gulpfile.js/sw');
const { publicDir } = require('../frontend/gulpfile.js/config');
test('a lazy report change invalidates the service worker even when boot bundles stay the same', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-price-cache-'));
  const previous = process.cwd();
  try {
    process.chdir(temp);
    fs.mkdirSync(path.join(publicDir, 'script', 'lazy'), { recursive: true });
    fs.mkdirSync(path.join(publicDir, 'style'), { recursive: true });
    fs.writeFileSync('sw-template.js', '__BUILD_HASH__ __PRECACHE__');
    fs.writeFileSync(path.join(publicDir, 'script', 'dashboard.js'), 'unchanged');
    const lazy = path.join(publicDir, 'script', 'lazy', 'reports.js');
    const build = () => new Promise((resolve, reject) => buildServiceWorker(e => e ? reject(e) : resolve(fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8'))));
    fs.writeFileSync(lazy, 'old pricing'); const before = await build();
    assert.equal(await build(), before);
    fs.writeFileSync(lazy, 'new pricing');
    const updated = await build();
    assert.notEqual(updated, before);
    fs.appendFileSync('sw-template.js', ' /* revised policy */');
    assert.notEqual((await build()).split(' ')[0], updated.split(' ')[0]);
  } finally {
    process.chdir(previous);
    if (path.dirname(path.resolve(temp)) === path.resolve(os.tmpdir())) fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('only the first report load bypasses the previous HTTP copy', async () => {
  const template = fs.readFileSync(path.join(__dirname, '../frontend/sw-template.js'), 'utf8');
  const listeners = {}, entries = new Map(), requests = [];
  const origin = 'https://shop.example';
  const cache = {
    match: async request => entries.get(request.url),
    put: async (request, response) => entries.set(request.url, response)
  };
  require('node:vm').runInNewContext(template.replace('__PRECACHE__', '[]'), {
    URL, self: { location: { origin }, addEventListener: (name, fn) => { listeners[name] = fn; } },
    caches: { open: async () => cache },
    fetch: async (request, options) => {
      requests.push([request.url, options?.cache]);
      return { ok: true, type: 'basic', clone() { return this; } };
    }
  });
  function get(pathname) {
    let pending;
    listeners.fetch({ request: { method: 'GET', url: origin + pathname }, respondWith(p) { pending = p; } });
    return pending;
  }
  const report = '/script/lazy/reports.js';
  const first = await get(report);
  assert.ok(first);
  assert.equal(await get(report), first);
  await get('/script/dashboard.12345678.js');
  assert.equal(get('/api/sales/salesReports'), undefined);
  assert.deepEqual(requests, [[origin + report, 'reload'], [origin + '/script/dashboard.12345678.js', undefined]]);
});
