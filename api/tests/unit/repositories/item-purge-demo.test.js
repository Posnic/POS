'use strict';

const ItemRepository = require('../../../src/repositories/item.repository');

/*
 * Removing the demo data for good.
 *
 * The switch hides and is reversible. This destroys, so the whole value of it
 * is in what it DECLINES to touch, and that is what these tests are about.
 *
 * A demo item exists to be rung up - that is how somebody finds out whether
 * the till suits them - and a sale line stores item_id. Delete the item and
 * the sale becomes a purchase of a product that does not exist. The sale is
 * real even though the product was not, so nothing puts that right afterwards.
 *
 * And a sample whose price a shop has changed is not a sample any more. By the
 * time they press this button that row is theirs, whatever tag it carries.
 */
describe('purgeDemoData', () => {
  const BRANCH = '507f1f77bcf86cd799439011';
  const LICENSE = '507f1f77bcf86cd799439012';

  const SEEDED = new Date('2026-08-01T10:00:00Z');

  let repo;
  let collections;
  let updateMany;
  let deletedCategories;
  let deletedUnits;
  let countFilters;
  let deleted;

  const item = (id, name, over = {}) => ({
    _id: id,
    name,
    demo_seeded_at: SEEDED,
    updated_date: SEEDED,
    ...over,
  });

  /* A stand-in for the driver, shaped only where this function touches it. */
  const setup = ({
    items = [],
    sales: salesArg = [],
    receivings = [],
    categories = [],
    units = [],
    itemsLeftInCat = 0,
    itemsLeftInUnit = 0,
  } = {}) => {
    let sales = salesArg.slice();
    updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });
    deletedCategories = [];
    deletedUnits = [];
    countFilters = [];
    deleted = [];

    collections = {
      items: {
        find: () => ({ toArray: async () => items }),
        updateMany: (...a) => {
          updateMany(...a);
          const ids = a[0]._id.$in;
          return Promise.resolve({ modifiedCount: ids.length });
        },
        /* One counter serves the category check and the unit check; the
           filter says which is asking. */
        countDocuments: async (f) => {
          countFilters.push(f);
          return f && f.unit_id ? itemsLeftInUnit : itemsLeftInCat;
        },
      },
      unit: {
        find: () => ({ toArray: async () => units }),
        deleteOne: async (f) => {
          deletedUnits.push(f._id);
          return { deletedCount: 1 };
        },
      },
      sales: {
        find: () => ({ toArray: async () => sales }),
        deleteMany: async (f) => {
          deleted.push(['sales', f]);
          /* The samples are gone from this point on, exactly as they would be
             in mongo - which is what lets the ordering test below be real. */
          sales = sales.filter((x) => !x.demo_pack);
          return { deletedCount: 1 };
        },
      },
      receivings: { deleteMany: async () => ({ deletedCount: 0 }), find: () => ({ toArray: async () => receivings }) },
      customers: { deleteMany: async () => ({ deletedCount: 0 }) },
      suppliers: { deleteMany: async () => ({ deletedCount: 0 }) },
      quotes: {
        deleteMany: async (f) => {
          deleted.push(['quotes', f]);
          return { deletedCount: 2 };
        },
      },
      categories: {
        find: () => ({ toArray: async () => categories }),
        deleteOne: async (f) => {
          deletedCategories.push(f._id);
          return { deletedCount: 1 };
        },
      },
    };

    repo = new ItemRepository();
    repo.getCollection = async (name) => collections[name] || collections.items;
    repo.collectionName = 'items';
    return repo;
  };

  const run = (over = {}) =>
    repo.purgeDemoData({
      branchId: BRANCH,
      licenseId: LICENSE,
      user: { name: 'Owner' },
      ...over,
    });

  test('nothing to remove says so, and touches nothing', async () => {
    setup({ items: [] });
    const r = await run();
    expect(r.status).toBe(true);
    expect(r.removed).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  test('retries remove leftover sales and masters after the products are already gone', async () => {
    setup({ categories: [{ _id: 'c1' }], units: [{ _id: 'u1' }] });
    const result = await run();
    expect(result.salesRemoved).toBe(1);
    expect(deletedCategories).toEqual(['c1']);
    expect(deletedUnits).toEqual(['u1']);
  });

  test('a failed sale deletion is reported to the caller', async () => {
    setup();
    collections.sales.deleteMany = jest.fn().mockRejectedValue(new Error('write failed'));
    await expect(run()).rejects.toThrow('write failed');
    expect(updateMany).not.toHaveBeenCalled();
  });

  test('an untouched, unsold sample is removed', async () => {
    setup({ items: [item('a1', 'Croissant')] });
    const r = await run();
    expect(r.removed).toBe(1);
    expect(r.kept).toEqual([]);
  });

  describe('what it refuses', () => {
    test('an item that has been SOLD is kept', async () => {
      setup({
        items: [item('a1', 'Croissant'), item('a2', 'Muffin')],
        sales: [{ items: [{ item_id: 'a1' }] }],
      });
      const r = await run();
      expect(r.removed).toBe(1);
      expect(r.kept).toEqual([{ name: 'Croissant', why: 'sold or received' }]);
    });

    test('an item that has been RECEIVED is kept', async () => {
      setup({
        items: [item('a1', 'Croissant')],
        receivings: [{ items: [{ item_id: 'a1' }] }],
      });
      const r = await run();
      expect(r.removed).toBe(0);
      expect(r.kept[0].why).toBe('sold or received');
    });

    test('an item the shop has EDITED is kept', async () => {
      /* Changing the price and putting it on the shelf is how a small shop
         starts its real catalogue. */
      setup({
        items: [item('a1', 'Croissant', { updated_date: new Date('2026-08-05T09:00:00Z') })],
      });
      const r = await run();
      expect(r.removed).toBe(0);
      expect(r.kept[0].why).toBe('you have edited it');
    });

    test('the seed writing both dates at once does not count as an edit', async () => {
      /* created_date and updated_date are written in the same pass, so clock
         resolution must not make every row look edited and remove nothing. */
      setup({
        items: [item('a1', 'Croissant', { updated_date: new Date(SEEDED.getTime() + 300) })],
      });
      expect((await run()).removed).toBe(1);
    });
  });

  describe('matching an id however it was stored', () => {
    test('a sale storing item_id as a string still protects the item', async () => {
      setup({ items: [item('a1', 'Croissant')], sales: [{ items: [{ item_id: 'a1' }] }] });
      expect((await run()).removed).toBe(0);
    });

    test('the query asks for both shapes', async () => {
      /* item_id is a string in some collections and an ObjectId in others.
         Matching only one finds nothing, and here "found nothing" means
         deleting something that was sold. */
      const seen = [];
      setup({ items: [item('a1', 'Croissant')] });
      collections.sales.find = (q) => {
        seen.push(q);
        return { toArray: async () => [] };
      };
      await run();
      expect(seen[0]['items.item_id'].$in.length).toBe(2);
    });
  });

  describe('when history cannot be read', () => {
    test('an unreadable sales history removes NOTHING', async () => {
      /* Not being able to check is not permission to delete. */
      jest.spyOn(console, 'error').mockImplementation(() => {});
      setup({ items: [item('a1', 'Croissant')] });
      collections.sales.find = () => {
        throw new Error('mongo down');
      };
      const r = await run();
      expect(r.status).toBe(false);
      expect(r.removed).toBe(0);
      expect(updateMany).not.toHaveBeenCalled();
      expect(r.message).toMatch(/no sample products were removed/i);
      jest.restoreAllMocks();
    });
  });

  describe('the removal itself', () => {
    test('is a soft delete, so the Recycle Bin still holds it', async () => {
      /* "Permanent" must not mean unrecoverable for the shop that asked. */
      setup({ items: [item('a1', 'Croissant')] });
      await run();
      const [, update] = updateMany.mock.calls[0];
      expect(update.$set.del_status).toBe(1);
      expect(update.$set.deleted_date).toBeInstanceOf(Date);
    });

    test('is scoped to the licence', async () => {
      setup({ items: [item('a1', 'Croissant')] });
      await run();
      const [filter] = updateMany.mock.calls[0];
      expect(filter.license).toBeTruthy();
    });
  });

  describe('categories', () => {
    test('an emptied demo category goes', async () => {
      setup({ items: [item('a1', 'Croissant')], categories: [{ _id: 'c1' }], itemsLeftInCat: 0 });
      const r = await run();
      expect(deletedCategories).toEqual(['c1']);
      expect(r.categoriesRemoved).toBe(1);
    });

    test('a demo category still holding something is kept', async () => {
      /* It is the shop's category now, and emptying the shelf label out from
         under a product they kept is its own small disaster. */
      setup({ items: [item('a1', 'Croissant')], categories: [{ _id: 'c1' }], itemsLeftInCat: 3 });
      await run();
      expect(deletedCategories).toEqual([]);
    });

    test('the emptiness check ignores the recycle bin the purge itself filled', async () => {
      /* The purge soft-deletes the samples, so counting binned rows meant
         every demo category was held in place by the very products this
         purge had just removed - "switch off demo data" left the categories
         standing, every time, and nothing said why. */
      setup({ items: [item('a1', 'Croissant')], categories: [{ _id: 'c1' }] });
      await run();
      for (const f of countFilters) {
        expect(f.del_status).toEqual({ $nin: [1, '1', true] });
      }
      expect(countFilters.length).toBeGreaterThan(0);
    });
  });

  describe('units', () => {
    /* Owner: "different unit products are created. but unit section not
       created... handle other master records also properly." The seed now
       writes the units the samples sell in; a switch that promises removal
       must know how to remove them - by the category rule. */
    test('a demo unit measuring nothing goes with the samples', async () => {
      setup({ items: [item('a1', 'Croissant')], units: [{ _id: 'u1' }], itemsLeftInUnit: 0 });
      const r = await run();
      expect(deletedUnits).toEqual(['u1']);
      expect(r.unitsRemoved).toBe(1);
    });

    test('a demo unit still measuring a live item is kept', async () => {
      setup({ items: [item('a1', 'Croissant')], units: [{ _id: 'u1' }], itemsLeftInUnit: 2 });
      const r = await run();
      expect(deletedUnits).toEqual([]);
      expect(r.unitsRemoved).toBe(0);
    });

    test('the usage check matches unit_id however it was stored', async () => {
      /* ObjectId on seeded rows, string on some editors' writes - matching
         one shape silently keeps or orphans the other. */
      setup({ items: [item('a1', 'Croissant')], units: [{ _id: 'u1' }] });
      await run();
      const unitFilters = countFilters.filter((f) => f.unit_id);
      expect(unitFilters.length).toBe(1);
      expect(unitFilters[0].unit_id.$in.map(String).sort()).toEqual(['u1', 'u1']);
    });
  });

  describe('the report', () => {
    test('says what it kept and why, by name', async () => {
      /* "Removed 128, kept 6" invites the question this already knows the
         answer to, and a silent partial delete is worse than none. */
      setup({
        items: [item('a1', 'Croissant'), item('a2', 'Muffin')],
        sales: [{ items: [{ item_id: 'a1' }] }],
      });
      const r = await run();
      expect(r.message).toMatch(/Croissant/);
      expect(r.message).toMatch(/sold or received/);
    });

    test('a long kept-list is summarised rather than dumped', async () => {
      const items = [];
      for (let i = 0; i < 9; i++) items.push(item('a' + i, 'Item ' + i));
      setup({ items, sales: [{ items: items.map((x) => ({ item_id: x._id })) }] });
      const r = await run();
      expect(r.kept).toHaveLength(9);
      expect(r.message).toMatch(/and 3 more/);
    });
  });
  describe('the sample sales and quotes', () => {
    test('are removed too', async () => {
      setup({ items: [item('a1', 'Croissant')] });
      const r = await run();
      const targets = deleted.map(([name]) => name);
      expect(targets).toContain('sales');
      expect(targets).toContain('quotes');
      expect(r.salesRemoved).toBeGreaterThan(0);
      expect(r.quotesRemoved).toBeGreaterThan(0);
    });

    test('only samples, scoped to the branch and licence', async () => {
      /*
       * A shop's real sales are not ours to delete under any circumstances.
       * "Sample" means tagged, or - for the sales, purchases and quotes seeded
       * before the tag existed in August 2026 - numbered the way the seeder
       * numbers them, which no real document ever is. Both shapes of id are
       * matched because a branch that reached a seeder as a string wrote
       * strings, and an ObjectId-only filter deletes nothing while reporting
       * success.
       */
      setup({ items: [item('a1', 'Croissant')] });
      await run();
      expect(deleted.length).toBeGreaterThan(0);
      for (const [collection, filter] of deleted) {
        const tagged = filter.$or ? filter.$or[0] : filter;
        expect(tagged.demo_pack).toEqual({ $exists: true });
        if (filter.$or) {
          /* A RegExp stringifies to {}, so read its source, not its JSON. */
          const legacy = String(Object.values(filter.$or[1])[0]);
          expect(legacy).toMatch(/DEMO-/);
        }
        expect(String(collection)).toMatch(/sales|quotes|receivings|customers|suppliers/);
        expect(filter.license.$in.filter(Boolean).length).toBe(2);
        expect(filter.branch_id.$in.filter(Boolean).length).toBe(2);
      }
    });

    test('go FIRST, or the demo data holds itself in place', async () => {
      /*
       * THE ORDERING BUG THIS PINS. A demo sale references demo items. Remove
       * the items while those sales still exist and every item is protected as
       * "sold" - so asking to clear the samples would remove nothing at all and
       * report that everything had been sold.
       */
      setup({
        items: [item('a1', 'Croissant'), item('a2', 'Muffin')],
        sales: [{ demo_pack: 'cafe', items: [{ item_id: 'a1' }, { item_id: 'a2' }] }],
      });
      const r = await run();
      expect(r.removed).toBe(2);
      expect(r.kept).toEqual([]);
    });

    test('a REAL sale still protects its item, even a tagged one', async () => {
      /* Somebody rang up a sample product on the till. That sale is real. */
      setup({
        items: [item('a1', 'Croissant')],
        sales: [{ items: [{ item_id: 'a1' }] }],
      });
      const r = await run();
      expect(r.removed).toBe(0);
      expect(r.kept[0].why).toBe('sold or received');
    });
  });

  /*
   * CHOOSING A DIFFERENT TRADE REPLACES THE CATALOGUE.
   *
   * Owner, looking at a restaurant menu on the sandbox with an A5 ruled
   * notebook and a pack of laundry clips still in it: "i installed cafe
   * restaurant demo data but system may be not deleted the exsiting demo data
   * from existing data. it need to be wiped first and install restuarent demo
   * data."
   *
   * The purge already runs first on that path. What kept those two was the
   * "you have edited it" rule, which is a GUESS - updated_date later than
   * demo_seeded_at - and a good one on the Remove button, where the shop may
   * genuinely have changed a price. It is a bad one here: the seeder bumps
   * updated_date on any row it touches in a second pass, and rewriting an
   * image path after a dataset zip is extracted is enough to do it. Those
   * rows are the previous PACK's, not the shop's.
   */
  describe('replacing one pack with another', () => {
    const edited = (id, name) =>
      item(id, name, { updated_date: new Date(SEEDED.getTime() + 60000) });

    test('a sample that only LOOKS edited goes with the rest of its pack', async () => {
      setup({ items: [edited('a1', 'A5 Ruled Notebook'), item('a2', 'Croissant')] });
      const r = await run({ replacing: true });
      expect(r.removed).toBe(2);
      expect(r.kept).toEqual([]);
    });

    test('and is still kept when the shop merely asked to REMOVE the samples', async () => {
      /* The guess stays where it belongs. On the Remove button a changed row
         may really be the shop's work, and this is the destructive action
         with no second pack arriving to replace what it took. */
      setup({ items: [edited('a1', 'A5 Ruled Notebook')] });
      const r = await run();
      expect(r.removed).toBe(0);
      expect(r.kept[0].why).toBe('you have edited it');
    });

    test('a REAL sale still protects its item, even while replacing', async () => {
      /*
       * The line that must not move. Somebody rang this up on the till, so
       * the sale is real whatever pack the product came from, and deleting
       * it would leave that sale pointing at nothing. A guess is relaxed
       * here; a fact is not.
       */
      setup({
        items: [edited('a1', 'A5 Ruled Notebook')],
        sales: [{ items: [{ item_id: 'a1' }] }],
      });
      const r = await run({ replacing: true });
      expect(r.removed).toBe(0);
      expect(r.kept[0].why).toBe('sold or received');
    });
  });
});
