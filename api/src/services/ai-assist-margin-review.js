'use strict';

const { policy } = require('../utils/currency');
const { decimal, format, fingerprint } = require('./ai-assist-stock-value');
const netPrice = require('./ai-assist-net-price');
const demo = require('./demo-data');
const intent = 'margin_review';

// A margin goal alone asks for advice. Only a separate price change request
// can create an approval proposal.
function marginGoal(text) {
  const q = text
    .trim()
    .replace(/[.?!]+$/, '')
    .replace(/\s+/g, ' ');
  const lead = q.replace(
    /^(?:(?:please|can you|could you|help me|how (?:can|do) (?:i|we)) )?(?:keep|maintain|achieve|reach|target) /i,
    ''
  );
  if (lead === q) return null;
  return (
    /^(?:(?:my|our|the) )?(?:gross )?(?:profit )?margins? (?:at |of )?(?:at least )?(\d{1,2}(?:\.\d{1,2})?)\s*(?:%|percent)$/i.exec(
      lead
    ) ||
    /^(?:at least )?(?:a )?(\d{1,2}(?:\.\d{1,2})?)\s*(?:%|percent) (?:gross )?(?:profit )?margins?$/i.exec(
      lead
    )
  );
}

function requested(text) {
  if (marginGoal(text)) return true;
  return (
    /\b(?:suggest|recommend|review|propose|improve|optimi[sz]e|should|simulate|preview)\w*\b/i.test(
      text
    ) &&
    /\b(?:prices?|pricing|reprice)\b/i.test(text) &&
    /\b(?:profit\w*|margin\w*)\b/i.test(text)
  );
}
function target(text) {
  const goal = marginGoal(text);
  if (goal) return Math.round(Number(goal[1]) * 100) || null;
  const q = text
    .toLowerCase()
    .trim()
    .replace(/[.?!]+$/, '');
  if (
    /\b(?:change now|apply|change my|update|set|save|markup|discount|only|except|excluding|category|sku|outlets|branches|last|month|year|week|historical|for [a-z]+ (?:items|products)|tax|cost increase)\b/.test(
      q
    )
  )
    return null;
  const value = q.match(
    /(?:^|\s)(\d{1,2}(?:\.\d{1,2})?)\s*(?:%|percent)(?: gross)? (?:profit )?margin\b/
  );
  const rest = q.replace(value?.[0] || '', '');
  if (
    /[\d%]|percent|\b(?:in|except|only|excluding|brand|from|named|supplier|yesterday|tomorrow|between|over|under|below|above|at|by|on)\b/.test(
      rest
    )
  )
    return null;
  if (
    /\bfor\s+(?!(?:a|an|all|the|our|my|better|higher|more|improved|greater|profit|products|items)\b)/.test(
      rest
    )
  )
    return null;
  return value ? Math.round(Number(value[1]) * 100) || null : 2500;
}
async function select(req, text) {
  if (requested(text)) return { bps: target(text) };
  if (
    req.body?.conversation_id &&
    /^(?:what about |try |how about |use )?\d{1,2}(?:\.\d{1,2})?\s*%(?: (?:gross )?margin)?[?.!]*$/i.test(
      text.trim()
    )
  ) {
    const prior = await require('./ask-posnic-platform.service').previousAnswer(
      req,
      req.body.conversation_id
    );
    if (prior?.intent === intent && prior.catalog_branch === String(req.tenantContext.branchId))
      return { bps: target(text.trim().replace(/(?: (?:gross )?margin)?[?.!]*$/i, ' margin')) };
  }
}

