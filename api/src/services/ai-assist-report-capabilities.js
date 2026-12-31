'use strict';

// Provider-facing discovery and local dispatch share the same identifiers.
// Each intent re-enters its existing scoped report handler in the POS controller.
const stockBalanceControls = {
  components: ['Answer', 'Clarification', 'Table'],
  userActions: ['Ask a follow-up', 'Items', 'Download full CSV'],
};
function rankingControls({ metrics = false, chart = false, link = true } = {}) {
  return {
    components: [
      'Answer',
      'Clarification',
      ...(metrics ? ['Metrics'] : []),
      ...(chart ? ['Chart'] : []),
      'Table',
    ],
    userActions: ['Ask a follow-up', ...(link ? ['View report'] : []), 'Download full CSV'],
  };
}

const reportCapabilities = {
  paymentReminders: {
    topics: ['Receivables'],
    intent: 'payment_reminders',
    permission: 'receivableReportAllowed',
    description:
      'Draft polite messages to follow up on late payments. Includes suggested wording for chasing overdue bills per customer or per invoice, optionally limited to overdue days or the current overdue list, for review only. No delivery, scheduling, payment recording or individual filters.',
  },
  overdueCustomers: {
    topics: ['Receivables'],
    intent: 'overdue_customers',
    permission: 'receivableReportAllowed',
    description:
      'List customers with past-due bills and overdue totals, optionally within a range of overdue days, exactly a given age or above or below a threshold. Totals stay separate by currency. No message drafts or calendar date filters.',
  },
  customerBalances: {
    topics: ['Receivables'],
    intent: 'customer_balances',
    permission: 'receivableReportAllowed',
    description:
      'List customers who owe money, current open credit balances and overdue amounts by currency. All visible customers in this outlet. No dates or payments.',
  },
  receivableAgeing: {
    topics: ['Receivables'],
    intent: 'receivable_ageing',
    permission: 'receivableReportAllowed',
    description:
      'Break down current accounts receivable into age buckets by days past due, including balances with no due date. No suppliers, date filter or collection.',
  },
  lowerSpend: {
    intent: 'customer_decline',
    permission: 'customerRankingAllowed',
    comparison: true,
    description:
      'Identify customers whose spending dropped compared with the preceding period. Default last complete month. No payment or product filters.',
  },
  spendingGroups: {
    intent: 'customer_spending_segments',
    permission: 'customerRankingAllowed',
    comparison: true,
    description:
      'Group customers by changes in purchase behaviour between adjacent periods, including higher, lower, stable, current only and no purchases. Read only.',
  },
  retentionOpportunities: {
    intent: 'customer_retention',
    permission: 'customerRankingAllowed',
    comparison: true,
    description:
      'Prioritize customers for retention, win-back and re-engagement. Choose this for recommendations about who to bring back, including reduced spending or lost shoppers. Compares two periods and suggests follow-up checks. Never contacts anyone.',
  },
  customerBreakdown: {
    intent: 'customer_breakdown',
    permission: 'customerRankingAllowed',
    description:
      'Group recorded sales by each customer at this outlet in the requested period. Include bill counts and separate currencies. No top limit, name or payment filter.',
  },
  customerRanking: {
    intent: 'customer_ranking',
    permission: 'customerRankingAllowed',
    description:
      'Rank top customers by actual recorded sales or historical lifetime spend. Default all time. No name or payment filter. Never forecasts future value.',
  },
  loyaltyPoints: {
    person: 'customerName',
    intent: 'loyalty_points',
    permission: 'loyaltyReportAllowed',
    description:
      'Current rewards wallet and membership tier for one named customer. Supply customerName exactly. No period, spend or adjustment.',
  },
  customerExists: {
    intent: 'customer_exists',
    permission: 'visitReportAllowed',
    description:
      'Check whether a visible customer account exists by exact name in the question. Do not infer existence from a balance or purchase history. No edits, contact details or login information.',
  },
  customerMatches: {
    intent: 'customer_matches',
    permission: 'visitReportAllowed',
    description:
      'Review client directory records with shared or overlapping contact information, duplicate accounts or repeat registrations. Email or phone review only. No merge, deletion, transactions or dates.',
  },
  lapsedCustomers: {
    intent: 'lapsed_customers',
    permission: 'visitReportAllowed',
    description:
      'List inactive customers by time since their last purchase. Rolling duration defaults to three months. For retention recommendations and win-back priorities use retentionOpportunities.',
  },
  distinctBuyers: {
    intent: 'distinct_buyers',
    permission: 'visitReportAllowed',
    description:
      'Count distinct identified customers with purchases at this outlet in one calendar period. For a named product and explicit period, list or count its buyers by recorded item name. Excludes foot traffic and new registrations.',
  },
  customerBirthdays: {
    intent: 'customer_birthdays',
    permission: 'visitReportAllowed',
    description:
      'Review customer birthdays today, tomorrow, this month or next month. Day and month only. No ages, contact details, messages or campaigns.',
  },
  unconvertedCustomers: {
    intent: 'unconverted_customers',
    permission: 'visitReportAllowed',
    description:
      'List visible customer accounts without a recorded purchase at this outlet in all history. No date filters.',
  },
  multiMethodCustomers: {
    intent: 'multi_method_customers',
    permission: 'visitReportAllowed',
    description:
      'List customer accounts using multiple payment methods in one outlet over a calendar period, on one bill or across bills. Excludes aggregate payment breakdowns.',
  },
  repeatBuyers: {
    intent: 'repeat_buyers',
    permission: 'visitReportAllowed',
    description:
      'List named shoppers with at least two bills in the selected calendar period, including same-day bills. For aggregate repeat counts use segments.',
  },
  returningCustomers: {
    intent: 'returning_customers',
    permission: 'visitReportAllowed',
    description:
      'Identify regular shoppers by distinct purchase days, at least two days in this or last calendar week, month or year, or a rolling window. Default three months. No additional filters.',
  },
  stockCover: {
    intent: 'stock_cover',
    permission: 'reorderReportAllowed',
    description:
      'Days until existing stock runs out, by product using recent unit sales. For a horizon of 1 to 90 days ask which items will run out in the next N days. Exclude incoming orders from days remaining.',
  },
  surplusStock: {
    intent: 'stock_excess',
    permission: 'reorderReportAllowed',
    description: 'Identify excess stock above demand and reorder levels across the current outlet.',
  },
  stockVelocity: {
    intent: 'stock_velocity',
    permission: 'reorderReportAllowed',
    description: 'Compare the fastest and slowest moving products by units sold per day.',
  },
  compareBranchStock: {
    intent: 'branch_stock',
    permission: 'branchStockAllowed',
    description:
      'Compare current tracked inventory across assigned branches by SKU and unit. No filters or date.',
  },
  suggestTransfers: {
    intent: 'transfer_advice',
    permission: 'transferAdviceAllowed',
    description:
      'Recommend stock transfers from surplus branches to branches with shortages. Read only. No date, named items or execution.',
  },
  clearanceReview: {
    intent: 'clearance_review',
    permission: 'reorderReportAllowed',
    description:
      'Recommend products for promotions or clearance from excess inventory and recent demand. Suggestions only. No discounts applied.',
  },
  dormantStock: {
    intent: 'dormant_stock',
    permission: 'reorderReportAllowed',
    description:
      'Identify potential dead stock with no recent sales, listed throughout the period and still on hand.',
  },
  purchaseBudget: {
    intent: 'purchase_budget',
    permission: 'reorderReportAllowed',
    description:
      'Plan stock replenishment within a spending limit for the outlet or one named supplier. Optimise quantities using available funds, costs, demand and open orders. Read only.',
  },
  stockForecast: {
    intent: 'reorder_suggestions',
    permission: 'reorderReportAllowed',
    description:
      'Estimate outlet restocking needs from recent sales, active stock and open purchase orders. Read-only quantities for the whole outlet. No supplier, product or department filter.',
  },
  stockQuantity: {
    ...stockBalanceControls,
    intent: 'stock_quantity',
    permission: 'catalogReportAllowed',
    description:
      'Count and list tracked items at this outlet by an explicit current on-hand quantity or inclusive range. Use the comparison and quantity in the question. No dates or other outlets.',
  },
  negativeStock: {
    ...stockBalanceControls,
    intent: 'negative_stock',
    permission: 'catalogReportAllowed',
    description:
      'List active tracked outlet SKUs with a stock balance strictly below zero. Excludes zero quantities.',
  },
  zeroStock: {
    ...stockBalanceControls,
    intent: 'zero_stock',
    permission: 'catalogReportAllowed',
    description:
      'List active tracked outlet SKUs with exactly zero units on hand. Excludes negative balances.',
  },
  lowStock: {
    intent: 'low_stock',
    components: ['Answer', 'Clarification', 'Metrics', 'Table'],
    userActions: ['Ask a follow-up', 'View report'],
    topics: ['Inventory'],
    permission: 'catalogReportAllowed',
    description:
      'List products at or below their reorder point or minimum stock level now, including products with positive stock. No date, product or category filters.',
  },
  depletedStock: {
    ...stockBalanceControls,
    intent: 'out_of_stock',
    permission: 'catalogReportAllowed',
    description:
      'List active tracked products in the current outlet with zero or negative units on hand. Current stock only. No product or category filters.',
  },
  duplicateProducts: {
    intent: 'duplicate_products',
    permission: 'catalogReportAllowed',
    description:
      'Find active products sharing a name at this outlet, ignoring spacing and case. Read only. No filters.',
  },
  catalogNameReview: {
    intent: 'catalog_name_review',
    permission: 'catalogReportAllowed',
    description:
      'Review current outlet product naming issues: missing names, irregular whitespace and shared names across records ignoring case and spacing. Read only.',
  },
  incompleteCatalog: {
    intent: 'incomplete_catalog',
    permission: 'catalogReportAllowed',
    description:
      'Audit the current outlet catalog for incomplete product listings. Shows the missing details for each SKU, covering names, identifiers, photos and permitted prices.',
  },
  missingProductImages: {
    intent: 'missing_product_images',
    permission: 'catalogReportAllowed',
    description:
      'List active products which have neither a cover picture nor a photo in their gallery. Current outlet, all categories.',
  },
  missingSellingPrices: {
    intent: 'missing_selling_prices',
    permission: 'catalogReportAllowed',
    description:
      'Identify active products whose catalog selling price has never been entered. Current outlet only, no date or category filter. Excludes zero and open prices.',
  },
  marginReview: {
    intent: 'margin_review',
    permission: 'catalogCostReportAllowed',
    components: ['Answer', 'Clarification', 'Metrics', 'Table'],
    userActions: [
      'Ask a follow-up',
      'Load all products',
      'Sort products',
      'Download sorted CSV',
      'Search this report',
      'Filter pricing status',
      'Download full CSV',
      'Download filtered CSV',
    ],
    description:
      'Recommend selling prices for better profit across the current outlet catalog. Read-only gross margin simulation, no filters or updates. Omit period.',
  },
  quoteFunnel: {
    intent: 'quote_funnel',
    permission: 'quoteFunnelAllowed',
    description:
      'Quote conversion funnel from quotations created during the selected period to invoicing, posted sales and full payment at the current outlet. No customer or employee filters.',
  },

  stockValuation: {
    intent: 'stock_valuation',
    permission: 'catalogCostReportAllowed',
    components: ['Answer', 'Clarification', 'Metrics', 'Chart', 'Table'],
    userActions: [
      'Ask a follow-up',
      'Load all products',
      'Sort products',
      'Download sorted CSV',
      'Search this report',
      'Filter missing values',
      'Download full CSV',
      'Download filtered CSV',
    ],
    description:
      'Current capital tied up in stock on shelves, inventory worth at purchase cost and potential fixed-price retail value. All tracked goods at the active outlet. No history, specific products, category filter, tax or forecasting.',
  },
  belowPurchaseCost: {
    intent: 'below_purchase_cost',
    permission: 'catalogCostReportAllowed',
    description:
      'Compare current fixed selling prices against recorded unit purchase costs for active products at this outlet. No historic sales, realized losses or category filters.',
  },
  missingPurchaseCosts: {
    intent: 'missing_purchase_costs',
    permission: 'catalogCostReportAllowed',
    description:
      'Identify products with no catalog buying cost or supplier price on file. Current outlet only, no date or category filter. Zero is a recorded cost.',
  },
  fewestOutletBills: {
    intent: 'outlet_bill_ranking',
    description:
      'Rank assigned outlets by the fewest recorded bills or transactions across all receipt currencies for the period.',
  },
  weakestOutlet: {
    intent: 'outlet_sales_ranking',
    description:
      'Identify underperforming branches using the lowest recorded sales revenue during the period. Compare assigned outlets within each receipt currency. No profit, growth, or target comparison.',
  },
  zeroTaxSales: {
    topics: ['Tax'],
    intent: 'zero_tax_sales',
    ...rankingControls({ link: false }),
    description:
      'Products sold with zero recorded tax. Count positive-value receipt lines by product and currency. Not a determination of tax exemption or total tax payable.',
  },
  negativeProductMargin: {
    intent: 'negative_product_margin',
    ...rankingControls({ link: false }),
    description:
      'Products with negative gross margin, lowest percentage first. Uses total profit divided by positive pre-tax sales revenue per product and currency.',
  },
  productMargin: {
    intent: 'product_margin',
    ...rankingControls({ link: false }),
    description:
      'Highest gross margin percentage by product over the selected sales period. Uses total gross profit divided by revenue before tax for each product and currency.',
  },
  profitOpportunities: {
    intent: 'profit_opportunities',
    permission: 'opportunitiesAllowed',
    description:
      'Find ways to earn more at the same spending level. Rank historical below-cost sales and highlight profitable products without making changes.',
  },
  productLoss: {
    intent: 'product_loss',
    ...rankingControls({ link: false }),
    description:
      'Which products sold at an aggregate gross loss over the sales period, by currency. Uses posted receipts, excluding incomplete allocations.',
  },
  productRevenue: {
    intent: 'product_revenue',
    ...rankingControls({ link: false }),
    description:
      'Rank products by sales value or revenue before tax, highest first per currency. Uses recorded line discounts and remaining quantities after returns. Distinct from units sold, profit and largest bill.',
  },
  productProfit: {
    intent: 'product_profit',
    ...rankingControls({ link: false }),
    description:
      'Rank products by gross profit from recorded sale revenue before tax less recorded cost, within each currency. Excludes unallocated and incomplete product records.',
  },
  costOfGoodsSold: {
    topics: ['Finance'],
    additionalPermission: 'rankingSalesAllowed',
    calendarActivity: true,
    intent: 'cost_of_goods_sold',
    description:
      'Total recorded cost of the goods sold for a period, split by currency. Excludes unsold inventory and operating expenses.',
  },
  grossProfit: {
    additionalPermission: 'rankingSalesAllowed',
    calendarActivity: true,
    intent: 'gross_profit',
    description:
      'Gross earnings, what remains after goods costs but before operating expenses or overheads. Deduct cost of goods from sales excluding tax, split by currency.',
  },
  businessHealth: {
    intent: 'business_health',
    permission: 'businessHealthAllowed',
    description:
      'Whole business health check combining financial performance with inventory valuation, customer debt and supplier balances.',
  },
  businessReview: {
    intent: 'business_review',
    permission: 'businessReviewAllowed',
    description:
      'How the shop is doing overall. Compare financial performance with the preceding period, including net profit, sales, average ticket, bills, costs, returns and evidence-based improvement recommendations.',
  },
  profitDrivers: {
    intent: 'profit_drivers',
    description:
      'Investigate a change in take-home earnings, bottom line or profit. Compare revenue, goods costs and operating expenses with the preceding equivalent period. Show why increased turnover can coincide with lower earnings. No product or employee breakdown.',
  },
  netProfit: {
    additionalPermission: 'netEarningsAllowed',
    calendarActivity: true,
    intent: 'profit',
    description:
      'Bottom line earnings after goods costs and configured operating expenses. No comparison or product filter.',
  },
  financialSummary: {
    additionalPermission: 'netEarningsAllowed',
    intent: 'financial_summary',
    description:
      'Financial performance statement for the owner. Sales excluding tax, costs, gross and net profit and net margin by currency.',
  },
  netMargin: {
    additionalPermission: 'netEarningsAllowed',
    calendarActivity: true,
    intent: 'net_margin',
    description: 'Read outlet net profit as a percentage of revenue.',
  },
  expenseCategories: {
    intent: 'expense_categories',
    permission: 'expenseAllowed',
    description:
      'Break down operating spending by category and currency using Cash Book Money Out. Excludes inventory purchases.',
  },
  expenseComparison: {
    intent: 'expense_comparison',
    permission: 'expenseAllowed',
    description:
      'Compare cash book spending totals and categories against the preceding calendar period. Select the newer period.',
  },
  expenseOutliers: {
    intent: 'expense_outliers',
    permission: 'expenseAllowed',
    description:
      'Find outliers, abnormal amounts or spikes in what the shop spent. Flag high expenses by comparing each payment to twice its category median for the prior period.',
  },
  grossMargin: {
    additionalPermission: 'rankingSalesAllowed',
    calendarActivity: true,
    intent: 'gross_margin',
    description: 'Read outlet gross profit as a percentage of revenue before expenses.',
  },
  cancelledInvoices: {
    intent: 'cancelled_invoices',
    permission: 'invoiceReportAllowed',
    additionalPermission: 'invoiceModuleAllowed',
    calendarActivity: true,
    allDatesByDefault: true,
    description:
      'Read invoice documents already cancelled or voided before issuance, with numbers, cancellation dates and reasons. Use the cancellation date for the period. Use null for all dates. For requests to cancel a document or refund a completed sale, choose another capability.',
  },
  payableAgeing: {
    topics: ['Payables'],
    intent: 'payable_ageing',
    permission: 'payableAgeingAllowed',
    description:
      'Current supplier bills grouped by how long they have been due. Show the age of unpaid purchases by currency and days late. No payments or historical periods.',
  },
  openAccounts: {
    topics: ['Receivables', 'Payables'],
    intent: 'open_accounts',
    permission: 'openAccountsAllowed',
    description:
      'Show BOTH sides together, what customers owe the outlet and what the outlet owes vendors. Compare incoming and outgoing open balances by due date and currency. Current snapshot only.',
  },
  supplierBalances: {
    topics: ['Payables'],
    purchaseFilter: 'supplier',
    intent: 'supplier_balances',
    permission: 'supplierPricesAllowed',
    description:
      'List outstanding amounts owed to suppliers across all purchase invoices in this outlet, after payments and returns. Current balances only. Use supplier for one exact vendor. No overdue filter, period or payment recording.',
  },
  supplierTerms: {
    purchaseFilter: 'product',
    intent: 'supplier_terms',
    permission: 'supplierTermsAllowed',
    description:
      'Identify suppliers offering the best buying terms. Compare recorded prices and days of trade credit per product. Use product for one exact item or SKU. No vendor filter.',
  },
  alternativeSuppliers: {
    purchaseFilter: 'product',
    intent: 'alternative_suppliers',
    permission: 'supplierTermsAllowed',
    description:
      'Recommend other vendors per product based on past receipts compared to the most recent supplier. Use product for one exact item or SKU. No vendor filter.',
  },
  supplierPrices: {
    purchaseFilter: 'product',
    intent: 'supplier_prices',
    permission: 'supplierPricesAllowed',
    description:
      'Compare last two received unit prices per product and vendor. Use product for one exact item or SKU. No vendor filter.',
  },
  cheapestSupplier: {
    purchaseFilter: 'product',
    intent: 'cheapest_supplier',
    permission: 'supplierPricesAllowed',
    description:
      'Find suppliers with the lowest latest recorded purchase price per product including ties. Use product for one exact item or SKU. No vendor filter.',
  },
  purchaseIncreases: {
    purchaseFilter: 'product',
    intent: 'purchase_increases',
    permission: 'supplierPricesAllowed',
    description:
      'Identify unit cost increases between the last two purchases per supplier and product. Use product for one exact item or SKU. No vendor filter.',
  },
  supplierPerformance: {
    intent: 'supplier_performance',
    permission: 'orderCheckAllowed',
    description:
      'Evaluate supplier fulfilment reliability, on-time rates, overdue orders and average delays. All vendors. Omit period.',
  },
  lateSuppliers: {
    intent: 'late_suppliers',
    permission: 'orderCheckAllowed',
    description:
      'Find vendors who missed promised dates or repeatedly fell behind on deliveries. Omit period.',
  },
  orderMatch: {
    intent: 'order_match',
    permission: 'orderCheckAllowed',
    description:
      'Check whether supplier bills agree with what was ordered. Show both matched and unmatched purchase orders and receipts. Omit period.',
  },
  orderExceptions: {
    intent: 'order_exceptions',
    permission: 'orderCheckAllowed',
    description:
      'Find discrepancies in quantities, suppliers or costs between purchase orders and receipts. All suppliers, no date filters.',
  },
  outstandingOrders: {
    intent: 'outstanding_orders',
    permission: 'receivingReportAllowed',
    description:
      'Read the current outlet purchase orders still awaiting supplier delivery. Includes unreceived balances on partial deliveries. Use the period for expected delivery dates. Use null for the full current backlog. Excludes payment, order creation date and product filters.',
  },
  adjustmentOutliers: {
    intent: 'adjustment_outliers',
    permission: 'stockLogAllowed',
    description:
      'Review abnormal manual inventory corrections across this outlet. Compare counted, lost, damaged or found quantities with previous corrections for each SKU. Excludes purchases, transfers and sales.',
  },
  inboundDeliveries: {
    intent: 'stock_received',
    permission: 'receivingReportAllowed',
    description:
      'List tracked merchandise actually delivered by suppliers and units booked into outlet stock during the period. Direct questions can select one exact item name or SKU. Excludes transfers, open orders and sales.',
  },
  stockHealth: {
    sections: ['low_stock', 'slow_items', 'no_sale_items'],
    components: ['Answer', 'Clarification', 'Metrics', 'Chart', 'Table', 'Dashboard'],
    userActions: ['Open report section', 'Switch sections', 'Ask a follow-up'],
    intent: 'inventory_health',
    description: 'Review low stock, slow-moving and unsold inventory for the outlet.',
  },
  performance: {
    sections: ['daily_sales', 'category_performance', 'payment_mix'],
    components: ['Answer', 'Clarification', 'Metrics', 'Chart', 'Table', 'Dashboard'],
    userActions: ['Open report section', 'Switch sections', 'Ask a follow-up'],
    intent: 'business_performance',
    description:
      'Summarize overall outlet performance with sales trends, category contribution and payment mix.',
  },
  total: {
    calendarActivity: true,
    intent: 'recorded_total',
    description:
      'Show the overall sales amount including all payment methods together. Use payment breakdown only when separate totals are requested.',
  },
  afterHours: {
    intent: 'after_hours',
    permission: 'employeeReportAllowed',
    description:
      'Check posted sales recorded while the shop was closed, outside opening times or after trading hours. Ask for normal hours first.',
  },
  accessDenials: {
    intent: 'access_denials',
    permission: 'employeeReportAllowed',
    description:
      'Identify blocked or unauthorised action attempts, requests refused due to missing permissions or forbidden access. No assumption of misconduct.',
  },
  staffCommission: {
    intent: 'staff_commission',
    permission: 'employeeReportAllowed',
    description:
      'Estimate commissions for the team or one exact employee username at one percentage of posted sales after returns. Ask for the rate when missing. No payment.',
  },
  shiftPerformance: {
    intent: 'shift_performance',
    permission: 'employeeReportAllowed',
    description:
      'Compare revenue, bills and average ticket per shift for the team or one exact employee username using clocked timecards.',
  },
  staffAttendance: {
    calendarActivity: true,
    intent: 'staff_attendance',
    permission: 'employeeReportAllowed',
    description:
      'Staff timecards, attendance, clock-in and clock-out times and worked minutes by shift.',
  },
  staffSignals: {
    intent: 'staff_signals',
    permission: 'employeeReportAllowed',
    description:
      'Review unusual employee activity by day, including repeated overrides, voids, refunds, denied actions and permission changes.',
  },
  staffActivity: {
    intent: 'staff_activity',
    permission: 'employeeReportAllowed',
    description: 'List recorded employee activity and actions with timestamps and approvers.',
  },
  sensitiveActivity: {
    intent: 'sensitive_activity',
    permission: 'employeeReportAllowed',
    description:
      'Sensitive staff operations such as sales overrides, cash drawer actions or access changes, excluding session events.',
  },
  overrideActivity: {
    intent: 'override_activity',
    permission: 'employeeReportAllowed',
    description: 'Flag unusually frequent manual price overrides by employee and day.',
  },
  operationalAudit: {
    intent: 'operational_audit',
    permission: 'employeeReportAllowed',
    description: 'Complete chronological outlet operational audit trail, including session events.',
  },
  reversalReview: {
    additionalPermission: 'invoiceModuleAllowed',
    intent: 'reversal_review',
    permission: 'employeeReportAllowed',
    description:
      'Combined audit ONLY when BOTH refunds AND invoice cancellations are requested together. For a single type use refundPatterns or cancellationPatterns.',
  },
  refundPatterns: {
    intent: 'refund_patterns',
    permission: 'employeeReportAllowed',
    description:
      'Find unusual refund patterns, repeated returns against a receipt or clusters of money-back events in the outlet. No refund execution.',
  },
  cancellationPatterns: {
    additionalPermission: 'invoiceModuleAllowed',
    intent: 'cancellation_patterns',
    permission: 'employeeReportAllowed',
    description:
      'Check whether draft invoices are being discarded, cancelled or voided too frequently. Flag repeated invoice cancellations on the same day. Read only.',
  },
  teamDiscounts: {
    intent: 'employee_discounts',
    permission: 'employeeReportAllowed',
    description:
      'Compare staff discount patterns and identify which checkout operators reduce prices most frequently. Rank employees by number of discounted receipts, showing frequency and combined line and bill discount amounts, excluding coupons and rewards.',
  },
  cashierComparison: {
    intent: 'cashier_comparison',
    permission: 'employeeReportAllowed',
    description:
      'Compare checkout operators, cashiers or staff on ticket size (average bill), transaction counts, revenue or productivity. Use bills per clocked hour where completed shifts are available, otherwise bills per selling day. Group by employee and currency, never by hour of day.',
  },
  teamSales: {
    calendarActivity: true,
    intent: 'employee_performance',
    permission: 'employeeReportAllowed',
    description:
      'Show attributed revenue and bill counts for every assigned outlet employee in the period, including those with no recorded sales. Each receipt currency is reported separately.',
  },
  employeeLeader: {
    calendarActivity: true,
    intent: 'employee_ranking',
    permission: 'employeeReportAllowed',
    description:
      'Find the highest revenue salesperson in the current outlet for a period. Rank attributed sales by receipt currency, including ties. No tender or item filter.',
  },
  employee: {
    person: 'employeeName',
    additionalPermission: 'employeeReportAllowed',
    calendarActivity: true,
    intent: 'employee_sales',
    description:
      'Sales rung up by one named cashier or staff member. Supply employeeName. May be filtered by payment method.',
  },
  customerStatement: {
    person: 'customerName',
    intent: 'customer_revenue',
    profile: 'statement',
    permission: 'statementAllowed',
    description:
      'Account statement for one customer showing bills issued, returned amounts, net settled and outstanding. Copy customerName exactly. Omit period for all time.',
  },
  customerPurchases: {
    person: 'customerName',
    intent: 'customer_revenue',
    profile: 'history',
    permission: 'customerProductsAllowed',
    description:
      'Purchase history grouped by product for a named customer. Include customerName exactly. Use null period for lifetime.',
  },
  customerSuggestions: {
    person: 'customerName',
    intent: 'customer_revenue',
    profile: 'recommend',
    permission: 'customerProductsAllowed',
    description:
      'Suggest in-stock repeat purchases for one named shopper based on their previous receipts. Copy customerName exactly. Use null period for lifetime.',
  },
  customer: {
    person: 'customerName',
    calendarActivity: true,
    additionalPermission: 'customerRevenueAllowed',
    intent: 'customer_revenue',
    description: 'Total recorded sales for one named customer',
  },
  unspecifiedSalesAverages: {
    intent: 'sales_averages',
    description:
      'For an unspecified sales average, return both revenue per bill and revenue per calendar day.',
  },
  averageCustomerSpend: {
    combine: /^average (?:spend|sales|revenue) per customer$/,
    intent: 'customer_average',
    description:
      'Recorded sales per distinct identified buyer. Count repeat customers once and exclude guest sales. No named buyer or other filters.',
  },
  averageTransactionValue: {
    calendarActivity: true,
    intent: 'receipt_average',
    description:
      'Revenue divided by the number of transactions. Use for mean receipt, ticket, order or basket value, or spend per checkout.',
  },
  latest: {
    additionalPermission: 'invoiceReportAllowed',
    calendarActivity: true,
    intent: 'recent_sales',
    description:
      'Retrieve the single most recent recorded sale and its item lines. No customer, product or employee filters.',
  },
  averageRevenuePerCalendarDay: {
    calendarActivity: true,
    intent: 'daily_sales_average',
    description:
      'Revenue divided by the number of calendar days in the period, including days without sales.',
  },
  items: {
    calendarActivity: true,
    intent: 'top_items',
    ...rankingControls({ chart: true }),
    description:
      'Rank products by total units sold in the period. Highest sales quantity, not units per day or stock velocity.',
  },
  peak: {
    calendarActivity: true,
    intent: 'peak_sales_day',
    description: 'Show the highest sales day',
  },
  bill: {
    additionalPermission: 'invoiceReportAllowed',
    calendarActivity: true,
    intent: 'largest_bill',
    description: 'Show the largest bill',
  },
  slow: {
    combine: /^slow[ -]moving (?:items|products|stock)$/,
    intent: 'slow_items',
    ...rankingControls({ metrics: true }),
    description:
      'Rank stocked products by fewest units sold, including positive sales. For strictly zero units use unsold.',
  },
  unsold: {
    combine: /^unsold (?:items|products|stock)$/,
    intent: 'no_sale_items',
    ...rankingControls({ metrics: true }),
    description:
      'Only stocked products with zero sales in the period, including items that did not move even one unit. Exclude all positive sales.',
  },
  categories: {
    combine: /^(?:(?:sales|revenue) by categor(?:y|ies)|category (?:sales|revenue|breakdown))$/,
    intent: 'category_performance',
    ...rankingControls({ metrics: true, chart: true }),
    description:
      'Rank product categories by contribution to turnover, revenue share and quantities sold. Uses receipt categories and line sales per currency before bill adjustments. Excludes expenses and profit.',
  },
  segments: {
    combine: /^customer (?:frequency|segments|segmentation)$/,
    intent: 'customer_segments',
    description: 'Break down customers by one or repeat purchase within the selected period.',
  },
  promotionMargin: {
    intent: 'promotion_margin',
    permission: 'businessReviewAllowed',
    description:
      'Did redeemed bills cover costs or finish in the black? Assess gross profit on receipts using the last completed dated coupon, or a specific promo code stated in the request. Never infer incremental or net profit.',
  },
  promotionWindows: {
    intent: 'promotion_windows',
    permission: 'businessReviewAllowed',
    description:
      'Compare turnover on either side of a promotion. Compare outlet sales before, during and after a finished coupon in matching time windows.',
  },
  promotionLosses: {
    intent: 'promotion_losses',
    permission: 'businessReviewAllowed',
    description:
      'Identify offers running in the red. Find poorly performing coupons by gross losses or break-even on redeemed sales in a period. Flag unverified costs.',
  },
  promotions: {
    intent: 'promotion_performance',
    description:
      'Review coupon redemptions, uses and recorded discounts. No profit or causal lift measurement.',
  },
  busiestHours: {
    combine: /^(?:busiest|peak) (?:business |checkout )?hours$/,
    intent: 'busy_hours',
    description: 'Rank recurring local business hours by number of checkouts, across currencies.',
  },
  weekdaySales: {
    seriesAxis: 'weekday',
    components: ['Answer', 'Clarification', 'Metrics', 'Chart', 'Table'],
    userActions: ['Ask a follow-up', 'Download full CSV'],
    combine: /^(?:weekday (?:sales|revenue)|(?:sales|revenue) by weekday)$/,
    intent: 'weekday_sales',
    description:
      'Sum sales by recurring weekday, identify peak days or compare weekday and weekend totals and daily averages.',
  },
  hourly: {
    seriesAxis: 'hour',
    components: ['Answer', 'Clarification', 'Metrics', 'Chart', 'Table'],
    userActions: ['Ask a follow-up', 'Download full CSV', 'Inspect chart point', 'View source row'],
    combine: /^(?:hourly (?:sales|revenue)|(?:sales|revenue) by hour)$/,
    intent: 'hourly_sales',
    description: 'Show sales by hour for the requested period.',
  },
  salesForecast: {
    intent: 'sales_forecast',
    additionalPermission: 'salesHistoryAllowed',
    description:
      'Estimate next calendar month turnover for this outlet from prior monthly receipts with historical error. Use null period. No filters or other horizons.',
  },
  weeklyTrend: {
    trendWindow: true,
    intent: 'weekly_sales',
    description:
      'Show outlet sales by Monday-start week. Defaults to eight complete weeks. No employee, product, customer or payment filters.',
  },
  monthlyTrend: {
    trendWindow: true,
    intent: 'monthly_sales',
    description:
      'Show sales turnover month by month, one point per calendar month, with changes and peaks. Defaults to six finished months. Use null period for a rolling month count. No product, employee, tender or customer filters.',
  },
  dailyDiscounts: {
    calendarActivity: true,
    additionalPermission: 'rankingSalesAllowed',
    intent: 'daily_discounts',
    description:
      'Daily line and bill discount amounts net of returns, by original sale date. No coupons, loyalty, rate, product, customer or employee filters. Read only.',
  },
  dailyRefunds: {
    calendarActivity: true,
    additionalPermission: 'rankingSalesAllowed',
    intent: 'daily_refunds',
    description:
      'Daily sales return amounts and counts by local refund date, including partial refunds. Read-only. No supplier returns, actions, or payment method filters.',
  },
  dailyTrend: {
    seriesAxis: 'day',
    components: ['Answer', 'Clarification', 'Metrics', 'Chart', 'Table'],
    userActions: ['Ask a follow-up', 'Download full CSV', 'Inspect chart point', 'View source row'],
    combine: /^(?:daily (?:sales|revenue|turnover)|(?:sales|revenue|turnover) by day)$/,
    intent: 'daily_sales',
    description:
      'Show sales by day, including daily trends and sales calendars, for the requested period.',
  },
  settlementReview: {
    intent: 'settlement_review',
    permission: 'settlementAllowed',
    description:
      'Compare a bank or processor settlement statement against paid Card and UPI receipts. Requires an uploaded CSV. No changes.',
  },
  salesByTender: {
    combine:
      /^(?:(?:payment|tender) (?:mix|methods?|breakdown|split|distribution)|(?:sales|revenue) by (?:payment (?:method|type)|tender))$/,
    intent: 'payment_mix',
    ...rankingControls({ chart: true }),
    description:
      'Group sales revenue by payment method for a period. Show how customers paid their bills, tender amounts and percentage shares per currency. Excludes individual customer filters, collections, cash flow and till reconciliation.',
  },
  cashFlow: {
    intent: 'cash_flow',
    permission: 'cashFlowAllowed',
    description:
      'Operating money coming in and going out across customer collections, supplier payments and cash book entries by payment date. All tenders, not forecasts or till balances.',
  },
  tillPaidOuts: {
    intent: 'till_paid_outs',
    permission: 'registerAllowed',
    description:
      'Total dated cash withdrawals from tills by register, excluding reversals, refunds and change.',
  },
  tillBalance: {
    intent: 'cash_balance',
    permission: 'registerAllowed',
    description:
      'Current expected cash in open tills including opening float, signed payments, cash in and cash out. Historical dates show closed tills.',
  },
  tillOutliers: {
    intent: 'register_outliers',
    permission: 'registerAllowed',
    description:
      'Find atypical cash overages or shortages relative to each register’s previous closing differences.',
  },
  openTillStatus: {
    intent: 'open_registers',
    permission: 'registerAllowed',
    description:
      'Count and list all tills currently open at this outlet, including newly opened tills. No cash amounts or closing actions.',
  },
  openTillReview: {
    intent: 'stale_registers',
    permission: 'registerAllowed',
    description:
      'Review overdue tills and inconsistent timestamps. The opening threshold defaults to 24 hours. Never closes a till.',
  },
  tillVariance: {
    intent: 'register_variance',
    permission: 'registerAllowed',
    description:
      'Check closed cash drawers for shortages or overages against saved closing counts.',
  },
  reconcileTenders: {
    intent: 'tender_reconciliation',
    permission: 'registerAllowed',
    description:
      'Reconcile cash, card and UPI register payments against operator counts at close. Does not check bank settlement.',
  },
  tax: {
    topics: ['Tax'],
    additionalPermission: 'taxReportAllowed',
    calendarActivity: true,
    intent: 'tax_payable',
    description:
      'Generate the outlet GST summary or tax payable report with sales tax, eligible purchase credits (input credits) and net payable to remit by tax head. No filing or payment.',
  },
};

