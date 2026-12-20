'use strict';

const money = require('../utils/currency');
const { allocate } = require('./return-allocation');

function breakdown(policy, credit, price, refund, replacementCash) {
  const method = refund?.Wallet !== undefined ? 'Wallet' : 'Card';
  const minor = value => money.toMinor(value, policy);
  function pair(amount, cash) {
    const limit = minor(amount);
    return allocate({ policy, method, cash: limit, other: limit }, amount, cash);
  }
  const payment = pair(price, replacementCash);
  const original = pair(credit, refund?.Cash);
  if (!payment || !original || original[method] !== refund[method] || Object.keys(refund).length !== 2) return null;
  function change(method) {
    const delta = minor(payment[method]) - minor(original[method]);
    return { direction: delta > 0 ? 'collect' : delta < 0 ? 'refund' : 'even',
      difference: money.fromMinor(Math.abs(delta), policy) };
  }
  return { refund: original, payment, cash: change('Cash'), [method.toLowerCase()]: change(method) };
}

function tenders(payment) {
  return Object.fromEntries(Object.entries(payment).filter(([, amount]) => amount > 0));
}

module.exports = { breakdown, tenders };
