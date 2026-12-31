'use strict';

// Public information only. No customer, shop, currency pair or amount leaves
// the server. Never use this indicative cross rate to post a transaction.
const feed = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const day = 86400000;

function recent(date, now) {
  const time = Date.parse(date + 'T00:00:00Z');
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === date &&
    time <= now &&
    now - time < 5 * day
  );
}

async function download() {
  const response = await fetch(feed, { redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw Error('Reference unavailable');
  let xml = '';
  for await (const chunk of response.body) {
    if (xml.length + chunk.length > 32768) throw Error('Unexpected feed size');
    xml += Buffer.from(chunk).toString('ascii');
  }
  // Accept only the dated daily series. Never resolve external XML entities.
  const series = xml.match(/<Cube time=['"](\d{4}-\d\d-\d\d)['"]>([^]*?)<\/Cube>/g);
  if (series?.length !== 1 || !xml.trimEnd().endsWith('</gesmes:Envelope>')) return null;
  const records = series[0].match(/^<Cube time=['"](\d{4}-\d\d-\d\d)['"]>([\s\S]*)<\/Cube>$/);
  const date = records[1];
  if (!recent(date, Date.now())) return null;
  const rates = new Map([['EUR', 1]]);
  const row = /<Cube currency=['"]([A-Z]{3})['"] rate=['"](\d+(?:\.\d+)?)['"]\s*\/>/g;
  if (records[2].replace(row, '').trim()) return null;
  for (const [, code, value] of records[2].matchAll(row)) {
    const n = Number(value);
    if (rates.has(code) || !Number.isFinite(n) || n <= 0) return null;
    rates.set(code, n);
  }
  return { date, rates };
}

// Share one public snapshot across concurrent requests. Briefly back off on
// failure, expire at UTC midnight, and never substitute yesterday's cache on error.
let pending,
  expires = 0;
async function compare(from, to) {
  if (
    ![from, to].every((code) => typeof code === 'string' && /^[A-Z]{3}$/.test(code)) ||
    from === to
  )
    return null;
  const now = Date.now();
  if (!pending || now >= expires) {
    expires = now + 60000;
    pending = download()
      .catch(() => null)
      .then((snapshot) => {
        if (snapshot) expires = Math.min(now + 6 * 3600000, (Math.floor(now / day) + 1) * day);
        return snapshot;
      });
  }
  const snapshot = await pending;
  if (!snapshot || !recent(snapshot.date, Date.now())) return null;
  const rate = snapshot.rates.get(to) / snapshot.rates.get(from);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return { from, to, date: snapshot.date, rate };
}

module.exports = { compare };
