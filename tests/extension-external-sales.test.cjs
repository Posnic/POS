'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const api = createRequire(require('node:path').resolve(__dirname, '../api/package.json'));
const { MongoMemoryServer } = api('mongodb-memory-server');
const { MongoClient, ObjectId } = api('mongodb');
const { writerAllowed, validate, postExternalSale } = require('../api/src/services/extension-external-sales');
const license = new ObjectId('a'.repeat(24)), branchId = new ObjectId('b'.repeat(24)), userId = 'c'.repeat(24), productId = 'd'.repeat(24);
const descriptor = { id: 'example.marketplace', packageDigest: 'f'.repeat(64), requiredCapabilities: ['sales.external-posting.v1'] };
const approval = { license, branch_id: branchId, extensionId: descriptor.id, packageDigest: descriptor.packageDigest,
  connectorReaderId: 'e'.repeat(24), externalSales: { enabled: true, writerId: userId, activatedAt: '2020-01-01T00:00:00Z', currency: 'HKD', provider: 'Example' } };
const event = () => ({ eventId: '1'.repeat(64), sourceReference: 'ORDER-1', provider: 'Example', currency: 'HKD',
  recognizedAt: '2020-01-02T01:00:00.000Z', totalMinor: 1900,
  lines: [{ productId, quantity: 2, unitPriceMinor: 1000, discountMinor: 100, taxMinor: 0, totalMinor: 1900 }] });

test('posting credential requires a dedicated grant, exact endpoint and active sales permission', () => {
  const req = { isApiKey: true, method: 'POST', path: '/external-sales', user: { _id: userId, activate: true, apiEndpointScope:{kind:"extension-sales-writer",extensionId:descriptor.id},
    access: { extensions: { read: true }, sales: { write: true } } } };
  assert.equal(writerAllowed(req, approval), true);
  for (const change of [{ method: 'GET' }, { path: '/commands' }, { isApiKey: false }, { user: { ...req.user, active: false } }])
    assert.equal(writerAllowed({ ...req, ...change }, approval), false);
  assert.equal(writerAllowed(req, { ...approval, connectorReaderId: userId }), false);
  assert.equal(writerAllowed(req, { ...approval, externalSales: { ...approval.externalSales, enabled: false } }), false);
});
test('external event input rejects arbitrary fields, tax assumptions, invalid totals and dates', () => {
  assert.deepEqual(validate(event()), event());
  for (const data of [{ ...event(), license: 'other' }, { ...event(), totalMinor: 2000 },
    { ...event(), recognizedAt: '2026-02-30T01:00:00.000Z' }, { ...event(), lines: [{ ...event().lines[0], taxMinor: 100 }] },
    { ...event(), lines: [{ ...event().lines[0], quantity: Number.MAX_SAFE_INTEGER }] }])
    assert.throws(() => validate(data), /external_sale/);
});
test('marketplace event and product identities must be strings, even on replay', () => {
  const input = event();
  for (const changed of [
    { eventId: [input.eventId] }, { currency: ['HKD'] },
    { lines: [{ ...input.lines[0], productId: [productId] }] },
  ]) assert.throws(() => validate({ ...input, ...changed }), /external_sale/);
});

