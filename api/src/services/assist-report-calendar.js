'use strict';

const moment = require('moment-timezone');

// Use a date-only cursor for calendar arithmetic. Adding days to a resolved
// instant would also carry any adjustment for a missing local hour forward.
function calendar(timezone, at) {
  const zone = moment.tz.zone(timezone) ? timezone : 'UTC';
  const day = moment.utc(moment.tz(at, zone).toArray().slice(0, 3));
  // Resolve each local wall time independently. A clock gap shifts the time
  // by the gap on that date only. A repeated hour uses its first occurrence.
  const resolve = (date, hour = 0, minute = 0) =>
    moment.tz([date.year(), date.month(), date.date(), hour, minute], zone).toDate();
  return { day, resolve };
}

function nextDelivery(schedule, from) {
  const { day, resolve } = calendar(schedule.timezone, from);
  const { hour, minute, frequency, weekday } = schedule;
  if (frequency === 'monthly') day.startOf('month');
  if (frequency === 'weekly') day.add((weekday - day.day() + 7) % 7, 'days');
  const step = frequency === 'monthly' ? 'month' : frequency === 'weekly' ? 'week' : 'day';
  const candidate = resolve(day, hour, minute);
  if (candidate > from) return candidate;
  return resolve(day.add(1, step), hour, minute);
}

function reportRange(schedule, at = new Date()) {
  const { day, resolve } = calendar(schedule.timezone, at);
  const monthly = schedule.frequency === 'monthly';
  if (monthly) day.startOf('month');
  const end = resolve(day);
  const start = monthly
    ? day.subtract(1, 'month')
    : day.subtract(schedule.frequency === 'weekly' ? 7 : 1, 'days');
  return {
    starting_date: resolve(start),
    ending_date: new Date(end.getTime() - 1),
    filter: 'custom',
  };
}

// Coalesce missed runs to the most recent due slot. A manual run requested
// after that slot retains its own timestamp. A retry always keeps its slot.
function reportingInstant(schedule, at) {
  if (schedule.retry_period_at) return schedule.retry_period_at;
  const due = schedule.next_run_at;
  if (!(due instanceof Date) || !(due <= at) || schedule.frequency === 'watch') return at;
  const { day, resolve } = calendar(schedule.timezone, at);
  const { frequency, hour, minute, weekday } = schedule;
  if (frequency === 'monthly') day.startOf('month');
  if (frequency === 'weekly') day.subtract((day.day() - weekday + 7) % 7, 'days');
  let slot = resolve(day, hour, minute);
  if (slot > at) {
    const step = frequency === 'monthly' ? 'month' : frequency === 'weekly' ? 'week' : 'day';
    slot = resolve(day.subtract(1, step), hour, minute);
  }
  return slot > due ? slot : due;
}

module.exports = { nextDelivery, reportRange, reportingInstant };
