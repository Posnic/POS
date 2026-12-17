'use strict';
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const BaseModel = require('../../../src/models/base.model');
const repository = require('../../../src/repositories/sale.repository');
let memory, collection, branch, id, spy;
beforeAll(async () => {
  memory = await MongoMemoryServer.create();
  await mongoose.connect(memory.getUri());
  collection = mongoose.connection.db.collection('sales');
  spy = jest.spyOn(BaseModel, 'getDb').mockResolvedValue(mongoose.connection.db);
}, 60000);
afterAll(async () => {
  spy.mockRestore();
  await mongoose.disconnect();
  await memory.stop();
});
beforeEach(async () => {
  await collection.deleteMany({});
  branch = new mongoose.Types.ObjectId();
  id = new mongoose.Types.ObjectId();
  await collection.insertOne({
    _id: id,
    branch_id: branch,
    sale_process: 'KOT',
    payment_status: 'Unpaid',
    created_date: new Date(),
    items: [{ item_id: 'rice', item_name: 'Rice', item_quantity: 2 }],
    changes: [
      {
        timestamp: new Date(),
        items: [{ item_id: 'rice', item_name: 'Rice', item_quantity: 2, process: 'add' }],
      },
    ],
  });
});
const request = () => ({
  saleId: String(id),
  branchId: String(branch),
  actor: 'staff',
  items: [{ id: 'c0i0', quantity: 1 }],
});
test('wall screen excludes ordinary counter sales before and after payment', async () => {
  const base = await collection.findOne({ _id: id });
  const counterId = new mongoose.Types.ObjectId();
  await collection.insertOne({ ...base, _id: counterId, sale_process: 'Add', table_number: '' });
  let result = await repository.kitchenScreenTickets(String(branch));
  expect(result.status).toBe(true);
  expect(result.data.map((t) => t.id)).toEqual([`${id}:c0`]);
  await collection.updateOne({ _id: counterId }, { $set: { payment_status: 'Paid' } });
  result = await repository.kitchenScreenTickets(String(branch));
  expect(result.data.map((t) => t.id)).toEqual([`${id}:c0`]);
});

test.each([{ floor_closed_at: new Date() }, { kitchen_closed: true }])(
  'wall screen excludes explicitly closed orders without removing an active table (%j)',
  async (closure) => {
    const active = await collection.findOne({ _id: id });
    await collection.updateOne({ _id: id }, { $set: { table_number: 'T10' } });
    const oldId = new mongoose.Types.ObjectId();
    await collection.insertOne({
      ...active,
      _id: oldId,
      created_date: new Date('2026-10-01'),
      ...closure,
    });
    const result = await repository.kitchenScreenTickets(String(branch));
    expect(result.status).toBe(true);
    expect(result.data.map((ticket) => ticket.id)).toEqual([`${id}:c0`]);
    expect(await collection.findOne({ _id: oldId })).not.toBeNull();
  }
);

