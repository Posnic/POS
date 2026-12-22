'use strict';

// Compare absolute changes in integer minor units. The nearest-rank upper
// fence is exclusive. Up to 30 most recent observations, newest first.
module.exports = function upperFence(samples) {
  if (samples.length < 8) return null;
  const sorted = samples.slice(0, 30).sort((a, b) => a - b);
  const q1 = sorted[Math.ceil(sorted.length / 4) - 1];
  const q3 = sorted[Math.ceil((3 * sorted.length) / 4) - 1];
  const limit = q3 + Math.floor((q3 - q1) * 1.5);
  return Number.isSafeInteger(limit) ? limit : null;
};
