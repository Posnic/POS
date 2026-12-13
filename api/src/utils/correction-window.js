'use strict';
const accountAuthority = require('./account-authority');

const keys = ['purchase_edit_days', 'spoilage_edit_days', 'sales_return_days'];

// An empty setting explicitly disables the window; zero means the same business day.
function normalize(value) {
  if (value === '' || value === null || value === undefined) return '';
  if (typeof value === 'boolean' || !/^\d+$/.test(String(value).trim()))
    throw new Error('Enter a whole number of days, or leave blank for no limit.');
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days > 3650)
    throw new Error('The correction limit must be between 0 and 3650 days.');
  return days;
}

function dayNumber(value, zone) {
  if (value === null || value === undefined || value === '') return NaN;
  const date = new Date(value);
  if (!Number.isFinite(+date)) return NaN;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (name) => Number(parts.find((p) => p.type === name).value);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / 86400000;
}

function assertAllowed({ branch = {}, key, record, now = new Date(), bypass = false }) {
  if (!keys.includes(key)) throw new Error('Unknown correction policy.');
  const days = normalize(branch[key]);
  if (days === '' || bypass) return;
  const zone = branch.time_zone || 'UTC';
  // Never use updated_date: editing an entry must not restart its window.
  const anchor = record.created_date || record.date;
  const age = dayNumber(now, zone) - dayNumber(anchor, zone);
  if (!Number.isFinite(age) || age < 0 || age > days) {
    const label = {
      purchase_edit_days: 'Purchase editing',
      spoilage_edit_days: 'Spoilage correction',
      sales_return_days: 'Sales return',
    }[key];
    const error = new Error(`${label} is outside this branch's ${days}-day limit.`);
    error.status = 403;
    throw error;
  }
}

function purchaseAdmin(user, desktop = process.env.POSNIC_DESKTOP === '1') {
  return (
    !desktop &&
    accountAuthority.moduleAdminType(String(user?.usertype || user?.role || '').toLowerCase())
  );
}

module.exports = { keys, normalize, assertAllowed, purchaseAdmin };
