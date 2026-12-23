'use strict';

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const raw = require('./raw-print-service');
const script = fs.readFileSync(path.join(__dirname, 'windows-printer-health.ps1'), 'utf8');

// Keep one read-only probe warm. Never cache a queue result or serialize
// unrelated printers behind a busy probe. Recovery still runs in isolation.
let probe;
function warmInspect(request) {
  if (!probe) {
    const loop = '$persistentProbe = $true\n' + script;
    const child = spawn(raw.powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', loop],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const state = { child, pending: null, buffer: '' };
    probe = state;
    const close = error => {
      if (probe !== state) return;
      probe = null;
      clearTimeout(state.timer);
      child.kill();
      if (state.pending) state.pending.reject(error);
    };
    state.close = close;
    child.on('error', close);
    child.stdin.on('error', close);
    child.stdout.on('error', close);
    child.on('exit', () => close(new Error('Printer inspection stopped')));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      state.buffer += chunk;
      if (state.buffer.length > 2 * 1024 * 1024) return close(new Error('Printer response too large'));
      if (!state.buffer.includes('\n')) return;
      const pending = state.pending;
      if (!pending) return close(new Error('Unexpected printer response'));
      let snapshot;
      try { snapshot = JSON.parse(state.buffer.trim()); } catch (error) { return close(error); }
      if (snapshot?.printer !== pending.printer || !Array.isArray(snapshot.jobs) || snapshot.error) {
        return close(new Error(snapshot?.error || 'Invalid printer response'));
      }
      clearTimeout(state.timer);
      state.buffer = '';
      state.pending = null;
      state.timer = setTimeout(close, 60000);
      state.timer.unref();
      for (const handle of [child, child.stdin, child.stdout]) handle.unref();
      pending.resolve(snapshot);
    });
  }
  const state = probe;
  clearTimeout(state.timer);
  for (const handle of [state.child, state.child.stdin, state.child.stdout]) handle.ref();
  return new Promise((resolve, reject) => {
    state.pending = { printer: request.printer, resolve, reject };
    state.timer = setTimeout(() => state.close(new Error('Windows queue inspection timed out')), 12000);
    state.child.stdin.write(JSON.stringify(request) + '\n');
  });
}

function inspect(printer, binding = {}, recover = false, action, run = execFile) {
  if (process.platform === 'win32' && !recover && !action && run === execFile && !probe?.pending) {
    return warmInspect({ printer, expectedPort: binding.port, pnpId: binding.pnpId });
  }
  return new Promise((resolve, reject) => {
    const child = run(raw.powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 12000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
        try {
          let result;
          try { result = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim()); } catch (_) { /* Report process failures before invalid output. */ }
          if (error) {
            const reason = error.killed ? 'Windows queue inspection timed out' :
              error.code === 'ENOENT' ? 'Windows PowerShell was not found' :
              String(result?.error || stderr || error.message).trim().split(/\r?\n/)[0].slice(0, 240);
            throw new Error('Could not inspect the Windows printer queue: ' + reason);
          }
          if (!result || typeof result !== 'object' || Array.isArray(result)) {
            throw new Error('Invalid Windows printer queue response');
          }
          if (result.error) throw new Error(result.error);
          if (action !== 'power' && (result.printer !== printer || !Array.isArray(result.jobs))) {
            throw new Error('Incomplete Windows printer queue response');
          }
          resolve(result);
        } catch (failure) { reject(failure); }
      });
    child.stdin.on('error', () => {}); // execFile reports helper failures.
    child.stdin.end(JSON.stringify({ printer, expectedPort: binding.port, pnpId: binding.pnpId, recover, action }));
  });
}

function powerGuidance(settings) {
  const messages = [];
  for (const [key, name, change] of [
    ['sleep', 'Sleep', 'Power Options → Change plan settings → Put the computer to sleep: Never'],
    ['hibernate', 'Hibernate', 'Power Options → Advanced settings → Sleep → Hibernate after: Never'],
    ['usbSuspend', 'USB selective suspend', 'Power Options → Advanced settings → USB settings → USB selective suspend: Disabled'],
  ]) {
    for (const [source, label] of [['ac', 'Plugged in'], ['dc', 'On battery']]) {
      const value = settings[key]?.[source];
      if (value === null || value === undefined) messages.push(`${name} (${label}): could not verify. Check ${change}.`);
      else if (value !== 0) messages.push(key === 'usbSuspend'
        ? `${name} (${label}) is enabled. If this printer disconnects after idle, temporarily test ${change} (${label}); restore it if there is no improvement.`
        : `${name} (${label}) is enabled. For a dedicated printing counter, set ${change} (${label}).`);
    }
  }
  if (settings.externalKeepAlive) messages.push('A separate Posnic printer keep-alive helper is running. Stop that helper and remove its Startup shortcut before enabling app initialization or idle commands; two writers can interrupt a ticket.');
  if (settings.externalKeepAlive === null) messages.push('Could not verify external keep-alive helpers. Do not run the diagnostic helper alongside app initialization or idle commands.');
  return messages;
}
let powerCache, powerPending;
async function systemSettings() {
  if (powerCache && Date.now() - powerCache.checkedAt < 60000) return powerCache;
  if (!powerPending) powerPending = inspect('', {}, false, 'power').then(settings => {
    powerCache = { ...settings, guidance: powerGuidance(settings), checkedAt: Date.now() };
    return powerCache;
  }).finally(() => { powerPending = null; });
  return powerPending;
}

module.exports = {
  inspect, systemSettings, powerGuidance,
  recover: (printer, binding) => inspect(printer, binding, true),
  initialize: ({ printer, file, document }) => {
    fs.writeFileSync(file, Buffer.from([0x1b, 0x40]), { mode: 0o600 });
    return raw.send({ printer, file, doc: document });
  },
  // The existing resident winspool writer retains the exact receipt bytes.
  // Never fall back to a second submission after an uncertain first attempt.
  submit: ({ printer, file, document }) => raw.send({ printer, file, doc: document }),
};
