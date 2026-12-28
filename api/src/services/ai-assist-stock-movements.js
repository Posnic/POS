'use strict';

const { ObjectId } = require('mongodb');
const { branchScope } = require('../utils/item-barcodes');
const Base = require('../models/base.model');
const { allowed } = require('./ai-assist-operator');
const platform = require('./ask-posnic-platform.service');
const { periodFrom } = require('./ask-posnic.service');
const { reportWindow, calendarOnly, rollingWindows } = require('./ai-assist-largest-bill');
const { branchTimezone } = require('../utils/date-preference');

const { splitWindow } = require('./ai-assist-report-window');

// Parse a correction separately from a fresh report. Only a recent stock
// answer in the same outlet may supply the filters that were left out.
function refinement(question) {
  const { text, when } = splitWindow(question);
  const phrase = text
    .replace(/^(?:(?:what about|how about|and|show me|show|now|please|only|just)\b\s*)+/i, '')
    .replace(/(?:\s+only)?(?:\s+please)?$/i, '')
    .trim();
  if (when && /^(?:the|for|for the)?$/i.test(phrase)) return { when };
  if (!when) {
    if (calendarOnly.test(phrase)) return { when: phrase };
    const period = phrase.replace(/^(?:for )?(?:the )?/i, '');
    if (rollingWindows(period)[0]?.[0] === period) return { when: period };
  }
  const sku = /(?:^| )(?:for )?sku ([\w.-]+)$/i.exec(phrase);
  const filter = (sku ? phrase.slice(0, sku.index) : phrase).toLowerCase();
  if (!filter && sku) return { item: sku[1], when };
  const transfer = /^(?:(?:stock|inventory) )?transfers (.+)$/.exec(filter);
  const flow = transfer && transferDirection(transfer[1]);
  if (flow) return { filter: flow, item: sku?.[1], when };
  const direction = /^(incoming|outgoing|both)(?: (?:stock )?transfers)?$/.exec(filter);
  if (direction) return { filter: direction[1], item: sku?.[1], when };
  if (['both directions', 'transfers', 'all movements'].includes(filter))
    return { filter, item: sku?.[1], when };
}

function refine(change, previous, branch) {
  if (!change || previous?.intent !== 'stock_movements' || previous.scope?.branch_id !== branch)
    return;
  const { filter, item, when } = change;
  const calendar = when || previous.stock_window;
  if (!calendar) return;
  let direction = previous.stock_direction;
  if (filter === 'both' && !['incoming', 'outgoing', 'both'].includes(direction)) return;
  if (filter === 'all movements') direction = undefined;
  else if (filter) direction = ['both directions', 'transfers'].includes(filter) ? 'both' : filter;
  return {
    direction,
    item: item || previous.stock_item,
    itemId: item ? undefined : previous.stock_item_id,
    when: calendar,
  };
}

// Only a complete current-outlet phrase can be dropped. A named counterparty
// needs its own filter and must never be reported as the whole outlet.
function transferDirection(phrase) {
  const local = phrase.replace(
    / (?:this|our|my|the current|the active) (?:outlet|branch|store|shop)$/i,
    ''
  );
  if (
    /^(?:out|outbound|outgoing)$/i.test(phrase) ||
    (local !== phrase && /^(?:out of|from)$/i.test(local))
  )
    return 'outgoing';
  if (
    /^(?:in|inbound|incoming)$/i.test(phrase) ||
    (local !== phrase && /^(?:in|into|to)$/i.test(local))
  )
    return 'incoming';
}

function transferHistory(text) {
  const report = text.replace(
    /^(?:please )?(?:(?:show|list|find|display)(?: me)?|which|what) (?:all |the )?/i,
    ''
  );
  const sku = / for sku ([\w.-]+)$/i.exec(report);
  const stem = sku ? report.slice(0, sku.index) : report;
  const movement =
    /^(?:stock|inventory|items|products|goods|skus) (?:(?:(?:was|were|has been|have been) )?(?:transferred|moved)|did (?:we|i) transfer) (.+)$/i.exec(
      stem
    ) || /^(?:stock|inventory) transfers (.+)$/i.exec(stem);
  const direction = movement && transferDirection(movement[1]);
  if (direction) return { direction, item: sku?.[1] || '' };
}

