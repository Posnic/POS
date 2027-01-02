'use strict';
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const Base = require('../models/base.model');
const ItemRepository = require('../repositories/item.repository');
const write = require('../utils/write-stock-movement');
const { activeCatalog } = require('./ask-posnic-catalog');
const { moduleAccessAllowed } = require('../utils/access-resolver');

function fail(message, statusCode = 409) {
  throw Object.assign(new Error(message), { statusCode });
}

async function scope(db, ctx, options) {
  const active = {
    license: ctx.license,
    isActive: { $ne: false },
    del_status: { $nin: [1, '1', true] },
    status: { $nin: ['inactive', 'suspended', 'pending', 'deleted'] },
  };
  const user = await db.collection('users').findOne({ ...active, _id: ctx.userId }, options);
  if (
    !user ||
    !['read', 'write'].every((v) => moduleAccessAllowed(user, 'item', v)) ||
    user.access?.item?.write === false
  )
    fail('Inventory access has changed.', 403);
  const ids = (user.branch_access || []).map((b) => new ObjectId(String(b.branch_id)));
  const branches = await db
    .collection('branches')
    .find({ ...active, _id: { $in: ids } }, options)
    .toArray();
  if (!branches.some((b) => b._id.equals(ctx.branch))) fail('Current branch unavailable.', 403);
  return branches;
}

function resolveBranches(ctx, branches, order) {
  function branch(name) {
    const hits = branches.filter((b) =>
      [b.branch_name, b.price_code].some((v) => v && v.toLowerCase() === name.toLowerCase())
    );
    if (hits.length !== 1) fail('Use the exact names of two assigned branches.');
    if (hits[0].stock_management_log === false) fail('Both branches need stock logging enabled.');
    return hits[0];
  }
  const from = branch(order.from),
    to = branch(order.to);
  if (!from._id.equals(ctx.branch) || from._id.equals(to._id))
    fail('Start in the sending branch and select a different destination.');
  return { from, to };
}

// The advice report and the approval path must agree on eligible balances.
function transferable(p, branchId) {
  return !(
    !p.itemid ||
    !p.unit ||
    !p.name ||
    p.track_inventory !== true ||
    p.branch_access?.length > 1 ||
    (p.branch_id && String(p.branch_id) !== String(branchId)) ||
    p.demo_pack !== undefined ||
    p.batch_number ||
    p.items_expiry_date ||
    p.expiry_date ||
    p.serial_number ||
    p.pending_stock_journals?.length ||
    !Number.isSafeInteger(p.available_quantity) ||
    p.available_quantity < 0
  );
}

async function resolve(db, ctx, branches, order, options) {
  const { quantity, field, product } = order;
  if (
    !Number.isSafeInteger(quantity) ||
    quantity <= 0 ||
    !['itemid', 'name'].includes(field) ||
    typeof product !== 'string'
  )
    fail('Specify a positive whole quantity and a product.');
  const { from, to } = resolveBranches(ctx, branches, order);
  // Match explicit codes and both legs of the transfer by exact SKU.
  // Only product names support case-insensitive lookup.
  async function lookup(b, key, value) {
    const ids = [b._id, String(b._id)];
    return db
      .collection('items')
      .find(
        {
          license: ctx.license,
          ...activeCatalog(),
          [key]: value,
          $or: [
            { 'branch_access.branch_id': { $in: ids } },
            { 'branch_access.0': { $exists: false }, branch_id: { $in: ids } },
          ],
        },
        {
          ...options,
          collation: key === 'itemid' ? { locale: 'simple' } : { locale: 'en', strength: 2 },
        }
      )
      .limit(2)
      .toArray();
  }
  let literalName = false;
  async function match(b, key, value) {
    let rows = await lookup(b, key, value);
    // A bare reply to "which product?" may be a name or an exact code.
    // Check both again at approval, including newly ambiguous matches.
    if (key === 'name' && order.matchCode) {
      const codes = await lookup(b, 'itemid', value);
      rows = rows.concat(codes.filter((code) => !rows.some((row) => row._id.equals(code._id))));
    }
    // Never silently strip words that identify a different registered item.
    // Recheck this at approval as well as when the preview is first shown.
    if (key === 'name' && order.replyText && (await lookup(b, key, order.replyText)).length)
      fail('The full reply also matches a product name. Specify the exact SKU instead.');
    // A leading unit can be part of a registered name. Keep both readings
    // in the review so a new competing name also invalidates approval.
    if (key === 'name' && order.fullName) {
      const literal = await lookup(b, key, order.fullName);
      if (literal.length) {
        literalName = true;
        rows = rows.concat(literal);
      }
    }
    if (!rows.length && key === 'itemid')
      fail(
        'No exact SKU match in ' +
          b.branch_name +
          '. Check the code, including upper and lower case, at both branches.'
      );
    if (rows.length > 1 && key === 'name')
      fail(
        'Several products match in ' +
          b.branch_name +
          '. Specify the exact SKU instead of the product name.'
      );
    const p = rows[0];
    if (rows.length !== 1 || !transferable(p, b._id))
      fail(
        'Use one active, separately tracked product with a unique SKU and whole stock at each branch.'
      );
    return p;
  }
  const a = await match(from, field, product);
  if (field === 'name') await match(from, 'itemid', a.itemid);
  const b = await match(to, 'itemid', a.itemid);
  if (
    !literalName &&
    order.unit &&
    order.unit.toLowerCase().replace(/s$/, '') !== String(a.unit).toLowerCase().replace(/s$/, '')
  )
    fail('The requested unit differs from the stock unit.');
  const choice = order.recommendation;
  if (
    choice &&
    (String(a._id) !== choice.source ||
      String(b._id) !== choice.destination ||
      String(from._id) !== choice.fromBranch ||
      String(to._id) !== choice.toBranch ||
      a.itemid !== choice.sku ||
      a.unit !== choice.unit ||
      quantity !== choice.quantity)
  )
    fail('The suggested transfer changed. Request fresh recommendations.');
  if (a._id.equals(b._id) || a.unit !== b.unit || a.itemid !== b.itemid || a.name !== b.name)
    fail('Check the product name, SKU and unit at both branches.');
  if (a.available_quantity < quantity)
    fail('The sending branch does not have enough stock. Check the quantity and try again.');
  if (!Number.isSafeInteger(b.available_quantity + quantity))
    fail('Check available stock and transfer quantity.');
  const leg = (p, outlet, delta) => ({
    branch: String(outlet._id),
    outlet: outlet.branch_name,
    item: String(p._id),
    before: p.available_quantity,
    after: p.available_quantity + delta,
  });
  return {
    quantity,
    name: a.name,
    sku: a.itemid,
    unit: a.unit,
    source: leg(a, from, -quantity),
    destination: leg(b, to, quantity),
  };
}

