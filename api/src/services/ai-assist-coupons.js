'use strict';

const moment = require('moment-timezone');
const CouponService = require('./coupon.service');
const platform = require('./ask-posnic-platform.service');

// Keep the entire product phrase so a qualifier cannot silently widen an offer.
function spokenOffer(input) {
  if (input.length > 260) return input;
  const request = input.replace(/^(?:can|could) we /i, '');
  const reverse = /^give ([a-z]+|\d+) free for every ([a-z]+|\d+) (.+)$/i.exec(request);
  const first = /^make (.{1,160}) (buy (?:[a-z]+|\d+) get (?:[a-z]+|\d+) free)$/i.exec(request);
  const deal =
    /^do (?:a )?(buy (?:[a-z]+|\d+) get (?:[a-z]+|\d+) free(?: offer| deal| promotion)?) (?:for|on) (.+)$/i.exec(
      request
    );
  const product = reverse?.[3] || first?.[1] || deal?.[2];
  if (
    !product ||
    /^(?:it|that|this|them|the (?:deal|offer|coupon|promotion))$/i.test(product) ||
    /\b(?:and|or|not|cancel|disable|without|unless|if|except|exclude|for|on|after|before|limit|per|all|any)\b|[,&;]/i.test(
      product
    )
  )
    return input;
  const rule = reverse
    ? 'buy ' + reverse[2] + ' get ' + reverse[1] + ' free'
    : first?.[2] || deal[1];
  return rule + ' on ' + product;
}

// Split the rule from the product without normalizing numbers inside a name.
// Both the price break and the free unit must use the same selling unit.
function quantityTerms(command) {
  const input = spokenOffer(command.trim().replace(/\s+/g, ' '));
  const prefix =
    /^(?:create|launch|set up|add|make|issue|generate|run|start) (?:a )?(?:(?:coupon|promotion|offer|promo code) (?:called |named )?(?!(?:buy|for|with|giving) )([a-z0-9_-]{2,32}) (?:(?:for|with|giving) )?)?(?:quantity discount )?/i.exec(
      input
    );
  const text = prefix
    ? input
        .slice(prefix[0].length)
        .replace(/^(?:coupon|offer|promotion) (?:for |with |giving )?(?=buy |\d+%)/i, '')
    : input;
  const { count } = require('./ai-assist-quantity-schedule');
  const free =
    /^buy (\d+|[a-z]+)(?: (.+?))?,? (?:and )?get (\d+|[a-z]+) free(?: (?:promotion|offer|discount|coupon|deal))?(?: (?:of|on|for) (.+))?$/i.exec(
      text
    );
  const discount =
    /^(?:give )?(\d+(?:\.\d{1,2})?)\s*% off (?:when (?:buying|(?:someone|a customer) buys) )?(\d+|[a-z]+) or more(?: (?:of |on |for )?(.+))?$/i.exec(
      text
    );
  if (!free && (!discount || (!prefix && !/^give /i.test(text)))) return;
  const minimum = count(free ? free[1] : discount[2]);
  const bonus = free && count(free[3]);
  if (!/^\d+$/.test(minimum) || (free && !/^\d+$/.test(bonus))) return;
  const middle = free?.[2] && !/^(?:and|units?|items?)$/i.test(free[2]) ? free[2] : undefined;
  if (middle && free[4]) return;
  let product = free ? middle || free[4] : discount[3];
  if (discount && / or more (?:promotion|offer|discount|coupon)$/i.test(text)) product = undefined;
  if (product && /^sku /i.test(product))
    product = product.replace(/ (?:promotion|offer|discount|coupon)$/i, '');
  if (!prefix && !product) return;
  if (
    product &&
    (product.length > 160 ||
      /\b(?:except|excluding|until|through|from|starting|weekends?|tomorrow|today|week|month|only|min(?:imum)? spend)\b/i.test(
        product
      ))
  )
    return;
  const sku = product && /^sku ([a-z0-9_-]+)$/i.exec(product)?.[1];
  if (product && /^sku\b/i.test(product) && !sku) return;
  return {
    code: prefix?.[1],
    buy: free && minimum,
    free: bonus,
    percent: discount?.[1],
    count: minimum,
    sku,
    product: sku ? undefined : product,
  };
}