function query(question) {
  const { text, when } = splitWindow(question);
  if (
    /^(?:(?:which|what) (?:items?|products?|skus?) (?:got|were|are|have been|were marked as) (?:damaged|broken)|(?:show|list|find)(?: me)? (?:the |all )?(?:damaged (?:items|products|stock)|(?:inventory |stock )?damage (?:entries|history|report|records)))$/i.test(
      text
    )
  )
    return { item: '', direction: 'damage', when: when || 'today' };
  const review = require('./ai-assist-stock-outliers').parse(text);
  if (review) return { ...review, when: when || 'today' };
  const history = transferHistory(text);
  if (history) return { ...history, when: when || 'today' };
  const transfer =
    /^(?:(?:please )?(?:show|list)(?: me)? )?(?:the )?(?:(incoming|outgoing) )?(?:stock|inventory) transfers?(?: (?:for|of) (.+))?$/i.exec(
      text
    );
  if (transfer)
    return {
      item: transfer[2]?.trim() || '',
      when: when || 'today',
      direction: transfer[1]?.toLowerCase() || 'both',
    };
  const match =
    /^(?:(?:please )?(?:show|list|explain)(?: me)? )?(?:the )?(?:stock|inventory) (?:movements?|history|ledger)(?: (?:for|of) (.+))?$/i.exec(
      text
    ) ||
    /^why did (?:the )?(?:stock|inventory) (?:for|of) (.+?) (?:change|drop|rise|fall)$/i.exec(text);
  return match ? { item: match[1]?.trim() || '', when: when || 'today' } : null;
}
// Convert stored strings and BSON numbers through their decimal text.
// Subtract before converting to display numbers so two large, close balances
// still produce a change at the till's nine-place stock precision.
function ledgerQuantity(field) {
  return {
    $let: {
      vars: {
        qty: {
          $cond: [
            { $in: [{ $type: field }, ['string', 'int', 'long', 'double', 'decimal']] },
            {
              $convert: { input: { $toString: field }, to: 'decimal', onError: null, onNull: null },
            },
            null,
          ],
        },
      },
      in: {
        $cond: [
          {
            $and: [
              { $gte: ['$$qty', -Number.MAX_SAFE_INTEGER] },
              { $lte: ['$$qty', Number.MAX_SAFE_INTEGER] },
              { $eq: ['$$qty', { $round: ['$$qty', 9] }] },
            ],
          },
          '$$qty',
          null,
        ],
      },
    },
  };
}
const exportLimit = 1000;
const digest = (value) =>
  require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function readLedger(collection, filter, reconcile) {
  const latest = { date: -1, _id: -1 };
  const pipeline = [{ $match: filter }];
  // Fetch one extra entry to distinguish a complete export from a preview.
  // A single SKU still reconciles the entire period, even above this cap.
  if (!reconcile) pipeline.push({ $sort: latest }, { $limit: exportLimit + 1 });
  pipeline.push(
    {
      $project: {
        item_name: 1,
        process: 1,
        date: 1,
        note: 1,
        opening: ledgerQuantity('$opening_balance'),
        closing: ledgerQuantity('$closing_balance'),
      },
    },
    { $set: { change: { $subtract: ['$closing', '$opening'] } } }
  );
  const options = { maxTimeMS: 15000, allowDiskUse: true };
  // Retain the original 50-row preview even if a long imported note
  // prevents collecting the rest of the file in a bounded result.
  const pages = {
    head: [{ $limit: 50 }],
    tail: [
      { $skip: 50 },
      { $limit: exportLimit + 1 - 50 },
      {
        $replaceWith: {
          $cond: [{ $lte: [{ $bsonSize: '$$ROOT' }, 8192] }, '$$ROOT', { oversized: true }],
        },
      },
    ],
  };
  if (!reconcile) {
    const [page] = await collection.aggregate([...pipeline, { $facet: pages }], options).toArray();
    return { logs: page.head.concat(page.tail) };
  }
  const [page] = await collection
    .aggregate(
      [
        ...pipeline,
        {
          $setWindowFields: {
            sortBy: latest,
            output: {
              newerOpening: { $shift: { output: '$opening', by: -1, default: null } },
            },
          },
        },
        {
          $facet: {
            head: [{ $sort: latest }, ...pages.head],
            tail: [{ $sort: latest }, ...pages.tail],
            balances: [
              {
                $group: {
                  _id: null,
                  count: { $sum: 1 },
                  before: { $bottom: { sortBy: latest, output: '$opening' } },
                  after: { $top: { sortBy: latest, output: '$closing' } },
                  gaps: {
                    $sum: {
                      $cond: [
                        {
                          $and: [
                            { $ne: ['$opening', null] },
                            { $ne: ['$closing', null] },
                            {
                              $or: [
                                { $eq: ['$newerOpening', null] },
                                { $eq: ['$newerOpening', '$closing'] },
                              ],
                            },
                          ],
                        },
                        0,
                        1,
                      ],
                    },
                  },
                },
              },
              { $set: { change: { $subtract: ['$after', '$before'] } } },
            ],
          },
        },
      ],
      options
    )
    .toArray();
  return { logs: page.head.concat(page.tail), balances: page.balances[0] };
}

