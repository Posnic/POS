'use strict';

const moment = require('moment-timezone');
const CouponService = require('./coupon.service');
const platform = require('./ask-posnic-platform.service');

function parse(text) {
  const input = text
    .replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, '')
    .replace(/[.!?]$/, '');
  const budget = require('./ai-assist-budget-coupon').parse(input);
  if (budget) return budget;
  const clearance = require('./ai-assist-clearance').parse(input);
  if (clearance) return clearance;
  const weekend = require('./ai-assist-weekend').parse(input);
  if (weekend) return weekend;
  const schedule = require('./ai-assist-quantity-schedule').parse(input);
  const quantity =
    /^(?:create|launch|set up|add|make|issue|generate|run|start)\s+(?:a\s+)?(?:(?:coupon|promotion|offer|promo code)\s+(?:called\s+|named\s+)?([a-z0-9_-]{2,32})\s+(?:(?:for|with|giving)\s+)?)?(?:quantity discount\s+)?(?:buy\s+(\d+),?\s+get\s+(\d+)\s+free|(\d+(?:\.\d{1,2})?)\s*%\s+off\s+(?:when buying\s+)?(\d+)\s+or more)(?:\s+(?:of|on|for)\s+sku\s+([a-z0-9_-]+))?(?:\s+(?:promotion|offer|discount|coupon))?$/i.exec(
      schedule?.command || input
    );
  if (quantity) {
    const [, code, buy, free, percent, count, sku] = quantity;
    const rule = buy
      ? { kind: 'free', minimum: Number(buy), free: Number(free) }
      : { kind: 'percent', minimum: Number(count), percent: Number(percent) };
    return {
      kind: 'quantity_coupon',
      code: (
        code ||
        (buy ? 'BUY' + buy + 'GET' + free : 'BULK' + count + 'OFF' + percent.replace('.', '_'))
      ).toUpperCase(),
      rate: rule.percent || 0,
      rule,
      sku: sku || null,
      start: schedule?.start || null,
      end: schedule?.end || null,
      ...(schedule?.weekday >= 0 ? { weekday: schedule.weekday } : {}),
      ...(schedule?.guide ? { guide: true } : {}),
    };
  }
  const expired =
    /^(?:disable|deactivate|turn off|retire|switch off)\s+(?:(?:all|the|our)\s+)*expired\s+(?:coupon codes?|coupons?|promotions?|promo codes?|offers?)(?:\s+(?:at|for|in) this (?:outlet|branch|shop))?$/i;
  if (expired.test(input)) return { kind: 'coupon_retire' };
  const request =
    /^(?:create|set up|add|launch|make)\s+(?:a\s+)?(?:seasonal\s+)?(?:coupon|promo code|promotion|offer)\s+(?:named\s+|called\s+)?([a-z0-9_-]{2,32})\s+(?:(?:at|for|with|giving)\s+)?(\d+(?:\.\d{1,2})?)\s*%(?:\s+(?:off|discount))?(?:\s+for customer (.+?))?(?:\s+from (\d{4}-\d{2}-\d{2}) (?:to|through|until) (\d{4}-\d{2}-\d{2}))?$/i.exec(
      input
    );
  if (!request || (!request[3] && !request[4])) return null;
  if (request[3] && /\b(?:from|until|except|only|above|after|before|if)\b/i.test(request[3]))
    return null;
  return {
    kind: request[3] ? 'customer_coupon' : 'seasonal_coupon',
    code: request[1].toUpperCase(),
    rate: Number(request[2]),
    customer: request[3] || null,
    start: request[4] || null,
    end: request[5] || null,
  };
}

async function selection(db, branch, scope, req, op, items, { zone, start, end, code }, duplicate) {
  const { fail } = require('./ai-assist-catalog');
  const currency = branch.currency || req.tenantContext.currency;
  if (require('../utils/currency').policy(branch).currencyDigits !== 2)
    fail('Product codes require a two-decimal outlet currency.', 400);
  if (!currency || typeof currency !== 'string')
    fail('Check the outlet currency in Settings.', 409);
  if (await db.collection('coupons').findOne({ license: scope.license, code }))
    return { changes: [], reason: duplicate };
  return {
    branch: branch.branch_name || branch.name || String(scope.branch_id),
    zone,
    quantityRule: {
      kind: 'selection',
      minimum: 1,
      percent: op.rate,
      items: items.map((item) => String(item._id)),
    },
    changes: [
      {
        code,
        type: 'percent',
        currency,
        value: op.rate,
        start_date: start,
        end_date: end,
        customer_id: null,
        usage_limit: 0,
        active: true,
      },
    ],
  };
}

