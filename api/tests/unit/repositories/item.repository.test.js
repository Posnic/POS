'use strict';

/**
 * Unit tests for src/repositories/item.repository.js
 * File: 3538 lines, CLASS export, extends BaseModel, super("items")
 * Uses MongoDB native driver, Mongoose Branch model, StockLogsRepository
 * 34 methods — mix of rethrow and try-catch error strategies
 */

jest.mock('../../../src/constants/items.constants', () => ({
  DEFAULTS: { IMAGE: 'item.svg' },
  ITEM_STATUS: { REGULAR: 'regular', INSTANT: 'instant' },
  SUCCESS_MESSAGES: { ITEM_CREATED: 'Created', ITEM_UPDATED: 'Updated' },
  ERROR_MESSAGES: {
    ITEM_NOT_FOUND: 'Not found',
    BRANCH_LICENSE_REQUIRED: 'Required',
    BARCODE_EXISTS: 'Barcode exists',
  },
}));

jest.mock('mongodb', () => {
  const m = jest.fn((id) => ({ toString: () => id, toHexString: () => id }));
  m.isValid = jest.fn(() => true);
  return { ObjectId: m };
});

jest.mock('../../../src/models/item.model', () => ({
  LegacyItemModel: { fields: { name: {}, price: {} }, collectionName: 'items' },
}));

jest.mock('../../../src/models/branch.model', () => ({
  findById: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
  findOne: jest.fn().mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue({ branch_name: 'Main Branch' }),
    }),
  }),
}));

jest.mock(
  '../../../src/repositories/stock-log.repository',
  () =>
    class {
      createStockLog() {
        return Promise.resolve({ status: true });
      }
      updateItemNameInStockLogs() {
        return Promise.resolve();
      }
    }
);

let MockBaseModel;
jest.mock('../../../src/models/base.model', () => {
  function MockBaseModel(c) {
    this.collectionName = c;
  }
  MockBaseModel.prototype.getCollection = jest.fn();
  MockBaseModel.prototype.toObjectId = jest.fn((id) => id);
  MockBaseModel.prototype.findOne = jest.fn(async function (query) {
    const collection = await this.getCollection(this.collectionName);
    return collection.findOne(query);
  });
  MockBaseModel.prototype.checkPlan = jest.fn().mockResolvedValue(0);
  MockBaseModel.prototype.assignFilterObjects = jest.fn((f) => f);
  MockBaseModel.prototype.startingDate = jest.fn((d) => new Date(d));
  MockBaseModel.prototype.endingDate = jest.fn((d) => new Date(d));
  MockBaseModel.startingDate = jest.fn((d) => new Date(d));
  MockBaseModel.endingDate = jest.fn((d) => new Date(d));
  MockBaseModel.simplifyFields = jest.fn((d) => d);
  MockBaseModel.getSelectFields = jest.fn(() => ({}));
  MockBaseModel.getAllDataChanges = jest.fn().mockResolvedValue([]);
  MockBaseModel.deletedDocumentBackup = jest.fn().mockResolvedValue({});
  MockBaseModel.currentTimeZone = 'Asia/Kolkata';
  MockBaseModel.license = null;
  return MockBaseModel;
});

const ItemRepository = require('../../../src/repositories/item.repository');
const BaseModel = require('../../../src/models/base.model');
const { ObjectId } = require('mongodb');
const Branch = require('../../../src/models/branch.model');

const FAKE_ID = '64f9a1c2e3b4d5e6f7000001';
const FAKE_BRANCH = '64f9a1c2e3b4d5e6f7000002';
const FAKE_LICENSE = '64f9a1c2e3b4d5e6f7000003';

const mkChain = (result) => ({
  sort: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  toArray: jest.fn().mockResolvedValue(result),
});

const mkAgg = (result) => ({
  toArray: jest.fn().mockResolvedValue(result),
});

