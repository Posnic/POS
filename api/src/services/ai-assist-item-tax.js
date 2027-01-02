'use strict';
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const { activeCatalog } = require('./ask-posnic-catalog');
const ItemService = require('./item.service');

// Price inclusion changes the amount customers pay. Keep the configured
// rate and the saved shelf price fixed and require a separate approval.
function inclusion(text) {
  const mode =
    /^(?:make (?:it|this item) tax|change (?:it|this item) to|(?:set|change) (?:its |the )?tax type to) (inclusive|exclusive)(?: tax)?$/.exec(
      text
    );
  if (mode) return { kind: 'item_tax', mode: mode[1] };
  text = text.replace(
    /^keep (\d{1,10}(?:\.\d{1,2})?) as (?:the )?selling price (including|plus) (gst|tax)$/,
    'make it $1 $2 $3'
  );
  const price =
    /^(?:no,? )?(?:(?:make it|keep it at|(?:the )?price is|(?:set|change) (?:(.{1,80}?) )?price to) )?(₹|rs\.? |inr )?(\d{1,10}(?:\.\d{1,2})?)\s*(rs\.?|inr)? (?:is )?(including|incl\.?|inclusive of|plus|excluding|exclusive of) (?:(\d+(?:\.\d+)?)% )?(?:gst|tax)$/.exec(
      text
    ) ||
    /^(?:no,? )?(?:(?:set|change) (?:(.{1,80}?) )?price to )?(₹|rs\.? |inr )?(\d{1,10}(?:\.\d{1,2})?)\s*(rs\.?|inr)? (?:is )?(?:gst|tax) (included|inclusive|exclusive|extra)$/.exec(
      text
    );
  if (!price) return;
  const [, name, prefix, amount, unit, kind, percent] = price;
  if (
    (prefix && unit) ||
    (name &&
      /[%₹$]|\b(?:all|every|not|except|discount|purchase|cost|mrp|if|and|or|unless|default|outlet|branch)\b/.test(
        name
      ))
  )
    return;
  return {
    kind: 'item_tax',
    mode: /^(?:plus|ex)/.test(kind) ? 'exclusive' : 'inclusive',
    target: name && !/^(?:its|the|this item|this product)$/.test(name) ? name : null,
    amount: Number(amount),
    ...(prefix || unit ? { currency: 'INR' } : {}),
    ...(percent ? { expectedRate: Number(percent) } : {}),
  };
}

function taxInstruction(question) {
  return require('./ai-assist-request-prefix')
    .conversationalBody(question)
    .replace(/^(?:can|would|could) you (?:please )?/, '')
    .replace(/^pls[, ]+/, '')
    .replace(/,? (?:please|pls)$/, '')
    .replace(/^no,? (?=make it \d)/, '');
}

