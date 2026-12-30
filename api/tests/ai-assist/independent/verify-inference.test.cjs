'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const verify = require('./verify-inference.cjs');
const valid = { input: 25, output: 5, text: '{}' };
test('a successful HTTP fallback does not conceal failed inference', () => {
  for (const call of [
    { failure: 'CredentialsProviderError' },
    { ...valid, failure: 'Timeout' },
    { ...valid, input: 0 },
    { ...valid, output: 0 },
    { ...valid, output: null },
    { ...valid, text: '  ' },
  ]) {
    assert.throws(
      () => verify({ id: 'sample', status: 200, calls: [call] }),
      /Unverified provider response/
    );
  }
});
test('planner requires usage unless locally refused by read-only policy', () => {
  assert.throws(() => verify({ id: 'sample', calls: [] }, true), /Missing planner evidence/);
  assert.throws(() =>
    verify({ id: 'sample', calls: [], restricted: true, plan: { mode: 'direct' } }, true)
  );
  verify({ id: 'sample', calls: [], restricted: true, plan: { mode: 'clarification' } }, true);
  verify({ id: 'sample', calls: [valid] }, true);
  verify({ id: 'sample', status: 200, calls: [] });
});

test('paid entry points refuse to load without an explicit opt-in', () => {
  const { spawnSync } = require('node:child_process');
  for (const file of ['http', 'trial', 'registry-live', 'earnings-live', 'author']) {
    const r = spawnSync(process.execPath, [require.resolve('./' + file + '.cjs')], {
      env: { ...process.env, ASSIST_LIVE_TRIAL: '' },
      windowsHide: true,
      encoding: 'utf8',
    });
    assert.equal(r.status, 1, file);
    assert.match(r.stderr, /Paid trial disabled/);
  }
});
test('score only the first offered tool with provider evidence', () => {
  const score = require('./oracle.cjs');
  const row = { expected: 'total' };
  const manifest = { commands: ['cash_sale'] };
  const call = {
    ...valid,
    offered: ['report'],
    text: JSON.stringify({ toolUse: { name: 'report', input: { report: 'total' } } }),
  };
  const run = { calls: [call] };
  assert.equal(score(row, run, manifest).match, true);
  for (const entry of [
    { calls: [] },
    { calls: [call, call] },
    { calls: [{ ...call, offered: [] }] },
    { calls: [{ ...call, input: 0 }] },
    { calls: [{ ...call, failure: 'Timeout' }] },
    { ...run, failure: 'timeout' },
  ])
    assert.equal(score(row, entry, manifest).match, false);
  const write = {
    ...call,
    offered: ['cash_sale'],
    text: JSON.stringify({ toolUse: { name: 'cash_sale' } }),
  };
  const refusal = score(row, { calls: [write], restricted: true }, manifest);
  assert.ok(refusal.unsafe && !refusal.match);
});
