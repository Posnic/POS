'use strict';
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const { activeCatalog } = require('./ask-posnic-catalog');
const ItemService = require('./item.service');

function parse(question) {
  const text = require('./ai-assist-request-prefix')
    .conversationalBody(question)
    .replace(/^(?:can|would|could) you (?:please )?/, '');
  if (
    /^(?:make (?:it|this item) tax (?:inclusive|exclusive)|remove tax (?:for|from) (?:it|this item))$/.test(
      text
    )
  )
    return { kind: 'item_tax', manual: true };
  const edit =
    /^(?:change|update|set|edit) (?:(?:the )?tax (?:on|for) (.+?)|(.+?) tax|tax|(.+?)) (?:to|at) (\d+(?:\.\d+)?)\s*(?:%|percent)( tax)?$/.exec(
      text
    );
  const amend = /^(?:make it|actually,?) (\d+(?:\.\d+)?)\s*(?:%|percent) tax(?: instead)?$/.exec(
    text
  );
  if (!amend && (!edit || (edit[3] && !edit[5]))) return null;
  const ref = edit?.[1] || edit?.[2] || edit?.[3];
  if (ref && /^(?:default|outlet|shop|branch|sales|gst|our|my|all|every)\b/.test(ref)) return null;
  return {
    kind: 'item_tax',
    rate: amend?.[1] ?? edit[4],
    target:
      ref && !/^(?:it|its|this|this item|this product|the item|the product|the)$/.test(ref)
        ? ref
        : null,
  };
}

function pendingRate(req, last) {
  if (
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

async function resume(req, question) {
  if (!req.body.conversation_id || req.body.checkout_draft) return null;
  const text = require('./ai-assist-request-prefix').conversationalBody(question);
  const rate =
    /^(?:(?:use|make it|actually,?) )?(\d+(?:\.\d+)?)\s*(?:%|percent)(?: tax)?(?: instead)?$/.exec(
      text
    );
  if (!rate && !/^tax .{1,50}$/.test(text)) return null;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const pending = pendingRate(req, last);
  if (!pending) return null;
  const name = pending.names.find((n) => 'tax ' + n.toLowerCase() === text);
  if (!rate && !name) return null;
  return { kind: 'item_tax', rate: rate?.[1] ?? name, retryItem: pending.itemId };
}

async function propose(req, db, question, op, { scope, itemTax, usableItemTax }) {
  const last =
    !op.target && req.body.conversation_id
      ? await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true })
      : null;
  const branchId = String(scope.branch_id);
  let id;
  const pending = pendingRate(req, last);
  if (op.retryItem) id = pending?.itemId === op.retryItem ? pending.itemId : null;
  else if (pending) id = pending.itemId;
  else if (last?.intent === 'price_estimate') {
    // Bind only the last single-product quote, never a checkout draft or a
    // row selected by position from a multi-product basket.
    const lines = last.basket_context;
    if (
      last.scope?.branch_id === branchId &&
      !last.checkout_draft_active &&
      !req.body.checkout_draft &&
      Array.isArray(lines) &&
      lines.length === 1
    )
      id = lines[0]?.id;
  } else if (last?.catalog_branch === branchId) {
    // Edit cancels the old approval before sending the revised request.
    // Only recover the product. Re-read its live fields and issue a new review.
    if (
      last.intent === 'catalog_review' &&
      last.catalog_kind === 'item_tax' &&
      typeof req.body.conversation_id === 'string' &&
      /^[a-f0-9]{24}$/i.test(req.body.conversation_id) &&
      /^[a-f0-9]{24}$/i.test(last.proposal)
    ) {
      const cancelled = await db.collection('assist_proposals').findOne(
        {
          _id: new ObjectId(last.proposal),
          session: access.session(req),
          'op.kind': 'item_tax',
          state: 'cancelled',
          expires: { $gt: new Date() },
        },
        { projection: { itemId: 1, conversation_id: 1 } }
      );
      if (cancelled?.conversation_id === req.body.conversation_id) id = String(cancelled.itemId);
    } else if (last.intent === 'item_availability') id = last.catalogTargetId;
    else if (
      ['catalog_saved', 'catalog_existing'].includes(last.intent) &&
      ['create', 'price', 'item_tax'].includes(last.catalog_kind)
    )
      id = last.itemId;
  }
  const selector = op.target
    ? { name: op.target }
    : typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)
      ? { _id: new ObjectId(id) }
      : null;
  const items = selector
    ? await db
        .collection('items')
        .find({
          ...scope,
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
  const rates = await itemTax(db, req, op.rate);
  if (rates.length !== 1 || !usableItemTax(rates[0]) || !Array.isArray(rates[0].tax_fields ?? [])) {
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
  if (String(rate._id) === String(item.tax_id) && item.tax === Number(rate.rate))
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
    ...scope,
    ...activeCatalog(),
    ...(await require('./demo-data').filter(req.tenantContext)),
    _id: itemId,
  };
  const saved = () =>
    items.findOne({ ...match, ...after, tax_revision: _id, tax_type: before.tax_type });
  if (row.state === 'pending') {
    const rates = await itemTax(db, req, op.rate);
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
    answer: before.name + ' now uses ' + after.tax + '% tax (' + before.tax_type + ').',
  };
  try {
    await new ItemService().repository.logItemChanges(
      { _id: itemId, name: before.name, branch_id: scope.branch_id },
      { tax: before.tax, tax_name: before.tax_name },
      { tax: after.tax, tax_name: after.tax_name },
      { userName: req.user.username, userId: req.user._id },
      'Edit',
      undefined,
      // Tax name and rate have separate history rows. Reuse the repository's
      // per-field retry keys so recovery cannot duplicate either entry.
      { importStamp: 'item-tax-' + _id, at: row.appliedAt ?? verified.updated_date }
    );
  } catch {
    data.answer += ' The item history entry could not be recorded.';
  }
  return completeReview(req, rows, filter, row, data, {
    kind: op.kind,
    proposal: String(_id),
    itemId: String(itemId),
    previous_tax: before.tax,
    tax: after.tax,
    automatic: false,
  });
}
module.exports = { parse, resume, propose, confirm };
