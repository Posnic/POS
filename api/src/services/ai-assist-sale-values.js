'use strict';

// Do not coerce flags, dates or singleton arrays into quantities or prices.
const decimalText = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
function catalogNumber(raw) {
  if (typeof raw === 'string') {
    if (!decimalText.test(raw.trim())) return NaN;
  } else if (typeof raw !== 'number' && !['Long', 'Decimal128'].includes(raw?._bsontype)) {
    return NaN;
  }
  const n = Number(raw);
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : NaN;
}

// Validate before sorting or limiting alternatives so bad rows cannot hide valid ones.
function catalogExpression(field) {
  const normalized = {
    $switch: {
      branches: [
        {
          case: { $eq: [{ $type: field }, 'string'] },
          then: {
            $let: {
              vars: { text: { $trim: { input: field } } },
              in: {
                $cond: [{ $regexMatch: { input: '$$text', regex: decimalText } }, '$$text', null],
              },
            },
          },
        },
        { case: { $isNumber: field }, then: field },
      ],
      default: null,
    },
  };
  return { $convert: { input: normalized, to: 'double', onError: null, onNull: null } };
}

// Use the outlet's calendar day and the same timezone fallback as expiry reports.
function outletDay(branch) {
  return require('./item-expiry-reminders').windowFor(branch || {}, 0, new Date()).today;
}

function expiryIssue(raw, today) {
  if (raw == null || raw === '') return '';
  const moment = require('moment-timezone');
  // BSON dates represent calendar labels, independent of the till's timezone.
  const label = typeof raw === 'string' ? raw.trim() : '';
  if (label.includes('T')) {
    const timestamp =
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/;
    if (!timestamp.test(label)) return 'Check expiry date';
  }
  const day = raw instanceof Date ? moment.utc(raw).format('YYYY-MM-DD') : label.split('T')[0];
  if (!moment(day, 'YYYY-MM-DD', true).isValid()) return 'Check expiry date';
  return day < today ? 'Expired' : '';
}

module.exports = { catalogNumber, catalogExpression, outletDay, expiryIssue };
