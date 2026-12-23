'use strict';

const trends = require('./ask-posnic-trends.service');
const insights = require('./ask-posnic-commerce-insights.service');
const financials = require('./ask-posnic-scheduled-financials');
const { policy, toMinor } = require('../utils/currency');

function inconsistent() {
  throw Object.assign(
    new Error(
      'The sales figures do not reconcile. Refresh the report and check the receipts if this continues.'
    ),
    { statusCode: 409 }
  );
}

// These aggregates can overlap a checkout. Never display a profit or tender
// split that disagrees with the daily receipts for that currency.
function reconcile(days, categories, payments, profits, outlet) {
  const byCode = new Map();
  for (const day of days) {
    const code = day.currency || outlet.currencyCode || outlet.currencySymbol;
    const group = byCode.get(code) || { bills: 0, minor: 0 };
    const profit = profits.get(code);
    if (
      !profit ||
      profit.invalid ||
      (day.digits != null && day.digits !== profit.currency.currencyDigits)
    )
      inconsistent();
    group.bills += day.transactions;
    group.minor += toMinor(String(day.amount), profit.currency);
    byCode.set(code, group);
  }
  if (
    byCode.size !== payments.totals.length ||
    byCode.size !== profits.size ||
    byCode.size !== categories.groups.length
  )
    inconsistent();
  for (const [code, group] of byCode) {
    const payment = payments.totals.find((p) => p._id === code);
    const category = categories.groups.find((c) => c.code === (code || 'Outlet currency'));
    const profit = profits.get(code);
    const minor = (n) => toMinor(String(n), profit.currency);
    if (
      !payment ||
      !category ||
      !Number.isSafeInteger(group.minor) ||
      group.bills !== payment.bills ||
      group.bills !== profit.bills ||
      group.minor !== minor(payment.amount) ||
      group.minor !== minor(profit.revenue) + minor(profit.tax) ||
      (!category.excluded && (category.payable == null || group.minor !== minor(category.payable)))
    )
      inconsistent();
  }
  return [...byCode.keys()];
}

async function read(req, model, range, period, question) {
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const outlet = policy(branch);
  const dates = { starting_date: range.start_date, ending_date: range.end_date };
  const [days, categories, payments, profits] = await Promise.all([
    trends.read(model, range, 'day', false, outlet),
    insights.read(model, range, 'category_performance'),
    financials.paymentGroups(model, dates, outlet),
    financials.profitGroups(model, dates, outlet, false),
  ]);
  const codes = reconcile(days, categories, payments, profits, outlet);
  const daily = trends.answer(days, 'day', period, model.timeZone, range, question);
  const views = daily.presentations || [daily.presentation];
  codes.forEach((code, index) => {
    const profit = profits.get(code);
    const view = views[index];
    if (code && view.columns[1] === 'Sales (outlet currency)') {
      view.columns[1] = view.stats[0][0] = 'Sales (' + code + ')';
    }
    if (!profit.cost_reliable) {
      view.warning =
        'Gross profit unavailable. Check the purchase cost on ' +
        profit.cost_missing_sales +
        (profit.cost_missing_sales === 1 ? ' receipt.' : ' receipts.');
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
    view.stats.push(['Gross profit', value]);
    daily.metrics.push({ label: 'Gross profit' + (code ? ' · ' + code : ''), value });
  });
  daily.highlights = highlights(views, codes, period);
  return [
    daily,
    insights.answer(categories, 'category_performance', period, question),
    financials.paymentViews(payments, outlet, period),
  ];
}

// Describe only reconciled daily receipt totals. Keep turnover (including
// tax) separate from the tax-exclusive revenue used for gross margin.
function highlights(groups, codes, period) {
  const { salesRatio } = require('./ai-assist-sales-ratio');
  const title = 'Business performance · ' + String(period).replace(/_/g, ' ');
  if (!codes.length) return title + '\nNo sales were recorded for this period.';
  const lines = [title];
  for (const [index, view] of groups.entries()) {
    const { rows, stats, currencyDigits: digits, profitBasis: b, warning } = view;
    const code = codes[index] || 'Outlet currency';
    const money = (value) => code + ' ' + value;
    const [sales, count, average] = stats.map((pair) => pair[1]);
    let summary = money(sales) + ' across ' + count + (count === 1 ? ' bill' : ' bills');
    if (b && Number(b.revenue) > 0) {
      const minor = (value) => BigInt(value.replace('.', ''));
      const revenue = minor(b.revenue),
        gross = minor(stats[3][1]);
      const points = ((gross < 0n ? -gross : gross) * 10000n + revenue / 2n) / revenue;
      const margin =
        (gross < 0n && points ? '-' : '') +
        String(points / 100n) +
        '.' +
        String(points % 100n).padStart(2, '0');
      summary += ' · ' + margin + '% gross margin';
    }
    lines.push(summary);
    if (warning) lines.push(warning);
    if (rows.length < 2) continue;
    const peaks = (column) => {
      const high = rows.reduce((best, row) => Math.max(best, row[column]), -Infinity);
      return rows.filter((row) => row[column] === high);
    };
    const top = peaks(1),
      busy = peaks(2);
    const amount = money(top[0][1].toFixed(digits));
    lines.push(
      top.length === 1
        ? 'Highest sales on ' + top[0][0] + ' at ' + amount + '.'
        : top.length + ' days tied for highest sales at ' + amount + ' each.'
    );
    if (busy.length === 1) {
      const [day, total, bills] = busy[0];
      const avg = salesRatio(total, bills, digits).toFixed(digits);
      lines.push(
        'Busiest day ' +
          day +
          ' had ' +
          bills +
          ' bills averaging ' +
          money(avg) +
          ' against ' +
          money(average) +
          ' for the period.' +
          (Number(avg) < Number(average) ? ' Review the product mix on that day.' : '')
      );
    }
  }
  return lines.join('\n');
}

module.exports = { read };
