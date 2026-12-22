'use strict';

const moment = require('moment-timezone');
const summary =
  'Checks completed periods for sales down at least 20%, higher supplier prices and unusual till differences. Sends findings and data gaps only to your account email.';

function matches(text) {
  return (
    /\b(?:unusual|abnormal|suspicious|unexpected|odd|irregular|out of the ordinary|anomal(?:y|ies|ous))\b/i.test(
      text
    ) &&
    /\b(?:business|shop|store|outlet|activities|activity|anything|anomalies)\b/i.test(text) &&
    /\b(?:monitor|watch|notify|alert|flag|keep an eye on|email|schedule|track|tell me if)\b/i.test(
      text
    ) &&
    !/\b(?:employees?|staff|cashiers?|customers?|products?|logins?|returns?|refunds?)\b/i.test(text)
  );
}

async function prepare(req, model, branch, range, previous, period, currency, prefs) {
  const bounds = { start_date: range.starting_date, end_date: range.ending_date };
  const sales = await require('./ask-posnic-scheduled-financials').salesDecline(
    model,
    previous,
    range,
    currency,
    20
  );
  const prices = await require('./ai-assist-supplier-prices').priceAlerts(req, prefs, bounds);
  const cash = await require('./ai-assist-registers').read(
    req,
    model,
    'register_outliers',
    period,
    bounds
  );
  const tables = [];
  const notes = [];
  const day = (date) => moment.tz(date, model.timeZone).format('D MMM YYYY');
  if (!sales.quiet) {
    tables.push(...sales.tables);
    notes.push(
      sales.answer +
        ' Compared with ' +
        day(previous.starting_date) +
        ' through ' +
        day(previous.ending_date) +
        '.'
    );
  }
  if (!prices.quiet) {
    tables.push(...prices.tables);
    notes.push(prices.answer);
  }
  if (cash.presentation) {
    const rows = cash.presentation.rows.filter((r) => r[4] !== 'Within range');
    if (rows.length) {
      tables.push({
        ...cash.presentation,
        title: 'Till differences and records to check · ' + cash.presentation.currency,
        rows,
      });
      notes.push(cash.answer);
    }
  } else if (cash.tooManySessions) {
    notes.push('Till review incomplete. More than 500 closes match. Review a shorter period.');
  }
  return {
    branch,
    range,
    source: 'Outlet sales, supplier receipts and register closes',
    metrics: [],
    tables,
    quiet: !notes.length,
    answer: notes.join('\n') || 'No findings in comparable records for this period.',
  };
}
module.exports = { summary, matches, prepare };
