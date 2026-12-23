// Calendar dates stay date-only across shops and time zones.
function validateBirthDate(value) {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('Date of birth must be a valid date (YYYY-MM-DD)');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value ||
    value < '0001-01-01'
  ) {
    throw new Error('Date of birth must be a valid date');
  }
  // All supported shop time zones must be allowed to enter today's date.
  const latestToday = new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (value > latestToday) throw new Error('Date of birth cannot be in the future');
  return true;
}
module.exports = { validateBirthDate };
