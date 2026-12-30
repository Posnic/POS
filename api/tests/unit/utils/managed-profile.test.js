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

test('counter message reads recheck both the cashier and the live register directory', async () => {
  const { registeredUser } = require('../../../src/utils/managed-profile');
  const branch = '1'.repeat(24);
  const register = '2'.repeat(24);
  const actor = '3'.repeat(24);
  const license = '4'.repeat(24);
  const records = {
    users: { registers: [register] },
    branches: { register: [{ register_id: register }] },
  };
  const model = {
    getCollection: (name) => ({
      findOne: async (filter) => {
        expect(filter).toMatchObject({
          disabled: { $ne: true },
          isActive: { $ne: false },
          is_active: { $ne: false },
          activate: name === 'users' ? true : { $ne: false },
        });
        return records[name];
      },
    }),
  };
  const check = () => registeredUser(model, branch, register, actor, license);
  expect(await check()).toBe(true);
  records.users.registers = ['5'.repeat(24)];
  expect(await check()).toBe(false);
  records.users.registers = [register];
  records.branches.register = [];
  expect(await check()).toBe(false);
  records.users = null;
  expect(await check()).toBe(false);
});

describe('prepared branch and register policy', () => {
  const [a, b, c, till, other] = ['1', '2', '3', '4', '5'].map((v) => v.repeat(24));
  const base = {
    version: 1,
    revision: 3,
    deviceType: 'connected_desktop',
    mode: 'selected',
    operating: [a, b],
    offline: [a],
    registers: [{ branchId: b, ids: [till] }],
  };
  const expanded = { ...base, revision: 4, offline: [a, b] };
  const db = (policy, patch = {}) => ({
    collection: () => ({
      findOne: async () => ({
        initialSyncComplete: true,
        replicaReady: {
          deviceId: 'till',
          baseRevision: 3,
          revision: policy.revision,
          branches: policy.offline,
          policy,
          ...patch,
        },
      }),
    }),
  });
  const bind = (devicePolicy) =>
    jest.spyOn(fs, 'readFile').mockResolvedValue(
      JSON.stringify({
        managed: true,
        deviceId: 'till',
        devicePolicy,
      })
    );
  afterEach(() => jest.restoreAllMocks());

  test.each([
    ['replacing an online register', { registers: [{ branchId: b, ids: [other] }] }],
    [
      'duplicating a register group',
      { registers: [...base.registers, { branchId: b, ids: [other] }] },
    ],
    ['repeating a branch', { offline: [a, b, b], revision: 5 }],
    ['changing a desktop into a server', { deviceType: 'business_server' }],
    ['adding unrelated online access', { operating: [a, b, c] }],
    [
      'removing an existing operating branch',
      { operating: [a, c], offline: [a, c], registers: [] },
    ],
    ['preparing without operating access', { operating: [a] }],
    [
      'adding a register outside the assignment',
      { registers: [...base.registers, { branchId: c, ids: [other] }] },
    ],
  ])('rejects %s', async (_reason, changes) => {
    bind(base);
    const state = db({ ...expanded, ...changes });
    expect(
      await preparedEntries(state, [{ branch_id: a }, { branch_id: b }, { branch_id: c }])
    ).toEqual([]);
    expect(await permitted(state, b, other)).toBe(false);
  });

  test('a partial initial download cannot unlock any of the enrolled branches', async () => {
    bind(expanded);
    expect(await permitted(db(expanded, { branches: [a] }), a)).toBe(false);
  });

  test('a mixed assignment preserves registers, including first assignment at approval', async () => {
    const spy = bind(base);
    expect(await permitted(db(expanded), b, till)).toBe(true);
    expect(await permitted(db(expanded), b, other)).toBe(false);
    spy.mockRestore();
    bind({ ...base, registers: [] });
    expect(await permitted(db(expanded), b, till)).toBe(true);
    expect(
      await permitted(
        db({ ...expanded, registers: [...base.registers, { branchId: a, ids: [other] }] }),
        a,
        other
      )
    ).toBe(false);
  });
});
