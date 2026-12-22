'use strict';

const mockResolve = jest.fn();
jest.mock(
  '../../../src/repositories/settings.repository',
  () =>
    class {
      resolveGroup(...args) {
        return mockResolve(...args);
      }
    }
);
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  scope: () => ({ license: 'shop', branch_id: 'outlet', user_id: 'owner' }),
}));
const feature = require('../../../src/services/ask-posnic-feature');
const context = { licenseId: 'shop', branchId: 'outlet' };

test.each([undefined, false, 'false', 1, 'yes', null])(
  'AI Assist stays off for %p',
  async (value) => {
    mockResolve.mockResolvedValue({
      status: true,
      data: { values: { ask_posnic_enabled: value, ai_enabled: true } },
    });
    expect(await feature.enabled(context)).toBe(false);
    expect(mockResolve).toHaveBeenLastCalledWith('features', context);
  }
);

test.each([true, 'true'])(
  'explicit opt-in %p enables AI Assist independently of other AI',
  async (value) => {
    mockResolve.mockResolvedValue({
      status: true,
      data: { values: { ask_posnic_enabled: value, ai_enabled: false } },
    });
    expect(await feature.enabled(context)).toBe(true);
  }
);

test('off blocks requests before their handler can run and allows them after enabling', async () => {
  const next = jest.fn();
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  mockResolve.mockResolvedValue({ status: true, data: { values: {} } });
  await feature.requireEnabled({}, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(403);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ASK_POSNIC_DISABLED' }));
  mockResolve.mockResolvedValue({ status: true, data: { values: { ask_posnic_enabled: true } } });
  await feature.requireEnabled({}, res, next);
  expect(next).toHaveBeenCalledTimes(1);
});

test('settings failure never opens the feature', async () => {
  mockResolve.mockResolvedValue({ status: false });
  expect(await feature.enabled(context)).toBe(false);
  const next = jest.fn();
  const error = new Error('settings unavailable');
  mockResolve.mockRejectedValue(error);
  await feature.requireEnabled({}, {}, next);
  expect(next).toHaveBeenCalledWith(error);
});

test.each(['low_stock', 'stock_expiry', 'sales', 'profit'])(
  'scheduled %s is stopped before reading or sending shop data when off',
  async (report) => {
    mockResolve.mockResolvedValue({ status: true, data: { values: {} } });
    const db = { collection: jest.fn() };
    await expect(
      require('../../../src/services/ask-posnic-runner.service').authorize(db, {
        license: 'shop',
        branch_id: 'outlet',
        user_id: 'owner',
        report,
      })
    ).rejects.toThrow('AI Assist is disabled');
    expect(db.collection).not.toHaveBeenCalled();
  }
);

test.each([undefined, 'unknown_report'])(
  'invalid report %p is rejected before reading settings or records',
  async (report) => {
    mockResolve.mockClear();
    const db = { collection: jest.fn() };
    await expect(
      require('../../../src/services/ask-posnic-runner.service').authorize(db, {
        license: 'shop',
        branch_id: 'outlet',
        user_id: 'owner',
        report,
      })
    ).rejects.toThrow('Unsupported scheduled report.');
    expect(mockResolve).not.toHaveBeenCalled();
    expect(db.collection).not.toHaveBeenCalled();
  }
);
