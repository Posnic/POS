'use strict';
const { expenseBasis, earningsRatio } = require('./ai-assist-income-language');
const reportLanguage = require('./ai-assist-report-language');
const { salesRatio } = require('./ai-assist-sales-ratio');

const moment = require('moment-timezone');
const PERIODS = new Set([
  'today',
  'yesterday',
  'week',
  'month',
  'year',
  'last_week',
  'last_month',
  'last_year',
]);

const allTime = /\b(?:all[ -]time|lifetime|since (?:the beginning|opening)|from the beginning)\b/i;

function salesComparisonGuide() {
  return 'In Sales History, compare the same part of each period for this outlet.\nCheck bill count and average bill to see what changed.';
}

// Only consume day counts when the entire request can be honoured.
function comparisonDays(question) {
  const text = String(question || '')
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  if (!/\bdays\b|\b(?:\d+|one) day\b/.test(text)) return;
  const m =
    /^(?:please )?(?:compare (?:my |our )?(?:sales|revenue|takings)|why (?:are|were|have) (?:my |our )?(?:sales|takings) (?:down|up|dropped|fallen|falling|dropping|increased))(?: for| over| in)?(?: the)?(?: last| past)? ([a-z\d-]+(?: [a-z]+)??) (complete |full )?days?(?: (?:against|with|vs\.?|versus|to) (?:the )?(?:previous|prior|preceding) (?:([a-z\d-]+(?: [a-z]+)?) )?days?)?$/.exec(
      text
    );
  if (!m) return { invalid: true };
  const count = (value) =>
    /^\d+$/.test(value) ? Number(value) : require('./ai-assist-order-lines').spokenNumber(value);
  const days = count(m[1]);
  if (!Number.isInteger(days) || days < 1 || days > 366 || (m[3] && count(m[3]) !== days))
    return { invalid: true };
  return { days, complete: Boolean(m[2]) };
}

function productComparison(question) {
  const original = String(question || '').trim();
  let end = original.length;
  while (end && '?!.'.includes(original[end - 1])) end--;
  const text = original.slice(0, end).replace(/\s+/g, ' ');
  if (!/^(?:please )?compare /i.test(text)) return;
  // A complete unfiltered question must win before treating any of its
  // words (e.g. "the" in "for the last seven days") as an item name.
  if (
    comparisonDays(text)?.days ||
    adjacentCalendarPeriods(text) ||
    require('./ai-assist-income-language').periodComparison(text)
  )
    return;
  // Token positions separate an item from its period without reinterpreting
  // the name. Keep the original spelling when building the catalogue query.
  const words = text.split(' ');
  const lower = words.map((word) => word.toLowerCase());
  const lastFor = lower.lastIndexOf('for');
  const after =
    lastFor > 0 && lastFor < words.length - 1
      ? [text, words.slice(0, lastFor).join(' '), words.slice(lastFor + 1).join(' ')]
      : null;
  const start = lower[0] === 'please' ? 2 : 1;
  const metric = (word) => word === 'sales' || word === 'revenue';
  let before, named;
  if (
    metric(lower[start]) &&
    ['for', 'of', 'from'].includes(lower[start + 1]) &&
    words[start + 2]
  ) {
    const first = start + 2;
    let date = first + 1;
    for (; date < words.length; date++) {
      const word = lower[date];
      if (
        date === words.length - 1
          ? ['today', 'yesterday'].includes(word)
          : ['for', 'in', 'over', 'this', 'last', 'previous', 'past'].includes(word) ||
            (word === 'the' &&
              ['last', 'past'].includes(lower[date + 1]) &&
              date + 2 < words.length) ||
            /^\d+$/.test(word)
      )
        break;
    }
    before = [text, words.slice(first, date).join(' '), words.slice(date).join(' ')];
  }
  const metricAt = lower.findIndex((word, index) => index > start && metric(word));
  if (metricAt !== -1) {
    let date = metricAt + 1;
    if (date + 1 < words.length && ['for', 'in', 'over'].includes(lower[date])) date++;
    named = [text, words.slice(start, metricAt).join(' '), words.slice(date).join(' ')];
  }
  for (const match of [after, before, named]) {
    // Keep unfiltered totals and other report dimensions with their normal routes.
    if (
      match &&
      match === named &&
      /^(?:(?:my|our|the|all|overall|total|gross|net|shop|business|outlet|store|branch|daily|weekly|monthly|annual|cash|card|online|credit|staff|customer|employee|product|item|category|team|cashier)(?: |$))+$/i.test(
        match[1]
      )
    )
      continue;
    // A weekday grouping is a report dimension. Preserve longer product
    // names and explicit "sales for <item>" requests for catalog matching.
    if (
      match &&
      match === named &&
      /^(?:(?:my|our|the|total|average|daily) )*(?:weekdays?(?: (?:and|vs\.?|versus) weekends?)?|weekends? (?:and|vs\.?|versus) weekdays?|days? of (?:the )?week|day-of-week)$/i.test(
        match[1]
      )
    )
      continue;
    if (!match) continue;
    const name = match === after ? match[2] : match[1];
    const dates = (match[2] || '').replace(/^(?:for|over|in) /i, '');
    const base = match === after ? match[1] : 'Compare ' + dates;
    if (!/^(?:please )?compare\b/i.test(base) || /\b(?:profit|margin)\b/i.test(base)) continue;
    const period = adjacentCalendarPeriods(base);
    if (
      name.length > 120 ||
      (/\b(?:versus|vs|against|days?|previous|past|last|the)\s*$/i.test(name) && match === before)
    )
      continue;
    if (period) return { name, period };
    if (match !== after) {
      // Date-only, tender, employee and outlet requests are not product names.
      if (
        /^(?:today|yesterday|(?:this|previous|last|past|the last|the past) .+|(?:all|my|our|the) (?:branches|stores|outlets)|(?:cash|card|upi|credit)(?: only)?)$/i.test(
          name
        ) ||
        /\b(?:days?|months?|weeks?|years?|branches|outlets|cashiers?|employees?|customers?|profit|margin|category)\b/i.test(
          name
        )
      )
        continue;
      if (!dates) return { name };
      if (/^(?:today|yesterday|(?:this|last|previous) (?:week|month|year))$/i.test(dates))
        return {
          name,
          period: dates
            .toLowerCase()
            .replace(/^this /, '')
            .replace(/^(?:last|previous) /, 'last_'),
        };
    }
    // Parse the period separately from the product. Use the same bounds and
    // equal-length validation as an outlet comparison, including full days.
    const window = comparisonDays(match === after ? base : 'Compare sales for ' + dates);
    if (window?.days) return { name, window };
  }
}

function adjacentCalendarPeriods(question) {
  const text = String(question || '')
    .trim()
    .toLowerCase();
  const reference =
    /^(?:how (?:are (?:our |my )?sales (?:doing )?compared (?:with|to)|do (?:our |my )?sales compare (?:with|to)|did (?:our |my )?sales change from)|compare (?:our |my )?sales (?:with|to)) (?:the )?(?:last|previous) (week|month|year)[?.!]*$/.exec(
      text
    );
  if (reference) return reference[1];
  if (
    /^(?:compare )?(?:sales )?(?:yesterday (?:with|vs\.?|and|against|to) today|today (?:with|vs\.?|and|against|to) yesterday)[?.!]*$/.test(
      text
    )
  )
    return 'today';
  const earlier =
    /^compare (?:sales )?(?:last|previous) (week|month|year) (?:with|to|against|vs\.?) the \1 before[?.!]*$/.exec(
      text
    );
  if (earlier) return 'last_' + earlier[1];
  const pair =
    /^(?:please\s+)?(?:compare\s+)?(?:(?:sales|revenue|profit|net profit|gross margin|net margin)\s+)?(?:for\s+)?(this|last|previous)\s+(week|month|year)\s+(?:with|against|to|and|versus|vs\.?)\s+(this|last|previous)\s+\2[?.!]*$/.exec(
      text
    );
  return pair && (pair[1] === 'this') !== (pair[3] === 'this') ? pair[2] : null;
}

function calendarPhrases() {
  return /(?:^|[^\p{L}\p{M}])(iss?|pich+h?l[aeiy]+|isi|indha|intha|kadantha|kadandha|इस|पिछल[ेाी]|गत|இந்த|கடந்த)\s+(week|month|year|haft[ae]|saptah|mahin[ae]|maheen[ae]|saal|varsh|vaaram|maatham|aandu|हफ्त[ेा]|सप्ताह|महीन[ेा]|माह|साल|वर्ष|வாரம்|வாரத்தில்|வாரத்தின்|மாதம்|மாதத்தில்|மாதத்தின்|ஆண்டு|ஆண்டில்|ஆண்டின்|வருடம்|வருடத்தில்)(?![\p{L}\p{M}])/gu;
}

// Keep every calendar phrase so range validation can reject conflicting dates.
function normalizeCalendarPhrases(question) {
  return question
    .normalize('NFC')
    .toLowerCase()
    .replace(calendarPhrases(), (match, qualifier, unit) => {
      const period = localPeriod(qualifier + ' ' + unit, true);
      if (!period) return match;
      const prefix = match.slice(0, match.indexOf(qualifier));
      return prefix + (period.startsWith('last_') ? period.replace('_', ' ') : 'this ' + period);
    });
}

// Resolve explicit relative calendar phrases before falling back to a shop
// default. Bare "kal" can refer to either yesterday or tomorrow.
const ambiguousDay = /(?<![\p{L}\p{M}])(?:kal|कल)(?![\p{L}\p{M}])/u;
const explicitYesterday = /(?<![\p{L}\p{M}])बीत[ाे] कल(?![\p{L}\p{M}])/u;
const pastDay =
  /(?<![\p{L}\p{M}])(?:बीता कल|बीते कल|कल|kal)(?![\p{L}\p{M}]).{0,110}(?<![\p{L}\p{M}])(?:थी|था|थे|थीं|हुई|हुआ|हुए|tha|thi|thee|hui|hua|hue|बिका|बिकी|बिके|bika|biki|bikaa|(?:kitna|kitni|kitne) (?:raha|rahi|rahe)|(?:क्या|कितना|कितनी|कितने) (?:रहा|रही|रहे))(?![\p{L}\p{M}])/u;