// Interpret written calendar dates without the host's locale or current year.
// Keep date-only strings until review resolves the outlet time zone.
function seasonalDates(input) {
  const text = input.replace(/(\d), (?=\d{4}\b)/g, '$1 ');
  const date = (value, formats) => moment.utc(value, formats, 'en', true);
  const month = date(text, ['MMMM YYYY', 'MMM YYYY']);
  const iso = 'YYYY-MM-DD';
  if (month.isValid()) return { start: month.format(iso), end: month.endOf('month').format(iso) };
  const parts = text.split(/ (?:through|to|until) /i);
  if (parts.length !== 2) return;
  let [start, end] = parts;
  const year = / (\d{4})$/.exec(end)?.[1];
  if (year && /^[a-z]+ \d{1,2}$/i.test(start)) {
    if (/^\d{1,2} \d{4}$/.test(end)) end = start.split(' ')[0] + ' ' + end;
    start += ' ' + year;
  }
  if (year && /^\d{1,2} [a-z]+$/i.test(start)) start += ' ' + year;
  const formats = [
    iso,
    'D MMMM YYYY',
    'D MMM YYYY',
    'MMMM D YYYY',
    'MMM D YYYY',
    'DD MMMM YYYY',
    'DD MMM YYYY',
    'MMMM DD YYYY',
    'MMM DD YYYY',
  ];
  const first = date(start, formats),
    last = date(end, formats);
  if (first.isValid() && last.isValid() && !first.isAfter(last))
    return { start: first.format(iso), end: last.format(iso) };
}

async function followSeasonal(req, question) {
  if (
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft ||
    question.length > 230
  )
    return;
  const input = question.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  const details =
    /^(?:(?:coupon |promo )?code[:]? )?([a-z0-9_-]{2,32}),? (?:(?:for|at|with) )?(\d{1,3}(?:\.\d{1,2})?) *(?:%|percent)(?: off| discount)?,? (?:from |for |in )?(.+)$/i.exec(
      input
    );
  if (
    !details ||
    /^(?:not|no|cancel|stop|remove|delete|except|only|apply|give|discount|off|use|add|make|set|change|create|offer|code|coupon|tax|gst)$/i.test(
      details[1]
    )
  )
    return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const branch = String(req.tenantContext.branchId);
  if (!req.assistAccess.cloud) {
    if (
      req.assistAccess.state === 'community' &&
      last?.intent === 'help' &&
      last.seasonalGuide === branch
    )
      return { kind: 'seasonal_coupon', manualOnly: true };
    return;
  }
  if (
    last?.intent !== 'catalog_setup' ||
    last.catalog_kind !== 'seasonal_coupon' ||
    last.catalog_branch !== branch
  )
    return;
  return seasonalOffer(details[1], details[2], details[3]);
}

function seasonalOffer(code, rate, calendar) {
  const dates = seasonalDates(calendar);
  if (!dates) return { kind: 'seasonal_coupon', setup: true, unmatchedTerms: true };
  return {
    kind: 'seasonal_coupon',
    code: code.toUpperCase(),
    rate: Number(rate),
    customer: null,
    ...dates,
  };
}

function quantityEdit(input) {
  const code = /^(?:change|set) (?:the )?(?:coupon |checkout )?code to ([a-z0-9_-]{2,32})$/i.exec(
    input
  );
  if (code) return { code: code[1].toUpperCase() };
  const sku = /^(?:use )?sku ([a-z0-9_-]+)(?: instead)?$/i.exec(input);
  if (sku) return { sku: sku[1], product: null };
  const product = /^(?:only for|change (?:the )?product to) (.{1,160})$/i.exec(input);
  if (product) {
    const terms = quantityTerms('create buy 1 get 1 free on ' + product[1]);
    if (terms?.product || terms?.sku)
      return { product: terms.product || null, sku: terms.sku || null };
    return;
  }
  const change = /^(?:make it|change it to|move it to) (.+)$/i.exec(input)?.[1];
  if (!change) return;
  if (/^(?:this|next) weekend$/i.test(change))
    return { weekend: change.toLowerCase().split(' ')[0], start: null, end: null };
  if (!/^(?:buy |[0-9.]+% off )/i.test(change)) return;
  const offer = parse('create ' + change);
  if (
    offer?.kind === 'quantity_coupon' &&
    !offer.product &&
    !offer.sku &&
    !offer.start &&
    !offer.weekend &&
    offer.weekday == null
  )
    return { rule: offer.rule, rate: offer.rate };
}

