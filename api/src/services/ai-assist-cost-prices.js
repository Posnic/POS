'use strict';

const { activeCatalog } = require('./ask-posnic-catalog');
const { decimal, format } = require('./ai-assist-stock-value');
const { policy } = require('../utils/currency');
const ItemRepository = require('../repositories/item.repository');
const batch = require('./ai-assist-category-prices');
const kind = 'cost_prices';

function parse(text) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[.?!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      /^(when|if|after) ((?:purchase|buying|supplier|wholesale) costs? (?:go up|rise|increase|have increased)),? ((?:raise|increase|adjust|update|review) (?:our |the )?(?:selling |retail )?prices)(?: accordingly)?$/,
      '$3 $1 $2'
    );
  if (
    /^(?:(?:please|can you|could you) )*(?:increase|adjust|update|raise|bump up|review) (?:our |my |the )?(?:selling |retail |sale )?prices (?:when|where|if|because|after|for (?:products|items) (?:whose|with)) (?:the |our )?(?:(?:purchase|buying|supplier|wholesale) )?(?:costs?|prices?) (?:(?:have |has )?(?:risen|increased|gone up)|went up|rise|increase|go up)$/.test(
      q
    ) ||
    /^(?:please )?pass (?:on )?(?:the |our )?(?:purchase |supplier )?cost increases (?:on )?to (?:selling prices|retail prices|customers)$/.test(
      q
    )
  )
    return { kind };
}

function minor(value, digits) {
  const d = decimal(value, digits);
  return d && (d.units * 10n ** BigInt(digits)) / d.divisor;
}

