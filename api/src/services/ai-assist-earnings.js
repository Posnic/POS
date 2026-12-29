'use strict';

const { profitGroups, emptyProfit } = require('./ask-posnic-scheduled-financials');
const { policy } = require('../utils/currency');
const assistant = require('./ask-posnic.service');
const intents = [
  'cost_of_goods_sold',
  'profit',
  'gross_profit',
  'financial_summary',
  'gross_margin',
  'net_margin',
];

function permitted(user, intent, includesExpenses = true) {
  if (
    !require('../controllers/dashboard.controller').canSeeFinancials(user) ||
    !require('./ai-assist-operator').allowed(user, 'sales', 'read')
  )
    return false;
  return (
    !includesExpenses ||
    ['cost_of_goods_sold', 'gross_profit', 'gross_margin'].includes(intent) ||
    require('./ai-assist-operator').allowed(user, 'expense', 'read')
  );
}

function combine(reports) {
  if (reports.length === 1) return reports[0];
  return {
    answer: reports.map((r) => r.answer).join('\n'),
    metrics: reports.flatMap((r) => r.metrics),
    presentations: reports.flatMap((r) => r.presentations || [r.presentation]).filter(Boolean),
    source: 'Profit by currency',
    link: '#/dashboard',
  };
}

function statement(groups, gross) {
  const showLoss = !gross && [...groups.values()].some((row) => row.damage_loss);
  const rows = [];
  for (const [code, row] of [...groups].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
    if (!code || row.invalid || row.cost_missing_sales) return [];
    if (!row.bills && !row.expenses && (gross || !row.damage_loss)) continue;
    const fmt = (n) => n.toFixed(row.currency.currencyDigits);
    const line = [
      code,
      row.bills,
      fmt(row.returns),
      fmt(row.tax),
      fmt(row.revenue),
      fmt(row.cogs),
      fmt(row.gross_profit),
    ];
    if (showLoss) line.push(fmt(row.damage_loss));
    if (!gross)
      line.push(
        row.pl_includes_cashbook ? fmt(row.expenses) : 'Excluded by outlet',
        fmt(row.net_profit)
      );
    rows.push(line);
  }
  return rows;
}

function fingerprint(branch, range, gross, rows) {
  return require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        String(branch),
        new Date(range.starting_date),
        new Date(range.ending_date),
        gross,
        rows,
      ])
    )
    .digest('hex');
}

