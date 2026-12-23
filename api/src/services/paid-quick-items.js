'use strict';

const { ObjectId } = require('mongodb');
const { createHash } = require('node:crypto');
const { product } = require('../utils/order-line');

// Keep the original instant ID immutable for receipts, returns and price overrides.
// The separate catalogue ID makes retries and concurrent tills converge by name.
async function add(items, scope, source) {
  const name = String(source.name || '')
    .trim()
    .replace(/\s+/gu, ' ');
  const price = Number(source.selling_price);
  if (
    !name ||
    name.length > 150 ||
    /^(quick sale|instant item|custom item|open item)$/i.test(name) ||
    !Number.isFinite(price) ||
    price <= 0
  )
    return;
  const { branchId, license } = scope;
  const key = [license, branchId, name.normalize('NFKC').toLowerCase()].join(':');
  const id = new ObjectId(createHash('sha256').update(key).digest('hex').slice(0, 24));
  const sku = 'Q-' + String(id);
  const escaped = name.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const existing = await items.findOne(
    {
      license,
      item_status: { $ne: 'instant' },
      del_status: { $nin: [1, '1', true] },
      $and: [
        { $or: [{ branch_id: branchId }, { 'branch_access.branch_id': branchId }] },
        { $or: [{ name: new RegExp('^\\s*' + escaped + '\\s*$', 'i') }, { itemid: sku }] },
      ],
    },
    { projection: { _id: 1 } }
  );
  if (existing) return;
  const now = new Date();
  const branchName = scope.branch?.branch_name || '';
  const row = {
    license,
    branch_id: branchId,
    branch_name: branchName,
    branch_access: [{ branch_id: branchId, branch_name: branchName }],
    name,
    itemid: sku,
    barcode_id: '',
    item_status: 'regular',
    unit: 'qty',
    available_quantity: 0,
    track_inventory: false,
    available_for_sale: true,
    isAvailable: true,
    ecommerce: false,
    show_on_menu: false,
    negative_stock: true,
    selling_price: price,
    company_price: 0,
    mrp_price: 0,
    discount_amount: 0,
    discount_percentage: 0,
    tax: Number(source.tax) || 0,
    tax_type: source.tax_type || 'inclusive',
    tax_fields: source.tax_fields || [],
    tax_name: source.tax_name || '',
    ...(source.tax_id ? { tax_id: source.tax_id } : {}),
    created_date: now,
    updated_date: now,
    createdAt: now,
    updatedAt: now,
    creation_origin: require('../utils/item-creation-origin').record('paid_quick_item', scope, now),
  };
  await items.updateOne(
    { _id: id, license, branch_id: branchId },
    { $setOnInsert: row },
    { upsert: true }
  );
}

async function afterPayment(db, scope, lines, mobile = false) {
  if (scope.branch?.sales_save_quick_items !== true || !scope.license || !scope.branchId) return;
  try {
    const items = db.getCollection ? await db.getCollection('items') : db.collection('items');
    if (mobile) {
      for (const line of lines) {
        if (line.itemId || line.saveNamedQuick !== true) continue;
        await add(items, scope, {
          name: line.name,
          selling_price: line.price / 100,
          tax: line.taxBps / 100,
          tax_type: line.taxInclusive ? 'inclusive' : 'exclusive',
        });
      }
      return;
    }
    const ids = (lines || [])
      .filter((line) => !line.return && Number(line.item_quantity ?? line.quantity) > 0)
      .map(product)
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    if (!ids.length) return;
    const sources = await items
      .find({
        _id: { $in: ids },
        license: scope.license,
        'branch_access.branch_id': scope.branchId,
        quick_catalogue_candidate: true,
        item_status: 'instant',
        del_status: { $nin: [1, '1', true] },
      })
      .toArray();
    for (const source of sources) await add(items, scope, source);
  } catch {
    // Catalogue failures must never invite another payment.
    console.warn('[sales] Paid quick item could not be added to Items.');
  }
}
module.exports = { afterPayment };
