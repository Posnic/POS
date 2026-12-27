'use strict';

const { windowFor, request } = require('../../../src/services/ai-assist-weekday');

test.each([
  ['2026-03-09T12:00Z', '2026-03-08T05:00:00.000Z', 23],
  ['2026-11-02T12:00Z', '2026-11-01T04:00:00.000Z', 25],
  ['2026-03-08T22:00Z', '2026-03-01T05:00:00.000Z', 24],
])('previous Sunday at %s uses both local midnight boundaries', (now, start, hours) => {
  const { start_date, end_date } = windowFor(0, 'America/New_York', new Date(now));
  expect(start_date.toISOString()).toBe(start);
  expect(end_date - start_date + 1).toBe(hours * 3600000);
});

test('a weekday does not swallow a named person, product or recurring schedule', () => {
  for (const q of [
    'Show sales for customer Sunday',
    'Show sales for employee Sunday',
    'Show product Sunday',
    'Schedule a report every Sunday',
  ]) {
    expect(request(q)).toBeUndefined();
  }
});
