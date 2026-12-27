'use strict';

const assistant = require('./ask-posnic.service');
const { policy } = require('../utils/currency');
const { reportPaymentEntries, postedSales } = require('../helpers/reportable-sales');
const {
  recordedCode,
  salesCurrencyGroup,
  receiptAmountExpression,
  receiptValueStages,
  invalidReceiptValue,
  receiptError,
} = require('./ai-assist-recorded-sales');

function groupCurrency(code, digits, outlet) {
  return policy({
    currency: code,
    currencyDigits:
      digits ??
      (code === (outlet.currencyCode || outlet.currencySymbol) ? outlet.currencyDigits : undefined),
  });
}

function paymentMetrics(overview, currencyDigits = 2) {
  const groups = new Map();
  for (const payment of overview.paymentMix || []) {
    const label = String(payment.mode || 'Other').trim() || 'Other';
    const amount = Number(payment.amount);
    if (!Number.isFinite(amount)) continue;
    const key = label.toLowerCase();
    const group = groups.get(key) || { label, amount: 0 };
    group.amount += amount;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ label, amount }) => ({
    label,
    value: amount.toFixed(currencyDigits),
  }));
}

async function paymentGroups(model, range, outletCurrency, paidOnly = false) {
  const sales = await model.getCollection('sales');
  const outletCode = outletCurrency.currencyCode || outletCurrency.currencySymbol;
  const [groups] = await sales
    .aggregate([
      {
        $match: model.getContextMatch({
          ...postedSales(),
          ...(paidOnly && { payment_status: /^paid$/i }),
          date: { $gte: range.starting_date, $lte: range.ending_date },
        }),
      },
      // Validate before expanding tenders. A missing return balance must
      // neither fall back to the invoice amount nor disappear from the sum.
      ...receiptValueStages(),
      {
        $project: {
          code: salesCurrencyGroup(recordedCode(outletCode)),
          digits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
          amount: '$receiptAmount',
          invalid: invalidReceiptValue(),
          entries: { $cond: [invalidReceiptValue(), [], reportPaymentEntries()] },
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: '$code',
                amount: { $sum: '$amount' },
                bills: { $sum: 1 },
                invalid: { $max: '$invalid' },
                digits: { $max: '$digits' },
              },
            },
            { $sort: { _id: 1 } },
          ],
          tenders: [
            { $unwind: '$entries' },
            {
              $group: {
                _id: { code: '$code', mode: '$entries.k' },
                amount: { $sum: { $toDecimal: '$entries.v' } },
              },
            },
            { $sort: { '_id.code': 1, '_id.mode': 1 } },
          ],
        },
      },
    ])
    .toArray();

  for (const row of groups.totals) {
    if (row.invalid) throw receiptError();
    delete row.invalid;
  }
  for (const row of [...groups.tenders, ...groups.totals]) row.amount = Number(row.amount);
  return groups;
}

async function paymentReport(req, model, range, period, question, preference, priorSelection) {
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const outlet = policy(branch);
  const selection =
    require('./ai-assist-daily-measure').paymentSelection(question) || priorSelection;
  const groups = await paymentGroups(model, range, outlet, selection?.modes.length === 1);
  return paymentViews(groups, outlet, period, question, preference, priorSelection);
}

