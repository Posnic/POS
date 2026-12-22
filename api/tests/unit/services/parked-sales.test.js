const { ObjectId } = require('mongodb');
const sift = require('sift').default;
const { clearAll, reviewClear, deletionConflict } = require('../../../src/services/parked-sales');
const branchId = '64f8f2f4c2b9c0a1e4b12345';
const scope = { branchId, licenseId: 'tenant-a', userId: 'cashier' };

test('a paid hold awaiting its drawer blocks the whole deletion selection', () => {
  const paid = { sale_process: 'Edit', payment_status: 'Paid' };
  expect(deletionConflict([paid])).toBeNull();
  expect(deletionConflict([paid, { ...paid, hold_edit_pending: { stage: 'paid' } }]))
    .toMatchObject({ status: false, statusCode: 409 });
});

test('uses the BSON tenant id supplied by authenticated Core requests', async () => {
  const licenseId = new ObjectId();
  const saleId = new ObjectId();
  let query;
  let marker;
  const db = {
    collection: (name) =>
      name === 'sales'
        ? {
            aggregate: (pipeline) => {
              query = pipeline[0].$match;
              return { toArray: async () => [{ _id: saleId }] };
            },
          }
        : {
            bulkWrite: async (ops) => {
              marker = ops[0].updateOne.update.$setOnInsert;
              return { upsertedCount: 1 };
            },
          },
  };
  const cashier = { branchId, licenseId, userId: new ObjectId() };
  const review = await reviewClear(db, cashier);
  expect(await clearAll(db, { ...cashier, revision: review.revision })).toEqual({
    cleared: 1,
  });
  expect(query.license).toEqual(licenseId);
  expect(marker.license).toEqual(licenseId);
});

test('clears more than one page, isolates branch/tenant, preserves money and retries safely', async () => {
  const draft = () => ({
    branch_id: new ObjectId(branchId),
    license: 'tenant-a',
    sale_process: 'Hold',
    items: [{ item_quantity: 2 }],
    sales_total: 200,
  });
  const rows = Array.from({ length: 25 }, draft);
  const excluded = [
    { ...draft(), sale_process: 'Add' },
    { ...draft(), sale_process: 'KOT' },
    { ...draft(), license: 'tenant-b' },
    { ...draft(), branch_id: new ObjectId() },
  ];
  rows.push(...excluded);
  rows.forEach((r) => {
    r._id = new ObjectId();
  });
  const financialSnapshot = JSON.stringify(rows);
  const markers = new Map();
  const db = {
    collection: (name) =>
      name === 'sales'
        ? {
            aggregate: (pipeline) => ({
              toArray: async () => rows.filter(sift(pipeline[0].$match))
                .filter(r => !markers.has('parked-clear:' + String(r._id))),
            }),
          }
        : {
            bulkWrite: async (ops) => {
              let upsertedCount = 0;
              ops.forEach(({ updateOne: op }) => {
                if (!markers.has(op.filter._id)) {
                  markers.set(op.filter._id, op.update.$setOnInsert);
                  upsertedCount++;
                }
              });
              return { upsertedCount };
            },
          },
  };
  const review = await reviewClear(db, scope);
  const confirmed = { ...scope, revision: review.revision };
  expect(await clearAll(db, scope)).toEqual({ changed: true });
  expect(markers.size).toBe(0);
  expect(await clearAll(db, confirmed)).toEqual({ cleared: 25 });
  expect(await clearAll(db, confirmed)).toEqual({ changed: true });
  expect(await clearAll(db, { ...scope, revision: (await reviewClear(db, scope)).revision })).toEqual({ cleared: 0 });
  expect(JSON.stringify(rows)).toBe(financialSnapshot);
  const marker = [...markers.values()][0];
  expect(marker).toMatchObject({
    kind: 'parked_sale_clearance',
    cleared_by: 'cashier',
    license: 'tenant-a',
  });
  expect(marker.updated_date).toBeInstanceOf(Date);
  // Markers on another installation hide the same stable sale ID; paid rows stay visible.
  const filter = require('../../../src/services/parked-sales').visibilityStages()[1].$match;
  expect(sift(filter)({ sale_process: 'Hold', _parkedClearance: [marker] })).toBe(false);
  expect(sift(filter)({ sale_process: 'Add', _parkedClearance: [marker] })).toBe(true);
  expect(sift(filter)({ sale_process: 'Hold', _parkedClearance: [] })).toBe(true);
});