for (const [name, entry] of Object.entries(require('./ai-assist-outlet-reports').metadata)) {
  if (
    name in reportCapabilities ||
    Object.values(reportCapabilities).some((r) => r.intent === entry.intent)
  )
    throw Error('Duplicate outlet report ' + name);
  reportCapabilities[name] = entry;
}

const receivableIntents = Object.values(reportCapabilities)
  .filter((r) => ['receivableReportAllowed', 'openAccountsAllowed'].includes(r.permission))
  .map((r) => r.intent);
const employeeReportIntents = Object.values(reportCapabilities)
  .filter((report) => report.permission === 'employeeReportAllowed')
  .map((report) => report.intent);
// These views contain points, contact matches or visit counts. Revenue and
// spending views use customerRankingAllowed and still require financial access.
const nonfinancialCustomerIntents = Object.freeze(
  Object.values(reportCapabilities)
    .filter((report) => ['loyaltyReportAllowed', 'visitReportAllowed'].includes(report.permission))
    .map((report) => report.intent)
);
const customerReportIntents = Object.values(reportCapabilities)
  .filter((report) => ['visitReportAllowed', 'customerRankingAllowed'].includes(report.permission))
  .map((report) => report.intent);
const customerTrendIntents = Object.values(reportCapabilities)
  .filter((report) => report.comparison)
  .map((report) => report.intent);
