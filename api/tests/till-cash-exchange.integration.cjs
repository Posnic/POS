'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const { ObjectId, MongoClient } = require('mongodb');
let mongo, client, db, BaseModel, mongoose;
before(async () => {
  const replica = process.env.POSNIC_TEST_REPLICA === '1';
  const Server = replica ? MongoMemoryReplSet : MongoMemoryServer;
  mongo = await Server.create({
    ...(replica ? { replSet: { count: 1 } } : {}),
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  process.env.MONGODB_URI = mongo.getUri('cash_exchange');
  client = await MongoClient.connect(process.env.MONGODB_URI);
  db = client.db('cash_exchange');
  BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = client;
  BaseModel._connectedUri = process.env.MONGODB_URI;
  mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGODB_URI);
});
after(async () => {
  await mongoose?.disconnect();
  await client?.close();
  await mongo?.stop();
});
async function fixture(price) {
  const service = require('../src/services/sale.service');
  const id = () => new ObjectId();
  const license = id(),
    branch_id = id(),
    actor = id(),
    register = id(),
    source = id(),
    oldItem = id(),
    newItem = id();
  const scope = { license, branch_id },
    money = { currencyCode: 'INR', currencyDigits: 2 };
  const device = 'test-cash-only';
  BaseModel.license = license;
  BaseModel.currentBranch = branch_id;
  BaseModel.loggedUser = actor;
  BaseModel.loggedUserName = 'Test cashier';
  const branch = {
    _id: branch_id,
    license,
    branch_name: 'Demo',
    currency: 'INR',
    time_zone: 'Asia/Kolkata',
    roundOff: false,
    cash_register_enable: true,
    stock_management: true,
  };
  await db.collection('branches').insertOne(branch);
  const context = {
    licenseId: String(license),
    branchId: String(branch_id),
    userId: String(actor),
    userName: 'Test cashier',
    deviceId: device,
    branchName: 'Demo',
    salesPrefix: 'EX',
    stockManagement: true,
    roundOff: false,
    branchSettings: branch,
    reviewDocumentUnits: true,
    counterCheckout: true,
    checkMeasurement: true,
  };
  await db
    .collection('cashregister')
    .insertOne({
      ...scope,
      _id: register,
      current_user_id: actor,
      register_status: 'Opened',
      lock_device_id: device,
      register_opendate: new Date(Date.now() - 5000),
      ...money,
    });
  for (const [item, name, amount] of [
    [oldItem, 'Old', 100],
    [newItem, 'New', price],
  ]) {
    await db
      .collection('items')
      .insertOne({
        ...scope,
        _id: item,
        name,
        item_name: name,
        itemid: name,
        selling_price: amount,
        available_quantity: 10,
        company_price: 20,
        tax: 0,
        tax_type: 'inclusive',
        track_inventory: true,
        unit: 'kg',
      });
  }
  const line = {
    item_id: String(oldItem),
    item_name: 'Old',
    item_quantity: 1,
    item_price: 100,
    total_amount: 100,
    tax: 0,
    tax_type: 'inclusive',
    item_unit: 'kg',
    unit_conversion: { unit: 'kg', base_unit: 'kg', factor: 1 },
  };
  const original = {
    ...scope,
    ...money,
    _id: source,
    user_id: actor,
    sales_id: 'B-1',
    sale_process: 'Add',
    payment_status: 'Paid',
    payment_mode: 'Cash',
    multi_payment: { Cash: 100 },
    sales_total: 100,
    date: new Date(),
    items: [line],
    items_return: [],
    items_return_total: 0,
  };
  await db.collection('sales').insertOne(original);
  const refund = {
    sales_id: String(source),
    items_return: [line],
    expected_return_count: 0,
    return_register_id: String(register),
    round_off_check: false,
  };
  const quote = await service.returnSalesOrder(refund, { preview: true });
  assert.equal(quote.status, true, quote.message);
  const draft = {
    customer_id: '',
    extra_discount: 0,
    extra_discount_type: 'price',
    items: [{ item_id: String(newItem), item_quantity: 1 }],
  };
  const preview = await service.previewSale(structuredClone(draft), context);
  assert.equal(preview.status, true, preview.message);
  // The till presenter appends capabilities to the authoritative pricing.
  Object.assign(preview.data, {
    manualMethods: [],
    discountPolicy: { needsApproval: false },
    canCollectCredit: false,
  });
  const request = String(id());
  const review = require('../src/services/till-exchange-review').review(
    {
      branch,
      license,
      branchId: branch_id,
      register: { _id: register },
      selection: { expectedUser: String(actor), lines: [{ key: String(oldItem), quantity: 1 }] },
      replacement: preview.data,
    },
    { id: String(source), number: 'B-1', revision: quote.data.receipt_version },
    quote.data
  );
  assert.equal(review.price, price);
  const input = {
    request,
    refund,
    draft,
    context,
    review,
    version: quote.data.receipt_version,
    pricing: preview.data,
    authorize: async () => true,
  };
  const snapshot = async () =>
    Promise.all(
      ['sales', 'stocklogs', 'items', 'cashregister'].map((c) =>
        db.collection(c).find({ branch_id }).sort({ _id: 1 }).toArray()
      )
    );
  return { input, scope, source, register, newItem, oldItem, snapshot };
}
test('a lost exchange reply and concurrent retry only post one cash difference', async () => {
  const { input, scope, source, newItem, oldItem, snapshot } = await fixture(125);
  const { settle } = require('../src/services/till-cash-exchange');
  const run = () => settle(db, input);
  await Promise.all([run(), run()]);
  const before = await snapshot();
  const [bills, logs, items, [drawer]] = before;
  assert.equal(bills.length, 2);
  assert.equal(items.find((i) => i._id.equals(oldItem)).available_quantity, 11);
  assert.equal(items.find((i) => i._id.equals(newItem)).available_quantity, 9);
  assert.equal(logs.length, 2);
  assert.equal(drawer.register_sales.length, 2);
  assert.equal(
    drawer.register_sales.reduce((n, item) => n + item.register_amount, 0),
    25
  );
  assert.equal(drawer.checkout_locks.length, 0);
  const result = await run();
  assert.equal(result.state, 'done');
  assert.equal(result.receipt.difference, 25);
  assert.equal(result.receipt.direction, 'collect');
  assert.equal(await db.collection('sale_exchange_commands').countDocuments(scope), 1);
  assert.deepEqual(await snapshot(), before);
  for (const fact of logs) {
    const stock = db.collection('stocklogs');
    await stock.updateOne({ _id: fact._id }, { $inc: { closing_balance: 1 } });
    assert.equal((await run()).state, 'review');
    await stock.replaceOne({ _id: fact._id }, fact);
    assert.deepEqual(await run(), result);
  }
});

for (const [price, direction] of [
  [75, 'refund'],
  [100, 'even'],
]) {
  test('cash difference and interruption after a receipt update: ' + direction, async () => {
    const { input, snapshot, scope } = await fixture(price);
    const { settle } = require('../src/services/till-cash-exchange');
    const proto = Object.getPrototypeOf(db.collection('sales')),
      update = proto.updateOne;
    let lost = false;
    proto.updateOne = async function (where, change, ...options) {
      const result = await update.call(this, where, change, ...options);
      if (
        !lost &&
        this.collectionName === 'sales' &&
        change.$set?.['exchange_origin.completed'] === true
      ) {
        lost = true;
        throw Error('interrupted after link');
      }
      return result;
    };
    try {
      await settle(db, input).catch((e) => assert.match(e.message, /interrupted after link/));
    } finally {
      proto.updateOne = update;
    }
    assert.equal(lost, true);
    const [before, logs, items, [drawer]] = await snapshot();
    assert.equal(before.length, 2);
    assert.equal(logs.length, 2);
    assert.equal(
      drawer.register_sales.reduce((total, r) => total + r.register_amount, 0),
      price - 100
    );
    const replacement = before.find((row) => row.exchange_origin);
    const refundReplacement = (preview) =>
      require('../src/services/sale.service').returnSalesOrder(
        {
          ...input.refund,
          sales_id: String(replacement._id),
          items_return: structuredClone(replacement.items),
        },
        { preview, deviceId: input.context.deviceId }
      );
    for (const preview of [false, true]) {
      const blocked = await refundReplacement(preview);
      assert.equal(
        blocked.statusCode,
        409,
        JSON.stringify({ accepted: blocked.status, logs: (await snapshot())[1].length })
      );
      assert.deepEqual(await snapshot(), [before, logs, items, [drawer]]);
    }
    const result = await settle(db, input);
    assert.equal(result.state, 'done');
    assert.equal(result.receipt.direction, direction);
    const eligible = await refundReplacement(true);
    assert.equal(eligible.status, true, eligible.message);
    const after = await snapshot();
    assert.deepEqual(after.slice(1), [logs, items, [drawer]]);
    assert.equal((await settle(db, { ...input, request: String(new ObjectId()) })).state, 'review');
    assert.deepEqual(await snapshot(), after);

    // A receiving till may have only the replacement or a conflicting link.
    const bills = db.collection('sales');
    const source = after[0].find((row) => !row.exchange_origin);
    for (const change of [
      { branch_id: new ObjectId() },
      { 'return_refund_transactions.0.till_request_id': String(new ObjectId()) },
    ]) {
      await bills.updateOne({ _id: source._id }, { $set: change });
      assert.equal((await refundReplacement(false)).statusCode, 409);
      await bills.replaceOne({ _id: source._id }, source);
      assert.deepEqual(await snapshot(), after);
    }
    const returned = await refundReplacement(false);
    assert.equal(returned.status, true, returned.message);
    const [saved] = await snapshot();
    assert.equal(saved.find((row) => row.exchange_origin).items_return.length, 1);
    assert.deepEqual(
      saved.find((row) => !row.exchange_origin),
      source
    );
  });
}
test('missing replacement tender cannot be confirmed until the native register publishes it once', async () => {
  const { input, register, scope, snapshot } = await fixture(125);
  const { settle } = require('../src/services/till-cash-exchange');
  const Register = require('../src/repositories/register.repository');
  const finish = Register.prototype.finishCheckout;
  Register.prototype.finishCheckout = async () => {
    throw Error('drawer unavailable');
  };
  try {
    assert.equal((await settle(db, input)).state, 'review');
  } finally {
    Register.prototype.finishCheckout = finish;
  }
  const [bills, logs, items, [drawer]] = await snapshot();
  const bill = bills.find((b) => b.exchange_origin);
  assert.equal(bill.exchange_origin.completed, false);
  assert.equal(drawer.checkout_locks.length, 1);
  assert.equal(drawer.register_sales.length, 1);
  const registerRepo = new Register();
  await Promise.all(
    [1, 2].map(() => registerRepo.finishCheckout(drawer, drawer.checkout_locks[0], bill.sales_id))
  );
  assert.equal((await settle(db, input)).state, 'done');
  const [, savedLogs, savedItems, [savedDrawer]] = await snapshot();
  assert.equal(savedDrawer.register_sales.length, 2);
  assert.deepEqual(savedLogs, logs);
  assert.deepEqual(savedItems, items);
  await db
    .collection('cashregister')
    .updateOne({ ...scope, _id: register }, { $set: { 'register_sales.0.register_amount': -99 } });
  assert.equal((await settle(db, input)).state, 'review');
});
for (const change of ['deny', 'revoke', 'price', 'stock', 'revision']) {
  test('no posting when checkout changes: ' + change, async () => {
    const { input, scope, newItem, snapshot } = await fixture(125);
    const { settle } = require('../src/services/till-cash-exchange');
    let calls = 0;
    if (change === 'deny') input.authorize = async () => false;
    if (change === 'revoke') input.authorize = async () => ++calls < 3;
    if (change === 'price')
      await db.collection('items').updateOne({ _id: newItem }, { $inc: { selling_price: 1 } });
    if (change === 'stock')
      await db.collection('items').updateOne({ _id: newItem }, { $set: { available_quantity: 0 } });
    if (change === 'revision') input.review.revision = 'stale';
    const [before, , items] = await snapshot();
    assert.equal((await settle(db, input)).state, 'review');
    const [bills, logs, after, [drawer]] = await snapshot();
    assert.equal(bills.length, 1);
    assert.equal(bills[0].items_return.length, 0);
    assert.equal(logs.length, 0);
    assert.equal(drawer.register_sales?.length || 0, 0);
    assert.equal(drawer.checkout_locks?.length || 0, 0);
    assert.deepEqual(
      after.map((i) => i.available_quantity),
      items.map((i) => i.available_quantity)
    );
  });
}
test('cold recovery has no checkout body and requires the original identity', async () => {
  const { input, register, snapshot } = await fixture(125);
  const { settle, recoverRequest } = require('../src/services/till-cash-exchange');
  const { context, request } = input;
  const args = { context, register: String(register), request };
  const query = (overrides) =>
    recoverRequest(db, { ...args, authorize: async () => true, ...overrides });
  assert.equal((await query({})).state, 'review');
  const result = await settle(db, input);
  assert.equal(result.state, 'done');
  const saved = await snapshot();
  const { execFileSync } = require('node:child_process');
  const runner = `
  const {MongoClient}=require("mongodb");
  const {recoverRequest}=require("./src/services/till-cash-exchange");
  const args=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  (async()=>{
   const client=await MongoClient.connect(process.env.MONGODB_URI);
   try{
    const receipt=await recoverRequest(client.db("cash_exchange"),{...args,authorize:async()=>true});
    process.stdout.write(JSON.stringify(receipt));
   }finally{await client.close();}
  })().catch(e=>{console.error(e);process.exitCode=1});
 `;
  const recovered = execFileSync(process.execPath, ['-e', runner], {
    cwd: require('node:path').resolve(__dirname, '..'),
    input: JSON.stringify(args),
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.deepEqual(JSON.parse(recovered), result);
  for (const key of ['userId', 'branchId', 'licenseId', 'deviceId']) {
    assert.equal(
      (await query({ context: { ...context, [key]: String(new ObjectId()) } })).state,
      'review'
    );
  }
  assert.equal((await query({ register: String(new ObjectId()) })).state, 'review');
  assert.equal((await query({ authorize: async () => false })).state, 'review');
  assert.equal(
    (await settle(db, { ...input, draft: { ...input.draft, items: [] } })).state,
    'review'
  );
  assert.deepEqual(await snapshot(), saved);
});
for (const mismatch of [false, true])
  test(
    'interrupted replacement insert never repeats either leg, mismatched receipt ' + mismatch,
    async () => {
      const { input, scope, snapshot } = await fixture(125);
      const Sale = require('../src/models/sale.model');
      const insert = Sale.collection.insertOne;
      let saved = 0;
      Sale.collection.insertOne = async function (...args) {
        await insert.apply(this, args);
        if (mismatch)
          await db
            .collection('sales')
            .updateOne({ _id: args[0]._id }, { $set: { 'exchange_origin.number': 'Changed' } });
        saved++;
        throw Object.assign(Error('lost insertion reply'), { name: 'MongoNetworkError' });
      };
      const { settle } = require('../src/services/till-cash-exchange');
      const expected = mismatch ? 'review' : 'done';
      try {
        assert.equal((await settle(db, input)).state, expected);
      } finally {
        Sale.collection.insertOne = insert;
      }
      assert.equal(saved, 1);
      const before = await snapshot();
      const [bills, logs, , [drawer]] = before;
      assert.equal(bills.length, 2);
      assert.equal(logs.length, mismatch ? 1 : 2);
      assert.equal(drawer.checkout_locks.length, mismatch ? 1 : 0);
      assert.equal(drawer.register_sales.length, mismatch ? 1 : 2);
      assert.equal(drawer.refund_postings.length, 1);
      assert.equal(!!bills.find((b) => b.exchange_origin).assist_posting_pending, mismatch);
      assert.equal((await settle(db, input)).state, expected);
      assert.equal(
        (await settle(db, { ...input, request: String(new ObjectId()) })).state,
        'review'
      );
      assert.deepEqual(await snapshot(), before);
      assert.equal(await db.collection('sale_exchange_commands').countDocuments(scope), 1);
    }
  );
test('cash refund has one scoped audit even after a lost audit reply', async () => {
  const { input, scope, source, register, snapshot } = await fixture(125);
  const { settle } = require('../src/services/till-cash-exchange');
  const proto = Object.getPrototypeOf(db.collection('audit_log'));
  const insert = proto.insertOne;
  let writes = 0,
    atomic = false;
  proto.insertOne = async function (event, options) {
    const result = await insert.call(this, event, options);
    if (this.collectionName === 'audit_log' && event.event === 'sale_refund') {
      writes++;
      atomic = !!options?.session?.inTransaction();
      if (!atomic) throw Error('lost audit reply');
    }
    return result;
  };
  try {
    assert.equal((await settle(db, input)).state, 'done');
    await Promise.all([settle(db, input), settle(db, input)]);
  } finally {
    proto.insertOne = insert;
  }
  assert.equal(writes, 1);
  assert.equal(atomic, process.env.POSNIC_TEST_REPLICA === '1');
  const [bills] = await snapshot();
  const row = bills.find((b) => b._id.equals(source)).items_return[0].returnArray;
  const replacement = bills.find((b) => b.exchange_origin);
  const events = await db.collection('audit_log').find(scope).toArray();
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.event, 'sale_refund');
  assert.equal(event.entity_id, String(source));
  assert.equal(String(event.actor_user_id), input.context.userId);
  assert.equal(event.amount, 100);
  assert.deepEqual(event.at, row.returnDate);
  assert.equal(event.details.return_id, row.returnId);
  assert.equal(event.details.register_id, String(register));
  assert.equal(event.details.exchange_request, input.request);
  assert.equal(event.details.replacement_id, String(replacement._id));
  assert.equal(event.details.items[0].quantity, 1);
  assert.equal(event.details.currencyCode, 'INR');
  const before = await snapshot();
  // Simulate reading an unrelated event at the expected ID, without mutating the trail.
  const find = proto.findOne;
  proto.findOne = async function (...args) {
    const row = await find.apply(this, args);
    return this.collectionName === 'audit_log' && row ? { ...row, amount: 101 } : row;
  };
  try {
    assert.equal((await settle(db, input)).state, 'review');
  } finally {
    proto.findOne = find;
  }
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await db.collection('audit_log').find(scope).toArray(), events);
});
test('audit outage holds completion without repeating money or stock', async () => {
  const { input, scope, snapshot } = await fixture(125);
  const { settle, recoverRequest } = require('../src/services/till-cash-exchange');
  const proto = Object.getPrototypeOf(db.collection('audit_log'));
  const insert = proto.insertOne;
  let failed = false;
  proto.insertOne = async function (event, options) {
    if (this.collectionName === 'audit_log' && event.event === 'sale_refund') {
      failed = true;
      throw Error('synthetic audit outage');
    }
    return insert.call(this, event, options);
  };
  try {
    assert.equal((await settle(db, input)).state, 'review');
  } finally {
    proto.insertOne = insert;
  }
  assert.equal(failed, true);
  const [bills, logs, items, [drawer]] = await snapshot();
  assert.equal(await db.collection('audit_log').countDocuments(scope), 0);
  const recover = () => recoverRequest(db, { ...input, register: input.refund.return_register_id });
  if (process.env.POSNIC_TEST_REPLICA === '1') {
    assert.equal(bills.length, 1);
    assert.equal(logs.length, 0);
    assert.equal(drawer.register_sales?.length ?? 0, 0);
    assert.equal((await recover()).state, 'review');
  } else {
    assert.equal(bills.length, 2);
    assert.equal(logs.length, 2);
    assert.equal(bills.find((b) => b.exchange_origin).exchange_origin.completed, false);
    await Promise.all([recover(), recover()]);
    assert.equal((await recover()).state, 'done');
    assert.equal(await db.collection('audit_log').countDocuments(scope), 1);
  }
  assert.deepEqual((await snapshot()).slice(1), [logs, items, [drawer]]);
});
for (const ambiguous of [false, true])
  test(
    'transactional stock lock timeout, ambiguous outcome ' + ambiguous,
    { skip: process.env.POSNIC_TEST_REPLICA !== '1' },
    async () => {
      const { input, scope, snapshot } = await fixture(125);
      const proto = Object.getPrototypeOf(db.collection('items'));
      const update = proto.findOneAndUpdate;
      let attempts = 0;
      proto.findOneAndUpdate = async function (where, change, options) {
        if (
          this.collectionName === 'items' &&
          options?.session?.inTransaction() &&
          ++attempts === 1
        )
          throw Object.assign(Error('synthetic lock timeout'), {
            code: 24,
            codeName: 'LockTimeout',
            hasErrorLabel: (label) =>
              label === 'TransientTransactionError' ||
              (ambiguous && label === 'UnknownTransactionCommitResult'),
          });
        return update.call(this, where, change, options);
      };
      try {
        assert.equal(
          (await require('../src/services/till-cash-exchange').settle(db, input)).state,
          ambiguous ? 'review' : 'done'
        );
      } finally {
        proto.findOneAndUpdate = update;
      }
      if (ambiguous) {
        assert.equal(attempts, 1);
        const [bills, logs] = await snapshot();
        assert.equal(bills.length, 1);
        assert.equal(logs.length, 0);
        assert.equal(await db.collection('audit_log').countDocuments(scope), 0);
        return;
      }
      assert.equal(attempts, 2);
      const [bills, logs, , [drawer]] = await snapshot();
      assert.equal(bills.length, 2);
      assert.equal(logs.length, 2);
      assert.equal(drawer.register_sales.length, 2);
      assert.equal(await db.collection('audit_log').countDocuments(scope), 1);
    }
  );
