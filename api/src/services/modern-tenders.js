'use strict';

const paymentMethods = require('./payment-methods');

// Manual entries record money already collected. Provider commands, wallet
// debits and customer credit have separate authorization and recovery paths.
async function available(db, branch) {
  const split = branch.enable_multi_payment === true;
  const methods = await paymentMethods.read(db, branch, split);
  return {
    cash: methods.includes('Cash'),
    manual: split ? methods.filter(name => typeof name === 'string' &&
      !/^(cash|wallet|credit|mixed|unpaid|qrpay|razorpay|partial|__proto__|constructor|prototype)$/i.test(name) &&
      !/[,]/.test(name)) : [],
  };
}

async function accepts(db, branch, data) {
  const { cash, manual } = await available(db, branch);
  const entries = data.multi_payment;
  if (!cash || !entries || Array.isArray(entries) || typeof entries !== 'object') return false;
  const names = Object.keys(entries);
  return names.some(name => manual.includes(name)) &&
    names.every(name => (name === 'Cash' || manual.includes(name)) &&
      Number.isFinite(entries[name]) && entries[name] > 0) &&
    data.payment_mode === names.join(', ');
}

module.exports = { available, accepts };
