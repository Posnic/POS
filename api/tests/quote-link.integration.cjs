'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../src/models/base.model');

test('two cashiers converting the same quote retain one linked draft', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('conversion');
  const quotes = db.collection('quotes');
  const drafts = db.collection('invoices');
  t.mock.method(BaseModel.prototype, 'initializeDB', async () => db);
  t.mock.method(BaseModel.prototype, 'getCollection', async (name) =>
    name === 'quotes' ? quotes : name === 'invoices' ? drafts : db.collection(name)
  );
  const invoices = require('../src/controllers/invoices.controller');
  const quote = {
    _id: new ObjectId(),
    branch_id: new ObjectId(),
    license: new ObjectId(),
    updated_date: new Date(),
    status: 'open',
    quote_id: 'Q-1',
    items: [{ item_id: new ObjectId(), item_name: 'Rice', qty: 2, unit_price: 10 }],
    subtotal: 20,
    total: 20,
  };
  await quotes.insertOne(quote);
  const convert = async (id = quote._id) => {
    const req = {
      params: { quoteId: String(id) },
      user: {
        license: quote.license,
        branch_id: quote.branch_id,
        access: { sale: { write: true } },
      },
    };
    return invoices.fromQuote(req, {
      status() {
        return this;
      },
      json(body) {
        return body;
      },
    });
  };

  // Interleave after the first cashier reads the quote but before the write.
  const update = quotes.updateOne.bind(quotes);
  let winner;
  t.mock.method(
    quotes,
    'updateOne',
    async (...args) => {
      winner = await convert();
      return update(...args);
    },
    { times: 1 }
  );
  const delayed = await convert();
  assert.equal(winner?.type, 'success', delayed.message);
  assert.equal(delayed.type, 'success');
  assert.equal(delayed.data.id, winner.data.id);
  assert.equal(await drafts.countDocuments(), 1);
  const saved = await quotes.findOne({ _id: quote._id });
  assert.equal(String(saved.invoice_id), winner.data.id);
  assert.equal((await drafts.findOne()).invoice_id, saved.invoice_number);
  const replay = await convert();
  assert.equal(replay.data.existing, true);
  assert.equal(replay.data.id, winner.data.id);
  assert.equal(await drafts.countDocuments(), 1);

  const Repository = require('../src/repositories/invoice.repository');
  const repo = new Repository();
  const ctx = { branchId: quote.branch_id, licenseId: quote.license };
  assert.equal((await repo.deleteInvoice(winner.data.id, ctx)).status, false);
  assert.equal(await drafts.countDocuments(), 1);
  const standalone = { branch_id: quote.branch_id, license: quote.license, status: 'draft' };
  const free = await drafts.insertOne({ ...standalone });
  assert.equal((await repo.deleteInvoice(free.insertedId, ctx)).status, true);

  // Older sales can exist without the reservation or the invoice mirror.
  const legacy = await drafts.insertOne({ ...standalone, paid_amount: 0, updated_date: new Date() });
  await db.collection('sales').insertOne({ branch_id: quote.branch_id, license: quote.license,
    source_invoice_id: legacy.insertedId });
  assert.equal((await repo.transition(legacy.insertedId, 'cancel', {}, ctx)).status, false,
    'unmirrored booking must block cancellation');
  assert.equal((await repo.deleteInvoice(legacy.insertedId, ctx)).status, false);
  const stale = await drafts.findOne({ _id: legacy.insertedId });
  const reviewedAt = stale.updated_date.toISOString();
  assert.equal((await repo.editDetails(legacy.insertedId, {
    reviewedAt, due_date: '', reference: 'Changed', terms: '', notes: '',
  }, ctx)).code, 409);
  assert.equal((await repo.editLines(legacy.insertedId, { reviewedAt, lines: [] }, ctx)).code, 409);
  assert.deepEqual(await drafts.findOne({ _id: legacy.insertedId }), stale);
  for (const pending of [{ pending_receipt: { amount: 1 } }, { paid_amount: 5 }, { issue_pending: new ObjectId() }]) {
    const record = { ...standalone, ...pending, updated_date: stale.updated_date };
    await drafts.insertOne(record);
    assert.equal((await repo.transition(record._id, 'cancel', { reviewedAt }, ctx)).status, false);
    assert.equal((await repo.deleteInvoice(record._id, ctx)).status, false);
    assert.equal((await repo.reserveIssue(record, ctx)).status, false);
    assert.deepEqual(await drafts.findOne({ _id: record._id }), record);
    await drafts.deleteOne({ _id: record._id });
  }
  assert.equal((await drafts.findOne({ _id: legacy.insertedId })).status, 'draft');
  await drafts.deleteOne({ _id: legacy.insertedId });

  // A stale cancellation cannot overwrite another operator's completed issue.
  const racing = await drafts.insertOne({ ...standalone, updated_date: new Date() });
  const write = drafts.updateOne.bind(drafts);
  t.mock.method(drafts, 'updateOne', async (...args) => {
    await write({ _id: racing.insertedId }, { $set: { status: 'unpaid', sale_id: new ObjectId() } });
    return write(...args);
  }, { times: 1 });
  assert.equal((await repo.transition(racing.insertedId, 'cancel', {}, ctx)).status, false);
  assert.equal((await drafts.findOne({ _id: racing.insertedId })).status, 'unpaid');
  assert.equal((await repo.deleteInvoice(racing.insertedId, ctx)).status, false);
  await drafts.deleteOne({ _id: racing.insertedId });

  // An edit before the transition reads the quote must invalidate the draft.
  const edited = new ObjectId();
  await quotes.insertOne({ ...quote, _id: edited, quote_id: 'Q-2' });
  const insert = drafts.insertOne.bind(drafts);
  t.mock.method(
    drafts,
    'insertOne',
    async (...args) => {
      const result = await insert(...args);
      await update(
        { _id: edited },
        {
          $set: {
            updated_date: new Date(quote.updated_date.getTime() + 1000),
            'items.0.unit_price': 12,
            subtotal: 24,
            total: 24,
          },
        }
      );
      return result;
    },
    { times: 1 }
  );
  assert.equal((await convert(edited)).type, 'error');
  assert.equal((await quotes.findOne({ _id: edited })).status, 'open');
  assert.equal(await drafts.countDocuments(), 1);

  // The write reached Mongo but the response did not. Retrying should find
  // the same draft, never a dangling reference to a deleted invoice.
  const interrupted = new ObjectId();
  await quotes.insertOne({ ...quote, _id: interrupted, quote_id: 'Q-3' });
  t.mock.method(
    quotes,
    'updateOne',
    async (...args) => {
      await update(...args);
      throw new Error('simulated lost acknowledgement');
    },
    { times: 1 }
  );
  const lost = await convert(interrupted);
  assert.equal(lost.type, 'error');
  assert.match(lost.message, /check the quote/i);
  const recovered = await convert(interrupted);
  assert.equal(recovered.data.existing, true);
  assert.ok(
    await drafts.findOne({ _id: new ObjectId(recovered.data.id), source_quote_id: interrupted })
  );
  assert.equal(await drafts.countDocuments(), 2);

  const gap = new ObjectId();
  await quotes.insertOne({ ...quote, _id: gap, quote_id: 'Q-4' });
  t.mock.method(quotes, 'updateOne', async () => { throw Error('disconnected'); }, { times: 1 });
  assert.equal((await convert(gap)).type, 'error');
  const orphan = await drafts.findOne({ source_quote_id: gap });
  assert.equal((await convert(gap)).data.id, String(orphan._id));
  assert.equal(await drafts.countDocuments(), 3);
  await drafts.deleteOne({ _id: orphan._id });
  assert.equal((await convert(gap)).type, 'error');

  const changed = new ObjectId();
  await quotes.insertOne({ ...quote, _id: changed, quote_id: 'Q-5' });
  t.mock.method(quotes, 'updateOne', async () => { throw Error('disconnected'); }, { times: 1 });
  assert.equal((await convert(changed)).type, 'error');
  await drafts.updateOne({ source_quote_id: changed }, { $set: { updated_date: new Date(1) } });
  assert.equal((await convert(changed)).type, 'error');
  assert.equal(await drafts.countDocuments({ source_quote_id: changed }), 1);
});
