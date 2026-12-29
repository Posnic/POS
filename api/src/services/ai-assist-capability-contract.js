'use strict';

const {
  reportCapabilities,
  reportGates,
  reportParameters,
} = require('./ai-assist-report-capabilities');

// Classification is explicit. A new planner report must declare its domain before
// becoming discoverable in the extended API. Never infer scope from user text.
const { sortControl, validSort } = require('./ai-assist-table-controls');
const series = require('./ai-assist-series-contract');
const groups = {
  Customers:
    'paymentReminders overdueCustomers customerBalances receivableAgeing lowerSpend spendingGroups retentionOpportunities customerBreakdown customerRanking loyaltyPoints customerMatches customerExists lapsedCustomers repeatBuyers distinctBuyers customerBirthdays unconvertedCustomers multiMethodCustomers returningCustomers customerStatement customerPurchases customerSuggestions customer',
  Inventory:
    'stockCover surplusStock stockVelocity compareBranchStock suggestTransfers clearanceReview dormantStock stockForecast stockQuantity negativeStock zeroStock lowStock depletedStock stockValuation adjustmentOutliers stockHealth unsold',
  Products:
    'duplicateProducts catalogNameReview incompleteCatalog missingProductImages missingSellingPrices marginReview belowPurchaseCost missingPurchaseCosts',
  Purchasing:
    'purchaseBudget payableAgeing supplierBalances supplierTerms alternativeSuppliers supplierPrices cheapestSupplier purchaseIncreases supplierPerformance lateSuppliers orderMatch orderExceptions outstandingOrders inboundDeliveries',
  Employees:
    'afterHours accessDenials staffCommission shiftPerformance staffAttendance staffSignals staffActivity sensitiveActivity overrideActivity operationalAudit reversalReview refundPatterns cancellationPatterns teamDiscounts cashierComparison teamSales employeeLeader employee',
  Promotions: 'promotionMargin promotionWindows promotionLosses promotions dailyDiscounts',
  Finance:
    'productMargin negativeProductMargin zeroTaxSales profitOpportunities productLoss productRevenue productProfit grossProfit costOfGoodsSold businessHealth businessReview profitDrivers netProfit financialSummary netMargin expenseCategories expenseComparison expenseOutliers grossMargin cancelledInvoices openAccounts settlementReview cashFlow tillBalance tillPaidOuts tillOutliers openTillStatus openTillReview tillVariance reconcileTenders tax',
  Sales:
    'quoteFunnel fewestOutletBills weakestOutlet performance total unspecifiedSalesAverages averageTransactionValue averageCustomerSpend latest averageRevenuePerCalendarDay items peak bill slow categories segments busiestHours weekdaySales hourly salesForecast weeklyTrend monthlyTrend dailyRefunds dailyTrend salesByTender',
};
const domains = new Map(
  Object.entries(require('./ai-assist-outlet-reports').metadata).map(([name, entry]) => [
    name,
    entry.category,
  ])
);
for (const [domain, names] of Object.entries(groups)) {
  for (const name of names.split(' ')) {
    if (domains.has(name) || !Object.hasOwn(reportCapabilities, name))
      throw Error('Invalid report classification ' + name);
    domains.set(name, domain);
  }
}
const multiple = new Set([
  'compareBranchStock',
  'suggestTransfers',
  'fewestOutletBills',
  'weakestOutlet',
]);
const text = { type: 'string', pattern: '\\S' };
const view = {
  type: 'object',
  required: ['version', 'title', 'columns', 'rows'],
  properties: {
    version: { const: 1 },
    title: text,
    note: { type: 'string' },
    paginate: { type: 'boolean' },
    profitBasis: {
      type: 'object',
      additionalProperties: false,
      required: ['version', 'sales', 'tax', 'revenue', 'cogs'],
      properties: { version: { const: 1 }, sales: text, tax: text, revenue: text, cogs: text },
    },
    chartColumn: { type: ['integer', 'null'], minimum: 1, maximum: 10 },
    stats: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'array',
        minItems: 2,
        maxItems: 2,
        items: [text, { anyOf: [text, { type: 'number' }] }],
      },
    },
    columns: { type: 'array', minItems: 2, maxItems: 11, items: text },
    currencyColumn: { type: ['integer', 'null'], minimum: 1, maximum: 10 },
    percentageColumn: { type: ['integer', 'null'], minimum: 1, maximum: 10 },
    rows: {
      type: 'array',
      maxItems: 10000,
      items: {
        type: 'array',
        minItems: 2,
        maxItems: 11,
        items: { type: ['string', 'number', 'null'] },
      },
    },
  },
  anyOf: [
    { properties: { rows: { minItems: 1 } } },
    { required: ['note'], properties: { note: text } },
  ],
};
const outputSchema = {
  type: 'object',
  required: ['intent'],
  properties: {
    presentation: view,
    presentations: { type: 'array', items: view },
    split_amounts: { type: 'null' },
    cash_review: { type: 'null' },
  },
  anyOf: [
    ...['answer', 'summary'].map((field) => ({ required: [field], properties: { [field]: text } })),
    { required: ['presentation'] },
    { required: ['presentations'], properties: { presentations: { minItems: 1 } } },
  ],
};
// Only the detailed inventory table carries valuation metadata. Summary
// and category views keep the common versioned report contract.
const stockView = {
  ...view,
  if: { required: ['valuation'] },
  then: {
    required: ['itemIds', 'layout', 'paginate'],
    properties: {
      layout: { const: 'visitHistory' },
      paginate: { const: true },
      columns: { minItems: 8, maxItems: 8 },
      rows: { maxItems: 50, items: { minItems: 8, maxItems: 8, items: { type: 'string' } } },
      itemIds: {
        type: 'array',
        maxItems: 50,
        uniqueItems: true,
        items: { type: 'string', pattern: '^[a-f0-9]{24}$' },
      },
      sortControl: { const: sortControl('stock_valuation') },
      valuation: {
        type: 'object',
        required: ['count', 'digits', 'currency', 'fullNote'],
        properties: {
          count: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          digits: { type: 'integer', minimum: 0, maximum: 4 },
          currency: { type: 'string', pattern: '^[A-Z]{3}$' },
          fullNote: text,
        },
        description:
          'One item ID per row. Cost and retail values at indexes 5 and 6 use exactly digits decimal places or an em dash for unavailable amounts.',
      },
    },
  },
};
const stockOutput = {
  ...outputSchema.properties,
  presentation: stockView,
  presentations: { type: 'array', items: stockView },
  breakdown: view,
  pageHashes: {
    type: 'array',
    items: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    description:
      'SHA-256 of the UTF-8 JSON array [columns, ordered pairs of item ID and row] for each page of up to 200 items.',
  },
};
const marginView = {
  ...view,
  if: { required: ['marginScenario'] },
  then: {
    required: stockView.then.required,
    properties: {
      layout: { const: 'priceComparison' },
      paginate: { const: true },
      columns: stockView.then.properties.columns,
      rows: stockView.then.properties.rows,
      itemIds: stockView.then.properties.itemIds,
      sortControl: { const: sortControl('margin_review') },
      marginScenario: {
        ...stockView.then.properties.valuation,
        description:
          'Result count excludes products already at target. Suggested price and increase use currency precision or a dash when review is required.',
      },
    },
  },
};
const marginOutput = {
  ...outputSchema.properties,
  presentation: marginView,
  presentations: { type: 'array', items: marginView },
  bps: { type: 'integer', minimum: 1, maximum: 9999 },
  pageHashes: stockOutput.pageHashes,
};
const reportsByIntent = new Map(
  [...domains.keys()].map((name) => [reportCapabilities[name].intent, name])
);