test('synthetic HKD order replay and stock conflict preserve one receipt and one stock operation', async t => {
  const server = await MongoMemoryServer.create();
  let client;
  t.after(async () => { await client?.close(); await server.stop(); });
  client = await MongoClient.connect(server.getUri());
  const db = client.db('synthetic_orders');
  const sales = db.collection('sales');
  const items = db.collection('items');
  const scope = { license, branchId, actorId: new ObjectId(userId) };
  await db.collection('branches').insertOne({ _id: branchId, license, currency: 'HKD' });
  await items.insertOne({ _id: new ObjectId(productId), license, branch_id: branchId,
    track_inventory: true, available_quantity: 10, item_status: 'regular',
    name: 'Practice item', unit: 'unit', company_price: 4 });
  const input = { ...event(), sourceOrder: { reference: 'SYNTHETIC-ORDER-1', orderedAt: '2020-01-01T20:00:00.000Z' } };
  const notifications = [];
  const args = { db, scope, descriptor, actor: { userId }, approval, input,
    notify: async saved => { notifications.push(saved); throw Error('Synthetic notification timeout'); } };
  // Force every competing importer past its initial lookup before any insert.
  const readers = 12;
  let count = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  const collection = db.collection.bind(db);
  const read = sales.findOne.bind(sales);
  t.mock.method(db, 'collection', (name, ...args) => name === 'sales' ? sales : collection(name, ...args));
  t.mock.method(sales, 'findOne', async (...args) => {
    const row = await read(...args);
    if (++count === readers) release();
    if (count <= readers) await barrier;
    return row;
  });
  const receipts = await Promise.all(Array.from({ length: readers }, () => postExternalSale(args)));
  assert.ok(receipts.every(receipt => receipt.saleId === receipts[0].saleId));
  assert.equal(await sales.countDocuments(), 1);
  assert.equal(notifications.length, 1);
  assert.deepEqual(notifications[0], await read({}));
  const stock = async () => (await items.findOne({ _id: new ObjectId(productId) })).available_quantity;
  assert.equal(await stock(), 10);
  const { runStockBatch } = require('../api/src/services/extension-stock-journal');
  const command = { extensionId: descriptor.id, operationId: input.eventId,
    lines: [{ itemId: productId, quantityMilli: 2000 }] };
  const debit = () => runStockBatch(db, scope, command);
  assert.equal((await debit()).status, 'committed');
  await assert.rejects(runStockBatch(db, scope, { ...command,
    lines: [{ itemId: productId, quantityMilli: 3000 }] }), { code: 'stock_batch_conflict' });
  await assert.rejects(postExternalSale({ ...args, input: { ...input, sourceReference: 'CHANGED' } }),
    { code: 'external_sale_conflict', status: 409 });
  await assert.rejects(postExternalSale({ ...args, input: { ...input, eventId: [input.eventId] } }),
    { code: 'external_sale_payload_invalid', status: 422 });
  assert.equal((await debit()).status, 'committed');
  assert.deepEqual(await postExternalSale(args), receipts[0]);
  assert.equal(await stock(), 8);
  assert.equal(await sales.countDocuments(), 1);
  assert.equal(notifications.length, 1);
});