async function review(req, db, op) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  if (!require('../controllers/coupon.controller')._canWrite(req))
    fail('Coupon management access is required.', 403);
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license });
  if (!branch) fail('Check your current outlet.', 409);
  if (op.kind === 'budget_coupon')
    return require('./ai-assist-budget-coupon').review(req, db, op, branch, scope);
  if (op.kind === 'clearance_coupon')
    return require('./ai-assist-clearance').review(req, db, op, branch, scope);
  if (op.kind === 'weekend_coupon')
    return require('./ai-assist-weekend').review(req, db, op, branch, scope);
  const name = branch.branch_name || branch.name || String(scope.branch_id);
  const coupons = db.collection('coupons');
  if (op.kind === 'coupon_retire') {
    const rows = await coupons
      .find(
        { ...scope, active: true, end_date: { $type: 'date', $lt: new Date() } },
        { projection: { code: 1, end_date: 1, calendar_zone: 1, updated_date: 1 } }
      )
      .sort({ end_date: 1, _id: 1 })
      .limit(51)
      .toArray();
    const changes = rows
      .filter((row) => typeof row.code === 'string' && CouponService.expired(row))
      .slice(0, 50)
      .map((row) => ({
        id: String(row._id),
        code: row.code,
        end_date: row.end_date,
        calendar_zone: row.calendar_zone ?? null,
        updated_date: row.updated_date ?? null,
      }));
    return {
      branch: name,
      changes,
      reason: 'No active expired coupons found for this outlet. Shared coupons are excluded.',
    };
  }
  let quantityRule = null;
  if (op.kind === 'quantity_coupon') {
    if (!require('./coupon-quantity').describe(op.rule) || op.code.length > 32)
      fail('Check the offer quantities and discount.', 400);
    quantityRule = { ...op.rule };
    if (op.sku) {
      const matches = await db
        .collection('items')
        .find(
          {
            ...scope,
            itemid: op.sku,
            is_deleted: { $ne: true },
            del_status: { $nin: [true, 1, '1'] },
          },
          { projection: { _id: 1 } }
        )
        .collation({ locale: 'en', strength: 2 })
        .limit(2)
        .toArray();
      if (matches.length !== 1)
        return { changes: [], reason: 'Check the SKU. I need one active item at this outlet.' };
      quantityRule.item = String(matches[0]._id);
    }
  } else if (!(op.rate > 0 && op.rate <= 100)) fail('Use a discount above 0% and up to 100%.', 400);
  const dated = op.start || Number.isInteger(op.weekday);
  const zone = dated ? branch.time_zone || req.tenantContext.timeZone : null;
  let start = op.start;
  if (dated) {
    require('./ai-assist-setup-guide').requirePromotionZone(zone);
    if (Number.isInteger(op.weekday))
      start = require('./ai-assist-quantity-schedule').nextDate(zone, op.weekday);
    if (
      !moment(start, 'YYYY-MM-DD', true).isValid() ||
      (op.end &&
        (!moment(op.end, 'YYYY-MM-DD', true).isValid() ||
          start > op.end ||
          op.end < moment.tz(zone).format('YYYY-MM-DD'))) ||
      (!op.end && (op.kind !== 'quantity_coupon' || start < moment.tz(zone).format('YYYY-MM-DD')))
    )
      fail('Check the coupon dates in the outlet time zone.', 400);
    if (op.guide) {
      const offer = require('./coupon-quantity').describe(quantityRule);
      return {
        changes: [],
        reviewLabel: 'சலுகையைச் சரிபார்க்கவும்',
        suggestions: ['Create ' + offer + ' starting ' + start],
        reason:
          offer +
          ' சலுகை ' +
          start +
          ' (' +
          zone +
          ') முதல் தொடங்கும். கீழே உள்ள பொத்தானை அழுத்தி விவரங்களைச் சரிபார்க்கவும். ' +
          'Create coupon அழுத்திய பிறகே சேமிக்கப்படும். விற்பனையின்போது இலவசப் பொருளையும் சேர்த்து ' +
          op.code +
          ' குறியீட்டைப் பயன்படுத்தவும்.',
      };
    }
  }
  if (await coupons.findOne({ license: scope.license, code: op.code }, { projection: { _id: 1 } }))
    return { changes: [], reason: 'That coupon code is unavailable. Choose another code.' };
  let buyer = null;
  if (op.customer) {
    const filter = /^\d{10,15}$/.test(op.customer) ? { phone: op.customer } : { name: op.customer };
    const matches = await db
      .collection('customers')
      .find(
        { ...scope, ...filter, is_deleted: { $ne: true }, del_status: { $nin: [true, 1, '1'] } },
        { projection: { name: 1, phone: 1 } }
      )
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (matches.length !== 1)
      return { changes: [], reason: 'Use one exact customer name or phone number in this outlet.' };
    buyer = {
      id: String(matches[0]._id),
      name: matches[0].name,
      last: String(matches[0].phone || '').slice(-4),
    };
  }
  const currency = branch.currency || req.tenantContext.currency;
  if (!currency || typeof currency !== 'string')
    fail('Check the outlet currency in Settings.', 409);
  return {
    branch: name,
    zone,
    buyer,
    quantityRule,
    changes: [
      {
        code: op.code,
        type: 'percent',
        currency,
        value: op.rate,
        start_date: start,
        end_date: op.end,
        customer_id: buyer?.id || null,
        usage_limit: buyer ? 1 : 0,
        active: true,
      },
    ],
  };
}

