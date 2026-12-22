'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Repository = require('../src/repositories/quote.repository');

test('quote details preserve pricing and reject stale or closed documents', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('quote_details');
  t.mock.method(Base, 'getDb', async () => db);
  t.mock.method(Base.prototype, 'initializeDB', async () => db);
  t.mock.method(Base.prototype, 'getCollection', async name => name === 'quotes' ? docs : db.collection(name));
  const branch_id = new ObjectId(), license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userName: 'test', quoteSummary: true };
  const docs = db.collection('quotes');

  const repo = new Repository();
  const _id = new ObjectId(), updated_date = new Date();
  const quote = { _id, updated_date, branch_id, license, status: 'sent',
    pricing_mode: 'markup', show_markup: true, note: 'Old terms', notes: 'Keep me',
    total: 120, bank_details: 'Private', items: [{ item_name: 'Cake', unit_price: 120, qty: 1,
      base_unit_price: 100, markup: { type: 'percent', value: 20 } }] };
  await docs.insertOne(quote);
  for (const [action, status] of [['decline', 'declined'], ['accept', 'accepted']]) {
    assert.equal((await repo.transition(_id, action, {}, ctx)).status, true);
    const decision = await docs.findOne();
    assert.equal(decision.status, status);
    assert.ok(decision[status + '_date'] instanceof Date);
    assert.deepEqual(decision[status + '_date'], decision.updated_date);
    assert.equal(decision.declineed_date, undefined);
    assert.equal((await repo.transition(_id, action, {}, ctx)).status, false);
    assert.deepEqual(await docs.findOne(), decision);
    await docs.replaceOne({}, quote);
  }
  const revisionOf = require('../src/utils/quote-revision');
  const revision = revisionOf(quote);
  assert.equal((await repo.deleteQuote(_id, ctx)).status, false);
  for (const other of [{ branchId: new ObjectId() }, { licenseId: new ObjectId() }]) {
    assert.equal((await repo.deleteQuote(_id, { ...ctx, ...other }, revision)).status, false);
  }
  for (const patch of [{ status: 'accepted' }, { status: 'declined' }, { status: 'cancelled' },
    { status: 'invoiced' }, { status: 'converted' }, { invoice_id: new ObjectId() },
    { converted_sale_id: new ObjectId() }, { total: 118 }]) {
    const locked = { ...quote, ...patch };
    await docs.replaceOne({}, locked);
    assert.equal((await repo.deleteQuote(_id, ctx, revision)).status, false);
    if (!patch.total) assert.equal((await repo.deleteQuote(_id, ctx, revisionOf(locked))).status, false);
    assert.deepEqual(await docs.findOne(), locked);
  }
  await docs.replaceOne({}, quote);
  for (const name of ['invoices', 'sales']) {
    for (const source_quote_id of [_id, String(_id)]) {
      const linked = { branch_id, license, source_quote_id };
      await db.collection(name).insertOne(linked);
      assert.equal((await repo.deleteQuote(_id, ctx, revision)).status, false);
      assert.deepEqual(await docs.findOne(), quote);
      assert.deepEqual(await db.collection(name).findOne(), linked);
      const index = (await db.collection(name).indexes()).find(i => i.name === name + '_source_quote');
      assert.deepEqual(index.key, { source_quote_id: 1 });
      assert.equal(index.sparse, true);
      await db.collection(name).deleteOne({ _id: linked._id });
    }
  }
  for (const status of ['open', 'draft', 'sent']) {
    const current = { ...quote, status };
    await docs.replaceOne({}, current);
    const results = await Promise.all([1, 2].map(() => repo.deleteQuote(_id, ctx, revisionOf(current))));
    assert.equal(results.filter(r => r.status).length, 1);
    assert.equal(await docs.countDocuments(), 0);
    await docs.insertOne(quote);
  }
  const reviewedChoice = { reviewedAt: updated_date.toISOString(), reviewedStatus: 'sent' };
  for (const next of [{ updated_date: new Date(+updated_date + 1) }, { status: 'open' },
    { invoice_id: new ObjectId() }, { converted_sale_id: new ObjectId() }]) {
    const changed = { ...quote, ...next };
    await docs.replaceOne({}, changed);
    for (const decision of ['accept', 'decline', 'cancel']) {
      assert.equal((await repo.transition(_id, decision, reviewedChoice, ctx)).conflict, true);
      assert.equal((await repo.transition(_id, decision, {}, ctx, quote)).conflict, true);
    }
    assert.deepEqual(await docs.findOne(), changed);
  }
  await docs.replaceOne({}, quote);
  const race = await Promise.all(['accept', 'decline', 'cancel'].map(decision =>
    repo.transition(_id, decision, reviewedChoice, ctx)));
  assert.equal(race.filter(result => result.status).length, 1);
  const old = { ...quote, status: 'declined', declineed_date: new Date('2025-01-01') };
  await docs.replaceOne({}, old);
  assert.deepEqual((await repo.getQuote(_id, ctx)).data.declined_date, old.declineed_date);
  assert.deepEqual((await repo.listQuotes({}, { ...ctx, quoteSummary: false })).data[0].declined_date,
    old.declineed_date);
  assert.equal((await repo.listQuotes({}, ctx)).data[0].declined_date, undefined);
  assert.deepEqual(await docs.findOne(), old);
  await docs.updateOne({}, { $set: { declined_date: updated_date } });
  assert.deepEqual((await repo.getQuote(_id, ctx)).data.declined_date, updated_date);
  await docs.replaceOne({}, quote);
  const reviewed = updated_date.toISOString();
  const lineContext = { ...ctx, editPrices: true, allowLines: () => true };
  const changeMode = (values, options = {}) => repo.editLines(_id, { reviewedAt: reviewed, confirm: null, ...values },
    { ...lineContext, editDiscounts: true, quotePricing: true, ...options });
  const hide = { mode: 'markup', show: false };
  const toDiscount = { mode: 'discount', show: false };
  for (const values of [{ ...hide, show: 'false' }, { ...hide, lines: [] }, { mode: 'other', show: false },
    { ...toDiscount, show: true }, { ...hide, total: 1 }]) {
    assert.equal((await changeMode(values)).code, 422);
  }
  assert.equal((await changeMode(hide, { editPrices: false })).code, 403);
  assert.equal((await changeMode(hide, { branchId: new ObjectId() })).code, 409);
  const hidden = (await changeMode(hide)).preview;
  assert.equal(hidden.total, 120);
  assert.equal(hidden.lines[0].base, undefined);
  assert.equal((await changeMode({ ...toDiscount, confirm: hidden.revision })).code, 409);
  assert.deepEqual(await docs.findOne(), quote);
  assert.ok((await changeMode({ ...hide, confirm: hidden.revision })).status);
  const masked = await docs.findOne();
  assert.deepEqual(masked, { ...quote, show_markup: false, updated_date: masked.updated_date, updated_by: ctx.userName });
  assert.equal((await changeMode({ ...hide, confirm: hidden.revision })).code, 409);
  await docs.replaceOne({}, quote);
  const discounted = (await changeMode(toDiscount)).preview;
  assert.equal(discounted.total, 100);
  assert.ok((await changeMode({ ...toDiscount, confirm: discounted.revision })).status);
  const reset = await docs.findOne();
  assert.equal(reset.items[0].unit_price, 100);
  assert.equal(reset.items[0].markup, undefined);
  assert.equal(reset.items[0].base_unit_price, undefined);
  assert.equal(reset.show_markup, false);
  const reduced = { ...reset, updated_date, items: [{ ...reset.items[0], discount: { type: 'amount', value: 10, computed: 10 },
    tax_value: 10, tax_type: 'exclusive', tax_amount: 9, line_total: 99 }],
    discount: { type: 'amount', value: 9, computed: 9 }, subtotal: 99, tax_total: 9,
    charges: [{ name: 'Delivery', type: 'percent', sign: 1, value: 10, computed: 9 }], charges_total: 9, total: 99 };
  await docs.replaceOne({}, reduced);
  assert.equal((await changeMode(hide, { editDiscounts: false })).code, 403);
  const increase = (await changeMode(hide)).preview;
  assert.equal(increase.total, 121);
  assert.equal(increase.tax, 10);
  assert.equal(increase.charges[0].amount, 11);
  assert.equal((await changeMode({ ...hide, show: true, confirm: increase.revision })).code, 409);
  assert.deepEqual(await docs.findOne(), reduced);
  assert.ok((await changeMode({ ...hide, confirm: increase.revision })).status);
  const marked = await docs.findOne();
  assert.equal(marked.items[0].base_unit_price, 100);
  assert.equal(marked.items[0].markup.value, 0);
  assert.equal(marked.items[0].discount, null);
  assert.equal(marked.discount, null);
  assert.equal(marked.total, 121);
  assert.equal(marked.notes, quote.notes);
  await docs.replaceOne({}, quote);
  const line = { qty: 2, description: 'Box', markup: 12.5 };
  const request = { lines: [line], reviewedAt: reviewed, confirm: null };
  const price = (values = {}, options = {}) => repo.editLines(_id, { ...request, ...values },
    { ...lineContext, ...options });
  assert.equal((await price({}, { editPrices: false })).code, 403);
  assert.equal((await price({}, { branchId: new ObjectId() })).code, 409);
  assert.equal((await price({ buyerId: String(new ObjectId()) })).code, 422);
  assert.equal((await price({ invoiceDiscount: { type: 'percent', value: 20 } })).code, 422);
  for (const markup of [-1, '5', 100001, 1.234]) {
    assert.equal((await price({ lines: [{ ...line, markup }] })).code, 422);
  }
  const { preview } = await price();
  assert.equal(preview.total, 225);
  assert.equal(preview.lines[0].price, 112.5);
  assert.equal((await price({ lines: [{ ...line, qty: 4 }], confirm: preview.revision })).code, 409);
  assert.deepEqual(await docs.findOne(), quote);
  const commit = () => price({ confirm: preview.revision });
  assert.deepEqual((await Promise.all([commit(), commit()])).map(r => r.status).sort(), [false, true]);
  const repriced = await docs.findOne();
  assert.equal(repriced.total, 225);
  assert.equal(repriced.items[0].markup.computed, 25);
  assert.equal(repriced.items[0].unit_price, 112.5);
  assert.equal(repriced.items[0].base_unit_price, 100);
  assert.equal(repriced.show_markup, true);
  assert.equal(repriced.bank_details, quote.bank_details);
  assert.equal(repriced.balance, undefined);
  await docs.replaceOne({}, { ...quote, total: 118 });
  assert.equal((await price()).code, 412);
  await docs.replaceOne({}, quote);
  const save = async (values, options = ctx) =>
    (await repo.editDetails(_id, reviewed, values, options)).status;
  for (const invalid of [{ valid_until: '2026-02-29' }, { valid_until: '1/2/26' }, {},
    { total: '1' }, { terms: 13 }, { notes: 'a'.repeat(2001) }, { bank_details: 'override' }]) {
    assert.equal(await save(invalid), false);
  }
  assert.equal(await save({ terms: 'other' }, { ...ctx, branchId: new ObjectId() }), false);
  assert.equal(await save({ terms: 'other' }, { ...ctx, licenseId: new ObjectId() }), false);
  assert.deepEqual(await docs.findOne(), quote);
  for (const locked of [{ status: 'accepted' }, { status: 'declined' }, { status: 'cancelled' },
    { status: 'invoiced' }, { invoice_id: new ObjectId() }, { converted_sale_id: new ObjectId() }]) {
    await docs.replaceOne({}, { ...quote, ...locked });
    assert.equal((await price()).code, 409);
    assert.equal((await changeMode(hide)).code, 409);
    const result = await repo.editDetails(_id, reviewed, { notes: 'late' }, ctx);
    assert.equal(result.status, false);
    assert.match(result.message, locked.status ? /no longer be edited/ : /Review the updated/);
  }
  await docs.replaceOne({}, quote);
  const attempt = () => save({ valid_until: '2028-02-29', terms: '' });
  const results = await Promise.all([attempt(), attempt()]);
  assert.equal(results.filter(Boolean).length, 1);
  const saved = await docs.findOne();
  assert.deepEqual(saved, { ...quote, valid_until: new Date('2028-02-29'), terms: '', note: '',
    updated_date: saved.updated_date, updated_by: ctx.userName });
  assert.ok(saved.updated_date > updated_date);
  const stale = await repo.upsertQuote({ reviewedAt: reviewed,
    items: [{ kind: 'custom', item_name: 'Replacement', qty: 1, unit_price: 3 }] }, _id, ctx);
  assert.equal(stale.conflict, true);
  assert.deepEqual(await docs.findOne(), saved);
  assert.equal((await repo.editDetails(_id, saved.updated_date.toISOString(),
    { valid_until: '', terms: '  Collection  ' }, ctx)).status, true);
  assert.equal((await docs.findOne()).valid_until, null);
  assert.equal((await docs.findOne()).terms, 'Collection');

  const customer_id = new ObjectId();
  await docs.updateOne({}, { $set: { customer_id } });
  const retained = await docs.findOne();
  const edit = async (quoteSection, details, snapshot = retained) =>
    repo.editDetails(_id, snapshot.updated_date.toISOString(), details, { ...ctx, quoteSection });
  for (const [section, changes] of [
    ['contact', { customer_email: 'a@example.test,b@example.test' }],
    ['contact', { customer_phone: 'bad number' }], ['contact', { customer_gstin: 'X'.repeat(21) }],
    ['contact', { customer_id: String(new ObjectId()) }], ['contact', { bank_details: 'other' }],
    ['instructions', { bank_details: 'a'.repeat(501) }], ['instructions', { customer_name: 'other' }],
    ['instructions', { payment_method: 'one\ntwo' }], ['instructions', { valid_until: '' }],
    ['unknown', { terms: 'bad' }], ['classic', { layout: ['items'] }],
  ]) assert.equal((await edit(section, changes)).status, false);
  assert.deepEqual(await docs.findOne(), retained);
  assert.equal(Repository.section({ ...retained, status: 'accepted' }, 'instructions'), null);
  assert.equal(Repository.section({ ...retained, status: 'accepted' }, 'layout'), null);
  const order = ['custom', 'payment', 'notes', 'terms'];
  const blocks = Array.from({ length: 10 }, () => ({ title: 'A'.repeat(80), text: 'B'.repeat(2000) }));
  for (const fields of [{}, { order, total: 0 }, { order: order.slice(1) },
    { order: ['custom', 'payment', 'notes', 'notes'] }, { blocks: [...blocks, blocks[0]] },
    { blocks: [null] }, { blocks: [{ title: ' ', text: '' }] },
    { blocks: [{ title: 'A'.repeat(81), text: '' }] }, { blocks: [{ title: '', text: 'B'.repeat(2001) }] }]) {
    assert.equal((await edit('layout', fields)).status, false);
  }
  assert.deepEqual(await docs.findOne(), retained);
  const writes = await Promise.all([edit('layout', { blocks }), edit('layout', { blocks })]);
  assert.equal(writes.filter(r => r.status).length, 1);
  const full = await docs.findOne();
  assert.deepEqual(full.custom_blocks, blocks);
  assert.equal((await edit('layout', { order })).conflict, true);
  assert.equal((await edit('layout', { order }, full)).status, true);
  const sorted = await docs.findOne();
  assert.deepEqual(sorted.layout, ['billto', 'items', 'charges', ...order]);
  assert.deepEqual(sorted.custom_blocks, blocks);
  assert.equal((await edit('layout', { blocks: [] }, sorted)).status, true);
  assert.deepEqual((await docs.findOne()).custom_blocks, []);
  await docs.replaceOne({}, retained);
  assert.equal(Repository.section(retained, 'instructions').customer_name, undefined);
  assert.equal(Repository.section(retained, 'contact').bank_details, undefined);
  const contact = { customer_phone: '+٩١ ١٢٣٤', customer_email: 'orders@example.test',
    customer_name: 'மலர்', customer_address: 'Market\nChennai', customer_gstin: 'TEST-42' };
  assert.equal((await edit('contact', contact)).status, true);
  const current = await docs.findOne();
  assert.deepEqual(current, { ...retained, ...contact, updated_date: current.updated_date });
  assert.equal((await edit('instructions', { bank_details: 'late' })).conflict, true);
  const instructions = { payment_method: 'Transfer', bank_details: '' };
  assert.equal((await edit('instructions', instructions, current)).status, true);
  const result = await docs.findOne();
  assert.deepEqual(result, { ...current, ...instructions, updated_date: result.updated_date });
  assert.equal(await db.collection('transaction').countDocuments(), 0);
  assert.equal(await db.collection('customers').countDocuments(), 0);
});
