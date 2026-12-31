'use strict';

const original = global.fetch;
const now = Date.parse('2026-07-06T12:00:00Z');
const feed = (date = '2026-07-03', extra = '') =>
  `<gesmes:Envelope><Cube><Cube time='${date}'><Cube currency='USD' rate='1.25'/>
    <Cube currency='INR' rate='100.00'/>${extra}</Cube></Cube></gesmes:Envelope>`;

beforeEach(() => {
  jest.resetModules();
  jest.spyOn(Date, 'now').mockReturnValue(now);
  global.fetch = jest.fn(async () => new Response(feed()));
});
afterEach(() => {
  global.fetch = original;
  jest.restoreAllMocks();
});

test('one public download covers both directions without customer information', async () => {
  const { compare } = require('../../../src/helpers/currency-reference');
  expect(await compare(null, 'USD')).toBeNull();
  expect(await compare('USD', 'USD')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  const [a, b] = await Promise.all([compare('USD', 'INR'), compare('INR', 'USD')]);
  expect(a).toEqual({ from: 'USD', to: 'INR', date: '2026-07-03', rate: 80 });
  expect(b.rate).toBe(0.0125);
  expect((await compare('EUR', 'USD')).rate).toBe(1.25);
  expect(await compare('USD', 'XYZ')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
    { redirect: 'error', signal: expect.anything() }
  );
  Date.now.mockReturnValue(now + 7 * 3600000);
  fetch.mockRejectedValue(new Error('offline'));
  expect(await compare('USD', 'INR')).toBeNull();
  expect(await compare('USD', 'INR')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each([
  feed('2026-07-07'),
  feed('2026-07-01'),
  feed('2026-02-30'),
  feed(undefined, "<Cube currency='USD' rate='1'/>"),
  feed().replace('1.25', '0'),
  feed().slice(0, -3),
  feed() + feed(),
  ' '.repeat(33000) + feed(),
])('refuses unavailable or inconsistent reference data %#', async (xml) => {
  fetch.mockResolvedValue(new Response(xml));
  expect(await require('../../../src/helpers/currency-reference').compare('USD', 'INR')).toBeNull();
});
