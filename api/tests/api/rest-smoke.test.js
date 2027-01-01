/*
 * The REST API, started for real and asked real questions.
 *
 * Everything else in this suite mocks the database, which is why a unique index
 * could stop a shop creating its second branch without a single test noticing:
 * a mocked collection has no indexes, so the collision it exists to cause is
 * unreproducible. These tests boot the actual server against an actual MongoDB
 * and talk to it over HTTP, which is the only arrangement where a constraint
 * living in the database can fail a build.
 *
 * Skipped, loudly, when no database is configured. A machine without
 * CI_MONGODB_URI runs the rest of the suite and says why these did not run -
 * silently passing would be worse than not having them, because the green tick
 * would mean something it does not.
 *
 * Every run gets its own database, named after the run, and drops it at the
 * end. The cluster is shared and free; two builds must not be able to see each
 * other's rows.
 */

const http = require('http');
const { MongoClient } = require('mongodb');
const { withDatabase, ciDatabaseName, sweepStaleDatabases } = require('./ci-database');

const URI = process.env.CI_MONGODB_URI;
const describeIfDb = URI ? describe : describe.skip;

if (!URI) {
  console.warn(
    '\n  [rest-smoke] skipped: set CI_MONGODB_URI to run these against a real database.\n'
  );
}

/* A database of this run's own, so parallel builds cannot collide. */
const DB_NAME = ciDatabaseName();

const PORT = Number(process.env.CI_API_PORT || 5199);

