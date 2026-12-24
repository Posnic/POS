'use strict';

const platform = require('./ask-posnic-platform.service');
const money = String.raw`(?:(INR|USD|GBP|EUR|Rs\.?|₹|\$|£|€)\s*)?(\d{1,9}(?:\.\d{1,2})?)`;
const amount = new RegExp(
  '^' + money + '(?: off)?(?: (?:per|each|on each) (?:bill|sale|receipt|checkout|transaction))?$',
  'i'
);
const campaign = new RegExp(
  '^(?:create|make|set up|run|launch|start|prepare) (?:a )?(?:promotion|offer|campaign|coupon)(?: (?:called |named )?([a-z0-9_-]{2,32}))? (?:with(?:in)?|on|for) (?:a |an )?(?:specified )?(?:total )?(?:discount )?budget(?: of)?(?: ' +
    money +
    ')?(?:(?:,)? (?:giving |at |with )?' +
    money +
    '(?: off)? (?:per|each|on each) (?:bill|sale|receipt|checkout|transaction))?$',
  'i'
);

function cents(value) {
  if (!value) return null;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function parse(text) {
  const match = campaign.exec(text.replace(/\s+/g, ' '));
  if (!match) return;
  return {
    kind: 'budget_coupon',
    code: match[1]?.toUpperCase() || null,
    budget: cents(match[3]),
    each: cents(match[5]),
    currencies: [match[2], match[4]].filter(Boolean),
  };
}

async function follow(req, text) {
  if (!req.body.conversation_id) return;
  const m = amount.exec(text.trim().replace(/[!?]$/, ''));
  if (!m) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id);
  const pending = last?.pendingBudgetCoupon;
  if (pending && last.catalog_branch === String(req.tenantContext.branchId)) {
    const field = pending.budget == null ? 'budget' : 'each';
    return {
      ...pending,
      [field]: cents(m[2]),
      currencies: [...pending.currencies, m[1]].filter(Boolean),
    };
  }
}

async function review(req, db, op, branch, scope) {
  const { fail } = require('./ai-assist-catalog');
  const { currencyDigits, currencyCode } = require('../utils/currency').policy(branch);
  const currency = branch.currency || req.tenantContext.currency;
  if (!currency || currency !== currencyCode || currencyDigits !== 2)
    fail('Budgeted promotions require a two-decimal outlet currency.', 400);
  const aliases = { '₹': 'INR', RS: 'INR', '£': 'GBP', '€': 'EUR', $: 'USD' };
  if (
    op.currencies.some((value) => {
      const symbol = value.toUpperCase().replace('.', '');
      return (aliases[symbol] || symbol) !== currency;
    })
  )
    fail('Enter both amounts in ' + currency + ' for this outlet.', 400);
  if (op.budget === null || op.each === null) {
    const reason =
      op.budget === null
        ? 'What is the total discount budget in ' + currency + '?'
        : 'How much should each bill get off in ' +
          currency +
          '? The total budget is ' +
          currency +
          ' ' +
          (op.budget / 100).toFixed(2) +
          '.';
    return { changes: [], reason, pendingBudgetCoupon: op, currency };
  }
  if (![op.budget, op.each].every((n) => Number.isSafeInteger(n) && n > 0) || op.each > op.budget)
    fail('Use positive amounts with the discount per bill at or below the total budget.', 400);
  const limit = Math.floor(op.budget / op.each);
  if (limit > 1000000) fail('Choose a larger discount per bill for up to one million uses.', 400);
  const code =
    op.code ||
    'SAVE' +
      require('crypto')
        .createHash('sha256')
        .update([scope.branch_id, op.budget, op.each].join('|'))
        .digest('hex')
        .slice(0, 8)
        .toUpperCase();
  if (await db.collection('coupons').findOne({ license: scope.license, code }))
    return {
      changes: [],
      reason: 'That code is already in use. Check Marketing or choose another campaign name.',
    };
  const value = op.each / 100;
  return {
    branch: branch.branch_name || branch.name || String(scope.branch_id),
    quantityRule: null,
    budget: { total: op.budget, each: op.each, limit },
    changes: [
      {
        code,
        type: 'fixed',
        value,
        currency,
        min_spend: value,
        customer_id: null,
        usage_limit: limit,
        active: true,
        description:
          'Budget ' + currency + ' ' + (op.budget / 100).toFixed(2) + ' · ' + limit + ' uses',
      },
    ],
  };
}

function preview(op, plan) {
  const rule = plan.changes[0],
    spend = rule.usage_limit * op.each;
  const fmt = (n) => rule.currency + ' ' + (n / 100).toFixed(2);
  return {
    answer:
      'Create ' +
      rule.code +
      ' at ' +
      plan.branch +
      ' for ' +
      fmt(op.each) +
      ' off each qualifying bill?',
    presentation: {
      version: 1,
      title: 'Promotion budget',
      columns: ['Limit', 'Value'],
      rows: [
        ['Budget', fmt(op.budget)],
        ['Uses', rule.usage_limit],
        ['Maximum spend', fmt(spend)],
        ['Unused balance', fmt(op.budget - spend)],
      ],
      note:
        'Enter the code at checkout. Minimum bill ' +
        fmt(op.each) +
        '. No expiry. Each completed sale uses one place. Returns do not replenish this budget.',
    },
  };
}

module.exports = { parse, follow, review, preview };
