'use strict';

const { createHash } = require('node:crypto');
const financial = Object.freeze([
  'product_margin',
  'negative_product_margin',
  'zero_tax_sales',
  'product_loss',
  'product_revenue',
  'product_profit',
]);
const intents = Object.freeze(['top_items', 'slow_items', 'no_sale_items', ...financial]);

const breakdowns = Object.freeze(['category_performance', 'payment_mix']);

// Receipt-only totals need sales access. Stock and product finance reports
// also need the item catalog. Apply the same rule to dashboard sections.
function requiresItems(intent, components) {
  const usesCatalog = (part) =>
    part === 'inventory_health' || (intents.includes(part) && part !== 'top_items');
  return usesCatalog(intent) || (Array.isArray(components) && components.some(usesCatalog));
}
function discoveryGates({ intent, sections }) {
  if (!covers(intent) && !sections?.some(covers)) return [];
  return requiresItems(intent, sections)
    ? ['rankingSalesAllowed', 'catalogReportAllowed']
    : ['rankingSalesAllowed'];
}

// The live report, saved transcript and CSV share one entitlement. Recheck
// the current operator on every request, including composite dashboards.
function rankingAccess(user) {
  const { canSeeFinancials, moduleAccessAllowed: allowed } = require('../utils/access-resolver');
  if (!canSeeFinancials(user) || !allowed(user, 'sales', 'read')) return 'none';
  return allowed(user, 'item', 'read') ? 'all' : 'receipts';
}

function canRead(user, intent, components) {
  const access = rankingAccess(user);
  return access === 'all' || (access === 'receipts' && !requiresItems(intent, components));
}

// Only send a restriction when a previously visible ranking might have
// become unavailable. The widget never uses this list to grant access.
function visibleRankings(user, insights) {
  const access = insights ? rankingAccess(user) : 'none';
  if (access === 'none') return [];
  if (access === 'all') return undefined;
  // Mixed dashboards can include receipt and inventory sections. Include
  // the permitted section names so an already open answer can be checked
  // against the same component rules as a reloaded transcript.
  const { commerceReports, reportCapabilities } = require('./ai-assist-report-capabilities');
  const sections = commerceReports.map((name) => reportCapabilities[name].intent);
  const candidates = new Set([
    ...intents,
    ...breakdowns,
    ...sections,
    'business_performance',
    'commerce_review',
  ]);
  return [...candidates].filter((intent) => !requiresItems(intent));
}

function covers(intent) {
  return (
    intents.includes(intent) ||
    breakdowns.includes(intent) ||
    intent === 'inventory_health' ||
    intent === 'business_performance' ||
    intent === 'commerce_review'
  );
}

function breakdown(model, range, intent, answer) {
  const views = answer.presentations || (answer.presentation ? [answer.presentation] : []);
  const coverage = views.some((view) => view.warning);
  const columns = [
    'Currency',
    intent === 'payment_mix' ? 'Payment method' : 'Category',
    'Sales',
    'Share (%)',
    ...(intent === 'payment_mix' ? [] : ['Units sold']),
    ...(coverage ? ['Coverage'] : []),
  ];
  const rows = views.flatMap((view) =>
    view.rows.map(([label, amount, ...rest]) => [
      view.currency,
      label,
      typeof amount === 'number' ? amount.toFixed(view.currencyDigits) : amount,
      ...rest,
      ...(coverage ? [view.warning || ''] : []),
    ])
  );
  const ids = views.map((view) => [view.currency, view.currencyDigits, view.warning || '']);
  return snapshot(model, range, intent, answer, columns, ids, rows);
}

