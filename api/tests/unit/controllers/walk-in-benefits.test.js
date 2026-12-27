'use strict';

const controller = require('../../../src/controllers/sales.controller');
const sales = require('../../../src/services/sale.service');
const Cashback = require('../../../src/services/cashback.service');
const Coupon = require('../../../src/services/coupon.service');
const Loyalty = require('../../../src/services/loyalty.service');
const { SALE_STATUS } = require('../../../src/constants');

describe('completed sale benefits', () => {
  let read, issue, apply, earn;
  beforeEach(() => {
    read = jest.spyOn(sales, 'getSaleById');
    issue = jest.spyOn(Cashback.prototype, 'issueForSale').mockResolvedValue({});
    apply = jest.spyOn(Coupon.prototype, 'apply').mockResolvedValue({});
    earn = jest.spyOn(Loyalty.prototype, 'earn').mockResolvedValue({ data: { points: 2 } });
    jest.spyOn(Loyalty.prototype, 'grantReferralIfEligible').mockResolvedValue({});
    jest.spyOn(controller, 'buildLoyaltyCtx').mockReturnValue({});
  });
  afterEach(() => jest.restoreAllMocks());

  test('concurrent walk-ins read once per checkout and cashback receives the saved bill', async () => {
    read.mockImplementation(async (id) => ({ _id: id, sales_total: 50 }));
    await Promise.all(['a', 'b'].map((_id) => controller.applySaleBenefits({}, { _id })));
    expect(read).toHaveBeenCalledTimes(2);
    expect(issue).toHaveBeenCalledTimes(2);
    expect(issue.mock.calls.map(([sale]) => sale._id).sort()).toEqual(['a', 'b']);
    expect(earn).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  test('customer sale reloads after earning and applying a coupon before cashback', async () => {
    const row = { _id: 'a', customer_id: 'c', sales_total: 50 };
    read
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce({ ...row, coupon_code: 'SAVE', coupon_discount_value: 5 })
      .mockResolvedValueOnce({ ...row, status: SALE_STATUS.CANCELLED });
    const result = { _id: 'a' };
    await controller.applySaleBenefits({}, result);
    expect(result.loyalty_earned.points).toBe(2);
    expect(apply).toHaveBeenCalledWith('SAVE', expect.objectContaining({ discount: 5 }));
    expect(issue).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('walk-in coupon and cancellation still use fresh reads', async () => {
    const row = { _id: 'x', coupon_code: 'FIVE', coupon_discount_value: 5 };
    read
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce({ ...row, status: SALE_STATUS.CANCELLED });
    await controller.applySaleBenefits({}, { sales_id: 'x' });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(issue).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('a failed read does not poison later checks or the next request', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    read.mockRejectedValueOnce(new Error('temporary')).mockResolvedValue({ _id: 'x' });
    await controller.applySaleBenefits({}, { _id: 'x' });
    expect(read).toHaveBeenCalledTimes(3);
    expect(issue).toHaveBeenCalledTimes(1);
    read.mockResolvedValue({ _id: 'x', status: SALE_STATUS.CANCELLED });
    await controller.applySaleBenefits({}, { _id: 'x' });
    expect(read).toHaveBeenCalledTimes(6);
    expect(issue).toHaveBeenCalledTimes(1);
  });
});
