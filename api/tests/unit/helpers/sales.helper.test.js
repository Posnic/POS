'use strict';

jest.mock('../../../src/models/base.model', () => ({}));
jest.mock('../../../src/utils/helpers', () => ({
  safeJsonParse: jest.fn((value) => JSON.parse(value)),
  toObjectId: jest.fn((value) => value),
}));
jest.mock('../../../src/models/user.model', () => ({
  findById: jest.fn(() => ({
    select: jest.fn(() => ({
      lean: jest.fn(async () => ({ _id: 'u1', name: 'User One', email: 'u1@example.com' })),
    })),
  })),
}));
jest.mock('mongoose', () => ({
  Types: {
    ObjectId: function ObjectId(value) {
      this.value = value;
    },
  },
}));

const helper = require('../../../src/helpers/sales.helper');

describe('sales.helper', () => {
  test('sale time does not change when a bill is edited or served later', () => {
    const date = new Date('2026-10-08T07:00:00Z');
    const result = helper.formatSaleListEntry({
      date,
      created_date: new Date('2026-10-08T06:00:00Z'),
      updated_date: new Date('2026-10-09T08:00:00Z'),
    });
    expect(result.string_date).toBe(date.toISOString());
  });
  test('exports sales helper functions', () => {
    expect(helper.normalizeReportType('weekly')).toBe('Weekly');
    expect(helper.roundToTwo('12.345')).toBe(12.35);
  });
});
test('table counts exclude cancellations without changing receipt rows or ordinary sales', () => {
  const ticket = {
    _id: 'ticket',
    sale_process: 'KOT',
    items: [
      { item_name: 'Tea', item_quantity: 2 },
      { item_name: 'Cake', item_quantity: 3, cancelled: true },
    ],
  };
  expect(helper.formatSaleListEntry(ticket).table_quantity).toBe(2);
  expect(helper.formatSaleListEntry(ticket, { receipt: true })).not.toHaveProperty(
    'table_quantity'
  );
  const retail = { ...ticket, sale_process: 'Add' };
  expect(helper.formatSaleListEntry(retail)).not.toHaveProperty('table_quantity');
  expect(helper.formatSaleListEntry({ ...retail, floor_lifecycle: true }).table_quantity).toBe(2);
  expect(ticket.items).toHaveLength(2);
});

test('the desktop KOT list keeps distinct Captain preparation IDs', () => {
  const { formatSaleListEntry } = require('../../../src/helpers/sales.helper');
  const result = formatSaleListEntry({
    _id: 'order',
    items: [
      { item_id: 'water', line_id: 'first', item_quantity: 1 },
      { item_id: 'water', line_id: 'second', item_quantity: 2 },
    ],
  });
  expect(result.items.map((line) => line.line_id)).toEqual(['first', 'second']);
});

test('order list preserves its opening time and takeaway number after later updates', () => {
  const { formatSaleListEntry } = require('../../../src/helpers/sales.helper');
  const created = new Date('2026-10-05T10:00:00Z');
  const updated = new Date('2026-10-05T10:45:00Z');
  const result = formatSaleListEntry({
    created_date: created,
    updated_date: updated,
    token_id: '7',
    takeaway_number: 7,
    sales_id: 'S-ABC-00123',
  });
  expect(result.created_date).toEqual(created);
  expect(result.updated_date).toEqual(updated);
  expect(result.token_id).toBe('7');
  expect(result.takeaway_number).toBe(7);
});

test.each([
  [{ currencyCode: 'KWD', currencyDigits: 3 }, 1.235, 3],
  [{ currency_code: 'JPY', currency_digits: 0 }, 478, 0],
  [{ currencyCode: 'CLF' }, 1.2345, 4],
])('sale list retains the original checkout denomination %j', (fields, total, digits) => {
  const { formatSaleListEntry } = require('../../../src/helpers/sales.helper');
  const entry = formatSaleListEntry({ ...fields, sales_total: total, items_total: total });
  expect(entry).toMatchObject({
    sales_total: total,
    items_total: total,
    currencyCode: fields.currencyCode || fields.currency_code,
    currencyDigits: digits,
  });
});
