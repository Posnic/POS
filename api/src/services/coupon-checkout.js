'use strict';

// Serialize final validation through recording the redemption on this API.
// A license-wide offer must have one queue across its branches. Previews do
// not enter this queue. This is not a reservation across independent workers.
const tails = new Map();

async function beginCouponCheckout(license, code) {
  const key = JSON.stringify([String(license), String(code).trim().toUpperCase()]);
  const previous = tails.get(key);
  let resolve;
  const current = new Promise((release) => { resolve = release; });
  tails.set(key, current);
  if (previous) await previous;
  return () => {
    if (tails.get(key) === current) tails.delete(key);
    resolve();
  };
}

module.exports = { beginCouponCheckout };
