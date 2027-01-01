'use strict';

/*
 * THE IMPORT CARRIES THE DISH, NOT ONLY THE PRICE.
 *
 * Owner: "azure coastal kitchen production you need to fill the details of
 * menu. description and nutrition, veg or non veg, other all details needs to
 * be filled one by one. very detailed... also cross selling also do that."
 *
 * Every one of those fields already had a box on the item screen. What was
 * missing was a way to fill in a whole menu without opening a form per dish -
 * the import carried the price-and-stock columns and set `description` to
 * empty on the way past.
 *
 * What is pinned here is the behaviour of the DOOR, which is where this can go
 * wrong quietly and expensively:
 *
 *   an ordinary price re-import must not touch a menu somebody wrote;
 *   a column that IS there must be written, including back to empty;
 *   pairings arrive as names and are resolved after every row exists;
 *   a name nobody recognises is reported, never guessed at.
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
  const m = jest.fn((id) => ({
    toString: () => id,
    toHexString: () => id,
    equals: (other) => other?.toHexString?.() === id,
  }));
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
        return Promise.resolve();
      }
      updateItemNameInStockLogs() {
        return Promise.resolve();
      }
    }
);

jest.mock('../../../src/models/base.model', () => {
  function MockBaseModel(c) {
    this.collectionName = c;
  }
  MockBaseModel.prototype.getCollection = jest.fn();
  MockBaseModel.prototype.toObjectId = jest.fn((id) => id);
  MockBaseModel.prototype.checkPlan = jest.fn().mockResolvedValue(0);
  MockBaseModel.simplifyFields = jest.fn((d) => d);
  MockBaseModel.getSelectFields = jest.fn(() => ({}));
  MockBaseModel.currentTimeZone = 'Asia/Kolkata';
  MockBaseModel.license = null;
  return MockBaseModel;
});

const BaseModel = require('../../../src/models/base.model');
const ItemRepository = require('../../../src/repositories/item.repository');

const BRANCH = '64f9a1c2e3b4d5e6f7000002';
const LICENSE = '64f9a1c2e3b4d5e6f7000003';

/* The eighteen columns the export has produced for years, plus whatever the
   test is actually about. */
const row = (extra = {}) => ({
  name: 'Chicken Biryani',
  itemid: 'BIR-1',
  barcode_id: '',
  supplier_name: 'Kitchen',
  category_name: 'Biryani',
  discount_amount: 0,
  discount_percentage: 0,
  tax: 5,
  tax_type: 'exclusive',
  mrp_price: 260,
  company_price: 120,
  selling_price: 240,
  available_quantity: 50,
  unit: 'qty',
  sort_order: 1,
  ...extra,
});