function preview(op, plan) {
  if (!plan.changes.length)
    return {
      answer: plan.reason,
      ...(plan.suggestions
        ? { suggestions: plan.suggestions, coupon_review_label: plan.reviewLabel }
        : {}),
      ...(plan.pendingBudgetCoupon
        ? { pendingBudgetCoupon: plan.pendingBudgetCoupon, currency: plan.currency }
        : {}),
      ...(plan.pendingClearance ? { pendingClearance: plan.pendingClearance } : {}),
      ...(plan.pendingWeekend ? { pendingWeekend: plan.pendingWeekend } : {}),
    };
  if (op.kind === 'budget_coupon') return require('./ai-assist-budget-coupon').preview(op, plan);
  if (op.kind === 'clearance_coupon') return require('./ai-assist-clearance').preview(op, plan);
  if (op.kind === 'weekend_coupon') return require('./ai-assist-weekend').preview(op, plan);
  if (op.kind === 'coupon_retire')
    return {
      answer: 'Disable these expired coupons at ' + plan.branch + '?',
      presentation: {
        version: 1,
        title: 'Expired coupons',
        columns: ['Code', 'End date', 'Status'],
        rows: plan.changes.map((row) => [
          row.code,
          row.end_date.toISOString().slice(0, 10),
          'On → Off',
        ]),
        note: 'Only listed outlet coupons will change. Shared codes and redemption history stay intact. Review up to 50 at a time.',
      },
    };
  if (plan.quantityRule)
    return {
      answer: 'Create a quantity coupon at ' + plan.branch + '?',
      presentation: {
        version: 1,
        title: 'Quantity promotion',
        columns: ['Rule', 'Value'],
        rows: [
          ['Checkout code', op.code],
          ['Offer', require('./coupon-quantity').describe(plan.quantityRule)],
          ['Products', op.sku ? 'SKU ' + op.sku : 'All, counted separately'],
          ['Uses', op.end ? 'Unlimited' : 'Unlimited · no expiry'],
          ...(plan.changes[0].start_date
            ? [
                ['Starts', plan.changes[0].start_date],
                ['Time zone', plan.zone],
              ]
            : []),
          ...(op.end ? [['Last day', op.end]] : []),
        ],
        note:
          'Enter the code at the till. Whole units of the same product and selling unit count together. ' +
          (op.rule.kind === 'free'
            ? 'Include the free units in the cart. The cheapest units are free for each complete set of ' +
              (op.rule.minimum + op.rule.free) +
              '.'
            : 'The discount applies to all units in each qualifying group.'),
      },
    };
  const rows = [
    ['Coupon', op.code],
    ['Bill discount', op.rate + '%'],
    ['Uses', plan.buyer ? 'One' : 'Unlimited'],
  ];
  if (plan.buyer)
    rows.push(['Customer', plan.buyer.name + (plan.buyer.last ? ' · …' + plan.buyer.last : '')]);
  if (op.start) rows.push(['Starts', op.start], ['Last day', op.end], ['Time zone', plan.zone]);
  else rows.push(['Expiry', 'None']);
  return {
    answer: 'Create a coupon at ' + plan.branch + '?',
    presentation: {
      version: 1,
      title: 'Bill promotion',
      columns: ['Rule', 'Value'],
      rows,
      note: 'Enter the code at checkout. No minimum spend. Other checkout discounts may also apply.',
    },
  };
}

