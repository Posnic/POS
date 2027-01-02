'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { editRegisters } = require('../api/src/utils/branch-register-edit');

const original = [
  { register_id: 'a', register_name: 'East', active: true },
  { register_id: 'b', register_name: 'West' },
];
function edit(overrides) {
  return editRegisters({ register: original }, {
    register: ['South', 'North', 'Other'],
    register_ids: ['b', 'a', null],
    register_before: [['a', 'East'], ['b', 'West']],
    ...overrides,
  }, () => 'new');
}

test('register IDs and metadata follow a rename and reorder, new rows get new IDs', () => {
  const result = edit();
  assert.deepEqual(result.register, [
    { register_id: 'b', register_name: 'South' },
    { register_id: 'a', register_name: 'North', active: true },
    { register_id: 'new', register_name: 'Other' },
  ]);
  assert.equal(result.match, original);
  assert.equal(original[0].register_name, 'East');
});

test('reject stale snapshots, foreign IDs, repeated IDs and incomplete ID arrays', () => {
  for (const ids of [['a', 'foreign', null], ['b', 'b', null], ['b'], null]) {
    assert.equal(edit({ register_ids: ids }).code, 409);
  }
  assert.equal(edit({ register_before: [['a', 'Renamed'], ['b', 'West']] }).code, 409);
  assert.equal(edit({ register_before: [] }).code, 409);
});

test('require distinct names and explicit removal', () => {
  assert.equal(edit({ register: ['Front', ' front ', 'Back'] }).code, 400);
  assert.equal(edit({ register: ['', 'Front', 'Back'] }).code, 400);
  assert.deepEqual(edit({ register: [], register_ids: [] }).register, []);
});

test('legacy names retain the current ID and metadata without a snapshot', () => {
  const result = editRegisters({ register: original }, { register: ['East'] }, () => 'new');
  assert.deepEqual(result.register, [original[0]]);
});
