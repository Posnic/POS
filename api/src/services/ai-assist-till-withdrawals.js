'use strict';

const { movements } = require('../helpers/register-tally');
const { toMinor, fromMinor } = require('../utils/currency');

function matches(question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^please /, '')
    .replace(/^(?:show|list|check|total|calculate)(?: me)? (?:the )?/, '')
    .replace(/ (?:for )?(?:today|yesterday|(?:this|last) (?:week|month|year))$/, '');
  return /^(?:(?:(?:how much )?(?:cash|money) (?:went out of|was (?:withdrawn|taken out) from|was taken out of|was paid out of)|what was paid out of|(?:total )?cash (?:withdrawals?|paid out|taken out|outs?) (?:from|of)) (?:the |our |my )?(?:cash )?(?:tills?|drawers?|registers?)|(?:total )?(?:till|register|drawer) (?:cash[ -]?outs?|paid[ -]?outs?|cash withdrawals?))$/.test(
    text
  );
}

// A reversal corrects the original date. It is never a new withdrawal.
// Never combine dated journal lines with the older undated shift totals.
function summarize(session, start, end, money) {
  const entries = movements(session);
  if (!Array.isArray(entries)) throw Error('Missing journal');
  const reversedIn = new Set();
  const reversedOut = new Set();
  const amounts = entries.map((entry) => {
    const amount = (value) => {
      if (value == null) return 0;
      if (!['number', 'string'].includes(typeof value) || String(value).trim() === '')
        throw Error('Invalid entry');
      const n = toMinor(value, money);
      if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid amount');
      return n;
    };
    const out = amount(entry.cashout_amount);
    const incoming = amount(entry.cashin_amount);
    if (!entry.legacy_summary && !out && !incoming) throw Error('Missing amount');
    return { out, incoming };
  });
  for (const [index, entry] of entries.entries()) {
    const ref = entry.reversal_of;
    if (ref == null) continue;
    const side = entry.reversal_type;
    const undoIn = side == null || side === 'in';
    const undoOut = side == null || side === 'out';
    if (
      !Number.isInteger(ref) ||
      ref < 0 ||
      ref >= index ||
      entries[ref].reversal_of != null ||
      entries[ref].legacy_summary ||
      !(entry.recorded_at instanceof Date) ||
      !(entries[ref].recorded_at instanceof Date) ||
      entry.recorded_at < entries[ref].recorded_at ||
      (undoIn && reversedIn.has(ref)) ||
      (undoOut && reversedOut.has(ref)) ||
      (undoOut ? amounts[ref].out : 0) !== amounts[index].incoming ||
      (undoIn ? amounts[ref].incoming : 0) !== amounts[index].out
    )
      throw Error('Unmatched reversal');
    if (undoIn) reversedIn.add(ref);
    if (undoOut) reversedOut.add(ref);
  }
  let count = 0,
    total = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry.reversal_of != null || reversedOut.has(index) || !amounts[index].out) continue;
    const at = entry.recorded_at;
    if (!(at instanceof Date) || !Number.isFinite(at.valueOf()) || entry.legacy_summary)
      throw Error('Missing withdrawal date');
    if (at < start || at > end) continue;
    if (
      (session.currencyCode && session.currencyCode !== money.currencyCode) ||
      (session.currencyDigits != null && Number(session.currencyDigits) !== money.currencyDigits)
    )
      throw Error('Check currency');
    count++;
    total += amounts[index].out;
    if (!Number.isSafeInteger(total)) throw Error('Amount out of range');
  }
  return { count, total };
}

async function read(req, range, money) {
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const start = new Date(range.start_date),
    end = new Date(range.end_date);
  const base = { source: 'Register cash movements', link: '#/registerreport', metrics: [] };
  const sessions = await req.db
    .collection('cashregister')
    .find(
      {
        license,
        branch_id,
        training: { $ne: true },
        is_training: { $ne: true },
        deleted: { $ne: true },
        is_deleted: { $ne: true },
        $or: [
          { 'cashInOutDetail.recorded_at': { $gte: start, $lte: end } },
          {
            $and: [
              { $or: [{ register_opendate: { $lte: end } }, { register_opendate: null }] },
              {
                $or: [
                  { register_closedate: { $gte: start } },
                  { register_closedate: { $in: [null, ''] } },
                ],
              },
            ],
          },
        ],
      },
      {
        projection: {
          register_name: 1,
          register_id: 1,
          cashInOutDetail: 1,
          cashout_amount: 1,
          currencyCode: 1,
          currencyDigits: 1,
        },
      }
    )
    .sort({ _id: 1 })
    .limit(501)
    .maxTimeMS(5000)
    .toArray();
  if (sessions.length > 500)
    return { ...base, answer: 'More than 500 register sessions match. Choose a shorter period.' };
  const fmt = (n) => fromMinor(n, money).toFixed(money.currencyDigits);
  const groups = new Map();
  let total = 0,
    count = 0;
  for (const session of sessions) {
    let item;
    try {
      item = summarize(session, start, end, money);
    } catch {
      return {
        ...base,
        answer:
          'Cash-out total unavailable. Check register dates, amounts, currency and reversals.',
      };
    }
    if (!item.count) continue;
    const key = String(session.register_id || session._id);
    const row = groups.get(key) || {
      name: session.register_name || 'Unnamed register',
      count: 0,
      total: 0,
    };
    row.count += item.count;
    row.total += item.total;
    count += item.count;
    total += item.total;
    if (!Number.isSafeInteger(total))
      return { ...base, answer: 'Cash-out total unavailable. Choose a shorter period.' };
    groups.set(key, row);
  }
  if (!count) return { ...base, answer: 'No recorded till withdrawals for this period.' };
  const currency = money.currencyCode || money.currencySymbol;
  const rows = [...groups.values()]
    .sort((a, b) => b.total - a.total)
    .map((row) => [row.name, row.count, fmt(row.total)]);
  const stats = [
    ['Withdrawals', String(count)],
    ['Cash out', fmt(total)],
  ];
  return {
    ...base,
    answer:
      'Recorded till withdrawals total ' +
      currency +
      ' ' +
      fmt(total) +
      '.\nExcludes reversed entries, refunds and change.',
    metrics: stats.map(([label, value]) => ({ label, value })),
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      currency,
      stats,
      title: 'Till withdrawals · ' + currency,
      columns: ['Register', 'Withdrawals', 'Cash out'],
      rows,
      note: 'Uses the original posting date. Reversed entries are excluded even when corrected later.',
    },
  };
}

module.exports = { matches, read };
