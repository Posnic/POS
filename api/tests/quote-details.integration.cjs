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
  const reviewed = updated_date.toISOString();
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
