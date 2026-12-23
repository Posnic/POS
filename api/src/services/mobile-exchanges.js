'use strict';
const mobile = require('./mobile-pos');
const { fail } = mobile;
// Generate the replacement identity on the server and validate it through the normal
// catalogue, tax and sale permission checks before the original return is posted.
async function prepare(req, entry, review, replacement) {
  const { snapshotVersion, lines, total, tax } = replacement || {};
  if (
    !Array.isArray(lines) ||
    !lines.length ||
    lines.length > 500 ||
    lines.some((l) => !l?.itemId || l.adjustment || l.snapshotVersion)
  )
    fail('Choose replacement items from the current catalogue.', 400);
  const c = await mobile.context(req);
  const id = 'exchange_' + String(review);
  const sale = {
    id,
    receipt: 'EX-' + String(review),
    createdAt: new Date().toISOString(),
    training: false,
    shopId: c.shopId,
    branchId: String(c.branchId),
    staffId: String(c.userId),
    currency: entry.sale.currency,
    snapshotVersion,
    cart: {
      id,
      lines: lines.map(
        ({ itemId, name, price, quantity, taxBps, taxInclusive, picks, quantityScale }, i) => ({
          id: id + '_' + i,
          itemId,
          name,
          price,
          quantity,
          taxBps,
          taxInclusive,
          ...(picks ? { picks } : {}),
          ...(quantityScale ? { quantityScale } : {}),
        })
      ),
    },
    total,
    tax,
    payment: { method: 'cash', received: total, change: 0 },
  };
  const request = Object.create(req);
  request.body = { sale, idempotencyKey: id };
  const intent = await mobile.ingest(request, { prepareExchange: true });
  intent.exchangeFor = entry.sale.receipt;
  return intent;
}
function describe(intent) {
  return {
    receipt: intent.sale.receipt,
    total: intent.sale.total,
    items: intent.lines.map((l) => ({ name: l.name, quantity: l.quantity })),
  };
}
// A retry after losing a response resumes the same journal and stock markers.
async function post(req, row, deps) {
  const db = req.db.collection('mobile_return_reviews');
  const journal = req.db.collection('mobile_sales');
  const intent = row.replacement;
  const c = await mobile.context(req);
  const criteria = { _id: row._id, state: 'exchanging' };
  const claim = await db.updateOne(
    { ...criteria, $or: [{ lease: { $exists: false } }, { lease: { $lt: new Date() } }] },
    { $set: { lease: new Date(Date.now() + 120000) } }
  );
  if (!claim.modifiedCount) fail('Exchange already in progress.', 409);
  try {
    await journal.updateOne(
      { _id: intent._id },
      { $setOnInsert: { ...intent, exchangeReturn: row.outcome.returnId } },
      { upsert: true }
    );
    const existing = await journal.findOne({ _id: intent._id });
    if (String(existing.serverId) !== String(intent.serverId) || existing.digest !== intent.digest)
      fail('Check the replacement receipt at the till.', 409);
    if (existing.state !== 'complete') await mobile.finish(req.db, existing, c, deps);
    const next = row.transfer?.digital ? 'settling' : 'complete';
    await db.updateOne(criteria, { $set: { state: next }, $unset: { lease: 1, replacement: 1 } });
    return next === 'settling'
      ? require('./mobile-digital-refunds').settle(req, row, deps)
      : row.outcome;
  } catch (error) {
    await db.updateOne(criteria, { $unset: { lease: 1 } });
    throw error;
  }
}
module.exports = { prepare, describe, post };
