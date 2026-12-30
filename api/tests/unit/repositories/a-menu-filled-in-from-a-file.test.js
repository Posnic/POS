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
    BaseModel.prototype.getCollection.mockResolvedValue(col);
    const ledger = {
      find: jest.fn(() => ({ toArray: async () => [] })),
      replaceOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      insertOne: jest.fn(),
    };
    repo.getCollection = jest.fn(async (name) => (name === 'csv_import_history' ? ledger : col));
    repo.logItemChanges = jest.fn().mockResolvedValue();
  });

  afterEach(() => jest.restoreAllMocks());

  const run = (rows) => repo.importItems(rows, { branchId: BRANCH, licenseId: LICENSE });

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


  test.each([
    ['itemid', ' cafe\u0301-parent '],
    ['barcode_id', 'CAFÉ-PARENT'],
    ['itemid', '00123'],
    ['barcode_id', '00123'],
  ])('a reserved parent identifier in %s (%s) stops the entire CSV', async (field, value) => {
    repo.getCollection.mockResolvedValue(ItemRepository.withoutTombstones(col));
    col.find.mockReturnValueOnce({
      toArray: async () => [
        { del_status: 1, variant_catalog_parent: { sku: 'Café-Parent', barcode: '00123' } },
      ],
    });
    const result = await run([row(), row({ name: 'Other', itemid: 'OTHER', [field]: value })]);
    expect(result.status).toBe(false);
    expect(result.data[0].row).toBe(3);
    expect(col.find.mock.calls[0][0]).toMatchObject({
      license: expect.anything(),
      $or: expect.any(Array),
      variant_catalog_parent: { $ne: null },
    });
    expect(result.message).toContain('reserved for a variant parent');
    expect(col.insertOne).not.toHaveBeenCalled();
    expect(col.updateOne).not.toHaveBeenCalled();
  });
  /* ------------------------------------------- the file that says nothing */

  describe('optional stock locations', () => {
    test('recover the original price once without resetting sold stock or hiding later edits', async () => {
      const ledger = await repo.getCollection('csv_import_history');
      const original = { _id: 'old', branch_id: BRANCH, selling_price: 10, available_quantity: 6 };
      const input = [row({ selling_price: 20, stock_locations: 'Rack 2' })];
      const match = (item) =>
        col.find.mockReturnValueOnce({
          limit: () => ({ toArray: async () => [item] }),
        });
      match(original);
      repo.logItemChanges.mockRejectedValueOnce(new Error('Interrupted')).mockResolvedValueOnce(1);
      expect((await run(input)).status).toBe(false);
      const intent = ledger.replaceOne.mock.calls[0][1];
      const sold = { ...original, ...itemUpdate(), available_quantity: 4 };
      expect(sold.last_import_write).toEqual(intent.stamp);
      intent.stamp.equals = (value) => value === sold.last_import_write;
      ledger.find.mockReturnValue({ toArray: async () => [intent] });
      col.updateOne.mockClear();
      repo.logItemChanges.mockClear();

      match(sold);
      expect((await run([row({ selling_price: 21, stock_locations: 'Rack 2' })])).status).toBe(
        false
      );
      expect(repo.logItemChanges).not.toHaveBeenCalled();
      match(sold);
      const repaired = await run(input);
      expect(repaired.status).toBe(true);
      expect(repaired.message).toContain('1 history repair');
      expect(repaired.message).not.toContain('updated');
      expect(repo.logItemChanges).toHaveBeenCalledWith(
        expect.objectContaining({ _id: original._id }),
        expect.objectContaining({ selling_price: 10 }),
        expect.objectContaining({ selling_price: 20 }),
        expect.objectContaining({ locationImport: intent }),
        'Import'
      );
      const receipt = ledger.insertOne.mock.calls[0][0];
      ledger.find.mockReturnValue({ toArray: async () => [receipt] });
      match(sold);
      expect((await run(input)).message).toContain('1 unchanged');
      match({ ...sold, stock_locations: ['Edited'] });
      expect(await run(input)).toMatchObject({
        status: false,
        message: expect.stringContaining('Review'),
      });
      expect(repo.logItemChanges).toHaveBeenCalledTimes(1);
      expect(col.updateOne).not.toHaveBeenCalled();
    });

    test('a new row sold before the recovery receipt is never reapplied', async () => {
      const history = require('../../../src/repositories/location-import-history');
      const ledger = await repo.getCollection('csv_import_history');
      const first = row({ stock_locations: ['A'] });
      const second = row({ name: 'Tea', itemid: 'TEA', stock_locations: ['B'] });
      const rows = [first, second];
      const item = { _id: 'old', stock_locations: ['A'], selling_price: 10 };
      const matches = new Map([[first, item]]);
      const start = () =>
        history(repo, rows, matches, LICENSE, BRANCH, {}, [{ field: 'selling_price' }]);
      const initial = await start();
      const intent = await initial.prepare(first, item, { selling_price: 12 });
      item.last_import_write = intent.stamp;
      intent.stamp.equals = (value) => value === intent.stamp;
      item.selling_price = 12;
      ledger.find.mockReturnValue({ toArray: async () => [intent] });
      const recovery = await start();
      const added = { stock_locations: ['B'], selling_price: 5, available_quantity: 25 };
      await recovery.prepareInsert(second, added);
      const created = ledger.insertOne.mock.calls[0][0];
      created.stamp.equals = (value) => value === created.stamp;
      added.available_quantity = 22;
      matches.set(second, added);
      ledger.find.mockReturnValue({ toArray: async () => [intent, created] });
      const retry = await start();
      expect(retry.skipped.get(second)).toBe(added);
      expect(retry.skipped.size).toBe(2);
      const parts = [];
      await retry.finish([], parts);
      expect(parts).toEqual(['2 previously saved']);
      expect(added.available_quantity).toBe(22);
    });

    test('completed location recovery protects stock across layouts and subsets', async () => {
      const history = require('../../../src/repositories/location-import-history');
      const ledger = await repo.getCollection('csv_import_history');
      const first = row({ stock_locations: ['Rack A'], available_quantity: 10 });
      const second = row({
        name: 'Tea',
        itemid: 'TEA',
        stock_locations: ['B'],
        available_quantity: 10,
      });
      const one = { _id: 'a', available_quantity: 8 };
      const two = { _id: 'b', available_quantity: 7 };
      const matches = new Map([
        [first, one],
        [second, two],
      ]);
      const start = (input, existing = matches) =>
        history(repo, input, existing, LICENSE, BRANCH, {}, []);
      const initial = await start([first, second]);
      const intent = await initial.prepare(first, one, first);
      one.last_import_write = intent.stamp;
      one.stock_locations = first.stock_locations;
      intent.stamp.equals = (value) => value === intent.stamp;
      ledger.find.mockReturnValue({ toArray: async () => [intent] });
      const recovery = await start([first, second]);
      await recovery.finish([two], []);
      const receipt = ledger.insertOne.mock.calls[0][0];
      ledger.find.mockReturnValue({ toArray: async () => [receipt] });
      const swapped = Object.fromEntries(Object.entries(second).reverse());
      const reordered = new Map([
        [swapped, two],
        [first, one],
      ]);
      expect((await start([swapped, first], reordered)).result.status).toBe(true);
      two.available_quantity = 6;
      expect((await start([swapped, first], reordered)).result.status).toBe(false);
      const legacy = { ...swapped };
      delete legacy.stock_locations;
      expect((await start([legacy], new Map([[legacy, two]]))).result.status).toBe(false);
      const changed = { ...first, available_quantity: 8 };
      expect(
        (
          await start(
            [changed, legacy],
            new Map([
              [changed, one],
              [legacy, two],
            ])
          )
        ).result.status
      ).toBe(false);
      expect((await start([changed], new Map([[changed, one]]))).result).toBeUndefined();
    });

    test('upgrade an interrupted legacy file receipt before acknowledging any item', async () => {
      const history = require('../../../src/repositories/location-import-history');
      const hash = (value) =>
        require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const ledger = await repo.getCollection('csv_import_history');
      const input = row({ stock_locations: ['Shelf'], available_quantity: 10 });
      const item = { _id: 'a', available_quantity: 8, last_import_write: 'old' };
      const legacy = hash([LICENSE, BRANCH, [input]]);
      const receipt = { _id: legacy, snapshot: hash([item]), branchId: BRANCH, license: LICENSE };
      const intent = {
        _id: item._id,
        digest: legacy,
        branchId: BRANCH,
        stamp: { equals: (value) => value === 'old' },
      };
      const run = (value) =>
        history(repo, [value], new Map([[value, item]]), LICENSE, BRANCH, {}, []);
      ledger.find.mockReturnValue({ toArray: async () => [intent, receipt] });
      ledger.updateOne = jest
        .fn()
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValueOnce({ matchedCount: 1 });
      expect((await run(input)).result.status).toBe(false);
      expect(ledger.replaceOne).not.toHaveBeenCalled();
      expect((await run(input)).result.message).toContain('1 unchanged');
      const [filter, update] = ledger.updateOne.mock.calls[1];
      expect(filter).toMatchObject({
        _id: legacy,
        snapshot: receipt.snapshot,
        license: LICENSE,
        branchId: BRANCH,
      });
      expect(ledger.replaceOne.mock.calls[0][1].digest).toBe(update.$set.canonicalDigest);
      const upgraded = { ...receipt, ...update.$set };
      ledger.find.mockReturnValue({ toArray: async () => [upgraded] });
      const swapped = Object.fromEntries(Object.entries(input).reverse());
      expect((await run(swapped)).result.status).toBe(true);
      item.available_quantity = 7;
      expect((await run(swapped)).result.status).toBe(false);
      expect(repo.logItemChanges).not.toHaveBeenCalled();
    });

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
