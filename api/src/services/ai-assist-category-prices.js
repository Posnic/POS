'use strict';

const { activeCatalog } = require('./ask-posnic-catalog');
const { policy } = require('../utils/currency');
const hold = require('../utils/selling-price-hold');
const ItemRepository = require('../repositories/item.repository');

function parse(text) {
  // Only plural prices or an explicit batch marker can omit "by".
  // A bare product and percentage could also be a discount or a quantity.
  if (
    !/\b(?:prices|all|category|items|products)\b/i.test(text) &&
    !/\sby\s+\d{1,3}(?:\.\d{1,2})?\s*(?:%|percent)[.!?]?$/i.test(text)
  )
    return null;
  const request = text
    .trim()
    .replace(/^(?:pls|plz)\s+/i, '')
    .replace(/,?\s+(?:please|pls|plz)[.!?]?$/i, '');
  const leading = /^add (\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent|pct) to (.+? prices)[.!?]?$/i.exec(
    request
  );
  if (leading) return parse('raise ' + leading[2] + ' by ' + leading[1] + '%');
  const suffix =
    /\s+(\d{1,3}(?:\.\d{1,2})?|(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -])?[a-z]+)\s*(?:%|pct|per\s*cent)[.!?]?$/i.exec(
      request
    );
  if (!suffix) return null;
  const number = /^\d/.test(suffix[1])
    ? suffix[1]
    : require('./ai-assist-order-lines').spokenNumber(suffix[1]);
  if (!number) return null;
  let subject = request.slice(0, suffix.index);
  if (!/\sby$/i.test(subject)) {
    if (!/\b(?:prices|all|category)\b/i.test(subject)) return null;
    subject += ' by';
  }
  const normalized = subject + ' ' + number + '%';
  const match =
    /^(?:please\s+)?(raise|increase|lower|decrease|reduce|cut)\s+(?:the\s+)?(?:all\s+)?(?:(?:selling\s+)?prices?\s+(?:for|in|of|on)\s+(?:all\s+)?(?:the\s+)?(?:category\s+)?(.+?)|(.+?)\s+(?:selling\s+)?prices?)\s+by\s+(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)[.!?]?$/i.exec(
      normalized
    );
  if (!match) return null;
  const name = (match[2] || match[3]).replace(/\s+(?:category|products|items)$/i, '').trim();
  if (
    !name ||
    name.length > 100 ||
    /\b(?:cost|buying|purchase|supplier|mrp|except|excluding|unless|branches|outlets|discount|wholesale)\b/i.test(
      name
    )
  )
    return null;
  return {
    kind: 'category_prices',
    name,
    rate: match[4],
    increase: /^(increase|raise)$/i.test(match[1]),
  };
}

async function clarify(req, db, op, question, matches) {
  const { outlet } = require('./ai-assist-catalog');
  const platform = require('./ask-posnic-platform.service');
  const names = matches.length
    ? matches
    : (
        await db
          .collection('categories')
          .find(
            {
              ...outlet(req),
              ...activeCatalog(),
              ...(await require('./demo-data').filter(req.tenantContext)),
            },
            { projection: { name: 1 } }
          )
          .sort({ name: 1, _id: 1 })
          .limit(3)
          .toArray()
      ).map((c) => c.name);
  const available = names.filter(
    (name) =>
      typeof name === 'string' &&
      /^[\p{L}\p{M}\p{N}_&() -]{1,100}$/u.test(name) &&
      names.filter((n) => String(n).toLowerCase() === name.toLowerCase()).length === 1
  );
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const reason = matches.length
    ? 'More than one active category matches.'
    : 'I couldn’t find “' + op.name + '” in this outlet.';
  const data = {
    intent: 'price_category_choice',
    catalog_branch: String(req.tenantContext.branchId),
    conversation_id,
    answer:
      reason +
      ' No prices changed. ' +
      (!names.length
        ? 'There are no active categories here. Create a category and assign products before changing prices.'
        : matches.length && !available.length
          ? 'I can’t distinguish those categories. Check their names in Categories first.'
          : 'Which category should I use for the ' +
            op.rate +
            '% ' +
            (op.increase ? 'increase' : 'reduction') +
            '? ' +
            (available.length ? 'Choose below or type' : 'Type') +
            ' “Use category” followed by its exact name to review prices.'),
  };
  if (op.singleMissing && available.length === 1)
    data.answer =
      'No product matched. No prices changed.' +
      '\nReview a ' +
      op.rate +
      '% ' +
      (op.increase ? 'increase' : 'reduction') +
      ' for all products in “' +
      available[0] +
      '”?';
  if (names.length && (!matches.length || available.length)) {
    data.pendingPriceCategory = { rate: op.rate, increase: op.increase };
    data.suggestions = available.map((name) => 'Use category ' + name);
  }
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  return data;
}

