'use strict';

const { runWithTenant } = require('../../../src/db/tenant-context');
const { open, active, workingBranch } = require('../../../src/utils/web-pos-registration');
const { stampSession } = require('../../../src/utils/auth-version');
const { ObjectId } = require('mongodb');

test('browser registrations are local and limited to the configured shop', async () => {
  const old = process.env.POSNIC_WEB_POS_DIRECTORY_DB;
  const policy = require('../../../src/sync/collections.json');
  expect(policy.local_only.web_pos_registrations).toBeTruthy();
  const rows = {
    createIndex: jest.fn().mockResolvedValue('expires'),
    insertOne: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
  };
  const tenant = { tenantDb: 'posnic_t_training', db: { collection: () => rows } };
  const user = { _id: new ObjectId(), license: new ObjectId(), authVersion: 3 };
  const branch = String(new ObjectId());
  const req = { session: {}, headers: { 'user-agent': 'Chrome/10 Private suffix' } };
  try {
    process.env.POSNIC_WEB_POS_DIRECTORY_DB = 'posnic_t_other';
    expect(await runWithTenant(tenant, () => open(req, user, branch))).toBeUndefined();
    expect(rows.insertOne).not.toHaveBeenCalled();
    process.env.POSNIC_WEB_POS_DIRECTORY_DB = tenant.tenantDb;
    const registration = await runWithTenant(tenant, () => open(req, user, branch));
    const [record] = rows.insertOne.mock.calls[0];
    expect(record.browser).toBe('Chrome');
    expect(Object.keys(record).sort()).toEqual([
      '_id',
      'actor',
      'branch',
      'browser',
      'expiresAt',
      'first',
      'last',
      'license',
      'version',
    ]);
    expect(registration).toBe(String(record._id));
    expect(await active(registration, user, branch)).toBe(false);
    delete process.env.POSNIC_WEB_POS_DIRECTORY_DB;
    rows.findOne.mockResolvedValueOnce(record).mockResolvedValueOnce(null);
    expect(await runWithTenant(tenant, () => workingBranch(registration, user))).toBe(
      String(branch)
    );
    expect(await runWithTenant(tenant, () => workingBranch(registration, user))).toBeNull();
    rows.updateOne
      .mockResolvedValueOnce({ matchedCount: 1 })
      .mockResolvedValueOnce({ matchedCount: 0 });
    expect(await runWithTenant(tenant, () => active(registration, user, branch))).toBe(true);
    expect(await runWithTenant(tenant, () => active(registration, user, branch))).toBe(false);
    expect(await active(undefined, user, branch)).toBe(true);
    expect(rows.findOne.mock.calls[0][0]).toMatchObject({
      _id: record._id,
      version: 3,
      actor: String(user._id),
      license: String(user.license),
      endedAt: { $exists: false },
    });
    stampSession(req, user, 'synthetic', { webPosRegistration: registration });
    expect(req.session.webPosRegistration).toBe(registration);
    stampSession(req, user);
    expect(req.session.webPosRegistration).toBeUndefined();
  } finally {
    if (old === undefined) delete process.env.POSNIC_WEB_POS_DIRECTORY_DB;
    else process.env.POSNIC_WEB_POS_DIRECTORY_DB = old;
  }
});
