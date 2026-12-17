'use strict';

const {reportCapabilities, reportGates, reportParameters} = require('./ai-assist-report-capabilities');

// Classification is explicit. A new planner report must declare its domain before
// becoming discoverable in the extended API. Never infer scope from user text.
const groups = {
  Customers: 'paymentReminders overdueCustomers customerBalances receivableAgeing lowerSpend spendingGroups retentionOpportunities customerBreakdown customerRanking loyaltyPoints customerMatches lapsedCustomers repeatBuyers returningCustomers customerStatement customerPurchases customerSuggestions customer',
  Inventory: 'stockCover surplusStock stockVelocity compareBranchStock suggestTransfers clearanceReview dormantStock stockForecast negativeStock zeroStock depletedStock stockAgeing stockValuation adjustmentOutliers stockHealth unsold',
  Products: 'duplicateProducts catalogNameReview incompleteCatalog missingProductImages missingSellingPrices marginReview belowPurchaseCost missingPurchaseCosts',
  Purchasing: 'purchaseBudget payableAgeing supplierBalances supplierTerms alternativeSuppliers supplierPrices cheapestSupplier purchaseIncreases supplierPerformance lateSuppliers orderMatch orderExceptions outstandingOrders inboundDeliveries',
  Employees: 'afterHours accessDenials staffCommission shiftPerformance staffAttendance staffSignals staffActivity sensitiveActivity overrideActivity operationalAudit reversalReview refundPatterns cancellationPatterns teamDiscounts cashierComparison teamSales employeeLeader employee',
  Promotions: 'promotionMargin promotionWindows promotionLosses promotions dailyDiscounts',
  Finance: 'productMargin profitOpportunities productLoss productProfit grossProfit businessHealth businessReview profitDrivers netProfit financialSummary netMargin expenseCategories expenseComparison expenseOutliers grossMargin cancelledInvoices openAccounts settlementReview cashFlow tillBalance tillOutliers tillVariance reconcileTenders tax',
  Sales: 'quoteFunnel fewestOutletBills weakestOutlet performance total unspecifiedSalesAverages averageTransactionValue latest averageRevenuePerCalendarDay items peak bill slow categories segments busiestHours weekdaySales hourly salesForecast weeklyTrend monthlyTrend dailyRefunds dailyTrend salesByTender',
};
const domains = new Map();
for (const [domain, names] of Object.entries(groups)) {
  for (const name of names.split(' ')) {
    if (domains.has(name) || !Object.hasOwn(reportCapabilities, name)) throw Error('Invalid report classification '+name);
    domains.set(name, domain);
  }
}
const multiple = new Set(['compareBranchStock','suggestTransfers','fewestOutletBills','weakestOutlet']);
const outputSchema = {
  type:'object', required:['intent'], properties:{intent:{type:'string',pattern:'\\S'}},
  anyOf:['answer','summary','presentation'].map(field=>({
    required:[field],properties:{[field]:field==='presentation'?{type:'object',required:['version','rows'],properties:{version:{const:1},rows:{type:'array'}}}:{type:'string',pattern:'\\S'}},
  })),
};

function report(name) {
  if (!domains.has(name)) throw Error('Unclassified report '+name);
  const {intent, description} = reportCapabilities[name];
  const parameters = reportParameters(name);
  const validation = ['Recheck operator and outlet access', 'Validate report parameters'];
  if (parameters.required.length>1) validation.push('Resolve the requested identity in scope');
  if (parameters.properties.period) validation.push('Validate the supplied period');
  return structuredClone({
    id:'report.'+name, name, intent, description, category:domains.get(name), parameters,
    outputSchema:{...outputSchema,properties:{intent:{const:intent}}}, operations:['read'], permissions:reportGates[name], subscription:'Cloud',
    tenantScope:'Signed-in company', outletScope:multiple.has(name)?'Authorised outlets':'Current outlet',
    risk:'read', access:'read', approval:'No write approval', validation,
    executionHandler:'ask.'+intent, verificationHandler:'verifyReport',
    idempotency:'Read only. A repeat request can create chat history and incur model charges.',
    reversal:'No business record changed', dependencies:['insights'],
    components:['Answer','Clarification'], userActions:['Ask a follow-up'],
    errors:['Access denied','Ambiguous input','Report unavailable'],
    testReferences:['api/tests/ai-assist/discovery-matrix.cjs','api/tests/ai-assist/workflows.test.cjs'],
    status:'registered',
  });
}

// Only project explicit public metadata. Never expose dispatch bindings or the request context.
function action(entry) {
  const {name, category, description, inputSchema, risk, approval, outletScope, validation,
    outputSchema, operations, permissions, subscription, tenantScope, access, executionHandler,
    verificationHandler, idempotency, reversal, dependencies, components, userActions,
    errors, testReferences, status} = entry;
  return structuredClone({
    id:'action.'+name, name, category, description, parameters:{...inputSchema.json,additionalProperties:false},
    risk, approval, outletScope, review:validation[0], validation, outputSchema, operations,
    permissions:[...permissions,...entry.checks.map(key=>'policy.'+key)], subscription, tenantScope, access, executionHandler, verificationHandler,
    idempotency, reversal, dependencies, components, userActions, errors, testReferences, status,
  });
}

// Validate only the reply shape and intent. This cannot establish business correctness.
function verifyReport(name, data) {
  return domains.has(name) && data?.intent===reportCapabilities[name].intent &&
    ([data.answer,data.summary].some(x=>typeof x==='string' && x.trim()) ||
      (data.presentation?.version===1 && Array.isArray(data.presentation.rows)));
}

module.exports = {report, action, verifyReport};
