'use strict';

const { ObjectId } = require('mongodb');
const { activeCatalog } = require('./ask-posnic-catalog');
const ItemService = require('./item.service');
const platform = require('./ask-posnic-platform.service');
const { policy } = require('../utils/currency');

function parse(text) {
  const command =
    /^(?:(?:please|can you|could you|would you)\s+)*(?:create|add|make|set up)\s+(?:different\s+)?(?:variants?|variations?|sizes?(?:\s+(?:and|&)\s+colou?rs?)?|colou?rs?(?:\s+(?:and|&)\s+sizes?)?)(?:\s+(?:for|of|to)\s+(.+?))?[.!?]?$/i.exec(
      text.trim()
    );
  if (!command) return null;
  // Split before an axis label first so a conjunction between axes
  // never becomes an option or an empty entry in the previous list.
  const parts = (command[1] || '').split(
    /\s*(?:[;,]\s*(?:and\b|&)?|\bin\b|\bwith\b|\band\b|&|\s)\s*(?=(?:sizes?|colou?rs?)\b(?:\s*:|\s+))/i
  );
  let target = parts.shift().trim();
  const sku = /^sku\s+/i.test(target);
  if (/^(?:this|that|the last) (?:product|item)$/i.test(target)) target = '';
  const op = { kind: 'variants', target: target.replace(/^(?:sku|product|item)\s+/i, ''), sku };
  for (const part of parts) {
    const m = /^(sizes?|colou?rs?)(?:\s*:\s*|\s+)(.+)$/i.exec(part);
    if (!m) return null;
    const key = /^s/i.test(m[1]) ? 'sizes' : 'colours';
    if (op[key]) return null;
    op[key] = m[2].split(/\s*(?:,\s*(?:and\b|&)?|\band\b|&|\/)\s*/i).map((v) => v.trim());
  }
  return op;
}

async function resolve(req, db, op, options) {
  const { outlet } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const demo = await require('./demo-data').filter(req.tenantContext);
  const filter = { ...scope, ...demo, ...activeCatalog() };
  const match = op.id
    ? { _id: new ObjectId(op.id) }
    : op.sku
      ? { itemid: op.target }
      : { $or: [{ itemid: op.target }, { name: op.target }] };
  const results = await db
    .collection('items')
    .find({ $and: [filter, match] }, options)
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (results.length !== 1)
    throw Object.assign(new Error('Choose one active product in this outlet by its exact SKU.'), {
      code: 'VARIANT_SOURCE_REQUIRED',
      statusCode: 400,
    });
  return results[0];
}

