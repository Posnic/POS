'use strict';

// Topics only narrow an already authorised catalog. Extensions can declare
// topics on a report or use their action category without adding prompt rules.
const areas = {
  Sales: ['sales','sale','checkout','billing','receipts'],
  Inventory: ['inventory','stock','stock control'],
  Products: ['products','product','items','item','catalog','catalogue'],
  Customers: ['customers','customer','clients','client'],
  Purchasing: ['purchasing','purchases','purchase','suppliers','supplier','procurement'],
  Employees: ['employees','employee','staff','team','cashiers'],
  Finance: ['finance','financial','accounting','profit','profitability'],
  Payments: ['payments','payment','tenders','registers','tills'],
  Promotions: ['promotions','promotion','coupons','discounts','offers'],
  Pricing: ['prices','pricing'],
  Loyalty: ['loyalty','rewards'],
  'Cash Book': ['cash book','cashbook','expenses'],
  Business: ['business','performance','analytics'],
};
const reports = {
  Sales: 'quoteFunnel fewestOutletBills weakestOutlet cancelledInvoices performance total unspecifiedSalesAverages averageTransactionValue averageCustomerSpend latest averageRevenuePerCalendarDay items peak bill slow unsold categories segments promotions busiestHours weekdaySales hourly salesForecast weeklyTrend monthlyTrend dailyDiscounts dailyRefunds dailyTrend salesByTender teamSales',
  Inventory: 'stockCover surplusStock stockVelocity compareBranchStock suggestTransfers clearanceReview dormantStock stockForecast negativeStock zeroStock depletedStock stockValuation adjustmentOutliers stockHealth stockAgeing countVariance',
  Products: 'duplicateProducts catalogNameReview incompleteCatalog missingProductImages missingSellingPrices marginReview belowPurchaseCost missingPurchaseCosts productMargin productLoss productRevenue productProfit items slow unsold categories',
  Purchasing: 'purchaseBudget payableAgeing supplierBalances supplierTerms alternativeSuppliers supplierPrices cheapestSupplier purchaseIncreases supplierPerformance lateSuppliers orderMatch orderExceptions outstandingOrders inboundDeliveries',
  Customers: 'paymentReminders overdueCustomers customerBalances receivableAgeing lowerSpend spendingGroups retentionOpportunities customerBreakdown customerRanking loyaltyPoints customerMatches lapsedCustomers repeatBuyers returningCustomers openAccounts customerStatement customerPurchases customerSuggestions customer',
  Employees: 'afterHours accessDenials staffCommission shiftPerformance staffAttendance staffSignals staffActivity sensitiveActivity overrideActivity operationalAudit reversalReview refundPatterns cancellationPatterns teamDiscounts cashierComparison teamSales employeeLeader employee',
  Finance: 'productMargin profitOpportunities productLoss productRevenue productProfit grossProfit profitDrivers netProfit financialSummary netMargin grossMargin expenseCategories expenseComparison expenseOutliers payableAgeing receivableAgeing openAccounts cashFlow tax',
  Payments: 'settlementReview salesByTender cashFlow tillBalance tillOutliers openTillReview tillVariance reconcileTenders',
  Promotions: 'promotionMargin promotionWindows promotionLosses promotions dailyDiscounts',
  Pricing: 'marginReview belowPurchaseCost missingSellingPrices supplierPrices',
  Loyalty: 'loyaltyPoints',
  'Cash Book': 'expenseCategories expenseComparison expenseOutliers cashFlow',
  Business: 'businessHealth businessReview performance profitOpportunities financialSummary weakestOutlet fewestOutletBills',
};
const index=new Map();
for(const [area,keys] of Object.entries(reports)){
  for(const key of keys.split(' ')){
    if(!index.has(key))index.set(key,new Set());
    index.get(key).add(area);
  }
}

function request(question){
  const q=question.toLowerCase().trim().replace(/\s+/g,' ').replace(/^please /,'').replace(/[.!?]+$/,'').trim();
  const help=/^what can (?:you|ai assist) do(?: (?:for|with|in|about) (.+))?$/.exec(q);
  const list=/^(?:list|show(?: me)?|what|which)(?: all| my| the)?(?: available)?(?: (.+?))? (reports|actions|tasks|tools|capabilities)(?: (?:are available(?: to me)?|do i have|can i (?:run|use|access|see)|can you (?:run|use)))?(?: (?:for|in|about|on) (.+))?$/.exec(q);
  if(!help && !list || list?.[1] && list[3])return;
  const topic=help?.[1] || list?.[1] || list?.[3];
  const area=Object.keys(areas).find(key=>areas[key].includes(topic));
  if(topic && !area)return;
  return {area,kind:list?.[2] || 'tasks'};
}

function filter(catalog,query,registry){
  const {area,kind}=query;
  return {...catalog,
    actions:kind==='reports'?[]:catalog.actions.filter(a=>!area || a.category===area),
    reports:kind==='actions'?[]:catalog.reports.filter(r=>!area ||
      registry[r.name]?.category===area || registry[r.name]?.topics?.includes(area) || index.get(r.name)?.has(area)),
  };
}

function summary(catalog,query){
  const count=(n,label)=>n+' '+label+(n===1?'':'s');
  const parts=[];
  if(query.kind!=='actions')parts.push(count(catalog.reports.length,'report'));
  if(query.kind!=='reports')parts.push(count(catalog.actions.length,'action'));
  const scope=query.area?' in '+query.area:'';
  const message=catalog.reports.length || catalog.actions.length
    ? 'You have '+parts.join(' and ')+scope+'.'
    : 'No '+query.kind+' are available'+scope+' with your current access.';
  return message+(catalog.mode==='read'?' Your session is read-only.':
    catalog.actions.length?' Your approval settings apply to changes.':'');
}

module.exports={request,filter,summary};
