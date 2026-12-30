'use strict';

const BaseModel = require('../../../src/models/base.model');
const { ObjectId } = require('mongodb');
const Receiving = require('../../../src/models/receiving.model');
const sales = require('../../../src/repositories/sale.repository');

afterEach(() => jest.restoreAllMocks());

test('only outstanding bills contribute to partially collected, including split tender', async () => {
  const rows = [
    { payment_mode: 'Cash', items_total: 4, partial_balance: 4, payment_pending: 0 },
    { payment_mode: 'Cash', items_total: 10, partial_balance: 3, payment_pending: 7 },
    {
      multi_payment: { Cash: 2, Card: 2 },
      items_total: 4,
      partial_balance: 4,
      payment_pending: '0',
    },
    { multi_payment: { Cash: 1, Card: 3 }, items_total: 8, partial_balance: 4, payment_pending: 4 },
  ];
  jest.spyOn(BaseModel, 'getDb').mockResolvedValue({
    collection: () => ({ find: () => ({ toArray: async () => rows }) }),
  });
  const report = await sales.getPaymentSaleTypeReport({
    starting_date: '2026-12-30',
    ending_date: '2026-12-31',
  });
  expect(report.data.payment).toMatchObject([
    { sales_payment_mode: 'Cash', partial_amount: 4, outstanding_amount: 8 },
    { sales_payment_mode: 'Card', partial_amount: 3, outstanding_amount: 3 },
  ]);
});

test('purchases use business time, including local midnight and a short DST day', async () => {
  const dubai = new ObjectId();
  const ny = new ObjectId();
  const license = new ObjectId();
  jest.spyOn(BaseModel.prototype, 'initializeDB').mockResolvedValue(null);
  const branches = {
    find: () => ({
      toArray: async () => [
        { _id: dubai, time_zone: 'Asia/Dubai' },
        { _id: ny, time_zone: 'America/New_York' },
      ],
    }),
  };
  const cursor = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    toArray: async () => [
      {
        branch_id: dubai,
        date: new Date('2026-03-07T20:11Z'),
        updated_date: new Date('2026-03-09T00:00Z'),
      },
      { branch_id: ny, date: new Date('2026-03-08T21:11Z') },
    ],
  };
  const find = jest.fn().mockReturnValue(cursor);
  jest
    .spyOn(BaseModel.prototype, 'getCollection')
    .mockResolvedValueOnce(branches)
    .mockResolvedValue({
      aggregate: () => ({ toArray: async () => [{ count: 2 }] }),
      find,
    });
  const result = await Receiving.receivingReportPage({
    license,
    branchid: [dubai, ny],
    starting_date: '2026/03/08 12:00 AM',
    ending_date: '2026/03/08 11:59 PM',
  });
  expect(result.data.list.map((row) => row.string_date)).toEqual([
    '03/08/2026 12:11 am',
    '03/08/2026 05:11 pm',
  ]);
  const windows = find.mock.calls[0][0].$and[1].$or;
  expect(windows[0].date.$gte.toISOString()).toBe('2026-03-07T20:00:00.000Z');
  expect(windows[1].date.$gte.toISOString()).toBe('2026-03-08T05:00:00.000Z');
  expect(windows[1].date.$lte.toISOString()).toBe('2026-03-09T03:59:59.999Z');
});
