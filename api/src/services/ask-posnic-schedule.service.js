'use strict';

const { ObjectId } = require('mongodb');
const moment = require('moment-timezone');
const crypto = require('node:crypto');
const { nextDelivery, reportingInstant } = require('./assist-report-calendar');
const { isEmail } = require('validator');
const BaseModel = require('../models/base.model');

const COLLECTION = 'ask_posnic_schedules';
const FREQUENCIES = new Set(['daily', 'weekly', 'monthly']);
const alerts = require('./ai-assist-business-alerts');
// "My store" can mean this business. A comparison across stores must
// use the assigned-branch report and its separate permission checks.
function branchComparison(text) {
  const locations =
    /\b(?:branches|outlets|locations|(?:across|all|assigned|compare) (?:stores|shops)|(?:each|every|per) (?:branch|outlet|location|store|shop))\b/i;
  return (
    locations.test(text) &&
    /\b(?:performance|performing|performed|doing|faring|sales|turnover|revenue)\b/i.test(text)
  );
}
const monitors = new Map([
  ...require('./ai-assist-reversal-review').monitors,
  [
    'business_alerts',
    {
      label: 'Unusual business activity',
      conditional: true,
      privateFinancial: true,
      matches: alerts.matches,
      summary: alerts.summary,
    },
  ],
  [
    'business_health',
    {
      label: 'Business health check',
      privateFinancial: true,
      matches: (text) =>
        require('./ai-assist-business-health').matches(text) &&
        /\b(?:monthly|weekly|daily|every|each|subscribe|schedule|automatically|email|send)\b/i.test(
          text
        ),
      summary:
        'Compares completed financial periods with a separate snapshot of current stock and balances. Goes only to your account email.',
    },
  ],
  [
    'business_review',
    {
      label: 'Business performance review',
      privateFinancial: true,
      matches: (text) =>
        !branchComparison(text) &&
        !require('./ai-assist-business-health').matches(text) &&
        require('./ai-assist-business-review').topic(text) &&
        /\b(?:automatically|each|every|schedule|subscribe|send|email|deliver|receive)\b/i.test(
          text
        ) &&
        !/\b(?:branches|outlets|stores)\b/i.test(text),
      summary:
        'Compares completed periods and recommends actions based on recorded sales, costs and profit. Goes only to your account email.',
    },
  ],
  [
    'replenishment',
    {
      label: 'Low-stock purchase proposals',
      conditional: true,
      matches: (text) =>
        /\b(?:purchase orders?|pos?|supplier orders?|orders? for suppliers?)\b/i.test(text) &&
        /\b(?:low[- ]stock|stock (?:is |runs? |gets? |falls? |goes? )?low|reorder (?:point|level)s?|running low|low inventory|inventory is low)\b/i.test(
          text
        ),
      summary:
        'Checks tracked stock at the scheduled time and prepares a private draft PDF by supplier after deducting incoming orders. You review current quantities before saving. Suppliers are never contacted.',
    },
  ],
  [
    'slow_items',
    {
      label: 'Slow-moving stock',
      inventory: true,
      matches: (text) =>
        /\bslow[ -](?:moving|selling) (?:stock|inventory|items|products)\b/i.test(text),
      summary:
        'Ranks up to ten stocked products by fewest units sold in the last complete period, including products with no sales.',
    },
  ],
  [
    'dormant_stock',
    {
      label: 'Potential dead stock',
      inventory: true,
      matches: (text) =>
        /\b(?:dead[- ]stock|dormant (?:stock|inventory)|unsold (?:items?|products?|stock))\b/i.test(
          text
        ),
      summary:
        'Checks on-hand products listed throughout the previous complete period with no recorded sales. Daily reviews use 30 days.',
    },
  ],
  [
    'clearance_review',
    {
      label: 'Clearance recommendations',
      inventory: true,
      matches: (text) =>
        /\bclearance\b/i.test(text) &&
        /\b(?:recommend\w*|suggest\w*|identify|review|ideas?|opportunities)\b/i.test(text),
      summary:
        'Reviews 30 complete days of demand and reorder levels to suggest surplus products for promotion. Prices stay unchanged.',
    },
  ],
  [
    'stockout_alert',
    {
      label: 'Stockout alert',
      conditional: true,
      matches: (text) =>
        /\b(?:out[- ]of[- ]stock|stock[- ]?outs?|sold[- ]out|(?:runs?|running|ran) out(?: of (?:stock|inventory))?|stock (?:hits?|reaches?|falls to) zero)\b/i.test(
          text
        ),
      summary:
        'Alerts only when tracked stock moves from positive to zero or below. Requires recorded balances. Late or unlogged movements can be missed.',
    },
  ],
  [
    'branch_performance',
    {
      label: 'Branch performance',
      assignedOutlets: true,
      matches: (text) =>
        branchComparison(text) ||
        (/\b(?:branch(?:es)?|outlets?|locations?)\b/i.test(text) &&
          /\b(?:performance|performing|sales|turnover|revenue)\b/i.test(text)),
      summary:
        'Compares sales with the preceding period and shows bills and average bill by currency for all assigned branches. Delivered only to your account email.',
    },
  ],
  [
    'sales_drop',
    {
      label: 'Sales decline alert',
      conditional: true,
      matches: (text) =>
        /\b(?:sales|revenue|turnover)\b/i.test(text) &&
        /\b(?:decreas\w*|declin\w*|drop\w*|fall\w*|dip\w*|down|lower|slump\w*)\b/i.test(text),
      summary:
        'Compares each completed period against the preceding one by currency. Alerts only on a qualifying decline or unreliable totals.',
    },
  ],
  [
    'purchase_increases',
    {
      conditional: true,
      label: 'Supplier price increases',
      matches: (text) =>
        /\b(?:suppliers?|vendors?)\b/i.test(text) &&
        /\b(?:prices?|costs?)\b/i.test(text) &&
        /\b(?:increase\w*|rise\w*|raise\w*|higher|go(?:es)? up|hike\w*)\b/i.test(text),
      summary:
        'Checks each completed period. You receive a report only for increases or incomplete prices.',
    },
  ],
  [
    'customer_balances',
    {
      label: 'Outstanding customer payments',
      ownerOnly: true,
      matches: (text) =>
        /\breceivables?\b/i.test(text) ||
        (/\b(?:customers?|clients?|buyers?)\b/i.test(text) &&
          /\b(?:outstanding|unpaid|owe|owing|balances? due)\b/i.test(text) &&
          !/\breminders?\b/i.test(text)),
      summary:
        'Current outstanding and overdue balances by customer and currency. Delivered only to your account email.',
    },
  ],
  [
    'payment_reminders',
    {
      label: 'Payment reminder drafts',
      ownerOnly: true,
      matches: (text) =>
        /\b(?:reminders?|notices?)\b/i.test(text) &&
        /\b(?:payments?|invoices?|past due|overdue|unpaid)\b/i.test(text) &&
        !/\b(?:suppliers?|vendors?|payables?|employees?|staff)\b/i.test(text),
      summary:
        'Drafts for overdue balances go only to your account email for review. Customers are never contacted.',
    },
  ],
  [
    'product_loss',
    {
      label: 'Products sold at a loss',
      exceptions: true,
      matches: (text) =>
        /\b(?:products?|items?|skus?|merchandise)\b/i.test(text) &&
        /\b(?:at (?:a )?loss|below (?:purchase )?cost|negative (?:gross )?margins?|loss[- ]making|losing money)\b/i.test(
          text
        ),
      summary:
        'Products with negative gross profit over the completed period, grouped by currency.',
    },
  ],
  [
    'staff_signals',
    {
      label: 'Employee activity review',
      privateStaff: true,
      matches: (text) => require('./ai-assist-staff-signals').matches(text),
      summary: require('./ai-assist-staff-signals').summary,
    },
  ],
  [
    'register_outliers',
    {
      label: 'Unusual cash register differences',
      matches: (text) => require('./ai-assist-registers').unusualCash(text),
      summary:
        'Compare cash differences to each register’s prior 90 days. Show unusual closes and incomplete records separately.',
    },
  ],
  [
    'stale_registers',
    {
      label: 'Open tills needing review',
      exceptions: true,
      matches: (text) => require('./ai-assist-registers').staleTopic(text),
      summary:
        'Check tills currently open for at least 24 hours and sessions with unverified timestamps. No drawer is closed.',
    },
  ],
  [
    'register_variance',
    {
      label: 'Cash register discrepancies',
      exceptions: true,
      matches: (text) =>
        !require('./ai-assist-registers').unusualCash(text) &&
        /\b(?:registers?|drawers?|tills?)\b/i.test(text) &&
        /\b(?:discrepanc\w*|mismatch\w*|variances?|shortages?|overages?|differences?|out of balance)\b/i.test(
          text
        ),
      summary:
        'Expected and counted cash for closed registers, including shortages, overages and unverified counts. Also check tills currently open for at least 24 hours or with unverified timestamps.',
    },
  ],
]);
const REPORTS = new Set(['sales', 'profit', 'low_stock', 'stock_expiry', ...monitors.keys()]);
const bounded = (value, fallback, maximum) =>
  Number.isInteger(Number(value)) &&
  value !== null &&
  value !== '' &&
  Number(value) >= 0 &&
  Number(value) <= maximum
    ? Number(value)
    : fallback;

// The editor stores one local clock per schedule. Never silently discard a
// requested day or convert an invalid time into the default morning delivery.
const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function chooseDeliveryTime() {
  return {
    clarification:
      'Choose one local delivery time, such as 08:30 or 6 pm. Use separate schedules for different times.',
  };
}

function deliveryClock(question, frequency, weekdays) {
  const choose = chooseDeliveryTime();
  const text = question.toLowerCase().replace(/\b([ap])\.\s*m\.?/g, '$1m');
  const cadences = [
    /\b(?:daily|(?:every|each) (?:day|morning|afternoon|evening|night))\b/,
    /\b(?:weekly|(?:every|each) week)\b/,
    /\b(?:monthly|(?:every|each) month)\b/,
  ];
  if (
    cadences.filter((pattern) => pattern.test(text)).length > 1 ||
    (weekdays.length && cadences[0].test(text))
  )
    return {
      clarification:
        'Choose one frequency per report. Save separate schedules for daily, weekly or monthly delivery.',
    };
  if (
    weekdays.length > 1 ||
    (weekdays.length && frequency !== 'weekly') ||
    /\b(?:weekdays?|weekends?|every other|twice|fortnightly|alternate weeks?)\b/.test(text)
  )
    return {
      clarification:
        'Choose one weekday per weekly schedule. To receive a report on several days, save one schedule for each day.',
    };
  if (
    frequency === 'monthly' &&
    /\b(?:on (?:the )?(?!1st\b)\d+|(?:last|second|third|fourth|final) day|(?:\d+)(?:nd|rd|th))\b/.test(
      text
    )
  )
    return {
      clarification:
        'Monthly reports are delivered on the first day of the month. Choose a time on that day or a different frequency.',
    };
  // A timezone in prose must not silently become the outlet's default.
  if (
    /\b(?:utc|gmt|ist|[pecm][ds]t|[ce]e[s]?t|bst|(?:asia|america|europe|africa|australia|pacific)\/[a-z_]+)\b/.test(
      text
    )
  )
    return {
      clarification:
        'Choose a local time without a zone in the request, then set the delivery time zone in the schedule editor before saving.',
    };
  const periods = new Set(text.match(/\b(?:morning|afternoon|evening|night)\b/g));
  if (periods.size > 1) return choose;
  const [period] = periods;
  const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const clocks = [
    ...text.matchAll(
      /\b(noon|midnight)\b|\b(at\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::(\d+))?\s*(am|pm)?\b/g
    ),
  ].filter((m) => m[1] || m[2] || m[4] || m[5]);
  if (!clocks.length) {
    if (
      (period && period !== 'morning') ||
      /\bat\s+(?!least\b|most\b|a loss\b)(?:\d|[a-z]+(?:\s+o['’]clock)?\s*$)/.test(text)
    )
      return choose;
    return {};
  }
  if (clocks.length !== 1 || /\d:(?!\d)|\d:\d+:\d|\d[.]\d+\s*(?:am|pm)|\bat\s+\d+[.]\d+/.test(text))
    return choose;
  if (/\b(?:noon|midnight|\d+\s*(?:am|pm)?)\s*(?:and|or|,|&|to|-)\s*(?:at\s+)?\d/.test(text))
    return choose;
  if (/\b(?:between|from|before|after)\s+(?:\d|noon|midnight)/.test(text)) return choose;
  const [, named, , raw, minutes, meridiem] = clocks[0];
  let hour = named
    ? named === 'noon'
      ? 12
      : 0
    : /^\d+$/.test(raw)
      ? Number(raw)
      : words.indexOf(raw);
  const minute = Number(minutes || 0);
  if (hour > 23 || minute > 59 || (minutes && minutes.length !== 2) || (raw && /^\d{3}/.test(raw)))
    return choose;
  if (meridiem) {
    if (hour < 1 || hour > 12) return choose;
    hour = (hour % 12) + (meridiem === 'pm' ? 12 : 0);
  } else if (period && period !== 'morning' && !named && hour > 0 && hour < 12) hour += 12;
  if (
    (period === 'morning' && hour >= 12) ||
    (period === 'afternoon' && (hour < 12 || hour > 17)) ||
    (period === 'evening' && hour < 16) ||
    (period === 'night' && hour >= 6 && hour < 18)
  )
    return choose;
  return { hour, minute };
}

// Management is always read-only until the operator chooses a saved schedule
// and confirms an action against its current revision in the schedule manager.
// Historical failures stay visible in the timeline. Triage only uses the
// latest persisted state, so a successful retry clears the outstanding issue.
function attentionQuery(text) {
  if (
    !/\b(?:schedules?|scheduled|recurring|report delivery|(?:daily|weekly|monthly) (?:sales |profit |low stock |expiry )?(?:reports?|emails?|alerts?))\b/i.test(
      text
    ) ||
    /\b(?:create|new|setup|set up|subscribe|send me|start|add|history|timeline|yesterday|last (?:week|month|year))\b/i.test(
      text
    )
  )
    return null;
  if (/\b(?:retries (?:stopped|exhausted)|out of retries)\b/i.test(text)) return 'suspended';
  if (/\b(?:unconfirmed|needs? (?:my |our )?review)\b/i.test(text)) return 'needs_review';
  if (/\bstill queued\b/i.test(text)) return 'queued';
  if (/\bstill (?:unsent|not sent|not delivered|pending)\b/i.test(text)) return 'pending';
  if (
    /\b(?:retrying|being retried|waiting (?:for|on) (?:a )?retry|next retry|retry pending|will retry|will be retried)\b/i.test(
      text
    )
  )
    return 'retry';
  if (
    /\b(?:needs? (?:my |our )?(?:attention|action)|still (?:failing|failed|broken)|unresolved|(?:outstanding|current) (?:issues?|failures?))\b/i.test(
      text
    )
  )
    return 'attention';
  return null;
}

function scheduleListFilter(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )+/, '')
    .replace(/^(?:show(?: me)?|list|display) /, '');
  if (/^(?:what do you (?:monitor|watch|track)(?: for me)?|what reports am i getting)$/.test(text))
    return { enabled: true, alerts: false };
  if (
    /^(?:(?:what|which) (?:alerts|notifications) (?:do i have|have i set up)|my (?:alerts|notifications))$/.test(
      text
    )
  )
    return { enabled: null, alerts: true };
  if (text === 'what have i scheduled') return { enabled: null, alerts: false };
  if (
    /^what (?:are you (?:monitoring|watching|tracking|keeping an eye on)|(?:is|are) (?:being )?monitored)(?: for me)?(?: (?:right )?now)?$/.test(
      text
    )
  )
    return { enabled: true, alerts: false };
  const normalized = text
    .replace(/^(?:do i have (?:any )?|any |are there (?:any )?)/, '')
    .replace(/ (?:on hold|turned off|switched off)$/, ' paused')
    .replace(/ (?:running|turned on|switched on)$/, ' active')
    .replace(
      /^(alerts|notifications|schedules|scheduled reports|reports) (paused|active)$/,
      '$1 are $2'
    )
    .replace(
      /^are (?:any|my|any of my) (alerts|notifications|schedules|scheduled reports|reports) /,
      '$1 are '
    );
  const match =
    /^(?:(?:what|which) )?(?:(?:my|the) )?(?:(active|enabled|paused|disabled) )?(alerts|notifications|schedules|scheduled reports|reports)(?: (?:are|are currently|do i have) (active|enabled|paused|disabled|on|off))?(?: (?:right )?now)?$/.exec(
      normalized
    );
  if (!match || (!match[1] && !match[3]) || (match[1] && match[3])) return;
  return {
    enabled: /^(active|enabled|on)$/.test(match[1] || match[3]),
    alerts: ['alerts', 'notifications'].includes(match[2]),
  };
}

function listFollowUp(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ');
  const match =
    /^(?:(?:what about|how about|and|show(?: me)?) (?:the )?(active|enabled|paused|disabled) ones|which (?:ones )?are (active|enabled|paused|disabled|on|off))$/.exec(
      text
    );
  if (/^(?:only (?:active|paused)|(?:active|paused) only)$/.test(text))
    return text.includes('active') ? 'active' : 'paused';
  if (match) return /^(?:active|enabled|on)$/.test(match[1] || match[2]) ? 'active' : 'paused';
}

// Read saved purchase settings only. A one-off purchasing budget or a
// request to change an amount belongs to a different workflow.
function purchaseLimitQuestion(question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/\s+/g, ' ');
  const topic =
    '(?:low[ -]stock(?: (?:purchase )?(?:orders?|pos?|proposals?|drafts?))?|(?:scheduled|automatic|recurring) purchase orders?|replenishment|restocking|restock)';
  const amount = '(?:(?:spending|purchase|order) )?(?:budgets?|limits?|caps?)';
  const read =
    "(?:please )?(?:show(?: me)?|list|check|what(?: is| are|['’]s)) (?:my |the )?(?:saved )?";
  const subject = `(?:my |the )?${topic}`;
  return new RegExp(
    `^(?:${read}(?:${topic} ${amount}|${amount} for ${subject})|what ${amount} did (?:i|we) set for ${subject})$`
  ).test(text);
}