function report(name) {
  if (!domains.has(name)) throw Error('Unclassified report ' + name);
  const { intent, description, seriesAxis, sections } = reportCapabilities[name];
  const fields = sections
    ? {
        ...outputSchema.properties,
        components: { const: sections },
        presentations: {
          type: 'array',
          items: { ...view, properties: { ...view.properties, section: { enum: sections } } },
        },
      }
    : seriesAxis
      ? { ...outputSchema.properties, ...series.output(seriesAxis, view) }
      : outputSchema.properties;
  const parameters = reportParameters(name);
  const validation = ['Recheck operator and outlet access', 'Validate report parameters'];
  if (parameters.required.length > 1) validation.push('Resolve the requested identity in scope');
  if (parameters.properties.period) validation.push('Validate the supplied period');
  return structuredClone({
    id: 'report.' + name,
    name,
    intent,
    description,
    category: domains.get(name),
    parameters,
    outputSchema: {
      ...outputSchema,
      // Version 3 also accepts historical replies without dashboard metadata.
      ...(sections
        ? {
            if: {
              anyOf: [
                { required: ['components'] },
                {
                  required: ['presentations'],
                  properties: { presentations: { contains: { required: ['section'] } } },
                },
              ],
            },
            then: {
              required: ['components', 'presentations'],
              not: { required: ['presentation'] },
              properties: { presentations: { items: { required: ['section'] } } },
            },
          }
        : {}),
      properties: {
        ...(name === 'stockValuation'
          ? stockOutput
          : name === 'marginReview'
            ? marginOutput
            : fields),
        intent: { const: intent },
      },
    },
    operations: ['read'],
    permissions: reportGates[name],
    subscription: 'Cloud',
    tenantScope: 'Signed-in company',
    outletScope: multiple.has(name) ? 'Authorised outlets' : 'Current outlet',
    risk: 'read',
    access: 'read',
    approval: 'No write approval',
    validation,
    executionHandler: 'ask.' + intent,
    verificationHandler: 'verifyReport',
    idempotency: 'Read only. A repeat request can create chat history and incur model charges.',
    reversal: 'No business record changed',
    dependencies: ['insights'],
    components: reportCapabilities[name].components || ['Answer', 'Clarification'],
    userActions: reportCapabilities[name].userActions || ['Ask a follow-up'],
    errors: ['Access denied', 'Ambiguous input', 'Report unavailable'],
    testReferences: [
      'api/tests/ai-assist/discovery-matrix.cjs',
      'api/tests/ai-assist/workflows.test.cjs',
    ],
    status: 'registered',
  });
}

