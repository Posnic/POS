'use strict';

const assistant = require('./ask-posnic.service');
// Only read-only reports can inherit context. Never repeat a write/action.
const { employeeReportIntents } = require('./ai-assist-report-capabilities');
const { financial: productMeasures } = require('./ai-assist-product-ranking');
const REPORTS = new Set([
  'business_performance',
  'inventory_health',
  'sales',
  'recorded_total',
  'customer_revenue',
  'customer_breakdown',
  'employee_sales',
  ...employeeReportIntents,
  ...require('./ai-assist-spending').intents,
  'sales_averages',
  'daily_sales_average',
  'receipt_average',
  ...require('./ai-assist-earnings').intents,
  'tax',
  'tax_payable',
  'cash_flow',
  ...require('./ai-assist-registers').intents,
  'payment_mix',
  'top_items',
  'slow_items',
  'no_sale_items',
  'category_performance',
  ...productMeasures,
  'profit_opportunities',
  'customer_average',
  'customer_segments',
  'promotion_performance',
  'outlet_comparison',
  'outlet_sales_ranking',
  'outlet_bill_ranking',
  'comparison',
  'busy_hours',
  'weekday_sales',
  'hourly_sales',
  'daily_sales',
  'daily_discounts',
  'daily_refunds',
  'receivables',
  'low_stock',
]);
const periodOnly =
  /^(?:(?:and|what about|how about|show me|show|for|in)\s+)*(?:today|yesterday|(?:(?:this|last|previous)\s+)?(?:week|month|year))[?.!]*$/i;
const rollingPeriodOnly =
  /^(?:(?:and|what about|how about|show me|for|in|the)\s+)*(?:last|past|previous)\s+(?:[+-]?\d+(?:\.\d+)?|[a-z]+(?:[ -][a-z]+){0,3})\s+(?:days?|weeks?)[?.!]*$/i;
const allTimeOnly =
  /^(?:not today[., ]+)?(?:and |what about |for )?(?:all[ -]time|lifetime|since opening|since the beginning|from the beginning)[?.!]*$/i;
const feedbackOnly =
  /^(?:(?:please|can you)\s+)?(?:explain(?: that)?(?: better| more| again)?|(?:tell me|give me) more(?: details)?|be more specific|that(?:'s| is) (?:wrong|not helpful)|(?:you(?:'re| are) )?(?:repeating|same answer)|try again)[?.!]*$/i;

const comparisonWindow =
  /^(?:(?:what|how) about |and )?(?:the )?(?:last |past )?[a-z\d-]+(?: [a-z]+)?(?: complete| full)? days?[?.!]*$/i;
const explainMovement =
  /^(?:why(?: did (?:that|it|they|sales) (?:change|fall|drop|rise|increase|decrease))?|what (?:caused|drove) (?:that|the (?:change|drop|increase|decline))|explain (?:that|the (?:change|drop|increase|decline)))[?.!]*$/i;

const countOnly =
  /^(?:(?:and|just|only|show me|what about|how about)\s+)*(?:how many(?: of those| bills| sales| receipts| transactions)?|(?:the )?(?:bill |transaction |receipt )?count)(?: instead)?[?.!]*$/i;
const amountOnly =
  /^(?:(?:and|just|only|show me|what about|how about)\s+)*(?:how much|(?:the )?(?:total amount|sales amount|revenue))(?: instead)?[?.!]*$/i;
const tenderOnly =
  /^(?:(?:and|what about|how about|show me|just|only)\s+)*(?:cash|(?:credit[ -]|debit[ -])?card|upi|all payment methods)(?: only| instead)?[?.!]*$/i;
const teamMember =
  /^(?:just|only|what about|how about|same report for|show me)\s+(.{1,100}?)[?!.]*$/iu;
const otherCashier =
  /^(?:and|what about|how about|same (?:report )?for)\s+(?:cashier|employee|staff member)\s+([\p{L}\p{N}][\p{L}\p{M}\p{N} ._@'’-]{0,99}?)[?!]*$/iu;
const tenderReports = new Set([
  'employee_sales',
  'customer_revenue',
  'receipt_average',
  'sales_averages',
  'daily_sales_average',
  'recorded_total',
]);

const downloadOnly =
  /^(?:please\s+)?(?:download|export|save)(?:\s+(?:it|this|that|the|a|full|report|as|csv|file))+[.!?]*$/i;
const earningsMeasure =
  /^(?:i (?:mean|meant)\s+)?(?:the\s+)?(sales|revenue|turnover|total sales|profit|net profit)[.!?]*$/i;

const incomeSubject =
  /^(how much (?:did|have) (?:i|we|the (?:shop|business)) (?:earn(?:ed)?|ma[dk]e)|(?:what (?:are|were) |show (?:me )?)?(?:my|our|shop|business) earnings)\b/i;
function earningsQuestion(question) {
  const text = question.trim();
  const subject = incomeSubject.exec(text);
  return (
    !!subject &&
    /^(?:\s+(?:so far|today|yesterday|(?:(?:this|last|previous) (?:week|month|year))))*[?.!]*$/i.test(
      text.slice(subject[0].length)
    )
  );
}

// Consume the entire time expression. A product, customer or tender
// qualifier must never silently turn into an outlet-wide earnings report.
function datedEarnings(question, previous, branch) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  const subject = incomeSubject.exec(text);
  const pending =
    !subject &&
    previous?.intent === 'clarification' &&
    branch &&
    previous.pending_earnings_day === branch;
  const paired =
    !subject &&
    previous?.paired_sales &&
    previous.scope?.branch_id === branch &&
    branch &&
    ['gross_profit', 'profit'].includes(previous.intent);
  if (!subject && !pending && !paired) return;
  const intent = paired
    ? previous.intent
    : pending && previous.pending_earnings_basis === 'gross_profit'
      ? 'gross_profit'
      : 'profit';
  const when = text
    .slice(subject?.[0].length || 0)
    .trim()
    .replace(/^(?:and|what about|how about) /i, '')
    .replace(/^(?:(?:in|over|for|during|on) )?(?:the )?/i, '')
    .replace(/^past (day|week)$/i, 'past one $1');
  if (!when) return;
  const day = require('./ai-assist-weekday').request('profit on ' + when);
  if (day?.intent === 'profit' && Number.isInteger(day.weekday))
    return { ...day, intent, includeSales: 'en' };
  if (day?.clarification && day.suggestions?.length === 1 && /^[a-z]+$/i.test(when)) {
    return {
      clarification: day.clarification,
      earningsDay: intent,
      suggestions: [
        (intent === 'gross_profit' ? 'Show gross profit' : subject?.[0] || 'How much did I earn') +
          ' last ' +
          when,
      ],
    };
  }
  const calendar = require('./ai-assist-largest-bill');
  const rolling = calendar.rollingWindows(when);
  if (
    (rolling.length === 1 && rolling[0][0] === when) ||
    calendar.calendarOnly.test(when.replace(/^from /i, ''))
  )
    return { intent, includeSales: 'en', earningsWindow: when };
}

const visitWindow =
  /^(?:(?:and|what about|how about|show me|for|in|the|last|past|previous)\s+)*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a)\s+(?:days?|weeks?|months?|years?)[?.!]*$/i;
const planningWindow =
  /^(?:(?:and|what about|how about|show me|for|in|the)\s+)*(?:(?:next|last|past|previous)\s+(?:\d+|one|two|three|four)\s+(?:days?|weeks?)|next week)[?.!]*$/i;
const regroup =
  /^(?:(?:and|now|how about|what about|group it|break it down|show it) )?(by|per|for each) (?:product )?(customers?|clients?|buyers?|shoppers?|employees?|cashiers?|staff(?: members?)?|categories|category|branch(?:es)?|outlets?|locations?)(?: instead)?[?.!]*$/i;