async function resume(req, question) {
  const choice = /^use category ([\p{L}\p{M}\p{N}_&() -]{1,100})$/iu.exec(question);
  if (!choice || !req.body.conversation_id) return;
  const previous = await require('./ask-posnic-platform.service').previousAnswer(
    req,
    req.body.conversation_id,
    { requireLastMessage: true }
  );
  const pending = previous?.pendingPriceCategory;
  if (
    previous?.intent === 'price_category_choice' &&
    previous.catalog_branch === String(req.tenantContext.branchId) &&
    typeof pending?.increase === 'boolean' &&
    typeof pending.rate === 'string' &&
    /^\d{1,3}(?:\.\d{1,2})?$/.test(pending.rate)
  )
    return {
      kind: 'category_prices',
      name: choice[1].trim(),
      exactCategory: true,
      rate: pending.rate,
      increase: pending.increase,
    };
}

async function review(req, db, op, options = {}) {
  const { outlet, fail, priceViolation, legacyCostGuard } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches === true)
    fail('Review branch sharing in Items before changing category prices.');
  const { currencyCode: currency, currencyDigits: digits } = policy(branch);
  if (!currency || digits > 2)
    fail('Use Edit prices to review the currency precision for this outlet.');
  const scale = 10 ** digits;
  const [percent, fraction = ''] = op.rate.split('.');
  const basis = Number(percent) * 100 + Number(fraction.padEnd(2, '0'));
  if (basis <= 0 || basis > 10000) fail('Choose a percentage above zero and up to 100%.');
  const demo = await require('./demo-data').filter(req.tenantContext);
  const names = op.exactCategory
    ? [op.name]
    : [op.name, /s$/i.test(op.name) ? op.name.slice(0, -1) : op.name + 's'];
  const categories = await db
    .collection('categories')
    .find({ ...scope, ...demo, ...activeCatalog(), name: { $in: names } }, options)
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (categories.length !== 1) {
    const error = new Error('Choose one active category by its name in this outlet.');
    error.statusCode = op.exactCategory ? 409 : 400;
    error.code = 'PRICE_CATEGORY_REQUIRED';
    error.matches = categories.map((c) => c.name);
    throw error;
  }
  const category = categories[0];
  const items = await db
    .collection('items')
    .find(
      { ...scope, ...demo, ...activeCatalog(), category_id: category._id },
      {
        ...options,
        projection: {
          itemid: 1,
          name: 1,
          category_id: 1,
          selling_price: 1,
          company_price: 1,
          cost_price: 1,
          purchase_price: 1,
          mrp_price: 1,
          branch_access: 1,
          open_price: 1,
          selling_price_hold_until: 1,
        },
      }
    )
    .sort({ _id: 1 })
    .limit(501)
    .toArray();
  if (!items.length) fail('This category has no active products at the current outlet.');
  if (items.length > 500) fail('Use Edit prices to review more than 500 products at once.');
  const repo = new ItemRepository();
  const changes = items.map((item) => {
    const label = String(item.name || item.itemid);
    if ((item.branch_access || []).some((b) => String(b.branch_id) !== String(scope.branch_id)))
      fail(label + ' is shared across outlets. Review it in Items first.');
    if (
      [true, 1, 'true', '1'].includes(item.open_price) ||
      !/^\d{1,8}(?:\.\d{1,2})?$/.test(String(item.selling_price))
    )
      fail('Check the fixed selling price of ' + label + ' before changing this category.');
    const [whole, frac = ''] = String(item.selling_price).split('.');
    if (frac.length > digits) fail('Review the price precision of ' + label + ' first.');
    const minor = BigInt(whole + frac.padEnd(digits, '0'));
    const next = (minor * BigInt(10000 + (op.increase ? basis : -basis)) + 5000n) / 10000n;
    const after = Number(next) / scale;
    if (hold.active(item, after)) fail(label + ' has a price hold. Review it in Edit prices.');
    if (priceViolation(repo, item, 'selling_price', after))
      fail(
        'Check cost and MRP for ' + label + '. The proposed selling price is outside its limits.'
      );
    return {
      id: item._id,
      sku: item.itemid ?? null,
      name: item.name,
      before: item.selling_price,
      after,
      cost: item.company_price ?? null,
      mrp: item.mrp_price ?? null,
      conditions: {
        category_id: item.category_id,
        ...legacyCostGuard(item),
        branch_access: item.branch_access ?? null,
        open_price: item.open_price ?? null,
        name: item.name,
        ...demo,
      },
    };
  });
  if (!changes.some((c) => Number(c.before) !== c.after))
    fail('All prices stay the same after rounding.');
  return { branch: branch.branch_name, currency, digits, category: category.name, changes };
}