// Only project explicit public metadata. Never expose dispatch bindings or the request context.
function action(entry) {
  const {
    name,
    category,
    description,
    inputSchema,
    risk,
    approval,
    outletScope,
    validation,
    outputSchema,
    operations,
    permissions,
    subscription,
    tenantScope,
    access,
    executionHandler,
    verificationHandler,
    idempotency,
    reversal,
    dependencies,
    components,
    userActions,
    errors,
    testReferences,
    status,
  } = entry;
  // Discovery spans all supported operations. The provider receives only the
  // fields for this request, and execution still checks the selected receipt.
  const parameters = structuredClone(inputSchema.json);
  parameters.additionalProperties = false;
  for (const field of Object.values(parameters.properties)) {
    if (field.type === 'string' && !field.enum) field.pattern = '\\S';
  }
  return structuredClone({
    id: 'action.' + name,
    name,
    category,
    description,
    parameters,
    risk,
    approval,
    outletScope,
    review: validation[0],
    validation,
    outputSchema,
    operations,
    permissions: [...permissions, ...entry.checks.map((key) => 'policy.' + key)],
    subscription,
    tenantScope,
    access,
    executionHandler,
    verificationHandler,
    idempotency,
    reversal,
    dependencies,
    components,
    userActions,
    errors,
    testReferences,
    status,
  });
}

