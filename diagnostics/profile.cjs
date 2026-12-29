// Review-only contract. Synthetic shop fields deliberately accept only reserved
// examples. No customer record, device identifier or real address is valid.
const { check, fields, printer, uuid } = require('./contract.cjs');

const categories = ['shop', 'equipment'];
const equipmentKeys = [
  'os',
  'version',
  'arch',
  'cpu',
  'cores',
  'ram',
  'disk',
  'media',
  'screen',
  'scale',
  'displays',
  'touch',
  'drawer',
  'scanner',
  'weighing',
  'kitchen',
  'customer',
];
const printerKeys = ['family', 'driver', 'paper', 'path', 'link'];
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
const matches = (re) => (value) =>
  typeof value === 'string' && value.length <= 100 && !/[\r\n]/.test(value) && re.test(value);
function exact(data, rules) {
  check(
    data &&
      Object.getPrototypeOf(data) === Object.prototype &&
      Reflect.ownKeys(data).length === Object.keys(rules).length,
  );
  for (const [k, test] of Object.entries(rules)) check(Object.hasOwn(data, k) && test(data[k]));
  return true;
}
const shop = {
  name: matches(/^Example Shop [0-9]{1,4}$/),
  type: matches(/^(retail|restaurant|services|unknown)$/),
  email: matches(/^shop[0-9]{1,4}@example\.invalid$/),
  phone: matches(/^\+120255501[0-9]{2}$/),
  address: matches(/^[0-9]{1,4} Example Street$/),
  ip: matches(/^192\.0\.2\.(?:[1-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-4])$/),
  country: fields.usage.country,
};
const device = {
  ...pick(fields.hardware, equipmentKeys),
  printers: (rows) =>
    Array.isArray(rows) &&
    rows.length <= 8 &&
    Array.from(rows).every((row) => exact(row, pick(printer, printerKeys))),
};
function validateProfile(x) {
  exact(x, {
    v: (v) => v === 2,
    batch: (v) => typeof v === 'string' && uuid.test(v),
    day: Number.isSafeInteger,
    revision: (v) => Number.isSafeInteger(v) && v > 0 && v <= 100000,
    category: (v) => categories.includes(v),
    event_source: (v) => v === 'profile',
    data: (value) => exact(value, x.category === 'shop' ? shop : device),
  });
  return x;
}
module.exports = { categories, validateProfile, equipmentKeys, printerKeys, pick };