function evaluate(item, digits, bps, code, table) {
  const cost = decimal(
    [item.company_price, item.cost_price, item.purchase_price].find(
      (v) => v != null && !(typeof v === 'string' && !v.trim())
    ),
    10
  );
  const price = decimal(item.selling_price, digits);
  const cap = decimal(item.mrp_price, digits);
  const unit = 10n ** BigInt(digits);
  const tax = netPrice.basis(item, code, table);
  const id = String(item._id);
  const row = [
    String(item.name || 'Unnamed item'),
    String(item.itemid || item.sku || ''),
    cost?.text || '-',
    price?.text || '-',
    '-',
    '-',
    '-',
    '',
  ];
  function result(status) {
    row[7] = status;
    return { id, row };
  }
  if ([true, 'true', 1, '1'].includes(item.open_price)) return result('Variable price');
  if (!cost || cost.units <= 0n) return result('Check cost');
  if (
    !price ||
    price.units <= 0n ||
    (price.units * unit) / price.divisor > BigInt(Number.MAX_SAFE_INTEGER)
  )
    return result('Check selling price');
  if (tax.issue) return result(tax.issue);
  const amount = (price.units * unit) / price.divisor;
  const net = netPrice.net(amount, Number(unit), tax);
  if (net === null || net <= 0n) return result('Check price precision');
  const denominator = net * cost.divisor;
  const spread = denominator - cost.units * unit;
  const percent = ((spread < 0n ? -spread : spread) * 10000n + denominator / 2n) / denominator;
  row[4] = (spread < 0n ? '-' : '') + format(percent, 2) + '%';
  const divisor = cost.divisor * BigInt(10000 - bps);
  const target = (cost.units * unit * 10000n + divisor - 1n) / divisor;
  if (net >= target) return null;
  const minimum = netPrice.minimumGross(target, Number(unit), tax);
  if (minimum === null || minimum <= amount) return result('Check price precision');
  if (item.mrp_price != null && String(item.mrp_price).trim() && (!cap || cap.units < 0n))
    return result('Check MRP');
  if (cap?.units > 0n && minimum * cap.divisor > cap.units * unit) return result('Above MRP');
  if (item.branch_access?.some((b) => String(b.branch_id) !== String(item.branch_id)))
    return result('Shared across outlets');
  if (require('../utils/selling-price-hold').active(item, Number(format(minimum, digits))))
    return result('Price hold');
  row[5] = format(minimum, digits);
  row[6] = format(minimum - amount, digits);
  const proposedNet = netPrice.net(minimum, Number(unit), tax);
  return {
    ...result('Review increase'),
    net: format(proposedNet, digits),
    taxLabel: tax.rate.units ? tax.rate.text + '% ' + item.tax_type : '0%',
  };
}

async function read(req, items, match, page, bps) {
  if (!Number.isInteger(bps) || bps < 1 || bps > 9999)
    throw Object.assign(new Error('Choose a gross margin between 0.01% and 99.99%.'), {
      statusCode: 400,
    });
  const { branchId, licenseId } = req.tenantContext;
  const outlet = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!outlet) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const { currencyCode: code, currencyDigits: digits } = policy(outlet);
  if (!code) throw Object.assign(new Error('Set an outlet currency first.'), { statusCode: 409 });
  const table = await netPrice.taxTable(req.db, req.tenantContext);
  const goal = bps / 100 + '%';
  const columns = [
    'Product',
    'SKU',
    'Cost (' + code + ')',
    'Current',
    'Margin',
    'Price at ' + goal,
    'Increase',
    'Status',
  ];
  const filter = {
    ...match,
    ...(await demo.filter({ branchId, licenseId })),
    ...(page?.after ? { _id: { $gt: page.after } } : {}),
  };
  const projection = {
    branch_access: 1,
    branch_id: 1,
    selling_price_hold_until: 1,
    name: 1,
    itemid: 1,
    sku: 1,
    company_price: 1,
    cost_price: 1,
    purchase_price: 1,
    selling_price: 1,
    mrp_price: 1,
    open_price: 1,
    ...Object.fromEntries(netPrice.fields.map((k) => [k, 1])),
  };
  const batch = [],
    preview = [],
    pageHashes = [];
  let checked = 0,
    review = 0,
    offers = 0;
  const flush = () => {
    pageHashes.push(fingerprint(columns, batch));
    batch.length = 0;
  };
  for await (const item of items.find(filter, { projection }).sort({ _id: 1 }).maxTimeMS(15000)) {
    checked++;
    const line = evaluate(item, digits, bps, code, table);
    if (!line) continue;
    if (line.row[5] === '-') review++;
    else offers++;
    batch.push(line);
    if (page) {
      if (batch.length === 201) break;
      continue;
    }
    if (preview.length < 50) preview.push(line);
    if (batch.length === 200) flush();
  }
  const data = (lines) => ({
    columns,
    itemIds: lines.map((l) => l.id),
    rows: lines.map((l) => l.row),
  });
  if (page)
    return { pageHash: fingerprint(columns, batch.slice(0, 200)), presentation: data(batch) };
  if (batch.length) flush();
  const fullNote =
    'Scenario only. Try another target, such as 30%. Margin uses the net price after included tax, before discounts. Suggested prices use checkout rounding for one unit. Check costs and discounts before editing.';
  return {
    intent,
    bps,
    pageHashes,
    link: '#/items',
    answer:
      'Gross margin scenario at ' +
      goal +
      ' for this outlet. Suggested increases: ' +
      offers +
      '. Items to check: ' +
      review +
      '. No prices changed.',
    presentation: {
      version: 1,
      title: 'Pricing opportunities',
      layout: 'priceComparison',
      paginate: true,
      ...data(preview),
      stats: [
        ['Target margin', goal],
        ['Products checked', checked],
        ['Suggested increases', offers],
        ['Check details', review],
      ],
      sortControl: require('./ai-assist-table-controls').sortControl('margin_review'),
      marginScenario: { count: offers + review, currency: code, digits, fullNote },
      note:
        fullNote +
        (offers + review > 50 ? ' Showing 50 rows. Download the full CSV for all results.' : ''),
    },
  };
}
module.exports = { intent, requested, target, select, read, evaluate };
