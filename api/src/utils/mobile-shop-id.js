'use strict';

const crypto = require('crypto');

module.exports = function mobileShopId(licenseId) {
  return crypto.createHash('sha256').update(String(licenseId)).digest('hex').slice(0, 24);
};