// Sum reconciled tender portions, not receipt totals. A split bill can
// contribute to both methods and have a third, unrelated payment.
function tenderPair(question) {
  if (
    !/\b(?:total|overall|combined|together|sum|both)\b/i.test(question) ||
    /\b(?:bina|chhod|chod|nahi|nahin|mat|except|without|exclude|excluding|not|minus|versus|vs|compare|debit|credit|percentage|average|refund|wallet|cheque|transfer|voucher|gift)\b|%/i.test(
      question
    )
  )
    return;
  const modes = question.toLowerCase().match(/\b(?:cash|cards?|upi)\b/g);
  if (
    modes?.length !== 2 ||
    !/\b(?:cash|cards?|upi)\s*(?:and|aur|n|&|\+)\s*(?:cash|cards?|upi)\b/i.test(question)
  )
    return;
  const names = { cash: 'Cash', card: 'Card', cards: 'Card', upi: 'UPI' };
  const pair = modes.map((mode) => names[mode]);
  if (pair[0] !== pair[1]) return pair;
}
const paymentLabels = {
  es: {
    today: 'Hoy',
    yesterday: 'Ayer',
    title: 'Ventas por forma de pago',
    method: 'Forma de pago',
    sales: 'Ventas',
    share: 'Porcentaje',
    all: 'Todas las formas',
    empty: 'No se registraron ventas.',
    review: 'Comprueba los recibos con formas de pago sin identificar.',
  },
  hi: {
    today: 'आज',
    yesterday: 'कल',
    title: 'भुगतान के तरीके के अनुसार बिक्री',
    method: 'भुगतान का तरीका',
    sales: 'बिक्री',
    share: 'हिस्सा',
    all: 'सभी तरीके',
    empty: 'कोई बिक्री दर्ज नहीं हुई।',
    review: 'जिन बिलों का भुगतान तरीका स्पष्ट नहीं है, उन्हें जाँचें।',
  },
  ta: {
    today: 'இன்று',
    yesterday: 'நேற்று',
    title: 'கட்டண முறைப்படி விற்பனை',
    method: 'கட்டண முறை',
    sales: 'விற்பனை',
    share: 'பங்கு',
    all: 'அனைத்து முறைகளும்',
    empty: 'விற்பனை பதிவாகவில்லை.',
    review: 'சில பில்களின் கட்டணப் பிரிவு தெளிவாக இல்லை. பில்களைச் சரிபார்க்கவும்.',
    modes: { Cash: 'ரொக்கம்', Card: 'கார்டு', UPI: 'யூபிஐ' },
  },
  pt: {
    today: 'Hoje',
    yesterday: 'Ontem',
    title: 'Vendas por forma de pagamento',
    method: 'Forma de pagamento',
    sales: 'Vendas',
    share: 'Participação',
    all: 'Todas as formas',
    empty: 'Nenhuma venda registrada.',
    review: 'Confira as formas de pagamento não identificadas nos comprovantes.',
    basis: 'O valor vendido pode diferir do valor recebido.',
  },
};

