'use strict';
const accountAuthority = require('../utils/account-authority');
const inventoryEnabled = require('../utils/mobile-inventory-policy');

// Inventory uses the existing item balance and stocklogs. The effect marker is
// written atomically with the balance, so a retry cannot apply a line twice.
const { ObjectId } = require('mongodb');
const mobile = require('./mobile-pos');
const identifiers = require('../utils/item-barcodes');
const { withBranchScope } = require('./branch-scope');
const modes = ['count', 'receive', 'damage', 'loss'];
const maxLines = 200;
const milli = (v) => Math.round(Number(v) * 1000);
const oid = (v) => {
  if (typeof v !== 'string' || !/^[a-f0-9]{24}$/i.test(v))
    mobile.fail('Invalid item identity.', 400);
  return new ObjectId(v);
};
const revision = (row) =>
  mobile.hash(
    mobile.canonical({
      quantity: row.available_quantity ?? 0,
      updated: row.updated_date ?? null,
      effects: row.mobile_effects || {},
      inventory: row.inventory_effects || {},
    })
  );
const wall = (c) => ({ license: c.license, branch_id: c.branchId });
async function access(req, write = false) {
  const c = await mobile.context(req, Boolean(req.handsetDevice));
  if (req.handsetDevice && !inventoryEnabled(c.branch))
    mobile.fail('Enable mobile inventory in Core Settings → Inventory → Mobile inventory.', 403);
  if (write && req.handsetDevice) {
    const scope = req.body?.scope;
    if (
      !scope ||
      scope.shopId !== c.shopId ||
      scope.branchId !== String(c.branchId) ||
      scope.staffId !== String(c.userId)
    )
      mobile.fail('Inventory request belongs to another signed-in shop or staff member.', 409);
  }
  if (
    !mobile.allowed(req.user, 'item', 'read') ||
    (write && !mobile.allowed(req.user, 'item', 'write'))
  )
    mobile.fail('Inventory access is required.', 403);
  return c;
}
function permissions(req, c) {
  return {
    read: mobile.allowed(req.user, 'item', 'read'),
    write: mobile.allowed(req.user, 'item', 'write'),
    approvalActions: (c.branch.inventory_policy?.approvalActions || []).filter((v) =>
      modes.includes(v)
    ),
  };
}
function item(row) {
  const quantity = milli(row.available_quantity || 0);
  return {
    ...mobile.mapItem(row, { decimal: true }),
    unit: String(row.unit || ''),
    tracked: row.track_inventory === true || row.track_inventory === 'true',
    quantity: Number.isSafeInteger(quantity) ? quantity : null,
    revision: revision(row),
    categoryId: String(row.category_id || ''),
    supplierId: String(row.supplier_id || ''),
    supplierName: String(row.supplier_name || ''),
    sku: String(row.sku || row.item_code || row.itemid || ''),
    availableForSale: row.available_for_sale !== false,
    availabilityRevision: row.availability_revision || '',
    minimum: Number(row.reorder_point || 0),
    expires: row.items_expiry_date || null,
  };
}
// Separate from the stock revision so a sale does not invalidate a name edit.
function detailsRevision(row) {
  return mobile.hash(
    mobile.canonical({
      name: row.name ?? null,
      legacy: row.item_name ?? null,
      sku: row.sku ?? null,
      itemid: row.itemid ?? null,
      itemCode: row.item_code ?? null,
      barcode: row.barcode_id ?? null,
      aliases: row.barcodes ?? null,
      category: String(row.category_id || ''),
      categoryName: row.category_name ?? null,
      supplier: String(row.supplier_id || ''),
      supplierName: row.supplier_name ?? null,
    })
  );
}
function catalogueItem(req, row) {
  const result = item(row);
  if (!mobile.allowed(req.user, 'supplier', 'read')) {
    result.supplierId = '';
    result.supplierName = '';
  }
  if (mobile.allowed(req.user, 'item', 'write')) {
    result.detailsRevision = detailsRevision(row);
    result.editIdentifiers = true;
    result.editCategory = mobile.allowed(req.user, 'category', 'read');
  }
  return result;
}
async function editDetails(req) {
  const c = await access(req, true);
  const body = req.body || {};
  const { scope, name, sku, barcode, supplierId, categoryId, detailsRevision: expected } = body;
  if (
    !scope ||
    scope.shopId !== c.shopId ||
    scope.branchId !== String(c.branchId) ||
    scope.staffId !== String(c.userId)
  )
    mobile.fail('Refresh your shop and try again.', 409);
  if (
    Object.keys(body).some(
      (k) =>
        ![
          'scope',
          'name',
          'sku',
          'barcode',
          'supplierId',
          'categoryId',
          'detailsRevision',
        ].includes(k)
    ) ||
    [name, supplierId, categoryId, sku, barcode].every((v) => v === undefined) ||
    typeof expected !== 'string'
  )
    mobile.fail('Invalid item edit.', 400);
  return identifiers.withWriteLock({ licenseId: c.license }, async () => {
    const live = { is_deleted: { $ne: true }, del_status: { $nin: [1, '1', true] } };
    const items = req.db.collection('items');
    const filter = {
      ...wall(c),
      ...live,
      item_status: { $ne: 'instant' },
      _id: oid(req.params.id),
    };
    const row = await items.findOne(filter);
    if (!row) mobile.fail('Item not found in this branch.', 409);
    if (detailsRevision(row) !== expected)
      mobile.fail('Item changed. Refresh before editing.', 409);
    const changes = {};
    const branches = new Set([
      c.branchId,
      ...(row.branch_access || []).map((b) => b.branch_id).filter(Boolean),
    ]);
    for (const [field, value, max] of [
      ['sku', sku, 80],
      ['barcode', barcode, 128],
    ]) {
      if (value === undefined) continue;
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.trim().length > max ||
        [...value].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
      )
        mobile.fail(field === 'sku' ? 'Enter a valid item code.' : 'Enter a valid barcode.', 400);
      const code = value.trim();
      for (const branchId of branches) {
        const variants = [code];
        if (Number.isSafeInteger(Number(code)) && String(Number(code)) === code)
          variants.push(Number(code));
        if (field === 'barcode') {
          if (
            await identifiers.findConflict(items, variants, {
              licenseId: c.license,
              branchId,
              selfId: row._id,
            })
          )
            mobile.fail('Barcode already used. Choose a different barcode.', 422);
        } else if (
          await items.findOne({
            license: c.license,
            ...live,
            _id: { $ne: row._id },
            $and: [identifiers.branchScope(branchId)],
            $or: ['itemid', 'sku', 'item_code'].map((key) => ({ [key]: { $in: variants } })),
          })
        )
          mobile.fail('Item code already used. Choose a different code.', 422);
      }
      if (field === 'sku') {
        changes.sku = changes.itemid = code;
        if (row.item_code !== undefined) changes.item_code = code;
      } else {
        changes.barcode_id = code;
        changes.barcodes = [
          code,
          ...identifiers
            .codes(row)
            .filter((v) => v !== identifiers.normalize(row.barcode_id) && v !== code),
        ];
      }
    }
    if (name !== undefined) {
      if (
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 160 ||
        [...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
      )
        mobile.fail('Enter a valid item name.', 400);
      changes.name = name.trim();
      if (row.item_name !== undefined) changes.item_name = changes.name;
    }
    if (categoryId !== undefined) {
      if (!mobile.allowed(req.user, 'category', 'read'))
        mobile.fail('Category access required.', 403);
      if (typeof categoryId !== 'string' || !/^[a-f0-9]{24}$/i.test(categoryId))
        mobile.fail('Choose a category.', 400);
      const category = await req.db.collection('categories').findOne({
        ...withBranchScope({ license: c.license }, c.branchId),
        ...live,
        _id: oid(categoryId),
        status: { $nin: ['inactive', false, 0, '0'] },
      });
      if (!category || !(category.name || category.category_name))
        mobile.fail('Choose an active category in this branch.', 409);
      changes.category_id = category._id;
      changes.category_name = category.name || category.category_name;
    }
    if (supplierId !== undefined) {
      if (!mobile.allowed(req.user, 'supplier', 'read'))
        mobile.fail('Supplier access required.', 403);
      const supplier = await req.db.collection('suppliers').findOne({
        ...withBranchScope({ license: c.license }, c.branchId),
        ...live,
        _id: oid(supplierId),
        status: { $nin: ['inactive', false, 0, '0'] },
      });
      if (!supplier) mobile.fail('Choose an active supplier in this branch.', 409);
      changes.supplier_id = supplier._id;
      changes.supplier_name = supplier.name || supplier.supplier_name || '';
    }
    // Compare the exact fields read. Never replace the item or rewrite its balance.
    const fresh = await items.findOneAndUpdate(
      {
        ...filter,
        sku: row.sku ?? null,
        itemid: row.itemid ?? null,
        item_code: row.item_code ?? null,
        barcode_id: row.barcode_id ?? null,
        barcodes: row.barcodes ?? null,
        branch_access: row.branch_access ?? null,
        updated_date: row.updated_date ?? null,
        available_quantity: row.available_quantity ?? null,
        inventory_effects: row.inventory_effects ?? null,
        mobile_effects: row.mobile_effects ?? null,
        name: row.name ?? null,
        item_name: row.item_name ?? null,
        category_id: row.category_id ?? null,
        category_name: row.category_name ?? null,
        supplier_id: row.supplier_id ?? null,
        supplier_name: row.supplier_name ?? null,
      },
      {
        $set: { ...changes, updated_by: String(req.user.username || req.user.name || c.userId) },
        $currentDate: { updated_date: true },
      },
      { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!fresh) mobile.fail('Item changed. Refresh before editing.', 409);
    require('../sync/outbox').enqueue({
      collection: 'items',
      documentId: row._id,
      reason: 'inventory',
    });

    return {
      shopId: c.shopId,
      branchId: String(c.branchId),
      staffId: String(c.userId),
      previousRevision: revision(row),
      item: catalogueItem(req, fresh),
    };
  });
}
async function catalogue(req) {
  const c = await access(req);
  const kind = req.query?.kind || 'items';
  if (!['items', 'categories', 'suppliers'].includes(kind)) mobile.fail('Invalid catalogue.', 400);
  if (kind === 'suppliers' && !mobile.allowed(req.user, 'supplier', 'read'))
    mobile.fail('Supplier access is required.', 403);
  const filter =
    kind === 'items'
      ? { ...wall(c), item_status: { $ne: 'instant' } }
      : withBranchScope({ license: c.license }, c.branchId);
  filter.is_deleted = { $ne: true };
  filter.del_status = { $nin: [1, '1', true] };
  if (req.query?.after) filter._id = { $gt: oid(req.query.after) };
  const q = String(req.query?.q || '')
    .trim()
    .slice(0, 100);
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { itemid: { $regex: escaped, $options: 'i' } },
      { name: { $regex: escaped, $options: 'i' } },
      ...(kind === 'categories' ? [{ category_name: { $regex: escaped, $options: 'i' } }] : []),
      ...(kind === 'suppliers' ? [{ supplier_name: { $regex: escaped, $options: 'i' } }] : []),
      ...(kind === 'items' ? [{ stock_locations: { $regex: escaped, $options: 'i' } }] : []),
      { barcode_id: q },
      { barcodes: q },
      { plu_code: q },
      { sku: q },
      { item_code: q },
    ];
  }
  if (kind === 'items' && req.query?.category) filter.category_id = oid(req.query.category);
  if (kind === 'items' && req.query?.tracked === 'true')
    filter.track_inventory = { $in: [true, 'true'] };
  const limit = req.query?.limit === '25' ? 25 : 200;
  if (kind === 'items' && req.query?.barcode) {
    const barcode = String(req.query.barcode).trim().slice(0, 512);
    filter.$or = [{ barcode_id: barcode }, { barcodes: barcode }];
  }
  const projection =
    kind === 'items'
      ? undefined
      : { name: 1, category_name: 1, supplier_name: 1, status: 1, sort_order: 1 };
  const rows = await req.db
    .collection(kind)
    .find(filter, { projection })
    .sort({ _id: 1 })
    .limit(limit + 1)
    .toArray();
  const page = rows.slice(0, limit);
  return {
    shopId: c.shopId,
    branchId: String(c.branchId),
    staffId: String(c.userId),
    permissions: permissions(req, c),
    asOf: new Date().toISOString(),
    rows:
      kind === 'items'
        ? page.map((r) => catalogueItem(req, r))
        : page.map((r) => ({
            id: String(r._id),
            name: String(r.name || r.category_name || r.supplier_name || ''),
            active: !['inactive', false, 0, '0'].includes(r.status),
            sortOrder: Number(r.sort_order) || 0,
          })),
    next: rows.length > limit ? String(page.at(-1)._id) : null,
  };
}
async function history(req) {
  const c = await access(req);
  const itemId = oid(req.params?.id);
  const product = await req.db.collection('items').findOne({ _id: itemId, ...wall(c) });
  if (!product) mobile.fail('Item not found in this branch.', 404);
  const filter = { ...wall(c), view_item_id: itemId, is_deleted: { $ne: true } };
  if (req.query?.before) {
    const [date, id] = String(req.query.before).split('|');
    const at = new Date(date);
    if (!Number.isFinite(+at)) mobile.fail('Invalid history cursor.', 400);
    filter.$or = [{ created_date: { $lt: at } }, { created_date: at, _id: { $lt: oid(id) } }];
  }
  const rows = await req.db
    .collection('stocklogs')
    .find(filter)
    .sort({ created_date: -1, _id: -1 })
    .limit(51)
    .toArray();
  const page = rows.slice(0, 50);
  const canReadSales = mobile.allowed(req.user, 'sales', 'read');
  const staffLabel = req.user.name || req.user.username;
  // Older sale logs store a staff ID. Resolve only the signed-in user here,
  // without changing the original audit record or looking up other accounts.
  return {
    rows: page.map((r) => ({
      id: String(r._id),
      at: r.created_date || r.date || null,
      reason: String(r.process || ''),
      note: String(r.note || (canReadSales && r.process === 'Add Sale' && r.reference) || ''),
      opening: String(r.opening_balance ?? ''),
      closing: String(r.closing_balance ?? ''),
      quantity: String(r.count ?? ''),
      actor: String(
        staffLabel && String(r.changed_by) === String(c.userId) ? staffLabel : r.changed_by || ''
      ),
    })),
    next:
      rows.length > 50
        ? new Date(page.at(-1).created_date).toISOString() + '|' + String(page.at(-1)._id)
        : null,
  };
}
function validate(body, priceOnly = false) {
  if (
    !body ||
    typeof body.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{12,80}$/.test(body.id) ||
    !modes.includes(body.mode)
  )
    mobile.fail('Invalid inventory operation.', 400);
  if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > maxLines)
    mobile.fail('Use between 1 and 200 inventory lines.', 400);
  const seen = new Set();
  for (const line of body.lines) {
    if (!line || typeof line !== 'object') mobile.fail('Invalid inventory line.', 400);
    const itemId = String(oid(line.itemId));
    if (
      seen.has(itemId) ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 0 ||
      line.quantity > 999999999 ||
      (body.mode !== 'count' && line.quantity === 0 && !priceOnly) ||
      (body.mode === 'count' && !/^[a-f0-9]{64}$/.test(line.revision || ''))
    )
      mobile.fail('Invalid or duplicate inventory line.', 400);
    if (
      line.reason !== undefined &&
      (typeof line.reason !== 'string' || !line.reason.trim() || line.reason.length > 500)
    )
      mobile.fail('Enter a reason of 1 to 500 characters for each changed item.', 400);
    seen.add(itemId);
  }
  if (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500)
    mobile.fail('An inventory reason is required.', 400);
  return {
    id: body.id,
    mode: body.mode,
    reason: body.reason.trim(),
    lines: body.lines.map((l) => ({
      itemId: String(oid(l.itemId)),
      quantity: l.quantity,
      reason: l.reason?.trim() || body.reason.trim(),
      ...(body.mode === 'count' ? { revision: l.revision } : {}),
    })),
  };
}
function key(c, user, operation) {
  return mobile.hash([String(c.license), String(c.branchId), String(user), operation].join(':'));
}
function result(doc) {
  return {
    id: doc.clientId,
    operationId: doc._id,
    mode: doc.mode,
    state: doc.state,
    reason: doc.reason,
    createdAt: doc.createdAt,
    actor: doc.actor,
    conflicts: doc.conflicts || [],
    lines: doc.lines.map((l) => ({
      itemId: l.itemId,
      name: l.name,
      quantity: l.quantity,
      expected: l.expected,
      reason: l.reason || doc.reason,
      ...(doc.results?.[l.itemId] || {}),
    })),
    applied: doc.applied || [],
    approvalRequired: doc.approvalRequired,
    cancellation: doc.cancellation || null,
  };
}
// Assist can spend time resolving an item or revalidating the operator.
// Keep stricter approvals from either end of that interval.
async function needsApproval(req, c, mode, assistReview) {
  const original = permissions(req, c).approvalActions.includes(mode);
  if (!assistReview) return original;
  const branch = await req.db
    .collection('branches')
    .findOne(
      { _id: c.branchId, license: c.license },
      { projection: { inventory_policy: 1, isActive: 1, status: 1 } }
    );
  if (
    !branch ||
    branch.isActive === false ||
    ['inactive', 'deleted', 'suspended'].includes(branch.status)
  )
    mobile.fail('Current branch unavailable.', 403);
  return original || permissions(req, { branch }).approvalActions.includes(mode);
}