function parse(question) {
  const text = taxInstruction(question);
  const type = !question.includes('?') && inclusion(text);
  if (type) return type;
  const unclear =
    /^(?:(\d{1,10}(?:\.\d{1,2})?) is (?:the )?final price|(?:change|set) (?:its |the )?price to (\d{1,10}(?:\.\d{1,2})?) with (?:tax|gst))$/.exec(
      text
    );
  if (unclear && !question.includes('?'))
    return { kind: 'item_tax', clarifyAmount: unclear[1] || unclear[2] };
  if (
    /^(?:make (?:it|this item) tax free|remove (?:the )?(?:tax|gst)|remove tax (?:for|from) (?:it|this item))$/.test(
      text
    )
  )
    return { kind: 'item_tax', manual: true };
  if (
    /^(?:use|apply|switch to|change (?:it|its tax) to) (?:the )?(?:branch |outlet )?default (?:tax|gst|vat)(?: rate)?(?: instead)?$/.test(
      text
    )
  )
    return { kind: 'item_tax', useDefaultTax: true };
  // Parse the rate independently of the product. Never substitute tax
  // synonyms in product names or treat a bare percentage as an edit.
  if (!question.includes('?')) {
    const rateFirst =
      /^(?:set|change|update|edit) (?:the )?(?:tax|gst)(?: rate)? (?:to|at) (\d+(?:\.\d+)?)\s*(?:%|percent) (?:on|for) (.{1,160})$/.exec(
        text
      ) ||
      /^(?:apply|use) (\d+(?:\.\d+)?)\s*(?:%|percent) (?:tax|gst) (?:to|on|for) (.{1,160})$/.exec(
        text
      );
    if (rateFirst) {
      const [, value, target] = rateFirst;
      if (
        /^(?:(?:this|that|the|current|my|our) )?(?:branch|store|shop|outlet|catalog|inventory|sale|order|cart|bill|invoice)\b/.test(
          target
        )
      )
        return null;
      return rateInstruction(value, target);
    }
  }
  const shorthand = /^(\d+(?:\.\d+)?)\s*(?:%|percent) (?:tax|gst) instead$/.exec(text);
  if (shorthand) return { kind: 'item_tax', rate: shorthand[1], target: null };
  const rate = /^(.{1,160}?) (\d+(?:\.\d+)?)\s*(?:%|percent)(?: (tax|gst))?(?: instead)?$/.exec(
    text
  );
  if (!rate) return null;
  const [, instruction, value, suffix] = rate;
  if (!question.includes('?')) {
    const fieldFirst = /^(?:actually,? (?:gst|tax)|no,? (?:gst|tax) should be)$/.test(instruction);
    if ((fieldFirst && !suffix) || (instruction === 'apply' && suffix))
      return { kind: 'item_tax', rate: value, target: null };
  }
  const change = /^(?:change|update|set|edit) (.+?) (?:to|at)$/.exec(instruction);
  const correction = /^(?:(.+?) )?(?:tax|gst)(?: rate)? should be$/.exec(instruction);
  let ref;
  if (change) {
    const subject = change[1];
    const field = /^(?:the )?(?:tax|gst)(?: rate)? (?:on|for) (.+)$/.exec(subject);
    const product = /^(.+?) (?:tax|gst)(?: rate)?$/.exec(subject);
    if (field || product) ref = field?.[1] ?? product[1];
    else if (!/^(?:the )?(?:tax|gst)(?: rate)?$/.test(subject)) {
      if (!suffix) return null;
      ref = subject;
    }
  } else if (correction && !question.includes('?')) ref = correction[1];
  else if (suffix && /^(?:make .+|actually,?|use)$/.test(instruction)) {
    if (instruction.startsWith('make ')) ref = instruction.slice(5);
  } else return null;
  return rateInstruction(value, ref);
}