async function purchaseLimits(context, branch, state) {
  const rows = (
    await list(context, true, {
      _id: 0,
      report: 1,
      frequency: 1,
      enabled: 1,
      proposal_limit: 1,
      weekday: 1,
      hour: 1,
      minute: 1,
      timezone: 1,
    })
  ).filter(
    (row) => row.report === 'replenishment' && (!state || row.enabled === (state === 'active'))
  );
  const result = {
    intent: 'schedule_management',
    link: '#/settings/ai',
    schedule_owner: { branch_id: context.branchId, user_id: context.userId },
  };
  if (!rows.length)
    return {
      ...result,
      answer: 'You have no ' + (state || 'saved') + ' low-stock purchase schedules at this outlet.',
    };
  const entries = rows.map((row) => {
    const status =
      row.enabled === true ? 'Active' : row.enabled === false ? 'Paused' : 'Check status';
    let limit = 'No cap';
    if (row.proposal_limit != null && row.proposal_limit !== '') {
      try {
        limit = require('./ai-assist-replenishment').budget(row.proposal_limit, branch);
      } catch {
        limit = 'Check limit';
      }
    }
    const day = days[bounded(row.weekday, 1, 6)];
    const period =
      row.frequency === 'weekly'
        ? day[0].toUpperCase() + day.slice(1)
        : row.frequency === 'daily'
          ? 'Daily'
          : row.frequency === 'monthly'
            ? 'Monthly'
            : row.frequency === 'watch'
              ? 'Stock changes'
              : 'Check schedule';
    const pad = (n) => String(n).padStart(2, '0');
    const time =
      row.frequency === 'watch'
        ? '—'
        : pad(bounded(row.hour, 8, 23)) +
          ':' +
          pad(bounded(row.minute, 0, 59)) +
          ' ' +
          (moment.tz.zone(row.timezone || 'UTC') ? row.timezone || 'UTC' : 'UTC');
    return [period, time, status, limit];
  });
  const [period, time, status, limit] = entries[0];
  const scope = 'Limits apply before tax and freight.';
  if (entries.length === 1) {
    const amount =
      limit === 'Check limit'
        ? 'Check the saved limit in Schedules'
        : limit === 'No cap'
          ? 'No cap set'
          : limit + ' per review before tax and freight';
    return {
      ...result,
      answer:
        status + ' · ' + period + (time === '—' ? '' : ' ' + time) + ' · Drafts\n' + amount + '.',
    };
  }
  return {
    ...result,
    answer:
      entries.length + ' ' + (state || 'saved') + ' purchase schedules at this outlet.\n' + scope,
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      title: 'Low-stock purchase limits',
      columns: ['Schedule', 'Time', 'State', 'Per review'],
      rows: entries,
    },
  };
}

