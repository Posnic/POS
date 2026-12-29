'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('node:module').createRequire(
  require('node:path').resolve(__dirname, '../api/package.json')
);
const { MongoMemoryServer } = api('mongodb-memory-server');
const { MongoClient, ObjectId } = api('mongodb');
const checkout = require('../api/src/services/quote-checkout');
const Quote = require('../api/src/repositories/quote.repository');

test('a quote has one checkout owner on the issuing ledger', async (t) => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await server.stop();
    }
  });
  await client.connect();
  const db = client.db('quote_checkout');
  const quotes = db.collection('quotes');
  const scope = { branch_id: new ObjectId(), license: new ObjectId() };
  const context = { branchId: scope.branch_id, licenseId: scope.license };
  const repo = Object.create(Quote.prototype);
  repo.collectionName = 'quotes';
  repo.getCollection = async (name) => db.collection(name);
  const policy = { currencyCode: 'USD', currencyDigits: 2 };
  const seed = async (fields) =>
    (await quotes.insertOne({ ...scope, ...policy, status: 'open', updated_date: new Date(), ...fields }))
      .insertedId;
  const reserve = (id) => checkout.reserve(db, scope, id, null, null, policy);
  const read = (id) => quotes.findOne({ _id: id });
  await t.test('Classic basket matches its visible breakdown before reserving a number', async () => {
    const outlet = { ...context, branchId: new ObjectId(), userId: new ObjectId() };
    await db.collection('branches').insertOne({ _id: outlet.branchId, license: scope.license, ...policy });
    const data = {
      idempotencyKey: require('node:crypto').randomBytes(16).toString('hex'),
      items: [{ item_id: String(new ObjectId()), item_name: 'Coffee', qty: 2, unit_price: 100,
        discount: { type: 'percent', value: 10 }, tax_name: 'VAT', tax_type: 'exclusive', tax_value: 5 }],
      discount: { type: 'percent', value: 10 },
      charges: [{ name: 'Packing', type: 'amount', value: 4.2, sign: 1 },
        { name: 'Rounding', type: 'amount', value: 0.3, sign: -1 }],
      total: 174, tax_total: 9, basket_line_totals: [189],
    };
    for (const patch of [{ total: 189 }, { tax_total: 0 }, { basket_line_totals: [188] },
      { basket_line_totals: [] }, { charges: data.charges.concat({}) },
      { items: [{ ...data.items[0], discount: null }], charges: [], discount: null }]) {
      const refused = await repo.upsertQuote({ ...data, ...patch }, '', outlet);
      assert.equal(refused.code, 'QUOTE_BASKET_MISMATCH');
    }
    assert.equal(await quotes.countDocuments({ branch_id: outlet.branchId }), 0);
    assert.equal(await db.collection('counters').countDocuments({ branch_key: String(outlet.branchId) }), 0);
    const result = await repo.upsertQuote(data, '', outlet);
    assert.ok(result.status, result.message);
    const saved = await read(new ObjectId(result.data.id));
    assert.equal(saved.total, 174);
    assert.equal(saved.tax_total, 9);
    assert.equal(saved.items[0].discount.computed, 20);
    assert.equal(saved.discount.computed, 18.9);
    assert.equal(saved.charges_total, 3.9);
    assert.equal(saved.basket_line_totals, undefined);
  });
  await t.test('Classic invoice retries cannot renumber, overwrite or revive a draft', async () => {
    const Invoice = require('../api/src/repositories/invoice.repository');
    const invoices = Object.create(Invoice.prototype);
    invoices.getCollection = repo.getCollection;
    invoices.collectionName = 'invoices';
    const records = db.collection('invoices');
    const outlet = { ...context, branchId: new ObjectId(), userId: new ObjectId() };
    const data = {
      idempotencyKey: require('node:crypto').randomBytes(16).toString('hex'),
      items: [{ item_id: String(new ObjectId()), item_name: 'Coffee', qty: 2, unit_price: 100,
        discount: { type: 'percent', value: 10 }, tax_type: 'exclusive', tax_value: 5 }],
      charges: [{ name: 'Packing', type: 'amount', sign: 1, value: 4 }],
      discount: { type: 'amount', value: 5 }, basket_line_totals: [189], tax_total: 9, total: 188,
    };
    const create = (args = data, who = outlet) => invoices.upsertInvoice(args, '', who);
    assert.equal((await create()).code, 'INVOICE_CURRENCY_UNAVAILABLE');
    await db.collection('branches').insertOne({ _id: outlet.branchId, license: scope.license, ...policy });
    for (const patch of [{ total: 189 }, { tax_total: 10 }, { basket_line_totals: [210] }, { charges: [] }]) {
      assert.equal((await create({ ...data, ...patch })).code, 'INVOICE_BASKET_MISMATCH');
    }
    assert.equal(await records.countDocuments({ branch_id: outlet.branchId }), 0);
    const pair = await Promise.all([create(), create()]);
    assert.ok(pair.every(r => r.status));
    assert.equal(pair[0].data.id, pair[1].data.id);
    assert.equal(pair[0].data.invoice_id, pair[1].data.invoice_id);
    const id = pair[0].data.id;
    const saved = await records.findOne({ _id: new ObjectId(id) });
    assert.equal(saved.balance, 188);
    assert.equal(saved.classic_round_off, false);
    assert.equal(saved.sale_id, null);
    assert.equal(saved.basket_line_totals, undefined);
    assert.equal((await create({ ...data, notes: 'changed' })).code, 'INVOICE_REQUEST_CONFLICT');
    assert.equal(await records.countDocuments({ branch_id: outlet.branchId }), 1);
    assert.notEqual((await create(data, { ...outlet, userId: new ObjectId() })).data.id, id);
    assert.notEqual((await repo.upsertQuote(data, '', outlet)).data.id, id);
    const adjustment = { name: 'Rounding', type: 'amount', sign: -1, value: 0.2 };
    const rounded = { ...data, idempotencyKey: 'f'.repeat(32), basket_rounding: -0.2,
      charges: [{ ...data.charges[0], value: 4.2 }, adjustment] };
    assert.equal((await create(rounded)).code, 'INVOICE_BASKET_MISMATCH');
    await db.collection('branches').updateOne({ _id: outlet.branchId }, { $set: { roundOff: true } });
    for (const delta of [0, -0.3, 0.2, '-0.2']) {
      assert.equal((await create({ ...rounded, basket_rounding: delta })).code, 'INVOICE_BASKET_MISMATCH');
    }
    assert.equal((await invoices.upsertInvoice(data, id, outlet)).status, false);
    const whole = (await create({ ...data, idempotencyKey: 'a'.repeat(32) })).data.id;
    const wholeDoc = await records.findOne({ _id: new ObjectId(whole) });
    assert.equal(wholeDoc.classic_round_off, true);
    assert.equal(wholeDoc.charges.length, 1);
    assert.equal((await invoices.upsertInvoice(rounded, whole, outlet)).status, true);
    assert.equal((await records.findOne({ _id: wholeDoc._id })).charges.at(-1).source, 'rounding');
    const generated = (await create(rounded)).data.id;
    const source = async key => (await records.findOne({ _id: new ObjectId(key) })).charges.at(-1).source;
    assert.equal(await source(generated), 'rounding');
    assert.ok((await invoices.upsertInvoice({ ...rounded, notes: 'Updated' }, generated, outlet)).status);
    assert.equal(await source(generated), 'rounding');
    const edit = async (packing, delta, total = 188) => invoices.upsertInvoice({
      ...rounded, total, basket_rounding: delta,
      charges: [{ ...rounded.charges[0], value: packing },
        ...(delta ? [{ ...adjustment, sign: Math.sign(delta), value: Math.abs(delta) }] : [])],
    }, generated, outlet);
    assert.equal((await edit(3.8, -0.2, 187.6)).status, false);
    assert.equal((await edit(3.8, 0.2, 189)).status, false);
    assert.equal((await edit(4, 0)).status, true);
    assert.equal(await source(generated), undefined);
    assert.equal((await records.findOne({ _id: new ObjectId(generated) })).charges.length, 1);
    assert.equal((await edit(3.8, 0.2)).status, true);
    const revised = await records.findOne({ _id: new ObjectId(generated) });
    assert.deepEqual([revised.total, revised.balance, revised.charges.at(-1).sign], [188, 188, 1]);
    await db.collection('branches').updateOne({ _id: outlet.branchId }, { $set: { roundOff: false } });
    assert.equal((await edit(4.2, -0.2)).status, false);
    await db.collection('branches').updateOne({ _id: outlet.branchId }, { $set: { roundOff: true } });
    const manual = { ...rounded, idempotencyKey: 'b'.repeat(32) };
    delete manual.basket_rounding;
    adjustment.source = 'rounding';
    assert.equal(await source((await create(manual)).data.id), undefined);
    assert.ok((await invoices.deleteInvoice(id, outlet)).status);
    assert.equal((await create()).code, 'INVOICE_REQUEST_CONFLICT');
    assert.equal((await records.findOne({ _id: saved._id })).items, undefined);
    assert.equal(await db.collection('sales').countDocuments({ branch_id: outlet.branchId }), 0);
  });
  await t.test('Classic recovers one saved quote after lost acknowledgement, conflict and deletion', async () => {
    const outlet = { ...context, branchId: new ObjectId(), userId: new ObjectId() };
    await db.collection('branches').insertOne({ _id: outlet.branchId, license: scope.license, ...policy });
    const input = {
      idempotencyKey: require('node:crypto').randomBytes(16).toString('hex'),
      items: [{ kind: 'custom', item_name: 'Coffee service', qty: 1, unit_price: 17 }],
      total: 17,
    };
    const create = (data = input, who = outlet) => repo.upsertQuote(data, '', who);
    const check = who => repo.creationStatus(input.idempotencyKey, who);
    assert.equal(await check(outlet), null);
    const first = await create();
    assert.ok(first.status, first.message);
    assert.deepEqual(await check(outlet), first.data);
    for (const field of ['branchId', 'licenseId', 'userId']) {
      assert.equal(await check({ ...outlet, [field]: new ObjectId() }), null);
    }
    assert.equal(await repo.creationStatus('invalid', outlet), null);
    assert.deepEqual((await create()).data, first.data);
    const counter = () => db.collection('counters').findOne({ branch_key: String(outlet.branchId) });
    assert.equal((await counter()).seq, 1);
    const conflict = await create({ ...input, notes: 'changed' });
    assert.equal(conflict.code, 'QUOTE_REQUEST_CONFLICT');
    assert.equal(conflict.number, first.data.quote_id);
    assert.equal((await counter()).seq, 1);
    assert.equal((await create({ ...input, idempotencyKey: '' })).status, false);
    assert.equal((await create(input, { ...outlet, userId: null })).status, false);
    const another = await create(input, { ...outlet, userId: new ObjectId() });
    assert.ok(another.status);
    assert.notEqual(another.data.id, first.data.id);
    const concurrent = { ...input, idempotencyKey: require('node:crypto').randomBytes(16).toString('hex') };
    const pair = await Promise.all([create(concurrent), create(concurrent)]);
    assert.ok(pair.every(r => r.status));
    assert.deepEqual(pair[0].data, pair[1].data);
    assert.equal(await quotes.countDocuments({ branch_id: outlet.branchId }), 3);
    assert.ok((await repo.deleteQuote(first.data.id, outlet)).status);
    assert.equal((await create()).code, 'QUOTE_REQUEST_REMOVED');
    assert.equal(await check(outlet), null);
    assert.equal((await read(new ObjectId(first.data.id))).items, undefined);
  });
  await t.test('legacy quote remains intact and unlocked when checkout cannot prove its currency', async () => {
    const id = await seed({ total: 45 });
    await quotes.updateOne({ _id: id }, { $unset: { currencyCode: '', currencyDigits: '' } });
    const before = await read(id);
    assert.equal(await reserve(id), null);
    assert.deepEqual(await read(id), before);
  });
  await t.test('legacy lost acknowledgement recovers only its already committed sale', async () => {
    const saleId = new ObjectId();
    const id = await seed({ sale_pending: saleId });
    await quotes.updateOne({ _id: id }, { $unset: { currencyCode: '', currencyDigits: '' } });
    assert.equal(await reserve(id), null);
    assert.deepEqual((await read(id)).sale_pending, saleId);
    const sales = db.collection('sales');
    await sales.insertOne({ ...scope, _id: saleId, source_quote_id: id });
    assert.equal(await reserve(id), null);
    assert.equal(await reserve(id), null);
    const recovered = await read(id);
    assert.deepEqual(recovered.converted_sale_id, saleId);
    assert.equal(recovered.currencyCode, undefined);
    assert.equal(await sales.countDocuments({ ...scope, source_quote_id: id }), 1);
  });
  await t.test('a currency switch cannot reserve a quotation at unchanged prices', async () => {
    const id = await seed({ currencyCode: 'KWD', currencyDigits: 3 });
    const lock = (currencyCode, currencyDigits) => checkout.reserve(db, scope, id, null, null,
      { currencyCode, currencyDigits });
    assert.equal(await lock('USD', 3), null);
    assert.equal(await lock('KWD', 2), null);
    assert.ok(!(await read(id)).sale_pending);
    const claim = await lock('KWD', 3);
    assert.ok(claim);
    await claim.release();
  });
  await t.test(
    'one winner, no conflicting invoice, share, close, conversion or delete',
    async () => {
      const id = await seed();
      const claims = (await Promise.all(Array.from({ length: 16 }, () => reserve(id)))).filter(
        Boolean
      );
      assert.equal(claims.length, 1);
      const [claim] = claims;
      for (const [action, data] of [
        ['cancel', {}],
        ['invoice', { invoice_id: new ObjectId() }],
        ['convert', { sale_id: new ObjectId() }],
      ]) {
        assert.equal((await repo.transition(id, action, data, context)).status, false);
      }
      assert.equal((await repo.recordShare(id, { key: 'example' }, context)).status, false);
      assert.equal((await repo.deleteQuote(id, context)).status, false);
      assert.deepEqual((await read(id)).sale_pending, claim.saleId);
      await claim.release();
      const retry = await reserve(id);
      await claim.release();
      assert.deepEqual((await read(id)).sale_pending, retry.saleId);
      await db.collection('sales').insertOne({ ...scope, _id: retry.saleId, source_quote_id: id });
      await retry.finish();
      assert.equal(await reserve(id), null);
      assert.equal(
        (await repo.transition(id, 'convert', { sale_id: retry.saleId }, context)).status,
        true
      );
      assert.equal((await read(id)).sale_pending, undefined);
    }
  );
  await t.test('unknown result stays pending until an exact committed sale is found', async () => {
    const id = await seed({ status: 'accepted' });
    const claim = await reserve(id);
    assert.equal(await reserve(id), null);
    const bill = { _id: claim.saleId, ...scope, source_quote_id: id };
    for (const field of ['branch_id', 'license', 'source_quote_id']) {
      await db
        .collection('sales')
        .replaceOne({ _id: claim.saleId }, { ...bill, [field]: new ObjectId() }, { upsert: true });
      assert.equal(await reserve(id), null);
      assert.equal((await read(id)).status, 'accepted');
    }
    await db.collection('sales').replaceOne({ _id: claim.saleId }, bill);
    assert.equal(await reserve(id), null);
    assert.deepEqual((await read(id)).converted_sale_id, claim.saleId);
    assert.equal((await read(id)).status, 'converted');
  });
  await t.test(
    'reject other branches, closed documents and unlinked earlier conversions',
    async () => {
      for (const fields of [
        { branch_id: new ObjectId() },
        { license: new ObjectId() },
        { status: 'cancelled' },
        { counter_removed: true },
        { invoice_id: new ObjectId() },
        { converted_sale_id: new ObjectId() },
      ]) {
        assert.equal(await reserve(await seed(fields)), null);
      }
      for (const name of ['invoices', 'sales']) {
        const id = await seed();
        await db.collection(name).insertOne({ ...scope, source_quote_id: id });
        assert.equal(await reserve(id), null);
        assert.equal((await read(id)).sale_pending, undefined);
      }
    }
  );
});
