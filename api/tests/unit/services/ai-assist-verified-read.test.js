'use strict';

jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  scope: jest.fn(),
  getPreferences: jest.fn(),
}));
jest.mock('../../../src/services/ai-assist-beta', () => ({ featureState: jest.fn() }));
jest.mock('../../../src/middleware/auth', () => ({ revalidateOperator: jest.fn() }));
jest.mock('../../../src/middleware/api-key', () => ({ keyFromRequest: jest.fn() }));
jest.mock('../../../src/services/ai-assist-access', () => ({ requireMode: jest.fn() }));

const verifiedRead = require('../../../src/services/ai-assist-verified-read');
const { getPreferences } = require('../../../src/services/ask-posnic-platform.service');
const { revalidateOperator } = require('../../../src/middleware/auth');
const { featureState } = require('../../../src/services/ai-assist-beta');
const { requireMode } = require('../../../src/services/ai-assist-access');

let req, res, user, features, preferences;
beforeEach(() => {
  jest.resetAllMocks();
  require('../../../src/services/ask-posnic-platform.service').scope.mockReturnValue({
    branch_id: 'outlet-a',
    license: 'shop',
  });
  user = {
    role: 'cashier',
    access: { sales: { read: true, write: true } },
    branch_access: [{ branch_id: 'outlet-a' }, 'outlet-b'],
  };
  features = { enabled: true, restaurant: false, values: { invoices_enable: 'yes' } };
  preferences = { allowed_actions: ['sale_checkout'] };
  req = {
    user: structuredClone(user),
    assistAccess: { restaurant: false },
    assistFeatureValues: { invoices_enable: 1 },
  };
  res = { set: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis(), json: jest.fn() };
  getPreferences.mockImplementation(async () => JSON.parse(JSON.stringify(preferences)));
  featureState.mockResolvedValue(features);
  revalidateOperator.mockResolvedValue(user);
});

describe('Assist report delivery', () => {
  test.each([
    ['removed account', () => revalidateOperator.mockResolvedValue(null)],
    [
      'suspension',
      () => {
        user.status = 'suspended';
      },
    ],
    [
      'deactivation',
      () => {
        user.isActive = false;
      },
    ],
    [
      'role change',
      () => {
        user.role = 'manager';
      },
    ],
    [
      'sales access revoked',
      () => {
        user.access.sales.read = false;
      },
    ],
    [
      'outlet removed',
      () => {
        user.branch_access.pop();
      },
    ],
    [
      'Assist disabled',
      () => {
        features.enabled = false;
      },
    ],
    [
      'kitchen mode changed',
      () => {
        features.restaurant = true;
      },
    ],
    [
      'invoices disabled',
      () => {
        features.values.invoices_enable = 'off';
      },
    ],
    [
      'checkout withdrawn',
      () => {
        preferences.allowed_actions = [];
      },
    ],
  ])('withholds report data after %s', async (_, change) => {
    const read = verifiedRead(async (request, reply) => {
      change();
      return reply.json({ sales: 12 });
    });
    await expect(read(req, res)).rejects.toMatchObject({ statusCode: 403 });
    expect(res.json).not.toHaveBeenCalled();
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  test.each([200, 409])(
    'holds headers and body until permission is confirmed for HTTP %i',
    async (status) => {
      const read = verifiedRead(async (request, reply) => {
        user.status = 'suspended';
        return reply.status(status).set('X-Report-Count', '12').json({ count: 12 });
      });
      await expect(read(req, res)).rejects.toMatchObject({ statusCode: 403 });
      expect(res.set.mock.calls).toEqual([['Cache-Control', 'private, no-store']]);
      expect(res.json).not.toHaveBeenCalled();
    }
  );

  test.each([200, 400])(
    'preserves authorized HTTP %i responses and equivalent grants',
    async (status) => {
      user.branch_access.reverse();
      const read = verifiedRead(async (request, reply) =>
        reply.status(status).set('X-Report-Count', '0').json({ count: 0 })
      );
      await read(req, res);
      expect(featureState).toHaveBeenCalledWith('outlet-a', 'shop');
      expect(res.set).toHaveBeenCalledWith('X-Report-Count', '0');
      expect(res.status).toHaveBeenCalledWith(status);
      expect(res.json).toHaveBeenCalledWith({ count: 0 });
      expect(requireMode).not.toHaveBeenCalled();
    }
  );

  test('withholds checkout choices after a mode downgrade', async () => {
    requireMode.mockRejectedValue({ statusCode: 403 });
    const read = verifiedRead(async () => ({ items: [1] }), { requireWriteMode: true });
    await expect(read(req, res)).rejects.toMatchObject({ statusCode: 403 });
    expect(requireMode).toHaveBeenCalledWith(req, 'write');
    expect(res.json).not.toHaveBeenCalled();
  });

  test('does not deliver a missing response', async () => {
    await expect(verifiedRead(async () => {})(req, res)).rejects.toThrow('Missing AI Assist');
    expect(res.json).not.toHaveBeenCalled();
  });

  test('checks module availability again at the first write', async () => {
    const verify = verifiedRead.beforeWrite(req, preferences, (values) => values.payments === true);
    features.values.payments = true;
    await verify();
    features.values.payments = false;
    await expect(verify()).rejects.toMatchObject({ statusCode: 403 });
    expect(requireMode).toHaveBeenCalledTimes(2);
  });
});