// Read live grants outside the transaction snapshot. A destination can also
// be suspended while both stock movements are being journalled.
async function verifyDestination(db, ctx, plan, verify, order) {
  const branches = await scope(db, ctx, {});
  if (!branches.some((b) => String(b._id) === plan.destination.branch))
    fail('Destination access changed.', 403);
  await verify();
  // Re-resolve the original name or code against live outlet settings.
  // Completed receipts need current access but never move stock again.
  if (order) {
    // Outside the transaction the original balances remain visible. A new
    // matching SKU can be inserted without conflicting with either stock write.
    const current = await resolve(db, ctx, branches, order, {});
    for (const [branch, leg] of [
      [current.source, plan.source],
      [current.destination, plan.destination],
    ]) {
      if (branch.branch !== leg.branch || branch.outlet !== leg.outlet)
        fail('The transfer outlets changed. Check both branches and request a new preview.');
    }
    if (!isDeepStrictEqual(current, plan))
      fail('The balances or products changed. Review the transfer again.');
  }
}

async function preview(ctx, order, verify) {
  const db = await Base.getDb();
  const plan = await resolve(db, ctx, await scope(db, ctx, {}), order, {});
  const drafts = db.collection('stock_transfer_reviews');
  await drafts.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await verifyDestination(db, ctx, plan, verify, order);
  const { insertedId } = await drafts.insertOne({
    ...ctx,
    order,
    plan,
    expires: new Date(Date.now() + 600000),
  });
  return { id: String(insertedId), plan };
}

async function decide(ctx, id, cancel, snapshot, verify, verifyRecommendation) {
  if (!ObjectId.isValid(id)) fail('Invalid transfer.');
  const db = await Base.getDb();
  const drafts = db.collection('stock_transfer_reviews');
  const filter = {
    _id: new ObjectId(id),
    license: ctx.license,
    branch: ctx.branch,
    userId: ctx.userId,
    session: ctx.session,
  };
  if (cancel) {
    await verify();
    const result = await drafts.deleteOne({ ...filter, completed: { $exists: false } });
    if (!result.deletedCount) fail('This transfer is no longer pending.');
    return { cancelled: true };
  }
  return write(async (options) => {
    if (!options.session)
      fail('Transfers require a transactional Cloud database. No stock moved.', 503);
    const branches = await scope(db, ctx, options);
    const draft = await drafts.findOne({ ...filter, expires: { $gt: new Date() } }, options);
    if (!draft || !branches.some((b) => String(b._id) === draft.plan.destination.branch))
      fail('Transfer unavailable. Check access or request a new review.');
    if (snapshot?.version !== 1 || !isDeepStrictEqual(snapshot.plan, draft.plan))
      fail('The transfer preview does not match this approval. Request a fresh review.');
    if (draft.completed) {
      await verifyDestination(db, ctx, draft.plan, verify);
      return { plan: draft.plan, replay: true };
    }
    const plan = await resolve(db, ctx, branches, draft.order, options);
    if (!isDeepStrictEqual(plan, draft.plan))
      fail('The balances or products changed. Review the transfer again.');
    // Check access now, but compare live balances only after claiming the
    // review. A concurrent winner must trigger a transaction retry and replay.
    await verifyDestination(db, ctx, plan, verify);
    const completed = new Date();
    const claim = await drafts.updateOne(
      { ...filter, completed: { $exists: false }, expires: { $gt: completed } },
      { $set: { completed } },
      options
    );
    if (!claim.modifiedCount) fail('Transfer unavailable.');
    // Claim first so a concurrent confirmation resolves to the original receipt.
    // An incoming order can remove the shortage without changing either balance.
    if (draft.order.recommendation) {
      if (!verifyRecommendation || !(await verifyRecommendation(draft.order.recommendation)))
        throw Object.assign(new Error('No stock moved. Ask for a new suggestion.'), {
          statusCode: 409,
          code: 'ASSIST_TRANSFER_CHANGED',
        });
    }
    await new ItemRepository().transferStock(db, plan, id, ctx, options);
    await db
      .collection('stock_transfers')
      .insertOne(
        { _id: filter._id, license: ctx.license, userId: ctx.userId, completed, plan },
        options
      );
    await verifyDestination(db, ctx, plan, verify, draft.order);
    return { plan, replay: false };
  });
}
module.exports = { preview, decide, scope, transferable };
