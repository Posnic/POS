'use strict';

const fingerprint = require('./order-request-fingerprint');

module.exports = function quoteRevision(quote) {
  return fingerprint({ quotation: JSON.parse(JSON.stringify(quote)) });
};