test('paid takeaway still cooking remains visible regardless of age', async () => {
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        dine_type: 'Take away',
        kitchen_required: true,
        floor_lifecycle: true,
        payment_status: 'Paid',
        created_date: new Date('2026-10-01'),
      },
    }
  );
  expect((await repository.kitchenScreenTickets(String(branch))).data).toHaveLength(1);
});
test('service persists, retries are idempotent, and the kitchen shows only the remainder', async () => {
  const changed = jest.fn();
  process.on('posnic:kitchen-served', changed);
  try {
    expect((await repository.serveKitchenItems(request())).status).toBe(true);
    expect(changed).toHaveBeenCalledWith({ branchId: String(branch), saleId: String(id) });
    expect((await repository.serveKitchenItems(request())).status).toBe(true);
    const saved = await collection.findOne({ _id: id });
    expect(saved.kitchen_service.c0i0.quantity).toBe(1);
    expect(saved.items[0].item_quantity).toBe(2);
    expect(saved.changes).toHaveLength(1);
    const screen = await repository.kitchenScreenTickets(String(branch));
    expect(screen.status).toBe(true);
    expect(screen.data[0].items[0].qty).toBe(1);
  } finally {
    process.removeListener('posnic:kitchen-served', changed);
  }
});
test('another branch, closed orders, invalid lines and over-serving cannot mutate service', async () => {
  expect(
    (
      await repository.serveKitchenItems({
        ...request(),
        branchId: String(new mongoose.Types.ObjectId()),
      })
    ).status
  ).toBe(false);
  expect(
    (await repository.serveKitchenItems({ ...request(), items: [{ id: 'c0i0', quantity: 3 }] }))
      .status
  ).toBe(false);
  expect(
    (await repository.serveKitchenItems({ ...request(), items: [{ id: 'c99i0', quantity: 1 }] }))
      .status
  ).toBe(false);
  await collection.updateOne({ _id: id }, { $set: { payment_status: 'Paid' } });
  expect((await repository.serveKitchenItems(request())).status).toBe(false);
  expect((await collection.findOne({ _id: id })).kitchen_service).toBeUndefined();
});
test('simultaneous service cannot overwrite another staff update', async () => {
  const results = await Promise.all([
    repository.serveKitchenItems(request()),
    repository.serveKitchenItems({ ...request(), items: [{ id: 'c0i0', quantity: 2 }] }),
  ]);
  expect(results.some((r) => r.status)).toBe(true);
  const final = await repository.serveKitchenItems({
    ...request(),
    items: [{ id: 'c0i0', quantity: 2 }],
  });
  expect(final.status).toBe(true);
  expect((await repository.kitchenScreenTickets(String(branch))).data).toEqual([]);
});

test('partial and whole cancellations remain visible without showing served food as cancelled', async () => {
  const at = new Date();
  await collection.updateOne(
    { _id: id },
    {
      $set: { kitchen_required: true, 'items.0.item_quantity': 1 },
      $push: {
        changes: {
          timestamp: at,
          items: [{ item_id: 'rice', item_name: 'Rice', item_quantity: 1, process: 'cancel' }],
        },
      },
    }
  );
  let result = await repository.kitchenScreenTickets(String(branch));
  expect(result.data.find((t) => !t.cancelled).items[0].qty).toBe(1);
  expect(result.data.find((t) => t.cancelled)).toMatchObject({
    id: `${id}:cancel1`,
    items: [{ name: 'Rice', qty: 1 }],
  });
  await collection.updateOne(
    { _id: id },
    {
      $set: { sale_process: 'cancelled', payment_status: 'Cancelled' },
      $push: {
        changes: {
          timestamp: new Date(),
          items: [{ item_id: 'rice', item_name: 'Rice', item_quantity: 1, process: 'cancel' }],
        },
      },
    }
  );
  result = await repository.kitchenScreenTickets(String(branch));
  expect(result.data.filter((t) => !t.cancelled)).toHaveLength(0);
  expect(result.data.filter((t) => t.cancelled)).toHaveLength(2);
  expect(
    (await repository.kitchenScreenTickets(String(new mongoose.Types.ObjectId()))).data
  ).toEqual([]);
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        'changes.1.timestamp': new Date(Date.now() - 301000),
        'changes.2.timestamp': new Date(Date.now() - 301000),
      },
    }
  );
  expect((await repository.kitchenScreenTickets(String(branch))).data).toEqual([]);
});

test('wall display shows only preparing quantity while retaining progress from the touch workflow', async () => {
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        'items.0.item_quantity': 4,
        'changes.0.items.0.item_quantity': 4,
        kitchen_work: { c0: { state: 'preparing', lines: { c0i0: { ready: 3, collected: 2 } } } },
        kitchen_service: { c0i0: { quantity: 1, at: new Date() } },
      },
    }
  );
  let result = await repository.kitchenScreenTickets(String(branch));
  expect(result.data[0].items[0]).toMatchObject({
    qty: 1,
    preparing: 1,
    readyToCollect: 1,
    pickedUp: 1,
    served: 1,
    started: true,
  });
  await collection.updateOne(
    { _id: id },
    { $set: { kitchen_service: { c0i0: { quantity: 4, at: new Date() } } } }
  );
  result = await repository.kitchenScreenTickets(String(branch));
  expect(result.data).toEqual([]);
});

