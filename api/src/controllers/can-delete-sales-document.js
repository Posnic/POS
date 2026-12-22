'use strict';

const sales = require('./sales.controller');

module.exports = function canDeleteSalesDocument(user) {
  // Classic's sales menu requires a grant on a configured sales matrix.
  if (user?.access?.sales && user.access.sales.delete !== true) return false;
  return ['read', 'write', 'delete'].every(action =>
    user?.access?.sale?.[action] !== false && user?.access?.sales?.[action] !== false &&
    sales.checkPermission('sales', action, user));
};
