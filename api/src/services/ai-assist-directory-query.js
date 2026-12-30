'use strict';

// Topics only narrow an already authorised catalog. Extensions can declare
// topics on a report or use their action category without adding prompt rules.
const areas = {
  Sales: ['sales', 'sale', 'checkout', 'billing', 'receipts'],
  Inventory: ['inventory', 'stock', 'stock control'],
  Basket: ['basket', 'baskets', 'cart', 'carts', 'shopping cart', 'my basket', 'my cart'],
  Products: ['products', 'product', 'items', 'item', 'catalog', 'catalogue'],
  Customers: ['customers', 'customer', 'clients', 'client'],
  Purchasing: ['purchasing', 'purchases', 'purchase', 'suppliers', 'supplier', 'procurement'],
  Employees: ['employees', 'employee', 'staff', 'team', 'cashiers'],
  Finance: ['finance', 'financial', 'accounting', 'profit', 'profitability'],
  Payments: ['payments', 'payment', 'tenders', 'registers', 'tills'],
  Marketing: ['marketing', 'campaigns', 'campaign', 'customer messages'],
  Promotions: ['promotions', 'promotion', 'coupons', 'discounts', 'offers'],
  Pricing: ['prices', 'pricing'],
  Loyalty: ['loyalty', 'rewards'],
  'Cash Book': ['cash book', 'cashbook', 'expenses'],
  Business: ['business', 'performance', 'analytics'],
};
const reports = {
  Sales:
    'quoteFunnel fewestOutletBills weakestOutlet cancelledInvoices performance total unspecifiedSalesAverages averageTransactionValue averageCustomerSpend latest averageRevenuePerCalendarDay items peak bill slow unsold categories segments promotions busiestHours weekdaySales hourly salesForecast weeklyTrend monthlyTrend dailyDiscounts dailyRefunds dailyTrend salesByTender teamSales',
  Inventory:
    'stockCover surplusStock stockVelocity compareBranchStock suggestTransfers clearanceReview dormantStock stockForecast stockQuantity negativeStock zeroStock depletedStock stockValuation adjustmentOutliers stockHealth stockAgeing countVariance',
  Products:
    'duplicateProducts catalogNameReview incompleteCatalog missingProductImages missingSellingPrices marginReview belowPurchaseCost missingPurchaseCosts productMargin negativeProductMargin zeroTaxSales productLoss productRevenue productProfit items slow unsold categories',
  Purchasing:
    'purchaseBudget payableAgeing supplierBalances supplierTerms alternativeSuppliers supplierPrices cheapestSupplier purchaseIncreases supplierPerformance lateSuppliers orderMatch orderExceptions outstandingOrders inboundDeliveries',
  Customers:
    'paymentReminders overdueCustomers customerBalances receivableAgeing lowerSpend spendingGroups retentionOpportunities customerBreakdown customerRanking loyaltyPoints customerMatches customerExists lapsedCustomers repeatBuyers distinctBuyers customerBirthdays unconvertedCustomers multiMethodCustomers returningCustomers openAccounts customerStatement customerPurchases customerSuggestions customer',
  Employees:
    'afterHours accessDenials staffCommission shiftPerformance staffAttendance staffSignals staffActivity sensitiveActivity overrideActivity operationalAudit reversalReview refundPatterns cancellationPatterns teamDiscounts cashierComparison teamSales employeeLeader employee',
  Finance:
    'productMargin negativeProductMargin zeroTaxSales profitOpportunities productLoss productRevenue productProfit grossProfit profitDrivers netProfit financialSummary netMargin grossMargin expenseCategories expenseComparison expenseOutliers payableAgeing receivableAgeing openAccounts cashFlow tax',
  Payments:
    'settlementReview salesByTender cashFlow tillBalance tillPaidOuts tillOutliers openTillStatus openTillReview tillVariance reconcileTenders',
  Promotions: 'promotionMargin promotionWindows promotionLosses promotions dailyDiscounts',
  Pricing: 'marginReview belowPurchaseCost missingSellingPrices supplierPrices',
  Loyalty: 'loyaltyPoints',
  'Cash Book': 'expenseCategories expenseComparison expenseOutliers cashFlow',
  Business:
    'businessHealth businessReview performance profitOpportunities financialSummary weakestOutlet fewestOutletBills',
};
const index = new Map();
for (const [area, keys] of Object.entries(reports)) {
  for (const key of keys.split(' ')) {
    if (!index.has(key)) index.set(key, new Set());
    index.get(key).add(area);
  }
}