const planningIntents = Object.values(reportCapabilities)
  .filter((report) => report.permission === 'reorderReportAllowed')
  .map((report) => report.intent);

// Compile discovery rules once. Only the current request can grant them.
// Execution still goes through the report handler and its own scope checks.
const ranking = require('./ai-assist-product-ranking');
const reportGates = Object.freeze(
  Object.fromEntries(
    Object.entries(reportCapabilities).map(([key, capability]) => {
      const gates = [capability.permission || 'reportAllowed'];
      gates.push(...ranking.discoveryGates(capability));
      if (capability.additionalPermission) gates.push(capability.additionalPermission);
      if (require('./ai-assist-staff-activity').supports(capability.intent))
        gates.push('staffActivityAllowed');
      Object.freeze(capability);
      return [key, Object.freeze(gates)];
    })
  )
);
Object.freeze(reportCapabilities);

const periods = Object.freeze([
  'today',
  'yesterday',
  'this week',
  'last week',
  'this month',
  'last month',
  'this year',
  'last year',
]);
const futureDeliveryPeriods = Object.freeze(['tomorrow', 'next week', 'next month', 'next year']);
const deliveryPeriods = Object.freeze([...periods, ...futureDeliveryPeriods]);

// Share the parameter vocabulary between discovery and planner validation.
// Business handlers still check the original question and outlet permissions.
const currentReports = new Set([
  'compareBranchStock',
  'suggestTransfers',
  'salesForecast',
  'supplierBalances',
  'marginReview',
  'loyaltyPoints',
  'negativeStock',
  'zeroStock',
  'lowStock',
  'depletedStock',
  'missingSellingPrices',
  'belowPurchaseCost',
  'missingPurchaseCosts',
  'missingProductImages',
  'incompleteCatalog',
  'duplicateProducts',
  'catalogNameReview',
]);
const currentPermissions = new Set([
  'visitReportAllowed',
  'receivableReportAllowed',
  'openAccountsAllowed',
  'payableAgeingAllowed',
]);
function reportParameters(key) {
  if (!Object.hasOwn(reportCapabilities, key)) throw new Error('Unknown report');
  const entry = reportCapabilities[key];
  const properties = { report: { type: 'string', enum: [key] } };
  const required = ['report'];
  if (entry.purchaseFilter) {
    const item = entry.purchaseFilter === 'product';
    properties[entry.purchaseFilter] = {
      type: 'string',
      minLength: 1,
      maxLength: item ? 150 : 120,
      pattern: '\\S',
      description: item
        ? 'Copy the complete product name or SKU from the purchase question.'
        : 'Copy the complete supplier name from the balance question.',
    };
  }
  if (entry.person) {
    properties[entry.person] = {
      type: 'string',
      minLength: 1,
      maxLength: 100,
      pattern: '\\S',
      description: 'Copy the complete name or username from the operator request.',
    };
    required.push(entry.person);
  }
  if (
    !entry.currentOnly &&
    !currentReports.has(key) &&
    !currentPermissions.has(entry.permission) &&
    !planningIntents.includes(entry.intent) &&
    !entry.trendWindow &&
    entry.permission !== 'registerAllowed'
  ) {
    const values =
      key === 'outstandingOrders'
        ? deliveryPeriods
        : ['stockAgeing', 'stockValuation'].includes(key)
          ? ['today']
          : periods;
    properties.period = {
      type: 'string',
      enum: entry.purchaseFilter === 'product' ? [...values, 'last six months'] : [...values],
    };
  }
  return { type: 'object', additionalProperties: false, properties, required };
}