function paymentViews(groups, outlet, period, question = '', preference, priorSelection) {
  const selection =
    require('./ai-assist-daily-measure').paymentSelection(question) || priorSelection;
  const locale = preference && preference !== 'auto' ? preference : selection?.locale;
  const t =
    selection &&
    ['today', 'yesterday'].includes(period) &&
    Object.hasOwn(paymentLabels, locale) &&
    paymentLabels[locale];
  const selected = selection?.modes.length ? selection.modes : tenderPair(question);
  const metrics = [],
    notes = [];
  const views = groups.totals.map((group) => {
    const code = group._id || 'Outlet currency';
    const digits = groupCurrency(group._id, group.digits, outlet).currencyDigits;
    const paymentMix = groups.tenders
      .filter((t) => t._id.code === group._id)
      .map((t) => ({ mode: t._id.mode, amount: t.amount }));
    const amounts = paymentMetrics({ paymentMix }, digits);
    const rows = amounts.map(({ label, value }) => [
      label,
      value,
      group.amount > 0 ? Number(((Number(value) * 100) / group.amount).toFixed(2)) : '—',
    ]);
    const scale = 10 ** digits;
    const minor = Math.round(group.amount * scale);
    if (
      !Number.isSafeInteger(minor) ||
      rows.reduce((n, row) => n + Math.round(Number(row[1]) * scale), 0) !== minor
    )
      throw Object.assign(
        new Error('Payment amounts do not reconcile. Check the payment report.'),
        { statusCode: 409 }
      );
    const unclear = rows.some(
      ([mode]) =>
        /unallocated|unreconciled/i.test(mode) ||
        (selection && /^(?:other|unknown|multi(?:ple)?|split)$/i.test(mode))
    );
    let singleMethod;
    if (selected && !unclear) {
      const parts = rows.filter(([mode]) =>
        selected.includes(
          /^(?:(?:debit|credit)[ -]?)?card$/i.test(mode)
            ? 'Card'
            : mode.toUpperCase() === 'UPI'
              ? 'UPI'
              : /^cash$/i.test(mode)
                ? 'Cash'
                : ''
        )
      );
      const sum = parts.reduce((n, row) => n + Math.round(Number(row[1]) * scale), 0);
      if (!Number.isSafeInteger(sum))
        throw Object.assign(new Error('Payment subtotal exceeds supported precision.'), {
          statusCode: 409,
        });
      const subtotal = code + ' ' + (sum / scale).toFixed(digits);
      if (selected.length === 1) singleMethod = subtotal;
      else
        notes.push(
          t
            ? selected.map((mode) => t.modes?.[mode] || mode).join(' + ') +
                ' · ' +
                subtotal +
                '\n' +
                t.all +
                ' ·'
            : selected.join(' + ') + ' combined · ' + subtotal + '. All methods ·'
        );
    }
    const total = code + ' ' + group.amount.toFixed(digits);
    if (selected?.length === 1) {
      const method = selected[0];
      notes.push(
        singleMethod
          ? method +
              ' sales for ' +
              period.replace(/_/g, ' ') +
              ' · ' +
              singleMethod +
              '.\nFully paid bills, including split payments.'
          : method +
              ' sales for ' +
              period.replace(/_/g, ' ') +
              ' could not be confirmed for ' +
              code +
              '.'
      );
    } else
      notes.push(
        t
          ? (!selected ? t.sales + ' · ' : unclear ? t.all + ' · ' : '') + total
          : total + ' across ' + group.bills + (group.bills === 1 ? ' bill.' : ' bills.')
      );
    if (unclear)
      notes.push(
        t?.review ||
          'Some balances could not be assigned to a payment method. Review the affected receipts.'
      );
    if (selected?.length === 1) return null;
    metrics.push(...amounts.map((m) => ({ ...m, label: m.label + ' · ' + code })));
    return {
      version: 1,
      currency: code,
      title: (t?.title || 'Payment breakdown') + (groups.totals.length > 1 ? ' · ' + code : ''),
      columns: [
        t?.method || 'Payment method',
        (t?.sales || 'Sales') + ' (' + code + ')',
        (t?.share || 'Share') + ' (%)',
      ],
      rows,
      paginate: true,
      currencyColumn: 1,
      currencyDigits: digits,
      percentageColumn: 2,
      ...(minor > 0 && rows.every((r) => Number(r[1]) >= 0)
        ? { chartColumn: 2, composition: true }
        : {}),
    };
  });
  return {
    source: 'Payment report',
    ...(selection
      ? { payment_selection: { locale: selection.locale, modes: selection.modes } }
      : {}),
    link: '#/paymentReport',
    metrics,
    answer:
      selected?.length === 1
        ? views.length
          ? notes.join('\n')
          : 'No fully paid bills for ' + period.replace(/_/g, ' ') + '.'
        : t
          ? t[period] +
            ' · ' +
            (views.length
              ? notes.join(' ') + (selection.locale === 'pt' && t.basis ? '\n' + t.basis : '')
              : t.empty)
          : views.length
            ? 'Sales by payment method for ' + period.replace(/_/g, ' ') + '. ' + notes.join(' ')
            : 'No sales were recorded for ' + period.replace(/_/g, ' ') + '.',
    ...(selected?.length === 1
      ? {}
      : views.length === 1
        ? { presentation: views[0] }
        : { presentations: views }),
  };
}