// Keep the normal numeric table format, but retain a decimal string if
// converting it to a JavaScript number would change the recorded value.
function displayQuantity(value) {
  if (value == null) return '—';
  const text = value.toString();
  const number = Number(text);
  if (!Number.isFinite(number)) return '—';
  const canonical = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/[.]$/, '') : s);
  return canonical(number.toFixed(9)) === canonical(text) || String(number) === text.toLowerCase()
    ? number
    : text;
}

const canRead = (req) => allowed(req.user, 'branch', 'write');
function balanceLabel(value) {
  return typeof value === 'number' && Math.abs(value) < 0.000001 && value !== 0
    ? value.toFixed(9).replace(/0+$/, '')
    : value;
}
async function answer(
  req,
  question,
  preferences,
  item,
  itemId,
  direction,
  windowOverride,
  exportData
) {
  if (!canRead(req) || !platform.capabilityAllowed(preferences, 'insights', req.user))
    throw Object.assign(new Error('Stock log access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const db = await Base.getDb();
  const { branchId, licenseId } = req.tenantContext;
  const scope = { branch_id: branchId, license: licenseId };
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const when = windowOverride || query(question)?.when || question;
  const range = reportWindow(when, periodFrom(when), branchTimezone(branch), branch);
  const result = {
    intent: 'stock_movements',
    mode: 'direct',
    period: range.period,
    stock_item: item,
    scope: { branch_id: String(branchId) },
    link: '#/stocklogs',
  };
  // Keep a calendar expression, never the unparsed follow-up or its results.
  if (range.period === 'custom') {
    const date = (value) =>
      require('moment-timezone').tz(value, branchTimezone(branch)).format('YYYY-MM-DD');
    const from = date(range.start_date),
      to = date(range.end_date);
    result.stock_window = from === to ? from : from + ' to ' + to;
  } else result.stock_window = range.period.replace(/_/g, ' ');
  const demo = require('./demo-data');
  const visibility = await demo.filterFor('stocklogs', { branchId, licenseId });
  const filter = {
    ...scope,
    ...visibility,
    is_deleted: { $ne: true },
    deleted: { $ne: true },
    is_training: { $ne: true },
    training: { $ne: true },
    stocklog: { $ne: false },
    date: { $lte: new Date(Math.min(+range.end_date, Date.now())) },
  };
  let subject = 'stock movements';
  if (direction === 'outliers') {
    result.stock_direction = direction;
    subject = 'unusual stock adjustments';
  } else if (direction === 'damage') {
    result.stock_direction = direction;
    subject = 'damage entries';
    // Spoilage approvals use the mobile damage writer even for expiry and storage
    // issues. Only the two structured damage reasons identify physical damage.
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { process: /^Damage$/i },
          { process: /^(?:Mobile inventory|Quick Stock) damage$/i, spoilage_reference: null },
          {
            process: /^Mobile inventory damage$/i,
            spoilage_reference: { $ne: null },
            note: /^(?:Transit|Handling) damage(?::|$)/i,
          },
        ],
      },
    ];
  } else if (direction) {
    const processes = {
      incoming: ['Transfer In'],
      outgoing: ['Transfer Out'],
      both: ['Transfer In', 'Transfer Out'],
    };
    filter.process = { $in: processes[direction] };
    result.stock_direction = direction;
    subject = direction === 'both' ? 'stock transfers' : direction + ' stock transfers';
  }
  if (range.start_date) filter.date.$gte = range.start_date;
  let fallbackName;
  if (item) {
    // Recheck the current catalog assignment even for a remembered SKU.
    // Outlet-wide history still follows the outlet recorded on each log.
    const outletIds = [branchId, String(branchId)];
    const catalogue = db.collection('items');
    const visibleItems = {
      license: licenseId,
      ...(await demo.filterFor('items', { branchId, licenseId })),
      is_deleted: { $ne: true },
      deleted: { $ne: true },
      ...branchScope({ $in: outletIds }),
    };
    const findItems = (filter) =>
      catalogue
        .find({ ...visibleItems, ...filter }, { projection: { itemid: 1, name: 1 } })
        .collation({ locale: 'en', strength: 2 })
        .sort({ name: 1, itemid: 1, _id: 1 })
        .limit(6)
        .toArray();
    // A picker can stay open while the outlet renames or reuses a SKU.
    // A remembered report follows its product, but a choice must still
    // identify both the product and the code displayed on the button.
    let choiceId = req.body?.movement_item_id;
    if (!itemId && choiceId === undefined && req.body?.conversation_id) {
      const previous = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      const choices =
        previous?.intent === 'stock_movements' && previous.scope?.branch_id === String(branchId)
          ? previous.stock_choices?.filter((c) => c.prompt === question)
          : null;
      if (choices?.length) choiceId = choices.length === 1 ? (choices[0].item_id ?? null) : null;
    }
    let matches;
    if (!itemId && choiceId !== undefined) {
      matches =
        typeof choiceId === 'string' && /^[a-f0-9]{24}$/i.test(choiceId)
          ? await findItems({ _id: new ObjectId(choiceId), itemid: item })
          : [];
      if (!matches.length)
        return {
          intent: 'clarification',
          mode: 'direct',
          answer:
            'That product changed or is unavailable in this outlet. Search again to choose the current item.',
        };
    } else if (itemId) {
      result.stock_item_id = itemId;
      matches = await findItems({ _id: new ObjectId(itemId) });
      if (!matches.length)
        return {
          ...result,
          answer:
            'The previously selected item is unavailable in this outlet. Search for another item.',
        };
      item = matches[0].itemid || matches[0].name || item;
      result.stock_item = item;
    } else {
      matches = await findItems({ itemid: item });
    }
    if (!matches.length) matches = await findItems({ name: item });
    if (matches.length !== 1) {
      if (!matches.length && item.length >= 2) {
        const literal = item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        matches = await findItems({ name: new RegExp('^' + literal, 'i') });
      }
      const choices = matches
        .slice(0, 5)
        .filter((row) => row.itemid)
        .map((row) => ({
          item_id: String(row._id),
          label: row.name + ' · ' + row.itemid,
          prompt:
            'Show ' +
            subject +
            ' for ' +
            row.itemid +
            ' ' +
            (range.period === 'custom' ? result.stock_window : when),
        }));
      if (choices.length)
        return {
          ...result,
          answer: 'Choose the item to view its ' + subject + '.',
          stock_choices: choices,
        };
      return {
        ...result,
        answer: 'No matching SKU in this outlet. Use the exact item name or SKU.',
      };
    }
    fallbackName = matches[0].name || matches[0].itemid;
    result.stock_item_id = String(matches[0]._id);
    filter.view_item_id = { $in: [matches[0]._id, String(matches[0]._id)] };
  }
  if (direction === 'outliers')
    return require('./ai-assist-stock-outliers').read(
      req,
      result,
      filter,
      range,
      branchTimezone(branch),
      branch.stock_management === true && branch.stock_management_log !== false
    );
  const tracking = branch.stock_management === true && branch.stock_management_log !== false;
  const { logs, balances } = await readLedger(
    db.collection('stocklogs'),
    filter,
    !direction && !!item && tracking
  );
  const periodLabel = ['week', 'month', 'year'].includes(range.label)
    ? 'this ' + range.label
    : range.label;
  const coverage = tracking
    ? ''
    : direction
      ? '\nStock management or logging is off. Entries may be missing.'
      : ' Stock management or logging is off for this outlet. Some quantity changes may have no ledger entry.';
  if (!logs.length)
    return {
      ...result,
      answer:
        'No recorded ' +
        subject +
        ' for ' +
        (item ? item + ' during ' : '') +
        periodLabel +
        '.' +
        coverage,
    };
  const dates = new Intl.DateTimeFormat('en-GB', {
    timeZone: branchTimezone(branch),
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const complete = logs.length <= exportLimit && !logs.some((log) => log.oversized);
  const visible = complete ? logs : logs.slice(0, 50);
  const showNotes = visible.some((log) => typeof log.note === 'string' && log.note.trim());
  const columns = [
    'Outlet time',
    'Item',
    direction === 'damage' ? 'Type' : 'Movement',
    'Before',
    'After',
    'Change',
  ];
  if (showNotes) columns.push('Note');
  const rows = visible.map((log) => [
    dates.format(log.date),
    log.item_name || fallbackName || 'Unnamed item',
    log.process || 'Unspecified',
    displayQuantity(log.opening),
    displayQuantity(log.closing),
    displayQuantity(log.change),
    ...(showNotes ? [String(log.note || '')] : []),
  ]);
  if (complete) {
    const selection = {
      when: result.stock_window,
      item: result.stock_item_id || null,
      direction: direction || null,
    };
    const hash = digest([columns, rows]);
    const check = digest([
      require('./ai-assist-operator').operatorScope(req),
      selection,
      logs.map((log) => [log._id, log.date]),
      hash,
    ]);
    result.ledger_export = { ...selection, count: rows.length, check, digest: hash };
    if (exportData) Object.assign(exportData, { check, columns, rows });
  }
  // A single row has no sort order to explain. Keep the coverage warning visible.
  let summary =
    direction === 'damage'
      ? 'See Stock Logs for reversals.'
      : direction && logs.length === 1
        ? ''
        : 'Rows are newest first.';
  let stats;
  if (balances) {
    if (balances.gaps === 0) {
      const [before, after, change] = [balances.before, balances.after, balances.change].map(
        displayQuantity
      );
      stats = [
        ['Opening balance', before],
        ['Closing balance', after],
        ['Net change', change],
      ];
      summary =
        'Recorded opening balance: ' +
        balanceLabel(before) +
        '. Closing balance: ' +
        balanceLabel(after) +
        '. Net change: ' +
        balanceLabel(change) +
        '. ' +
        summary;
    } else {
      summary =
        'The recorded balances are incomplete or do not join between movements. Review the stock log. ' +
        summary;
    }
  }
  if (!complete)
    summary +=
      logs.length > exportLimit
        ? ' Narrow the period or select a product to export up to 1,000 movements.'
        : ' A large entry prevents export. Choose a shorter period or review the stock logs.';
  const title = subject[0].toUpperCase() + subject.slice(1);
  return {
    ...result,
    answer:
      title +
      ' for ' +
      (item ? item + ' · ' : '') +
      periodLabel +
      (summary ? '. ' : '.') +
      (logs.length > 50
        ? 'Showing the latest 50' + (balances ? ' of ' + balances.count : '') + '. '
        : '') +
      summary +
      coverage,
    presentation: {
      version: 1,
      title,
      columns,
      rows: rows.slice(0, 50),
      ...(stats ? { stats } : {}),
    },
  };
}
async function exportLedger(req, preferences, ticket) {
  const { when, item, direction, check } = ticket || {};
  const changed = () => {
    throw Object.assign(new Error('Stock movements changed. Run the report again.'), {
      statusCode: 409,
    });
  };
  if (
    typeof when !== 'string' ||
    !/^(?:today|yesterday|(?:last )?(?:week|month|year)|all time|\d{4}-\d{2}-\d{2}(?: to \d{4}-\d{2}-\d{2})?)$/.test(
      when
    ) ||
    (item !== null && (typeof item !== 'string' || !/^[a-f\d]{24}$/.test(item))) ||
    ![null, 'incoming', 'outgoing', 'both', 'damage'].includes(direction) ||
    typeof check !== 'string' ||
    !/^[a-f\d]{64}$/.test(check)
  )
    changed();
  const data = {};
  const report = await answer(req, '', preferences, item || '', item, direction, when, data);
  if (
    data.check !== check ||
    report.ledger_export?.count !== ticket.count ||
    report.ledger_export.digest !== ticket.digest
  )
    changed();
  return data;
}
module.exports = { splitWindow, query, refinement, refine, answer, canRead, exportLedger };
