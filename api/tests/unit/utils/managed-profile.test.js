'use strict';

const { permitted, preparedEntries } = require('../../../src/utils/managed-profile');
const fs = require('node:fs/promises');

test('only a complete additive assignment unlocks a new branch on this desktop', async () => {
  const a = 'a'.repeat(24);
  const b = 'b'.repeat(24);
  const register = 'c'.repeat(24);
  const first = {
    version: 1,
    revision: 1,
    deviceType: 'connected_desktop',
    mode: 'selected',
    operating: [a],
    offline: [a],
    registers: [{ branchId: a, ids: [register] }],
  };
  const second = {
    ...first,
    revision: 2,
    operating: [a, b],
    offline: [a, b],
    registers: [...first.registers, { branchId: b, ids: [register] }],
  };
  const saved = { managed: true, deviceId: 'till', devicePolicy: first };
  const read = jest.spyOn(fs, 'readFile').mockResolvedValue(JSON.stringify(saved));
  const ready = {
    deviceId: 'till',
    revision: 2,
    baseRevision: 1,
    branches: [a, b],
    policy: second,
  };
  const db = (patch) => ({
    collection: () => ({
      findOne: async () => ({ initialSyncComplete: true, replicaReady: { ...ready, ...patch } }),
    }),
  });
  try {
    expect(await permitted(db({}), b, register)).toBe(true);
    const entries = [{ branch_id: b }, { branch_id: a }];
    expect(await preparedEntries(db({ revision: 1, branches: [a] }), entries)).toEqual([
      { branch_id: a },
    ]);
    expect(await preparedEntries(db({}), entries)).toEqual(entries);
    expect(await preparedEntries(db({ deviceId: 'different' }), entries)).toEqual([]);
    expect(await permitted(db({}), b, a)).toBe(false);
    for (const patch of [
      { deviceId: 'other' },
      { baseRevision: 2 },
      { branches: [b] },
      { policy: { ...second, registers: second.registers.slice(1) } },
      { policy: { ...second, mode: 'suspended' } },
    ]) {
      expect(await permitted(db(patch), b, register)).toBe(false);
    }
  } finally {
    read.mockRestore();
  }
});

test('a server serves only its exact prepared scope and never self-expands', async () => {
  const a = 'a'.repeat(24);
  const b = 'b'.repeat(24);
  const register = 'c'.repeat(24);
  const policy = {
    version: 1,
    revision: 1,
    deviceType: 'branch_server',
    mode: 'selected',
    operating: [a],
    offline: [a],
    registers: [{ branchId: a, ids: [register] }],
  };
  const binding = { managed: true, deviceId: 'server', devicePolicy: policy };
  const ready = { revision: 1, deviceId: 'server', branches: [a] };
  const read = jest.spyOn(fs, 'readFile').mockImplementation(async () => JSON.stringify(binding));
  const db = {
    collection: () => ({
      findOne: async () => ({ initialSyncComplete: true, replicaReady: ready }),
    }),
  };
  try {
    expect(await permitted(db, a, register)).toBe(true);
    expect(await permitted(db, b)).toBe(false);
    expect(await permitted(db, a, b)).toBe(false);
    ready.branches = [a, b];
    expect(await permitted(db, a)).toBe(false);
    policy.operating = policy.offline = [a, b];
    expect(await permitted(db, b)).toBe(false);
    policy.deviceType = 'business_server';
    expect(await permitted(db, b)).toBe(true);
    expect(await permitted(db, b, register)).toBe(false);
    ready.revision = 2;
    expect(await permitted(db, b)).toBe(false);
  } finally {
    read.mockRestore();
  }
});
