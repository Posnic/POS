'use strict';

const moment = require('moment-timezone');
const { branchTimezone } = require('../utils/date-preference');
const { reviewScopes, reviewSources } = require('./purchase-visibility');
const intents = ['supplier_performance', 'late_suppliers'];

function lateLanguage(text) {
  if (typeof text !== 'string') return;
  const phrase = text
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?.!।]+$/u, '');
  if (
    /^कौन(?: से|[ -]कौन से)? (?:वेंडर|सप्लायर|विक्रेता) (?:लेट डिलीवरी|देरी से डिलीवरी|देर से सप्लाई) करते हैं$/u.test(
      phrase
    )
  )
    return 'hi';
  if (
    /^(?:லேட் டெலிவரி|தாமதமாக (?:விநியோகம்|டெலிவரி)) செய்யும் (?:வெண்டர்கள்|சப்ளையர்கள்|வழங்குநர்கள்) யார்$/u.test(
      phrase
    )
  )
    return 'ta';
}

function topic(text) {
  if (lateLanguage(text)) return true;
  return (
    /\b(?:suppliers?|vendors?|distributors?)\b/i.test(text) &&
    /\b(?:performance|reliab\w*|punctual\w*|deliver\w*|ship\w*|arriv\w*|deadlines?|promis\w*|on[ -]time|delays?|tardy)\b/i.test(
      text
    ) &&
    !/\b(?:different amounts?|discrepanc\w*|quantities|mismatch\w*|payments?|pay|owe|overdue bills?|invoices?|prices?|costs?|send|create|edit|add|delete|schedule|tomorrow|next|when|expected|receive|cancel)\b/i.test(
      text
    )
  );
}
function intent(text) {
  if (lateLanguage(text)) return 'late_suppliers';
  if (!topic(text)) return;
  if (/\b(?:late|delays?|delayed|tardy|behind)\b/i.test(text)) return 'late_suppliers';
  if (/\b(?:performance|punctual\w*|reliab\w*|on[ -]time)\b/i.test(text))
    return 'supplier_performance';
}

function quantity(x) {
  if (typeof x !== 'number' && !(typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x))) return null;
  const v = Number(x) * 1000;
  return v >= 0 && Number.isSafeInteger(Math.round(v)) && Math.abs(v - Math.round(v)) < 1e-6
    ? Math.round(v)
    : null;
}
function add(map, key, x) {
  const n = quantity(x),
    total = (map.get(key) || 0) + n;
  if (!/^[a-f0-9]{24}$/i.test(key) || n === null || !Number.isSafeInteger(total)) return false;
  map.set(key, total);
  return true;
}