async function read(model, range, intent, period, category, hourly = false, product) {
  if (
    product !== undefined &&
    (category !== undefined ||
      intent !== 'top_items' ||
      !require('./ai-assist-report-language').validReceiptProduct(product))
  )
    throw new TypeError('Invalid receipt product');
  if (
    category !== undefined &&
    (intent !== 'top_items' ||
      !require('./ai-assist-report-language').validRankingCategory(category))
  )
    throw new TypeError('Invalid ranking category');
  let answer, rows, ids, columns;
  if (intent === 'top_items') {
    const result = await model.getDashboardBestSellingProductsModel(
      {
        starting_date: range.start_date,
        ending_date: range.end_date,
      },
      true,
      category,
      product
    );
    if (!result.status) throw new Error('Could not load the product ranking.');
    const all = result.data.best_selling_products;
    const names = new Map();
    for (const item of all) names.set(item.item_name, (names.get(item.item_name) || 0) + 1);
    const products = all.map((item) => ({
      ...item,
      item_name:
        item.item_sku && names.get(item.item_name) > 1
          ? item.item_name + ' (' + item.item_sku + ')'
          : item.item_name,
    }));
    rows = products.map((item) => [item.item_name, item.total_qty]);
    ids = products.map((item) => item.item_id || null);
    answer = require('./ask-posnic.service').answerOverview(
      intent,
      {
        topItems: products
          .slice(0, 5)
          .map(({ item_name, item_id, total_qty }) => ({ item_name, item_id, total_qty })),
      },
      period
    );
    if (product) {
      const when = /^(week|month|year)$/.test(period)
        ? 'this ' + period
        : period.replace(/_/g, ' ');
      answer.ranking_product = product;
      // A receipt label can identify several variants. Only carry one exact ID.
      if (ids.length === 1 && /^[a-f0-9]{24}$/i.test(String(ids[0])))
        answer.receipt_item_id = String(ids[0]);
      answer.presentation.title = 'Units sold by receipt product';
      answer.answer =
        rows.length === 1
          ? rows[0][0] +
            ' · ' +
            rows[0][1] +
            (rows[0][1] === 1 ? ' unit' : ' units') +
            ' sold ' +
            when +
            '.'
          : rows.length
            ? rows.length +
              ' receipt products match “' +
              product +
              '” for ' +
              when +
              '. See the separate quantities below.'
            : 'No units sold for “' + product + '” ' + when + '.';
      answer.source = 'Receipt products by base units';
    }
    if (category) {
      answer.ranking_category = category;
      answer.presentation.title = 'Best sellers · ' + category;
      answer.source = 'Sale line category';
      answer.answer = rows.length
        ? 'Receipt category “' + category + '”\n' + answer.answer
        : 'No matching sales under receipt category “' +
          category +
          '” for ' +
          period +
          '. Check the category spelling or choose all products.';
      if (!rows.length && !hourly)
        answer.suggestions = ['Show top products ' + period.replace('_', ' ')];
      columns = ['Receipt category', ...answer.presentation.columns];
      rows = rows.map((row) => [category, ...row]);
    }
    if (rows.length > 5)
      answer.presentation.note = 'Showing 5 of ' + rows.length + ' products ranked by units sold.';
  } else if (financial.includes(intent)) {
    const groups = [];
    answer = await require('./ask-posnic-product-profit').productProfit(
      model,
      range,
      period,
      intent,
      groups
    );
    columns = ['Currency', ...(answer.presentations[0]?.columns || [])];
    rows = groups.flatMap((group) => group.ranked.map((row) => [group.currency, ...row]));
    ids = groups.map(({ currency, incomplete, zeroRevenue }) => [
      currency,
      incomplete,
      zeroRevenue,
    ]);
  } else {
    const insights = require('./ask-posnic-commerce-insights.service');
    const all = await insights.read(model, range, intent, true);
    answer = insights.answer({ ...all, rows: all.rows.slice(0, 10) }, intent, period);
    rows = all.rows.map((row) => [row.label, row.units, row.stock, row.unit]);
    ids = all.rows.map((row) => row.id);
  }
  return snapshot(model, range, intent, answer, columns, ids, rows);
}

