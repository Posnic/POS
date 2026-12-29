'use strict';
jest.mock('../../../src/db/tenant-context', () => ({
  currentDb: jest.fn(),
  currentSecret: () => 'test-shadow-secret',
}));
jest.mock('../../../src/models/base.model', () => ({ changeUserLog: jest.fn().mockResolvedValue({ status: true }) }));
jest.mock('../../../src/models/user.model', () => ({ findById: jest.fn() }));
const jwt = require('jsonwebtoken');
const User = require('../../../src/models/user.model');
const { currentDb } = require('../../../src/db/tenant-context');
const { shadowLogin } = require('../../../src/controllers/shadow-login.controller');
const versions = require('../../../src/utils/auth-version');
test.each([0, 3])(
  'shadow credentials carry current account version %i and later resets revoke them',
  async (authVersion) => {
    const user = {
      _id: '507f1f77bcf86cd799439011',
      authVersion,
      email: 'test@example.com',
      active: true,
    };
    User.findById.mockReturnValue({ select: async () => user });
    currentDb.mockReturnValue({
      collection: () => ({ createIndex: async () => {}, insertOne: async () => {} }),
    });
    const token = jwt.sign(
      { purpose: 'shadow', uid: user._id, jti: 'test-once' },
      'test-shadow-secret',
      { expiresIn: '60s' }
    );
    const req = { headers: {}, query: { token }, session: {} };
    const res = { cookie: jest.fn(), set: jest.fn(), send: jest.fn() };
    await shadowLogin(req, res);
    const decoded = jwt.verify(res.cookie.mock.calls[0][1], 'test-shadow-secret');
    expect(versions.current(user, decoded)).toBe(true);
    expect(versions.current(user, req.session)).toBe(true);
    expect(versions.current({ ...user, authVersion: authVersion + 1 }, decoded)).toBe(false);
  }
);

describe('neutral portal outlet selection', () => {
  const ownerBranch = '507f1f77bcf86cd799439012';
  const user = {
    _id: '507f1f77bcf86cd799439011',
    license: '507f1f77bcf86cd799439013',
    branch_id: '507f1f77bcf86cd799439014',
    email: 'owner@example.test',
  };
  test.each(['assigned', 'revoked', 'closed'])('outlet is %s at sign-in', async state => {
    User.findById.mockReturnValue({ select: async () => user });
    const users = { findOne: jest.fn().mockResolvedValue(state === 'revoked' ? null : user) };
    const outlet = { _id: ownerBranch, branch_name: 'East' };
    const branches = { findOne: jest.fn().mockResolvedValue(state === 'closed' ? null : outlet) };
    const shadow_login_tokens = { createIndex: async () => {}, insertOne: jest.fn() };
    currentDb.mockReturnValue({
      collection: name => ({ users, branches, shadow_login_tokens })[name],
    });
    const token = jwt.sign(
      { purpose: 'shadow', actor: 'owner', uid: user._id, jti: 'once', ownerBranch },
      'test-shadow-secret',
      { expiresIn: '60s' }
    );
    const req = { headers: {}, query: { token }, session: {} };
    const res = { cookie: jest.fn(), set: jest.fn(), send: jest.fn(), status: jest.fn().mockReturnThis() };
    await shadowLogin(req, res);
    const query = users.findOne.mock.calls[0][0];
    expect(String(query['branch_access.branch_id'])).toBe(ownerBranch);
    expect(query).toMatchObject({ license: user.license, usertype: 'super_admin', activate: true });
    if (state !== 'assigned') {
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.cookie).not.toHaveBeenCalled();
      expect(req.session).toEqual({});
      return;
    }
    expect(req.session.selectedBranchId).toBe(ownerBranch);
    expect(req.session.ownerHandoffId).toBe('once');
    expect(shadow_login_tokens.insertOne).toHaveBeenCalledWith(expect.objectContaining({
      jti: 'once', actor: 'owner', targetUserId: String(user._id), ownerExpiresAt: expect.any(Date),
    }));
    expect(jwt.verify(res.cookie.mock.calls[0][1], 'test-shadow-secret')).toMatchObject({
      branch_id: ownerBranch, ownerHandoffId: 'once',
    });
    expect(res.send.mock.calls[0][0]).toContain('"branch_name":"East"');
  });
});

test.each([undefined, 1, 3])('requires a fresh reseller link after a shop pause (revision %s)', async supportRevision => {
  const grants = {
    createIndex: async () => {},
    insertOne: jest.fn(),
    findOne: jest.fn().mockResolvedValue({ revision: 2 }),
    updateOne: jest.fn(),
  };
  currentDb.mockReturnValue({ collection: () => grants });
  const claims = {
    purpose: 'shadow', uid: '507f1f77bcf86cd799439011', jti: 'pending-link',
    by: 'reseller:owner@example.test', actor: 'support',
    supportBranch: '507f1f77bcf86cd799439012', supportRevision,
  };
  const token = jwt.sign(claims, 'test-shadow-secret', { expiresIn: '60s' });
  const res = { cookie: jest.fn(), send: jest.fn(), status: jest.fn().mockReturnThis() };
  await shadowLogin({ headers: {}, query: { token }, session: {} }, res);
  expect(grants.findOne).toHaveBeenCalledWith({ jti: 'reseller-support-floor' });
  expect(res.status).toHaveBeenCalledWith(401);
  expect(res.cookie).not.toHaveBeenCalled();
});
