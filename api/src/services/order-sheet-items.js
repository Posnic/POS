'use strict';
const inventory = require('./mobile-inventory');

// Sort across all catalogue pages. Keep the branch and revision returned with
// each item so a downloaded sheet cannot silently target a different shop.
async function orderSheetItems(req, items) {
  const { license, branchId } = await inventory.access(req);
  const categories = await req.db
    .collection('categories')
    .find(
      {
        license,
        branch_id: branchId,
        del_status: { $nin: [1, '1', true] },
        is_deleted: { $ne: true },
      },
      { projection: { name: 1, sort_order: 1 } }
    )
    .toArray();
  const byId = new Map(categories.map((row) => [String(row._id), row]));
  for (const item of items) {
    const category = byId.get(item.categoryId);
    const order = Number(category?.sort_order ?? NaN);
    item.categoryName = String(category?.name ?? '');
    item.categoryOrder = Number.isFinite(order) ? order : 2147483647;
  }
  const sku = new Intl.Collator('en', { numeric: true });
  items.sort(
    (a, b) =>
      a.categoryOrder - b.categoryOrder ||
      a.categoryName.localeCompare(b.categoryName, 'en') ||
      sku.compare(a.sku, b.sku) ||
      a.name.localeCompare(b.name, 'en') ||
      a.id.localeCompare(b.id)
  );
}
module.exports = { orderSheetItems };
