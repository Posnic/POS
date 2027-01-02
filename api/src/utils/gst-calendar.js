'use strict';
const moment = require('moment-timezone');

const zone = 'Asia/Kolkata';

// Date-only inputs name an entire Indian calendar day. Preserve precise
// instants supplied by API clients, regardless of the server's timezone.
function boundary(value, end) {
  if (typeof value === 'string' && /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/.test(value)) {
    const day = moment.tz(
      value,
      ['YYYY-MM-DD', 'M/D/YYYY', 'MM/D/YYYY', 'M/DD/YYYY', 'MM/DD/YYYY'],
      true,
      zone
    );
    if (!day.isValid()) throw new Error('Invalid GST calendar date');
    return (end ? day.endOf('day') : day).toDate();
  }
  return new Date(value);
}

function gstRange(start, end) {
  return [boundary(start, false), boundary(end, true)];
}

function gstDate(value) {
  return new Date(value).toLocaleDateString('en-GB', { timeZone: zone });
}

module.exports = { gstRange, gstDate };
