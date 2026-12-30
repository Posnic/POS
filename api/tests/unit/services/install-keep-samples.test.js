'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../../../src/models/base.model');
const InstallService = require('../../../src/services/install.service');

afterEach(() => jest.restoreAllMocks());

test('setup preserves existing samples in the selected branch without running a replacement', async () => {
  const branchId = new ObjectId();
  const licenseId = new ObjectId();
  const countDocuments = jest.fn().mockResolvedValue(1);
  const collection = jest.fn((name) => {
    if (name === 'branches') return { findOne: jest.fn().mockResolvedValue({ _id: branchId }) };
    if (name === 'items') return { countDocuments };
    throw new Error('Unexpected sample write');
  });
  jest.spyOn(BaseModel, 'getDb').mockResolvedValue({ collection });
  const service = Object.create(InstallService.prototype);
  const input = { branchId, licenseId, keepExisting: true };
  const result = await service.reseedDemoData(input);
  expect(result.status).toBe(true);
  expect(result.data).toEqual({ alreadyPresent: true });
  expect(countDocuments).toHaveBeenCalledWith(
    {
      demo_pack: { $exists: true },
      'branch_access.branch_id': branchId,
      license: licenseId,
      del_status: { $nin: [1, '1', true] },
    },
    { limit: 1 }
  );
  expect(collection.mock.calls.map(([name]) => name)).toEqual(['branches', 'items']);
  for (const keepExisting of [undefined, false, 'true']) {
    const duplicate = await service.reseedDemoData({ ...input, keepExisting });
    expect(duplicate.status).toBe(false);
    expect(duplicate.message).toMatch(/already here/);
  }
  const invalid = await service.reseedDemoData({ ...input, businessType: 'retail' });
  expect(invalid.status).toBe(false);
  expect(countDocuments).toHaveBeenCalledTimes(4);
});
