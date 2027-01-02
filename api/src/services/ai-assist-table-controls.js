'use strict';

// Column order is part of each v1 report. Stock quantities may use mixed
// units, so their column deliberately has no cross-product ordering.
const shapes = {
  stock_valuation: ['text', 'text', 'text', null, 'decimal', 'money', 'money', 'text'],
  margin_review: ['text', 'text', 'decimal', 'decimal', 'percent', 'money', 'money', 'text'],
};
function sortControl(intent) {
  if (!Object.hasOwn(shapes, intent)) throw new Error('Unknown table contract');
  return { version: 1, columns: [...shapes[intent]] };
}
function validSort(control, intent) {
  return (
    control === undefined ||
    (Object.hasOwn(shapes, intent) &&
      require('node:util').isDeepStrictEqual(control, sortControl(intent)))
  );
}
module.exports = { sortControl, validSort };
