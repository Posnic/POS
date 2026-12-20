'use strict';

const moment = require('moment-timezone');

const formats = ['YYYY/MM/DD hh:mm A', 'YYYY/MM/DD h:mm A'];

// Classic sends the shop's wall clock, without an offset. Explicit ISO
// instants from other clients must not be shifted a second time.
function saleInstant(value, zone, reference = new Date()) {
  if (!value) return new Date(reference);
  if (typeof value !== 'string' || !/^\d{4}\/\d{2}\/\d{2} \d{1,2}:\d{2} [AP]M$/i.test(value))
    return new Date(value);
  if (!zone) return new Date(value);
  if (typeof zone !== 'string' || !moment.tz.zone(zone)) return null;

  const wall = value.toUpperCase();
  const parsed = moment.tz(wall, formats, true, zone);
  const matches = instant => formats.some(format => instant.format(format) === wall);
  // A spring-forward gap is not an instruction to move the sale by an hour.
  if (!parsed.isValid() || !matches(parsed)) return null;
  // During the repeated hour, prefer the current (or original bill's)
  // occurrence when the wall clock still reads that minute.
  const current = moment(reference).tz(zone);
  if (matches(current)) return current.startOf('minute').toDate();
  return parsed.toDate();
}


// Match the existing Classic setting. Unknown time zones cannot accept
// a wall-clock override. The branch remains authoritative at confirmation.
function editableZone(branch) {
  const zone = branch?.time_zone;
  if ([false, 'false'].includes(branch?.allow_sale_date_edit) || typeof zone !== 'string') return null;
  return moment.tz.zone(zone) ? zone : null;
}

function reviewedSaleTime(selection, branch, now = new Date()) {
  const zone = editableZone(branch);
  if (!zone || selection?.zone !== zone || typeof selection.minute !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(selection.minute)) return null;
  const format = 'YYYY-MM-DDTHH:mm';
  const clock = moment.tz(selection.minute, format, true, zone);
  if (!clock.isValid() || clock.format(format) !== selection.minute || clock.isAfter(now)) return null;
  // A historical repeated minute is ambiguous without an offset. Never
  // silently book a cashier's selection in the wrong occurrence.
  for (const days of [-1, 1]) {
    const delta = clock.utcOffset() - clock.clone().add(days, 'day').utcOffset();
    if (delta && clock.clone().add(delta, 'minutes').format(format) === selection.minute) return null;
  }
  return clock.toDate();
}

module.exports = { saleInstant, editableZone, reviewedSaleTime };
