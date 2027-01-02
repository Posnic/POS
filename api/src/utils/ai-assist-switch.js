'use strict';

// The outlet switch defaults on. Preserve explicit off values from older tills.
module.exports = function assistSwitch(value) {
  return ![false, 'false', 0, '0'].includes(value);
};
