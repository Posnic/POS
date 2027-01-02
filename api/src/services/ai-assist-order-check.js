'use strict';

const { createHash } = require('node:crypto');
const performance = require('./ai-assist-supplier-performance');
const platform = require('./ask-posnic-platform.service');
const pricing = require('./ai-assist-supplier-prices');
const { reviewScopes, reviewSources } = require('./purchase-visibility');
const { ObjectId } = require('mongodb');
const { branchTimezone } = require('../utils/date-preference');
const moment = require('moment-timezone');
const { snapshot, toMinor } = require('../utils/currency');

function discovery(question) {
  return (
    /\b(?:vendors?|suppliers?|deliveries|shipments?|receipts?)\b/i.test(question) &&
    /\b(?:ordered|orders?|pos?)\b/i.test(question) &&
    /\b(?:line up|agree|tally|match\w*|align\w*|different|differ\w*|missing|wrong|extra|fewer|more|less|short|compare\w*|discrepanc\w*)\b/i.test(
      question
    ) &&
    !/\b(?:pay|return|place|cancel|create|order more|change|send|late|due|expected|customers?|sales|when|arriving|eta)\b/i.test(
      question
    )
  );
}
function intent(question) {
  const supplier = performance.intent(question);
  if (supplier) return supplier;
  if (
    !/\b(?:purchase orders?|pos?)\b/i.test(question) ||
    /\b(?:create|add|receive|cancel|delete|edit|update|send|pay|approve|how to)\b/i.test(question)
  )
    return;
  if (
    /\b(?:discrepanc\w*|mismatch\w*|differences?|exceptions?|shortages?|over[ -]?deliver\w*|short[ -]?deliver\w*|variances?)\b/i.test(
      question
    )
  )
    return 'order_exceptions';
  if (
    /\b(?:match\w*|compare|reconcile|check|verify|against)\b/i.test(question) &&
    /\b(?:invoices?|bills?|receipts?|deliveries|receivings?)\b/i.test(question)
  )
    return 'order_match';
}

function number(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)))
    return null;
  const n = Number(value);
  return n >= 0 && n < Number.MAX_SAFE_INTEGER / 1000 ? n : null;
}
function units(value) {
  const n = number(value);
  return n === null || Math.abs(Math.round(n * 1000) - n * 1000) > 1e-6
    ? null
    : Math.round(n * 1000);
}
const key = (value) => (/^[a-f0-9]{24}$/i.test(String(value)) ? String(value).toLowerCase() : null);

// The POS tolerance is half a currency unit, per receipt. Keep the invoice's
// stored precision and never infer a historical currency from today's outlet.
function invoiceDetail(receipt, reference, issues) {
  if (receipt.invoice_total_declared == null) return reference + ' invoice total missing';
  const saved = snapshot(receipt);
  const money = {
    currencyCode: saved.currencyCode,
    currencyDigits: Math.max(2, saved.currencyDigits),
  };
  const factor = 10 ** money.currencyDigits;
  const format = (minor) => {
    const digits = String(minor).padStart(money.currencyDigits + 1, '0');
    return digits.slice(0, -money.currencyDigits) + '.' + digits.slice(-money.currencyDigits);
  };
  const amount = (value) => {
    if (number(value) === null) return null;
    if (
      typeof value === 'string' &&
      /[1-9]/.test((value.split('.')[1] || '').slice(money.currencyDigits))
    )
      return null;
    try {
      const minor = toMinor(value, money);
      return minor / factor === Number(value) ? minor : null;
    } catch {
      return null;
    }
  };
  const declared = amount(receipt.invoice_total_declared);
  const recorded = amount(receipt.total_amount);
  if (declared === null || recorded === null) {
    issues.add('Verify invoice amount');
    return reference + ' invoice amount unverified';
  }
  const delta = declared - recorded;
  if (Math.abs(delta) > factor / 2) issues.add('Invoice total differs');
  const code = money.currencyCode ? money.currencyCode + ' ' : '';
  const difference = delta
    ? ' (' + format(Math.abs(delta)) + (delta > 0 ? ' higher)' : ' lower)')
    : '';
  return (
    reference +
    ' recorded ' +
    code +
    format(recorded) +
    ', invoiced ' +
    format(declared) +
    difference
  );
}

