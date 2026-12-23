'use strict';
const BaseModel = require('../models/base.model');
const demo = require('./demo-data');

// Invoked only by the explicit clean-start confirmation, never by pack replacement
// or an older client which only consented to removing untouched samples.
async function clear(repository, { branchId, licenseId, user }, dependencies = {}) {
  const branch = repository.toObjectId(branchId);
  const license = repository.toObjectId(licenseId);
  if (!branch || !license) throw new Error('Branch and license are required.');
  const scope = {
    branch_id: { $in: [branch, String(branch)] },
    license: { $in: [license, String(license)] },
  };
  const items = await repository.getCollection('items');
  const productScope = {
    demo_pack: { $exists: true },
    'branch_access.branch_id': scope.branch_id,
    license: scope.license,
  };
  const products = await items.find(productScope).toArray();
  // A branch cleanup must not delete a shared product out from under another till.
  if (
    products.some((p) =>
      (p.branch_access || []).some((access) => String(access.branch_id) !== String(branch))
    )
  ) {
    throw new Error(
      'A demo product is shared with another branch. Separate its branch access before cleanup.'
    );
  }
  const ids = products.flatMap((p) => [p._id, String(p._id)]);
  const sales = await repository.getCollection('sales');
  const related = await sales
    .find({
      ...scope,
      $or: [
        demo.seededClause('sales'),
        {
          $or: [
            { 'items.item_id': { $in: ids } },
            { 'items.item': { $in: ids } },
            { 'items.id': { $in: ids } },
          ],
        },
      ],
    })
    .toArray();
  const deleteSales =
    dependencies.deleteSales ||
    ((saleIds, sale) => {
      const SalesRepository = require('../repositories/sale.repository');
      return SalesRepository.deleteSales(saleIds, {
        requireRecycleBackup: !!sale.captain_payment_plan,
        strictCleanup: true,
      });
    });
  let relatedSalesRemoved = 0;
  for (const sale of related) {
    if (sale.demo_cleanup_pending)
      throw new Error('An interrupted demo sale cleanup needs review before retrying.');
    // Existing deletion handles stock, wallet, register references and payment
    // journals. Never hard-delete a mixed sale and leave those effects behind.
    const result = await deleteSales([String(sale._id)], sale);
    if (!result?.status)
      throw new Error(result?.message || 'Could not remove a sale containing demo products.');
    if (await sales.findOne({ ...scope, _id: sale._id }))
      throw new Error('A related sale was not removed. Cleanup stopped.');
    relatedSalesRemoved++;
  }
  // Publish existing deletion tombstones for seeded documents as well. Otherwise
  // another installation can retain rows removed by the legacy hard-delete path.
  const backup =
    dependencies.backup || ((collection, row) => BaseModel.deletedDocumentBackup(collection, row));
  for (const name of ['quotes', 'receivings', 'customers', 'suppliers']) {
    const collection = await repository.getCollection(name);
    for (const row of await collection.find({ ...scope, ...demo.seededClause(name) }).toArray()) {
      const saved = await backup(name, row);
      if (!saved?.status)
        throw new Error('Could not retain the demo deletion record. Cleanup stopped.');
      const deleted = await collection.deleteOne({ ...scope, _id: row._id });
      if (deleted.deletedCount !== 1)
        throw new Error('A demo record changed during cleanup. Refresh and retry.');
    }
  }
  // Keep product identity as a tombstone for historical purchase references.
  const now = new Date();
  const removed = await items.updateMany(
    { ...productScope, del_status: { $nin: [1, '1', true] } },
    {
      $set: {
        del_status: 1,
        deleted_date: now,
        updated_date: now,
        deleted_by: user?.name || user?.username || 'System',
      },
    }
  );
  let categoriesRemoved = 0;
  for (const [name, field] of [
    ['categories', 'category_id'],
    ['unit', 'unit_id'],
  ]) {
    const collection = await repository.getCollection(name);
    for (const row of await collection.find({ ...scope, demo_pack: { $exists: true } }).toArray()) {
      const used = await items.countDocuments({
        license: scope.license,
        [field]: { $in: [row._id, String(row._id)] },
        del_status: { $nin: [1, '1', true] },
      });
      if (used) continue;
      if (!(await backup(name, row))?.status)
        throw new Error('Could not retain the demo deletion record. Cleanup stopped.');
      const deleted = await collection.deleteOne({ ...scope, _id: row._id });
      if (deleted.deletedCount !== 1)
        throw new Error('A demo record changed during cleanup. Refresh and retry.');
      if (name === 'categories') categoriesRemoved++;
    }
  }
  for (const name of ['sales', 'quotes', 'receivings', 'customers', 'suppliers']) {
    if (
      await (
        await repository.getCollection(name)
      ).countDocuments({ ...scope, ...demo.seededClause(name) })
    ) {
      throw new Error('Some demo records could not be removed. Cleanup is incomplete.');
    }
  }
  demo.invalidate(licenseId);
  return {
    status: true,
    removed: removed.modifiedCount || 0,
    categoriesRemoved,
    kept: [],
    relatedSalesRemoved,
    message:
      'Demo products and related sales have been removed, including mixed sales. You can start with your own products.',
  };
}
module.exports = { clear };
