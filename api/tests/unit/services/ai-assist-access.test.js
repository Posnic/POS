'use strict';

jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn() }));
jest.mock('../../../src/middleware/auth', () => ({ operatorLogin: jest.fn((req) => req.login) }));
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  scope: (req) => req.scope,
  audit: jest.fn(),
}));
const Base = require('../../../src/models/base.model');
const platform = require('../../../src/services/ask-posnic-platform.service');
const access = require('../../../src/services/ai-assist-access');

let rows, req, res;
beforeEach(() => {
  jest.clearAllMocks();
  rows = {
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn(() => ({ toArray: async () => [] })),
    updateOne: jest.fn(),
    createIndex: jest.fn(),
  };
  Base.getDb.mockResolvedValue({
    collection: (name) => {
      expect(name).toBe('assist_access');
      return rows;
    },
  });
  req = {
    headers: {},
    assistAccess: { cloud: true },
    scope: { license: 'shop', branch_id: 'branch', user_id: 'operator' },
    login: { digest: 'sample', verifiedToken: true, expires: Math.floor(Date.now() / 1000) + 600 },
    sessionID: 'browser',
  };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
});

test.each([
  new Date(0),
  new Date(NaN),
  0,
  null,
  'invalid',
  new Date(Date.now() + 60000).toISOString(),
])('an expired or non-date expiry %p cannot authorize a change', async (expires) => {
  rows.findOne.mockResolvedValue({ mode: 'auto', expires });
  await expect(access.requireMode(req, 'write')).rejects.toMatchObject({ statusCode: 403 });
});
test.each([
  ['full', 'ask'],
  ['auto', 'auto'],
  ['ask', 'ask'],
  ['read', 'read'],
  ['unknown', 'read'],
])('an active preference %s resolves to %s', async (mode, expected) => {
  rows.findOne.mockResolvedValue({ mode, expires: new Date(Date.now() + 60000) });
  expect(await access.get(req)).toBe(expected);
});
test('a read restriction takes priority over an earlier automatic choice', async () => {
  rows.find.mockReturnValue({ toArray: async () => [{ mode: 'auto' }, { mode: 'read' }] });
  expect(await access.get(req)).toBe('read');
  expect(rows.updateOne).toHaveBeenCalledWith(
    expect.any(Object),
    { $setOnInsert: { mode: 'read', expires: new Date(req.login.expires * 1000) } },
    { upsert: true }
  );
});
test('an expired legacy preference cannot grant automatic approval', async () => {
  rows.find.mockReturnValue({ toArray: async () => [{ mode: 'auto', expires: new Date(0) }] });
  expect(await access.get(req)).toBe('read');
});
test('a previous browser choice alone does not grant a fresh login automatic approval', async () => {
  rows.find.mockReturnValue({
    toArray: async () => [{ _id: access.session(req, req.sessionID), mode: 'auto' }],
  });
  expect(await access.get(req)).toBe('ask');
});
test('a restored session requires a fresh choice after login expiry', async () => {
  req.login = { digest: 'old', expires: 1, restoredSessionID: 'browser' };
  expect(await access.get(req)).toBe('read');
  expect(rows.find).not.toHaveBeenCalled();
  delete req.login.restoredSessionID;
  await expect(access.get(req)).rejects.toMatchObject({ statusCode: 403 });
});
test('without cloud access a stale write preference is never used', async () => {
  req.assistAccess.cloud = false;
  expect(await access.get(req)).toBe('read');
  req.body = { mode: 'auto' };
  await access.set(req, res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(Base.getDb).not.toHaveBeenCalled();
});
test('saving a deliberate choice records the current expiry and an audit entry', async () => {
  req.body = { mode: 'ask' };
  await access.set(req, res);
  expect(rows.createIndex).toHaveBeenCalledWith({ expires: 1 }, { expireAfterSeconds: 0 });
  expect(rows.updateOne).toHaveBeenCalledWith(
    expect.any(Object),
    { $set: { mode: 'ask', expires: new Date(req.login.expires * 1000) } },
    { upsert: true }
  );
  expect(platform.audit).toHaveBeenCalledWith(req, 'assist_access_changed', { mode: 'ask' });
  expect(res.json).toHaveBeenCalledWith({ type: 'success', data: { mode: 'ask' } });
});
test('invalid choices never replace the saved mode', async () => {
  req.body = { mode: 'full' };
  await access.set(req, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(rows.updateOne).not.toHaveBeenCalled();
});
test('the review identity changes with the operator, shop, branch or login', () => {
  const id = access.session(req, 'login');
  for (const key of Object.keys(req.scope))
    expect(access.session({ ...req, scope: { ...req.scope, [key]: 'other' } }, 'login')).not.toBe(
      id
    );
  expect(access.session(req, 'new login')).not.toBe(id);
  expect(() => access.session(req, null)).toThrow('Sign in again');
});