test.each([
  { payment_status: 'Paid' },
  { bill_requested_at: new Date(Date.now() + 10000) },
  { bill_printed_at: new Date(Date.now() + 10000) },
  { captain_payments: [{ amount: 10, at: new Date(Date.now() + 10000) }] },
])('completed kitchen orders disappear without service edits: %j', async (fields) => {
  await collection.updateOne({ _id: id }, { $set: { kitchen_required: true, ...fields } });
  const result = await repository.kitchenScreenTickets(String(branch));
  expect(result.status).toBe(true);
  expect(result.data).toEqual([]);
  const saved = await collection.findOne({ _id: id });
  expect(saved.kitchen_service).toBeUndefined();
  expect(saved.items[0].item_quantity).toBe(2);
});

test.each([{ fulfilment: 'takeaway' }, { dine_type: 'Take away' }, { dine_type: 'Takeaway' }])(
  'paid takeaway stays on wall until served: %j',
  async (type) => {
    await collection.updateOne(
      { _id: id },
      {
        $set: {
          ...type,
          kitchen_required: true,
          payment_status: 'Paid',
          bill_requested_at: new Date(Date.now() + 1000),
        },
      }
    );
    expect((await repository.kitchenScreenTickets(String(branch))).data).toHaveLength(1);
    expect((await repository.serveKitchenItems(request())).status).toBe(true);
    expect((await repository.kitchenScreenTickets(String(branch))).data[0].items[0].qty).toBe(1);
    expect(
      (await repository.serveKitchenItems({ ...request(), items: [{ id: 'c0i0', quantity: 2 }] }))
        .status
    ).toBe(true);
    expect((await repository.kitchenScreenTickets(String(branch))).data).toEqual([]);
  }
);

test('mark served waits for order restructuring but remains available during normal payment', async () => {
  await collection.updateOne(
    { _id: id },
    { $set: { captain_payment_plan: 'restructure:test-reservation' } }
  );
  expect((await repository.serveKitchenItems(request())).status).toBe(false);
  expect((await collection.findOne({ _id: id })).kitchen_service).toBeUndefined();
  await collection.updateOne({ _id: id }, { $set: { captain_payment_plan: 'normal-payment' } });
  expect((await repository.serveKitchenItems(request())).status).toBe(true);
});

test('desktop serve all updates every pending line and removes the kitchen ticket without settling', async () => {
  const before = await collection.findOne({ _id: id });
  const result = await repository.serveKitchenItems({ ...request(), items: undefined, all: true });
  expect(result.status).toBe(true);
  const saved = await collection.findOne({ _id: id });
  expect(saved.kitchen_service.c0i0.quantity).toBe(2);
  expect(saved.payment_status).toBe('Unpaid');
  expect(saved.items).toEqual(before.items);
  expect(saved.changes).toEqual(before.changes);
  expect((await repository.kitchenScreenTickets(String(branch))).data).toEqual([]);
  expect(
    (await repository.serveKitchenItems({ ...request(), items: undefined, all: true })).status
  ).toBe(true);
});

test('serve all handles more than 200 lines in one atomic update', async () => {
  const items = Array.from({ length: 201 }, (_, i) => ({
    item_id: 'dish' + i,
    item_name: 'Dish ' + i,
    item_quantity: 1,
  }));
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        items,
        changes: [
          { timestamp: new Date(), items: items.map((item) => ({ ...item, process: 'add' })) },
        ],
      },
    }
  );
  expect(
    (await repository.serveKitchenItems({ ...request(), all: true, items: undefined })).status
  ).toBe(true);
  expect(Object.keys((await collection.findOne({ _id: id })).kitchen_service)).toHaveLength(201);
  expect((await repository.kitchenScreenTickets(String(branch))).data).toEqual([]);
});