// Enforce the POS table renderer's limits before JSON turns non-finite values
// into nulls. Uniform row widths depend on the actual headings in this reply.
function reportMetadata(view) {
  if (
    !view ||
    (view.note !== undefined && typeof view.note !== 'string') ||
    (view.paginate !== undefined && typeof view.paginate !== 'boolean')
  )
    return false;
  // A column cannot be both money and a percentage. The table and CSV
  // would otherwise interpret the same number in different units.
  for (const column of [view.chartColumn, view.currencyColumn, view.percentageColumn]) {
    if (
      column != null &&
      (!Number.isInteger(column) || column < 1 || !(column < view.columns?.length))
    )
      return false;
  }
  if (
    view.currencyColumn != null &&
    (view.currencyColumn === view.percentageColumn ||
      !Number.isInteger(view.currencyDigits) ||
      view.currencyDigits < 0 ||
      view.currencyDigits > 4)
  )
    return false;
  return (
    view.stats === undefined ||
    (Array.isArray(view.stats) &&
      view.stats.length <= 8 &&
      view.stats.every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === 'string' &&
          !!pair[0].trim() &&
          (typeof pair[1] === 'string' ? !!pair[1].trim() : Number.isFinite(pair[1]))
      ))
  );
}

// Stock values are fixed-point strings. A missing decimal place must
// never shift a filtered total by a factor of ten.
function catalogRows(view, digits, pricing) {
  if (
    !Array.isArray(view.itemIds) ||
    view.itemIds.length !== view.rows.length ||
    new Set(view.itemIds).size !== view.rows.length ||
    !view.itemIds.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id))
  )
    return false;
  const amount = new RegExp(
    '^(?:0|[1-9][0-9]*)' + (digits ? '\\.[0-9]{' + digits + '}' : '') + '$'
  );
  return view.rows.every((row) => {
    if (!Array.isArray(row) || row.length !== 8 || !row.every((cell) => typeof cell === 'string'))
      return false;
    if (!pricing) return [5, 6].every((i) => row[i] === '—' || amount.test(row[i]));
    if (row[7] !== 'Review increase') return !!row[7].trim() && row[5] === '-' && row[6] === '-';
    if (!amount.test(row[5]) || !amount.test(row[6]) || !/^(?:\d+\.?\d*|\.\d+)$/.test(row[3]))
      return false;
    const [whole, fraction = ''] = row[3].replace(/(\.\d*?)0+$/, '$1').split('.');
    const increase = BigInt(row[6].replace('.', ''));
    return (
      fraction.length <= digits &&
      increase > 0n &&
      BigInt((whole || '0') + fraction.padEnd(digits, '0')) + increase ===
        BigInt(row[5].replace('.', ''))
    );
  });
}