// Preserve combining marks, joined names, email addresses and user IDs.
// A sentence-ending dot and the possessive suffix are outside the name.
function reportIdentity(question, value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 || value !== value.trim())
    return;
  // Treat an identifier as a literal even when it contains regex punctuation.
  const escaped = value.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
  const word = /[\p{L}\p{M}\p{N}_@\u200c\u200d]/u;
  const join = /[.+’'\p{Pd}]/u;
  const attached = (chars) =>
    word.test(chars[0] || '') || (join.test(chars[0] || '') && word.test(chars[1] || ''));
  let first;
  for (const match of question.matchAll(new RegExp(escaped, 'giu'))) {
    const before = question.slice(0, match.index);
    const after = question.slice(match.index + match[0].length);
    const left = Array.from(before).reverse(),
      right = Array.from(after);
    if (attached(left) || (attached(right) && !/^['’]s(?![\p{L}\p{M}\p{N}_@])/iu.test(after)))
      continue;
    const identity = { name: match[0], filters: before + ' ' + after };
    // A username may also be a filter, e.g. card takings for cashier Card.
    if (/\b(?:cashier|employee|operator|customer)\s+$/i.test(before)) return identity;
    first ||= identity;
  }
  return first;
}

function permittedReport(context, key) {
  return reportGates[key].every((gate) => Object.hasOwn(context, gate) && context[gate] === true);
}

// Keep short disambiguation cues next to the report registry. Only
// advertise measures that survived both role and request filtering.
const measures = Object.freeze({
  total: 'one sales sum across all methods',
  salesByTender: 'separate amounts by payment method',
  averageTransactionValue: 'mean per purchase even when buyers are mentioned',
  averageCustomerSpend: 'mean per distinct buyer',
  latest: 'last completed checkout details only, no edits or refunds',
  lowStock: 'quantity running low now',
  unsold: 'zero units sold in the period',
  items: 'highest unit sales',
  slow: 'fewest units sold including positive sales',
  customerMatches: 'duplicate customer registrations',
});
function reportGuidance(reports) {
  return Object.entries(measures)
    .filter(([key]) => Object.hasOwn(reports, key))
    .map(([key, measure]) => key + '=' + measure)
    .join('. ');
}

function availableReports(context) {
  if (!context) return {};
  return Object.fromEntries(
    Object.entries(reportCapabilities)
      .filter(([key]) => permittedReport(context, key))
      .map(([key, value]) => [key, value.description])
  );
}

// These reads accept the same outlet and session-filtered date range. None writes
// records or accepts customer, product or employee identifiers from the model.
const commerceReports = Object.freeze(
  Object.keys(reportCapabilities).filter((key) => reportCapabilities[key].combine)
);
const offeredCommerce = (reports) => commerceReports.filter((key) => Object.hasOwn(reports, key));

// Match saved responses to the same registration used for discovery.
// Several customer reports share an intent but require different grants.
// The controller still applies outlet, operator, session and record checks.
const historyReports = new Map();
for (const [key, entry] of Object.entries(reportCapabilities)) {
  if (!historyReports.has(entry.intent)) historyReports.set(entry.intent, new Map());
  const profiles = historyReports.get(entry.intent);
  const profile = entry.profile ?? null;
  if (profiles.has(profile)) throw Error('Ambiguous saved report ' + key);
  profiles.set(profile, key);
}
function reportHistoryAllowed(context, payload) {
  if (!context || !payload) return false;
  if (payload.intent === 'commerce_review') {
    const components = payload.components;
    return (
      Array.isArray(components) &&
      components.length >= 2 &&
      components.length <= 3 &&
      new Set(components).size === components.length &&
      components.every((intent) => {
        const key = historyReports.get(intent)?.get(null);
        return commerceReports.includes(key) && permittedReport(context, key);
      })
    );
  }
  const profiles = historyReports.get(payload.intent);
  // Help and action messages are governed by their own policies.
  if (!profiles) return true;
  const key = profiles.get(payload.customer_profile ?? null);
  if (!key || !permittedReport(context, key)) return false;
  return (reportCapabilities[key].sections || []).every((intent) => {
    const child = historyReports.get(intent)?.get(null);
    return child && permittedReport(context, child);
  });
}

// An explicit list can be resolved locally only when every clause is a registered
// aggregate and all clauses share one period. Preserve qualifiers for the planner.
function explicitCommerce(question) {
  const text = String(question)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(
      /^(?:please )?(?:(?:can|could|would) you )?(?:(?:show|give|compare|list|display)(?: me)? )?(?:the |my |our )?/,
      ''
    );
  const period =
    /(?:^| )(?:for )?(today|yesterday|(?:this|last|previous) (?:week|month|year))(?= |,|$)/g;
  const times = Array.from(text.matchAll(period));
  const clauses = text
    .replace(period, ' ')
    .trim()
    .replace(/^, */, '')
    .split(/\s*(?:, *(?:and )?|\+|&|\b(?:and|plus|along with|as well as)\b)\s*/);
  if (clauses.length < 2) return null;
  const keys = clauses.map((clause) => {
    const matches = commerceReports.filter((key) =>
      reportCapabilities[key].combine.test(clause.replace(/^(?:also |show |the )+/, '').trim())
    );
    return matches.length === 1 ? matches[0] : null;
  });
  if (keys.includes(null)) return null;
  const components = commercePlan(keys);
  const periods = [...new Set(times.map((time) => time[1].replace('previous ', 'last ')))];
  if (components && periods.length > 1)
    return {
      components,
      clarification: 'Which period should I use for all these reports?',
      suggestions: periods,
    };
  return components
    ? { components }
    : { clarification: 'Choose two or three different reports for the same period.' };
}

function commercePlan(keys) {
  if (!Array.isArray(keys) || keys.length < 2 || keys.length > 3) return null;
  if (new Set(keys).size !== keys.length || keys.some((key) => !commerceReports.includes(key)))
    return null;
  return keys.map((key) => reportCapabilities[key].intent);
}

const stockExpiry = {
  name: 'stock_expiry',
  description:
    'Only for explicit expiration, use-by or best-before dates of stock on hand. Never infer expiry from dwindling quantities or sales inactivity. Preserve the exact requested time interval, in any language. For a specific day choose yesterday, today or tomorrow. Use all_past_dates only if the operator gives no date or duration and wants every expired product. For a duration given in days, including numbers spelled out in words, choose next_days or last_days and provide the integer days. Calendar weeks begin on Monday. Choose next_week only when the request explicitly specifies the next calendar week. If no horizon is given for upcoming stock, use next_days and 30. No product or category filter.',
  periods: [
    'today',
    'tomorrow',
    'yesterday',
    'this_week',
    'last_week',
    'next_week',
    'this_month',
    'last_month',
    'next_month',
    'last_days',
    'next_days',
    'all_past_dates',
  ],
};

const expiryPricing = {
  name: 'expiry_pricing',
  description:
    'Recommend price reductions to clear products nearing their use-by dates. Read only, with a 25% gross margin floor. Use this_week for this week. Choose next_days and 30 if no horizon is given. No product filters, past dates, price changes or custom percentages.',
  periods: ['today', 'tomorrow', 'this_week', 'next_week', 'this_month', 'next_month', 'next_days'],
};

function expiryQuery(input) {
  if (
    !input ||
    !stockExpiry.periods.includes(input.period) ||
    Object.keys(input).some((key) => !['period', 'days'].includes(key))
  )
    return null;
  const { period, days } = input;
  if (period === 'next_days' || period === 'last_days') {
    if (!Number.isInteger(days) || days < 1 || days > 365) return null;
    return period === 'next_days'
      ? { status: 'upcoming', period: 'window', days }
      : { status: 'expired', period: 'past_days', days };
  }
  if (days !== undefined) return null;
  if (period === 'all_past_dates') return { status: 'expired', period: 'all' };
  if (['today', 'tomorrow', 'yesterday'].includes(period))
    return { status: period === 'yesterday' ? 'expired' : 'all', period };
  return {
    status: period.startsWith('last_') ? 'expired' : 'upcoming',
    period: period === 'this_week' ? 'week' : period,
  };
}

// Keep a dimension explicit even when "customer" or "employee" could be a name.
function salesGrouping(question) {
  const q = question
    .toLowerCase()
    .replace(/\b(customer|employee|cashier|staff|category|branch|outlet)[ -]?wise\b/g, 'by $1')
    .replace(/[?.!]+$/, '')
    .trim();
  // Strip speech fillers and punctuation while retaining names, payment
  // methods, dates and other qualifiers that disallow an outlet-wide result.
  const comparison = q
    .replace(/[?,\u2014\u2013]/g, ' ')
    .replace(/\b(?:uh+|um+|erm+|actually)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\bor like by (employee|cashier)$/, 'by $1')
    .replace(/ +$/, '')
    .replace(/\b(?:today|yesterday)['’]s\b/g, (value) => value.slice(0, -2));
  if (
    /\b(?:compare|comparison|across|among|beech)\b/.test(comparison) &&
    /\b(?:employees|cashiers|salespeople|staff|team members)\b/.test(comparison) &&
    /\b(?:sales|revenue|turnover|takings)\b/.test(comparison) &&
    (
      comparison.match(
        /\b(?:today|yesterday|(?:last|this|previous) (?:month|week|year)|aaj|ippothu)\b/g
      ) || []
    ).length <= 1 &&
    !comparison
      .replace(
        /\b(?:can you|please|show|me|compare|comparison|of|all|the|my|our|for|each|across|among|between|by|per|employees?|staff|cashiers?|team members|salespeople|sales|revenue|turnover|takings|today|yesterday|(?:last|this|previous) (?:month|week|year)|aaj|ke|mein|ko|beech|karo|ippothu|panniga)\b/g,
        ''
      )
      .trim()
  )
    return 'employee_performance';
  if (
    !/\b(?:sales|revenue|turnover|takings)\b/.test(q) ||
    /\b(?:cash|credit|upi|card|return|refund|discount|commission|profit|tax|margin|top|bottom|only|compare|except|exclude|delete|edit|make|create|add|send|schedule|print|cancel)\b/.test(
      q
    )
  )
    return;
  const group =
    /\b(?:by|per|for each|for every|grouped by|split by)\s+(?:each |product )?(customers?|clients?|buyers?|shoppers?|employees?|cashiers?|staff(?: members?)?|categories|category|branch(?:es)?|outlets?|locations?)\b/g;
  const matches = Array.from(q.matchAll(group));
  if (matches.length !== 1) return;
  const key = matches[0][1];
  const rest = q
    .replace(group, ' ')
    .replace(
      /\b(?:last|this|previous|current|today|yesterday|month|week|year|day|so far|for|to date|show|me|give|sales|revenue|turnover|takings|list|report|all|total|please|break down|breakdown|split|group|my|our|the|a|can you|of)\b/g,
      ' '
    )
    .trim();
  if (rest) return;
  if (/^(customer|client|buyer|shopper)/.test(key)) return 'customer_breakdown';
  if (/^(employee|cashier|staff)/.test(key)) return 'employee_performance';
  if (/^categor/.test(key)) return 'category_performance';
  return 'outlet_comparison';
}

module.exports = {
  nonfinancialCustomerIntents,
  reportGuidance,
  reportHistoryAllowed,
  periods,
  deliveryPeriods,
  futureDeliveryPeriods,
  reportParameters,
  reportIdentity,
  expiryPricing,
  salesGrouping,
  employeeReportIntents,
  customerReportIntents,
  receivableIntents,
  customerTrendIntents,
  planningIntents,
  reportCapabilities,
  reportGates,
  availableReports,
  commerceReports,
  offeredCommerce,
  explicitCommerce,
  commercePlan,
  stockExpiry,
  expiryQuery,
};