// Only an immediate setup reply can omit the creation verb. Keep the product
// text intact, including sizes, and let the regular coupon validator decide.
async function setupQuantity(req, question) {
  if (
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft ||
    question.length > 300
  )
    return;
  const input = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^please /i, '')
    .replace(/[.?!]+$/, '')
    .trim();
  const buy =
    /^buy (\d+|[a-z]+)(?: or more)?(?: (.+?))?,? (?:and )?get (\d+(?:\.\d{1,2})?) *(?:%|percent) off((?: (?:this|next) weekend)?)$/i.exec(
      input
    );
  const rate =
    /^(\d+(?:\.\d{1,2})?) *(?:%|percent) off (?:for )?(?:when buying )?(\d+|[a-z]+)(?:\+| or more)(?= |$)(.*)$/i.exec(
      input
    );
  let command;
  if (buy) {
    const product = buy[2] && !/^(?:units?|items?)$/i.test(buy[2]) ? buy[2] : '';
    command = buy[3] + '% off ' + buy[1] + ' or more' + (product ? ' on ' + product : '') + buy[4];
  } else if (rate) command = rate[1] + '% off ' + rate[2] + ' or more' + rate[3];
  else if (/^buy .+ get \w+ free(?: |$)/i.test(input)) command = input;
  else if (!/^buy .+ get \d+(?:\.\d+)? *(?:%|percent) off\b/i.test(input)) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const branch = String(req.tenantContext.branchId);
  if (!req.assistAccess.cloud) {
    if (
      req.assistAccess.state === 'community' &&
      last?.intent === 'help' &&
      last.quantityGuide === branch
    )
      return { kind: 'quantity_coupon', manualOnly: true };
    return;
  }
  if (
    last?.intent !== 'catalog_setup' ||
    last.catalog_kind !== 'quantity_coupon' ||
    last.catalog_branch !== branch
  )
    return;
  const offer =
    command &&
    !/\b(?:customers?|members?|except|unless|excluding|only|limited to)\b/i.test(input) &&
    parse('Create ' + command);
  if (offer?.kind === 'quantity_coupon') return offer;
  return { kind: 'quantity_coupon', setup: true, unmatchedTerms: true };
}

async function followQuantity(req, text) {
  if (!req.body.conversation_id) return;
  const input = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]$/, '')
    .replace(/^please /i, '');
  const edit = quantityEdit(input);
  if (!edit) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (last?.catalog_branch !== String(req.tenantContext.branchId)) return;
  if (last.pendingQuantityCoupon?.kind === 'quantity_coupon' && edit.sku)
    return last.pendingQuantityCoupon.revision
      ? { ...last.pendingQuantityCoupon, edit }
      : { ...last.pendingQuantityCoupon, ...edit };
  if (last.catalog_kind === 'quantity_coupon' && last.intent === 'catalog_review' && last.proposal)
    return { kind: 'quantity_coupon', revision: last.proposal, edit };
}

// Activation refers to an existing offer. Never turn it into a new coupon.
// Dictated restatements can reach review only when both complete rules agree.
function spokenQuantity(input) {
  if (input.length > 260) return;
  const text = input
    .toLowerCase()
    .normalize('NFC')
    .replace(/[०-९௦-௯]/gu, (d) => String(d.charCodeAt(0) - (d >= '௦' ? 0x0be6 : 0x0966)))
    .replace(/^(?:uh|um|hey)[, ]+/, '')
    .replace(/\s+/g, ' ');
  const read = (phrase) => {
    const match =
      /^['“"]?(?:buy|बाय) ([a-z]+|\d+) (?:get|गेट) ([a-z]+|\d+) (?:free|फ्री)['”"]?(?: (?:deal|offer|promotion|coupon|प्रोमोशन|ऑफर|ப்ரமோஷனை|சலுகையை))?$/u.exec(
        phrase
      );
    if (!match) return;
    const { count } = require('./ai-assist-quantity-schedule');
    const buy = count(match[1]),
      free = count(match[2]);
    if (/^[1-9]\d{0,2}$/.test(buy) && /^[1-9]\d{0,2}$/.test(free)) return { buy, free };
  };
  const create = /^(?:i want to |can you )?(?:create|set up|launch) (?:a |the )?(.+)$/.exec(text);
  if (create) {
    const parts = create[1].split(/, actually (?:the )?/);
    if (parts.length !== 2) return;
    const first = read(parts[0]),
      last = read(parts[1]);
    if (!first || !last) return;
    if (first.buy !== last.buy || first.free !== last.free)
      return { kind: 'quantity_coupon', setup: true, unmatchedTerms: true };
    return { command: 'create buy ' + last.buy + ' get ' + last.free + ' free' };
  }
  const activate =
    /^(?:(?:can|could) (?:we|i|you) )?(?:activate|enable|turn on) (?:the )?(.+)$/.exec(text);
  const en =
    /^(?:how (?:do|can) (?:we|i)|how to|can (?:we|i)) (?:set up|create) (?:a |the )?(.+)$/.exec(
      text
    );
  const hi = /^(?:हम |मैं )?(.+) कैसे (?:सेट अप करें|सेट करें|बनाएं)$/u.exec(text);
  const ta = /^(?:நாங்கள் |நான் )?(.+) (?:செட் அப் செய்ய முடியுமா|எப்படி அமைப்பது)$/u.exec(text);
  const rule = read((activate || en || hi || ta)?.[1] || '');
  if (!rule) return;
  const { buy, free } = rule;
  const quantityHelp = activate
    ? 'Open Marketing → Coupons and find the existing Buy ' +
      buy +
      ' Get ' +
      free +
      ' Free offer.\nCheck its code, dates and products before enabling it. Nothing changed in chat.'
    : hi
      ? 'Marketing → Coupons में New coupon चुनें।\n' +
        buy +
        ' खरीदने पर ' +
        free +
        ' मुफ़्त रखें। सेव करने से पहले आइटम और तारीखें जाँचें।'
      : ta
        ? 'Marketing → Coupons இல் New coupon தேர்ந்தெடுக்கவும்.\n' +
          buy +
          ' வாங்கினால் ' +
          free +
          ' இலவசம் என அமைக்கவும். சேமிக்கும் முன் பொருட்களையும் தேதிகளையும் சரிபார்க்கவும்.'
        : 'In Marketing → Coupons, choose New coupon and set Buy ' +
          buy +
          ' Get ' +
          free +
          ' Free.\nCheck the products and dates before saving.';
  return { kind: 'quantity_coupon', setup: true, quantityHelp };
}