async function salesSummary(model, range, period, outletCurrency) {
  const outletCode = outletCurrency.currencyCode || outletCurrency.currencySymbol;
  const groups = await paymentGroups(model, range, outletCurrency);
  if (!groups.totals.length) groups.totals.push({ _id: outletCode, bills: 0, amount: 0 });
  const reports = groups.totals.map((group) => {
    const currency = groupCurrency(group._id, group.digits, outletCurrency);
    const summary = assistant.answerOverview(
      'sales',
      {
        totals: { sales_amount: group.amount, sales_count: group.bills },
      },
      period,
      currency
    );
    const paymentMix = groups.tenders
      .filter((row) => row._id.code === group._id)
      .map((row) => ({ mode: row._id.mode, amount: row.amount }));
    if (paymentMix.some((row) => row.mode === 'Unallocated after return'))
      summary.answer +=
        ' The refund method is unknown for some returns. Their remaining sales are shown separately.';
    if (paymentMix.some((row) => row.mode === 'Unreconciled payment'))
      summary.answer +=
        ' Some payment amounts do not match the receipt totals. Review the unallocated amounts.';
    summary.metrics.push(...paymentMetrics({ paymentMix }, currency.currencyDigits));
    if (groups.totals.length > 1) {
      for (const metric of summary.metrics)
        metric.label += ' · ' + (group._id || 'Outlet currency');
    }
    return summary;
  });
  const metrics = reports.flatMap((report) => report.metrics);
  const best = await model.getDashboardBestSellingProductsModel(range);
  const top = best?.data?.best_selling_products?.[0];
  if (top) metrics.push({ label: 'Top item', value: top.item_name });
  return { ...reports[0], answer: reports.map((report) => report.answer).join('\n'), metrics };
}