function preview(op, plan) {
  const { category, currency, branch, digits, changes } = plan;
  const count = changes.filter((c) => Number(c.before) !== c.after).length;
  return {
    answer:
      (op.increase ? 'Raise' : 'Lower') +
      ' selling prices in ' +
      category +
      ' by ' +
      op.rate +
      '% at ' +
      branch +
      '? ' +
      count +
      ' of ' +
      changes.length +
      ' products will change.',
    presentation: {
      version: 1,
      title: category + ' · ' + currency,
      layout: 'visitHistory',
      paginate: true,
      columns: ['Product', 'SKU', 'Current', 'Proposed'],
      rows: changes.map((c) => [
        c.name,
        c.sku || '—',
        Number(c.before).toFixed(digits),
        c.after.toFixed(digits),
      ]),
      note: 'Approval updates selling prices across the entire category. Costs and quantities stay the same.',
    },
  };
}
// Claim and commit the reviewed set together wherever the POS supports transactions.
// A driver retry must recheck both the proposal and its inputs inside the new snapshot.
async function confirm(req, db, filter, row, rebuild = review) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const platform = require('./ask-posnic-platform.service');
  const rows = db.collection('assist_proposals');
  const scope = outlet(req);
  const id = String(row._id);
  const prices = require('./ai-assist-price-import');
  return prices.withPriceTransaction(db, async (options) => {
    const { session } = options;
    const claimFilter = { ...filter, expires: { $gt: new Date() }, state: 'pending' };
    const claim = await rows.updateOne(
      claimFilter,
      { $set: { state: 'executing', ...scope } },
      options
    );
    if (!claim.modifiedCount) {
      const prior = await rows.findOne({ ...filter, state: 'done' }, options);
      if (prior) return prior.result;
      fail('This review is no longer pending. Check the latest prices.', 409);
    }
    const executing = { _id: row._id, session: filter.session, state: 'executing' };
    try {
      const current = await rebuild(req, db, row.op, options);
      if (JSON.stringify(current) !== JSON.stringify(row.plan))
        fail('The catalog changed. Review the latest prices before approving.', 409);
    } catch (error) {
      if (!session) await rows.updateOne(executing, { $set: { state: 'invalidated' } });
      throw error;
    }
    const outcome = await prices.apply(
      req,
      db,
      row.plan.changes,
      true,
      session,
      ['margin_prices', 'cost_prices'].includes(row.op.kind)
    );
    const { saved, unchanged, skipped, historyMissing } = outcome;
    const intent = outcome.restored
      ? outcome.unverified.length
        ? 'catalog_partial'
        : 'catalog_unapplied'
      : skipped.length
        ? saved
          ? 'catalog_partial'
          : 'catalog_unapplied'
        : 'catalog_saved';
    const data = {
      intent,
      catalog_kind: row.op.kind,
      catalog_branch: String(scope.branch_id),
      outcome,
      answer:
        row.plan.category +
        ' · ' +
        saved +
        (saved === 1 ? ' price' : ' prices') +
        ' updated.' +
        (unchanged ? ' ' + unchanged + ' unchanged.' : '') +
        (skipped.length
          ? ' Skipped ' + skipped.join(', ') + '. Review the current prices before trying again.'
          : '') +
        (historyMissing.length ? ' History missing for: ' + historyMissing.join(', ') + '.' : ''),
    };
    if (outcome.restored) {
      data.answer =
        'Price approval interrupted.' +
        (outcome.restored.length
          ? ' Restored earlier prices for ' + outcome.restored.join(', ') + '.'
          : '') +
        (skipped.length ? ' Not completed: ' + skipped.join(', ') + '.' : '') +
        (outcome.unverified.length
          ? ' Check current prices in Items for ' + outcome.unverified.join(', ') + '.'
          : ' No approved increases remain.') +
        (historyMissing.length
          ? ' Check incomplete price history for ' + historyMissing.join(', ') + '.'
          : '');
    }
    const done = await rows.updateOne(
      executing,
      { $set: { state: 'done', result: data } },
      options
    );
    if (!done.modifiedCount) fail('Unable to verify this approval. Check price history.', 409);
    await platform.audit(
      req,
      'assist_action_completed',
      { proposal: id, kind: row.op.kind, ...outcome },
      session
    );
    await platform.saveMessage(req, row.conversation_id, 'assistant', data, session);
    return data;
  });
}
module.exports = { parse, clarify, resume, review, preview, confirm };