async function confirm(req, db, filter, row) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req),
    proposals = db.collection('assist_proposals');
  const { op, plan } = row;
  const claim = await proposals.updateOne(
    { ...filter, state: 'pending' },
    { $set: { state: 'executing' } }
  );
  if (!claim.modifiedCount) fail('This coupon review is no longer pending.', 409);
  const executing = { _id: row._id, session: filter.session, state: 'executing' };
  const service = new CouponService();
  const ctx = {
    branchId: scope.branch_id,
    license: scope.license,
    branchName: plan.branch,
    userName: req.user.username,
    review: String(row._id),
    reviewed: true,
    budget: plan.budget,
    quantityRule: plan.quantityRule,
    calendarZone: plan.zone,
  };
  const data = {
    intent: 'catalog_saved',
    catalog_kind: op.kind,
    catalog_branch: String(scope.branch_id),
  };
  try {
    const current = await review(req, db, op);
    if (JSON.stringify(current) !== JSON.stringify(plan))
      fail('Coupon details changed. Request a new review.', 409);
    if (op.kind === 'coupon_retire') {
      for (const item of plan.changes) {
        if (!(await service.disableExpired(item, ctx))) break;
      }
      const changed = await db
        .collection('coupons')
        .find(
          { ...scope, active: false, disabled_by_review: ctx.review },
          { projection: { code: 1 } }
        )
        .toArray();
      data.codes = changed.map((c) => c.code);
      data.partial = changed.length !== plan.changes.length;
      data.answer =
        'Disabled ' +
        changed.length +
        ' of ' +
        plan.changes.length +
        ' reviewed coupons at ' +
        plan.branch +
        '.' +
        (data.partial
          ? ' A coupon changed during approval. Review the remaining codes again.'
          : '');
    } else {
      const rule = plan.changes[0];
      const saved = await service.save('', rule, ctx);
      const actual = await service.getByCode(rule.code);
      if (
        !saved.status ||
        !actual ||
        String(saved.data._id) !== String(actual._id) ||
        !actual.active ||
        String(actual.branch_id) !== String(scope.branch_id) ||
        JSON.stringify(actual.quantity_rule || null) !== JSON.stringify(plan.quantityRule) ||
        actual.type !== rule.type ||
        actual.value !== rule.value ||
        (plan.budget &&
          (actual.min_spend !== rule.min_spend ||
            JSON.stringify(actual.discount_budget) !== JSON.stringify(plan.budget))) ||
        actual.currency !== rule.currency ||
        String(actual.customer_id) !== String(rule.customer_id) ||
        actual.usage_limit !== rule.usage_limit ||
        (rule.start_date &&
          (actual.calendar_zone !== plan.zone ||
            actual.start_date.toISOString().slice(0, 10) !== rule.start_date ||
            (actual.end_date?.toISOString().slice(0, 10) ?? null) !== rule.end_date))
      )
        fail('Check the coupon in Marketing before trying again.', 409);
      data.couponId = String(actual._id);
      const created = 'Created ' + rule.code + ' at ' + plan.branch + '. ';
      if (plan.budget) {
        data.answer =
          created +
          'Enter the code at checkout for ' +
          rule.currency +
          ' ' +
          rule.value.toFixed(2) +
          ' off, up to ' +
          rule.usage_limit +
          ' uses.';
      } else if (plan.quantityRule) {
        data.answer =
          created +
          'Enter the code at the till. ' +
          require('./coupon-quantity').describe(plan.quantityRule) +
          '.' +
          (rule.start_date ? ' Starts ' + rule.start_date + ' (' + plan.zone + ').' : '');
      } else {
        data.answer =
          created +
          'Enter it at checkout for ' +
          op.rate +
          '% off' +
          (plan.buyer ? ' for ' + plan.buyer.name + ' once' : '') +
          '.';
      }
    }
  } catch (error) {
    await proposals.updateOne(executing, { $set: { state: 'invalidated' } });
    if (error.code === 11000) fail('That coupon code is no longer available.', 409);
    throw error;
  }
  const done = await proposals.updateOne(executing, { $set: { state: 'done', result: data } });
  if (!done.modifiedCount) fail('Check the coupon status in Marketing.', 409);
  await platform.audit(req, 'assist_action_completed', {
    proposal: String(row._id),
    kind: op.kind,
    couponId: data.couponId,
    codes: data.codes,
  });
  await platform.saveMessage(req, row.conversation_id, 'assistant', data);
  return data;
}
function modelCommand(kind, fields, question) {
  if (kind === 'quantity_coupon') {
    const normalized = question
      .trim()
      .replace(
        /\b(?:launch|issue|start|set up|create|make) (?:a )?(?:coupon|promotion|offer) (?:with code |named )?([a-z0-9_-]+) (?:where customers |that gives |giving |that offers |for )?/i,
        'Create coupon $1 for '
      )
      .replace(/(\d+) (?:units|items) (?:and )?get (\d+) (?:units? )?free/i, '$1 get $2 free')
      .replace(
        /% off (?:orders of |when buying )?(\d+) (?:units|items) or more/i,
        '% off $1 or more'
      );
    const op = parse(normalized);
    return op?.kind === kind &&
      String(op.rule.minimum) === fields.minimum &&
      (op.rule.kind === 'free'
        ? fields.free === String(op.rule.free)
        : fields.percent === String(op.rule.percent))
      ? normalized
      : null;
  }
  if (
    !/\b(?:coupons?|promo(?:tion)?s?|offers?|discount codes?)\b/i.test(question) ||
    /\b(?:not|don't|never|exclude|except|unless|if|above|below|only on|products?|items?|minimum|categories|category|branches|outlets|delete|remove|replace|edit|update)\b/i.test(
      question
    )
  )
    return null;
  if (kind === 'coupon_retire') {
    const remaining = question
      .replace(
        /\b(?:please|can|could|you|stop|disable|deactivate|switch|turn|off|retire|close|all|expired|the|our|coupons?|promo(?:tion)?s?|codes?|offers?|that|have|already|ended|are|now|discount|any|which)\b/gi,
        ''
      )
      .replace(/[.?!\s]/g, '');
    if (
      !remaining &&
      /\b(?:expired|ended)\b/i.test(question) &&
      /\b(?:stop|disable|deactivate|switch off|turn off|retire|close)\b/i.test(question)
    )
      return 'Disable expired coupons';
    return null;
  }
  if (
    !/\b(?:create|launch|set up|make|schedule|issue|generate)\b/i.test(question) ||
    !/^[a-z0-9_-]{2,32}$/i.test(fields.code) ||
    !fields.code ||
    !question
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .includes(fields.code.toLowerCase()) ||
    question.match(/\d+(?:\.\d+)?\s*%/g)?.length !== 1 ||
    question.match(/(\d+(?:\.\d+)?)\s*%/)?.[1] !== fields.percent
  )
    return null;
  const base = 'Create coupon ' + fields.code + ' for ' + fields.percent + '% off';
  const dates = question.match(/\d{4}-\d{2}-\d{2}/g) || [];
  if (
    kind === 'seasonal_coupon' &&
    dates.length === 2 &&
    fields.start === dates[0] &&
    fields.end === dates[1] &&
    !/\b(?:customer|one use|once|weekends?|members?)\b/i.test(question)
  )
    return base + ' from ' + fields.start + ' through ' + fields.end;
  if (
    kind === 'customer_coupon' &&
    !dates.length &&
    fields.customer &&
    /\bcustomer\b/i.test(question) &&
    !/\b(?:from|to|until|expires?|week|today|tomorrow|month|unlimited|recurring)\b/i.test(question)
  )
    return base + ' for customer ' + fields.customer;
  return null;
}
module.exports = { selection, parse, review, preview, confirm, modelCommand };