function catalogPreview(view, report) {
  const pricing = view.marginScenario !== undefined;
  if (!pricing && view.valuation === undefined) return view.sortControl === undefined;
  if (!validSort(view.sortControl, report?.intent)) return false;
  if (pricing && view.valuation !== undefined) return false;
  const { count, currency, digits, fullNote } =
    (pricing ? view.marginScenario : view.valuation) || {};
  if (
    report?.pageHashes !== undefined &&
    (!Array.isArray(report.pageHashes) ||
      report.pageHashes.length !== Math.ceil(count / 200) ||
      !report.pageHashes.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)))
  )
    return false;
  if (
    pricing &&
    (!Number.isInteger(report?.bps) ||
      report.bps < 1 ||
      report.bps > 9999 ||
      view.columns[5] !== 'Price at ' + report.bps / 100 + '%')
  )
    return false;
  return (
    report?.intent === (pricing ? 'margin_review' : 'stock_valuation') &&
    view.layout === (pricing ? 'priceComparison' : 'visitHistory') &&
    view.paginate === true &&
    Number.isSafeInteger(count) &&
    count >= 0 &&
    view.rows.length === Math.min(count, 50) &&
    Number.isInteger(digits) &&
    digits >= 0 &&
    digits <= 4 &&
    typeof currency === 'string' &&
    /^[A-Z]{3}$/.test(currency) &&
    typeof fullNote === 'string' &&
    !!fullNote.trim() &&
    view.columns.length === 8 &&
    (pricing ? [2] : [4, 5, 6]).every(
      (i) => typeof view.columns[i] === 'string' && view.columns[i].endsWith('(' + currency + ')')
    ) &&
    catalogRows(view, digits, pricing)
  );
}
function validProfitBasis(view, intent) {
  const { profitBasis: b, stats, currencyDigits: digits } = view;
  if (intent !== 'business_performance') return b === undefined;
  const gross = stats?.some((pair) => pair[0] === 'Gross profit');
  if (view.timeAxis !== 'day') return b === undefined && !gross;
  if (b === undefined) return !gross && (!view.rows.length || nonempty(view.warning));
  if (
    !b ||
    b.version !== 1 ||
    Object.keys(b).length !== 5 ||
    view.warning ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 4 ||
    stats?.length !== 4 ||
    stats[3][0] !== 'Gross profit' ||
    stats[0][1] !== b.sales ||
    stats[0][0] !== view.columns[1] ||
    (view.currency && view.columns[1] !== 'Sales (' + view.currency + ')')
  )
    return false;
  const fixed = new RegExp(
    '^-?(0|[1-9][0-9]{0,15})' + (digits ? '[.][0-9]{' + digits + '}' : '') + '$'
  );
  const amounts = [b.sales, b.tax, b.revenue, b.cogs, stats[3][1]];
  if (!amounts.every((v) => typeof v === 'string' && fixed.test(v))) return false;
  const [sales, tax, revenue, cost, profit] = amounts.map((v) => BigInt(v.replace('.', '')));
  let total = 0n,
    bills = 0;
  for (const [, value, count] of view.rows) {
    if (
      !Number.isFinite(value) ||
      value < 0 ||
      value >= 1e21 ||
      Number(value.toFixed(digits)) !== value ||
      !Number.isSafeInteger(count) ||
      count <= 0
    )
      return false;
    total += BigInt(value.toFixed(digits).replace('.', ''));
    bills += count;
  }
  return (
    Number.isSafeInteger(bills) &&
    bills > 0 &&
    stats[1][1] === bills &&
    total === sales &&
    sales - tax === revenue &&
    revenue - cost === profit
  );
}

function validView(view, data) {
  const { intent } = data;
  const paged = view?.paginate === true || Array.isArray(view?.orderIds);
  const limit = !paged
    ? 100
    : ['employee_performance', 'employee_ranking'].includes(intent)
      ? 10000
      : intent === 'tender_reconciliation'
        ? 1500
        : ['supplier_performance', 'late_suppliers'].includes(intent)
          ? 1000
          : 500;
  const width =
    intent === 'stock_movements' &&
    data.stock_direction === 'outliers' &&
    view?.layout === 'visitHistory'
      ? data.employee_ids?.length
        ? 11
        : 9
      : 8;
  if (
    !reportMetadata(view) ||
    view.version !== 1 ||
    !nonempty(view.title) ||
    !Array.isArray(view.columns) ||
    view.columns.length < 2 ||
    view.columns.length > width ||
    !Array.isArray(view.rows) ||
    view.rows.length > limit ||
    !catalogPreview(view, data) ||
    (!view.rows.length && !nonempty(view.note))
  )
    return false;
  for (const label of view.columns) if (!nonempty(label)) return false;
  for (const row of view.rows) {
    if (!Array.isArray(row) || row.length !== view.columns.length) return false;
    for (const value of row)
      if (value !== null && typeof value !== 'string' && !Number.isFinite(value)) return false;
  }
  const axis = reportCapabilities[reportsByIntent.get(intent)]?.seriesAxis;
  return validProfitBasis(view, intent) && (!axis || series.validSeries(view, axis));
}