function parse(text) {
  const input = text
    .replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, '')
    .replace(/[.!?]$/, '');
  const spoken = spokenQuantity(input);
  if (spoken) return spoken.command ? parse(spoken.command) : spoken;
  const budget = require('./ai-assist-budget-coupon').parse(input);
  if (budget) return budget;
  const clearance = require('./ai-assist-clearance').parse(input);
  if (clearance) return clearance;
  const weekend = require('./ai-assist-weekend').parse(input);
  if (weekend) return weekend;
  const weekendWindow = /(?: for)? (this|next) weekend$/i.exec(input);
  const offer = weekendWindow ? input.slice(0, weekendWindow.index) : input;
  const schedule = !weekendWindow && require('./ai-assist-quantity-schedule').parse(offer);
  const quantity = quantityTerms(schedule?.command || offer);
  if (quantity) {
    const { code, buy, free, percent, count, sku, product } = quantity;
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
      ...(product ? { product } : {}),
      ...(weekendWindow ? { weekend: weekendWindow[1].toLowerCase() } : {}),
      start: schedule?.start || null,
      end: schedule?.end || null,
      ...(schedule?.weekday >= 0 ? { weekday: schedule.weekday } : {}),
      ...(schedule?.guide ? { guide: true } : {}),
    };
  }
  const expired =
    /^(?:disable|deactivate|turn off|retire|switch off)\s+(?:(?:all|the|our)\s+)*expired\s+(?:coupon codes?|coupons?|promotions?|promo codes?|offers?)(?:\s+(?:at|for|in) this (?:outlet|branch|shop))?$/i;
  if (expired.test(input)) return { kind: 'coupon_retire' };
  const named =
    /^(?:create|set up|add|launch|make) (?:a )?(\d{1,3}(?:\.\d{1,2})?) *(?:%|percent)(?: off)? (?:seasonal )?(?:coupon|promotion|offer) (?:for|from|in) (.{1,85}) (?:called|named|with code) ([a-z0-9_-]{2,32})$/i.exec(
      input
    );
  if (named) return seasonalOffer(named[3], named[1], named[2]);
  const request =
    /^(?:create|set up|add|launch|make)\s+(?:a\s+)?(?:seasonal\s+)?(?:coupon|promo code|promotion|offer)\s+(?:named\s+|called\s+)?([a-z0-9_-]{2,32})\s+(?:(?:at|for|with|giving)\s+)?(\d+(?:\.\d{1,2})?)\s*%(?:\s+(?:off|discount))?(?:\s+for customer (.+?))?(?:\s+from (\d{4}-\d{2}-\d{2}) (?:to|through|until) (\d{4}-\d{2}-\d{2}))?$/i.exec(
      input
    );
  if (!request) {
    const written =
      /^(?:create|set up|add|launch|make) (?:a )?(?:seasonal )?(?:coupon|promo code|promotion|offer) (?:named |called )?([a-z0-9_-]{2,32}) (?:(?:for|at|with) )?(\d{1,3}(?:\.\d{1,2})?) *(?:%|percent)(?: off| discount)? (?:for|from|in) (.{1,85})$/i.exec(
        input
      );
    return written ? seasonalOffer(written[1], written[2], written[3]) : null;
  }
  if (!request[3] && !request[4]) return null;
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
  let quantityRule = null,
    productLabel;
  if (op.kind === 'quantity_coupon') {
    if (!require('./coupon-quantity').describe(op.rule) || op.code.length > 32)
      fail('Check the offer quantities and discount.', 400);
    quantityRule = { ...op.rule };
    if (op.sku || op.product) {
      const { branch_id, ...tenant } = scope;
      const matches = await db
        .collection('items')
        .find(
          {
            ...tenant,
            ...require('./ask-posnic-catalog').activeCatalog(),
            ...require('../utils/item-barcodes').branchScope(branch_id),
            ...(op.sku ? { itemid: op.sku } : { name: op.product }),
          },
          { projection: { name: 1, itemid: 1 } }
        )
        .collation({ locale: 'en', strength: 2 })
        .limit(2)
        .toArray();
      if (
        !matches.length &&
        op.product &&
        /[,;]|\b(?:and|or|plus|except|unless|each|if)\b/i.test(op.product)
      )
        return {
          changes: [],
          reason: 'Choose one product per quantity coupon. Include its name or SKU in the offer.',
        };
      if (matches.length !== 1)
        return {
          changes: [],
          pendingQuantityCoupon: op,
          reason: matches.length
            ? 'Several items match. Reply with SKU followed by the code to apply this offer to one product.'
            : 'I couldn’t find that active item in this outlet. Reply with SKU followed by the code.',
        };
      const item = matches[0];
      if (op.expectedItem && op.expectedItem !== String(item._id))
        fail('The product changed. Review the offer again with its current SKU.', 409);
      quantityRule.item = String(item._id);
      productLabel = (item.name || 'Item') + (item.itemid ? ' · SKU ' + item.itemid : '');
    }
  } else if (!(op.rate > 0 && op.rate <= 100)) fail('Use a discount above 0% and up to 100%.', 400);
  const dated = op.weekend || op.start || Number.isInteger(op.weekday);
  const zone = dated ? branch.time_zone || req.tenantContext.timeZone : null;
  let start = op.start,
    end = op.end;
  if (dated) {
    require('./ai-assist-setup-guide').requirePromotionZone(zone);
    if (op.weekend)
      ({ start, end } = require('./ai-assist-weekend').dates(zone, op.weekend === 'next'));
    if (Number.isInteger(op.weekday))
      start = require('./ai-assist-quantity-schedule').nextDate(zone, op.weekday);
    if (
      !moment(start, 'YYYY-MM-DD', true).isValid() ||
      (end &&
        (!moment(end, 'YYYY-MM-DD', true).isValid() ||
          start > end ||
          end < moment.tz(zone).format('YYYY-MM-DD'))) ||
      (!end && (op.kind !== 'quantity_coupon' || start < moment.tz(zone).format('YYYY-MM-DD')))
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
    ...(productLabel ? { productLabel } : {}),
    changes: [
      {
        code: op.code,
        type: 'percent',
        currency,
        value: op.rate,
        start_date: start,
        end_date: end,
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
      ...(plan.pendingQuantityCoupon ? { pendingQuantityCoupon: plan.pendingQuantityCoupon } : {}),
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
      answer: plan.productLabel
        ? 'Create ' + op.code + ' for ' + plan.productLabel + ' at ' + plan.branch + '?'
        : 'Create a quantity coupon at ' + plan.branch + '?',
      presentation: {
        version: 1,
        title: 'Quantity promotion',
        columns: ['Rule', 'Value'],
        rows: [
          ['Checkout code', op.code],
          ['Offer', require('./coupon-quantity').describe(plan.quantityRule)],
          ['Products', plan.productLabel || 'All, counted separately'],
          ['Uses', plan.changes[0].end_date ? 'Unlimited' : 'Unlimited · no expiry'],
          ...(plan.changes[0].start_date
            ? [
                ['Starts', plan.changes[0].start_date],
                ['Time zone', plan.zone],
              ]
            : []),
          ...(plan.changes[0].end_date ? [['Last day', plan.changes[0].end_date]] : []),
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
          (plan.productLabel ? ' for ' + plan.productLabel : '') +
          '.' +
          (rule.start_date
            ? ' Starts ' +
              rule.start_date +
              (rule.end_date ? ' through ' + rule.end_date : '') +
              ' (' +
              plan.zone +
              ').'
            : '');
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
module.exports = {
  followSeasonal,
  setupQuantity,
  followQuantity,
  selection,
  parse,
  review,
  preview,
  confirm,
  modelCommand,
};
