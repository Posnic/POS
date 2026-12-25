// Convert existing configuration and classified outcomes only. This module
// never reads a device, driver, filesystem, operating system or network.
const { fields, printer } = require('./contract.cjs');
const known = (test, x) => (test(x) ? x : 'unknown');
function band(value, limits, labels) {
  if (!Number.isFinite(value) || value < 0) return 'unknown';
  const index = limits.findIndex((limit) => value < limit);
  return labels[index < 0 ? limits.length : index];
}
function inventory(input) {
  const out = {};
  for (const [key, allowed] of Object.entries(fields.hardware)) {
    if (key !== 'printers') out[key] = known(allowed, input[key]);
  }
  const bands = {
    freeGiB: ['disk', [1, 5], ['critical', 'low', 'normal']],
    ramGiB: ['ram', [5, 9, 17], ['4GB', '8GB', '16GB', '32GB+']],
    coreCount: ['cores', [3, 5], ['1-2', '3-4', '5+']],
    screenWidth: ['screen', [1280, 1920], ['small', 'medium', 'large']],
    scalePercent: ['scale', [125, 150], ['100', '125', '150+']],
    displayCount: ['displays', [2], ['1', '2+']],
    backupAgeDays: ['backup', [7], ['recent', 'stale']],
  };
  for (const [source, [key, limits, labels]] of Object.entries(bands)) {
    if (Object.hasOwn(input, source)) out[key] = band(input[source], limits, labels);
  }
  out.printers = (input.printers || [])
    .slice(0, 8)
    .map((target) => {
      const row = {};
      for (const [field, allowed] of Object.entries(printer)) {
        if (['attempts', 'confirmed', 'failed'].includes(field)) row[field] = target[field] ?? 0;
        else row[field] = known(allowed, target[field]);
      }
      return row;
    })
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return out;
}
module.exports = { inventory };