// Group in storage so large periods do not stream individual receipts to chat.
// Use decimal sums, then reconcile gross and net in the recorded minor units.
async function profitGroups(model, range, outlet, includeExpenses, saleIds) {
  const outletCode = outlet.currencyCode || outlet.currencySymbol;
  const date = { $gte: range.starting_date, $lte: range.ending_date };
  const groupId = recordedCode(outletCode);
  const digits = { $ifNull: ['$currencyDigits', '$currency_digits'] };
  const numeric = (input) => ({
    $cond: [
      { $in: [{ $type: input }, ['double', 'decimal', 'int', 'long', 'string']] },
      { $convert: { input, to: 'decimal', onNull: null, onError: null } },
      null,
    ],
  });
  const invalid = (field) => ({
    $not: [{ $and: [{ $gte: [field, 0] }, { $lte: [field, Number.MAX_SAFE_INTEGER] }] }],
  });
  async function grouped(name, sales) {
    const match = sales ? postedSales() : require('../utils/cash-book-debits')();
    const fields = sales
      ? {
          paid: receiptAmountExpression(),
          tax: numeric({ $ifNull: ['$tax', { $ifNull: ['$tax_amount', 0] }] }),
          returns: numeric({ $ifNull: ['$items_return_total', 0] }),
          cost: numeric('$total_companyprice'),
        }
      : { expense: numeric('$amount') };
    const bad = sales
      ? {
          $or: [invalid('$paid'), invalid('$tax'), { $gt: ['$tax', '$paid'] }, invalid('$returns')],
        }
      : invalid('$expense');
    const aggregate = {
      _id: '$code',
      count: { $sum: 1 },
      precisions: { $addToSet: '$digits' },
      bad: { $sum: { $cond: [bad, 1, 0] } },
    };
    for (const key of Object.keys(fields)) aggregate[key] = { $sum: '$' + key };
    if (sales)
      aggregate.missing = {
        $sum: {
          $cond: [
            { $or: [invalid('$cost'), { $and: [{ $gt: ['$paid', 0] }, { $eq: ['$cost', 0] }] }] },
            1,
            0,
          ],
        },
      };
    return (await model.getCollection(name))
      .aggregate(
        [
          {
            $match: model.getContextMatch({
              date,
              ...match,
              ...(sales && saleIds ? { _id: { $in: saleIds } } : {}),
              is_deleted: { $ne: true },
              deleted: { $ne: true },
              training: { $ne: true },
              is_training: { $ne: true },
            }),
          },
          { $project: { ...fields, code: groupId, digits } },
          { $group: aggregate },
        ],
        { maxTimeMS: 20000 }
      )
      .toArray();
  }
  const [sales, cash, damage] = await Promise.all([
    grouped('sales', true),
    includeExpenses ? grouped('expenses', false) : [],
    require('../helpers/return-loss')(model, date, groupId, saleIds),
  ]);
  const losses = new Map(damage.map((row) => [row._id, row]));
  const result = new Map(),
    money = require('../utils/currency');
  const costs = new Map(cash.map((row) => [row._id, row]));
  const bills = new Map(sales.map((row) => [row._id, row]));
  for (const code of [...new Set([...losses.keys(), ...costs.keys(), ...bills.keys()])].sort()) {
    const sale = bills.get(code) || {},
      expense = costs.get(code) || {},
      damageRow = losses.get(code) || {};
    const prec = new Set(
      [
        ...(sale.precisions || []),
        ...(expense.precisions || []),
        ...(damageRow.precisions || []),
      ].filter((v) => v != null)
    );
    const digits = [...prec][0];
    const currency = groupCurrency(code, digits, outlet);
    const partial = {
      currency,
      pl_includes_cashbook: includeExpenses,
      cost_reliable: false,
      ...(damageRow.bad && { damage_unverified: true }),
    };
    try {
      if (
        damageRow.bad ||
        sale.bad ||
        expense.bad ||
        prec.size > 1 ||
        (digits != null && (!Number.isInteger(digits) || digits < 0 || digits > 4))
      )
        throw new Error('Invalid financial data');
      const minor = (value) => money.toMinor(String(value ?? 0), currency);
      const amount = (value) => money.fromMinor(value, currency);
      const tax = minor(sale.tax);
      const revenue = minor(sale.paid) - tax;
      const cogs = sale.missing ? 0 : minor(sale.cost);
      const gross = revenue - cogs;
      const expenses = minor(expense.expense),
        loss = minor(damageRow.loss);
      result.set(code, {
        ...partial,
        bills: sale.count || 0,
        revenue: amount(revenue),
        tax: amount(tax),
        cogs: amount(cogs),
        expenses: amount(expenses),
        returns: amount(minor(sale.returns)),
        gross_profit: amount(gross),
        damage_loss: amount(loss),
        net_profit: amount(gross - expenses - loss),
        cost_missing_sales: sale.missing || 0,
        cost_reliable: !sale.missing,
      });
    } catch {
      result.set(code, { ...partial, invalid: true });
    }
  }
  return result;
}

function emptyProfit(currency, includeExpenses) {
  return {
    currency,
    bills: 0,
    revenue: 0,
    cogs: 0,
    tax: 0,
    expenses: 0,
    returns: 0,
    damage_loss: 0,
    gross_profit: 0,
    net_profit: 0,
    cost_missing_sales: 0,
    cost_reliable: true,
    pl_includes_cashbook: includeExpenses,
  };
}