async function prepare(req, db, op, options = {}) {
  const { fail, outlet } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches)
    fail('Check catalogue sharing in Items before creating variants.');
  const item = await resolve(req, db, op, options);
  if (
    item.variant_group_id ||
    item.branch_access?.some((b) => String(b.branch_id) !== String(scope.branch_id))
  )
    fail('Use Items to manage existing families and shared products.');
  if (
    item.item_kind === 'service' ||
    item.item_weight_machine_based ||
    item.selling_units?.length ||
    item.open_price ||
    item.is_bundle ||
    item.serial_number_enabled ||
    item.batch_enabled ||
    item.selling_price_hold_until ||
    !item.name ||
    !(Number(item.selling_price) > 0) ||
    !Number.isFinite(Number(item.selling_price))
  )
    fail('Use Items to review special stock or pricing settings before creating variants.');
  const { currencyCode, currencyDigits } = policy(branch);
  const sizes = op.sizes || [],
    colours = op.colours || [];
  for (const values of [sizes, colours]) {
    if (
      values.some(
        (v) =>
          !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._-]{0,29}$/u.test(v) ||
          /\b(?:price|discount|tax|stock|cost|except|only|each|quantity|qty|with|at|for)\b/i.test(v)
      )
    )
      fail('Use short size and colour names. Review stock and price changes separately.');
    if (new Set(values.map((v) => v.toLowerCase())).size !== values.length)
      fail('Remove repeated sizes or colours.');
  }
  const count = (sizes.length || 1) * (colours.length || 1);
  if (count < 2 || count > 50) fail('Choose between 2 and 50 distinct combinations.');
  const axis = [sizes.length ? 'Size' : '', colours.length ? 'Colour' : '']
    .filter(Boolean)
    .join(' / ');
  const changes = [];
  for (const size of sizes.length ? sizes : [''])
    for (const colour of colours.length ? colours : ['']) {
      const value = [size, colour].filter(Boolean).join(' / ');
      changes.push({ variant_value: value, name: item.name + ' - ' + value });
    }
  const clash = await db.collection('items').findOne(
    {
      ...scope,
      del_status: { $nin: [true, 1, '1'] },
      $or: [{ variant_parent_name: item.name }, { name: { $in: changes.map((c) => c.name) } }],
    },
    { ...options, collation: { locale: 'en', strength: 2 }, projection: { _id: 1 } }
  );
  if (clash)
    fail('This family or a proposed product already exists. Review variants in Items.', 409);
  const base = {
    inventory:
      branch.item_stock_default === 'track_quantities' ||
      (branch.item_stock_default !== 'always_available' && item.track_inventory === true),
    available_quantity: 0,
    selling_price: Number(item.selling_price),
  };
  for (const field of [
    'unit',
    'unit_id',
    'purchase_unit',
    'conversion_factor',
    'category_id',
    'category_name',
    'supplier_id',
    'supplier_name',
    'tax',
    'tax_id',
    'tax_method',
    'tax_type',
    'tax_name',
    'discount_amount',
    'discount_percentage',
    'company_price',
    'mrp_price',
  ]) {
    if (item[field] != null) base[field] = item[field];
  }
  if (item.tax_id && ObjectId.isValid(String(item.tax_id))) {
    const tax = await db.collection('grouptax').findOne(
      {
        ...scope,
        _id: new ObjectId(String(item.tax_id)),
        is_deleted: { $ne: true },
        del_status: { $nin: [1, '1', true] },
      },
      options
    );
    if (!tax || Number(tax.rate) !== Number(item.tax))
      fail('Review the source tax rate in Items before creating variants.', 409);
    base.tax_fields = tax.tax_fields || [];
  }
  if (item.hsncode) base.hsn_code = item.hsncode;
  if (item.hsndescription) base.hsn_description = item.hsndescription;
  return {
    source: item._id,
    sku: item.itemid ?? null,
    parent: item.name,
    branch: branch.branch_name,
    currencyCode,
    currencyDigits,
    base,
    changes,
    axis,
  };
}

function preview(op, plan) {
  return {
    answer:
      'Create ' +
      plan.changes.length +
      ' variants of ' +
      plan.parent +
      ' at ' +
      plan.branch +
      '? Each gets a new SKU and zero opening stock. The original product and its stock stay unchanged. Price, cost, discount and tax settings carry over.',
    presentation: {
      version: 1,
      title: plan.parent + ' · ' + plan.axis,
      layout: 'variants',
      paginate: true,
      columns: ['Variant', 'Price (' + plan.currencyCode + ')', 'Opening stock'],
      rows: plan.changes.map((c) => [
        c.variant_value,
        plan.base.selling_price.toFixed(plan.currencyDigits),
        0,
      ]),
    },
  };
}

async function confirm(req, db, filter, row) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req),
    rows = db.collection('assist_proposals'),
    plan = row.plan;
  await rows.createIndex(
    { license: 1, branch_id: 1, 'plan.parent': 1 },
    {
      unique: true,
      name: 'assist_family_in_progress',
      collation: { locale: 'en', strength: 2 },
      partialFilterExpression: { state: 'executing', 'op.kind': 'variants' },
    }
  );
  const { withWriteLock } = require('../utils/item-barcodes');
  if (db.client.topology?.description?.type === 'Single')
    return writeFamily(req, db, filter, row, {});
  const transaction = require('../utils/write-stock-movement');
  try {
    const data = await withWriteLock({ licenseId: scope.license }, () =>
      transaction((options) => {
        if (!options.session)
          fail('Waiting for the database to reconnect. Try the approval again.', 503);
        return writeFamily(req, db, filter, row, options);
      })
    );
    try {
      require('../sync/nudge').nudgeSyncAgent();
    } catch {
      /* latency hint only */
    }
    return data;
  } catch (error) {
    if (error.invalidateFamily)
      await rows.updateOne({ ...filter, state: 'pending' }, { $set: { state: 'invalidated' } });
    throw error;
  }
}