function rateInstruction(value, ref) {
  if (
    ref &&
    (/^(?:default|outlet|shop|branch|sales|gst|tax|our|my|all|every|no|never|don['’]?t|do not|a new|an? item|a product|how|why|what|if)\b/.test(
      ref
    ) ||
      /[%₹$]|\b(?:plus|including|with|except|unless|instead of|price|discount|not)\b/.test(ref))
  )
    return null;
  return {
    kind: 'item_tax',
    rate: value,
    target:
      ref && !/^(?:it|its|this|that|(?:this|that|the) (?:item|product)|the)$/.test(ref)
        ? ref
        : null,
  };
}

function guide(op) {
  const start = 'Nothing changed. Open Inventory → Items.\n';
  if (op.clarifyAmount)
    return start + 'Edit the product and check whether the price includes tax before saving.';
  if (op.mode)
    return (
      start +
      'Edit the product, select ' +
      op.mode +
      ' tax and check the final price before saving.'
    );
  if (op.manual)
    return start + 'Edit the product and check its tax settings and selling price before saving.';
  if (op.useDefaultTax) return start + 'Edit the product, choose the branch default tax and save.';
  return start + 'Edit the product, choose its tax and save.';
}

// A how-to question remains read-only even when Cloud is active.
async function directions(req, question) {
  if (!/\b(?:tax|gst|vat)\b/i.test(question)) return;
  const text = require('./ai-assist-request-prefix').conversationalBody(question);
  const how = /^how (?:to|do i|can i) (.+)$/.exec(text);
  const op = how && parse(how[1]);
  if (!op) return;
  const data = { intent: 'help', answer: guide(op) };
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  return { ...data, conversation_id };
}

function pendingRate(req, last) {
  if (
    typeof req.body.conversation_id !== 'string' ||
    !/^[a-f0-9]{24}$/i.test(req.body.conversation_id) ||
    last?.intent !== 'catalog_review' ||
    last.catalog_kind !== 'item_tax' ||
    last.catalog_branch !== String(req.tenantContext.branchId) ||
    last.proposal ||
    req.body.checkout_draft ||
    !(last.taxRetry?.until > Date.now())
  )
    return null;
  return last.taxRetry;
}

function rateChange(text) {
  return /^(?:change it to|set it to|make it|use) (\d+(?:\.\d+)?)\s*(?:%|percent)(?: instead)?$/.exec(
    text
  );
}

async function manualCorrection(req, question) {
  if (
    req.assistAccess.cloud ||
    req.body.cart_review ||
    req.body.checkout_draft ||
    !req.body.conversation_id
  )
    return;
  const change = rateChange(taxInstruction(question));
  if (!change || Number(change[1]) > 100) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (last?.intent !== 'help' || last.manualTaxBranch !== String(req.tenantContext.branchId))
    return;
  return (
    'Nothing changed. Open Inventory → Items.\nEdit the product, choose the ' +
    Number(change[1]) +
    '% tax if available, and check the price before saving.'
  );
}

async function resume(req, question) {
  if (!req.body.conversation_id || req.body.checkout_draft) return null;
  const text = taxInstruction(question);
  const rate =
    /^(?:(?:use|make it|actually,?) )?(\d+(?:\.\d+)?)\s*(?:%|percent)(?: tax)?(?: instead)?$/.exec(
      text
    );
  const change = rateChange(text);
  if (!rate && !change && !/^tax .{1,50}$/.test(text)) return null;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const pending = pendingRate(req, last);
  if (!pending) {
    if (!change || !last?.itemTaxQuestion || req.body.cart_review) return null;
    const id = require('./ai-assist-product-context').productForRead(req, last);
    return id ? { kind: 'item_tax', rate: change[1], taxSubject: id } : null;
  }
  if (pending.inclusionChoice) return null;
  const name = pending.names.find((n) => 'tax ' + n.toLowerCase() === text);
  if (!rate && !name) return null;
  return { kind: 'item_tax', rate: rate?.[1] ?? name, retryItem: pending.itemId };
}

async function configuredRates(db, req, op, itemTax) {
  if (op.mode) {
    if (!op.configuredId) return [];
    if (op.currency) {
      const branch = await db
        .collection('branches')
        .findOne(
          { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
          { projection: { currency: 1 } }
        );
      if (branch?.currency !== op.currency) return [];
    }
    return itemTax(db, req, null, op.configuredId);
  }
  if (!op.useDefaultTax) return itemTax(db, req, op.rate);
  const branch = await db
    .collection('branches')
    .findOne(
      { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
      { projection: { default_tax: 1 } }
    );
  return branch?.default_tax ? itemTax(db, req, null, branch.default_tax) : [];
}

// Product tax is shared. Only edit an item owned by this outlet and
// still assigned exclusively to it. Legacy items have no assignment list.
function singleOutlet(scope) {
  return {
    ...scope,
    $or: [
      { 'branch_access.0': { $exists: false } },
      { 'branch_access.0.branch_id': scope.branch_id, 'branch_access.1': { $exists: false } },
    ],
  };
}

async function propose(req, db, question, op, { scope, itemTax, usableItemTax }) {
  const last =
    !op.target && req.body.conversation_id
      ? await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true })
      : null;
  let id;
  const pending = pendingRate(req, last);
  if (op.retryItem) id = pending?.itemId === op.retryItem ? pending.itemId : null;
  else if (pending && (!pending.inclusionChoice || op.mode)) id = pending.itemId;
  else if (
    op.useDefaultTax &&
    last?.defaultTaxRead &&
    last.catalog_branch === String(scope.branch_id) &&
    !req.body.checkout_draft &&
    !req.body.cart_review
  )
    id = last.defaultItem;
  else id = await require('./ai-assist-product-context').productForEdit(req, db, last, op.kind);
  if (op.taxSubject && (!last?.itemTaxQuestion || id !== op.taxSubject)) id = null;
  const selector = op.target
    ? { name: op.target }
    : typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)
      ? { _id: new ObjectId(id) }
      : null;
  const items = selector
    ? await db
        .collection('items')
        .find({
          ...singleOutlet(scope),
          ...activeCatalog(),
          ...(await require('./demo-data').filter(req.tenantContext)),
          ...selector,
        })
        .collation({ locale: 'en', strength: 2 })
        .limit(2)
        .toArray()
    : [];
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  async function reply(answer, proposal, taxRetry) {
    const data = {
      conversation_id,
      intent: 'catalog_review',
      catalog_kind: op.kind,
      catalog_branch: String(scope.branch_id),
      answer,
      ...(proposal ? { proposal: String(proposal) } : {}),
    };
    await platform.saveMessage(
      req,
      conversation_id,
      'assistant',
      taxRetry ? { ...data, taxRetry } : data
    );
    return data;
  }
  if (op.clarifyAmount && items.length === 1)
    return reply(
      'Should ' +
        op.clarifyAmount +
        ' include tax or have tax added on top?\nNothing changed. Reply “' +
        op.clarifyAmount +
        ' including tax” or “' +
        op.clarifyAmount +
        ' plus tax”.',
      undefined,
      { itemId: String(items[0]._id), inclusionChoice: true, until: Date.now() + 600000 }
    );
  if (op.manual)
    return reply('Open Items, select the product and edit its tax settings. No tax was changed.');
  if (items.length !== 1)
    return reply('Which product needs the tax change? Look up one exact item first.');
  const item = items[0];
  if (
    item.tax_method !== 'default' ||
    item.hsncode ||
    !['inclusive', 'exclusive'].includes(item.tax_type) ||
    !Number.isFinite(item.selling_price) ||
    !Number.isFinite(item.tax)
  )
    return reply('Open this product in Items to review its tax settings. Nothing changed.');
  if (op.mode) {
    if (op.amount !== undefined && op.amount !== item.selling_price)
      return reply(
        'The saved price is ' +
          item.selling_price +
          '. Change the price separately before changing how tax is applied.'
      );
    if (op.expectedRate !== undefined && op.expectedRate !== item.tax)
      return reply(
        'This product uses ' + item.tax + '% tax. Review the tax rate separately first.'
      );
    op = { ...op, configuredId: item.tax_id };
  }
  const rates = await configuredRates(db, req, op, itemTax);
  if (op.mode) {
    const current = rates[0];
    if (
      rates.length !== 1 ||
      !usableItemTax(current) ||
      !Array.isArray(current.tax_fields ?? []) ||
      Number(current.rate) !== item.tax ||
      current.name !== item.tax_name ||
      !isDeepStrictEqual(current.tax_fields ?? [], item.tax_fields ?? [])
    )
      return reply('Check the configured tax and outlet currency in Items. Nothing changed.');
    if (item.tax_type === op.mode)
      return reply(item.name + ' already uses ' + op.mode + ' tax at ' + item.tax + '%.');
  }
  if (rates.length !== 1 || !usableItemTax(rates[0]) || !Array.isArray(rates[0].tax_fields ?? [])) {
    if (op.useDefaultTax)
      return reply('No usable default tax is configured for this branch. Nothing changed.');
    const ambiguous = rates.length > 1;
    const options = (ambiguous ? rates : await itemTax(db, req, null)).filter(
      (r) => usableItemTax(r) && Array.isArray(r.tax_fields ?? [])
    );
    const names = options
      .map((r) => r.name.trim())
      .filter((n) => /^[\p{L}][\p{L}\d ._-]{0,35}$/u.test(n));
    const ratesShown = [...new Set(options.map((r) => Number(r.rate) + '%'))].slice(0, 3);
    const named = ambiguous && new Set(names.map((n) => n.toLowerCase())).size > 1;
    if (!conversation_id || !ratesShown.length || (ambiguous && !named))
      return reply('No single configured tax matched. Check Tax settings. Nothing changed.');
    return reply(
      item.name +
        ' still uses ' +
        item.tax +
        '% tax.\n' +
        (named
          ? 'Which tax? Reply “Tax ' + names.join('” or “Tax ') + '”.'
          : 'No match. Try ' + ratesShown.join(' or ') + '.'),
      undefined,
      { itemId: String(item._id), names: named ? names : [], until: Date.now() + 600000 }
    );
  }
  const rate = rates[0];
  if (!op.mode && String(rate._id) === String(item.tax_id) && item.tax === Number(rate.rate))
    return reply(item.name + ' already uses ' + item.tax + '% tax.');
  const before = Object.fromEntries(
    [
      'name',
      'itemid',
      'selling_price',
      'tax_method',
      'tax_type',
      'tax',
      'tax_id',
      'tax_name',
      'tax_fields',
      'hsncode',
      'updated_date',
      'branch_access',
    ].map((k) => [k, item[k] ?? null])
  );
  const after = {
    ...(op.mode ? { tax_type: op.mode } : {}),
    tax: Number(rate.rate),
    tax_id: rate._id,
    tax_name: rate.name,
    tax_fields: rate.tax_fields ?? [],
  };
  const rows = db.collection('assist_proposals');
  await rows.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const { insertedId } = await rows.insertOne({
    session: access.session(req),
    op,
    before,
    after,
    itemId: item._id,
    state: 'pending',
    conversation_id,
    expires: new Date(Date.now() + 600000),
  });
  if (op.mode)
    return reply(
      'Change ' +
        item.name +
        ' (SKU ' +
        item.itemid +
        ') from ' +
        item.tax_type +
        ' to ' +
        op.mode +
        ' tax?\n' +
        item.selling_price +
        (op.mode === 'inclusive' ? ' including ' : ' plus ') +
        item.tax +
        '% tax.',
      insertedId
    );
  return reply(
    'Change ' +
      item.name +
      ' (SKU ' +
      item.itemid +
      ') from ' +
      item.tax +
      '% to ' +
      rate.name +
      ' (' +
      after.tax +
      '%)?\n' +
      (item.tax_type === 'inclusive' ? 'Price including tax stays ' : 'Price before tax stays ') +
      item.selling_price +
      '.',
    insertedId
  );
}