describe('ItemRepository', () => {
  let repo;
  let col;
  let consoleErrorSpy;
  let consoleLogSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    col = {
      find: jest.fn().mockReturnValue(mkChain([])),
      findOne: jest.fn().mockResolvedValue(null),
      insertOne: jest.fn().mockResolvedValue({ insertedId: FAKE_ID }),
      insertMany: jest.fn().mockResolvedValue({ insertedIds: [FAKE_ID] }),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      countDocuments: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockReturnValue(mkAgg([])),
    };
    repo = new ItemRepository();
    BaseModel.prototype.getCollection.mockResolvedValue({
      find: jest.fn().mockReturnValue({ toArray: async () => [] }),
    });
    const ledger = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn(() => ({ toArray: async () => [] })),
      replaceOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    repo.getCollection = jest.fn(async (name) => (name === 'csv_import_history' ? ledger : col));
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    consoleLogSpy.mockRestore();
  });

  describe('price grid', () => {
    const context = { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE, userName: 'Owner' };
    test('scopes pagination and escapes search input', async () => {
      await repo.priceGrid({ search: 'a.*', page: 2 }, context);
      const pipeline = col.aggregate.mock.calls[0][0];
      const filter = pipeline[0].$match;
      expect(filter).toMatchObject({ license: FAKE_LICENSE });
      expect(filter.branch_id.$in.map(String)).toEqual([FAKE_BRANCH]);
      expect(new RegExp(filter.$or[0].name.$regex).test('abc')).toBe(false);
      expect(pipeline).toContainEqual({ $skip: 50 });
      expect(pipeline).toContainEqual({ $limit: 50 });
      expect(pipeline.some((stage) => stage.$sort?._categoryOrder === 1)).toBe(true);
    });
    test('rejects zero and duplicate IDs before writing', async () => {
      await expect(
        repo.savePriceGrid([{ id: FAKE_ID, oldPrice: 10, price: 0 }], context)
      ).rejects.toThrow();
      const row = { id: FAKE_ID, oldPrice: 10, price: 20 };
      await expect(repo.savePriceGrid([row, row], context)).rejects.toThrow();
      expect(col.updateOne).not.toHaveBeenCalled();
    });
    test('reports a stale or inaccessible row without changing it', async () => {
      BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => col });
      const result = await repo.savePriceGrid([{ id: FAKE_ID, oldPrice: 10, price: 20 }], context);
      expect(result.conflicts).toEqual([FAKE_ID]);
      expect(col.updateOne).not.toHaveBeenCalled();
    });
    test('updates only price and provenance, with compare-and-set and history', async () => {
      BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => col });
      col.findOne.mockResolvedValue({ _id: FAKE_ID, name: 'Onion', branch_id: FAKE_BRANCH });
      const result = await repo.savePriceGrid([{ id: FAKE_ID, oldPrice: 10, price: 20 }], context);
      expect(result.saved).toEqual([FAKE_ID]);
      expect(col.updateOne.mock.calls[0][0]).toMatchObject({
        selling_price: 10,
        branch_id: FAKE_BRANCH,
        license: FAKE_LICENSE,
      });
      expect(col.updateOne.mock.calls[0][1].$set).not.toHaveProperty('available_quantity');
      expect(col.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({ old_value: 10, new_value: 20, changed_by: 'Owner' })
      );
    });
  });

  test('extends BaseModel with "items"', () => {
    expect(repo.collectionName).toBe('items');
  });

  describe('findPage', () => {
    test('returns paginated items', async () => {
      col.find.mockReturnValue(mkChain([{ _id: FAKE_ID }]));
      col.countDocuments.mockResolvedValue(1);
      const r = await repo.findPage({ branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE });
      expect(r.items).toHaveLength(1);
      expect(col.countDocuments.mock.calls[0][0].item_status).toEqual({ $ne: 'instant' });
      expect(r.total).toBe(1);
      expect(r.page).toBe(1);
      const filter = col.find.mock.calls[0][0];
      expect(filter).toEqual(
        expect.objectContaining({
          'branch_access.branch_id': FAKE_BRANCH,
          license: FAKE_LICENSE,
        })
      );
      expect(filter).not.toHaveProperty('branch_id');
      expect(filter).not.toHaveProperty('branch_name');
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.findPage({})).rejects.toThrow('fail');
    });
    test('excludes instant lines from search results and stock summaries', async () => {
      col.find.mockReturnValue(mkChain([]));
      col.aggregate.mockReturnValue({ next: jest.fn().mockResolvedValue(null) });
      await repo.findPage({
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
        filters: { name: 'Fish' },
        includeSummary: true,
      });
      const filter = col.find.mock.calls[0][0];
      expect(filter.item_status).toEqual({ $ne: 'instant' });
      expect(col.aggregate.mock.calls[0][0][0].$match).toEqual(filter);
    });
    test('does not allow client filters to override branch or license scope', async () => {
      await repo.findPage({
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
        filters: {
          branch_id: 'other-branch',
          branch_name: 'Other Branch',
          license: 'other-license',
        },
      });

      const filter = col.find.mock.calls[0][0];
      expect(filter['branch_access.branch_id']).toBe(FAKE_BRANCH);
      expect(filter).not.toHaveProperty('branch_id');
      expect(filter).not.toHaveProperty('branch_name');
      expect(filter.license).toBe(FAKE_LICENSE);
    });
  });

  describe('upsertItem', () => {
    const ctx = {
      branchId: FAKE_BRANCH,
      licenseId: FAKE_LICENSE,
      loggedUserName: 'admin',
      loggedUserId: 'u1',
    };
    const data = {
      name: 'Pen',
      barcode_id: 'B001',
      mrp_price: '10',
      company_price: '5',
      selling_price: '8',
      available_quantity: '100',
    };

    test.each([
      ['always_available', false],
      ['track_quantities', true],
    ])('new items inherit %s while legacy shops preserve input', async (preference, tracked) => {
      require('../../../src/models/branch.model').findOne.mockReturnValueOnce({
        select: () => ({
          lean: async () => ({ branch_name: 'Main', item_stock_default: preference }),
        }),
      });
      const result = await repo.upsertItem({ ...data, inventory: !tracked }, '', ctx);
      expect(result.status).toBe(true);
      expect(col.insertOne.mock.calls[0][0].track_inventory).toBe(tracked);
    });
    test.each([false, true])(
      'new untracked item is available with ecommerce=%s',
      async (ecommerce) => {
        const result = await repo.upsertItem(
          { ...data, track_inventory: false, available_quantity: 0, ecommerce },
          '',
          ctx
        );
        expect(result.status).toBe(true);
        expect(col.insertOne.mock.calls[0][0]).toMatchObject({
          isAvailable: true,
          ecommerce,
          track_inventory: false,
          available_quantity: 0,
        });
      }
    );

    test.each([false, true])(
      'editing kiosk visibility preserves existing availability=%s',
      async (isAvailable) => {
        col.findOne
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ name: 'Pen', isAvailable, track_inventory: false });
        const result = await repo.upsertItem({ ...data, ecommerce: !isAvailable }, FAKE_ID, ctx);
        expect(result.status).toBe(true);
        const writes = col.updateOne.mock.calls.map((call) => call[1].$set).filter(Boolean);
        expect(writes.length).toBeGreaterThan(0);
        writes.forEach((write) => expect(write).not.toHaveProperty('isAvailable'));
      }
    );

    test('translations are stored on the existing item without new stock records', async () => {
      col.findOne.mockResolvedValueOnce(null);
      const translated = {
        ...data,
        default_language: 'en',
        translations: [{ locale: 'nl', name: 'Pen Nederlands', description: 'Menu only' }],
      };
      const result = await repo.upsertItem(translated, '', ctx);
      expect(result.status).toBe(true);
      expect(col.insertOne).toHaveBeenCalledTimes(1);
      const inserted = col.insertOne.mock.calls[0][0];
      expect(inserted.translations).toEqual(translated.translations);
      expect(inserted.default_language).toBe('en');
      expect(inserted.available_quantity).toBe(100);
    });
    test('an old client editing without translations leaves the saved translations untouched', async () => {
      col.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ name: 'Pen', translations: [{ locale: 'nl', name: 'Balpen' }] });
      const result = await repo.upsertItem(data, FAKE_ID, ctx);
      expect(result.status).toBe(true);
      const changes = col.updateOne.mock.calls.map((call) => call[1].$set).filter(Boolean);
      expect(changes.length).toBeGreaterThan(0);
      changes.forEach((change) => expect(change).not.toHaveProperty('translations'));
    });

    test('create returns success', async () => {
      col.findOne.mockResolvedValueOnce(null);
      const r = await repo.upsertItem(data, '', ctx);
      expect(r.status).toBe(true);
      expect(r.message).toBe('Created');
      const inserted = col.insertOne.mock.calls[0][0];
      expect(inserted.branch_id.toString()).toBe(FAKE_BRANCH);
      expect(inserted.branch_name).toBe('Main Branch');
      expect(inserted.license.toString()).toBe(FAKE_LICENSE);
    });

    test('rejects creation when the branch is not part of the current license', async () => {
      Branch.findOne.mockReturnValueOnce({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
      });

      const r = await repo.upsertItem(data, '', ctx);

      expect(r.status).toBe(false);
      expect(col.insertOne).not.toHaveBeenCalled();
    });
    test('create returns exist when duplicate', async () => {
      col.findOne.mockResolvedValueOnce({ _id: { toString: () => 'other' } });
      const r = await repo.upsertItem(data, '', ctx);
      expect(r.status).toBe('exist');
    });
    test('update returns success', async () => {
      col.findOne
        .mockResolvedValueOnce(null) // identity duplicate check
        .mockResolvedValueOnce(null) // barcode uniqueness check
        .mockResolvedValueOnce({ track_inventory: true, available_quantity: 50, name: 'Pen' });
      const r = await repo.upsertItem(data, FAKE_ID, ctx);
      expect(r.status).toBe(true);
      expect(r.message).toBe('Updated');
    });

    /*
     * IC0: barcode uniqueness per branch. Two items answering one scan
     * corrupts scan-to-sell, so the primary barcode and the V3 alternates
     * are checked on both sides. Blank barcodes stay exempt.
     */
    test('create rejects a barcode another item already answers', async () => {
      col.findOne
        .mockResolvedValueOnce(null) // identity check passes
        .mockResolvedValueOnce({ _id: { toString: () => 'other-item' } }); // barcode clash
      const r = await repo.upsertItem(data, '', ctx);
      expect(r.status).toBe('exist');
      expect(r.message).toContain('Barcode "B001" is already used by item "other-item"');
      expect(col.insertOne).not.toHaveBeenCalled();
      const filter = col.findOne.mock.calls[1][0];
      expect(filter.$or).toEqual([
        { barcode_id: { $in: ['B001'] } },
        { barcodes: { $in: ['B001'] } },
      ]);
    });

    test('alternate barcodes are checked alongside the primary', async () => {
      col.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: { toString: () => 'other-item' } });
      const r = await repo.upsertItem({ ...data, barcodes: [' ALT-1 ', ''] }, '', ctx);
      expect(r.status).toBe('exist');
      const filter = col.findOne.mock.calls[1][0];
      expect(filter.$or[0].barcode_id.$in).toEqual(['B001', 'ALT-1']);
    });

    test('an item may keep its own barcode on update (self-match allowed)', async () => {
      col.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null) // the uniqueness query excludes itself
        .mockResolvedValueOnce({ track_inventory: false, name: 'Pen' });
      const r = await repo.upsertItem(data, FAKE_ID, ctx);
      expect(r.status).toBe(true);
      expect(col.findOne.mock.calls[1][0]._id.$ne.toString()).toBe(FAKE_ID);
    });

    test('open_price is presence-gated: sent -> stored boolean, absent -> untouched', async () => {
      await repo.upsertItem({ ...data, open_price: 'true' }, '', ctx);
      expect(col.insertOne.mock.calls[0][0].open_price).toBe(true);

      col.insertOne.mockClear();
      col.findOne.mockResolvedValue(null);
      await repo.upsertItem(data, '', ctx); // no open_price key at all
      expect('open_price' in col.insertOne.mock.calls[0][0]).toBe(false);
    });

    test('blank barcodes skip the uniqueness query entirely', async () => {
      const noBarcode = { ...data, barcode_id: '' };
      await repo.upsertItem(noBarcode, '', ctx);
      // No findOne carried the barcode $or filter (the other calls are the
      // identity check and the branch lookup - one shared mock collection).
      const barcodeQueries = col.findOne.mock.calls.filter(([f]) => f && f.$or);
      expect(barcodeQueries).toHaveLength(0);
    });
    test('returns error without branch/license', async () => {
      const r = await repo.upsertItem(data, '', {});
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.upsertItem(data, '', ctx);
      expect(r.status).toBe(false);
    });
  });

  describe('deleteItems', () => {
    test('deletes items with backup', async () => {
      col.find.mockReturnValue(
        mkChain([
          {
            _id: FAKE_ID,
            track_inventory: true,
            available_quantity: 5,
            barcode_id: 'B1',
            name: 'Pen',
          },
        ])
      );
      const r = await repo.deleteItems([FAKE_ID], {
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
      });
      expect(r.status).toBe(true);
      expect(BaseModel.deletedDocumentBackup).toHaveBeenCalled();
    });
    test('returns error when no ids', async () => {
      const r = await repo.deleteItems([]);
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.deleteItems([FAKE_ID]);
      expect(r.status).toBe(false);
    });
  });

  describe('getItemsByCategory', () => {
    test('returns items', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.getItemsByCategory(FAKE_ID);
      expect(r).toEqual([{ name: 'A' }]);
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.getItemsByCategory(FAKE_ID)).rejects.toThrow('fail');
    });
  });

  describe('searchItems', () => {
    test('returns items by query', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.searchItems('pen');
      expect(r).toEqual([{ name: 'A' }]);
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.searchItems('q')).rejects.toThrow('fail');
    });
  });

  describe('getItemTableRow', () => {
    test('returns item with status true', async () => {
      col.findOne.mockResolvedValue({
        _id: FAKE_ID,
        branch_access: [{ branch_id: FAKE_BRANCH, branch_name: 'Main' }],
        hsncode: '1234',
        items_mfg_date: null,
      });
      const r = await repo.getItemTableRow(FAKE_ID, {
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
      });
      expect(r.status).toBe(true);
      expect(col.findOne.mock.calls[0][1]).toEqual({ projection: { last_import_write: 0 } });
      const lookupFilter = col.findOne.mock.calls[0][0];
      expect(lookupFilter.license.toString()).toBe(FAKE_LICENSE);
      expect(lookupFilter.$or[0]['branch_access.branch_id'].toString()).toBe(FAKE_BRANCH);
      expect(lookupFilter.$or[1].branch_id.toString()).toBe(FAKE_BRANCH);
    });
    test('returns not found when invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.getItemTableRow('bad');
      expect(r.status).toBe(false);
    });
    test('returns not found when missing', async () => {
      col.findOne.mockResolvedValueOnce(null);
      const r = await repo.getItemTableRow(FAKE_ID);
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getItemTableRow(FAKE_ID);
      expect(r.status).toBe(false);
    });
  });

  describe('getLowStockItems', () => {
    test('returns low stock list', async () => {
      col.aggregate.mockReturnValue(
        mkChain([{ count: [{ total: 1 }], items: [{ name: 'A', available_quantity: 2 }] }])
      );
      const r = await repo.getLowStockItems({ branchId: FAKE_BRANCH, notificationRange: 5 });
      expect(r.status).toBe(true);
      expect(r.data.list).toHaveLength(1);
      expect(r.data.total).toBe(1);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getLowStockItems({});
      expect(r.status).toBe(false);
    });
  });

  describe('getOnlineItemsAjaxList', () => {
    let preferences;
    beforeEach(() => {
      preferences = jest
        .spyOn(require('../../../src/repositories/settings.repository').prototype, 'resolveGroup')
        .mockResolvedValue({ status: true, data: { values: {} } });
    });
    afterEach(() => preferences.mockRestore());
    test('item search keeps modifier group IDs in order for kitchen orders', async () => {
      const first = 'abc'.repeat(8);
      const second = 'def'.repeat(8);
      col.aggregate.mockReturnValue(
        mkAgg([
          { _id: FAKE_ID, modifier_group_ids: [{ toString: () => first }, second] },
          { _id: FAKE_ID },
        ])
      );
      const result = await repo.getOnlineItemsAjaxList(
        { query: 'Cafe' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      const pipeline = col.aggregate.mock.calls.at(-1)[0];
      expect(pipeline.find((stage) => stage.$project).$project.modifier_group_ids).toBe(1);
      expect(result.data[0].modifier_group_ids).toEqual([first, second]);
      expect(result.data[1].modifier_group_ids).toEqual([]);
    });
    test.each([null, ['name'], ['name', 'location']])(
      'location matching respects saved fields and keeps tenant scope (%j)',
      async (fields) => {
        preferences.mockResolvedValue({
          status: true,
          data: {
            values: {
              sales_search_fields: fields,
              sales_search_display_fields: ['location'],
            },
          },
        });
        col.aggregate.mockReturnValue(
          mkAgg([{ _id: FAKE_ID, name: 'Pipe', stock_locations: ['Rack 5'] }])
        );
        const result = await repo.getOnlineItemsAjaxList(
          { query: 'Rack 5' },
          { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
        );
        const clauses = col.aggregate.mock.calls.at(-1)[0][0].$match.$and;
        const matches = clauses.find((c) => c.$or && c.$or.some((p) => p.name)).$or;
        expect(matches.some((p) => p.stock_locations)).toBe(!!fields?.includes('location'));
        expect(clauses.some((c) => c['branch_access.branch_id'])).toBe(true);
        expect(clauses.some((c) => c.license)).toBe(true);
        expect(result.data[0].stock_locations).toEqual(['Rack 5']);
        expect(result.data[0].sales_search_display_fields).toEqual(['location']);
      }
    );
    test.each([undefined, false, true])(
      'numeric-code matching opts in explicitly (%s)',
      async (enabled) => {
        preferences.mockResolvedValue({
          status: true,
          data: { values: { sales_exact_numeric_codes: enabled, sales_search_fields: ['sku'] } },
        });
        await repo.getOnlineItemsAjaxList(
          { query: '21' },
          { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
        );
        const clauses = col.aggregate.mock.calls.at(-1)[0][0].$match.$and;
        const codes = clauses.find((c) => c.$or && c.$or.some((p) => p.itemid)).$or;
        if (enabled === true)
          expect(codes.find((p) => p.itemid).itemid).toEqual({ $in: ['21', 21] });
        else expect(codes.find((p) => p.itemid).itemid).toBeInstanceOf(RegExp);
      }
    );
    test('category filtering keeps branch and license scope and returns saved icons', async () => {
      col.aggregate.mockReturnValue(mkAgg([{ _id: FAKE_ID, name: 'Tea', icon: '☕' }]));
      const result = await repo.getOnlineItemsAjaxList(
        { categoryId: String(FAKE_ID) },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(result.status).toBe(true);
      expect(result.data[0].icon).toBe('☕');
      const clauses = col.aggregate.mock.calls.at(-1)[0][0].$match.$and;
      expect(clauses.some((c) => String(c.category_id) === String(FAKE_ID))).toBe(true);
      expect(clauses.some((c) => c['branch_access.branch_id'])).toBe(true);
      expect(clauses.some((c) => c.license)).toBe(true);
    });
    test('returns suggestions', async () => {
      col.aggregate.mockReturnValue(mkAgg([{ _id: FAKE_ID, name: 'A' }]));
      const r = await repo.getOnlineItemsAjaxList(
        { query: 'a' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(true);
      expect(r.data).toHaveLength(1);
    });
    test('returns error without branch', async () => {
      const r = await repo.getOnlineItemsAjaxList({}, {});
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getOnlineItemsAjaxList({ query: 'a' }, { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
  });

  describe('getOnlineSalesItems', () => {
    test('returns sales items', async () => {
      col.aggregate.mockReturnValue(mkChain([{ track_inventory: false, name: 'A' }]));
      const r = await repo.getOnlineSalesItems(
        {},
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(true);
    });
    test('returns error without branch', async () => {
      const r = await repo.getOnlineSalesItems({}, {});
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getOnlineSalesItems({}, { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
  });

  describe('createInstantItem', () => {
    test('creates instant item', async () => {
      const r = await repo.createInstantItem(
        { items_name: 'Instant' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(true);
      expect(r.message).toBe('Created');
    });
    test('returns error without branch', async () => {
      const r = await repo.createInstantItem({}, {});
      expect(r.status).toBe(false);
    });
    test('returns error without license', async () => {
      const r = await repo.createInstantItem({}, { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.createInstantItem(
        { items_name: 'X' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(false);
    });
  });

  describe('deleteInstantItem', () => {
    test('deletes instant item', async () => {
      col.findOne.mockResolvedValueOnce({ _id: FAKE_ID });
      const r = await repo.deleteInstantItem(FAKE_ID, {
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
      });
      expect(r.status).toBe(true);
    });
    test('returns error when invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.deleteInstantItem('bad');
      expect(r.status).toBe(false);
    });
    test('returns not found', async () => {
      col.findOne.mockResolvedValueOnce(null);
      const r = await repo.deleteInstantItem(FAKE_ID);
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.deleteInstantItem(FAKE_ID);
      expect(r.status).toBe(false);
    });
  });

  describe('getReceivingItemsAjaxList', () => {
    test('returns receiving items', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.getReceivingItemsAjaxList(
        { query: 'a' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(true);
    });
    test('returns error without branch', async () => {
      const r = await repo.getReceivingItemsAjaxList({}, {});
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getReceivingItemsAjaxList({}, { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
  });

  describe('getItemsBySupplier', () => {
    const ctx = { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE };

    test('lists a supplier`s items in the receiving-autocomplete row shape', async () => {
      col.find.mockReturnValue(
        mkChain([{ _id: FAKE_ID, name: 'Oil 1L', itemid: '7', available_quantity: 3 }])
      );
      const r = await repo.getItemsBySupplier({ supplierId: FAKE_ID }, ctx);
      expect(r.status).toBe(true);
      expect(r.data[0]).toMatchObject({
        item_id: FAKE_ID,
        item_name: 'Oil 1L',
        item_code: '7',
        available_quantity: 3,
      });
      const filter = col.find.mock.calls[0][0];
      const flat = Object.assign({}, ...filter.$and);
      expect(String(flat.supplier_id)).toBe(FAKE_ID);
      expect('available_quantity' in flat).toBe(false); // no low-stock cut
    });

    test('low_stock narrows to tracked items at/below the range - the item`s own reorder point winning where set', async () => {
      col.find.mockReturnValue(mkChain([]));
      await repo.getItemsBySupplier(
        { supplierId: FAKE_ID, lowStockOnly: true, notificationRange: '5' },
        ctx
      );
      const flat = Object.assign({}, ...col.find.mock.calls[0][0].$and);
      expect(flat.track_inventory).toBe(true);
      expect(flat.$expr.$lte[1]).toEqual({ $ifNull: ['$reorder_point', 5] });
    });

    test('a missing or invalid supplier id is refused, not an unscoped query', async () => {
      const ObjectIdMock = require('mongodb').ObjectId;
      ObjectIdMock.isValid.mockReturnValueOnce(false);
      const r = await repo.getItemsBySupplier({ supplierId: 'nope' }, ctx);
      expect(r.status).toBe(false);
      expect(col.find).not.toHaveBeenCalled();
    });
  });

  describe('stockAdjustment', () => {
    beforeEach(() => {
      BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => col });
    });
    const ctx = { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE, userId: 'u1', userName: 'admin' };
    const tracked = {
      _id: FAKE_ID,
      name: 'Oil 1L',
      barcode_id: 'B1',
      available_quantity: 10,
      track_inventory: true,
    };

    test('Inventory count SETS stock to what was counted', async () => {
      col.findOne.mockResolvedValue(tracked);
      const r = await repo.stockAdjustment(
        { reason: 'Inventory count', rows: [{ item_id: FAKE_ID, qty: 7 }] },
        ctx
      );
      expect(r.status).toBe(true);
      expect(r.data.updated).toBe(1);
      expect(r.data.updatedItemIds).toEqual([String(FAKE_ID)]);
      expect(col.updateOne.mock.calls[0][1].$set.available_quantity).toBe(7);
    });

    test('Loss SUBTRACTS and clamps at zero', async () => {
      col.findOne.mockResolvedValue(tracked);
      await repo.stockAdjustment({ reason: 'Loss', rows: [{ item_id: FAKE_ID, qty: 99 }] }, ctx);
      expect(col.updateOne.mock.calls[0][1].$set.available_quantity).toBe(0);
    });

    test('an unknown reason with no direction is refused before any write', async () => {
      const r = await repo.stockAdjustment(
        { reason: 'Shrinkage', rows: [{ item_id: FAKE_ID, qty: 1 }] },
        ctx
      );
      expect(r.status).toBe(false);
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('a custom reason with an explicit direction is honoured (LS1)', async () => {
      col.findOne.mockResolvedValue(tracked);
      const r = await repo.stockAdjustment(
        { reason: 'Theft', mode: 'subtract', rows: [{ item_id: FAKE_ID, qty: 3 }] },
        ctx
      );
      expect(r.status).toBe(true);
      expect(col.updateOne.mock.calls[0][1].$set.available_quantity).toBe(7);
    });

    test('Stock found ADDS (the new positive direction)', async () => {
      col.findOne.mockResolvedValue(tracked);
      await repo.stockAdjustment(
        { reason: 'Stock found', rows: [{ item_id: FAKE_ID, qty: 2 }] },
        ctx
      );
      expect(col.updateOne.mock.calls[0][1].$set.available_quantity).toBe(12);
    });

    test('items outside the branch/license are skipped, never written', async () => {
      col.findOne.mockResolvedValue(null); // scoped fetch finds nothing
      const r = await repo.stockAdjustment(
        { reason: 'Damage', rows: [{ item_id: FAKE_ID, qty: 1 }] },
        ctx
      );
      expect(r.status).toBe(true);
      expect(r.data.updated).toBe(0);
      expect(r.data.skipped).toBe(1);
      expect(r.data.updatedItemIds).toEqual([]);
      expect(col.updateOne).not.toHaveBeenCalled();
      // calls[0] is the branch-doc lookup (one shared mock collection);
      // calls[1] is the scoped item fetch under test.
      const filter = col.findOne.mock.calls[1][0];
      expect(String(filter['branch_access.branch_id'])).toBe(FAKE_BRANCH);
    });

    test('a no-op count (stock already matches) is skipped without a log', async () => {
      col.findOne.mockResolvedValue(tracked);
      const r = await repo.stockAdjustment(
        { reason: 'Inventory count', rows: [{ item_id: FAKE_ID, qty: 10 }] },
        ctx
      );
      expect(r.data.updated).toBe(0);
      expect(col.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('updateKioskStatus', () => {
    test.each([false, true])(
      'kiosk status %s does not overwrite dish availability',
      async (status) => {
        col.updateOne.mockResolvedValueOnce({ modifiedCount: 1 });
        const result = await repo.updateKioskStatus(FAKE_ID, status);
        expect(result.status).toBe(true);
        expect(col.updateOne.mock.calls[0][1].$set).toEqual({
          ecommerce: status,
          updated_date: expect.any(Date),
        });
      }
    );

    test('updates status', async () => {
      col.findOneAndUpdate = jest.fn().mockResolvedValue({ value: { _id: FAKE_ID } });
      const r = await repo.updateKioskStatus(FAKE_ID, true);
      expect(r.status).toBe(true);
    });
    test('returns error when invalid id', async () => {
      ObjectId.isValid.mockReturnValueOnce(false);
      const r = await repo.updateKioskStatus('bad', true);
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.updateKioskStatus(FAKE_ID, true);
      expect(r.status).toBe(false);
    });
  });

  describe('getItemsByCategoryId', () => {
    test('returns items by category', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.getItemsByCategoryId(FAKE_ID, { branchId: FAKE_BRANCH });
      expect(r.status).toBe(true);
    });
    test('category includes untracked dishes at zero but keeps tracked stock limits', async () => {
      const rows = [false, 'false', true, undefined].map((track_inventory, i) => ({
        name: 'Dish ' + i,
        track_inventory,
        available_quantity: 0,
        negative_stock: false,
      }));
      col.find.mockReturnValue(mkChain(rows));
      const result = await repo.getItemsByCategoryId(FAKE_ID, { branchId: FAKE_BRANCH });
      expect(col.find.mock.calls[0][0].$and).toContainEqual({
        $or: [
          { track_inventory: { $in: [false, 'false'] } },
          { available_quantity: { $gt: 0 } },
          { negative_stock: true },
        ],
      });
      expect(result.data.map((row) => [row.item_name, row.track_inventory])).toEqual([
        ['Dish 0', false],
        ['Dish 1', false],
      ]);
    });
    test('returns error when missing categoryId', async () => {
      const r = await repo.getItemsByCategoryId('');
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getItemsByCategoryId(FAKE_ID);
      expect(r.status).toBe(false);
    });
  });

  describe('itemSearchPage', () => {
    test('applies literal product search, availability, branch and price bounds before paging and count', async () => {
      col.find.mockReturnValue(mkChain([]));
      col.countDocuments.mockResolvedValue(0);
      await repo.itemSearchPage(
        { search: 'A+B', startingPrice: '0', endingPrice: '0', options: { page: 2, limit: 52 } },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      const filter = col.find.mock.calls[0][0];
      expect(col.countDocuments).toHaveBeenCalledWith(filter);
      const terms = filter.$and;
      expect(terms).toContainEqual({ selling_price: { $gte: 0, $lte: 0 } });
      expect(terms).toContainEqual({ available_for_sale: { $ne: false } });
      expect(terms).toContainEqual(
        require('../../../src/services/ask-posnic-catalog').activeCatalog()
      );
      const pattern = terms.find((t) => t.$or).$or.find((t) => t.name).name;
      expect(pattern.test('large a+b')).toBe(true);
      expect(pattern.test('aaab')).toBe(false);
    });
    test('keeps the exact suggestion ID and both scopes in the same query', async () => {
      const itemId = '000000000000000000000112';
      col.find.mockReturnValue(mkChain([]));
      col.countDocuments.mockResolvedValue(0);
      await repo.itemSearchPage(
        { itemId, search: 'Same name', endingPrice: '12.75' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      const terms = col.find.mock.calls[0][0].$and;
      expect(String(terms.find((t) => t._id)._id)).toBe(itemId);
      expect(String(terms.find((t) => t.license).license)).toBe(String(FAKE_LICENSE));
      expect(
        String(terms.find((t) => t['branch_access.branch_id'])['branch_access.branch_id'])
      ).toBe(String(FAKE_BRANCH));
      expect(terms).toContainEqual({ selling_price: { $gte: 0, $lte: 12.75 } });
      expect(terms.some((t) => t.$or)).toBe(false);
    });
    test('returns search results', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      col.countDocuments.mockResolvedValue(1);
      const r = await repo.itemSearchPage(
        { search: 'a' },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(true);
    });
    test('returns success even without branch', async () => {
      col.find.mockReturnValue(mkChain([]));
      col.countDocuments.mockResolvedValue(0);
      const r = await repo.itemSearchPage({}, {});
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.itemSearchPage({}, { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
  });

  describe('accessMobileApp', () => {
    test('returns mobile app data', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.accessMobileApp(FAKE_BRANCH);
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.accessMobileApp(FAKE_BRANCH);
      expect(r.status).toBe(false);
    });
  });

  describe('updateItemQuantity', () => {
    test('updates quantity', async () => {
      col.updateOne.mockResolvedValueOnce({ matchedCount: 1 });
      const r = await repo.updateItemQuantity(FAKE_ID, 10, {
        licenseId: FAKE_ID,
        branchId: FAKE_BRANCH,
      });
      expect(r.status).toBe(true);
    });
    test('returns false when no scoped item matches', async () => {
      col.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      const r = await repo.updateItemQuantity('bad', 10, {
        licenseId: FAKE_ID,
        branchId: FAKE_BRANCH,
      });
      expect(r.status).toBe(false);
    });
    test('rethrows error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(
        repo.updateItemQuantity(FAKE_ID, 10, { licenseId: FAKE_ID, branchId: FAKE_BRANCH })
      ).rejects.toThrow('fail');
    });
  });

  describe('categoryProductDetails', () => {
    test('returns category products', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.categoryProductDetails(
        { category_id: FAKE_ID },
        { branchId: FAKE_BRANCH }
      );
      expect(r.status).toBe(true);
    });
    test('returns success even without category_id', async () => {
      col.find.mockReturnValue(mkChain([]));
      col.countDocuments.mockResolvedValue(0);
      col.aggregate.mockReturnValue(mkAgg([]));
      const r = await repo.categoryProductDetails({}, {});
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.categoryProductDetails(
        { category_id: FAKE_ID },
        { branchId: FAKE_BRANCH }
      );
      expect(r.status).toBe(false);
    });
  });

  describe('supplierProductDetails', () => {
    test('returns supplier products', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.supplierProductDetails(
        { supplier_id: FAKE_ID },
        { branchId: FAKE_BRANCH }
      );
      expect(r.status).toBe(true);
    });
    test('returns success even without supplier_id', async () => {
      col.find.mockReturnValue(mkChain([]));
      col.countDocuments.mockResolvedValue(0);
      col.aggregate.mockReturnValue(mkAgg([]));
      const r = await repo.supplierProductDetails({}, {});
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.supplierProductDetails(
        { supplier_id: FAKE_ID },
        { branchId: FAKE_BRANCH }
      );
      expect(r.status).toBe(false);
    });
  });

  describe('getCustomerSearchItems', () => {
    test('returns customer items', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.getCustomerSearchItems('pen', { branchId: FAKE_BRANCH });
      expect(r.status).toBe(true);
    });
    test('returns success even without branch', async () => {
      col.find.mockReturnValue(mkChain([]));
      const r = await repo.getCustomerSearchItems('pen', {});
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getCustomerSearchItems('pen', { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
  });

  describe('itemStockReportTable', () => {
    test('returns stock report', async () => {
      col.aggregate.mockReturnValue(mkAgg([{ _id: FAKE_ID, total: 1 }]));
      const r = await repo.itemStockReportTable({ branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE });
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.itemStockReportTable({});
      expect(r.status).toBe(false);
    });
  });

  describe('getQuantityCount', () => {
    test('returns count and docs', async () => {
      col.countDocuments.mockResolvedValue(5);
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.getQuantityCount({});
      expect(r.count).toBe(5);
      expect(r.listDocs).toHaveLength(1);
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.getQuantityCount({})).rejects.toThrow('fail');
    });
  });

  describe('categoryItemsReportTable', () => {
    test('returns report', async () => {
      col.aggregate.mockReturnValue(
        mkAgg([
          { _id: { category_id: FAKE_ID, category_name: 'A' }, selling_price: 100, item_count: 2 },
        ])
      );
      const r = await repo.categoryItemsReportTable({
        paginatedPipeline: [{}],
        countPipeline: [{}],
      });
      expect(r.total).toBeGreaterThanOrEqual(0);
      expect(r.results).toBeDefined();
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.categoryItemsReportTable({})).rejects.toThrow('fail');
    });
  });

  describe('supplierItemsReportTable', () => {
    test('returns report', async () => {
      col.aggregate.mockReturnValue(
        mkAgg([
          { _id: { supplier_id: FAKE_ID, supplier_name: 'S' }, selling_price: 100, item_count: 2 },
        ])
      );
      const r = await repo.supplierItemsReportTable({ pipeline: [{}], countPipeline: [{}] });
      expect(r.total).toBeGreaterThanOrEqual(0);
      expect(r.results).toBeDefined();
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.supplierItemsReportTable({})).rejects.toThrow('fail');
    });
  });

  describe('itemReportTable', () => {
    test('returns items and total', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      col.countDocuments.mockResolvedValue(1);
      const r = await repo.itemReportTable({});
      expect(r.items).toHaveLength(1);
      expect(r.total).toBe(1);
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.itemReportTable({})).rejects.toThrow('fail');
    });
  });

  describe('importItems', () => {
    test('imports items', async () => {
      const item = {
        name: 'A',
        itemid: 'SKU1',
        barcode_id: 'B1',
        supplier_name: 'S',
        category_name: 'C',
        discount_amount: 0,
        discount_percentage: 0,
        tax: 0,
        tax_type: 'inclusive',
        mrp_price: 10,
        company_price: 5,
        selling_price: 8,
        available_quantity: 100,
        unit: 'qty',
        sort_order: 0,
      };
      col.findOne.mockResolvedValueOnce(null);
      const r = await repo.importItems([item], { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE });
      expect(r.status).toBe(true);
    });
    test.each(['', undefined])('imports without an optional supplier (%s)', async (supplier) => {
      const item = {
        name: 'A',
        itemid: 'SKU1',
        supplier_name: supplier,
        category_name: 'C',
        discount_amount: 0,
        discount_percentage: 0,
        tax: 0,
        tax_type: 'exclusive',
        mrp_price: 10,
        company_price: 5,
        selling_price: 8,
        available_quantity: 100,
        unit: 'qty',
        sort_order: 0,
      };
      col.findOne.mockResolvedValueOnce(null);
      expect(
        (await repo.importItems([item], { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE })).status
      ).toBe(true);
    });
    test('missing selling prices still fail before any write when supplier is blank', async () => {
      const item = {
        name: 'A',
        itemid: 'SKU1',
        supplier_name: '',
        category_name: 'C',
        discount_amount: 0,
        discount_percentage: 0,
        tax: 0,
        tax_type: 'exclusive',
        mrp_price: 10,
        company_price: 5,
        selling_price: '',
        available_quantity: 0,
        unit: 'qty',
        sort_order: 0,
      };
      const result = await repo.importItems([item], {
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
      });
      expect(result.status).toBe(false);
      expect(result.data[0].status).toContain('selling_price');
      expect(result.data[0].status).not.toContain('supplier_name');
      expect(col.insertOne).not.toHaveBeenCalled();
      expect(col.updateOne).not.toHaveBeenCalled();
    });
    test('a matched item is updated, never re-inserted, and its image is preserved', async () => {
      const item = {
        name: 'A',
        itemid: 'SKU1',
        barcode_id: 'B1',
        supplier_name: 'S',
        category_name: 'C',
        discount_amount: 0,
        discount_percentage: 0,
        tax: 0,
        tax_type: 'inclusive',
        mrp_price: 10,
        company_price: 5,
        selling_price: 12, // changed price on re-import
        available_quantity: 100,
        unit: 'qty',
        sort_order: 0,
      };
      const priceHistory = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) };
      BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => priceHistory });
      // The FIRST findOne is the existence check and finds a match; the later
      // supplier/category/tax/unit lookups fall through to the null default.
      col.findOne.mockResolvedValueOnce({
        _id: FAKE_ID,
        name: 'A',
        itemid: 'SKU1',
        image: 'kept.jpg',
      });
      const stored = { _id: FAKE_ID, itemid: 'SKU1', last_import_write: 'internal' };
      col.find.mockImplementation((query) => mkChain(query?._id?.$in ? [stored] : []));
      const r = await repo.importItems([item], { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE });
      expect(r.status).toBe(true);
      expect(r.data).toEqual([{ _id: FAKE_ID, itemid: 'SKU1' }]);
      expect(stored.last_import_write).toBe('internal');
      // Updated in place, not inserted as a duplicate.
      expect(col.updateOne).toHaveBeenCalled();
      const [, update] = col.updateOne.mock.calls.find(
        ([, change]) => change.$set?.selling_price === 12
      );
      // The new price is written...
      expect(update.$set.selling_price).toBe(12);
      // ...but image and multi_image are never touched.
      expect(update.$set).not.toHaveProperty('image');
      expect(update.$set).not.toHaveProperty('multi_image');
      // ...and the insert-time behaviour defaults are not reset.
      expect(update.$set).not.toHaveProperty('track_inventory');
      expect(update.$set).not.toHaveProperty('item_status');
    });
    test('returns error when no data', async () => {
      const r = await repo.importItems([]);
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.importItems([{ name: 'A' }], { branchId: FAKE_BRANCH });
      expect(r.status).toBe(false);
    });
  });

  describe('exportItems', () => {
    test('exports items', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }]));
      const r = await repo.exportItems([FAKE_ID], {
        branchId: FAKE_BRANCH,
        licenseId: FAKE_LICENSE,
      });
      expect(r.status).toBe(true);
    });
    test('returns error when no ids', async () => {
      const r = await repo.exportItems([]);
      expect(r.status).toBe(false);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.exportItems([FAKE_ID]);
      expect(r.status).toBe(false);
    });

    test('select-all exports every matching item, branch/licence scoped, not an id list', async () => {
      col.find.mockReturnValue(mkChain([{ name: 'A' }, { name: 'B' }]));
      const r = await repo.exportItems(
        { all: true, filters: { name: { $regex: 'a', $options: 'i' } } },
        { branchId: FAKE_BRANCH, licenseId: FAKE_LICENSE }
      );
      expect(r.status).toBe(true);
      expect(r.data).toHaveLength(2);

      const usedFilter = col.find.mock.calls[col.find.mock.calls.length - 1][0];
      // Not restricted to a set of ids - it must reach the whole matching set.
      expect(usedFilter._id).toBeUndefined();
      // Same scope the item list forces, so the export matches the list.
      expect(usedFilter['branch_access.branch_id']).toBeDefined();
      expect(usedFilter.license).toBeDefined();
      // The active list filter is carried through.
      expect(usedFilter.name).toBeDefined();
    });
  });

  describe('logItemChanges', () => {
    const withDb = () => {
      const inserted = [];
      const db = {
        collection: () => ({
          insertMany: (rows) => {
            inserted.push(...rows);
            return Promise.resolve({ insertedIds: rows.map((_, i) => i) });
          },
        }),
      };
      BaseModel.getDb = jest.fn().mockResolvedValue(db);
      return inserted;
    };

    test.each([
      [0, 0, 0],
      [0, 1, 1],
      [1, 1, 2],
    ])(
      'ordinary CSV counts only new history inserts (%i, %i) as %i repairs',
      async (first, second, expected) => {
        const updateOne = jest
          .fn()
          .mockResolvedValueOnce({ upsertedCount: first, matchedCount: 1 - first })
          .mockResolvedValueOnce({ upsertedCount: second, matchedCount: 1 - second });
        BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => ({ updateOne }) });
        const count = await repo.logItemChanges(
          { _id: FAKE_ID, name: 'Pen', branch_id: FAKE_BRANCH },
          { selling_price: 10, company_price: 8 },
          { selling_price: 12, company_price: 9 },
          {},
          'Import',
          undefined,
          { csv: true, importStamp: FAKE_ID, at: new Date() }
        );
        expect(updateOne).toHaveBeenCalledTimes(2);
        expect(count).toBe(expected);
      }
    );

    test('records only the fields that changed, tagged with label and value_type', async () => {
      const inserted = withDb();
      const n = await repo.logItemChanges(
        { _id: FAKE_ID, name: 'Pen', branch_id: FAKE_BRANCH },
        { name: 'Pen', selling_price: 10, category_name: 'Stationery' },
        { name: 'Pencil', selling_price: 12, category_name: 'Stationery' },
        { userName: 'admin' },
        'Edit'
      );

      // name and selling_price moved; category did not.
      expect(n).toBe(2);
      expect(inserted.map((r) => r.field).sort()).toEqual(['name', 'selling_price']);
      expect(inserted.find((r) => r.field === 'category_name')).toBeUndefined();

      const name = inserted.find((r) => r.field === 'name');
      expect(name.value_type).toBe('text');
      expect(name.old_value).toBe('Pen');
      expect(name.new_value).toBe('Pencil');
      expect(name.process).toBe('Edit');

      const price = inserted.find((r) => r.field === 'selling_price');
      expect(price.value_type).toBe('money');
      expect(price.new_value).toBe(12);
    });

    test('writes nothing when no tracked field changed', async () => {
      const inserted = withDb();
      const n = await repo.logItemChanges(
        { _id: FAKE_ID, name: 'Pen' },
        { name: 'Pen', selling_price: 10 },
        { name: 'Pen', selling_price: 10 },
        {},
        'Edit'
      );
      expect(n).toBe(0);
      expect(inserted).toHaveLength(0);
    });

    test('a field only present in the new doc is not a change on its own', async () => {
      const inserted = withDb();
      // oldDoc lacks unit entirely; newDoc sets it - that is a real change.
      // But a field absent from newDoc must never be logged.
      const n = await repo.logItemChanges(
        { _id: FAKE_ID, name: 'Pen' },
        { name: 'Pen', unit: 'qty' },
        { name: 'Pen', selling_price: 8 },
        {},
        'Edit'
      );
      // Only selling_price is being set and it changed from absent(0)->8.
      expect(inserted.map((r) => r.field)).toEqual(['selling_price']);
      expect(n).toBe(1);
    });
  });

  describe('bulkUpdatePrices', () => {
    const ctx = { branchId: FAKE_BRANCH, userName: 'admin', userId: 'u1' };
    const withDb = () => {
      const db = {
        collection: () => ({
          insertMany: () => Promise.resolve({}),
          insertOne: () => Promise.resolve({}), // bulk_price_updates batch record
        }),
      };
      BaseModel.getDb = jest.fn().mockResolvedValue(db);
    };

    test('rejects an unknown field, a negative amount, or a bad operation', async () => {
      expect((await repo.bulkUpdatePrices({ field: 'nope', op: 'percent', value: 5 })).status).toBe(
        false
      );
      expect(
        (await repo.bulkUpdatePrices({ field: 'selling_price', op: 'percent', value: -1 })).status
      ).toBe(false);
      expect(
        (await repo.bulkUpdatePrices({ field: 'selling_price', op: 'bad', value: 5 })).status
      ).toBe(false);
    });

    test('increases selling price by percent, only where it actually changes', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([
          { _id: FAKE_ID, name: 'A', selling_price: 100, mrp_price: 200, company_price: 50 },
          { _id: 'zero', name: 'B', selling_price: 0, mrp_price: 0, company_price: 0 },
        ])
      );
      const r = await repo.bulkUpdatePrices(
        { scope: 'all', field: 'selling_price', op: 'percent', value: 10, direction: 'increase' },
        ctx
      );
      expect(r.status).toBe(true);
      expect(r.data.total).toBe(2);
      expect(r.data.updated).toBe(1); // only A (100 -> 110); B stays 0
      expect(col.updateOne).toHaveBeenCalledTimes(1);
      expect(col.updateOne.mock.calls[0][1].$set.selling_price).toBe(110);
    });

    test('a decrease never takes a price below zero', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([{ _id: FAKE_ID, name: 'A', selling_price: 5, mrp_price: 100, company_price: 0 }])
      );
      await repo.bulkUpdatePrices(
        { scope: 'all', field: 'selling_price', op: 'amount', value: 20, direction: 'decrease' },
        ctx
      );
      expect(col.updateOne.mock.calls[0][1].$set.selling_price).toBe(0); // 5 - 20 clamped
    });

    test('skipViolations leaves items that would exceed MRP or fall below cost', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([
          // +10% -> 110, over its 105 MRP: skipped
          { _id: '1', name: 'overMrp', selling_price: 100, mrp_price: 105, company_price: 10 },
          // +10% -> 110, under its 200 MRP: updated
          { _id: '2', name: 'ok', selling_price: 100, mrp_price: 200, company_price: 10 },
        ])
      );
      const r = await repo.bulkUpdatePrices(
        {
          scope: 'all',
          field: 'selling_price',
          op: 'percent',
          value: 10,
          direction: 'increase',
          skipViolations: true,
        },
        ctx
      );
      expect(r.data.updated).toBe(1);
      expect(r.data.skipped).toBe(1);
      expect(col.updateOne).toHaveBeenCalledTimes(1);
    });

    test('writes a batch audit record (who/what/how many) and returns its id', async () => {
      const batchInsert = jest.fn().mockResolvedValue({});
      BaseModel.getDb = jest.fn().mockResolvedValue({
        collection: (name) => ({
          insertMany: () => Promise.resolve({}),
          insertOne: name === 'bulk_price_updates' ? batchInsert : () => Promise.resolve({}),
        }),
      });
      col.find.mockReturnValue(
        mkChain([
          { _id: FAKE_ID, name: 'A', selling_price: 100, mrp_price: 200, company_price: 10 },
        ])
      );
      const r = await repo.bulkUpdatePrices(
        { scope: 'all', field: 'selling_price', op: 'percent', value: 10, direction: 'increase' },
        ctx
      );
      expect(r.data.updated).toBe(1);
      expect(r.data.batch_id).toBeDefined();
      expect(batchInsert).toHaveBeenCalledTimes(1);
      const rec = batchInsert.mock.calls[0][0];
      expect(rec.items_changed).toBe(1);
      expect(rec.field).toBe('selling_price');
      expect(rec.direction).toBe('increase');
      expect(rec.changed_by).toBe('admin');
    });

    test('writes no batch record when nothing actually changes', async () => {
      const batchInsert = jest.fn().mockResolvedValue({});
      BaseModel.getDb = jest.fn().mockResolvedValue({
        collection: (name) => ({
          insertMany: () => Promise.resolve({}),
          insertOne: name === 'bulk_price_updates' ? batchInsert : () => Promise.resolve({}),
        }),
      });
      col.find.mockReturnValue(
        mkChain([{ _id: 'z', name: 'Z', selling_price: 0, mrp_price: 0, company_price: 0 }])
      );
      const r = await repo.bulkUpdatePrices(
        { scope: 'all', field: 'selling_price', op: 'percent', value: 10, direction: 'increase' },
        ctx
      );
      expect(r.data.updated).toBe(0);
      expect(batchInsert).not.toHaveBeenCalled();
    });

    test('getBulkPriceUpdates lists runs newest first with a total', async () => {
      const runs = [{ _id: 'b1', items_changed: 3, field: 'selling_price' }];
      const chain = {
        find: () => chain,
        sort: () => chain,
        skip: () => chain,
        limit: () => chain,
        toArray: () => Promise.resolve(runs),
        countDocuments: () => Promise.resolve(7),
      };
      BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => chain });
      const r = await repo.getBulkPriceUpdates({ limit: 20, skip: 0 });
      expect(r.status).toBe(true);
      expect(r.data).toEqual(runs);
      expect(r.total).toBe(7);
    });
  });

  describe('bulkUpdateStock', () => {
    const ctx = { branchId: FAKE_BRANCH, userName: 'admin', userId: 'u1' };
    const withDb = (batchInsert) => {
      BaseModel.getDb = jest.fn().mockResolvedValue({
        collection: (name) => ({
          insertMany: () => Promise.resolve({}),
          insertOne:
            name === 'bulk_stock_updates' && batchInsert ? batchInsert : () => Promise.resolve({}),
        }),
      });
    };

    test('rejects a negative quantity or a bad operation', async () => {
      expect((await repo.bulkUpdateStock({ op: 'amount', value: -1 })).status).toBe(false);
      expect((await repo.bulkUpdateStock({ op: 'bad', value: 5 })).status).toBe(false);
    });

    test('adds stock by a flat quantity, only where it actually changes', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([
          { _id: FAKE_ID, name: 'A', available_quantity: 10, track_inventory: true },
          { _id: 'z', name: 'B', available_quantity: 7, track_inventory: false },
        ])
      );
      const r = await repo.bulkUpdateStock(
        { scope: 'all', op: 'amount', value: 5, direction: 'increase' },
        ctx
      );
      expect(r.status).toBe(true);
      expect(r.data.total).toBe(2);
      expect(r.data.updated).toBe(2); // A 10->15, B 7->12
      expect(col.updateOne).toHaveBeenCalledTimes(2);
      expect(col.updateOne.mock.calls[0][1].$set.available_quantity).toBe(15);
    });

    test('a decrease never takes stock below zero', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([{ _id: FAKE_ID, name: 'A', available_quantity: 3, track_inventory: true }])
      );
      await repo.bulkUpdateStock(
        { scope: 'all', op: 'amount', value: 20, direction: 'decrease' },
        ctx
      );
      expect(col.updateOne.mock.calls[0][1].$set.available_quantity).toBe(0);
    });

    test('writes a batch audit record carrying the note, and returns its id', async () => {
      const batchInsert = jest.fn().mockResolvedValue({});
      withDb(batchInsert);
      col.find.mockReturnValue(
        mkChain([{ _id: FAKE_ID, name: 'A', available_quantity: 10, track_inventory: true }])
      );
      const r = await repo.bulkUpdateStock(
        { scope: 'all', op: 'amount', value: 5, direction: 'increase', note: 'new delivery' },
        ctx
      );
      expect(r.data.updated).toBe(1);
      expect(r.data.batch_id).toBeDefined();
      expect(batchInsert).toHaveBeenCalledTimes(1);
      const rec = batchInsert.mock.calls[0][0];
      expect(rec.items_changed).toBe(1);
      expect(rec.direction).toBe('increase');
      expect(rec.changed_by).toBe('admin');
      expect(rec.note).toBe('new delivery');
    });

    test('writes no batch record when nothing actually changes', async () => {
      const batchInsert = jest.fn().mockResolvedValue({});
      withDb(batchInsert);
      col.find.mockReturnValue(
        mkChain([{ _id: 'z', name: 'Z', available_quantity: 0, track_inventory: true }])
      );
      const r = await repo.bulkUpdateStock(
        { scope: 'all', op: 'amount', value: 0, direction: 'increase' },
        ctx
      );
      expect(r.data.updated).toBe(0);
      expect(batchInsert).not.toHaveBeenCalled();
    });

    test('previewBulkUpdateStock counts how many would change without writing', async () => {
      col.find.mockReturnValue(
        mkChain([
          { _id: '1', name: 'A', available_quantity: 10 },
          { _id: '2', name: 'B', available_quantity: 4 },
        ])
      );
      const r = await repo.previewBulkUpdateStock(
        { scope: 'all', op: 'amount', value: 5, direction: 'increase' },
        ctx
      );
      expect(r.status).toBe(true);
      expect(r.data.total).toBe(2);
      expect(r.data.willChange).toBe(2);
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('getBulkStockUpdates lists runs newest first with a total', async () => {
      const runs = [{ _id: 'b1', items_changed: 3, note: 'delivery' }];
      const chain = {
        find: () => chain,
        sort: () => chain,
        skip: () => chain,
        limit: () => chain,
        toArray: () => Promise.resolve(runs),
        countDocuments: () => Promise.resolve(4),
      };
      BaseModel.getDb = jest.fn().mockResolvedValue({ collection: () => chain });
      const r = await repo.getBulkStockUpdates({ limit: 20, skip: 0 });
      expect(r.status).toBe(true);
      expect(r.data).toEqual(runs);
      expect(r.total).toBe(4);
    });
  });

  describe('bulkSetMargin', () => {
    const ctx = { branchId: FAKE_BRANCH, userName: 'admin', userId: 'u1' };
    const withDb = () => {
      BaseModel.getDb = jest.fn().mockResolvedValue({
        collection: () => ({
          insertMany: () => Promise.resolve({}),
          insertOne: () => Promise.resolve({}),
        }),
      });
    };

    test('margin mode sets selling = cost / (1 - margin)', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([{ _id: FAKE_ID, name: 'A', company_price: 60, selling_price: 0, mrp_price: 200 }])
      );
      const r = await repo.bulkSetMargin({ scope: 'all', margin: 40, mode: 'margin' }, ctx);
      expect(r.data.updated).toBe(1);
      expect(col.updateOne.mock.calls[0][1].$set.selling_price).toBe(100); // 60 / 0.6
    });

    test('markup mode sets selling = cost * (1 + margin)', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([{ _id: FAKE_ID, name: 'A', company_price: 40, selling_price: 0, mrp_price: 200 }])
      );
      const r = await repo.bulkSetMargin({ scope: 'all', margin: 40, mode: 'markup' }, ctx);
      expect(r.data.updated).toBe(1);
      expect(col.updateOne.mock.calls[0][1].$set.selling_price).toBe(56); // 40 * 1.4
    });

    test('items with no cost are left alone and counted', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([{ _id: 'z', name: 'Z', company_price: 0, selling_price: 10, mrp_price: 100 }])
      );
      const r = await repo.bulkSetMargin({ scope: 'all', margin: 40, mode: 'margin' }, ctx);
      expect(r.data.updated).toBe(0);
      expect(r.data.noCost).toBe(1);
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('skipViolations skips items whose margin price would exceed MRP', async () => {
      withDb();
      col.find.mockReturnValue(
        mkChain([
          { _id: '1', name: 'overMrp', company_price: 90, selling_price: 0, mrp_price: 100 }, // 150 > 100
          { _id: '2', name: 'ok', company_price: 60, selling_price: 0, mrp_price: 200 }, // 100 <= 200
        ])
      );
      const r = await repo.bulkSetMargin(
        { scope: 'all', margin: 40, mode: 'margin', skipViolations: true },
        ctx
      );
      expect(r.data.updated).toBe(1);
      expect(r.data.skipped).toBe(1);
    });

    test('rejects a margin of 100% or more in margin mode', async () => {
      const r = await repo.bulkSetMargin({ scope: 'all', margin: 100, mode: 'margin' }, ctx);
      expect(r.status).toBe(false);
    });
  });

  describe('previewBulkUpdatePrices', () => {
    test('flags items an increase would push over MRP, without writing', async () => {
      col.find.mockReturnValue(
        mkChain([
          { name: 'a', selling_price: 100, mrp_price: 105, company_price: 10 }, // -> 110 > 105
          { name: 'b', selling_price: 100, mrp_price: 200, company_price: 10 }, // -> 110 ok
        ])
      );
      const r = await repo.previewBulkUpdatePrices(
        { scope: 'all', field: 'selling_price', op: 'percent', value: 10, direction: 'increase' },
        {}
      );
      expect(r.status).toBe(true);
      expect(r.data.willChange).toBe(2);
      expect(r.data.exceedsMrpCount).toBe(1);
      expect(r.data.exceedsMrp[0].name).toBe('a');
      expect(r.data.belowCostCount).toBe(0);
      expect(col.updateOne).not.toHaveBeenCalled(); // dry run
    });

    test('flags items a decrease would drop below cost', async () => {
      col.find.mockReturnValue(
        mkChain([{ name: 'c', selling_price: 100, mrp_price: 200, company_price: 95 }]) // -10% -> 90 < 95
      );
      const r = await repo.previewBulkUpdatePrices(
        { scope: 'all', field: 'selling_price', op: 'percent', value: 10, direction: 'decrease' },
        {}
      );
      expect(r.data.belowCostCount).toBe(1);
      expect(r.data.belowCost[0].name).toBe('c');
    });
  });

  describe('getDataChanges', () => {
    test('delegates to BaseModel', async () => {
      await repo.getDataChanges('items', '2026-01-01');
      expect(BaseModel.getAllDataChanges).toHaveBeenCalledWith(
        'items',
        'items',
        '2026-01-01',
        expect.any(Object)
      );
    });
  });

  describe('getCategoryItemsReport', () => {
    test('returns report', async () => {
      col.aggregate.mockReturnValue(
        mkAgg([
          { _id: { category_id: FAKE_ID, category_name: 'A' }, selling_price: 100, item_count: 2 },
        ])
      );
      const r = await repo.getCategoryItemsReport({
        branchIds: [FAKE_BRANCH],
        startingDate: '2026-01-01',
        endingDate: '2026-12-31',
        page: 1,
        limit: 5,
      });
      expect(r.status).toBe(true);
    });
    test('returns error on exception', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      const r = await repo.getCategoryItemsReport({ branchIds: [FAKE_BRANCH] });
      expect(r.status).toBe(false);
    });
  });

  describe('updateStock', () => {
    test('updates stock', async () => {
      const r = await repo.updateStock(FAKE_ID, 5);
      expect(r.modifiedCount).toBe(1);
      expect(col.updateOne).toHaveBeenCalledWith(
        {
          _id: FAKE_ID,
          $or: [
            { available_quantity: { $exists: false } },
            { $expr: { $isNumber: '$available_quantity' } },
          ],
        },
        [
          {
            $set: {
              available_quantity: {
                $round: [{ $add: [{ $ifNull: ['$available_quantity', 0] }, 5] }, 9],
              },
              updated_date: expect.any(Date),
            },
          },
        ]
      );
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.updateStock(FAKE_ID, 5)).rejects.toThrow('fail');
    });
  });

  describe('deductStockIfAvailable sync timestamp', () => {
    test('stamps the same atomic write as the guarded stock deduction', async () => {
      col.findOneAndUpdate = jest.fn().mockResolvedValue({ _id: FAKE_ID, available_quantity: 8 });
      const result = await repo.deductStockIfAvailable(FAKE_ID, 2);
      expect(result.available_quantity).toBe(8);
      expect(col.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: FAKE_ID,
          track_inventory: { $in: [true, 'true'] },
          negative_stock: { $ne: true },
          $expr: {
            $let: {
              vars: { stock: expect.any(Object) },
              in: {
                $and: [{ $gte: ['$$stock', 2] }, { $lte: ['$$stock', Number.MAX_SAFE_INTEGER] }],
              },
            },
          },
        },
        [
          {
            $set: {
              available_quantity: { $round: [{ $add: [expect.any(Object), -2] }, 9] },
              updated_date: expect.any(Date),
            },
          },
        ],
        { returnDocument: 'after' }
      );
    });
    test('does not retry an unavailable deduction with an unguarded write', async () => {
      col.findOneAndUpdate = jest.fn().mockResolvedValue(null);
      expect(await repo.deductStockIfAvailable(FAKE_ID, 2)).toBeNull();
      expect(col.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('updateQuantity', () => {
    test('updates quantity', async () => {
      const r = await repo.updateQuantity(FAKE_ID, -2);
      expect(r.modifiedCount).toBe(1);
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.updateQuantity(FAKE_ID, -2)).rejects.toThrow('fail');
    });
  });

  describe('findItemById', () => {
    test('calls findOne via BaseModel', async () => {
      col.findOne.mockResolvedValue({ _id: FAKE_ID });
      const r = await repo.findItemById(FAKE_ID);
      expect(col.findOne).toHaveBeenCalled();
      expect(r).toEqual({ _id: FAKE_ID });
    });
    test('rethrows error', async () => {
      repo.getCollection.mockRejectedValueOnce(new Error('fail'));
      await expect(repo.findItemById(FAKE_ID)).rejects.toThrow('fail');
    });
  });

  /*
   * Which branch a storefront request means, and the one rule that matters.
   *
   * The STORE ADDRESS is the only way in from outside. A branch's raw database
   * id appears in every authenticated response and is no secret, so a public
   * endpoint that accepted one would let anybody who had ever seen an id read
   * a shop that deliberately never opened a channel - which is exactly what
   * the old accessQr did.
   *
   * `branchId` is a separate parameter, not a value the same parameter might
   * turn out to hold, so the guard is a property of the CALLING ROUTE and
   * cannot be lost by a store address happening to look like an id.
   */
  /*
   * WHAT A WAITER IS SHOWN, AND WHAT A CUSTOMER IS SHOWN.
   *
   * `ecommerce` is the box a shop ticks to say "sell this on the internet".
   * Requiring it is right for a customer's phone. It is wrong for the captain
   * app, which is staff standing in the shop selling the shop's own catalogue.
   *
   * The moment a shop configured a store address, every handset in the
   * building reported "No products found for this branch. Please contact admin
   * to configure items" - about a shop with a full menu. A waiter cannot act
   * on that and the admin has nothing to fix.
   */
  describe('what kind of shop, and whether paying offline finishes an order', () => {
    const SettingsRepository = require('../../../src/repositories/settings.repository');

    const storefrontFor = async (online_ordering, tableOptions) => {
      const branch = { _id: FAKE_ID, license: FAKE_ID, online_ordering };
      jest.spyOn(repo, '_storefrontBranch').mockResolvedValue(branch);
      jest
        .spyOn(SettingsRepository.prototype, 'resolveGroup')
        .mockResolvedValue({ status: true, data: { values: { table_options: tableOptions } } });
      col.aggregate.mockReturnValue(mkAgg([]));
      const result = await repo.storefront({});
      expect(result.status).toBe(true);
      return result.data;
    };

    test('the Restaurant module makes it a restaurant, with a note for the kitchen', async () => {
      /* The Features page saves the switch as the STRING 'true'; older saves
         hold a boolean; the console's own cache says 'enable'. The first cut
         read only the cache's word and made every shop a shop. */
      for (const stored of ['true', true, 'enable', 1]) {
        const data = await storefrontFor({ store_id: 'AZ100' }, stored);
        expect(data.store.kind).toBe('restaurant');
        expect(data.features.notes).toBe(true);
      }
    });

    test('without it the page is told this is a shop', async () => {
      for (const stored of ['false', false, 'disable', undefined, '']) {
        const data = await storefrontFor({ store_id: 'AZ100' }, stored);
        expect(data.store.kind).toBe('retail');
        expect(data.features.notes).toBe(false);
      }
    });

    test('a shop with no gateway takes payment at the counter', async () => {
      /* The page refused every such shop: "has not set up a way to pay
         online yet", which turned the ordering page into a menu. */
      const data = await storefrontFor(
        { store_id: 'AZ100', payment_razorpay: false, payment_cod: false },
        'enable'
      );
      expect(data.payment.offline).toBe(true);
    });

    test('a shop that takes online payment and switched offline off is prepaid only', async () => {
      const data = await storefrontFor(
        { store_id: 'AZ100', payment_razorpay: true, payment_cod: false },
        'enable'
      );
      expect(data.payment.offline).toBe(false);
      expect(data.payment.razorpay).toBe(true);
    });

    test('a shop that takes online payment and left offline on offers both', async () => {
      const data = await storefrontFor(
        { store_id: 'AZ100', payment_razorpay: true, payment_cod: true },
        'enable'
      );
      expect(data.payment.offline).toBe(true);
    });
  });

  describe('what a customer is shown, and what a waiter is shown', () => {
    const salesChannels = require('../../../src/utils/sales-channels');

    /* The $match the aggregation was built with, for one channel. */
    const filterFor = async (channel) => {
      const branch = { _id: FAKE_ID, license: FAKE_ID, online_ordering: { store_id: 'AZ100' } };
      jest.spyOn(repo, '_storefrontBranch').mockResolvedValue(branch);
      col.aggregate.mockReturnValue(mkAgg([]));
      await repo.storefront(channel ? { channel } : {});
      const pipeline = col.aggregate.mock.calls[0][0];
      return JSON.stringify(pipeline[0].$match);
    };

    test('a CUSTOMER sees the menu: everything the shop has not taken off this channel', async () => {
      const match = await filterFor(salesChannels.CHANNEL.ONLINE);
      expect(match).toContain('show_on_menu');
      expect(match).toContain('channel_off');
      expect(match).toContain('"online"');
      /*
       * The legacy per-item "show on kiosk" tick is not a gate any more.
       *
       * It emptied every ordering page whose shop had never ticked it - the
       * menu beside it listed the whole catalogue - and a shop that has just
       * been given its store address has never seen the box.
       */
      expect(match).not.toContain('ecommerce');
      expect(match).not.toContain('isAvailable');
    });

    test('the shop machine is a customer with its own exception list', async () => {
      const match = await filterFor(salesChannels.CHANNEL.KIOSK);
      expect(match).toContain('show_on_menu');
      expect(match).toContain('"kiosk"');
      expect(match).not.toContain('"online"');
      expect(match).not.toContain('ecommerce');
    });

    test('Captain distinguishes untracked dishes, counted stock and a kitchen hold', async () => {
      const branch = { _id: FAKE_ID, license: FAKE_ID, online_ordering: {} };
      jest.spyOn(repo, '_storefrontBranch').mockResolvedValue(branch);
      const rows = [false, 'false', true, undefined, false].map((track_inventory, i) => ({
        id: String(i),
        name: 'Dish ' + i,
        track_inventory,
        negative_stock: false,
        available_quantity: 0,
      }));
      Object.assign(rows[4], {
        sold_out_on: new Date(),
        available_quantity: 3,
        negative_stock: true,
      });
      col.aggregate.mockReturnValue(mkAgg([{ category_name: 'Food', items: rows }]));
      const result = await repo.storefront({ channel: salesChannels.CHANNEL.TABLESIDE });
      expect(result.status).toBe(true);
      expect(col.aggregate.mock.calls[0][0][1].$group.items.$push.track_inventory).toBe(
        '$track_inventory'
      );
      const items = result.data.products.flatMap((group) => group.items);
      expect(items.map((item) => item.negative_stock)).toEqual([true, true, false, false, false]);
      expect(items[4]).toMatchObject({ sold_out_today: true, available_quantity: 0 });
    });

    test('a WAITER sees the shop catalogue, not the online subset', async () => {
      /* The bug, reported from a real handset: a shop with a store address and
         a full menu showed a captain app with nothing in it. */
      const match = await filterFor(salesChannels.CHANNEL.TABLESIDE);
      expect(match).not.toContain('ecommerce');
      expect(match).not.toContain('isAvailable');
      expect(match).not.toContain('show_on_menu');
      expect(match).toContain('"tableside"');
    });

    test('the default is still the customer, so nothing deployed changes', async () => {
      /* accessQr and the storefront pass no channel and get the phone's list. */
      const match = await filterFor(null);
      expect(match).toContain('show_on_menu');
      expect(match).toContain('"online"');
      expect(match).not.toContain('ecommerce');
    });

    test('both are still scoped to the branch and the licence', async () => {
      for (const channel of [salesChannels.CHANNEL.ONLINE, salesChannels.CHANNEL.TABLESIDE]) {
        const match = await filterFor(channel);
        expect(match).toContain('branch_access.branch_id');
        expect(match).toContain('license');
      }
    });
  });

  describe('_storefrontBranch', () => {
    test('a public caller names a STORE ADDRESS, and only that is looked up', async () => {
      await repo._storefrontBranch({ storeId: 'AZ100' });
      expect(col.findOne).toHaveBeenCalledWith({ 'online_ordering.store_id': 'AZ100' });
    });

    test('a raw id passed as a store address stays a store address', async () => {
      /* The id is a legal string. If this ever falls back to _id, a public
         route becomes a catalogue reader for every branch in the estate. */
      await repo._storefrontBranch({ storeId: FAKE_ID });
      expect(col.findOne).toHaveBeenCalledWith({ 'online_ordering.store_id': FAKE_ID });
    });

    test('a STAFF caller may name the branch itself', async () => {
      await repo._storefrontBranch({ branchId: FAKE_ID });
      const selector = col.findOne.mock.calls[0][0];
      expect(Object.keys(selector)).toEqual(['_id']);
    });

    test('a staff caller may still name a store address', async () => {
      const { ObjectId } = require('mongodb');
      ObjectId.isValid.mockReturnValueOnce(false);
      await repo._storefrontBranch({ branchId: 'AZ100' });
      expect(col.findOne).toHaveBeenCalledWith({ 'online_ordering.store_id': 'AZ100' });
    });
  });
});