function assess(order, logs, zone, today, now) {
  const due = order.expected_date.toISOString().slice(0, 10);
  const unknown = { due, state: 'Unverified' };
  const plan = new Map(),
    events = [];
  if (order.unavailable?.length || !Array.isArray(order.items) || !order.items.length)
    return unknown;
  for (const item of order.items) {
    if (!add(plan, String(item.item_id), item.qty_ordered) || !quantity(item.qty_ordered))
      return unknown;
  }
  for (const receipt of order.links) {
    if (receipt.stock_movement_pending) return unknown;
    if (
      String(receipt.supplier_id) !== String(order.supplier_id) ||
      typeof receipt.receiving_id !== 'string' ||
      !receipt.receiving_id.trim() ||
      !['Open', 'Ordered', 'Partial', 'Received', 'PartialReturn', 'FullReturn', 'Closed'].includes(
        receipt.receiving_status
      ) ||
      !Array.isArray(receipt.items) ||
      !receipt.items.length
    )
      return unknown;
    const arrived = new Map();
    for (const item of receipt.items) {
      const open = ['Open', 'Ordered', 'Partial'].includes(receipt.receiving_status);
      const qty = item.qty_received ?? (open ? 0 : (item.item_quantity ?? item.quantity));
      if (!add(arrived, String(item.item_id ?? item.item), qty)) return unknown;
    }
    for (const batch of receipt.items_return || [])
      for (const line of batch.returnArray?.returnValue || []) {
        if (
          line.reduces_received_balance === true &&
          !add(arrived, String(line.item_id), line.item_quantity)
        )
          return unknown;
      }
    // An order date or a last edit cannot establish when stock was received.
    // Require the ledger to reconcile for each receipt before dating the order.
    for (const e of logs.get(receipt.receiving_id) || []) {
      const key = String(e.view_item_id),
        qty = quantity(e.item_quantity);
      if (!qty || !arrived.has(key) || !(e.date instanceof Date) || !(e.date <= now))
        return unknown;
      arrived.set(key, arrived.get(key) - qty);
      events.push({ key, qty, date: e.date });
    }
    if ([...arrived.values()].some((n) => n !== 0)) return unknown;
  }
  // An additional delivery after fulfilment does not make an on-time order late.
  for (const e of events.sort((a, b) => a.date - b.date)) {
    if (!plan.has(e.key)) continue;
    const remaining = plan.get(e.key) - e.qty;
    if (remaining > 0) plan.set(e.key, remaining);
    else plan.delete(e.key);
    if (!plan.size) {
      const completed = moment.tz(e.date, zone).format('YYYY-MM-DD');
      const days = moment.utc(completed).diff(moment.utc(due), 'days');
      return { due, completed, days: Math.max(days, 0), state: days > 0 ? 'Late' : 'On time' };
    }
  }
  if (
    order.status === 'closed' ||
    order.links.some((r) => r.closed_short) ||
    (order.items.some((i) => i.qty_received > 0) && !events.length)
  )
    return unknown;
  return { due, state: due < today ? 'Overdue' : 'Due today' };
}

// Rolling windows include today in the outlet's calendar. Use calendar
// boundaries rather than elapsed hours across daylight saving changes.
const calendar =
  /\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year)|(?:last|past|previous) [1-9]\d{0,2} days?)\b/i;
const continuation =
  /^(?:(?:what about|how about|and|for)\s+)?(?:the\s+)?(?:today|yesterday|(?:this|last|previous)\s+(?:week|month|year)|(?:last|past|previous)\s+[1-9]\d{0,2}\s+days?)[?!. ]*$/i;
