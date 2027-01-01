const { saveAdjustmentJournal } = require('./stock-adjustment-journal');
const writeStockMovement = require('../utils/write-stock-movement');
const pricingAuthority = require('../services/pricing-authority');
const itemCreationOrigin = require('../utils/item-creation-origin');
const sellingPriceHold = require('../utils/selling-price-hold');
const itemText = require('../utils/item-localization');
const gtin = require('../utils/gtin');
const { searchPattern } = require('../utils/safe-search');
const tradingDay = require('../utils/trading-day');
// src/repositories/item.repository.js
const BaseModel = require('../models/base.model');
const demoData = require('../services/demo-data');
const Item = require('../models/item.model');
const Branch = require('../models/branch.model');
const moment = require('moment-timezone');
const onlineOrdering = require('../utils/online-ordering');
const partnerVenues = require('../utils/partner-venues');
const itemChannels = require('../utils/item-channels');
const salesChannels = require('../utils/sales-channels');
const currencyLabel = require('../utils/currency-label');
const orderingAssistant = require('../services/ordering-assistant.service');
const itemBarcodes = require('../utils/item-barcodes');

/*
 * The diet mark, or nothing.
 *
 * Only the four words the menu knows how to draw. Anything else is stored as
 * empty rather than passed through: an unknown value renders as no mark at
 * all, and a dish that LOOKS unmarked because of a typo is worse than one that
 * is honestly unmarked - somebody with an allergy reads both the same way.
 *
 * The list itself lives in utils/dish-columns, which is the other place that
 * writes this field. One list: two that agree today disagree after the first
 * one is edited, and the disagreement shows up as an unmarked dish.
 */
const dishColumns = require('../utils/dish-columns');
const DIET_MARKS = dishColumns.DIET_MARKS;
const dishIcons = require('../utils/dish-icons');
const dishFacts = require('../utils/dish-facts');
const { kitchenLoad, typicalRound } = require('../utils/kitchen-load');
const voiceSettings = require('../utils/voice-settings');

const onlineOrderingDiet = (value) => {
  const v = String(value || '')
    .trim()
    .toLowerCase();
  return DIET_MARKS.includes(v) ? v : '';
};
const {
  DEFAULTS,
  ITEM_STATUS,
  SUCCESS_MESSAGES,
  ERROR_MESSAGES,
} = require('../constants/items.constants');

/* One definition of "not deleted", shared by every item query. It used to
   live inside a single method, which is how the purchase picker ended up
   without it. */
const NOT_DELETED = Object.freeze({ del_status: { $nin: [1, '1', true] } });
const { ObjectId } = require('mongodb');
const { formatDate } = require('../utils/helpers');
const StockLogsRepository = require('./stock-log.repository');

// Use the legacy BaseModel-based implementation for field metadata and helpers
const LegacyItemModel = Item.LegacyItemModel;

/*
 * The item fields worth keeping a history of, and how to read each one.
 *
 * This is the whole of the "what changed" story for an item, in one list, so
 * the change log stays one honest thing rather than a pile of special cases.
 * It is deliberately a curated set, not every field:
 *
 *   - available_quantity is left out. It moves on every single sale, and its
 *     real record already lives in stocklogs; putting it here would bury the
 *     handful of edits a person actually made under a wall of stock movement.
 *   - updated_date, images and behaviour flags are left out too - machine
 *     churn and toggles, not the business facts a shopkeeper asks "who changed
 *     this?" about.
 *
 * Prices are in this list, not a list of their own: a price change is a field
 * change like any other, and keeping them together is what lets one History
 * tab tell the whole story instead of two tabs telling half of it each.
 *
 * type decides how a value is compared and shown: 'money' and 'percent' are
 * numeric, 'text' is a trimmed string.
 */
const TRACKED_FIELDS = [
  { field: 'name', label: 'Name', type: 'text' },
  { field: 'category_name', label: 'Category', type: 'text' },
  { field: 'supplier_name', label: 'Supplier', type: 'text' },
  { field: 'itemid', label: 'SKU', type: 'text' },
  { field: 'barcode_id', label: 'Barcode', type: 'text' },
  { field: 'unit', label: 'Unit', type: 'text' },
  { field: 'hsncode', label: 'HSN code', type: 'text' },
  { field: 'tax_name', label: 'Tax', type: 'text' },
  { field: 'tax', label: 'Tax rate', type: 'percent' },
  { field: 'discount_amount', label: 'Discount amount', type: 'money' },
  { field: 'discount_percentage', label: 'Discount', type: 'percent' },
  { field: 'mrp_price', label: 'MRP price', type: 'money' },
  { field: 'company_price', label: 'Company price', type: 'money' },
  { field: 'selling_price', label: 'Selling price', type: 'money' },
];

/**
 * Item Repository
 * Handles all database operations for items
 * Separates data access logic from business logic
 */

// A count sets an absolute value. Relative adjustments must rebase on the
// current balance if another till changed it after the read.
async function applyQuantityAdjustment(
  collection,
  filter,
  mode,
  qty,
  context,
  options,
  journalFields
) {
  for (;;) {
    const item = await collection.findOne(filter, {
      ...options,
      projection: {
        available_quantity: 1,
        name: 1,
        barcode_id: 1,
        track_inventory: 1,
        branch_id: 1,
      },
    });
    if (!item) return null;
    const oldV = Number(item.available_quantity) || 0;
    const newV = mode === 'set' ? qty : mode === 'add' ? oldV + qty : Math.max(0, oldV - qty);
    if (newV === oldV) return null;
    const changedAt = new Date();
    const journal =
      item.track_inventory === true
        ? {
            ...journalFields,
            operationId: new ObjectId(),
            view_item_id: item._id,
            item_barcode_id: item.barcode_id,
            item_name: item.name,
            reference: item.barcode_id,
            item_quantity: String(newV),
            date: changedAt,
            opening_balance: String(oldV),
            closing_balance: String(newV),
            count: String(newV - oldV),
          }
        : null;
    const update = {
      $set: {
        available_quantity: newV,
        updated_date: changedAt,
        updated_by: context.userName || '',
        updated_by_id: context.userId || null,
      },
    };
    if (journal && !options.session) update.$push = { pending_stock_journals: journal };
    const write = await collection.updateOne(
      { ...filter, available_quantity: item.available_quantity ?? null },
      update,
      options
    );
    if (write.matchedCount) return { item, journal };
  }
}

// Catalog Display quotes one unit, without checkout-only promotions. Compute in
// Mongo so limits, counts and ordering all refer to the price on the card.
function catalogQuote(digits) {
  const number = (input) => ({ $convert: { input, to: 'decimal', onError: 0, onNull: 0 } });
  // Match currency.toMinor half-away-from-zero, including half-cent ties.
  const rounded = (value) => ({
    $let: {
      vars: { scaled: { $multiply: [value, 10 ** digits] } },
      in: {
        $divide: [
          { $trunc: { $add: ['$$scaled', { $cond: [{ $lt: ['$$scaled', 0] }, -0.5, 0.5] }] } },
          10 ** digits,
        ],
      },
    },
  });
  const rate = { $divide: ['$$tax', 100] };
  const net = {
    $cond: [
      { $and: [{ $gt: ['$$tax', 0] }, { $ne: ['$tax_type', 'exclusive'] }] },
      {
        $subtract: [
          '$$price',
          rounded({ $divide: [{ $multiply: ['$$price', '$$tax'] }, { $add: [100, '$$tax'] }] }),
        ],
      },
      '$$price',
    ],
  };
  const discounted = {
    $cond: [
      { $gt: ['$$fixed', 0] },
      { $subtract: ['$$net', '$$fixed'] },
      { $multiply: ['$$net', { $subtract: [1, { $divide: ['$$percent', 100] }] }] },
    ],
  };
  return {
    $let: {
      vars: {
        price: number('$selling_price'),
        tax: { $max: [0, number('$tax')] },
        fixed: number('$discount_amount'),
        percent: { $max: [0, number('$discount_percentage')] },
      },
      in: {
        $let: {
          vars: { net },
          in: { $toDouble: rounded({ $multiply: [discounted, { $add: [1, rate] }] }) },
        },
      },
    },
  };
}

// Keep suggestions and the paginated catalogue on the same literal search.
function catalogueMatch(text) {
  const pattern = new RegExp(searchPattern(text), 'i');
  return {
    $or: [
      { name: pattern },
      { stock_locations: pattern },
      { 'translations.name': pattern },
      { itemid: pattern },
      { barcode_id: pattern },
      { barcodes: pattern },
    ],
  };
}

class ItemRepository extends BaseModel {
  constructor() {
    super('items');
  }

  /*
   * Every read through this repository excludes tombstoned items, in one
   * place. Deletes stopped being hard deletes the day sync arrived: a row
   * that vanishes locally cannot tell the other side it is gone, which is
   * how items deleted on the web kept living on every till and the other
   * way round. A delete now writes del_status and rides sync like any other
   * change, and this wrapper keeps the tombstones out of every list,
   * search, count and lookup without thirty hand-edited queries.
   *
   * Writes pass through untouched, and other collections this repository
   * borrows (branches, grouptax) are not filtered - only items carry this
   * lifecycle.
   */
  async getCollection(collectionName = null) {
    const coll = await super.getCollection(collectionName);
    const target = collectionName || this.collectionName;
    if (target !== this.collectionName) return coll;
    return ItemRepository.withoutTombstones(coll);
  }

  // Only the linked importer needs retired identities. Read them in the same
  // branch-scoped snapshot as live rows. No unfiltered collection escapes.
  async readLinkedCatalogue(licenseId, branchId, projection) {
    if (!licenseId || !branchId) throw new Error('Select an active branch.');
    const items = await super.getCollection(this.collectionName);
    return items
      .find(
        {
          license: licenseId,
          $and: [
            itemBarcodes.branchScope(branchId),
            {
              $or: [
                { ...NOT_DELETED, is_deleted: { $ne: true } },
                { variant_group_id: { $ne: null } },
                { 'variant_catalog_parent.sku': { $exists: true } },
              ],
            },
          ],
        },
        { projection: { ...projection, del_status: 1, is_deleted: 1 } }
      )
      .sort({ _id: 1 })
      .toArray();
  }

  static withoutTombstones(coll) {
    const merge = (f) => {
      if (!f || typeof f !== 'object' || Array.isArray(f)) return { ...NOT_DELETED };
      /* A filter already using $or at the top level (the branch filters do)
         must compose through $and, or the tombstone condition would be one
         more alternative instead of a requirement. */
      if (f.$or || f.$and) return { $and: [f, NOT_DELETED] };
      return { ...f, ...NOT_DELETED };
    };
    return new Proxy(coll, {
      get(t, prop) {
        if (prop === 'find' || prop === 'findOne' || prop === 'countDocuments') {
          return (filter, ...rest) => t[prop](merge(filter), ...rest);
        }
        if (prop === 'aggregate') {
          return (pipeline = [], ...rest) =>
            t.aggregate([{ $match: { ...NOT_DELETED } }, ...pipeline], ...rest);
        }
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  }

  /**
   * The collection and the authoritative filter for one branch's item list.
   *
   * Shared by the flat list and the grouped one. Two copies of this would be
   * two places to forget that client-supplied scope must be stripped - and the
   * failure mode of forgetting is not an error, it is a query that quietly
   * returns the wrong shop's items or none at all.
   *
   * @param {Object} params
   * @param {string|ObjectId} params.branchId - Branch context
   * @param {string|ObjectId} params.licenseId - License context
   * @param {Object} [params.filters] - Client-supplied business filters
   * @returns {Promise<{collection: Object, filter: Object}>}
   */
  async listScope({ branchId, licenseId, filters = {} } = {}) {
    const collection = await this.getCollection(this.collectionName);

    const branchObjectId = this.toObjectId(branchId);
    const licenseObjectId = this.toObjectId(licenseId);

    const branch = await Branch.findOne({
      _id: branchObjectId,
      license: licenseObjectId,
    })
      .select('branch_name notification_range')
      .lean();
    if (!branch) {
      throw new Error('Active branch does not belong to the current license');
    }

    const clientFilters = this.assignFilterObjects({ ...filters }, LegacyItemModel.fields);
    const quantity = {
      $convert: { input: '$available_quantity', to: 'double', onNull: null, onError: null },
    };
    const threshold = {
      $convert: {
        input: { $ifNull: ['$reorder_point', Number(branch.notification_range) || 0] },
        to: 'double',
        onNull: 0,
        onError: 0,
      },
    };
    const tracked = {
      $and: [{ $in: ['$track_inventory', [true, 'true']] }, { $ne: [quantity, null] }],
    };
    const stock = {
      out: { $and: [tracked, { $lte: [quantity, 0] }] },
      low: { $and: [tracked, { $gt: [quantity, 0] }, { $lte: [quantity, threshold] }] },
      in: { $and: [tracked, { $gt: [quantity, 0] }] },
    };
    if (clientFilters.stockLevel) {
      const level = clientFilters.stockLevel;
      delete clientFilters.stockLevel;
      if (!Object.hasOwn(stock, level)) throw new Error('Invalid stock level');
      clientFilters.$and = [...(clientFilters.$and || []), { $expr: stock[level] }];
    }
    if (Object.hasOwn(clientFilters, 'saleItems')) {
      const ids = clientFilters.saleItems;
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !ObjectId.isValid(id)))
        throw new Error('Invalid item identifiers');
      delete clientFilters.saleItems;
      clientFilters._id = { $in: ids.map((id) => new ObjectId(id)) };
    }
    // Client-supplied scope is never part of the business filter. Leaving a
    // stale branch_name/branch_id alongside the authoritative scope can turn
    // a valid live query into an empty result.
    for (const key of [
      'branch_id',
      'branchId',
      'branch_name',
      'branch_access',
      'branch_access.branch_id',
      'license',
      'license_id',
      'licenseId',
    ]) {
      delete clientFilters[key];
    }

    /*
     * Demo products are hidden when the shop has switched Demo Data off.
     *
     * Resolved here, in the ONE place the item list builds its filter, so it
     * cannot be applied to some reads and forgotten on others - a catalogue
     * that hides sample items on the manage screen and shows them on the sale
     * grid is worse than not hiding them at all.
     *
     * Nothing is written and nothing is deleted, so switching it back on
     * restores everything instantly. See services/demo-data.js for why a
     * demo item that has been sold must never simply be removed.
     */
    const demoClause = await demoData.filter({ licenseId, branchId });

    const filter = {
      // branch_access is the canonical item-to-branch relation. branch_id and
      // branch_name are denormalized legacy fields and can be absent or stale
      // in production data after a branch rename.
      ...clientFilters,
      ...demoClause,
      // Quick Sale and off-menu lines retain their IDs for orders and receipts.
      // Exclude them before counting, sorting or paging the catalogue.
      item_status: { $ne: ITEM_STATUS.INSTANT },
      'branch_access.branch_id': branchObjectId,
      license: licenseObjectId,
    };

    return { collection, filter, stock };
  }

  /**
   * Find items with pagination and filters (equivalent to itemPage)
   *
   * @param {Object} params
   * @param {string|ObjectId} params.branchId - Branch context
   * @param {string|ObjectId} params.licenseId - License context
   * @param {Object} [params.filters] - Additional filters
   * @param {number} [params.page] - Page number (1-based)
   * @param {number} [params.limit] - Page size
   * @param {Object} [params.sort] - Sort object
   */
  async findPage({
    branchId,
    licenseId,
    filters = {},
    page = 1,
    limit = 5,
    sort = { _id: -1 },
    includeSummary = false,
  } = {}) {
    const { collection, filter, stock } = await this.listScope({ branchId, licenseId, filters });

    const effectiveLimit = parseInt(limit, 10) || 5;
    const effectivePage = parseInt(page, 10) || 1;
    const skip = (effectivePage - 1) * effectiveLimit;

    /*
     * Margin is COMPUTED (selling vs cost), so it cannot ride a find().sort()
     * - the special { $margin: 1|-1 } marker switches to an aggregation that
     * derives it per item. Items missing a selling price sort LAST in either
     * direction: an uncomputable margin is not a low one, and surfacing it
     * first would read as "these are your worst items" when nothing is known.
     */
    const marginDir = sort && sort.$margin;
    let itemsPromise;
    if (marginDir === 1 || marginDir === -1) {
      itemsPromise = collection
        .aggregate([
          { $match: filter },
          {
            $addFields: {
              _margin: {
                $cond: [
                  { $gt: [{ $ifNull: ['$selling_price', 0] }, 0] },
                  {
                    $divide: [
                      {
                        $subtract: ['$selling_price', { $ifNull: ['$company_price', 0] }],
                      },
                      '$selling_price',
                    ],
                  },
                  marginDir === 1 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER,
                ],
              },
            },
          },
          { $sort: { _margin: marginDir, _id: -1 } },
          { $skip: skip },
          { $limit: effectiveLimit },
          { $project: BaseModel.getSelectFields(LegacyItemModel.fields) },
        ])
        .toArray();
    } else {
      itemsPromise = collection
        .find(filter, {
          projection: BaseModel.getSelectFields(LegacyItemModel.fields),
        })
        .sort(sort)
        .skip(skip)
        .limit(effectiveLimit)
        .toArray();
    }

    const count = includeSummary
      ? collection
          .aggregate([
            { $match: filter },
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                inactive: {
                  $sum: { $cond: [{ $in: ['$is_active', [false, 0, 'false', '0']] }, 1, 0] },
                },
                out: { $sum: { $cond: [stock.out, 1, 0] } },
                low: { $sum: { $cond: [stock.low, 1, 0] } },
              },
            },
            { $project: { _id: 0 } },
          ])
          .next()
      : collection.countDocuments(filter);
    const [stats, items] = await Promise.all([count, itemsPromise]);
    const summary = includeSummary ? stats || { total: 0, inactive: 0, out: 0, low: 0 } : null;
    const total = includeSummary ? summary.total : stats;

    const list = items.map((doc) => BaseModel.simplifyFields(doc));