async function writeFamily(req, db, filter, row, options) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req),
    rows = db.collection('assist_proposals'),
    plan = row.plan;
  const { session } = options;
  let result;
  try {
    result = await rows.updateOne(
      { ...filter, expires: { $gt: new Date() }, state: 'pending' },
      { $set: { ...scope, state: 'executing' } },
      options
    );
  } catch (error) {
    if (error.code === 11000) fail('Another operator is creating this family. Check Items.', 409);
    throw error;
  }
  if (!result.modifiedCount) {
    const prior = await rows.findOne({ ...filter, state: 'done' }, options);
    if (prior) return prior.result;
    fail('This family is already being processed. Check Items.', 409);
  }
  const executing = { _id: row._id, state: 'executing', session: filter.session };
  try {
    const latest = await prepare(req, db, row.op, options);
    if (JSON.stringify(latest) !== JSON.stringify(plan))
      fail('The original product changed. Review variants again.', 409);
  } catch (error) {
    if (!session) await rows.updateOne(executing, { $set: { state: 'invalidated' } });
    else if (error.statusCode === 409) error.invalidateFamily = true;
    throw error;
  }
  const service = new ItemService();
  const saved = await service.createItemFamily({
    familyTransaction: session ? { db, session } : undefined,
    branchId: scope.branch_id,
    licenseId: scope.license,
    user: req.user,
    data: {
      variant_parent_name: plan.parent,
      variant_axis: plan.axis,
      items: plan.changes.map((c) => ({ ...plan.base, ...c })),
    },
  });
  if (!saved.status) {
    if (!session) await rows.updateOne(executing, { $set: { state: 'invalidated' } });
    throw Object.assign(
      new Error('The family could not be completed. Check Items before trying again.'),
      { statusCode: 409, invalidateFamily: true }
    );
  }
  const group = saved.data.variant_group_id;
  const created = await db
    .collection('items')
    .find({ ...scope, variant_group_id: new ObjectId(group) }, options)
    .toArray();
  const byValue = new Map(created.map((item) => [item.variant_value, item]));
  if (
    created.length !== plan.changes.length ||
    new Set(created.map((c) => c.itemid)).size !== created.length ||
    !plan.changes.every((c) => {
      const actual = byValue.get(c.variant_value);
      return (
        actual?.name === c.name &&
        actual.available_quantity === 0 &&
        actual.selling_price === plan.base.selling_price &&
        actual.track_inventory === plan.base.inventory &&
        actual.unit === (plan.base.unit || 'qty') &&
        actual.itemid &&
        !actual.barcode_id &&
        ['tax', 'company_price', 'mrp_price', 'discount_amount', 'discount_percentage'].every(
          (key) => Number(actual[key]) === Number(plan.base[key] ?? 0)
        ) &&
        String(actual.category_id || '') === String(plan.base.category_id || '') &&
        saved.data.created.includes(String(actual._id))
      );
    })
  )
    fail('Could not verify every variant. Check Items before trying again.', 409);
  const data = {
    intent: 'catalog_saved',
    catalog_kind: 'variants',
    catalog_branch: String(scope.branch_id),
    group,
    answer:
      'Created ' + created.length + ' variants of ' + plan.parent + ' with zero opening stock.',
    presentation: {
      version: 1,
      title: 'New variants',
      layout: 'variants',
      paginate: true,
      columns: ['Product', 'SKU', 'Stock'],
      rows: created.map((c) => [c.name, c.itemid, 0]),
      itemIds: created.map((c) => String(c._id)),
    },
  };
  await platform.audit(
    req,
    'assist_action_completed',
    {
      proposal: String(row._id),
      kind: 'variants',
      source: String(plan.source),
      group,
      created: saved.data.created,
    },
    session
  );
  await platform.saveMessage(req, row.conversation_id, 'assistant', data, session);
  const finished = await rows.updateOne(
    executing,
    { $set: { state: 'done', result: data } },
    options
  );
  if (!finished.modifiedCount) fail('Unable to verify this family approval. Check Items.', 409);
  return data;
}
module.exports = { parse, review: prepare, preview, confirm };