function periodRange(requested, zone, now = new Date()) {
  const rolling = /^(?:last|past|previous) ([1-9]\d{0,2}) days?$/i.exec(requested);
  if (rolling) {
    const days = Number(rolling[1]);
    return {
      period: 'last_' + days + '_days',
      start_date: moment
        .tz(now, zone)
        .startOf('day')
        .subtract(days - 1, 'days')
        .toDate(),
      end_date: now,
    };
  }
  const { dateRange, periodFrom } = require('./ask-posnic.service');
  const period = periodFrom(requested);
  return { period, ...dateRange(period, zone, now) };
}
async function read(req, question, kind, prior) {
  const requested = question.match(calendar)?.[0];
  if (
    /\b(?:today|yesterday|last|previous|this|past|days?|weeks?|months?|years?|since|before|after|between|from|except|excluding|weekends?|weekdays?|business days?|20\d\d|named|for supplier|for vendor|quarters?|all time)\b/i.test(
      question.replace(calendar, '')
    )
  )
    return {
      answer:
        'I can compare all suppliers by due date for today, yesterday, this or last week, month or year, or the last 1 to 999 calendar days including today. I cannot apply that filter.',
      suggestions: ['Show supplier performance'],
    };
  const { branchId, licenseId } = req.tenantContext,
    db = req.db;
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const zone = branchTimezone(branch),
    now = new Date();
  const today = moment.tz(now, zone).format('YYYY-MM-DD');
  let first = moment.utc(today).subtract(12, 'months').add(1, 'day'),
    last = today;
  if (requested) {
    const { start_date, end_date } = periodRange(requested, zone, now);
    first = moment.utc(moment.tz(start_date, zone).format('YYYY-MM-DD'));
    last = moment.tz(end_date, zone).format('YYYY-MM-DD');
  }
  const dates = { $gte: first.toDate(), $lt: moment.utc(last).add(1, 'day').toDate() };
  const { wall, orders, receipts: receiving, incomplete } = await reviewScopes(req.tenantContext);
  const projection = {
    stock_movement_pending: 1,
    supplier_id: 1,
    supplier_name: 1,
    receiving_id: 1,
    expected_date: 1,
    receiving_status: 1,
    closed_short: 1,
    'items.item_id': 1,
    'items.item': 1,
    'items.item_quantity': 1,
    'items.quantity': 1,
    'items.qty_received': 1,
    'items_return.returnArray.returnValue': 1,
  };
  const records = await db
    .collection('purchase_orders')
    .aggregate(
      [
        { $match: { ...orders, expected_date: dates } },
        { $limit: 1001 },
        {
          $project: {
            supplier_id: 1,
            supplier_name: 1,
            expected_date: 1,
            po_id: 1,
            status: 1,
            items: 1,
          },
        },
        ...incomplete,
        {
          $lookup: {
            from: 'receivings',
            localField: '_id',
            foreignField: 'source_po_id',
            pipeline: [{ $match: receiving }, { $project: projection }],
            as: 'links',
          },
        },
        {
          $unionWith: {
            coll: 'receivings',
            pipeline: [
              { $match: { ...receiving, source_po_id: null, expected_date: dates } },
              { $limit: 1001 },
              { $project: projection },
              {
                $set: {
                  links: ['$$ROOT'],
                  po_id: '$receiving_id',
                  native: true,
                  status: {
                    $cond: [
                      { $in: ['$receiving_status', ['Open', 'Ordered', 'Partial']] },
                      'ordered',
                      'closed',
                    ],
                  },
                  items: {
                    $map: {
                      input: { $ifNull: ['$items', []] },
                      as: 'line',
                      in: { item_id: '$$line.item_id', qty_ordered: '$$line.item_quantity' },
                    },
                  },
                },
              },
            ],
          },
        },
        { $limit: 1001 },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  if (records.length > 1000)
    return {
      answer:
        'Over 1,000 orders are due in this period. I cannot rank suppliers from a partial sample.',
    };
  const refs = records
    .flatMap((o) => o.links.map((r) => r.receiving_id))
    .filter((v) => typeof v === 'string' && v);
  const logs = new Map();
  if (refs.length)
    for await (const e of await require('./purchase-arrivals').receiptArrivals(
      db,
      wall,
      refs,
      now
    )) {
      if (e.reversed) continue;
      if (!logs.has(e.reference)) logs.set(e.reference, []);
      logs.get(e.reference).push(e);
    }
  const groups = new Map();
  let missing = 0;
  for (const order of records) {
    const id = String(order.supplier_id);
    if (!/^[a-f0-9]{24}$/i.test(id)) {
      missing++;
      continue;
    }
    if (!groups.has(id))
      groups.set(id, {
        name: order.supplier_name || 'Unnamed supplier',
        lines: [],
        on: 0,
        late: 0,
        waiting: 0,
        today: 0,
        unknown: 0,
        delay: 0,
      });
    const group = groups.get(id);
    const result =
      order.native && ['PartialReturn', 'FullReturn'].includes(order.links[0].receiving_status)
        ? { due: order.expected_date.toISOString().slice(0, 10), state: 'Unverified' }
        : assess(order, logs, zone, today, now);
    if (result.state === 'Late') {
      group.late++;
      group.delay += result.days;
    } else if (result.state === 'On time') group.on++;
    else if (result.state === 'Overdue') group.waiting++;
    else if (result.state === 'Due today') group.today++;
    else if (result.state === 'Unverified') group.unknown++;
    group.lines.push([
      order.po_id || String(order._id),
      group.name,
      result.due,
      result.completed || '—',
      result.state,
      result.days ?? '—',
    ]);
  }
  const late = kind === 'late_suppliers',
    repeat =
      prior?.repeat_late === true ||
      /\b(?:frequent\w*|often|repeated\w*|regular\w*|keep|habit\w*)\b/i.test(question);
  const selected = [...groups.values()]
    .filter((g) => !late || g.late >= (repeat ? 2 : 1))
    .sort((a, b) => b.late - a.late || a.name.localeCompare(b.name));
  const window = first.format('YYYY-MM-DD') + ' to ' + last;
  const note =
    'Due dates ' +
    window +
    ' · ' +
    zone +
    '. On-time rate uses completed orders with verified stock arrivals. Overdue orders remain open. Unverified orders lack consistent arrival records.' +
    (missing ? ' Excluded ' + missing + ' without supplier ID.' : '');
  const count = records.length - missing;
  const locale = late && !repeat && lateLanguage(question);
  const answer =
    locale === 'hi'
      ? 'देर से डिलीवरी करने वाले सप्लायर: ' + selected.length + '\nतय तारीखें: ' + window
      : locale === 'ta'
        ? 'தாமதமாக விநியோகம் செய்த சப்ளையர்கள்: ' + selected.length + '\nகுறித்த தேதிகள்: ' + window
        : late
          ? selected.length +
            (selected.length === 1 ? ' supplier' : ' suppliers') +
            ' with ' +
            (repeat ? 'two or more late deliveries' : 'late deliveries') +
            ' for orders due ' +
            window +
            '.'
          : 'Reviewed ' +
            count +
            (count === 1 ? ' dated order' : ' dated orders') +
            ' across ' +
            groups.size +
            (groups.size === 1 ? ' supplier.' : ' suppliers.');
  const purchase_sources = reviewSources(records);
  if (!selected.length)
    return {
      purchase_sources,
      answer: locale && !missing ? answer : answer + ' ' + note,
      period: window,
      repeat_late: repeat,
    };
  const labels = require('./ai-assist-supplier-labels')(
    new Map(Array.from(groups, ([id, g]) => [id, g.name]))
  );
  for (const [id, g] of groups) {
    g.name = labels.get(id);
    for (const line of g.lines) line[1] = g.name;
  }
  const showToday = selected.some((g) => g.today);
  const rows = selected.map((g) => [
    g.name,
    g.lines.length,
    g.on + g.late ? ((100 * g.on) / (g.on + g.late)).toFixed(1) + '%' : '—',
    g.late,
    g.late ? (g.delay / g.late).toFixed(1) : '—',
    g.waiting,
    g.unknown,
    ...(showToday ? [g.today] : []),
  ]);
  const details = selected.flatMap((g) =>
    g.lines.sort((a, b) => b[2].localeCompare(a[2]) || a[0].localeCompare(b[0]))
  );
  return {
    purchase_sources,
    answer,
    period: window,
    repeat_late: repeat,
    presentations: [
      {
        version: 1,
        title: late ? 'Late deliveries by supplier' : 'Supplier delivery performance',
        layout: 'visitHistory',
        paginate: true,
        columns: [
          'Supplier',
          'Orders',
          'On time',
          'Late',
          'Avg days late',
          'Overdue',
          'Unverified',
          ...(showToday ? ['Due today'] : []),
        ],
        rows,
        note,
      },
      {
        version: 1,
        title: 'Delivery records',
        paginate: true,
        layout: 'visitHistory',
        columns: ['Order', 'Supplier', 'Due', 'Completed', 'Status', 'Days late'],
        rows: details,
        supplierGroups: selected.flatMap((g, i) => g.lines.map(() => i)),
        note: 'Completed on the day the last ordered unit arrived. Returns after delivery do not change this date.',
      },
    ],
  };
}
module.exports = { topic, intent, intents, read, calendar, continuation, periodRange };
