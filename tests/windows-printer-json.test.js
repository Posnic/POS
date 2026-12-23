'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inspect } = require('../src/windows-printer-transport');

function response(error, stdout = '', stderr = '') {
  return (_exe, _args, _options, callback) => {
    process.nextTick(() => callback(error, stdout, stderr));
    return { stdin: { on() {}, end() {} } };
  };
}
for (const [name, error, stdout, stderr, expected] of [
  ['timeout with empty output', { killed: true }, '', '', /timed out/],
  ['timeout with truncated JSON', { killed: true }, '{"printer":', '', /timed out/],
  ['missing PowerShell', { code: 'ENOENT' }, '', '', /PowerShell was not found/],
  ['startup failure', { message: 'exit 1' }, '', 'Access denied\nmore details', /Access denied/],
  ['structured helper failure', { message: 'exit 1' }, '{"error":"Spooler unavailable"}', '', /Spooler unavailable/],
  ['empty successful output', null, '', '', /Invalid Windows printer queue response/],
  ['truncated successful output', null, '{', '', /Invalid Windows printer queue response/],
  ['null output', null, 'null', '', /Invalid Windows printer queue response/],
  ['incomplete snapshot', null, '{}', '', /Incomplete Windows printer queue response/],
  ['wrong queue', null, '{"printer":"Other","jobs":[]}', '', /Incomplete Windows printer queue response/],
]) {
  test(name, async () => {
    await assert.rejects(inspect('Till', {}, false, undefined, response(error, stdout, stderr)), expected);
  });
}
test('valid UTF-8 snapshot preserves jobs and status', async () => {
  const snapshot = { printer: 'Till', jobs: [{ id: 7, document: 'Receipt', error: true }] };
  assert.deepEqual(await inspect('Till', {}, false, undefined, response(null, '\uFEFF' + JSON.stringify(snapshot))), snapshot);
});

const script = fs.readFileSync(path.join(__dirname, '../src/windows-printer-health.ps1'), 'utf8');
function probe(failCim = false) {
  const mocks = `
function Get-PrintJob { throw 'PrintManagement unavailable' }
function Get-CimInstance {
  param($ClassName)
  if ($ClassName -eq 'Win32_Printer') {
    [pscustomobject]@{ Name='Till, Main'; PortName='LPT1:'; PrinterStatus=3 }
  } else {
    ${failCim ? "throw 'CIM unavailable'" : `
    [pscustomobject]@{Name='Till, Main, 7';JobId=7;Document='Original receipt';JobStatus='Paused';Status='Error'}
    [pscustomobject]@{Name='Other, 8';JobId=8;Document='Other receipt';JobStatus='';Status='OK'}
    `}
  }
}
`;
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', mocks + script], {
    input: JSON.stringify({ printer: 'Till, Main' }), encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
}
test('Windows CIM fallback retains only the exact queue and its blocked job', { skip: process.platform !== 'win32' }, () => {
  const result = probe();
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  const snapshot = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
  assert.equal(snapshot.printer, 'Till, Main');
  assert.deepEqual(snapshot.jobs, [{ id: 7, document: 'Original receipt', status: 'Paused Error', error: true }]);
});
test('both Windows query failures remain failures, never an empty queue', { skip: process.platform !== 'win32' }, () => {
  const result = probe(true);
  assert.equal(result.status, 1);
  const snapshot = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
  assert.match(snapshot.error, /CIM unavailable/);
  assert.equal(snapshot.jobs, undefined);
});

test('warm Windows checks isolate queued jobs across consecutive inspections', { skip: process.platform !== 'win32' }, () => {
  const script = fs.readFileSync(path.join(__dirname, '../src/windows-printer-health.ps1'), 'utf8');
  const mocks = `
$persistentProbe = $true
function Get-CimInstance { [pscustomobject]@{Name='Till';PortName='LPT1:';PrinterStatus=3} }
function Get-PrintJob {
  if (!$global:seen) {
    $global:seen = $true
    [pscustomobject]@{ID=9;DocumentName='Receipt';JobStatus='Paused'}
  }
}
`;
  const input = (JSON.stringify({ printer: 'Till' }) + '\n').repeat(2);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', mocks + script],
    { input, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  const snapshots = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].jobs[0].error, true);
  assert.deepEqual(snapshots[1].jobs, []);
});
