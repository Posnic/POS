'use strict';

// Older outlets may omit the switch. Explicit values must enable invoices.
function invoicesEnabled(values) {
  return /^(?:true|1|enable|enabled|yes|on)$/i.test(String(values?.invoices_enable ?? true).trim());
}

module.exports = { invoicesEnabled };