function reconcile(po) {
  const lines = new Map(),
    issues = new Set(),
    references = [],
    invoices = [];
  function line(id, label) {
    const k = key(id);
    if (!k) {
      issues.add('Missing item ID');
      return;
    }
    if (!lines.has(k))
      lines.set(k, {
        name: label || k,
        ordered: 0,
        arrived: 0,
        costs: new Set(),
        prices: new Set(),
      });
    return lines.get(k);
  }
  function add(row, field, value) {
    const n = units(value);
    if (n === null || !Number.isSafeInteger(row[field] + n)) {
      issues.add('Invalid quantity');
      row.invalid = true;
    } else row[field] += n;
  }
  if (!po.items?.length) issues.add('No order lines');
  for (const item of po.items || []) {
    const row = line(item.item_id, item.item_name);
    if (!row) continue;
    if (!units(item.qty_ordered)) issues.add('Invalid order quantity');
    add(row, 'ordered', item.qty_ordered);
    row.costs.add(number(item.unit_cost));
  }
  for (const r of po.links) {
    references.push(r.receiving_id || String(r._id));
    if (!key(po.supplier_id) || !key(r.supplier_id)) issues.add('Verify supplier ID');
    else if (key(po.supplier_id) !== key(r.supplier_id)) issues.add('Supplier differs');
    invoices.push(invoiceDetail(r, references.at(-1), issues));
    if (
      !['Open', 'Ordered', 'Partial', 'Received', 'PartialReturn', 'FullReturn', 'Closed'].includes(
        r.receiving_status
      )
    )
      issues.add('Verify receipt status');
    if (!r.items?.length) issues.add('Check empty receipt');
    for (const item of r.items || []) {
      const row = line(item.item_id ?? item.item, item.item_name);
      if (!row) continue;
      // Same arrival semantics as po-receive-bridge, without the PO mirror's cap.
      const pending = ['Ordered', 'Open', 'Partial'].includes(r.receiving_status);
      add(
        row,
        'arrived',
        item.qty_received ?? (pending ? 0 : (item.item_quantity ?? item.quantity))
      );
      row.prices.add(number(item.item_price));
    }
    for (const batch of r.items_return || [])
      for (const item of batch.returnArray?.returnValue || []) {
        if (item.reduces_received_balance !== true) continue;
        const row = line(item.item_id, item.item_name);
        if (row) add(row, 'arrived', item.item_quantity);
      }
  }
  if (!po.links.length) issues.add('No linked receipt');
  if (po.unavailable?.length)
    return {
      row: [
        po.po_id || String(po._id),
        po.supplier_name || 'Unknown',
        references.join(', ') || '—',
        'Unverified quantities. Check the linked receipts.',
        '—',
      ],
      review: true,
    };
  if (po.links.some((r) => r.stock_movement_pending))
    return {
      row: [
        po.po_id || String(po._id),
        po.supplier_name || 'Unknown',
        references.join(', ') || '—',
        'Unfinished stock movement. Check the receipt and stock log.',
        '—',
      ],
      review: true,
    };
  const differences = invoices;
  const missing = po.links.some((r) => r.invoice_total_declared == null);
  for (const row of lines.values()) {
    if (row.invalid) continue;
    if (!row.costs.size) issues.add('Unordered product');
    if (row.costs.size > 1 || row.costs.has(null) || row.prices.has(null))
      issues.add('Verify unit cost');
    else if (row.costs.size && [...row.prices].some((v) => !row.costs.has(v))) {
      issues.add('Unit cost differs');
      differences.push(
        row.name + ' cost ' + [...row.costs].join('/') + ' → ' + [...row.prices].join('/')
      );
    }
    if (row.ordered !== row.arrived) {
      issues.add(
        row.arrived > row.ordered
          ? 'Over-delivered'
          : po.status === 'closed'
            ? 'Closed short'
            : 'Outstanding'
      );
      differences.push(row.name + ' ' + row.ordered / 1000 + ' → ' + row.arrived / 1000);
    }
  }
  return {
    row: [
      po.po_id || String(po._id),
      po.supplier_name || 'Unknown',
      references.join(', ') || '—',
      [...issues].join(' · ') || (missing ? 'Receipts agree · Invoice unchecked' : 'Matched'),
      differences.join('; ') || '—',
    ],
    review: issues.size > 0,
    unchecked: missing && !issues.size,
  };
}

