// Compare isolated synthetic helpers. This does not launch Electron or open a database.
const { hasUnexpiredAuthCookie } = require('../../src/startup-auth');
const { normalizePaymentMode } = require('../../api/src/helpers/sales.helper');
const { reporter } = require('../../diagnostics/reporter.cjs');
const { committed } = require('../../diagnostics/producer.cjs');
const cookies = [{ name: 'jwt', expirationDate: 2 }];
const r = reporter({ profiles: new Map() }, 'test', () => true);
let sink = 0;
function measure(fn) {
  const start = performance.now();
  for (let i = 0; i < 100000; i++) sink += Number(fn(i));
  return (performance.now() - start) * 10;
}
function compare(label, baseline, disabled) {
  const a = [],
    b = [];
  for (let j = 0; j < 23; j++) {
    const pair = j % 2 ? [baseline, disabled] : [disabled, baseline];
    const values = pair.map(measure);
    if (j > 1) {
      a.push(values[j % 2 ? 0 : 1]);
      b.push(values[j % 2 ? 1 : 0]);
    }
  }
  const median = (x) => Math.round(x.sort((a, b) => a - b)[10]);
  console.log(label, 'median ns/op', median(a), median(b));
}
const startup = (i) => hasUnexpiredAuthCookie(cookies, i);
const sale = (i) => normalizePaymentMode(i % 2 ? 'Cash' : 'Card') === 'Cash';
compare('Startup cookie check', startup, (i) => {
  r.offer();
  return startup(i);
});
compare('Sale payment normalization', sale, (i) => {
  const result = sale(i);
  committed(r, 1, () => {
    throw Error();
  });
  return result;
});
if (!sink) throw Error();
