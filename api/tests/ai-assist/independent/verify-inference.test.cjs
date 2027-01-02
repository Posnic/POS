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

test('signed-in coverage counts live questions separately from local answers and failures', () => {
  function coverage(questions, records, model) {
    const counter = require('./app-coverage.cjs')(questions, model);
    for (const record of records) counter.record(record);
    return counter.summary();
  }
  const model = 'test-model';
  const call = { ...valid, model };
  const questions = ['First', 'Second', 'Third', 'Fourth'].map((question, i) => ({
    id: 'B00' + (i + 1),
    question,
  }));
  const records = questions.map(({ id }) => ({
    id,
    status: 200,
    calls: [call],
    reply: { answer: 'Example reply' },
  }));
  records[0].calls = [call, call];
  records[1].calls = [];
  records[2].status = 400;
  records[3].reply.answer = ' ';
  assert.deepEqual(coverage(questions, records, model), {
    questions: 4,
    liveResponses: 1,
    localResponses: 1,
    incomplete: 2,
  });
  assert.throws(() => coverage(questions, records.slice(1), model), /Missing/);
  assert.throws(() => coverage(questions, [...records, records[0]], model), /Repeated/);
  assert.throws(() => coverage(questions, records, 'another-model'), /Unexpected provider/);
  assert.throws(
    () => coverage([...questions, { id: 'B005', question: 'FIRST?' }], records, model),
    /Duplicate/
  );
  records[0].calls.push({ failure: 'Timeout' });
  assert.throws(() => coverage(questions, records, model), /Unverified/);
});

test('full signed-in coverage separates app calls from a planner-only run without exposing prompts', () => {
  const questions = Array.from({ length: 300 }, (_, index) => ({
    id: 'B' + String(index + 1).padStart(3, '0'),
    question: 'Synthetic item ' + (index + 1),
  }));
  const coverage = require('./app-coverage.cjs')(questions, 'test-model');
  for (const [index, { id }] of questions.entries()) {
    const calls = Array.from({ length: index < 5 ? 2 : 0 }, () => ({
      ...valid,
      model: 'test-model',
    }));
    coverage.record({ id, status: 200, reply: { answer: 'Synthetic text' }, calls });
  }
  assert.deepEqual(coverage.summary(), {
    questions: 300,
    liveResponses: 5,
    localResponses: 295,
    incomplete: 0,
  });
});