const cashierRanking =
  /^(?:and |so )?(?:who(?: is|['’]s| was) (?:my |our |the )?(?:top|best) seller|(?:who|(?:which|what) (?:cashier|employee|staff(?: member)?|salesperson|sales rep|salesman|saleswoman)) (?:(?:sold|billed) (?:the )?most|(?:did|made|had|has|generated|brought in|got us) (?:the )?(?:highest|most) (?:sales|revenue)))[?!.]*$/i;
const groupingChoices =
  /^(?:show |give me |list )?(?:sales|revenue) by ((?:customer|employee|category|branch)(?:(?:,\s*(?:or )?| or )(?:customer|employee|category|branch))+)(?: (today|yesterday|(?:last|this) (?:week|month|year)))?[?.!]*$/i;
function groupingMenu(question) {
  const choices = groupingChoices.exec(question);
  if (choices)
    return {
      salesGrouping: true,
      clarification: 'How would you like to group sales?',
      suggestions: [
        ...new Set(choices[1].toLowerCase().match(/customer|employee|category|branch/g)),
      ].map((key) => 'Show sales by ' + key + (choices[2] ? ' ' + choices[2] : '')),
    };
}

function groupingReply(question, menu = true) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  const parts = /^(.*?)(?: (?:for )?(today|yesterday|(?:last|this) (?:week|month|year)))?$/.exec(
    text.replace(/,? please$/, '').replace(/ instead$/, '')
  );
  const prefix = /^(?:and |now )?(today|yesterday|(?:last|this) (?:week|month|year)) (.+)$/.exec(
    parts[1]
  );
  if (prefix && parts[2]) return;
  const choice = (prefix?.[2] || parts[1])
    .replace(/^(?:can you |could you |please )/, '')
    .replace(
      /^(?:and |now )?(?:show (?:me|it)|break (?:it|that) down|(?:group|split) (?:it|that)) /,
      ''
    )
    .replace(/^show by /, 'by ');
  const selected = menu
    ? choice.replace(/^(?:go with|choose|select|let['’]s (?:go with|use)|i['’]ll take) /, '')
    : choice;
  const subject = selected
    .replace(/^(?:do |show )?(?:the )?same(?: thing| report)? (?:for each|for|by|per) /, 'by ')
    .replace(/^(?:and |now )?([a-z]+)[ -]?wise$/, 'by $1');
  if (menu) {
    const pair =
      /^(?:by )?(customer|employee|branch|category) (?:and|&) (?:by )?(customer|employee|branch|category)$/.exec(
        selected
      );
    if (pair || /^(?:both|all(?: of them| four| three)?|all options)$/.test(selected))
      return { multiple: pair ? pair.slice(1) : [], when: prefix?.[1] || parts[2] };
    const ordinal =
      /^(?:the )?(?:(?:option|number|choice) )?(first|second|third|fourth|last|1st|2nd|3rd|4th|[1-4])(?: one| option| choice)?$/.exec(
        selected
      );
    const numbered = /^(?:option|number|choice) (one|two|three|four)$/.exec(selected);
    const when = prefix?.[1] || parts[2];
    if (ordinal?.[1] === 'last') return { last: true, when };
    if (ordinal || numbered) {
      const words = numbered
        ? ['one', 'two', 'three', 'four']
        : ['first', 'second', 'third', 'fourth'];
      const token = (ordinal || numbered)[1];
      return { position: Number(token[0]) || words.indexOf(token) + 1, when };
    }
  }
  const dimension = regroup.exec(subject) || (menu && regroup.exec('by ' + subject));
  if (dimension) return { dimension: dimension[2], when: prefix?.[1] || parts[2] };
}

function resolveGrouping(reply, previous, branch, manual = false) {
  if (
    !reply ||
    (manual
      ? previous?.intent !== 'help' ||
        previous.manual_sales_day?.branch !== branch ||
        !previous.manual_sales_day?.grouping
      : previous?.intent !== 'clarification' ||
        !previous.sales_grouping ||
        previous.grouping_branch !== branch) ||
    !Array.isArray(previous.suggestions)
  )
    return;
  const { salesGrouping } = require('./ai-assist-report-capabilities');
  if (reply.multiple) {
    const suggestions = [];
    for (const label of previous.suggestions) {
      const key = /^Show sales by (customer|employee|branch|category)\b/.exec(label)?.[1];
      if (!key || (reply.multiple.length && !reply.multiple.includes(key))) continue;
      suggestions.push(reply.when ? 'Show sales by ' + key + ' ' + reply.when : label);
    }
    if (suggestions.length < 2) return;
    return {
      salesGrouping: true,
      clarification: 'Each breakdown is a separate report. Which should I show first?',
      suggestions,
    };
  }
  const position = reply.last ? previous.suggestions.length : reply.position;
  const wanted = reply.dimension && salesGrouping('sales by ' + reply.dimension);
  for (const [index, label] of previous.suggestions.entries()) {
    const match =
      /^Show sales by (customer|employee|branch|category)(?: (today|yesterday|(?:last|this) (?:week|month|year)))?$/.exec(
        label
      );
    if (!match) continue;
    const intent = salesGrouping('sales by ' + match[1]);
    if (!intent || (position ? index + 1 !== position : intent !== wanted)) continue;
    const when = reply.when || match[2] || 'today';
    return {
      intent,
      period: require('./ask-posnic.service').periodFrom(when),
      label: 'Show sales by ' + match[1] + ' ' + when,
    };
  }
}

function relativeFollowup(question) {
  const phrase = question
    .trim()
    .replace(/^¿/, '')
    .replace(/[?.!।]+$/u, '')
    .trim()
    .replace(
      /^(?:what about|how about|(?:do |show )?(?:the )?same(?: thing| report)? for|and|aur|और|அப்போ|e|y|et|und)\s+/iu,
      ''
    );
  // Only unwrap short conversational replies when what remains is a
  // complete date. Never strip product names or filters from a new request.
  const date = phrase
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .replace(/^(?:just|only|sirf|bas|सिर्फ़?|बस|solo|só|seulement|nur) /iu, '')
    .replace(/,? (?:please|por favor|merci|bitte|s’il vous plaît|s'il vous plaît)$/iu, '')
    .replace(/ (?:only|ही|மட்டும்|instead)$/iu, '')
    .replace(/^(this (?:week|month|year)) (?:till now|until now|so far|to date)$/i, '$1')
    .replace(/^(aaj|beete kal|pichh?le mahine) (?:ka|ki|ke)$/iu, '$1')
    .replace(/^(आज|बीते कल) (?:का|की|के)$/u, '$1');
  if (/^(?:today|yesterday|(?:this|last|previous) (?:week|month|year))$/i.test(date))
    return date.toLowerCase();
  if (/^beete kal$/i.test(date)) return 'yesterday';
  const period = assistant.localPeriod(date, true);
  if (!period) return question;
  return ['week', 'month', 'year'].includes(period) ? 'this ' + period : period.replace('_', ' ');
}

const staffReply =
  /^(?:(?:only|just|cashier|employee|staff member)\s+)?([\p{L}\p{M}\p{N}._+’-]+@[\p{L}\p{M}\p{N}.-]+?)[?!]?$/iu;
const ambiguousCosts =
  /^(?:(?:what(?:'s| is| was)|show(?: me)?|how much) )?(?:our |my |the )?(?:profit|earnings)(?: did (?:we|i) (?:make|earn))?(?: (today|yesterday|(?:this|last) (?:week|month|year)))?(?: from sales)? before (?:(?:paying|covering|subtracting) )?(?:any |all )?costs(?: (today|yesterday|(?:this|last) (?:week|month|year)))?[?!.]*$/i;
// "Made before costs" leaves the treatment of cost of goods open. Only
// normalize a complete earnings request, without dropping filters or dates.
function costQuestion(question) {
  const text = question
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/^(?:hey|hi)[, ]+/i, '')
    .replace(
      /^(?:just (?:checking|quickly|wondering)|quick (?:question|q))[,: \u2014\u2013-]+/i,
      ''
    )
    .replace(
      /^how much (?:(?:did|have) )?(?:we|i) (?:actually )?(?:make|made|earn|earned|bring in|brought in|take in|taken in) /i,
      'how much profit '
    )
    .replace(/ before (?:takin[g’']?|taking) out /i, ' before subtracting ');
  // Takings do not specify whether product costs were deducted.
  return text.replace(
    /^(?:(?:what's|what is|what was|show me|show) )?(?:the |our )?gross (?:takings|receipts|sales|revenue)( (?:today|yesterday|(?:this|last) (?:week|month|year)))? before (?:(?:knocking off|subtracting|deducting|paying) )?(?:any |all )?(?:operating|running) (?:expenses|costs)[?.!]*$/i,
    'profit$1 before costs'
  );
}
// Only a short change of measure can carry over a product report window.
// A named item, filter or new request must go through normal routing.
function productMeasureReply(question) {
  const match =
    /^(?:(?:what about|how about|and|by|rank by|show me|show)\s+)?(?:by\s+)?(gross profit margins?|gross margins?|profit margins?|gross profit|revenue|sales revenue|losses)(?:\s+instead)?(?:\s+(?:for\s+)?(today|yesterday|(?:this|last|previous) (?:week|month|year)))?[?.!]*$/i.exec(
      question.trim()
    );
  if (!match) return;
  const intent = /margin/i.test(match[1])
    ? 'product_margin'
    : /revenue/i.test(match[1])
      ? 'product_revenue'
      : /losses/i.test(match[1])
        ? 'product_loss'
        : 'product_profit';
  return { intent, period: match[2] && assistant.periodFrom(match[2]) };
}

const paymentDay = /^(?:e )?(?:hoje|ontem)[?.!]*$|^(?:இன்று|இன்றைக்கு|நேற்று|நேத்து)[?.!]*$/iu;
// Accept only complete changes to a receipt total. Keep names and extra
// conditions on the normal report path.
function paymentChange(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:and|how about|what about|same for|same report for) /, '')
    .replace(/,? please$/, '');
  if (/^(?:include|including|with) split payments?$/.test(text)) return { split: true };
  const pair = /^(cash|card|upi) (?:and|&|\+) (cash|card|upi)(?: together| combined)?$/.exec(text);
  if (pair && pair[1] !== pair[2]) {
    const names = { cash: 'Cash', card: 'Card', upi: 'UPI' };
    return { modes: [names[pair[1]], names[pair[2]]] };
  }
  const dated = text.replace(/^(.+) (?:by|via|in|with) (cash|card|upi)(?: only)?$/, '$2 $1');
  const match = /^(?:(?:only|by|in|via|with) )?(cash|card|upi)(?: only)?(?: (?:for )?(.+))?$/.exec(
    dated
  );
  if (!match) return null;
  const period = match[2] ? salesGuidePeriod(match[2]) : null;
  if (match[2] && !period) return null;
  return { method: match[1], period };
}

function manualPayment(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:show(?: me)? |what (?:are|were) (?:the )?)/, '');
  const match =
    /^(?:(?:total )?(cash|card|upi)(?:-only)? sales|(gross|net) (cash|card|upi) payments) (today|yesterday)$/.exec(
      text
    );
  if (match) return { method: match[1] || match[3], basis: match[2] || 'receipts', day: match[4] };
  const bills = /^(?:how many (?:bills|receipts)|bill count) (today|yesterday)$/.exec(text);
  if (bills) return { basis: 'receipts', count: true, day: bills[1] };
}

function manualPaymentChange(change, saved) {
  if (change?.modes) return { modes: change.modes, basis: 'mix' };
  if (change?.method)
    return {
      method: change.method,
      basis: saved?.basis === 'mix' ? 'receipts' : saved?.basis || 'receipts',
      count: !!saved?.count,
    };
  if (change?.split && saved?.method && !saved.count)
    return { ...saved, basis: saved.basis === 'gross' ? 'gross' : 'net' };
  if (change?.amount && saved?.count) return { ...saved, count: false };
  if (change?.count && saved?.basis === 'receipts') return { ...saved, count: true };
}

function receiptChange(question, previous) {
  if (
    !['sales', 'recorded_total', 'tender_collections'].includes(previous?.intent) ||
    !previous.scope?.branch_id ||
    !previous.scope.to
  )
    return;
  const change = paymentChange(question);
  const { measure, tender, collection_basis: basis, branch_id: receiptBranch } = previous.scope;
  const collecting = previous.intent === 'tender_collections';
  if (collecting && !['net', 'gross'].includes(basis)) return;
  if (
    change?.modes &&
    !measure &&
    !collecting &&
    /^(?:today|yesterday|(?:last_)?(?:week|month|year))$/.test(previous.period)
  ) {
    return {
      intent: 'payment_mix',
      receiptBranch,
      period: previous.period,
      paymentSelection: { locale: 'en', modes: change.modes },
      paymentWindow: previous.scope,
    };
  }
  const period = change?.period || (collecting && salesGuidePeriod(question));
  const method = change?.method || tender;
  const addingSplits = change?.split && !measure;
  if (!method || !(change?.method || period || addingSplits)) return;
  if (
    !collecting &&
    !period &&
    previous.intent === 'recorded_total' &&
    tenderOnly.test(question.trim())
  )
    return;
  return {
    intent: collecting || change?.split ? 'tender_collections' : 'recorded_total',
    receiptBranch,
    period: period || previous.period,
    reuseReportWindow: !period,
    measure,
    // A receipt total already reflects returns. Adding split portions
    // must not silently turn it into pre-refund collections.
    paymentPhrase: (basis === 'net' || (!collecting && change?.split) ? 'net ' : '') + method,
  };
}

function needsContext(question) {
  if (paymentChange(question)) return true;
  if (paymentDay.test(question.trim())) return true;
  if (productMeasureReply(question)) return true;
  if (require('./ai-assist-stock-window').rangeReply(question)) return true;
  if (require('./ai-assist-stock-window').reply(question)) return true;
  if (ambiguousCosts.test(costQuestion(question))) return true;
  if (staffReply.test(question.trim())) return true;
  const visits = require('./ai-assist-customer-visits');
  if (visits.repeatFollow.test(question.trim()) || visits.repeatGroup(question)) return true;
  question = relativeFollowup(question);
  const promotions = require('./ai-assist-promotion-review');
  if (
    promotions.follow.test(question) ||
    promotions.switchCode(question) ||
    promotions.replyCode(question)
  )
    return true;
  if (
    groupingReply(question, false) ||
    groupingChoices.test(question) ||
    cashierRanking.test(question.trim()) ||
    require('./ai-assist-team-metrics').billLeader.test(question.trim())
  )
    return true;
  if (require('./ai-assist-outlet-exceptions').needsContext(question)) return true;
  if (require('./ai-assist-staff-sales').follow.test(question.trim())) return true;
  const purchasing = require('./ai-assist-purchase-budget');
  if (
    purchasing.revision(question) ||
    purchasing.quantityEdit(question) ||
    purchasing.stockList.test(question.trim()) ||
    purchasing.capReply(question) ||
    purchasing.spendingReply(question) ||
    purchasing.shortfallRequest(question) ||
    purchasing.followAmount(question) ||
    purchasing.supplierFollow.test(question.trim()) ||
    purchasing.lotFollow.test(question.trim())
  )
    return true;
  const trends = require('./ai-assist-monthly-sales');
  if (trends.needsContext(question) || trends.weekChange(question)) return true;
  return (
    comparisonWindow.test(question.trim()) ||
    explainMovement.test(question.trim()) ||
    earningsMeasure.test(question.trim()) ||
    otherCashier.test(question.trim()) ||
    teamMember.test(question.trim()) ||
    countOnly.test(question.trim()) ||
    amountOnly.test(question.trim()) ||
    tenderOnly.test(question.trim()) ||
    downloadOnly.test(question.trim()) ||
    visitWindow.test(question.trim()) ||
    planningWindow.test(question.trim()) ||
    !!require('./ask-posnic-reorder.service').coverRefinement(question) ||
    require('./ai-assist-largest-bill').calendarOnly.test(question.trim()) ||
    !!require('./ai-assist-tax-statement').relativeWindow(question) ||
    rollingPeriodOnly.test(question.trim()) ||
    allTimeOnly.test(question.trim()) ||
    periodOnly.test(question.trim()) ||
    feedbackOnly.test(question.trim())
  );
}

function explicitReportPeriod(question) {
  const calendar = require('./ai-assist-largest-bill');
  return (
    calendar.calendarOnly.test(question.trim()) ||
    (rollingPeriodOnly.test(question.trim()) && calendar.hasExplicitWindow(question))
  );
}

function salesGuidePeriod(question) {
  const normalized = relativeFollowup(question);
  return periodOnly.test(normalized.trim()) ? assistant.periodFrom(normalized) : null;
}

function payableGuide(question, period) {
  const unit = require('./ai-assist-tax-statement').requestedWindow(question);
  let label = 'the requested period';
  if (unit === 'day') label = 'the day before yesterday';
  else if (unit === 'quarter') label = 'last calendar quarter';
  else if (
    periodOnly.test(relativeFollowup(question)) ||
    /\b(?:today|yesterday|(?:this|previous|last) (?:week|month|year))\b/i.test(question)
  )
    label = ['week', 'month', 'year'].includes(period)
      ? 'this ' + period
      : period.replace('_', ' ');
  return (
    'Open Tax Payable and set the dates for ' +
    label +
    '.\nSelect Run to see the amount after eligible purchase credits.'
  );
}

function taxGuide(question) {
  const calendar = require('./ai-assist-largest-bill');
  let range = 'the date range';
  if (calendar.hasExplicitWindow(question)) {
    const windows = calendar.rollingWindows(question);
    if (windows.length === 1) {
      const days = calendar.reportQuantity(windows[0][1]) * (/^week/i.test(windows[0][2]) ? 7 : 1);
      if (Number.isSafeInteger(days) && days >= 1 && days <= 366)
        range = days === 1 ? 'today' : 'the last ' + days + ' days including today';
    }
  } else if (/\b(?:today|yesterday|(?:this|previous|last) (?:week|month|year))\b/i.test(question)) {
    const period = assistant.periodFrom(question);
    range = ['week', 'month', 'year'].includes(period)
      ? 'this ' + period
      : period.replace('_', ' ');
  }
  return 'Open Reports → Tax and select ' + range + '.\nCheck Sales Tax Collected for this outlet.';
}

function comparedItems(scope) {
  if (scope?.product_ids) return { product_ids: scope.product_ids };
  return scope?.product_id ? { product_id: scope.product_id } : {};
}

function resolve(question, previous, { community = false } = {}) {
  if (
    (previous?.intent === 'tax' ||
      (community && previous?.intent === 'help' && previous.report_guide === 'tax')) &&
    (periodOnly.test(question.trim()) || explicitReportPeriod(question))
  ) {
    return {
      intent: 'tax',
      ...(periodOnly.test(question.trim()) ? { period: assistant.periodFrom(question) } : {}),
      ...(['GST', 'VAT'].includes(previous.tax_type_requested)
        ? { taxTypeRequested: previous.tax_type_requested }
        : {}),
    };
  }
  if (
    previous?.intent === 'payment_mix' &&
    previous.payment_selection &&
    previous.scope?.branch_id &&
    (paymentDay.test(question.trim()) || periodOnly.test(question.trim()))
  ) {
    return {
      intent: 'payment_mix',
      period: assistant.periodFrom(question),
      receiptBranch: previous.scope.branch_id,
      paymentSelection: previous.payment_selection,
    };
  }
  if (
    productMeasures.includes(previous?.intent) &&
    previous.scope?.from &&
    previous.scope.to &&
    previous.period
  ) {
    const change = productMeasureReply(question);
    if (change)
      return change.period
        ? change
        : {
            intent: change.intent,
            period: previous.period,
            productWindow: previous.scope,
          };
  }
  const hours = previous?.sales_hours;
  if (
    hours &&
    (hours.intent === previous.intent || previous.intent === 'clarification') &&
    ['recorded_total', 'receipt_average', 'gross_profit'].includes(hours.intent) &&
    (periodOnly.test(question.trim()) ||
      rollingPeriodOnly.test(question.trim()) ||
      allTimeOnly.test(question.trim()))
  ) {
    const day = /\b(today|yesterday)[?.!]*$/i.exec(question.trim())?.[1].toLowerCase();
    if (!day)
      return {
        salesHours: hours,
        suggestions: ['Today', 'Yesterday'],
        clarification:
          'That report covers specific hours. Choose a single day to keep those hours, or ask for a full-period report.',
      };
    return { intent: hours.intent, period: day, receiptHours: { ...hours, period: day } };
  }
  const pending = previous?.pending_sales_hours;
  if (
    previous?.intent === 'clarification' &&
    pending &&
    ['recorded_total', 'receipt_average', 'gross_profit'].includes(pending.intent) &&
    ['today', 'yesterday'].includes(pending.period)
  ) {
    const bounds = require('./ai-assist-stock-window').rangeReply(question);
    if (bounds)
      return {
        intent: pending.intent,
        period: pending.period,
        receiptHours: { ...pending, ...bounds },
      };
  }
  if (
    previous?.intent === 'clarification' &&
    previous.pending_calendar === 'averageTransactionValue' &&
    previous.suggestions?.length === 1 &&
    ['today', 'yesterday'].includes(previous.suggestions[0])
  ) {
    const period = previous.suggestions[0];
    const clock = require('./ai-assist-stock-window').reply(question);
    if (clock)
      return { intent: 'receipt_average', period, receiptHours: { start: clock.start, period } };
  }
  if (
    previous?.intent === 'clarification' &&
    previous.pending_calendar === 'unsold' &&
    (previous.pending_stock_start === 'today' ||
      (previous.pending_stock_start === undefined &&
        previous.suggestions?.length === 1 &&
        previous.suggestions[0] === 'today'))
  ) {
    const stockHours = require('./ai-assist-stock-window').reply(question);
    if (stockHours) return { intent: 'no_sale_items', period: 'today', stockHours };
  }
  if (previous?.intent === 'employee_sales' && previous.employee_options && previous.scope?.to) {
    const name = staffReply.exec(question.trim())?.[1];
    if (name) {
      const selected = previous.employee_options.find(
        (o) => o.name.toLowerCase() === name.toLowerCase()
      );
      if (!selected)
        return { clarification: 'Run a new sales report with the full cashier username.' };
      return {
        intent: 'employee_sales',
        period: previous.period,
        reuseReportWindow: true,
        employee: {
          ...selected,
          selection: previous.scope.branch_id,
          filters: previous.scope.tender || '',
        },
      };
    }
  }
  if (
    community &&
    previous?.intent === 'help' &&
    previous.report_guide === 'tax_payable' &&
    (periodOnly.test(relativeFollowup(question)) ||
      require('./ai-assist-tax-statement').relativeWindow(question))
  )
    return { intent: 'tax_payable', period: assistant.periodFrom(relativeFollowup(question)) };
  if (
    previous?.intent === 'tax_payable' &&
    require('./ai-assist-tax-statement').relativeWindow(question)
  )
    return { intent: 'tax_payable' };
  question = relativeFollowup(question);
  const payment = receiptChange(question, previous);
  if (payment) return payment;
  // Carry the selected measure, never the previous result. Changing the
  // payment filter retains the exact previous window and vice versa.
  if (
    ['recorded_total', 'sales'].includes(previous?.intent) &&
    previous.scope?.branch_id &&
    previous.scope.to &&
    (['receipt_count', 'paid_count', 'paid_amount'].includes(previous.scope.measure) ||
      previous.sales_export)
  ) {
    const isCount = ['receipt_count', 'paid_count'].includes(previous.scope.measure);
    const paidOnly = ['paid_count', 'paid_amount'].includes(previous.scope.measure);
    if (countOnly.test(question.trim()) || (isCount && amountOnly.test(question.trim()))) {
      return {
        intent: 'recorded_total',
        measure: countOnly.test(question.trim())
          ? paidOnly
            ? 'paid_count'
            : 'receipt_count'
          : paidOnly
            ? 'paid_amount'
            : 'amount',
        reuseReportWindow: true,
        keepTender: true,
        period: previous.period,
        receiptBranch: previous.scope.branch_id,
      };
    }
  }
  if (
    previous?.intent === 'recorded_total' &&
    ['receipt_count', 'paid_count', 'paid_amount'].includes(previous.scope?.measure) &&
    previous.scope.branch_id &&
    previous.scope.to
  ) {
    const count = {
      intent: 'recorded_total',
      measure: previous.scope.measure,
      receiptBranch: previous.scope.branch_id,
    };
    const phrase = question.trim();
    if (tenderOnly.test(phrase))
      return { ...count, reuseReportWindow: true, period: previous.period };
    if (
      periodOnly.test(phrase) ||
      allTimeOnly.test(phrase) ||
      rollingPeriodOnly.test(phrase) ||
      require('./ai-assist-largest-bill').calendarOnly.test(phrase)
    )
      return {
        ...count,
        period: allTimeOnly.test(phrase) ? 'all_time' : assistant.periodFrom(phrase),
      };
  }
  if (
    previous?.intent === 'distinct_buyers' &&
    previous.scope?.buyerProduct &&
    periodOnly.test(question.trim())
  )
    return {
      intent: previous.intent,
      period: assistant.periodFrom(question),
      buyerScope: previous.scope,
    };
  const visits = require('./ai-assist-customer-visits');
  if (
    previous?.scope?.from &&
    previous.scope.to &&
    previous.period &&
    (previous.intent === 'customer_segments' ||
      previous.intent === 'repeat_buyers' ||
      (previous.intent === 'returning_customers' && previous.scope.repeatGroup))
  ) {
    const group = visits.repeatGroup(question);
    if (group)
      return {
        intent: group === 'separate' ? 'returning_customers' : 'repeat_buyers',
        repeatGroup: group,
        period: previous.period,
        repeatScope: previous.scope,
      };
    if (previous.scope.repeatGroup && periodOnly.test(question.trim()))
      return {
        intent: previous.intent,
        repeatGroup: previous.scope.repeatGroup,
        period: assistant.periodFrom(question),
      };
  }
  if (
    previous?.intent === 'customer_segments' &&
    previous.scope?.from &&
    require('./ai-assist-customer-visits').repeatFollow.test(question.trim())
  )
    return { intent: 'repeat_buyers', period: previous.period, repeatScope: previous.scope };
  if (previous?.intent === 'repeat_buyers' && periodOnly.test(question.trim()))
    return { intent: 'repeat_buyers', period: assistant.periodFrom(question) };
  if (
    previous?.intent === 'quote_funnel' &&
    (periodOnly.test(question.trim()) ||
      rollingPeriodOnly.test(question.trim()) ||
      allTimeOnly.test(question.trim()))
  )
    return { intent: 'quote_funnel' };
  if (
    previous?.intent === 'weekly_sales' &&
    previous.scope?.weeks &&
    require('./ai-assist-monthly-sales').weekChange(question)
  )
    return {
      intent: 'weekly_sales',
      branch: previous.scope.branch_id,
      weeks: previous.scope.weeks,
    };
  if (
    previous?.intent === 'weekly_sales' &&
    (periodOnly.test(question.trim()) || rollingPeriodOnly.test(question.trim()))
  )
    return { intent: 'weekly_sales', branch: previous.scope?.branch_id };
  if (previous?.intent === 'promotion_losses' && periodOnly.test(question.trim()))
    return { intent: previous.intent, period: assistant.periodFrom(question) };
  if (['promotion_margin', 'promotion_windows'].includes(previous?.intent)) {
    const promotions = require('./ai-assist-promotion-review');
    const promotionCode =
      promotions.switchCode(question) ||
      (Array.isArray(previous.promotion_choices) && promotions.replyCode(question));
    if (promotionCode)
      return { intent: previous.intent, promotionCode, promotionPeriod: previous.period };
    if (
      previous.intent === 'promotion_margin' &&
      /^[a-f0-9]{24}$/i.test(previous.promotion_id) &&
      /^(?:(?:and|what about|how about)\s+)?(?:(?:this|last|previous)\s+(?:week|month|year)|today|yesterday)[?.!]*$/i.test(
        question.trim()
      )
    )
      return { intent: previous.intent, promotionId: previous.promotion_id };
  }
  if (
    ['promotion_margin', 'promotion_windows'].includes(previous?.intent) &&
    /^[a-f0-9]{24}$/i.test(previous.promotion_id) &&
    require('./ai-assist-promotion-review').follow.test(question)
  )
    return {
      intent: /before and after/i.test(question) ? 'promotion_windows' : 'promotion_margin',
      promotionId: previous.promotion_id,
    };
  // Unqualified "before costs" can mean sales before product costs or
  // profit before overhead. Preserve the requested period in both choices.
  const unclearCosts = ambiguousCosts.exec(costQuestion(question));
  if (unclearCosts && !(unclearCosts[1] && unclearCosts[2])) {
    const when = unclearCosts[1] || unclearCosts[2] || '';
    return {
      costSelection: true,
      clarification:
        'Should I subtract the cost of goods? Gross profit subtracts product costs and leaves out operating expenses. Sales totals leave out both costs.',
      suggestions: ['Show gross profit', 'Show total sales'].map((label) =>
        (label + ' ' + when).trim()
      ),
    };
  }
  const menu = groupingMenu(question);
  if (menu) return menu;
  const grouping = groupingReply(question, false);
  const rank = cashierRanking.test(question.trim());
  const byBills = require('./ai-assist-team-metrics').billLeader.test(question.trim());
  if (
    (grouping || rank || byBills) &&
    [
      'customer_breakdown',
      'employee_performance',
      'employee_ranking',
      'cashier_comparison',
      'category_performance',
      'outlet_comparison',
      'recorded_total',
      'sales',
    ].includes(previous?.intent)
  ) {
    if (
      previous.scope?.tender ||
      !/^(today|yesterday|(?:last_)?(?:week|month|year))$/.test(previous.period)
    )
      return {
        clarification:
          'Which period should I use for the new breakdown across all payment methods?',
        suggestions: ['today', 'yesterday', 'this month'].map((label) =>
          byBills
            ? 'Which cashier handled the most bills ' + label + '?'
            : rank
              ? 'Which cashier sold the most ' + label + '?'
              : 'Show sales by ' + grouping.dimension + ' ' + label
        ),
      };
    return {
      intent: byBills
        ? 'cashier_comparison'
        : rank
          ? 'employee_ranking'
          : require('./ai-assist-report-capabilities').salesGrouping(
              'sales by ' + grouping.dimension
            ),
      period: grouping?.when
        ? require('./ask-posnic.service').periodFrom(grouping.when)
        : previous.period,
    };
  }
  const exception = require('./ai-assist-outlet-exceptions').resolve(
    question,
    previous,
    periodOnly.test(question.trim()) || allTimeOnly.test(question.trim())
  );
  if (exception) return exception;
  const member =
    otherCashier.exec(question.trim())?.[1] ||
    (/^(?:just|only|same report for)\s/i.test(question.trim()) &&
      teamMember.exec(question.trim())?.[1]);
  const staffSales = require('./ai-assist-staff-sales').resolve(
    question,
    previous,
    periodOnly.test(question.trim()) ||
      allTimeOnly.test(question.trim()) ||
      rollingPeriodOnly.test(question.trim()),
    member
  );
  if (staffSales) return staffSales;
  if (
    ['business_review', 'business_health'].includes(previous?.intent) &&
    periodOnly.test(question.trim())
  )
    return {
      intent: previous.intent,
      period: assistant.periodFrom(question),
      reviewBranch: previous.scope?.branch_id,
    };
  const monthly = require('./ai-assist-monthly-sales').followUp(question, previous);
  if (monthly) return monthly;
  if (
    [
      'open_accounts',
      'payable_ageing',
      'receivable_ageing',
      'customer_balances',
      'overdue_customers',
      'supplier_balances',
    ].includes(previous?.intent) &&
    (periodOnly.test(question.trim()) ||
      rollingPeriodOnly.test(question.trim()) ||
      allTimeOnly.test(question.trim()))
  )
    return {
      clarification:
        'These balances show what is still open now. A past balance needs historical payment records.',
      suggestions: ['Show accounts payable ageing', 'Show accounts receivable ageing'],
    };
  if (
    ['employee_discounts', 'cashier_comparison'].includes(previous?.intent) &&
    previous.scope?.selected_employee &&
    (periodOnly.test(question.trim()) ||
      allTimeOnly.test(question.trim()) ||
      rollingPeriodOnly.test(question.trim()))
  ) {
    const { id, name } = previous.scope.selected_employee;
    return {
      intent: previous.intent,
      period: allTimeOnly.test(question.trim()) ? 'all_time' : assistant.periodFrom(question),
      teamSelection: { id, name, branch: previous.scope.branch_id, newPeriod: true },
    };
  }
  if (
    periodOnly.test(question.trim()) &&
    require('./ai-assist-report-capabilities').customerTrendIntents.includes(previous?.intent)
  )
    return {
      intent: previous.intent,
      ...(previous.scope?.trendSegment
        ? { trendSegment: previous.scope.trendSegment, branch: previous.scope.branch_id }
        : {}),
    };
  if (
    previous?.intent === 'customer_ranking' &&
    (periodOnly.test(question.trim()) ||
      rollingPeriodOnly.test(question.trim()) ||
      allTimeOnly.test(question.trim()))
  )
    return { intent: previous.intent, customerLimit: previous.scope?.limit };
  if (
    previous?.intent === 'returning_customers' &&
    periodOnly.test(question.trim()) &&
    /\b(?:this|last|previous)\s+(?:week|month|year)\b/i.test(question)
  )
    return {
      intent: previous.intent,
      ...(previous.scope?.priorPurchase ? { priorPurchase: true } : {}),
    };
  if (
    visitWindow.test(question.trim()) &&
    ['lapsed_customers', 'returning_customers'].includes(previous?.intent)
  )
    return { intent: previous.intent };
  const purchasing = require('./ai-assist-purchase-budget');
  const lowGuide = previous?.intent === 'help' && previous.stock_guide === 'low';
  const purchaseCostQuestion = purchasing.costQuestion(question);
  if (purchaseCostQuestion || purchasing.spendingReply(question)) {
    const filteredGuide =
      previous?.intent === 'help' && ['positive', 'below', 'exact'].includes(previous.stock_guide);
    if ((lowGuide || filteredGuide) && (community || purchasing.spendingReply(question)))
      return { intent: 'purchase_budget' };
    const stockCost =
      previous?.intent === 'low_stock'
        ? previous.scope?.restock_all
          ? 'all'
          : {
              '#/lowstockitems/filter/below': 'below',
              '#/lowstockitems/filter/at': 'at',
              '#/lowstockitems/filter/positive': 'positive',
            }[previous.link]
        : previous?.intent === 'reorder_suggestions' && previous.scope?.stockCost;
    // A bare amount after a filtered list does not authorize a plan.
    // Keep that filter once the user has explicitly requested a quote.
    if (
      stockCost &&
      previous.scope?.branch_id &&
      (purchaseCostQuestion || previous.intent === 'reorder_suggestions' || stockCost === 'all')
    )
      return {
        intent: 'purchase_budget',
        planning: { branch_id: previous.scope.branch_id, stockCost },
      };
  }
  if (
    community &&
    previous?.intent === 'help' &&
    previous.report_guide === 'purchase_budget' &&
    (purchasing.supplierFollow.test(question.trim()) ||
      purchasing.lotFollow.test(question.trim()) ||
      purchasing.revision(question) ||
      purchasing.quantityEdit(question) ||
      purchasing.spendingReply(question) ||
      purchasing.followAmount(question) ||
      purchasing.capReply(question) ||
      purchasing.shortfallRequest(question))
  )
    return { intent: 'purchase_budget' };
  if (lowGuide && purchasing.stockList.test(question.trim())) return { intent: 'low_stock' };
  if (
    previous?.intent === 'clarification' &&
    previous.scope?.pendingBudget &&
    (purchasing.revision(question) ||
      purchasing.capReply(question) ||
      purchasing.followAmount(question) ||
      purchasing.spendingReply(question))
  )
    return { intent: 'purchase_budget', planning: previous.scope };
  if (
    previous?.intent === 'purchase_budget' &&
    previous.scope?.budget &&
    (purchasing.revision(question) ||
      purchasing.capReply(question) ||
      purchasing.quantityEdit(question) ||
      purchasing.followAmount(question) ||
      purchasing.spendingReply(question) ||
      purchasing.shortfallRequest(question) ||
      purchasing.supplierFollow.test(question.trim()) ||
      purchasing.lotFollow.test(question.trim()))
  )
    return { intent: previous.intent, planning: previous.scope };
  if (
    previous?.intent === 'stock_cover' &&
    previous.scope?.lookback_days &&
    previous.scope.coverage_days
  ) {
    const change = require('./ask-posnic-reorder.service').coverRefinement(question);
    if (change) {
      if (
        change.coverage_days < 1 ||
        change.coverage_days > 90 ||
        change.lookback_days < 7 ||
        change.lookback_days > 90
      )
        return {
          clarification:
            'Choose 1 to 90 days for the stock forecast and 7 to 90 days of sales history.',
          suggestions: [
            'Which items will run out within 7 days?',
            'Which products will run out within 30 days?',
          ],
        };
      return { intent: previous.intent, planning: previous.scope, coverChange: change };
    }
  }
  if (
    planningWindow.test(question.trim()) &&
    previous?.scope?.lookback_days &&
    previous.scope.coverage_days &&
    require('./ai-assist-report-capabilities').planningIntents.includes(previous.intent)
  )
    return { intent: previous.intent, planning: previous.scope };
  if (
    explainMovement.test(question.trim()) &&
    previous?.intent === 'comparison' &&
    ['profit', 'gross_profit'].includes(previous.comparison_metric)
  )
    return {
      intent: 'comparison',
      comparison_metric: previous.comparison_metric,
      period: previous.period,
      explain_profit: true,
      profit_branch: previous.scope?.branch_id,
    };
  if (
    previous?.intent === 'comparison' &&
    previous.comparison_metric === 'sales' &&
    comparisonWindow.test(question.trim())
  ) {
    const window = question.trim().replace(/^(?:(?:what|how) about |and )/i, '');
    const days = assistant.comparisonDays('Compare sales for ' + window);
    if (days?.days)
      return {
        intent: 'comparison',
        comparison_metric: 'sales',
        sales_window: days,
        sales_branch: previous.scope?.branch_id,
        ...comparedItems(previous.scope),
        explain_sales_change: previous.explain_sales_change,
      };
  }
  if (
    explainMovement.test(question.trim()) &&
    previous?.intent === 'comparison' &&
    (previous.comparison_metric === 'sales' || previous.source === 'Sales period comparison')
  )
    return {
      intent: 'comparison',
      comparison_metric: 'sales',
      sales_branch: previous.scope?.branch_id,
      ...comparedItems(previous.scope),
      ...(previous.period === 'custom'
        ? {
            sales_window: previous.scope?.sales_window || { invalid: true },
            sales_until: previous.scope?.to,
          }
        : {}),
      ...(previous.scope?.product_id || previous.scope?.product_ids
        ? { product_period: previous.scope }
        : {}),
      explain_sales_change: true,
      period: previous.period,
    };
  const measure = earningsMeasure.exec(question.trim());
  if (
    periodOnly.test(question.trim()) &&
    previous?.paired_sales &&
    previous.scope?.branch_id &&
    ['gross_profit', 'profit'].includes(previous.intent)
  ) {
    return {
      intent: previous.intent,
      period: assistant.periodFrom(question),
      receiptBranch: previous.scope.branch_id,
      includeSales: 'en',
    };
  }
  if (measure && previous?.intent === 'earnings_choice')
    return {
      intent: /profit/i.test(measure[1]) ? 'profit' : 'recorded_total',
      period: previous.period,
    };
  if (
    require('./ai-assist-largest-bill').calendarOnly.test(question.trim()) &&
    [
      'tax_payable',
      'business_performance',
      'daily_discounts',
      'daily_refunds',
      'daily_sales',
      'hourly_sales',
      'busy_hours',
      'weekday_sales',
      'slow_items',
      'no_sale_items',
      'customer_segments',
      'customer_average',
      'category_performance',
      ...employeeReportIntents,
    ].includes(previous?.intent)
  )
    return { intent: previous.intent };
  if (
    rollingPeriodOnly.test(question.trim()) &&
    [
      'business_performance',
      'inventory_health',
      'daily_sales',
      'daily_discounts',
      'daily_refunds',
      'hourly_sales',
      'busy_hours',
      'weekday_sales',
      'slow_items',
      'no_sale_items',
      'customer_segments',
      'customer_average',
      'category_performance',
      ...employeeReportIntents,
    ].includes(previous?.intent)
  )
    return { intent: previous.intent };
  if (
    previous?.intent === 'cancelled_invoices' &&
    (periodOnly.test(question.trim()) || allTimeOnly.test(question.trim()))
  ) {
    const period = assistant.periodFrom(question);
    const window = allTimeOnly.test(question.trim())
      ? ''
      : ['week', 'month', 'year'].includes(period)
        ? 'this ' + period
        : period.replace('_', ' ');
    return { intent: previous.intent, cancelledList: { window, page: 1 } };
  }
  const cashier = otherCashier.exec(question.trim());
  if (
    employeeReportIntents.includes(previous?.intent) &&
    previous.scope?.to &&
    !require('./ai-assist-staff-activity').supports(previous.intent)
  ) {
    const selection = teamMember.exec(question.trim());
    const name =
      cashier?.[1] || selection?.[1]?.replace(/^(?:employee|cashier|staff member)\s+/i, '');
    if (name && !periodOnly.test(question.trim()) && !rollingPeriodOnly.test(question.trim())) {
      const normalized = name
        .replace(/^the\s+/i, '')
        .trim()
        .toLowerCase();
      const views = previous.presentations || [previous.presentation];
      const rows = views.flatMap((view) => view?.rows || []);
      const matches = new Set(
        rows.flatMap((row, i) =>
          row[0]?.toLowerCase() === normalized && previous.employee_ids?.[i]
            ? [previous.employee_ids[i]]
            : []
        )
      );
      if (['employee_discounts', 'cashier_comparison'].includes(previous.intent)) {
        if (matches.size === 1)
          return {
            intent: previous.intent,
            period: previous.period,
            teamSelection: {
              id: [...matches][0],
              name: normalized,
              branch: previous.scope.branch_id,
              from: previous.scope.from,
              to: previous.scope.to,
            },
          };
        if (matches.size > 1 || cashier || /^(?:just|only)\s/i.test(question))
          return { clarification: 'Choose one unique employee name from the current report.' };
        return {};
      }
      if (matches.size === 1 || (cashier && !matches.size))
        return {
          intent: 'employee_sales',
          reuseReportWindow: true,
          period: previous.period,
          employee: {
            name: cashier?.[1] || name,
            ...(matches.size === 1 ? { id: [...matches][0] } : {}),
            filters: '',
          },
        };
      if (matches.size > 1 || /^(?:the )?(?:cashier|employee|staff member)$/i.test(name))
        return {
          clarification: 'Which employee do you mean? Enter their full username from Employees.',
        };
    }
  }
  if (cashier && previous?.intent === 'employee_sales' && previous.scope?.to)
    return {
      intent: previous.intent,
      reuseReportWindow: true,
      period: previous.period,
      employee: { name: cashier[1], filters: previous.scope.tender || '' },
    };
  // Reuse only plain receipt lists. Never drop a customer, employee or
  // invoice constraint when a user changes a payment method or period.
  if (
    previous?.intent === 'recent_sales' &&
    previous.scope?.branch_id &&
    previous.scope.to &&
    !previous.scope.invoice_selector &&
    !previous.customer_id &&
    !previous.employee_id
  ) {
    const changeMethod = tenderOnly.test(question.trim());
    const changePeriod = periodOnly.test(question.trim()) || allTimeOnly.test(question.trim());
    const list = previous.recent_sales;
    if (list?.printed && (changeMethod || changePeriod)) {
      const period = changeMethod
        ? previous.period
        : allTimeOnly.test(question.trim())
          ? 'all_time'
          : assistant.periodFrom(question);
      return {
        intent: 'recent_sales',
        period,
        receiptBranch: previous.scope.branch_id,
        reuseReportWindow: changeMethod,
        keepReceiptTender: !changeMethod,
        recent: { count: '1', single: true, printed: true, period },
      };
    }
    const count = list?.single ? 1 : (list?.latest ?? previous.receipt_limit);
    if (
      (changeMethod || (changePeriod && previous.scope.tender)) &&
      (list?.periodList || (Number.isInteger(count) && count >= 1 && count <= 100))
    ) {
      const period = changeMethod
        ? previous.period
        : allTimeOnly.test(question.trim())
          ? 'all_time'
          : assistant.periodFrom(question);
      return {
        intent: 'recent_sales',
        period,
        receiptBranch: previous.scope.branch_id,
        reuseReportWindow: changeMethod,
        keepReceiptTender: !changeMethod,
        recent: list?.periodList
          ? { periodList: true, period }
          : { count: String(count), single: list?.single === true, period },
      };
    }
  }
  if (tenderOnly.test(question.trim()) && tenderReports.has(previous?.intent) && previous.scope?.to)
    return { intent: previous.intent, reuseReportWindow: true, period: previous.period };
  if (downloadOnly.test(question.trim())) {
    const { intents, breakdowns } = require('./ai-assist-product-ranking');
    if (
      previous?.scope &&
      (intents.includes(previous.intent) || breakdowns.includes(previous.intent))
    )
      return { intent: previous.intent, rankingDownload: true };
    if (previous?.sales_export && ['recorded_total', 'recent_sales'].includes(previous.intent))
      return { intent: previous.intent, download: true };
    return {
      clarification: 'Which report and date range would you like to download?',
      suggestions: ['Download sales report for today', 'Export sales report for last week'],
    };
  }
  if (
    (periodOnly.test(question.trim()) || allTimeOnly.test(question.trim())) &&
    ['stock_received', 'stock_movements'].includes(previous?.intent)
  )
    return { intent: previous.intent };
  if (periodOnly.test(question.trim()) || allTimeOnly.test(question.trim())) {
    const saved =
      previous?.intent === 'clarification'
        ? previous.pending_receipts
        : previous?.intent === 'recent_sales' &&
            !previous.scope?.invoice_selector &&
            !previous.scope?.tender &&
            !previous.customer_id &&
            !previous.employee_id
          ? {
              count: previous.recent_sales?.single
                ? 1
                : (previous.recent_sales?.latest ?? previous.receipt_limit),
              single: previous.recent_sales?.single === true,
              branch: previous.scope?.branch_id,
            }
          : null;
    if (saved?.branch && Number.isInteger(saved.count) && saved.count >= 1 && saved.count <= 100) {
      const period = allTimeOnly.test(question.trim())
        ? 'all_time'
        : assistant.periodFrom(question);
      return {
        intent: 'recent_sales',
        period,
        receiptBranch: saved.branch,
        recent: {
          count: String(saved.count),
          single: saved.single === true && saved.count === 1,
          period,
        },
      };
    }
  }
  if (allTimeOnly.test(question.trim())) {
    if (
      previous?.intent === 'no_sale_items' ||
      (previous?.intent === 'clarification' && previous.pending_calendar === 'unsold')
    )
      return { intent: 'no_sale_items', period: 'all_time' };
    if (employeeReportIntents.includes(previous?.intent))
      return { intent: previous.intent, period: 'all_time' };
    if (previous?.intent === 'recent_sales' && previous.scope?.invoice_selector)
      return { intent: 'recent_sales' };
    if (
      [
        'employee_sales',
        'customer_revenue',
        'sales_averages',
        'daily_sales_average',
        'receipt_average',
      ].includes(previous?.intent)
    )
      return { intent: previous.intent };
    if (['sales', 'recorded_total'].includes(previous?.intent) || previous?.sales_summary)
      return { intent: 'recorded_total' };
    return {
      clarification: 'Which all-time figure would you like to see?',
      suggestions: ['All time total sales', 'Largest sale of all time'],
    };
  }
  if (
    previous?.intent === 'clarification' &&
    typeof previous.pending_calendar === 'string' &&
    periodOnly.test(question.trim())
  ) {
    const { reportCapabilities } = require('./ai-assist-report-capabilities');
    const key = previous.pending_calendar;
    const report = Object.hasOwn(reportCapabilities, key) && reportCapabilities[key];
    if (
      (report.calendarActivity || report.combine) &&
      (REPORTS.has(report.intent) || ['largest_bill', 'peak_sales_day'].includes(report.intent)) &&
      !['employee_sales', 'customer_revenue', 'recent_sales'].includes(report.intent)
    )
      return { intent: report.intent, period: assistant.periodFrom(question) };
  }
  const priorReports =
    previous?.intent === 'commerce_review'
      ? previous.components
      : previous?.intent === 'clarification'
        ? previous.pending_reports
        : undefined;
  if (
    (periodOnly.test(question.trim()) || rollingPeriodOnly.test(question.trim())) &&
    Array.isArray(priorReports)
  ) {
    const {
      commerceReports,
      commercePlan,
      reportCapabilities,
    } = require('./ai-assist-report-capabilities');
    const keys = priorReports.map((intent) =>
      commerceReports.find((key) => reportCapabilities[key].intent === intent)
    );
    const components = commercePlan(keys);
    if (components)
      return { intent: 'commerce_review', components, period: assistant.periodFrom(question) };
  }
  if (periodOnly.test(question.trim())) {
    const pending = previous?.intent === 'clarification' && previous.pending_profit;
    if (pending?.branch_id && ['gross_profit', 'profit'].includes(pending.metric))
      return {
        intent: 'comparison',
        comparison_metric: pending.metric,
        period: assistant.periodFrom(question),
        explain_profit: true,
        profit_branch: pending.branch_id,
      };
    if (
      (previous?.recent_sales?.periodList && previous.intent !== 'customer_revenue') ||
      (previous?.sales_export && previous.intent === 'recent_sales')
    )
      return { intent: 'recent_sales' };
    if (previous && REPORTS.has(previous.intent)) {
      if (previous.ranking_hours && ['top_items', 'no_sale_items'].includes(previous.intent)) {
        const period = assistant.periodFrom(question);
        if (!['today', 'yesterday'].includes(period))
          return {
            clarification:
              'The previous report used specific hours. Choose today or yesterday to keep those hours, or ask for a new full-period report.',
            suggestions: ['today', 'yesterday'],
          };
        const { start, end } = previous.ranking_hours;
        return { intent: previous.intent, period, stockHours: { start, end, period } };
      }
      // These reports have no period filter; don't relabel current balances/stock.
      if (['receivables', 'low_stock'].includes(previous.intent))
        return {
          clarification:
            'That report shows the current position, so changing the date would be misleading. Would you like sales or profit for that period instead?',
          suggestions: [
            'Show sales ' + question.replace(/^(and|what about|how about)\s+/i, ''),
            'Show sales today',
          ],
        };
      if (previous.intent === 'comparison') {
        // Older saved comparisons identify their metric in the report source.
        const metric =
          previous.comparison_metric ??
          {
            'Net profit period comparison': 'profit',
            'Gross profit period comparison': 'gross_profit',
            'Profit by currency': 'profit',
            'Dashboard profit summary': 'profit',
            'Sales period comparison': 'sales',
          }[previous.source];
        if (
          [
            'profit',
            'sales',
            'gross_profit',
            'gross_margin',
            'net_margin',
            'cost_of_goods_sold',
          ].includes(metric)
        )
          return {
            intent: 'comparison',
            comparison_metric: metric,
            ...(previous.scope?.product_id || previous.scope?.product_ids
              ? { ...comparedItems(previous.scope), sales_branch: previous.scope.branch_id }
              : {}),
            period: assistant.periodFrom(question),
            ...(previous.explain_profit
              ? { explain_profit: true, profit_branch: previous.scope?.branch_id }
              : {}),
            ...(metric === 'sales' &&
            (previous.explain_sales_change ??
              previous.presentations?.some((view) =>
                view.rows?.some((row) => row[0] === 'Bill count effect')
              ))
              ? { explain_sales_change: true }
              : {}),
          };
        return {
          clarification: 'Which figure would you like to compare for that period: sales or profit?',
          suggestions: ['Compare sales this month', 'Compare profit this month'],
        };
      }
      return { intent: previous.intent, period: assistant.periodFrom(question) };
    }
    return {
      clarification:
        'Which report would you like for that period? Include sales, profit or stock in your question so I can use the right data.',
      suggestions: ['Show sales yesterday', 'Show profit this month', 'Show low stock'],
    };
  }
  if (feedbackOnly.test(question.trim())) {
    return {
      clarification:
        previous?.mode === 'rag' || previous?.intent === 'help'
          ? 'I have not established any additional detail beyond the sources already shown. Which step is unclear, and what screen or error do you see? I can search for that specific issue.'
          : 'Which part should I explain or check: the figure, the date range, or the underlying records? Tell me the specific issue so I can check the right report.',
      suggestions:
        previous && REPORTS.has(previous.intent)
          ? ['Show sales by day this month', 'Show payment mix today']
          : ['What can you do?', 'How do I return a sale?'],
    };
  }
  return {};
}

function replyLanguage(question, preferred) {
  if (preferred && preferred !== 'auto') return preferred;
  if (/\p{Script=Tamil}/u.test(question)) return 'ta';
  if (/\p{Script=Devanagari}/u.test(question)) return 'hi';
  return 'en';
}

function scopeReply(question = '', preferred) {
  const language = replyLanguage(question, preferred);
  if (language === 'hi' || language === 'ta')
    return {
      mode: 'scope_boundary',
      answer:
        language === 'hi'
          ? 'मैं आपकी दुकान की बिक्री, स्टॉक और रिपोर्ट में मदद कर सकता हूँ। आप क्या देखना चाहेंगे?'
          : 'உங்கள் கடையின் விற்பனை, இருப்பு, அறிக்கைகள் பற்றி உதவ முடியும். என்ன பார்க்க விரும்புகிறீர்கள்?',
      suggestions: [],
    };
  return {
    mode: 'scope_boundary',
    answer:
      'That question is outside Posnic AI Assist’s scope. I can help with checkout, inventory, reports, and using Posnic.',
    suggestions: ['How do I make a sale?', 'How do I import items?'],
  };
}

function outsideScope(question) {
  // Match complete, independent questions. Product names and POS follow-ups can contain the same words.
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .trim();
  if (
    /\b(?:posnic|receipt|register|payment|checkout|sale|sales|shop|outlet|inventory|item|customer|supplier|employee|stock|report|invoice|product|file|attachment|document)\b/.test(
      text
    )
  )
    return false;
  return (
    /^(?:who (?:is|was)|who’s|who's|name) (?:the )?(?:current |former )?(?:president|prime minister|king|queen) of [\p{L}\s.]{2,60}$/u.test(
      text
    ) ||
    /^(?:what(?: is|'s|’s) (?:the )?(?:capital|population) of [\p{L}\s]{2,60}|(?:what(?: is|'s|’s) (?:the )?weather|weather forecast)(?: (?:like |forecast )?(?:in |for )?[\p{L}\s,]{1,60})?)$/u.test(
      text
    ) ||
    /^(?:(?:can|could|would) you )?(?:please )?(?:write|tell|compose|create) (?:me )?(?:a|an) (?:(?:original|short|new) ){0,2}(?:poem|joke|story|bedtime story|song)(?: (?:about|on) [\p{L}\p{M}\s]{1,80})?$/u.test(
      text
        .replace(/,\s*(?:um|uh),\s*/g, ' ')
        .replace(
          /(?:,|\? it should be) (?:totally |completely )?unrelated to (?:any )?business$/,
          ''
        )
    ) ||
    (!/दुकान|ग्राहक|सामान|बिक्री|स्टॉक|बिल|उत्पाद|கடை|வாடிக்கை|பொருள்|விற்பனை|இருப்பு|பில்/u.test(
      text
    ) &&
      (/^[^?!।]{0,110}(?:कविता|कहानी|गीत) (?:लिख|सुना|बना)(?:ें|इए| सकते हैं)(?:, [^?!।]{0,60}असंबंधित हो)?[।]?$/u.test(
        text
      ) ||
        /^[^?!।]{0,110}(?:கவிதை|கதை|பாடல்)(?:யை|ஐ)? (?:எழுத|உருவாக்க|சொல்ல)(?: முடியுமா|வும்|ுங்கள்)$/u.test(
          text
        )))
  );
}

const reportLabels = Object.freeze({
  default_tax: 'What is the default tax?',
  tax: 'How much tax did we collect today?',
  low_stock: 'Show low stock',
  negative_stock: 'Find products with negative inventory',
  cash_balance: "Show today's cash balance",
  top_items: 'Show top products this month',
  no_sale_items: 'Show unsold items this month',
  sales: 'Show sales today',
  profit: 'Show profit this month',
  payment_mix: 'Show payment mix today',
});
const fallbackReports = new Map(Object.entries(reportLabels).map(([key, label]) => [label, key]));

function fallback(question, reason) {
  const topic = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ');
  if (require('./ai-assist-product-price-question').taxFollowUp(topic))
    return {
      answer: 'Tax on an item, shop default or tax collected? For an item, give its name or SKU.',
      suggestions: [reportLabels.default_tax, reportLabels.tax],
    };
  if (
    /^top[ -]?up$/.test(topic) ||
    /^(?:what (?:do (?:i|we) need to|should (?:i|we)) top up|what needs topping up)$/.test(topic)
  )
    return {
      answer: 'Are you checking stock to replenish or cash in the till?',
      suggestions: [reportLabels.low_stock, reportLabels.cash_balance],
    };
  if (
    /^(?:which|what) (?:items|products|skus) (?:have )?(?:gone|turned|went) negative$/.test(topic)
  )
    return {
      answer:
        'Check negative stock for current balances.\nFor when a balance fell below zero, check Inventory logs.',
      suggestions: [reportLabels.negative_stock],
    };
  if (/^\s*(?:hi|hello|hey|good morning|good evening)[!.?\s]*$/i.test(question))
    return {
      answer:
        'Hello! I can check your shop reports, help with Posnic, and prepare supported actions for you to review. What would you like to do?',
      suggestions: [reportLabels.sales, reportLabels.low_stock, 'What can you do?'],
    };
  if (/\b(?:delete|remove|cancel|refund|pay|send|email|export|change|update)\b/i.test(question))
    return {
      answer:
        'I have not changed or sent anything. Tell me which record or workflow you mean. I can explain the steps or show the supported actions for you to review.',
      suggestions: ['What can you do?', 'How do I return a sale?'],
    };
  if (
    /\bbill\b/i.test(question) &&
    require('./ask-posnic-sale-request').needsItemSeparator(question)
  )
    return {
      answer:
        'Separate the items with “and” so I can tell where each product name ends.\nFor example, “Bill 2 apples and 3 oranges”.',
      suggestions: [],
    };
  if (/\b(?:stock|product|item|inventory)\b/i.test(question))
    return {
      answer:
        'Do you want low-stock items, best-selling products, or help changing an item? Choose one, or include the product name and what you want to check.',
      suggestions: [reportLabels.low_stock, reportLabels.top_items, reportLabels.no_sale_items],
    };
  if (/\b(?:sale|sales|report|profit|payment)\b/i.test(question))
    return {
      answer:
        'Which figure should I check, and for which period? I can show sales, profit, payment mix and product performance from your shop reports.',
      suggestions: [reportLabels.sales, reportLabels.profit, reportLabels.payment_mix],
    };
  return {
    answer:
      reason === 'unsupported'
        ? 'The sources I found do not answer this specific question. Tell me the Posnic screen, the step you are trying, and any error message so I can narrow the search.'
        : 'I can help with Posnic and your shop’s operations. Which POS task or screen are you asking about?',
    suggestions: ['What can you do?', 'How do I return a sale?', reportLabels.sales],
  };
}

function uncertainEdit(question, preferred) {
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[.?!।]+$/u, '');
  if (!(
    /\b(?:don['’]t|do not)(?: even)? know what to change(?: or what (?:to change it to|the new value should be))?$/.test(
      text
    ) ||
    /नहीं पता (?:कि )?क्या बदलना है(?: या नया मान क्या होना चाहिए)?$/u.test(text) ||
    /(?:எதை|என்ன|என்னை) மாற்றுவது(?: அல்லது புதிய மதிப்பு என்ன)? என்று (?:எனக்கு )?தெரியவில்லை$/u.test(
      text
    )
  ))
    return null;
  const language = replyLanguage(text, preferred);
  const answers = {
    en: 'Nothing changed. Which screen are you on, and what did you expect to see?',
    hi: 'कोई बदलाव नहीं किया गया। आप किस स्क्रीन पर हैं और क्या देखना चाहते थे?',
    ta: 'எதையும் மாற்றவில்லை. எந்தத் திரையில் இருக்கிறீர்கள்? என்ன எதிர்பார்த்தீர்கள்?',
  };
  return { answer: answers[language] || answers.en, suggestions: [] };
}
// Clarify the business operation before a model can turn a status query
// into an action or substitute a static reorder point for sales velocity.
function readChoice(question, preferred) {
  const edit = uncertainEdit(question, preferred);
  if (edit) return edit;
  // Ask for the intended bill date before using a default or a prior period.
  if (
    /^(?:இன்றைய|இன்று) (?:நாளை|நாளைக்கு|நாளைய) (?:பில்|ரசீது)(?: வழியே| ஒன்றுக்கு)? (?:உரிமையான |சராசரி )?(?:செலவு|தொகை)(?: என்ன| எவ்வளவு)?[?.!]*$/u.test(
      question.normalize('NFC').trim().replace(/\s+/gu, ' ')
    )
  )
    return {
      answer: 'இன்றைய பில் தொகையைக் கேட்கிறீர்களா, அல்லது நாளைக்கான மதிப்பீட்டையா?',
      suggestions: ['இன்று சராசரி பில் தொகை என்ன?'],
    };
  return visitChoice(question);
}

function visitChoice(question) {
  const text = question.normalize('NFC').toLowerCase();
  // A customer can return to shop or return merchandise. A named item,
  // an explicit visit or an action belongs to its usual handler.
  const visits = text.trim().replace(/\s+/g, ' ');
  const periods = visits.match(/\b(?:today|yesterday|(?:this|last) (?:week|month|year))\b/g) || [];
  if (
    periods.length <= 1 &&
    /^(?:which|(?:please )?(?:list|show(?: me)?|identify)(?: the)?) (?:customers|shoppers|buyers|clients) (?:who )?(?:(?:have )?(?:made purchases|bought|shopped) and )?(?:have )?returned(?: before| again)?[?.!]*$/.test(
      periods.length ? visits.replace(' ' + periods[0], '') : visits
    )
  ) {
    const [period] = periods;
    return {
      answer: 'Do you mean customers who shopped again or customers who returned an item?',
      suggestions: period
        ? [
            'List repeat buyers ' + period,
            ...(/^(this|last) /.test(period) && visits.includes('returned before')
              ? ['Show customers who bought ' + period + ' and before then']
              : []),
          ]
        : [],
    };
  }
}

function operationChoice(question, preferred) {
  const choice = readChoice(question, preferred);
  if (choice) return choice;
  const text = question.normalize('NFC').toLowerCase();
  const tamil =
    /திரும்ப|ரிட்டர்ன்|திருப்பி/.test(text) &&
    /பில்|விற்பனை|ரசீது/.test(text) &&
    /(?:தயார்|பதிவு|திருப்பி|ரிட்டர்ன்).{0,42}(?:ட்டாங்களா|ட்டார்களா|யாச்சா|ப்பட்டதா|ச்சா)/u.test(
      text
    );
  const status =
    /\b(?:returns?|refunds?)\b/.test(text) &&
    /\b(?:bill|receipt|sale|invoice)\b/.test(text) &&
    /\b(?:has|have|was|were|did|is)\b.{0,90}\b(?:prepared|started|processed|completed|drafted|issued|submitted|recorded)\b/.test(
      text
    );
  // Only a complete, unqualified latest-receipt request may select a bill.
  // Keep dates, customer names, outlet qualifiers and ownership out of this lookup.
  const latest =
    /^(?:has|have|did|was|were|is) (?:(?:someone|anyone|we|you|already|been|a|the|full|partial|return|refund|for|on|from|against|started|prepared|processed|completed|issued|submitted|recorded) )*(?:last|latest|most recent) (?:sale|bill|receipt|invoice)(?: (?:already|been|started|prepared|processed|completed|issued|submitted|recorded|returned|refunded))*[?.! ]*$/.test(
      text
    );
  const tamilBill =
    tamil &&
    /^(?:(?:ஏங்கோ|வணக்கம்|சார்)[, ]+)?(?:கடைசி|சமீபத்திய) (?:பில்(?:லில்|லுக்கு)?|ரசீது|விற்பனை) (.+)$/u.exec(
      text
    );
  const lastTamil =
    tamilBill &&
    tamilBill[1]
      .split(/\s+/)
      .every((word) =>
        /^(?:இருக்குற|உள்ள|எல்லா|அனைத்து|பொருளையும்|பொருட்களையும்|முழுசா|முழுமையாக|திரும்பக்?|திருப்பி|கொடுக்க|யாராவது|ஒருத்தரும்|ரிட்டர்ன்|பதிவு|தயார்|பண்ணிட்டா(?:ங்களா|ர்களா)|செய்யப்பட்டதா|செய்தாச்சா)[?.!]*$/u.test(
          word
        )
      );
  if ((latest && (status || /\b(?:returned|refunded)\b/.test(text))) || (tamil && lastTamil))
    return { lookup: 'return_status', tamil };
  if (
    tamil ||
    status ||
    /\b(?:was|has|is)\b.*\b(?:sale|bill|receipt|invoice)\b.*\b(?:returned|refunded)\b/.test(text)
  )
    return {
      answer: tamil
        ? 'ரிட்டர்ன் நிலையை இங்கே உறுதிப்படுத்த முடியவில்லை. விற்பனை வரலாற்றில் பில்லைத் திறந்து பதிவான ரிட்டர்னைச் சரிபார்க்கவும். புதிய ரிட்டர்ன் தொடங்கவில்லை.'
        : 'I can’t verify a pending return here. Open the receipt in Sales History to check recorded returns. No new return was started.',
      suggestions: /\b(?:last|latest|most recent)\b|கடைசி/.test(text) ? ['Show latest sale'] : [],
    };
  if (/\b(?:run out|sell out|go out of stock)\b.*\b(?:within|next|in \d+|tomorrow)\b/.test(text)) {
    const projection = require('./ask-posnic-reorder.service').coverWindow(question);
    if (projection && (projection.lookback_days < 7 || projection.lookback_days > 90))
      return {
        answer: 'Choose 7 to 90 complete days of sales history for the stock forecast.',
        suggestions: ['Which items will run out within 7 days using the last 30 days of sales?'],
      };
    if (!projection || projection.days < 1 || projection.days > 90)
      return {
        answer:
          'I can forecast stock across this outlet for 1 to 90 days. Which period should I check for all products?',
        suggestions: [
          'Which items will run out within 7 days?',
          'Which products will run out within 30 days?',
        ],
      };
  }
  // Walk-in receipts cannot establish how many distinct people paid.
  const walkIns =
    /^(?:what(?:['’]s| is) (?:the )?|show (?:me )?)?(?:average|mean) (?:(?:customer|shopper) spend|(?:amount spent|spend) per (?:customer|shopper)) (today|yesterday|(?:this|last) (?:week|month|year)),? (?:including|counting) walk[ -]?ins[?.! ]*$/.exec(
      text.trim()
    );
  if (walkIns)
    return {
      answer:
        'Walk-in receipts can include repeat visits by the same person. Should I average all bills, including walk-ins, or count each identified customer once?',
      suggestions: ['Average bill ' + walkIns[1], 'Average spend per customer ' + walkIns[1]],
    };
  const comparison =
    /\b(?:below|less than|short of|lower than|meet|cover|enough for|keep up with)\b/.test(text) ||
    /\b(?:kam|kum|ghat)\b|कम/.test(text);
  if (
    comparison &&
    /\b(?:demand|maang|mang)\b|मांग|माँग/.test(text) &&
    /\b(?:stock|inventory|supply|supplies)\b|स्टॉक/.test(text) &&
    !/\b(?:purchase|order|reorder|transfer|days?|weeks?|months?)\b/.test(text)
  )
    return {
      answer:
        'A reorder point alone cannot tell us whether stock will meet demand. Check how many days the current stock will last at recent sales rates, then compare that with your next delivery.',
      suggestions: [
        'Calculate how many days the current inventory will last',
        'Which products will run out in the next 7 days?',
      ],
    };
  return null;
}

module.exports = {
  groupingMenu,
  groupingReply,
  cashierRanking,
  resolveGrouping,
  fallbackReport: (label) => fallbackReports.get(label),
  operationChoice,
  readChoice,
  earningsQuestion,
  datedEarnings,
  explicitReportPeriod,
  manualPayment,
  manualPaymentChange,
  manualMeasureChange: (question) =>
    countOnly.test(question.trim())
      ? { count: true }
      : amountOnly.test(question.trim())
        ? { amount: true }
        : null,
  paymentChange,
  salesGuidePeriod,
  payableGuide,
  taxGuide,
  needsContext,
  resolve,
  fallback,
  outsideScope,
  scopeReply,
};