function snapshot(model, range, intent, answer, columns, ids, rows) {
  if (rows.length) {
    columns = columns || answer.presentation.columns;
    const check = createHash('sha256')
      .update(
        JSON.stringify([
          String(model.licenseId),
          String(model.branchId),
          intent,
          range.start_date === null ? null : new Date(range.start_date).toISOString(),
          new Date(range.end_date).toISOString(),
          ...(answer.ranking_product ? [answer.ranking_product] : []),
          columns,
          ids,
          rows,
        ])
      )
      .digest('hex');
    answer.ranking_export = {
      count: rows.length,
      check,
      digest: createHash('sha256')
        .update(JSON.stringify([columns, rows]))
        .digest('hex'),
    };
  }
  return { answer, rows, columns };
}

// Both chat and the file endpoint must revalidate the original snapshot.
async function verifiedExport(req, { intent, from, to, report_branch, check, category, product }) {
  const platform = require('./ask-posnic-platform.service');
  const dashboard = require('../controllers/dashboard.controller');
  const denied = () => ({
    status: 403,
    message: 'Report access is required at the original outlet.',
  });
  if (!req.assistAccess?.cloud || report_branch !== String(req.tenantContext.branchId))
    return denied();
  const insights = platform.capabilityAllowed(
    await platform.getPreferences(req),
    'insights',
    req.user
  );
  if (!insights || !canRead(req.user, intent))
    return { ...denied(), visible: visibleRankings(req.user, insights) };
  const valid = (s) =>
    typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  const history = require('./ask-posnic-commerce-insights.service').recordedHistory(
    intent,
    from,
    new Date(to)
  );
  if (
    (product !== undefined &&
      (category !== undefined ||
        intent !== 'top_items' ||
        !require('./ai-assist-report-language').validReceiptProduct(product))) ||
    (category !== undefined &&
      (intent !== 'top_items' ||
        !require('./ai-assist-report-language').validRankingCategory(category))) ||
    (!intents.includes(intent) && !breakdowns.includes(intent)) ||
    !valid(to) ||
    (!history &&
      (!valid(from) ||
        Date.parse(to) < Date.parse(from) ||
        Date.parse(to) - Date.parse(from) > 367 * 86400000)) ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return { status: 400, message: 'Run the report again.' };
  const range = { start_date: history ? null : new Date(from), end_date: new Date(to) };
  if (req.user.access?.sales?.session_filter === true) {
    const session = await require('./ai-assist-recorded-sales').receiptSessionDates(
      req,
      await require('../models/base.model').getDb()
    );
    if (
      history ||
      !session ||
      !(range.start_date >= session.$gte && range.end_date <= session.$lte)
    )
      return denied();
  }
  const model = await dashboard.ensureContext(req);
  let result;
  if (breakdowns.includes(intent)) {
    const insights = require('./ask-posnic-commerce-insights.service');
    const report =
      intent === 'payment_mix'
        ? await require('./ask-posnic-scheduled-financials').paymentReport(
            req,
            model,
            { starting_date: range.start_date, ending_date: range.end_date },
            'selected period'
          )
        : insights.answer(await insights.read(model, range, intent), intent, 'selected period');
    result = breakdown(model, range, intent, report);
  } else result = await read(model, range, intent, 'selected period', category, false, product);
  const { answer, rows, columns } = result;
  if (answer.ranking_export?.check !== check)
    return {
      status: 409,
      message: breakdowns.includes(intent)
        ? 'Report figures changed. Run the report again.'
        : 'Product ranking changed. Run the report again.',
    };
  return { data: { check, columns, rows } };
}

async function exportRows(req, res) {
  const { status, message, data, visible } = await verifiedExport(req, req.body || {});
  if (status) return res.status(status).json({ type: 'error', message, visible_rankings: visible });
  res.set('Cache-Control', 'private, no-store');
  return res.json({ type: 'success', data, visible_rankings: visibleRankings(req.user, true) });
}

module.exports = {
  financial,
  visibleRankings,
  discoveryGates,
  canRead,
  covers,
  read,
  verifiedExport,
  exportRows,
  intents,
  breakdowns,
  breakdown,
};