test.each([{ branchId: '' }, { licenseId: '' }, { userId: '' }])(
  'missing scope fails closed: %j',
  async (missing) => {
    const collection = jest.fn();
    await expect(clearAll({ collection }, { ...scope, ...missing })).rejects.toThrow(
      /signed-in branch/
    );
    expect(collection).not.toHaveBeenCalled();
  }
);

test.each([{ $ne: null }, ['tenant-a'], 123, ''])(
  'rejects non-scalar or empty tenant scope %p before any database access',
  async (licenseId) => {
    const db = { collection: jest.fn() };
    await expect(clearAll(db, { ...scope, licenseId })).rejects.toThrow('signed-in branch');
    expect(db.collection).not.toHaveBeenCalled();
  }
);

test('review includes older rows and expires on cashier, branch, membership or timestamp changes', async () => {
  const rows = Array.from({ length: 25 }, () => ({ _id: new ObjectId(), updated_date: new Date(1000) }));
  const bulkWrite = jest.fn(async ops => ({ upsertedCount: ops.length }));
  const aggregate = jest.fn(() => ({ toArray: async () => rows }));
  const db = { collection: name => name === 'sales' ? { aggregate } : { bulkWrite } };
  const review = await reviewClear(db, scope);
  expect(review).toEqual({ count: 25, revision: expect.any(String) });
  const filter = sift(aggregate.mock.calls[0][0][0].$match);
  const draft = { license: scope.licenseId, branch: new ObjectId(branchId), sale_process: 'Hold' };
  expect(filter(draft)).toBe(true);
  expect(filter({ ...draft, branch_id: new ObjectId() })).toBe(false);
  const confirm = changes => clearAll(db, { ...scope, revision: review.revision, ...changes });
  for (const changes of [{ userId: 'other' }, { branchId: String(new ObjectId()) }, { licenseId: 'tenant-b' }])
    expect(await confirm(changes)).toEqual({ changed: true });
  rows[0].updated_date = new Date(1001);
  expect(await confirm()).toEqual({ changed: true });
  rows[0].updated_date = new Date(1000);
  rows.push({ _id: new ObjectId() });
  expect(await confirm()).toEqual({ changed: true });
  expect(bulkWrite).not.toHaveBeenCalled();
  rows.pop();
  expect(await confirm()).toEqual({ cleared: 25 });
  expect(bulkWrite).toHaveBeenCalledTimes(1);
});

test('an interrupted second batch requires a new review and preserves earlier markers', async () => {
  const rows = Array.from({ length: 525 }, () => ({ _id: new ObjectId() }));
  const markers = new Set();
  const aggregate = () => ({
    toArray: async () => rows.filter(row => !markers.has(String(row._id))),
  });
  let interrupted = false;
  const bulkWrite = jest.fn(async operations => {
    if (markers.size === 500 && !interrupted) {
      interrupted = true;
      throw new Error('Test interruption');
    }
    for (const { updateOne } of operations) {
      const id = String(updateOne.update.$setOnInsert.parked_sale_id);
      expect(markers.has(id)).toBe(false);
      markers.add(id);
    }
    return { upsertedCount: operations.length };
  });
  const db = { collection: name => name === 'sales' ? { aggregate } : { bulkWrite } };
  const first = await reviewClear(db, scope);
  expect(first.count).toBe(525);
  const original = { ...scope, revision: first.revision };
  await expect(clearAll(db, original)).rejects.toThrow('Test interruption');
  expect(markers.size).toBe(500);
  expect(await clearAll(db, original)).toEqual({ changed: true });
  expect(bulkWrite).toHaveBeenCalledTimes(2);
  const remaining = await reviewClear(db, scope);
  expect(remaining.count).toBe(25);
  expect(await clearAll(db, { ...scope, revision: remaining.revision })).toEqual({ cleared: 25 });
  expect(markers.size).toBe(525);
  expect((await reviewClear(db, scope)).count).toBe(0);
});
