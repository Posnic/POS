'use strict';

const { toMinor, fromMinor } = require('../utils/currency');

// Round once in the receipt currency. A negative bill-count effect rounds
// symmetrically with a positive one, including exact half-unit ties.
function salesRatio(amount, count, currencyDigits, multiplier = 1) {
  if (!Number.isSafeInteger(count) || count <= 0 || !Number.isSafeInteger(multiplier))
    throw new RangeError('Invalid bill count');
  const policy = { currencyDigits };
  const numerator = BigInt(toMinor(amount, policy)) * BigInt(multiplier);
  const divisor = BigInt(count);
  const absolute = numerator < 0n ? -numerator : numerator;
  const rounded = (absolute + divisor / 2n) / divisor;
  return fromMinor(Number(numerator < 0n ? -rounded : rounded), policy);
}

module.exports = { salesRatio };
