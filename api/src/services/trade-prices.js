'use strict';

// Illustrative local price points for one sample coffee, never exchange rates.
// Keep downloaded prices and the shared in-memory product catalogue untouched.
const espresso = {
  INR: 90,
  JPY: 350,
  GBP: 2.5,
  USD: 3,
  EUR: 2.5,
  AUD: 4,
  CAD: 3,
  PHP: 85,
  HKD: 25,
  KES: 180,
  LKR: 450,
  AED: 10,
  SGD: 4,
  ZAR: 25,
  IDR: 25000,
  MYR: 7,
};
function samplePrices(pack, trade, currency) {
  const code = String(currency || '').toUpperCase();
  if (!/^(cafe|coffee)$/i.test(trade) || !Object.hasOwn(espresso, code)) return pack;
  const factor = espresso[code] / 2.5;
  const scale = espresso[code] >= 50 ? 1 : 100;
  return {
    ...pack,
    products: pack.products.map((product) => ({
      ...product,
      price: Math.round(product.price * factor * scale) / scale,
    })),
  };
}
module.exports = { samplePrices };
