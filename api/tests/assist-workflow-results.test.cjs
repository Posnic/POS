'use strict';
const test = globalThis.test ?? require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../scripts/assist-workflow-results');

const input = `TAP version 13
# [DASHBOARD CONTEXT] operator details
    ok 1 - Amount after discount
      ---
      duration_ms: 5.1
      type: 'test'
      ...
    1..1
ok 1 - Checkout
  ---
  duration_ms: 7.5
  type: 'test'
  ...
ok 2 - Returns
  ---
  duration_ms: 0
  type: 'test'
  ...
1..2
# tests 3
# suites 0
# pass 3
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 12
`;

test('workflow evidence keeps nested case identity and excludes diagnostics', () => {
  const result = summarize(input.replace(/\n/g, '\r\n'));
  assert.equal(result.durationMs, 12);
  assert.deepEqual(
    result.tests.map((row) => [row.id, row.ms]),
    [
      ['1.1', 5.1],
      ['1', 7.5],
      ['2', 0],
    ]
  );
  assert.doesNotMatch(result.tap, /operator details/);
  assert.deepEqual(summarize(result.tap), result);
});

test('workflow evidence rejects failed, skipped, duplicated and incomplete runs', () => {
  for (const [before, after] of [
    ['ok 1', 'not ok 1'],
    ['1..2', '1..1'],
    ['# tests 3', '# tests 2'],
    ['# pass 3', '# pass 2'],
    ['Returns', 'Returns # SKIP'],
    ['Returns', 'Checkout'],
    ['# skipped 0', '# skipped 1'],
    ['    1..1', ''],
    ['duration_ms: 5.1', ''],
    ['# todo 0', '# todo 1'],
    ['# duration_ms 12', ''],
    ['ok 2', 'ok 3'],
    ['# fail 0', '# fail 0\n# fail 0'],
    ['# cancelled 0', '# cancelled 1'],
  ])
    assert.throws(() => summarize(input.replace(before, after)), Error, before);
});
