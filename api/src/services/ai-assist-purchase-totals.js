'use strict';

const platform = require('./ask-posnic-platform.service');
const money = require('../utils/currency');
const { branchTimezone } = require('../utils/date-preference');
const { paymentScope } = require('./purchase-visibility');
const { reportWindow } = require('./ai-assist-largest-bill');
const { splitWindow, refinement } = require('./ai-assist-stock-movements');
const directory = require('./assist-directory');

const intent = 'purchase_totals';
function match(question) {
  const { text, when } = splitWindow(question);
  const subject = text
    .replace(/^(?:please |can you |could you )/i, '')
    .replace(/^(?:show|tell|give)(?: me)? /i, '');
  if (
    !/^(?:(?:what (?:is|was|are|were)|what's) )?(?:(?:the|my|our) )?(?:(?:total )?(?:spend|spending|amount spent) on purchases|total (?:value (?:of )?)?(?:purchases|purchase invoices)|purchase (?:total|totals|spend|spending)|purchases in total)$/i.test(
      subject
    ) &&
    !/^how much (?:did (?:i|we) spend|(?:have (?:i|we)|has (?:my|our) (?:shop|store)) spent) on purchases$/i.test(
      subject
    )
  )
    return;
  return when || 'today';
}
async function windowFor(req, question) {
  const when = match(question);
  if (when || !req.body?.conversation_id) return when;
  const change = refinement(question);
  if (!change?.when || change.item || change.filter) return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (prior?.intent === intent && prior.scope?.branch_id === String(req.tenantContext.branchId))
    return change.when;
}

function canRead(req, prefs) {
  return (
    directory.canNavigate(req.user, 'receivingreport') &&
    require('./ai-assist-supplier-balances').canRead(req, prefs)
  );
}

// Keep persisted invoice precision. Never add amounts rounded to the
// outlet's current settings or combine invoices in different currencies.
function minor(value, policy) {
  if (!['number', 'string'].includes(typeof value) || !/^\d+(?:\.\d+)?$/.test(String(value).trim()))
    throw Error('Invalid invoice value');
  const result = money.toMinor(value, policy);
  if (money.fromMinor(result, policy) !== Number(value)) throw Error('Invalid invoice precision');
  return result;
}
function invoice(doc) {
  if (doc.stock_movement_pending || doc.invoice_total_mismatch || !Array.isArray(doc.items)) return;
  const policy = money.snapshot(doc);
  if (
    [doc.currencyCode, doc.currency_code].some(
      (code) => code != null && code !== '' && code !== policy.currencyCode
    ) ||
    [doc.currencyDigits, doc.currency_digits].some((n) => n != null && n !== policy.currencyDigits)
  )
    return;
  // A shared currency symbol (for example $) cannot establish currency.
  const currency = policy.currencyCode || (policy.currencySymbol === '₹' ? 'INR' : '');
  if (!currency) return;
  // The purchase report uses retained merchandise after supplier credits
  // plus invoice charges. The original grand total can predate a return.
  const retained = doc.items_total == null ? null : minor(doc.items_total, policy);
  const charges = minor(doc.additional_charges_total ?? 0, policy);
  const stamped = doc.total_amount ?? doc.total;
  const gross = stamped == null ? null : minor(stamped, policy);
  const returned = /return/i.test(doc.receiving_status) || doc.items_return?.length;
  if (returned && retained === null) return;
  if (/^partial$/i.test(doc.receiving_status)) return;
  if (
    returned &&
    gross !== null &&
    retained + charges !== gross &&
    (doc.items_return_total == null ||
      retained + charges + minor(doc.items_return_total, policy) !== gross)
  )
    return;
  if (
    doc.items.some(
      (line) =>
        !Number.isFinite(Number(line.item_quantity)) ||
        Number(line.item_quantity) < 0 ||
        (line.qty_received != null && Number(line.qty_received) !== Number(line.item_quantity))
    )
  )
    return;
  if (retained === null && gross === null) return;
  const amount = retained === null ? gross : retained + charges;
  if (!Number.isSafeInteger(amount) || (!returned && gross !== null && gross !== amount)) return;
  return { currency, digits: policy.currencyDigits, amount };
}
function display(value, digits) {
  const s = String(value).padStart(digits + 1, '0');
  return digits ? s.slice(0, -digits) + '.' + s.slice(-digits) : s;
}
async function answer(req, question, prefs, when) {
  if (!req.assistAccess.cloud) {
    if (!platform.capabilityAllowed(prefs, 'help', req.user))
      throw Object.assign(Error('Help access is required.'), { statusCode: 403 });
    const available =
      directory.canNavigate(req.user, 'receivingreport') &&
      require('./ai-assist-stock-received').canRead(req) &&
      require('../utils/access-resolver').canSeeFinancials(req.user);
    return save(req, question, {
      intent: 'help',
      mode: 'purchase_guide',
      answer: available
        ? 'Open Purchase Reports and choose the branch and dates.\nSelect Apply to check invoice totals.'
        : 'Ask your shop admin for access to purchase reports.',
      ...(available && { link: '#/receivingreport' }),
    });
  }
  if (!canRead(req, prefs))
    throw Object.assign(Error('Purchase reports require financial, receiving and report access.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(Error('Choose an available outlet.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  const range = reportWindow(
    when,
    require('./ask-posnic.service').periodFrom(when),
    timezone,
    branch
  );
  const date = { $lte: new Date(Math.min(Date.now(), +range.end_date)) };
  if (range.start_date) date.$gte = range.start_date;
  const scope = await paymentScope(req.tenantContext);
  const cursor = req.db
    .collection('receivings')
    .find(
      {
        $and: [
          scope,
          {
            date,
            receiving_status: { $not: /^\s*(?:open|pending|ordered)\s*$/i },
            status: { $not: /^\s*(?:open|pending|ordered|fullreturn)\s*$/i },
            'items.item_quantity': { $gt: 0 },
          },
        ],
      },
      {
        projection: {
          currencyCode: 1,
          currency_text: 1,
          currency_type: 1,
          currency_code: 1,
          currency: 1,
          currencySymbol: 1,
          currency_symbol: 1,
          currencyDigits: 1,
          currency_digits: 1,
          'items.item_quantity': 1,
          'items.qty_received': 1,
          receiving_status: 1,
          items_return: { $slice: 1 },
          items_return_total: 1,
          items_total: 1,
          additional_charges_total: 1,
          total_amount: 1,
          total: 1,
          stock_movement_pending: 1,
          invoice_total_mismatch: 1,
        },
      }
    )
    .maxTimeMS(15000);
  const groups = new Map(),
    refs = [];
  let excluded = 0,
    count = 0;
  for await (const doc of cursor) {
    if (refs.length <= 1000) refs.push(String(doc._id));
    let value;
    try {
      value = invoice(doc);
    } catch {
      value = null;
    }
    if (!value) {
      excluded++;
      continue;
    }
    const { currency, digits, amount } = value;
    const group = groups.get(currency) || { currency, digits, amount: 0n };
    // Some older receipts used fewer decimal places. Rescale the integers
    // to the higher precision before summing the same currency.
    if (digits > group.digits) {
      group.amount *= 10n ** BigInt(digits - group.digits);
      group.digits = digits;
    }
    group.amount += BigInt(amount) * 10n ** BigInt(group.digits - digits);
    groups.set(currency, group);
    count++;
  }
  const totals = Array.from(
    groups.values(),
    (g) => g.currency + ' ' + display(g.amount, g.digits)
  ).sort();
  const label =
    { week: 'this week', month: 'this month', year: 'this year' }[range.label] || range.label;
  const heading = excluded ? 'Verified subtotal' : 'Purchase invoices';
  const value = totals.length
    ? heading + ' · ' + label + '\n' + totals.join(' · ')
    : (excluded ? 'No reliable purchase total for ' : 'No received purchase invoices for ') +
      label +
      '.';
  const answer =
    value +
    (totals.length ? '\n' + count + ' received invoice' + (count === 1 ? '' : 's') : '') +
    (excluded
      ? (totals.length ? ' · ' : '\n') + excluded + ' excluded'
      : totals.length
        ? ' after credits.'
        : '');
  return save(
    req,
    question,
    {
      intent,
      mode: 'direct',
      answer,
      summary: answer,
      period: range.period,
      scope: { branch_id: String(branchId), timezone },
      link: '#/receivingreport',
    },
    refs
  );
}
async function save(req, question, data, refs) {
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(
    req,
    data.conversation_id,
    'assistant',
    refs ? { ...data, balance_refs: refs.length <= 1000 ? refs : null } : data
  );
  return data;
}
module.exports = { intent, match, windowFor, canRead, answer };