function completedYesterday(text) {
  return (
    explicitYesterday.test(text) ||
    pastDay.test(text) ||
    (/^(?:(?:kya|kitn[ai]) (?:tha|thi) kal\b|kal\b.*\b(?:becha|bechi)\b)/.test(text.trim()) &&
      reportLanguage.combinedSales(text)) ||
    (/^kal\b/i.test(text.trim()) && reportLanguage.recordedRegisterTotal(text))
  );
}
const translatedDay =
  /(?<![\p{L}\p{M}\p{N}_-])(?:ayer|gestern|hier|ontem|hoy|heute|aujourd['’]hui|hoje)(?![\p{L}\p{M}\p{N}_-])/gu;

function localPeriod(question, standalone = false, units = new Set()) {
  const phrase = String(question || '')
    .normalize('NFC')
    .toLowerCase();
  if (standalone) {
    const selected = reportLanguage.standalone(phrase);
    if (selected) return selected;
  } else {
    for (const unit of reportLanguage.periods(phrase)) units.add(unit);
  }
  // German "hier" means here. Preserve French hier (yesterday) and
  // any explicit date following the German introduction.
  const calendarPhrase = phrase.replace(/\bhier (?=(?:ist|sind|haben wir|gibt es)\b)/gu, '');
  for (const [day] of calendarPhrase.matchAll(translatedDay)) {
    const period = /^(ayer|gestern|hier|ontem)$/.test(day) ? 'yesterday' : 'today';
    if (standalone && phrase === day) return period;
    if (!standalone) units.add(period);
  }
  if (
    !standalone &&
    /\b(?:today|yesterday)s (?:overall|combined|total) /.test(phrase) &&
    reportLanguage.combinedSales(phrase)
  )
    units.add(/\byesterdays /.test(phrase) ? 'yesterday' : 'today');
  if (!standalone && completedYesterday(phrase)) units.add('yesterday');
  if (standalone && /^(?:aaj|indru|indraikku|innaikku|आज|இன்று|இன்றைக்கு|இன்னைக்கு)$/u.test(phrase))
    return 'today';
  if (standalone && /^(?:netru|बीत[ाे] कल|நேற்று|நேத்து)$/u.test(phrase)) return 'yesterday';
  if (
    /\b(?:aaj|aajka|indru|indraikku|innaikku)\b|(?<![\p{L}\p{M}])(?:आज|இன்று|இன்றைய|இன்றைக்கு|இன்னைக்கு)(?![\p{L}\p{M}])/u.test(
      phrase
    )
  )
    units.add('today');
  if (/\b(?:netru)\b|நேற்று|நேற்றைய|(?<![\p{L}\p{M}])நேத்து(?![\p{L}\p{M}])/u.test(phrase))
    units.add('yesterday');
  if (
    /\b(?:ippothu|ippo)\b/i.test(phrase) &&
    /\b(?:sales|turnover|revenue)\b/i.test(phrase) &&
    !/\b(?:week|month|year|yesterday|past|last|since|versus|previous)\b/i.test(phrase)
  )
    units.add('today');
  const pairs = calendarPhrases();
  if (standalone && phrase.match(pairs)?.[0] !== phrase) return;
  for (const [, qualifier, unit] of phrase.matchAll(pairs)) {
    // English "is" before an unqualified calendar word is not a Hindi date.
    if (qualifier === 'is' && /^(week|month|year)$/.test(unit)) continue;
    const previous = /^(?:pich|kad|पिछ|गत|கடந்த)/u.test(qualifier);
    const period = /^(week|haft|saptah|vaaram|हफ्त|सप्ताह|வார)/u.test(unit)
      ? 'week'
      : /^(month|mah|maheen|maatham|महीन|माह|மாத)/u.test(unit)
        ? 'month'
        : 'year';
    units.add((previous ? 'last_' : '') + period);
  }
  return units.size === 1 ? [...units][0] : undefined;
}

// A single calendar activity cannot represent two ranges. Preserve both
// languages when checking conflicts instead of choosing the first date found.
function activityPeriod(question, proposed) {
  const text = question.normalize('NFC').toLowerCase();
  const units = new Set();
  localPeriod(text, false, units);
  for (const [, day, qualifier, unit] of text.matchAll(
    /\b(?:(today|yesterday)|(this|last|previous|current)\s+(week|month|year))\b/g
  ))
    units.add(day || (/last|previous/.test(qualifier) ? 'last_' : '') + unit);
  // "Between cashiers" is a grouping, not a temporal boundary.
  // Calendar aliases already contributed their unit above. A complete
  // start-of-day phrase is not an arbitrary "since" cutoff. Keep all
  // other qualifiers, including another day or explicit clock time.
  // "So far" only closes an explicit current day. Preserve any start
  // qualifier or conflicting period for the ambiguity checks below.
  const currentDay = units.size === 1 && units.has('today');
  const calendarText =
    currentDay &&
    !/\d{1,2}[:h]\d{2}|\b(?:ab|nach|de|a) (?:las |den )?\d|\b(?:tarde|noche|mittag|abend|vormittag)\b/u.test(
      text
    )
      ? text.replace(/\b(?:hasta\s+ahora|bis\s+jetzt)(?=\s*[.!?]*\s*$)/u, '')
      : text;
  const dates = calendarText
    .replace(
      /\bdepuis\s+le\s+début\s+de\s+la\s+journée(?:\s+aujourd['’]hui)?(?=\s*[.!?]*\s*$)/u,
      ''
    )
    .replace(
      /\bbetween\s+(?:(?:our|the|all|my|different|individual|each)\s+)*(?:employees|operators|cashiers|staff|salespeople|team members)\b/g,
      ''
    );
  if (ambiguousDay.test(text) && !completedYesterday(text)) return;
  if (
    /\b(?:desde|hasta|depuis|seit|bis|avant-hier|anteayer|vorgestern|anteontem|demain|morgen|kal se|kal tak)\b|mañana|amanhã|कल तक|परसों/u.test(
      dates
    )
  )
    return;
  if (
    units.size > 1 ||
    /\b(?:between|since|until|tomorrow|next|past|from \d|\d+ (?:days?|weeks?|months?|years?))\b|(?:\d{1,4}[/.-]){2}\d{1,4}|(?<![\p{L}\p{M}])நாளை|कल से|से आज तक/u.test(
      dates
    )
  )
    return;
  if (
    !units.size &&
    /\b(?:ippothu|ippo)\b|தற்போது/iu.test(text) &&
    !/\b(?:week|month|year|last|previous|versus)\b|கடந்த|மாதம்|வாரம்|ஆண்டு/u.test(text)
  )
    return 'today';
  if (!units.size) return proposed;
  const [unit] = units;
  return /^(today|yesterday)$/.test(unit)
    ? unit
    : unit.startsWith('last_')
      ? unit.replace('_', ' ')
      : 'this ' + unit;
}

function periodFrom(question, requested, fallback = 'today') {
  if (PERIODS.has(requested)) return requested;
  const comparisonPeriod = productComparison(question)?.period || adjacentCalendarPeriods(question);
  if (comparisonPeriod) return comparisonPeriod;
  const localized = localPeriod(question);
  if (localized) return localized;
  const text = String(question || '').toLowerCase();
  const periodText =
    require('./ai-assist-profit-statement').matches(text) &&
    /\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year))\b/.test(text)
      ? text.replace(/\b(?:weekly|monthly|yearly)\b/g, '')
      : text;
  const match = periodText.match(
    /\b(today|yesterday|(?:(this|last|previous)\s+)?(week|month|year)(?:ly)?)\b/
  );
  if (match)
    return match[3]
      ? (['last', 'previous'].includes(match[2]) ? 'last_' : '') + match[3]
      : match[1];
  return PERIODS.has(fallback) ? fallback : 'today';
}

function dateRange(period, timezone = 'UTC', at = new Date()) {
  const now = moment(at).tz(moment.tz.zone(timezone) ? timezone : 'UTC');
  const previous = period.startsWith('last_');
  const unit = period.replace('last_', '');
  let start, end;
  if (period === 'yesterday') {
    start = now.clone().subtract(1, 'day').startOf('day');
    end = start.clone().endOf('day');
  } else if (['week', 'month', 'year'].includes(unit)) {
    const currentStart =
      unit === 'week' ? now.clone().day(0).startOf('day') : now.clone().startOf(unit);
    start = previous ? currentStart.clone().subtract(1, unit) : currentStart;
    end = previous ? currentStart.clone().subtract(1, 'millisecond') : now;
  } else {
    start = now.clone().startOf('day');
    end = now.clone().endOf('day');
  }
  return { start_date: start.toDate(), end_date: end.toDate() };
}

const rankQuantity =
  '([+-]?\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)';
const rankAdjective = '(?:largest|highest(?:[ -]value)?|biggest)';
const receiptNoun =
  '(?:(?:cash|upi|(?:(?:credit|debit)[ -])?card)[ -](?:only[ -])?)?(?:sales|bills|receipts)\\b(?!\\s+(?:items?|products?|people|reps?|staff|days?|outlets?|categories|channels?)\\b)';
const topReceipts = new RegExp(
  '\\btop\\s+' + rankQuantity + '\\s+(?:' + rankAdjective + '\\s+)?' + receiptNoun,
  'i'
);
const highestReceipts = new RegExp(
  '(?:^|\\s)' + rankQuantity + '\\s+' + rankAdjective + '\\s+' + receiptNoun,
  'i'
);
const recentList = new RegExp(
  '^(?:(?:please|can you|could you|show me|give me|show|give|list|get|display|the)\\s+)*' +
    '(?:(?:last|latest|most recent|recent)\\s+' +
    rankQuantity +
    '|' +
    rankQuantity +
    '\\s+(?:latest|most recent|recent|last))\\s+(sales|receipts|bills|transactions)' +
    '(?:\\s+(?:for |from )?(today|yesterday|all[ -]time|(?:this|last|previous) (?:week|month|year)))?[?!.]*$',
  'i'
);
// Normalize only a complete read request. Unrecognized filters, reverse order,
// extra actions and conflicting date windows must survive the anchored match.
function receiptListText(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .replace(
      /^(?:(?:please|can you|could you|would you|can i|could i|let me|see|check|pull up|bring up|fetch|view|display|show(?: me)?|give(?: me)?|list|get|the) )+/,
      ''
    )
    .replace(/,? please$/, '')
    .replace(
      /,? (?:(?:sorted )?(?:newest|latest|most recent) (?:first|on top|pehle)|(?:sorted )?(?:from )?newest to oldest|(?:in )?(?:reverse chronological|descending) order|starting (?:with|from) (?:the )?(?:latest|newest)|top to bottom|show me now|sabse naye pehle dikhao)$/,
      ''
    )
    .replace(
      /,? (?:dikha do|dikhao|dikhayiye|kattunga|kaattunga|காட்டு|kattudungal|show panna)$/,
      ''
    )
    .replace(/^kal ke upar se /, 'yesterday latest ')
    .replace(/^kal ke (?:sabse )?/, 'yesterday ')
    .replace(/^(?:netru|nethu|நேற்று) /, 'yesterday ')
    .replace(/^(?:indru|innaiku|இன்று) /, 'today ')
    .replace(/^(today |yesterday )?(?:kadaisi|கடைசி) /, '$1last ')
    .replace(/\bpichle /, 'last ')
    .replace(/\b(?:sales? )?(receipts?|bills?)\b/, '$1')
    .replace(/\bdo receipts$/, '2 receipts');
  const leading =
    /^(today|yesterday|(?:this|last|previous) (?:week|month|year))(?:['’]s)? (.+)$/.exec(text);
  return leading ? leading[2] + ' from ' + leading[1] : text;
}

// Only remove a single payment qualifier attached to a receipt noun.
// The complete remaining request must independently describe a receipt read.
const receiptMethod = '(?:cash|upi|(?:(?:credit|debit)[ -])?card)';
const qualifiedReceipt = new RegExp(
  '\\b' +
    receiptMethod +
    '[ -](?:only[ -])?(?=(?:sales?|transactions?|receipts?|bills?)\\b)' +
    '|\\b(sales?|transactions?|receipts?|bills?)\\s+(?:paid\\s+)?(?:by|in|via|with|using)\\s+' +
    receiptMethod +
    '(?: only)?\\b',
  'i'
);
function recentRequest(question) {
  // A print confirmation is a different ordering from a checkout. Only
  // unqualified outlet lookups can use this queue (no "my" or named till).
  const request = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please )?(?:(?:can|could|would) you )?(?:show(?: me)?|view|open|find|pull up|which was|what was) /,
      ''
    );
  const printed = require('./ai-assist-receipt-language').printedLookup.exec(request);
  if (printed) return { count: '1', single: true, printed: true, period: printed[1] };
  if (require('./ai-assist-receipt-language').operation(question) === 'view') {
    // Only undated lookups may inherit a prior report or search all time.
    const period = request.match(/\b(today|yesterday)\b/)?.[1] || localPeriod(question);
    return { count: '1', single: true, ...(period ? { period } : {}) };
  }
  // The short possessive asks for a figure. Keep explicit lists and reports.
  if (/^(?:today|yesterday)['’]s\s+sales[?!.]*$/i.test(question.trim())) return null;
  const plain = question.replace(qualifiedReceipt, (_, noun) => noun || '');
  return receiptLookup(plain);
}

function receiptLookup(question) {
  // A trailing refusal narrows a lookup to read-only. Keep the full request
  // for the anchored matcher when the user adds any other instruction.
  const lookup = question.replace(
    /[\s,]+(?:no (?:refunds?|returns?|changes?|edits?)|without (?:changing|editing|refunding) (?:it|anything))(?: please)?[.!?]*$/i,
    ''
  );
  const window =
    '(today|yesterday|this (?:week|month|year)|(?:last|previous) (?:week|month|year)|all[ -]time)';
  const single = new RegExp(
    '^(?:(?:please|can you|could you|show me|give me|show|open|view|get|read me|what was|what is)\\s+)*(?:(?:the )?details (?:of|for) )?(?:(?:the|our)\\s+)?(?:last|latest|most recent)\\s+(?:sales?|bill|receipt|invoice|transaction)(?: (?:that )?we (?:made|recorded|processed))?(?:\\s+(?:details|breakdown|summary))?(?:\\s+(?:for |from )?' +
      window +
      ')?[?.!]*$',
    'i'
  ).exec(lookup.trim());
  if (single) return { count: '1', single: true, period: single[1] };
  const noun = '(?:sales(?: transactions| report)?|transactions|receipts|bills)';
  const prefix = '^(?:(?:please|show me|give me|show|give|list|display|get|all|the)\\s+)*';
  const dated =
    new RegExp(prefix + noun + '\\s+(?:(?:for|from)\\s+)?' + window + '[?!.]*$', 'i').exec(
      question.trim()
    ) ||
    new RegExp(prefix + window + "(?:'s|’s)?\\s+" + noun + '[?!.]*$', 'i').exec(question.trim());
  if (dated) return { period: dated[1], periodList: true };
  // A list without dates inherits the report window in the active conversation.
  if (
    /^(?:please\s+)?(?:(?:show(?: me)?|give me|list|display)\s+(?:(?:all|the|all the)\s+)?|all\s+(?:the\s+)?)(?:sales(?: transactions)?|transactions|receipts|bills)[?!.]*$/i.test(
      question.trim()
    )
  )
    return { periodList: true };
  const normalized = receiptListText(question);
  const one =
    /^(?:last|latest|most recent) (?:receipt|bill|sale|transaction)(?: from (today|yesterday|(?:this|last|previous) (?:week|month|year)))?$/.exec(
      normalized
    );
  if (one) return { count: '1', single: true, period: one[1] };
  // A plain read command with an explicit limit uses the same newest-first
  // ordering as Sales History. Do not infer a read from a bare item quantity.
  const read = /^(?:please )?(?:show|give|list|display|fetch|get|view|pull up)\b/i.test(
    question.trim()
  );
  const match =
    recentList.exec(normalized) ||
    (read && /^\d+ (?:receipts|bills|transactions)\b/.test(normalized)
      ? recentList.exec('latest ' + normalized)
      : null);
  return match && { count: match[1] || match[2], period: match[4] };
}
// A partial list request must not become printer help, a single receipt,
// or an unrelated aggregate. Offer explicit, read-only alternatives.
function receiptListChoice(question) {
  const text = question.normalize('NFC').toLowerCase();
  // A completed checkout and a print job have different ordering. Receipt
  // history alone cannot establish which bill physically printed last.
  if (
    /\b(?:show|find|see|view|details|which|look up)\b/.test(text) &&
    /\b(?:last|latest|most recent) (?:printed (?:sales? )?(?:receipt|invoice|bill)|(?:sales? )?(?:receipt|invoice|bill) (?:(?:that )?(?:we|i|you) |that was |was )?printed)\b/.test(
      text
    ) &&
    !/\b(?:layout|designer|template|logo|paper|settings|why|failed|refund|void|edit|supplier|purchase|reprint)\b/.test(
      text
    )
  ) {
    return {
      clarification:
        'I can look up a sale by receipt number. The most recent sale may differ from the last receipt printed. Which bill would you like to see?',
      suggestions: ['Show the latest recorded sale', 'Show my last 5 sales'],
    };
  }
  if (
    /\b(?:print\w*|paper|designer|layout|settings?|template|logo|header|footer|rolls?|copies|refund\w*|returns?|edit|delete|cancel\w*|void|send|email|export|download|highest|lowest|biggest|largest|top \d+|rank\w*|profit|average|compare|sum|total|payments?|purchase\w*|supplier\w*|expense\w*|unpaid|outstanding|overdue|how many)\b/.test(
      text
    )
  )
    return;
  const count =
    /(?:^|\s)([1-9]\d?|100)\s+(?:(?:most recent|latest|last|recent|newest)\s+)?(?:sales? )?(?:receipts|bills|transactions)\b/.exec(
      text
    );
  if (!count || text.match(/\d+/g)?.length !== 1) return;
  const n = Number(count[1]);
  return {
    clarification:
      'Which period should I use for the latest ' +
      n +
      ' receipts? These choices include all sales in this outlet. You can also specify a different filter.',
    suggestions: ['today', 'yesterday', 'all time'].map(
      (period) => 'Show last ' + n + ' receipts from ' + period
    ),
    pendingReceiptCount: n,
  };
}

function rankedBillCount(question) {
  return (topReceipts.exec(question) || highestReceipts.exec(question))?.[1];
}

function marginMetric(text) {
  if (earningsRatio(text)) {
    const basis = expenseBasis(text);
    if (basis === 'gross_profit') return 'gross_margin';
    if (basis === 'profit') return 'net_margin';
  }
  if (/\bgross(?: profit)? margins?\b/i.test(text)) return 'gross_margin';
  if (/\bmargins?\b/i.test(text)) return 'net_margin';
  return null;
}

function marginValue(profit, metric) {
  const earnings = metric === 'gross_margin' ? profit?.gross_profit : profit?.net_profit;
  return profit?.cost_reliable === true &&
    Number.isFinite(earnings) &&
    Number.isFinite(profit.revenue) &&
    profit.revenue > 0
    ? Number(((earnings / profit.revenue) * 100).toFixed(2))
    : null;
}

function investigatesSalesChange(question) {
  const text = String(question || '').toLowerCase();
  if (
    /\b(?:sku|product|item|cashier|employee|category|channel|customer|profit|margin|branch|outlet)s?\b/.test(
      text
    )
  )
    return false;
  return (
    /\b(?:why|explain|investigate|reason|cause|what drove)\b/.test(text) &&
    /\b(?:sales|revenue|takings)\b/.test(text) &&
    /\b(?:down|up|lower|higher|change[ds]?|declin\w*|decreas\w*|increas\w*|dropp?\w*|fall\w*|fell|rose|ris\w*|growth|grew)\b/.test(
      text
    )
  );
}

// Only consume filters the posted-receipt query can apply. Leave
// employees, suppliers and products to their respective reports.
function receiptCountRequest(question, paidOnly = false) {
  const text = String(question || '')
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ');
  const periods =
    text.match(
      /\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year)|(?:last|past|previous) \d+ (?:days?|weeks?)|\d{4}-\d{2}-\d{2}|all[ -]time|lifetime|since opening)\b/g
    ) || [];
  if (periods.length > 1) return false;
  const request = text
    .replace(periods[0] || '', '')
    .trim()
    .replace(/ (?:for|in|on)(?: the)?$/, '');
  if (
    /^(?:please )?(?:show (?:me )?)?(?:(?:how many|count|(?:what (?:is|was) )?(?:the )?(?:count|number) of) (?:fully )?paid (?:sales|bills|receipts|transactions)|how many (?:sales|bills|receipts|transactions) (?:are|were|have been) (?:fully )?paid(?: for)?)$/.test(
      request
    )
  )
    return true;
  if (paidOnly) return false;
  return /^(?:please )?(?:show (?:me )?)?(?:(?:how many|count|(?:the )?number of) (?:(?:cash|upi|(?:credit |debit )?card) )?(?:sales|bills|receipts|transactions)(?: did we (?:make|record|have)| were (?:made|recorded|issued))?|(?:sale|bill|receipt|transaction) count)$/.test(
    request
  );
}

// A collected-tax total has no product, rate or tender filter. Consume the
// whole request so a qualified question cannot become an outlet-wide figure.
function collectedTaxRequest(question) {
  const text = String(question || '')
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const day = /^(?:today|yesterday|(?:this|last|previous) (?:week|month|year))\b/u;
  const first = text.match(day);
  const query = first ? text.slice(first[0].length).replace(/^,? /u, '') : text;
  const request = query.replace(/\b(?:sales taxes|sales tax|taxes|gst|vat)\b/gu, 'tax');
  const words = request.match(
    /^(?:how much tax (?:(?:did (?:we|i|you) collect)|(?:have (?:we|i|you)|was|were|has been|have been) collected)|(?:how much|what) (?:did (?:we|i|you) collect|have (?:we|i|you) collected) in tax)(?: (.+))?$/u
  );
  if (!words) return false;
  const suffix = words[1];
  if (!suffix) return true;
  if (first) return false;
  return (
    day.exec(suffix)?.[0] === suffix ||
    require('./ask-posnic-conversation').explicitReportPeriod(suffix)
  );
}

function isTenderCollection(question) {
  const text = question.toLowerCase();
  if (
    /^how much (?:(?:cash|upi|(?:credit |debit )?card) did (?:we|i) take(?: in)?|did (?:we|i) (?:take|collect|receive) (?:in cash|by (?:card|upi))) (?:today|yesterday|(?:this|last|previous) (?:week|month|year))(?: after (?:returns|refunds))?[?!.]*$/.test(
      text.trim().replace(/\s+/g, ' ')
    )
  )
    return true;
  return (
    /\b(?:net|gross) (?:cash|upi|(?:(?:credit|debit) )?card) (?:payments?|collections?|takings)\b/.test(
      text
    ) ||
    /\bhow much (?:cash|upi|(?:(?:credit|debit) )?card)(?: (?:payment|money))? (?:did (?:we|i) (?:collect|receive)|was (?:collected|received))\b/.test(
      text
    )
  );
}

// Match the entire navigation request. Keep dates, outlet filters, item names
// in any script and action requests out of the page shortcut.
function fullRestock(text) {
  const command =
    /^(?:(?:please|can you|could you) )*(?:(?:order|restock|reorder|replenish) |(?:prepare|create|make|draft|raise) (?:a |the )?(?:purchase orders?|pos?) for )/.exec(
      text
    );
  if (!command) return false;
  const subject = text
    .slice(command[0].length)
    .replace(/[.!?]+$/, '')
    .trim();
  return (
    /^(?:all )?(?:the )?low[ -]stock(?: products| items| skus)?$/.test(subject) ||
    /^(?:everything|(?:all )?(?:the )?(?:items|products|skus)) (?:(?:that['’]s|that is|that are|which are) )?running low$/.test(
      subject
    )
  );
}

function lowStockDirections(question) {
  const request = String(question || '')
    .toLowerCase()
    .replace(/[\s-]+/g, ' ')
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/^please | please$/g, '')
    .replace(/^hw /, 'how ')
    .replace(/^wher /, 'where ')
    .replace(/\bchek\b/, 'check')
    .replace(/\blo (?=stock\b)/, 'low ')
    .replace(/\blow (?:stok|stck|stk|stoc|sotck)\b/, 'low stock')
    .replace(/^(low stock(?: list| report)?) where$/, 'where is $1');
  const how = /^(?:how|where) (?:to|(?:do|can) (?:i|we)) (.+)$/.exec(request);
  if (how && fullRestock(how[1])) return true;
  const destination = request.replace(
    /^(?:where (?:is|are)|(?:how|where) (?:to|(?:do|can) (?:i|we)) (?:find|check|open|see|view)) (?:the |my )?/,
    ''
  );
  return (
    destination !== request &&
    /^(?:low ?stock(?: list| report| page| items| products)?|(?:what(?: is|['’]?s)|wats|(?:items|products)(?: that are)?) running low|(?:nearly|almost) finished stock|(?:(?:which|what) )?(?:items|products)(?: that)?(?: are)? (?:getting over|running short|(?:almost|nearly) finished))$/.test(
      destination
    )
  );
}

function intentFrom(question) {
  const datedRequest = require('./ai-assist-outlet-language').outletReport(question);
  if (datedRequest) return datedRequest.intent;
  const ranking = require('./ask-posnic-outlet-insights.service').rankingRequest(question);
  if (ranking) return ranking.intent;
  if (productComparison(question)) return 'comparison';
  if (lowStockDirections(question)) return 'low_stock_help';
  if (require('./ai-assist-team-metrics').cashierMetric(question)) return 'cashier_comparison';
  if (require('./ai-assist-income-language').soldCost(question)) return 'cost_of_goods_sold';
  if (reportLanguage.zeroTaxSales(question)) return 'zero_tax_sales';
  if (collectedTaxRequest(question)) return 'tax';
  const reorder = require('./ask-posnic-reorder.service');
  if (reorder.coverProduct(question)) return 'stock_cover';
  if (reorder.outletForecast(question) || reorder.productRequest(question))
    return 'reorder_suggestions';
  const daily = require('./ai-assist-daily-measure').dailyMeasure(question);
  if (daily && activityPeriod(question, null)) return daily;
  const measure = reportLanguage.namedMeasure(question);
  if (measure) return measure.intent;
  if (reportLanguage.receiptProduct(question)) return 'top_items';
  if (reportLanguage.salesActivity(question)) return 'sales';
  // Only a single outlet day can offer a Day-End PDF.
  if (
    /^(?:(?:show|get|open)(?: me)? (?:the |my )?)?(?:(?:today|yesterday)['’]s )?day[ -]end (?:report|summary)(?: for (?:today|yesterday))?[.!?]*$/i.test(
      question.trim()
    ) &&
    (question.match(/\b(?:today|yesterday)\b/gi) || []).length < 2
  )
    return 'recorded_total';
  if (require('./ask-posnic-reorder.service').coverWindow(question)) return 'stock_cover';
  if (reportLanguage.tradingWindow(question)) return 'unknown';
  const timedMeasure = reportLanguage.salesHours(question);
  if (timedMeasure) return timedMeasure.intent;
  if (reportLanguage.receiptHours(question)) return 'receipt_average';
  if (require('./ai-assist-stock-window').parse(question)) return 'no_sale_items';
  const ratio = reportLanguage.productProfitRatio(question);
  if (ratio) return ratio === 'clarify' ? 'unknown' : ratio;
  if (reportLanguage.revenueRanking(question)) return 'product_revenue';
  if (reportLanguage.rankingHours(question) || reportLanguage.unitsLeader(question))
    return 'top_items';
  const inventory = reportLanguage.inventoryIntent(question);
  if (inventory) return inventory;
  const average = reportLanguage.averageIntent(question);
  if (average) return average;
  if (receiptCountRequest(question)) return 'recorded_total';
  if (reportLanguage.openEndedSales(question)) return 'unknown';
  if (
    reportLanguage.combinedSales(question) &&
    (!ambiguousDay.test(question.toLowerCase()) || activityPeriod(question, null))
  )
    return 'recorded_total';
  if (require('./ai-assist-discount-trend').matches(question)) return 'daily_discounts';
  if (require('./ai-assist-refund-trend').matches(question)) return 'daily_refunds';
  if (require('./ai-assist-profit-opportunities').matches(question)) return 'profit_opportunities';
  const promotion = require('./ai-assist-promotion-review').detect(question);
  if (promotion) return promotion;
  const grouping = require('./ai-assist-report-capabilities').salesGrouping(question);
  if (grouping) return grouping;
  if (require('./ai-assist-sales-forecast').matches(question)) return 'sales_forecast';
  if (require('./ai-assist-business-health').matches(question)) return 'business_health';
  if (require('./ai-assist-business-review').matches(question)) return 'business_review';
  if (require('./ai-assist-purchase-budget').matches(question)) return 'purchase_budget';
  if (require('./ai-assist-profit-drivers').matches(question)) return 'comparison';
  if (require('./ai-assist-monthly-sales').weekly(question)) return 'weekly_sales';
  if (require('./ai-assist-monthly-sales').matches(question)) return 'monthly_sales';
  const stockAcross = require('./ai-assist-branch-stock').intentFrom(question);
  if (stockAcross) return stockAcross;
  if (
    require('./ai-assist-profit-statement').matches(question) &&
    !/\b(?:branches|compare|versus|vs|change|why|how to|how do|email|send|schedule|every|each|explain|what is an?|forecast|next|by|cancel|stop|delete|remove)\b/i.test(
      question
    )
  )
    return 'financial_summary';
  if (
    !/\b(?:products?|items?|employees?|customers?|branches|compare|versus|vs|change|why|how to|how do|email|send|schedule|weekly|monthly|daily)\b/i.test(
      question
    )
  ) {
    if (
      /\b(?:financial (?:performance|overview|summary|report|health)|gross and net profits?)\b/i.test(
        question
      )
    )
      return 'financial_summary';
    if (/\bgross profits?\b/i.test(question) && !/\bmargins?\b/i.test(question))
      return 'gross_profit';
  }
  if (require('./ai-assist-settlements').matches(question)) return 'settlement_review';
  // A comparison between directions of cash flow is one statement, while
  // a comparison between periods needs the separate comparison workflow.
  const cashSubject = question.replace(
    /\b(?:cash|money)\s+in\s+(?:versus|vs\.?|against|and)\s+(?:cash|money)\s+out\b/gi,
    'cash flow'
  );
  if (
    /\bcash\s*flows?\b/i.test(cashSubject) &&
    !/\b(?:forecast\w*|predict\w*|project\w*|next|future|compare|versus|vs|why|how to|explain|what is a|schedule|send|email|daily|weekly|monthly|by|staff|branches|employees|customers)\b/i.test(
      cashSubject
    )
  )
    return 'cash_flow';
  const bottomLine =
    /\b(?:earn(?:ed|ings)?|made|profit|left over|keep|kept)\b/i.test(question) &&
    /\b(?:after|less|minus|subtract(?:ing)?|deduct(?:ing)?|took out|taking out|once)\b/i.test(
      question
    ) &&
    /\b(?:cogs|cost of (?:goods|sales)|product costs?)\b/i.test(question) &&
    /\b(?:expenses?|overheads?)\b/i.test(question);
  const basis = expenseBasis(question);
  if (basis) {
    if (basis === 'financial_summary') return basis;
    if (/\b(?:compare|comparison|versus|vs|previous period)\b/i.test(question)) return 'comparison';
    if (earningsRatio(question)) return basis === 'gross_profit' ? 'gross_margin' : 'net_margin';
    return basis;
  }
  if (
    bottomLine &&
    !/\b(?:before|gross|margin|compare|versus|vs|why|forecast|next|employee|cashier|supplier|category|branch|item|by|excluding|without)\b|[%₹$]/i.test(
      question
    )
  )
    return 'profit';

  if (
    /\b(?:recommend\w*|suggest\w*|identify|which|find|show|list)\b/i.test(question) &&
    /\b(?:clearance|promotions?|promote|promotional offers?)\b/i.test(question) &&
    /\b(?:clearance|products?|items?|skus?|inventory|stock)\b/i.test(question) &&
    !/\b(?:create|apply|activate|start|schedule|send|email|customers?|categories|campaigns?|expired|expiring|expiry|budget|profits?|revenue|compare|sales|weekly|monthly)\b|[%₹$]/i.test(
      question
    )
  )
    return 'clearance_review';
  const register = require('./ai-assist-registers').intentFrom(question);
  if (register) return register;
  const accounts = require('./ai-assist-open-accounts').intentFrom(question);
  if (accounts) return accounts;
  const spending = require('./ai-assist-spending').intentFrom(question);
  if (spending) return spending;
  const activity = require('./ai-assist-staff-activity').intentFrom(question);
  if (activity) return activity;
  const review = require('./ai-assist-reversal-review').intentFrom(question);
  if (review) return review;
  if (require('./ai-assist-customer-matches').accountName(question)) return 'customer_exists';
  if (require('./ai-assist-customer-matches').matches(question)) return 'customer_matches';
  if (require('./ai-assist-team-metrics').discountMetric(question)) return 'employee_discounts';
  if (
    /\b(?:cashiers?|employees?|staff|salespeople|salesperson|team)\b/i.test(question) &&
    !/\b(?:how to|can i|enable|change|set|apply|create|give me|allow|limit|permission|commission|salary|wages?|attendance)\b/i.test(
      question
    )
  ) {
    if (
      /\bdiscount(?:ed|ing|s)?\b/i.test(question) &&
      /\b(?:most|patterns?|analyse|analyze|compare|report|breakdown|by|rank|frequency|trend|summary)\b/i.test(
        question
      )
    )
      return 'employee_discounts';
    if (
      require('./ai-assist-team-metrics').productivity(question) ||
      /\b(?:bills?|transactions?|receipts?|checkouts?)\s+(?:per|an?)\s+(?:(?:clocked|staffed|working)\s+)?hour\b|\bcompar(?:e|ing|ison)\b.*\bperformance\b|\bperformance comparison\b/i.test(
        question
      )
    )
      return 'cashier_comparison';
  }
  const debt = require('./ai-assist-receivables').intentFrom(question);
  if (debt) return debt;
  const trend = require('./ai-assist-customer-trends').intentFrom(question);
  if (trend) return trend;
  if (require('./ai-assist-customer-ranking').matches(question)) return 'customer_ranking';
  const visits = require('./ai-assist-customer-visits').visitIntent(question);
  if (visits) return visits;
  if (
    /\b(?:products?|items?|skus?)\b/i.test(question) &&
    !/\b(?:why|how to|forecast|increase|decrease|adjust|change|set|target|category|supplier|employee|customer|except|excluding)\b/i.test(
      question
    )
  ) {
    if (
      /\b(?:sold|sell|selling|making|made|at)\s+(?:at )?(?:a )?loss\b|\b(?:loss-making|unprofitable|negative (?:gross )?profit)\b/i.test(
        question
      )
    )
      return 'product_loss';
    if (
      /\b(?:highest|top|best|largest)\b/i.test(question) &&
      /\b(?:gross |profit )?margins?\b/i.test(question) &&
      !/\b(?:net|lowest|least)\b/i.test(question)
    )
      return 'product_margin';
  }
  // "Who made the highest sales?" asks for revenue by person, not the
  // largest individual receipt. Don't silently drop a product or tender.
  const people =
    /\b(?:salesperson|salespeople|salesm[ae]n|saleswom[ae]n|cashiers?|employees?|sales rep|staff(?: members?)?)\b/i.test(
      question
    );
  const leader =
    /\b(?:top|best(?:[ -]performing)?|highest (?:sales|revenue)|most (?:sales|revenue))\b/i;
  const rankQuestion = question
    .trim()
    .replace(/(?: for)? (?:today|yesterday|(?:this|last) (?:week|month|year))[.!? ]*$/i, '');
  if (
    ((people && leader.test(question)) ||
      require('./ask-posnic-conversation').cashierRanking.test(rankQuestion) ||
      (people && /\bsold (?:the )?most\s*[?.!]*$/i.test(rankQuestion))) &&
    !/\b(?:profit|margin|commissions?|products?|skus?|items?|bills?|receipts?|invoices?|units?|growth|lowest|worst|cash|card|upi|credit|transactions?|quantity|discounts?|refunds?|customers?|suppliers?|branches|outlets|categories|pieces?|packs?)\b/i.test(
      question
    )
  )
    return 'employee_ranking';
  if (
    /\b(?:products?|items?|skus?)\b/i.test(question) &&
    /\b(?:most profitable|highest (?:gross )?profit|top (?:gross )?profit|most (?:gross )?profit|profitab(?:le|ility))\b/i.test(
      question
    ) &&
    !/\b(?:margins?|least|lowest|why|increase|decrease|how to)\b/i.test(question)
  )
    return 'product_profit';
  if (
    /\b(?:(?:employee|cashier|staff|team) sales performance|(?:sales|revenue) (?:by|per|for each) (?:employee|cashier|staff member)|(?:team|staff) sales breakdown)\b/i.test(
      question
    ) &&
    !/\b(?:profit|commission|margin|cash|credit|card|upi|hourly|daily|compare|versus)\b/i.test(
      question
    )
  )
    return 'employee_performance';
  const asksAboutOutlets = /\b(?:branch(?:es)?|outlets?|locations?|stores?)\b/i.test(question);
  if (
    asksAboutOutlets &&
    /\b(?:fewest|least|lowest number of) (?:recorded |completed )?(?:bills|transactions|receipts|checkouts)\b/i.test(
      question
    )
  )
    return 'outlet_bill_ranking';
  if (
    asksAboutOutlets &&
    /\b(?:perform(?:ing|ed|s)? (?:poorly|worst)|underperform\w*|worst[ -]performing|weakest|lowest (?:recorded )?(?:sales|revenue)|least revenue)\b/i.test(
      question
    ) &&
    !/\b(?:profit|margin|growth|transactions|target|inventory|costs?)\b/i.test(question)
  )
    return 'outlet_sales_ranking';
  const byWeekday = /\b(?:days? of (?:the )?week|weekdays?|day[- ]of[- ]week)\b/i.test(question);
  const byTraffic =
    /\b(?:busiest|busy|most (?:transactions|receipts|bills|checkouts)|rush)\b/i.test(question) &&
    /\b(?:hours?|hourly|times? of (?:the )?day)\b/i.test(question);
  if ((byWeekday && /\b(?:revenue|sales|takings|grossing)\b/i.test(question)) || byTraffic) {
    if (
      /\b(?:cash|upi|credit|card|employee|cashier|items?|products?|category|profit|customers?|average|forecast|excluding|except|across|all time|lifetime)\b/i.test(
        byWeekday && !byTraffic && require('./ask-posnic-trends.service').dayGroups(question)
          ? question.replace(/\baverage (?:daily )?(?=sales|revenue|takings)/i, '')
          : question
      )
    )
      return 'unknown';
    return byTraffic ? 'busy_hours' : 'weekday_sales';
  }
  if (investigatesSalesChange(question) || adjacentCalendarPeriods(question)) return 'comparison';
  const text = String(question || '').toLowerCase();
  if (
    /\b(?:average|avg|mean)\b/.test(text) &&
    /\b(?:sales?|receipts?|bills?|transactions?|order value|takings|revenue)\b/.test(text) &&
    !/\b(?:how (?:to|do i|can i)|items?|products?|customers?|profit|tax|discount|price|units?|hourly|per hour)\b/.test(
      text
    )
  ) {
    if (/\b(?:daily|per day|each day|a day)\b/.test(text)) return 'daily_sales_average';
    if (/\b(?:receipts?|bills?|transactions?|order value|per sale)\b/.test(text))
      return 'receipt_average';
    return 'sales_averages';
  }
  if (
    /\b(which|what) day\b|\b(best|top|highest)[ -](selling |grossing |sales )?day\b/.test(text) &&
    /\b(largest|biggest|maximum|highest|best|top|most)\b/.test(text) &&
    /\b(sales|revenue|takings)\b/.test(text)
  )
    return 'peak_sales_day';
  if (require('./ai-assist-business-review').performanceQuestion(text))
    return 'business_performance';
  if (/\b(?:inventory|stock) (?:health|overview)\b/.test(text)) return 'inventory_health';
  if (
    /\bcategor(?:ies|y)\b/.test(text) &&
    /\b(?:revenue|turnover|takings|sales)\b/.test(text) &&
    !/\b(?:expenses?|profits?|margins?|purchases?|customers?|employees?|cashiers?|branches|outlets|suppliers?|how to|edit|change|create|delete|discount|compare|only|filter|refund|return|send|schedule|email|cancel|remove|update|forecast|predict|export|cash|upi|card)\b/.test(
      text
    ) &&
    /\b(?:which|rank|share|contribute|breakdown|by|per|each|highest|top|most|pareto|concentration)\b/.test(
      text
    )
  )
    return 'category_performance';
  const product = /\b(?:items?|products?|skus?)\b/.test(text);
  if (
    product &&
    /\b(?:worst[- ]sell(?:ing|ers?)|sell(?:s|ing)? (?:the )?(?:worst|least)|sold (?:the )?(?:fewest|least)|fewest (?:units|pieces) sold|lowest[- ]selling)\b/.test(
      text
    ) &&
    !/\b(?:revenue|profit|margin|price|amount|value|how to)\b/.test(text)
  )
    return 'slow_items';
  const salesRanking =
    /\b(?:most|highest|greatest|largest|maximum|top)\s+(?:unit\s+)?sales\b|\b(?:sell|sells|selling|sold)\s+(?:the\s+)?(?:most|best)\b|\bmost\s+(?:units|pieces)(?:\s+sold)?\b|\b(?:highest|largest|maximum|greatest)\s+(?:quantity|units|pieces)\s+sold\b|\bbest[- ]selling\b/.test(
      text
    );
  if (product && salesRanking && !/\b(?:how to|how do i|how can i)\b/.test(text)) {
    if (/\b(?:revenue|profit|value|amount|margin|price)\b/.test(text)) return 'unknown';
    return 'top_items';
  }
  if (
    /\bgst\b/.test(text) &&
    /\b(?:reports?|summary|breakdown|statement|overview)\b/.test(text) &&
    !/\b(?:file|submit|send|schedule|configure|enable|pay|record|update|change|set|how|compare|gstr|customers?|suppliers?|items?|products?)\b/.test(
      text
    )
  )
    return 'tax_payable';
  // A liability question asks for the existing Tax Payable report, including purchase credits.
  if (
    !/^(?:please )?(?:pay|record|send|add|set|change|edit|how to)\b/.test(text.trim()) &&
    /\b(?:tax(?:es)?|gst|vat)\b/.test(text) &&
    /\b(?:payable|owed|owe|due|(?:needs?|have|has) to pay|to be paid)\b/.test(text)
  )
    return 'tax_payable';
  if (recentRequest(text)) return 'recent_sales';
  if (rankedBillCount(text)) return 'top_bills';
  if (
    /\b(?:which|what) hour\b|\b(?:peak|best|highest|maximum|max)(?:[ -]grossing)? sales hour\b/.test(
      text
    ) &&
    /\b(?:peak|best|highest|maximum|max|most)\b/.test(text) &&
    /\b(?:sales?|revenue|takings)\b/.test(text)
  )
    return 'peak_sales_hour';
  // A qualified product value request cannot safely fall back to a single bill.
  if (
    product &&
    /\b(?:highest|greatest|largest|biggest|most|top|maximum)\b/.test(text) &&
    /\b(?:revenue|turnover|sales (?:amount|value))\b/.test(text)
  )
    return 'unknown';
  if (
    /\b(?:products?|items?|skus?)\b/.test(text) &&
    /\b(?:highest|greatest|largest|maximum|biggest) (?:number of (?:sales|unit sales|units|pieces)|sales (?:volume|quantity)|quantity sold|unit sales)\b/.test(
      text
    ) &&
    !/\b(?:amount|value|price|profit|revenue|turnover|bills?|transactions?|receipts?|by|for|branch|outlet|category|employee|cashier|excluding|except|only|purchase|returns?)\b/.test(
      text
    )
  )
    return 'top_items';
  if (
    /\b(largest|biggest|max(?:imum)?|highest)\b/.test(text) &&
    /\b(sales?|bills?|receipts?|transactions?|checkouts?)\b/.test(text)
  )
    return 'largest_bill';
  if (isTenderCollection(text)) return 'tender_collections';
  if (
    /\btotal\s+(?:cash|upi|(?:(?:debit|credit)[ -])?card)(?:-only)?\s+(?:sales|takings|revenue)\b/.test(
      text
    ) &&
    !/\b(?:tax|profit|margin|percentage|percent|share)\b/.test(text)
  )
    return 'recorded_total';

  if (
    /\bwhat can (?:you|AI Assist) do\b|\blist (?:all )?(?:core )?features\b|\bavailable (?:features|actions|modules)\b/.test(
      text
    )
  )
    return 'features_help';
  if (/how (?:do|can|to)|help (?:me|with)/.test(text) && /return|refund/.test(text))
    return 'refund_help';
  // Questions about measured results are reports, not workflow instructions.
  if (/^\s*(?:please\s+)?how (?:much|many)\b/.test(text)) {
    if (marginMetric(text)) return marginMetric(text);
    if (/\bprofit\b/.test(text)) return 'profit';
    if (/\b(?:sales?|sold|sell|revenue|takings)\b/.test(text))
      return allTime.test(text) ? 'recorded_total' : 'sales';
  }
  // Workflow questions belong to approved product guidance even when their
  // wording mentions a report metric or a supported write action.
  if (
    /\bhow (?:do|can|to|should)|\bhelp (?:me|with)|\bwhere (?:do|can|is)|\bexplain\b/.test(text) ||
    /\b(?:why|what|when) (?:should|must|do) (?:i|we) (?:record|enter|check|count|save|reconcile)\b/.test(
      text
    )
  ) {
    if (/receipt|printer/.test(text)) return 'receipt_help';
    if (/offline|internet/.test(text)) return 'offline_help';
    return 'unknown';
  }
  if (
    /^(?:(?:please|can you|could you)\s+)*(?:download|export|give|show|generate|i (?:want|need))\b/.test(
      text
    ) &&
    /\bsales? report\b/.test(text) &&
    !/\b(?:by|top|profit|tax|customer|item|product|category|payment|compare)\b/.test(text)
  )
    return 'recorded_total';
  if (
    /^(?:kitn[ai] )?(?:total|overall) (?:sales|revenue|turnover)(?: hui| hua)? (?:aaj|kal) (?:sab|sabhi|saare) (?:payment )?(?:methods|modes) (?:mein |ko )?mila (?:ke|kar)[?!.]*$/.test(
      text
    ) &&
    activityPeriod(text, null)
  )
    return 'recorded_total';
  // Only an unfiltered aggregate can skip the planner. Named employees,
  // tender filters, comparisons and product qualifiers need their own reports.
  if (
    /^(?:(?:please|can you|could you|would you)\s+)*(?:add\s+up|sum(?:\s+up)?|total\s+up)\s+(?:all\s+)?(?:(?:our|the)\s+)?(?:sales|receipts|takings|revenue)(?:\s+(?:for\s+)?(?:today|yesterday|(?:the\s+)?(?:this|last|previous)\s+(?:week|month|year)))?[?.!]*$/.test(
      text
    )
  )
    return 'recorded_total';
  const namedReport = text.match(
    /^(?:(?:please|can you|could you)\s+)*(?:download|export|show|give|generate)\s+(?:(?:me|the|full|a|an)\s+)*(item|product|category|payment)(?: sales)? report\b/
  );
  if (namedReport)
    return {
      item: 'top_items',
      product: 'top_items',
      category: 'category_performance',
      payment: 'payment_mix',
    }[namedReport[1]];
  // Unsupported mutations must not fall through to a similarly named report.
  if (
    /^\s*(?:(?:please|can you|could you)\s+)*(?:delete|cancel|refund|pay|send|email|export|update|change|remove)\b/.test(
      text
    )
  )
    return 'unknown';
  if (
    /prepare|create|make|start/.test(text) &&
    /stock[ -]?count|stock[ -]?tak(?:e|ing)|inventory count/.test(text)
  )
    return 'stock_count_action';
  if (
    /prepare|create|make|draft/.test(text) &&
    /supplier (?:message|email)|message (?:to|for) (?:the |a |my )?supplier/.test(text)
  )
    return 'supplier_message_action';
  if (fullRestock(text)) return 'purchase_order_action';
  if (/prepare|create|make/.test(text) && /purchase order|reorder|\bpo\b/.test(text))
    return 'purchase_order_action';
  if (/prepare|create|make/.test(text) && /campaign|promotion message|marketing message/.test(text))
    return 'campaign_action';
  if (
    /\bbill\b/.test(text) &&
    require('./ask-posnic-sale-request').linesFromQuestion(text, { shortOnly: true })
  )
    return 'sale_checkout_action';
  // A receipt can also mean an existing payment. Only open a new
  // checkout preview for a complete, explicitly counted basket.
  if (
    /^(?:please )?(?:prepare|create|make|start) (?:(?:a|one|new|an) )?receipt (?:for|with|of) /.test(
      text
    )
  )
    return require('./ask-posnic-sale-request').linesFromQuestion(text)
      ? 'sale_checkout_action'
      : 'receipt_help';
  if (
    ((/\b(?:prepare|create|make|start)\b/.test(text) &&
      (/\bsale\b/.test(text) ||
        /^(?:please\s+)?(?:prepare|create|make|start)\s+(?:(?:a|one|new|an)\s+)?(?:bill|invoice)\s+(?:for|with|of)\s+/.test(
          text
        ))) ||
      /^\s*(?:please\s+)?sell\b/.test(text)) &&
    !/draft|quot(?:e|ation)|report|summary|trend/.test(text)
  )
    return 'sale_checkout_action';
  if (
    /prepare|create|make/.test(text) &&
    /\bsale\b|sales draft|draft sales|quotation|sales quote/.test(text) &&
    !/report|summary|trend/.test(text)
  )
    return 'sale_draft_action';
  if (
    /promotion performance|promotion report|coupon.*(?:performance|report|usage|uses|discount|sales)|(?:performance|report|usage) of (?:my )?coupons/.test(
      text
    )
  )
    return 'promotion_performance';
  if (
    /\b(?:outlets?|branches|by branch|branch performance)\b/.test(text) &&
    /compare|comparison|sales?|revenue|takings|performance/.test(text) &&
    !/\b(?:profit|expenses?|costs?|refunds?|returns?|inventory|stock|staff|employees?|target|commission)\b/.test(
      text
    )
  )
    return 'outlet_comparison';
  if (
    (/hourly|by hour/.test(text) && /sales?|revenue|takings/.test(text)) ||
    /busiest hour|peak hour/.test(text)
  )
    return 'hourly_sales';
  if (
    require('./ask-posnic-trends.service').calendarRequest(text) ||
    /daily sales|sales by day|day.by.day|sales trend/.test(text)
  )
    return 'daily_sales';
  if (
    /\b(?:stock|inventory)\b/.test(text) &&
    /\b(?:how (?:many days|long)|days? (?:of|left)|will .+ last|cover(?:age)?|last for)\b/.test(
      text
    )
  )
    return 'stock_cover';
  if (
    /\b(?:excess (?:stock|inventory)|surplus (?:stock|inventory)|overstock(?:ed|ing)?|too much stock)\b/.test(
      text
    ) &&
    !/\b(?:move|transfer|clearance|discount|promote)\b/.test(text)
  )
    return 'stock_excess';
  if (
    /\b(?:fast[- ]moving|fastest[- ]moving|stock velocity|sales velocity|inventory velocity)\b/.test(
      text
    )
  )
    return 'stock_velocity';
  if (/\b(?:dead[- ]stock|dormant (?:stock|inventory))\b/.test(text)) return 'dormant_stock';
  if (
    /\b(?:reorder|reordering|purchasing|purchase|replenishment|restocking) quantit(?:ies|y)\b/.test(
      text
    ) &&
    !/\b(?:edit|change|increase|reduce|cancel|delete|transfer)\b/.test(text)
  )
    return 'reorder_suggestions';
  if (
    /no.sale items|unsold|not sold|haven.t sold/.test(text) ||
    (/\b(?:products?|items?|skus?)\b/.test(text) &&
      /\b(?:no sales|zero sales|(?:didn.t|did not) sell|(?:haven.t|have not) moved)\b/.test(text))
  )
    return 'no_sale_items';
  if (/slow.moving|slow.sell|slowest.sell|least sold/.test(text)) return 'slow_items';
  if (/category performance|category sales|sales by categor|top categor/.test(text))
    return 'category_performance';
  if (
    /customer segment|customer purchase frequency/.test(text) ||
    require('./ai-assist-customer-segments').matches(text)
  )
    return 'customer_segments';
  if (
    /\b(?:what|how much) (?:stock|inventory) (?:will |do )?(?:i|we) need\b|\b(?:predict|forecast|estimate) (?:our |my |the )?(?:stock|inventory) (?:needs?|requirements?)\b|reorder (?:suggestions?|plan)|demand (?:forecast|plan|estimate)|should (?:i|we) (?:reorder|restock)|how much.*reorder/.test(
      text
    )
  )
    return 'reorder_suggestions';
  if (
    !/\b(?:employees?|cashiers?|salespeople|staff)\b/.test(text) &&
    /compare|comparison|versus|vs\.?|change from|previous period/.test(text) &&
    /sales?|revenue|profit|margin/.test(text)
  )
    return 'comparison';
  if (
    /payment mix|payment method|cash vs|\bupi\b|card payment|customers paid|cash payment percentage/.test(
      text
    )
  )
    return 'payment_mix';
  if (/best sell|top item|top product|most sold|sold most|most popular products/.test(text))
    return 'top_items';
  if (
    /receivable|overdue|unpaid invoice|money owed|amount owed|outstanding invoices|owes money/.test(
      text
    )
  )
    return 'receivables';
  if (
    /tax summary|tax collected|gst(?: was)? collected|sales tax/.test(text) &&
    !/\b(?:how much (?:gst|vat|(?:sales )?tax(?:es)?) (?:did|was|were|have|has)|what did we collect in)\b/u.test(
      text
    )
  )
    return 'tax';
  if (
    /low stock|low inventory|running low|running out of stock|nearly out of stock|reorder|restock|stock alert/.test(
      text
    ) ||
    (/running out/.test(text) && /products?|items?|inventory|stock/.test(text))
  )
    return require('./ai-assist-stock-snapshot').unresolvedThreshold(question)
      ? 'unknown'
      : 'low_stock';
  if (
    /\b(?:why|investigate|explain)\b/.test(text) &&
    /\b(?:profit|margin)\b/.test(text) &&
    /decreas|declin|dropp|fall|down|lower|shrink/.test(text)
  )
    return 'comparison';
  if (marginMetric(text)) return marginMetric(text);
  // Per-product costs and earnings need a product report, never the outlet's net profit.
  if (
    /\b(?:merchandise|products?|items?|skus?)\b/.test(text) &&
    /\b(?:costs?|profit\w*|earn\w*)\b/.test(text)
  )
    return 'unknown';
  // Match complete words across scripts. An English stem inside a product
  // name or a verb in another language is not a financial request.
  if (/(?<![\p{L}\p{M}\p{N}_])(?:profits?|profitability)(?![\p{L}\p{M}\p{N}_])/u.test(text))
    return 'profit';
  // A shop-wide total cannot answer a question about a particular product.
  if (product && /\b(?:sales?|sold|revenue|takings)\b/.test(text)) return 'unknown';
  if (/sales?|revenue|takings|sold|what did we sell|best sell|top item/.test(text))
    return allTime.test(text) ? 'recorded_total' : 'sales';
  if (
    /\breceipts?\b/.test(text) &&
    /\b(?:who|which|rank|compare|count|how many|average|often|highest|lowest|discounts?|prices?|add\s+up|sum|total)\b/.test(
      text
    ) &&
    !/\b(?:print\w*|template|designer|layout|paper|logo|font|header|footer)\b/.test(text)
  )
    return 'unknown';
  if (/receipt|printer/.test(text)) return 'receipt_help';
  if (/offline|internet/.test(text)) return 'offline_help';
  if (/return|refund/.test(text)) return 'refund_help';
  return 'unknown';
}

function money(value, digits = 2) {
  return Number(value || 0).toFixed(digits);
}

function answerHelp(intent, user) {
  if (
    intent === 'receipt_help' &&
    !require('../utils/access-resolver').moduleAccessAllowed(user, 'branch', 'write')
  )
    return {
      answer: 'Ask your shop admin to change the receipt settings.',
      source: 'Posnic settings',
    };
  const answers = {
    receipt_help: {
      answer:
        'Open Core Settings → Print.\nChoose Printer Settings for paper and printing, or Receipt Design for the layout.',
      link: '#/settings/printers',
      source: 'Posnic settings',
    },
    offline_help: {
      answer:
        'The desktop POS can keep the local shop running without internet. Cloud sync and online services resume when the connection returns.',
      link: '#/settings',
      source: 'Posnic product guidance',
    },
    refund_help: {
      answer:
        'Open Sales History, select the sale, and choose Return. Posnic will request manager approval when the cashier does not have refund permission.',
      link: '#/sales',
      source: 'Sales workflow',
    },
  };
  return answers[intent];
}

// Explicit dispatch prevents an unhandled capability from inheriting sales
// metrics, links or permissions when it reaches the overview formatter.
const overviewIntents = new Set([
  'sales',
  'profit',
  'gross_margin',
  'net_margin',
  'tax',
  'low_stock',
  'payment_mix',
  'top_items',
]);
const supportsOverview = (intent) => overviewIntents.has(intent);

function answerOverview(intent, overview, period, currency) {
  if (!supportsOverview(intent)) throw new Error('Unsupported overview report.');
  period = String(period).replace(/_/g, ' ');
  const monetary = require('../utils/currency').policy(currency);
  const formatAmount = (value) => money(value, monetary.currencyDigits);
  const withCurrency = (value) =>
    [monetary.currencyCode || monetary.currencySymbol, formatAmount(value)]
      .filter(Boolean)
      .join(' ');
  const totals = overview?.totals || {};
  const profit = overview?.profit || {};
  const lowStockSummary = overview?.lowStock || {};
  const lowStock = Array.isArray(lowStockSummary.items) ? lowStockSummary.items : [];
  const topItems = Array.isArray(overview?.topItems) ? overview.topItems : [];

  if (intent === 'low_stock') {
    const preview = lowStock.map((item) => ({
      label: item.name || item.item_name || 'Item',
      value: item.qty ?? item.available_quantity ?? item.quantity ?? 0,
    }));
    const count = Number(lowStockSummary.count ?? lowStock.length);
    const below = lowStockSummary.belowReorderPoint;
    const exact = lowStockSummary.atReorderPoint;
    const comparison = exact ? 'exactly at' : 'below';
    const positive = lowStockSummary.positiveStock;
    const title = positive
      ? 'Low stock with units left'
      : exact
        ? 'At reorder point'
        : 'Below reorder point';
    const thresholds =
      lowStock.length > 0 && lowStock.every((item) => Number.isFinite(item.threshold));
    const summary = positive
      ? count === 0
        ? 'No low-stock items have stock left.'
        : count +
          (count === 1 ? ' low-stock item is' : ' low-stock items are') +
          ' still available.'
      : below || exact
        ? (count
            ? count +
              ' product' +
              (count === 1 ? ' is' : 's are') +
              ' ' +
              comparison +
              ' the reorder point right now.'
            : 'No products are ' + comparison + ' the reorder point right now.') +
          (count > preview.length ? ' Showing the lowest ' + preview.length + '.' : '')
        : count
          ? count + ' low-stock item' + (count === 1 ? '' : 's') + '.'
          : 'No low-stock items need attention.';
    // Keep the reply useful without opening the table. The report retains
    // every preview row, full names and the total for the whole outlet.
    const lines = preview.slice(0, summary.length > 38 ? 1 : 2).flatMap((row, index) => {
      const item = lowStock[index];
      const label = String(row.label).replace(/\s+/g, ' ').trim();
      const qty = item.qty ?? item.available_quantity ?? item.quantity;
      if (
        !label ||
        !['string', 'number'].includes(typeof qty) ||
        String(qty).trim() === '' ||
        !Number.isFinite(Number(qty))
      )
        return [];
      const short = Array.from(label);
      const name = short.length > 25 ? short.slice(0, 24).join('') + '…' : label;
      return [
        name +
          ' · ' +
          Number(qty) +
          ' on hand' +
          (Number.isFinite(item.threshold) ? ' · alert ' + item.threshold : ''),
      ];
    });
    return {
      answer: [
        !below && !exact && lines.length && count > lines.length
          ? summary.slice(0, -1) + ' · Lowest ' + lines.length
          : summary,
        ...lines,
      ].join('\n'),
      metrics: preview,
      link: positive
        ? '#/lowstockitems/filter/positive'
        : exact
          ? '#/lowstockitems/filter/at'
          : below
            ? '#/lowstockitems/filter/below'
            : '#/lowstockitems',
      presentation: {
        version: 1,
        title: positive || below || exact ? title : 'Items requiring attention',
        columns: thresholds ? ['Product', 'On hand', 'Reorder point'] : ['Product', 'On hand'],
        rows: preview.map((row, i) =>
          thresholds ? [row.label, row.value, lowStock[i].threshold] : [row.label, row.value]
        ),
        stats: [[positive || below || exact ? title : 'Low-stock products', count]],
      },
      source: 'Live inventory',
    };
  }

  if (['profit', 'gross_margin', 'net_margin'].includes(intent)) {
    if (!overview?.financials) {
      return {
        answer: 'Your role does not have permission to view profit and cost figures.',
        metrics: [],
        source: 'Dashboard permissions',
      };
    }
    if (intent !== 'profit') {
      const label = intent === 'gross_margin' ? 'Gross profit margin' : 'Net profit margin';
      const value = marginValue(profit, intent);
      return {
        answer:
          value === null
            ? label + ' requires positive revenue and reliable recorded costs for this period.'
            : label + ' for ' + period.replace(/_/g, ' ') + ' was ' + value + '%.',
        metrics: value === null ? [] : [{ label, value: value + '%' }],
        link: '#/dashboard',
        source: 'Dashboard profit summary',
      };
    }
    const value = profit.net_profit ?? profit.profit ?? profit.amount;
    if (Number(profit.cost_missing_sales) > 0 || value == null || !Number.isFinite(Number(value))) {
      return {
        answer:
          Number(profit.cost_missing_sales) > 0
            ? 'Net profit for ' +
              period +
              ' is unavailable because purchase cost is missing on ' +
              profit.cost_missing_sales +
              (Number(profit.cost_missing_sales) === 1 ? ' sale.' : ' sales.')
            : 'Net profit is unavailable for ' + period + '.',
        metrics: [],
        link: '#/dashboard',
        source: 'Dashboard profit summary',
      };
    }
    const complete = [profit.revenue, profit.cogs, profit.expenses].every(
      (amount) => typeof amount === 'number' && Number.isFinite(amount)
    );
    const rows = complete
      ? [
          ['Sales revenue', formatAmount(profit.revenue)],
          ['Cost of goods sold', formatAmount(profit.cogs)],
        ]
      : [];
    if (complete && profit.damage_loss)
      rows.push(['Damaged returns', formatAmount(profit.damage_loss)]);
    if (complete && profit.pl_includes_cashbook !== false)
      rows.push(['Cash book expenses', formatAmount(profit.expenses)]);
    return {
      answer: `Net profit for ${period} is ${withCurrency(value)}.`,
      metrics: [{ label: 'Net profit', value: formatAmount(value) }],
      ...(complete && {
        presentation: {
          version: 1,
          title: 'Profit for ' + period,
          columns: ['Measure', 'Amount'],
          stats: [['Net profit', formatAmount(value)]],
          rows,
          ...(profit.pl_includes_cashbook === false && {
            note: 'Cash book expenses are excluded by the outlet setting.',
          }),
        },
      }),
      link: '#/dashboard',
      source: 'Dashboard profit summary',
    };
  }

  if (intent === 'tax') {
    if (overview?.financials === false)
      return {
        answer: 'Your role does not have permission to view tax totals.',
        metrics: [],
        source: 'Permission policy',
      };
    const value = overview?.kpis?.total_tax;
    if (!Number.isFinite(value)) throw new Error('The tax summary is incomplete.');
    const amount = withCurrency(value);
    const rolling = /^the past (\d+) calendar days including today$/.exec(period);
    return {
      answer: rolling
        ? 'Tax · ' + rolling[1] + ' days through today · ' + amount
        : `Tax collected for ${period} is ${amount}.`,
      metrics: [{ label: 'Tax collected', value: amount }],
      link: '#/taxreport',
      source: 'Dashboard tax summary',
    };
  }

  if (intent === 'payment_mix') {
    const rows = (overview?.paymentMix || []).map((item) => ({
      label: item.mode || 'Other',
      value: `${money(item.pct)}%`,
    }));
    return {
      answer: rows.length
        ? `Payment mix for ${period} is shown below.`
        : `No payment data was recorded for ${period}.`,
      metrics: rows,
      link: '#/paymentReport',
      presentation: {
        version: 1,
        title: 'Payment breakdown',
        columns: ['Payment method', 'Share (%)'],
        rows: (overview?.paymentMix || []).map((item) => [item.mode || 'Other', item.pct]),
        chartColumn: 1,
        composition: true,
      },
      source: 'Payment report',
    };
  }

  if (intent === 'top_items') {
    const rows = topItems.slice(0, 5).map((item) => ({
      label:
        item.item_sku &&
        topItems.some((other) => other !== item && other.item_name === item.item_name)
          ? item.item_name + ' (' + item.item_sku + ')'
          : item.item_name || item.name || 'Item',
      value: item.total_qty ?? item.quantity ?? 0,
    }));
    return {
      answer: rows.length
        ? `Best-selling items by quantity for ${period}:\n` +
          rows.map(({ label, value }) => `${label}: ${value} sold`).join('\n')
        : `No item sales were recorded for ${period}.`,
      metrics: rows,
      link: '#/itemReport',
      presentation: {
        version: 1,
        title: 'Best-selling products',
        columns: ['Product', 'Units sold'],
        itemIds: topItems.slice(0, 5).map((item) => item.item_id || null),
        rows: rows.map((row) => [row.label, row.value]),
        chartColumn: 1,
      },
      source: 'Best-selling products report',
    };
  }

  // Chart series and day labels are not scalar totals or receipt counts.
  const amount = totals.sales_amount;
  const count = totals.sales_count;
  if (intent !== 'sales' || !Number.isFinite(amount) || !Number.isSafeInteger(count) || count < 0)
    throw new Error('The sales summary is incomplete.');
  const amountLabel = withCurrency(amount);
  const metrics = [
    { label: 'Sales', value: amountLabel },
    { label: 'Transactions', value: count },
  ];
  if (topItems[0])
    metrics.push({ label: 'Top item', value: topItems[0].name || topItems[0].item_name || '—' });
  return {
    answer: `Sales for ${period} are ${amountLabel} across ${count} transaction${Number(count) === 1 ? '' : 's'}.`,
    metrics,
    link: '#/dashboard',
    source: 'Live sales dashboard',
  };
}

async function reportCurrency(model) {
  const branches = await model.getCollection('branches');
  const branch = await branches.findOne(
    { _id: model.branchId, license: model.licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currencyDigits: 1,
        currency_digits: 1,
      },
    }
  );
  return require('../utils/currency').policy(branch || {});
}

async function collectedTax(model, dates, period) {
  const { postedSales, reportSaleTax } = require('../helpers/reportable-sales');
  const outlet = await reportCurrency(model);
  const fallback = outlet.currencyCode || outlet.currencySymbol;
  const sales = await model.getCollection('sales');
  const rows = await sales
    .aggregate([
      {
        $match: model.getContextMatch({
          ...postedSales(),
          date: { $gte: dates.starting_date, $lte: dates.ending_date },
        }),
      },
      {
        $group: {
          _id: {
            $cond: [
              { $eq: [{ $ifNull: ['$currencyCode', ''] }, ''] },
              { $literal: fallback },
              '$currencyCode',
            ],
          },
          total: { $sum: reportSaleTax() },
          digits: { $max: '$currencyDigits' },
        },
      },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  if (!rows.length) rows.push({ _id: fallback, total: 0 });
  const reports = rows.map(({ _id: code, total, digits }) => {
    if (code !== fallback && (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code)))
      throw new Error('Invalid tax currency.');
    if (digits != null && (!Number.isInteger(digits) || digits < 0 || digits > 4))
      throw new Error('Invalid tax precision.');
    const currency = code === fallback ? outlet : { currencyCode: code };
    return answerOverview('tax', { kpis: { total_tax: total } }, period, {
      ...currency,
      currencyDigits: digits ?? currency.currencyDigits,
    });
  });
  return {
    ...reports[0],
    answer: reports.map((report) => report.answer).join('\n'),
    metrics: reports.flatMap((report) => report.metrics),
    source: 'Posted sales receipts',
  };
}

function comparisonCurrencyError() {
  return Object.assign(
    new Error(
      'Check receipt totals, currency codes and decimal precision for both periods before comparing sales.'
    ),
    { statusCode: 409 }
  );
}

async function compareReceiptSales(model, currentRange, previousRange, explainChange) {
  const { postedSales } = require('../helpers/reportable-sales');
  const {
    recordedCode,
    salesCurrencyGroup,
    receiptValueStages,
    invalidReceiptValue,
    checkedAmount,
    receiptError,
  } = require('./ai-assist-recorded-sales');
  const { policy } = require('../utils/currency');
  const outlet = await reportCurrency(model);
  const defaultCode = outlet.currencyCode || outlet.currencySymbol;
  const sales = await model.getCollection('sales');
  const rows = await sales
    .aggregate(
      [
        {
          $match: model.getContextMatch({
            ...postedSales(),
            $or: [{ date: currentRange }, { date: previousRange }],
          }),
        },
        ...receiptValueStages(),
        {
          $group: {
            _id: {
              code: salesCurrencyGroup(recordedCode(defaultCode)),
              period: { $cond: [{ $gte: ['$date', currentRange.$gte] }, 'current', 'previous'] },
            },
            amount: { $sum: '$receiptAmount' },
            bills: { $sum: 1 },
            invalid: { $max: invalidReceiptValue() },
            precisions: { $addToSet: { $ifNull: ['$currencyDigits', '$currency_digits'] } },
          },
        },
        { $sort: { '_id.code': 1 } },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  const byCurrency = new Map();
  for (const row of rows) {
    const code = row._id.code;
    const precisions = row.precisions.filter((d) => d != null);
    if (row.invalid) throw receiptError();
    const group = byCurrency.get(code) || {};
    if (
      typeof code !== 'string' ||
      !code.trim() ||
      precisions.length > 1 ||
      precisions.some((d) => !Number.isInteger(d) || d < 0 || d > 4)
    )
      throw comparisonCurrencyError();
    const fallback = code === defaultCode ? outlet.currencyDigits : policy(code).currencyDigits;
    const digits = precisions[0] ?? fallback;
    if (group.digits != null && group.digits !== digits) throw comparisonCurrencyError();
    group[row._id.period] = {
      totals: { sales_amount: checkedAmount(row.amount, digits), sales_count: row.bills },
    };
    group.digits = digits;
    byCurrency.set(code, group);
  }
  if (!byCurrency.size) byCurrency.set(defaultCode, { digits: outlet.currencyDigits });
  const empty = { totals: { sales_amount: 0, sales_count: 0 } };
  const reports = Array.from(byCurrency, ([code, group]) => {
    const report = answerComparison(
      group.current || empty,
      group.previous || empty,
      'sales',
      explainChange,
      group.digits
    );
    for (const view of report.presentations || [report.presentation]) {
      view.currencyDigits = group.digits;
      if (code) {
        view.title += ' · ' + code;
        view.columns = view.columns.map((label) => label.replace('outlet currency', code));
      }
    }
    if (code) report.answer = code + ' · ' + report.answer;
    if (byCurrency.size > 1)
      report.metrics.forEach((metric) => {
        metric.label += ' · ' + (code || 'Outlet currency');
      });
    return report;
  });
  if (reports.length === 1) return reports[0];
  return {
    answer: reports.map((r) => r.answer).join('\n'),
    metrics: reports.flatMap((r) => r.metrics),
    presentations: reports.flatMap((r) => r.presentations || [r.presentation]),
    source: 'Sales period comparison',
  };
}

function answerComparison(
  current,
  previous,
  metric = 'sales',
  explainChange = false,
  currencyDigits = 2
) {
  const amountText = (value) => Number(value).toFixed(currencyDigits);
  if (metric === 'net_margin' || metric === 'gross_margin') {
    const gross = metric === 'gross_margin';
    const title = gross ? 'Gross profit margin' : 'Net profit margin';
    const margins = [previous, current].map((data) => marginValue(data?.profit, metric));
    if (margins.includes(null))
      return {
        answer: title + ' requires positive revenue and reliable recorded costs in both periods.',
        metrics: [],
        source: 'Dashboard profit summary',
      };
    const [before, after] = margins;
    const delta = Number((after - before).toFixed(2));
    const movement =
      delta === 0
        ? 'stayed at ' + after + '%'
        : (delta > 0 ? 'rose' : 'fell') + ' from ' + before + '% to ' + after + '%';
    return {
      answer: title + ' ' + movement + '.',
      metrics: [{ label: 'Change (percentage points)', value: delta }],
      presentation: {
        version: 1,
        title,
        columns: ['Period', title + ' (%)'],
        chartColumn: 1,
        rows: [
          ['Previous period', before],
          ['Current period', after],
        ],
        stats: [['Change (percentage points)', delta]],
      },
      source: title + ' comparison',
    };
  }
  if (
    metric === 'profit' &&
    [current, previous].some(
      (data) =>
        !data?.profit ||
        data.profit.cost_reliable === false ||
        !Number.isFinite(
          Number(data.profit.net_profit ?? data.profit.profit ?? data.profit.amount ?? NaN)
        )
    )
  )
    return {
      answer:
        'A reliable profit comparison requires recorded sale costs for both periods. Review cost coverage in the profit report.',
      metrics: [],
      source: 'Dashboard profit summary',
    };
  const amount = (data) =>
    Number(
      metric === 'profit'
        ? (data?.profit?.net_profit ?? data?.profit?.profit ?? data?.profit?.amount ?? 0)
        : (data?.totals?.sales_amount ?? 0)
    );
  const currentAmount = Number(amountText(amount(current)));
  const previousAmount = Number(amountText(amount(previous)));
  const change =
    previousAmount !== 0
      ? ((currentAmount - previousAmount) / Math.abs(previousAmount)) * 100
      : null;
  const title = metric === 'profit' ? 'Net profit' : 'Sales';
  // A percentage across a sign change obscures the move into or out of a loss.
  const crossedZero =
    metric === 'profit' &&
    ((previousAmount < 0 && currentAmount > 0) || (previousAmount > 0 && currentAmount < 0));
  const delta =
    (currentAmount > previousAmount ? '+' : '') + amountText(currentAmount - previousAmount);
  const comparison = {
    version: 1,
    title: title + ' comparison',
    columns: ['Period', title + ' (outlet currency)'],
    rows: [
      ['Previous period', previousAmount],
      ['Current period', currentAmount],
    ],
    chartColumn: 1,
    currencyColumn: 1,
    currencyDigits,
    stats: [
      crossedZero
        ? ['Profit change', delta]
        : ['Change', change === null ? 'Unavailable' : change.toFixed(1) + '%'],
    ],
  };
  let breakdown;
  let answer;
  if (currentAmount === previousAmount) {
    answer = `${title} stayed at ${amountText(currentAmount)} across both periods.`;
  } else if (change === null) {
    answer = `${title} changed from ${amountText(previousAmount)} to ${amountText(currentAmount)}. Percentage change is unavailable because the previous total was zero.`;
  } else {
    answer = `${title} ${change > 0 ? 'increased' : 'decreased'} ${Math.abs(change).toFixed(1)}% from ${amountText(previousAmount)} to ${amountText(currentAmount)}.`;
    if (metric === 'sales') answer += ' Change: ' + delta + '.';
  }
  if (metric === 'profit') {
    if (previousAmount < 0 && currentAmount > 0)
      answer = `The outlet moved from a loss of ${amountText(-previousAmount)} to a profit of ${amountText(currentAmount)}.`;
    if (previousAmount > 0 && currentAmount < 0)
      answer = `The outlet moved from a profit of ${amountText(previousAmount)} to a loss of ${amountText(-currentAmount)}.`;
    const components = [
      ['Revenue', 'revenue'],
      ['Cost of goods sold', 'cogs'],
    ];
    if (previous.profit.pl_includes_cashbook && current.profit.pl_includes_cashbook)
      components.push(['Operating expenses', 'expenses']);
    for (const [label, key] of components) {
      const from = previous.profit[key],
        to = current.profit[key];
      if (Number.isFinite(from) && Number.isFinite(to) && amountText(from) !== amountText(to))
        answer += ` ${label} ${to > from ? 'rose' : 'fell'} by ${amountText(Math.abs(to - from))}.`;
    }
    if (current.profit.pl_includes_cashbook === false)
      answer += ' This outlet excludes cash book expenses from net profit.';
  }
  if (metric === 'sales') {
    const before = previous?.totals?.sales_count;
    const after = current?.totals?.sales_count;
    if ([before, after].every((count) => Number.isSafeInteger(count) && count >= 0)) {
      comparison.stats.push(['Bills (previous / current)', before + ' / ' + after]);
      answer +=
        before === after
          ? ` Both periods had ${after} ${after === 1 ? 'bill' : 'bills'}.`
          : ` Bill count ${after > before ? 'rose' : 'fell'} from ${before} to ${after}.`;
      if (before && after) {
        const oldAverage = amountText(salesRatio(previousAmount, before, currencyDigits));
        const newAverage = amountText(salesRatio(currentAmount, after, currencyDigits));
        comparison.stats.push([
          'Average bill (previous / current)',
          oldAverage + ' / ' + newAverage,
        ]);
        answer +=
          oldAverage === newAverage
            ? ` Average bill stayed at ${newAverage}.`
            : ` Average bill changed from ${oldAverage} to ${newAverage}.`;
        if (explainChange) {
          const totalChange = Number(amountText(currentAmount - previousAmount));
          const volume = salesRatio(previousAmount, before, currencyDigits, after - before);
          breakdown = {
            version: 1,
            title: 'What changed sales',
            columns: ['Component', 'Amount (outlet currency)'],
            rows: [
              ['Bill count effect', volume],
              ['Average bill effect', Number(amountText(totalChange - volume))],
              ['Total sales change', totalChange],
            ],
            note: 'The bill count effect values the change in bills at the previous average. The remainder reflects the change in spending per bill.',
          };
        }
      } else if (explainChange) {
        if (!before && !after) {
          answer = 'There were no bills in either period, so there is no sales trend to explain.';
        } else if (!before) {
          answer += ' There were no bills in the previous period.';
        } else {
          answer += ' There were no bills in the current period.';
          if (previousAmount > 0 && currentAmount === 0)
            answer += ` The full decrease of ${amountText(previousAmount)} reflects fewer bills. There is no current average bill to compare.`;
        }
      }
    }
  }
  return {
    answer,
    metrics: [
      { label: `Current ${metric}`, value: amountText(currentAmount) },
      { label: `Previous ${metric}`, value: amountText(previousAmount) },
      crossedZero
        ? { label: 'Profit change', value: delta }
        : { label: 'Change', value: change === null ? 'N/A' : `${change.toFixed(1)}%` },
    ],
    ...(metric === 'profit'
      ? {
          presentations: [
            comparison,
            {
              version: 1,
              title: 'Recorded profit components',
              columns: ['Component', 'Previous period', 'Current period', 'Change'],
              rows: [
                ['Revenue', 'revenue'],
                ['Cost of goods sold', 'cogs'],
                ['Returns', 'returns'],
                ['Operating expenses', 'expenses'],
              ]
                .filter(
                  ([, key]) =>
                    Number.isFinite(previous?.profit?.[key]) &&
                    Number.isFinite(current?.profit?.[key])
                )
                .map(([label, key]) => [
                  label,
                  previous.profit[key],
                  current.profit[key],
                  Number((current.profit[key] - previous.profit[key]).toFixed(currencyDigits)),
                ]),
            },
          ],
        }
      : breakdown
        ? { presentations: [comparison, breakdown] }
        : { presentation: comparison }),
    source: `${title} period comparison`,
  };
}

module.exports = {
  receiptCountRequest,
  allTime,
  rankedBillCount,
  recentRequest,
  receiptListChoice,
  PERIODS,
  periodFrom,
  comparisonDays,
  productComparison,
  salesComparisonGuide,
  localPeriod,
  activityPeriod,
  normalizeCalendarPhrases,
  dateRange,
  intentFrom,
  lowStockDirections,
  isTenderCollection,
  answerHelp,
  answerOverview,
  supportsOverview,
  collectedTax,
  answerComparison,
  compareReceiptSales,
  investigatesSalesChange,
  expenseBasis,
  marginMetric,
  marginValue,
};