function canRead(req, preferences) {
  return (
    pricing.canRead(req, preferences) &&
    require('./ai-assist-operator').allowed(req.user, 'receiving', 'read')
  );
}
async function read(req, question, preferences, kind, prior) {
  if (!canRead(req, preferences))
    throw Object.assign(new Error('Receiving and financial access are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const scope = { branch_id: String(branchId) };
  const data = { intent: kind, mode: 'direct', scope, metrics: [] };
  // Remove exactly one recognized period. Keep any other dates or supplier
  // qualifiers visible to the unsupported-filter check below.
  const normalized = question.replace(/\s+/g, ' ');
  const period = normalized.match(performance.calendar);
  const requested = period?.[0];
  const remainder = period
    ? normalized.slice(0, period.index).replace(/\b(?:for|during|in) (?:the )?$/i, '') +
      ' ' +
      normalized.slice(period.index + requested.length)
    : normalized;
  if (performance.intents.includes(kind))
    Object.assign(data, await performance.read(req, normalized, kind, prior));
  else if (
    /\b(?:today|yesterday|tomorrow|last|previous|next|this|past|days?|weeks?|months?|quarters?|years?|since|before|after|only|between|excluding|weekends?|weekdays?|from|for|except|20\d\d|named|all time|supplier\s+\w+\s+only)\b|#|\b(?:po|inv)[- ]?\d/i.test(
      remainder
    )
  ) {
    data.answer =
      'I can compare the latest 100 purchase orders at this outlet with their linked receipts. I cannot apply that filter here.';
    data.suggestions = ['Match supplier invoices with purchase orders'];
  } else {
    const {
      orders: orderScope,
      receipts: receiptScope,
      incomplete,
    } = await reviewScopes(req.tenantContext);
    const dateFilter = {};
    if (requested) {
      const branch = await req.db
        .collection('branches')
        .findOne({ _id: branchId, license: licenseId });
      if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
      const zone = branchTimezone(branch);
      const { period, start_date, end_date } = performance.periodRange(requested, zone);
      data.period = period;
      dateFilter.order_date = { $gte: start_date, $lte: end_date };
      Object.assign(scope, {
        from: start_date.toISOString(),
        to: end_date.toISOString(),
        timezone: zone,
      });
    }
    // Select by issue date. Later receipts still contribute to each selected order.
    const orders = await req.db
      .collection('purchase_orders')
      .aggregate(
        [
          { $match: { ...orderScope, ...dateFilter } },
          { $sort: { order_date: -1, _id: -1 } },
          { $limit: 101 },
          {
            $project: {
              po_id: 1,
              supplier_id: 1,
              supplier_name: 1,
              status: 1,
              items: 1,
              order_date: 1,
            },
          },
          ...incomplete,
          {
            $lookup: {
              from: 'receivings',
              localField: '_id',
              foreignField: 'source_po_id',
              pipeline: [
                { $match: receiptScope },
                { $sort: { date: 1, _id: 1 } },
                {
                  $project: {
                    stock_movement_pending: 1,
                    receiving_id: 1,
                    supplier_id: 1,
                    items: 1,
                    items_return: 1,
                    receiving_status: 1,
                    invoice_total_declared: 1,
                    currencyCode: 1,
                    currencyDigits: 1,
                    total_amount: 1,
                  },
                },
              ],
              as: 'links',
            },
          },
        ],
        { maxTimeMS: 15000 }
      )
      .toArray();
    const truncated = orders.length > 100;
    if (truncated) orders.pop();
    data.purchase_sources = reviewSources(orders);
    const checked = orders.map((po) => {
      const result = reconcile(po);
      if (requested) result.row.push(moment.tz(po.order_date, scope.timezone).format('YYYY-MM-DD'));
      return { ...result, id: String(po._id) };
    });
    const flagged = checked.filter((x) => x.review);
    const unchecked = checked.filter((x) => x.unchecked).length;
    const visible = kind === 'order_exceptions' ? flagged : checked;
    data.answer = orders.length
      ? 'Checked ' +
        orders.length +
        (orders.length === 1 ? ' purchase order. ' : ' purchase orders. ') +
        flagged.length +
        (flagged.length === 1 ? ' needs review. ' : ' need review. ') +
        (orders.length - flagged.length - unchecked) +
        ' matched.' +
        (unchecked
          ? '\nMissing invoice totals on ' + unchecked + (unchecked === 1 ? ' order.' : ' orders.')
          : '')
      : 'No issued purchase orders found at this outlet.';
    if (requested) {
      const date = (v) => moment.tz(v, scope.timezone).format('YYYY-MM-DD');
      data.answer =
        'Order dates ' +
        date(scope.from) +
        ' to ' +
        date(scope.to) +
        ' (' +
        scope.timezone +
        '). ' +
        (orders.length ? data.answer : 'No issued purchase orders found for these dates.');
    }
    if (truncated)
      data.answer += ' Only the latest 100 orders were checked. Earlier orders are excluded.';
    if (visible.length)
      data.presentation = {
        version: 1,
        title:
          kind === 'order_exceptions'
            ? 'Purchase order exceptions'
            : 'Order and receipt comparison',
        layout: 'visitHistory',
        paginate: true,
        orderIds: visible.map((x) => x.id),
        rows: visible.map((x) => x.row),
        columns: [
          'Order',
          'Supplier',
          'Receipts',
          'Check',
          'Ordered → actual',
          ...(requested ? ['Issued'] : []),
        ],
        note:
          (requested
            ? 'Order issue dates in this period. Includes later linked receipts. '
            : 'Latest 100 issued orders. Uses linked receipts only. ') +
          (truncated ? 'Limited to the latest 100 orders. ' : '') +
          'Quantities count arrivals before returns. Outstanding units can still be in transit. Invoice totals are checked against the recorded purchase when declared, using the POS tolerance of 0.50.',
      };
  }
  if (data.presentation || data.presentations) {
    const window = requested?.toLowerCase() || '';
    const repeat = data.repeat_late === true;
    // Compare the complete reviewed result, including both delivery tables and their ordering.
    // This digest never grants access. The server derives the shop and operator from the session.
    // Ongoing periods end at the instant of each query. Compare outlet calendar
    // dates and exact rows so a later click with identical records stays valid.
    const range = scope.to
      ? { ...scope, to: moment.tz(scope.to, scope.timezone).format('YYYY-MM-DD') }
      : scope;
    const check = createHash('sha256')
      .update(
        JSON.stringify([
          String(licenseId),
          String(req.user._id),
          range,
          kind,
          window,
          repeat,
          data.period,
          data.presentation || data.presentations,
        ])
      )
      .digest('hex');
    data.purchase_export = { window, repeat, check };
  } else if (data.purchase_sources) {
    // Even an empty result can become inaccurate when a delivery is posted.
    // Keep the period with private source IDs, without offering an empty CSV.
    data.purchase_sources.window = requested?.toLowerCase() || '';
  }
  return data;
}

async function checkExport(req, res) {
  const { report_branch, intent: kind, window, repeat, check } = req.body || {};
  if (report_branch !== String(req.tenantContext.branchId) || !req.assistAccess?.cloud)
    return res
      .status(403)
      .json({ type: 'error', message: 'Return to the original outlet to download this report.' });
  if (
    !intents.includes(kind) ||
    typeof repeat !== 'boolean' ||
    typeof window !== 'string' ||
    (window && window.match(performance.calendar)?.[0] !== window) ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a new purchase report.' });
  const preferences = await platform.getPreferences(req);
  const result = await read(req, window, preferences, kind, { repeat_late: repeat });
  if (result.purchase_export?.check !== check)
    return res.status(409).json({
      type: 'error',
      message: 'Purchase records or report dates changed. Run the report again before downloading.',
    });
  return res.json({
    type: 'success',
    data: { check, period: result.period, views: result.presentations || [result.presentation] },
  });
}

// Keep source IDs in the saved message only. A later change to one
// purchase must not disclose that purchase through a previous summary.
async function savedAccess(req, preferences, chats, stale = new Map()) {
  const reports = new Map(),
    orderIds = new Set(),
    receiptIds = new Set(),
    windows = new Map();
  if (!req.assistAccess?.cloud || !canRead(req, preferences)) return () => false;
  for (const chat of chats)
    for (const { role, payload } of chat.messages || []) {
      if (
        role !== 'assistant' ||
        !intents.includes(payload?.intent) ||
        payload.scope?.branch_id !== String(req.tenantContext.branchId)
      )
        continue;
      const refs = payload.purchase_sources;
      if (!refs) {
        if ((!payload.presentation && !payload.presentations) || payload.purchase_export?.check)
          reports.set(payload, { orders: [], receipts: [] });
        continue;
      }
      if (
        ![refs.orders, refs.receipts].every(
          (list) =>
            Array.isArray(list) &&
            list.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id))
        )
      )
        continue;
      reports.set(payload, refs);
      for (const id of refs.orders) orderIds.add(id);
      for (const id of refs.receipts) receiptIds.add(id);
    }
  const orders = new Set(),
    receipts = new Set();
  if (orderIds.size || receiptIds.size) {
    const filters = await reviewScopes(req.tenantContext);
    for (const [collection, filter, ids, visible] of [
      ['purchase_orders', filters.orders, orderIds, orders],
      ['receivings', filters.receipts, receiptIds, receipts],
    ]) {
      if (!ids.size) continue;
      const cursor = req.db
        .collection(collection)
        .find(
          { ...filter, _id: { $in: Array.from(ids, (id) => new ObjectId(id)) } },
          { projection: { _id: 1 } }
        )
        .maxTimeMS(15000);
      for await (const doc of cursor) visible.add(String(doc._id));
    }
  }
  // A receipt can remain visible while its quantity changes or an arrival
  // is reversed. Rebuild each distinct report once across the whole page.
  const visible = new Set();
  for (const [payload, refs] of reports) {
    if (
      !refs.orders.every((id) => orders.has(id)) ||
      !refs.receipts.every((id) => receipts.has(id))
    )
      continue;
    const table = payload.presentation || payload.presentations;
    if (!table && refs.window === undefined) {
      visible.add(payload);
      continue;
    }
    const window = table ? payload.purchase_export?.window : refs.window;
    const repeat = table ? payload.purchase_export?.repeat : payload.repeat_late === true;
    if (
      typeof window !== 'string' ||
      (window && window.match(performance.calendar)?.[0] !== window) ||
      typeof repeat !== 'boolean' ||
      (table && !/^[a-f0-9]{64}$/.test(payload.purchase_export?.check))
    )
      continue;
    const key = JSON.stringify([payload.intent, window, repeat]);
    if (!windows.has(key)) windows.set(key, []);
    windows.get(key).push(payload);
  }
  for (const [key, snapshots] of windows) {
    const [intent, window, repeat] = JSON.parse(key);
    const current = await read(req, window, preferences, intent, { repeat_late: repeat });
    // A saved follow-up may only say "what about today?". Rebuild a
    // standalone read request from the validated filters, never stored prose.
    const prompt = {
      order_match: 'Match supplier invoices with purchase orders',
      order_exceptions: 'Show purchase order discrepancies',
      supplier_performance: 'Generate a supplier performance report',
      late_suppliers: repeat
        ? 'Identify suppliers that frequently deliver late'
        : 'Identify suppliers that deliver late',
    }[intent];
    const refresh = prompt + (window ? ' for ' + window : '');
    const views = JSON.stringify(current.presentation || current.presentations);
    for (const payload of snapshots) {
      if (
        current.purchase_export?.check === payload.purchase_export?.check &&
        current.answer === payload.answer &&
        current.period === payload.period &&
        views === JSON.stringify(payload.presentation || payload.presentations)
      )
        visible.add(payload);
      else stale.set(payload, refresh);
    }
  }
  return (payload) => visible.has(payload);
}

