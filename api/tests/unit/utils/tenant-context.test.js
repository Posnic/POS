jest.mock('mongoose', () => {
  return {
    connection: { db: null },
  };
});

const mongoose = require('mongoose');
const {
  attachTenantContext,
  setActiveTenantContext,
  idString,
  TenantContextError,
} = require('../../../src/utils/tenant-context');

const USER = '507f1f77bcf86cd799439011';
const BRANCH = '507f1f77bcf86cd799439012';
const OTHER_BRANCH = '507f1f77bcf86cd799439013';
const LICENSE = '507f1f77bcf86cd799439014';

const makeDb = ({ branch = true, user = true } = {}) => ({
  collection: jest.fn((name) => ({
    findOne: jest
      .fn()
      .mockResolvedValue(
        name === 'branches'
          ? branch
            ? { _id: BRANCH, branch_name: 'Main Branch' }
            : null
          : user
            ? { _id: USER }
            : null
      ),
  })),
});

describe('tenant context', () => {
  beforeEach(() => {
    mongoose.connection.db = makeDb();
  });

  test('converts a BSON ObjectId without recursing through its id accessor', () => {
    const objectId = { toHexString: () => BRANCH };
    Object.defineProperty(objectId, '_id', { get: () => objectId });
    expect(idString(objectId)).toBe(BRANCH);
  });

  test('suspension filters apply to both lookups only for session-scoped installations', async () => {
    const saved = process.env.POSNIC_SESSION_BRANCH_LICENSE;
    const managed = process.env.POSNIC_MANAGED_PROFILE;
    try {
      delete process.env.POSNIC_MANAGED_PROFILE;
      process.env.POSNIC_SESSION_BRANCH_LICENSE = LICENSE;
      for (const license of [LICENSE, OTHER_BRANCH]) {
        const db = makeDb();
        mongoose.connection.db = db;
        await attachTenantContext({ session: {} }, { _id: USER, license, branch_id: BRANCH });
        for (const name of ['branches', 'users']) {
          const idx = db.collection.mock.calls.findIndex(([collection]) => collection === name);
          const [criteria] = db.collection.mock.results[idx].value.findOne.mock.calls[0];
          if (license === LICENSE) {
            expect(criteria).toMatchObject({
              is_active: { $ne: false },
              isActive: { $ne: false },
              disabled: { $ne: true },
              activate: { $ne: false },
            });
          } else {
            expect(criteria).not.toHaveProperty('is_active');
          }
        }
      }
    } finally {
      if (saved === undefined) delete process.env.POSNIC_SESSION_BRANCH_LICENSE;
      else process.env.POSNIC_SESSION_BRANCH_LICENSE = saved;
      if (managed !== undefined) process.env.POSNIC_MANAGED_PROFILE = managed;
    }
  });

  test('uses an explicit query branch and the authenticated license', async () => {
    const req = {
      session: { selectedBranchId: BRANCH },
      body: { license_id: OTHER_BRANCH },
      query: { branch_id: OTHER_BRANCH, branch: BRANCH, license: OTHER_BRANCH },
      headers: {},
    };
    const user = { _id: USER, license: LICENSE, branch_id: OTHER_BRANCH };

    const context = await attachTenantContext(req, user);

    expect(context.branchId.toString()).toBe(OTHER_BRANCH);
    expect(context.branchName).toBe('Main Branch');
    expect(context.licenseId.toString()).toBe(LICENSE);
    expect(req.body.license_id).toBe(LICENSE);
    expect(req.query.branch_id).toBe(OTHER_BRANCH);
    expect(req.query.branch).toBe(OTHER_BRANCH);
    expect(req.query.license).toBe(LICENSE);
  });

  test('simultaneous tills and report filters do not overwrite the active selling branch', async () => {
    const saved = process.env.POSNIC_SESSION_BRANCH_LICENSE;
    process.env.POSNIC_SESSION_BRANCH_LICENSE = LICENSE;
    try {
      const till = () => ({
        session: { selectedBranchId: BRANCH, branch_id: BRANCH, register_id: 'one' },
        user: { _id: USER, license: LICENSE },
        headers: {},
        query: {},
        body: {},
      });
      const left = till(),
        right = till();
      setActiveTenantContext(left, { branchId: OTHER_BRANCH, licenseId: LICENSE });
      expect(left.session.register_id).toBeUndefined();
      expect(right.session.register_id).toBe('one');
      left.query.branch_id = BRANCH;
      right.query.branch_id = OTHER_BRANCH;
      const [a, b] = await Promise.all(
        [left, right].map((req) => attachTenantContext(req, req.user))
      );
      expect(String(a.branchId)).toBe(BRANCH);
      expect(String(b.branchId)).toBe(OTHER_BRANCH);
      expect(left.session.selectedBranchId).toBe(OTHER_BRANCH);
      expect(right.session.selectedBranchId).toBe(BRANCH);
      expect(right.session.register_id).toBe('one');
    } finally {
      if (saved === undefined) delete process.env.POSNIC_SESSION_BRANCH_LICENSE;
      else process.env.POSNIC_SESSION_BRANCH_LICENSE = saved;
    }
  });

  test('uses the selected session branch when the request has no branch override', async () => {
    const req = {
      session: { selectedBranchId: BRANCH },
      body: {},
      query: {},
      headers: {},
    };
    const user = { _id: USER, license: LICENSE, branch_id: OTHER_BRANCH };

    const context = await attachTenantContext(req, user);

    expect(context.branchId.toString()).toBe(BRANCH);
    expect(context.licenseId.toString()).toBe(LICENSE);
  });

  test('an old background header cannot undo a confirmed switch during lost reply recovery', async () => {
    const req = {
      session: {
        selectedBranchId: OTHER_BRANCH,
        branch_id: OTHER_BRANCH,
        explicitTillBranch: true,
      },
      query: {},
      body: {},
      headers: { 'x-branch-id': BRANCH },
    };
    const user = { _id: USER, license: LICENSE };
    const context = await attachTenantContext(req, user);
    expect(context.branchId.toString()).toBe(BRANCH);
    expect(req.session.selectedBranchId).toBe(OTHER_BRANCH);
    expect(req.session.branch_id).toBe(OTHER_BRANCH);
    req.headers = {};
    const active = await attachTenantContext(req, user);
    expect(active.branchId.toString()).toBe(OTHER_BRANCH);
  });

  test('prefers the X-Branch-Id header over query and session branches', async () => {
    const req = {
      session: { selectedBranchId: OTHER_BRANCH },
      body: {},
      query: { branch_id: OTHER_BRANCH },
      headers: { 'x-branch-id': BRANCH },
    };
    const user = { _id: USER, license: LICENSE };

    const context = await attachTenantContext(req, user);

    expect(context.branchId.toString()).toBe(BRANCH);
  });

  test('rejects a branch outside the current user or license', async () => {
    mongoose.connection.db = makeDb({ branch: false });
    const req = { session: { selectedBranchId: BRANCH }, body: {}, query: {} };
    const user = { _id: USER, license: LICENSE };

    await expect(attachTenantContext(req, user)).rejects.toBeInstanceOf(TenantContextError);
  });

  test('rejects a branch not present in the user branch access', async () => {
    mongoose.connection.db = makeDb({ user: false });
    const req = { session: { selectedBranchId: BRANCH }, body: {}, query: {} };
    const user = { _id: USER, license: LICENSE };

    await expect(attachTenantContext(req, user)).rejects.toBeInstanceOf(TenantContextError);
  });
});
