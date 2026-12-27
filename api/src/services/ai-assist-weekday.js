'use strict';

const moment = require('moment-timezone');
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const name =
  '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)';
const weekday = new RegExp('\\b(?:last|previous) ' + name + '\\b', 'i');
const onlyDay = new RegExp(
  '^(?:and |what about |how about |on )?(?:last|previous) ' + name + '$',
  'i'
);
const bareDay = new RegExp(
  '^(?:show |list |total )?(?:sales|bills|receipts|revenue|profit) (?:for |on )?' + name + '$',
  'i'
);
const measures = [
  [
    'recent_sales',
    /^(?:(?:show|list|find) (?:all )?(?:bills|receipts|invoices|transactions)|list (?:all )?sales)$/,
  ],
  [
    'recorded_total',
    /^(?:(?:show|give|tell|calculate|check|what were|what was|what is) (?:me )?)?(?:(?:our|my|the) )?(?:total )?(?:sales(?: (?:total|figures|numbers))?|revenue|turnover)$|^how much did (?:we|i) sell$/,
  ],
  [
    'receipt_average',
    /^(?:(?:show|what was|calculate) )?(?:the )?average (?:bill|receipt|sale)(?: value)?$/,
  ],
  ['gross_profit', /^(?:(?:show|what was|calculate) )?(?:(?:our|my|the) )?gross profit$/],
  ['profit', /^(?:(?:show|what was|calculate) )?(?:(?:our|my|the) )?(?:net )?profit$/],
  [
    'cost_of_goods_sold',
    /^(?:(?:show|what was|calculate) )?(?:the )?(?:cost of sales|cost of goods sold|cogs)$/,
  ],
];
function clean(input) {
  return input
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^please /, '')
    .replace(/[?.!]+$/, '')
    .replace(/ (?:only|alone)$/, '');
}
function sameDayMeasure(text) {
  const subject = text
    .replace(
      /^(?:and |what about |how about |how much was |what were |what was |show me |show |list |give me )/,
      ''
    )
    .replace(/^(?:those|the|our) /, '')
    .replace(/ (?:for |on )?that day$/, '');
  if (/^(?:bills|receipts|invoices|transactions)$/.test(subject)) return 'recent_sales';
  if (/^costs?$/.test(subject) && /that day$/.test(text)) return 'cost_of_goods_sold';
  return measures.find(([, pattern]) => pattern.test(subject))?.[0];
}
function needsContext(input) {
  const text = clean(input);
  return onlyDay.test(text) || Boolean(sameDayMeasure(text));
}
function request(input, previous) {
  const text = clean(input);
  const match = weekday.exec(text);
  if (!match) {
    if (
      previous?.weekday_report &&
      previous.scope?.branch_id &&
      measures.some(([key]) => key === previous.intent)
    ) {
      const intent = sameDayMeasure(text);
      if (intent) {
        const scope = previous.scope;
        const day = moment(scope.from).tz(scope.timezone);
        if (
          !scope.timezone ||
          !scope.from ||
          !scope.to ||
          !day.isValid() ||
          day.valueOf() !== day.clone().startOf('day').valueOf() ||
          Date.parse(scope.to) !== day.clone().endOf('day').valueOf()
        )
          return { clarification: 'Choose a complete day for this report.' };
        return {
          intent,
          weekday: day.day(),
          weekdayScope: scope,
          receiptBranch: scope.branch_id,
          ...(intent === 'recent_sales' && { recent: { periodList: true } }),
        };
      }
    }
    const bare = bareDay.exec(text);
    if (!bare) return;
    const day = days.find((d) => d.slice(0, 3).toLowerCase() === bare[1].slice(0, 3));
    return {
      clarification: 'Which ' + day + ' do you mean? Say “last ' + day + '” or give the date.',
      suggestions: [text.slice(0, -bare[1].length) + 'last ' + day],
    };
  }
  const index = days.findIndex((day) => day.slice(0, 3).toLowerCase() === match[1].slice(0, 3));
  const before = text.slice(0, match.index).trim();
  const after = text
    .slice(match.index + match[0].length)
    .replace(/^['’]s\b/, '')
    .trim();
  const subject = after ? (before + ' ' + after).trim() : before.replace(/ (?:for|on|from)$/, '');
  const intent = measures.find(([, pattern]) => pattern.test(subject))?.[0];
  if (intent && (!after || ['', 'show', 'show me', 'what were', 'what was'].includes(before)))
    return {
      intent,
      weekday: index,
      ...(intent === 'recent_sales' && { recent: { periodList: true } }),
    };
  if (
    onlyDay.test(text) &&
    previous?.scope?.branch_id &&
    previous.weekday_report &&
    measures.some(([key]) => key === previous.intent)
  )
    return {
      intent: previous.intent,
      weekday: index,
      receiptBranch: previous.scope.branch_id,
      ...(previous.intent === 'recent_sales' && { recent: { periodList: true } }),
    };
  if (
    /\b(?:sales|sell|sold|profit|revenue|turnover|bills|receipts|cogs)\b/.test(text) &&
    !/\b(?:customer|employee|cashier|supplier|product|sku|staff|every|schedule|send|remind|add|edit|delete)\b/.test(
      text
    )
  )
    return {
      clarification:
        'Which single date should I check? You can also ask for total sales or a bill list for one weekday.',
    };
}
// "Last Sunday" on a Sunday refers to seven days ago. Local midnight
// boundaries must follow the outlet calendar, including clock changes.
function windowFor(index, zone, now = new Date(), scope) {
  if (scope && scope.timezone !== zone)
    throw Object.assign(
      new Error('Run the report again in this outlet before comparing periods.'),
      { statusCode: 409 }
    );
  const today = moment(now).tz(zone).startOf('day');
  const day = scope
    ? moment(scope.from).tz(zone)
    : today.clone().subtract((today.day() - index + 7) % 7 || 7, 'days');
  return {
    start_date: day.toDate(),
    end_date: day.clone().endOf('day').toDate(),
    label: days[index] + ' ' + day.format('YYYY-MM-DD'),
    period: 'custom',
  };
}
function guide(index, intent) {
  const day = days[index];
  if (['profit', 'gross_profit', 'cost_of_goods_sold'].includes(intent))
    return (
      'Check the Profit card on the Dashboard.\nVerify that the period covers only last ' +
      day +
      ' before using the figures.'
    );
  return (
    'Open Sales History and set both dates to last ' +
    day +
    '.\n' +
    (intent === 'receipt_average'
      ? 'Divide the sales total by the number of bills.'
      : 'Check the bills for the selected branch.')
  );
}
module.exports = { needsContext, request, windowFor, guide };
