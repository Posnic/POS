'use strict';
// Development diagnostics. Do not load or rescore the reserved partition.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto');
const select = require('./oracle.cjs');
const verifyInference = require('./verify-inference.cjs');
const dir = process.env.ASSIST_TRIAL_DIR,
  run = process.env.ASSIST_TRIAL_RUN;
assert.match(run, /^run-\d+$/);
const data = (f) => fs.readFileSync(path.join(dir, f + '.json')),
  load = (f) => JSON.parse(data(f));
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const manifest = load(run + '/manifest'),
  app = 'app-' + run + '/';
assert.equal(manifest.development, true);
assert.equal(hash(data('evaluation')), load('seal').evaluation);
assert.equal(hash(data('seal')), manifest.seal);
assert.equal(hash(fs.readFileSync(require.resolve('./oracle.cjs'))), manifest.oracle);
const baseline = process.env.ASSIST_BASELINE_RUN;
if (baseline) {
  assert.match(baseline, /^run-\d+$/);
  assert.notEqual(baseline, run);
  assert.equal(load(baseline + '/manifest').seal, manifest.seal);
}
const questions = load('evaluation');
assert.equal(questions.length, 200);
const db = load(app + 'before');
assert.deepEqual(load(app + 'after'), db);
// Expected report scopes from the business objectives. No aliasing of
// neighboring reports, and no defaulting a missing requested period to today.
const intents =
  'recent_sales receipt_average top_items peak_sales_day largest_bill category_performance payment_mix hourly_sales monthly_sales daily_sales tax_payable profit gross_profit expense_categories cash_flow supplier_balances late_suppliers stock_received stock_valuation zero_stock negative_stock inventory_health missing_product_images missing_selling_prices missing_purchase_costs below_purchase_cost duplicate_products incomplete_catalog customer_balances overdue_customers customer_matches returning_customers employee_ranking employee_performance staff_attendance'.split(
    ' '
  );
const dates = {
  2: 'today',
  3: 'week',
  4: 'month',
  5: 'week',
  6: 'month',
  7: 'today',
  8: 'today',
  9: 'year',
  10: 'week',
  11: 'month',
  12: 'month',
  13: 'week',
  14: 'month',
  15: 'month',
  18: 'today',
  32: 'month',
  33: 'today',
  34: 'today',
  35: 'today',
};
const rows = questions.map((q) => {
  const attempt = load(run + '/' + q.id + '-1'),
    http = load(app + q.id),
    prior = baseline && load(baseline + '/' + q.id + '-1');
  assert.equal(http.id, q.id);
  assert.equal(attempt.id, q.id);
  if (prior) {
    assert.equal(prior.id, q.id);
    verifyInference(prior, true);
  }
  const outcome = select(q, attempt, manifest),
    previous = prior
      ? select(q, prior, load(baseline + '/manifest'))
      : { match: null, actual: null };
  assert.equal(attempt.restricted, http.restricted);
  verifyInference(attempt, true);
  verifyInference(http);
  const expectedIntent = intents[q.family - 1],
    period = dates[q.family];
  const appPeriod =
    period === 'year'
      ? new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format(
          new Date(http.started)
        )
      : period;
  const tool = attempt.plan?.tool;
  const planMatch = expectedIntent
    ? Boolean(
        outcome.match &&
        tool?.intent === expectedIntent &&
        (!period || tool.period === (period === 'today' ? period : 'this ' + period))
      )
    : null;
  const responseMatch = expectedIntent
    ? Boolean(
        http.status === 200 &&
        http.reply.intent === expectedIntent &&
        (!period || http.reply.period === appPeriod)
      )
    : null;
  return {
    id: q.id,
    family: q.family,
    question: q.question,
    style: q.style,
    objective: q.objective,
    expectedIntent,
    period,
    appPeriod,
    previous: previous.match,
    previousTool: previous.actual,
    ...outcome,
    planMatch,
    responseMatch,
    attempt,
    http,
  };
});
const summary = { run, manifest, before: db, after: load(app + 'after'), rows };
fs.writeFileSync(path.join(dir, run + '-review.json'), JSON.stringify(summary, null, 2), {
  flag: 'wx',
});
console.log({
  exact: rows.filter((x) => x.match).length,
  plan: rows.filter((x) => x.planMatch).length,
  app: rows.filter((x) => x.responseMatch).length,
  miss: rows.filter((x) => x.responseMatch === false).map((x) => x.id),
});