    return {
      items: list,
      ...(includeSummary ? { summary } : {}),
      total,
      page: effectivePage,
      limit: effectiveLimit,
      totalPages: Math.ceil(total / effectiveLimit) || 1,
    };
  }

  /**
   * Insert or update an item
   *
   * @param {Object} data - Raw item payload
   * @param {string} [id] - Optional existing item ID for update
   * @param {Object} context - Request context
   * @param {string|ObjectId} context.branchId
   * @param {string|ObjectId} context.licenseId
   * @param {string} [context.loggedUserName]
   * @param {string|ObjectId} [context.loggedUserId]
   */
  /*
   * A unique itemid for a branch. A non-empty SKU that clashes with nothing
   * else in the branch is kept as given; anything empty or colliding becomes
   * one past the highest numeric itemid the branch has. Not a global counter,
   * but per branch and enough to stop the form's default "1" from stacking up.
   */
  async resolveUniqueItemId(collection, branchId, provided, selfId, session) {
    const filter = { branch_id: branchId };
    if (provided) {
      const clash = { ...filter, itemid: provided };
      if (selfId && ObjectId.isValid(String(selfId)))
        clash._id = { $ne: new ObjectId(String(selfId)) };
      const exists = await collection.findOne(clash, { session, projection: { _id: 1 } });
      if (!exists) return provided; // genuinely unique - honour it
    }
    const rows = await collection.find(filter, { session, projection: { itemid: 1 } }).toArray();
    let max = 0;
    for (const r of rows) {
      const n = Number(r && r.itemid);
      if (Number.isFinite(n)) max = Math.max(max, n);
    }
    return String(max + 1);
  }

  /*
   * Record price changes to the price_history collection, one row per price
   * field that actually changed. Powers the per-item Price history tab and the
   * price-changes report. Only the three item-level prices exist to track:
   * mrp_price, company_price, selling_price. Best effort by design - a logging
   * failure must never fail the save it is describing.
   */
  /*
   * Record which of an item's tracked fields actually changed.
   *
   * One choke point for the whole change log: a single edit, a re-import or the
   * bulk price tool all pass through here, so nothing that changes a price or a
   * name can forget to write its history. Only fields that really moved are
   * written - an edit that re-saves the same values leaves no rows - and it is
   * best-effort by design: the history must never be the reason a save fails.
   *
   * Rows still land in the price_history collection. The name is now a slight
   * misnomer - it holds every tracked change, not only prices - but it is an
   * already-syncing collection, and renaming it would strand the rows written
   * before this change and force a new build onto every till for nothing a
   * user would see. The label and value_type on each row are what the History
   * view reads.
   */
  async logItemChanges(
    itemRef,
    oldDoc = {},
    newDoc = {},
    context = {},
    process = 'Edit',
    session,
    review
  ) {
    if (!context.linkedHistory)
      await require('../services/catalogue-sharing').automatic([itemRef._id]);
    const textVal = (v) => (v === undefined || v === null ? '' : String(v).trim());
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

    const changes = [];
    // Imports replay a fixed field list. Only a reviewed tax-type change
    // opts into the extra history entry and its retry key.
    const fields = review?.trackTaxType
      ? [...TRACKED_FIELDS, { field: 'tax_type', label: 'Tax type', type: 'text' }]
      : TRACKED_FIELDS;
    for (const { field, label, type } of fields) {
      if (newDoc[field] === undefined) continue; // not being set - not a change
      if (type === 'text') {
        const oldV = textVal(oldDoc[field]);
        const newV = textVal(newDoc[field]);
        if (oldV !== newV) changes.push({ field, label, type, old_value: oldV, new_value: newV });
      } else {
        const oldV = num(oldDoc[field]);
        const newV = num(newDoc[field]);
        if (oldV !== newV) changes.push({ field, label, type, old_value: oldV, new_value: newV });
      }
    }
    if (!changes.length) return 0;

    const db = await BaseModel.getDb();
    const now = context.linkedHistory?.date || new Date();
    const rows = changes.map((c) => ({
      item_id: itemRef._id,
      item_name: itemRef.name || oldDoc.name || newDoc.name || '',
      branch_id: itemRef.branch_id || oldDoc.branch_id || null,
      field: c.field,
      label: c.label,
      value_type: c.type, // 'money' | 'percent' | 'text'
      old_value: c.old_value,
      new_value: c.new_value,
      process, // 'Edit' | 'Bulk' | 'Import'
      changed_by: context.userName || context.loggedUserName || '',
      changed_by_id: context.userId || context.loggedUserId || null,
      date: now,
      created_date: now,
      updated_date: now,
      license: BaseModel.license || null,
    }));
    if (context.linkedHistory) {
      for (const row of rows) {
        const id = context.linkedHistory.ids[row.field];
        if (!id) throw new Error('Missing price history reference');
        await db
          .collection('price_history')
          .updateOne(
            { _id: id },
            { $setOnInsert: { ...row, license: context.licenseId, updated_date: new Date() } },
            { upsert: true }
          );
      }
      return rows.length;
    }
    if (review?.importStamp) {
      // A previous attempt may have persisted any prefix of the history.
      // Use a stable id per field and verify the original change on replay.
      let inserted = 0;
      for (const row of rows) {
        const key = require('node:crypto')
          .createHash('sha256')
          .update(String(review.importStamp) + ':' + row.field)
          .digest('hex')
          .slice(0, 24);
        const entry = {
          ...row,
          _id: new ObjectId(key),
          date: review.at,
          created_date: review.at,
          updated_date: review.at,
        };
        const filter = { ...entry };
        if (review.csv) {
          // A repair can arrive after the original sync watermark. Only the
          // first insertion advances visibility, never a duplicate retry.
          delete filter.updated_date;
          entry.updated_date = new Date();
        }
        const write = await db
          .collection('price_history')
          .updateOne(filter, { $setOnInsert: entry }, { upsert: true });
        // A matching row confirms a prior write after a lost acknowledgement.
        if (write.upsertedCount === 1) inserted++;
      }
      return review.csv ? inserted : rows.length;
    }
    if (review) {
      // A single-price confirmation can be resumed after the ledger write.
      // Match the original effect as well as the ID so conflicting data cannot be reused.
      if (rows.length !== 1 || !(review.id instanceof ObjectId) || !(review.at instanceof Date))
        throw new Error('Expected one reviewed price');
      const record = {
        ...rows[0],
        _id: review.id,
        date: review.at,
        created_date: review.at,
        updated_date: review.at,
      };
      await db.collection('price_history').updateOne(
        {
          _id: record._id,
          item_id: record.item_id,
          license: record.license,
          branch_id: record.branch_id,
          field: record.field,
          old_value: record.old_value,
          new_value: record.new_value,
          changed_by_id: record.changed_by_id,
          date: record.date,
        },
        { $setOnInsert: record },
        { upsert: true, session }
      );
      return 1;
    }
    await db.collection('price_history').insertMany(rows, { session });
    return rows.length;
  }

  /** Recent tracked changes for one item, newest first. */
  async getPriceHistory(itemId, { limit = 200 } = {}) {
    try {
      const db = await BaseModel.getDb();
      const filter = { item_id: this.toObjectId(itemId) };
      if (BaseModel.license) filter.license = BaseModel.license;
      const rows = await db
        .collection('price_history')
        .find(filter)
        .sort({ date: -1 })
        .limit(Math.min(1000, Number(limit) || 200))
        .toArray();
      return { status: true, data: rows };
    } catch (error) {
      return { status: false, data: [], message: error.message };
    }
  }

  /** Recent bulk price runs, newest first, paginated - the pricing tab's audit
   *  list of who raised or lowered what, when, and on how many items. */
  async getBulkPriceUpdates({ limit = 20, skip = 0 } = {}) {
    try {
      const db = await BaseModel.getDb();
      const filter = {};
      if (BaseModel.license) filter.license = BaseModel.license;
      const col = db.collection('bulk_price_updates');
      const lim = Math.min(100, Math.max(1, Number(limit) || 20));
      const sk = Math.max(0, Number(skip) || 0);
      const [rows, total] = await Promise.all([
        col.find(filter).sort({ date: -1 }).skip(sk).limit(lim).toArray(),
        col.countDocuments(filter),
      ]);
      return { status: true, data: rows, total };
    } catch (error) {
      return { status: false, data: [], total: 0, message: error.message };
    }
  }

  /*
   * Raise or lower prices across many items at once - all items, or one
   * category - by a percentage or a flat amount, on any one price field. Every
   * item that actually changes is written to price_history with process
   * 'Bulk', so the change is auditable exactly like a single edit. Prices are
   * clamped at zero and rounded to two decimals.
   */
  /*
   * The price rules a bulk change must not quietly break.
   *
   * After a proposed change sets `field` to `newV`, the selling price must not
   * end up ABOVE the MRP (an increase gone too far) nor BELOW the company/cost
   * price (a decrease that sells at a loss). Each is only judged when the
   * reference price is actually set - an item with no MRP or no cost recorded
   * is not a violation, just unconfigured. Returns the broken rule, or null.
   */
  _priceRuleViolation(item, field, newV) {
    let sell = Number(item.selling_price) || 0;
    let mrp = Number(item.mrp_price) || 0;
    let cost = Number(item.company_price) || 0;
    if (field === 'selling_price') sell = newV;
    else if (field === 'mrp_price') mrp = newV;
    else if (field === 'company_price') cost = newV;
    if (mrp > 0 && sell > mrp) return { rule: 'exceeds_mrp', selling: sell, limit: mrp };
    if (cost > 0 && sell < cost) return { rule: 'below_cost', selling: sell, limit: cost };
    return null;
  }

  // Validate + normalise a bulk-price request. Returns { error } or the parts.
  _bulkPriceParams({ field, op, value, direction }) {
    const allowedFields = ['mrp_price', 'company_price', 'selling_price'];
    if (!allowedFields.includes(field)) return { error: 'Unknown price field' };
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) return { error: 'Enter a valid amount' };
    if (op !== 'percent' && op !== 'amount') return { error: 'Choose percent or amount' };
    const sign = direction === 'decrease' ? -1 : 1;
    const compute = (oldV) => {
      const delta = op === 'percent' ? (oldV * amount) / 100 : amount;
      return Math.max(0, Math.round((oldV + sign * delta) * 100) / 100);
    };
    return { amount, sign, compute };
  }

  _bulkPriceFilter({ scope, categoryId }, context) {
    const filter = {};
    if (BaseModel.license) filter.license = BaseModel.license;
    if (context.branchId) {
      const b = this.toObjectId(context.branchId);
      filter.$or = [{ 'branch_access.branch_id': b }, { branch_id: b }];
    }
    if (scope === 'category') {
      if (!categoryId) return { error: 'Choose a category' };
      filter.category_id = this.toObjectId(categoryId);
    }
    return { filter };
  }

  /*
   * Dry-run a bulk price change: compute what it would do WITHOUT writing, and
   * report how many items would change and which would break a price rule
   * (selling above MRP, or selling below cost). This is the "check feasible"
   * step - the shop sees the damage before it happens, including on a decrease
   * that would sell below cost, not just an increase past MRP.
   */
  async previewBulkUpdatePrices(
    { scope, categoryId, field, op, value, direction } = {},
    context = {}
  ) {
    const parts = this._bulkPriceParams({ field, op, value, direction });
    if (parts.error) return { status: false, message: parts.error };
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };

    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, {
        projection: { name: 1, mrp_price: 1, company_price: 1, selling_price: 1 },
      })
      .toArray();

    let willChange = 0;
    const exceedsMrp = [];
    const belowCost = [];
    for (const it of items) {
      const oldV = Number(it[field]) || 0;
      const newV = parts.compute(oldV);
      if (newV !== oldV) willChange += 1;
      const v = this._priceRuleViolation(it, field, newV);
      if (!v) continue;
      const row = { name: it.name || '', old_value: oldV, new_value: newV, limit: v.limit };
      if (v.rule === 'exceeds_mrp' && exceedsMrp.length < 100) exceedsMrp.push(row);
      if (v.rule === 'below_cost' && belowCost.length < 100) belowCost.push(row);
    }

    return {
      status: true,
      data: {
        total: items.length,
        willChange,
        exceedsMrpCount: exceedsMrp.length,
        belowCostCount: belowCost.length,
        exceedsMrp,
        belowCost,
      },
      message: 'Preview ready',
    };
  }

  async bulkUpdatePrices(
    { scope, categoryId, field, op, value, direction, skipViolations } = {},
    context = {}
  ) {
    const parts = this._bulkPriceParams({ field, op, value, direction });
    if (parts.error) return { status: false, message: parts.error };
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };

    const collection = await this.getCollection(this.collectionName);
    const filter = built.filter;

    const items = await collection
      .find(filter, {
        projection: {
          [field]: 1,
          name: 1,
          branch_id: 1,
          mrp_price: 1,
          company_price: 1,
          selling_price: 1,
        },
      })
      .toArray();
    if (!items.length)
      return {
        status: true,
        data: { updated: 0, total: 0, skipped: 0 },
        message: 'No items matched',
      };

    const now = new Date();
    const db = await BaseModel.getDb();
    // One id for this whole run: stamped on every item row it writes and on the
    // batch record below, so the run and the items it touched link both ways.
    const batchId = new ObjectId();
    // Same label/value_type the single-edit path writes, so the History view
    // renders a bulk change identically to a hand edit.
    const fieldMeta = TRACKED_FIELDS.find((f) => f.field === field) || {
      label: field,
      type: 'money',
    };
    const priceRows = [];
    let updated = 0;
    let skipped = 0;
    for (const it of items) {
      const oldV = Number(it[field]) || 0;
      const newV = parts.compute(oldV);
      if (newV === oldV) continue;
      // When asked, leave alone any item this change would push over MRP or
      // under cost, and count it, rather than writing a price that breaks a rule.
      if (skipViolations && this._priceRuleViolation(it, field, newV)) {
        skipped += 1;
        continue;
      }
      const priceResult = await collection.updateOne(
        { _id: it._id, ...(field === 'selling_price' ? sellingPriceHold.writable(newV, now) : {}) },
        {
          $set: {
            [field]: newV,
            updated_date: now,
            updated_by: context.userName || '',
            updated_by_id: context.userId || null,
          },
        }
      );
      if (!priceResult.modifiedCount) {
        skipped += 1;
        continue;
      }
      updated += 1;
      priceRows.push({
        item_id: it._id,
        item_name: it.name || '',
        branch_id: it.branch_id || null,
        field,
        label: fieldMeta.label,
        value_type: fieldMeta.type,
        old_value: oldV,
        new_value: newV,
        process: 'Bulk',
        batch_id: batchId, // links this item row to the bulk run below
        changed_by: context.userName || '',
        changed_by_id: context.userId || null,
        date: now,
        created_date: now,
        updated_date: now,
        license: BaseModel.license || null,
      });
    }
    if (priceRows.length) {
      await db
        .collection('price_history')
        .insertMany(priceRows)
        .catch(() => {});
    }
    // Batch-level audit: one row per bulk run, so "who changed what, when, to how
    // many items" reads as a single event rather than being reconstructed from
    // the item rows. Only written when something actually changed.
    if (updated > 0) {
      await db
        .collection('bulk_price_updates')
        .insertOne({
          _id: batchId,
          field,
          label: fieldMeta.label,
          scope: scope === 'category' ? 'category' : 'all',
          category_id: scope === 'category' ? this.toObjectId(categoryId) : null,
          op, // 'percent' | 'amount'
          direction, // 'increase' | 'decrease'
          value: Number(value) || 0,
          items_changed: updated,
          items_matched: items.length,
          items_skipped: skipped,
          changed_by: context.userName || '',
          changed_by_id: context.userId || null,
          date: now,
          created_date: now,
          license: BaseModel.license || null,
        })
        .catch(() => {});
    }
    return {
      status: true,
      data: { updated, total: items.length, skipped, batch_id: batchId },
      message:
        `Updated ${updated} of ${items.length} item(s)` +
        (skipped
          ? `, skipped ${skipped} due to price rules or a selling-price hold. Review held prices in Edit prices.`
          : ''),
    };
  }

  /** Recent bulk stock runs, newest first, paginated - the audit list of who
   *  added or removed stock, when, and on how many items. Mirrors
   *  getBulkPriceUpdates but reads the bulk_stock_updates collection. */
  async getBulkStockUpdates({ limit = 20, skip = 0 } = {}) {
    try {
      const db = await BaseModel.getDb();
      const filter = {};
      if (BaseModel.license) filter.license = BaseModel.license;
      const col = db.collection('bulk_stock_updates');
      const lim = Math.min(100, Math.max(1, Number(limit) || 20));
      const sk = Math.max(0, Number(skip) || 0);
      const [rows, total] = await Promise.all([
        col.find(filter).sort({ date: -1 }).skip(sk).limit(lim).toArray(),
        col.countDocuments(filter),
      ]);
      return { status: true, data: rows, total };
    } catch (error) {
      return { status: false, data: [], total: 0, message: error.message };
    }
  }

  // Validate + normalise a bulk-stock request. Stock has a single field
  // (available_quantity), so unlike price there is nothing to choose. Returns
  // { error } or { amount, sign, compute }. Stock is clamped at zero and rounded
  // to two decimals - weight-priced items can carry fractional quantity.
  _bulkStockParams({ op, value, direction }) {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) return { error: 'Enter a valid quantity' };
    if (op !== 'percent' && op !== 'amount') return { error: 'Choose percent or amount' };
    const sign = direction === 'decrease' ? -1 : 1;
    const compute = (oldV) => {
      const delta = op === 'percent' ? (oldV * amount) / 100 : amount;
      return Math.max(0, Math.round((oldV + sign * delta) * 100) / 100);
    };
    return { amount, sign, compute };
  }

  /*
   * Minutes somebody actually typed, or null.
   *
   * A number or the text of one, and nothing else. Number(null) is 0 and
   * Number('') is 0, so a form that failed to read its box - or an older
   * client that omits the field - would otherwise arrive as a confident
   * request to set every dish in the shop to zero minutes, which reads on the
   * menu as "ready instantly" and feeds the busy-kitchen median a floor of
   * nothing. Refusing is the only safe reading of a question nobody answered.
   */
  _prepMinutesAsked(minutes) {
    if (typeof minutes !== 'number' && typeof minutes !== 'string') return null;
    if (String(minutes).trim() === '') return null;
    const n = Math.round(Number(minutes));
    if (!Number.isFinite(n) || n < 0 || n > 24 * 60) return null;
    return n;
  }

  /*
   * HOW LONG A SECTION TAKES.
   *
   * `prep_minutes` is read by two things that both matter and both go quiet
   * without it: the dish sheet says "takes about 20 minutes" so a customer can
   * decide before they order, and the busy-kitchen notice uses the shop's
   * MEDIAN prep time as its round length - so a menu with no prep times can
   * tell somebody the kitchen is behind and never by how much.
   *
   * Counted on the live production shop the day this was written: 272 dishes,
   * ZERO with a prep time. Not because the shop disagrees with the idea - the
   * field is on the item form and always has been - but because entering it
   * means opening 272 dishes, and nobody does that. A number no one can enter
   * is a number no one has.
   *
   * And a kitchen already thinks in sections: breads come off the tawa in
   * eight minutes, biryani is thirty, a papad is three. So the scope is the
   * one the bulk price, stock and spice tools already use.
   *
   * ONLY THE EMPTY ONES, BY DEFAULT. A shop that has tuned a handful of dishes
   * by hand has done the most valuable work on this whole field, and a blanket
   * write would erase exactly that. Overwriting is available and has to be
   * asked for.
   */
  async previewPrepMinutes({ scope, categoryId, minutes, onlyEmpty } = {}, context = {}) {
    const wanted = this._prepMinutesAsked(minutes);
    if (wanted === null) {
      return { status: false, message: 'Enter how many minutes, from 0 to 1440' };
    }
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };

    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, { projection: { name: 1, prep_minutes: 1 } })
      .toArray();

    const spare = onlyEmpty !== false;
    const changing = items.filter((it) => {
      const had = Number(it.prep_minutes) || 0;
      if (spare && had > 0) return false;
      return had !== wanted;
    });

    return {
      status: true,
      data: {
        total: items.length,
        willChange: changing.length,
        /* What a cautious run would leave alone, said out loud: a shop that
           sees "84 would change, 12 left as they are" learns that its own
           twelve are safe without having to trust the wording. */
        keeping: spare ? items.filter((it) => Number(it.prep_minutes) > 0).length : 0,
        minutes: wanted,
        sample: changing.slice(0, 100).map((it) => ({
          name: it.name || '',
          old_value: Number(it.prep_minutes) || 0,
          new_value: wanted,
        })),
      },
      message: 'Preview ready',
    };
  }

  /** Write it. See previewPrepMinutes for why the default spares what is set. */
  async setPrepMinutes({ scope, categoryId, minutes, onlyEmpty } = {}, context = {}) {
    const wanted = this._prepMinutesAsked(minutes);
    if (wanted === null) {
      return { status: false, message: 'Enter how many minutes, from 0 to 1440' };
    }
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };

    const filter = { ...built.filter, prep_minutes: { $ne: wanted } };
    /* Absent, zero and null all mean "not said" on this field, and a shop
       sparing its own numbers means sparing the ones that are really there. */
    if (onlyEmpty !== false)
      filter.$and = [
        { $or: [{ prep_minutes: { $in: [null, 0] } }, { prep_minutes: { $exists: false } }] },
      ];

    const collection = await this.getCollection(this.collectionName);
    const result = await collection.updateMany(filter, { $set: { prep_minutes: wanted } });

    const changed = result.modifiedCount || 0;
    return {
      status: true,
      data: { changed, minutes: wanted },
      message: changed
        ? `${changed} dish(es) updated`
        : 'Nothing to change: those dishes already say that',
    };
  }

  /*
   * WHICH DISHES LET A CUSTOMER SAY HOW HOT, ALL AT ONCE.
   *
   * The tick is per dish on purpose - a kitchen that batch-cooks its gravy
   * cannot make one portion mild - but "per dish" and "one dish at a time" are
   * not the same thing. A restaurant with 272 dishes that has to open every
   * one of them to tick a box does not turn the feature on; it leaves it off
   * and the customer goes on typing "less spicy" into a note.
   *
   * The unit a kitchen actually thinks in is the SECTION. Curries and biryanis
   * can be cooked to order; desserts and drinks cannot. So this takes the same
   * scope the bulk price and bulk stock tools take - everything, or one
   * category - and the shop corrects the handful of exceptions by hand.
   *
   * Nothing here is irreversible: `offer: false` takes it back off, over the
   * same scope, and a dish that is already right is not written at all.
   */
  async previewSpiceChoice({ scope, categoryId, offer } = {}, context = {}) {
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };
    const wanted = offer === true || offer === 'true';

    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, { projection: { name: 1, spice_choice: 1 } })
      .toArray();

    /*
     * WOULD CHANGE, not "matches". A shop that runs this twice should be told
     * nothing is left to do, rather than being shown the same number again and
     * left wondering whether the first run worked.
     */
    const changing = items.filter((it) => (it.spice_choice === true) !== wanted);
    return {
      status: true,
      data: {
        total: items.length,
        willChange: changing.length,
        offer: wanted,
        sample: changing.slice(0, 100).map((it) => ({ name: it.name || '' })),
      },
      message: 'Preview ready',
    };
  }

  /** Offer the choice, or take it back, across a scope. See above. */
  async setSpiceChoice({ scope, categoryId, offer } = {}, context = {}) {
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };
    const wanted = offer === true || offer === 'true';

    const collection = await this.getCollection(this.collectionName);
    /* Only the rows that are wrong: an untouched dish keeps its updated_date,
       which is what the item list sorts and what a shop reads as "changed". */
    const result = await collection.updateMany(
      { ...built.filter, spice_choice: { $ne: wanted } },
      { $set: { spice_choice: wanted } }
    );

    const changed = result.modifiedCount || 0;
    return {
      status: true,
      data: { changed, offer: wanted },
      message: changed
        ? `${changed} dish(es) updated`
        : 'Nothing to change: those dishes are already set that way',
    };
  }

  /*
   * Dry-run a bulk stock change: compute what it would do WITHOUT writing, and
   * report how many items would change, with a small sample. The "check" step
   * so the shop sees the effect before committing.
   */
  async previewBulkUpdateStock({ scope, categoryId, op, value, direction } = {}, context = {}) {
    const parts = this._bulkStockParams({ op, value, direction });
    if (parts.error) return { status: false, message: parts.error };
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };

    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, {
        projection: { name: 1, available_quantity: 1 },
      })
      .toArray();

    let willChange = 0;
    const sample = [];
    for (const it of items) {
      const oldV = Number(it.available_quantity) || 0;
      const newV = parts.compute(oldV);
      if (newV === oldV) continue;
      willChange += 1;
      if (sample.length < 100)
        sample.push({ name: it.name || '', old_value: oldV, new_value: newV });
    }

    return {
      status: true,
      data: { total: items.length, willChange, sample },
      message: 'Preview ready',
    };
  }

  /*
   * Add to or remove from available stock across many items at once - all items,
   * or one category - by a flat quantity or a percentage. Every item that
   * actually changes AND is inventory-tracked is written to stocklogs with
   * process 'Bulk Stock', so the movement is auditable exactly like a single
   * hand edit. Stock is clamped at zero.
   */
  async bulkUpdateStock({ scope, categoryId, op, value, direction, note } = {}, context = {}) {
    const parts = this._bulkStockParams({ op, value, direction });
    if (parts.error) return { status: false, message: parts.error };
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };
    // A free-text reason the shopkeeper can attach to the run ("new delivery",
    // "stock take correction"), carried onto every stock-log row and the batch
    // record so later readers see why the numbers moved. Capped so it cannot
    // bloat the audit.
    const cleanNote = String(note || '')
      .trim()
      .slice(0, 500);

    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, {
        projection: {
          available_quantity: 1,
          name: 1,
          branch_id: 1,
          barcode_id: 1,
          track_inventory: 1,
        },
      })
      .toArray();
    if (!items.length)
      return {
        status: true,
        data: { updated: 0, total: 0, skipped: 0 },
        message: 'No items matched',
      };

    const now = new Date();
    const db = await BaseModel.getDb();
    // One id for the whole run: stamped on the batch record so the run reads as
    // a single event.
    const batchId = new ObjectId();

    // Stock logs record real opening/closing balances unless the branch turned
    // that off (then they read 'N/A'); the log row itself is still written.
    const branchObjectId = context.branchId ? this.toObjectId(context.branchId) : null;
    let stockLogStatus = true;
    if (branchObjectId) {
      const branchesCollection = await this.getCollection('branches');
      const branchDoc = await branchesCollection.findOne({ _id: branchObjectId });
      stockLogStatus = branchDoc?.stock_management_log !== false;
    }
    const stockLogsRepository = new StockLogsRepository();

    let updated = 0;
    for (const it of items) {
      const oldV = Number(it.available_quantity) || 0;
      const newV = parts.compute(oldV);
      if (newV === oldV) continue;
      await collection.updateOne(
        { _id: it._id },
        {
          $set: {
            available_quantity: newV,
            updated_date: now,
            updated_by: context.userName || '',
            updated_by_id: context.userId || null,
          },
        }
      );
      updated += 1;

      // Audit each changed, inventory-tracked item to stocklogs, exactly as the
      // single-edit path does. Same count convention: old - new, negated when
      // stock went up.
      if (it.track_inventory === true) {
        const diff = oldV - newV;
        const count = diff < 0 ? String(Math.abs(diff)) : '-' + String(diff);
        await stockLogsRepository
          .createStockLog({
            stocklog: stockLogStatus,
            branch_id: branchObjectId || it.branch_id || null,
            view_item_id: it._id,
            item_barcode_id: it.barcode_id,
            item_name: it.name,
            item_quantity: String(newV),
            process: 'Bulk Stock',
            reference: it.barcode_id,
            note: cleanNote,
            date: now,
            action: 'Add',
            opening_balance: String(oldV),
            closing_balance: String(newV),
            count: count,
            changed_by_userid: context.userId,
            changed_by: context.userName,
          })
          .catch(() => {});
      }
    }

    // Batch-level audit: one row per bulk run, so "who added how much stock to
    // how many items, when" reads as a single event. Only when something changed.
    if (updated > 0) {
      await db
        .collection('bulk_stock_updates')
        .insertOne({
          _id: batchId,
          field: 'available_quantity',
          label: 'Stock',
          scope: scope === 'category' ? 'category' : 'all',
          category_id: scope === 'category' ? this.toObjectId(categoryId) : null,
          op, // 'percent' | 'amount'
          direction, // 'increase' | 'decrease'
          value: Number(value) || 0,
          note: cleanNote,
          items_changed: updated,
          items_matched: items.length,
          items_skipped: 0,
          changed_by: context.userName || '',
          changed_by_id: context.userId || null,
          date: now,
          created_date: now,
          license: BaseModel.license || null,
        })
        .catch(() => {});
    }

    return {
      status: true,
      data: { updated, total: items.length, skipped: 0, batch_id: batchId },
      message: `Updated stock for ${updated} of ${items.length} item(s)`,
    };
  }

  /*
   * Set the selling price from a target margin in one move - the "40% margin"
   * button. For each item the new selling price is worked out FROM its cost
   * (company price), not nudged from an unknown base:
   *   margin mode  selling = cost / (1 - margin/100)   (margin is % OF selling)
   *   markup mode  selling = cost * (1 + margin/100)   (margin is % ON cost)
   * An item with no cost is left alone - there is nothing to base a margin on.
   */
  _marginCompute(mode, marginPct) {
    const m = Number(marginPct);
    return (cost) => {
      const c = Number(cost) || 0;
      if (c <= 0) return null; // no cost -> no basis for a margin
      const val = mode === 'markup' ? c * (1 + m / 100) : c / (1 - m / 100);
      return Math.round(val * 100) / 100;
    };
  }

  _validMargin(marginPct, mode) {
    const m = Number(marginPct);
    if (!Number.isFinite(m) || m < 0) return 'Enter a valid margin percentage';
    if (mode === 'margin' && m >= 100) return 'A margin of 100% or more is not possible';
    return null;
  }

  // Dry-run a margin change: what it would do, how many have no cost to base it
  // on, and how many would price above MRP - all without writing.
  async previewSetMargin({ scope, categoryId, margin, mode = 'margin' } = {}, context = {}) {
    const err = this._validMargin(margin, mode);
    if (err) return { status: false, message: err };
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };
    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, {
        projection: { name: 1, mrp_price: 1, company_price: 1, selling_price: 1 },
      })
      .toArray();
    const compute = this._marginCompute(mode, margin);
    let willChange = 0;
    let noCost = 0;
    const exceedsMrp = [];
    for (const it of items) {
      const newV = compute(it.company_price);
      if (newV == null) {
        noCost += 1;
        continue;
      }
      if (newV === (Number(it.selling_price) || 0)) continue;
      willChange += 1;
      const v = this._priceRuleViolation(it, 'selling_price', newV);
      if (v && v.rule === 'exceeds_mrp') {
        exceedsMrp.push({ name: it.name || '', selling: newV, limit: v.limit });
      }
    }
    return {
      status: true,
      data: {
        total: items.length,
        willChange,
        noCost,
        exceedsMrpCount: exceedsMrp.length,
        exceedsMrp: exceedsMrp.slice(0, 50),
      },
      message: 'preview',
    };
  }

  // Apply a target margin across all items or one category. Same guards, history
  // logging and batch-audit record as a bulk +/-, so a margin run is auditable
  // exactly like a hand edit.
  async bulkSetMargin(
    { scope, categoryId, margin, mode = 'margin', skipViolations } = {},
    context = {}
  ) {
    const err = this._validMargin(margin, mode);
    if (err) return { status: false, message: err };
    const built = this._bulkPriceFilter({ scope, categoryId }, context);
    if (built.error) return { status: false, message: built.error };
    const collection = await this.getCollection(this.collectionName);
    const items = await collection
      .find(built.filter, {
        projection: { name: 1, branch_id: 1, mrp_price: 1, company_price: 1, selling_price: 1 },
      })
      .toArray();
    if (!items.length)
      return {
        status: true,
        data: { updated: 0, total: 0, skipped: 0 },
        message: 'No items matched',
      };

    const now = new Date();
    const db = await BaseModel.getDb();
    const batchId = new ObjectId();
    const compute = this._marginCompute(mode, margin);
    const fieldMeta = TRACKED_FIELDS.find((f) => f.field === 'selling_price') || {
      label: 'Selling price',
      type: 'money',
    };
    const priceRows = [];
    let updated = 0;
    let skipped = 0;
    let noCost = 0;
    for (const it of items) {
      const oldV = Number(it.selling_price) || 0;
      const newV = compute(it.company_price);
      if (newV == null) {
        noCost += 1;
        continue;
      }
      if (newV === oldV) continue;
      if (skipViolations && this._priceRuleViolation(it, 'selling_price', newV)) {
        skipped += 1;
        continue;
      }
      const priceResult = await collection.updateOne(
        { _id: it._id, ...sellingPriceHold.writable(newV, now) },
        {
          $set: {
            selling_price: newV,
            updated_date: now,
            updated_by: context.userName || '',
            updated_by_id: context.userId || null,
          },
        }
      );
      if (!priceResult.modifiedCount) {
        skipped += 1;
        continue;
      }
      updated += 1;
      priceRows.push({
        item_id: it._id,
        item_name: it.name || '',
        branch_id: it.branch_id || null,
        field: 'selling_price',
        label: fieldMeta.label,
        value_type: fieldMeta.type,
        old_value: oldV,
        new_value: newV,
        process: 'Bulk',
        batch_id: batchId,
        changed_by: context.userName || '',
        changed_by_id: context.userId || null,
        date: now,
        created_date: now,
        updated_date: now,
        license: BaseModel.license || null,
      });
    }
    if (priceRows.length) {
      await db
        .collection('price_history')
        .insertMany(priceRows)
        .catch(() => {});
    }
    if (updated > 0) {
      await db
        .collection('bulk_price_updates')
        .insertOne({
          _id: batchId,
          field: 'selling_price',
          label: fieldMeta.label,
          scope: scope === 'category' ? 'category' : 'all',
          category_id: scope === 'category' ? this.toObjectId(categoryId) : null,
          op: mode === 'markup' ? 'markup' : 'margin',
          direction: 'margin',
          value: Number(margin) || 0,
          items_changed: updated,
          items_matched: items.length,
          items_skipped: skipped,
          changed_by: context.userName || '',
          changed_by_id: context.userId || null,
          date: now,
          created_date: now,
          license: BaseModel.license || null,
        })
        .catch(() => {});
    }
    return {
      status: true,
      data: { updated, total: items.length, skipped, noCost, batch_id: batchId },
      message:
        `Set ${mode === 'markup' ? 'markup' : 'margin'} ${margin}% on ${updated} of ${items.length} item(s)` +
        (skipped
          ? `, skipped ${skipped} due to price rules or a selling-price hold. Review held prices in Edit prices.`
          : '') +
        (noCost ? `, ${noCost} have no cost price` : ''),
    };
  }

  /*
   * Rollback for a half-created variant family (V1): these rows were never
   * visible to anyone, so this is a hard delete - no recycle_bin tombstone
   * (a tombstone would SYNC the non-event fleet-wide) - and their freshly
   * written 'Add Item' stock logs go with them.
   */
  /*
   * Remove the demo data for good, and refuse to remove anything real.
   *
   * The switch hides; this destroys. So the whole value of it is in what it
   * declines to touch:
   *
   *   SOLD. A demo item exists to be rung up - that is how somebody finds out
   *   whether the till suits them - and a sale line stores item_id. Delete the
   *   item and the sale becomes a purchase of a product that does not exist.
   *   The sale is real even though the product was not, so nothing can put
   *   that right afterwards.
   *
   *   RECEIVED. Same argument for a purchase or a stock receipt.
   *
   *   EDITED. Changing the price on a sample and putting it on the shelf is
   *   how a small shop starts its real catalogue. By the time they press this
   *   button that row is THEIRS, whatever tag it still carries.
   *
   * What survives is reported by name, not counted. "Removed 128, kept 6"
   * invites the question this function already knows the answer to, and a
   * silent partial delete is worse than no delete at all.
   *
   * Soft, not hard: del_status is what the Recycle Bin reads, so this is still
   * undoable by the shop that asked for it. A hard delete here would make
   * "permanent" mean permanent in a way nobody asked for.
   */
  /**
   * How many samples this shop still has, kind by kind.
   *
   * A shopkeeper asking "how do I get rid of the demo data" is really asking
   * two things: where the button is, and how much of what they are looking at
   * is not theirs. A screen that can answer the second is worth far more than
   * one that only offers the first, so the counts are read here and said on
   * the dashboard.
   *
   * Never throws: a count that cannot be taken is zero for that kind, and a
   * dashboard that cannot read the meter is not a broken dashboard.
   *
   * @returns {Promise<{counts: Object, total: number}>}
   */
  async demoCounts({ branchId, licenseId } = {}) {
    const branch = this.toObjectId(branchId);
    const license = this.toObjectId(licenseId);
    if (!branch || !license) return { counts: {}, total: 0 };

    const ids = (value) => ({ $in: [value, String(value)] });
    /* Which field carries the branch, and what "still here" means, differ by
       collection: items are soft-deleted into the Recycle Bin and people
       carry is_deleted, while a sale or a purchase is simply there or not. */
    const KINDS = [
      ['items', 'branch_access.branch_id', { del_status: { $ne: 1 } }],
      ['sales', 'branch_id', {}],
      ['receivings', 'branch_id', {}],
      ['quotes', 'branch_id', {}],
      ['customers', 'branch_id', { is_deleted: { $ne: true } }],
      ['suppliers', 'branch_id', { is_deleted: { $ne: true } }],
    ];

    const counts = {};
    await Promise.all(
      KINDS.map(async ([name, branchField, alive]) => {
        try {
          const collection = await this.getCollection(name);
          counts[name] = await collection.countDocuments({
            ...demoData.seededClause(name),
            [branchField]: ids(branch),
            license: ids(license),
            ...alive,
          });
        } catch (e) {
          console.error(`demoCounts: could not count ${name}:`, e.message);
          counts[name] = 0;
        }
      })
    );

    const total = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
    return { counts, total };
  }

  async purgeDemoData({
    branchId,
    licenseId,
    user,
    replacing = false,
    clearRelatedSales = false,
  } = {}) {
    if (clearRelatedSales) {
      return require('../services/demo-clean-start').clear(this, { branchId, licenseId, user });
    }
    const items = await this.getCollection(this.collectionName);
    const branch = this.toObjectId(branchId);
    const license = this.toObjectId(licenseId);

    /*
     * The sample sales and quotes go FIRST, and the order is the point.
     *
     * A demo sale references demo items. Remove the items while those sales
     * still exist and every one of them is protected as "sold" - so the demo
     * data would refuse to remove itself, held in place by its own samples.
     *
     * These are hard deletes, unlike the items. A sample sale is not a record
     * of anything that happened, so keeping it in the Recycle Bin would only
     * put invented money somewhere a shop can restore it from by accident.
     */
    let salesRemoved = 0;
    let quotesRemoved = 0;
    let purchasesRemoved = 0;
    let peopleRemoved = 0;
    try {
      /*
       * Tagged, or shaped like a sample.
       *
       * Sales, purchases and quotes only started carrying demo_pack in
       * August 2026. A shop seeded before that has samples no tag can find,
       * and they were the ones still sitting in the Purchase History after
       * the switch promised to remove them. The seeder's own numbering -
       * R-DEMO-000001 beside the shop's own R-000001 - finds them, and no
       * real document is ever numbered that way.
       *
       * Both id shapes are matched as well: a branch that reached a seeder
       * as a string wrote strings, and an ObjectId-only filter would delete
       * nothing while reporting success.
       */
      const demoScopeFor = (collection) => ({
        ...demoData.seededClause(collection),
        branch_id: { $in: [branch, String(branch)] },
        license: { $in: [license, String(license)] },
      });
      const salesCol = await this.getCollection('sales');
      salesRemoved = (await salesCol.deleteMany(demoScopeFor('sales'))).deletedCount || 0;
      const quotesCol = await this.getCollection('quotes');
      quotesRemoved = (await quotesCol.deleteMany(demoScopeFor('quotes'))).deletedCount || 0;
      /* The sample purchases leave with the sample sales, or a Purchase
         History full of DEMO rows survives the switch that promised to
         remove them. */
      const receivingsCol = await this.getCollection('receivings');
      purchasesRemoved =
        (await receivingsCol.deleteMany(demoScopeFor('receivings'))).deletedCount || 0;
      /* The sample people go with them. A demo customer left behind after the
         samples are cleared is a stranger in the shop's own list, and nothing
         on the row says where they came from. */
      const customersCol = await this.getCollection('customers');
      peopleRemoved += (await customersCol.deleteMany(demoScopeFor('customers'))).deletedCount || 0;
      const suppliersCol = await this.getCollection('suppliers');
      peopleRemoved += (await suppliersCol.deleteMany(demoScopeFor('suppliers'))).deletedCount || 0;
    } catch (e) {
      /* Leaving the products behind is the safe half. Reported rather than
         thrown, because a shop asking to clear samples should not be told the
         whole thing failed when most of it worked. */
      console.error('purgeDemoData: sample sales/quotes:', e.message);
    }

    const scope = { demo_pack: { $exists: true }, 'branch_access.branch_id': branch, license };
    const candidates = await items
      .find(scope, { projection: { _id: 1, name: 1, demo_seeded_at: 1, updated_date: 1 } })
      .toArray();

    if (!candidates.length) {
      return {
        status: true,
        removed: 0,
        salesRemoved,
        quotesRemoved,
        purchasesRemoved,
        kept: [],
        message:
          salesRemoved || quotesRemoved || purchasesRemoved
            ? `Removed ${salesRemoved} sample sale(s), ${quotesRemoved} sample quote(s) and ${purchasesRemoved} sample purchase(s).`
            : 'There is no demo data to remove.',
      };
    }

    /* Both shapes, because item_id is stored as a string in some collections
       and an ObjectId in others. Matching only one silently finds nothing,
       which here means deleting something that was sold. */
    const ids = candidates.map((c) => c._id);
    const idPairs = ids.flatMap((id) => [id, String(id)]);

    const used = new Set();
    const noteUsed = (rows, pick) => {
      for (const r of rows) {
        for (const v of pick(r)) if (v) used.add(String(v));
      }
    };

    try {
      const sales = await this.getCollection('sales');
      noteUsed(
        await sales
          .find({ 'items.item_id': { $in: idPairs } }, { projection: { 'items.item_id': 1 } })
          .toArray(),
        (r) => (r.items || []).map((i) => i.item_id)
      );
    } catch (e) {
      /* Unreadable history is not permission to delete. Treat every candidate
         as used rather than guess - the cost is that nothing is removed and
         somebody asks why, which is recoverable. */
      console.error('purgeDemoData: could not read sales:', e.message);
      return {
        status: false,
        removed: 0,
        kept: [],
        message: 'Could not check the sales history, so nothing was removed.',
      };
    }

    try {
      const receivings = await this.getCollection('receivings');
      noteUsed(
        await receivings
          .find({ 'items.item_id': { $in: idPairs } }, { projection: { 'items.item_id': 1 } })
          .toArray(),
        (r) => (r.items || []).map((i) => i.item_id)
      );
    } catch (e) {
      console.error('purgeDemoData: could not read receivings:', e.message);
      return {
        status: false,
        removed: 0,
        kept: [],
        message: 'Could not check the purchase history, so nothing was removed.',
      };
    }

    const kept = [];
    const removable = [];
    for (const c of candidates) {
      if (used.has(String(c._id))) {
        kept.push({ name: c.name, why: 'sold or received' });
        continue;
      }
      /*
       * "EDITED" IS A GUESS, AND A TRADE SWITCH IS NOT THE PLACE FOR ONE.
       *
       * Owner, looking at a restaurant menu with an A5 ruled notebook and a
       * pack of laundry clips still in it: "i installed cafe restaurant demo
       * data but system may be not deleted the exsiting demo data from
       * existing data. it need to be wiped first and install restuarent demo
       * data."
       *
       * He is right, and this rule is why it happened. The heuristic is
       * `updated_date` later than `demo_seeded_at`, which is a good guess for
       * "the shop changed this" on the Remove button - and a bad one here,
       * because the seeder itself bumps updated_date on any row it touches in
       * a second pass (rewriting an image path after the dataset zip is
       * extracted is enough). Those rows are not the shop's work. They are
       * the PREVIOUS PACK's, and leaving a handful of them behind is how a
       * restaurant ends up selling stationery.
       *
       * What is NOT relaxed is the rule above: an item referenced by a sale
       * or a receiving that is not itself demo data stays, always. That one
       * is a fact rather than a guess - somebody rang it up on the till - and
       * deleting it would leave a real sale pointing at nothing.
       */
      const seeded = c.demo_seeded_at ? new Date(c.demo_seeded_at).getTime() : 0;
      const touched = c.updated_date ? new Date(c.updated_date).getTime() : 0;
      /* A second of slack: the seed writes created_date and updated_date in
         the same pass, and clock resolution should not make every row look
         edited. */
      if (!replacing && seeded && touched && touched > seeded + 1000) {
        kept.push({ name: c.name, why: 'you have edited it' });
        continue;
      }
      removable.push(c._id);
    }

    let removed = 0;
    if (removable.length) {
      const now = new Date();
      const r = await items.updateMany(
        { _id: { $in: removable }, license },
        {
          $set: {
            del_status: 1,
            deleted_date: now,
            updated_date: now,
            deleted_by: (user && (user.name || user.username)) || 'System',
          },
        }
      );
      removed = r.modifiedCount || 0;
    }

    /*
     * Categories go only when nothing is left in them. A demo category still
     * holding a product the shop kept is now their category, and emptying the
     * shelf label out from under a product is its own small disaster.
     */
    let categoriesRemoved = 0;
    try {
      const cats = await this.getCollection('categories');
      const demoCats = await cats
        .find(
          { demo_pack: { $exists: true }, branch_id: branch, license },
          { projection: { _id: 1 } }
        )
        .toArray();
      for (const cat of demoCats) {
        const remaining = await items.countDocuments({
          category_id: cat._id,
          'branch_access.branch_id': branch,
          license,
          /* LIVE products only. The purge itself soft-deletes the samples
             into the Recycle Bin, so counting binned rows meant every demo
             category was held in place by the very products this purge had
             just removed - "switch off demo data" left the categories
             standing, every time, and nothing said why. */
          del_status: { $nin: [1, '1', true] },
        });
        if (remaining === 0) {
          await cats.deleteOne({ _id: cat._id, license });
          categoriesRemoved++;
        }
      }
    } catch (e) {
      /* The products are gone either way; a leftover empty category is untidy,
         not harmful, and must not turn a successful removal into a failure. */
      console.error('purgeDemoData: category cleanup:', e.message);
    }

    /*
     * Units, by the category rule: a demo unit still measuring anything
     * alive - a sample the shop sold or edited (kept above), an item of
     * their own that adopted it - is now the shop's unit and stays. Only a
     * unit measuring nothing leaves. Seed and purge are a pair: the seed
     * writes these rows (install.service demo units), so the switch that
     * promises "removed" must know how to remove them.
     */
    let unitsRemoved = 0;
    try {
      const unitsCol = await this.getCollection('unit');
      const demoUnits = await unitsCol
        .find(
          { demo_pack: { $exists: true }, branch_id: branch, license },
          { projection: { _id: 1 } }
        )
        .toArray();
      for (const u of demoUnits) {
        const remaining = await items.countDocuments({
          /* unit_id is an ObjectId on rows the seed wrote and a string on
             rows some editors write; matching one shape silently keeps or
             orphans the other. */
          unit_id: { $in: [u._id, String(u._id)] },
          'branch_access.branch_id': branch,
          license,
          del_status: { $nin: [1, '1', true] },
        });
        if (remaining === 0) {
          await unitsCol.deleteOne({ _id: u._id, license });
          unitsRemoved++;
        }
      }
    } catch (e) {
      console.error('purgeDemoData: unit cleanup:', e.message);
    }

    return {
      status: true,
      removed,
      categoriesRemoved,
      unitsRemoved,
      salesRemoved,
      purchasesRemoved,
      quotesRemoved,
      peopleRemoved,
      kept,
      message: kept.length
        ? `Removed ${removed} sample product${removed === 1 ? '' : 's'}. Kept ${kept.length}: ` +
          kept
            .slice(0, 6)
            .map((k) => `${k.name} (${k.why})`)
            .join(', ') +
          (kept.length > 6 ? ` and ${kept.length - 6} more` : '') +
          '.'
        : `Removed ${removed} sample product${removed === 1 ? '' : 's'}.`,
    };
  }

  async hardDeleteItems(ids, { licenseId } = {}) {
    const objectIds = (ids || [])
      .map((v) => (ObjectId.isValid(String(v)) ? new ObjectId(String(v)) : null))
      .filter(Boolean);
    if (!objectIds.length) return { deleted: 0 };
    const filter = { _id: { $in: objectIds } };
    if (licenseId && ObjectId.isValid(String(licenseId))) {
      filter.license = new ObjectId(String(licenseId));
    }
    const collection = await this.getCollection(this.collectionName);
    const r = await collection.deleteMany(filter);
    try {
      const logs = await this.getCollection('stocklogs');
      await logs.deleteMany({ view_item_id: { $in: objectIds } });
    } catch (e) {
      /* debris, not data - never fail the rollback over it */
    }
    return { deleted: r.deletedCount || 0 };
  }

  /** Every member of one variant family, for the edit page's strip (V1). */
  async getFamily(groupId, context = {}) {
    if (!groupId || !ObjectId.isValid(String(groupId))) {
      return { status: false, data: null, message: 'Not a valid family id' };
    }
    const filter = { variant_group_id: new ObjectId(String(groupId)) };
    if (context.branchId)
      Object.assign(filter, itemBarcodes.branchScope(new ObjectId(String(context.branchId))));
    if (context.licenseId && ObjectId.isValid(String(context.licenseId))) {
      filter.license = new ObjectId(String(context.licenseId));
    }
    const collection = await this.getCollection(this.collectionName);
    const rows = await collection
      .find(filter, {
        projection: {
          name: 1,
          variant_value: 1,
          variant_axis: 1,
          variant_parent_name: 1,
          parcel_charge: 1,
          selling_price: 1,
          available_quantity: 1,
          track_inventory: 1,
          barcode_id: 1,
        },
      })
      .sort({ variant_value: 1 })
      .toArray();
    return {
      status: true,
      data: rows.map((r) => ({
        id: String(r._id),
        name: r.name || '',
        variant_value: r.variant_value || '',
        variant_axis: r.variant_axis || '',
        variant_parent_name: r.variant_parent_name || '',
        parcel_charge: Number(r.parcel_charge) || 0,
        selling_price: r.selling_price || 0,
        available_quantity: r.available_quantity || 0,
        track_inventory: r.track_inventory === true,
        barcode_id: r.barcode_id || '',
      })),
      message: 'success',
    };
  }

  async upsertItem(data, id = '', context = {}) {
    // The caller holds the shop lock through transaction commit, including all SKU allocations.
    if (!id && context.familyTransaction?.session?.inTransaction())
      return this._upsertItem(data, id, context);
    return itemBarcodes.withWriteLock(context, () => this._upsertItem(data, id, context));
  }

  async _upsertItem(data, id = '', context = {}) {
    const session = context.familyTransaction?.session;
    try {
      const collection = await this.getCollection(this.collectionName);

      const branchId = context.branchId;
      const licenseId = context.licenseId;

      if (!branchId || !licenseId) {
        return {
          status: false,
          message: 'Branch and license context required',
          data: null,
        };
      }

      const branchObjectId =
        branchId && ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId =
        licenseId && ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;

      const branch = await Branch.findOne({
        _id: branchObjectId,
        license: licenseObjectId,
      })
        .select('branch_name item_stock_default')
        .lean();
      if (!branch) {
        return {
          status: false,
          message: 'Active branch does not belong to the current license',
          data: null,
        };
      }

      // Check for existing item with same details
      const existingFilter = {
        'branch_access.branch_id': branchObjectId,
        license: licenseObjectId,
        name: data.name,
        barcode_id: data.barcode_id,
        mrp_price: parseFloat(data.mrp_price),
        company_price: parseFloat(data.company_price),
        selling_price: parseFloat(data.selling_price),
      };

      const existing = await collection.findOne(existingFilter, { session });
      if (existing && existing._id.toString() !== id) {
        const duplicateCode = itemBarcodes
          .codes(data)
          .find((code) => itemBarcodes.codes(existing).includes(code));
        if (duplicateCode)
          return {
            status: 'exist',
            message: itemBarcodes.conflictMessage(duplicateCode, existing),
            data: null,
          };
        return {
          status: 'exist',
          message: 'This item details already exist in our system',
          data: null,
        };
      }

      /*
       * Barcode uniqueness, per branch. Two items answering one scan corrupts
       * scan-to-sell - the till adds whichever the index returns first. The
       * check covers the primary barcode and the V3 alternates on BOTH sides
       * (this item's codes vs existing primaries and alternates). Blank
       * barcodes are exempt: most quick-entry items have none.
       */
      const candidateCodes = itemBarcodes.codes(data);
      const clash = await itemBarcodes.findConflict(collection, candidateCodes, {
        branchId: branchObjectId,
        licenseId: licenseObjectId,
        selfId: id ? new ObjectId(id) : null,
      });
      if (clash) {
        return {
          status: 'exist',
          message: clash.message,
          data: { barcode: clash.barcode, itemId: String(clash.item._id) },
        };
      }

      // Get tax fields if tax_id provided
      let taxFields = [];
      if (data.tax_id && ObjectId.isValid(data.tax_id)) {
        const taxCollection = await this.getCollection('grouptax');
        const taxDoc = await taxCollection.findOne({
          _id: new ObjectId(data.tax_id),
          branch_id: branchObjectId,
          license: licenseObjectId,
        });
        if (taxDoc?.tax_fields) {
          taxFields = taxDoc.tax_fields;
        }
      }

      // Process multi images
      const multiImage = Array.isArray(data.image)
        ? data.image.map((item) => ({
            name: item.name,
            size: parseInt(item.size, 10) || 0,
            cover: item.cover,
          }))
        : [];

      const now = new Date();
      const branchName = (branch.branch_name || '').trim();

      const loggedUserName = context.loggedUserName || context.loggedUser || 'System';
      const loggedUserId = context.loggedUserId !== undefined ? context.loggedUserId : null;

      /* Give the item a unique itemid within its branch. The form defaults the
         SKU to "1", so left alone every new item collided with the first one -
         which is what kept raising the duplicate-id health warning. A SKU the
         user genuinely made unique is kept; an empty or colliding one becomes
         the next free number for that branch. */
      const resolvedItemId = await this.resolveUniqueItemId(
        collection,
        branchObjectId,
        (data.sku_id || '').trim(),
        id,
        session
      );

      if (
        data.parcel_charge !== undefined &&
        (!Number.isFinite(Number(data.parcel_charge)) || Number(data.parcel_charge) < 0)
      )
        return { status: false, message: 'Enter a valid non-negative parcel charge.' };
      if (context.linkedImport && resolvedItemId !== data.sku_id) {
        return { status: false, message: 'SKU already in use. Preview again.' };
      }
      const updateData = {
        branch_id: branchObjectId,
        branch_name: branchName,
        branch_access: [{ branch_id: branchObjectId, branch_name: branchName }],
        name: (data.name || '').trim(),
        ...(Object.prototype.hasOwnProperty.call(data, 'translations')
          ? { translations: itemText.normalize(data.translations) }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(data, 'default_language')
          ? {
              default_language: itemText.locale(data.default_language),
            }
          : {}),
        date: now,
        itemid: resolvedItemId,
        barcode_id: itemBarcodes.normalize(data.barcode_id),
        supplier_name: (data.supplier_name || '').trim(),
        supplier_id:
          data.supplier_id && ObjectId.isValid(data.supplier_id)
            ? new ObjectId(data.supplier_id)
            : '',
        category_name: (data.category_name || '').trim(),
        category_id:
          data.category_id && ObjectId.isValid(data.category_id)
            ? new ObjectId(data.category_id)
            : '',
        discount_amount: parseFloat(data.discount_amount) || 0,
        discount_percentage: parseFloat(data.discount_percentage) || 0,
        hsncode: (data.hsn_code || '').trim(),
        hsndescription: (data.hsn_description || '').trim(),
        tax_method: (data.tax_method || '').trim(),
        tax_name: data.tax_name || data.hsn_code || '',
        tax_id:
          data.tax_id && ObjectId.isValid(data.tax_id)
            ? new ObjectId(data.tax_id)
            : data.hsn_code || '',
        tax: parseFloat(data.tax) || 0,
        tax_type: data.tax_type || '',
        tax_fields: taxFields,
        mrp_price: parseFloat(data.mrp_price) || 0,
        company_price: parseFloat(data.company_price) || 0,
        ...(data.parcel_charge !== undefined ? { parcel_charge: Number(data.parcel_charge) } : {}),
        selling_price: parseFloat(data.selling_price) || 0,
        available_quantity: parseFloat(data.available_quantity) || 0,
        image: (data.cover_image || '').trim(),
        multi_image: multiImage,
        sort_order: parseInt(data.position, 10) || 0,
        description: (data.description || '').trim(),
        track_inventory:
          !id &&
          !context.linkedImport &&
          ['always_available', 'track_quantities'].includes(branch.item_stock_default)
            ? branch.item_stock_default === 'track_quantities'
            : Boolean(data.inventory),
        ecommerce: Boolean(data.ecommerce),
        /* Absent means shown. A menu whose default is "hidden" starts empty
           and stays empty until somebody ticks every dish, which is not a
           default anybody wants from a feature whose job is to list things. */
        show_on_menu: data.show_on_menu !== false && data.show_on_menu !== 'false',
        diet: onlineOrderingDiet(data.diet),
        /* One emoji, or nothing. Cleaned rather than trusted: it arrives
           from a form and is rendered into a menu card, and a field that
           accepts letters quietly becomes a second name. Empty is normal -
           dish-icons reads the NAME and suggests one. */
        icon: dishIcons.clean(data.icon),
        /* Ids into the shop's own serving periods. Empty means all day, which
           is most of a menu. */
        daypart_ids: Array.isArray(data.daypart_ids)
          ? data.daypart_ids.map((v) => String(v || '').trim()).filter(Boolean)
          : [],
        /*
         * WHAT GOES WITH THIS DISH, said by the shop.
         *
         * Owner: "for checken briyani its suggessting french fries. not good
         * combination. ask would like to add cock. only related prducts good.
         * we need to provide relations or some indication about related
         * products with product information."
         *
         * The ordering pages offer something alongside a placed order. With
         * nothing to go on they fall back to a drink, which is safe but
         * generic; nobody pairs a menu better than the person who wrote it,
         * and this is where they say so. Empty is normal and means "use the
         * fallback", not "offer nothing".
         *
         * IDS, NORMALISED, AND NEVER THE DISH ITSELF. They arrive from a form
         * and are read back by a customer-facing page, so anything that is
         * not a plain id is dropped, an item cannot be its own pairing, and
         * the list is capped - a pairing list of forty is a catalogue, which
         * is the thing this exists to avoid. Sync replaces whole documents,
         * so this is written on every save or the next one deletes it.
         */
        goes_with: Array.isArray(data.goes_with)
          ? [
              ...new Set(
                data.goes_with
                  .map((v) => String(v == null ? '' : v).trim())
                  .filter((v) => /^[A-Za-z0-9]{1,64}$/.test(v) && v !== String(id || ''))
              ),
            ].slice(0, 6)
          : [],
        /*
         * The channels this item is NOT sold on.
         *
         * Normalised here rather than trusted, because it arrives from a form
         * and reaches a Mongo query: an id nobody recognises is dropped, so a
         * typo can never quietly take an item off sale everywhere. Sync
         * replaces whole documents, so this has to be written on every save or
         * it is deleted by the next one. See utils/item-channels.js.
         */
        channel_off: itemChannels.normalizeOff(data.channel_off),
        channel_hours: itemChannels.normalizeHours(data.channel_hours),
        /* The kitchen's standing instruction for this dish, never the
           customer's note - that rides on the order line. */
        prep_note: String(data.prep_note || '')
          .trim()
          .slice(0, 200),
        prep_minutes: Math.max(0, Math.min(480, Number(data.prep_minutes) || 0)),
        /*
         * What is on the plate, and what the kitchen says is in it.
         *
         * Cleaned rather than trusted, in the one direction that matters:
         * cleanNutrition keeps only real numbers so a typed "about 300" is
         * NOT SAID rather than stored as something, and cleanTags filters
         * against the tickable list so a client - or a helpful AI autofill -
         * asking for `heart_healthy` stores nothing at all. The health claims
         * are derived at read time from the numbers and are never storable;
         * see utils/dish-facts.js for why that is the whole design.
         *
         * Sync replaces whole documents, so all three are written on every
         * save or the next one deletes them.
         */
        /* Whether a customer may say how hot they want it. */
        spice_choice: Boolean(data.spice_choice),
        nutrition: dishFacts.cleanNutrition(data.nutrition),
        /* Only the one word means anything; everything else is a person. A
           client that omits it is the item screen, where a person is looking
           at the numbers as they save. */
        nutrition_source:
          String(data.nutrition_source || '').trim() === 'estimated' ? 'estimated' : '',
        food_tags: dishFacts.cleanTags(data.food_tags, dishFacts.FOOD_TAGS),
        menu_marks: dishFacts.cleanTags(data.menu_marks, dishFacts.MENU_MARKS),
        negative_stock: Boolean(data.negative_stock),
        item_weight_machine_based: Boolean(data.item_weight_machine_based),
        items_mfg_date: data.items_mfg_date || null,
        items_expiry_date: data.items_expiry_date || null,
        updated_date: now,
        updated_by: loggedUserName || 'System',
        updated_by_id: loggedUserId || null,
        license: licenseObjectId,
        unit: data.unit || 'qty',
        unit_id: data.unit_id || '',
      };

      /*
       * Open price (IC1): the deliberate ask-at-the-till state. Presence-
       * gated - clients that predate the checkbox omit the key and never
       * clear a stored flag.
       */
      if (Object.prototype.hasOwnProperty.call(data, 'parcel_details')) {
        updateData.parcel_details = require('../utils/parcel-details').product(data.parcel_details);
      }

      if (data.open_price !== undefined) {
        updateData.open_price = data.open_price === true || data.open_price === 'true';
      }

      /*
       * Tile colour (Loyverse study L2): how a no-image item looks on the
       * sale grid. Presence-gated; only a hex colour or empty (= letter
       * tile) ever writes - garbage never does.
       */
      if (data.tile_color !== undefined) {
        const tileColor = String(data.tile_color || '').trim();
        updateData.tile_color = /^#[0-9a-fA-F]{6}$/.test(tileColor) ? tileColor : '';
      }

      // Omitted identifiers preserve existing values; explicit input is validated.
      if (Object.prototype.hasOwnProperty.call(data, 'gtin')) {
        const parsed = gtin.parse(data.gtin);
        updateData.gtin = parsed ? parsed.gtin : '';
        updateData.gtin14 = parsed ? parsed.gtin14 : '';
      }

      // Quick code (owner ask): digits only, up to 6, or empty clears.
      if (data.plu_code !== undefined) {
        const plu = String(data.plu_code || '').trim();
        updateData.plu_code = /^\d{1,6}$/.test(plu) ? plu : '';
      }

      // The tile's shape rides the same rules: a known shape or empty.
      if (data.tile_shape !== undefined) {
        const tileShape = String(data.tile_shape || '').trim();
        updateData.tile_shape = [
          'square',
          'rounded',
          'circle',
          'diamond',
          'triangle',
          'pentagon',
          'hexagon',
          'star',
          'octagon',
        ].includes(tileShape)
          ? tileShape
          : '';
      }

      /*
       * Lightspeed study LS1 trio, all presence-gated: brand (a name, for
       * filtering and the future community catalog), tags (free keywords),
       * reorder_point (this item's own low-stock threshold - overrides the
       * shop-wide notification range where set; empty clears it).
       */
      if (data.brand !== undefined) {
        updateData.brand = String(data.brand || '')
          .trim()
          .slice(0, 100);
      }
      if (data.tags !== undefined) {
        updateData.tags = (Array.isArray(data.tags) ? data.tags : [])
          .map((t) => String(t || '').trim())
          .filter(Boolean)
          .slice(0, 20);
      }
      if (data.reorder_point !== undefined) {
        const rp = Number(data.reorder_point);
        updateData.reorder_point = Number.isFinite(rp) && rp >= 0 ? rp : null;
      }

      /*
       * Services (Square study Q3): a second sellable kind. A service holds
       * no stock - track_inventory is forced off at write time so no code
       * path ever counts it - and prices fixed, per hour or per day (the
       * quantity column carries the hours/days, the engine sees an ordinary
       * line). Presence-gated; absent = product, forever untouched.
       */
      if (data.item_kind !== undefined) {
        const kind = data.item_kind === 'service' ? 'service' : 'product';
        updateData.item_kind = kind;
        if (kind === 'service') {
          updateData.track_inventory = false;
          const unit = String(data.service_unit || 'fixed');
          updateData.service_unit = ['fixed', 'hour', 'day'].includes(unit) ? unit : 'fixed';
        }
      }

      /*
       * Variant family link (VARIANT_SYSTEM_RESEARCH V1): four presence-
       * gated fields that turn the "name generator" into a real family.
       * Absent = plain item, and absent NEVER clears an existing link -
       * every legacy edit path omits them, and an edit that silently
       * orphaned an item from its family would be the old bug reborn.
       */
      if (data.variant_group_id && ObjectId.isValid(String(data.variant_group_id))) {
        updateData.variant_group_id = new ObjectId(String(data.variant_group_id));
        if (context.linkedImport) {
          updateData.variant_attributes = data.variant_attributes;
          if (data.variant_catalog_parent)
            updateData.variant_catalog_parent = data.variant_catalog_parent;
          if (data.variant_generated_sku) updateData.variant_generated_sku = true;
        }
        updateData.variant_axis = String(data.variant_axis || '').trim();
        updateData.variant_value = String(data.variant_value || '').trim();
        updateData.variant_parent_name = String(data.variant_parent_name || '').trim();
      }

      /* Unit conversion (V3): how many base units one purchase unit holds
         (box of 24 -> 24). STOCK STAYS IN BASE UNITS - the factor only
         powers the receiving screen's entry assist; nothing in stock or
         reservation math reads it. Presence-gated. */
      if (data.purchase_unit !== undefined) {
        updateData.purchase_unit = String(data.purchase_unit || '').trim();
      }
      if (data.stock_locations !== undefined) {
        updateData.stock_locations = require('../helpers/stock-locations').normalize(
          data.stock_locations
        );
      }
      if (data.selling_units !== undefined) {
        updateData.selling_units = require('../helpers/selling-units').normalize(
          data.selling_units,
          updateData.unit
        );
      }
      if (data.conversion_factor !== undefined) {
        const cf = Number(data.conversion_factor);
        updateData.conversion_factor = Number.isFinite(cf) && cf > 0 ? cf : 0;
      }

      /* Alternate barcodes (V3): manufacturer + internal codes beside the
         primary. Lookup checks both; labels keep printing the primary.
         Presence-gated: sent (even empty) sets, omitted changes nothing. */
      if (Array.isArray(data.barcodes)) {
        updateData.barcodes = [
          ...new Set(
            data.barcodes
              .map((v) => String(v || '').trim())
              .filter((v) => v && v !== updateData.barcode_id)
          ),
        ];
      }

      /* Modifier groups (V2): which option sets this item offers at sale
         time. Presence-gated like the variant link - a payload that sends
         the key (even empty) sets it; one that omits it changes nothing. */
      if (Array.isArray(data.modifier_group_ids)) {
        updateData.modifier_group_ids = data.modifier_group_ids
          .filter((v) => ObjectId.isValid(String(v)))
          .map((v) => new ObjectId(String(v)));
      }

      if (!id) {
        // Kiosk visibility is independent of dish availability. Existing items
        // retain their availability because edits omit this field entirely.
        updateData.isAvailable = true;
        // Insert new item
        const insertData = {
          ...updateData,
          ...(context.pendingHistory ? { linked_pending_history: context.pendingHistory } : {}),
          created_date: now,
          created_by: loggedUserName || 'System',
          created_by_id: loggedUserId || null,
          creation_origin: itemCreationOrigin.record('add_item', context, now),
          item_status: ITEM_STATUS.REGULAR,
        };

        const result = await collection.insertOne(insertData, { session });
        const insertedId = result.insertedId;

        // Get branch to check stock_management setting (PHP line 256)
        const branchesCollection = await this.getCollection('branches');
        const branchDoc = await branchesCollection.findOne(
          {
            _id: branchObjectId,
          },
          { session }
        );

        const stockLogStatus = branchDoc?.stock_management_log !== false;

        console.log('[ITEM CREATE DEBUG] Stock log context:', {
          stockLogStatus: stockLogStatus,
          track_inventory: insertData.track_inventory,
        });

        // Create stock log for ADD Item (mirrors PHP item_model.php: always
        // log when track_inventory is true; stock_management_log only controls
        // whether opening/closing balances are numeric vs 'N/A'. Do not gate
        // on branch stock_management here.
        if (insertData.track_inventory === true && !context.pendingHistory) {
          const stockLogsRepository = new StockLogsRepository();
          const count = 0;

          console.log(
            '[ITEM CREATE DEBUG] Creating stock log for new item:',
            insertedId.toString()
          );

          const logged = await stockLogsRepository.createStockLog(
            {
              stocklog: stockLogStatus,
              branch_id: branchObjectId,
              view_item_id: insertedId,
              item_barcode_id: insertData.barcode_id,
              item_name: insertData.name,
              item_quantity: String(insertData.available_quantity),
              process: 'Add Item',
              reference: insertData.barcode_id,
              date: now,
              action: 'Add',
              opening_balance: String(insertData.available_quantity),
              closing_balance: String(insertData.available_quantity),
              count: String(count),
              changed_by_userid: loggedUserId,
              changed_by: loggedUserName,
            },
            context.familyTransaction
          );
          if (session && !logged?.status) throw new Error('Could not record opening stock.');

          console.log('[ITEM CREATE] Stock log created successfully');
        } else {
          console.log(
            '[ITEM CREATE DEBUG] Skipping stock log because track_inventory flag is not enabled as expected.'
          );
        }

        try {
          if (!session) require('../sync/nudge').nudgeSyncAgent();
        } catch (e) {
          /* latency hint only */
        }
        return {
          status: true,
          data: {
            id: result.insertedId.toString(),
            ...updateData,
            branchSharing: session
              ? undefined
              : await require('../services/catalogue-sharing').automatic([result.insertedId]),
          },
          message: SUCCESS_MESSAGES.ITEM_CREATED,
        };
      }

      // Additional details must not reset stock that may have changed since creation.
      const writesQuantity = Object.prototype.hasOwnProperty.call(data, 'available_quantity');
      if (!writesQuantity) delete updateData.available_quantity;

      // Update existing item
      const itemObjectId = new ObjectId(id);

      // Get existing item for stock log calculation (mirrors PHP line 260-268)
      const editScope = { _id: itemObjectId, license: licenseObjectId, branch_id: branchObjectId };
      const reviewedName = typeof context.expectedName === 'string';
      const nameChanged = {
        status: 'exist',
        message: 'The item changed. Reopen it and review the current name before saving.',
      };
      const existingItem = await collection.findOne(editScope);
      if (existingItem && reviewedName && existingItem.name !== context.expectedName)
        return nameChanged;
      if (!existingItem)
        return { status: false, message: 'Item unavailable at the selected outlet.' };
      if (sellingPriceHold.active(existingItem, updateData.selling_price))
        return { status: false, message: sellingPriceHold.message };

      // Omitted alternate codes are retained. Check them as well if the item
      // is being saved into a different branch or repairing old duplicates.
      if (!Array.isArray(data.barcodes) && existingItem?.barcodes?.length) {
        const retainedClash = await itemBarcodes.findConflict(
          collection,
          itemBarcodes.codes({ barcodes: existingItem.barcodes }),
          {
            branchId: branchObjectId,
            licenseId: licenseObjectId,
            selfId: itemObjectId,
          }
        );
        if (retainedClash) return { status: 'exist', message: retainedClash.message, data: null };
      }

      const itemWrite = await collection.updateOne(
        {
          ...editScope,
          ...(reviewedName ? { name: context.expectedName } : {}),
          ...sellingPriceHold.writable(updateData.selling_price),
        },
        { $set: updateData }
      );
      if (!itemWrite.matchedCount)
        return reviewedName ? nameChanged : { status: false, message: sellingPriceHold.message };

      // Record any tracked change against the item's history. Best effort.
      await this.logItemChanges(
        { _id: itemObjectId, name: updateData.name, branch_id: branchObjectId },
        existingItem || {},
        updateData,
        context,
        'Edit'
      ).catch(() => {});

      // Get branch to check stock_management setting (PHP line 268)
      const branchesCollection = await this.getCollection('branches');
      const branchDoc = await branchesCollection.findOne({
        _id: branchObjectId,
      });

      const stockLogStatus = branchDoc?.stock_management_log !== false;

      console.log('[ITEM UPDATE DEBUG] Stock log context:', {
        stockLogStatus: stockLogStatus,
        track_inventory: existingItem?.track_inventory,
      });

      // Create stock log for EDIT Item (mirrors PHP item_model.php: always log
      // when track_inventory is true; do not gate on branch stock_management).
      if (writesQuantity && existingItem && existingItem.track_inventory === true) {
        const stockLogsRepository = new StockLogsRepository();
        const openingBalance = existingItem.available_quantity || 0;
        const newBalance = updateData.available_quantity || 0;
        // PHP line 265-266: $available_quantity = $old - $new; count = ($available_quantity < 0) ? abs($available_quantity) : ('-') . $available_quantity
        const diff = openingBalance - newBalance;
        const count = diff < 0 ? String(Math.abs(diff)) : '-' + String(diff);

        console.log('[ITEM UPDATE DEBUG] Creating stock log for item:', id);

        await stockLogsRepository.createStockLog({
          stocklog: stockLogStatus,
          branch_id: branchObjectId,
          view_item_id: itemObjectId,
          item_barcode_id: updateData.barcode_id,
          item_name: updateData.name,
          item_quantity: String(updateData.available_quantity),
          process: 'Edit Item',
          reference: updateData.barcode_id,
          date: now,
          action: 'Add',
          opening_balance: String(openingBalance),
          closing_balance: String(newBalance),
          count: count,
          changed_by_userid: loggedUserId,
          changed_by: loggedUserName,
        });

        console.log('[ITEM UPDATE] Stock log created successfully');
      } else {
        console.log(
          '[ITEM UPDATE DEBUG] Skipping stock log because track_inventory flag is not enabled as expected.'
        );
      }

      // Update item name in stock logs if name changed (mirrors PHP line 275)
      if (existingItem && existingItem.name !== updateData.name) {
        const stockLogsRepository = new StockLogsRepository();
        await stockLogsRepository.updateItemNameInStockLogs(id, updateData.name);
      }

      try {
        require('../sync/nudge').nudgeSyncAgent();
      } catch (e) {
        /* latency hint only */
      }
      return {
        status: true,
        data: { id, ...updateData },
        message: SUCCESS_MESSAGES.ITEM_UPDATED,
      };
    } catch (error) {
      console.error('Error in ItemRepository.upsertItem:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /**
   * Delete multiple items by IDs (delegates to legacy deleteItemCollectionData)
   *
   * @param {string[]} ids - Array of item IDs
   * @param {Object} context
   * @param {string|ObjectId} [context.licenseId]
   * @param {string|ObjectId} [context.branchId]
   * @param {string|ObjectId} [context.loggedUserId]
   * @param {string} [context.loggedUserName]
   */
  async deleteItems(ids, context = {}) {
    try {
      if (!Array.isArray(ids) || ids.length === 0) {
        return { status: false, data: null, message: 'No IDs provided' };
      }

      const collection = await this.getCollection(this.collectionName);

      const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));

      const filter = { _id: { $in: objectIds } };

      const licenseId = context.licenseId || null;
      if (licenseId) {
        filter.license = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;
      }

      const branchId = context.branchId || null;
      const branchObjectId =
        branchId && ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;

      const loggedUserId = context.loggedUserId || null;
      const loggedUserName = context.loggedUserName || 'System';

      // Get branch to check stock_management setting (PHP line 852)
      const branchesCollection = await this.getCollection('branches');
      const branchDoc = await branchesCollection.findOne({
        _id: branchObjectId,
      });

      const stockLogStatus = branchDoc?.stock_management_log !== false;

      console.log('[ITEM DELETE DEBUG] Stock log context:', {
        stockLogStatus: stockLogStatus,
      });

      // Backup items before deletion, mirroring legacy behaviour
      const items = await collection.find(filter).toArray();
      const stockLogsRepository = new StockLogsRepository();
      const now = new Date();

      for (const item of items) {
        await BaseModel.deletedDocumentBackup(this.collectionName, item);

        // Create stock log for DELETE Item (mirrors PHP item_model.php: always
        // log when track_inventory is true; do not gate on branch
        // stock_management).
        if (item.track_inventory === true) {
          console.log('[ITEM DELETE DEBUG] Creating stock log for item:', item._id.toString());

          await stockLogsRepository.createStockLog({
            stocklog: stockLogStatus,
            branch_id: branchObjectId,
            view_item_id: item._id,
            item_barcode_id: item.barcode_id || '',
            item_name: item.name || '',
            ...itemText.snapshot(item),
            item_quantity: '0',
            process: 'Delete Item',
            reference: item.barcode_id || '',
            date: now,
            action: 'Subtract',
            opening_balance: String(item.available_quantity || 0),
            closing_balance: '0',
            count: '-' + String(item.available_quantity || 0),
            changed_by_userid: loggedUserId,
            changed_by: loggedUserName,
          });

          console.log('[ITEM DELETE] Stock log created successfully');
        } else {
          console.log(
            '[ITEM DELETE DEBUG] Skipping stock log because track_inventory flag is not enabled as expected.'
          );
        }
      }

      /* A tombstone, not a removal: the flag rides sync to every device,
         which a vanished row never can. updated_date is what makes the
         scanner carry it. */
      const deletedAt = new Date();
      const result = await collection.updateMany(filter, {
        $set: { del_status: 1, deleted_date: deletedAt, updated_date: deletedAt },
      });
      return { status: true, data: result.modifiedCount, message: 'success' };
    } catch (error) {
      console.error('Error in ItemRepository.deleteItems:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getItemsByCategory(categoryId) {
    const collection = await this.getCollection(this.collectionName);
    const categoryObjectId = this.toObjectId(categoryId);

    const items = await collection.find({ category_id: categoryObjectId }).toArray();

    return items.map((doc) => BaseModel.simplifyFields(doc));
  }

  /**
   * Items matching what somebody typed: part of a name, or a barcode.
   *
   * `context` is optional and additive, so the existing one-argument form keeps
   * working. Both of the things it adds matter once a real till uses this:
   *
   *   scope   without a branch and licence filter a cashier at one outlet is
   *           shown every outlet's stock. One shop here has 250 items across 8
   *           branches with 126 in the admin branch and none in six of the
   *           sale centres, so unscoped results are not a rounding error -
   *           they are mostly items that cashier cannot sell.
   *
   *   limit   an unbounded regex is a full catalogue in one response. A query
   *           of "a" against the largest shop here returns 4,732 items, built
   *           into an array and serialised, for a search box that shows ten.
   *
   * @param {string} query
   * @param {object} [context]
   * @param {string|ObjectId} [context.branchId]
   * @param {string|ObjectId} [context.licenseId]
   * @param {number} [context.limit]
   */
  async searchItems(query, context = {}) {
    const collection = await this.getCollection(this.collectionName);

    const clauses = [
      {
        $or: [
          { name: { $regex: searchPattern(query), $options: 'i' } },
          { stock_locations: { $regex: searchPattern(query), $options: 'i' } },
          { 'translations.name': { $regex: searchPattern(query), $options: 'i' } },
          { barcode_id: query },
          { barcodes: query },
        ],
      },
    ];

    const { branchId, licenseId } = context;
    if (branchId) {
      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      clauses.push({
        $or: [{ 'branch_access.branch_id': branchObjectId }, { branch_id: branchObjectId }],
      });
    }
    if (licenseId) {
      clauses.push({ license: ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId });
    }

    const searchQuery = clauses.length === 1 ? clauses[0] : { $and: clauses };

    let cursor = collection.find(searchQuery);
    const limit = parseInt(context.limit, 10);
    if (Number.isFinite(limit) && limit > 0) cursor = cursor.limit(Math.min(limit, 100));

    const items = await cursor.toArray();
    return items.map((doc) => BaseModel.simplifyFields(doc));
  }
  async getItemTableRow(id, context = {}) {
    try {
      if (!id || !ObjectId.isValid(id)) {
        return {
          status: false,
          data: null,
          message: ERROR_MESSAGES.ITEM_NOT_FOUND,
        };
      }

      const collection = await this.getCollection(this.collectionName);

      const filter = { _id: new ObjectId(id) };

      const licenseId = context.licenseId || null;
      if (licenseId) {
        filter.license = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;
      }

      const branchId = context.branchId || null;
      if (branchId && ObjectId.isValid(String(branchId))) {
        const branchObjectId = new ObjectId(String(branchId));
        filter.$or = [{ 'branch_access.branch_id': branchObjectId }, { branch_id: branchObjectId }];
      }

      const item = await collection.findOne(filter, { projection: { last_import_write: 0 } });
      if (!item) {
        return {
          status: false,
          data: null,
          message: ERROR_MESSAGES.ITEM_NOT_FOUND,
        };
      }

      // Ensure branch_access entries carry branch_name like legacy PHP
      if (Array.isArray(item.branch_access) && item.branch_access.length > 0) {
        try {
          const branchesNeedingName = [];
          const branchIdStrings = [];

          item.branch_access.forEach((entry) => {
            if (!entry || !entry.branch_id) return;
            const hasName =
              typeof entry.branch_name === 'string' && entry.branch_name.trim() !== '';
            if (hasName) return;

            let idString;
            if (entry.branch_id instanceof ObjectId) {
              idString = entry.branch_id.toHexString();
            } else {
              idString = String(entry.branch_id);
            }

            if (ObjectId.isValid(idString)) {
              branchesNeedingName.push(entry);
              branchIdStrings.push(idString);
            }
          });

          if (branchIdStrings.length > 0) {
            const branchCollection = await this.getCollection('branches');
            const cursor = await branchCollection
              .find({ _id: { $in: branchIdStrings.map((b) => new ObjectId(b)) } })
              .toArray();

            const nameMap = new Map();
            cursor.forEach((b) => {
              if (b && b._id) {
                nameMap.set(b._id.toString(), b.branch_name || '');
              }
            });

            branchesNeedingName.forEach((entry) => {
              let idString;
              if (entry.branch_id instanceof ObjectId) {
                idString = entry.branch_id.toHexString();
              } else {
                idString = String(entry.branch_id);
              }
              const name = nameMap.get(idString);
              if (name) {
                entry.branch_name = name;
              }
            });
          }
        } catch (e) {
          // Non-fatal: log and continue with whatever data we have
          console.error('Error enriching item.branch_access with branch_name:', e.message || e);
        }
      }

      // Default flags/fields expected by legacy frontend views
      item.negative_stock = item.negative_stock || false;

      // --- HSN / Tax normalisation for legacy parity ---
      const rawNumericHsn =
        item.hsncode !== undefined && item.hsncode !== null ? Number(item.hsncode) : 0;
      const numericHsn = Number.isFinite(rawNumericHsn) ? rawNumericHsn : 0;

      const resolvedTaxMethod = numericHsn > 0 ? 'hsn' : 'default';
      item.tax_method = resolvedTaxMethod;

      if (item.tax_method === 'hsn') {
        if (item.hsncode === undefined || item.hsncode === null) {
          item.hsncode = '';
        }
        if (item.hsndescription === undefined || item.hsndescription === null) {
          item.hsndescription = '';
        }
        if (!item.tax_name || String(item.tax_name).trim() === '') {
          item.tax_name = item.hsncode || '';
        }
      } else if (item.tax_method === 'default') {
        if (item.hsncode === undefined || item.hsncode === null || item.hsncode === '') {
          item.hsncode = 0;
        }
      }

      if (item.items_mfg_date === undefined || item.items_mfg_date === null) {
        item.items_mfg_date = '';
      }
      if (item.items_expiry_date === undefined || item.items_expiry_date === null) {
        item.items_expiry_date = '';
      }

      const simplified = BaseModel.simplifyFields(item);
      if (simplified && typeof simplified === 'object') {
        delete simplified.tax_fields;

        // Match legacy PHP: branch_access[*].branch_id should be an object with "$oid" key
        if (Array.isArray(simplified.branch_access)) {
          simplified.branch_access = simplified.branch_access.map((entry) => {
            if (!entry) return entry;

            const cloned = { ...entry };

            // Existing data may already be { $oid: ... } or a plain string/ObjectId string
            let rawId = null;
            if (cloned.branch_id && typeof cloned.branch_id === 'object' && cloned.branch_id.$oid) {
              rawId = cloned.branch_id.$oid;
            } else if (cloned.branch_id) {
              rawId = String(cloned.branch_id);
            }

            if (rawId) {
              cloned.branch_id = { $oid: String(rawId) };
            }

            return cloned;
          });
        }
      }

      return {
        status: true,
        data: simplified,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in ItemRepository.getItemTableRow:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getLowStockItems(params = {}, context = {}) {
    try {
      const {
        branchId = null,
        notificationRange = null,
        page = 1,
        limit = 10,
        filters = {},
      } = params || {};

      const collection = await this.getCollection(this.collectionName);

      const parsedLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 10;
      const parsedPage = Number.isFinite(Number(page)) && Number(page) > 0 ? Number(page) : 1;
      const skip = (parsedPage - 1) * parsedLimit;

      const conditions = [];

      const resolvedBranch =
        branchId || filters.branch_id || filters.branchId || context.branchId || null;
      const resolvedLicense = context.licenseId || filters.license_id || null;
      let range = notificationRange;
      if (range == null || range === '' || !Number.isFinite(Number(range)) || Number(range) < 0) {
        const branch =
          resolvedBranch &&
          resolvedLicense &&
          (await (
            await this.getCollection('branches')
          ).findOne(
            {
              _id: new ObjectId(String(resolvedBranch)),
              license: new ObjectId(String(resolvedLicense)),
            },
            { projection: { notification_range: 1 } }
          ));
        range = branch?.notification_range;
      }
      const fallback =
        range != null &&
        String(range).trim() &&
        Number.isFinite(Number(range)) &&
        Number(range) >= 0
          ? Number(range)
          : 10;
      conditions.push({
        ...require('../services/ask-posnic-catalog').activeCatalog(),
        track_inventory: { $in: [true, 'true'] },
        available_quantity: { $type: ['number', 'string'] },
      });
      if (resolvedBranch) {
        const ids = [String(resolvedBranch)];
        if (ObjectId.isValid(String(resolvedBranch)))
          ids.push(new ObjectId(String(resolvedBranch)));
        conditions.push(itemBarcodes.branchScope({ $in: ids }));
      }
      if (resolvedLicense) {
        const ids = [String(resolvedLicense)];
        if (ObjectId.isValid(String(resolvedLicense)))
          ids.push(new ObjectId(String(resolvedLicense)));
        conditions.push({ license: { $in: ids } });
      }

      const isString = (v) => typeof v === 'string' && v.trim().length > 0;
      const searchTerm =
        (isString(filters.search) && filters.search) ||
        (isString(filters.query) && filters.query) ||
        null;

      if (searchTerm) {
        const regex = new RegExp(String(searchTerm), 'i');
        conditions.push({
          $or: [
            { name: regex },
            { stock_locations: regex },
            { 'translations.name': regex },
            { itemid: regex },
            { barcode_id: regex },
            { sku: regex },
          ],
        });
      }

      if (filters && typeof filters === 'object') {
        const excludedKeys = new Set([
          'search',
          'query',
          'branch_id',
          'branchId',
          'license',
          'license_id',
        ]);

        Object.entries(filters).forEach(([key, value]) => {
          if (excludedKeys.has(key)) return;
          if (value === undefined || value === null) return;

          // Handle date fields with $gte/$lte operators
          if (key === 'updated_date' || key === 'created_date') {
            if (typeof value === 'object' && value !== null) {
              const dateCondition = {};
              if (value.$gte) {
                const gteDate = new Date(value.$gte.trim());
                if (!isNaN(gteDate.getTime())) {
                  dateCondition.$gte = gteDate;
                }
              }
              if (value.$lte) {
                const lteDate = new Date(value.$lte.trim());
                if (!isNaN(lteDate.getTime())) {
                  dateCondition.$lte = lteDate;
                }
              }
              if (Object.keys(dateCondition).length > 0) {
                if (key === 'created_date') {
                  conditions.push({
                    $or: [
                      { created_date: dateCondition },
                      { created_date: null, createdAt: dateCondition },
                    ],
                  });
                } else {
                  conditions.push({ [key]: dateCondition });
                }
              }
              return;
            }
          }

          conditions.push({ [key]: value });
        });
      }

      const match = conditions.length > 1 ? { $and: conditions } : conditions[0] || {};

      const preview = context.assistStockPreview === true && resolvedBranch && resolvedLicense;
      const scoped = resolvedBranch && resolvedLicense;
      const comparison =
        scoped && context.atReorderPoint === true
          ? '$eq'
          : scoped && context.belowReorderPoint === true
            ? '$lt'
            : '$lte';
      const threshold = {
        $convert: { input: '$reorder_point', to: 'double', onError: fallback, onNull: fallback },
      };
      const watchlist = [
        { $match: match },
        {
          $set: {
            available_quantity: {
              $convert: { input: '$available_quantity', to: 'double', onError: null, onNull: null },
            },
          },
        },
        {
          $match: {
            available_quantity:
              scoped && context.positiveStock === true
                ? { $gt: 0, $lte: Number.MAX_VALUE }
                : { $gte: -Number.MAX_VALUE, $lte: Number.MAX_VALUE },
            $expr: { [comparison]: ['$available_quantity', threshold] },
          },
        },
      ];
      // Internal report consumers need every matching item. Avoid the single-document
      // size limit of a facet and expose only the stock fields used by the report.
      if (context.watchlistCursor === true && resolvedBranch && resolvedLicense) {
        return {
          status: true,
          data: collection.aggregate(
            [
              ...watchlist,
              {
                $project: {
                  name: 1,
                  itemid: 1,
                  available_quantity: 1,
                  unit: 1,
                  threshold: {
                    $convert: {
                      input: '$reorder_point',
                      to: 'double',
                      onError: fallback,
                      onNull: fallback,
                    },
                  },
                },
              },
              { $sort: { available_quantity: 1, name: 1, _id: 1 } },
            ],
            { allowDiskUse: true }
          ),
        };
      }
      const pipeline = [
        ...watchlist,
        ...(preview
          ? [{ $project: { name: 1, item_name: 1, available_quantity: 1, threshold } }]
          : []),
        {
          $facet: {
            count: [{ $count: 'total' }],
            items: [
              { $sort: { available_quantity: 1, name: 1, _id: 1 } },
              { $skip: skip },
              { $limit: parsedLimit },
            ],
          },
        },
      ];
      const [pageResult] = preview
        ? await require('../utils/stock-report-query')(collection, pipeline)
        : await collection.aggregate(pipeline).toArray();
      const total = pageResult.count[0]?.total || 0;
      const items = pageResult.items;

      const list = items.map((item) => {
        const simplified = BaseModel.simplifyFields(item);
        if (!simplified._id) {
          simplified._id = item._id?.toString?.() || simplified.id;
        }
        if (!simplified.image) {
          simplified.image = item.image || DEFAULTS.IMAGE;
        }
        return simplified;
      });

      return {
        status: true,
        data: {
          total,
          total_pages: parsedLimit ? Math.ceil(total / parsedLimit) : 0,
          current_page: parsedPage,
          per_page: parsedLimit,
          list,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in ItemRepository.getLowStockItems:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to fetch low stock items',
      };
    }
  }

  async getOnlineItemsAjaxList(params = {}, context = {}) {
    try {
      const { type = 'normal' } = params || {};
      if (params.query != null && typeof params.query !== 'string')
        throw new Error('Invalid item search');
      const query = String(params.query || '')
        .trim()
        .slice(0, 80);
      const limit = Math.min(50, Math.max(1, parseInt(params.limit, 10) || 20));
      const categoryId = params.categoryId;
      if (categoryId && (typeof categoryId !== 'string' || !ObjectId.isValid(categoryId))) {
        throw new Error('Invalid category');
      }

      const branchId = context.branchId;
      if (!branchId) {
        return { status: false, message: 'Branch context is required' };
      }

      const licenseId = context.licenseId || null;

      const collection = await this.getCollection(this.collectionName);
      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId =
        licenseId && ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId || null;

      const regex = query ? new RegExp(searchPattern(query), 'i') : null;
      const SettingsRepository = require('./settings.repository');
      const preferences = await new SettingsRepository().resolveGroup('preferences', {
        branchId,
        licenseId,
      });
      if (!preferences.status) throw new Error('Could not load sales search preferences');
      const searchPreferences = preferences.data.values || {};
      let searchConditions = [];

      // PHP Line 1377-1387: Handle type='id' separately to fetch by ObjectId
      if (type === 'id' && query && ObjectId.isValid(query)) {
        searchConditions = [{ _id: new ObjectId(query) }];
      } else if (regex && type === 'barcode') {
        searchConditions = [
          { barcode_id: itemBarcodes.normalize(query) },
          { barcodes: itemBarcodes.normalize(query) },
        ];
      } else if (
        regex &&
        /^\d+$/.test(query) &&
        searchPreferences.sales_exact_numeric_codes === true
      ) {
        searchConditions = require('../helpers/sales-search-fields').exactNumericCodes(
          query,
          searchPreferences.sales_search_fields
        );
        if (!searchConditions.length) return { status: true, data: [], message: 'success' };
      } else if (regex && Array.isArray(searchPreferences.sales_search_fields)) {
        searchConditions = require('../helpers/sales-search-fields').conditions(
          searchPreferences.sales_search_fields,
          query,
          regex
        );
        if (!searchConditions.length) return { status: true, data: [], message: 'success' };
      } else if (regex) {
        searchConditions = [
          { name: regex },
          { 'translations.name': regex },
          { itemid: regex },
          { short_code: regex },
          { item_code: regex },
          { barcode_id: regex },
          { barcodes: regex },
        ];
        const tokens = query.split(/\s+/).filter(Boolean).slice(0, 6);
        if (tokens.length > 1)
          searchConditions.push({
            $and: tokens.map((token) => ({ name: new RegExp(searchPattern(token), 'i') })),
          });
        if (/^[a-z]{2,6}$/i.test(query))
          searchConditions.push({
            name: new RegExp(
              '^' + query.split('').map(searchPattern).join('\\S*\\s+') + '\\S*',
              'i'
            ),
          });
        // An all-digits query is how quick codes are typed.
        if (/^\d{1,6}$/.test(String(query))) {
          searchConditions.push({ plu_code: String(query) });
        }
      }

      // Catalogue visibility is separate from permission to sell. Keep sold-out
      // products searchable; add-to-cart and sale validation enforce quantity.

      /* Same two clauses as the sale grid, same reason: search is a doorway
         to selling, and a hidden or deleted sample reachable by typing its
         name is not hidden at all. */
      const demoClause = await demoData.filter({ licenseId, branchId });
      const match = {
        $and: [
          searchConditions.length ? { $or: searchConditions } : null,
          Object.keys(demoClause).length ? demoClause : null,
          require('../services/ask-posnic-catalog').activeCatalog(),
          { 'branch_access.branch_id': branchObjectId },
          { available_for_sale: { $ne: false } },
          ...(categoryId ? [{ category_id: new ObjectId(categoryId) }] : []),
          ...(licenseObjectId ? [{ license: licenseObjectId }] : []),
        ].filter(Boolean),
      };

      const data = await collection
        .aggregate([
          { $match: match },
          {
            $addFields: {
              _searchRank: {
                $switch: {
                  branches: [
                    {
                      case: {
                        $or: ['plu_code', 'itemid', 'barcode_id', 'short_code', 'item_code'].map(
                          (field) => ({
                            $eq: [
                              {
                                $toLower: {
                                  $convert: {
                                    input: '$' + field,
                                    to: 'string',
                                    onError: '',
                                    onNull: '',
                                  },
                                },
                              },
                              query.toLowerCase(),
                            ],
                          })
                        ),
                      },
                      then: 5,
                    },
                    { case: { $eq: [{ $toLower: '$name' }, query.toLowerCase()] }, then: 4 },
                    {
                      case: {
                        $regexMatch: {
                          input: { $ifNull: ['$name', ''] },
                          regex: '^' + searchPattern(query),
                          options: 'i',
                        },
                      },
                      then: 3,
                    },
                  ],
                  default: 1,
                },
              },
            },
          },
          { $sort: { _searchRank: -1, name: 1, _id: 1 } },
          ...(type === 'barcode'
            ? [{ $sort: { name: 1, itemid: 1, _id: 1 } }]
            : [{ $limit: limit }]),
          {
            $project: {
              _id: 1,
              name: 1,
              default_language: 1,
              translations: 1,
              parcel_charge: 1,
              selling_price: 1,
              open_price: 1,
              modifier_group_ids: 1,
              mrp_price: 1,
              itemid: 1,
              unit: 1,
              selling_units: 1,
              stock_locations: 1,
              short_code: 1,
              item_code: 1,
              barcodes: 1,
              available_quantity: 1,
              company_price: 1,
              discount_amount: 1,
              discount_percentage: 1,
              tax: 1,
              tax_type: 1,
              category_id: 1,
              category_name: 1,
              image: 1,
              supplier_id: 1,
              supplier_name: 1,
              track_inventory: 1,
              negative_stock: 1,
              barcode_id: 1,
              items_expiry_date: 1,
              item_kind: 1,
              tile_color: 1,
              tile_shape: 1,
              plu_code: 1,
              icon: 1,
            },
          },
        ])
        .toArray();

      const suggestions = data.map((item) => ({
        sales_search_display_fields: searchPreferences.sales_search_display_fields || null,
        item_id: item._id?.toString?.() || '',
        item_name: item.name || '',
        ...itemText.snapshot(item),
        parcel_charge: Number(item.parcel_charge) || 0,
        selling_price: item.selling_price || 0,
        open_price: item.open_price === true,
        modifier_group_ids: Array.isArray(item.modifier_group_ids)
          ? item.modifier_group_ids.map(String)
          : [],
        mrp_price: item.mrp_price || 0,
        itemid: item.itemid || '',
        unit: item.unit || '',
        selling_units: item.selling_units || [],
        stock_locations: require('../helpers/stock-locations').read(item),
        short_code: item.short_code || '',
        item_code: item.item_code || '',
        barcodes: item.barcodes || [],
        available_quantity: item.available_quantity || 0,
        company_price: item.company_price || 0,
        discount_amount: item.discount_amount || 0,
        discount_percentage: item.discount_percentage || 0,
        tax: item.tax || 0,
        tax_type: item.tax_type || '',
        category_id: item.category_id?.toString?.() || '',
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
        supplier_id: item.supplier_id?.toString?.() || '',
        supplier_name: item.supplier_name || '',
        track_inventory: item.track_inventory !== false,
        negative_stock: item.negative_stock === true,
        barcode_id: item.barcode_id || '',
        items_expiry_date: item.items_expiry_date != null ? String(item.items_expiry_date) : '',
        item_kind: item.item_kind || 'product',
        tile_color: item.tile_color || '',
        tile_shape: item.tile_shape || '',
        plu_code: item.plu_code || '',
        icon: item.icon || '',
      }));

      // Exact quick-code hits lead the list - Enter carts them instantly.
      if (/^\d{1,6}$/.test(String(query))) {
        suggestions.sort(
          (a, b) => (b.plu_code === String(query) ? 1 : 0) - (a.plu_code === String(query) ? 1 : 0)
        );
      }

      return {
        status: true,
        data: suggestions,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in ItemRepository.getOnlineItemsAjaxList:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to load items',
      };
    }
  }

  async getOnlineSalesItems(params = {}, context = {}) {
    try {
      const limit = Math.min(500, Math.max(1, parseInt(params.limit, 10) || 100));
      const offset = Math.max(0, parseInt(params.offset, 10) || 0);

      const branchId = context.branchId;
      if (!branchId) {
        return { status: false, message: 'Branch context is required' };
      }

      const licenseId = context.licenseId || null;

      const collection = await this.getCollection(this.collectionName);
      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId =
        licenseId && ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId || null;

      /*
       * The demo filter and the deleted filter, HERE TOO.
       *
       * listScope's comment promised the demo clause lived in "the ONE place
       * the item list builds its filter... so it cannot be applied to some
       * reads and forgotten on others - a catalogue that hides sample items
       * on the manage screen and shows them on the sale grid is worse than
       * not hiding them at all." This query is the sale grid, it never went
       * through listScope, and the exact failure that sentence names is the
       * owner's report, verbatim: "i see nothing in item list but sales page
       * is showing item... i hard refreshed page. not removed."
       *
       * del_status for the same reason: with Demo Data's off now a DELETION,
       * a sale grid that ignores the deleted flag re-shells every purged
       * sample the moment the purge lands.
       */
      const demoClause = await demoData.filter({ licenseId, branchId });
      const match = {
        $and: [
          ...(Object.keys(demoClause).length ? [demoClause] : []),
          require('../services/ask-posnic-catalog').activeCatalog(),
          { 'branch_access.branch_id': branchObjectId },
          { available_for_sale: { $ne: false } },
          ...(licenseObjectId ? [{ license: licenseObjectId }] : []),
        ],
      };

      let items, nextOffset;
      if (params.tilePage) {
        if (params.categoryId) {
          if (typeof params.categoryId !== 'string' || !ObjectId.isValid(params.categoryId)) {
            throw new Error('Invalid category');
          }
          match.$and.push({ category_id: new ObjectId(params.categoryId) });
        }
        // Zero stock must not make an imported catalogue look empty.
        // Expiry can be an epoch string or an ISO date. Missing/invalid dates
        // remain available, matching the billing search's expiry semantics.
        const expiry = {
          $convert: {
            input: {
              $ifNull: [
                {
                  $convert: {
                    input: '$items_expiry_date',
                    to: 'double',
                    onError: null,
                    onNull: null,
                  },
                },
                '$items_expiry_date',
              ],
            },
            to: 'date',
            onError: null,
            onNull: null,
          },
        };
        match.$and.push({
          $expr: { $or: [{ $eq: [expiry, null] }, { $gte: [expiry, new Date()] }] },
        });
        const size = Math.min(limit, 48);
        const groups = await collection
          .aggregate([
            { $match: match },
            ...require('../utils/catalogue-order').shelfStages(),
            {
              $group: {
                _id: {
                  $cond: [
                    { $in: [{ $ifNull: ['$variant_group_id', ''] }, ['', null]] },
                    { item: '$_id' },
                    { family: '$variant_group_id' },
                  ],
                },
                _categoryOrder: { $first: '$_categoryOrder' },
                _categoryName: { $first: '$_categoryName' },
                _skuNumber: { $first: '$_skuNumber' },
                _skuText: { $first: '$_skuText' },
                name: { $first: '$name' },
                first_id: { $first: '$_id' },
                ids: { $push: '$_id' },
              },
            },
            {
              $sort: {
                _categoryOrder: 1,
                _categoryName: 1,
                _skuNumber: 1,
                _skuText: 1,
                name: 1,
                first_id: 1,
              },
            },
            { $skip: offset },
            { $limit: size + 1 },
          ])
          .toArray();
        nextOffset = groups.length > size ? offset + size : null;
        const ids = groups.slice(0, size).flatMap((group) => group.ids);
        // Recheck visibility on the second read. $in does not preserve family/SKU order.
        const docs = ids.length
          ? await collection.find({ ...match, _id: { $in: ids } }).toArray()
          : [];
        const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
        items = ids.map((id) => byId.get(String(id))).filter(Boolean);
      } else {
        let cursor = collection.aggregate([
          { $match: match },
          ...require('../utils/catalogue-order').stages(),
        ]);
        if (offset) cursor = cursor.skip(offset);
        items = await cursor.limit(limit).toArray();
        nextOffset = items.length === limit ? offset + limit : null;
      }

      const list = items.map((item) => ({
        id: item._id?.toString?.() || '',
        name: item.name || '',
        item_name: item.name || '',
        item_id: item._id?.toString?.() || '',
        plu_code: item.plu_code || '',
        barcode_id: item.barcode_id || '',
        barcodes: item.barcodes || [],
        short_code: item.short_code || '',
        item_code: item.item_code || '',
        track_inventory: item.track_inventory === true,
        negative_stock: item.negative_stock === true,
        item_kind: item.item_kind || 'product',
        unit: item.unit || '',
        selling_units: item.selling_units || [],
        stock_locations: require('../helpers/stock-locations').read(item),
        ...itemText.snapshot(item),
        parcel_charge: Number(item.parcel_charge) || 0,
        selling_price: item.selling_price || 0,
        itemid: item.itemid || '',
        available_quantity: String(item.available_quantity || 0),
        company_price: item.company_price || 0,
        discount_amount: item.discount_amount || 0,
        discount_percentage: item.discount_percentage || 0,
        tax: item.tax || 0,
        tax_type: item.tax_type || '',
        category_id: item.category_id?.toString?.() || '',
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
        supplier: item.supplier_name || '',
        // Match PHP: expose items_expiry_date for frontend expiry checks
        items_expiry_date: item.items_expiry_date != null ? String(item.items_expiry_date) : '',
        // Variant family link (V1): lets the sale grid collapse a family
        // into one tile with a picker. Empty strings for plain items.
        variant_group_id: item.variant_group_id ? String(item.variant_group_id) : '',
        variant_value: item.variant_value || '',
        variant_parent_name: item.variant_parent_name || '',
        // Tile colour (Loyverse study L2): the no-image tile's look.
        tile_color: item.tile_color || '',
        tile_shape: item.tile_shape || '',
      }));

      return {
        status: true,
        data: list,
        next_offset: nextOffset,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in ItemRepository.getOnlineSalesItems:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to load items',
      };
    }
  }

  async createInstantItem(data = {}, context = {}, invoiceLineIdentity) {
    try {
      const branchId = context.branchId;
      if (!branchId) {
        return { status: false, message: 'Branch context is required' };
      }

      const licenseId = context.licenseId || BaseModel.license;
      if (!licenseId) {
        return { status: false, message: 'License context is required' };
      }

      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;

      let branchDoc = null;
      try {
        branchDoc = await Branch.findById(branchObjectId).lean();
      } catch (error) {
        console.warn('Unable to load branch for instant item:', error.message);
      }

      const branchName =
        (branchDoc && branchDoc.branch_name) || context.branchName || 'Primary Branch';

      let supplierId = null;
      let supplierName = '';
      if (branchDoc && branchDoc.default_supplier) {
        const supplierCollection = await this.getCollection('suppliers');
        try {
          const supplierDoc = await supplierCollection.findOne({
            _id: new ObjectId(branchDoc.default_supplier),
            license: licenseObjectId,
          });
          if (supplierDoc) {
            supplierId = supplierDoc._id;
            supplierName = supplierDoc.name || '';
          }
        } catch (error) {
          console.warn('Unable to load default supplier for instant item:', error.message);
        }
      }

      const taxCollection = await this.getCollection('grouptax');
      let taxFields = [];
      if (data.items_tax_id && ObjectId.isValid(data.items_tax_id)) {
        const taxDoc = await taxCollection.findOne({
          _id: new ObjectId(data.items_tax_id),
          branch_id: branchObjectId,
          license: licenseObjectId,
        });
        if (taxDoc && taxDoc.tax_fields) {
          taxFields = taxDoc.tax_fields;
        }
      }

      const now = new Date();
      const sku =
        (data.items_sku || '').trim() ||
        `INST-${invoiceLineIdentity ? invoiceLineIdentity.slice(0, 24) : Date.now()}`;
      const categoryId =
        data.items_category_id && ObjectId.isValid(data.items_category_id)
          ? new ObjectId(data.items_category_id)
          : null;

      const document = {
        license: licenseObjectId,
        branch_access: [
          {
            branch_id: branchObjectId,
            branch_name: branchName,
          },
        ],
        created_date: now,
        created_by: context.userName || 'System',
        creation_origin: itemCreationOrigin.record('quick_item', context, now),
        created_by_id:
          (context.userId && ObjectId.isValid(context.userId)
            ? new ObjectId(context.userId)
            : context.userId) || null,
        updated_date: now,
        updated_by: context.userName || 'System',
        updated_by_id:
          (context.userId && ObjectId.isValid(context.userId)
            ? new ObjectId(context.userId)
            : context.userId) || null,
        name: (data.items_name || '').trim(),
        date: now,
        itemid: sku,
        barcode_id: sku,
        supplier_name: supplierName,
        ...(supplierId ? { supplier_id: supplierId } : {}),
        category_name: (data.items_category_name || '').trim(),
        ...(categoryId ? { category_id: categoryId } : {}),
        discount_amount: parseFloat(data.items_discount_amount) || 0,
        discount_percentage: parseFloat(data.items_discount_percentage) || 0,
        tax_name: (data.items_tax_name || '').trim(),
        ...(data.items_tax_id && ObjectId.isValid(data.items_tax_id)
          ? { tax_id: new ObjectId(data.items_tax_id) }
          : {}),
        tax: parseFloat(data.items_tax) || 0,
        tax_type: (data.items_tax_type || '').trim() || 'inclusive',
        tax_fields: taxFields,
        mrp_price: parseFloat(data.items_mrp_price) || 0,
        company_price: parseFloat(data.items_company_price) || 0,
        selling_price: parseFloat(data.items_selling_price) || 0,
        available_quantity: parseInt(data.items_quantity, 10) || 0,
        image: DEFAULTS.IMAGE,
        sort_order: 0,
        track_inventory: false,
        // Instant lines sell any quantity - stock never blocks them.
        negative_stock: true,
        ecommerce: false,
        item_status: ITEM_STATUS.INSTANT,
        ...(context.quickSaleEntry &&
        branchDoc?.sales_save_quick_items === true &&
        String(branchDoc.license) === String(licenseObjectId)
          ? { quick_catalogue_candidate: true }
          : {}),
      };

      const collection = await this.getCollection(this.collectionName);
      document.createdAt = now;
      document.updatedAt = now;
      if (invoiceLineIdentity) {
        document._id = new ObjectId(invoiceLineIdentity.slice(0, 24));
        document.invoice_line_identity = invoiceLineIdentity;
      }
      let inserted;
      try {
        const result = await collection.insertOne(document);
        inserted = { ...document, _id: result.insertedId };
      } catch (error) {
        if (!invoiceLineIdentity || error.code !== 11000) throw error;
        inserted = await collection.findOne({
          _id: document._id,
          license: licenseObjectId,
          invoice_line_identity: invoiceLineIdentity,
        });
        if (!inserted) throw error;
      }
      const simplified = BaseModel.simplifyFields(inserted);

      return {
        status: true,
        data: simplified,
        message: SUCCESS_MESSAGES.ITEM_CREATED,
      };
    } catch (error) {
      console.error('Error in ItemRepository.createInstantItem:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to create instant item',
      };
    }
  }

  async deleteInstantItem(id, context = {}) {
    try {
      if (!id || !ObjectId.isValid(id)) {
        return { status: false, message: 'Valid item id is required' };
      }

      const collection = await this.getCollection(this.collectionName);

      const filter = { _id: new ObjectId(id), item_status: ITEM_STATUS.INSTANT };

      const branchId = context.branchId || null;
      if (branchId) {
        const branchObjectId = this.toObjectId(branchId);
        filter.$or = [{ branch_id: branchObjectId }, { 'branch_access.branch_id': branchObjectId }];
      }

      const licenseId = context.licenseId || null;
      if (licenseId) {
        filter.license = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;
      }

      const existing = await collection.findOne(filter);
      if (!existing) {
        return { status: false, message: ERROR_MESSAGES.ITEM_NOT_FOUND };
      }

      /* Tombstoned, not removed - see deleteItems above. */
      const now = new Date();
      const deleteResult = await collection.updateOne(filter, {
        $set: { del_status: 1, deleted_date: now, updated_date: now },
      });

      return {
        status: true,
        data: deleteResult.modifiedCount,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in ItemRepository.deleteInstantItem:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to delete instant item',
      };
    }
  }

  async getReceivingItemsAjaxList(params = {}, context = {}) {
    try {
      const { type, query } = params || {};

      const branchId = context.branchId;
      const licenseId = context.licenseId;
      const limit = parseInt(context.limit, 10) || 10; // Default limit for autocomplete

      const collection = await this.getCollection(this.collectionName);

      if (!branchId) {
        console.error('getReceivingItemsAjaxList: branchId is not set');
        return { status: false, data: null, message: 'Branch ID not found' };
      }

      // Ensure branchId is converted to ObjectId for proper MongoDB comparison
      let branchObjectId;
      if (branchId instanceof ObjectId) {
        branchObjectId = branchId;
      } else if (typeof branchId === 'string' && ObjectId.isValid(branchId)) {
        branchObjectId = new ObjectId(branchId);
      } else if (branchId && branchId._bsontype === 'ObjectId') {
        branchObjectId = new ObjectId(branchId.toString());
      } else {
        branchObjectId = branchId;
      }

      let licenseObjectId;
      if (licenseId instanceof ObjectId) {
        licenseObjectId = licenseId;
      } else if (typeof licenseId === 'string' && ObjectId.isValid(licenseId)) {
        licenseObjectId = new ObjectId(licenseId);
      } else if (licenseId && licenseId._bsontype === 'ObjectId') {
        licenseObjectId = new ObjectId(licenseId.toString());
      } else {
        licenseObjectId = licenseId;
      }

      const regex = query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;

      const searchConditions =
        type === 'barcode'
          ? [{ barcode_id: regex }, { barcodes: regex }]
          : [
              { name: regex },
              { stock_locations: regex },
              { 'translations.name': regex },
              { itemid: regex },
              { barcode_id: regex },
              { barcodes: regex },
            ];

      // Build the filter matching PHP logic exactly
      const whereConditions = [
        { 'branch_access.branch_id': branchObjectId },
        { item_status: { $ne: ITEM_STATUS.INSTANT } },
      ];

      if (licenseObjectId) {
        whereConditions.push({ license: licenseObjectId });
      }

      if (type === 'id') {
        if (!ObjectId.isValid(query)) return { status: false, message: 'Invalid item' };
        whereConditions.push({ _id: new ObjectId(query) });
      } else if (regex) {
        whereConditions.push({ $or: searchConditions });
      }
      const filter = { $and: whereConditions };

      const items = await collection.find(filter).limit(limit).toArray();

      const list = items.map((item) => ({
        item_id: item._id?.toString() || '',
        item_name: item.name || '',
        ...itemText.snapshot(item),
        parcel_charge: Number(item.parcel_charge) || 0,
        selling_price: item.selling_price || 0,
        item_code: item.itemid || '',
        item_unit: item.unit || 'qty',
        // Unit conversion (V3): the receiving screen's box->base assist.
        purchase_unit: item.purchase_unit || '',
        stock_locations: require('../helpers/stock-locations').read(item),
        conversion_factor: Number(item.conversion_factor) || 0,
        company_price: item.company_price || 0,
        discount_amount: item.discount_amount || 0,
        discount_percentage: item.discount_percentage || 0,
        tax: item.tax || 0,
        tax_type: item.tax_type || '',
        category_id: item.category_id?.toString() || '',
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
        supplier_id: item.supplier_id?.toString() || '',
        supplier_name: item.supplier_name || '',
        // Additive: the stock-adjustment search shows current stock.
        available_quantity: item.available_quantity || 0,
        // Additive: the redesigned typeahead rows show stock state.
        track_inventory: item.track_inventory !== false,
        item_kind: item.item_kind || 'product',
        tile_color: item.tile_color || '',
        tile_shape: item.tile_shape || '',
      }));

      return { status: true, data: list, message: 'success' };
    } catch (error) {
      console.error('Error in ItemRepository.getReceivingItemsAjaxList:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * Every item a supplier supplies, optionally only the ones running low
   * (Loyverse study L2: the receiving screen's "all items from supplier /
   * low-stock items from supplier" autofill). Same row shape as the
   * receiving autocomplete so the client's add-line path is reused as-is.
   * Low stock uses the caller's notification range - the same number the
   * low-stock dashboard runs on - and only counts tracked items.
   */
  async getItemsBySupplier(params = {}, context = {}) {
    try {
      const { supplierId, lowStockOnly, notificationRange } = params || {};
      const branchId = context.branchId;
      const licenseId = context.licenseId;

      if (!branchId) return { status: false, data: null, message: 'Branch ID not found' };
      if (!supplierId || !ObjectId.isValid(String(supplierId))) {
        return { status: false, data: null, message: 'A valid supplier is required' };
      }

      const collection = await this.getCollection(this.collectionName);
      const conditions = [
        { 'branch_access.branch_id': new ObjectId(String(branchId)) },
        { item_status: { $ne: ITEM_STATUS.INSTANT } },
        { supplier_id: new ObjectId(String(supplierId)) },
        /* A deleted product is not purchasable. Every other item query
           carries NOT_DELETED; this one did not, so the purchase picker
           happily offered items the catalogue had already removed - the
           owner found it as "item list not showing but purchase shows
           all items", which is the same fact seen from both ends. */
        NOT_DELETED,
      ];
      if (licenseId && ObjectId.isValid(String(licenseId))) {
        conditions.push({ license: new ObjectId(String(licenseId)) });
      }
      if (lowStockOnly) {
        const range = parseInt(notificationRange, 10);
        const fallback = Number.isFinite(range) ? range : 10;
        conditions.push({ track_inventory: true });
        // The item's own reorder point wins where set (LS1).
        conditions.push({
          $expr: {
            $lte: [
              { $convert: { input: '$available_quantity', to: 'double', onError: 0, onNull: 0 } },
              { $ifNull: ['$reorder_point', fallback] },
            ],
          },
        });
      }

      const items = await collection.find({ $and: conditions }).limit(500).toArray();

      const list = items.map((item) => ({
        item_id: item._id?.toString() || '',
        item_name: item.name || '',
        ...itemText.snapshot(item),
        parcel_charge: Number(item.parcel_charge) || 0,
        selling_price: item.selling_price || 0,
        item_code: item.itemid || '',
        item_unit: item.unit || 'qty',
        purchase_unit: item.purchase_unit || '',
        stock_locations: require('../helpers/stock-locations').read(item),
        conversion_factor: Number(item.conversion_factor) || 0,
        company_price: item.company_price || 0,
        discount_amount: item.discount_amount || 0,
        discount_percentage: item.discount_percentage || 0,
        tax: item.tax || 0,
        tax_type: item.tax_type || '',
        category_id: item.category_id?.toString() || '',
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
        supplier_id: item.supplier_id?.toString() || '',
        supplier_name: item.supplier_name || '',
        available_quantity: item.available_quantity || 0,
      }));

      /* Incoming (PO step 3): what is already on an open order, so a shop
         does not double-order it. Display-only, fail-safe to zero. */
      const { incomingByItem } = require('../services/incoming-stock');
      const incoming = await incomingByItem(
        { branchId, licenseId },
        list.map((row) => row.item_id)
      );
      for (const row of list) {
        row.incoming = incoming[row.item_id] || 0;
      }

      return { status: true, data: list, message: 'success' };
    } catch (error) {
      console.error('Error in ItemRepository.getItemsBySupplier:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * Reasoned per-item stock adjustment (Loyverse study L2). Three reasons,
   * two behaviours: an Inventory count SETS stock to what was counted; Loss
   * and Damage SUBTRACT what disappeared (clamped at zero). Every change is
   * a stock-log row with the reason as its process - an adjustment is a
   * movement with an audit trail, never a silent overwrite. Receiving stock
   * is deliberately not a reason here: that is the receiving screen's job.
   */
  // A transfer must never fall back to two standalone adjustments.
  async transferStock(db, plan, id, context, options) {
    if (!options.session?.inTransaction())
      throw new Error('A stock transfer requires a transaction.');
    for (const leg of [plan.source, plan.destination]) {
      await this.postTransferLeg(db, leg, leg === plan.source, plan.quantity, id, context, options);
    }
  }

  async postTransferLeg(db, leg, outgoing, quantity, id, context, options) {
    if (!options.session?.inTransaction()) throw new Error('Transaction required');
    const items = db.collection('items');
    {
      const filter = {
        _id: new ObjectId(leg.item),
        license: context.license,
        available_quantity: leg.before,
      };
      const direction = outgoing ? 'subtract' : 'add';
      const movement = await applyQuantityAdjustment(
        items,
        filter,
        direction,
        quantity,
        context,
        options,
        {
          stocklog: true,
          branch_id: new ObjectId(leg.branch),
          process: outgoing ? 'Transfer Out' : 'Transfer In',
          note: 'Transfer ' + id,
          action: direction,
          adjustment_mode: direction,
          changed_by_userid: context.userId,
          changed_by: context.userName,
        }
      );
      if (!movement?.journal || Number(movement.journal.closing_balance) !== leg.after)
        throw Object.assign(new Error('Stock changed. Review the transfer again.'), {
          statusCode: 409,
        });
      movement.journal.reference = String(id);
      await saveAdjustmentJournal(db, items, filter, movement.journal, {
        ...options,
        journalLicense: context.license,
      });
      const updated = await items.findOne({ ...filter, available_quantity: leg.after }, options);
      // Verify the actual entry in the transaction against the approved leg.
      // Closing stock alone cannot prove the signed movement or its attribution.
      const entry = await db.collection('stocklogs').findOne(
        {
          _id: movement.journal.operationId,
          license: context.license,
          branch_id: new ObjectId(leg.branch),
          view_item_id: filter._id,
          reference: String(id),
          changed_by_userid: context.userId,
          stocklog: true,
          process: outgoing ? 'Transfer Out' : 'Transfer In',
          action: direction,
          adjustment_mode: direction,
          count: String(leg.after - leg.before),
          opening_balance: String(leg.before),
          closing_balance: String(leg.after),
        },
        options
      );
      if (!updated || !entry)
        throw Object.assign(new Error('Transfer verification failed.'), { statusCode: 409 });
    }
  }

  async stockAdjustment(params = {}, context = {}) {
    const { reason, note, rows } = params;
    try {
      /*
       * LS1: reasons are configurable text now, each with an explicit
       * direction. The three originals keep their implied modes so older
       * clients stay correct; anything else must SAY its direction - a
       * custom reason with no mode is refused, never guessed.
       */
      const SEED_REASONS = {
        'Inventory count': 'set',
        Loss: 'subtract',
        Damage: 'subtract',
        'Stock found': 'add',
      };
      const cleanReason = String(reason || '')
        .trim()
        .slice(0, 60);
      const requestedMode = params && params.mode;
      const mode = ['set', 'subtract', 'add'].includes(requestedMode)
        ? requestedMode
        : SEED_REASONS[cleanReason];
      if (!cleanReason || !mode) {
        return {
          status: false,
          data: null,
          message: 'Pick a reason and its direction (count sets, loss/damage subtract, found adds)',
        };
      }
      if (!Array.isArray(rows) || rows.length === 0) {
        return { status: false, data: null, message: 'Add at least one item to adjust' };
      }
      if (rows.length > 200) {
        return { status: false, data: null, message: 'At most 200 items per adjustment' };
      }
      const branchId = context.branchId;
      if (!branchId) return { status: false, data: null, message: 'Branch ID not found' };
      const branchObjectId = new ObjectId(String(branchId));
      const licenseObjectId =
        context.licenseId && ObjectId.isValid(String(context.licenseId))
          ? new ObjectId(String(context.licenseId))
          : null;

      const collection = await this.getCollection(this.collectionName);
      const branchesCollection = await this.getCollection('branches');
      const branchDoc = await branchesCollection.findOne({ _id: branchObjectId });
      const stockLogStatus = branchDoc?.stock_management_log !== false;
      const cleanNote = String(note || '')
        .trim()
        .slice(0, 500);

      const db = await BaseModel.getDb();
      return await writeStockMovement(async (options) => {
        const updatedItemIds = [];
        let updated = 0;
        let skipped = 0;
        for (const row of rows) {
          const qty = Number(row && row.qty);
          if (!row || !ObjectId.isValid(String(row.item_id)) || !Number.isFinite(qty) || qty < 0) {
            skipped += 1;
            continue;
          }
          const filter = {
            _id: new ObjectId(String(row.item_id)),
            'branch_access.branch_id': branchObjectId,
          };
          if (licenseObjectId) filter.license = licenseObjectId;
          const movement = await applyQuantityAdjustment(
            collection,
            filter,
            mode,
            qty,
            context,
            options,
            {
              stocklog: stockLogStatus,
              adjustment_mode: mode,
              branch_id: branchObjectId,
              process: cleanReason,
              note: cleanNote,
              action: 'Add',
              changed_by_userid: context.userId,
              changed_by: context.userName,
            }
          );
          if (!movement) {
            skipped += 1;
            continue;
          }
          const { item, journal } = movement;
          updated++;
          updatedItemIds.push(String(item._id));
          if (journal) {
            await saveAdjustmentJournal(
              db,
              collection,
              { _id: item._id, license: licenseObjectId },
              journal,
              options
            );
          }
        }

        return {
          status: true,
          data: { updated, skipped, updatedItemIds },
          message:
            updated > 0 ? `Adjusted ${updated} item(s)` : 'Nothing changed - stock already matched',
        };
      });
    } catch (error) {
      console.error('Error in ItemRepository.stockAdjustment:', error);
      return { status: false, data: null, statusCode: error.statusCode, message: error.message };
    }
  }

  async updateKioskStatus(id, status) {
    try {
      if (!id || !ObjectId.isValid(id)) {
        return { status: false, message: 'Valid item ID required', data: [] };
      }

      const collection = await this.getCollection(this.collectionName);

      const result = await collection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { ecommerce: status, updated_date: new Date() } }
      );

      if (result.modifiedCount > 0) {
        return {
          status: true,
          message: 'Kiosk availability updated successfully',
          data: { item_id: id, status },
        };
      }

      return {
        status: false,
        message: 'No changes made or item not found',
        data: [],
      };
    } catch (error) {
      console.error('Error in ItemRepository.updateKioskStatus:', error);
      return { status: false, message: error.message, data: [] };
    }
  }

  async getItemsByCategoryId(categoryId, context = {}) {
    try {
      if (!categoryId) {
        return { status: false, data: null, message: 'Category ID required' };
      }

      const collection = await this.getCollection(this.collectionName);

      const branchId = context.branchId || null;
      const licenseId = context.licenseId || null;

      const branchObjectId =
        branchId && ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const categoryObjectId = this.toObjectId(categoryId);
      const licenseObjectId =
        licenseId && ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;

      /* Same two clauses as the sale grid, same reason: a category tab is
         just the shelf filtered, and it showed what the shelf hid. */
      const demoClause = await demoData.filter({ licenseId, branchId });
      const conditions = [
        ...(Object.keys(demoClause).length ? [demoClause] : []),
        { del_status: { $nin: [1, '1', true] } },
        { item_status: { $ne: ITEM_STATUS.INSTANT } },
        { available_for_sale: { $ne: false } },
        {
          $or: [
            { track_inventory: { $in: [false, 'false'] } },
            { available_quantity: { $gt: 0 } },
            { negative_stock: true },
          ],
        },
        { category_id: categoryObjectId },
      ];

      if (branchObjectId) {
        conditions.unshift({ 'branch_access.branch_id': branchObjectId });
      }

      if (licenseObjectId) {
        conditions.push({ license: licenseObjectId });
      }

      const filter = { $and: conditions };

      const items = await collection.find(filter).toArray();
      const list = items
        .filter(
          (item) =>
            item.track_inventory === false ||
            item.track_inventory === 'false' ||
            item.negative_stock === true ||
            item.available_quantity > 0
        )
        .map((item) => ({
          item_id: item._id?.toString() || '',
          item_name: item.name || '',
          ...itemText.snapshot(item),
          parcel_charge: Number(item.parcel_charge) || 0,
          selling_price: item.selling_price || 0,
          itemid: item.itemid || '',
          available_quantity: String(item.available_quantity || 0),
          items_expiry_date: item.items_expiry_date ? String(item.items_expiry_date) : '',
          company_price: item.company_price || 0,
          discount_amount: item.discount_amount || 0,
          discount_percentage: item.discount_percentage || 0,
          category_id: item.category_id?.toString() || '',
          category_name: item.category_name || '',
          image: item.image || DEFAULTS.IMAGE,
          supplier: item.supplier_name || '',
          track_inventory: item.track_inventory !== false && item.track_inventory !== 'false',
          negative_stock: item.negative_stock || false,
        }));

      return { status: true, data: list, message: 'success' };
    } catch (error) {
      console.error('Error in ItemRepository.getItemsByCategoryId:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async itemSearchPage(params = {}, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);

      const branchId = context.branchId || null;
      const licenseId = context.licenseId || null;

      const branchObjectId =
        branchId && ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId =
        licenseId && ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;

      const bound = (raw, fallback) => {
        if (raw == null || raw === '') return fallback;
        const value = Number(raw);
        return Number.isFinite(value) && value >= 0 ? value : fallback;
      };
      const startingPrice = bound(params.startingPrice, 0);
      const endingPrice = bound(params.endingPrice, null);
      const filterValue = params.filterValue;
      const options = params.options || {};

      const limit = parseInt(options.limit, 10) || 52;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const bounds = {
        $gte: startingPrice,
        ...(endingPrice !== null ? { $lte: endingPrice } : {}),
      };
      const filter = {
        $and: [
          { 'branch_access.branch_id': branchObjectId },
          require('../services/ask-posnic-catalog').activeCatalog(),
          { available_for_sale: { $ne: false } },
          { selling_price: params.displayPrices === true ? { $gte: 0 } : bounds },
          { license: licenseObjectId },
        ],
      };

      if (params.itemId) {
        if (typeof params.itemId !== 'string' || !/^[a-f0-9]{24}$/i.test(params.itemId)) {
          return {
            status: true,
            list: [],
            total: 0,
            current_page: page,
            total_pages: 0,
            per_page: limit,
          };
        }
        filter.$and.push({ _id: new ObjectId(params.itemId) });
      } else if (params.search) {
        filter.$and.push(catalogueMatch(params.search));
      }

      const quote = params.displayPrices === true;
      const priceField = quote ? 'display_price' : 'selling_price';
      const sort = { name: 1, _id: 1 };
      const order = {
        new: { _id: -1 },
        low: { [priceField]: 1, _id: 1 },
        high: { [priceField]: -1, _id: 1 },
      };
      const sortBy = Object.hasOwn(order, filterValue) ? order[filterValue] : sort;
      let outlet;
      if ((params.includeCurrency || quote) && licenseObjectId && branchObjectId) {
        const branches = await this.getCollection('branches');
        outlet = await branches.findOne(
          { _id: branchObjectId, license: licenseObjectId },
          {
            projection: {
              currency: 1,
              currency_type: 1,
              currency_symbol: 1,
              currencyCode: 1,
              currencyDigits: 1,
            },
          }
        );
      }
      const money = require('../utils/currency').policy(outlet || {});
      let total;
      let items;
      if (quote) {
        const range = startingPrice > 0 || endingPrice !== null;
        const compute = { $set: { display_price: catalogQuote(money.currencyDigits) } };
        const priceSort = filterValue === 'low' || filterValue === 'high';
        const [result] = await collection
          .aggregate([
            { $match: filter },
            {
              $project: {
                itemid: 1,
                name: 1,
                default_language: 1,
                translations: 1,
                discount_amount: 1,
                discount_percentage: 1,
                parcel_charge: 1,
                selling_price: 1,
                category_name: 1,
                image: 1,
                tax: 1,
                tax_type: 1,
              },
            },
            ...(range || priceSort ? [compute] : []),
            ...(range ? [{ $match: { display_price: bounds } }] : []),
            {
              $facet: {
                count: [{ $count: 'total' }],
                list: [
                  { $sort: sortBy },
                  { $skip: skip },
                  { $limit: limit },
                  ...(!range && !priceSort ? [compute] : []),
                ],
              },
            },
          ])
          .toArray();
        total = result.count[0]?.total || 0;
        items = result.list;
      } else {
        [total, items] = await Promise.all([
          collection.countDocuments(filter),
          collection.find(filter).sort(sortBy).skip(skip).limit(limit).toArray(),
        ]);
      }

      const list = items.map((item) => ({
        _id: item._id?.toString() || '',
        itemid: item.itemid || '',
        ...(quote ? { display_price: item.display_price } : {}),
        item_name: item.name || '',
        ...itemText.snapshot(item),
        discount_amount: item.discount_amount || 0,
        discount_percentage: item.discount_percentage || 0,
        parcel_charge: Number(item.parcel_charge) || 0,
        selling_price: item.selling_price || 0,
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
        tax: item.tax || 0,
        tax_type: item.tax_type || '',
      }));

      return {
        status: true,
        ...(outlet ? { money } : {}),
        total,
        current_page: page,
        total_pages: Math.ceil(total / limit),
        per_page: limit,
        list,
      };
    } catch (error) {
      console.error('Error in ItemRepository.itemSearchPage:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /**
   * A shop's storefront: who it is, whether it is taking orders, and the menu.
   *
   * Addressed ONLY by the public store address. There used to be a fallback
   * to the branch's raw database id, which appears in every authenticated
   * response and is no secret - so a branch that had deliberately never
   * opened a channel could still be read by anyone who had seen its id. The
   * store address is the opt-in, and nothing else opens this door.
   *
   * A `projectType: 'stock'` variant used to answer from the same method
   * with a second, narrower shape. Nothing sent it. It is gone rather than
   * carried.
   */
  /**
   * Which branch a storefront URL with no store address means.
   *
   * Most shops have one branch, and making every one of them print a code -
   * in a URL and inside a QR code - to say which of their single branch they
   * mean is friction paid by the many for the sake of the few. So `/order`
   * resolves here, and only a shop with several branches has to be explicit.
   *
   * ORDER MATTERS. A setting the shop actually made beats anything inferred,
   * because inference is a convenience and being overruled by a guess is how
   * a chain ends up serving its second branch's menu at its main address.
   *
   * @returns {{storeId: string|null, reason: string}}
   */
  async defaultStoreId() {
    const branchCollection = await this.getCollection('branches');
    const configured = await branchCollection
      .find(
        { 'online_ordering.store_id': { $nin: [null, ''] } },
        { projection: { _id: 1, branch_name: 1, 'online_ordering.store_id': 1 } }
      )
      .toArray();

    if (!configured.length) return { storeId: null, reason: 'none_configured' };

    /* 1. What the shop chose. */
    try {
      const settings = await this.getCollection('settings');
      const doc = await settings.findOne({ online_ordering_default_store: { $nin: [null, ''] } });
      const chosen = doc && String(doc.online_ordering_default_store).trim();
      if (chosen && configured.some((b) => String(b.online_ordering?.store_id) === chosen)) {
        return { storeId: chosen, reason: 'configured' };
      }
    } catch (e) {
      /* No settings document yet is not an error - a new shop has none - so
         fall through to the single-branch case, which is what it will be. */
      console.warn('[storefront] could not read the default store setting:', e.message);
    }

    /* 2. Only one branch takes online orders, so there is nothing ambiguous
       to resolve. */
    if (configured.length === 1) {
      return { storeId: String(configured[0].online_ordering.store_id), reason: 'only_one' };
    }

    /* 3. Several, and nobody said which. Refusing beats picking: showing a
       customer the wrong branch's menu, prices and opening hours is worse
       than telling them the address is incomplete. */
    return { storeId: null, reason: 'ambiguous' };
  }
  /**
   * The shop's public menu: what the kitchen cooks, for reading.
   *
   * NOT THE ORDERING CATALOGUE, and the difference is the point.
   *
   * `storefront` above answers with what can be ordered right now: items ticked
   * for the online channel and currently available. A menu is a different
   * document. A restaurant lists what it cooks, including the dish that is off
   * tonight and the one priced at market rate, because a menu with holes in it
   * reads as a restaurant that has run out of food.
   *
   * So this filters on `show_on_menu`, which defaults to true, and a shop
   * excludes the handful of lines that are not dishes rather than opting each
   * dish in one at a time.
   *
   * Sorted by the shop's own `sort_order` and then by name, so a menu reads in
   * the order the shop arranged it rather than the order Mongo happened to
   * return.
   */
  /**
   * The shop's serving periods: breakfast, lunch, dinner.
   *
   * Read the same resolved branch settings as the Restaurant editor. Only
   * installations without a migrated value use the old settings collection;
   * an explicitly saved empty list must remain empty.
   */
  async shopDayparts(context = {}) {
    try {
      const resolved = await new (require('./settings.repository'))().resolveGroup('channels', {
        branchId: context.branchId || BaseModel.currentBranch,
        licenseId: context.licenseId || BaseModel.license,
      });
      if (
        resolved.status &&
        Object.prototype.hasOwnProperty.call(resolved.data.values, 'menu_dayparts')
      ) {
        return onlineOrdering.normalizeDayparts(resolved.data.values.menu_dayparts);
      }
      const settings = await this.getCollection('settings');
      const doc = await settings.findOne({ menu_dayparts: { $exists: true } });
      return onlineOrdering.normalizeDayparts((doc && doc.menu_dayparts) || []);
    } catch (e) {
      /* No settings document yet is not an error, and a shop with no periods
         serves everything all day - which is the safe answer either way. */
      console.warn('[menu] could not read serving periods:', e.message);
      return [];
    }
  }

  /**
   * The shop's partner venues: hotels, offices, anywhere not its own floor.
   *
   * Read from settings for the same reason the serving periods are: a chain
   * ties up with a hotel as a business, not as one branch. An empty list is
   * the normal state and costs one lookup.
   */
  async shopVenues() {
    try {
      const settings = await this.getCollection('settings');
      const doc = await settings.findOne({ partner_venues: { $exists: true } });
      return partnerVenues.normalizeVenues((doc && doc.partner_venues) || []);
    } catch (e) {
      /* No venues is the safe answer as well as the common one: house prices,
         nothing owed to anybody. */
      console.warn('[menu] could not read partner venues:', e.message);
      return [];
    }
  }

  /**
   * Which items a channel sells, and which it does not.
   *
   * The screen behind "show me everything on Swiggy" - a shop with four
   * hundred lines is not going to open four hundred item pages, so the work has
   * to be doable from the channel's own side, filtered the way a shop thinks
   * about its catalogue: by category, or by typing part of a name.
   */
  async channelItems(params = {}) {
    try {
      const channel = itemChannels.normalizeTarget(params.channel);
      if (!channel) {
        return { status: false, message: 'Enter must correct channel', data: null };
      }

      const collection = await this.getCollection(this.collectionName);
      const match = {
        $and: [
          { license: BaseModel.license },
          NOT_DELETED,
          { is_deleted: { $ne: true } },
          { item_status: { $ne: ITEM_STATUS.INSTANT } },
        ],
      };

      if (params.categoryId && ObjectId.isValid(String(params.categoryId))) {
        match.$and.push({ category_id: new ObjectId(String(params.categoryId)) });
      }
      if (params.search) {
        /* Through safe-search, because this string came off a form and a
           regex assembled from user input is a denial of service waiting for
           somebody to paste the wrong thing. */
        match.$and.push({ name: searchPattern(params.search) });
      }

      const rows = await collection
        .find(match, {
          projection: {
            _id: 1,
            name: 1,
            default_language: 1,
            translations: 1,
            category_name: 1,
            parcel_charge: 1,
            selling_price: 1,
            channel_off: 1,
            channel_hours: 1,
          },
        })
        .sort({ name: 1 })
        .limit(500)
        .toArray();

      return {
        status: true,
        message: 'OK',
        data: {
          channel,
          items: rows.map((row) => {
            const state = itemChannels.availableOn(row, channel);
            return {
              id: String(row._id),
              name: row.name || '',
              category_name: row.category_name || '',
              price: Number(row.selling_price) || 0,
              /* Whether this channel sells it at all. The clock is not
                 consulted here: a shop configuring its catalogue wants to see
                 what it has decided, not what happens to be true at 4pm. */
              on: state.reason !== 'not_on_channel',
              hours: (row.channel_hours || {})[channel] || null,
            };
          }),
          total: rows.length,
        },
      };
    } catch (error) {
      console.error('Error in ItemRepository.channelItems:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /**
   * Turning a whole filtered set on or off for one channel.
   *
   * WRITES ONLY WHAT CHANGES. "Sell everything on Swiggy" over four hundred
   * items should touch the handful that were off, not four hundred documents:
   * sync replaces whole documents, so every needless write is a chance to lose
   * a field somebody else changed a second earlier.
   */
  async setChannelForItems(params = {}) {
    try {
      const channel = itemChannels.normalizeTarget(params.channel);
      if (!channel) {
        return { status: false, message: 'Enter must correct channel', data: null };
      }
      const on = params.on !== false && params.on !== 'false';

      const ids = (Array.isArray(params.itemIds) ? params.itemIds : [])
        .filter((id) => ObjectId.isValid(String(id)))
        .map((id) => new ObjectId(String(id)));

      if (!ids.length) {
        return { status: false, message: 'Select at least one item', data: null };
      }

      const collection = await this.getCollection(this.collectionName);
      const rows = await collection
        .find(
          { _id: { $in: ids }, license: BaseModel.license },
          { projection: { _id: 1, channel_off: 1 } }
        )
        .toArray();

      let changed = 0;
      for (const row of rows) {
        const next = itemChannels.setChannel(row.channel_off, channel, on);
        if (!next.changed) continue;
        await collection.updateOne(
          { _id: row._id, license: BaseModel.license },
          { $set: { channel_off: next.value, updated_date: new Date() } }
        );
        changed += 1;
      }

      return {
        status: true,
        message: on ? 'Items added to this channel' : 'Items removed from this channel',
        data: { channel, on, matched: rows.length, changed },
      };
    } catch (error) {
      console.error('Error in ItemRepository.setChannelForItems:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /**
   * The window one item keeps on one channel.
   *
   * Separate from the on/off above because it is a different decision made at
   * a different moment: a shop switches a line off an app in a second, and
   * sits down to think about lunch hours.
   */
  async setChannelHours(params = {}) {
    try {
      const channel = itemChannels.normalizeTarget(params.channel);
      const itemId = String(params.itemId || '');
      if (!channel || !ObjectId.isValid(itemId)) {
        return { status: false, message: 'Enter must correct item id', data: null };
      }

      const collection = await this.getCollection(this.collectionName);
      const row = await collection.findOne(
        { _id: new ObjectId(itemId), license: BaseModel.license },
        { projection: { channel_hours: 1 } }
      );
      if (!row) return { status: false, message: 'Item not found', data: null };

      const hours = itemChannels.normalizeHours(row.channel_hours);
      /* An empty window CLEARS: "all day" is said by leaving the boxes blank,
         and storing a half-written one would hide the item instead. */
      const wanted = itemChannels.normalizeHours({ [channel]: params.window || {} });

      if (wanted[channel]) hours[channel] = wanted[channel];
      else delete hours[channel];

      await collection.updateOne(
        { _id: new ObjectId(itemId), license: BaseModel.license },
        { $set: { channel_hours: hours, updated_date: new Date() } }
      );

      return { status: true, message: 'Saved', data: { channel, hours: hours[channel] || null } };
    } catch (error) {
      console.error('Error in ItemRepository.setChannelHours:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /**
   * What sells, and what sells beside it.
   *
   * ONE PASS FOR BOTH, and that is the whole reason they live in one method.
   * Popularity is how often a line appears in a sale; "often ordered with" is
   * how often two lines appear in the SAME sale. Asking those separately means
   * reading the same few thousand sales twice, and asking for one item's
   * neighbours at a time means one query per dish on the menu.
   *
   * A WINDOW, NOT ALL OF HISTORY. What a restaurant sold last spring is not
   * what it sells this week, and a menu that recommends on three years of data
   * recommends the thing that was popular before the chef changed. Thirty days
   * of sales, capped, so this stays a bounded read on a busy shop.
   *
   * NEW SHOPS ANSWER EMPTY, and every caller has to be fine with that: a menu
   * with no sales behind it shows no "popular" badge and no suggestions rather
   * than inventing either.
   */
  /*
   * WHAT GOES WITH A DISH: what the shop SAID, then what it has LEARNED.
   *
   * Two sources, and they answer different questions. salesSignals watches
   * what actually leaves the kitchen on the same bill, which is the better
   * answer for a shop with history and no answer at all for a new one. The
   * goes_with field on the item is the shop saying it outright, which beats
   * any amount of data when somebody has bothered to fill it in.
   *
   * SAID FIRST, because a shop that has taken the trouble to pair a dish has
   * overruled the statistics on purpose - most often to STOP a pairing the
   * numbers keep producing, which is exactly the complaint this came from:
   * "for checken briyani its suggessting french fries. not good combination."
   *
   * Three: what fits under a dish on a phone without the suggestion becoming
   * the page.
   */
  pairingsFor(row, learned, priceOf = null) {
    const said = Array.isArray(row && row.goes_with) ? row.goes_with : [];
    const out = [];
    for (const id of said) {
      const clean = String(id || '').trim();
      /* NEVER FILTERED. A shop that took the trouble to pair a dish has
         overruled everything below on purpose. */
      if (clean && !out.includes(clean)) out.push(clean);
    }

    /*
     * A SUGGESTION MAY NOT COST MORE THAN WHAT IT IS SUGGESTED UNDER.
     *
     * Owner: "chickent briyani link to chicken 65 or mojito or coke. but coke
     * should not suggest the briyani."
     *
     * salesSignals counts every pair in BOTH directions, deliberately - it is
     * measuring which dishes travel together, and that is a symmetric fact. But
     * a suggestion is not symmetric. Somebody holding a biryani may well want a
     * drink; nobody holding a drink is one nudge away from a biryani, and
     * offering one reads as a shop trying to sell rather than a shop helping.
     *
     * Price is the whole rule, and it is the right one because it needs
     * nothing set up: no categories to maintain, no list of what counts as a
     * main. A dish that costs less than the anchor is an accompaniment to it,
     * whatever either of them is called, on a menu nobody has tidied.
     *
     * Without a price to compare - an older caller, a row read without the
     * field - nothing is filtered and this behaves exactly as it did.
     */
    const anchor = priceOf ? Number(priceOf(row)) : NaN;
    const self = String((row && (row._id || row.id)) || '');
    for (const pair of learned || []) {
      const id = String((pair && pair.id) || '');
      if (!id || out.includes(id)) continue;
      /* A dish is not its own accompaniment. salesSignals deduplicates each
         bill and pairs distinct ids, so it cannot produce this today - but
         the write path guards it on the explicit half, and a rule that holds
         only because of what a caller happens to do is one that stops holding
         when the caller changes. */
      if (id === self) continue;
      if (Number.isFinite(anchor) && anchor > 0) {
        const candidate = Number(priceOf(id));
        if (Number.isFinite(candidate) && candidate > anchor) continue;
      }
      out.push(id);
    }
    return out.slice(0, 3);
  }

  /**
   * What each dish costs, for the rule above.
   *
   * Built once per read rather than per dish: a menu of three hundred asking
   * three hundred times is the difference between one pass and ninety
   * thousand comparisons looking up nothing.
   *
   * Takes either a row or an id, because the anchor arrives as a whole dish
   * and the candidates arrive as ids.
   */
  priceLookup(rows = []) {
    const prices = new Map();
    for (const row of rows) {
      const id = String((row && (row._id || row.id)) || '');
      if (!id) continue;
      const price = Number(
        row.selling_price != null ? row.selling_price : row.price != null ? row.price : NaN
      );
      if (Number.isFinite(price)) prices.set(id, price);
    }
    return (what) => {
      if (what == null) return NaN;
      if (typeof what === 'object') {
        const id = String(what._id || what.id || '');
        const own = Number(
          what.selling_price != null ? what.selling_price : what.price != null ? what.price : NaN
        );
        return Number.isFinite(own) ? own : prices.has(id) ? prices.get(id) : NaN;
      }
      const id = String(what);
      return prices.has(id) ? prices.get(id) : NaN;
    };
  }

  async salesSignals({ branchId, days = 30, maxSales = 4000 } = {}) {
    const empty = { popularity: new Map(), related: new Map() };
    try {
      const sales = await this.getCollection('sales');
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const filter = {
        date: { $gte: since },
        sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'KOT'] },
      };
      if (BaseModel.license) filter.license = BaseModel.license;
      if (branchId && ObjectId.isValid(String(branchId))) {
        filter.branch_id = new ObjectId(String(branchId));
      }

      const rows = await sales
        .find(filter, { projection: { 'items.item_id': 1 } })
        .sort({ date: -1 })
        .limit(maxSales)
        .toArray();

      const popularity = new Map();
      const pairs = new Map();

      for (const sale of rows) {
        /* Deduplicated per sale: two portions of the same dish on one bill is
           one sale that wanted it, and counting quantity would let a single
           table of twelve decide what the whole menu recommends. */
        const ids = [
          ...new Set((sale.items || []).map((line) => String(line.item_id || '')).filter(Boolean)),
        ];

        for (const id of ids) {
          popularity.set(id, (popularity.get(id) || 0) + 1);
        }

        /* Co-occurrence, both directions, counted once per pair per sale. A
           bill of twenty lines would be 190 pairs, which is where a big
           catering order distorts everything, so wide bills are skipped. */
        if (ids.length < 2 || ids.length > 12) continue;

        for (let i = 0; i < ids.length; i += 1) {
          for (let j = i + 1; j < ids.length; j += 1) {
            for (const [a, b] of [
              [ids[i], ids[j]],
              [ids[j], ids[i]],
            ]) {
              if (!pairs.has(a)) pairs.set(a, new Map());
              const withA = pairs.get(a);
              withA.set(b, (withA.get(b) || 0) + 1);
            }
          }
        }
      }

      /* Top three neighbours per dish. Three is what fits under a dish on a
         phone without the suggestion becoming the page. */
      const related = new Map();
      for (const [id, counts] of pairs) {
        related.set(
          id,
          [...counts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([otherId, count]) => ({ id: otherId, count }))
        );
      }

      return { popularity, related };
    } catch (error) {
      /* A menu that cannot read its own sales still has to serve the menu.
         No badges and no suggestions is a complete answer. */
      console.warn('[menu] could not read sales signals:', error.message);
      return empty;
    }
  }

  async publicMenu(params = {}) {
    const storeId = params.storeId;
    try {
      const branchCollection = await this.getCollection('branches');
      const branchDoc = await branchCollection.findOne({
        'online_ordering.store_id': storeId,
      });

      if (!branchDoc) {
        return { status: false, message: 'No shop found at this address', data: null };
      }

      const config = onlineOrdering.storefront(branchDoc);
      const collection = await this.getCollection(this.collectionName);

      const match = {
        $and: this._customerMenuFilter(branchDoc, salesChannels.CHANNEL.ONLINE),
      };

      const rows = await collection
        .find(match, {
          projection: {
            _id: 1,
            name: 1,
            default_language: 1,
            translations: 1,
            description: 1,
            image: 1,
            parcel_charge: 1,
            selling_price: 1,
            discount_amount: 1,
            discount_percentage: 1,
            category_id: 1,
            category_name: 1,
            sort_order: 1,
            diet: 1,
            /* What the shop said goes with this dish; the ordering pages
               offer it alongside a placed order. */
            goes_with: 1,
            icon: 1,
            multi_image: 1,
            isAvailable: 1,
            ecommerce: 1,
            daypart_ids: 1,
            prep_minutes: 1,
            /* What is on the plate and what is in it. The health badges are
               NOT read - they are derived from these below, so a dish can
               never carry a claim its own nutrition contradicts. */
            spice_choice: 1,
            nutrition: 1,
            nutrition_source: 1,
            food_tags: 1,
            menu_marks: 1,
          },
        })
        .sort({ sort_order: 1, name: 1 })
        .toArray();

      /*
       * Which serving periods are running right now.
       *
       * Computed once for the whole menu rather than per dish, and in the
       * BRANCH's timezone, because "is it lunchtime" is a question about where
       * the kitchen is, not about where the customer is holding their phone.
       */
      const dayparts = await this.shopDayparts();

      /*
       * Which prices this reader sees.
       *
       * A menu printed for a hotel room has to show the price that room will
       * actually be charged. Showing the house price and adding the markup at
       * checkout is how a customer finds out about it at the worst possible
       * moment - and a guest who feels overcharged complains to the hotel,
       * which is the relationship this whole feature exists to protect.
       */
      const servicePoint = partnerVenues.resolveServicePoint(
        { table: params.table, venue: params.venue, unit: params.unit },
        await this.shopVenues()
      );
      if (params.venue && !servicePoint.venue)
        throw new Error(
          'Venue pricing is unavailable. Refresh the menu or contact the restaurant.'
        );

      /* What sells and what sells beside it, from the last month of this
         branch's own sales. A new shop gets empty maps and simply shows no
         badges and no suggestions. */
      const signals = await this.salesSignals({ branchId: branchDoc._id });
      /* What each dish costs, so a learned suggestion never costs more than
         the dish it is offered under. See pairingsFor. */
      const priceOf = this.priceLookup(rows);

      const localNow = moment().tz(onlineOrdering.normalizeTimeZone(branchDoc.time_zone));
      const nowDay = localNow.day();
      const nowMinutes = localNow.hours() * 60 + localNow.minutes();

      /* Grouped here rather than on the page: the page should render what it
         is given, and the grouping is the same work whoever does it. */
      const byCategory = new Map();
      for (const row of rows) {
        const key = String(row.category_id || 'uncategorised');
        if (!byCategory.has(key)) {
          byCategory.set(key, {
            id: key,
            name: row.category_name || '',
            items: [],
          });
        }
        /*
         * A dish outside its serving period is SHOWN, and told on.
         *
         * Hiding it makes a restaurant look like it does not serve breakfast
         * at all. Someone reading the menu at four in the afternoon wants to
         * know that breakfast exists and runs seven to eleven, which is a
         * reason to come back rather than a dead end.
         */
        const timing = onlineOrdering.itemAvailability(row, dayparts, nowDay, nowMinutes);

        byCategory.get(key).items.push({
          id: String(row._id),
          name: row.name || '',
          ...itemText.catalog(row),
          description: row.description || '',
          image: row.image || '',
          /*
           * Every photo of this dish, cover first and no duplicate of it.
           *
           * Shops already upload several - the item form has taken a set for
           * years - and the menu showed exactly one, so the rest existed and
           * were never seen by a customer. The card still shows the cover
           * alone: a gallery belongs where somebody has stopped to look, not
           * in a list being scanned.
           */
          photos: onlineOrdering.photoList(row),
          ...pricingAuthority.menuQuote(row, branchDoc, servicePoint.venue),
          diet: String(row.diet || ''),
          /*
           * A picture for a dish nobody photographed.
           *
           * Resolved HERE rather than on the page, so the menu, the captain
           * app, the kiosk and a QR code all draw the same thing for the same
           * dish, and an old build that never heard of this gets it anyway.
           * Empty when there is a photograph, because drawing both is clutter,
           * and empty when the name suggests nothing - which is an honest
           * answer, not a gap.
           */
          icon: dishIcons.iconFor(row),
          /*
           * Shown on the menu but not orderable right now: it is not its time
           * of day. The page says so, with the periods it IS served in.
           *
           * `isAvailable` used to be read here too, and it is not what its
           * name says. It was the legacy per-item "show on kiosk" tick, written
           * as Boolean(ecommerce) on every save - so every dish saved through
           * the item form without that box ticked carried isAvailable: false,
           * and a real shop's whole menu came out greyed "Not available
           * today". Which channel sells a dish is the per-channel exception
           * list now (see _customerMenuFilter); whether it is on right now is
           * the serving period.
           */
          available: timing.available,
          /* The periods this dish belongs to, so the page can say "Breakfast
             only" rather than leaving a greyed-out dish unexplained. */
          served_in: timing.periods,
          /* Roughly how long the kitchen needs. Zero means the shop has not
             said, and the page shows nothing rather than guessing. */
          prep_minutes: Number(row.prep_minutes) || 0,
          /* How many of the last month's bills carried this. The page sorts
             on it and badges the top few; zero is "we do not know yet", never
             "nobody wants it". */
          ordered_count: signals.popularity.get(String(row._id)) || 0,
          /* The dishes most often on the same bill, best first. Ids only -
             the page already holds every dish and looking them up there beats
             sending three copies of each name down a phone connection. */
          goes_with: this.pairingsFor(row, signals.related.get(String(row._id)), priceOf),
          /*
           * What is on the plate, what is in it, how the shop bills it, and
           * what may honestly be said about it.
           *
           * `claims` is computed here from `nutrition` and never read from
           * the document, because it is never stored: the owner asked that a
           * badge appear "only when the recipe/nutrition actually supports
           * the claim", and the only way to guarantee that is to have no
           * other way for one to exist. A dish with nothing entered gets an
           * empty list, not a page of unearned badges.
           */
          ...dishFacts.factsFor(row),
          /* Internal, stripped before the page sees it: only the category
             ranking above needs it. */
          _sort: Number(row.sort_order) || 0,
        });
      }

      /*
       * The order the sections appear in.
       *
       * This came out ALPHABETICAL at first, which put Breads before Starters:
       * stable, and wrong in a way any restaurant would notice immediately.
       * Categories carry no sort field of their own in this schema, so the
       * order has to come from somewhere real rather than from the order Mongo
       * happened to return the first item of each.
       *
       * The categories collection answers it. A shop creates Starters, then
       * Mains, then Breads, then Desserts - it builds its menu in the order it
       * thinks about the menu - and an ObjectId sorts by creation time, so
       * creation order IS the shop's own order. A `sort_order` on the category
       * wins where one exists, for a shop that has arranged them deliberately.
       *
       * A category that no longer exists sorts last rather than vanishing: a
       * heading with dishes under it belongs on the menu whatever the
       * categories collection thinks.
       */
      const categoryRank = new Map();
      try {
        const categoryCollection = await this.getCollection('categories');
        const known = await categoryCollection
          .find({}, { projection: { _id: 1, sort_order: 1 } })
          .sort({ sort_order: 1, _id: 1 })
          .toArray();
        known.forEach((c, i) => categoryRank.set(String(c._id), i));
      } catch (e) {
        /* No categories collection is not an error - the fallback below is
           still deterministic. */
        console.warn('[menu] could not read category order:', e.message);
      }

      const categories = [...byCategory.values()]
        .filter((c) => c.items.length)
        .map((c) => ({
          ...c,
          _rank: categoryRank.has(c.id) ? categoryRank.get(c.id) : Number.MAX_SAFE_INTEGER,
        }))
        .sort((a, b) => a._rank - b._rank || String(a.name).localeCompare(String(b.name)))
        .map(({ _rank, ...c }) => ({
          ...c,
          items: c.items.map(({ _sort, ...item }) => item),
        }));

      return {
        status: true,
        message: 'OK',
        data: {
          store: {
            store_id: config?.store_id || '',
            name: branchDoc.branch_name || branchDoc.name || '',
            logo: config?.logo || '',
            banner: config?.banner || '',
            /*
             * The shop's own currency, as a SYMBOL. Hardcoding a rupee sign
             * is how a menu in Nairobi prices its food in the wrong money;
             * handing the page the stored label is how the menu came to read
             * "India Rupee / INR or ₹ 80" beside every dish. The ISO code
             * rides beside it for anything that must be unambiguous.
             */
            currency: currencyLabel.currencySymbol(branchDoc.currency_text || branchDoc.currency),
            currency_code: currencyLabel.currencyCode(
              branchDoc.currency_text || branchDoc.currency
            ),
            /* "31 dishes" for a kitchen, "31 items" for a shop. */
            ...this._publicContact(branchDoc),
            kind: await this.shopKind(branchDoc),
          },
          /* The channel state travels with the menu so the page can say "opens
             at 6" without a second request, and so a shop that also takes
             orders can offer that link from here. */
          channel: onlineOrdering.channelState(config, {
            timeZone: branchDoc.time_zone,
            /* So a shop with no tables is never described as offering one. */
            kind: branchDoc.table_options === true ? 'restaurant' : 'retail',
          }),
          /* Who is reading, where they are sitting, and whether these prices
             are the house's. Null venue means the shop's own floor. */
          service_point: {
            label: servicePoint.label || '',
            venue: servicePoint.venue
              ? {
                  code: servicePoint.venue.code,
                  name: servicePoint.venue.name,
                  unit_label: servicePoint.venue.unit_label,
                  unit: servicePoint.unit || '',
                }
              : null,
          },
          categories,
          item_count: rows.length,
        },
      };
    } catch (error) {
      console.error('Error in ItemRepository.publicMenu:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /**
   * Which branch a storefront request means.
   *
   * THE STORE ADDRESS IS THE ONLY WAY IN FROM OUTSIDE, and that is the point.
   * A branch's raw database id appears in every authenticated response and is
   * no secret, so accepting one from an anonymous caller would let anybody who
   * had ever seen an id read a shop that deliberately never opened a channel.
   *
   * `branchId` is the staff door beside it. A route may pass it only after it
   * has established that the caller works for this shop - a signed-in user, or
   * the installation's own kiosk key. Such a caller is already entitled to
   * this branch's catalogue; they can read it off the till. Making their shop
   * publish a PUBLIC store address before the captain app could list a menu
   * would be a rule protecting nobody from anybody.
   *
   * The two are separate parameters rather than one that accepts either,
   * because then the guard is a property of the CALLER and cannot be lost by a
   * value turning out to look like the other kind.
   */
  /**
   * Every item a customer may see on a channel.
   *
   * THE ONE RULE behind the public menu and the ordering page, so the two can
   * never disagree about what the shop sells. Everything on the menu, less
   * what the shop has taken off THIS channel by hand.
   *
   * Absent means shown, twice over: a shop that has never opened the menu
   * screen still gets a complete menu, and one that has never touched the
   * channel screen has every item on every channel. Exceptions are stored,
   * not permissions, so nothing needs a migration to appear.
   *
   * @param {object} branchDoc
   * @param {string} channel  a CHANNEL value; the customer-facing ones
   * @returns {Array} clauses for a `$and`
   */
  _customerMenuFilter(branchDoc, channel) {
    return [
      { 'branch_access.branch_id': branchDoc._id },
      { item_status: { $ne: ITEM_STATUS.INSTANT } },
      { license: branchDoc.license },
      { del_status: { $nin: [1, '1', true] } },
      { is_deleted: { $ne: true } },
      { show_on_menu: { $ne: false } },
      itemChannels.channelFilter(channel),
    ];
  }

  /**
   * What a shop prints on its door and its receipts: where it is, how to
   * ring it, its website. Public by nature, and what the assistant answers
   * "where are you" from. Never the email, which is the owner's login on
   * many shops, and never anything from the credentials.
   */
  _publicContact(branchDoc) {
    const line = (value) =>
      String(value || '')
        .replace(/\s+/g, ' ')
        .trim();
    const address = [
      line(branchDoc.store_address || branchDoc.address || branchDoc.printing_address),
      line(branchDoc.city),
      line(branchDoc.pincode),
    ]
      .filter(Boolean)
      .filter((part, i, all) => all.indexOf(part) === i)
      .join(', ');
    const phone = [line(branchDoc.store_telephone), line(branchDoc.store_alternativephone)]
      .filter(Boolean)
      .filter((part, i, all) => all.indexOf(part) === i)
      .join(' / ');
    return { address, phone, website: line(branchDoc.website) };
  }

  async _storefrontBranch({ storeId, branchId }) {
    const branches = await this.getCollection('branches');
    if (branchId) {
      const selector = ObjectId.isValid(String(branchId))
        ? { _id: new ObjectId(String(branchId)) }
        : { 'online_ordering.store_id': String(branchId) };
      return branches.findOne(selector);
    }
    return branches.findOne({ 'online_ordering.store_id': storeId });
  }

  /**
   * The voice settings a handset is allowed to see.
   *
   * Read through the settings repository so branch overrides and account-level
   * inheritance work the way they do everywhere else - a chain that sets this
   * once for every shop should not have to be set again per branch.
   *
   * A read that fails answers with the default rather than throwing. A menu
   * that will not load because a settings lookup failed is a far worse outcome
   * than a handset that falls back to its own recogniser.
   */
  async voiceForHandset(branchDoc) {
    try {
      const SettingsRepository = require('./settings.repository');
      const settings = new SettingsRepository();
      const read = await settings.resolveGroup('preferences', {
        branchId: branchDoc._id,
        licenseId: branchDoc.license,
      });
      return voiceSettings.forHandset((read && read.status && read.data.values) || {});
    } catch (e) {
      console.warn('[storefront] could not read the voice settings:', e.message);
      return voiceSettings.forHandset({});
    }
  }

  /**
   * Does this shop want customers told when its kitchen is busy?
   *
   * Owner: "have configuraiton option."
   *
   * ABSENT IS YES, and the default is the point. The notice already shows on
   * every restaurant that runs table service, so a key that defaulted off
   * would switch a shipped behaviour off for every shop the day it merged.
   * Only an explicit false hides it, and the STRING 'false' counts too: a
   * reader doing `if (value)` treats stored 'false' as on, which is the oldest
   * settings bug in this product.
   *
   * Read through the settings repository like the voice settings and the shop
   * kind above, so a chain that sets it once does not have to set it per
   * branch. A read that fails answers YES rather than throwing: a menu that
   * will not load because a settings lookup failed is far worse than a
   * customer seeing a warning the shop meant to hide.
   *
   * @returns {Promise<boolean>}
   */
  async wantsKitchenNotice(branchDoc) {
    try {
      const SettingsRepository = require('./settings.repository');
      const settings = new SettingsRepository();
      const read = await settings.resolveGroup('channels', {
        branchId: branchDoc._id,
        licenseId: branchDoc.license,
      });
      const values = (read && read.status && read.data.values) || {};
      const said = values.online_kitchen_notice;
      return said !== false && said !== 'false';
    } catch (e) {
      console.warn('[storefront] could not read the kitchen notice setting:', e.message);
      return true;
    }
  }

  /**
   * A restaurant, or a shop.
   *
   * The Restaurant module on the Features page - stored as
   * `table_options: 'enable'` - is the one switch that says food is cooked
   * here and carried to a table. The customer pages change shape on it: a
   * restaurant orders DISHES to a TABLE and takes a note for the kitchen; a
   * shop sells ITEMS to be collected or delivered. Read through the settings
   * repository, like the handset's voice settings, so a chain that set it
   * once does not have to set it per branch. Absent reads as a shop, which
   * is what the console does with the same key.
   *
   * @returns {Promise<'restaurant'|'retail'>}
   */
  async shopKind(branchDoc) {
    try {
      const SettingsRepository = require('./settings.repository');
      const settings = new SettingsRepository();
      const read = await settings.resolveGroup('features', {
        branchId: branchDoc._id,
        licenseId: branchDoc.license,
      });
      const values = (read && read.status && read.data && read.data.values) || {};
      /*
       * Stored as the STRING 'true' by the Features page, as a boolean by
       * older saves, and as 'enable' only in the console's own cache. The
       * first cut of this read 'enable' and made every shop a shop.
       */
      const raw = values.table_options;
      const on =
        raw === true ||
        raw === 1 ||
        ['true', 'enable', 'enabled', '1', 'on', 'yes'].includes(
          String(raw == null ? '' : raw)
            .trim()
            .toLowerCase()
        );
      return on ? 'restaurant' : 'retail';
    } catch (e) {
      console.warn('[storefront] could not read the shop kind:', e.message);
      return 'retail';
    }
  }

  /**
   * The settings context behind a public store address.
   *
   * For the one storefront endpoint that spends the shop's own money (the
   * ordering assistant), which has to read the shop's AI settings and
   * charge its budget: the address names a branch, and the branch names
   * the context every other feature uses. Null for an address nobody owns.
   */
  /*
   * A WAITER SAYS IT HAS RUN OUT.
   *
   * The kitchen tells the floor before it tells anybody with a keyboard. Until
   * now a waiter who heard "no more fish" had to find whoever runs the till,
   * and in the minutes that took, three more tables ordered it, three more
   * tickets printed, and three tables were told no after they had chosen.
   *
   * NOT BY TOUCHING STOCK. "Sold out" on the menu has always meant
   * available_quantity <= 0, which is counted inventory the shop buys against.
   * A waiter zeroing that to warn the floor would be writing a lie into the
   * purchasing figures to fix a problem that lasts one evening.
   *
   * So this is its own flag with its own lifetime: set during service, gone by
   * the next trading day, which starts at seven in the morning like everything
   * else here. A kitchen that finds another crate can put it straight back,
   * because the dish being off is a fact about tonight and somebody on the
   * floor is the one who knows when it stops being true.
   */
  async markSoldOut({ itemId, off, branchId } = {}) {
    if (!ObjectId.isValid(String(itemId))) {
      return { status: false, message: 'Enter must correct item id', data: null };
    }

    const collection = await this.getCollection(this.collectionName);
    const selector = { _id: new ObjectId(String(itemId)) };
    if (BaseModel.license) selector.license = BaseModel.license;

    /*
     * Only a dish this branch actually sells. A handset holds one shop's menu
     * and has no business marking another shop's fish off, even by accident.
     */
    if (branchId && ObjectId.isValid(String(branchId))) {
      const branchObjectId = new ObjectId(String(branchId));
      selector.$or = [{ branch_id: branchObjectId }, { 'branch_access.branch_id': branchObjectId }];
    }

    const item = await collection.findOne(selector);
    if (!item) {
      return { status: false, message: 'That dish is not on this shop menu', data: null };
    }

    const update =
      off === false ? { $unset: { sold_out_on: '' } } : { $set: { sold_out_on: new Date() } };

    await collection.updateOne({ _id: item._id }, update);

    return {
      status: true,
      message: off === false ? 'Back on the menu' : 'Marked as run out for today',
      data: {
        id: String(item._id),
        name: item.name || '',
        ...itemText.snapshot(item),
        sold_out_today: off !== false,
      },
    };
  }

  async storefrontContext(params = {}) {
    const branchDoc = await this._storefrontBranch(params);
    if (!branchDoc) return null;
    /*
     * The kind travels with the context because what a customer may do to an
     * order they have already placed depends on it: a restaurant has a minute
     * before the kitchen starts, a retail counter that has picked and packed
     * does not. See services/customer-order.service.js.
     */
    return {
      branchId: branchDoc._id,
      licenseId: branchDoc.license,
      kind: await this.shopKind(branchDoc),
    };
  }

  async storefront(params = {}) {
    try {
      const branchDoc = await this._storefrontBranch(params);

      if (!branchDoc) {
        return { status: false, message: 'No shop found at this address', data: null };
      }

      const config = onlineOrdering.storefront(branchDoc);
      const kind = await this.shopKind(branchDoc);

      /*
       * The menu is the items the shop ticked for the online channel, and
       * nothing else.
       *
       * This narrowing used to apply only when the caller named the STORE
       * ADDRESS: the same branch reached by its database id answered with the
       * whole catalogue instead, back-of-house lines included. One public
       * endpoint must not hold two ideas of what is public, and there is only
       * one way in now anyway.
       */
      const collection = await this.getCollection(this.collectionName);
      const channel = params.channel || salesChannels.CHANNEL.ONLINE;

      /*
       * WHAT A CUSTOMER IS SHOWN, AND WHAT A WAITER IS SHOWN.
       *
       * A customer - on their phone, or at the shop's own machine - sees the
       * list the public menu shows: everything on the menu that this channel
       * has not been told to leave out. One rule for both reads, from one
       * place, so /menu and /order cannot disagree about what the shop sells.
       * They did: the menu listed the whole catalogue while the ordering page
       * beside it was empty, because this read also demanded the legacy
       * per-item "show on kiosk" tick (`ecommerce`, mirrored as
       * `isAvailable`) - which nothing on the channel screens sets, and which
       * a shop that has just been given its store address has never seen.
       *
       * A waiter is staff standing in the shop, selling the shop's own
       * catalogue - the same list as the till - narrowed only by what the shop
       * took off the tableside channel by hand. Applying the customer rule to
       * a handset once emptied every captain app in the building.
       */
      const staffChannel = channel === salesChannels.CHANNEL.TABLESIDE;
      const baseFilter = staffChannel
        ? [
            { 'branch_access.branch_id': branchDoc._id },
            { item_status: { $ne: ITEM_STATUS.INSTANT } },
            { license: branchDoc.license },
            itemChannels.channelFilter(channel),
          ]
        : this._customerMenuFilter(branchDoc, channel);

      const pipeline = [
        { $match: { $and: baseFilter } },
        {
          $group: {
            _id: { category_id: '$category_id', category_name: '$category_name' },
            items: {
              $push: {
                id: '$_id',
                name: '$name',
                default_language: '$default_language',
                translations: '$translations',
                img: '$image',
                icon: '$icon',
                available_quantity: '$available_quantity',
                ...(staffChannel ? { track_inventory: '$track_inventory' } : {}),
                negative_stock: '$negative_stock',
                description: '$description',
                /* The veg mark, and what the kitchen needs. The ordering page
                   could not filter by diet or show a preparation time because
                   neither ever reached it - the menu had them and the page
                   people actually order from did not. */
                diet: '$diet',
                parcel_charge: '$parcel_charge',
                prep_minutes: '$prep_minutes',
                /* What is on the plate and what is in it. Folded into
                   facts and CLAIMS below and do not travel raw. */
                spice_choice: '$spice_choice',
                nutrition: '$nutrition',
                nutrition_source: '$nutrition_source',
                food_tags: '$food_tags',
                menu_marks: '$menu_marks',
                /* Every photo, and the serving periods, so the ordering page
                   can show the gallery and grey a dish outside its hours the
                   way the menu does. Both are folded into `photos`,
                   `available` and `served_in` below and do not travel raw. */
                multi_image: '$multi_image',
                daypart_ids: '$daypart_ids',
                price: '$selling_price',
                /*
                 * Priced on the day - whole fish, crab, lobster.
                 *
                 * Sent so a handset can ASK rather than showing 0.00 and
                 * sending an order worth nothing, which is what happened on a
                 * live table. A shop that has not set the flag still works:
                 * the app treats a price of zero as the same question.
                 */
                open_price: '$open_price',
                /*
                 * THE FLAG CONTRACT: daily_price + price_set_on.
                 *
                 * `daily_price` says this dish is priced from the morning's
                 * market. `price_set_on` says when somebody last did it. A
                 * dish that is daily and was priced TODAY is an ordinary dish
                 * with an ordinary price; one priced yesterday is not, because
                 * yesterday's rate for a pomfret is not today's.
                 *
                 * Both sent to the screens rather than a computed answer, so
                 * the contract stays one thing and each surface can say what
                 * it needs to say about it.
                 */
                daily_price: '$daily_price',
                price_set_on: '$price_set_on',
                /* Which option sets this dish has. Resolved into whole groups
                   below; the ids themselves never reach a client. */
                modifier_group_ids: '$modifier_group_ids',
                /* When somebody last said this had run out. Turned into a
                   yes-or-no for today below, in the shop's own timezone. */
                sold_out_on: '$sold_out_on',
                discount_percentage: '$discount_percentage',
                discount_amount: '$discount_amount',
                tax: '$tax',
                tax_type: '$tax_type',
                discount_price: {
                  $round: [
                    {
                      $cond: {
                        if: { $gt: ['$discount_amount', 0] },
                        then: '$discount_amount',
                        else: {
                          $multiply: [
                            '$selling_price',
                            { $divide: [{ $ifNull: ['$discount_percentage', 0] }, 100] },
                          ],
                        },
                      },
                    },
                    2,
                  ],
                },
                tax_price: {
                  $round: [
                    {
                      $cond: {
                        if: { $eq: ['$tax_type', 'inclusive'] },
                        then: 0,
                        else: {
                          $multiply: [
                            {
                              $subtract: [
                                '$selling_price',
                                {
                                  $cond: {
                                    if: { $gt: ['$discount_amount', 0] },
                                    then: '$discount_amount',
                                    else: {
                                      $multiply: [
                                        '$selling_price',
                                        {
                                          $divide: [{ $ifNull: ['$discount_percentage', 0] }, 100],
                                        },
                                      ],
                                    },
                                  },
                                },
                              ],
                            },
                            { $divide: [{ $ifNull: ['$tax', 0] }, 100] },
                          ],
                        },
                      },
                    },
                    2,
                  ],
                },
                final_price: {
                  $round: [
                    {
                      $let: {
                        vars: {
                          base: {
                            $cond: {
                              if: { $gt: ['$discount_amount', 0] },
                              then: { $subtract: ['$selling_price', '$discount_amount'] },
                              else: {
                                $cond: {
                                  if: { $gt: [{ $ifNull: ['$discount_percentage', 0] }, 0] },
                                  then: {
                                    $subtract: [
                                      '$selling_price',
                                      {
                                        $multiply: [
                                          '$selling_price',
                                          { $divide: ['$discount_percentage', 100] },
                                        ],
                                      },
                                    ],
                                  },
                                  else: '$selling_price',
                                },
                              },
                            },
                          },
                        },
                        in: {
                          $cond: {
                            if: { $eq: ['$tax_type', 'exclusive'] },
                            then: {
                              $add: [
                                '$$base',
                                {
                                  $multiply: [
                                    '$$base',
                                    { $divide: [{ $ifNull: ['$tax', 0] }, 100] },
                                  ],
                                },
                              ],
                            },
                            else: '$$base',
                          },
                        },
                      },
                    },
                    2,
                  ],
                },
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            category_id: '$_id.category_id',
            category_name: '$_id.category_name',
            items: 1,
          },
        },
      ];

      const results = await collection.aggregate(pipeline).toArray();

      /*
       * A picture for a dish nobody photographed.
       *
       * Resolved here rather than in the pipeline: it reads the NAME when the
       * shop has chosen nothing, and a keyword table is not a thing to write
       * in aggregation syntax. Done for every caller of the storefront - the
       * ordering page, the shop's own terminal and the captain app - so all of
       * them draw the same picture for the same dish.
       */
      for (const group of results) {
        for (const item of group.items || []) {
          item.icon = dishIcons.iconFor({ image: item.img, icon: item.icon, name: item.name });
        }
      }

      /*
       * OFF FOR TONIGHT, NOT OUT OF STOCK.
       *
       * "Sold out" on a handset has always meant available_quantity <= 0 -
       * real inventory, counted. But a kitchen that has run out of fish at
       * eight o'clock has not changed its stock figures, and a waiter who
       * zeroed them to warn the floor would be corrupting what the shop buys
       * against. So this is its own flag, and it expires by itself.
       *
       * Answered here rather than sent raw, because the shop's day is the
       * shop's to decide: the server knows the branch timezone and a handset
       * knows only the clock in somebody's pocket. Same trading day as the
       * fish prices - seven in the morning, not midnight - so a dish taken off
       * during Friday service comes back on Saturday morning rather than at
       * one a.m. in the middle of the last push.
       */
      for (const group of results) {
        for (const item of group.items || []) {
          if (tradingDay.isToday(item.sold_out_on, branchDoc)) item.sold_out_today = true;
          // Captain clients use negative_stock as their quantity bypass. An
          // untracked dish has no stock limit, but a kitchen hold still wins.
          if (staffChannel) {
            if (item.sold_out_today) {
              item.available_quantity = 0;
              item.negative_stock = false;
            } else if (item.track_inventory === false || item.track_inventory === 'false') {
              item.negative_stock = true;
            }
          }
          delete item.sold_out_on;
        }
      }

      /*
       * THE OPTION SETS, WHOLE, NOT AS IDS.
       *
       * Extra cheese, half plate, medium spicy: the shop defines them once in
       * settings and ticks which dishes carry them. The sale model has taken
       * the answers since V2, with "the price delta already inside the line
       * price the client sent" - so a client that cannot SEE the options
       * cannot charge for them, and the handset could not see them at all. A
       * waiter typed "extra cheese" as a note, the kitchen made it, and the
       * bill said nothing.
       *
       * Sent whole rather than as ids on purpose. A handset keeps its menu and
       * sells from it on a dead network; ids would mean a second request to a
       * settings endpoint, and the one time it matters is the time that
       * request cannot be made.
       */
      try {
        const wanted = new Set();
        for (const group of results) {
          for (const item of group.items || []) {
            for (const id of item.modifier_group_ids || []) wanted.add(String(id));
          }
        }

        let byId = new Map();
        if (wanted.size) {
          const sets = await this.getCollection('modifier_groups');
          const docs = await sets.find({ license: branchDoc.license }).toArray();
          byId = new Map(
            docs.map((doc) => [
              String(doc._id),
              {
                name: String(doc.name || ''),
                min: Number(doc.min) || 0,
                max: Number(doc.max) || 0,
                options: (doc.options || []).map((option) => ({
                  name: String(option.name || ''),
                  price_delta: Number(option.price_delta) || 0,
                })),
              },
            ])
          );
        }

        for (const group of results) {
          for (const item of group.items || []) {
            const sets = (item.modifier_group_ids || [])
              .map((id) => byId.get(String(id)))
              /* A group the shop deleted is gone, not an empty box on a
                 screen a waiter has to tap past. */
              .filter((set) => set && set.options.length);

            if (sets.length) item.modifier_groups = sets;
            delete item.modifier_group_ids;
          }
        }
      } catch (e) {
        /*
         * A shop with no option sets, or a read that failed, still sells
         * food. Losing the extras is a smaller harm than losing the menu.
         */
        console.warn('[storefront] could not read option sets:', e.message);
        for (const group of results) {
          for (const item of group.items || []) delete item.modifier_group_ids;
        }
      }

      /*
       * The photos, and whether the dish is on RIGHT NOW.
       *
       * Both computed exactly as the public menu computes them, so a customer
       * who read the menu and then opened the ordering page is told the same
       * thing twice rather than two different things. A dish outside its
       * serving period stays on the list and says so; the order endpoint
       * refuses it by name if it is posted anyway.
       */
      let dayparts = [];
      try {
        dayparts = await this.shopDayparts();
      } catch (e) {
        console.warn('[storefront] could not read serving periods:', e.message);
      }
      const localNow = moment().tz(onlineOrdering.normalizeTimeZone(branchDoc.time_zone));
      const nowDay = localNow.day();
      const nowMinutes = localNow.hours() * 60 + localNow.minutes();
      for (const group of results) {
        group.items = (group.items || []).map((item) => {
          const timing = onlineOrdering.itemAvailability(item, dayparts, nowDay, nowMinutes);
          const {
            multi_image,
            daypart_ids,
            nutrition,
            nutrition_source,
            food_tags,
            menu_marks,
            ...rest
          } = item;
          return {
            ...rest,
            photos: onlineOrdering.photoList({ image: item.img, multi_image }),
            available: timing.available,
            served_in: timing.periods,
            // Captain uses these facts for offline meal suggestions, never order authorization.
            serving_periods: dayparts.filter((period) =>
              (Array.isArray(daypart_ids) ? daypart_ids : []).map(String).includes(period.id)
            ),
            serving_time_zone: onlineOrdering.normalizeTimeZone(branchDoc.time_zone),
            /*
             * Cleaned facts, and the health claims DERIVED from them. The
             * three raw fields above are destructured away deliberately so
             * the only badges that can reach a customer are ones the numbers
             * earned - there is no second path where a stored claim could
             * slip out beside them.
             */
            ...dishFacts.factsFor({ nutrition, nutrition_source, food_tags, menu_marks }),
          };
        });
      }

      /*
       * The prices THIS service point pays.
       *
       * Done in JavaScript after the aggregation rather than inside it. The
       * pipeline derives four numbers from the selling price - the price, the
       * discount, the tax and the final - and threading a markup through all
       * four in aggregation syntax would be four chances to get it subtly
       * wrong, in a language nobody can step through.
       *
       * Only the SELLING PRICE is marked up. A fixed discount of 20 stays 20,
       * exactly as the order endpoint treats it, because the two must agree to
       * the paisa: a page that quotes one total and a server that charges
       * another is the single worst bug this feature can have.
       */
      const servicePoint = partnerVenues.resolveServicePoint(
        { table: params.table, venue: params.venue, unit: params.unit },
        await this.shopVenues()
      );
      if (params.venue && !servicePoint.venue)
        throw new Error(
          'Venue pricing is unavailable. Refresh the menu or contact the restaurant.'
        );

      for (const group of results) {
        group.items = (group.items || []).map((item) => ({
          ...item,
          ...pricingAuthority.menuQuote(
            { ...item, _id: item.id, selling_price: item.price },
            branchDoc,
            servicePoint.venue
          ),
        }));
      }

      /*
       * How often each line sold, so the page can offer "most ordered".
       *
       * Same one-pass read the menu uses. A shop with no history gets zeros
       * and the sort simply keeps the shop's own order, which is the right
       * answer rather than a degraded one.
       */
      const ordering = await this.salesSignals({ branchId: branchDoc._id });
      /* Same rule as the menu: a suggestion never costs more than what it sits
         under. Built from every dish in every group, because a pairing can
         cross a category. */
      const menuPrices = this.priceLookup(
        results.reduce((all, group) => all.concat(group.items || []), [])
      );
      for (const group of results) {
        group.items = (group.items || []).map((item) => ({
          ...item,
          ordered_count: ordering.popularity.get(String(item.id)) || 0,
          goes_with: this.pairingsFor(item, ordering.related.get(String(item.id)), menuPrices),
        }));
      }

      /* What a customer pays on top of the food, so the page can show a
         delivery fee and a free-delivery threshold before checkout rather
         than surprising somebody with it at the last step. */
      let charges = {};
      try {
        const settings = await this.getCollection('settings');
        const doc = await settings.findOne({ channel_charges: { $exists: true } });
        charges = salesChannels.normalizeCharges((doc && doc.channel_charges) || {});
      } catch (e) {
        console.warn('[storefront] could not read charges:', e.message);
        charges = salesChannels.normalizeCharges({});
      }

      // Fetch configured tables for this branch/license
      let tableorders = [];
      try {
        const tableorderCollection = await this.getCollection('tableorder');
        const tableFilter = branchDoc.license
          ? { branch_id: branchDoc._id, license: branchDoc.license }
          : { branch_id: branchDoc._id };
        const tableList = await tableorderCollection
          .find(tableFilter)
          .sort({ tableorder_value: 1 })
          .toArray();
        tableorders = tableList.map((doc) => ({
          ...require('../utils/table-details').view(doc),
          service_state: require('../services/table-cleaning').state(doc, branchDoc),
          id: doc._id.toString(),
          tableorder_value: doc.tableorder_value,
          tableorder_fields: doc.tableorder_fields || [],
        }));
      } catch (e) {
        console.warn('[storefront] Failed to fetch tableorders:', e.message);
      }

      /*
       * HOW BUSY THE KITCHEN IS, RIGHT NOW.
       *
       * Owner: "when kitchen have many order have so many order we might
       * notify online order customer deley might expecteed... shop having
       * total 10 tables. 10 order in the process. then kitchen is full."
       *
       * A customer who waits forty minutes without being told blames the
       * restaurant; one who was told chose to wait. The count is EVERY open
       * ticket, not only the online ones: a dine-in table blocks the pass
       * exactly as much as a phone does.
       *
       * The same three conditions the bill and the table screen use for
       * "still open" - a KOT, unpaid, no bill printed. Non-fatal, like the
       * table list above: a menu that cannot say how busy the kitchen is is
       * still a menu, and a customer who cannot see the warning is no worse
       * off than they were last week.
       */
      let kitchen = kitchenLoad({});
      try {
        if (
          branchDoc.table_options === true &&
          tableorders.length &&
          (await this.wantsKitchenNotice(branchDoc))
        ) {
          const salesCollection = await this.getCollection('sales');
          const openFilter = {
            sale_process: { $regex: 'KOT', $options: 'i' },
            payment_status: 'Unpaid',
            bill_printed_at: { $in: [null, undefined] },
            branch_id: branchDoc._id,
          };
          if (branchDoc.license) openFilter.license = branchDoc.license;
          const open = await salesCollection.countDocuments(openFilter);

          /* The shop's OWN typical dish, taken from the menu this call has
             already built rather than a constant invented here. A tea stall
             and a grill house get their own number. */
          const prepTimes = [];
          for (const group of results) {
            for (const item of group.items || []) prepTimes.push(item.prep_minutes);
          }

          kitchen = kitchenLoad({
            tableService: true,
            open,
            capacity: tableorders.length,
            round: typicalRound(prepTimes),
          });
        }
      } catch (e) {
        console.warn('[storefront] could not read the kitchen load:', e.message);
      }

      return {
        status: true,
        message: 'OK',
        data: {
          /* Busy or not, and by how many minutes when the shop's own prep
             times can support a figure. See utils/kitchen-load.js. */
          kitchen,
          /* Who the shop is, as the customer sees it. */
          store: {
            store_id: config?.store_id || '',
            name: branchDoc.branch_name || branchDoc.name || '',
            logo: config?.logo || '',
            banner: config?.banner || '',
            homebanner: config?.homebanner || '',
            advertisement: config?.advertisement || '',
            /* The symbol to print beside a price, and the ISO code. The
               ordering page hardcoded a rupee sign; the menu beside it read
               the shop's own. Both read the shop's own now. */
            currency: currencyLabel.currencySymbol(branchDoc.currency_text || branchDoc.currency),
            currency_code: currencyLabel.currencyCode(
              branchDoc.currency_text || branchDoc.currency
            ),
            /* A restaurant or a shop; the page's words and questions follow. */
            ...this._publicContact(branchDoc),
            kind,
          },
          /* What this kind of shop offers on top of the list: a note for the
             kitchen, on each line and on the order, where there is a
             kitchen to read it. */
          features: {
            notes: kind === 'restaurant',
            /* Whether the spark is drawn: the shop's own AI, switched on
               for the ordering page in particular. Decided here so a page
               never offers a button that would fail. */
            ...(await orderingAssistant.storefrontFeatures({
              branchId: branchDoc._id,
              licenseId: branchDoc.license,
            })),
          },
          /*
           * What the page is allowed to do, decided here rather than on the
           * phone. The customer's clock can be wrong or set deliberately, so
           * "are we open" is never computed in the browser. The page renders
           * what it is told; the order endpoint runs the same computation
           * again before it accepts anything.
           */
          channel: onlineOrdering.channelState(config, {
            timeZone: branchDoc.time_zone,
            /* So a shop with no tables is never described as offering one. */
            kind: branchDoc.table_options === true ? 'restaurant' : 'retail',
          }),
          products: results,
          tableorders,
          /*
           * WHETHER THIS SHOP RUNS TABLES AT ALL.
           *
           * An empty `tableorders` has two completely different meanings: a
           * restaurant that has not typed its tables in yet, and a shop that
           * does not do table service and never will. The handset could not
           * tell them apart, so a waiter signing in at a grocer got the same
           * blank screen as a waiter at a restaurant whose manager had not
           * finished setting up - and neither was told which.
           *
           * Sent as the branch's own switch rather than inferred from the
           * count, so the app can say the true thing: turn Restaurant on, or
           * add your tables.
           */
          table_service: branchDoc.table_options === true,
          /*
           * May a customer at a table call somebody over?
           *
           * The same switch, said again under its own name because the
           * ordering page reads FEATURES rather than reaching into the
           * handset's fields - and because a shop may one day want the two
           * separately without the page having to be changed again.
           */
          call_waiter: branchDoc.table_options === true,
          /*
           * Whether this shop's handsets may listen, and in what language.
           *
           * WHERE THE AUDIO GOES, never which vendor transcribes it and never
           * the key. A handset told the vendor is a handset that will
           * eventually be asked to hold the key for it, and telling one phone
           * tells every phone in the building. See utils/voice-settings.js.
           */
          voice: await this.voiceForHandset(branchDoc),
          /*
           * Where this customer is sitting, and whether the prices above are
           * the house's. The page shows the destination at checkout and lets
           * it be corrected - a guest can photograph the code in room 123 and
           * send it to a friend in 456, and the food should follow the guest
           * rather than the link.
           */
          service_point: {
            label: servicePoint.label || '',
            venue: servicePoint.venue
              ? {
                  code: servicePoint.venue.code,
                  name: servicePoint.venue.name,
                  unit_label: servicePoint.venue.unit_label,
                  unit: servicePoint.unit || '',
                  ask_floor: servicePoint.venue.ask_floor === true,
                  address: servicePoint.venue.address || '',
                  delivery_note: servicePoint.venue.delivery_note || '',
                }
              : null,
          },
          charges,
          /*
           * Which ways a customer may pay. Public, because the page cannot
           * draw a checkout without knowing them, and safe to be public
           * because these are on/off flags - there is no key or secret among
           * them.
           *
           * Coerced to real booleans. They have been stored as the STRINGS
           * 'true' and 'false' at different times, and the string 'false' is
           * truthy, so a page testing the raw value would offer a payment
           * method the shop had switched off.
           */
          payment: (() => {
            const cod = config?.payment_cod === true || config?.payment_cod === 'true';
            const razorpay =
              config?.payment_razorpay === true || config?.payment_razorpay === 'true';
            return {
              cod,
              razorpay,
              number: config?.payment_number === true || config?.payment_number === 'true',
              /*
               * PAYING OFFLINE FINISHES AN ORDER.
               *
               * At the counter, on delivery, when collecting: that is how
               * most of these shops take money, and the page used to refuse
               * every shop with no gateway - "has not set up a way to pay
               * online yet" - which turned the ordering page into a menu.
               * Offline is on unless the shop takes online payment AND has
               * switched the offline box off, which is the one case where
               * "prepaid only" means something.
               */
              offline: razorpay ? cod : true,
              /*
               * Where to send a UPI payment, and the name the customer's app
               * will show. Public by nature - it is the address printed on
               * the counter's own QR sticker - and the page needs both to
               * build the link that opens their app.
               *
               * Nothing here confirms a payment. The money goes to the shop's
               * account, the counter sees it, and the till marks the order
               * paid.
               */
              upi_id: String(config?.payment_upi_id || ''),
              upi_name: String(
                config?.payment_upi_name || branchDoc.branch_name || branchDoc.name || ''
              ),
            };
          })(),
          /* Device-only: which printer the shop's own terminal sends its
             ticket to. Meaningless to a customer's phone, so it leaves only
             through the door that costs this installation's kiosk key. */
          print: {
            printer_name: config?.printer_name || '',
          },
        },
      };
    } catch (error) {
      console.error('Error in ItemRepository.storefront:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  async accessMobileApp(branchId) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;

      const filter = {
        'branch_access.branch_id': branchObjectId,
        item_status: { $ne: ITEM_STATUS.INSTANT },
        available_for_sale: { $ne: false },
      };

      const items = await collection
        .find(filter)
        .sort({ sort_order: 1, name: 1 })
        .limit(100)
        .toArray();

      const list = items.map((item) => ({
        id: item._id?.toString() || '',
        name: item.name || '',
        ...itemText.snapshot(item),
        parcel_charge: Number(item.parcel_charge) || 0,
        selling_price: item.selling_price || 0,
        category_id: item.category_id?.toString() || '',
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
      }));

      return { status: true, message: 'Items retrieved', data: list };
    } catch (error) {
      console.error('Error in ItemRepository.accessMobileApp:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /*
   * Targeted money-field patch from the sale screen's "update item too"
   * choice: only the fields the cashier actually changed, nothing else on
   * the item is touched.
   */
  /*
   * Every item this branch can sell, reduced to the four fields the GST
   * readiness scan compares. Scoped by branch_access + license like the
   * paged list above (branch_id/branch_name are stale legacy fields).
   * Projected rather than fetched whole: this walks the entire catalogue.
   */
  async listForGstReadiness({ branchId, licenseId } = {}) {
    const collection = await this.getCollection(this.collectionName);
    const filter = {
      'branch_access.branch_id': this.toObjectId(branchId),
      license: this.toObjectId(licenseId),
    };
    return collection
      .find(filter, {
        projection: { item_name: 1, name: 1, tax: 1, hsncode: 1, hsndescription: 1 },
      })
      .sort({ item_name: 1 })
      .toArray();
  }

  // Only the internal reviewed price workflow supplies a revision. The marker
  // is written atomically with the price and contains no user or proposal data.
  async reviewedPriceVersion(id, context, revision, amount, writtenAt, field = 'selling_price') {
    if (
      !['company_price', 'selling_price'].includes(field) ||
      !revision ||
      !(writtenAt instanceof Date)
    )
      return null;
    const collection = await this.getCollection(this.collectionName);
    return collection.findOne(
      {
        _id: id,
        ...require('../utils/record-scope').scope(context),
        [field + '_revision']: revision,
        [field]: amount,
        updated_date: writtenAt,
      },
      { projection: { updated_date: 1 }, maxTimeMS: 3000 }
    );
  }

  async quickPatch(id, fields, context, conditions, session, revision, writtenAt) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const objectId = ObjectId.isValid(id) ? new ObjectId(id) : id;
      const set = {};
      // Only internal, conditional reviews can patch cost. Public quick edits cannot supply conditions.
      if (
        conditions &&
        Object.hasOwn(conditions, 'company_price') &&
        fields.company_price !== undefined
      ) {
        const cost = fields.company_price;
        if (
          !Number.isFinite(cost) ||
          cost < 0 ||
          this._priceRuleViolation(conditions, 'company_price', cost)
        )
          return { status: false, message: 'Invalid purchase cost.' };
        set.company_price = cost;
      }
      if (fields.selling_price !== undefined) {
        const v = parseFloat(fields.selling_price);
        if (Number.isFinite(v) && v >= 0) set.selling_price = Math.round(v * 100) / 100;
      }
      // Keep the configured rate and its breakdown together on a reviewed item edit.
      if (revision instanceof ObjectId && conditions?.tax_method === 'default') {
        if (!(
          fields.tax_id instanceof ObjectId &&
          Number.isFinite(fields.tax) &&
          fields.tax >= 0 &&
          fields.tax <= 100 &&
          typeof fields.tax_name === 'string' &&
          Array.isArray(fields.tax_fields)
        ))
          return { status: false, message: 'Check the configured tax before saving.' };
        set.tax_id = fields.tax_id;
        set.tax_name = fields.tax_name;
        set.tax_fields = fields.tax_fields;
        if (fields.tax_type !== undefined) {
          if (
            !['inclusive', 'exclusive'].includes(fields.tax_type) ||
            !['inclusive', 'exclusive'].includes(conditions.tax_type) ||
            conditions.tax !== fields.tax ||
            String(conditions.tax_id) !== String(fields.tax_id)
          )
            return {
              status: false,
              message: 'Check the current tax before changing the tax type.',
            };
          set.tax_type = fields.tax_type;
        }
        set.tax_revision = revision;
      }
      if (fields.tax !== undefined) {
        const v = parseFloat(fields.tax);
        if (Number.isFinite(v) && v >= 0 && v <= 100) set.tax = v;
      }
      if (fields.discount_percentage !== undefined) {
        const v = parseFloat(fields.discount_percentage);
        if (Number.isFinite(v) && v >= 0 && v <= 100) {
          set.discount_percentage = v;
          set.discount_amount = 0;
        }
      }
      if (fields.discount_amount !== undefined) {
        const v = parseFloat(fields.discount_amount);
        if (Number.isFinite(v) && v >= 0) {
          set.discount_amount = Math.round(v * 100) / 100;
          set.discount_percentage = 0;
        }
      }
      if (!Object.keys(set).length) {
        return { status: false, message: 'Nothing to update' };
      }
      // Bind a reviewed price to its receiving in the same conditional write.
      if (
        conditions &&
        Object.hasOwn(conditions, 'cost_receipt_id') &&
        Object.hasOwn(fields, 'cost_receipt_id') &&
        set.selling_price !== undefined
      )
        set.cost_receipt_id = fields.cost_receipt_id;
      if (revision && conditions && !session && set.selling_price !== undefined)
        set.selling_price_revision = revision;
      if (revision && conditions && !session && set.company_price !== undefined)
        set.company_price_revision = revision;
      set.updated_date = writtenAt || new Date();
      const result = await collection.updateOne(
        {
          _id: objectId,
          ...(conditions ? { $and: [conditions] } : {}),
          ...require('../utils/record-scope').scope(context),
          ...(set.selling_price !== undefined ? sellingPriceHold.writable(set.selling_price) : {}),
        },
        { $set: set },
        { session }
      );
      if (!result.matchedCount)
        return {
          status: false,
          message: 'Item not found or selling price is held. Review it in Edit prices.',
        };
      return {
        status: true,
        message: 'Item updated',
        ...(revision && !session ? { writtenAt: set.updated_date } : {}),
      };
    } catch (error) {
      if (!session) console.error('Error in ItemRepository.quickPatch:', error);
      throw error;
    }
  }

  async updateItemQuantity(id, value, context) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const objectId = ObjectId.isValid(id) ? new ObjectId(id) : id;

      const quantity = Number(value);
      if (value === '' || value === null || !Number.isFinite(quantity))
        throw new Error('Invalid quantity');
      const result = await collection.updateOne(
        { _id: objectId, ...require('../utils/record-scope').scope(context) },
        { $set: { available_quantity: quantity, updated_date: new Date() } }
      );
      if (!result.matchedCount) return { status: false, message: 'Item not found' };

      return { status: true, message: 'Quantity updated' };
    } catch (error) {
      console.error('Error in ItemRepository.updateItemQuantity:', error);
      throw error;
    }
  }

  /*
   * Store what a machine guessed about ONE dish, and say that it guessed.
   *
   * A NARROW WRITE ON PURPOSE. The obvious way to do this is to replay the
   * item form's own upsert, which writes every field on the document - and
   * anything the caller did not happen to send comes back as a default. That
   * is survivable when a person is looking at a form; it is not when a loop
   * is walking three hundred dishes unattended.
   *
   * So four fields, by name, and nothing else is touched.
   *
   * nutrition_source is set HERE rather than taken from the caller, so a
   * guess cannot be filed as the kitchen's word by a client that forgot - or
   * by one that lied. utils/dish-facts.js then publishes nothing derived from
   * it until a person confirms.
   *
   * Only fills what is EMPTY. A shop part-way through doing this by hand must
   * not have its own figures replaced by a guess, and the pass has to be safe
   * to run twice.
   */
  /*
   * The dishes a nutrition pass would actually touch.
   *
   * Asked for BEFORE the pass runs so the shop is told what it is about to
   * spend: this costs one call to their own AI provider per dish, and "run
   * this over your menu" with no number in front of it is not a choice
   * anybody can make. It is also what lets the screen show progress against
   * a total rather than a spinner.
   *
   * A dish already answered by a person is not in it - see
   * storeEstimatedDishFacts - so running the pass twice is cheap the second
   * time rather than a second bill.
   */
  /*
   * THE ESTIMATES, WITH WHAT EACH WOULD PUT ON THE MENU.
   *
   * The pass made estimating a whole menu cheap and left confirming it at one
   * dish at a time - which on 272 dishes is the same 272 presses, moved. So
   * this reads them all back at once, and with each one the CLAIMS its
   * numbers would earn.
   *
   * The claims are the point. A shop scanning a list of calorie figures is
   * checking arithmetic it has no way to check; a shop reading "Grilled
   * Chicken - High protein, Heart healthy" is being asked the question it can
   * actually answer, which is whether that sentence is true of its own food.
   * Confirming is what publishes them, so it is what the screen must show.
   *
   * Derived here rather than stored, exactly as the customer menu derives
   * them, so what the shop approves is what a customer will see.
   */
  async estimatedDishes({ branchId, categoryId } = {}, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const branch = branchId || BaseModel.currentBranch;
      const license = context.licenseId || BaseModel.license;

      const filter = {
        nutrition_source: 'estimated',
        del_status: { $nin: [1, '1', true] },
      };
      if (branch && ObjectId.isValid(String(branch))) {
        filter['branch_access.branch_id'] = new ObjectId(String(branch));
      }
      if (license && ObjectId.isValid(String(license))) {
        filter.license = new ObjectId(String(license));
      }
      if (categoryId && ObjectId.isValid(String(categoryId))) {
        filter.category_id = new ObjectId(String(categoryId));
      }

      const rows = await collection
        .find(filter, {
          projection: {
            _id: 1,
            name: 1,
            category_name: 1,
            diet: 1,
            nutrition: 1,
            food_tags: 1,
            nutrition_estimated_at: 1,
          },
        })
        .sort({ category_name: 1, name: 1 })
        .limit(1000)
        .toArray();

      return {
        status: true,
        message: 'OK',
        data: rows.map((r) => {
          const nutrition = dishFacts.cleanNutrition(r.nutrition);
          const tags = dishFacts.cleanTags(r.food_tags, dishFacts.FOOD_TAGS);
          return {
            item_id: String(r._id),
            name: r.name || '',
            category_name: r.category_name || '',
            diet: r.diet || '',
            nutrition,
            tags,
            /* What confirming this row would publish. */
            claims: dishFacts.claimsFor(nutrition, tags),
            estimated_at: r.nutrition_estimated_at || null,
          };
        }),
      };
    } catch (error) {
      console.error('Error in ItemRepository.estimatedDishes:', error);
      return { status: false, message: error.message, data: [] };
    }
  }

  /*
   * A PERSON SAYS YES, AND THE NUMBERS BECOME THE SHOP'S OWN WORD.
   *
   * Confirming is clearing `nutrition_source`, which is what the item screen
   * already does when somebody opens a dish and saves it. This is the same
   * act for many dishes, and it is the only thing that publishes a badge.
   *
   * IT CHANGES NO NUMBER. Not one figure is written here - only who stands
   * behind the ones already there. A confirm that also edited would be a
   * second way for values to reach a dish, and the whole feature rests on
   * there being exactly one.
   *
   * Only rows that are CURRENTLY estimated. A dish somebody answered by hand
   * in the meantime is already the shop's word and must not be re-stamped,
   * and the filter says so rather than the caller being trusted to have sent
   * a list that is still accurate.
   */
  async confirmEstimatedNutrition(itemIds = [], context = {}) {
    try {
      const wanted = (Array.isArray(itemIds) ? itemIds : [])
        .map((id) => String(id || '').trim())
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new ObjectId(id));

      if (!wanted.length) {
        return { status: false, message: 'Which dishes?', data: null };
      }

      const collection = await this.getCollection(this.collectionName);
      const license = context.licenseId || BaseModel.license;

      const filter = { _id: { $in: wanted }, nutrition_source: 'estimated' };
      if (license && ObjectId.isValid(String(license))) {
        filter.license = new ObjectId(String(license));
      }

      const now = new Date();
      const result = await collection.updateMany(filter, {
        $set: {
          nutrition_source: '',
          nutrition_confirmed_at: now,
          nutrition_confirmed_by: BaseModel.loggedUserName || '',
          updated_date: now,
        },
      });

      const confirmed = result.modifiedCount || 0;
      return {
        status: true,
        message: confirmed === 1 ? '1 dish confirmed' : `${confirmed} dishes confirmed`,
        data: { confirmed, asked: wanted.length },
      };
    } catch (error) {
      console.error('Error in ItemRepository.confirmEstimatedNutrition:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  async dishesWantingNutrition({ branchId, categoryId } = {}, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const branch = branchId || BaseModel.currentBranch;
      /* BaseModel.license, not .licenseId - the latter does not exist on it,
         so the filter would simply have no licence clause and the scoping
         would be gone with nothing to show for it. */
      const license = context.licenseId || BaseModel.license;

      const filter = {
        del_status: { $nin: [1, '1', true] },
        $or: [
          { nutrition: { $exists: false } },
          { nutrition: {} },
          { nutrition_source: 'estimated' },
        ],
      };
      if (branch && ObjectId.isValid(String(branch))) {
        filter['branch_access.branch_id'] = new ObjectId(String(branch));
      }
      if (license && ObjectId.isValid(String(license))) {
        filter.license = new ObjectId(String(license));
      }
      if (categoryId && ObjectId.isValid(String(categoryId))) {
        filter.category_id = new ObjectId(String(categoryId));
      }

      const rows = await collection
        .find(filter, {
          projection: {
            _id: 1,
            name: 1,
            category_name: 1,
            description: 1,
            diet: 1,
            nutrition_source: 1,
          },
        })
        .sort({ category_name: 1, name: 1 })
        .limit(1000)
        .toArray();

      return {
        status: true,
        message: 'OK',
        data: rows.map((r) => ({
          item_id: String(r._id),
          name: r.name || '',
          category_name: r.category_name || '',
          description: r.description || '',
          diet: r.diet || '',
          estimated: String(r.nutrition_source || '') === 'estimated',
        })),
      };
    } catch (error) {
      console.error('Error in ItemRepository.dishesWantingNutrition:', error);
      return { status: false, message: error.message, data: [] };
    }
  }

  async storeEstimatedDishFacts(itemId, facts = {}, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const _id = ObjectId.isValid(String(itemId)) ? new ObjectId(String(itemId)) : itemId;
      /* BaseModel.license, not .licenseId - the latter does not exist on it,
         so the filter would simply have no licence clause and the scoping
         would be gone with nothing to show for it. */
      const license = context.licenseId || BaseModel.license;

      const filter = { _id };
      if (license)
        filter.license = ObjectId.isValid(String(license))
          ? new ObjectId(String(license))
          : license;

      const before = await collection.findOne(filter, {
        projection: { nutrition: 1, nutrition_source: 1, food_tags: 1, diet: 1 },
      });
      if (!before) return { status: false, message: 'Item not found', data: null };

      /* Somebody has already answered for this dish. Nothing here overrules
         a person, and a run that skips those is a run that can be repeated. */
      const already = dishFacts.cleanNutrition(before.nutrition);
      const confirmed = String(before.nutrition_source || '').trim() !== 'estimated';
      if (Object.keys(already).length && confirmed) {
        return { status: true, message: 'Already answered', data: { skipped: true } };
      }

      const nutrition = dishFacts.cleanNutrition(facts.nutrition);
      if (!Object.keys(nutrition).length) {
        return { status: false, message: 'Nothing usable to store', data: null };
      }

      const set = {
        nutrition,
        nutrition_source: 'estimated',
        nutrition_estimated_at: new Date(),
        updated_date: new Date(),
      };

      /* Tags and the veg dot join what the kitchen already ticked rather than
         replacing it: those are the shop's own statements about its recipe. */
      const ticked = dishFacts.cleanTags(before.food_tags, dishFacts.FOOD_TAGS);
      const guessed = dishFacts.cleanTags(facts.food_tags, dishFacts.FOOD_TAGS);
      const merged = [...new Set([...ticked, ...guessed])];
      if (merged.length !== ticked.length) set.food_tags = merged;

      if (facts.diet && !String(before.diet || '').trim()) set.diet = String(facts.diet).trim();

      await collection.updateOne(filter, { $set: set });
      return {
        status: true,
        message: 'Stored as an estimate',
        data: { item_id: String(itemId), nutrition, food_tags: set.food_tags || ticked },
      };
    } catch (error) {
      console.error('Error in ItemRepository.storeEstimatedDishFacts:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  async categoryProductDetails(data = {}, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const categoryId = data.category_id;
      const branchIds = Array.isArray(data.branchid) ? data.branchid : [data.branchid];

      const branchObjectIds = branchIds
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new ObjectId(id));

      const categoryObjectId = ObjectId.isValid(categoryId) ? new ObjectId(categoryId) : categoryId;

      const options = context.options || {};
      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const filter = {
        'branch_access.branch_id': { $in: branchObjectIds },
        category_id: categoryObjectId,
      };

      const licenseId = context.licenseId || null;
      if (licenseId) {
        filter.license = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;
      }

      const [total, items, aggregation] = await Promise.all([
        collection.countDocuments(filter),
        collection.find(filter).skip(skip).limit(limit).toArray(),
        collection
          .aggregate([
            { $match: filter },
            {
              $group: {
                _id: {
                  category_id: '$category_id',
                  category_name: '$category_name',
                },
                selling_price: { $sum: '$selling_price' },
                item_count: { $sum: 1 },
              },
            },
          ])
          .toArray(),
      ]);

      const totalData = aggregation[0] || {};
      return {
        status: true,
        data: {
          table: {
            data: {
              total,
              current_page: page,
              total_pages: Math.ceil(total / limit),
              per_page: limit,
              list: items.map((i) => {
                const simplified = BaseModel.simplifyFields(i);

                // Attach string_date for frontend Product history table.
                // Prefer updated_date, then created_date, then the generic
                // date field we set during item updates.
                const rawDate =
                  i.updated_date ||
                  i.created_date ||
                  i.date ||
                  simplified.updated_date ||
                  simplified.created_date ||
                  simplified.date ||
                  null;

                return {
                  ...simplified,
                  string_date: rawDate ? formatDate(rawDate) : '',
                };
              }),
            },
          },
          total: {
            total: Math.round((totalData.selling_price || 0) * 100) / 100,
            count: totalData.item_count || 0,
            name: totalData._id?.supplier_name || '',
          },
        },
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in ItemRepository.categoryProductDetails:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async supplierProductDetails(data = {}, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);
      const supplierId = data.supplier_id;
      const branchIds = Array.isArray(data.branchid) ? data.branchid : [data.branchid];

      const branchObjectIds = branchIds
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new ObjectId(id));

      const supplierObjectId = ObjectId.isValid(supplierId) ? new ObjectId(supplierId) : supplierId;

      const options = context.options || {};
      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const filter = {
        'branch_access.branch_id': { $in: branchObjectIds },
        supplier_id: supplierObjectId,
      };

      const licenseId = context.licenseId || null;
      if (licenseId) {
        filter.license = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;
      }

      const [total, items, aggregation] = await Promise.all([
        collection.countDocuments(filter),
        collection.find(filter).skip(skip).limit(limit).toArray(),
        collection
          .aggregate([
            { $match: filter },
            {
              $group: {
                _id: {
                  supplier_id: '$supplier_id',
                  supplier_name: '$supplier_name',
                },
                selling_price: { $sum: '$selling_price' },
                item_count: { $sum: 1 },
              },
            },
          ])
          .toArray(),
      ]);

      const totalData = aggregation[0] || {};
      return {
        status: true,
        data: {
          table: {
            data: {
              total,
              current_page: page,
              total_pages: Math.ceil(total / limit),
              per_page: limit,
              list: items.map((i) => {
                const simplified = BaseModel.simplifyFields(i);

                // Attach string_date for Supplier Based Product -> Product history.
                // Prefer updated_date, then created_date, then the legacy date field.
                const rawDate =
                  i.updated_date ||
                  i.created_date ||
                  i.date ||
                  simplified.updated_date ||
                  simplified.created_date ||
                  simplified.date ||
                  null;

                return {
                  ...simplified,
                  string_date: rawDate ? formatDate(rawDate) : '',
                };
              }),
            },
          },
          total: {
            total: Math.round((totalData.selling_price || 0) * 100) / 100,
            count: totalData.item_count || 0,
            name: totalData._id?.supplier_name || '',
          },
        },
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in ItemRepository.supplierProductDetails:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getCustomerSearchItems(query, context = {}) {
    try {
      const collection = await this.getCollection(this.collectionName);

      const branchId = context.branchId || null;
      const licenseId = context.licenseId || null;

      const branchObjectId =
        branchId && ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId =
        licenseId && ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;

      const filter = {
        $and: [
          ...(query ? [catalogueMatch(query)] : []),
          { 'branch_access.branch_id': branchObjectId },
          require('../services/ask-posnic-catalog').activeCatalog(),
          { available_for_sale: { $ne: false } },
          { license: licenseObjectId },
        ],
      };

      const items = await collection.find(filter).limit(5).toArray();

      const list = items.map((item) => ({
        item_id: item._id?.toString() || '',
        item_name: item.name || '',
        ...itemText.snapshot(item),
        parcel_charge: Number(item.parcel_charge) || 0,
        discount_amount: item.discount_amount || 0,
        discount_percentage: item.discount_percentage || 0,
        tax: item.tax || 0,
        tax_type: item.tax_type || '',
        selling_price: item.selling_price || 0,
        itemid: item.itemid || '',
        available_quantity: String(item.available_quantity || 0),
        category_id: item.category_id?.toString() || '',
        category_name: item.category_name || '',
        image: item.image || DEFAULTS.IMAGE,
      }));

      return { status: true, data: list, message: 'success' };
    } catch (error) {
      console.error('Error in ItemRepository.getCustomerSearchItems:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async itemStockReportTable(data = {}, context = {}) {
    try {
      console.log('-----------------------------------------------------------------------------');

      // Apply session filtering if dates are provided
      if (data.starting_date || data.ending_date) {
        // Note: This is a stock report showing current inventory,
        // but applying session filter as requested
        const startDate = data.starting_date ? new Date(data.starting_date) : null;
        const endDate = data.ending_date ? new Date(data.ending_date) : null;

        // For stock reports, we could filter by items that were last updated/modified within the date range
        // but stock reports typically show current inventory regardless of date
      }

      const collection = await this.getCollection(this.collectionName);

      const branchIds = Array.isArray(data.branchid) ? data.branchid : [data.branchid];

      console.log('\ud83d\udd0d itemStockReportTable - Input branchIds:', branchIds);

      const branchObjectIds = branchIds
        .filter((id) => id && ObjectId.isValid(id))
        .map((id) => new ObjectId(id));

      console.log('\ud83d\udd0d itemStockReportTable - Converted ObjectIds:', branchObjectIds);

      const options = context.options || {};
      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const filter = {
        'branch_access.branch_id': { $in: branchObjectIds },
        track_inventory: true,
      };

      const licenseId = context.licenseId;
      if (licenseId) {
        filter.license = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;
      }

      // Catalogue writes use created_date; older imported records can use
      // createdAt. Apply the existing report range to either representation.
      if (data.starting_date || data.ending_date) {
        const created = { $ifNull: ['$created_date', '$createdAt'] };
        const dateConditions = [];
        if (data.starting_date) {
          dateConditions.push({ $gte: [created, new Date(data.starting_date)] });
        }
        if (data.ending_date) {
          dateConditions.push({ $lte: [created, new Date(data.ending_date)] });
        }
        filter.$expr = { $and: dateConditions };
      }

      console.log('\ud83d\udd0d itemStockReportTable - Filter:', JSON.stringify(filter, null, 2));

      const [total, items, allItemsForTotals] = await Promise.all([
        collection.countDocuments(filter),
        collection
          .find(filter, {
            projection: {
              name: 1,
              itemid: 1,
              available_quantity: 1,
              selling_price: 1,
              company_price: 1,
              category_name: 1,
            },
          })
          .sort({ available_quantity: 1, name: 1, _id: 1 })
          .skip(skip)
          .limit(limit)
          .toArray(),
        // Fetch all items to calculate grand totals
        collection
          .find(filter, {
            projection: {
              available_quantity: 1,
              selling_price: 1,
              company_price: 1,
            },
          })
          .toArray(),
      ]);

      // Calculate grand totals from ALL items
      let sellingTotal = 0;
      let companyTotal = 0;

      allItemsForTotals.forEach((item) => {
        const availableQty = item.available_quantity || 0;
        const sellingPrice = item.selling_price || 0;
        const companyPrice = item.company_price || 0;

        sellingTotal += Math.round(sellingPrice * availableQty * 100) / 100;
        companyTotal += Math.round(companyPrice * availableQty * 100) / 100;
      });

      const list = items.map((item) => {
        const availableQty = item.available_quantity || 0;
        const sellingPrice = item.selling_price || 0;
        const companyPrice = item.company_price || 0;

        const itemSellingTotal = Math.round(sellingPrice * availableQty * 100) / 100;
        const itemCompanyTotal = Math.round(companyPrice * availableQty * 100) / 100;

        const simplified = BaseModel.simplifyFields(item);

        return {
          _id: simplified._id || simplified.id,
          name: simplified.name || item.name,
          itemid: simplified.itemid || item.itemid,
          category_name: simplified.category_name || item.category_name,
          selling_price: Math.round(sellingPrice * 100) / 100,
          available_quantity: availableQty,
          company_price: Math.round(companyPrice * 100) / 100,
          company_total: itemCompanyTotal,
          selling_total: itemSellingTotal,
          id: simplified.id || simplified._id,
        };
      });

      return {
        status: true,
        total,
        current_page: page,
        total_pages: Math.ceil(total / limit),
        per_page: limit,
        list,
        selling_total: sellingTotal,
        company_total: companyTotal,
      };
    } catch (error) {
      console.error('Error in ItemRepository.itemStockReportTable:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getQuantityCount(match = {}) {
    const collection = await this.getCollection(this.collectionName);

    const [count, listDocs] = await Promise.all([
      collection.countDocuments(match),
      collection
        .find(match, {
          projection: {
            name: 1,
            created_date: 1,
            available_quantity: 1,
          },
        })
        .sort({ available_quantity: 1, name: 1 })
        .limit(5)
        .toArray(),
    ]);

    return { count, listDocs };
  }

  async categoryItemsReportTable({ countPipeline = [], paginatedPipeline = [] } = {}) {
    // Check if pipeline contains date filtering (session filter applied)
    const hasDateFilter = paginatedPipeline.some(
      (stage) =>
        stage.$match &&
        stage.$match.updated_date &&
        (stage.$match.updated_date.$gte || stage.$match.updated_date.$lte)
    );

    if (hasDateFilter) {
      const dateMatchStage = paginatedPipeline.find(
        (stage) => stage.$match && stage.$match.updated_date
      );
    }

    const collection = await this.getCollection(this.collectionName);

    const countResult = await collection.aggregate(countPipeline).toArray();
    const total = countResult.length;

    const results = await collection.aggregate(paginatedPipeline).toArray();

    return { total, results };
  }

  async supplierItemsReportTable({ pipeline = [], countPipeline = [] } = {}) {
    // Check if pipeline contains date filtering (session filter applied)
    const hasDateFilter = pipeline.some(
      (stage) =>
        stage.$match &&
        stage.$match.updated_date &&
        (stage.$match.updated_date.$gte || stage.$match.updated_date.$lte)
    );

    if (hasDateFilter) {
      const dateMatchStage = pipeline.find((stage) => stage.$match && stage.$match.updated_date);
    }

    const collection = await this.getCollection(this.collectionName);

    const results = await collection.aggregate(pipeline).toArray();
    const countResults = await collection.aggregate(countPipeline).toArray();
    const total = countResults.length;

    return { total, results };
  }

  async itemReportTable({ filter = {}, skip = 0, limit = 5 } = {}) {
    const collection = await this.getCollection(this.collectionName);

    const items = await collection.find(filter).sort({ name: 1 }).skip(skip).limit(limit).toArray();

    const total = await collection.countDocuments(filter);

    return { items, total };
  }

  async priceGrid(query = {}, context = {}) {
    const filter = this.priceGridScope(context);
    filter.branch_id = {
      $in: require('../services/price-scope')
        .selected(context, query.branches)
        .map((v) => new ObjectId(v)),
    };
    const search = String(query.search || '')
      .trim()
      .slice(0, 100);
    if (search) {
      const literal = searchPattern(search);
      filter.$or = [
        { name: { $regex: literal, $options: 'i' } },
        { stock_locations: { $regex: literal, $options: 'i' } },
        { itemid: { $regex: literal, $options: 'i' } },
      ];
    }
    const categories = await require('../services/price-scope').categoryFilter(
      context,
      query.category,
      require('../services/price-scope').selected(context, query.branches)
    );
    if (categories) filter.category_id = categories;
    const page = Math.max(1, Math.min(100000, Math.floor(Number(query.page) || 1)));
    const pageSize = [10, 25, 50, 100].includes(Number(query.pageSize))
      ? Number(query.pageSize)
      : 50;
    const collection = await this.getCollection(this.collectionName);
    const [total, items] = await Promise.all([
      collection.countDocuments(filter),
      collection
        .aggregate([
          { $match: filter },
          ...require('../utils/catalogue-order').stages(),
          { $skip: (page - 1) * pageSize },
          { $limit: pageSize },
          {
            $project: {
              name: 1,
              itemid: 1,
              unit: 1,
              selling_units: 1,
              stock_locations: 1,
              selling_price: 1,
              company_price: 1,
              mrp_price: 1,
              branch_id: 1,
              selling_price_hold_until: 1,
            },
          },
        ])
        .toArray(),
    ]);
    return { total, items, page, pageSize };
  }

  priceGridScope(context) {
    if (!ObjectId.isValid(context.branchId) || !ObjectId.isValid(context.licenseId)) {
      throw new Error('Branch and license are required');
    }
    return {
      branch_id: this.toObjectId(context.branchId),
      license: this.toObjectId(context.licenseId),
      ...NOT_DELETED,
    };
  }

  async savePriceGrid(rows, context = {}, allowZero = false) {
    const scope = this.priceGridScope(context);
    if (!Array.isArray(rows) || !rows.length || rows.length > 2000)
      throw new Error('Provide 1 to 2000 price changes');
    const seen = new Set();
    for (const row of rows) {
      if (
        !row ||
        !ObjectId.isValid(row.id) ||
        seen.has(String(row.id)) ||
        typeof row.price !== 'number' ||
        !Number.isFinite(row.price) ||
        row.price < 0 ||
        row.price > 1000000000 ||
        (Math.round(row.price * 100) === 0 && !allowZero) ||
        typeof row.oldPrice !== 'number' ||
        !Number.isFinite(row.oldPrice)
      ) {
        throw new Error('Invalid or duplicate price change');
      }
      seen.add(String(row.id));
    }
    const collection = await this.getCollection(this.collectionName);
    const db = await BaseModel.getDb();
    const saved = [],
      conflicts = [];
    const batchId = new ObjectId();
    for (const row of rows) {
      const filter = { ...scope, _id: this.toObjectId(row.id), selling_price: row.oldPrice };
      const item = await collection.findOne(filter);
      if (!item) {
        conflicts.push(row.id);
        continue;
      }
      const price = Math.round(row.price * 100) / 100;
      if (price === 0 && !allowZero) throw new Error('Zero prices require confirmation');
      if (price === row.oldPrice) {
        saved.push(row.id);
        continue;
      }
      const now = new Date();
      const result = await collection.updateOne(
        { ...filter, ...sellingPriceHold.writable(price, now) },
        {
          $set: {
            selling_price: price,
            updated_date: now,
            updated_by: context.userName || '',
            updated_by_id: context.userId || null,
          },
        }
      );
      if (!result.modifiedCount) {
        conflicts.push(row.id);
        continue;
      }
      await db.collection('price_history').insertOne({
        item_id: item._id,
        item_name: item.name,
        branch_id: item.branch_id,
        license: scope.license,
        field: 'selling_price',
        label: 'Selling price',
        value_type: 'money',
        old_value: row.oldPrice,
        new_value: price,
        process: 'Bulk',
        batch_id: batchId,
        changed_by: context.userName || '',
        changed_by_id: context.userId || null,
        date: now,
        created_date: now,
        updated_date: now,
      });
      saved.push(row.id);
    }
    if (saved.length) {
      const now = new Date();
      await db.collection('bulk_price_updates').insertOne({
        _id: batchId,
        branch_id: scope.branch_id,
        license: scope.license,
        field: 'selling_price',
        label: 'Selling price',
        op: 'individual',
        scope: 'selected',
        items_changed: saved.length,
        items_skipped: conflicts.length,
        changed_by: context.userName || '',
        changed_by_id: context.userId || null,
        date: now,
        created_date: now,
        updated_date: now,
      });
    }
    return { saved, conflicts };
  }

  async importItems(data, context = {}) {
    return this.withImportLock(data, context, (apply) => apply());
  }

  // The write lock must cover commit and driver retries, not only the row loop.
  withImportLock(data, context, operation) {
    return itemBarcodes.withWriteLock(context, () =>
      operation((session, journal) => this._importItems(data, { ...context, session, journal }))
    );
  }

  async _importItems(data, context = {}) {
    context = { ...context, creationBatchId: require('node:crypto').randomUUID() };
    const options = context.session ? { session: context.session } : {};
    const journal = context.journal;
    const resumed = new Map();
    const signature = (record) =>
      record
        ? [
            record._id,
            record.updated_date ?? null,
            record.selling_price ?? null,
            record.available_quantity ?? null,
            ...(context.includeImportPreview || context.expectedCatalog
              ? [record.tax ?? null, record.tax_type ?? null]
              : []),
            ...(record.stock_locations?.length ? [record.stock_locations] : []),
          ]
        : null;
    const tracked = (value) =>
      Object.fromEntries(
        TRACKED_FIELDS.filter(({ field }) => value[field] !== undefined).map(({ field }) => [
          field,
          value[field],
        ])
      );
    const insertedIds = [],
      updatedIds = [];
    try {
      if (!Array.isArray(data) || data.length === 0) {
        return { status: false, data: null, message: 'No items to import' };
      }

      const collection = await this.getCollection(this.collectionName);

      const branchId = context.branchId || null;
      const licenseId = context.licenseId || null;

      if (!branchId || !licenseId) {
        return {
          status: false,
          data: null,
          message: 'Branch and license context required',
        };
      }

      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      const licenseObjectId = ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId;

      // Respect plan limits similar to PHP parent::checkPlan(self::$collectionName, 'import')
      const maxImport = await this.checkPlan(this.collectionName, 'import', context.user || null);
      const limitCount =
        typeof maxImport === 'number' && maxImport > 0
          ? Math.min(maxImport, data.length)
          : data.length;

      if (limitCount < data.length)
        return {
          status: false,
          data: null,
          message: `This import allows ${limitCount} rows. Split the file before importing; nothing was imported.`,
        };
      const limitedRows = data.slice(0, limitCount);

      // Step 1: Filter unique records from CSV data based on 'name' and 'itemid'
      const orderedFields = (row) =>
        Object.keys(row)
          .sort()
          .map((field) => [field, row[field]]);
      const uniqueCSVRecords = new Map();
      const rowNumbers = new Map();
      for (const [index, raw] of limitedRows.entries()) {
        const item = { ...(raw || {}) };
        item.name = String(item.name ?? '').trim();
        item.itemid = String(item.itemid ?? '').trim();
        item.barcode_id = itemBarcodes.normalize(item.barcode_id);
        const key = JSON.stringify([item.name, item.itemid]);
        if (
          uniqueCSVRecords.has(key) &&
          JSON.stringify(orderedFields(uniqueCSVRecords.get(key))) !==
            JSON.stringify(orderedFields(item))
        ) {
          return {
            status: false,
            data: [
              {
                row: index + 2,
                name: item.name,
                status: 'Conflicting rows for the same item name and item ID.',
              },
            ],
            message: 'Conflicting duplicate items in CSV. Nothing was imported.',
          };
        }
        if (!uniqueCSVRecords.has(key)) {
          uniqueCSVRecords.set(key, item);
          rowNumbers.set(item, index + 2); // header occupies the first CSV row
        }
      }

      // Blank prices and discounts use the existing insert defaults. On
      // re-import they must stay absent so a partial sheet cannot erase them.
      const validationErrors = [];
      let invalidLocation = false;
      const optionalNumbers = [
        'discount_amount',
        'discount_percentage',
        'mrp_price',
        'company_price',
      ];
      const requiredFields = [
        'name',
        'category_name',
        'tax',
        'tax_type',
        'selling_price',
        'available_quantity',
        'unit',
        'sort_order',
      ];
      const numericFields = [
        'tax',
        'selling_price',
        'available_quantity',
        'sort_order',
        ...optionalNumbers,
      ];
      const importFields = [...requiredFields, ...optionalNumbers];

      const toNumberFromCsv = require('../helpers/import-values').importNumber;

      for (const item of uniqueCSVRecords.values()) {
        const errorFields = [];
        if (Object.hasOwn(item, 'stock_locations')) {
          const raw = item.stock_locations;
          const labels =
            typeof raw === 'string' ? raw.split(/\r\n?|\n/).filter((s) => s.trim()) : raw;
          try {
            const locations = require('../helpers/stock-locations').normalize(labels ?? []);
            if (locations.length) item.stock_locations = locations;
            else delete item.stock_locations;
          } catch (error) {
            invalidLocation = true;
            errorFields.push('stock_locations: ' + error.message);
          }
        }
        item.tax_type = String(item.tax_type ?? '')
          .trim()
          .toLowerCase();
        if (!['inclusive', 'exclusive'].includes(item.tax_type))
          errorFields.push('tax_type: use inclusive or exclusive');

        for (const field of importFields) {
          const value = item[field];
          const isEmpty = value == null || (typeof value === 'string' && !value.trim());
          if (isEmpty) {
            if (optionalNumbers.includes(field)) delete item[field];
            else errorFields.push(field);
            continue;
          }

          if (numericFields.includes(field)) {
            const num = toNumberFromCsv(value);
            if (
              !Number.isFinite(num) ||
              (field !== 'available_quantity' && num < 0) ||
              (['discount_percentage', 'tax'].includes(field) && num > 100)
            ) {
              errorFields.push(
                `${field}: invalid, ambiguous or out-of-range number. Use 1234 for a whole number; 1234.56 or 1234,56 for decimals. For three decimal places, add a trailing zero (1.2340 or 1,2340).`
              );
            }
            item[field] = num;
          }
        }

        if (errorFields.length > 0) {
          validationErrors.push({
            ...item,
            row: rowNumbers.get(item),
            status: errorFields.join(', '),
          });
        }
      }

      if (validationErrors.length > 0) {
        const failure = { status: false, type: 'error', data: validationErrors };
        if (invalidLocation) {
          return {
            ...failure,
            message: 'CSV validation failed. Correct the listed fields. Nothing was imported.',
          };
        }
        return {
          ...failure,
          message:
            'CSV validation failed. Correct the listed required fields and numbers; nothing was imported.',
        };
      }

      // A deleted first member still owns the linked parent's identifiers.
      // Read only those fields outside the live-item filter, once per file,
      // before matching can resume a journal and write outstanding history.
      const rawItems = await super.getCollection(this.collectionName);
      const parents = await rawItems
        .find(
          {
            license: licenseObjectId,
            ...itemBarcodes.branchScope(branchObjectId),
            variant_catalog_parent: { $ne: null },
          },
          {
            ...options,
            projection: {
              _id: 0,
              'variant_catalog_parent.sku': 1,
              'variant_catalog_parent.barcode': 1,
            },
          }
        )
        .toArray();
      const parentKey = (value) =>
        String(value ?? '')
          .trim()
          .normalize('NFC')
          .toLowerCase();
      const reserved = new Set();
      for (const { variant_catalog_parent: parent } of parents) {
        for (const value of [parent?.sku, parent?.barcode]) {
          const key = parentKey(value);
          if (key) reserved.add(key);
        }
      }
      const conflicts = [];
      for (const item of uniqueCSVRecords.values()) {
        if (![item.itemid, item.barcode_id].some((value) => reserved.has(parentKey(value))))
          continue;
        const row = rowNumbers.get(item);
        conflicts.push({
          row,
          name: item.name,
          barcode_id: item.barcode_id,
          status: `CSV row ${row}: SKU or barcode is reserved for a variant parent.`,
        });
      }
      if (conflicts.length) {
        return {
          status: false,
          data: conflicts,
          message: `${conflicts[0].status} Correct the conflicting identifiers before retrying.`,
        };
      }

      // Step 3: Check for existing items in DB (name + itemid + branch + license)
      const alreadyData = [];
      const documentsToInsert = [];
      /* A matched row is UPDATED, not skipped, so a re-import that changed only
         prices actually changes them. The matched document is remembered so the
         update below can touch just the columns the CSV carries and leave the
         image and everything else the CSV omits exactly as it was - which is
         what the export/re-import round trip used to destroy. */
      const existingByRow = new Map();
      let recoverHistory;
      // The standard CSV route has neither a transaction nor an Assist journal.
      // Bind retries to the accepted file and outlet, never to current stock.
      const ordinary = !options.session && !journal && !context.expectedCatalog;
      // The mapper resolves aliases but preserves CSV column order. Hash
      // validated values by field, retaining array order (picking locations).
      // Sort only the fingerprints, never the rows used for errors or writes.
      const fingerprint = (value) =>
        require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const accepted = [...uniqueCSVRecords.values()];
      const rowKeys = accepted.map((item) => fingerprint(orderedFields(item)));
      const digest = fingerprint([licenseObjectId, branchObjectId, [...rowKeys].sort()]);
      const legacyDigest = fingerprint([licenseObjectId, branchObjectId, accepted]);
      // Private local ledger with one intent per item and a hash per recovered file. The item carries
      // only its opaque write stamp, never audit payloads or actor details.
      const ledger = await this.getCollection('csv_import_history');
      const finishHistory = async (id, intent, recovered) => {
        const inserted = await this.logItemChanges(
          { _id: id, name: intent.name, branch_id: branchObjectId },
          intent.oldValues,
          intent.newValues,
          { userName: intent.userName, userId: intent.userId },
          'Import',
          undefined,
          { importStamp: intent.stamp, at: intent.at, csv: true }
        );
        const ack = await ledger.replaceOne(
          { _id: id, license: licenseObjectId, stamp: intent.stamp },
          {
            license: licenseObjectId,
            branchId: branchObjectId,
            stamp: intent.stamp,
            digest,
            recovered,
            done: true,
          }
        );
        if (!ack.matchedCount) throw new Error('The import changed. Review the file again.');
        return inserted;
      };

      for (const item of uniqueCSVRecords.values()) {
        const name = item.name || '';
        const itemId = item.itemid || '';

        const outletFilter = {
          $or: [{ 'branch_access.branch_id': branchObjectId }, { branch_id: branchObjectId }],
          license: licenseObjectId,
          itemid: itemId,
        };
        let existing;
        if (itemId && (context.includeImportPreview || context.expectedCatalog)) {
          const matches = await collection.find(outletFilter, options).limit(2).toArray();
          if (matches.length > 1 || (matches.length === 1 && matches[0].name !== name)) {
            return {
              status: false,
              code: 'stale_catalog_review',
              data: [{ row: rowNumbers.get(item), status: 'Check the product name and SKU.' }],
              message:
                'SKU ' +
                itemId +
                ' already identifies a different or ambiguous product in this outlet.',
            };
          }
          existing = matches[0];
        } else if (item.stock_locations) {
          const matches = await collection
            .find({ ...outletFilter, name }, options)
            .limit(2)
            .toArray();
          if (matches.length > 1) {
            const status = 'Resolve duplicate items before importing stock locations.';
            return {
              status: false,
              data: [{ row: rowNumbers.get(item), name, status }],
              message: 'CSV row ' + rowNumbers.get(item) + ': ' + status + ' Nothing was imported.',
            };
          }
          existing = matches[0];
        } else {
          existing = await collection.findOne({ ...outletFilter, name }, options);
        }
        if (
          item.stock_locations &&
          existing &&
          (String(existing.branch_id) !== String(branchObjectId) ||
            existing.branch_access?.some((b) => String(b.branch_id) !== String(branchObjectId)))
        ) {
          const status = 'Resolve shared items before importing stock locations.';
          return {
            status: false,
            data: [{ row: rowNumbers.get(item), name, status }],
            message: 'CSV row ' + rowNumbers.get(item) + ': ' + status + ' Nothing was imported.',
          };
        }

        // Resumed rows keep saved codes, and ordinary CSV retains alternates.
        if (
          existing &&
          itemBarcodes.codes(existing).some((code) => reserved.has(parentKey(code)))
        ) {
          const row = rowNumbers.get(item);
          const status = `CSV row ${row}: a saved barcode is reserved for a variant parent.`;
          return { status: false, data: [{ row, name, status }], message: status };
        }

        const index = documentsToInsert.length;
        const checkpoint = journal?.writes[index];
        if (checkpoint) {
          if (
            existing?._id?.equals(checkpoint.id) &&
            existing.last_import_write?.equals?.(checkpoint.stamp)
          ) {
            resumed.set(item, checkpoint);
            // The only history that can be incomplete belongs to the last
            // started row. Never reconstruct it from a later checkout or edit.
            if (checkpoint.before && index === journal.writes.length - 1) {
              const { oldValues, newValues } = journal.history;
              recoverHistory = () =>
                this.logItemChanges(
                  { _id: checkpoint.id, name, branch_id: branchObjectId },
                  oldValues,
                  newValues,
                  context,
                  'Import',
                  undefined,
                  { importStamp: checkpoint.stamp, at: checkpoint.at }
                );
            }
          } else if (
            index < journal.writes.length - 1 ||
            JSON.stringify(signature(existing)) !== JSON.stringify(checkpoint.before)
          ) {
            return {
              status: false,
              code: 'stale_catalog_review',
              message: 'The saved product changed.',
            };
          }
        }
        if (existing) {
          alreadyData.push({ name, itemid: itemId });
          existingByRow.set(item, existing);
        }
        // Matched and new rows alike go through the resolution loop below;
        // matched ones update in place, new ones insert.
        documentsToInsert.push(item);
      }

      if (!documentsToInsert.length) {
        return {
          status: false,
          data: null,
          message: 'No rows to import',
        };
      }

      // Validate the entire accepted file before writing items or creating any
      // supplier/category/tax/unit records. Re-imports may keep their own code.
      const barcodeErrors = [];
      const seenCodes = new Map();
      for (const item of documentsToInsert) {
        if (resumed.has(item)) continue;
        const matched = existingByRow.get(item);
        const candidateCodes = itemBarcodes.codes({
          ...matched,
          ...item,
          barcodes: matched?.barcodes,
        }); // the CSV does not replace alternates
        const row = rowNumbers.get(item);
        const addError = (message) =>
          barcodeErrors.push({
            row,
            name: item.name,
            barcode_id: item.barcode_id,
            status: message,
          });
        for (const code of candidateCodes) {
          const other = seenCodes.get(code);
          if (other) {
            addError(
              `CSV rows ${rowNumbers.get(other)} and ${row}: barcode "${itemBarcodes.display(code)}" is used by "${itemBarcodes.display(itemBarcodes.label(other))}" and "${itemBarcodes.display(itemBarcodes.label(item))}". Each item or variant needs a different barcode.`
            );
          } else seenCodes.set(code, item);
        }
        const clash = await itemBarcodes.findConflict(collection, candidateCodes, {
          branchId: branchObjectId,
          licenseId: licenseObjectId,
          selfId: matched?._id,
          ...options,
        });
        if (clash)
          addError(`CSV row ${row} ("${itemBarcodes.display(item.name)}"): ${clash.message}`);
      }
      const reviewAgain = {
        status: false,
        code: 'stale_catalog_review',
        message:
          'Items changed after import recovery. Review the current items and import a revised CSV. Nothing was written.',
      };
      if (barcodeErrors.length) {
        // A renamed product no longer matches by name and can now appear
        // to conflict with its own barcode. Keep the specific row diagnostics.
        if (
          ordinary &&
          !context.validateOnly &&
          existingByRow.size !== documentsToInsert.length &&
          (await ledger.findOne({ _id: digest, license: licenseObjectId }))
        )
          return { ...reviewAgain, data: barcodeErrors };
        return {
          status: false,
          data: barcodeErrors,
          message: `${barcodeErrors[0].status} Nothing was imported. Correct the listed barcodes and try again.`,
        };
      }

      const now = new Date();
      if (context.validateOnly || context.expectedCatalog) {
        const snapshot = documentsToInsert.map((item) =>
          resumed.has(item) ? resumed.get(item).before : signature(existingByRow.get(item))
        );
        const fingerprint = require('node:crypto')
          .createHash('sha256')
          .update(JSON.stringify(snapshot))
          .digest('hex');
        if (context.validateOnly)
          return {
            status: true,
            data: {
              create: documentsToInsert.length - alreadyData.length,
              update: alreadyData.length,
              fingerprint,
              ...(context.includeImportPreview && {
                changes: documentsToInsert.map((item) => {
                  const previous = existingByRow.get(item);
                  return {
                    row: rowNumbers.get(item),
                    name: item.name,
                    sku: item.itemid,
                    action: previous ? 'update' : 'create',
                    priceBefore: previous?.selling_price ?? null,
                    priceAfter: Number(item.selling_price),
                    taxBefore: previous
                      ? { rate: previous.tax ?? null, type: previous.tax_type ?? null }
                      : null,
                    taxAfter: { rate: Number(item.tax || 0), type: item.tax_type || 'exclusive' },
                    stockBefore: previous?.available_quantity ?? null,
                    stockAfter: Number(item.available_quantity),
                    ...(item.stock_locations && {
                      locationsBefore: require('../helpers/stock-locations').read(previous),
                      locationsAfter: item.stock_locations,
                    }),
                  };
                }),
              }),
            },
          };
        // A later row can invalidate the review without undoing an earlier saved row.
        // Repair only that confirmed journal entry after all barcode checks pass.
        if (
          recoverHistory &&
          (context.expectedCatalog === fingerprint ||
            journal.reviewedFingerprint === context.expectedCatalog)
        )
          await recoverHistory();
        if (context.expectedCatalog !== fingerprint)
          return {
            status: false,
            code: 'stale_catalog_review',
            message: 'The catalog changed. Validate and review the file again.',
          };
      }

      // Ordinary CSV receipts require all identity and catalogue checks before repair.
      const receipts = new Map();
      const pending = [];
      const prepared = new Map();
      // A completed recovery binds the whole file, including rows that were
      // newly inserted on retry. A later sale or edit makes another submission
      // ambiguous. Do not silently skip edited products or reset their stock.
      const snapshot = (records) =>
        require('node:crypto')
          .createHash('sha256')
          .update(
            JSON.stringify([...records].sort((a, b) => String(a._id).localeCompare(String(b._id))))
          )
          .digest('hex');
      // Item checkpoints are replaceable by design. A recovered file must
      // retain its own identity even when a later file updates just one row.
      const fileKey = (key) => 'recovery:' + key;
      const members = ordinary
        ? documentsToInsert.map((item) => fingerprint([item.itemid, item.name]))
        : [];
      const stockKeys = members.map((key, index) =>
        fingerprint([key, accepted[index].available_quantity])
      );
      const archives = new Set();
      let related = false;
      if (existingByRow.size || ordinary) {
        const ids = [...existingByRow.values()].map((item) => item._id);
        const lookup = {
          _id: {
            $in: ordinary
              ? [...ids, digest, fileKey(digest), legacyDigest, fileKey(legacyDigest)]
              : ids,
          },
        };
        // A second interruption can leave a recovered row but no final file
        // receipt. Find its evidence even if the row was deleted or replaced.
        const entries = await ledger
          .find(
            {
              license: licenseObjectId,
              ...(ordinary
                ? {
                    $or: [
                      lookup,
                      { branchId: branchObjectId, members: { $in: members } },
                      { digest: legacyDigest, branchId: branchObjectId, done: { $ne: true } },
                      { digest, branchId: branchObjectId, done: { $ne: true } },
                      { digest, branchId: branchObjectId, recovered: true },
                    ],
                  }
                : lookup),
            },
            options
          )
          .toArray();
        const byId = new Map(entries.map((entry) => [String(entry._id), entry]));
        const completed = byId.get(digest) || byId.get(legacyDigest);
        if (completed) {
          if (
            existingByRow.size !== documentsToInsert.length ||
            completed.snapshot !== snapshot(existingByRow.values())
          )
            return reviewAgain;
          return {
            status: true,
            data: [],
            message:
              'Import already completed. ' +
              existingByRow.size +
              ' unchanged. No items were written.',
          };
        }
        if (ordinary) {
          const guard = byId.get(fileKey(digest)) || byId.get(fileKey(legacyDigest));
          const originalRows = new Set();
          const originalStock = new Set();
          for (const entry of entries) {
            if (entry.members) {
              related = true;
              if (entry !== guard) {
                if (entry.rowVersion !== 2) {
                  // A legacy hash cannot establish equivalence after reordering.
                  // Require review before restoring stock or recreating a member.
                  const legacyMembers = new Set(entry.members);
                  if (
                    accepted.some(
                      (item, i) =>
                        legacyMembers.has(members[i]) &&
                        Number(existingByRow.get(item)?.available_quantity) !==
                          item.available_quantity
                    )
                  )
                    return reviewAgain;
                }
                for (const key of entry.stockKeys || []) originalStock.add(key);
                for (const row of entry.originalRows || []) originalRows.add(row);
              }
            }
            // Preserve evidence from interruptions predating file guards.
            if (entry.recovered && entry.digest !== digest && branchObjectId.equals(entry.branchId))
              archives.add(entry.digest);
          }
          if (guard && !entries.some((entry) => entry.digest === digest && !entry.done))
            return reviewAgain;
          if (
            // A legacy CSV may omit location, or a mixed file may edit
            // another field while carrying the original pre-sale quantity.
            stockKeys.some(
              (key, i) =>
                originalStock.has(key) &&
                Number(existingByRow.get(accepted[i])?.available_quantity) !==
                  accepted[i].available_quantity
            ) ||
            rowKeys.some((key) => originalRows.has(key)) ||
            accepted.some((item) => originalRows.has(fingerprint(item)))
          )
            return reviewAgain;
          const currentIds = new Set(ids.map(String));
          for (const entry of entries) {
            if (entry.digest !== digest && entry.digest !== legacyDigest) continue;
            if (entry.recovered || (!entry.done && !currentIds.has(String(entry._id))))
              return reviewAgain;
          }
        }
        for (const [item, existing] of existingByRow) {
          const entry = byId.get(String(existing._id));
          if (!entry) continue;
          const applied = entry.stamp?.equals?.(existing.last_import_write);
          const same =
            ordinary &&
            (entry.digest === digest || entry.digest === legacyDigest) &&
            branchObjectId.equals(entry.branchId);
          if (entry.done) {
            if (applied && same) receipts.set(item, entry);
            continue;
          }
          // A prepared intent without its stamp never proves an item write.
          if (
            !applied &&
            same &&
            entry.stamp &&
            entry.oldValues &&
            entry.newValues &&
            String(entry.prior ?? '') === String(existing.last_import_write ?? '') &&
            JSON.stringify(signature(existing)) === JSON.stringify(entry.before)
          ) {
            prepared.set(item, entry);
            continue;
          }
          if (!applied || !same || !entry.at || !entry.oldValues || !entry.newValues) {
            return {
              status: false,
              code: 'stale_catalog_review',
              message:
                'An import is unfinished. Review the original CSV and outlet before retrying.',
            };
          }
          pending.push(entry);
          receipts.set(item, entry);
        }
      }
      if (pending.length) archives.add(digest);
      for (const key of archives) {
        await ledger.updateOne(
          { _id: fileKey(key), license: licenseObjectId, branchId: branchObjectId },
          {
            $setOnInsert: {
              members,
              rowVersion: 2,
              stockKeys: key === digest ? stockKeys : [],
              originalRows: key === digest ? rowKeys : [],
            },
          },
          { upsert: true }
        );
      }
      let repaired = 0;
      for (const intent of pending) repaired += await finishHistory(intent._id, intent, true);
      const skipped = [];
      if (pending.length) {
        for (const [item, entry] of receipts) {
          resumed.set(item, { id: entry._id, ordinary: true });
          skipped.push(existingByRow.get(item));
        }
      }

      const branchName = context.branchName || '';
      const userName = context.userName || 'System';
      const userId = context.userId || null;

      const supplierCollection = await this.getCollection('suppliers');
      const categoryCollection = await this.getCollection('categories');
      const taxCollection = await this.getCollection('grouptax');
      const unitCollection = await this.getCollection('unit');

      /* What the file said that could not be used, in the shop's words. A
         cell that vanishes quietly is how somebody spends an afternoon
         typing into a column nothing reads. */
      const importNotes = [];
      /* Lowercased dish name to the id just written, so that a file can pair
         its own new dishes with each other. */
      const writtenByName = new Map();
      const pairingRequests = [];

      for (const [index, items] of documentsToInsert.entries()) {
        if (resumed.has(items)) {
          const checkpoint = resumed.get(items);
          if (!checkpoint.ordinary)
            (checkpoint.before ? updatedIds : insertedIds).push(checkpoint.id);
          writtenByName.set(items.name.toLowerCase(), String(checkpoint.id));
          continue;
        }
        const availableQuantity = items.available_quantity ? Number(items.available_quantity) : 0;
        const barcodeId = (items.barcode_id || '').trim();
        const taxValue = items.tax ? Number(items.tax) : 0;
        const taxType = items.tax_type || 'exclusive';
        const mrpPrice = items.mrp_price ? Number(items.mrp_price) : 0;
        const companyPrice = items.company_price ? Number(items.company_price) : 0;
        const sellingPrice = items.selling_price ? Number(items.selling_price) : 0;

        // Supplier collection
        let supplierDocument = null;
        if (items.supplier_name && String(items.supplier_name).trim() !== '') {
          supplierDocument = await supplierCollection.findOne(
            {
              name: items.supplier_name,
              license: licenseObjectId,
              branch_id: branchObjectId,
            },
            options
          );

          if (!supplierDocument) {
            const insertSupplierData = {
              name: String(items.supplier_name).trim(),
              email: '',
              phone: '',
              address: '',
              country: '',
              state: '',
              city: '',
              gst: '',
              gst_type: '',
              gst_number: '',
              branch_id: branchObjectId,
              branch_name: branchName,
              created_date: now,
              created_by: userName,
              created_by_id: userId,
              updated_date: now,
              updated_by: userName,
              updated_by_id: userId,
              license: licenseObjectId,
            };
            const insertSupplierResult = await supplierCollection.insertOne(
              insertSupplierData,
              options
            );
            supplierDocument = await supplierCollection.findOne(
              {
                _id: insertSupplierResult.insertedId,
                license: licenseObjectId,
                branch_id: branchObjectId,
              },
              options
            );
          }
        }

        const supplierName =
          (supplierDocument && supplierDocument.name) || (items.supplier_name || '').trim();
        const supplierId = supplierDocument ? supplierDocument._id : null;

        // Category collection
        let categoryDocument = null;
        if (items.category_name && String(items.category_name).trim() !== '') {
          categoryDocument = await categoryCollection.findOne(
            {
              name: items.category_name,
              license: licenseObjectId,
              branch_id: branchObjectId,
            },
            options
          );

          if (!categoryDocument) {
            const insertCategoryData = {
              name: String(items.category_name).trim(),
              discount_amount:
                items.discount_amount !== undefined && items.discount_amount !== null
                  ? String(items.discount_amount).trim()
                  : '0',
              discount_percentage: 0,
              description: '',
              image: 'category.svg',
              branch_id: branchObjectId,
              branch_name: branchName,
              created_date: now,
              created_by: userName,
              created_by_id: userId,
              updated_date: now,
              updated_by: userName,
              updated_by_id: userId,
              license: licenseObjectId,
            };
            const insertCategoryResult = await categoryCollection.insertOne(
              insertCategoryData,
              options
            );
            categoryDocument = await categoryCollection.findOne(
              {
                _id: insertCategoryResult.insertedId,
                license: licenseObjectId,
                branch_id: branchObjectId,
              },
              options
            );
          }
        }

        const categoryName =
          (categoryDocument && categoryDocument.name) || (items.category_name || '').trim();
        const categoryId = categoryDocument ? categoryDocument._id : null;

        // Tax collection
        let taxDocuments = null;

        // Detect whether this import row is HSN-based. For HSN items we do
        // not create/attach tax groups - they use HSN codes instead.
        const rawImportHsn =
          items.hsncode !== undefined && items.hsncode !== null
            ? items.hsncode
            : items.hsn_code !== undefined && items.hsn_code !== null
              ? items.hsn_code
              : '';

        const hasHsnForTax =
          rawImportHsn !== undefined &&
          rawImportHsn !== null &&
          String(rawImportHsn).trim() !== '' &&
          String(rawImportHsn).trim() !== '0';

        // Primary tax_name source from CSV. For backward compatibility with
        // legacy exports where merchants sometimes wrote the tax label into
        // the HSN description column while leaving tax_name empty, we also
        // treat a non-empty HSN description as the tax_name **only when**
        // there is no HSN code on the row (i.e. non-HSN items).
        let csvTaxName = '';
        if (
          items.tax_name !== undefined &&
          items.tax_name !== null &&
          String(items.tax_name).trim() !== ''
        ) {
          csvTaxName = String(items.tax_name).trim();
        } else if (!hasHsnForTax) {
          let hsnDescFallback = '';
          if (
            items.hsndescription !== undefined &&
            items.hsndescription !== null &&
            String(items.hsndescription).trim() !== ''
          ) {
            hsnDescFallback = String(items.hsndescription).trim();
          } else if (
            items.hsn_description !== undefined &&
            items.hsn_description !== null &&
            String(items.hsn_description).trim() !== ''
          ) {
            hsnDescFallback = String(items.hsn_description).trim();
          }

          csvTaxName = hsnDescFallback;
        }

        const importTaxName = csvTaxName;

        if (items.tax !== undefined && items.tax !== null && String(items.tax).trim() !== '') {
          // Normalised numeric rate from CSV
          const taxRate = Number(items.tax);

          if (!hasHsnForTax && importTaxName) {
            // Non-HSN item with explicit tax_name from CSV - treat as a
            // tax group name (e.g. "mugrt8").

            // 1) Try existing tax group with this name
            taxDocuments = await taxCollection.findOne(
              {
                branch_id: branchObjectId,
                name: importTaxName,
                tax_group: 'yes',
                license: licenseObjectId,
              },
              options
            );

            if (!taxDocuments) {
              // 2) Ensure a base single-rate tax (tax_group = "no") exists
              //    for this rate. This mirrors how PHP keeps individual
              //    rates and wraps them inside a group.
              let baseTaxDoc = await taxCollection.findOne(
                {
                  branch_id: branchObjectId,
                  rate: taxRate,
                  tax_group: 'no',
                  license: licenseObjectId,
                },
                options
              );

              if (!baseTaxDoc) {
                const baseTaxData = {
                  branch_id: branchObjectId,
                  branch_name: branchName,
                  name: `Tax${taxRate}%`,
                  rate: taxRate,
                  tax_fields: [],
                  tax_group: 'no',
                  created_date: now,
                  created_by: userName,
                  created_by_id: userId,
                  updated_date: now,
                  updated_by: userName,
                  updated_by_id: userId,
                  license: licenseObjectId,
                };
                const insertBaseResult = await taxCollection.insertOne(baseTaxData, options);
                const baseId = insertBaseResult.insertedId;
                const baseTaxField = {
                  tax_id: baseId,
                  tax_name: baseTaxData.name,
                  tax_value: taxRate,
                };
                await taxCollection.updateOne(
                  {
                    _id: baseId,
                    branch_id: branchObjectId,
                    license: licenseObjectId,
                  },
                  { $push: { tax_fields: baseTaxField } },
                  options
                );
                baseTaxDoc = await taxCollection.findOne(
                  {
                    _id: baseId,
                    license: licenseObjectId,
                  },
                  options
                );
              }

              // 3) Create the tax group document that wraps the base tax
              const groupTaxFields = [
                {
                  tax_id: baseTaxDoc._id,
                  tax_name: baseTaxDoc.name,
                  tax_value: taxRate,
                },
              ];

              const groupData = {
                branch_id: branchObjectId,
                branch_name: branchName,
                name: importTaxName,
                rate: taxRate,
                tax_fields: groupTaxFields,
                tax_group: 'yes',
                created_date: now,
                created_by: userName,
                created_by_id: userId,
                updated_date: now,
                updated_by: userName,
                updated_by_id: userId,
                license: licenseObjectId,
              };

              const insertGroupResult = await taxCollection.insertOne(groupData, options);
              taxDocuments = await taxCollection.findOne(
                {
                  _id: insertGroupResult.insertedId,
                  license: licenseObjectId,
                },
                options
              );
            }
          } else {
            // HSN-based item or no explicit tax_name: use simple rate-only
            // tax record (legacy import behaviour).
            taxDocuments = await taxCollection.findOne(
              {
                branch_id: branchObjectId,
                rate: taxRate,
                license: licenseObjectId,
              },
              options
            );

            if (!taxDocuments) {
              const taxData = {
                branch_id: branchObjectId,
                branch_name: branchName,
                name: `Tax${taxRate}%`,
                rate: taxRate,
                tax_fields: [],
                tax_group: 'no',
                created_date: now,
                created_by: userName,
                created_by_id: userId,
                updated_date: now,
                updated_by: userName,
                updated_by_id: userId,
                license: licenseObjectId,
              };
              const insertTaxResult = await taxCollection.insertOne(taxData, options);
              const lastInsertedId = insertTaxResult.insertedId;
              const taxArrayData = {
                tax_id: lastInsertedId,
                tax_name: `Tax${taxRate}%`,
                tax_value: taxRate,
              };
              await taxCollection.updateOne(
                {
                  _id: lastInsertedId,
                  branch_id: branchObjectId,
                  license: licenseObjectId,
                },
                { $push: { tax_fields: taxArrayData } },
                options
              );
              taxDocuments = await taxCollection.findOne(
                {
                  _id: lastInsertedId,
                  license: licenseObjectId,
                },
                options
              );
            }
          }
        }

        const taxFields = (taxDocuments && taxDocuments.tax_fields) || [];
        const taxId = taxDocuments ? taxDocuments._id : null;
        const taxName = taxDocuments ? taxDocuments.name : '';

        // --- Optional HSN / Tax Name from CSV ---
        // HSN code/description and tax_name may be provided as optional
        // columns in the import sheet. Only persist them when real values
        // exist; otherwise keep them effectively empty so exports don't show
        // placeholder values like "0".

        // Prefer CSV column names hsncode / hsndescription, but also accept
        // hsn_code / hsn_description for forward compatibility.
        let rawHsnCode = '';
        if (items.hsncode !== undefined && items.hsncode !== null) {
          rawHsnCode = items.hsncode;
        } else if (items.hsn_code !== undefined && items.hsn_code !== null) {
          rawHsnCode = items.hsn_code;
        }

        const hasHsn =
          rawHsnCode !== undefined &&
          rawHsnCode !== null &&
          String(rawHsnCode).trim() !== '' &&
          String(rawHsnCode).trim() !== '0';

        const resolvedHsnCode = hasHsn ? String(rawHsnCode).trim() : '';

        let resolvedHsnDescription = '';
        if (hasHsn) {
          if (
            items.hsndescription !== undefined &&
            items.hsndescription !== null &&
            String(items.hsndescription).trim() !== ''
          ) {
            resolvedHsnDescription = String(items.hsndescription).trim();
          } else if (
            items.hsn_description !== undefined &&
            items.hsn_description !== null &&
            String(items.hsn_description).trim() !== ''
          ) {
            resolvedHsnDescription = String(items.hsn_description).trim();
          }
        }

        // Tax method: HSN-based when a non-zero HSN code is present,
        // otherwise default/group tax.
        const resolvedTaxMethod = hasHsn ? 'hsn' : 'default';

        // Tax name precedence:
        //  1) Explicit tax_name column from CSV
        //  2) HSN code when provided
        //  3) Group tax name from the tax master (existing behaviour)
        let resolvedTaxName = '';
        if (csvTaxName) {
          resolvedTaxName = csvTaxName;
        } else if (hasHsn && resolvedHsnCode) {
          resolvedTaxName = resolvedHsnCode;
        } else {
          resolvedTaxName = taxName;
        }

        // Unit collection
        let unitDocument = null;
        if (items.unit && String(items.unit).trim() !== '') {
          unitDocument = await unitCollection.findOne(
            {
              value: items.unit,
              license: licenseObjectId,
              branch_id: branchObjectId,
            },
            options
          );

          if (!unitDocument) {
            const insertUnitData = {
              name: String(items.unit).trim(),
              value: String(items.unit).trim(),
              branch_id: branchObjectId,
              branch_name: branchName,
              created_date: now,
              created_by: userName,
              created_by_id: userId,
              updated_date: now,
              updated_by: userName,
              updated_by_id: userId,
              license: licenseObjectId,
            };
            const insertUnitResult = await unitCollection.insertOne(insertUnitData, options);
            unitDocument = await unitCollection.findOne(
              {
                _id: insertUnitResult.insertedId,
                license: licenseObjectId,
                branch_id: branchObjectId,
              },
              options
            );
          }
        }

        const unitId = unitDocument ? unitDocument._id : '';
        const unitName = unitDocument ? unitDocument.value : items.unit || 'qty';

        const insertData = {
          branch_id: branchObjectId,
          license: licenseObjectId,
          branch_name: branchName,
          date: now,
          created_date: now,
          created_by: userName,
          created_by_id: userId,
          creation_origin: itemCreationOrigin.record('item_import', context, now),
        };

        const updateData = {
          branch_access: [
            {
              branch_id: branchObjectId,
              branch_name: branchName,
            },
          ],
          name: String(items.name || '').trim(),
          itemid: String(items.itemid || '').trim(),
          barcode_id: barcodeId,
          supplier_name: supplierName,
          ...(supplierId ? { supplier_id: supplierId } : {}),
          category_name: categoryName,
          ...(categoryId ? { category_id: categoryId } : {}),
          discount_amount:
            items.discount_amount !== undefined && items.discount_amount !== null
              ? Number(items.discount_amount)
              : 0,
          discount_percentage:
            items.discount_percentage !== undefined && items.discount_percentage !== null
              ? Number(items.discount_percentage)
              : 0,
          hsncode: resolvedHsnCode,
          hsndescription: resolvedHsnDescription,
          tax_method: resolvedTaxMethod,
          tax_name: resolvedTaxName,
          tax_id: taxId,
          tax: taxValue,
          tax_type: taxType,
          tax_fields: taxFields,
          mrp_price: mrpPrice,
          company_price: companyPrice,
          selling_price: sellingPrice,
          available_quantity: availableQuantity,
          image: DEFAULTS.IMAGE,
          multi_image: [],
          item_status: ITEM_STATUS.REGULAR,
          sort_order:
            items.sort_order !== undefined && items.sort_order !== ''
              ? Number(items.sort_order)
              : 999999,
          description: '',
          track_inventory: true,
          ecommerce: false,
          negative_stock: false,
          updated_date: now,
          updated_by: userName,
          updated_by_id: userId,
          license: licenseObjectId,
          unit_id: unitId,
          unit: unitName,
        };

        /*
         * WHAT THE FILE SAYS ABOUT THE DISH, as opposed to about its price.
         *
         * Owner: "you need to fill the details of menu. description and
         * nutrition, veg or non veg, other all details needs to be filled one
         * by one."
         *
         * `dish.fields` holds ONLY the columns this particular file carries,
         * which is the whole reason this is a spread and not a list: the
         * eighteen-column export has none of them, so an ordinary re-import
         * writes none of them and a description somebody typed survives. See
         * utils/dish-columns, which also holds the rules - an import may not
         * write anything the item form would have refused.
         */
        const dish = dishColumns.fromRow(items);
        for (const note of dish.notes) importNotes.push(`${updateData.name}: ${note}`);

        const matched = existingByRow.get(items);

        Object.assign(updateData, dish.fields);
        if (items.stock_locations) updateData.stock_locations = items.stock_locations;
        /* Per nutrient, not per dish: a file with only a calories column
           leaves the protein figure alone. */
        const carriedNutrition = dishColumns.mergeNutrition(
          (matched && matched.nutrition) || {},
          dish.nutrition
        );
        if (carriedNutrition) updateData.nutrition = carriedNutrition;

        let writtenId = null;
        if (matched) {
          /* Update only the columns the CSV carries. Deliberately excluded:
             image/multi_image (the export has no image column, so a CSV can
             never carry one - overwriting them is exactly the bug), the
             created_* provenance, and the behaviour flags (track_inventory,
             item_status, ecommerce, negative_stock) which the CSV does not
             include and must not be reset to their insert-time defaults.

             The dish detail spread in at the end is that same rule read the
             other way round. It is a spread rather than a list of names
             because the list is decided by the FILE: a description is
             rewritten when the file has a description column, and left
             exactly as it was when it does not. */
          const setFields = {
            name: updateData.name,
            itemid: updateData.itemid,
            barcode_id: updateData.barcode_id,
            supplier_name: updateData.supplier_name,
            ...(updateData.supplier_id ? { supplier_id: updateData.supplier_id } : {}),
            category_name: updateData.category_name,
            ...(updateData.category_id ? { category_id: updateData.category_id } : {}),
            hsncode: updateData.hsncode,
            hsndescription: updateData.hsndescription,
            tax_method: updateData.tax_method,
            tax_name: updateData.tax_name,
            tax_id: updateData.tax_id,
            tax: updateData.tax,
            tax_type: updateData.tax_type,
            tax_fields: updateData.tax_fields,
            selling_price: updateData.selling_price,
            available_quantity: updateData.available_quantity,
            sort_order: updateData.sort_order,
            unit_id: updateData.unit_id,
            unit: updateData.unit,
            ...dish.fields,
            ...(items.stock_locations ? { stock_locations: items.stock_locations } : {}),
            ...(carriedNutrition ? { nutrition: carriedNutrition } : {}),
            updated_date: now,
            updated_by: userName,
            updated_by_id: userId,
          };
          for (const field of optionalNumbers) {
            if (Object.hasOwn(items, field)) setFields[field] = updateData[field];
          }
          // A checkout can change stock after preview validation, even while
          // the catalogue write lock is held. Compare at the actual write.
          const expected = context.expectedCatalog
            ? {
                license: licenseObjectId,
                itemid: matched.itemid,
                name: matched.name,
                available_quantity: matched.available_quantity ?? null,
                selling_price: matched.selling_price ?? null,
                tax: matched.tax ?? null,
                tax_type: matched.tax_type ?? null,
                updated_date: matched.updated_date ?? null,
                ...(items.stock_locations && { stock_locations: matched.stock_locations ?? null }),
                $and: [
                  {
                    $or: [
                      { 'branch_access.branch_id': branchObjectId },
                      { branch_id: branchObjectId },
                    ],
                  },
                ],
              }
            : {};
          const write = await journal?.prepare(index, signature(matched), {
            oldValues: tracked(matched),
            newValues: tracked(setFields),
          });
          if (write) {
            setFields.last_import_write = write.stamp;
            expected.last_import_write = { $ne: write.stamp };
          }
          const intent =
            prepared.get(items) ||
            (ordinary && {
              license: licenseObjectId,
              prior: matched.last_import_write ?? null,
              before: signature(matched),
              branchId: branchObjectId,
              digest,
              stamp: new ObjectId(),
              at: now,
              name: setFields.name,
              userId,
              userName,
              oldValues: tracked(matched),
              newValues: tracked(setFields),
            });
          if (intent) {
            if (!prepared.has(items)) {
              // The write lock is process-local. Never replace an unfinished
              // intent from another worker, even if its item still looks old.
              await ledger.replaceOne(
                { _id: matched._id, license: licenseObjectId, done: true },
                intent,
                { upsert: true }
              );
            } else if (JSON.stringify(intent.newValues) !== JSON.stringify(tracked(setFields))) {
              throw new Error('The resolved item changed. Review the file again.');
            }
            setFields.last_import_write = intent.stamp;
            expected.last_import_write = intent.prior;
            Object.assign(expected, {
              license: licenseObjectId,
              updated_date: matched.updated_date ?? null,
              selling_price: matched.selling_price ?? null,
              available_quantity: matched.available_quantity ?? null,
            });
          }
          const itemWrite = await collection.updateOne(
            {
              _id: matched._id,
              ...expected,
              ...sellingPriceHold.writable(setFields.selling_price),
            },
            { $set: setFields },
            options
          );
          if (!itemWrite.matchedCount) {
            if (intent) {
              // A concurrent resume may already have applied this stamp.
              const current = await collection.findOne({
                _id: matched._id,
                license: licenseObjectId,
              });
              if (current && !intent.stamp.equals(current.last_import_write)) {
                await ledger.deleteOne({
                  _id: matched._id,
                  stamp: intent.stamp,
                  done: { $ne: true },
                });
              }
              throw new Error('The item changed. Review the file again.');
            }
            if (context.expectedCatalog) {
              const written = insertedIds.length + updatedIds.length;
              if (options.session)
                throw Object.assign(new Error('The catalog changed. Review the file again.'), {
                  statusCode: 409,
                });
              return {
                status: false,
                code: 'stale_catalog_review',
                message:
                  'The catalog changed during import. ' +
                  (written
                    ? 'Products already saved: ' +
                      written +
                      '. Check Items and review the remaining rows.'
                    : 'No products were saved. Check Items and review the file again.'),
              };
            }
            importNotes.push(`${updateData.name}: ${sellingPriceHold.message}`);
            continue;
          }
          updatedIds.push(matched._id);
          writtenId = matched._id;
          // A re-import that changed any tracked field is history like any other.
          if (intent) await finishHistory(matched._id, intent, false);
          else
            await this.logItemChanges(
              { _id: matched._id, name: setFields.name, branch_id: branchObjectId },
              matched,
              setFields,
              { userName, userId },
              'Import',
              options.session,
              write && { importStamp: write.stamp, at: write.at }
            );
        } else {
          const itemDocument = { ...insertData, ...updateData };
          const write = await journal?.prepare(index, null, null);
          if (write) {
            itemDocument._id = write.id;
            itemDocument.last_import_write = write.stamp;
          }
          const insertOneResult = await collection.insertOne(itemDocument, options);
          insertedIds.push(insertOneResult.insertedId);
          writtenId = insertOneResult.insertedId;
        }

        /* The name another row's pairing may be referring to. */
        if (updateData.name) writtenByName.set(updateData.name.toLowerCase(), String(writtenId));
        if (dish.pairings) {
          pairingRequests.push({ id: writtenId, name: updateData.name, names: dish.pairings });
        }
      }

      await this._resolveImportedPairings(pairingRequests, writtenByName, importNotes, {
        collection,
        branchObjectId,
        licenseObjectId,
        options,
      });

      if (insertedIds.length || updatedIds.length || skipped.length) {
        if (insertedIds.length || updatedIds.length)
          await require('../services/catalogue-sharing').automatic([...insertedIds, ...updatedIds]);
        const touched = await collection
          .find(
            { _id: { $in: [...insertedIds, ...updatedIds] }, license: licenseObjectId },
            options
          )
          .toArray();
        const parts = [];
        if (insertedIds.length) parts.push(`${insertedIds.length} added`);
        if (updatedIds.length) parts.push(`${updatedIds.length} updated`);
        if (skipped.length || related || archives.size) {
          if (skipped.length + touched.length !== documentsToInsert.length)
            throw new Error('Recovery incomplete. Review the items before continuing.');
          await ledger.insertOne({
            _id: digest,
            license: licenseObjectId,
            branchId: branchObjectId,
            snapshot: snapshot([...skipped, ...touched]),
          });
        }
        if (skipped.length) {
          parts.push(skipped.length + ' previously saved');
          if (repaired)
            parts.push(repaired + (repaired === 1 ? ' history repair' : ' history repairs'));
        }
        return {
          status: true,
          data: touched.map((record) => {
            const item = { ...record };
            delete item.last_import_write;
            return BaseModel.simplifyFields(item);
          }),
          message: `Import complete: ${parts.join(', ')}${this._importNotesSuffix(importNotes)}`,
        };
      }

      return {
        status: false,
        data: null,
        message: 'No rows to import',
      };
    } catch (error) {
      if (options.session || journal) throw error;
      console.error('Error in ItemRepository.importItems:', error);
      const progress =
        insertedIds.length || updatedIds.length
          ? `${insertedIds.length} items added and ${updatedIds.length} updated before the failure. Review these items before retrying. `
          : '';
      return { status: false, data: null, message: progress + error.message };
    }
  }

  /**
   * PAIRINGS ARE WRITTEN LAST, BECAUSE A FILE PAIRS BY NAME.
   *
   * Owner: "cross selling also do that. example chickent briyani link to
   * chicken 65 or mojito or coke."
   *
   * Nobody types an ObjectId into a spreadsheet, so a file says "Chicken 65"
   * and the id is looked up here. It has to run after every row has been
   * written, or a menu imported in one go could not pair its own dishes with
   * each other - which is the normal case, since the file IS the menu.
   *
   * A name the file itself carries matches whatever the case, because a file
   * and a menu get typed by different people on different days. A name that is
   * on the menu but not in the file is looked up once, as an anchored
   * case-insensitive exact match built through safe-search, so a dish called
   * "Chicken 65 (Boneless)" is a name and not a pattern.
   *
   * A name that is nowhere is REPORTED, never guessed at. The same three rules
   * the item form applies still apply here - no dish pairs with itself, no
   * pairing is listed twice, and six is the cap - because an import may not
   * write what the form would have refused.
   *
   * @param {Array} requests  {id, name, names} per row that carried the column
   * @param {Map} writtenByName  lowercased name to id, for this file's own rows
   * @param {Array} notes  appended to, in the shop's words
   */
  async _resolveImportedPairings(requests, writtenByName, notes, ctx) {
    if (!Array.isArray(requests) || !requests.length) return;
    const { collection, branchObjectId, licenseObjectId, options = {} } = ctx;

    const wanted = [];
    for (const req of requests) {
      for (const name of req.names) {
        const key = String(name).toLowerCase();
        if (!writtenByName.has(key) && !wanted.includes(name)) wanted.push(name);
      }
    }

    /* One query, bounded. A file naming two hundred dishes it did not also
       carry is not a menu, and a query built from an unbounded list of
       patterns is a way to hold the database open. */
    if (wanted.length) {
      const patterns = wanted
        .slice(0, 200)
        .map((name) => new RegExp('^' + searchPattern(name) + '$', 'i'));
      const found = await collection
        .find(
          {
            name: { $in: patterns },
            license: licenseObjectId,
            $or: [{ 'branch_access.branch_id': branchObjectId }, { branch_id: branchObjectId }],
          },
          { projection: { name: 1 }, ...options }
        )
        .toArray();
      for (const doc of found || []) {
        const key = String((doc && doc.name) || '').toLowerCase();
        if (key && !writtenByName.has(key)) writtenByName.set(key, String(doc._id));
      }
    }

    for (const req of requests) {
      const ids = [];
      for (const name of req.names) {
        const id = writtenByName.get(String(name).toLowerCase());
        if (!id) {
          notes.push(`${req.name}: "${name}" is not a dish here, so it was not paired`);
          continue;
        }
        if (id === String(req.id) || ids.includes(id)) continue;
        ids.push(id);
      }
      await collection.updateOne(
        { _id: req.id, license: licenseObjectId },
        { $set: { goes_with: ids.slice(0, 6) } },
        options
      );
    }
  }

  /**
   * What the import could not use, said at the end of the message it already
   * shows.
   *
   * In the message rather than beside it because the import result is an array
   * of rows the screen renders as a table, and a second shape reaching a
   * screen that does not read it is the same as saying nothing. Three, then a
   * count: a shop that mistyped one column produces one note per row, and a
   * hundred of them is not a message, it is a wall.
   *
   * @param {string[]} notes
   * @returns {string} a suffix, or the empty string
   */
  _importNotesSuffix(notes) {
    const said = Array.isArray(notes) ? notes.filter(Boolean) : [];
    if (!said.length) return '';
    const shown = said.slice(0, 3).join('; ');
    const rest = said.length - 3;
    return rest > 0 ? `. ${shown}; and ${rest} more` : `. ${shown}`;
  }

  /**
   * Build the Mongo filter for an export.
   *
   * `selection` is either the legacy array of selected row ids, or an options
   * object. When `{ all: true }` is passed we export every item the caller can
   * see - the same branch + licence scope the item list itself uses - honouring
   * an optional category and search so "select all N" matches exactly what the
   * filtered list showed, not just the 100 rows on the current page.
   */
  /*
   * Every item in the catalogue, grouped into families, without holding the
   * catalogue in memory.
   *
   * The export has to group variants together, and the obvious way to do that
   * is to read everything and bucket it. This repository has already paid for
   * that once: the catalogue copy called .toArray() and then built a second
   * full array of the same rows, so two copies of a shop's entire item list
   * were resident at once, on a process shared with every other shop.
   *
   * Sorting by variant_group_id means a family arrives contiguously, so the
   * grouping can be done as the cursor advances - one family resident at a
   * time. The caller gets each family as it completes and decides what to do
   * with it.
   *
   * The sort is the load-bearing part. Without it a family is scattered
   * through the stream and the "flush when the id changes" rule silently emits
   * the same family several times, each with some of its variants.
   */
  async streamCatalogue({ branchId, licenseId }, onGroup) {
    const collection = await this.getCollection(this.collectionName);

    const filter = {
      'branch_access.branch_id': this.toObjectId(branchId),
      license: this.toObjectId(licenseId),
    };

    const cursor = collection.find(filter).sort({ variant_group_id: 1, _id: 1 });

    let current = null;
    let pending = [];
    let count = 0;

    const flush = async () => {
      if (!pending.length) return;
      await onGroup(pending);
      count += pending.length;
      pending = [];
    };

    for await (const row of cursor) {
      const gid = row.variant_group_id ? String(row.variant_group_id) : '';
      /* Items with no family are each their own group, so an empty id must not
         collapse them all into one enormous "family". */
      if (!gid || gid !== current) {
        await flush();
        current = gid || null;
      }
      pending.push(row);
      if (!gid) await flush();
    }
    await flush();

    return count;
  }

  _buildExportFilter(selection, context = {}) {
    const licenseId = context.licenseId || null;
    const licenseClause = licenseId
      ? { license: ObjectId.isValid(licenseId) ? new ObjectId(licenseId) : licenseId }
      : null;

    const opts = Array.isArray(selection) ? { ids: selection } : selection || {};

    if (!opts.all) {
      const ids = Array.isArray(opts.ids) ? opts.ids : [];
      if (ids.length === 0) return null;
      const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
      const filter = { _id: { $in: objectIds } };
      if (licenseClause) Object.assign(filter, licenseClause);
      return filter;
    }

    // "Select all N" mirrors the item list exactly: the client sends the same
    // `filters` object the list uses, we run it through the same sanitiser and
    // force the same branch + licence scope, so the export is precisely the set
    // of rows the filtered list was showing - no more, no less.
    const clientFilters = this.assignFilterObjects(
      { ...(opts.filters || {}) },
      LegacyItemModel.fields
    );
    for (const key of [
      'branch_id',
      'branchId',
      'branch_name',
      'branch_access',
      'branch_access.branch_id',
      'license',
      'license_id',
      'licenseId',
    ]) {
      delete clientFilters[key];
    }

    // A category picked in the export dialog, when the list itself was not
    // already filtered by one.
    if (opts.categoryId && ObjectId.isValid(opts.categoryId) && !clientFilters.category_id) {
      clientFilters.category_id = new ObjectId(opts.categoryId);
    }

    const filter = { ...clientFilters };

    const branchId = context.branchId || null;
    if (branchId && ObjectId.isValid(branchId)) {
      filter['branch_access.branch_id'] = new ObjectId(branchId);
    }
    if (licenseClause) filter.license = licenseClause.license;

    return filter;
  }

  _normalizeExportRow(i) {
    const doc = BaseModel.simplifyFields(i);

    // Normalise HSN-related fields for export so that rows without a
    // real HSN code don't show placeholder values like 0.
    const rawHsn = doc.hsncode;
    const hsnStr = rawHsn === undefined || rawHsn === null ? '' : String(rawHsn).trim();

    if (!hsnStr || hsnStr === '0') {
      // No real HSN value: keep both cells empty.
      doc.hsncode = '';
      doc.hsndescription = '';
    } else {
      // Real HSN present: export the trimmed code, and ensure
      // description is at least an empty string.
      doc.hsncode = hsnStr;
      if (doc.hsndescription === undefined || doc.hsndescription === null) {
        doc.hsndescription = '';
      } else {
        doc.hsndescription = String(doc.hsndescription).trim();
      }

      // For HSN-based tax rows, we do not want to export any tax_name.
      // The business rule is: when HSN code is present, the CSV should
      // only carry HSN Code and HSN Description, and the Tax Name
      // column must be empty.
      doc.tax_name = '';
    }

    // Ensure tax_name is only exported when it has a real value,
    // but only for NON-HSN rows. For HSN rows, doc.tax_name has
    // already been forced to "" above.
    if (!hsnStr || hsnStr === '0') {
      let taxNameStr =
        doc.tax_name === undefined || doc.tax_name === null ? '' : String(doc.tax_name).trim();

      if (!taxNameStr || taxNameStr === '0') {
        taxNameStr = '';
      }

      doc.tax_name = taxNameStr;
    }

    return doc;
  }

  async exportItems(selection, context = {}) {
    try {
      const filter = this._buildExportFilter(selection, context);
      if (!filter) {
        return { status: false, data: null, message: 'No IDs provided' };
      }

      const collection = await this.getCollection(this.collectionName);

      const items = await collection
        .find(filter, {
          projection: {
            _id: 0,
            name: 1,
            itemid: 1,
            barcode_id: 1,
            category_name: 1,
            supplier_name: 1,
            discount_amount: 1,
            discount_percentage: 1,
            hsncode: 1,
            hsndescription: 1,
            tax_name: 1,
            tax: 1,
            tax_type: 1,
            mrp_price: 1,
            company_price: 1,
            selling_price: 1,
            available_quantity: 1,
            unit: 1,
            selling_units: 1,
            stock_locations: 1,
            sort_order: 1,
          },
        })
        .sort({ _id: -1 })
        .toArray();

      return {
        status: true,
        data: items.map((i) => this._normalizeExportRow(i)),
        message: 'Item Data Exported',
      };
    } catch (error) {
      console.error('Error in ItemRepository.exportItems:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getDataChanges(module, from) {
    // Mirror ItemModel.getDataChanges: delegate to BaseModel.getAllDataChanges
    // for the items collection using the legacy field metadata.
    return BaseModel.getAllDataChanges(
      Item.LegacyItemModel.collectionName,
      module,
      from,
      BaseModel.getSelectFields(LegacyItemModel.fields, true)
    );
  }

  /**
   * Get category items report
   * PHP: item_model.php -> categoryItemsReportPage()
   */
  async getCategoryItemsReport(params) {
    try {
      const { branchIds, startingDate, endingDate, categoryId, page = 1, limit = 5 } = params;

      const itemsCollection = await this.getCollection(this.collectionName);

      // Parse dates using BaseModel helper methods
      const fromDate = BaseModel.startingDate(startingDate, BaseModel.currentTimeZone);
      const toDate = BaseModel.endingDate(endingDate, BaseModel.currentTimeZone);

      // Convert branch IDs to ObjectIds
      const branchObjectIds = branchIds.map((id) => new ObjectId(id));

      // Build filters
      const filters = {
        $and: [
          { 'branch_access.branch_id': { $in: branchObjectIds } },
          { updated_date: { $gte: fromDate, $lte: toDate } },
        ],
      };

      // Only filter by license if it's available
      if (BaseModel.license) {
        filters.$and[1].license = BaseModel.license;
      }

      // Add category filter if provided
      if (categoryId && categoryId !== '') {
        filters.category_id = new ObjectId(categoryId);
      }

      // Calculate skip for pagination
      const skip = Math.max(0, (page - 1) * limit);

      // Aggregate items by category
      const salesList = await itemsCollection
        .aggregate([
          { $match: filters },
          {
            $group: {
              _id: { category_id: '$category_id', category_name: '$category_name' },
              selling_price: { $sum: '$selling_price' },
              item_count: { $sum: 1 },
            },
          },
          { $sort: { selling_price: -1 } },
          { $skip: skip },
          { $limit: limit },
        ])
        .toArray();

      // Count total documents with same filters
      const salesCountList = await itemsCollection
        .aggregate([
          { $match: filters },
          {
            $group: {
              _id: { category_id: '$category_id', category_name: '$category_name' },
              selling_price: { $sum: '$selling_price' },
              item_count: { $sum: 1 },
            },
          },
        ])
        .toArray();

      const total = salesCountList.length;

      // Format sales data
      const salesValues = salesList.map((doc) => ({
        category_id: doc._id.category_id?.toString() || '',
        category_name: doc._id.category_name || '',
        selling_price: doc.selling_price || 0,
        item_count: doc.item_count || 0,
      }));

      return {
        status: true,
        data: {
          total,
          current_page: page,
          total_pages: Math.ceil(total / limit),
          per_page: limit,
          list: salesValues,
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in ItemRepository.getCategoryItemsReport:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /**
   * Update available stock quantity for a single item
   * Delegates to legacy updateStock on ItemModel to keep business
   * behaviour identical while routing access through the repository.
   *
   * @param {string|ObjectId} itemId
   * @param {number} quantityChange - Positive or negative delta
   */
  /**
   * @param {string|ObjectId} itemId
   * @param {number} quantityChange
   * @param {object} [options]
   * @param {string} [options.reason] why the stock moved - see sync/outbox REASONS
   */
  async updateStock(itemId, quantityChange, options = {}) {
    const collection = await this.getCollection(this.collectionName);
    const objectId = this.toObjectId(itemId);

    // Keep the update atomic. Missing inventory starts at zero, while corrupt
    // balances must not be silently replaced by a new opening quantity.
    const result = await collection.updateOne(
      {
        _id: objectId,
        $or: [
          { available_quantity: { $exists: false } },
          { $expr: { $isNumber: '$available_quantity' } },
        ],
      },
      [
        {
          $set: {
            updated_date: new Date(),
            available_quantity: require('../helpers/selling-units').stockBalanceExpression(
              { $ifNull: ['$available_quantity', 0] },
              quantityChange
            ),
          },
        },
      ]
    );
    if (result.matchedCount === 0) throw new Error('Item missing or invalid inventory balance.');

    /*
     * Mark the row for priority sync, after the write and never before.
     *
     * Every stock-changing path in the product - sale, return, cancellation,
     * receiving, adjustment - reaches this method or deductStockIfAvailable
     * below, which is what makes two hooks enough to cover all of them.
     *
     * Awaited but never able to throw: the outbox swallows its own errors, so a
     * shop can still trade if it is unwritable. The periodic scan remains the
     * mechanism of record; this only makes the change arrive sooner.
     */
    await require('../sync/outbox').enqueueInventory(objectId, options.reason);

    return result;
  }

  // A checkout recovery must match the original debit on this item. Mark
  // that debit released in the same update that restores its quantity.
  static async recoverCreditStock(db, scope, owner, reservations, checkpoint) {
    if (!(owner instanceof ObjectId) || !Array.isArray(reservations) || !reservations.length)
      return false;
    const items = db.collection('items');
    const options = {
      projection: { _id: 1 },
      readPreference: 'primary',
      readConcern: { level: 'majority' },
    };
    const seen = new Set();
    for (const { itemId, quantity } of reservations) {
      if (
        !(itemId instanceof ObjectId) ||
        seen.has(String(itemId)) ||
        !Number.isFinite(quantity) ||
        quantity <= 0
      )
        return false;
      seen.add(String(itemId));
      const identity = { ...scope, _id: itemId, $expr: { $isNumber: '$available_quantity' } };
      const proof = { id: owner, quantity };
      const filter = { ...identity, stock_deduction_proofs: { $elemMatch: proof } };
      if (!(await items.findOne(filter, options))) return false;
    }
    if (!checkpoint) return true;
    for (const { itemId, quantity } of reservations) {
      const proof = { id: owner, quantity };
      const identity = { ...scope, _id: itemId };
      const result = await items
        .updateOne(
          {
            ...identity,
            $expr: { $isNumber: '$available_quantity' },
            stock_deduction_proofs: { $elemMatch: { ...proof, released: { $exists: false } } },
          },
          [
            {
              $set: {
                available_quantity: require('../helpers/selling-units').stockBalanceExpression(
                  '$available_quantity',
                  quantity
                ),
                stock_deduction_proofs: {
                  $map: {
                    input: '$stock_deduction_proofs',
                    as: 'entry',
                    in: {
                      $cond: [
                        { $eq: ['$$entry.id', owner] },
                        { $mergeObjects: ['$$entry', { released: true }] },
                        '$$entry',
                      ],
                    },
                  },
                },
              },
            },
          ]
        )
        .catch(() => null);
      // If the reply was lost, the marker must prove the restoration on the
      // primary. Never add stock a second time to resolve an uncertain reply.
      if (
        result?.modifiedCount !== 1 &&
        !(await items.findOne(
          {
            ...identity,
            stock_deduction_proofs: { $elemMatch: { ...proof, released: true } },
          },
          options
        ))
      )
        throw new Error('Credit reservation recovery incomplete');
      await require('../sync/outbox').enqueueInventory(itemId, 'sale_inventory');
      // Record progress only after this exact debit has a verified release.
      if (!(await checkpoint())) return false;
    }
    return true;
  }

  /**
   * Atomically deduct stock only when the requested quantity is available.
   * This prevents two billing counters from both passing a stale read check.
   */
  async deductStockIfAvailable(itemId, quantity, checkoutScope) {
    const collection = await this.getCollection(this.collectionName);
    const objectId = this.toObjectId(itemId);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) return null;

    // Older imports can store decimal stock as text. Evaluate the current
    // balance inside the atomic reservation, preserving numeric BSON types.
    const balance = {
      $cond: [
        { $isNumber: '$available_quantity' },
        '$available_quantity',
        {
          $cond: [
            { $eq: [{ $type: '$available_quantity' }, 'string'] },
            {
              $let: {
                vars: { text: { $trim: { input: '$available_quantity' } } },
                in: {
                  $cond: [
                    { $regexMatch: { input: '$$text', regex: /^(?:\d+(?:\.\d*)?|\.\d+)$/ } },
                    { $convert: { input: '$$text', to: 'double', onError: null } },
                    null,
                  ],
                },
              },
            },
            null,
          ],
        },
      ],
    };
    const closing = require('../helpers/selling-units').stockBalanceExpression(balance, -qty);
    const marker = checkoutScope ? checkoutScope.reservationId || new ObjectId() : null;
    const identity = marker
      ? { _id: objectId, license: checkoutScope.license, branch_id: checkoutScope.branch_id }
      : { _id: objectId };
    const fields = { available_quantity: closing, updated_date: new Date() };
    if (marker) {
      // Keep a bounded set of recent writes so an overlapping checkout cannot
      // hide this attempt's closing balance. Never infer it from current stock.
      fields.stock_deduction_proofs = {
        $slice: [
          {
            $concatArrays: [
              { $ifNull: ['$stock_deduction_proofs', []] },
              [{ id: marker, quantity: qty, closing }],
            ],
          },
          -8,
        ],
      };
    }
    const filter = {
      ...identity,
      $expr: {
        $let: {
          vars: { stock: balance },
          in: {
            $and: [{ $gte: ['$$stock', qty] }, { $lte: ['$$stock', Number.MAX_SAFE_INTEGER] }],
          },
        },
      },
      track_inventory: { $in: [true, 'true'] },
      negative_stock: { $ne: true },
    };
    let deducted;
    try {
      const result = await collection.findOneAndUpdate(filter, [{ $set: fields }], {
        returnDocument: 'after',
      });
      deducted = result?.value || result || null;
    } catch (error) {
      if (!marker) throw error;
      // Read from the primary only after a lost reply. Never issue a second
      // decrement, even if the original request is still in flight.
      const proof = await collection.findOne(
        {
          ...identity,
          stock_deduction_proofs: { $elemMatch: { id: marker, quantity: qty } },
        },
        {
          projection: { 'stock_deduction_proofs.$': 1 },
          readPreference: 'primary',
          readConcern: { level: 'majority' },
        }
      );
      const write = proof?.stock_deduction_proofs?.[0];
      if (
        !marker.equals(write?.id) ||
        write.quantity !== qty ||
        !Number.isFinite(Number(write.closing)) ||
        write.closing == null
      )
        throw error;
      deducted = { _id: objectId, available_quantity: write.closing };
    }
    /* Only when stock actually moved. The filter above can match nothing -
       insufficient stock, or an item that does not track it - and marking a row
       that did not change would push an unchanged document for no reason. */
    if (deducted) {
      await require('../sync/outbox').enqueueInventory(objectId, 'sale_inventory');
    }
    return deducted;
  }

  /**
   * Update the primary quantity field for a single item.
   *
   * This is used by Node-native Sale flows that rely on the
   * Mongoose Sale.items[] structure and the SALE_STATUS flag,
   * mirroring the direct Item.findByIdAndUpdate($inc: { quantity })
   * call that previously lived inside the Sale post-save hook.
   *
   * @param {string|ObjectId} itemId
   * @param {number} quantityChange - Positive or negative delta
   */
  async updateQuantity(itemId, quantityChange) {
    const collection = await this.getCollection(this.collectionName);
    const objectId = this.toObjectId(itemId);

    const delta = typeof quantityChange === 'number' ? quantityChange : Number(quantityChange) || 0;

    return collection.updateOne(
      { _id: objectId },
      { $inc: { quantity: delta }, $set: { updated_date: new Date() } }
    );
  }

  /**
   * Undo one confirmed reservation after a rejected checkout. The marker
   * changes atomically with the balance. Both attempts use the same previous
   * marker, so a delayed first write and its retry cannot both add stock.
   */
  async restoreReservation(itemId, quantity) {
    const collection = await this.getCollection(this.collectionName);
    const _id = this.toObjectId(itemId);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Invalid reservation amount.');
    const marker = new ObjectId();
    const read = () =>
      collection.findOne(
        { _id },
        {
          projection: { stock_release_id: 1 },
          readPreference: 'primary',
        }
      );
    const opening = await read();
    if (!opening) return false;
    const finish = async () => {
      await require('../sync/outbox').enqueueInventory(_id, 'sale_inventory');
      return true;
    };
    let previous = opening.stock_release_id;
    if (previous !== undefined && !(previous instanceof ObjectId)) return false;
    const filter = {
      _id,
      stock_release_id: previous === undefined ? { $exists: false } : previous,
      $expr: { $isNumber: '$available_quantity' },
    };
    const update = [
      {
        $set: {
          stock_release_id: marker,
          available_quantity: require('../helpers/selling-units').stockBalanceExpression(
            '$available_quantity',
            quantity
          ),
        },
      },
    ];
    let ambiguous = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await collection.updateOne(filter, update);
        if (result.modifiedCount === 1) return finish();
        if (result.matchedCount !== 0) return false;
      } catch (error) {
        ambiguous = true;
        // The server may have committed even though no reply arrived.
        if (attempt) console.error('Stock release acknowledgement failed', _id, error);
      }
      const current = await read();
      if (!current) return false;
      if (marker.equals(current.stock_release_id)) return finish();
      if (!ambiguous && current.stock_release_id instanceof ObjectId) {
        // A confirmed non-match made no change. Another checkout released first.
        previous = current.stock_release_id;
        filter.stock_release_id = previous;
        continue;
      }
      // A different restoration intervened. Never rebase an ambiguous
      // write onto a new marker, even if the quantity looks unchanged.
      if (
        previous
          ? !previous.equals(current.stock_release_id)
          : current.stock_release_id !== undefined
      )
        return false;
    }
    return false;
  }

  /**
   * Find a single item by its ID using the legacy BaseModel helpers so
   * license scoping remains consistent with other legacy calls.
   *
   * @param {string|ObjectId} id
   */
  async findItemById(id) {
    return this.findOne({ _id: this.toObjectId(id) });
  }
}

module.exports = ItemRepository;