function managementRequest(question) {
  if (scheduleListFilter(question)) return true;
  const text = question.toLowerCase().replace(/\s+/g, ' ').trim();
  if (attentionQuery(text)) return true;
  if (
    activityQuestion(text) &&
    !/\b(?:create|new|setup|set up|subscribe|send me|start|add)\b/.test(text)
  )
    return true;
  const saved =
    /\b(?:schedules|scheduled (?:reports?|emails?|alerts?)|recurring (?:reports?|emails?|alerts?)|report subscriptions?)\b/.test(
      text
    );
  const changes =
    /\b(?:stop|pause|suspend|disable|unsubscribe|cancel|remove|delete|resume|restart|edit|change|turn off|turn on|no longer send)\b/.test(
      text
    );
  const withhold = /\b(?:do not|don['’]?t) send\b/.test(text);
  const cadence =
    /\b(?:daily|weekly|monthly|every (?:day|morning|week|month)|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?)\b/.test(
      text
    );
  // "Do not send" can constrain a one-off draft without touching a subscription.
  if (
    withhold &&
    (saved || cadence) &&
    /\b(?:reports?|alerts?|reminders?|emails?|summary|digest)\b/.test(text)
  )
    return true;
  if (
    changes &&
    (saved ||
      /\b(?:schedule|alerts?|reminders?|notifications?)\b/.test(text) ||
      (cadence && /\b(?:reports?|summary|send|sending|emails?|emailing|digest)\b/.test(text)))
  )
    return true;
  return (
    (saved || /\b(?:my|saved|active|paused) (?:alerts?|report schedule|reminders?)\b/.test(text)) &&
    !/\b(?:create|new|setup|set up|subscribe|send me|start|add)\b/.test(text)
  );
}

const activityLabels = new Map([
  ['requested', 'Run requested'],
  ['edited', 'Settings changed'],
  ['paused', 'Paused'],
  ['resumed', 'Resumed'],
  ['no_changes', 'No changes to send'],
  ['failed', 'Preparation failed'],
  ['suspended', 'Retries stopped'],
  ['interrupted', 'Preparation interrupted'],
  ['needs_review', 'Delivery unconfirmed'],
  ['queued', 'Queued'],
  ['sent', 'Sent to provider'],
]);
const reportLabels = new Map([
  ['sales', 'Sales'],
  ['profit', 'Profit'],
  ['low_stock', 'Low stock'],
  ['stock_expiry', 'Expiry'],
]);
function activityQuestion(text) {
  const normalized = text.replace(
    /\b(scheduled|recurring) (?:(?:daily|weekly|monthly|sales|profit|low stock|expiry) )+/gi,
    '$1 '
  );
  return /\b(?:schedule(?:d reports?)? (?:activity|history|timeline|runs?)|(?:report|alert) delivery (?:history|status)|(?:scheduled|recurring) (?:reports?|emails?|alerts?).*\b(?:fail(?:ed|ures?)?|issues?|queued|sent|delivered|history|activity|ran|run|status|timeline)|(?:failed|queued|sent|delivered|history of|status of) (?:my )?(?:scheduled|recurring) (?:reports?|emails?|alerts?))\b/i.test(
    normalized
  );
}

function scheduleView(rows, question, context, matching) {
  const zone =
    typeof context.timezone === 'string' && moment.tz.zone(context.timezone)
      ? context.timezone
      : 'UTC';
  const timestamp = (date) =>
    date instanceof Date && Number.isFinite(+date)
      ? moment(date).tz(zone).format('YYYY-MM-DD HH:mm Z')
      : null;
  const timeline = activityQuestion(question);
  const measured =
    timeline &&
    rows.some((row) => Array.isArray(row.activity) && row.activity.some((event) => event?.usage));
  const filters = new Set();
  const unsent =
    /\b(?:not|never|wasn['’]?t|weren['’]?t|isn['’]?t|aren['’]?t|hasn['’]?t|haven['’]?t) (?:been )?(?:sent|delivered)\b/i.test(
      question
    );
  if (unsent || /\b(?:fail(?:ed|ures?)?|unsuccessful|issues?)\b/i.test(question))
    for (const status of ['failed', 'suspended', 'interrupted', 'needs_review'])
      filters.add(status);
  if (unsent || /\bqueued\b/i.test(question)) filters.add('queued');
  if (!unsent && /\b(?:sent|delivered)\b/i.test(question)) filters.add('sent');
  const period = question
    .toLowerCase()
    .match(/\b(?:today|yesterday|(?:last|this) (?:week|month|year))\b/)?.[0];
  const range =
    timeline &&
    period &&
    require('./ask-posnic.service').dateRange(period.replace('this ', '').replace(' ', '_'), zone);
  const cadenceFilter =
    timeline && question.toLowerCase().match(/\b(?:daily|weekly|monthly)\b/)?.[0];
  const topics = [...reportLabels].filter(([, label]) =>
    question
      .toLowerCase()
      .replace(/low-stock/g, 'low stock')
      .includes(label.toLowerCase())
  );
  const entries = [];
  let omitted = 0;
  for (const [index, row] of rows.entries()) {
    if (matching && !matching.has(row)) continue;
    const label = monitors.get(row.report)?.label || reportLabels.get(row.report) || 'Other report';
    const cadence =
      FREQUENCIES.has(row.frequency) || row.frequency === 'watch' ? row.frequency : 'unknown';
    if (cadenceFilter && cadenceFilter !== cadence) continue;
    if (timeline && topics.length && !topics.some(([key]) => row.report === key)) continue;
    const name =
      (row.stock_target ? require('./ai-assist-product-watch').label(row.stock_target) : label) +
      ' · ' +
      cadence +
      ' #' +
      (index + 1);
    if (!timeline) {
      const phase =
        row.run_phase === 'preparing'
          ? 'Preparing'
          : row.run_phase === 'delivering'
            ? 'Sending'
            : null;
      const status =
        row.last_status === 'needs_review'
          ? 'Delivery unconfirmed'
          : phase ||
            activityLabels.get(row.last_status) ||
            (row.last_status ? 'Unknown' : 'No runs yet');
      const next =
        row.enabled === true && !phase && !['needs_review', 'queued'].includes(row.last_status)
          ? timestamp(row.next_run_at) || 'Unavailable'
          : '—';
      entries.push([
        name,
        row.enabled === true ? 'Enabled' : row.enabled === false ? 'Paused' : 'Unknown',
        status,
        next,
      ]);
      continue;
    }
    if (row.activity != null && !Array.isArray(row.activity)) {
      omitted++;
      continue;
    }
    for (const event of (row.activity || []).slice().reverse()) {
      const at = timestamp(event?.at),
        status = activityLabels.get(event?.status);
      if (!at || !status) {
        omitted++;
        continue;
      }
      if (filters.size && !filters.has(event.status)) continue;
      if (range && (event.at < range.start_date || event.at > range.end_date)) continue;
      const values = [at, name, status];
      if (measured) {
        const { duration_ms: ms, model_calls: calls } = event.usage || {};
        const display = (n) => Number.isSafeInteger(n) && n >= 0;
        values.push(display(ms) ? ms + ' ms' : '—', display(calls) ? String(calls) : '—');
      }
      entries.push({ at: +event.at, values });
    }
  }
  if (timeline) entries.sort((a, b) => b.at - a.at);
  const note = [
    timeline
      ? 'Newest recorded events first. Each schedule retains up to 50 events.'
      : 'Numbers identify schedules in this snapshot.',
    unsent ? 'Showing delivery issues and queued events. Later retries may have succeeded.' : '',
    'Times in ' + zone + '.',
    entries.length > 100 ? 'Showing 100 of ' + entries.length + '.' : '',
    omitted ? 'Some activity records could not be verified.' : '',
    measured
      ? 'Run time includes delivery handoff. Model calls exclude messaging. A dash means no measurement.'
      : '',
    'Queued or sent does not confirm receipt. Check unconfirmed deliveries before retrying.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    version: 1,
    layout: 'visitHistory',
    paginate: true,
    title: timeline
      ? ['Schedule activity', cadenceFilter, period].filter(Boolean).join(' · ')
      : 'Your schedules',
    columns: timeline
      ? ['Recorded', 'Report', 'Event', ...(measured ? ['Run time', 'Model calls'] : [])]
      : ['Report', 'State', 'Latest activity', 'Next run'],
    rows: entries.slice(0, 100).map((entry) => (timeline ? entry.values : entry)),
    note,
  };
}

function attentionSummary(rows, question, context, mode) {
  const zone =
    typeof context.timezone === 'string' && moment.tz.zone(context.timezone)
      ? context.timezone
      : 'UTC';
  const cadence = question.toLowerCase().match(/\b(?:daily|weekly|monthly)\b/)?.[0];
  const topics = [...reportLabels].filter(([, label]) =>
    question
      .toLowerCase()
      .replace(/low-stock/g, 'low stock')
      .includes(label.toLowerCase())
  );
  const matches = [];
  for (const [index, row] of rows.entries()) {
    if (cadence && row.frequency !== cadence) continue;
    if (topics.length && !topics.some(([key]) => key === row.report)) continue;
    const status = row.last_status;
    const retry = ['failed', 'interrupted'].includes(status) && row.enabled === true;
    if (mode === 'retry' && !retry) continue;
    if (['suspended', 'needs_review', 'queued'].includes(mode) && status !== mode) continue;
    let action, priority;
    if (status === 'needs_review') {
      priority = 0;
      action = 'Check delivery with support before resending.';
    } else if (status === 'suspended') {
      priority = 1;
      action = 'Check access and settings before resuming.';
    } else if (
      (mode === 'pending' || mode === 'queued') &&
      ['queued', 'requested'].includes(status)
    ) {
      priority = 3;
      action = 'Wait for the current request before trying again.';
    } else if (retry) {
      priority = 2;
      const date = row.next_run_at;
      action =
        row.run_phase === 'delivering'
          ? 'Sending now'
          : row.run_phase === 'preparing'
            ? 'Preparing now'
            : date instanceof Date && Number.isFinite(+date)
              ? 'Retry due ' + moment(date).tz(zone).format('YYYY-MM-DD HH:mm Z')
              : 'Check the retry time in Settings.';
    } else continue;
    const label = monitors.get(row.report)?.label || reportLabels.get(row.report) || 'Other report';
    const frequency =
      FREQUENCIES.has(row.frequency) || row.frequency === 'watch' ? row.frequency : 'unknown';
    matches.push({
      priority,
      values: [label + ' · ' + frequency + ' #' + (index + 1), activityLabels.get(status), action],
    });
  }
  const title =
    {
      retry: 'Pending retries',
      needs_review: 'Unconfirmed deliveries',
      suspended: 'Retries stopped',
      queued: 'Queued reports',
      pending: 'Pending or unresolved reports',
    }[mode] || 'Reports needing attention';
  const answer = matches.length
    ? title + ' at this outlet · ' + matches.length + '.'
    : 'No matching schedules for “' + title.toLowerCase() + '” at this outlet.';
  return {
    answer: answer + ' No schedules were changed.',
    ...(matches.length
      ? {
          presentation: {
            version: 1,
            layout: 'visitHistory',
            paginate: true,
            title,
            columns: ['Report', 'Latest issue', 'Next step'],
            rows: matches
              .sort((a, b) => a.priority - b.priority)
              .slice(0, 100)
              .map((m) => m.values),
            note:
              'Times in ' +
              zone +
              '. Numbers identify schedules in this snapshot. ' +
              (matches.length > 100 ? 'Showing the first 100. ' : '') +
              'Recovered failures stay in schedule history. Queued messages are still pending.',
          },
        }
      : {}),
  };
}

// Explain the controls without querying a delivery address or assuming
// which subscription the operator means. Commands still use the full manager.
const scheduleControls = [
  [/\b(?:pause|suspend|disable|turn off)\b/, 'Select Pause and confirm to stop future checks.'],
  [/\b(?:resume|restart|turn on)\b/, 'Select Resume and confirm. Missed runs stay skipped.'],
  [/\bdelete\b/, 'Delete → confirm. This cannot be undone.'],
  [
    /\b(?:recipient|destination|email address|phone number|whatsapp number)\b/,
    'Edit → Email or phone → Save schedule.',
    true,
  ],
  [/\b(?:time zone|timezone)\b/, 'Edit → Delivery timezone → Save schedule.', true],
  [/\btime\b(?! zone)/, 'Edit → Time → Save schedule.', true],
];
function managementDirections(question) {
  const text = question.toLowerCase().replace(/\s+/g, ' ').trim();
  if (
    !/^(?:please )?(?:how to|(?:where|how) (?:do|can|should) (?:i|we)) /.test(text) ||
    /\b(?:not|cannot|and|or|then|failed|why|missing|history|retry|retries|without|except|wrong|instead|unconfirmed|queued)\b/.test(
      text
    ) ||
    !managementRequest(text)
  )
    return null;
  const matches = scheduleControls.filter(([pattern]) => pattern.test(text));
  if (matches.length !== 1) return null;
  const [, instruction, edit = false] = matches[0];
  if (edit !== /\b(?:change|update|edit)\b/.test(text)) return null;
  return instruction;
}

// Keep delivery data out of chat history. Each turn reloads the owner's
// schedules for this outlet, even when the question refers to a prior reply.
function reminderQuestion(question) {
  const q = question
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  if (
    /^(?:why (?:didn['’]?t|did not|hasn['’]?t|has not) (?:my|the) (?:payment )?reminder (?:run|send|go out)|(?:show|check) (?:my |the )?(?:payment )?reminder status)$/.test(
      q
    )
  )
    return 'status';
  if (/^when (?:will|does) my (?:payment )?reminder run next$/.test(q)) return 'next';
}
function reminderFollowUp(question) {
  const q = question
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  if (/^(?:show (?:me )?(?:the )?last (?:attempt|run)|when did it last run)$/.test(q))
    return 'last';
  if (/^(?:show (?:me )?(?:the )?next run(?: date| time)?|when (?:does|will) it run next)$/.test(q))
    return 'next';
  if (/^(?:which|what) (?:integration|provider|channel) failed$/.test(q)) return 'provider';
  if (/^retry (?:(?:only|just) )?(?:the )?failed recipients?$/.test(q)) return 'retry';
  if (/^was (?:a )?duplicate (?:notification|message|reminder) prevented$/.test(q))
    return 'duplicate';
}

async function reminderStatus(context, topic) {
  const rows = (
    await list(context, true, {
      _id: 0,
      report: 1,
      enabled: 1,
      last_status: 1,
      last_run_at: 1,
      'activity.at': 1,
      'activity.status': 1,
      next_run_at: 1,
      run_phase: 1,
    })
  ).filter((row) => row.report === 'payment_reminders');
  if (!rows.length) return 'No payment reminder schedules found for you at this outlet.';
  if (rows.length !== 1)
    return 'You have several payment reminder schedules here.\nOpen Manage schedules and choose one to check its activity.';
  const row = rows[0];
  const zone =
    typeof context.timezone === 'string' && moment.tz.zone(context.timezone)
      ? context.timezone
      : 'UTC';
  const time = (date) =>
    date instanceof Date && Number.isFinite(+date)
      ? moment(date).tz(zone).format('YYYY-MM-DD HH:mm Z')
      : null;
  const next = time(row.next_run_at);
  const status = row.last_status;
  const phase =
    row.run_phase === 'preparing' ? 'Preparing' : row.run_phase === 'delivering' ? 'Sending' : null;
  const label =
    status === 'needs_review'
      ? 'Delivery unconfirmed'
      : phase || activityLabels.get(status) || (status ? 'Unknown status' : 'No runs recorded');
  const heading = 'Payment reminder drafts · ' + label + '.';
  if (topic === 'provider')
    return heading + '\nI cannot identify a failed integration from the schedule status.';
  if (topic === 'retry')
    return 'Nothing was retried. These drafts go to your account email only.\nCheck delivery in Manage schedules before requesting another run.';
  if (topic === 'duplicate')
    return heading + '\nI cannot verify duplicate prevention from this status.';
  if (topic === 'last') {
    // Pause, resume and edit events describe settings, not attempts.
    const outcomes = [
      'sent',
      'queued',
      'needs_review',
      'failed',
      'interrupted',
      'suspended',
      'no_changes',
    ];
    if (!outcomes.includes(status) || phase) {
      const attempt =
        Array.isArray(row.activity) &&
        row.activity
          .slice()
          .reverse()
          .find((event) => outcomes.includes(event?.status) && time(event.at));
      if (attempt)
        return (
          'Last recorded outcome · ' +
          activityLabels.get(attempt.status) +
          '.\nRecorded ' +
          time(attempt.at) +
          '.'
        );
    }
    const at = time(row.last_run_at);
    return heading + '\n' + (at ? 'Last recorded run: ' + at + '.' : 'No verified last run time.');
  }
  if (status === 'needs_review') return heading + '\nCheck delivery with support before resending.';
  if (phase) return heading + '\nThe current run is still in progress.';
  if (status === 'queued' || (status === 'sent' && topic !== 'next'))
    return heading + '\nReceipt is unconfirmed. Check your account email before retrying.';
  if (row.enabled === false) return heading + '\nThis schedule is paused. No run is planned.';
  if (row.enabled !== true || !next || status === 'suspended')
    return heading + '\nCheck the schedule and access settings in Manage schedules.';
  return (
    heading +
    '\n' +
    (['failed', 'interrupted'].includes(status) ? 'Retry scheduled for ' : 'Scheduled for ') +
    next +
    '.'
  );
}
async function managementSummary(context, question = '') {
  const instruction = managementDirections(question);
  if (instruction)
    return {
      intent: 'schedule_management',
      answer: 'Manage schedules → your report.\n' + instruction,
      link: '#/settings/ai',
      schedule_owner: { branch_id: context.branchId, user_id: context.userId },
    };
  const filter = scheduleListFilter(question);
  const rows = await list(context, true, {
    _id: 0,
    report: 1,
    frequency: 1,
    enabled: 1,
    last_status: 1,
    next_run_at: 1,
    run_phase: 1,
    stock_target: 1,
    ...(filter?.alerts ? { stock_alert: 1, expiry_alert: 1 } : {}),
    'activity.at': 1,
    'activity.status': 1,
    'activity.usage.duration_ms': 1,
    'activity.usage.model_calls': 1,
  });
  if (filter) {
    const matching = new Set(
      rows.filter(
        (row) =>
          (filter.enabled === null || row.enabled === filter.enabled) &&
          (!filter.alerts ||
            monitors.get(row.report)?.conditional ||
            (row.report === 'low_stock' && row.stock_alert === true) ||
            (row.report === 'stock_expiry' && row.expiry_alert === true))
      )
    );
    const state = filter.enabled === null ? 'saved' : filter.enabled ? 'enabled' : 'paused';
    const type = filter.alerts ? 'alert' : 'schedule';
    const label = type + (matching.size === 1 ? '' : 's');
    const answer =
      'You have ' + (matching.size || 'no') + ' ' + state + ' ' + label + ' at this outlet.';
    return {
      intent: 'schedule_management',
      answer,
      link: '#/settings/ai',
      schedule_owner: { branch_id: context.branchId, user_id: context.userId },
      ...(matching.size ? { presentation: scheduleView(rows, question, context, matching) } : {}),
    };
  }
  const mode = attentionQuery(question);
  if (mode)
    return {
      intent: 'schedule_management',
      ...attentionSummary(rows, question, context, mode),
      link: '#/settings/ai',
      schedule_owner: { branch_id: context.branchId, user_id: context.userId },
    };
  const enabled = rows.filter((row) => row.enabled === true).length;
  const paused = rows.filter((row) => row.enabled === false).length;
  const attention = rows.filter((row) => row.last_status === 'needs_review').length;
  const answer = rows.length
    ? 'Your reports at this outlet · ' +
      enabled +
      ' enabled, ' +
      paused +
      ' paused.' +
      (attention ? ' ' + attention + (attention === 1 ? ' needs review.' : ' need review.') : '') +
      ' Choose a saved report to review or change it. No schedules were changed.'
    : 'You have no saved AI Assist schedules at this outlet.';
  const presentation = rows.length ? scheduleView(rows, question, context) : null;
  const empty = presentation && !presentation.rows.length;
  return {
    intent: 'schedule_management',
    answer: empty ? 'No matching verified events in your saved schedules. ' + answer : answer,
    ...(presentation ? { presentation } : {}),
    link: '#/settings/ai',
    schedule_owner: { branch_id: context.branchId, user_id: context.userId },
  };
}

// Canonicalize a single occurrence per period before both topic and time
// selection. Keep the original question for chat history and follow-ups.
function dailyReportRequest(question) {
  // Require a complete subject and an explicit cadence. A one-off total,
  // filtered report or instruction to stop must never start a new draft.
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const cadence = /\b(?:daily|(?:every|each) (?:day|morning))\b/i;
  if (!cadence.test(text)) return null;
  const subject = text
    .replace(cadence, ' ')
    .replace(/\bat \d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i, ' ')
    .replace(/[, ]+/g, ' ')
    .trim()
    .replace(/^(?:please |can you |could you )/i, '')
    .replace(/^(?:show(?: me)?|tell me|i (?:want|need)|give me|check|review|prepare) /i, '');
  if (
    /^(?:(?:my |our )?yesterday(?:['’]?s)? (?:sales(?: report| summary)?|business summary)|how much (?:i|we) sold yesterday|how business was yesterday|how yesterday went)$/i.test(
      subject
    )
  )
    return 'sales';
  if (/^(?:my |our |the )?low[- ](?:stock|inventory)(?: items| report| list)?$/i.test(subject))
    return 'low_stock';
  return null;
}
function deliveryRequest(question) {
  return question
    .replace(/\bonce\s+(?:a|per|every|each)\s+(day|week|month)\b/gi, 'every $1')
    .replace(/\bforward\s+me\b/gi, 'send me');
}

// Normalize only requests for future notifications. Leave one-off questions
// about current stock and past movements on the reporting path.
// Only unqualified increases can use the outlet-wide supplier report.
function supplierIncrease(condition) {
  return /^(?:(?:my|our) )?(?:(?:suppliers?|vendors?) (?:(?:start|starts) charging (?:me |us )?more|charge(?:s)? (?:me |us )?more|raise(?:s)? (?:their )?prices?)|(?:purchase|buying) (?:costs?|prices?) (?:go(?:es)? up|rises?|increases?))[.!?]?$/i.test(
    condition
  );
}

function alertCondition(question) {
  const match =
    /^(?:(?:please|can you|could you|would you) )*(?:(?:let me know|warn me|alert me|notify me|email me) (?:if|when|whenever)|tell me (?:if|when|whenever)) (.+)$/i.exec(
      question.trim().replace(/\s+/g, ' ')
    );
  if (
    !match ||
    (/\bemail me\b/i.test(question) && !monitors.get('sales_drop').matches(match[1])) ||
    (/\b(?:alert|notify) me\b/i.test(question) && !supplierIncrease(match[1])) ||
    (/\btell me if\b/i.test(question) &&
      !supplierIncrease(match[1]) &&
      !/\b(?:go(?:es)?|runs?|sells?) (?:out of stock|out)\b/i.test(match[1])) ||
    /\b(?:did|was|were|has|have|had|ran|sold|yesterday|last|already|now|today|currently|never|not|don['’]t|cancel|stop|disable)\b/i.test(
      match[1]
    )
  )
    return null;
  if (
    /\blet me know if\b/i.test(question) &&
    /\b(?:is|are) (?:out of stock|sold out|low)\b/i.test(match[1])
  )
    return null;
  return match[1];
}

function alertRequest(question) {
  const condition = alertCondition(question);
  if (!condition) return question;
  if (supplierIncrease(condition)) return 'alert me when supplier prices increase';
  return (
    'alert me when ' +
    condition
      .replace(/\b(?:suppliers?|vendors?) rates?\b/i, 'supplier prices')
      .replace(
        /\b(?:we|i) sell(?: (?:anything|something))? (?=below (?:purchase )?cost|at (?:a )?loss)/i,
        'we sell products '
      )
      .replace(/\b(?:till|register|drawer) (?:is|comes up) short\b/i, 'register shortage')
      .replace(/\b(?:sell|sells) out\b/i, 'goes out of stock')
  );
}

// Inventory monitoring cannot be restricted to a named product.
function filteredInventory(question) {
  const condition = /\b(?:when|whenever|if) (.+)/i.exec(question);
  if (!condition) return false;
  const words = condition[1]
    .replace(
      /\b(?:out[- ]of[- ]stock|stock[- ]?outs?|sold[- ]out|(?:runs?|running|ran) out|(?:hits?|reaches?|falls to) zero)\b/gi,
      ' '
    )
    .replace(
      /\b(?:low[- ](?:stock|inventory)|(?:products?|items?|stock|inventory) (?:is |are |runs? |goes? |gets? |falls? )?(?:running )?low|reorder (?:point|level)s?)\b/gi,
      ' '
    )
    .replace(
      /\b(?:about to |going to )?(?:expir(?:ing|es?|y|ation)|best[ -]before|use[ -]by)(?: (?:dates?|within|in|next|the|\d+|days?))*\b/gi,
      ' '
    )
    .replace(/\bat \d{1,2}(?::\d\d)? *(?:am|pm)?\b/gi, ' ')
    .replace(
      /\b(?:we|i|any|anything|something|an?|all|of|the|our|my|this|tracked|products?|items?|stock|inventory|is|are|goes|go|gets?|becomes?|completely|in|store|outlet|shop|branch|daily|weekly|monthly|every|each|day|week|month|morning|evening|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|please)\b/gi,
      ' '
    );
  return /[\p{L}\p{N}]/u.test(words);
}

// Recognize a recurring task whether the cadence comes before or after the
// subject. Keep the clock and cadence for the normal schedule validators.
// Match the entire remaining request so we never drop a filter or recipient.
function recurringTask(question) {
  const text = deliveryRequest(question)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
  // Watch requests name a future event rather than a delivery day.
  const event = text.replace(/^(?:please |can you |could you )/i, '');
  if (
    /^(?:let me know|warn me|alert me|notify me|tell me) as soon as (?:an? |any )?(?:item|product|items|products) (?:runs? out(?: of stock)?|go(?:es)? out of stock|sells? out)$/i.test(
      event
    )
  )
    return 'alert me whenever a product goes out of stock';
  // Keep the same trigger when the speaker puts the action before the condition.
  // Preserve trailing limits for proposalBudget rather than normalizing them away.
  const shortage = /^(?:when|whenever|as soon as) (?:stock|inventory) (?:runs?|gets?|is) low$/i;
  const proposal =
    /^(?:please )?(?:automatically )?(?:prepare|draft) (?:a |the )?(?:purchase orders?|supplier orders?)(?: for me)?$/i;
  const eventFirst = /^(.+? low),? (.+)$/i.exec(event);
  if (eventFirst && shortage.test(eventFirst[1]) && proposal.test(eventFirst[2]))
    return 'prepare purchase orders whenever stock runs low';
  const actionFirst = /^(.+?),? ((?:when|whenever|as soon as) .+? low)( .+)?$/i.exec(event);
  if (actionFirst && proposal.test(actionFirst[1]) && shortage.test(actionFirst[2]))
    return (
      'prepare purchase orders whenever stock runs low' +
      (actionFirst[3] || '').replace(/^ for me\b/i, '')
    );
  const cadence =
    /\b(?:daily|weekly|monthly|(?:every|each) (?:day|morning|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/gi;
  const times = text.match(cadence);
  if (times?.length !== 1) return;
  const clock = /\bat \d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i;
  const timing = [times[0], text.match(clock)?.[0]].filter(Boolean).join(' ');
  const subject = text
    .replace(cadence, ' ')
    .replace(clock, ' ')
    .replace(/[, ]+/g, ' ')
    .trim()
    .replace(/^(?:please |can you |could you )/i, '');
  if (
    /^(?:check(?: for)?|list|show(?: me)?|review|find|identify|report on|send(?: me)?|email(?: me)?|monitor|schedule) (?:(?:my|our|the) )?slow[ -](?:moving|selling) (?:stock|inventory|items|products)$/i.test(
      subject
    )
  )
    return 'review slow-moving stock ' + timing;
  if (
    /^(?:compare|review) (?:(?:my|our|the|assigned|all) )?(?:outlets|branches|locations|shops|stores)$/i.test(
      subject
    )
  )
    return 'compare branch performance ' + timing;
  if (/^(?:get|have) (?:my |the )?(?:payment|overdue invoice) reminders? ready$/i.test(subject))
    return 'prepare payment reminders ' + timing;
  if (
    /^(?:tell me|show me|check|list) (?:which |what )?(?:items|products) (?:will expire soon|are expiring soon|are close to expiry)$/i.test(
      subject
    )
  )
    return 'monitor products approaching expiry ' + timing;
  if (
    /^(?:tell me|let me know|warn me|notify me) if (?:we |i )?(?:sold|sell) (?:anything|items|products) (?:below (?:purchase )?cost|at a loss)$/i.test(
      subject
    )
  )
    return 'monitor products sold at a loss ' + timing;
  if (
    /^(?:tell me|let me know|warn me|notify me) if (?:there is|there['’]s|we have) (?:a )?(?:cash )?(?:shortage|difference|discrepancy) in (?:the |my |our )?(?:till|register|cash drawer)$/i.test(
      subject
    )
  )
    return 'monitor cash register discrepancies ' + timing;
  if (
    /^(?:keep an eye on|monitor|check) (?:my |our |the )?(?:inventory|stock) and (?:tell|show) me what to reorder$/i.test(
      subject
    )
  )
    return 'prepare low stock purchase orders ' + timing;
}

function recurringReview(question) {
  if (recurringTask(question) || scheduledReviewScope(question)) return true;
  return (
    /\b(?:check|compare|review)\b/i.test(question) &&
    /\b(?:daily|weekly|monthly|(?:every|each) (?:day|morning|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i.test(
      deliveryRequest(question)
    )
  );
}

// A weekday alone is not permission to collapse a longer interval to weekly.
const unsupportedInterval =
  /\b(?:bi[ -]?(?:weekly|monthly)|fortnightly|quarterly|twice|alternate|alternating|(?:every|each|once (?:a|per))\s+(?:other|second|third|fourth|fifth|[0-9]+(?:st|nd|rd|th)?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|few|couple of)\s+(?:days?|weeks?|months?|years?|sundays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?))\b/i;

// A cap covers one proposal across suppliers, before tax and freight.
// Check the full request before extracting the amount so "monthly budget"
// cannot turn into a monthly schedule with a fresh cap for each review.
const budgetCurrencies = new Set(Intl.supportedValuesOf('currency'));
function proposalBudget(question) {
  const { spokenAmount } = require('./ai-assist-spoken-amount');
  // Consume the complete spoken amount. A word we cannot price must not
  // leave a replenishment schedule without the requested spending limit.
  const text = question
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(?:ceiling of|at most|not above|no higher than|capped at)\s+/gi, 'up to ')
    .replace(
      /\b(budget(?: of)?|limit(?: of)?|cap(?: of)?|max(?:imum)?(?: of)?|no more than|up to|within|under) ([a-z][a-z -]*?)(?= (?:at \d|per review\b)|[?!.]?$)/gi,
      (phrase, marker, words) => {
        const parsed = spokenAmount(words);
        return parsed ? marker + ' ' + parsed.amount + (parsed.rupees ? ' rupees' : '') : phrase;
      }
    );
  const allowance =
    /\b(?:daily|weekly|monthly|yearly|annual|per[- ](?:day|week|month)) (?:budget|limit|cap|maximum)\b/i;
  const separate =
    /\b(?:per(?! review\b)|each(?! (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|night|day|week|month)\b)|apiece|for every (?:supplier|order|vendor|po|item)|(?:supplier|vendor|order|item|branch)[- ]wise)\b/i;
  const extras =
    /\b(?:(?:including|includes?|incl\.?|plus|with|after) (?:all )?(?:delivery|shipping|transport|freight|tax(?:es)?|gst|vat)|(?:tax|gst|vat|freight|shipping|delivery)[- ](?:included|inclusive))\b/i;
  // A proposal covers the whole outlet, with one pre-tax merchandise cap.
  // A narrower scope or a different accounting period cannot be dropped.
  const qualified =
    /\b(?:from|for (?!low[- ](?:stock|inventory)\b|suppliers?\b|review\b|this (?:outlet|branch)\b)|a (?:day|week|month|year)|inclusive of|delivered|including|packaging|handling|landed cost)\b/i;
  if (allowance.test(text) || separate.test(text) || extras.test(text) || qualified.test(text))
    return null;
  const limit =
    /\b(?:budget(?: of)?|limit(?: of)?|cap(?: of)?|max(?:imum)?(?: of)?|no more than|up to|within|under)\s*([a-z]{3}|₹|[$€£]|rs\.?)?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(rupees?|rs\.?|dollars?|euros?|pounds?|inr|usd|eur|gbp))?(?=\s|[?!.]?$)/i.exec(
      text
    );
  // A comma in 1,000 is not a choice of two delivery times.
  const clockQuestion = limit ? text.replace(limit[0], ' ') : text;
  const rest = clockQuestion.replace(/\bat\s+\d{1,2}(?::\d\d)?\s*(am|pm)?\b/i, '');
  if (
    /\b(?:submit|confirm|place|purchase automatically|pay|whatsapp|text|sms|immediately|named|for supplier|for vendor|for sku|specific|custom|category|brands?|products? called|real time|hourly|send to|to suppliers?|to vendors?|budget|limit|cap|max|maximum|except|only|under|below|excluding|all outlets|all branches|transfer|adjust|discard|delete|spend|buy|thousand|lakh|million|k|rs|rupees?|dollars?|euros?|pounds?)\b|[\d@₹$%€£]/i.test(
      rest
    )
  )
    return null;
  if (
    /\b(?:up to|within|no more than|at most|less than|hundred|lakhs?|crores?|paise|or)\b/i.test(
      rest
    )
  )
    return null;
  // Catch number words left behind by an unfamiliar limit expression.
  // A request without an amount is still valid when no limit was mentioned.
  if (
    /\b(?:ceiling|capped|tops|grand|half|quarter)\b/i.test(rest) ||
    rest.split(/[^a-z]+/i).some((word) => word && spokenAmount(word))
  )
    return null;
  if (!limit) return { clockQuestion };
  // A numeric prefix alone is not a usable cap when an additional
  // amount or fraction follows it ("500 and fifty", "500 and a half").
  const tail = text.slice(limit.index + limit[0].length).trim();
  if (/^(?:and (?!at\b)|plus\b|minus\b|point\b|half\b|a (?:half|quarter)\b)/i.test(tail))
    return null;
  const [, prefix, amount, suffix] = limit;
  if (prefix && suffix) return null;
  const next = /^\s*([a-z]{3})\b/i.exec(text.slice(limit.index + limit[0].length));
  if (next && budgetCurrencies.has(next[1].toUpperCase())) return null;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d\d)*,\d{3})(?:\.\d+)?$/.test(amount)) return null;
  const labels = { rupee: 'INR', dollar: 'USD', euro: 'EUR', pound: 'GBP', rs: 'INR' };
  const unit = suffix?.toLowerCase().replace(/\.$/, '');
  const code = unit && (labels[unit] || labels[unit.replace(/s$/, '')] || unit.toUpperCase());
  return { clockQuestion, cap: (prefix || code || '') + amount.replaceAll(',', '') };
}

// These reports rank the entire outlet. An unsupported filter must not
// silently turn into a broader draft or a one-time stock report.
function scheduledReviewScope(question) {
  const text = deliveryRequest(question)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
  if (
    !unsupportedInterval.test(text) &&
    !/\b(?:daily|weekly|monthly|(?:every|each) (?:day|week|month|morning|afternoon|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|quarterly|fortnightly|schedule|automatically|monitor)\b/i.test(
      text
    )
  )
    return;
  if (
    /\b(?:stop|cancel|disable|pause|remove|unsubscribe|delete|never|don.t|do not|change|edit)\b/i.test(
      text
    )
  )
    return;
  if (
    /\b(?:outlets|branches|locations|stores|shops)\b/i.test(text) &&
    /\b(?:compare|review|performance|sales)\b/i.test(text) &&
    /\b(?:except|excluding|exclude|without|only|but not|apart from|other than)\b/i.test(text)
  )
    return {
      clarification:
        'Scheduled branch comparisons cover all your assigned outlets. Remove the outlet filter to review a schedule.',
    };
  // A recurring quantity lookup is not a product name or a threshold alert.
  if (
    /\b(?:check|show(?: me)?|send(?: me)?|report|monitor|track) (?:the )?(?:stock|inventory|quantity)(?: level)? (?:of|for) \S/i.test(
      text
    )
  )
    return {
      clarification:
        'Scheduled stock reports cannot cover just one item. For a daily alert, tell me the item and the minimum quantity.',
    };
  const inventory = ['dormant_stock', 'clearance_review', 'slow_items'].filter((key) =>
    monitors.get(key).matches(text)
  );
  if (!inventory.length) return;
  if (unsupportedInterval.test(text))
    return {
      clarification:
        'Choose daily, weekly or monthly delivery. I can’t schedule skipped weeks or custom intervals.',
    };
  const subject = text
    .replace(
      /\b(?:daily|weekly|monthly|(?:every|each) (?:day|morning|afternoon|evening|night|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i,
      ' '
    )
    .replace(/\bat \d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i, ' ')
    .replace(/[, ]+/g, ' ')
    .trim()
    .replace(/^(?:(?:please|can you|could you|automatically) )*/i, '')
    .replace(
      /^(?:check(?: for)?|prepare|review|monitor|track|list|show(?: me)?|email(?: me)?|send(?: me)?|find|identify|recommend|suggest|schedule|report on) /i,
      ''
    )
    .replace(/^(?:an? |my |our |the )?(?:report (?:on|of) )?/i, '');
  if (
    inventory.length === 1 &&
    /^(?:dead[- ]stock|dormant (?:stock|inventory)|unsold (?:items|products|stock)|slow[ -](?:moving|selling) (?:stock|inventory|items|products)|clearance (?:promotions?|recommendations?|ideas?|opportunities|review))(?: report| list| review)?$/i.test(
      subject
    )
  )
    return;
  return {
    clarification:
      'Scheduled inventory reviews cover all eligible products in this outlet. Choose one report without extra filters.',
  };
}

function weekdayIndex(label) {
  const word = label
    .toLowerCase()
    .replace(/^tues$/, 'tue')
    .replace(/^thurs?$/, 'thu');
  return days.findIndex(
    (name) => name === word || name + 's' === word || name.slice(0, 3) === word
  );
}

// Only expand a weekday in a recurrence clause. A product name or recipient
// elsewhere in the request must keep its original spelling.
function normalizeWeeklyTiming(question) {
  return question
    .replace(
      /\b((?:every|each)(?: week)?|weekly)((?: on)?\s+)([a-z]+)\b\.?((?:\s*(?:,|&|\/|-|and\b|or\b|to\b)\s*[a-z]+\b\.?)*)/gi,
      (match, cadence, gap, label, rest) => {
        const index = weekdayIndex(label);
        if (index < 0) return match;
        const more = rest.replace(
          /\b[a-z]+\b\.?/gi,
          (word) => days[weekdayIndex(word.replace(/\.$/, ''))] || word
        );
        return cadence + gap + days[index] + more;
      }
    )
    .replace(
      /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?,?\s+(?:at\s+)?(\d{1,2}(?::\d\d)?\s*[ap]\.?\s*m\b\.?|\d{1,2}:\d\d\b|noon\b|midnight\b)/gi,
      (_, day, clock) => day + ' at ' + clock.replace(/([ap])\.?\s*m\.?$/i, '$1m')
    );
}

function statementScopeIssue() {
  return {
    reviewScopeIssue: true,
    clarification:
      'Scheduled sales and profit reports cover the whole active outlet. Switch outlets or remove the filter before scheduling.',
  };
}

// A scheduled statement runs for the active outlet. Preserve time and
// cadence phrases, but never drop a named outlet or tender from a draft.
function filteredStatement(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(
      /\b(?:for|from) (?:yesterday(?:['’]?s)?|(?:the )?(?:last|previous) (?:day|week|month))\b/gi,
      ' '
    )
    .replace(
      /\b(?:at|by) (?:(?:\d{1,2}(?::\d{1,2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) *(?:am|pm)?|noon|midnight)\b/gi,
      ' '
    )
    .replace(/\bin the (?:morning|afternoon|evening)\b/gi, ' ');
  return (
    /\b(?:outlets?|branches|branch|stores?|locations?|shops?|only|excluding|except|cash|card|upi|cashier|department|category|sku|supplier|employee|product|customer|seller)\b/i.test(
      text
    ) || /\b(?:for|from|at|in|by) +[\p{L}\d]/iu.test(text)
  );
}

function setupFromQuestion(question) {
  question = normalizeWeeklyTiming(question)
    .replace(
      /\bevery\s*day\s+morning\s+(\d{1,2}(?::\d\d)?)\b(?!:|\s*(?:am|pm)\b)/i,
      'every morning at $1'
    )
    .replace(/\bevery\s*day\s+morning\b/i, 'every morning');
  if (
    /\b(?:daily|weekly|monthly|schedule|every|each|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?)\b/i.test(
      question
    ) &&
    /\b(?:sales|profit|business summary)\b/i.test(question) &&
    /\b(?:send|email|schedule|deliver|forward)\b/i.test(question) &&
    !/\b(?:compare|comparison|performance|branches|outlets|monitor|alerts?|stop|cancel|never|don.t|do not)\b/i.test(
      question
    )
  ) {
    question = question.replace(
      /\b(?:for|at|in|from) (?:this|the current|the active) (?:branch|outlet|store|shop)(?=[.!?,]*$| +(?:daily|weekly|monthly|at|every|each|on)\b)/gi,
      ''
    );
    if (/\b(?:for|from|in|at) +(?:\w+ +)?(?:branch|outlet|store|shop)\b/i.test(question))
      return statementScopeIssue();
  }
  const scopeIssue = scheduledReviewScope(question);
  if (scopeIssue) return { ...scopeIssue, reviewScopeIssue: true };
  const recurring = recurringTask(question);
  question = recurring || question;
  const namedStockout = require('./ai-assist-product-watch').stockoutTarget(question);
  if (namedStockout) return namedStockout;
  const watch = require('./ai-assist-product-watch').parse(question);
  if (watch) {
    if (watch.clarification) return watch;
    const clock = deliveryClock(watch.clock, 'daily', []);
    if (clock.clarification) return clock;
    return {
      report: 'low_stock',
      frequency: 'daily',
      stock_alert: true,
      ...clock,
      stock_target: {
        term: watch.term,
        below: watch.below,
        ...(watch.inclusive ? { inclusive: true } : {}),
      },
    };
  }
  question = deliveryRequest(alertRequest(question));
  const expiry = /\b(?:expir(?:ing|es?|y|ation)|best[ -]before|use[ -]by)\b/i.test(question);
  const topics = [...monitors].filter(([, definition]) => definition.matches(question));
  if (!recurring && topics.some(([key]) => key === 'slow_items')) return null;
  const manage =
    /\b(?:manage|take care of|stay on top of|maintain|handle|replenish|restock|automate)\b/i.test(
      question
    ) &&
    /\b(?:stock|inventory|restocking|replenishment)\b/i.test(question) &&
    /\b(?:automatic\w*|automate|daily|weekly|monthly|every (?:day|week|month|morning)|on autopilot)\b/i.test(
      question
    );
  if (
    manage &&
    !topics.length &&
    !expiry &&
    !/\b(?:sales|profit|payments?|customers?|reports?|alerts?)\b/i.test(question)
  ) {
    if (
      /\b(?:do not|don.t|never|stop|cancel|disable|delete|remove|unsubscribe|how|why|explain)\b/i.test(
        question
      )
    )
      return null;
    topics.push(['replenishment', monitors.get('replenishment')]);
  }
  const replenishment = topics.some(([key]) => key === 'replenishment');
  const lowStock =
    /\b(?:low[- ](?:stock|inventory)|(?:stock|inventory) (?:is |runs? |gets? |falls? |goes? )?low|reorder (?:point|level)s?|(?:products?|items?|stock|inventory) (?:are |is )?running low|(?:stock|inventory) (?:falls? |drops? )?(?:below|under))\b/i.test(
      question
    );
  const dailyReport = dailyReportRequest(question);
  const monitor =
    (expiry || lowStock || topics.length) &&
    /\b(?:monitor|track|watch|alert|remind|notify|keep an eye on)\b/i.test(question);
  const reversals = topics.some(([, topic]) => topic.privateReversals);
  if (reversals) {
    if (
      /\b(?:stop|disable|delete|remove|cancel|unsubscribe|never|don.t|do not|how|why|explain)\b/i.test(
        question
      )
    )
      return null;
    const filters = question.replace(/\bat\s+\d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i, '');
    if (
      (monitor || /\b(?:schedule|send|email|daily|weekly|monthly|every)\b/i.test(question)) &&
      (topics.length > 1 ||
        expiry ||
        /[@\d₹%$]|\b(?:text|whatsapp|sms|cash|only|above|over|under|below|except|excluding|card|upi|per sale|immediately|instant\w*|real[ -]time|hourly|each time|whenever|every time|as soon as|outlets|branches|employees?|cashiers?|yesterday|today|last week|last month|to (?!me\b|my (?:account|email)\b))/i.test(
          filters
        ))
    )
      return {
        clarification:
          'Choose a daily, weekly or monthly review for this outlet without filters. Alerts go only to your account email.',
      };
  }
  const businessAlerts = topics.some(([key]) => key === 'business_alerts');
  if (
    businessAlerts &&
    /\b(?:cancel|stop|disable|delete|remove|change|edit|unsubscribe|never|don.t|do not)\b/i.test(
      question
    )
  )
    return null;
  if (
    businessAlerts &&
    (topics.length > 1 ||
      expiry ||
      /@|[%₹$]|\b(?:text|sms|whatsapp|specific|named|only|except|excluding|every time|immediately|instant\w*|real[ -]time|hourly|all outlets|all branches|to (?!me\b|my (?:account|email)\b))/i.test(
        question
      ))
  )
    return {
      clarification:
        'Choose a daily, weekly or monthly check for this outlet without filters. ' +
        alerts.summary,
    };
  const review = topics.some(([, topic]) => topic.privateFinancial);
  if (
    review &&
    !businessAlerts &&
    (!(
      topics.some(([key]) => key === 'business_health')
        ? require('./ai-assist-business-health')
        : require('./ai-assist-business-review')
    ).supported(question) ||
      /@|\b(?:text|whatsapp|sms)\b/i.test(question))
  )
    return {
      clarification:
        'Choose an unfiltered financial review for this outlet, delivered only to your account email.',
    };
  const staff = topics.some(([, topic]) => topic.privateStaff);
  const recommendations =
    (reversals && /\b(?:daily|weekly|monthly|every|each)\b/i.test(question)) ||
    staff ||
    (topics.some(([, topic]) => topic.assignedOutlets) && recurringReview(question)) ||
    review ||
    replenishment ||
    (topics.some(([, topic]) => topic.inventory || topic.assignedOutlets) &&
      /\b(?:automatically|recommend\w*|identify|review|suggest\w*|find|list|show)\b/i.test(
        question
      ) &&
      !/\b(?:create|apply|activate|publish|launch)\b/i.test(question));
  if (
    (!monitor &&
      !dailyReport &&
      !recommendations &&
      !require('./ai-assist-profit-statement').recurring(question) &&
      !/\b(prepare|send|email|text|schedule|subscribe|deliver|receive|whatsapp)\b/i.test(
        question
      )) ||
    /\b(cancel|stop|disable|delete|remove|change|edit|unsubscribe|never|don.t|do not)\b/i.test(
      question
    )
  )
    return null;
  if (
    unsupportedInterval.test(question) &&
    (topics.length ||
      lowStock ||
      expiry ||
      require('./ai-assist-profit-statement').matches(question) ||
      /\b(?:sales|business summary|profit|income statement)\b/i.test(question))
  )
    return {
      clarification:
        'Choose daily, weekly or monthly delivery. I can’t schedule skipped weeks or custom intervals.',
    };
  const weekdays = days.filter((day) => new RegExp('\\b' + day + 's?\\b', 'i').test(question));
  const weekday = days.indexOf(weekdays[0]);
  let frequency;
  if ((review || reversals) && /\beach (week|month|day)\b/i.test(question))
    frequency = { day: 'daily', week: 'weekly', month: 'monthly' }[
      question.match(/\beach (week|month|day)\b/i)[1].toLowerCase()
    ];
  else if (/\b(monthly|every month|each month)\b/i.test(question)) frequency = 'monthly';
  else if (/\b(weekly|every week|each week)\b/i.test(question) || weekday >= 0)
    frequency = 'weekly';
  else if (
    /\b(daily|(?:every|each) (?:day|morning|afternoon|evening|night)|weekdays?|weekends?)\b/i.test(
      question
    )
  )
    frequency = 'daily';
  const stockout = topics.length === 1 && topics[0][0] === 'stockout_alert' && !expiry;
  if (stockout && !frequency && monitor && weekday < 0) frequency = 'watch';
  if (replenishment) {
    const scope = question
      .replace(/\bin (?:the )?(?:morning|afternoon|evening)\b/gi, '')
      .replace(
        /\b(?:at|in|for) (?:this|the current|the active) (?:outlet|branch|store|shop)\b/gi,
        ''
      );
    if (
      /\b(?:stores?|shops?|branches|branch|outlets?|locations?|in|at (?!\d|noon\b|midnight\b|most\b))\b/i.test(
        scope.replace(/\bcapped at\b/gi, '')
      )
    )
      return {
        clarification:
          'Low-stock proposals cover the current outlet. Switch to the intended outlet before setting up a review.',
        reviewScopeIssue: true,
      };
  }
  if (replenishment && !frequency && /\bwhenever\b/i.test(question)) {
    if (/\bat\s+\d|\b(?:morning|evening|noon|midnight)\b/i.test(question))
      return {
        clarification: 'Choose a daily time or check for new shortages about once a minute.',
      };
    frequency = 'watch';
  }
  if (
    !frequency &&
    replenishment &&
    (manage || /\b(?:automatically|whenever|schedule)\b/i.test(question))
  )
    frequency = 'daily';
  if (!frequency && (monitor || businessAlerts)) frequency = 'daily';
  if (!frequency) return null;
  let cap;
  if (
    frequency === 'weekly' &&
    /\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?,?\s+\d{1,2}[.!?]*$/i.test(
      question.trim()
    )
  )
    return chooseDeliveryTime();
  let clockQuestion = question;
  if (replenishment) {
    const budget = proposalBudget(question);
    if (!budget)
      return {
        clarification:
          'I can prepare low-stock proposals for this outlet with one limit per review, before tax and freight.\nUse one amount in the outlet currency. Suppliers are never contacted.',
      };
    ({ cap, clockQuestion } = budget);
    // A watch must not silently discard a second condition after the trigger.
    // The budget parser already removed the amount and currency, if present.
    if (frequency === 'watch') {
      const tail = /\bwhenever (?:stock|inventory) (?:is|runs?|gets?) low\b(.*)$/i.exec(
        clockQuestion
      )?.[1];
      const extra = (tail || '')
        .replace(/[?.!]+$/, '')
        .trim()
        .replace(/\s+/g, ' ');
      const budgetWords = cap && /^(?:with(?: a)?|a)?(?: ?per review)?$/i.test(extra);
      if (extra && !budgetWords && !/^(?:at|in|for) this (?:outlet|branch)$/i.test(extra))
        return {
          clarification:
            'I can watch the whole outlet for new shortages. Remove the extra condition or specify one spending limit per review.',
        };
    }
  }
  let report;
  const openTills = topics.some(([key]) => key === 'stale_registers');
  let staleHours;
  if (openTills) {
    // reviewHours validates both the duration and any leftover time filters.
    staleHours = require('./ai-assist-registers').reviewHours(question);
    if (
      !staleHours ||
      /\b(?:close|automatically|instant\w*|hourly|only|specific|all outlets|all branches)\b/i.test(
        question
      )
    )
      return {
        clarification:
          'I can check this outlet for tills open for 1 to 168 whole hours and flag invalid timestamps. Choose daily, weekly or monthly monitoring. Tills stay open for the cashier to review.',
      };
  }
  if (monitor && expiry && !topics.length && filteredInventory(question))
    return {
      clarification:
        'Scheduled stock checks cover all tracked items in this outlet. I can’t filter an alert to a single product or another outlet.',
    };
  if (lowStock && !topics.length && !expiry) {
    const rest = question.replace(/\bat\s+\d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i, '');
    if (
      (monitor && filteredInventory(question)) ||
      /\d|[%₹$@]|\b(?:immediately|instant\w*|real[ -]time|hourly|all (?:branches|outlets)|except|excluding|specific|only|category|sku|supplier|sales|profit)\b/i.test(
        rest
      )
    )
      return {
        stock_guide: 'low',
        clarification:
          'Low-stock checks cover all tracked products in this outlet at their saved reorder levels.\nSet each product’s reorder level in Items, then choose daily, weekly or monthly checks.',
      };
  }
  if (
    staff &&
    /@|\b(?:sms|text|whatsapp|named|specific|except|excluding|only|all outlets|all branches|to (?!me\b|my (?:account|email)\b))/.test(
      question.toLowerCase()
    )
  )
    return {
      clarification:
        'Employee activity reviews cover the current outlet and go only to your account email. Remove recipients and extra filters.',
    };
  if (
    topics.some(([, topic]) => topic.ownerOnly) &&
    /\b(?:text|sms|whatsapp|contact|named|specific|suppliers?|vendors?|payables?|per invoice|each invoice|to (?:my |our |the )?(?:clients?|customers?|buyers?))\b|@/i.test(
      question
    )
  )
    return {
      clarification:
        'Customer reports can go only to your account email. You can review outstanding balances or overdue reminder drafts there. Customers are never contacted.',
    };
  if (
    topics.some(([, topic]) => topic.assignedOutlets) &&
    /\b(?:profit|expenses?|costs?|targets?|margin|named|specific|text|sms|whatsapp|products?|employees?|staff|cashiers?|my branch|this (?:outlet|branch)|branch \d+)\b|@/i.test(
      question
    )
  )
    return {
      clarification:
        'This review covers recorded sales in all your assigned branches. It goes only to your account email. Choose a daily, weekly or monthly sales comparison.',
    };
  let decline;
  if (topics.length === 1 && topics[0][0] === 'sales_drop' && !expiry) {
    // Anchor words to the decline phrase so an unsupported fraction or
    // compound amount cannot be reduced to its last number.
    const thresholdText = question
      .replace(/\bper cent\b/gi, 'percent')
      .replace(
        /\b(by|of|at least|drops?|falls?|decreases?|declines?|down)\s+(?!(?:by|of|at)\b)([a-z]+(?:[ -][a-z]+)?)\s*(?:%|percent\b)/gi,
        (phrase, prefix, words) => {
          const n = declineAmount(words.toLowerCase());
          return n ? prefix + ' ' + n + '%' : phrase;
        }
      );
    const percentages = [...thresholdText.matchAll(/(\d+)\s*(?:%|percent\b)/gi)];
    const rest = thresholdText
      .replace(/\bwhenever\b/gi, '')
      .replace(/\bat\s+\d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/gi, '')
      .replace(/\d+\s*(?:%|percent\b)/gi, '');
    decline = percentages.length ? Number(percentages[0][1]) : 20;
    if (
      /[+.-]\s*\d+\s*(?:%|percent\b)/i.test(thresholdText) ||
      percentages.length > 1 ||
      decline < 1 ||
      decline > 100 ||
      /\d|[%₹$]|\b(?:above|over|more than|less than|below|under|except|excluding|card|upi|cash|per sale|immediately|real time|hourly|each time|every time|as soon as|last year|average|products?|percent|per cent|yoy|yesterday|last week|last month|categories|branches|employees?|items?|profit|compared to|versus|vs)\b/i.test(
        rest
      )
    )
      return {
        clarification:
          'Choose a decline of at least 1 to 100 percent for the outlet. Each completed period is compared with the previous one in the same currency.',
      };
  }
  if (
    stockout &&
    (filteredInventory(question) ||
      /\b(?:only|except|excluding|specific|sku|below|under|immediately|real time|hourly|low stock|all branches)\b|[%₹$]/i.test(
        question
      ) ||
      (frequency === 'watch' && /\bat\s+\d/i.test(question)))
  )
    return {
      clarification:
        'Watch all tracked products in this outlet on each scheduled check, or choose a daily, weekly or monthly digest. Instant and filtered alerts are unavailable.',
    };
  const filterText = openTills
    ? require('./ai-assist-registers')
        .normalizeReviewHours(question)
        .replace(/\b(?:over|more than|greater than)\s+\d+\s*(?:hours?|hrs?|h)\b/i, '')
    : question;
  if (
    (!replenishment || topics.length > 1 || expiry) &&
    !stockout &&
    !decline &&
    topics.length &&
    (topics.length > 1 ||
      expiry ||
      /\b(?:only|above|over|more than|greater than|except|excluding|card|upi|per sale|immediately|real time|hourly|each time|whenever|every time|as soon as)\b|[%₹$]/i.test(
        filterText
      ))
  )
    return {
      clarification:
        'Choose one outlet report without extra filters. Scheduled reviews cover a complete day, week or month and are sent even when there are no issues.',
    };
  if (topics.length) report = topics[0][0];
  else if (expiry) report = 'stock_expiry';
  else if (lowStock) report = 'low_stock';
  else if (
    /\bprofit\b/i.test(question) ||
    require('./ai-assist-profit-statement').matches(question)
  )
    report = 'profit';
  else if (dailyReport === 'sales' || /\b(sales|business summary)\b/i.test(question))
    report = 'sales';
  if (!report) return null;
  if ((report === 'sales' || report === 'profit') && filteredStatement(question))
    return statementScopeIssue();
  const draft = { report, frequency };
  if (monitors.get(report)?.exceptions && monitor) draft.exceptions_only = true;
  if (report === 'low_stock' && monitor) draft.stock_alert = true;
  if (cap) draft.proposal_limit = cap;
  if (report === 'stale_registers') draft.stale_hours = staleHours;
  if (decline) draft.decline_percent = decline;
  if (expiry) {
    const duration = /\b(\d+)\s+days?\b/i.exec(question);
    if (
      /\b(?:past|expired|last|yesterday|tomorrow|except|only|next (?:week|month)|low[- ]stock)\b/i.test(
        question
      ) ||
      (duration && Number(duration[1]) > 365)
    )
      return {
        clarification:
          'Expiry monitoring checks stock from today through a chosen number of days ahead. Choose 0 to 365 days and a daily, weekly or monthly delivery.',
      };
    if (monitor) draft.expiry_alert = true;
    draft.expiry_days = duration ? Number(duration[1]) : /\btoday\b/i.test(question) ? 0 : 30;
  }
  if (weekday >= 0 && frequency === 'weekly') draft.weekday = weekday;
  const clock = deliveryClock(clockQuestion, frequency, weekdays);
  if (clock.clarification) return clock;
  Object.assign(draft, clock);
  if (/\bwhatsapp\b/i.test(question)) draft.channel = 'whatsapp';
  else if (/\b(text|sms)\b/i.test(question)) draft.channel = 'sms';
  return draft;
}

function clockReply(question) {
  const text = question.trim().replace(/\s+/g, ' ');
  // A weekday alone can be an answer to an unrelated question. Require a time,
  // an edit verb or "instead" and consume the whole reply before using the last preview.
  const day =
    /^(?:(?:please|pls) )?(?:(make|change|move|set) (?:it|that|the day)(?: to)? )?(?:on )?([a-z]+)\.?(?:,? (?:(at) )?(\d{1,2}(?::\d{1,2})?(?: ?[ap]\.? ?m\.?)?|noon|midnight))?( instead)?(?: please| pls)?[.!?]*$/i.exec(
      text
    );
  if (day && (day[1] || day[4] || day[5])) {
    const weekday = weekdayIndex(day[2]);
    if (weekday >= 0) {
      if (!day[4]) return { weekday };
      // “Fri 6” may be a date. Without “at”, require a clock or meridiem.
      if (!day[3] && /^\d+$/.test(day[4])) return null;
      return { weekday, time: day[4].replace(/([ap])\.? ?m\.?$/i, '$1m') };
    }
  }
  const match =
    /^(?:(?:please|pls) )?(?:(?:make|change|move|set) (?:it|that|the time)(?: to)? |instead )?(?:at )?(\d{1,2}(?::\d{1,2})?(?: ?[ap]\.? ?m\.?)?|noon|midnight)(?: instead)?(?: please| pls)?[.!?]*$/i.exec(
      text
    );
  if (!match || (/^\d+$/.test(match[1]) && !/\bat\b/i.test(text))) return null;
  return { time: match[1].replace(/([ap])\.? ?m\.?$/i, '$1m') };
}

// A money-only correction belongs to the immediately preceding unsaved
// replenishment preview. Leave item prices, quantities and time-only replies alone.
function budgetReply(question) {
  let text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/^(?:please|pls) /i, '')
    .replace(/ (?:instead|please|pls)$/i, '');
  let clock = {};
  const combined = /^(.+?) (?:with|and) (?:a |the )?(?:budget|limit|cap) (?:of|to) (.+)$/i.exec(
    text
  );
  if (combined) {
    clock = clockReply(combined[1]);
    if (!clock) return null;
    text = 'budget ' + combined[2];
  }
  const named =
    /^(?:(?:set|change|revise|raise|increase|reduce|lower|update) )?(?:the |my )?(?:budget|limit|cap) (?:to |of |at )?(.+)$/i.exec(
      text
    );
  const short = /^(?:(?:same time but )?cap it at |make (?:it|that) (?:to )?)(.+)$/i.exec(text);
  const bounded =
    /^(?:keep (?:it|that) )?(?:up to|within|no more than|at most|not above|no higher than|capped at) (.+)$/i.exec(
      text
    );
  const amount = named?.[1] || short?.[1] || bounded?.[1];
  if (!amount) return null;
  const spoken = !/\d/.test(amount) && require('./ai-assist-spoken-amount').spokenAmount(amount);
  if (
    !/\d/.test(amount) &&
    !spoken &&
    !/\b(?:hundred|thousand|lakhs?|crores?|rupees?|paise)\b/i.test(amount)
  )
    return null;
  if (
    !named &&
    !bounded &&
    !spoken?.rupees &&
    !/^(?:same time but )?cap it at /i.test(text) &&
    !/(?:₹|[$€£]|\b(?:rs|inr|usd|eur|gbp|rupees?|dollars?|euros?|pounds?)\b)/i.test(amount)
  )
    return null;
  // Only an absolute amount may replace a limit. Do not drop qualifiers.
  const budget = proposalBudget('limit ' + amount);
  const cap = budget && !budget.clockQuestion.trim() && budget.cap;
  return { ...clock, cap: cap || null };
}

function declineAmount(value) {
  return /^\d+$/.test(value)
    ? Number(value)
    : value === 'one hundred'
      ? 100
      : require('./ai-assist-order-lines').spokenNumber(value);
}

// A percentage alone can refer to a discount or tax elsewhere. Consume only
// a complete threshold reply and only for a pending sales decline alert.
function declineReply(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim();
  // Parse both parts completely. A price, relative change, or choice
  // between two schedules must never silently replace a draft threshold.
  const suffix = /^(.+?(?:%|per ?cent)) (?:and )?(at .+)$/.exec(text);
  const prefix = suffix ? null : /^(.+?) (?:and|with) (.+)$/.exec(text);
  const clock = suffix ? clockReply(suffix[2]) : prefix ? clockReply(prefix[1]) : {};
  if (!clock || ((suffix || prefix) && !clock.time)) return null;
  const threshold = suffix?.[1] || prefix?.[2] || text;
  const match =
    /^(?:(?:actually|please),? )?(?:(?:make|set|change|update|lower|raise) (?:it|that|(?:the )?(?:alert )?(?:threshold|drop|decline))(?: to)? |(?:the )?(?:threshold|drop|decline) (?:of |to )?)?(?:at least )?([+-]?\d+(?:\.\d+)?|[a-z]+(?:[ -][a-z]+)?) *(?:%|per ?cent)(?: instead| please)?$/.exec(
      threshold
    );
  if (!match) return null;
  const value = match[1];
  const amount = declineAmount(value);
  if (amount === undefined && !/\d/.test(value) && value !== 'zero') return null;
  return {
    ...clock,
    decline: Number.isInteger(amount) && amount >= 1 && amount <= 100 ? amount : null,
  };
}

// Only revise the latest unsaved preview. Keep the same create request so
// submitting two versions cannot schedule duplicate deliveries.
// Read-only questions about the last complete preview. Keep the preview ID
// so a later correction edits the same proposal and never starts delivery.
function previewQuestion(question) {
  const text = question
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[?.!]+$/, '')
    .trim();
  const subject =
    '(?:it|this|that|this schedule|the schedule|this report|the report|this alert|the alert)';
  const matches = (pattern) => new RegExp('^' + pattern.replaceAll('@', subject) + '$').test(text);
  if (
    matches(
      '(?:did @ (?:run|send|go out)|was @ (?:sent|delivered)|has @ (?:run|been sent|been delivered)|is @ paused)(?: yet| already| now)?'
    )
  )
    return 'activity';
  if (
    matches(
      '(?:is @ (?:(?:already|still) )?(?:active|running|enabled|saved|scheduled|set up)(?: now| yet)?|did you (?:already )?save @(?: yet)?|has @ been (?:saved|scheduled)|will @ (?:send|run|start) automatically)'
    )
  )
    return 'status';
  if (
    matches(
      '(?:(?:when|what time|how often) (?:will|does) @ (?:run|start|send|check)(?: again| next)?|when (?:will @ be|is @) sent|what time is @ scheduled for)'
    )
  )
    return 'time';
  if (
    matches(
      '(?:who (?:receives|gets) @|who will (?:receive|get) @|who (?:will @ be|is @) sent to|where will @ be sent)'
    )
  )
    return 'recipient';
  if (
    matches(
      '(?:will (?:@|you) (?:place orders?|order|buy|contact (?:the )?suppliers?)(?: automatically| without my approval)?|does @ (?:place orders?|order) automatically)'
    )
  )
    return 'orders';
  if (
    /^(?:what is|what['’]s|show me) (?:the |my )?(?:budget|spending limit|purchase limit)(?: for (?:this|it|each review))?$/.test(
      text
    )
  )
    return 'budget';
}

function previewAnswer(topic, data) {
  const draft = data.schedule_setup;
  const cadence = data.schedule_preview.cadence + ' (' + draft.timezone + ')';
  const timing = draft.frequency === 'watch' ? 'Checks about once a minute' : cadence;
  if (topic === 'recipient')
    return (
      (draft.account_email_only
        ? 'Only your account email can receive this report.'
        : 'Review the recipient in the delivery settings.') +
      '\nThis draft is unsaved. No delivery has started.'
    );
  if (topic === 'orders')
    return 'No. This only prepares private purchase proposals for your review.\nIt never places orders or contacts suppliers.';
  if (topic === 'budget')
    return (
      (draft.proposal_limit
        ? 'Limit per review: ' + draft.proposal_limit + ' before tax and freight.'
        : 'No spending limit is set for this draft.') + '\nNo order has been placed.'
    );
  return 'This draft is unsaved. Save it to start the schedule.\n' + timing + '.';
}

function scheduleId(doc, requestId) {
  // Retry identity is shared by Assist and Messaging. Only persisted Mongo IDs
  // belong here, with the original canonical spelling for existing schedules.
  const ids = [doc.license, doc.branch_id, doc.user_id].map((id) => {
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id))
      throw new Error('Valid shop, outlet and operator IDs are required for schedule retries.');
    return new ObjectId(id).toHexString();
  });
  const scope = [...ids, doc.source === 'messaging' ? 'messaging' : 'assist', requestId];
  return new ObjectId(
    crypto.createHash('sha256').update(JSON.stringify(scope)).digest().subarray(0, 12)
  );
}

async function savedPreview(context, requestId) {
  if (!/^[a-zA-Z0-9_-]{16,100}$/.test(requestId)) return null;
  const col = await new BaseModel(COLLECTION).getCollection(COLLECTION);
  const scope = {
    license: String(context.licenseId),
    branch_id: String(context.branchId),
    user_id: String(context.userId),
  };
  // Cancellation retains only the scoped creation ID and a cancelled flag.
  return col.findOne(
    {
      _id: scheduleId(scope, requestId),
      $or: [
        { cancelled: true },
        { ...scope, source: { $ne: 'messaging' }, preview_request_id: requestId },
      ],
    },
    {
      projection: {
        _id: 0,
        cancelled: 1,
        report: 1,
        frequency: 1,
        enabled: 1,
        last_status: 1,
        run_phase: 1,
        next_run_at: 1,
        timezone: 1,
        proposal_limit: 1,
      },
    }
  );
}

function savedAnswer(row, topic, accountOnly) {
  if (row?.cancelled) return 'This schedule was cancelled. It has no next run.';
  if (!row)
    return 'I can no longer find that saved schedule in this outlet. Open Scheduled Reports to check it.';
  const zone =
    typeof row.timezone === 'string' && moment.tz.zone(row.timezone) ? row.timezone : 'UTC';
  const [, state, activity, next] = scheduleView([row], '', { timezone: zone }).rows[0];
  const header = 'This report is already saved. ' + state + '.';
  if (topic === 'recipient')
    return (
      header +
      '\n' +
      (accountOnly
        ? 'Delivery is restricted to your account email.'
        : 'Open Scheduled Reports to check the saved recipient.')
    );
  if (topic === 'orders' && row.report === 'replenishment')
    return (
      'No. It prepares private proposals for review. It never places orders or contacts suppliers.\n' +
      header
    );
  if (topic === 'budget' && row.report === 'replenishment')
    return (
      header +
      '\n' +
      (row.proposal_limit
        ? 'Limit per review: ' + row.proposal_limit + ' before tax and freight.'
        : 'No spending limit is set.')
    );
  const cadence =
    row.frequency === 'watch'
      ? 'About once a minute'
      : FREQUENCIES.has(row.frequency)
        ? row.frequency
        : '';
  const detail =
    activity === state
      ? ''
      : activity === 'Sent to provider'
        ? 'Sent to provider. Receipt is unconfirmed.'
        : activity + '.';
  if (state === 'Paused' && topic === 'time')
    return 'Paused. Resume this schedule to set its next run.';
  if (state === 'Paused' && !detail) return header + ' It will not run until resumed.';
  const timing =
    next === '—'
      ? ''
      : next === 'Unavailable'
        ? 'Next run unavailable.'
        : 'Next run: ' + next + ' (' + zone + ').';
  return [header, topic === 'time' && cadence ? 'Frequency: ' + cadence + '.' : detail, timing]
    .filter(Boolean)
    .join('\n');
}

async function reviseClock(question, previous, context) {
  const clockEdit = clockReply(question);
  const budgetEdit = budgetReply(question);
  const watchEdit = require('./ai-assist-product-watch').thresholdReply(question);
  const declineEdit = declineReply(question);
  const topic = previewQuestion(question);
  if (!clockEdit && !budgetEdit && !watchEdit && !declineEdit && !topic) return null;
  const last = await previous();
  if (topic && last?.intent === 'help' && last.saved_schedule_ref) {
    const row = await savedPreview(context, last.saved_schedule_ref);
    if (row && ['orders', 'budget'].includes(topic) && row.report !== 'replenishment') return null;
    return { saved: true, topic, row, requestId: last.saved_schedule_ref };
  }
  const draft = last?.schedule_setup || last?.pending_schedule_clock;
  if (
    topic &&
    (!last?.schedule_setup ||
      (['budget', 'orders'].includes(topic) && draft.report !== 'replenishment'))
  )
    return null;
  const edit =
    (topic && { topic }) ||
    clockEdit ||
    (draft?.report === 'sales_drop' ? declineEdit : draft?.stock_target ? watchEdit : budgetEdit);
  if (!edit) return null;
  const { time, weekday } = edit;
  const namedStockout = draft?.report === 'stockout_alert' && !!draft.stock_target?.id;
  const requestId = last?.schedule_request_id;
  if (
    last?.intent !== 'schedule_setup' ||
    !draft ||
    !requestId ||
    (edit.watch &&
      !namedStockout &&
      (draft.report !== 'low_stock' || !draft.stock_alert || !draft.stock_target?.id)) ||
    (edit.cap !== undefined && draft.report !== 'replenishment') ||
    (weekday !== undefined && draft.frequency !== 'weekly') ||
    !(
      FREQUENCIES.has(draft.frequency) ||
      ((topic || namedStockout || draft.report === 'replenishment') && draft.frequency === 'watch')
    ) ||
    !supportsReport(draft.report)
  )
    return null;
  const { license, branch_id, user_id } = draft;
  if (
    license !== String(context.licenseId) ||
    branch_id !== String(context.branchId) ||
    user_id !== String(context.userId) ||
    !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId)
  )
    return null;
  const row = await savedPreview(context, requestId);
  if (row) return { saved: true, topic, row, requestId };
  if (
    edit.watch &&
    (edit.invalid || (edit.below === 0 && !(edit.inclusive ?? draft.stock_target.inclusive)))
  )
    return {
      draft: {
        clarification:
          'Choose one positive quantity for a below alert. To include zero, say “at or below 0”.',
      },
      pending: draft,
      requestId,
    };
  if (edit.decline === null)
    return {
      draft: { clarification: 'Choose a whole percentage from 1% to 100% for the sales decline.' },
      pending: draft,
      requestId,
    };
  if (edit.cap === null)
    return {
      draft: {
        clarification:
          'Use one positive budget for the whole review, before tax and freight.\nFor example, say “Set the budget to 500”.',
      },
      pending: draft,
      requestId,
    };
  // A stockout records a crossing between checks. A quantity limit checks
  // the current balance on a schedule. Keep the SKU and approval identity.
  if (edit.stockout)
    return {
      draft: {
        report: 'stockout_alert',
        frequency: 'watch',
        stock_target: { ...draft.stock_target, below: 0, inclusive: true },
        ...(draft.channel ? { channel: draft.channel } : {}),
      },
      requestId,
    };
  const daily =
    (namedStockout || draft.report === 'replenishment') &&
    draft.frequency === 'watch' &&
    (time || edit.below !== undefined);
  const clock = time
    ? deliveryClock('at ' + time, daily ? 'daily' : draft.frequency, [])
    : !last.schedule_setup &&
        draft.hour == null &&
        (!edit.watch || last.pending_schedule_clock?.needs_time)
      ? chooseDeliveryTime()
      : draft.hour == null
        ? {}
        : { hour: draft.hour, minute: draft.minute };
  const revised = {};
  for (const key of [
    'report',
    'frequency',
    'weekday',
    'channel',
    'stock_alert',
    'stock_target',
    'exceptions_only',
    'proposal_limit',
    'stale_hours',
    'decline_percent',
    'expiry_days',
    'expiry_alert',
  ]) {
    if (Object.hasOwn(draft, key)) revised[key] = draft[key];
  }
  if (daily) revised.frequency = 'daily';
  if (namedStockout && edit.below !== undefined) {
    revised.report = 'low_stock';
    revised.stock_alert = true;
  }
  if (weekday !== undefined) revised.weekday = weekday;
  if (edit.watch && edit.below !== undefined) {
    revised.stock_target = { ...draft.stock_target, below: edit.below };
    if (edit.inclusive === false) delete revised.stock_target.inclusive;
    else if (edit.inclusive) revised.stock_target.inclusive = true;
  }
  if (edit.decline) revised.decline_percent = edit.decline;
  if (edit.cap) revised.proposal_limit = edit.cap;
  if (clock.clarification)
    return {
      draft: clock,
      pending: {
        ...revised,
        license,
        branch_id,
        user_id,
        ...(revised.stock_target ? { needs_time: true } : {}),
      },
      requestId,
    };
  return {
    draft: { ...revised, ...clock },
    requestId,
    ...(topic && { topic }),
    ...(edit.cap && { previousDraft: draft }),
  };
}

function nextRun(schedule, from = new Date()) {
  if (
    ['stockout_alert', 'replenishment'].includes(schedule.report) &&
    schedule.frequency === 'watch'
  )
    return new Date(+from + 60000);
  return nextDelivery(
    {
      timezone: schedule.timezone,
      frequency: schedule.frequency,
      hour: bounded(schedule.hour, 8, 23),
      minute: bounded(schedule.minute, 0, 59),
      weekday: bounded(schedule.weekday, 1, 6),
    },
    from
  );
}

// Store a bounded timeline on the schedule so each transition and its evidence
// commit together. Never copy report data, addresses or provider references here.
function activity(status, at, meter) {
  return {
    $push: {
      activity: {
        $each: [{ status, at, ...(meter ? { usage: meter.snapshot() } : {}) }],
        $slice: -50,
      },
    },
  };
}

async function requestRun(context, id, revision) {
  if (
    !/^[a-f0-9]{24}$/i.test(id) ||
    typeof revision !== 'string' ||
    !Number.isFinite(Date.parse(revision))
  )
    return false;
  const col = await new BaseModel(COLLECTION).getCollection(COLLECTION);
  const at = new Date();
  // Advance one future occurrence. A concurrent worker, double click or stale tab
  // cannot enqueue a second copy. The normal worker still authorizes delivery.
  const result = await col.updateOne(
    {
      _id: new ObjectId(id),
      license: String(context.licenseId),
      branch_id: String(context.branchId),
      user_id: String(context.userId),
      source: { $ne: 'messaging' },
      updated_at: new Date(revision),
      next_run_at: { $gt: at },
      enabled: true,
      running_at: { $exists: false },
      manual_retry: { $ne: true },
      last_status: { $nin: ['needs_review', 'queued', 'requested'] },
    },
    {
      $set: {
        last_status: 'requested',
        next_run_at: at,
        updated_at: new Date(Math.max(+at, Date.parse(revision) + 1)),
        last_error: null,
      },
      ...activity('requested', at),
    }
  );
  return result.matchedCount === 1;
}

async function pause(context, id, revision) {
  if (
    !/^[a-f0-9]{24}$/i.test(id) ||
    !context.userId ||
    typeof revision !== 'string' ||
    !Number.isFinite(Date.parse(revision))
  )
    return false;
  const col = await new BaseModel(COLLECTION).getCollection(COLLECTION);
  const at = new Date();
  const result = await col.updateOne(
    {
      _id: new ObjectId(id),
      license: String(context.licenseId),
      branch_id: String(context.branchId),
      user_id: String(context.userId),
      enabled: true,
      running_at: { $exists: false },
      last_status: { $nin: ['needs_review', 'queued'] },
      source: { $ne: 'messaging' },
      updated_at: new Date(revision),
    },
    {
      $set: {
        enabled: false,
        updated_at: new Date(Math.max(+at, Date.parse(revision) + 1)),
        last_status: 'paused',
        last_error: null,
      },
      ...activity('paused', at),
    }
  );
  return result.matchedCount === 1;
}

// Keep the latest *committed* cursor in the same atomic operation as an
// edit. A worker can finish a page after the operator opens the settings.
// A different recipient must never inherit an earlier recipient's backlog.
function scheduleEdit(doc, resume) {
  const history = activity(resume ? 'resumed' : 'edited', doc.updated_at);
  const fields = {
    ...doc,
    last_status: resume ? 'resumed' : doc.enabled ? 'edited' : 'paused',
    last_error: null,
  };
  const clear = {
    manual_retry: '',
    preparation_failures: '',
    retry_period_at: '',
    expiry_snapshot: '',
    ...(!doc.stale_hours ? { stale_hours: '' } : {}),
    ...(!doc.exceptions_only ? { exceptions_only: '' } : {}),
    stock_digest: '',
    ...(doc.report === 'replenishment' && doc.frequency === 'watch' ? {} : { proposal_items: '' }),
    ...(!doc.stock_alert ? { stock_alert: '' } : {}),
    ...(!doc.expiry_alert ? { expiry_alert: '' } : {}),
    ...(!doc.proposal_limit ? { proposal_limit: '' } : {}),
  };
  if (doc.report !== 'stockout_alert') {
    return {
      ...history,
      $set: fields,
      $unset: { ...clear, stock_checked_until: '', stock_after_id: '' },
    };
  }
  const sameWatch = {
    $and: [
      { $eq: ['$report', 'stockout_alert'] },
      { $eq: ['$channel', doc.channel] },
      { $eq: ['$destination', { $literal: doc.destination }] },
      { $eq: [{ $type: '$stock_checked_until' }, 'date'] },
      { $or: [{ $eq: ['$enabled', true] }, { $in: ['$last_status', ['reviewed', 'suspended']] }] },
    ],
  };
  return [
    {
      $set: {
        ...Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [key, { $literal: value }])
        ),
        stock_checked_until: { $cond: [sameWatch, '$stock_checked_until', doc.updated_at] },
        stock_after_id: { $cond: [sameWatch, { $ifNull: ['$stock_after_id', null] }, null] },
        activity: {
          $slice: [
            {
              $concatArrays: [
                { $ifNull: ['$activity', []] },
                { $literal: history.$push.activity.$each },
              ],
            },
            -50,
          ],
        },
      },
    },
    { $unset: Object.keys(clear) },
  ];
}

async function save(context, input, resume) {
  if (!context.licenseId || !context.branchId || !context.userId)
    throw new Error('A shop, outlet and owner are required.');
  for (const [field, max] of [
    ['hour', 23],
    ['minute', 59],
    ['weekday', 6],
  ]) {
    const value = input[field];
    if (
      value !== undefined &&
      (!['number', 'string'].includes(typeof value) ||
        !/^\d{1,2}$/.test(String(value)) ||
        Number(value) > max)
    )
      throw new Error('Choose a valid schedule ' + field + '.');
  }
  if (
    input.timezone !== undefined &&
    (typeof input.timezone !== 'string' || !moment.tz.zone(input.timezone))
  )
    throw new Error('Choose a valid delivery time zone.');
  if (
    input.exceptions_only !== undefined &&
    (!monitors.get(input.report)?.exceptions || typeof input.exceptions_only !== 'boolean')
  )
    throw new Error('Choose a valid exceptions-only reporting mode.');
  let target;
  if (input.stock_target !== undefined) {
    if (
      !(
        (input.report === 'low_stock' && input.stock_alert === true) ||
        (input.report === 'stockout_alert' &&
          input.stock_target?.below === 0 &&
          input.stock_target?.inclusive === true)
      ) ||
      !input.stock_target?.id ||
      context.source === 'messaging'
    )
      throw new Error('Review the selected product alert.');
    target = (await require('./ai-assist-product-watch').read(context, input.stock_target)).target;
  }
  if (
    input.stock_alert !== undefined &&
    (input.report !== 'low_stock' || typeof input.stock_alert !== 'boolean')
  )
    throw new Error('Choose a valid low-stock notification mode.');
  if (
    input.expiry_alert !== undefined &&
    (input.report !== 'stock_expiry' || typeof input.expiry_alert !== 'boolean')
  )
    throw new Error('Choose a valid expiry notification mode.');
  if (
    input.retry_limit !== undefined &&
    (!Number.isInteger(input.retry_limit) || input.retry_limit < 0 || input.retry_limit > 3)
  )
    throw new Error('Choose zero to three preparation retries.');
  if (
    !FREQUENCIES.has(input.frequency) &&
    !(['stockout_alert', 'replenishment'].includes(input.report) && input.frequency === 'watch')
  )
    throw new Error('Choose daily, weekly or monthly delivery.');
  if (!supportsReport(input.report, context.source)) throw new Error('Choose a supported report.');
  if (
    input.report === 'stale_registers' &&
    (!Number.isInteger(input.stale_hours) || input.stale_hours < 1 || input.stale_hours > 168)
  )
    throw new Error('Choose a till opening duration of 1 to 168 hours.');
  if (
    input.report === 'sales_drop' &&
    (!Number.isInteger(input.decline_percent) ||
      input.decline_percent < 1 ||
      input.decline_percent > 100)
  )
    throw new Error('Choose a sales decline from 1 to 100 percent.');
  if (
    input.report === 'stock_expiry' &&
    (!Number.isInteger(input.expiry_days) || input.expiry_days < 0 || input.expiry_days > 365)
  )
    throw new Error('Choose 0 to 365 days ahead for the expiry report.');
  if (input.timezone && (typeof input.timezone !== 'string' || !moment.tz.zone(input.timezone)))
    throw new Error('Enter a valid delivery timezone.');
  if (typeof input.destination !== 'string' || input.destination.length > 254)
    throw new Error('Enter a valid delivery destination (maximum 254 characters).');
  let destination = input.destination.trim().toLowerCase();
  const channel = ['whatsapp', 'sms'].includes(input.channel) ? input.channel : 'email';
  if (channel === 'email' && !isEmail(destination))
    throw new Error('Enter a valid delivery email.');
  if (channel !== 'email' && !/^\+?[0-9]{8,15}$/.test(destination.replace(/[\s()-]/g, '')))
    throw new Error('Enter a valid phone number with country code.');
  if (channel !== 'email') destination = destination.replace(/[\s()-]/g, '');
  const doc = {
    license: String(context.licenseId || ''),
    branch_id: String(context.branchId || ''),
    user_id: String(context.userId || ''),
    ...(context.source === 'messaging' ? { source: 'messaging' } : {}),
    report: input.report,
    ...(input.report === 'replenishment' && input.proposal_limit != null
      ? {
          proposal_limit: require('./ai-assist-replenishment').budget(
            input.proposal_limit,
            context.branch
          ),
        }
      : {}),
    ...(input.report === 'stale_registers' ? { stale_hours: input.stale_hours } : {}),
    ...(input.report === 'sales_drop' ? { decline_percent: input.decline_percent } : {}),
    ...(input.report === 'stock_expiry' ? { expiry_days: input.expiry_days } : {}),
    ...(input.exceptions_only ? { exceptions_only: true } : {}),
    ...(input.stock_alert ? { stock_alert: true } : {}),
    ...(target ? { stock_target: target } : {}),
    ...(input.expiry_alert ? { expiry_alert: true } : {}),
    ...(input.retry_limit !== undefined ? { retry_limit: input.retry_limit } : {}),
    frequency: input.frequency,
    weekday: bounded(input.weekday, 1, 6),
    hour: bounded(input.hour, 8, 23),
    minute: bounded(input.minute, 0, 59),
    timezone: moment.tz.zone(input.timezone) ? input.timezone : 'UTC',
    channel,
    destination,
    enabled: input.enabled !== false,
  };
  // The unique Mongo _id serializes simultaneous retries without a prior read.
  if (!input.id && input.request_id !== undefined) {
    if (typeof input.request_id !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(input.request_id))
      throw new Error('Invalid schedule request ID.');
    doc.create_fingerprint = crypto.createHash('sha256').update(JSON.stringify(doc)).digest('hex');
    doc._id = scheduleId(doc, input.request_id);
  }
  doc.updated_at = new Date();
  doc.next_run_at = nextRun(doc);
  if (input.report === 'stockout_alert')
    Object.assign(doc, { stock_checked_until: doc.updated_at, stock_after_id: null });
  const col = await new BaseModel(COLLECTION).getCollection(COLLECTION);
  if (input.id != null && !ObjectId.isValid(String(input.id)))
    throw new Error('Invalid schedule ID.');
  if (input.id) {
    if (
      input.revision !== undefined &&
      (typeof input.revision !== 'string' || !Number.isFinite(Date.parse(input.revision)))
    )
      throw new Error('Refresh the schedule before editing.');
    const revision = resume?.updated_at || input.revision;
    if (revision) doc.updated_at = new Date(Math.max(+doc.updated_at, +new Date(revision) + 1));
    const result = await col.findOneAndUpdate(
      {
        _id: new ObjectId(String(input.id)),
        license: doc.license,
        branch_id: doc.branch_id,
        ...(target ? { 'stock_target.id': target.id } : { stock_target: { $exists: false } }),
        running_at: { $exists: false },
        last_status: { $nin: ['needs_review', 'queued'] },
        ...(revision ? { updated_at: new Date(revision), enabled: doc.enabled } : {}),
        ...(context.source === 'messaging'
          ? { source: 'messaging' }
          : { user_id: doc.user_id, source: { $ne: 'messaging' } }),
        ...(resume
          ? {
              enabled: false,
              last_status: resume.last_status,
              updated_at: resume.updated_at,
              user_id: doc.user_id,
              source: { $ne: 'messaging' },
            }
          : {}),
      },
      scheduleEdit(doc, resume),
      { returnDocument: 'after', projection: { 'activity.usage': 0 } }
    );
    if (!result)
      throw new Error(
        'Schedule not found or its queued or interrupted delivery needs operator review.'
      );
    const visible = { ...result };
    delete visible.create_fingerprint;
    delete visible.preview_request_id;
    delete visible.execution_owner;
    delete visible.running_claim;
    delete visible.recovery;
    delete visible.pending_stock_checkpoint;
    delete visible.proposal_items;
    return visible;
  }
  doc.created_at = new Date();
  try {
    // Retain only the opaque preview reference on the saved row. A time
    // correction can find its own report without reconstructing its Mongo ID.
    const row =
      doc.create_fingerprint && !doc.source
        ? { ...doc, preview_request_id: input.request_id }
        : doc;
    const result = await col.insertOne(row);
    delete doc.create_fingerprint;
    return { ...doc, _id: result.insertedId };
  } catch (error) {
    if (error.code !== 11000 || !doc.create_fingerprint) throw error;
    const existing = await col.findOne(
      {
        _id: doc._id,
        license: doc.license,
        branch_id: doc.branch_id,
        user_id: doc.user_id,
        create_fingerprint: doc.create_fingerprint,
      },
      {
        projection: {
          create_fingerprint: 0,
          preview_request_id: 0,
          execution_owner: 0,
          running_claim: 0,
          recovery: 0,
          pending_stock_checkpoint: 0,
          proposal_items: 0,
          'activity.usage': 0,
        },
      }
    );
    if (!existing)
      throw Object.assign(
        new Error('This submission was cancelled or used for different schedule details.'),
        { status: 409 }
      );
    return existing;
  }
}

async function list(context, mine = false, projection) {
  return (await new BaseModel(COLLECTION).getCollection(COLLECTION))
    .find(
      {
        license: String(context.licenseId || ''),
        branch_id: String(context.branchId || ''),
        ...(mine ? { user_id: String(context.userId), source: { $ne: 'messaging' } } : {}),
      },
      {
        projection: projection || {
          create_fingerprint: 0,
          preview_request_id: 0,
          execution_owner: 0,
          running_claim: 0,
          recovery: 0,
          pending_stock_checkpoint: 0,
          proposal_items: 0,
          'activity.usage': 0,
        },
      }
    )
    .sort({ created_at: -1, _id: -1 })
    .toArray();
}

async function remove(context, id, revision) {
  if (
    revision !== undefined &&
    (typeof revision !== 'string' || !Number.isFinite(Date.parse(revision)))
  )
    return false;
  if (!ObjectId.isValid(String(id))) return false;
  const col = await new BaseModel(COLLECTION).getCollection(COLLECTION);
  const filter = {
    _id: new ObjectId(String(id)),
    ...(revision ? { updated_at: new Date(revision) } : {}),
    ...(context.source === 'messaging'
      ? { source: 'messaging' }
      : { user_id: String(context.userId), source: { $ne: 'messaging' } }),
    license: String(context.licenseId || ''),
    branch_id: String(context.branchId || ''),
    running_at: { $exists: false },
    last_status: { $nin: ['needs_review', 'queued'] },
  };
  // Keep just the used creation ID so a delayed retry cannot recreate a cancelled delivery.
  const cancelled = await col.replaceOne(
    { ...filter, create_fingerprint: { $exists: true } },
    { cancelled: true }
  );
  if (cancelled.matchedCount) return true;
  const result = await col.deleteOne({ ...filter, create_fingerprint: { $exists: false } });
  return result.deletedCount === 1;
}

const expiredClaim = (at) => new Date(at.getTime() - 15 * 60 * 1000);

async function runDue(context, buildReport, deliver, at = new Date(), beforeDelivery) {
  if (!context?.licenseId || !context?.branchId)
    throw new Error('Schedule company and outlet are required.');
  // Carry the original scope through every transition, including completion
  // and failure after an asynchronous report build or provider call.
  const scope = { license: String(context.licenseId), branch_id: String(context.branchId) };
  const col = await new BaseModel(COLLECTION).getCollection(COLLECTION);
  // Only new claims explicitly in preparation may be retried. The same atomic
  // transition that allows delivery removes this phase, even for a late worker.
  const preparing = {
    enabled: true,
    run_phase: 'preparing',
    running_claim: { $type: 'string', $ne: '' },
    delivering_at: { $exists: false },
    last_status: { $nin: ['needs_review', 'queued'] },
  };
  const expired = {
    ...scope,
    running_at: { $lte: expiredClaim(at) },
  };
  const interrupted = await col
    .find({ ...expired, ...preparing })
    .sort({ running_at: 1, _id: 1 })
    .limit(25)
    .toArray();
  for (const row of interrupted) {
    const failures = (row.preparation_failures || 0) + 1;
    const stop = failures > (row.retry_limit ?? 2);
    await col.updateOne(
      {
        ...expired,
        ...preparing,
        _id: row._id,
        running_claim: row.running_claim,
        running_at: row.running_at,
      },
      {
        ...activity(stop ? 'suspended' : 'interrupted', at),
        $set: {
          preparation_failures: failures,
          retry_period_at: reportingInstant(row, row.running_at),
          last_run_at: at,
          enabled: !stop,
          last_status: stop ? 'suspended' : 'interrupted',
          ...(!stop && row.last_status === 'requested' ? { manual_retry: true } : {}),
          last_error: stop
            ? 'Preparation was interrupted. Check the worker before resuming.'
            : 'Preparation was interrupted before delivery. Retrying the same reporting period.',
          ...(!stop ? { next_run_at: at } : {}),
        },
        $unset: {
          running_claim: '',
          running_at: '',
          run_phase: '',
          execution_owner: '',
          ...(stop ? { manual_retry: '' } : {}),
        },
      }
    );
  }
  // A crash may occur after the provider accepted a message. Require a human
  // review instead of retrying a delivery whose outcome cannot be established.
  await col.updateMany(
    {
      ...expired,
      last_status: { $ne: 'needs_review' },
      $nor: [preparing],
    },
    {
      ...activity('needs_review', at),
      $set: {
        enabled: false,
        last_status: 'needs_review',
        last_error:
          'Delivery was interrupted. Verify the worker stopped and review delivery history before recovery.',
      },
    }
  );
  const due = await col
    .find({
      ...scope,
      enabled: true,
      last_status: { $nin: ['queued', 'needs_review'] },
      running_at: { $exists: false },
      next_run_at: { $lte: at },
    })
    .sort({ next_run_at: 1, _id: 1 })
    .limit(25)
    .toArray();
  const outcomes = [];
  for (const schedule of due) {
    const claim = await col.findOneAndUpdate(
      {
        ...scope,
        _id: schedule._id,
        next_run_at: schedule.next_run_at,
        updated_at: schedule.updated_at,
        last_status: { $nin: ['needs_review', 'queued'] },
        enabled: true,
        running_at: { $exists: false },
      },
      {
        $set: {
          running_at: at,
          run_phase: 'preparing',
          running_claim: crypto.randomUUID(),
          execution_owner: require('./ask-posnic-execution-owner').current(),
        },
        $inc: { run_attempts: 1 },
      },
      { returnDocument: 'after' }
    );
    if (!claim) continue;
    const claimed = {
      ...scope,
      _id: schedule._id,
      running_claim: claim.running_claim,
      enabled: true,
    };
    const meter = require('./ask-posnic-metrics.service').scheduledRun(scope.license);
    // The last outcome must still say "failed" for history and retry controls.
    // Keep the explicit request separate until this occurrence is settled.
    const manual = claim.last_status === 'requested' || claim.manual_retry === true;
    let delivering = false;
    try {
      const report = await meter.run(() => buildReport(claim));
      const checkpoint =
        claim.report === 'stockout_alert'
          ? { stock_checked_until: report.stockCheckedUntil, stock_after_id: report.stockAfterId }
          : {};
      if (
        claim.report === 'stockout_alert' &&
        (!(report.stockCheckedUntil instanceof Date) ||
          !(
            report.stockCheckedUntil <= at &&
            (report.stockCheckedUntil > claim.stock_checked_until ||
              (+report.stockCheckedUntil === +claim.stock_checked_until &&
                report.stockAfterId &&
                String(report.stockAfterId) > String(claim.stock_after_id || '')))
          ))
      )
        throw new Error('Invalid stock checkpoint.');
      if (beforeDelivery) await meter.run(() => beforeDelivery(claim, report));
      let quiet = monitors.get(claim.report)?.conditional && report.quiet === true;
      if (claim.exceptions_only && monitors.get(claim.report)?.exceptions) {
        if (typeof report.needsAttention !== 'boolean')
          throw new Error('The report could not verify exception counts.');
        quiet = !manual && !report.needsAttention;
      }
      if (claim.report === 'replenishment' && claim.frequency === 'watch') {
        // An open shortage is one event, even if more units sell. A recovery
        // removes the product so a later shortfall can notify the owner again.
        const previous = new Set(claim.proposal_items || []);
        const current = report.proposalItems;
        if (
          !Array.isArray(current) ||
          current.some(
            (id) =>
              typeof id !== 'string' || !/^(?:(?:supplier|cost|limit):)?[a-f0-9]{24}$/.test(id)
          )
        )
          throw new Error('Missing purchase proposal items.');
        checkpoint.proposal_items = current;
        quiet = quiet || (!manual && !current.some((id) => !previous.has(id)));
      }
      if (claim.report === 'low_stock' && claim.stock_alert === true) {
        if (
          !Number.isSafeInteger(report.stockCount) ||
          report.stockCount < 0 ||
          !/^[a-f0-9]{64}$/.test(report.stockDigest)
        )
          throw new Error('Missing low-stock watchlist.');
        checkpoint.stock_digest = report.stockDigest;
        quiet = !manual && (!report.stockCount || claim.stock_digest === report.stockDigest);
      }
      if (claim.report === 'stock_expiry' && claim.expiry_alert === true) {
        if (!Array.isArray(report.expiryRows)) throw new Error('Missing expiry stock records.');
        // Ignore the moving window label and countdown, but alert again on the last day.
        const snapshot = report.expiryRows
          .map((row) =>
            JSON.stringify([
              row.id,
              row.sku,
              row.name,
              Number(row.quantity),
              row.expiryDate,
              row.daysRemaining === 0,
            ])
          )
          .sort();
        checkpoint.expiry_snapshot = crypto
          .createHash('sha256')
          .update(JSON.stringify(snapshot))
          .digest('hex');
        quiet =
          !manual && (!snapshot.length || checkpoint.expiry_snapshot === claim.expiry_snapshot);
      }
      if (quiet) {
        const updated = await col.updateOne(
          { ...claimed, enabled: true },
          {
            ...activity('no_changes', at, meter),
            $set: {
              ...checkpoint,
              last_run_at: at,
              last_status: 'no_changes',
              last_error: null,
              next_run_at: nextRun(claim, at),
            },
            $unset: {
              running_at: '',
              running_claim: '',
              run_phase: '',
              manual_retry: '',
              preparation_failures: '',
              retry_period_at: '',
            },
          }
        );
        outcomes.push({
          id: String(schedule._id),
          status: updated.matchedCount ? 'no_changes' : 'superseded',
        });
        continue;
      }
      const permission = await col.updateOne(
        { ...claimed, run_phase: 'preparing', delivering_at: { $exists: false } },
        {
          $set: {
            run_phase: 'delivering',
            delivering_at: new Date(),
            // Save the precise end of the prepared page before contacting the provider.
            ...(claim.report === 'stockout_alert' ? { pending_stock_checkpoint: checkpoint } : {}),
          },
        }
      );
      if (permission.matchedCount !== 1)
        throw new Error('Delivery was paused or its claim changed.');
      delivering = true;
      meter.delivering();
      const receipt = await meter.run(() => deliver(claim, report));
      if (
        !receipt ||
        !['sent', 'queued'].includes(receipt.status) ||
        ![
          'sms',
          'smtp',
          'brevo',
          'sendgrid',
          'postmark',
          'resend',
          'whatsapp_cloud',
          'whatsapp_web',
          'whatsapp_connector',
        ].includes(receipt.provider) ||
        typeof receipt.reference !== 'string' ||
        !receipt.reference.trim() ||
        receipt.reference.length > 500 ||
        /[\r\n\0]/.test(receipt.reference) ||
        (receipt.status === 'queued' &&
          (receipt.provider !== 'whatsapp_connector' || !ObjectId.isValid(receipt.reference)))
      )
        throw new Error('Delivery acknowledgement is missing or invalid.');
      const status = receipt.status;
      // nextRun is strictly after the supplied instant. Rounding forward
      // would skip a delivery when the preceding job starts just before it.
      const following = nextRun(claim, at);
      const awaitingStock = status === 'queued' && claim.report === 'stockout_alert';
      const updated = await col.updateOne(claimed, {
        ...activity(status, at, meter),
        $set: {
          ...(awaitingStock ? {} : checkpoint),
          next_run_at: following,
          last_run_at: at,
          last_status: status,
          last_error: null,
          last_delivery: {
            status,
            provider: receipt.provider,
            reference: receipt.reference,
            recorded_at: new Date(),
          },
        },
        $unset: {
          running_at: '',
          running_claim: '',
          run_phase: '',
          delivering_at: '',
          manual_retry: '',
          preparation_failures: '',
          retry_period_at: '',
          ...(!awaitingStock ? { pending_stock_checkpoint: '' } : {}),
        },
      });
      outcomes.push({
        id: String(schedule._id),
        status: updated.matchedCount === 1 ? status : 'needs_review',
      });
    } catch (error) {
      // Only pre-delivery failures are safe to retry. Preserve the reporting
      // window, but re-read business data and authority on every attempt.
      const failures = (claim.preparation_failures || 0) + 1;
      const limit = claim.retry_limit ?? 2;
      const stop = failures > limit;
      const status = delivering ? 'needs_review' : stop ? 'suspended' : 'failed';
      // Persist only fixed messages. Report contents and internal error details
      // must stay out of the schedule list.
      const changed =
        error?.code === 'REGISTER_REPORT_CHANGED'
          ? 'Register'
          : error?.code === 'PRODUCT_REPORT_CHANGED'
            ? 'Product'
            : null;
      const updated = await col.updateOne(claimed, {
        ...activity(status, at, meter),
        $set: {
          last_run_at: at,
          last_status: status,
          last_error: delivering
            ? 'Delivery was not confirmed. Check the provider before re-enabling.'
            : changed
              ? changed +
                ' figures changed. Nothing was sent. ' +
                (stop
                  ? 'Review the ' +
                    (changed === 'Product' ? 'receipts' : 'register') +
                    ' before resuming.'
                  : 'Retry scheduled.')
              : stop
                ? 'Preparation stopped. Check owner access and report settings before resuming.'
                : 'Preparation failed. Check owner access and report settings.',
          ...(!delivering && !stop && manual ? { manual_retry: true } : {}),
          ...(!delivering
            ? { preparation_failures: failures, retry_period_at: reportingInstant(claim, at) }
            : {}),
          ...(delivering || stop
            ? { enabled: false }
            : { next_run_at: new Date(+at + 15 * 60 * 1000) }),
        },
        $unset: {
          running_at: '',
          running_claim: '',
          run_phase: '',
          delivering_at: '',
          ...(delivering || stop ? { manual_retry: '' } : {}),
        },
      });
      outcomes.push({
        id: String(schedule._id),
        status: updated.matchedCount === 1 ? status : delivering ? 'needs_review' : 'superseded',
      });
    }
  }
  return outcomes;
}

function committedStockPage(row) {
  const page = row.pending_stock_checkpoint;
  if (!page) return {};
  return { stock_checked_until: page.stock_checked_until, stock_after_id: page.stock_after_id };
}

async function reconcileQueued(db, { context, at = new Date() } = {}) {
  const col = db.collection(COLLECTION);
  const outbox = require('./whatsapp-outbox');
  // Apply the batch limit to actionable deliveries. An active queue must not hide
  // later acknowledgements. Join only the scoped status fields, never the message.
  const rows = await col
    .aggregate([
      {
        $match: {
          last_status: 'queued',
          ...(context
            ? { license: String(context.licenseId), branch_id: String(context.branchId) }
            : {}),
        },
      },
      {
        $project: {
          license: 1,
          branch_id: 1,
          'last_delivery.reference': 1,
          pending_stock_checkpoint: 1,
          ref: {
            $convert: {
              input: '$last_delivery.reference',
              to: 'objectId',
              onError: null,
              onNull: null,
            },
          },
        },
      },
      {
        $lookup: {
          from: outbox.OUTBOX,
          let: {
            ref: '$ref',
            job: { $toString: '$_id' },
            tenant: '$license',
            outlet: '$branch_id',
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$_id', '$$ref'] },
                    { $eq: ['$scheduled.id', '$$job'] },
                    { $eq: ['$scheduled.license', '$$tenant'] },
                    { $eq: ['$scheduled.branch_id', '$$outlet'] },
                  ],
                },
              },
            },
            {
              $project: { status: 1, claimed_at: 1, created_date: 1, updated_date: 1, sent_at: 1 },
            },
          ],
          as: 'queue',
        },
      },
      { $unwind: { path: '$queue', preserveNullAndEmptyArrays: true } },
      {
        $match: {
          $nor: [
            { 'queue.status': 'pending', 'queue.created_date': { $gt: new Date(+at - 86400000) } },
            {
              'queue.status': 'claimed',
              'queue.claimed_at': { $gt: new Date(+at - outbox.CLAIM_TTL_MS) },
            },
          ],
        },
      },
      { $limit: 500 },
    ])
    .toArray();
  for (const row of rows) {
    const reference = row.last_delivery?.reference;
    const queue = row.queue;
    if (queue?.status === 'pending' || queue?.status === 'claimed') {
      const paused = await db.collection(outbox.OUTBOX).updateOne(
        {
          _id: queue._id,
          status: queue.status,
          updated_date: queue.updated_date,
          'scheduled.id': String(row._id),
          'scheduled.license': row.license,
          'scheduled.branch_id': row.branch_id,
          ...(queue.status === 'claimed'
            ? { claimed_at: queue.claimed_at }
            : { created_date: queue.created_date }),
        },
        {
          $set: {
            status: 'needs_review',
            updated_date: at,
            error: 'Scheduled delivery was interrupted or expired. Review before sending again.',
          },
        }
      );
      if (paused.matchedCount !== 1) continue;
    }
    const sent = queue?.status === 'sent';
    await col.updateOne(
      {
        _id: row._id,
        license: row.license,
        branch_id: row.branch_id,
        last_status: 'queued',
        'last_delivery.reference': reference,
      },
      {
        ...activity(sent ? 'sent' : 'needs_review', at),
        ...(sent ? { $unset: { pending_stock_checkpoint: '' } } : {}),
        $set: {
          last_status: sent ? 'sent' : 'needs_review',
          ...(sent ? committedStockPage(row) : {}),
          'last_delivery.status': sent ? 'sent' : 'needs_review',
          last_error: sent
            ? null
            : 'Queued delivery was not confirmed. Review the connector record before re-enabling.',
          ...(sent ? { 'last_delivery.confirmed_at': queue.sent_at || at } : { enabled: false }),
        },
      }
    );
  }
}

function supportsReport(report, source) {
  return REPORTS.has(report) && !(source === 'messaging' && monitors.has(report));
}

module.exports = {
  supportsReport,
  committedStockPage,
  monitors,
  managementRequest,
  managementDirections,
  scheduleListFilter,
  listFollowUp,
  purchaseLimitQuestion,
  purchaseLimits,
  managementSummary,
  reminderQuestion,
  reminderFollowUp,
  reminderStatus,
  setupFromQuestion,
  recurringReview,
  dailyReportRequest,
  alertCondition,
  statementSchedule: require('./ai-assist-profit-statement').scheduleRequest,
  reviseClock,
  previewAnswer,
  previewQuestion,
  savedAnswer,
  clockReply,
  declineReply,
  budgetReply,
  save,
  pause,
  requestRun,
  list,
  remove,
  runDue,
  reconcileQueued,
  expiredClaim,
  nextRun,
  COLLECTION,
  FREQUENCIES,
  REPORTS,
};