async function fromChat(req, question, preferences, kind, prior) {
  const data = await read(req, question, preferences, kind, prior);
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', data);
  delete data.purchase_sources;
  await platform.audit(req, 'question', { intent: kind });
  return data;
}
const intents = [...performance.intents, 'order_match', 'order_exceptions'];
function guidance(question, community, unverified = false) {
  const how = /^(?:how (?:do i|can i|to)|where (?:do i|can i)) /i;
  if ((community || unverified) && performance.intent(question) === 'late_suppliers') {
    if (/\p{Script=Devanagari}/u.test(question))
      return 'Purchases में सप्लायर का ऑर्डर खोलें।\nतय तारीख की तुलना पूरी मात्रा मिलने की तारीख से करें।';
    if (/\p{Script=Tamil}/u.test(question))
      return 'Purchases இல் சப்ளையரின் ஆர்டரைத் திறக்கவும்.\nகுறித்த தேதியுடன் முழு அளவும் கிடைத்த தேதியை ஒப்பிடவும்.';
    return 'Open the supplier’s order in Purchases.\nCompare the due date with the date the last ordered unit arrived.';
  }
  if (!community && !how.test(question)) return null;
  const kind = intent(question.replace(how, ''));
  if (kind === 'order_match')
    return 'Open the order in Purchases and check its receipts.\nCompare the supplier invoice with each purchase total.';
  if (kind === 'order_exceptions')
    return 'In Purchases, compare ordered and received quantities.\nCheck the supplier, unit costs and invoice total.';
  return null;
}

module.exports = {
  guidance,
  savedAccess,
  discovery,
  intent,
  canRead,
  fromChat,
  checkExport,
  intents,
};