test('real database posting is atomic and scoped; retries preserve cost and never change stock or till cash', async () => {
  let server, client, http;
  try {
    server = await MongoMemoryServer.create(); client = await MongoClient.connect(server.getUri());
    const db = client.db('external_sales_test');
    await db.collection('branches').insertOne({ _id: branchId, license, currency: 'HKD' });
    await db.collection('items').insertOne({ _id: new ObjectId(productId), license, branch_id: branchId,
      name: 'Test item', unit: 'unit', company_price: 4, available_quantity: 10, item_status: 'active' });
    const args = { db, scope: { license, branchId }, descriptor, actor: { userId }, approval, input: event(), now: new Date('2026-10-20T02:00:00Z') };
    const results = await Promise.all(Array.from({ length: 12 }, () => postExternalSale(args)));
    assert.equal(new Set(results.map(r => r.saleId)).size, 1);
    assert.equal(await db.collection('sales').countDocuments(), 1);
    const sale = await db.collection('sales').findOne({});
    const Sale = require('../api/src/models/sale.model');
    const hydrated = Sale.hydrate(sale);
    assert.equal(hydrated.external_sale.eventId, event().eventId);
    await assert.rejects(require('../api/src/services/captain-payment-guard').mutable(db, hydrated), /marketplace/i);
    hydrated.total = 1;
    await assert.rejects(hydrated.save({ validateBeforeSave: false }), /marketplace/i);
    assert.equal(sale.items_total, 19); assert.equal(sale.total_companyprice, 8);
    assert.equal(sale.channel, 'marketplace'); assert.equal(sale.payment_mode, 'Marketplace');
    assert.equal(sale.cashregister_id, ''); assert.equal(sale.external_sale.settlementStatus, 'unreconciled');
    const BaseModel = require('../api/src/models/base.model');
    BaseModel.database = db; BaseModel.mongoClient = client; BaseModel.license = license; BaseModel.currentTimeZone = 'Asia/Hong_Kong';
    const repository = require('../api/src/repositories/sale.repository');
    const { runWithRequestContext } = require('../api/src/utils/request-context');
    for (const preview of [true, false]) {
      const result = await runWithRequestContext(
        { loggedUser: String(userId), currentBranch: branchId, license },
        () => repository.returnSalesOrder({ sales_id: String(sale._id), expected_return_count: 0 }, { preview })
      );
      assert.equal(result.status, false);
      assert.match(result.message, /Use the marketplace extension/);
      assert.deepEqual(await db.collection('sales').findOne({ _id: sale._id }), sale);
      assert.equal(await db.collection('_local_return_stock').countDocuments(), 0);
    }
    const commission = await repository.commissionReport({
      starting_date: '2020-01-02', ending_date: '2020-01-02', branchid: [String(branchId)] });
    assert.equal(commission.status, true);
    assert.equal(commission.data.rows.length, 1);
    assert.equal(commission.data.rows[0].sales, 19);
    assert.equal(commission.data.rows[0].feesPending, 1);
    assert.equal(commission.data.totals.net, null);
    assert.equal((await db.collection('items').findOne({})).available_quantity, 10);
    await db.collection('items').updateOne({}, { $set: { company_price: 8 } });
    assert.deepEqual(await postExternalSale(args), results[0]);
    assert.equal((await db.collection('sales').findOne({})).total_companyprice, 8);
    await db.collection('extension_installations').insertOne({ ...approval, enabled: true });
    const express = api('express');
    const routes = require('../api/src/routes/extensions.routes');
    const app = express(); app.use(express.json());
    app.use('/extensions/v1', routes.createRouter({ registry: { get: () => descriptor }, authenticate: (req, res, next) => {
      req.db = db; req.isApiKey = true;
      req.user = { _id: userId, activate: true, apiEndpointScope:{kind:"extension-sales-writer",extensionId:descriptor.id}, access: { extensions: { read: true }, sales: { write: true } } };
      req.tenantContext = { licenseId: String(license), branchId: String(branchId) }; next();
    } }));
    http = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${http.address().port}/extensions/v1/${descriptor.id}`;
    const request = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event()) };
    let response = await fetch(base + '/external-sales', request);
    const responseBody = await response.json();
    assert.equal(response.status, 200, JSON.stringify(responseBody));
    assert.equal((await fetch(base + '/commands', request)).status, 403);
    assert.equal((await fetch(base + '/connector-context?resource=state')).status, 403);
    await db.collection('extension_installations').updateOne({}, { $set: { 'externalSales.enabled': false } });
    assert.equal((await fetch(base + '/external-sales', request)).status, 403);
    await assert.rejects(postExternalSale({ ...args, input: { ...event(), sourceReference: 'changed' } }), /conflict/);
    await assert.rejects(postExternalSale({ ...args, scope: { license, branchId: new ObjectId() } }), /not_approved/);
    await assert.rejects(postExternalSale({ ...args, input: { ...event(), recognizedAt: '2019-12-31T00:00:00.000Z' } }), /outside_grant/);
    await assert.rejects(postExternalSale({ ...args, input: { ...event(), provider: 'Other' } }), /outside_grant/);
    await db.collection('items').updateOne({}, { $unset: { company_price: '' } });
    await assert.rejects(postExternalSale({ ...args, input: { ...event(), eventId: '2'.repeat(64) } }), /cost_required/);
    assert.equal(await db.collection('sales').countDocuments(), 1);
  } finally { await new Promise(resolve => http?.listening ? http.close(resolve) : resolve()); await client?.close(); await server?.stop(); }
});

for (const direct of [false,true]) test('marketplace credit survives retries ' + (direct ? 'without an invoice' : 'with an invoice'), async () => {
  let server, client;
  try {
    server=await MongoMemoryServer.create();client=await MongoClient.connect(server.getUri());const db=client.db('credit_posting_test');
    const customerId=new ObjectId();
    await db.collection('branches').insertOne({_id:branchId,license,currency:'HKD'});
    await db.collection('items').insertOne({_id:new ObjectId(productId),license,branch_id:branchId,name:'Test item',unit:'unit',company_price:4,available_quantity:10,item_status:'active'});
    await db.collection('customers').insertOne({_id:customerId,license,branch_id:branchId,name:'Marketplace debtor',partial_balance:true});
    const creditApproval={...approval,externalSales:{...approval.externalSales,receivableCustomerId:String(customerId),saleDateBasis:'order'}};
    const input={...event(),sourceOrder:{reference:'ORDER-1',orderedAt:'2020-01-01T22:10:00.000Z'}};
    const args={db,scope:{license,branchId},descriptor,actor:{userId},approval:creditApproval,input};
    await postExternalSale(args);const sale=await db.collection('sales').findOne({});
    assert.equal(sale.payment_mode,'Credit');assert.equal(sale.payment_pending,19);assert.equal(sale.paid_amount,0);assert.deepEqual(sale.multi_payment,{});
    assert.equal(String(sale.customer_id),String(customerId));assert.equal(sale.date.toISOString(),input.sourceOrder.orderedAt);
    assert.equal(await db.collection('transaction').countDocuments(),1);
    const ledger = db.collection('transaction');
    const original = await ledger.findOne({ sale_id: sale._id });
    for (const patch of [{ license: new ObjectId() }, { branch_id: new ObjectId() },
      { customer_id: new ObjectId() }, { sale_id: new ObjectId() }, { type: 'in' }, { sale_total: 18 }]) {
      const damaged = { ...original, ...patch };
      await ledger.replaceOne({ _id: original._id }, damaged);
      await assert.rejects(postExternalSale(args), { code: 'external_sale_credit_conflict', status: 409 });
      assert.deepEqual(await ledger.findOne({ _id: original._id }), damaged);
    }
    await ledger.replaceOne({ _id: original._id }, original);
    const Base = api('./src/models/base.model');
    const credit = new (api('./src/services/credit.service'))();
    const sync = api('./src/services/invoice-sync');
    const repository = api('./src/repositories/sale.repository');
    const previous = {database: Base.database, license: Base.license, currentBranch: Base.currentBranch};
    try {
      Object.assign(Base, {database: db, license, currentBranch: branchId});
      const invoice = { _id: new ObjectId(), license, branch_id: branchId, sale_id: sale._id,
        invoice_id: 'INV-QA', status: 'unpaid', total: 19, paid_amount: 0, balance: 19 };
      if (!direct) await db.collection('invoices').insertOne(invoice);
      const context = {licenseId: String(license), branchId: String(branchId), userId, userName: 'Test owner'};
      async function check(due, status) {
        const current = await db.collection('sales').findOne({_id: sale._id});
        assert.equal(current.payment_pending, due);
        assert.equal(current.paid_amount, Math.round((19 - due) * 100) / 100);
        assert.equal(current.payment_status, status);
        assert.equal(await credit.dueFor(customerId), due);
        const outstanding = await credit.outstanding(branchId);
        assert.deepEqual(outstanding.data.map(row => row.due), due ? [due] : []);
        // Pre-fix receipts kept the initial paid amount even after a collection.
        const snapshot = {...current, paid_amount: 0, payment_status: due ? 'Partialy Paid' : 'Paid'};
        const detail = await repository.getLegacyDetails(String(sale._id), {snapshot});
        assert.equal(detail.status, true, detail.message);
        assert.equal(detail.data.payment_status, status);
        assert.equal(detail.data.paid_amount, Math.round((19 - due) * 100) / 100);
      }
      const first = {customer_id:String(customerId), amount:10,expected_balance:19,payment_revision:0,method:'Bank transfer',request_id:'first'};
      const collect = (changes={},scope={}) => sync.recordCreditPayment(String(sale._id),{...first,...changes},{...context,...scope});
      for (const scope of [{branchId:new ObjectId()},{licenseId:new ObjectId()}]) assert.equal((await collect({},scope)).status,false);
      for (const changes of [{amount:20},{amount:0},{amount:1.001},{request_id:''},{payment_revision:1},{customer_id:String(new ObjectId())},{expected_balance:9},{method:'Credit'}]) assert.equal((await collect(changes)).status,false);
      async function verifyPendingLedger(retry) {
        const pending = await db.collection('sales').findOne({_id: sale._id});
        const requestId = pending.invoice_payment_pending;
        const receipt = pending.invoice_payment_receipts.find(row => row.requestId === requestId);
        const received = await ledger.findOne({_id: receipt.ledgerId});
        const debit = await ledger.findOne({_id: original._id});
        const customer = await db.collection('customers').findOne({_id: customerId});
        for (const [row, changes] of [
          [received, [
            {amount: 9.99}, {date: new Date(0)}, {customer_id: new ObjectId()}, {license: new ObjectId()},
            {branch_id: new ObjectId()}, {type: 'out'}, {pending: 1}, {sale_id: sale._id},
            direct ? {credit_sale_id: new ObjectId()} : {invoice_id: new ObjectId()},
            direct ? {invoice_id: invoice._id} : {credit_sale_id: sale._id},
          ]],
          [debit, [{amount: 9.99}, {pending: 8}, {sale_total: 18}]],
        ]) {
          for (const patch of changes) {
            const changed = {...row, ...patch};
            await ledger.replaceOne({_id: row._id}, changed);
            await assert.rejects(retry(), {code: 'INVOICE_LEDGER_CONFLICT'});
            assert.deepEqual(await ledger.findOne({_id: row._id}), changed);
            assert.deepEqual(await db.collection('sales').findOne({_id: sale._id}), pending);
            assert.deepEqual(await db.collection('customers').findOne({_id: customerId}), customer);
            assert.equal(await ledger.countDocuments(), 2);
          }
          await ledger.replaceOne({_id: row._id}, row);
        }
      }
      if(!direct) assert.match((await collect()).message,/linked invoice/);
      await check(19, 'Unpaid');
      if(direct) {
        const results=await Promise.all([collect(),collect({request_id:'race'})]);
        assert.equal(results.filter(row=>row.status).length,1);
        if(results[1].status) first.request_id='race';
        assert.equal((await collect({request_id:'stale',amount:1})).status,false);
        assert.equal((await collect({amount:2})).status,false);
        await check(9,'Partialy Paid');
        // Simulate losing the final journal clear after both ledger writes.
        await db.collection('sales').updateOne({_id:sale._id},{$set:{invoice_payment_pending:first.request_id}});
        assert.equal((await collect({resume:true,request_id:'unseen'})).status,false);
        await verifyPendingLedger(() => collect({resume: true}));
        assert.equal((await collect({resume:true})).status,true);
        assert.equal((await collect({resume:true})).status,false);
        await check(9,'Partialy Paid');
      }
      if (!direct) {
        // Lose confirmation after the note is durable. The pending sale must
        // resume against the same invoice and never add a second note.
        const Invoice = api('./src/repositories/invoice.repository');
        const record = Invoice.prototype.recordPayment;
        const payment = {amount: 10, method: 'Bank transfer', expected_balance: 19, request_id: 'first'};
        const invoiceBefore = await db.collection('invoices').findOne({_id: invoice._id});
        const ledgerBefore = await ledger.find({}).sort({_id: 1}).toArray();
        // An imported invoice must not round a payment into the allowed balance.
        for (const amount of [19.001, '10.005', 0.009, '10.00000000000000001', '0x10', '1e1']) {
          const result = await sync.recordPayment(invoice, {...payment, amount}, context);
          assert.equal(result.status, false, 'unexpected payment for ' + amount);
          const unchanged = await db.collection('sales').findOne({_id: sale._id});
          assert.equal(unchanged.invoice_payment_pending, undefined);
          assert.equal(unchanged.invoice_payment_receipts?.length || 0, 0);
          assert.deepEqual(await db.collection('invoices').findOne({_id: invoice._id}), invoiceBefore);
          assert.deepEqual(await ledger.find({}).sort({_id: 1}).toArray(), ledgerBefore);
          await check(19, 'Unpaid');
        }
        for (const change of [{request_id: undefined}, {expected_balance: 11}, {expected_balance: undefined}])
          assert.equal((await sync.recordPayment(invoice, {...payment, ...change}, context)).status, false);
        await check(19, 'Unpaid');
        try {
          Invoice.prototype.recordPayment = async function (...args) {
            const result = await record.apply(this, args);
            assert.equal(result.status, true, result.message);
            throw new Error('synthetic lost invoice reply');
          };
          await assert.rejects(sync.recordPayment(invoice, {...payment, amount: '10.00'}, context), /synthetic lost invoice reply/);
        } finally {
          Invoice.prototype.recordPayment = record;
        }
        const pending = await db.collection('sales').findOne({_id: sale._id});
        assert.equal(pending.invoice_payment_pending, 'first');
        const other = {...invoice, _id: new ObjectId()};
        await db.collection('invoices').insertOne(other);
        assert.equal((await sync.recordPayment(other, payment, context)).status, false);
        assert.equal((await db.collection('invoices').findOne({_id: other._id})).payments, undefined);
        await verifyPendingLedger(() => sync.recordPayment(invoice, payment, context));
        assert.equal((await sync.recordPayment(invoice, payment, context)).status, true);
        assert.equal((await sync.recordPayment(invoice, {...payment, amount: 1, request_id: 'late'}, context)).status, false);
        await check(9, 'Partialy Paid');
        assert.equal(await db.collection('transaction').countDocuments({type: 'in'}), 1);
        assert.equal((await db.collection('invoices').findOne({_id: invoice._id})).payments.length, 1);
        assert.equal((await db.collection('sales').findOne({_id: sale._id})).invoice_payment_pending, undefined);
      }
      const payments = [
        [10, 19, 9, first.request_id],
        [0.1, 9, 8.9, 'small-one'],
        [0.2, 8.9, 8.7, 'small-two'],
        [8.7, 8.7, 0, 'final'],
      ];
      for (const [payment_revision, [amount, expected_balance, due, request_id]] of payments.entries()) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = direct
            ? await collect({amount, expected_balance, payment_revision, request_id})
            : await sync.recordPayment(invoice, {amount, method: 'Bank transfer', expected_balance, request_id}, context);
          assert.equal(result.status, true, result.message);
          await postExternalSale(args);
          await check(due, due ? 'Partialy Paid' : 'Paid');
          const debit = await ledger.findOne({sale_id: sale._id});
          assert.equal(debit.amount, Math.round((19 - due) * 100) / 100);
          assert.equal(debit.pending, due);
          assert.equal(await ledger.countDocuments({type: 'in'}), payment_revision + 1);
        }
        if (request_id === 'small-two') {
          const final = {amount: 8.7, expected_balance: 8.7, payment_revision: 3, request_id: 'final'};
          for (const changed of [10.31, 10.301, '10.30']) {
            await ledger.updateOne({_id: original._id}, {$set: {amount: changed}});
            const attempt = direct ? collect(final)
              : sync.recordPayment(invoice, {...final, method: 'Bank transfer'}, context);
            await assert.rejects(attempt, {code: 'INVOICE_LEDGER_CONFLICT'});
            assert.equal(await ledger.countDocuments({type: 'in'}), 3);
            await check(8.7, 'Partialy Paid');
          }
          if (direct) {
            // A concurrent edit after review must not be overwritten by the claim.
            await ledger.updateOne({_id: original._id}, {$set: {amount: 10.3}});
            const beforePayment = async ({newClaim} = {}) => {
              if (newClaim) await ledger.updateOne({_id: original._id}, {$set: {amount: 10.31}});
            };
            await assert.rejects(collect(final, {beforePayment}), {code: 'INVOICE_LEDGER_CONFLICT'});
            assert.equal((await ledger.findOne({_id: original._id})).amount, 10.31);
            assert.equal(await ledger.countDocuments({type: 'in'}), 3);
            const pending = await db.collection('sales').findOne({_id: sale._id});
            assert.equal(pending.invoice_payment_pending, 'final');
          }
          // Restore the exact value stored by older releases after three installments.
          await ledger.updateOne({_id: original._id}, {$set: {amount: 10 + 0.1 + 0.2}});
        }
      }
      assert.equal(await db.collection('sales').countDocuments(), 1);
      assert.equal(await db.collection('transaction').countDocuments({type: 'in'}), payments.length);
      if (!direct) {
        // Crash after the invoice became paid but before the sale journal cleared.
        const controller = api('./src/controllers/invoices.controller');
        const sales = db.collection('sales');
        const id = {_id: sale._id};
        const final = {amount: 8.7, expected_balance: 8.7, method: 'Bank transfer', request_id: 'final'};
        await sales.updateOne(id, {$set: {invoice_payment_pending: 'final'}});
        const retry = (patch = {}, write = true) => controller.payment({
          params: {id: String(invoice._id)}, body: {...final, ...patch},
          user: {_id: userId, license, branch_id: branchId, access: {sale: {write}}},
        }, {status(code) {this.code = code; return this;}, json(body) {return {code: this.code || 200, ...body};}});
        assert.equal((await retry({}, false)).code, 403);
        for (const patch of [{request_id: 'unknown'}, {expected_balance: 10}, {amount: 8.6}, {request_id: 'first', amount: 10, expected_balance: 19}])
          assert.equal((await retry(patch)).type, 'error');
        assert.equal((await sales.findOne(id)).invoice_payment_pending, 'final');
        const latest = (await sales.findOne(id)).invoice_payment_receipts.at(-1);
        await ledger.updateOne({_id: latest.ledgerId}, {$set: {amount: 8.69}});
        assert.equal((await retry()).code, 409);
        assert.equal((await sales.findOne(id)).invoice_payment_pending, 'final');
        await ledger.updateOne({_id: latest.ledgerId}, {$set: {amount: 8.7}});
        const recovered = await retry();
        assert.equal(recovered.type, 'success', recovered.message);
        assert.equal((await sales.findOne(id)).invoice_payment_pending, undefined);
        assert.equal((await retry()).data.already, true);
        assert.equal(await ledger.countDocuments({type: 'in'}), payments.length);
      }
      if(direct) assert.equal(await db.collection('invoices').countDocuments(),0);
      else assert.equal((await db.collection('invoices').findOne({_id: invoice._id})).payments.length, payments.length);
    } finally {
      Object.assign(Base, previous);
    }
  } finally {await client?.close();await server?.stop();}
});
test('the dedicated writer API key cannot call unrelated POS endpoints',()=>{
 const {aclRefusal}=require('../api/src/middleware/api-key');
 const user={apiEndpointScope:{kind:'extension-sales-writer',extensionId:descriptor.id},access:{extensions:{read:true,write:true},sales:{read:true,write:true},items:{read:true,write:true}}};
 const request=path=>({method:'POST',originalUrl:path,path,user});
 assert.equal(aclRefusal(request('/extensions/v1/'+descriptor.id+'/external-sales')),null);
 for(const path of ['/sales','/items','/extensions/v1/another.shop/external-sales','/extensions/v1/'+descriptor.id+'/commands'])assert.ok(aclRefusal(request(path)));
});