function nonempty(value) {
  return typeof value === 'string' && !!value.trim();
}

function validBody(data) {
  if (data.split_amounts != null || data.cash_review != null) return false;
  if (data.presentation !== undefined && !validView(data.presentation, data)) return false;
  if (data.presentations !== undefined) {
    if (!Array.isArray(data.presentations)) return false;
    // Supplier price and payment controls retain a reference to the primary
    // table. Exports and the screen must consume the same version of it.
    if (
      data.presentation !== undefined &&
      !require('node:util').isDeepStrictEqual(data.presentation, data.presentations[0])
    )
      return false;
    // Existing no-record responses send an explicit empty list alongside the answer.
    if (!data.presentations.length)
      return data.presentation === undefined && (nonempty(data.answer) || nonempty(data.summary));
    for (const part of data.presentations) if (!validView(part, data)) return false;
    if (
      reportCapabilities[reportsByIntent.get(data.intent)]?.seriesAxis &&
      new Set(data.presentations.map((part) => part.columns[1])).size !== data.presentations.length
    )
      return false;
  }
  if (
    data.intent === 'stock_valuation' &&
    data.breakdown !== undefined &&
    !validView(data.breakdown, data)
  )
    return false;
  return (
    nonempty(data.answer) ||
    nonempty(data.summary) ||
    data.presentation !== undefined ||
    data.presentations !== undefined
  );
}

// Shape and identity checks complement the handler's business reconciliation.
function verifyReport(name, data) {
  if (!domains.has(name) || data?.intent !== reportCapabilities[name].intent || !validBody(data))
    return false;
  const { seriesAxis: axis, sections } = reportCapabilities[name];
  if (
    sections &&
    (data.components !== undefined || data.presentations?.some((v) => v.section !== undefined))
  ) {
    if (
      !require('node:util').isDeepStrictEqual(data.components, sections) ||
      data.presentation !== undefined ||
      !Array.isArray(data.presentations)
    )
      return false;
    let previous = 0;
    for (const v of data.presentations) {
      const index = sections.indexOf(v.section);
      if (index < previous || (v.section === 'daily_sales') !== (v.timeAxis === 'day'))
        return false;
      if (v.section === 'category_performance' && v.columns[0] !== 'Category') return false;
      if (v.section === 'payment_mix' && v.columns[0] !== 'Payment method') return false;
      previous = index;
    }
  }
  return !axis || series.validMetrics(data, axis);
}

function checkReportViews(data) {
  if (
    !data ||
    (data.presentation === undefined &&
      data.presentations === undefined &&
      !(data.intent === 'stock_valuation' && data.breakdown !== undefined))
  )
    return;
  const name = reportsByIntent.get(data.intent);
  // Comparisons and stock adjustment reviews have a shared response intent.
  const checkout = data.split_amounts != null || data.cash_review != null;
  if (!checkout && !name && !['comparison', 'stock_movements'].includes(data.intent)) return;
  // Older report builders retain column metadata for empty results. Give
  // these tables an explicit empty state so the widget can render them.
  if (nonempty(data.answer) || nonempty(data.summary)) {
    const annotate = (part) => {
      if (Array.isArray(part?.rows) && !part.rows.length && part.note === undefined)
        part.note = 'No rows to display.';
    };
    annotate(data.presentation);
    if (Array.isArray(data.presentations)) data.presentations.forEach(annotate);
    if (data.intent === 'stock_valuation') annotate(data.breakdown);
  }
  const valid = name ? verifyReport(name, data) : validBody(data);
  if (!valid)
    throw Object.assign(
      new Error('I could not verify the report table. Open the POS report to check the figures.'),
      { statusCode: 409, code: 'ASSIST_INVALID_REPORT' }
    );
}

// The catalog owns business classification. Never use free text as a counter key.
function reportDomain(intent) {
  return domains.get(reportsByIntent.get(intent));
}

module.exports = { report, action, verifyReport, checkReportViews, reportDomain };