async function checkExport(req, res) {
  const { report_branch, from, to, gross, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  const dashboard = require('../controllers/dashboard.controller');
  const denied = () =>
    res
      .status(403)
      .json({ type: 'error', message: 'Financial access at the original outlet is required.' });
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !permitted(req.user, 'profit', false) ||
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', req.user)
  )
    return denied();
  const valid = (s) =>
    typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  if (
    !valid(from) ||
    !valid(to) ||
    Date.parse(from) > Date.parse(to) ||
    Date.parse(to) - Date.parse(from) > 366 * 86400000 ||
    typeof gross !== 'boolean' ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a new earnings statement.' });
  const range = { starting_date: new Date(from), ending_date: new Date(to) };
  if (req.user.access?.sales?.session_filter === true) {
    const session = await require('./ai-assist-recorded-sales').receiptSessionDates(
      req,
      await require('../models/base.model').getDb()
    );
    if (!session || !(range.starting_date >= session.$gte && range.ending_date <= session.$lte))
      return denied();
  }
  const model = await dashboard.ensureContext(req);
  const { branch } = await require('../utils/branch-access').context(req);
  const include = !gross && branch.pl_include_cashbook !== false;
  if (!permitted(req.user, 'profit', include)) return denied();
  const groups = await profitGroups(model, range, policy(branch), include);
  const rows = statement(groups, gross);
  if (!rows.length || fingerprint(report_branch, range, gross, rows) !== check)
    return res.status(409).json({
      type: 'error',
      message: 'Earnings changed. Run the report again before downloading.',
    });
  return res.json({ type: 'success', data: { rows, check } });
}

async function read(
  req,
  model,
  intent,
  period,
  current,
  previous,
  explain = false,
  daily = null,
  includeSales = null
) {
  if (!permitted(req.user, intent, false))
    return assistant.answerOverview('profit', { financials: false }, period);
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const outlet = policy(branch);
  const costOnly = intent === 'cost_of_goods_sold';
  const gross = costOnly || intent === 'gross_profit' || intent === 'gross_margin';
  const include = !gross && branch.pl_include_cashbook !== false;
  if (!permitted(req.user, intent, include))
    return {
      answer:
        'Cash Book permission is required for net profit. You can still check gross profit before expenses.',
      metrics: [],
    };
  const query = (range) => profitGroups(model, range, outlet, include);
  const [now, then] = await Promise.all([query(current), previous ? query(previous) : new Map()]);
  const codes = new Set([...now.keys(), ...then.keys()]);
  if (!codes.size) codes.add(outlet.currencyCode || outlet.currencySymbol);
  const result = combine(
    [...codes].sort().map((code) => {
      const currency = now.get(code)?.currency || then.get(code)?.currency || outlet;
      const digits = currency.currencyDigits;
      const row = now.get(code) || emptyProfit(currency, include);
      const prior = then.get(code) || emptyProfit(currency, include);
      const unavailable = (answer) => ({
        answer: (code ? code + ' · ' : '') + answer,
        source: 'Profit by currency',
        metrics: [],
      });
      if (!gross && (row.damage_unverified || prior.damage_unverified))
        return unavailable(
          daily?.damage ||
            'Net profit unavailable. Verify the original cost and posting status of damaged returns.'
        );
      if (row.invalid || prior.invalid || prior.currency.currencyDigits !== digits)
        return unavailable(
          daily?.invalid ||
            'Check recorded amounts, taxes and currency precision before using earnings.'
        );
      const missing = row.cost_missing_sales + prior.cost_missing_sales;
      if (missing)
        return unavailable(
          daily
            ? daily.missingCost(missing)
            : (costOnly ? 'Cost of goods sold' : 'Profit') +
                ' unavailable because purchase cost is missing or invalid on ' +
                missing +
                (missing === 1 ? ' sale.' : ' sales.')
        );
      const prefix = code ? code + ' · ' : '';
      const fmt = (v) => v.toFixed(digits);
      if (costOnly) {
        const label = 'Cost of goods sold';
        if (previous) {
          const before = fmt(prior.cogs);
          const after = fmt(row.cogs);
          const change = fmt(row.cogs - prior.cogs);
          const suffix = codes.size > 1 ? ' · ' + code : '';
          return {
            answer:
              prefix +
              label +
              (before === after
                ? ' stayed at ' + after
                : ' changed from ' + before + ' to ' + after) +
              '.',
            metrics: [
              { label: 'Current cost of goods sold' + suffix, value: after },
              { label: 'Previous cost of goods sold' + suffix, value: before },
              { label: 'Change' + suffix, value: change },
            ],
            presentation: {
              version: 1,
              title: label + ' · ' + code,
              columns: ['Period', label],
              chartColumn: 1,
              currencyDigits: digits,
              rows: [
                ['Previous period', Number(before)],
                ['Current period', Number(after)],
              ],
              stats: [['Change', change]],
            },
            source: 'Cost of goods sold period comparison',
          };
        }
        const when = ['week', 'month', 'year'].includes(period)
          ? 'this ' + period
          : period.replace(/_/g, ' ');
        return {
          answer: prefix + label + ' for ' + when + ' is ' + fmt(row.cogs) + '.',
          metrics: [{ label: label + (codes.size > 1 ? ' · ' + code : ''), value: fmt(row.cogs) }],
          source: 'Recorded sales costs',
          link: '#/dashboard',
        };
      }
      const overview = (p) => ({
        financials: true,
        profit: gross ? { ...p, net_profit: p.gross_profit } : p,
      });
      let report;
      if (previous && explain && ['profit', 'gross_profit'].includes(intent)) {
        report = require('./ai-assist-profit-drivers').explain(prior, row, gross);
        const metric = gross ? 'gross_profit' : 'net_profit';
        report.presentations[0].waterfall = {
          start: prior[metric],
          end: row[metric],
          unit: code || 'Outlet currency',
          period: period.replace(/_/g, ' ') + ' compared with the previous period',
        };
        report.answer = prefix + report.answer;
      } else if (previous) {
        report = assistant.answerComparison(
          overview(row),
          overview(prior),
          intent === 'gross_profit' ? 'profit' : intent,
          false,
          digits
        );
        if (gross && intent === 'gross_profit') {
          report.answer = report.answer
            .replace(/^net profit/i, 'Gross profit')
            .replace(/net profit/gi, 'gross profit')
            .replace(/ This outlet excludes cash book expenses from gross profit\./, '');
          for (const view of report.presentations || []) {
            view.title = view.title.replace(/net profit/i, 'Gross profit');
            view.columns = view.columns.map((c) => c.replace(/net profit/i, 'Gross profit'));
            view.rows = view.rows.filter((r) => r[0] !== 'Operating expenses');
          }
          report.source = 'Gross profit period comparison';
        }
        report.answer = prefix + report.answer;
      } else if (intent === 'financial_summary' || intent === 'gross_profit') {
        const label = gross ? 'Gross profit' : 'Net profit';
        const value = fmt(gross ? row.gross_profit : row.net_profit);
        const rows = [
          ['Sales before tax', fmt(row.revenue)],
          ['Cost of goods sold', fmt(row.cogs)],
        ];
        if (!gross) {
          rows.push(['Gross profit', fmt(row.gross_profit)]);
          if (row.damage_loss) rows.push(['Damaged returns', fmt(row.damage_loss)]);
          if (include) rows.push(['Cash book expenses', fmt(row.expenses)]);
          rows.push(['Net profit', value]);
          if (row.revenue > 0)
            rows.push(['Net margin', assistant.marginValue(row, 'net_margin') + '%']);
        }
        const periodLabel = ['week', 'month', 'year'].includes(period)
          ? 'this ' + period
          : period.replace(/_/g, ' ');
        const stats = [
          [label, value],
          ['Sales tax excluded', fmt(row.tax)],
          ['Bills', String(row.bills)],
          ['Returns deducted', fmt(row.returns)],
        ];
        if (gross)
          stats.push([
            'Gross margin',
            row.revenue > 0 ? assistant.marginValue(row, 'gross_margin') + '%' : 'Unavailable',
          ]);
        report = {
          answer: prefix + label + ' for ' + periodLabel + ' is ' + value + '.',
          metrics: [{ label, value }],
          source: 'Profit by currency',
          link: '#/dashboard',
          presentation: {
            version: 1,
            layout: 'visitHistory',
            paginate: true,
            title: (gross ? 'Gross profit' : 'Financial performance') + ' · ' + periodLabel,
            columns: ['Measure', 'Value'],
            rows,
            stats,
            note:
              'Based on posted receipts after returns and recorded costs.' +
              (gross
                ? ' Before operating expenses.'
                : include
                  ? ' Cash Book debits included.'
                  : ' Cash Book expenses excluded by the outlet setting.'),
          },
        };
        if (daily && gross) daily.profit(report, code, value);
      } else {
        report = assistant.answerOverview(intent, overview(row), period, currency);
        if (intent !== 'profit') report.answer = prefix + report.answer;
        if (intent === 'profit' && report.presentation) {
          const card = report.presentation;
          const periodName =
            { month: 'this month', year: 'this year', week: 'this week' }[period] ||
            period.replace(/_/g, ' ');
          card.title = 'Profit for ' + periodName;
          report.answer = report.answer.replace(
            'for ' + period + ' is',
            'for ' + periodName + ' is'
          );
          card.stats.push(
            ['Gross profit', fmt(row.gross_profit)],
            ['Bills', String(row.bills)],
            [
              'Net margin',
              row.revenue > 0 ? assistant.marginValue(row, 'net_margin') + '%' : 'Unavailable',
            ]
          );
          card.note =
            'Sales revenue excludes tax and reflects returns. ' +
            (include ? 'Net profit deducts Cash Book debits from gross profit.' : card.note);
        }
        if (report.presentation && row.tax)
          report.presentation.note =
            'Recorded sales tax excluded · ' +
            fmt(row.tax) +
            '. ' +
            (report.presentation.note || '');
      }
      if (!gross && row.damage_loss && report.presentation && !previous) {
        report.presentation.note =
          (report.presentation.note || '') +
          ' Damaged returns reduce net profit by ' +
          fmt(row.damage_loss) +
          ' at original cost. They create no additional cash payment.';
      }
      if (daily && intent === 'profit' && !previous && report.presentation)
        daily.netProfit(
          report,
          code,
          fmt(row.net_profit),
          include,
          row.tax && fmt(row.tax),
          row.damage_loss && fmt(row.damage_loss)
        );
      if (
        includeSales &&
        !previous &&
        ['gross_profit', 'profit'].includes(intent) &&
        report.presentation
      ) {
        // Both figures come from one currency group and the same receipt snapshot.
        const money = require('../utils/currency');
        const paid = money.fromMinor(
          money.toMinor(String(row.revenue), currency) + money.toMinor(String(row.tax), currency),
          currency
        );
        const [salesLabel, profitLabel, when] =
          includeSales === 'es'
            ? ['Ventas', 'Ganancia bruta', period === 'today' ? 'Hoy' : 'Ayer']
            : includeSales === 'pt'
              ? ['Vendas', 'Lucro bruto', period === 'today' ? 'Hoje' : 'Ontem']
              : [
                  'Recorded sales',
                  gross ? 'Gross profit' : 'Net profit',
                  ['week', 'month', 'year'].includes(period)
                    ? 'this ' + period
                    : period.replace(/_/g, ' '),
                ];
        const amount = fmt(paid);
        const unit = code ? code + ' ' : '';
        report.answer =
          when[0].toUpperCase() +
          when.slice(1) +
          ' · ' +
          salesLabel +
          ' ' +
          unit +
          amount +
          '\n' +
          profitLabel +
          ' ' +
          unit +
          fmt(gross ? row.gross_profit : row.net_profit);
        report.metrics.unshift({ label: salesLabel, value: amount });
        report.presentation.rows.unshift([salesLabel, amount]);
      }
      for (const view of report.presentations || [report.presentation])
        if (view) {
          view.currencyDigits = digits;
          if (code) {
            view.title += ' · ' + code;
            view.columns = view.columns.map((v) => v.replace('outlet currency', code));
          }
        }
      if (codes.size > 1) for (const m of report.metrics) m.label += ' · ' + code;
      return report;
    })
  );
  if (
    !previous &&
    ['profit', 'gross_profit', 'financial_summary'].includes(intent) &&
    require('./ai-assist-operator').allowed(req.user, 'sales', 'read') &&
    new Date(current.ending_date) - new Date(current.starting_date) <= 366 * 86400000
  ) {
    const rows = statement(now, gross);
    if (rows.length)
      result.earnings_export = {
        gross,
        ...(rows[0].length === 10 && { damage: true }),
        check: fingerprint(branchId, current, gross, rows),
      };
  }
  if (
    includeSales &&
    !previous &&
    ['gross_profit', 'profit'].includes(intent) &&
    result.metrics?.length
  )
    result.paired_sales = true;
  result.includes_cash_book = include;
  return result;
}
function refineBasis(intent, previous, branch) {
  const scope = previous?.scope;
  const list = previous?.intent === 'recent_sales';
  const sales = list || ['sales', 'recorded_total'].includes(previous?.intent);
  if (!sales && !['profit', 'gross_profit'].includes(previous?.intent)) return null;
  const period = previous.period;
  const paired = previous.paired_sales && intent !== 'recorded_total' ? { includeSales: 'en' } : {};
  // Only full, paired earnings reports carry a reusable server-side label.
  // Keep the original cutoff even if the follow-up happens after midnight.
  if (
    !sales &&
    period === 'custom' &&
    previous.paired_sales &&
    previous.earnings_window_label &&
    scope?.branch_id === branch &&
    branch &&
    scope.timezone &&
    Date.parse(scope.from) <= Date.parse(scope.to) &&
    !previous.sales_hours &&
    !scope.tender &&
    !scope.measure
  ) {
    return {
      intent,
      receiptBranch: branch,
      ...paired,
      expenseRefinement: true,
      earningsScope: { ...scope, label: previous.earnings_window_label },
    };
  }
  if (
    !scope?.branch_id ||
    scope.branch_id !== branch ||
    !scope.from ||
    !scope.to ||
    ![
      'today',
      'yesterday',
      'week',
      'month',
      'year',
      'last_week',
      'last_month',
      'last_year',
    ].includes(period) ||
    previous.sales_hours ||
    scope.tender ||
    scope.measure ||
    (sales &&
      (!previous.sales_export ||
        previous.sales_export.tender ||
        (list
          ? !previous.recent_sales?.periodList ||
            previous.recent_sales.single ||
            previous.customer_id ||
            previous.recent_sales.outstanding ||
            scope.invoice_selector ||
            previous.receipt_context ||
            !previous.recent_sales.day
          : scope.period_label !== period)))
  ) {
    const metric =
      intent === 'profit'
        ? 'net profit'
        : intent === 'recorded_total'
          ? 'recorded sales'
          : 'gross profit';
    return {
      clarification:
        'I can’t apply those filters to ' + metric + '. Choose a full outlet report instead.',
      suggestions: ['today', 'yesterday'].map((day) => 'Show ' + metric + ' ' + day),
    };
  }
  return {
    intent,
    period,
    receiptBranch: branch,
    expenseRefinement: true,
    ...paired,
  };
}
// Match a whole glossary question. Dates, possessives and filters belong to
// the reporting pipeline, even when the same measures are mentioned.
const definitions = new Map([
  ['gross profit', 'Gross profit is sales before tax minus the cost of goods sold.'],
  [
    'net profit',
    'Net profit is gross profit minus losses on damaged returns and any cash book expenses included in your report.',
  ],
  [
    'gross margin',
    'Gross margin is gross profit divided by sales excluding tax, expressed as a percentage.',
  ],
  [
    'net margin',
    'Net margin is net profit divided by sales excluding tax, expressed as a percentage.',
  ],
  ['cost of goods sold', 'Cost of goods sold (COGS) is the purchase cost of the items sold.'],
]);
function terminology(question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )/, '')
    .replace(/\b(profit|margin)s\b/g, '$1')
    .replace(/\bcogs\b/g, 'cost of goods sold')
    .replace(/\b(gross|net) profit margin\b/g, '$1 margin');
  const phrase = text.match(
    /^(?:what(?: is|['’]s| are) |explain |define |meaning of |how (?:do (?:you|i)|does posnic) calculate |how is |what does )(.+)$/
  );
  const subject = (phrase ? phrase[1] : text)
    .replace(/^(?:the )?difference between /, '')
    .replace(/ (?:mean|calculated|meaning|in posnic)$/, '')
    .replace(/^(gross|net) (and|vs\.?|versus|&) (net|gross) (profit|margin)$/, '$1 $4 $2 $3 $4');
  const terms = subject.split(/ (?:and|vs\.?|versus|&) /);
  if (terms.length > 2 || !terms.every((term) => definitions.has(term))) return null;
  const comparison = /^(?:the )?difference between /.test(text) || / (?:vs\.?|versus) /.test(text);
  if (!phrase && !comparison && !text.endsWith(' meaning')) return null;
  return [...new Set(terms)].map((term) => definitions.get(term)).join('\n');
}
module.exports = { terminology, refineBasis, intents, read, checkExport, permitted };