test('serve all leaves held courses unserved', async () => {
  const held = { item_id: 'dessert', item_name: 'Dessert', item_quantity: 1, held: true };
  await collection.updateOne(
    { _id: id },
    { $push: { items: held, 'changes.0.items': { ...held, process: 'add' } } }
  );
  const result = await repository.serveKitchenItems({ ...request(), all: true, items: undefined });
  expect(result.status).toBe(true);
  const saved = await collection.findOne({ _id: id });
  expect(saved.kitchen_service.c0i0.quantity).toBe(2);
  expect(saved.kitchen_service.c0i1).toBeUndefined();
});

test('desktop Serve all closes a paid takeaway and advances its sync timestamp', async () => {
  const license = new mongoose.Types.ObjectId();
  const before = new Date('2026-10-03T06:13:00Z');
  await collection.updateOne(
    { _id: id },
    {
      $set: {
        license,
        dine_type: 'Take away',
        payment_status: 'Paid',
        kitchen_required: true,
        floor_lifecycle: true,
        updated_date: before,
        sales_total: 1134,
      },
    }
  );
  const result = await repository.serveKitchenItems({ ...request(), all: true });
  expect(result.status).toBe(true);
  const saved = await collection.findOne({ _id: id });
  expect(saved.floor_closed_at).toBeInstanceOf(Date);
  expect(saved.kitchen_closed).toBe(true);
  expect(saved.updated_date.getTime()).toBeGreaterThan(before.getTime());
  expect(saved.sales_total).toBe(1134);
  expect(saved.payment_status).toBe('Paid');
});

test('legacy edited receipt with stale kitchen flag is not an active kitchen order', async () => {
  const base = await collection.findOne({ _id: id });
  const oldId = new mongoose.Types.ObjectId();
  await collection.updateOne({ _id: id }, { $set: { table_number: 'T5' } });
  await collection.insertOne({
    ...base,
    _id: oldId,
    sale_process: 'Edit',
    kitchen_required: true,
    kitchen_closed: false,
    table_number: '',
    dine_type: '',
    fulfilment: null,
    created_date: new Date('2026-10-01T07:21:00Z'),
  });
  expect((await repository.kitchenScreenTickets(String(branch))).data.map((t) => t.id)).toEqual([
    `${id}:c0`,
  ]);
  expect(await collection.findOne({ _id: oldId })).not.toBeNull();
  await collection.updateOne({ _id: oldId }, { $set: { floor_lifecycle: true } });
  expect((await repository.kitchenScreenTickets(String(branch))).data).toHaveLength(2);
  await collection.updateOne(
    { _id: oldId },
    { $unset: { floor_lifecycle: '' }, $set: { dine_type: 'Take away', payment_status: 'Paid' } }
  );
  expect((await repository.kitchenScreenTickets(String(branch))).data).toHaveLength(2);
});

test('undo serve all restores only the previously pending portions and only once', async () => {
  await repository.serveKitchenItems(request());
  const served = await repository.serveKitchenItems({
    ...request(),
    actor: 'alice',
    all: true,
    batch: true,
  });
  expect((await repository.kitchenScreenTickets(String(branch))).data).toHaveLength(0);
  const repeat = await repository.serveKitchenItems({
    ...request(),
    actor: 'alice',
    all: true,
    batch: true,
  });
  expect(repeat.data.batchId).toBe(served.data.batchId);
  const undo = {
    saleId: String(id),
    branchId: String(branch),
    actor: 'alice',
    undoBatch: served.data.batchId,
  };
  expect((await repository.serveKitchenItems({ ...undo, actor: 'bob' })).status).toBe(false);
  expect((await repository.serveKitchenItems(undo)).status).toBe(true);
  expect((await repository.kitchenScreenTickets(String(branch))).data[0].items[0].qty).toBe(1);
  expect((await repository.serveKitchenItems(undo)).status).toBe(false);
});
