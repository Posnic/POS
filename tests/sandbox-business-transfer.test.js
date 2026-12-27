'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  checkProfile,
  seed,
} = require('../scripts/sandbox/business-transfer-qa.cjs');
const profile = {
  NODE_ENV: 'development',
  POSNIC_QA_PROFILE: 'BusinessTransfer',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/PosnicQA01?replicaSet=posnicQA',
};
test('transfer seed is limited to the assigned disposable profile', () => {
  checkProfile(profile);
  for (const changes of [
    { NODE_ENV: 'production' },
    { POSNIC_QA_PROFILE: undefined },
    ...['PosnicDevelop', 'PosnicQA06', 'PosnicQA01/other'].map((name) => ({
      MONGODB_URI: profile.MONGODB_URI.replace('PosnicQA01', name),
    })),
    {
      MONGODB_URI: profile.MONGODB_URI.replace('127.0.0.1', 'example.invalid'),
    },
  ]) {
    assert.throws(
      () => checkProfile({ ...profile, ...changes }),
      assert.AssertionError,
    );
  }
});
test('reject shared databases, standalone servers and multi-member replicas before reading any collection', async () => {
  for (const [databaseName, hello] of [
    ['PosnicDevelop', null],
    ['PosnicQA01', {}],
    [
      'PosnicQA02',
      { setName: 'posnicQA', isWritablePrimary: true, hosts: ['a', 'b'] },
    ],
  ]) {
    await assert.rejects(
      seed({ databaseName, command: async () => hello }),
      assert.AssertionError,
    );
  }
});