function request(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method,
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let data = '';
        res.on('data', (d) => {
          data += d;
        });
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch (e) {
            parsed = data;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describeIfDb('the REST API, against a real database', () => {
  let server;
  let client;

  beforeAll(async () => {
    process.env.MONGODB_URI = withDatabase(URI, DB_NAME);
    process.env.PORT = String(PORT);
    process.env.HOST = '127.0.0.1';
    process.env.NODE_ENV = 'test';
    // verify-secrets refuses to boot without these, correctly.
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci-only-jwt-secret-0123456789abcdef';
    process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'ci-only-session-secret-0123456789';
    process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '0123456789abcdef0123456789abcdef';
    process.env.ENCRYPTION_IV = process.env.ENCRYPTION_IV || '0123456789abcdef';

    client = new MongoClient(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 20000,
      runtimeAdapters: { os: require('node:os') },
    });
    await client.connect();

    /* Clear out databases left by runs that were cancelled before their
       teardown could run. Without this the free cluster fills up and every
       later build fails for a reason unrelated to the change. */
    await sweepStaleDatabases(client);

    /*
     * Connect mongoose before the app is required, the way server.js does.
     *
     * Without it the models have no connection, every query throws, and the
     * API key middleware correctly turns that into a 500 - so the first run of
     * this file reported that an invalid key returns 500 rather than 401. The
     * middleware was right. The harness was not yet a server.
     */
    const mongoose = require('mongoose');
    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });

    const app = require('../../app');
    await new Promise((resolve) => {
      server = http.createServer(app).listen(PORT, '127.0.0.1', resolve);
    });
  }, 60000);

  afterAll(async () => {
    if (server) await new Promise((r) => server.close(r));
    try {
      await require('mongoose').disconnect();
    } catch (e) {
      /* already closed */
    }
    if (client) {
      /* Say so when the drop fails. The cluster is a shared free tier with a
         512MB cap, so a leaked database is a real cost - and if this is ever
         silent, CI eventually fails for a reason unrelated to the change that
         broke it. */
      await client
        .db(DB_NAME)
        .dropDatabase()
        .catch((e) => {
          console.warn(`[rest-smoke] could not drop ${DB_NAME}: ${e.message}`);
        });
      await client.close();
    }
    /* BaseModel opens its own client the first time a repository asks for a
       collection, and nothing else closes it. Left open it keeps
       re-authenticating after the suite ends, into a Jest context that no
       longer exists - which is how driver 7's lazy require('crypto') in
       SCRAM-SHA-1 came back as undefined. */
    await require('../../src/models/base.model').closeConnection();
  }, 60000);

  it('reviews the selected GST statement without posting credit or reusing stale evidence', async () => {
    const { ObjectId } = require('mongodb');
    const { SELLER_GSTIN, BUYER_OTHER_STATE_GSTIN } = require('../fixtures/einvoice');
    const db = client.db(DB_NAME),
      license = new ObjectId(),
      branch = new ObjectId(),
      userId = new ObjectId();
    const headers = {
      authorization:
        'Bearer ' +
        require('jsonwebtoken').sign({ id: String(userId) }, process.env.JWT_SECRET, {
          expiresIn: '5m',
        }),
      'x-branch-id': String(branch),
    };
    await db.collection('users').insertOne({
      _id: userId,
      license,
      username: 'gst-synthetic',
      email: 'gst-synthetic@example.test',
      usertype: 'staff',
      branch_access: [{ branch_id: branch }],
      access: { report: { read: true, write: true } },
    });
    await db.collection('branches').insertOne({
      _id: branch,
      license,
      branch_name: 'Synthetic',
      currency_text: 'INR',
      time_zone: 'Asia/Kolkata',
      branch_gstin_number: SELLER_GSTIN,
    });
    const purchase = {
      license,
      branch_id: branch,
      registrationId: SELLER_GSTIN,
      currencyCode: 'INR',
      date: new Date('2026-04-07T12:00Z'),
      receiving_status: 'Received',
      supplier_invoice_date: '2026-04-02',
      supplier_invoice_number: 'A1',
      supplier_gst_number: BUYER_OTHER_STATE_GSTIN,
      total_amount: '118',
      items: [
        {
          item_quantity: '1',
          total_amount: '118',
          tax_amount: '18',
          cgst_tax: '0',
          sgst_tax: '0',
          igst_tax: '18',
          cess_tax: '0',
        },
      ],
    };
    const purchases = db.collection('receivings');
    await purchases.insertOne({ ...purchase, branch_id: new ObjectId() });
    await purchases.insertOne(purchase);
    const url = '/sales/gstPreparation';
    const body = {
      month: '2026-04',
      statement: JSON.stringify({
        data: {
          gstin: SELLER_GSTIN,
          rtnprd: '042026',
          docdata: {
            b2b: [
              {
                ctin: BUYER_OTHER_STATE_GSTIN,
                inv: [
                  {
                    inum: 'A1',
                    dt: '02-04-2026',
                    val: 118,
                    itcavl: 'Y',
                    items: [{ txval: 100, igst: 18, cgst: 0, sgst: 0, cess: 0 }],
                  },
                ],
              },
            ],
          },
        },
      }),
    };
    const read = () => request('POST', url, body, headers);
    expect((await request('POST', url, body)).status).toBe(401);
    const response = await read();
    expect(response.status).toBe(200);
    const { gstr2b, gstr3b } = response.body.data;
    expect(gstr2b.rows).toHaveLength(1);
    expect(gstr2b.rows[0].status).toBe('matched');
    expect(gstr3b.eligibleCredit).toBeNull();
    // The local books are available, but source sync is unverified.
    expect(gstr3b.observedInward).toMatchObject({ net: '100', igst: '18' });
    expect(gstr3b.recordedInward).toEqual({
      net: null,
      cgst: null,
      sgst: null,
      igst: null,
      cess: null,
    });
    body.review = {
      batch: gstr2b.batch,
      key: gstr2b.rows[0].key,
      choice: 'deferred',
      reason: 'Check invoice',
    };
    expect((await read()).body.data.gstr2b.rows[0].decision).toBe('deferred');
    expect(await purchases.findOne({ _id: purchase._id })).toEqual(purchase);
    await purchases.updateOne({ _id: purchase._id }, { $set: { supplier_invoice_number: 'A2' } });
    expect((await read()).status).toBe(409);
    expect(
      (await request('POST', url, body, { ...headers, 'x-branch-id': String(new ObjectId()) }))
        .status
    ).toBe(403);
  }, 30000);

  it('reviews a synthetic B2B invoice offline without changing sale or print evidence', async () => {
    const { ObjectId } = require('mongodb');
    const db = client.db(DB_NAME);
    const license = new ObjectId(),
      branch = new ObjectId(),
      userId = new ObjectId();
    const headers = {
      authorization:
        'Bearer ' +
        require('jsonwebtoken').sign({ id: String(userId) }, process.env.JWT_SECRET, {
          expiresIn: '5m',
        }),
      'x-branch-id': String(branch),
    };
    await db.collection('users').insertOne({
      _id: userId,
      license,
      username: 'offline-invoice-synthetic',
      email: 'offline-invoice-synthetic@example.test',
      usertype: 'staff',
      branch_access: [{ branch_id: branch }],
      access: { report: { read: true, write: true }, sales: { read: true } },
    });

    const f = require('../fixtures/einvoice');
    const seller = f.branch({ _id: branch, license });
    await db.collection('branches').insertOne(seller);
    const sale = f.sale({
      _id: new ObjectId(),
      branch_id: branch,
      license,
      date: new Date(),
      currencyCode: 'INR',
      place_of_supply: 'Tamil Nadu',
      einvoice_seller: require('../../src/services/einvoice/offline').sellerAtIssue(seller),
      customer_pincode: '',
    });
    await db.collection('sales').insertOne(sale);
    const route = '/sales/offlineInvoice';
    const check = async (data) =>
      request(
        'POST',
        route,
        { prepareOffline: true, number: sale.sales_id, windowApplies: true, ...data },
        headers
      );
    expect((await check({ prepareOffline: false })).status).toBe(422);
    expect((await check({ number: 'UNKNOWN' })).status).toBe(404);
    await db.collection('branches').updateOne({ _id: branch }, { $set: { indian_gst: 'gst_off' } });
    const disabled = await check({ number: 'UNKNOWN' });
    expect(disabled.status).toBe(403);
    expect(disabled.body.code).toBe('GST_OFFLINE_UNAVAILABLE');
    await db.collection('branches').updateOne({ _id: branch }, { $set: { indian_gst: 'gst_on' } });
    const preview = await check({});
    expect(preview.status).toBe(200);
    expect(preview.body.data.status).toBe('blocked');
    const confirm = {
      confirm: true,
      revision: preview.body.data.revision,
      corrections: { customer_pincode: '600002' },
    };
    const download = await check(confirm);
    expect(download.body.data.status).toBe('ready');
    expect(JSON.parse(download.body.data.json).ValDtls.TotInvVal).toBe(12325);
    expect((await check(confirm)).body.data.json).toBe(download.body.data.json);
    expect(await db.collection('sales').findOne({ _id: sale._id })).toEqual(sale);
    expect(
      (
        await request(
          'POST',
          route,
          { number: sale.sales_id },
          { ...headers, 'x-branch-id': String(new ObjectId()) }
        )
      ).status
    ).toBe(403);
    await db
      .collection('sales')
      .updateOne({ _id: sale._id }, { $set: { payment_status: 'Cancelled' } });
    expect((await check(confirm)).status).toBe(409);
    for (const pin of ['', '600002']) {
      await db
        .collection('sales')
        .updateOne({ _id: sale._id }, { $set: { customer_pincode: pin } });
      const cancelled = await check({});
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data).toMatchObject({
        status: 'blocked',
        json: null,
        findings: [expect.objectContaining({ field: 'invoice status' })],
      });
      expect(cancelled.body.data).not.toHaveProperty('fields');
    }

    const negative = {
      ...sale,
      _id: new ObjectId(),
      sales_id: 'ROUND-NEG-1',
      customer_pincode: '600002',
      items: [
        f.riceIntra({
          quantity: 1,
          unit_price: 10,
          total: 10.5,
          tax_amount: 0.5,
          cgst_tax: 0.25,
          sgst_tax: 0.25,
        }),
      ],
      sales_sub_total: 10,
      tax: 0.5,
      round_off: -10.51,
      sales_total: -0.01,
    };
    await db.collection('sales').insertOne(negative);
    const blocked = (await check({ number: negative.sales_id })).body.data;
    expect(blocked.status).toBe('blocked');
    expect(blocked.findings).toContainEqual(expect.objectContaining({ code: 'EI-303' }));
    const retry = await check({
      number: negative.sales_id,
      confirm: true,
      revision: blocked.revision,
    });
    expect(retry.body.data).toMatchObject({ status: 'blocked', json: null });
  }, 30000);

  it('prepares, reviews and downloads a scoped synthetic tax report over HTTP', async () => {
    const { ObjectId } = require('mongodb');
    const db = client.db(DB_NAME);
    const license = new ObjectId(),
      branch = new ObjectId(),
      userId = new ObjectId();
    const headers = {
      authorization:
        'Bearer ' +
        require('jsonwebtoken').sign({ id: String(userId) }, process.env.JWT_SECRET, {
          expiresIn: '5m',
        }),
      'x-branch-id': String(branch),
    };
    await db.collection('users').insertOne({
      _id: userId,
      license,
      username: 'tax-synthetic',
      email: 'tax-synthetic@example.test',
      usertype: 'staff',
      branch_access: [{ branch_id: branch }],
      access: { report: { read: true, write: true }, sales: { read: true } },
    });

    await db.collection('branches').insertOne({
      _id: branch,
      license,
      branch_name: 'Synthetic',
      currency_text: 'INR',
      time_zone: 'Asia/Kolkata',
      branch_gstin_number: 'TEST',
    });
    await db.collection('sales').insertOne({
      license,
      branch_id: branch,
      date: new Date('2026-04-01T00:00Z'),
      sale_process: 'Add',
      sales_total: '118.01',
      items: [{ item_quantity: 2, total_amount: '118.01', tax_amount: '18' }],
    });
    const url = '/sales/taxCompliance?from=2026-04-01&through=2026-04-30';
    expect((await request('GET', url)).status).toBe(401);
    const response = await request('GET', url, null, headers);
    expect(response.status).toBe(200);
    const { fingerprint, observedTotals } = response.body.data;
    expect(observedTotals.sales.gross).toBe('118.01');
    const review = await request('POST', url, { action: 'review', fingerprint }, headers);
    expect(review.body.data.review).toBe('needsAttention');
    const job = await request('POST', url, { format: 'xlsx', fingerprint }, headers);
    expect(job.status).toBe(200);
    const link = '/sales/taxCompliance?job=' + job.body.data.id;
    let status;
    for (let i = 0; i < 100; i++) {
      status = (await request('GET', link, null, headers)).body.data;
      if (status.state !== 'preparing') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(status.state).toBe('ready');
    const first = await request('GET', link + '&part=0', null, headers);
    expect(Buffer.from(first.body.data.data, 'base64').subarray(0, 2).toString()).toBe('PK');
    expect(
      (await request('GET', link, null, { ...headers, 'x-branch-id': String(new ObjectId()) }))
        .status
    ).toBe(403);
  }, 30000);

  it('answers at all', async () => {
    const res = await request('GET', '/settings/getJSONCountry');
    expect(res.status).toBe(200);
  });

  it('refuses an unauthenticated request to a protected route', async () => {
    // The whole till depends on this being true, and no mocked test can prove
    // it - the middleware chain only exists once the app is really assembled.
    const res = await request('GET', '/sales');
    expect(res.status).toBe(401);
  });

  it('refuses an invalid API key rather than ignoring it', async () => {
    const res = await request('GET', '/sales', null, { 'x-api-key': 'not-a-real-key' });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).toMatch(/api key/i);
    // Generous, because an unknown key is a round trip to the cluster - which
    // is the point: it proves the key is really looked up rather than waved
    // through on a fast path.
  }, 30000);

  it('enforces the unique index that stopped a shop creating branches', async () => {
    /*
     * The regression this file was written for. A blank customer email is a
     * value, not an absence, so the second one collided with the first and the
     * branch would not save. It cannot be caught with a mock: the constraint
     * lives in MongoDB, not in the code.
     */
    // Keep this deliberate legacy-index fixture separate from startup migrations,
    // which normalize blank emails in the real customers collection asynchronously.
    const customers = client.db(DB_NAME).collection('customers_legacy_index_fixture');
    await customers.createIndex({ email: 1 }, { unique: true, sparse: true });

    await customers.insertOne({ name: 'First', phone: '' });
    await customers.insertOne({ name: 'Second', phone: '' }); // no email: fine

    await customers.insertOne({ name: 'Third', email: '' });
    await expect(customers.insertOne({ name: 'Fourth', email: '' })).rejects.toThrow(/E11000/);
  }, 30000);
});
