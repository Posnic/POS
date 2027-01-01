'use strict';

const { gstRange, gstDate } = require('../../../src/utils/gst-calendar');

test.each([
  ['02/1/2024', '02/29/2024', '2024-01-31T18:30:00.000Z', '2024-02-29T18:29:59.999Z'],
  ['2025-02-01', '2025-02-28', '2025-01-31T18:30:00.000Z', '2025-02-28T18:29:59.999Z'],
  ['4/1/2026', '4/30/2026', '2026-03-31T18:30:00.000Z', '2026-04-30T18:29:59.999Z'],
])('GST period %s through %s uses whole India days', (start, end, from, through) => {
  expect(gstRange(start, end).map((d) => d.toISOString())).toEqual([from, through]);
});

test('explicit timestamps keep their exact bounds', () => {
  const instants = ['2024-02-17T06:00:00.024Z', '2024-02-18T05:13:00.002Z'];
  expect(gstRange(...instants).map((d) => d.toISOString())).toEqual(instants);
});

test('invoice date follows the same day as the query', () => {
  expect(gstDate('2024-02-29T18:29:59.999Z')).toBe('29/02/2024');
  expect(gstDate('2024-02-29T18:30:00.000Z')).toBe('01/03/2024');
});

test('impossible end dates cannot overflow into March', () => {
  expect(() => gstRange('02/1/2025', '02/29/2025')).toThrow('Invalid GST calendar date');
});