async function confirm(
  req,
  db,
  row,
  filter,
  { scope, verify, itemTax, fail, completeReview, completedReview }
) {
  const rows = db.collection('assist_proposals');
  const { before, after, itemId, _id, op } = row;
  const items = db.collection('items');
  const match = {
    ...singleOutlet(scope),
    ...activeCatalog(),
    ...(await require('./demo-data').filter(req.tenantContext)),
    _id: itemId,
  };
  const saved = () =>
    items.findOne({
      ...match,
      ...after,
      tax_revision: _id,
      tax_type: after.tax_type ?? before.tax_type,
    });
  if (row.state === 'pending') {
    const rates = await configuredRates(db, req, op, itemTax);
    if (
      rates.length !== 1 ||
      String(rates[0]._id) !== String(after.tax_id) ||
      Number(rates[0].rate) !== after.tax ||
      rates[0].name !== after.tax_name ||
      !isDeepStrictEqual(rates[0].tax_fields ?? [], after.tax_fields)
    )
      fail('The configured tax changed. Ask for a new review.', 409);
    await verify();
    const appliedAt = new Date();
    const claimed = await rows.updateOne(
      { ...filter, state: 'pending' },
      { $set: { state: 'executing', appliedAt, ...scope } }
    );
    if (claimed.modifiedCount) {
      const result = await new ItemService().quickPatch(
        itemId,
        after,
        req.tenantContext,
        { ...match, ...before },
        undefined,
        _id,
        appliedAt
      );
      if (!result.status && !result.unconfirmed) {
        await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'invalidated' } });
        fail('The product changed. Ask for a new tax review.', 409);
      }
    } else {
      const latest = await rows.findOne(filter);
      if (latest?.state === 'done') return completedReview(req, latest);
      if (latest?.state !== 'executing') fail('This review is no longer active.', 409);
    }
  } else if (row.state !== 'executing') fail('This review is no longer active.', 409);
  const verified = await saved();
  if (!verified) fail('Tax change not verified. Check the item before trying again.', 409);
  const data = {
    intent: 'catalog_saved',
    catalog_kind: op.kind,
    catalog_branch: String(scope.branch_id),
    itemId: String(itemId),
    confirmed_review: String(_id),
    answer:
      before.name +
      ' now uses ' +
      after.tax +
      '% tax (' +
      (after.tax_type ?? before.tax_type) +
      ').',
  };
  try {
    await new ItemService().repository.logItemChanges(
      { _id: itemId, name: before.name, branch_id: scope.branch_id },
      { tax: before.tax, tax_name: before.tax_name, tax_type: before.tax_type },
      { tax: after.tax, tax_name: after.tax_name, tax_type: after.tax_type },
      { userName: req.user.username, userId: req.user._id },
      'Edit',
      undefined,
      // Tax type, name and rate have separate history rows. Reuse the repository's
      // per-field retry keys so recovery cannot duplicate either entry.
      {
        trackTaxType: !!op.mode,
        importStamp: 'item-tax-' + _id,
        at: row.appliedAt ?? verified.updated_date,
      }
    );
  } catch {
    data.answer += ' The item history entry could not be recorded.';
  }
  return completeReview(req, rows, filter, row, data, {
    kind: op.kind,
    proposal: String(_id),
    itemId: String(itemId),
    ...(op.mode ? { previous_tax_type: before.tax_type, tax_type: after.tax_type } : {}),
    previous_tax: before.tax,
    tax: after.tax,
    automatic: false,
  });
}
function reviewContext(prior) {
  return prior?.intent === 'price_estimate' && (prior.taxReviewId || prior.priceReviewId)
    ? {
        intent: 'catalog_status',
        catalog_kind: prior.priceReviewId ? 'price' : 'item_tax',
        catalog_branch: prior.scope?.branch_id,
        catalogReviewId: prior.priceReviewId || prior.taxReviewId,
      }
    : prior;
}
async function reviewPriceItem(req, last) {
  const id = last?.intent === 'catalog_status' ? last.catalogReviewId : last?.proposal;
  if (
    typeof req.body.conversation_id !== 'string' ||
    !/^[a-f0-9]{24}$/i.test(req.body.conversation_id) ||
    !['catalog_review', 'catalog_status'].includes(last?.intent) ||
    !['item_tax', 'price'].includes(last.catalog_kind) ||
    last.catalog_branch !== String(req.tenantContext.branchId) ||
    !/^[a-f0-9]{24}$/i.test(id) ||
    req.body.checkout_draft ||
    req.body.cart_review
  )
    return;
  const rows = (await require('../models/base.model').getDb()).collection('assist_proposals');
  const review = await rows.findOne(
    {
      _id: new ObjectId(id),
      session: access.session(req),
      state: { $in: ['pending', 'cancelled', 'done'] },
      'op.kind': last.catalog_kind,
      conversation_id: new ObjectId(req.body.conversation_id).toHexString(),
      expires: { $gt: new Date() },
    },
    { projection: { itemId: 1, state: 1 } }
  );
  return (
    review?.itemId && {
      kind: last.catalog_kind,
      itemId: String(review.itemId),
      pending: review.state === 'pending',
      id,
    }
  );
}
module.exports = {
  guide,
  directions,
  manualCorrection,
  parse,
  resume,
  propose,
  confirm,
  configuredRates,
  reviewContext,
  reviewPriceItem,
};