describe('a menu filled in from a file', () => {
  let repo;
  let col;
  let inserted;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    inserted = 0;
    col = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        toArray: jest.fn().mockResolvedValue([]),
      }),
      findOne: jest.fn().mockResolvedValue(null),
      /* The import also creates the supplier, category, tax and unit a row
         names, so an id that counts inserts would depend on which of those
         already existed. Naming the item ids after the dish keeps what the
         pairings assert readable. */
      insertOne: jest.fn(async (doc) => {
        inserted += 1;
        const isItem = doc && doc.itemid !== undefined;
        return { insertedId: isItem ? `item-${doc.name}` : `other-${inserted}` };
      }),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      countDocuments: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    };
    repo = new ItemRepository();
    BaseModel.prototype.getCollection.mockResolvedValue({
      find: jest.fn().mockReturnValue({ toArray: async () => [] }),
    });
    const ledger = {
      findOne: jest.fn().mockResolvedValue(null),
      insertOne: jest.fn(),
      updateOne: jest.fn(),
      find: jest.fn(() => ({ toArray: async () => [] })),
      replaceOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    repo.getCollection = jest.fn(async (name) => (name === 'csv_import_history' ? ledger : col));
    repo.logItemChanges = jest.fn().mockResolvedValue();
  });

  afterEach(() => jest.restoreAllMocks());

  const run = (rows) => repo.importItems(rows, { branchId: BRANCH, licenseId: LICENSE });

  test('ordinary CSV resumes saved history only after validation without replaying sold stock', async () => {
    const ledger = await repo.getCollection('csv_import_history');
    const old = { _id: 'item', selling_price: 10, available_quantity: 8 };
    col.findOne.mockResolvedValueOnce(old);
    repo.logItemChanges.mockRejectedValueOnce(new Error('Interrupted'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const input = [row({ selling_price: 22 })];
    const first = await run(input);
    log.mockRestore();
    expect(first.status).toBe(false);
    const intent = ledger.replaceOne.mock.calls[0][1];
    const saved = { ...old, ...itemUpdate(), available_quantity: 5 };
    expect(saved.last_import_write).toEqual(intent.stamp);
    expect(saved).not.toHaveProperty('oldValues');
    col.findOne.mockResolvedValue(saved);
    ledger.find.mockReturnValue({ toArray: async () => [{ ...intent, _id: old._id }] });
    col.updateOne.mockClear();
    repo.logItemChanges.mockClear();
    expect((await run([row({ selling_price: 23 })])).status).toBe(false);
    expect(repo.logItemChanges).not.toHaveBeenCalled();
    repo.logItemChanges.mockResolvedValueOnce(0);
    const resumed = await run(input);
    expect(resumed.status).toBe(true);
    expect(resumed.message).toContain('1 previously saved');
    expect(resumed.message).not.toContain('history repair');
    expect(repo.logItemChanges).toHaveBeenCalledWith(
      expect.objectContaining({ _id: old._id }),
      expect.objectContaining({ selling_price: 10 }),
      expect.objectContaining({ selling_price: 22 }),
      expect.objectContaining({ userName: intent.userName }),
      'Import',
      undefined,
      { importStamp: intent.stamp, at: intent.at, csv: true }
    );
    const receipt = ledger.replaceOne.mock.calls[1][1];
    expect(receipt).toMatchObject({ done: true, recovered: true });
    // Without a file receipt a missing or replaced first item cannot
    // turn into a create or permit another row to overwrite a sale.
    ledger.find.mockImplementation((query) => ({
      toArray: async () =>
        query.$or?.some((term) => term.digest === intent.digest && term.recovered)
          ? [{ ...receipt, _id: old._id }]
          : [],
    }));
    col.insertOne.mockClear();
    for (const current of [null, { ...saved, last_import_write: null }]) {
      col.findOne.mockResolvedValue(current);
      expect(await run(input)).toMatchObject({ status: false, code: 'stale_catalog_review' });
    }
    expect(col.insertOne).not.toHaveBeenCalled();
    expect(col.updateOne).not.toHaveBeenCalled();
    col.findOne.mockResolvedValue(saved);
    // The next import may have replaced the entire per-item checkpoint.
    // The independent file guard must still refuse an incomplete replay.
    const [filter, write] = ledger.updateOne.mock.calls[0];
    expect(filter._id).toBe('recovery:' + intent.digest);
    ledger.find.mockReturnValue({ toArray: async () => [{ ...filter, ...write.$setOnInsert }] });
    expect(await run(input)).toMatchObject({ status: false, code: 'stale_catalog_review' });
    expect(col.updateOne).not.toHaveBeenCalled();
    const batch = ledger.insertOne.mock.calls[0][0];
    ledger.find.mockReturnValue({ toArray: async () => [{ ...receipt, _id: old._id }, batch] });
    expect(await run(input)).toMatchObject({
      status: true,
      data: [],
      message: expect.stringContaining('unchanged'),
    });
    col.findOne.mockResolvedValue({ ...saved, stock_locations: ['Edited'] });
    expect(await run(input)).toMatchObject({
      status: false,
      message: expect.stringContaining('Review'),
    });
    expect(repo.logItemChanges).toHaveBeenCalledTimes(1);
    expect(col.updateOne).not.toHaveBeenCalled();
  });

  test('recovery compares normalized CSV fields independent of column and row order', async () => {
    const ledger = await repo.getCollection('csv_import_history');
    const first = row({ company_price: '  ', available_quantity: '8.00' });
    const second = row({ name: 'Tea', itemid: 'TEA', stock_locations: 'Top\nLower' });
    const reorder = (item) => Object.fromEntries(Object.entries(item).reverse());
    const key = async (records) => {
      ledger.find.mockClear();
      expect((await run(records)).status).toBe(true);
      const query = ledger.find.mock.calls[0][0];
      return query.$or.find((term) => term.recovered).digest;
    };
    const original = await key([first, second]);
    const equivalent = reorder({ ...first, available_quantity: 8 });
    delete equivalent.company_price;
    expect(await key([reorder(second), equivalent])).toBe(original);
    expect(await key([{ ...equivalent, company_price: 0 }, second])).not.toBe(original);
    expect(await key([equivalent, { ...second, stock_locations: 'Lower\nTop' }])).not.toBe(
      original
    );
    ledger.find.mockReturnValue({ toArray: async () => [{ _id: 'recovery:' + original }] });
    col.insertOne.mockClear();
    col.updateOne.mockClear();
    expect(await run([reorder(second), equivalent])).toMatchObject({
      status: false,
      code: 'stale_catalog_review',
    });
    expect(col.insertOne).not.toHaveBeenCalled();
    expect(col.updateOne).not.toHaveBeenCalled();
  });

  /** The document the import inserted, ignoring the collections it creates. */
  const insertedItem = () => {
    const calls = col.insertOne.mock.calls.map(([doc]) => doc);
    return calls.find((doc) => doc && doc.itemid !== undefined);
  };

  /** The $set of the last update that was not the pairing pass. */
  const itemUpdate = () => {
    const calls = col.updateOne.mock.calls.filter(([, update]) => update && update.$set);
    const notPairing = calls.filter(([, update]) => !('goes_with' in update.$set));
    return notPairing.length ? notPairing[notPairing.length - 1][1].$set : null;
  };

  /* ------------------------------------------- the file that says nothing */

  test.each([
    ['itemid', 'TS-PARENT'],
    ['barcode_id', ' ts-parent '],
    ['itemid', '00123'],
    ['barcode_id', '00123'],
    ['itemid', 'CAFE\u0301'],
  ])(
    'rejects reserved linked identifiers in %s (%s) before ordinary writes',
    async (field, value) => {
      const find = jest.fn().mockReturnValue({
        toArray: async () => [
          { variant_catalog_parent: { sku: 'TS-PARENT', barcode: '00123' } },
          { del_status: 1, variant_catalog_parent: { sku: 'Caf\u00e9' } },
        ],
      });
      BaseModel.prototype.getCollection.mockResolvedValueOnce({ find });
      const result = await run([row(), row({ name: 'Other', itemid: 'OTHER', [field]: value })]);
      expect(result.status).toBe(false);
      expect(result.data[0].row).toBe(3);
      expect(result.message).toContain('reserved for a variant parent');
      expect(find).toHaveBeenCalledTimes(1);
      const [filter] = find.mock.calls[0];
      expect(String(filter.license)).toBe(LICENSE);
      expect(String(filter.$or[0]['branch_access.branch_id'])).toBe(BRANCH);
      expect(String(filter.$or[1].branch_id)).toBe(BRANCH);
      expect(filter).not.toHaveProperty('del_status');
      expect(col.insertOne).not.toHaveBeenCalled();
      expect(col.updateOne).not.toHaveBeenCalled();
      expect(repo.logItemChanges).not.toHaveBeenCalled();
    }
  );

  test('a later conflict stops even a resumed import before journal recovery', async () => {
    const find = jest.fn().mockReturnValue({
      toArray: async () => [{ variant_catalog_parent: { sku: 'RESERVED' } }],
    });
    BaseModel.prototype.getCollection.mockResolvedValueOnce({ find });
    const session = {};
    const journal = {
      prepare: jest.fn(),
      get writes() {
        throw new Error('Do not start recovery for this batch');
      },
    };
    const result = await repo.withImportLock(
      [row(), row({ name: 'Other', itemid: 'RESERVED', stock_locations: 'Shelf A' })],
      { branchId: BRANCH, licenseId: LICENSE },
      (apply) => apply(session, journal)
    );
    expect(result.status).toBe(false);
    expect(result.data[0].row).toBe(3);
    expect(find.mock.calls[0][1].session).toBe(session);
    expect(journal.prepare).not.toHaveBeenCalled();
    expect(repo.logItemChanges).not.toHaveBeenCalled();
    expect(col.findOne).not.toHaveBeenCalled();
  });

  test('a retained alternate on a later row blocks pending history recovery', async () => {
    BaseModel.prototype.getCollection.mockResolvedValueOnce({
      find: () => ({ toArray: async () => [{ variant_catalog_parent: { barcode: 'P-9' } }] }),
    });
    const id = { equals: () => true };
    col.findOne
      .mockResolvedValueOnce({ _id: id, last_import_write: id })
      .mockResolvedValueOnce({ _id: 'other', barcodes: [' p-9 '] });
    const journal = {
      writes: [{ id, stamp: id, before: ['previous'] }],
      history: { oldValues: {}, newValues: {} },
    };
    const result = await repo.withImportLock(
      [row(), row({ name: 'Other', itemid: 'OTHER' })],
      { branchId: BRANCH, licenseId: LICENSE },
      (apply) => apply(undefined, journal)
    );
    expect(result.status).toBe(false);
    expect(result.data[0].row).toBe(3);
    expect(result.message).toContain('saved barcode');
    expect(repo.logItemChanges).not.toHaveBeenCalled();
    expect(col.updateOne).not.toHaveBeenCalled();
    expect(col.insertOne).not.toHaveBeenCalled();
  });

  test.each([{ barcode_id: 'p-9' }, { barcodes: ['P-9'] }])(
    'a resumed item with a reserved code cannot repair history (%p)',
    async (codes) => {
      BaseModel.prototype.getCollection.mockResolvedValueOnce({
        find: () => ({ toArray: async () => [{ variant_catalog_parent: { sku: 'P-9' } }] }),
      });
      const id = { equals: () => true };
      col.findOne.mockResolvedValueOnce({ _id: id, last_import_write: id, ...codes });
      const journal = {
        writes: [{ id, stamp: id, before: ['previous'] }],
        history: { oldValues: {}, newValues: {} },
      };
      const result = await repo.withImportLock(
        [row()],
        { branchId: BRANCH, licenseId: LICENSE },
        (apply) => apply(undefined, journal)
      );
      expect(result.status).toBe(false);
      expect(result.message).toContain('saved barcode');
      expect(repo.logItemChanges).not.toHaveBeenCalled();
    }
  );

  test('valid journal replay repairs history only after the reviewed snapshot matches', async () => {
    const id = { equals: () => true };
    const saved = { _id: id, last_import_write: id, name: row().name };
    col.find.mockReturnValue({ limit: jest.fn().mockReturnThis(), toArray: async () => [saved] });
    col.findOne.mockResolvedValue(saved);
    const journal = {
      writes: [{ id, stamp: id, before: ['previous'] }],
      history: { oldValues: {}, newValues: {} },
    };
    const resume = (options) =>
      repo.withImportLock([row()], { branchId: BRANCH, licenseId: LICENSE, ...options }, (apply) =>
        apply(undefined, journal)
      );
    const preview = await resume({ validateOnly: true });
    expect(preview.status).toBe(true);
    journal.reviewedFingerprint = preview.data.fingerprint;
    expect((await resume({ expectedCatalog: 'stale' })).code).toBe('stale_catalog_review');
    expect(repo.logItemChanges).not.toHaveBeenCalled();
    expect((await resume({ expectedCatalog: preview.data.fingerprint })).status).toBe(true);
    expect(repo.logItemChanges).toHaveBeenCalledTimes(1);
    expect(col.updateOne).not.toHaveBeenCalled();
    expect(col.insertOne).not.toHaveBeenCalled();
  });

  describe('optional stock locations', () => {
    test('new rows normalize picking order and de-duplicate labels', async () => {
      const result = await run([row({ stock_locations: ' Rack A\r\nShelf 2\nrack a' })]);
      expect(result.status).toBe(true);
      expect(insertedItem().stock_locations).toEqual(['Rack A', 'Shelf 2']);
    });

    test('an unambiguous match updates labels without changing branch ownership', async () => {
      col.find.mockReturnValueOnce({
        limit: () => ({ toArray: async () => [{ _id: 'old', branch_id: BRANCH }] }),
      });
      expect((await run([row({ stock_locations: 'A\nB' })])).status).toBe(true);
      expect(itemUpdate().stock_locations).toEqual(['A', 'B']);
      expect(itemUpdate()).not.toHaveProperty('branch_id');
      expect(itemUpdate()).not.toHaveProperty('branch_access');
    });

    test.each([
      [[{ branch_id: BRANCH }, { branch_id: BRANCH }]],
      [[{ branch_id: BRANCH, branch_access: [{ branch_id: 'other' }] }]],
    ])('ambiguous or shared matches stop before writes (%p)', async (matches) => {
      col.find.mockReturnValueOnce({ limit: () => ({ toArray: async () => matches }) });
      const result = await run([row({ stock_locations: 'Rack 5' })]);
      expect(result.status).toBe(false);
      expect(result.data[0].row).toBe(2);
      expect(col.insertOne).not.toHaveBeenCalled();
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test.each([undefined, '', '  ', null, []])('blank %p keeps saved locations', async (value) => {
      col.findOne.mockResolvedValueOnce({ _id: 'old', stock_locations: ['Rack A'] });
      expect((await run([row({ stock_locations: value })])).status).toBe(true);
      expect(itemUpdate()).not.toHaveProperty('stock_locations');
    });

    test.each([{ selling_price: 'invalid' }, { name: '' }])(
      'retain the translated required-field and number message for %p',
      async (invalid) => {
        const result = await run([row({ ...invalid, stock_locations: 'Rack A' })]);
        expect(result.status).toBe(false);
        expect(result.message).toBe(
          'CSV validation failed. Correct the listed required fields and numbers; nothing was imported.'
        );
        expect(col.insertOne).not.toHaveBeenCalled();
        expect(col.updateOne).not.toHaveBeenCalled();
      }
    );

    test.each(['x'.repeat(121), 'A\tB', Array(13).fill('A'), [42]])(
      'invalid locations refuse the whole file before any writes (%p)',
      async (value) => {
        const result = await run([row(), row({ name: 'Other', stock_locations: value })]);
        expect(result.status).toBe(false);
        expect(result.data[0].row).toBe(3);
        expect(result.data[0].status).toContain('stock_locations');
        expect(result.message).toBe(
          'CSV validation failed. Correct the listed fields. Nothing was imported.'
        );
        expect(col.insertOne).not.toHaveBeenCalled();
        expect(col.updateOne).not.toHaveBeenCalled();
      }
    );
  });

  describe('optional numeric item columns', () => {
    const blanks = {
      discount_amount: undefined,
      discount_percentage: '',
      mrp_price: '  ',
      company_price: null,
    };

    test('a new item with empty discounts, MRP and cost gets numeric zeroes', async () => {
      const result = await run([row({ ...blanks, name: '3/4" Sample fitting' })]);
      expect(result.status).toBe(true);
      const saved = insertedItem();
      expect(saved.name).toBe('3/4" Sample fitting');
      for (const field of Object.keys(blanks)) expect(saved[field]).toBe(0);
    });

    test('blank cells leave stored values untouched, explicit zero still clears a value', async () => {
      col.findOne.mockResolvedValueOnce({
        _id: 'existing-1',
        discount_amount: 2,
        discount_percentage: 5,
        mrp_price: 260,
        company_price: 120,
      });
      const result = await run([row({ ...blanks, discount_amount: '0', selling_price: '199.99' })]);
      expect(result.status).toBe(true);
      const update = itemUpdate();
      expect(update).toMatchObject({ discount_amount: 0, selling_price: 199.99 });
      for (const field of ['discount_percentage', 'mrp_price', 'company_price']) {
        expect(update).not.toHaveProperty(field);
      }
    });

    test.each([
      ['discount_amount', '-1'],
      ['discount_percentage', '101'],
      ['company_price', 'bad'],
      ['mrp_price', '1,234'],
      ['selling_price', ''],
      ['available_quantity', ''],
    ])('an invalid %s still blocks every row before writes', async (field, value) => {
      const result = await run([row(blanks), row({ name: 'Other', [field]: value })]);
      expect(result.status).toBe(false);
      expect(result.data).toEqual([
        expect.objectContaining({ row: 3, status: expect.stringContaining(field) }),
      ]);
      expect(col.insertOne).not.toHaveBeenCalled();
      expect(col.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('an ordinary price re-import', () => {
    test('DOES NOT TOUCH THE MENU SOMEBODY WROTE', async () => {
      /*
       * The reason the dish fields are spread in rather than listed. Every
       * shop re-imports the eighteen-column export to change prices. If a
       * missing column meant "make it empty", the first price update after a
       * menu was detailed would erase the detailing - silently, and across
       * the whole catalogue at once.
       */
      col.findOne.mockResolvedValueOnce({
        _id: 'existing-1',
        name: 'Chicken Biryani',
        itemid: 'BIR-1',
        description: 'Written by the shop',
        diet: 'non_veg',
        nutrition: { kcal: 520 },
      });

      const result = await run([row({ selling_price: 250 })]);

      expect(result.status).toBe(true);
      const set = itemUpdate();
      expect(set.selling_price).toBe(250);
      expect(set).not.toHaveProperty('description');
      expect(set).not.toHaveProperty('diet');
      expect(set).not.toHaveProperty('nutrition');
      expect(set).not.toHaveProperty('food_tags');
      expect(set).not.toHaveProperty('nutrition_source');
    });

    test('and writes no pairings, because the file did not mention any', async () => {
      col.findOne.mockResolvedValueOnce({ _id: 'existing-1', goes_with: ['keep-me'] });
      await run([row()]);
      const pairingWrites = col.updateOne.mock.calls.filter(
        ([, update]) => update && update.$set && 'goes_with' in update.$set
      );
      expect(pairingWrites).toHaveLength(0);
    });
  });

  /* ------------------------------------------------ the file that says so */

  describe('a file with the dish detail in it', () => {
    test('fills a new dish in, one column at a time', async () => {
      await run([
        row({
          description: 'Long-grain rice, slow-cooked with chicken',
          diet: 'Non Veg',
          food_tags: 'nut_free; gluten free',
          menu_marks: 'signature',
          spice_choice: 'yes',
          prep_note: 'Cook to order',
          prep_minutes: '25',
          calories: '520',
          protein_g: '28',
        }),
      ]);

      const doc = insertedItem();
      expect(doc.description).toBe('Long-grain rice, slow-cooked with chicken');
      expect(doc.diet).toBe('non_veg');
      expect(doc.food_tags).toEqual(['nut_free', 'gluten_free']);
      expect(doc.menu_marks).toEqual(['signature']);
      expect(doc.spice_choice).toBe(true);
      expect(doc.prep_note).toBe('Cook to order');
      expect(doc.prep_minutes).toBe(25);
      expect(doc.nutrition).toEqual({ kcal: 520, protein_g: 28 });
    });

    test('AND THE NUMBERS ARRIVE AS AN ESTIMATE, so no health claim is published', async () => {
      /*
       * `nutrition_source` empty means a person entered these and the menu may
       * publish the calorie figure and every claim it supports. A file cannot
       * be that person by default.
       */
      await run([row({ calories: '520' })]);
      expect(insertedItem().nutrition_source).toBe('estimated');
    });

    test('unless the file says a kitchen stood behind them', async () => {
      await run([row({ calories: '520', nutrition_source: 'kitchen' })]);
      expect(insertedItem().nutrition_source).toBe('');
    });

    test('and an existing dish keeps the nutrients the file did not mention', async () => {
      col.findOne.mockResolvedValueOnce({
        _id: 'existing-1',
        nutrition: { kcal: 400, protein_g: 20, sodium_mg: 800 },
      });
      await run([row({ calories: '520' })]);
      expect(itemUpdate().nutrition).toEqual({ kcal: 520, protein_g: 20, sodium_mg: 800 });
    });

    test('a description emptied on purpose is written back as empty', async () => {
      col.findOne.mockResolvedValueOnce({ _id: 'existing-1', description: 'Old words' });
      await run([row({ description: '' })]);
      expect(itemUpdate().description).toBe('');
    });

    test('and what could not be used is said in the message, not swallowed', async () => {
      const result = await run([row({ food_tags: 'heart_healthy', diet: 'pescatarian' })]);
      expect(result.status).toBe(true);
      expect(result.message).toContain('heart_healthy');
      expect(result.message).toContain('pescatarian');
      expect(result.message).toContain('Chicken Biryani');
    });
  });

  /* ---------------------------------------------------------- the pairings */

  describe('what goes with what', () => {
    test('A FILE PAIRS BY NAME, AND ITS OWN DISHES RESOLVE TO EACH OTHER', async () => {
      /*
       * Owner: "chickent briyani link to chicken 65 or mojito or coke." The
       * file IS the menu, so the dishes a row pairs with are usually rows in
       * the same file that did not exist when that row was written. Hence a
       * second pass, after everything has an id.
       */
      await run([
        row({ name: 'Chicken Biryani', itemid: 'BIR-1', goes_with: 'Chicken 65; Coke' }),
        row({ name: 'Chicken 65', itemid: 'C65-1' }),
        row({ name: 'Coke', itemid: 'COKE-1' }),
      ]);

      const pairing = col.updateOne.mock.calls.find(
        ([, update]) => update && update.$set && 'goes_with' in update.$set
      );
      expect(pairing[1].$set.goes_with).toEqual(['item-Chicken 65', 'item-Coke']);
    });

    test('and the case somebody typed it in does not have to match', async () => {
      await run([
        row({ name: 'Chicken Biryani', itemid: 'BIR-1', goes_with: 'chicken 65' }),
        row({ name: 'Chicken 65', itemid: 'C65-1' }),
      ]);
      const pairing = col.updateOne.mock.calls.find(
        ([, update]) => update && update.$set && 'goes_with' in update.$set
      );
      expect(pairing[1].$set.goes_with).toEqual(['item-Chicken 65']);
    });

    test('a dish the menu does not have is REPORTED, never guessed at', async () => {
      const result = await run([row({ goes_with: 'Sambar' })]);
      expect(result.message).toContain('Sambar');
      expect(result.message).toContain('not a dish here');
      const pairing = col.updateOne.mock.calls.find(
        ([, update]) => update && update.$set && 'goes_with' in update.$set
      );
      expect(pairing[1].$set.goes_with).toEqual([]);
    });

    test('a dish pairs with a dish already on the menu, found once', async () => {
      col.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        toArray: jest.fn().mockResolvedValue([{ _id: 'already-there', name: 'Virgin Mojito' }]),
      });
      await run([row({ goes_with: 'virgin mojito' })]);
      const pairing = col.updateOne.mock.calls.find(
        ([, update]) => update && update.$set && 'goes_with' in update.$set
      );
      expect(pairing[1].$set.goes_with).toEqual(['already-there']);
      /* One lookup for every unresolved name, not one per name. */
      const lookups = col.find.mock.calls.filter(([filter]) => filter && filter.name);
      expect(lookups).toHaveLength(1);
    });

    test('AND A DISH IS NEVER PAIRED WITH ITSELF', async () => {
      await run([row({ name: 'Chicken Biryani', goes_with: 'Chicken Biryani; Chicken 65' })]);
      const pairing = col.updateOne.mock.calls.find(
        ([, update]) => update && update.$set && 'goes_with' in update.$set
      );
      expect(pairing[1].$set.goes_with).not.toContain('item-Chicken Biryani');
    });

    test('and a dish name is looked up as a name, not as a pattern', async () => {
      /* A menu contains "Chicken 65 (Boneless)" and "Dosa - Plain". Handed to
         Mongo unescaped those are regular expressions, which is a query a
         customer-facing field should never be able to write. */
      await run([row({ goes_with: 'Chicken 65 (Boneless)' })]);
      const lookup = col.find.mock.calls.find(([filter]) => filter && filter.name);
      const [pattern] = lookup[0].name.$in;
      expect(pattern.test('Chicken 65 (Boneless)')).toBe(true);
      expect(pattern.test('Chicken 65 Boneless')).toBe(false);
    });
  });

  /* ------------------------------------------------------------ the notes */

  describe('the notes a shop is shown', () => {
    test('stop at three and then count, because a wall of them is not a message', async () => {
      const suffix = repo._importNotesSuffix(['one', 'two', 'three', 'four', 'five']);
      expect(suffix).toContain('one; two; three');
      expect(suffix).toContain('and 2 more');
      expect(suffix).not.toContain('four');
    });

    test('and an import with nothing to say says nothing', async () => {
      expect(repo._importNotesSuffix([])).toBe('');
      expect(repo._importNotesSuffix(null)).toBe('');
      const result = await run([row()]);
      expect(result.message).toBe('Import complete: 1 added');
    });
  });
});
