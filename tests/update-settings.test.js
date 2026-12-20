/*
 * Automatic update preferences and the standalone Care boundary.
 *
 * "Check for updates automatically" is a setting a shop turns off for a
 * reason - a metered connection, a machine that must not change during a busy
 * week, an installation someone else supports. UpdateService honoured it. The
 * Updates window did not: it checked on open and then every thirty seconds
 * whatever the setting said. A setting that is quietly ignored is worse than no
 * setting at all, because it is believed.
 *
 * These are asserted against the source rather than a running window because
 * the failure is structural - a missing guard, a missing control - and that is
 * visible without a browser.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/* Sources are CRLF on Windows. Normalised on read so a pattern anchored
   with a newline after a closing brace matches here as it would on a
   runner - otherwise these tests pass or fail by line ending. */
const read = (...p) =>
  fs.readFileSync(path.join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n");

const UI = read("src/update-manager.html");
const SERVICE = read("src/update-service.js");
const INTEGRATION = read("src/update-integration.js");
const PRELOAD = read("src/preload.js");
const MAIN = read("src/main.js");

test('the automatic-update setting is reachable without editing a JSON file', () => {
  assert.match(UI, /id="setAutoCheck"/, 'no control for automatic checking');
  assert.match(UI, /id="setFrequency"/, 'no control for how often');
  assert.match(
    UI,
    /saveConfig\(\{\s*autoCheck/,
    'the control does not persist through update:config-save',
  );
});

test('and turning it off actually stops this window checking', () => {
  /* The regression that prompted this: the window polled regardless. */
  const init = UI.slice(UI.indexOf('DOMContentLoaded'));
  const guard = init.indexOf('if (!autoCheck)');
  const firstCheck = init.indexOf('setTimeout(() => doCheck()');
  const interval = init.indexOf('_autoCheckInterval = setInterval');

  assert.ok(guard > -1, 'the window never reads the autoCheck setting');
  assert.ok(
    guard < firstCheck && guard < interval,
    'the window schedules its checks before testing whether it is allowed to',
  );
  assert.match(
    init.slice(guard, guard + 200),
    /return;/,
    'reading the setting has to actually stop the scheduling',
  );
});

test('turning it off stops the polling already running, not only the next one', () => {
  /* Saved and then left ticking until restart would mean the shop watches it
     check again immediately after switching it off. */
  const save = UI.slice(UI.indexOf('async function saveSettings'));
  const body = save.slice(0, save.indexOf('\n    }'));
  assert.match(body, /clearInterval\(_autoCheckInterval\)/, 'the running poll is never cancelled');
});

test('the service honours the same setting on startup', () => {
  const fn = SERVICE.slice(SERVICE.indexOf('startAutoCheck()'));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  assert.match(body, /config\.autoCheck/, 'startAutoCheck ignores the setting');
  assert.match(
    body.slice(body.indexOf('config.autoCheck')),
    /return;/,
    'reading the setting must prevent the schedule being created',
  );
});

test('manual rollback has no renderer, preload, IPC or menu entry', () => {
  assert.doesNotMatch(UI, /btnRevert|revertPanel|doRevert/);
  assert.doesNotMatch(INTEGRATION + PRELOAD, /update:revert/);
  assert.doesNotMatch(MAIN, /Revert Last Update|assetUpdater\.revert\(/);
  assert.match(MAIN, /boot\.reverted/);
});