// Resolve exact topic names from registered metadata, never from user-entered
// product names or report descriptions. This map carries no role grants.
function topicIndex(registry, actions) {
  const names = new Map();
  for (const entry of [...Object.values(registry), ...actions]) {
    for (const name of [entry.category, ...(entry.topics || [])]) {
      if (typeof name === 'string' && name.trim()) names.set(name.toLowerCase(), name);
    }
  }
  return names;
}

let registered;
function registeredTopics() {
  return (registered ??= topicIndex(
    require('./ai-assist-report-capabilities').reportCapabilities,
    require('./ai-assist-action-registry').manifest()
  ));
}

function resolveArea(topic, topics) {
  if (!topic) return;
  return (
    Object.keys(areas).find((key) => areas[key].includes(topic)) ||
    (topics || registeredTopics()).get(topic)
  );
}

function request(question, topics) {
  const q = question
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^please /, '')
    .replace(/[.!?]+$/, '')
    .trim();
  const help = /^what can (?:you|ai assist) do(?: (?:for|with|in|about) (.+))?$/.exec(q);
  const list =
    /^(?:list|show(?: me)?|what|which)(?: all| my| the)?(?: available)?(?: (.+?))? (reports|actions|tasks|tools|capabilities)(?: (?:are available(?: to me)?|do i have|can i (?:run|use|access|see)|can you (?:run|use)))?(?: (?:for|in|about|on) (.+))?$/.exec(
      q
    );
  if ((!help && !list) || (list?.[1] && list[3])) return;
  const topic = help?.[1] || list?.[1] || list?.[3];
  const area = resolveArea(topic, topics);
  if (topic && !area) return;
  return { area, kind: list?.[2] || 'tasks' };
}

// Only accept short changes to the directory. Full report requests and
// dates must continue through the normal business workflow.
function refinement(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ');
  const kind =
    /^(?:(?:only|just) (?:the )?(reports|actions|tasks)|(reports|actions|tasks) (?:only|instead))$/.exec(
      text
    );
  if (kind) return { kind: kind[1] || kind[2] };
  const topic = /^(?:(?:what|how) about |and |same for )(.+)$/.exec(text)?.[1];
  const area = resolveArea(topic);
  if (area) return { area };
}

function filter(catalog, query, registry) {
  const { area, kind } = query;
  const checks =
    area === 'Pricing' ? ['price'] : area === 'Inventory' ? ['availability', 'alternatives'] : null;
  return {
    ...catalog,
    ...(catalog.enquiries
      ? {
          enquiries: ['actions', 'reports'].includes(kind)
            ? []
            : catalog.enquiries.filter(
                (e) =>
                  !area ||
                  ['Basket', 'Sales', 'Products'].includes(area) ||
                  checks?.includes(e.name)
              ),
        }
      : {}),
    actions:
      kind === 'reports'
        ? []
        : catalog.actions.filter((a) => !area || a.category === area || a.topics?.includes(area)),
    reports:
      kind === 'actions'
        ? []
        : catalog.reports.filter(
            (r) =>
              !area ||
              registry[r.name]?.category === area ||
              registry[r.name]?.topics?.includes(area) ||
              index.get(r.name)?.has(area)
          ),
  };
}

function summary(catalog, query) {
  const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
  const parts = [];
  const checks = catalog.enquiries?.length;
  if (query.kind !== 'actions' && (!checks || catalog.reports.length))
    parts.push(count(catalog.reports.length, 'report'));
  if (query.kind !== 'reports' && (!checks || catalog.actions.length))
    parts.push(count(catalog.actions.length, 'action'));
  if (checks) parts.push(count(checks, 'basket check'));
  const scope = query.area && !(checks && query.area === 'Basket') ? ' in ' + query.area : '';
  if (parts.length === 3) parts.splice(0, 2, parts.slice(0, 2).join(', '));
  const message =
    catalog.reports.length || catalog.actions.length || catalog.enquiries?.length
      ? 'You have ' + parts.join(' and ') + scope + '.'
      : 'No ' + query.kind + ' are available' + scope + ' with your current access.';
  return (
    message +
    (catalog.mode === 'read'
      ? ' Your session is read-only.'
      : catalog.actions.length
        ? ' Your approval settings apply to changes.'
        : '')
  );
}

// Page directions only. No role-specific list or cached financial data
// when this session cannot discover live reports.
function reportGuide(query) {
  if (query?.kind !== 'reports') return;
  const page = {
    Tax: 'Tax Payable',
    Receivables: 'Pending Payments → Customer Details',
    Payables: 'Pending Payments → Pending Supplier Details',
  }[query.area];
  if (page)
    return 'Open Reports → ' + page + '.\nIf the report is hidden, ask your manager for access.';
}

module.exports = { request, filter, summary, topicIndex, reportGuide, refinement };
