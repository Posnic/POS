'use strict';

const BaseModel = require('../../../src/models/base.model');
const { ObjectId } = require('mongodb');
const Receiving = require('../../../src/models/receiving.model');

afterEach(() => jest.restoreAllMocks());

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
  const aggregate = jest
    .fn()
    .mockReturnValueOnce({ toArray: async () => [{ count: 2 }] })
    .mockReturnValueOnce(cursor);
  jest
    .spyOn(BaseModel.prototype, 'getCollection')
    .mockResolvedValueOnce(branches)
    .mockResolvedValue({
      aggregate,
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
  const windows = aggregate.mock.calls[0][0][0].$match.$and[1].$or;
  expect(aggregate.mock.calls[1][0][0].$match.$and[1].$or).toEqual(windows);
  expect(windows[0].date.$gte.toISOString()).toBe('2026-03-07T20:00:00.000Z');
  expect(windows[1].date.$gte.toISOString()).toBe('2026-03-08T05:00:00.000Z');
  expect(windows[1].date.$lte.toISOString()).toBe('2026-03-09T03:59:59.999Z');
});

test('purchase report requires valid outlet and license identifiers before reading', async () => {
  const read = jest.spyOn(BaseModel.prototype, 'getCollection');
  for (const scope of [
    { branchid: [new ObjectId()], license: 'invalid' },
    { branchid: [], license: new ObjectId() },
    { branchid: [new ObjectId(), 'invalid'], license: new ObjectId() },
  ]) {
    expect((await Receiving.receivingReportPage(scope)).status).toBe(false);
  }
  expect(read).not.toHaveBeenCalled();
});
