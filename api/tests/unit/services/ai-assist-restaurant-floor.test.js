'use strict';

jest.mock('../../../src/models/base.model', () => class BaseModel {});

jest.mock('../../../src/services/sale.service', () => ({ getTablesWithActiveOrders: jest.fn() }));

const { ObjectId } = require('mongodb');
const platform = require('../../../src/services/ask-posnic-platform.service');
const sales = require('../../../src/services/sale.service');
const { restaurantAnswer } = require('../../../src/services/ai-assist-workflows');

let req, prefs, floor, load, save;
const table = (name, orders = 1, since = null) => ({
  table_number: name,
  orders,
  since,
  dine_type: 'Dine-in',
});
const ask = (question = 'How many tables are open?') => restaurantAnswer(req, question, prefs);

beforeEach(() => {
  req = {
    user: { _id: new ObjectId(), role: 'cashier', access: { sales: { read: true } } },
    body: {},
    tenantContext: { branchId: new ObjectId(), licenseId: new ObjectId() },
    assistAccess: { cloud: true, restaurant: true },
  };
  prefs = {};
  floor = { table_details: [], unassigned_orders: [], takeaway_detail: null };
  load = sales.getTablesWithActiveOrders
    .mockReset()
    .mockResolvedValue({ status: true, data: floor });
  save = jest.spyOn(platform, 'saveMessage').mockResolvedValue('chat');
});
afterEach(() => jest.restoreAllMocks());

test.each([
  ['no orders', [], 0, 0, '0 open tables and 0 open kitchen tickets'],
  ['only takeaway', [], 1, 0, '0 open tables and 1 open kitchen ticket.'],
  ['only unassigned', [], 0, 4, '0 open tables and 4 open kitchen tickets'],
  [
    'multiple tickets on one table',
    [table('A', 3)],
    2,
    1,
    '1 open table and 6 open kitchen tickets',
  ],
  [
    'two open tables',
    [table('A'), table('B', 2)],
    0,
    0,
    '2 open tables and 3 open kitchen tickets',
  ],
  [
    'room service',
    [{ ...table('Suite', 2), dine_type: 'Room' }],
    1,
    1,
    '0 open tables and 4 open kitchen tickets',
  ],
])(
  'counts %s within the signed-in shop and outlet',
  async (_, locations, takeaway, unassigned, expected) => {
    floor.table_details = locations;
    floor.takeaway_detail = takeaway ? { orders: takeaway } : null;
    floor.unassigned_orders = Array.from({ length: unassigned }, () => ({
      number: 'private number',
      amount: 321,
    }));
    const result = await ask();
    expect(result.answer).toContain(expected);
    expect(result.answer).not.toMatch(/private number|321/);
    expect(result.kot_lookup).toEqual({ kind: 'floor' });
    expect(result.page).toBe('kot');
    expect(load).toHaveBeenCalledWith(req.tenantContext.branchId, {
      licenseId: req.tenantContext.licenseId,
      unpaidOnly: true,
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][3]).toEqual(result);
  }
);

test('caps the location list without truncating the count', async () => {
  floor.table_details = Array.from({ length: 22 }, (_, i) => table(String(i + 1), 2));
  floor.takeaway_detail = { orders: 3 };
  floor.unassigned_orders = [{}];
  const { answer } = await ask('How many open kitchen tickets are there?');
  expect(answer).toContain('22 open tables and 48 open kitchen tickets');
  expect(answer).toContain('Table 20');
  expect(answer).not.toContain('Table 21');
  expect(answer).toContain('remaining tables and rooms');
  expect(answer).toContain('Unassigned');
});

test('oldest table comparison excludes room service and explains missing timestamps', async () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  jest.spyOn(Date, 'now').mockReturnValue(now);
  const tied = new Date(now - 900000).toISOString();
  floor.table_details = [
    { ...table('Suite', 1, new Date(now - 1800000).toISOString()), dine_type: 'Room' },
    table('A', 2, tied),
    table('B', 1, tied),
    table('C'),
  ];
  const { answer, kot_lookup } = await ask('Which table has waited longest?');
  expect(kot_lookup.kind).toBe('oldest');
  expect(answer).toContain(
    'Table A, Table B have the oldest recorded open kitchen ticket (15 min)'
  );
  expect(answer).toContain('Some tables have no recorded start time');
  expect(answer).not.toContain('Suite');
});

test.each([
  [
    'sales read revoked',
    () => {
      req.user.access.sales.read = false;
    },
  ],
  [
    'session filter',
    () => {
      req.user.access.sales.session_filter = true;
    },
  ],
  [
    'insights off',
    () => {
      prefs.insights_enabled = false;
    },
  ],
  [
    'role restriction',
    () => {
      prefs.roles = { insights: ['owner'] };
    },
  ],
  [
    'help off',
    () => {
      prefs.help_enabled = false;
    },
  ],
])('declines before reading or storing a floor report when %s', async (_, change) => {
  change();
  await expect(ask()).rejects.toMatchObject({ statusCode: 403 });
  expect(load).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test('does not claim an empty floor after a service failure', async () => {
  load.mockResolvedValue({ status: false });
  await expect(ask()).rejects.toMatchObject({ statusCode: 503 });
  expect(save).not.toHaveBeenCalled();
});

test('retail sales stay outside the restaurant workflow', async () => {
  req.assistAccess.restaurant = false;
  expect(await ask()).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

test.each([
  ['community', 'signup'],
  ['expired', 'renew'],
])('gives %s operators manual guidance without loading live tickets', async (state, offer) => {
  Object.assign(req.assistAccess, { cloud: false, state });
  const result = await ask();
  expect(result.cloud_offer).toBe(offer);
  expect(result.answer).toContain('Open KOT');
  expect(result.kot_table).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
});