async function profitSummary(model, range, period, outlet, includeExpenses) {
  const groups = await profitGroups(model, range, outlet, includeExpenses);
  if (!groups.size)
    groups.set(outlet.currencyCode || outlet.currencySymbol, emptyProfit(outlet, includeExpenses));
  const statements = [];
  const reports = [...groups.keys()].sort().map((code) => {
    const row = groups.get(code),
      currency = row.currency;
    const report = assistant.answerOverview(
      'profit',
      { financials: true, profit: row },
      period,
      currency
    );
    if (report.presentation) {
      const [salesRow, costRow, ...expenseRows] = report.presentation.rows;
      statements.push({
        currency: code || 'Outlet currency',
        rows: [
          salesRow,
          costRow,
          ['Gross profit', row.gross_profit.toFixed(currency.currencyDigits)],
          ...expenseRows,
          ...report.presentation.stats,
        ],
        ...(report.presentation.note && { note: report.presentation.note }),
      });
    }
    if (row.cost_missing_sales)
      report.answer = report.answer.replace(
        'purchase cost is missing',
        'purchase cost is missing or invalid'
      );
    if (!report.metrics.length && code) report.answer = code + ' · ' + report.answer;
    if (groups.size > 1) {
      for (const metric of report.metrics) metric.label += ' · ' + (code || 'Outlet currency');
    }
    return report;
  });
  if (reports.length === 1) return { ...reports[0], statements };
  return {
    statements,
    answer: reports.map((report) => report.answer).join('\n'),
    metrics: reports.flatMap((report) => report.metrics),
    source: 'Profit by receipt and expense currency',
  };
}

// Aggregate both periods in one read so an edit cannot split a comparison.
async function salesDecline(model, previous, current, outlet, threshold) {
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100)
    throw new Error('Invalid sales decline threshold.');
  const money = require('../utils/currency');
  const sales = await model.getCollection('sales');
  const groups = await sales
    .aggregate([
      {
        $match: model.getContextMatch({
          ...postedSales(),
          date: { $gte: previous.starting_date, $lte: current.ending_date },
        }),
      },
      {
        $project: {
          code: recordedCode(outlet.currencyCode || outlet.currencySymbol),
          digits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
          recent: { $gte: ['$date', current.starting_date] },
          amount: receiptAmountExpression(),
        },
      },
      {
        $group: {
          _id: '$code',
          digits: { $addToSet: '$digits' },
          bad: {
            $max: {
              $cond: [
                {
                  $and: [{ $gte: ['$amount', 0] }, { $lte: ['$amount', Number.MAX_SAFE_INTEGER] }],
                },
                0,
                1,
              ],
            },
          },
          baseline: { $sum: { $cond: ['$recent', 0, '$amount'] } },
          now: { $sum: { $cond: ['$recent', '$amount', 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  const rows = [];
  for (const group of groups) {
    const code = group._id;
    const digits = group.digits.filter((d) => d != null);
    try {
      if (
        group.bad ||
        digits.length > 1 ||
        digits.some((d) => !Number.isInteger(d) || d < 0 || d > 4) ||
        typeof code !== 'string' ||
        !code.trim()
      )
        throw new Error('Unreliable receipt data');
      const currency = groupCurrency(code, digits[0], outlet);
      const minor = (v) => BigInt(money.toMinor(String(v), currency));
      const base = minor(group.baseline),
        now = minor(group.now);
      if (base <= 0n || (base - now) * 100n < base * BigInt(threshold)) continue;
      const pct = ((base - now) * 10000n + base / 2n) / base;
      const amount = (v) => {
        const scale = currency.currencyDigits;
        const digits = String(v).padStart(scale + 1, '0');
        return scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits;
      };
      rows.push([
        code,
        amount(base),
        amount(now),
        String(pct / 100n) + '.' + String(pct % 100n).padStart(2, '0') + '%',
      ]);
    } catch {
      rows.push([String(code || 'Unknown'), 'Check receipts', 'Unavailable', 'Unverified']);
    }
  }
  return {
    quiet: rows.length === 0,
    metrics: [],
    source: 'Recorded outlet sales',
    answer:
      'Review declines of at least ' +
      threshold +
      '% and any unverified receipt totals. Amounts reflect remaining sales after returns.',
    tables: [
      { title: 'Sales by currency', columns: ['Currency', 'Previous', 'Current', 'Decline'], rows },
    ],
  };
}

module.exports = {
  tenderPair,
  paymentGroups,
  paymentViews,
  paymentReport,
  salesDecline,
  profitGroups,
  emptyProfit,
  salesSummary,
  profitSummary,
  paymentMetrics,
};