async function prepare(req, deps = {}) {
  const c = await access(req, true);
  const body = validate(req.body, deps.quickStock?.priceOnly === true);
  if (deps.quickStock) body.quickStock = deps.quickStock;
  const operations = req.db.collection('inventory_operations');
  const operationUser = deps.operationUserId || c.userId;
  const _id = key(c, operationUser, body.id),
    payloadHash = mobile.hash(mobile.canonical(body));
  const old = await operations.findOne({ _id, ...wall(c) });
  if (old) {
    if (old.payloadHash !== payloadHash)
      mobile.fail('This operation identity already has different contents.', 409);
    await deps.verifyAccess?.();
    return result(old);
  }
  const lines = [];
  for (const line of body.lines) {
    const row = await req.db.collection('items').findOne({
      _id: oid(line.itemId),
      ...wall(c),
      is_deleted: { $ne: true },
      del_status: { $nin: [1, '1', true] },
    });
    if (!row || ![true, 'true'].includes(row.track_inventory))
      mobile.fail('Item is unavailable for stock operations.', 409);
    if (
      deps.quickStock &&
      (row.item_kind === 'service' ||
        row.serial_tracking ||
        row.batch_tracking ||
        row.track_serial ||
        row.track_batch ||
        row.variants?.length ||
        row.batch_required ||
        row.serial_required)
    )
      mobile.fail('Use full Inventory for tracked items.', 409);
    const expected = milli(row.available_quantity || 0);
    if (
      !Number.isSafeInteger(expected) ||
      Math.abs(Number(row.available_quantity || 0) * 1000 - expected) > 0.000001
    )
      mobile.fail('Item quantity needs correction on the till.', 409);
    if (body.mode === 'count' && line.revision !== revision(row))
      mobile.fail('Stock changed. Refresh and recount this item.', 409);
    if (![true, 'true', 1, '1'].includes(row.item_weight_machine_based) && line.quantity % 1000)
      mobile.fail('This item requires a whole quantity.', 400);
    if (
      deps.review &&
      (await operations.findOne(
        { ...wall(c), state: 'applying', 'lines.itemId': line.itemId },
        { projection: { _id: 1 } }
      ))
    )
      mobile.fail(
        'A stock change is unfinished. Resume it in Stock Counts before starting another.',
        409
      );
    if (
      deps.review &&
      (deps.review.revision !== revision(row) || deps.review.itemId !== line.itemId)
    )
      mobile.fail('Inventory changed. Review the new balance.', 409);
    lines.push({
      ...line,
      ...(deps.review
        ? { sku: row.itemid, unit: row.unit, branchAccess: row.branch_access ?? null }
        : {}),
      name: String(row.name || ''),
      expected,
      original: row.available_quantity ?? 0,
      originalMissing: row.available_quantity === undefined,
      updated: row.updated_date ?? null,
      stockRevision: row.inventory_revision ?? null,
    });
  }
  await deps.verifyAccess?.();
  const approval = await needsApproval(req, c, body.mode, deps.review);
  // The outlet policy read can outlive the operator's permission to prepare.
  if (deps.review) await deps.verifyAccess?.();
  const doc = {
    _id,
    ...wall(c),
    ...(deps.quickStock ? { quickStock: deps.quickStock } : {}),
    clientId: body.id,
    payloadHash,
    mode: body.mode,
    reason: body.reason,
    userId: operationUser,
    actor: String(req.user.username || ''),
    createdAt: new Date(),
    lines,
    approvalRequired: deps.requireApproval === true || approval,
    ...(deps.review
      ? { assistReview: { session: deps.review.session, expires: new Date(Date.now() + 600000) } }
      : {}),
    ...(deps.spoilageReference ? { spoilageReference: deps.spoilageReference } : {}),
    state: 'prepared',
    applied: [],
  };
  try {
    await operations.insertOne(doc);
  } catch (e) {
    if (e.code !== 11000) throw e;
  }
  const saved = await operations.findOne({ _id, ...wall(c) });
  if (saved.payloadHash !== payloadHash) mobile.fail('Operation identity conflict.', 409);
  return result(saved);
}
async function operation(req, write = false) {
  const c = await access(req, write);
  const identity = String(req.params?.id || '');
  if (!/^[a-f0-9]{64}$/.test(identity)) mobile.fail('Inventory operation not found.', 404);
  const doc = await req.db
    .collection('inventory_operations')
    .findOne({ _id: identity, ...wall(c) });
  if (!doc) mobile.fail('Inventory operation not found.', 404);
  return { c, doc };
}
async function get(req) {
  const { c, doc } = await operation(req);
  const manager = accountAuthority.moduleAdminType(
    String(req.user.usertype || req.user.role).toLowerCase()
  );
  return {
    ...result(doc),
    canRecount:
      doc.mode === 'count' &&
      doc.state === 'conflict' &&
      mobile.allowed(req.user, 'item', 'write') &&
      !doc.spoilageReference,
    canCancel:
      ['prepared', 'conflict'].includes(doc.state) &&
      mobile.allowed(req.user, 'item', 'write') &&
      !doc.spoilageReference &&
      (manager || String(doc.userId) === String(c.userId)),
  };
}
async function requestStatus(req) {
  const c = await access(req);
  const clientId = String(req.params?.id || '');
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(clientId)) mobile.fail('Invalid inventory request.', 400);
  const doc = await req.db
    .collection('inventory_operations')
    .findOne({ _id: key(c, c.userId, clientId), ...wall(c) });
  return { operation: doc ? result(doc) : null };
}
async function abandonRequest(req) {
  const c = await access(req, true);
  const clientId = String(req.params?.id || '');
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(clientId)) mobile.fail('Invalid inventory request.', 400);
  const _id = key(c, c.userId, clientId),
    operations = req.db.collection('inventory_operations');
  // The tombstone closes the race where a timed-out prepare has not inserted
  // its journal yet. A plain 'not found' read is not proof it cannot arrive.
  await operations.updateOne(
    { _id },
    {
      $setOnInsert: {
        _id,
        ...wall(c),
        clientId,
        userId: c.userId,
        payloadHash: null,
        mode: 'count',
        reason: 'Cancelled before confirmation',
        actor: String(req.user.username || ''),
        createdAt: new Date(),
        state: 'cancelled',
        lines: [],
        applied: [],
        approvalRequired: false,
      },
    },
    { upsert: true }
  );
  await operations.updateOne(
    { _id, ...wall(c), state: 'prepared', userId: c.userId, spoilageReference: { $exists: false } },
    { $set: { state: 'cancelled' } }
  );
  return result(await operations.findOne({ _id, ...wall(c) }));
}
async function list(req) {
  const c = await access(req);
  const filter = wall(c);
  const status = req.query?.status;
  if (status && !['attention', 'complete', 'cancelled'].includes(status))
    mobile.fail('Invalid inventory status filter.', 400);
  if (status === 'attention') filter.state = { $nin: ['complete', 'cancelled'] };
  else if (status) filter.state = status;
  if (req.query?.after) filter._id = { $gt: String(req.query.after) };
  const rows = await req.db
    .collection('inventory_operations')
    .find(filter)
    .sort({ _id: 1 })
    .limit(51)
    .toArray();
  return { rows: rows.slice(0, 50).map(result), next: rows.length > 50 ? rows[49]._id : null };
}
async function cancel(req, deps = {}) {
  const { c, doc } = await operation(req, true);
  if (doc.spoilageReference) mobile.fail('Use the spoilage approval workflow for this entry.', 403);
  const manager = accountAuthority.moduleAdminType(
    String(req.user.usertype || req.user.role).toLowerCase()
  );
  if (String(doc.userId) !== String(c.userId) && !manager)
    mobile.fail('Only the author or an administrator can cancel remaining changes.', 403);
  if (doc.state === 'cancelled') {
    const saved = await get(req);
    await deps.verifyAccess?.();
    return saved;
  }
  if (!['prepared', 'conflict'].includes(doc.state))
    mobile.fail('This operation is processing or completed. Refresh its status.', 409);
  const reason = String(req.body?.reason || '').trim();
  if (doc.state === 'conflict' && (!reason || reason.length > 500))
    mobile.fail('Enter a cancellation reason (up to 500 characters).', 400);
  await deps.verifyAccess?.();
  const cancelled = await req.db.collection('inventory_operations').updateOne(
    { _id: doc._id, ...wall(c), state: doc.state },
    {
      $set: {
        state: 'cancelled',
        updatedAt: new Date(),
        cancellation: {
          userId: c.userId,
          actor: String(req.user.username || ''),
          at: new Date(),
          reason: reason || 'Cancelled before confirmation',
        },
      },
    }
  );
  if (!cancelled.matchedCount)
    mobile.fail('The operation changed. Refresh before cancelling.', 409);
  return get(req);
}
async function confirm(req, deps = {}) {
  const { c, doc } = await operation(req, true);
  const quick = doc.quickStock;
  if (quick && [false, 'false'].includes(c.branch.stock_management))
    mobile.fail('Enable stock management for this branch.', 403);
  if (
    quick?.selling !== undefined &&
    !['owner', 'admin', 'super_admin'].includes(
      String(req.user.usertype || req.user.role).toLowerCase()
    )
  )
    mobile.fail('Manager permission required.', 403);
  if (doc.spoilageReference && !deps.spoilageApproval)
    mobile.fail('Use the spoilage approval workflow for this entry.', 403);
  const operations = req.db.collection('inventory_operations');
  if (['complete', 'cancelled'].includes(doc.state)) {
    await deps.verifyAccess?.();
    return result(doc);
  }
  if (
    doc.assistReview &&
    !['owner', 'admin', 'super_admin'].includes(
      String(req.user.usertype || req.user.role).toLowerCase()
    ) &&
    String(doc.userId) !== String(c.userId)
  )
    mobile.fail('Only the operator or an administrator can confirm this review.', 403);
  if (doc.assistReview && doc.state === 'conflict')
    mobile.fail('Inventory changed. Prepare a new review.', 409);
  await deps.verifyAccess?.();
  if (doc.assistReview && doc.state === 'prepared' && doc.assistReview.expires <= new Date())
    mobile.fail('This inventory review expired. Request a fresh balance.', 409);
  const requiresApproval = await needsApproval(req, c, doc.mode, doc.assistReview);
  if (
    (doc.approvalRequired || requiresApproval) &&
    !deps.spoilageApproval &&
    !accountAuthority.moduleAdminType(String(req.user.usertype || req.user.role).toLowerCase())
  )
    mobile.fail('A manager must approve this operation.', 403);
  // Revalidate after the policy lookup, before the first change. Once claimed,
  // finish the stock movement and journal together even if the login changes.
  if (doc.assistReview) await deps.verifyAccess?.();
  // Check expiry at the database claim itself. An interrupted operation may
  // already have changed stock and must still be able to finish its journal.
  const eligible = doc.assistReview
    ? {
        $or: [
          { state: 'applying' },
          {
            state: 'prepared',
            'assistReview.expires': { $type: 'date' },
            $expr: { $gt: ['$assistReview.expires', '$$NOW'] },
          },
        ],
      }
    : { state: { $in: ['prepared', 'applying', 'conflict'] } };
  const claimed = await operations.updateOne(
    { _id: doc._id, ...wall(c), ...eligible },
    { $set: { state: 'applying', confirmedBy: c.userId } }
  );
  if (!claimed.matchedCount) {
    const current = await get(req);
    if (doc.assistReview && current.state === 'prepared')
      mobile.fail('This inventory review expired. Request a fresh balance.', 409);
    return current;
  }
  const conflicts = [];
  for (const line of doc.lines) {
    const marker = 'inventory_effects.' + doc._id;
    const filter = {
      _id: oid(line.itemId),
      ...wall(c),
      is_deleted: { $ne: true },
      track_inventory: { $in: [true, 'true'] },
      del_status: { $nin: [1, '1', true] },
      [marker]: { $exists: false },
    };
    if (doc.assistReview)
      Object.assign(filter, {
        ...require('./ask-posnic-catalog').activeCatalog(),
        name: line.name,
        itemid: line.sku,
        unit: line.unit,
        branch_access: line.branchAccess,
        demo_pack: { $exists: false },
      });
    if (doc.mode === 'count' || doc.assistReview)
      Object.assign(filter, {
        available_quantity: line.originalMissing ? { $exists: false } : line.original,
        updated_date: line.updated,
        inventory_revision: line.stockRevision,
      });
    if (quick) {
      filter.item_kind = { $ne: 'service' };
      filter['variants.0'] = { $exists: false };
      for (const key of [
        'serial_tracking',
        'batch_tracking',
        'track_serial',
        'track_batch',
        'batch_required',
        'serial_required',
      ])
        filter[key] = { $nin: [true, 1, 'true', '1'] };
    }
    if (quick?.selling !== undefined) {
      filter.selling_price = quick.previous;
      filter.$or = [
        { selling_price_hold_until: null },
        { selling_price_hold_until: { $lte: new Date() } },
      ];
      filter['branch_access.1'] = { $exists: false };
    }
    const opening = {
      $convert: { input: '$available_quantity', to: 'double', onError: null, onNull: 0 },
    };
    filter.$expr = {
      $and: [
        { $ne: [opening, null] },
        { $gte: [opening, -999999999999] },
        { $lte: [opening, 999999000000] },
        { $eq: [{ $round: [opening, 3] }, opening] },
        ...(['damage', 'loss'].includes(doc.mode)
          ? [{ $gte: [opening, line.quantity / 1000] }]
          : []),
      ],
    };
    const closing =
      doc.mode === 'count'
        ? line.quantity / 1000
        : {
            $round: [
              { $add: [opening, ((doc.mode === 'receive' ? 1 : -1) * line.quantity) / 1000] },
              3,
            ],
          };
    await req.db.collection('items').updateOne(filter, [
      {
        $set: {
          ...(quick?.selling !== undefined ? { selling_price: quick.selling } : {}),
          ...(!quick?.priceOnly
            ? {
                available_quantity: closing,
                inventory_revision: { $add: [{ $ifNull: ['$inventory_revision', 0] }, 1] },
              }
            : {}),
          updated_date: '$$NOW',
          [marker]: { opening, closing, at: '$$NOW' },
        },
      },
    ]);
    if (deps.afterEffect) await deps.afterEffect();
    const row = await req.db.collection('items').findOne({ _id: oid(line.itemId), ...wall(c) });
    const effect = row?.inventory_effects?.[doc._id];
    if (!effect) {
      conflicts.push(line.itemId);
      continue;
    }
    // Explicit tenant ownership, independent of process-global model context.
    const logId = new ObjectId(mobile.hash(doc._id + ':' + line.itemId).slice(0, 24));
    if (quick?.selling !== undefined) {
      const priceId = new ObjectId(
        mobile.hash('price:' + doc._id + ':' + line.itemId).slice(0, 24)
      );
      await req.db.collection('price_history').updateOne(
        { _id: priceId },
        {
          $setOnInsert: {
            ...wall(c),
            item_id: row._id,
            item_name: row.name,
            field: 'selling_price',
            label: 'Selling price',
            value_type: 'money',
            old_value: quick.previous,
            new_value: quick.selling,
            process: 'Quick Stock',
            reference: doc._id,
            changed_by: doc.actor,
            changed_by_id: doc.userId,
            date: effect.at,
            created_date: effect.at,
            updated_date: effect.at,
          },
        },
        { upsert: true }
      );
      require('../sync/outbox').enqueue({
        collection: 'price_history',
        documentId: priceId,
        reason: 'inventory',
      });
    }
    if (!quick?.priceOnly)
      await req.db.collection('stocklogs').updateOne(
        { _id: logId, ...wall(c), reference: doc._id, view_item_id: row._id },
        {
          $setOnInsert: {
            ...wall(c),
            view_item_id: row._id,
            item_name: row.name,
            item_barcode_id: row.barcode_id || '',
            process: (quick ? 'Quick Stock ' : 'Mobile inventory ') + doc.mode,
            ...(quick ? { quick_stock: quick } : {}),
            reference: doc._id,
            ...(doc.spoilageReference ? { spoilage_reference: doc.spoilageReference } : {}),
            note: line.reason || doc.reason,
            opening_balance: effect.opening,
            closing_balance: effect.closing,
            count: String((milli(effect.closing) - milli(effect.opening)) / 1000),
            action: doc.mode,
            stocklog: true,
            date: effect.at,
            created_date: effect.at,
            updated_date: effect.at,
            changed_by: doc.actor,
            changed_by_userid: doc.userId,
            confirmed_by_userid: c.userId,
          },
        },
        { upsert: true }
      );
    await operations.updateOne(
      { _id: doc._id },
      {
        $addToSet: { applied: line.itemId },
        $set: {
          ['results.' + line.itemId]: {
            actualOpening: milli(effect.opening),
            actualClosing: milli(effect.closing),
          },
        },
      }
    );
    require('../sync/outbox').enqueue({
      collection: 'items',
      documentId: row._id,
      reason: 'inventory',
    });
    if (!quick?.priceOnly)
      require('../sync/outbox').enqueue({
        collection: 'stocklogs',
        documentId: logId,
        reason: 'inventory',
      });
  }
  await operations.updateOne(
    { _id: doc._id },
    {
      $set: { state: conflicts.length ? 'conflict' : 'complete', conflicts, updatedAt: new Date() },
    }
  );
  return get(req);
}
async function policy(req) {
  const c = await mobile.context(req, false);
  if (!mobile.allowed(req.user, 'item', 'read')) mobile.fail('Inventory access is required.', 403);
  const canManage = accountAuthority.moduleAdminType(
    String(req.user.usertype || req.user.role).toLowerCase()
  );
  if (req.method === 'POST') {
    if (!canManage) mobile.fail('An administrator must change inventory policy.', 403);
    const actions = req.body?.approvalActions;
    const enabled = req.body?.enabled ?? inventoryEnabled(c.branch);
    if (
      typeof enabled !== 'boolean' ||
      !Array.isArray(actions) ||
      actions.length > modes.length ||
      actions.some((v) => !modes.includes(v))
    )
      mobile.fail('Invalid inventory policy.', 400);
    await req.db.collection('branches').updateOne(
      { _id: c.branchId, license: c.license },
      {
        $set: {
          'inventory_policy.enabled': enabled,
          'inventory_policy.approvalActions': [...new Set(actions)],
          updated_date: new Date(),
        },
      }
    );
    c.branch.inventory_policy = { enabled, approvalActions: actions };
  }
  return {
    canManage,
    enabled: inventoryEnabled(c.branch),
    approvalActions: permissions(req, c).approvalActions,
  };
}
module.exports = {
  editDetails,
  access,
  item,
  catalogue,
  history,
  prepare,
  get,
  requestStatus,
  abandonRequest,
  list,
  cancel,
  confirm,
  policy,
  revision,
  validate,
};