async function review(req, db, op, options = {}) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches)
    fail('Review outlet sharing in Items before changing prices.');
  const { currencyCode: currency, currencyDigits: digits } = policy(branch);
  if (!currency || digits > 2) fail('Review currency precision in Edit prices.');
  const demo = await require('./demo-data').filter(req.tenantContext);
  const purchases = await require('./purchase-visibility').purchaseScope(req.tenantContext);
  const receipts = db
    .collection('receivings')
    .find(
      {
        ...purchases,
        receiving_status: 'Received',
        date: { $lte: new Date() },
        training: { $ne: true },
        is_training: { $ne: true },
        status: { $nin: ['draft', 'void', 'cancelled', 'Cancelled', 'Void', 'Draft'] },
      },
      {
        ...options,
        projection: {
          items: 1,
          date: 1,
          supplier_id: 1,
          currencyCode: 1,
          stock_movement_pending: 1,
        },
      }
    )
    .sort({ date: -1, _id: -1 })
    .maxTimeMS(15000);
  const pairs = new Map();
  let scanned = 0;
  for await (const doc of receipts) {
    if (!Array.isArray(doc.items)) continue;
    for (const line of doc.items) {
      if (++scanned > 100000) fail('Review this volume of receipts in Edit prices.', 422);
      if (!line?.item_id) continue;
      const id = String(line.item_id);
      if (!pairs.has(id)) pairs.set(id, []);
      const pair = pairs.get(id);
      if (pair.at(-1)?.id === String(doc._id)) {
        pair.at(-1).ambiguous = true;
        continue;
      }
      if (pair.length === 2) continue;
      pair.push({
        id: String(doc._id),
        pending: !!doc.stock_movement_pending,
        date: doc.date,
        supplier: String(doc.supplier_id || ''),
        currency: doc.currencyCode || currency,
        qty: line.qty_received ?? line.item_quantity,
        unit: String(line.item_unit || 'qty')
          .trim()
          .toLowerCase(),
        basis: line.tax_type || '',
        tax: line.item_tax ?? line.tax,
        price: line.item_price,
      });
    }
  }
  // A later till edit may have already covered the cost change.
  const adjusted = new Map();
  const history = db
    .collection('price_history')
    .aggregate(
      [
        { $match: { ...scope, field: 'selling_price', date: { $type: 'date' } } },
        { $group: { _id: '$item_id', latest: { $max: '$date' } } },
      ],
      { ...options, maxTimeMS: 15000 }
    );
  for await (const row of history) adjusted.set(String(row._id), row.latest);
  const repo = new ItemRepository();
  const changes = [],
    issues = new Map();
  const skip = (label) => issues.set(label, (issues.get(label) || 0) + 1);
  const fields = [
    'updated_date',
    'name',
    'branch_access',
    'open_price',
    'tax',
    'tax_id',
    'tax_group_id',
    'taxes',
    'currencyCode',
    'selling_price_hold_until',
    'item_unit',
    'cost_receipt_id',
  ];
  const projection = Object.fromEntries(
    [...fields, 'branch_id', 'itemid', 'selling_price', 'company_price', 'mrp_price'].map((k) => [
      k,
      1,
    ])
  );
  const items = db
    .collection('items')
    .find({ ...scope, ...demo, ...activeCatalog() }, { ...options, projection })
    .sort({ _id: 1 })
    .maxTimeMS(15000);
  for await (const item of items) {
    const [latest, previous] = pairs.get(String(item._id)) || [];
    // Never substitute a stale pair while the latest cost is being reconciled.
    if (latest?.pending || previous?.pending) {
      skip('Unfinished stock movement');
      continue;
    }
    if (!previous) continue;
    if (latest.id === item.cost_receipt_id) {
      skip('Already applied');
      continue;
    }
    const old = minor(previous.price, digits),
      now = minor(latest.price, digits),
      price = minor(item.selling_price, digits);
    if (
      !old ||
      old < 0n ||
      !now ||
      now < 0n ||
      latest.date <= previous.date ||
      latest.basis !== previous.basis ||
      !latest.supplier ||
      previous.supplier !== latest.supplier ||
      [previous, latest].some(
        (r) =>
          r.ambiguous ||
          !(r.date instanceof Date) ||
          r.currency !== currency ||
          r.unit !==
            String(item.item_unit || 'qty')
              .trim()
              .toLowerCase() ||
          !(decimal(r.qty, 8)?.units > 0n) ||
          minor(r.tax, 6) !== 0n
      )
    ) {
      skip('Check receipt basis');
      continue;
    }
    if (now <= old) continue;
    if (adjusted.get(String(item._id)) >= latest.date) {
      skip('Price edited since purchase');
      continue;
    }
    if (minor(item.company_price, digits) !== now) {
      skip('Catalog cost differs');
      continue;
    }
    const after = price && price + now - old;
    if (
      !price ||
      price < old ||
      after > minor('99999999', digits) ||
      (item.open_price && ![false, 'false', '0'].includes(item.open_price)) ||
      (item.currencyCode && item.currencyCode !== currency) ||
      minor(item.tax, 6) !== 0n ||
      item.tax_id ||
      item.tax_group_id ||
      item.taxes?.length ||
      item.branch_access?.some((b) => String(b.branch_id) !== String(scope.branch_id))
    ) {
      skip('Check item pricing');
      continue;
    }
    const proposed = Number(format(after, digits));
    const cap = minor(item.mrp_price, digits);
    if (
      (item.mrp_price != null && (cap === null || cap < 0n || (cap > 0n && cap < after))) ||
      repo._priceRuleViolation(item, 'selling_price', proposed) ||
      require('../utils/selling-price-hold').active(item, proposed)
    ) {
      skip('Price limit or hold');
      continue;
    }
    if (changes.length >= 500)
      fail('More than 500 prices need changes. Use Edit prices to review smaller groups.');
    changes.push({
      id: item._id,
      sku: item.itemid ?? null,
      name: item.name || String(item._id),
      before: item.selling_price,
      after: proposed,
      cost: item.company_price,
      mrp: item.mrp_price ?? null,
      previousCost: format(old, digits),
      receipt: latest.id,
      baseline: previous.id,
      conditions: { ...Object.fromEntries(fields.map((k) => [k, item[k] ?? null])), ...demo },
    });
  }
  return {
    branch: branch.branch_name || 'Current outlet',
    currency,
    digits,
    category: 'Purchase cost increases',
    changes,
    issues: [...issues],
  };
}

function preview(op, { branch, currency, digits, changes, issues }) {
  const excluded = issues.map(([reason, n]) => reason + ' (' + n + ')').join(', ');
  return {
    answer:
      (changes.length
        ? 'Review ' +
          changes.length +
          ' proposed price increase' +
          (changes.length === 1 ? '' : 's')
        : 'No eligible price increases') +
      ' at ' +
      branch +
      '.' +
      (excluded ? ' Excluded from changes: ' + excluded + '.' : ''),
    presentation: {
      version: 1,
      title: 'Purchase cost increases · ' + currency,
      layout: 'visitHistory',
      paginate: true,
      columns: ['Product', 'SKU', 'Current', 'Proposed', 'Prior cost', 'Latest cost'],
      rows: changes.map((c) => [
        c.name,
        c.sku || '—',
        Number(c.before).toFixed(digits),
        c.after.toFixed(digits),
        c.previousCost,
        Number(c.cost).toFixed(digits),
      ]),
      note:
        'One-time adjustment using the last two fully received purchases from the same supplier in matching units. The selling price rises by the cost difference to keep profit per unit before discounts. Only zero-tax items qualify.' +
        (changes.length ? ' Approval applies to all listed rows, including filtered rows.' : ''),
    },
  };
}
module.exports = {
  parse,
  review,
  preview,
  confirm: (req, db, filter, row) => batch.confirm(req, db, filter, row, review),
};
