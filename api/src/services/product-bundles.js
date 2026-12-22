'use strict';

const { ObjectId } = require('mongodb');
const dashboard = require('../controllers/dashboard.controller');
const drafts = require('./ask-posnic-sale-draft.service');
const { chatLines, spokenNumber } = require('./ai-assist-order-lines');
const { allowed } = require('./ai-assist-operator');

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function scope(req) {
  return {
    license: new ObjectId(req.tenantContext.licenseId),
    branch_id: new ObjectId(req.tenantContext.branchId),
  };
}

function key(name) {
  return name.trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
}

async function review(req, name, text) {
  if (!allowed(req.user, 'item', 'read') || !allowed(req.user, 'item', 'write'))
    fail('Item read and write permissions are required to define a bundle.', 403);
  if (name.length > 100 || !name.trim()) fail('Enter a bundle name of up to 100 characters.');
  const model = await dashboard.ensureContext(req);
  const lines = await chatLines(req, text, { forSale: true, channel: 'pos' });
  let matches;
  try {
    matches = await drafts.resolveItems(model, lines, 'pos');
  } catch (error) {
    fail(error.message);
  }
  if (matches.length < 2) fail('Choose at least two distinct products for the bundle.');
  return matches.map(({ item, qty }) => ({ id: String(item._id), name: item.name, qty }));
}

async function save(req, name, components, proposal, discountPercent, { recover = false } = {}) {
  const catalog = req.db.collection('product_bundles');
  const identity = { ...scope(req), _id: proposal };
  // A committed bundle needs verification only, even if an item has since changed.
  if (recover && (await catalog.findOne(identity, { projection: { _id: 1 } }))) return;
  const lines = components.map((row) => row.qty + ' x @item:' + row.id).join('\n');
  const current = await review(req, name, lines);
  if (JSON.stringify(current) !== JSON.stringify(components))
    fail('A bundle component changed. Review the products again.', 409);
  await catalog.createIndex({ license: 1, branch_id: 1, key: 1 }, { unique: true });
  try {
    const definition = {
      key: key(name),
      name,
      components,
      ...(discountPercent ? { discountPercent } : {}),
      created_by: req.user._id,
      created_at: new Date(),
    };
    if (recover) {
      // A retry may overlap the original writer. Never overwrite a winning definition.
      await catalog.updateOne(identity, { $setOnInsert: definition }, { upsert: true });
    } else {
      await catalog.insertOne({ ...identity, ...definition });
    }
  } catch (error) {
    if (error.code === 11000) {
      if (await catalog.findOne(identity, { projection: { _id: 1 } })) return;
      fail('This outlet already has a bundle with that name.', 409);
    }
    throw error;
  }
}

// A proposal owns the bundle's immutable ID. Never repeat an insert to
// recover a lost acknowledgement or accept another operator's matching name.
async function verifySaved(req, proposal, name, components, discountPercent) {
  const row = await req.db.collection('product_bundles').findOne({
    ...scope(req),
    _id: proposal,
    created_by: req.user._id,
  });
  if (
    !row ||
    row.name !== name ||
    row.key !== key(name) ||
    row.discountPercent !== (discountPercent || undefined) ||
    !require('node:util').isDeepStrictEqual(row.components, components)
  )
    fail(
      'The saved bundle could not be verified. Check the product bundles before trying again.',
      409
    );
}

async function saleLines(req, text) {
  const match =
    /^(?:(\d+|one|two|three|four|five|six|seven|eight|nine)\s+(?:x\s+)?)?bundles?\s+(.+)$/i.exec(
      text.trim()
    );
  if (!match) return null;
  const bundle = await req.db
    .collection('product_bundles')
    .findOne({ ...scope(req), key: key(match[2]) });
  if (!bundle) return null;
  const count = match[1] ? (spokenNumber(match[1]) ?? Number(match[1])) : 1;
  if (!Number.isSafeInteger(count) || count <= 0) fail('Choose a positive bundle quantity.');
  const lines = bundle.components
    .map((row) => {
      const qty = (Math.round(row.qty * 1000) * count) / 1000;
      if (!Number.isFinite(qty) || qty > 100000)
        fail('The requested component quantity is too large.');
      return qty + ' x @item:' + row.id;
    })
    .join('\n');
  if (bundle.discountPercent == null) return { lines };
  if (
    !Number.isFinite(bundle.discountPercent) ||
    bundle.discountPercent <= 0 ||
    bundle.discountPercent >= 100
  )
    fail('Check the saved bundle discount before checkout.', 409);
  return {
    lines,
    offer: { text, id: String(bundle._id), rate: bundle.discountPercent, name: bundle.name, count },
  };
}

async function verifyOffer(req, offer, lines, bill) {
  if (!offer) return;
  const current = await saleLines(req, offer.text);
  if (
    current?.offer?.id !== offer.id ||
    current.offer.rate !== offer.rate ||
    current.lines !== lines ||
    bill.discountPercent !== offer.rate ||
    (offer.name !== undefined &&
      (current.offer.name !== offer.name || current.offer.count !== offer.count))
  )
    fail('Bundle contents or discount changed. Start a new bundle sale.', 409);
  if (bill.lines.some((line) => Number(line.discount_percentage) || Number(line.discount_amount)))
    fail('Bundle offers cannot be combined with product discounts.');
}

module.exports = { review, save, verifySaved, saleLines, verifyOffer };
