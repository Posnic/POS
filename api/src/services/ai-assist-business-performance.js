'use strict';

const trends = require('./ask-posnic-trends.service');
const insights = require('./ask-posnic-commerce-insights.service');
const financials = require('./ask-posnic-scheduled-financials');
const { policy, toMinor } = require('../utils/currency');

function inconsistent() {
  throw Object.assign(new Error('The sales figures do not reconcile. Refresh the report and check the receipts if this continues.'), {statusCode:409});
}

// These aggregates can overlap a checkout. Never display a profit or tender
// split that disagrees with the daily receipts for that currency.
function reconcile(days, categories, payments, profits, outlet) {
  const byCode = new Map();
  for (const day of days) {
    const code = day.currency || outlet.currencyCode || outlet.currencySymbol;
    const group = byCode.get(code) || {bills:0, minor:0};
    const profit = profits.get(code);
    if (!profit || profit.invalid || (day.digits != null && day.digits !== profit.currency.currencyDigits))
      inconsistent();
    group.bills += day.transactions;
    group.minor += toMinor(String(day.amount), profit.currency);
    byCode.set(code,group);
  }
  if (byCode.size !== payments.totals.length || byCode.size !== profits.size ||
      byCode.size !== categories.groups.length) inconsistent();
  for (const [code, group] of byCode) {
    const payment = payments.totals.find(p=>p._id===code);
    const category = categories.groups.find(c=>c.code===(code || 'Outlet currency'));
    const profit = profits.get(code);
    const minor = n=>toMinor(String(n),profit.currency);
    if (!payment || !category || !Number.isSafeInteger(group.minor) ||
        group.bills !== payment.bills || group.bills !== profit.bills ||
        group.minor !== minor(payment.amount) ||
        group.minor !== minor(profit.revenue) + minor(profit.tax) ||
        (!category.excluded && (category.payable == null || group.minor !== minor(category.payable))))
      inconsistent();
  }
  return [...byCode.keys()];
}

async function read(req,model,range,period,question) {
  const {branchId,licenseId} = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({_id:branchId,license:licenseId});
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'),{statusCode:403});
  const outlet = policy(branch);
  const dates = {starting_date:range.start_date,ending_date:range.end_date};
  const [days,categories,payments,profits] = await Promise.all([
    trends.read(model,range,'day',false,outlet),
    insights.read(model,range,'category_performance'),
    financials.paymentGroups(model,dates,outlet),
    financials.profitGroups(model,dates,outlet,false)
  ]);
  const codes = reconcile(days,categories,payments,profits,outlet);
  const daily = trends.answer(days,'day',period,model.timeZone,range,question);
  const views = daily.presentations || [daily.presentation];
  codes.forEach((code,index)=>{
    const profit = profits.get(code);
    const view = views[index];
    if (code && view.columns[1] === 'Sales (outlet currency)') {
      view.columns[1] = view.stats[0][0] = 'Sales (' + code + ')';
    }
    if (!profit.cost_reliable) {
      view.warning = 'Gross profit unavailable. Check the purchase cost on ' + profit.cost_missing_sales +
        (profit.cost_missing_sales===1?' receipt.':' receipts.');
      return;
    }
    const digits = profit.currency.currencyDigits;
    const value = profit.gross_profit.toFixed(digits);
    // Use the same receipt snapshot as the displayed KPI. Never fill missing
    // costs from today's catalogue or combine different currency groups.
    view.profitBasis = {
      version: 1,
      sales: view.stats[0][1],
      tax: profit.tax.toFixed(digits),
      revenue: profit.revenue.toFixed(digits),
      cogs: profit.cogs.toFixed(digits),
    };
    view.stats.push(['Gross profit',value]);
    daily.metrics.push({label:'Gross profit' + (code?' · '+code:''),value});
  });
  return [daily, insights.answer(categories,'category_performance',period,question),
    financials.paymentViews(payments,outlet,period)];
}

module.exports = {read};
