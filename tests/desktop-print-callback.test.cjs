'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function harness() {
  const source = fs.readFileSync(path.join(__dirname, '../src/hardware-manager.js'), 'utf8');
  const start = source.indexOf('  async _sendPrintJob(');
  let timer, callback, cleared = false, calls = 0;
  const method = vm.runInNewContext('({' + source.slice(start, source.indexOf('\n  async _printViaPdfFallback', start)) + '})._sendPrintJob', {
    process: { platform: 'linux' },
    setTimeout(fn, ms) { timer = { fn, ms }; return timer; },
    clearTimeout() { cleared = true; },
  });
  return {
    run: () => method({}, { deviceName: 'Label printer' }),
    window: { webContents: { print(_options, done) { calls++; callback = done; } } },
    method, get timer() { return timer; }, get cleared() { return cleared; },
    finish: (...args) => callback(...args), get calls() { return calls; },
  };
}

test('large Desktop jobs have time to spool and late success is accepted', async () => {
  const h = harness();
  const pending = h.method(h.window, { deviceName: 'Label printer' });
  assert.equal(h.timer.ms, 60000);
  h.finish(true);
  assert.equal((await pending).success, true);
  assert.equal(h.cleared, true);
  assert.equal(h.calls, 1);
});

test('missing callback never permits a duplicate automatic submission', async () => {
  const h = harness();
  const pending = h.method(h.window, { deviceName: 'Label printer' });
  h.timer.fn();
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.retryable, false);
  assert.match(result.error, /Windows print queue/);
  h.finish(true);
  assert.equal(h.calls, 1);
});
