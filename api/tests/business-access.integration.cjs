'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const {
  createBusinessAccess,
  opaque,
  proof,
  hash,
  capabilities,
} = require('../src/services/business-access');
let mongo, db, server, base, passwordHash;
const password = 'Business-test-only-passphrase';
before(async () => {
  const binary = process.env.MONGOMS_SYSTEM_BINARY;
  mongo = await MongoMemoryServer.create({ binary: binary ? { systemBinary: binary } : {} });
  process.env.MONGODB_URI = mongo.getUri('business_test');
  await mongoose.connect(process.env.MONGODB_URI);
  db = mongoose.connection.db;
  await require('../src/services/business-cloud-reports').ensureCloudReportingIndexes(db);
  passwordHash = await bcrypt.hash(password, 4);
  const app = require('express')();
  app.set('trust proxy', 'loopback');
  app.use(require('express').json());
  app.use(
    // lgtm[js/missing-token-validation] Test-only session: csrf.protect below guards ambient login credentials;
    // Business /approve additionally checks its browser-bound nonce and exact Origin, exercised below.
    require('express-session')({
      secret: opaque(),
      resave: false,
      saveUninitialized: false,
      cookie: { secure: true, httpOnly: true, sameSite: 'strict' },
    })
  );
  app.use(require('../src/middleware/csrf').protect);
  app.use((req, _res, next) => {
    req.db = db;
    next();
  });
  delete process.env.POSNIC_OWNER_V1;
  app.use('/api/business/v1', require('../src/routes/business-access.routes'));
  app.get(
    '/pos-only',
    require('express-rate-limit')({ windowMs: 60_000, limit: 50 }),
    require('../src/middleware/auth').protect,
    (_req, res) => res.json({ selling: true })
  );
  app.use((error, _req, res, _next) =>
    res.status(error.statusCode || 500).json({ error: 'unauthorized' })
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await mongoose.disconnect();
  await require('../src/models/base.model').mongoClient?.close();
  if (mongo) await mongo.stop();
});
async function fixture() {
  const license = new ObjectId(),
    branch = {
      _id: new ObjectId(),
      license,
      branch_name: 'Central',
      currency: 'INR',
      time_zone: 'Asia/Kolkata',
    };
  const user = {
    _id: new ObjectId(),
    license,
    activate: true,
    usertype: 'manager',
    username: opaque(),
    password: passwordHash,
    authVersion: 1,
    branch_access: [{ branch_id: branch._id }],
    access: { dashboard: { read: true, financials: true }, item: { read: true } },
  };
  await db.collection('branches').insertOne(branch);
  await db.collection('users').insertOne(user);
  const access = createBusinessAccess(db),
    verifier = opaque();
  const request = await access.request({
    codeChallenge: proof(verifier),
    deviceName: 'Test phone',
  });
  return { license, branch, user, access, verifier, request: request.request };
}
const is = (code) => (error) => error.code === code;
test('device bridge HTTP accepts only an exact, single-use Gateway grant and never a phone credential', async () => {
  const prior = process.env.POSNIC_BUSINESS_DECISIONS;
  process.env.POSNIC_BUSINESS_DECISIONS = '1';
  try {
    const f = await fixture();
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.sales.write': true } });
    const body = {
      branchId: String(f.branch._id),
      requesterId: String(f.user._id),
      requesterAuthVersion: 1,
      request: {
        operationId: opaque(),
        revisionHash: 'a'.repeat(64),
        summary: {
          currency: 'INR',
          currencyDigits: 2,
          beforeDiscountMinor: 10000,
          discountMinor: 2000,
          payableMinor: 8000,
          roundingMinor: 0,
          itemCount: 2,
          reason: 'Regular customer',
        },
      },
    };
    const call = (token, value = body) =>
      fetch(base + '/api/business/v1/device-decisions/create', {
        method: 'POST',
        headers: {
          'x-forwarded-proto': 'https',
          'content-type': 'application/json',
          authorization: 'Bearer ' + token,
        },
        body: JSON.stringify(value),
      });
    assert.equal((await call('pb1_' + opaque())).status, 401);
    const token = 'pbd1_' + opaque();
    await db.collection('business_device_grants').insertOne({
      _id: hash(token),
      protocolVersion: 1,
      tenantDb: db.databaseName,
      action: 'create',
      bodyHash: hash(JSON.stringify(body)),
      device: { deviceId: opaque(), branches: [String(f.branch._id)] },
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 5000),
    });
    assert.equal((await call(token, { ...body, requesterAuthVersion: 2 })).status, 401);
    const response = await call(token);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, 'pending');
    assert.equal((await call(token)).status, 401);
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_DECISIONS;
    else process.env.POSNIC_BUSINESS_DECISIONS = prior;
  }
});
async function approve(f) {
  return f.access.decide(f.request, 'allow', f.user.username, password);
}
async function grant(f) {
  await approve(f);
  return f.access.exchange(f.request, f.verifier);
}

test('Business wording exposes published labels only within current tenant and branch access', async () => {
  const f = await fixture(), other = await fixture();
  const session = await grant(f);
  const { WordingProfiles } = require('../src/services/wording-profiles');
  const service = new WordingProfiles(db.collection('settings'), f.license);
  let state = await service.save({
    name: 'Published shop wording', locale: 'en',
    overrides: { 'posnic.lang_product': 'Shop item' }, expectedRevision: 0,
  }, String(f.user._id));
  state = await service.publish({
    id: state.profiles[0].id, expectedRevision: 1, branches: [String(f.branch._id)],
  }, String(f.user._id), [String(f.branch._id)]);
  await service.save({
    id: state.profiles[0].id, name: 'Private draft', locale: 'en',
    overrides: { 'posnic.lang_product': 'Unpublished secret' }, expectedRevision: 2,
  }, String(f.user._id));
  const call = (query, token = session.token) => fetch(
    base + '/api/business/v1/wording?' + query,
    { headers: { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + token } }
  );
  const query = 'branchId=' + f.branch._id + '&locale=en';
  const response = await call(query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const bundle = await response.json();
  assert.equal(bundle.values.lang_product, 'Shop item');
  assert.equal(bundle.profileName, 'Published shop wording');
  assert.ok(!JSON.stringify(bundle).includes('Unpublished secret'));
  assert.equal((await call('branchId=' + other.branch._id + '&locale=en')).status, 403);
  assert.equal((await call(query + '&license=' + other.license)).status, 400);
  assert.equal((await call('branchId=' + f.branch._id + '&locale=missing')).status, 400);
  assert.equal((await call(query, 'pb1_' + opaque())).status, 401);
  await db.collection('users').updateOne(
    { _id: f.user._id }, { $set: { branch_access: [] } }
  );
  assert.equal((await call(query)).status, 403);
});

test('PKCE exchange is one-use under concurrency, stores only token hashes, and cannot authorize POS', async () => {
  const f = await fixture();
  await assert.rejects(f.access.exchange(f.request, f.verifier), is('authorization_pending'));
  await approve(f);
  await assert.rejects(f.access.exchange(f.request, opaque()), is('request_expired'));
  const outcomes = await Promise.allSettled([
    f.access.exchange(f.request, f.verifier),
    f.access.exchange(f.request, f.verifier),
  ]);
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
  const value = outcomes.find((r) => r.status === 'fulfilled').value;
  assert.match(value.token, /^pb1_[\w-]{43}$/);
  assert.equal(value.context.branches.length, 1);
  assert.ok(!JSON.stringify(value).includes('password'));
  const row = await db.collection('business_sessions').findOne({ tokenHash: hash(value.token) });
  assert.ok(row);
  assert.ok(!JSON.stringify(row).includes(value.token));
  const response = await fetch(base + '/pos-only', {
    headers: { authorization: 'Bearer ' + value.token },
  });
  assert.equal(response.status, 401);
});
test('current branch membership, permission removal, password generation and disabled account are enforced', async () => {
  const f = await fixture(),
    value = await grant(f);
  assert.ok((await f.access.context(value.token)).capabilities.includes('overview.read'));
  await db
    .collection('users')
    .updateOne(
      { _id: f.user._id },
      { $set: { access: { item: { read: true } }, branch_access: [] } }
    );
  const context = await f.access.context(value.token);
  assert.deepEqual(context.branches, []);
  assert.deepEqual(context.capabilities, ['stock.read', 'notifications.self.manage']);
  await db.collection('users').updateOne({ _id: f.user._id }, { $inc: { authVersion: 1 } });
  await assert.rejects(f.access.context(value.token), is('session_revoked'));
  const disabled = await fixture(),
    second = await grant(disabled);
  await db.collection('users').updateOne({ _id: disabled.user._id }, { $set: { activate: false } });
  await assert.rejects(disabled.access.context(second.token), is('session_revoked'));
});
test('branch IDs cannot escape the license and manager role alone grants no financial data', async () => {
  const f = await fixture(),
    foreign = await fixture();
  await db
    .collection('users')
    .updateOne(
      { _id: f.user._id },
      { $set: { branch_access: [{ branch_id: foreign.branch._id }] } }
    );
  await assert.rejects(approve(f), is('access_denied'));
  assert.deepEqual(capabilities({ usertype: 'manager' }), ['notifications.self.manage']);
});
test('denied, expired and permission-revoked consent cannot be exchanged', async () => {
  const f = await fixture();
  await f.access.decide(f.request, 'deny');
  await assert.rejects(f.access.exchange(f.request, f.verifier), is('access_denied'));
  const expired = await fixture();
  await db
    .collection('business_authorizations')
    .updateOne({ _id: hash(expired.request) }, { $set: { expiresAt: new Date(0) } });
  await assert.rejects(approve(expired), is('request_expired'));
  const revoked = await fixture();
  await approve(revoked);
  await db.collection('users').updateOne({ _id: revoked.user._id }, { $inc: { authVersion: 1 } });
  await assert.rejects(
    revoked.access.exchange(revoked.request, revoked.verifier),
    is('session_revoked')
  );
});
test('rotation has one winner, revokes old tokens, preserves absolute expiry and scopes device revocation', async () => {
  const f = await fixture(),
    value = await grant(f);
  const rotations = await Promise.allSettled([
    f.access.rotate(value.token),
    f.access.rotate(value.token),
  ]);
  assert.equal(rotations.filter((r) => r.status === 'fulfilled').length, 1);
  const rotated = rotations.find((r) => r.status === 'fulfilled').value;
  assert.equal(rotated.expiresAt, value.expiresAt);
  await assert.rejects(f.access.context(value.token), is('sign_in_required'));
  const other = await fixture(),
    otherGrant = await grant(other);
  const [device] = await other.access.listSessions(otherGrant.token);
  await f.access.revoke(rotated.token, device.id);
  assert.ok(await other.access.context(otherGrant.token));
  await f.access.revoke(rotated.token);
  await assert.rejects(f.access.context(rotated.token), is('sign_in_required'));
});

test('exchanging and rotating tokens never refreshes the password-verification time', async () => {
  const f = await fixture();
  await approve(f);
  const original = new Date(Date.now() - 120_000);
  await db
    .collection('business_authorizations')
    .updateOne({ _id: hash(f.request) }, { $set: { issuedAt: original } });
  const grant = await f.access.exchange(f.request, f.verifier);
  assert.equal(
    (await f.access.authenticate(grant.token)).session.authenticatedAt.getTime(),
    original.getTime()
  );
  const rotated = await f.access.rotate(grant.token);
  assert.equal(
    (await f.access.authenticate(rotated.token)).session.authenticatedAt.getTime(),
    original.getTime()
  );
  const cloud = await fixture();
  await approve(cloud);
  await db
    .collection('business_authorizations')
    .updateOne({ _id: hash(cloud.request) }, { $set: { authorization: 'cloud-browser' } });
  const cloudGrant = await cloud.access.exchange(cloud.request, cloud.verifier);
  assert.equal((await cloud.access.authenticate(cloudGrant.token)).session.authenticatedAt, null);
});

test('decision routes enforce branch scope, explicit remote permission, limits and verified recent authentication', async () => {
  const prior = process.env.POSNIC_BUSINESS_DECISIONS;
  process.env.POSNIC_BUSINESS_DECISIONS = '1';
  try {
    const f = await fixture(),
      foreign = await fixture();
    await db
      .collection('users')
      .updateMany(
        { _id: { $in: [f.user._id, foreign.user._id] } },
        { $set: { usertype: 'admin' } }
      );
    const session = await grant(f),
      otherSession = await grant(foreign);
    const identity = await f.access.authenticate(session.token);
    const ledger = require('../src/services/business-decision-ledger').createDecisionLedger(db);
    const source = {
      businessId: String(f.license),
      branchId: String(f.branch._id),
      requesterId: String(new ObjectId()),
      deviceId: 'desktop-00000000001',
    };
    const input = {
      operationId: 'operation-' + opaque(),
      revisionHash: 'a'.repeat(64),
      summary: {
        beforeDiscountMinor: 10000,
        discountMinor: 2000,
        payableMinor: 8000,
        roundingMinor: 0,
        currency: 'INR',
        currencyDigits: 2,
        itemCount: 1,
        reason: 'Regular customer',
      },
    };
    const row = await ledger.create(source, input),
      path = '/api/business/v1/decisions/' + row._id;
    const headers = (token) => ({
      'x-forwarded-proto': 'https',
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
    });
    const read = async (url, token = session.token) =>
      fetch(base + url, { headers: headers(token) });
    const write = async (body, token = session.token) =>
      fetch(base + path, { method: 'POST', headers: headers(token), body: JSON.stringify(body) });
    const action = {
      decisionId: 'decision-' + opaque(),
      expectedRevision: 0,
      outcome: 'approved',
      reason: '',
    };
    const listed = await (await read('/api/business/v1/decisions')).json();
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].canDecide, true);
    assert.equal(listed.entries[0].requiresStepUp, false);
    assert.ok(!JSON.stringify(listed).includes(input.revisionHash));
    assert.ok(!JSON.stringify(listed).includes(source.deviceId));
    assert.equal((await read(path, otherSession.token)).status, 404);
    await db
      .collection('business_sessions')
      .updateOne(
        { _id: identity.session._id },
        { $set: { authenticatedAt: new Date(Date.now() - 600_000) } }
      );
    assert.equal((await write(action)).status, 428);
    const rotated = await f.access.rotate(session.token);
    assert.equal((await write(action, rotated.token)).status, 428);
    assert.equal(
      (await write({ ...action, confirmationToken: otherSession.token }, rotated.token)).status,
      409
    );
    const stepVerifier = opaque();
    const stepRequest = await f.access.request({
      codeChallenge: proof(stepVerifier),
      deviceName: 'Confirm decision',
      stepUp: true,
    });
    await f.access.decide(stepRequest.request, 'allow', f.user.username, password);
    const confirmation = await f.access.exchange(stepRequest.request, stepVerifier);
    assert.ok(Date.parse(confirmation.expiresAt) <= Date.now() + 600_000);
    const decided = await write(
      { ...action, confirmationToken: confirmation.token },
      rotated.token
    );
    assert.equal(decided.status, 200);
    assert.equal((await decided.json()).state, 'approved');
    assert.equal(
      (await f.access.authenticate(rotated.token)).session.authenticatedAt.getTime(),
      (await f.access.authenticate(confirmation.token)).session.authenticatedAt.getTime()
    );
    assert.equal(
      (await db.collection('business_decisions').findOne({ _id: row._id })).approverSessionId,
      identity.session._id
    );
    await f.access.revoke(confirmation.token);
    assert.ok(
      !JSON.stringify(await db.collection('business_decisions').findOne({ _id: row._id })).includes(
        confirmation.token
      )
    );
    await db
      .collection('business_sessions')
      .updateOne({ _id: identity.session._id }, { $set: { authenticatedAt: new Date(0) } });
    assert.equal(
      (await write(action, rotated.token)).status,
      200,
      'accepted retry needs no new decision'
    );
    await db.collection('users').updateOne({ _id: f.user._id }, { $set: { branch_access: [] } });
    assert.equal((await read(path, rotated.token)).status, 404);
    const decisionApi = require('../src/services/business-decisions');
    await assert.rejects(
      decisionApi.claimDecision(
        db,
        source,
        String(row._id),
        input.revisionHash,
        'execution-00000001'
      ),
      is('access_denied')
    );
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { branch_access: [{ branch_id: f.branch._id }] } });
    assert.equal(
      (
        await decisionApi.claimDecision(
          db,
          source,
          String(row._id),
          input.revisionHash,
          'execution-00000001'
        )
      ).executionPermit,
      'start',
      'revoking the temporary proof does not revoke the primary session'
    );
    await f.access.revoke(rotated.token);
    assert.equal(
      (
        await decisionApi.claimDecision(
          db,
          source,
          String(row._id),
          input.revisionHash,
          'execution-00000001'
        )
      ).executionPermit,
      'reconcile'
    );
    await assert.rejects(
      decisionApi.claimDecision(
        db,
        source,
        String(row._id),
        input.revisionHash,
        'execution-00000002'
      ),
      is('decision_changed')
    );

    const staff = await fixture();
    await db.collection('users').updateOne(
      { _id: staff.user._id },
      {
        $set: {
          'access.pos': {
            discount_apply: true,
            discount_approve_remote: true,
            discount_max_percent: 10,
          },
        },
      }
    );
    const staffSession = await grant(staff);
    const staffRow = await ledger.create(
      { ...source, businessId: String(staff.license), branchId: String(staff.branch._id) },
      input
    );
    const api = require('../src/services/business-decisions'),
      staffIdentity = await staff.access.authenticate(staffSession.token);
    const limited = await api.readDecision(db, staffIdentity.session._id, String(staffRow._id));
    assert.equal(limited.canDecide, false);
    assert.equal(limited.unavailableReason, 'discount_limit');
    await assert.rejects(
      api.decide(db, staffIdentity.session._id, String(staffRow._id), action),
      is('discount_limit_exceeded')
    );
    await db
      .collection('users')
      .updateOne(
        { _id: staff.user._id },
        { $set: { 'access.pos.discount_approve_remote': false } }
      );
    await assert.rejects(
      api.readDecision(db, staffIdentity.session._id, String(staffRow._id)),
      is('access_denied')
    );
    assert.ok(
      !capabilities({
        usertype: 'manager',
        access: { dashboard: { read: true, financials: true }, pos: { discount_apply: true } },
      }).includes('discounts.approve')
    );
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_DECISIONS;
    else process.env.POSNIC_BUSINESS_DECISIONS = prior;
  }
});
test('browser approval requires HTTPS, same-origin and browser-bound consent before a password is checked', async () => {
  const f = await fixture();
  const origin = base.replace('http:', 'https:');
  const common = { 'x-forwarded-proto': 'https' };
  assert.equal((await fetch(base + '/api/business/v1/discovery')).status, 426);
  const discovery = await (
    await fetch(base + '/api/business/v1/discovery', { headers: common })
  ).json();
  assert.equal(discovery.audience, 'posnic-business');
  assert.equal(discovery.issuer, origin);
  assert.equal(discovery.reporting, 'bounded-summary-v2');
  const page = await fetch(base + '/api/business/v1/authorize?request=' + f.request, {
    headers: common,
  });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes(f.request.slice(-6).toUpperCase()));
  // Exercise the actual approval-page script: only a successful mobile
  // approval opens the fixed app link, and no grant travels in that URL.
  for (const [decision, mobile, ok, expected] of [
    ['allow', true, true, 1],
    ['deny', true, true, 0],
    ['allow', false, true, 0],
    ['allow', true, false, 0],
  ]) {
    const opened = [];
    const form = {
      identifier: { value: 'test' },
      password: { value: 'test-only' },
      addEventListener() {},
    };
    const status = { append() {} };
    const sandbox = {
      document: {
        getElementById: (id) =>
          id === 'consent' ? form : id === 'status' ? status : { addEventListener() {} },
        querySelectorAll: () => [],
        createElement: () => ({}),
      },
      navigator: { userAgent: mobile ? 'Android' : 'Desktop' },
      window: { location: { assign: (url) => opened.push(url) } },
      fetch: async () => ({ ok, status: ok ? 200 : 401 }),
    };
    require('node:vm').runInNewContext(
      html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1],
      sandbox
    );
    await sandbox.decide(decision);
    assert.equal(opened.length, expected);
    if (expected) assert.equal(opened[0], 'com.posnic.business://authorized');
    assert.equal(form.password.value, '');
  }
  const csrf = html.match(/csrf:"([\w-]{43})"/)[1];
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const body = JSON.stringify({
    request: f.request,
    csrf,
    decision: 'allow',
    identifier: f.user.username,
    password,
  });
  const url = base + '/api/business/v1/approve';
  assert.equal(
    (
      await fetch(url, {
        method: 'POST',
        headers: { ...common, cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ ...JSON.parse(body), csrf: opaque() }),
      })
    ).status,
    403
  );
  for (const headers of [
    { ...common, origin },
    { ...common, cookie, origin: 'https://attacker.test' },
  ]) {
    assert.equal(
      (
        await fetch(url, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body,
        })
      ).status,
      403
    );
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...common, cookie, origin, 'content-type': 'application/json' },
    body,
  });
  assert.equal(response.status, 200, await response.clone().text());
  const value = await f.access.exchange(f.request, f.verifier);
  assert.equal(value.context.accountId, String(f.user._id));
});

const reportDay = new Date().toISOString().slice(0, 10);
test('only an owner with branch membership can replace a live reporting publisher; concurrent changes have one winner', async () => {
  const f = await fixture(),
    value = await grant(f),
    branchId = String(f.branch._id);
  const { listPublishers, changePublisher } = require('../src/services/business-publishers');
  await assert.rejects(listPublishers(db, value.context, branchId), is('access_denied'));
  const headers = { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token };
  assert.equal(
    (await fetch(base + '/api/business/v1/reporting/publishers/' + branchId, { headers })).status,
    403
  );
  await db.collection('users').updateOne({ _id: f.user._id }, { $set: { usertype: 'admin' } });
  const owner = await f.access.contextFor({ ...f.user, usertype: 'admin' });
  assert.ok(owner.capabilities.includes('reporting.manage'));
  for (const deviceId of ['till-a', 'till-b'])
    await db.collection('business_reporting_candidates').insertOne({
      _id: branchId + ':' + deviceId,
      license: f.license,
      branchId,
      deviceId,
      name: deviceId,
      lastSeenAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
    });
  assert.equal((await listPublishers(db, owner, branchId)).candidates.length, 2);
  const results = await Promise.allSettled(
    ['till-a', 'till-b'].map((deviceId) =>
      changePublisher(db, owner, branchId, { deviceId, expectedEpoch: 0 })
    )
  );
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const state = await listPublishers(db, owner, branchId),
    current = state.publisher.deviceId;
  assert.equal(state.publisher.epoch, 1);
  await assert.rejects(
    changePublisher(db, owner, branchId, { deviceId: 'unknown', expectedEpoch: 1 }),
    is('desktop_unavailable')
  );
  await assert.rejects(
    changePublisher(db, owner, String(new ObjectId()), { deviceId: current, expectedEpoch: 1 }),
    is('access_denied')
  );
  const next = current === 'till-a' ? 'till-b' : 'till-a';
  await db
    .collection('business_reporting_publishers')
    .updateOne({ _id: branchId }, { $set: { pending: { sequence: 1 } } });
  await assert.rejects(
    changePublisher(db, owner, branchId, { deviceId: next, expectedEpoch: 1 }),
    is('publisher_changed')
  );
  await db
    .collection('business_reporting_publishers')
    .updateOne({ _id: branchId }, { $unset: { pending: '' } });
  await changePublisher(db, owner, branchId, { deviceId: next, expectedEpoch: 1 });
  assert.equal((await listPublishers(db, owner, branchId)).publisher.epoch, 2);
  const audit = await db
    .collection('business_reporting_audit')
    .find({ branchId })
    .sort({ epoch: 1 })
    .toArray();
  assert.equal(audit.length, 2);
  assert.equal(audit[1].fromDeviceId, current);
  assert.equal(audit[1].toDeviceId, next);
  assert.equal(audit[1].accountId, owner.accountId);
});
test('publisher assignment retains its audit event across a write failure and replays it exactly once', async () => {
  const f = await fixture(),
    branchId = String(f.branch._id);
  const owner = await f.access.contextFor({ ...f.user, usertype: 'admin' });
  const { listPublishers, changePublisher } = require('../src/services/business-publishers');
  await db.collection('business_reporting_candidates').insertOne({
    _id: branchId + ':a',
    license: f.license,
    branchId,
    deviceId: 'a',
    name: 'A',
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + 60000),
  });
  const broken = {
    collection(name) {
      return name === 'business_reporting_audit'
        ? {
            updateOne: async () => {
              throw new Error('write interrupted');
            },
          }
        : db.collection(name);
    },
  };
  await assert.rejects(
    changePublisher(broken, owner, branchId, { deviceId: 'a', expectedEpoch: 0 }),
    /write interrupted/
  );
  assert.ok(
    (await db.collection('business_reporting_publishers').findOne({ _id: branchId }))
      .pendingTransition
  );
  await listPublishers(db, owner, branchId);
  await listPublishers(db, owner, branchId);
  assert.equal(await db.collection('business_reporting_audit').countDocuments({ branchId }), 1);
  assert.equal(
    (await db.collection('business_reporting_publishers').findOne({ _id: branchId }))
      .pendingTransition,
    undefined
  );
});
async function prepared(f) {
  const id = String(f.branch._id),
    assignmentId = opaque(),
    at = new Date().toISOString();
  await db.collection('business_reporting_publishers').insertOne({
    _id: id,
    license: f.license,
    assignmentId,
    deviceId: 'desktop-test',
    epoch: 1,
    lastSequence: 1,
  });
  await db.collection('business_prepared_summaries').insertOne({
    _id: id + ':' + reportDay,
    branch_id: f.branch._id,
    license: f.license,
    publisherAssignmentId: assignmentId,
    publisherDeviceId: 'desktop-test',
    publisherEpoch: 1,
    sequence: 1,
    summary: {
      schemaVersion: 2,
      metricDefinitionVersion: 2,
      branchId: id,
      license: String(f.license),
      businessDate: reportDay,
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      currencyDigits: 2,
      billedSalesMinor: 10000,
      refundsMinor: 2500,
      salesAfterReturnsMinor: 7500,
      completedSales: 2,
      preparedAt: at,
      sourceUpdatedAt: at,
      sourceComplete: false,
    },
  });
  return id;
}
test('Business notification routes require their own session and enforce current branch access', async () => {
  const f = await fixture(),
    value = await grant(f),
    branchId = String(f.branch._id);
  const url = base + '/api/business/v1/notifications/preferences/' + branchId;
  assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
  const headers = {
    'x-forwarded-proto': 'https',
    authorization: 'Bearer ' + value.token,
    'content-type': 'application/json',
  };
  assert.equal((await fetch(url, { headers })).status, 200);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      expectedRevision: 0,
      enabled: true,
      time: '23:00',
      locale: 'en',
      quiet: { enabled: false, start: '22:00', end: '07:00' },
    }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).channel, 'inApp');
  assert.deepEqual(await (await fetch(base + '/api/business/v1/inbox', { headers })).json(), {
    entries: [],
    next: null,
  });
  await db.collection('users').updateOne({ _id: f.user._id }, { $set: { branch_access: [] } });
  assert.equal((await fetch(url, { headers })).status, 403);
});
test('push registration is scoped to the authenticated Business session and returns no provider token', async () => {
  const names = [
    'POSNIC_BUSINESS_PUSH_ENABLED',
    'POSNIC_BUSINESS_EXPO_PROJECT_ID',
    'POSNIC_BUSINESS_EXPO_ACCESS_TOKEN',
  ];
  const previous = names.map((name) => process.env[name]);
  const projectId = '11111111-1111-4111-8111-111111111111';
  process.env[names[0]] = '1';
  process.env[names[1]] = projectId;
  process.env[names[2]] = 'fixture-only-no-provider-call';
  try {
    const f = await fixture(),
      value = await grant(f),
      url = base + '/api/business/v1/notifications/device';
    const headers = {
      'x-forwarded-proto': 'https',
      authorization: 'Bearer ' + value.token,
      'content-type': 'application/json',
    };
    assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
    const input = { token: 'ExpoPushToken[abcdefghijk12345]', platform: 'android', projectId };
    assert.equal(
      (
        await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...input, accountId: String(new ObjectId()) }),
        })
      ).status,
      400
    );
    assert.deepEqual(
      await (await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) })).json(),
      { enabled: true }
    );
    assert.deepEqual(await (await fetch(url, { headers })).json(), {
      available: true,
      projectId,
      enabled: true,
    });
    const capability = await (await fetch(url + '?language=1', { headers })).json();
    assert.equal(capability.locale, 'en');
    assert.equal(capability.supportedLanguages.length, 18);
    assert.equal(capability.supportedLanguages.includes('ta'), true);
    assert.equal(JSON.stringify(capability).includes(input.token), false);
    assert.deepEqual(
      await (
        await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...input, locale: 'ta' }),
        })
      ).json(),
      { enabled: true }
    );
    assert.equal((await (await fetch(url + '?language=1', { headers })).json()).locale, 'ta');
    assert.equal(Object.hasOwn(await (await fetch(url, { headers })).json(), 'locale'), false);
    assert.equal(
      (
        await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...input, locale: 'constructor' }),
        })
      ).status,
      400
    );
    assert.deepEqual(await (await fetch(url, { method: 'DELETE', headers })).json(), {
      enabled: false,
    });
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});
test('cloud overview enforces live ACL and shows zero only after querying authoritative sales', async () => {
  const f = await fixture(),
    value = await grant(f),
    id = String(f.branch._id);
  const read = (branchId) =>
    fetch(base + '/api/business/v1/overview?businessDate=' + reportDay + '&branchId=' + branchId, {
      headers: { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token },
    });
  const empty = await read(id);
  assert.equal(empty.status, 200);
  assert.equal((await empty.json()).completedSales, 0);
  await db.collection('sales').insertOne({
    _id: new ObjectId(),
    license: f.branch.license,
    branch_id: f.branch._id,
    sale_process: 'Add',
    payment_status: 'Paid',
    sales_total: 75,
    date: new Date(reportDay + 'T10:00:00Z'),
    updated_date: new Date(),
  });
  const response = await read(id);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.salesAfterReturnsMinor, 7500);
  assert.equal(result.freshness.state, 'partial');
  assert.equal(result.freshness.complete, false);
  assert.equal((await read(String(new ObjectId()))).status, 403);
  await db
    .collection('users')
    .updateOne({ _id: f.user._id }, { $set: { access: { item: { read: true } } } });
  assert.equal((await read(id)).status, 403);
});
test('cloud item reads require live item ACL, one authorized branch and no desktop publisher', async () => {
  const f = await fixture(),
    value = await grant(f),
    id = String(f.branch._id);
  const url = base + '/api/business/v1/items?businessDate=' + reportDay + '&branchId=' + id;
  const headers = { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token };
  assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
  const itemId = String(new ObjectId());
  await db.collection('sales').insertOne({
    _id: new ObjectId(),
    license: f.branch.license,
    branch_id: f.branch._id,
    sale_process: 'Add',
    payment_status: 'Paid',
    sales_total: 75,
    date: new Date(reportDay + 'T10:00:00Z'),
    updated_date: new Date(),
    items: [
      { item_id: itemId, item_name: 'Tea', item_unit: 'cup', item_quantity: 1, total_amount: 75 },
    ],
  });
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const result = await response.json();
  assert.equal(result.itemInsights.state, 'available');
  assert.equal(result.itemInsights.items[0].salesAfterReturnsMinor, 7500);
  assert.equal((await fetch(url + '&branchId=' + String(new ObjectId()), { headers })).status, 400);
  assert.equal((await fetch(url.replace(id, String(new ObjectId())), { headers })).status, 403);
  await db
    .collection('users')
    .updateOne({ _id: f.user._id }, { $set: { 'access.item.read': false } });
  assert.equal((await fetch(url, { headers })).status, 403);
  assert.equal((await fetch(url.replace('/items?', '/overview?'), { headers })).status, 200);
  const discovery = await (
    await fetch(base + '/api/business/v1/discovery?items=1', { headers })
  ).json();
  assert.equal(discovery.itemReporting, 'bounded-items-v1');
  assert.equal(
    Object.hasOwn(
      await (await fetch(base + '/api/business/v1/discovery', { headers })).json(),
      'itemReporting'
    ),
    false
  );
});

test('register-summary HTTP reads negotiate separately and enforce current source and financial access', async () => {
  const f = await fixture(),
    value = await grant(f),
    id = String(f.branch._id);
  const at = Date.now();
  const close = {
    _id: new ObjectId(),
    license: f.branch.license,
    branch_id: f.branch._id,
    register_id: new ObjectId(),
    register_name: 'Counter 1',
    register_status: 'Closed',
    register_opendate: new Date(at - 3 * 3600000),
    register_closedate: new Date(at - 3600000),
  };
  await db.collection('cashregister').insertOne(close);
  await db.collection('sales').insertOne({
    license: f.branch.license,
    branch_id: f.branch._id,
    cashregister_id: String(close._id),
    sale_process: 'Add',
    payment_status: 'Paid',
    sales_total: 50,
    date: new Date(at - 2 * 3600000),
    updated_date: new Date(at - 2 * 3600000),
  });
  const url =
    base + '/api/business/v1/register-summaries?branchId=' + id + '&sessionId=' + close._id;
  const headers = { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token };
  assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
  assert.equal((await fetch(url, { headers })).status, 503);
  const key = id + ':session:' + close._id;
  assert.equal(
    (await db.collection('business_reporting_requests').findOne({ _id: key })).summaryKind,
    'register-session'
  );
  const previous = process.env.POSNIC_DESKTOP;
  process.env.POSNIC_DESKTOP = '1';
  let summary;
  try {
    summary =
      await require('../src/services/business-register-summary').prepareDesktopRegisterSummary(
        db,
        {
          id,
          license: String(f.branch.license),
          currency: 'INR',
          currencyDigits: 2,
          timezone: f.branch.time_zone,
        },
        String(close._id)
      );
  } finally {
    if (previous === undefined) delete process.env.POSNIC_DESKTOP;
    else process.env.POSNIC_DESKTOP = previous;
  }
  const assignmentId = opaque();
  await db.collection('business_reporting_publishers').insertOne({
    _id: id,
    license: f.branch.license,
    assignmentId,
    deviceId: 'desktop',
    epoch: 1,
    lastSequence: 1,
  });
  await db.collection('business_prepared_summaries').insertOne({
    _id: key,
    branch_id: f.branch._id,
    license: f.branch.license,
    publisherAssignmentId: assignmentId,
    publisherDeviceId: 'desktop',
    publisherEpoch: 1,
    sequence: 1,
    receivedAt: new Date(),
    summary,
  });
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const result = await response.json();
  assert.equal(result.salesAfterReturnsMinor, 5000);
  assert.equal(result.freshness.complete, false);
  assert.equal(result.close.sessionId, String(close._id));
  assert.equal((await fetch(url.replace(id, String(new ObjectId())), { headers })).status, 403);
  assert.equal((await fetch(url + '&license=override', { headers })).status, 400);
  const discovery = await (
    await fetch(base + '/api/business/v1/discovery?registerSessions=1', { headers })
  ).json();
  assert.equal(discovery.registerReporting, 'bounded-register-session-v1');
  assert.equal(discovery.registerInbox, 'inbox-register-v1');
  assert.equal(discovery.registerSchedules, 'register-close-v1');
  const preferenceUrl = base + '/api/business/v1/notifications/preferences/' + id;
  const closePreference = {
    expectedRevision: 0,
    enabled: true,
    time: '23:00',
    locale: 'en',
    quiet: { enabled: false, start: '22:00', end: '07:00' },
    mode: 'register-close',
    scheduleVersion: 2,
  };
  const save = await fetch(preferenceUrl + '?scheduleVersion=2', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(closePreference),
  });
  assert.equal(save.status, 200);
  assert.equal((await save.json()).mode, 'register-close');
  assert.equal((await fetch(preferenceUrl, { headers })).status, 409);
  const preference = await (await fetch(preferenceUrl + '?scheduleVersion=2', { headers })).json();
  assert.equal(preference.scheduleVersion, 2);
  assert.equal(preference.nextSendAt, null);
  assert.equal(preference.revision, 1);

  const eventId = new ObjectId();
  await db.collection('business_inbox').insertOne({
    _id: eventId,
    eventKey: opaque(),
    accountId: String(f.user._id),
    license: f.branch.license,
    branchId: id,
    kind: 'register_summary',
    sessionId: String(close._id),
    closeRevision: summary.close.closeRevision,
    close: summary.close,
    summary: { salesAfterReturnsMinor: 999999 },
    businessDate: summary.close.businessDate,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 86400000),
  });
  const inboxUrl = base + '/api/business/v1/inbox';
  assert.equal((await (await fetch(inboxUrl, { headers })).json()).entries.length, 0);
  const inboxResponse = await fetch(inboxUrl + '?registerSessions=1', { headers });
  assert.match(inboxResponse.headers.get('cache-control'), /no-store/);
  const inbox = await inboxResponse.json();
  assert.equal(inbox.entries[0].summary.salesAfterReturnsMinor, 5000);
  assert.equal(inbox.entries[0].sessionId, String(close._id));

  assert.equal(
    Object.hasOwn(
      await (await fetch(base + '/api/business/v1/discovery', { headers })).json(),
      'registerReporting'
    ),
    false
  );
  await db
    .collection('cashregister')
    .updateOne({ _id: close._id }, { $set: { register_status: 'Opened' } });
  assert.equal((await fetch(url, { headers })).status, 404);
  await db
    .collection('users')
    .updateOne({ _id: f.user._id }, { $set: { 'access.dashboard.financials': false } });
  assert.equal((await fetch(url, { headers })).status, 403);
});

test('approval-alert HTTP preferences and background Inbox delivery retain live ACL and legacy negotiation', async () => {
  const prior = process.env.POSNIC_BUSINESS_DECISIONS;
  process.env.POSNIC_BUSINESS_DECISIONS = '1';
  try {
    const f = await fixture();
    await db.collection('users').updateOne(
      { _id: f.user._id },
      {
        $set: {
          'access.pos.discount_approve_remote': true,
          'access.pos.discount_max_percent': 20,
        },
      }
    );
    const value = await grant(f),
      id = String(f.branch._id);
    const url = base + '/api/business/v1/notifications/approvals/' + id;
    const headers = {
      'x-forwarded-proto': 'https',
      authorization: 'Bearer ' + value.token,
      'content-type': 'application/json',
    };
    assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
    assert.equal((await (await fetch(url, { headers })).json()).enabled, false);
    const input = {
      enabled: true,
      expectedRevision: 0,
      quiet: { enabled: false, start: '22:00', end: '07:00' },
    };
    assert.equal(
      (await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) })).status,
      200
    );
    assert.equal(
      (await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) })).status,
      409
    );
    assert.equal((await fetch(url.replace(id, String(new ObjectId())), { headers })).status, 403);
    const request = {
      _id: new ObjectId(),
      license: f.license,
      branchId: id,
      requesterId: String(new ObjectId()),
      state: 'pending',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 300000),
      summary: { beforeDiscountMinor: 10000, discountMinor: 1000 },
    };
    await db.collection('business_decisions').insertOne(request);
    const worker = require('../src/services/business-notification-worker').createNotificationWorker(
      { tenants: () => [{ db }] }
    );
    await worker.tick();
    worker.stop();
    const inboxUrl = base + '/api/business/v1/inbox';
    assert.equal((await (await fetch(inboxUrl, { headers })).json()).entries.length, 0);
    const inbox = await (await fetch(inboxUrl + '?approvals=1', { headers })).json();
    assert.equal(inbox.entries.length, 1);
    assert.equal(inbox.entries[0].requestId, String(request._id));
    const discovery = await (
      await fetch(base + '/api/business/v1/discovery?approvals=1', { headers })
    ).json();
    assert.equal(discovery.approvalAlerts, 'inbox-approval-v1');
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.pos.discount_approve_remote': false } });
    assert.equal((await fetch(url, { headers })).status, 403);
    assert.equal(
      (await (await fetch(inboxUrl + '?approvals=1', { headers })).json()).entries.length,
      0
    );
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_DECISIONS;
    else process.env.POSNIC_BUSINESS_DECISIONS = prior;
  }
});

test('prepared reads reject an in-progress publisher, wrong generation and false completeness', async () => {
  const { readBusinessOverview } = require('../src/services/business-reports');
  const f = await fixture(),
    value = await grant(f),
    id = await prepared(f),
    query = { businessDate: reportDay, branchId: id };
  await db
    .collection('business_reporting_publishers')
    .updateOne({ _id: id }, { $set: { pending: { sequence: 2 } } });
  await assert.rejects(readBusinessOverview(db, value.context, query), is('summary_unavailable'));
  await db
    .collection('business_reporting_publishers')
    .updateOne({ _id: id }, { $unset: { pending: '' } });
  await db
    .collection('business_prepared_summaries')
    .updateOne({ branch_id: f.branch._id }, { $set: { publisherEpoch: 2 } });
  await assert.rejects(readBusinessOverview(db, value.context, query), is('summary_unavailable'));
  await db
    .collection('business_prepared_summaries')
    .updateOne(
      { branch_id: f.branch._id },
      { $set: { publisherEpoch: 1, 'summary.sourceComplete': true } }
    );
  await assert.rejects(readBusinessOverview(db, value.context, query), is('summary_unavailable'));
  await assert.rejects(
    readBusinessOverview(db, value.context, { ...query, branchId: [id, id] }),
    is('invalid_request')
  );
});

test('stock HTTP reads negotiate explicitly and enforce current item ACL without financial permission', async () => {
  const f = await fixture(),
    value = await grant(f),
    branchId = String(f.branch._id);
  const url = base + '/api/business/v1/stock?branchId=' + branchId;
  const headers = { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token };
  assert.equal((await fetch(url)).status, 426);
  assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
  assert.equal((await fetch(url, { headers })).status, 503);
  const request = await db
    .collection('business_reporting_requests')
    .findOne({ _id: branchId + ':stock' });
  assert.equal(request.summaryKind, 'stock');
  assert.equal(request.stockSummaryVersion, 1);
  const at = new Date().toISOString(),
    assignmentId = opaque();
  await db.collection('business_reporting_publishers').insertOne({
    _id: branchId,
    license: f.license,
    assignmentId,
    deviceId: 'stock-desktop',
    epoch: 1,
    lastSequence: 1,
  });
  await db.collection('business_prepared_summaries').insertOne({
    _id: branchId + ':stock',
    branch_id: f.branch._id,
    license: f.license,
    publisherAssignmentId: assignmentId,
    publisherDeviceId: 'stock-desktop',
    publisherEpoch: 1,
    sequence: 1,
    receivedAt: new Date(),
    summary: {
      schemaVersion: 1,
      metricDefinitionVersion: 'stored-stock-v1',
      branchId,
      license: String(f.license),
      observedFrom: at,
      preparedAt: at,
      sourceComplete: false,
      coverage: {
        scannedItems: 1,
        excludedItems: 0,
        verifiedItems: 1,
        unavailableItems: 0,
        reasons: {},
      },
      lowItemCount: 1,
      listTruncated: false,
      lowItems: [
        {
          itemId: String(new ObjectId()),
          name: 'Rice',
          unit: 'kg',
          availableMilli: 125,
          thresholdMilli: 2000,
          thresholdSource: 'item',
          low: true,
        },
      ],
    },
  });
  await db
    .collection('users')
    .updateOne({ _id: f.user._id }, { $set: { 'access.dashboard.financials': false } });
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const result = await response.json();
  assert.equal(result.lowItemCount, 1);
  assert.equal(result.freshness.complete, false);
  assert.equal(result.lowItems[0].unit, 'kg');
  assert.equal((await fetch(url + '&license=override', { headers })).status, 400);
  assert.equal(
    (await fetch(url.replace(branchId, String(new ObjectId())), { headers })).status,
    403
  );
  const discovered = await (
    await fetch(base + '/api/business/v1/discovery?stock=1', { headers })
  ).json();
  assert.equal(discovered.stockReporting, 'bounded-stock-v1');
  const legacy = await (await fetch(base + '/api/business/v1/discovery', { headers })).json();
  assert.equal(Object.hasOwn(legacy, 'stockReporting'), false);
  await db
    .collection('users')
    .updateOne({ _id: f.user._id }, { $set: { 'access.item.read': false } });
  assert.equal((await fetch(url, { headers })).status, 403);
});

test('stock-alert HTTP preferences require dedicated auth and current stock ACL without financial access', async () => {
  const prior = process.env.POSNIC_BUSINESS_STOCK_ALERTS;
  process.env.POSNIC_BUSINESS_STOCK_ALERTS = '1';
  try {
    const f = await fixture();
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.dashboard.financials': false } });
    const value = await grant(f),
      branchId = String(f.branch._id);
    const url = base + '/api/business/v1/notifications/stock/' + branchId;
    const discoveryUrl = base + '/api/business/v1/discovery';
    const discoveryHeaders = { 'x-forwarded-proto': 'https' };
    assert.equal(
      (await (await fetch(discoveryUrl, { headers: discoveryHeaders })).json())
        .stockAlertPreferences,
      undefined
    );
    assert.equal(
      (
        await (
          await fetch(discoveryUrl + '?stockAlertPreferences=1', { headers: discoveryHeaders })
        ).json()
      ).stockAlertPreferences,
      'stock-alert-preferences-v1'
    );
    const headers = {
      'x-forwarded-proto': 'https',
      authorization: 'Bearer ' + value.token,
      'content-type': 'application/json',
    };
    assert.equal((await fetch(url, { headers: { 'x-forwarded-proto': 'https' } })).status, 401);
    assert.equal(
      (await fetch(url, { headers: { authorization: headers.authorization } })).status,
      426
    );
    const read = await fetch(url, { headers });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('cache-control'), 'no-store');
    assert.equal((await read.json()).enabled, false);
    const input = {
      enabled: true,
      expectedRevision: 0,
      minimumIntervalMinutes: 30,
      quiet: { enabled: true, start: '22:00', end: '07:00' },
    };
    assert.equal(
      (await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) })).status,
      200
    );
    assert.equal(
      (await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) })).status,
      409
    );
    assert.equal(
      (await fetch(url.replace(branchId, String(new ObjectId())), { headers })).status,
      403
    );
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.item.read': false } });
    assert.equal((await fetch(url, { headers })).status, 403);
    assert.equal(
      (
        await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...input, expectedRevision: 1 }),
        })
      ).status,
      403
    );
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.item.read': true } });
    process.env.POSNIC_BUSINESS_STOCK_ALERTS = '0';
    assert.equal((await fetch(url, { headers })).status, 404);
    assert.equal(
      (
        await (
          await fetch(discoveryUrl + '?stockAlertPreferences=1', { headers: discoveryHeaders })
        ).json()
      ).stockAlertPreferences,
      undefined
    );
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_STOCK_ALERTS;
    else process.env.POSNIC_BUSINESS_STOCK_ALERTS = prior;
  }
});

test('stock Inbox HTTP negotiates historical entries and enforces dedicated auth and live stock scope', async () => {
  const prior = process.env.POSNIC_BUSINESS_STOCK_ALERTS;
  process.env.POSNIC_BUSINESS_STOCK_ALERTS = '1';
  try {
    const f = await fixture();
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.dashboard.financials': false } });
    const value = await grant(f),
      branchId = String(f.branch._id);
    const headers = {
      'x-forwarded-proto': 'https',
      authorization: 'Bearer ' + value.token,
      'content-type': 'application/json',
    };
    const discoveryUrl = base + '/api/business/v1/discovery';
    assert.equal((await (await fetch(discoveryUrl, { headers })).json()).stockAlerts, undefined);
    assert.equal(
      (await (await fetch(discoveryUrl + '?stockAlerts=1', { headers })).json()).stockAlerts,
      'inbox-stock-v1'
    );
    const preferenceUrl = base + '/api/business/v1/notifications/stock/' + branchId;
    assert.equal(
      (
        await fetch(preferenceUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            enabled: true,
            expectedRevision: 0,
            minimumIntervalMinutes: 15,
            quiet: { enabled: false, start: '22:00', end: '07:00' },
          }),
        })
      ).status,
      200
    );
    const preference = await db
      .collection('business_stock_notification_preferences')
      .findOne({ _id: String(f.user._id) + ':' + branchId });
    const at = new Date(),
      stock = {
        schemaVersion: 1,
        snapshotId: 'a'.repeat(64),
        observedFrom: at.toISOString(),
        preparedAt: at.toISOString(),
        sourceComplete: false,
        coverage: {
          scannedItems: 1,
          excludedItems: 0,
          verifiedItems: 1,
          unavailableItems: 0,
          reasons: {},
        },
        totalLowItemCount: 1,
        newLowItemCount: 1,
        items: [
          {
            itemId: String(new ObjectId()),
            name: 'Rice',
            unit: 'kg',
            availableMilli: 1000,
            thresholdMilli: 2000,
            thresholdSource: 'item',
            low: true,
          },
        ],
        listTruncated: false,
      };
    const event = {
      _id: new ObjectId(),
      eventKey: 'stock-http-' + f.user._id,
      accountId: String(f.user._id),
      license: f.license,
      branchId,
      kind: 'stock_low',
      activationId: preference.activationId,
      stock,
      stockDigest: require('../src/services/business-stock-snapshot-contract').digestOf(stock),
      createdAt: at,
      expiresAt: new Date(at.getTime() + 86400000),
      materializationPending: false,
      pushPending: false,
      summary: null,
    };
    await db.collection('business_inbox').insertOne(event);
    const inboxUrl = base + '/api/business/v1/inbox',
      readUrl = inboxUrl + '/' + event._id + '/read';
    assert.equal(
      (await fetch(inboxUrl + '?stockAlerts=1', { headers: { 'x-forwarded-proto': 'https' } }))
        .status,
      401
    );
    assert.equal(
      (
        await fetch(inboxUrl + '?stockAlerts=1', {
          headers: { authorization: headers.authorization },
        })
      ).status,
      426
    );
    assert.equal((await (await fetch(inboxUrl, { headers })).json()).entries.length, 0);
    const response = await fetch(inboxUrl + '?stockAlerts=1', { headers });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const inbox = await response.json();
    assert.equal(inbox.entries.length, 1);
    assert.deepEqual(inbox.entries[0].stock, stock);
    assert.equal((await fetch(readUrl, { method: 'POST', headers })).status, 200);
    await db
      .collection('users')
      .updateOne({ _id: f.user._id }, { $set: { 'access.item.read': false } });
    assert.equal(
      (await (await fetch(inboxUrl + '?stockAlerts=1', { headers })).json()).entries.length,
      0
    );
    assert.equal((await fetch(readUrl, { method: 'POST', headers })).status, 403);
    process.env.POSNIC_BUSINESS_STOCK_ALERTS = '0';
    assert.equal(
      (await (await fetch(discoveryUrl + '?stockAlerts=1', { headers })).json()).stockAlerts,
      undefined
    );
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_STOCK_ALERTS;
    else process.env.POSNIC_BUSINESS_STOCK_ALERTS = prior;
  }
});
test('approval reads recheck revocation, branch scope and discount policy after requester-name resolution', async () => {
  const prior = process.env.POSNIC_BUSINESS_DECISIONS;
  process.env.POSNIC_BUSINESS_DECISIONS = '1';
  try {
    for (const mode of ['list', 'detail']) {
      for (const change of ['revoke', 'branch', 'policy']) {
        const f = await fixture();
        await db.collection('users').updateOne(
          { _id: f.user._id },
          {
            $set: {
              'access.pos': {
                discount_apply: true,
                discount_approve_remote: true,
                discount_max_percent: 50,
              },
            },
          }
        );
        const session = await grant(f);
        const identity = await f.access.authenticate(session.token);
        const row = await require('../src/services/business-decision-ledger')
          .createDecisionLedger(db)
          .create(
            {
              businessId: String(f.license),
              branchId: String(f.branch._id),
              requesterId: String(new ObjectId()),
              deviceId: 'desktop-00000000001',
            },
            {
              operationId: 'read-race-operation-01',
              revisionHash: 'a'.repeat(64),
              summary: {
                currency: 'INR',
                currencyDigits: 2,
                beforeDiscountMinor: 10000,
                discountMinor: 2000,
                payableMinor: 8000,
                roundingMinor: 0,
                itemCount: 1,
                reason: 'Read race regression',
              },
            }
          );
        let changed = false;
        const raced = {
          collection(name) {
            const collection = db.collection(name);
            if (name !== 'users') return collection;
            return new Proxy(collection, {
              get(target, key) {
                if (key !== 'find') {
                  const value = target[key];
                  return typeof value === 'function' ? value.bind(target) : value;
                }
                return (filter, options) => {
                  const cursor = target.find(filter, options);
                  if (options?.projection?.firstname === 1) {
                    const toArray = cursor.toArray.bind(cursor);
                    cursor.toArray = async () => {
                      const rows = await toArray();
                      if (!changed) {
                        changed = true;
                        if (change === 'revoke') await f.access.revoke(session.token);
                        else
                          await db.collection('users').updateOne(
                            { _id: f.user._id },
                            {
                              $set:
                                change === 'branch'
                                  ? { branch_access: [] }
                                  : { 'access.pos.discount_max_percent': 10 },
                            }
                          );
                      }
                      return rows;
                    };
                  }
                  return cursor;
                };
              },
            });
          },
        };
        const api = require('../src/services/business-decisions');
        const read = () =>
          mode === 'list'
            ? api.listDecisions(raced, identity.session._id, { branchId: String(f.branch._id) })
            : api.readDecision(raced, identity.session._id, String(row._id));
        if (change === 'policy') {
          const result = await read();
          const entry = mode === 'list' ? result.entries[0] : result;
          assert.equal(entry.canDecide, false);
          assert.equal(entry.unavailableReason, 'discount_limit');
        } else
          await assert.rejects(read(), {
            code: change === 'revoke' ? 'sign_in_required' : 'access_denied',
          });
        assert.equal(changed, true, 'the authority change happened after data/name lookup');
        const saved = await db.collection('business_decisions').findOne({ _id: row._id });
        assert.equal(saved.state, 'pending');
        assert.equal(saved.revision, 0);
      }
    }
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_DECISIONS;
    else process.env.POSNIC_BUSINESS_DECISIONS = prior;
  }
});
test('approval writes recheck primary authority after the ledger lookup and leave rejected requests pending', async () => {
  const prior = process.env.POSNIC_BUSINESS_DECISIONS;
  process.env.POSNIC_BUSINESS_DECISIONS = '1';
  try {
    for (const change of ['revoke', 'branch', 'policy', 'confirmation', 'unchanged']) {
      const f = await fixture();
      await db.collection('users').updateOne(
        { _id: f.user._id },
        {
          $set: {
            'access.pos': {
              discount_apply: true,
              discount_approve_remote: true,
              discount_max_percent: 50,
            },
          },
        }
      );
      const session = await grant(f);
      const identity = await f.access.authenticate(session.token);
      let confirmation;
      if (change === 'confirmation') {
        await db.collection('business_sessions').updateOne(
          { _id: identity.session._id },
          {
            $set: { authenticatedAt: new Date(Date.now() - 6 * 60_000) },
          }
        );
        const verifier = opaque();
        const request = await f.access.request({
          codeChallenge: proof(verifier),
          deviceName: 'Test confirmation',
          stepUp: true,
        });
        confirmation = await grant({ ...f, request: request.request, verifier });
      }
      const row = await require('../src/services/business-decision-ledger')
        .createDecisionLedger(db)
        .create(
          {
            businessId: String(f.license),
            branchId: String(f.branch._id),
            requesterId: String(new ObjectId()),
            deviceId: 'desktop-00000000001',
          },
          {
            operationId: 'write-race-operation-01',
            revisionHash: 'a'.repeat(64),
            summary: {
              currency: 'INR',
              currencyDigits: 2,
              beforeDiscountMinor: 10000,
              discountMinor: 2000,
              payableMinor: 8000,
              roundingMinor: 0,
              itemCount: 1,
              reason: 'Write race regression',
            },
          }
        );
      let reads = 0;
      const raced = {
        collection(name) {
          const collection = db.collection(name);
          if (name !== 'business_decisions') return collection;
          return new Proxy(collection, {
            get(target, key) {
              if (key !== 'findOne') {
                const value = target[key];
                return typeof value === 'function' ? value.bind(target) : value;
              }
              return async (...args) => {
                const value = await target.findOne(...args);
                if (++reads === 2) {
                  if (change === 'revoke') await f.access.revoke(session.token);
                  if (change === 'confirmation') await f.access.revoke(confirmation.token);
                  if (change === 'branch' || change === 'policy')
                    await db.collection('users').updateOne(
                      { _id: f.user._id },
                      {
                        $set:
                          change === 'branch'
                            ? { branch_access: [] }
                            : { 'access.pos.discount_max_percent': 10 },
                      }
                    );
                }
                return value;
              };
            },
          });
        },
      };
      const action = () =>
        require('../src/services/business-decisions').decide(
          raced,
          identity.session._id,
          String(row._id),
          {
            decisionId: 'write-race-decision-01',
            ...(confirmation ? { confirmationToken: confirmation.token } : {}),
            expectedRevision: 0,
            outcome: 'approved',
            reason: '',
          }
        );
      if (change === 'unchanged') assert.equal((await action()).state, 'approved');
      else
        await assert.rejects(action(), {
          code: {
            revoke: 'sign_in_required',
            branch: 'access_denied',
            policy: 'discount_limit_exceeded',
            confirmation: 'step_up_required',
          }[change],
        });
      assert.equal(reads, 2);
      const saved = await db.collection('business_decisions').findOne({ _id: row._id });
      assert.equal(saved.state, change === 'unchanged' ? 'approved' : 'pending');
      assert.equal(saved.revision, change === 'unchanged' ? 1 : 0);
    }
  } finally {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_DECISIONS;
    else process.env.POSNIC_BUSINESS_DECISIONS = prior;
  }
});

test('customer sales isolate branch, audience, pages, walk-ins and refund dates', async (t) => {
  const previous = process.env.POSNIC_BUSINESS_CUSTOMER_SALES;
  t.after(() => {
    if (previous === undefined) delete process.env.POSNIC_BUSINESS_CUSTOMER_SALES;
    else process.env.POSNIC_BUSINESS_CUSTOMER_SALES = previous;
  });
  delete process.env.POSNIC_BUSINESS_CUSTOMER_SALES;
  const f = await fixture(),
    walk = new ObjectId(),
    branchId = String(f.branch._id);
  const update = (values) =>
    db.collection('users').updateOne({ _id: f.user._id }, { $set: values });
  await update({ usertype: 'admin', 'access.customer.read': true });
  await db
    .collection('branches')
    .updateOne({ _id: f.branch._id }, { $set: { default_customer: walk } });
  const value = await grant(f);
  const headers = { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token };
  const get = async (path, status = 200) => {
    const response = await fetch(base + '/api/business/v1/' + path, { headers });
    const body = await response.json();
    assert.equal(response.status, status, body.error || path);
    return body;
  };
  const discover = 'discovery?insights=1&customers=1';
  const report = 'insights?branchId=' + branchId + '&from=2026-10-05&to=2026-10-05';
  const url = report + '&customers=1';
  assert.equal((await get(discover + '&customerItems=1')).customerItemPaging, undefined);
  assert.equal((await get(discover)).customerReporting, undefined);
  await get(url, 404);
  process.env.POSNIC_BUSINESS_CUSTOMER_SALES = '1';
  assert.equal((await get(discover)).customerReporting, 'customer-sales-v1');
  assert.equal((await get(discover)).customerItemPaging, undefined);
  assert.equal((await get(discover + '&customerItems=1')).customerItemPaging, 'customer-items-v1');
  for (const path of ['discovery?insights=1', 'discovery?customers=1'])
    assert.equal((await get(path)).customerReporting, undefined);
  assert.doesNotMatch(JSON.stringify(await get('context')), /customerRead|defaultCustomerId/);
  const scope = { license: f.license, branch_id: f.branch._id };
  const people = Array.from({ length: 21 }, () => ({
    ...scope,
    _id: new ObjectId(),
    name: 'Synthetic',
    phone: 'DO-NOT-SEND',
    email: 'DO-NOT-SEND',
  }));
  people[0].name = 'DO-NOT-SEND@example.invalid';
  await db.collection('customers').insertMany(people);
  const item = {
    item_id: 'cccccccccccccccccccccccc',
    item_name: 'Tea',
    item_unit: 'plate',
    item_quantity: 1,
    total_amount: 500,
  };
  const sale = {
    ...scope,
    customer_name: 'DO-NOT-SEND',
    sale_process: 'Add',
    payment_status: 'Paid',
    date: new Date('2026-10-05T06:00:00Z'),
    sales_total: 500,
    items_return_total: 0,
    created_by: 'Test',
    payment_mode: 'Cash',
    items: [item],
  };
  const sales = people.map((c) => ({ ...sale, customer_id: c._id }));
  sales[0]._id = new ObjectId();
  sales[0].business_item_origin = require('../src/services/business-item-origin').originalItemFacts(
    sales[0],
    sale.date
  );
  sales[0].items_return_total = 500;
  sales[0].items_return = [
    {
      returnArray: {
        returnObjId: new ObjectId(),
        returnDate: new Date('2026-10-06T06:00:00Z'),
        itemsTotalAmount: 500,
        returnValue: [item],
      },
    },
  ];
  await db
    .collection('sales')
    .insertMany([
      ...sales,
      { ...sale, customer_id: String(walk) },
      { ...sale },
      { ...sale, branch_id: new ObjectId() },
      { ...sale, license: new ObjectId() },
      { ...sale, sale_process: 'Draft' },
    ]);
  assert.equal((await get(report)).customers, undefined);
  const first = await get(url),
    page = first.customers;
  assert.doesNotMatch(JSON.stringify(first), /DO-NOT-SEND/);
  assert.equal(page.customerCount, 21);
  assert.equal(page.rows.length, 20);
  assert.equal(page.walkIn.id, 'walk-in');
  assert.equal(page.walkIn.bills, 2);
  assert.equal(page.walkIn.salesAfterReturnsMinor, 100000);
  assert.equal(page.walkIn.items[0].quantities[0].soldMilli, 2000);
  const next = (await get(url + '&customerOffset=20')).customers;
  assert.equal(next.rows.length, 1);
  const rows = page.rows.concat(next.rows);
  assert.deepEqual(
    rows.map((x) => x.id),
    people.map((c) => String(c._id)).sort()
  );
  assert.equal(rows[0].name, 'Customer');
  assert.ok(
    rows.every(
      (x) =>
        x.billedSalesMinor === 50000 && x.itemCount === 1 && x.items[0].billedSalesMinor === 50000
    )
  );
  const refunds = (await get(url.replaceAll('10-05', '10-06'))).customers;
  assert.equal(refunds.walkIn, null);
  assert.equal(refunds.rows[0].bills, 0);
  assert.equal(refunds.rows[0].refundsMinor, 50000);
  assert.equal(refunds.rows[0].salesAfterReturnsMinor, -50000);
  assert.equal(refunds.rows[0].items[0].quantities[0].returnedMilli, 1000);
  await get(url.replace(branchId, String(new ObjectId())), 403);
  await get(url + '&customerOffset=1', 400);
  const many = Array.from({ length: 21 }, () => ({ ...item, item_id: String(new ObjectId()) }));
  const extra = await db.collection('sales').insertOne({
    ...sale,
    customer_id: people[1]._id,
    date: new Date('2026-10-07T06:00:00Z'),
    items: many,
    sales_total: 10500,
  });
  const large = (await get(url.replaceAll('10-05', '10-07'))).customers.rows[0];
  assert.equal(large.itemCount, 21);
  assert.equal(large.items.length, 20);
  assert.equal(large.billedSalesMinor, 1050000);
  const moreUrl = url.replaceAll('10-05', '10-07') + '&customerItemOffset=20';
  const more = (await get(moreUrl)).customers;
  assert.equal(more.itemOffset, 20);
  const last = more.rows[0];
  assert.equal(last.items.length, 1);
  assert.deepEqual({ ...last, items: [] }, { ...large, items: [] });
  assert.deepEqual(
    [...large.items, ...last.items].map((i) => i.itemId),
    many.map((i) => i.item_id).sort()
  );
  assert.equal(page.itemOffset, undefined);
  const tail = (await get(url + '&customerOffset=20&customerItemOffset=20')).customers;
  assert.equal(tail.rows.length, 1);
  assert.equal(tail.rows[0].items.length, 0);
  assert.equal(tail.walkIn.items.length, 0);
  await db.collection('sales').deleteOne({ _id: extra.insertedId });
  await db.collection('sales').updateOne(
    { _id: sales[0]._id },
    { $unset: { business_item_origin: '' } }
  );
  await get(url, 503);
  await db.collection('sales').updateOne(
    { _id: sales[0]._id },
    { $set: { business_item_origin: sales[0].business_item_origin } }
  );
  await get(report + '&customerOffset=20', 400);
  await db
    .collection('customers')
    .updateOne({ _id: people[0]._id }, { $set: { branch_id: new ObjectId() } });
  await get(url, 503);
  await update({ 'access.customer.read': false });
  await get(url, 403);
  await update({ 'access.customer.read': true, 'access.item.read': false });
  await get(url, 403);
  await update({ 'access.item.read': true, usertype: 'manager' });
  await get(url, 403);
});

test('receipts opt-in, tied dates, branch restrictions, details and returned stock', async (t) => {
  const flags = ['POSNIC_BUSINESS_RECEIPT_FACTS', 'POSNIC_BUSINESS_CUSTOMER_SALES'];
  for (const key of flags) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const prior = process.env.POSNIC_BUSINESS_RECEIPTS;
  t.after(() => {
    if (prior === undefined) delete process.env.POSNIC_BUSINESS_RECEIPTS;
    else process.env.POSNIC_BUSINESS_RECEIPTS = prior;
  });
  delete process.env.POSNIC_BUSINESS_RECEIPTS;
  const f = await fixture(),
    branchId = String(f.branch._id);
  await db.collection('users').updateOne({ _id: f.user._id }, { $set: { usertype: 'admin' } });
  const value = await grant(f);
  const headers = { 'x-forwarded-proto': 'https', authorization: 'Bearer ' + value.token };
  async function get(path, status = 200) {
    const response = await fetch(base + '/api/business/v1/' + path, { headers });
    const body = await response.json();
    assert.equal(response.status, status, body.error || path);
    return body;
  }
  const url = 'sales?branchId=' + branchId + '&period=all',
    discovery = 'discovery?insights=1&sales=1';
  assert.equal((await get(discovery)).salesReporting, undefined);
  await get(url, 404);
  process.env.POSNIC_BUSINESS_RECEIPTS = '1';
  assert.equal((await get(discovery)).salesReporting, 'receipt-history-v1');
  const item = {
    item_id: 'cccccccccccccccccccccccc',
    item_name: 'Tea',
    item_unit: 'plate',
    item_quantity: 1,
    total_amount: 500,
  };
  const sale = {
    license: f.license,
    branch_id: f.branch._id,
    sale_process: 'Add',
    sales_total: 500,
    payment_status: 'Paid',
    date: new Date('2026-10-05T06:00:00Z'),
    payment_mode: 'Cash',
    items: [item],
    customer_name: 'DO-NOT-SEND',
  };
  const foreign = new ObjectId(),
    rows = Array.from({ length: 53 }, (_, i) => ({
      ...sale,
      _id: new ObjectId(),
      sales_id: 'S' + i,
      date: i % 2 ? sale.date : sale.date.toISOString(),
    }));
  await db
    .collection('sales')
    .insertMany([
      ...rows,
      { ...sale, training: true },
      { ...sale, sale_process: 'Hold' },
      { ...sale, _id: foreign, branch_id: new ObjectId() },
      { ...sale, license: new ObjectId() },
    ]);
  const first = await get(url);
  assert.equal(first.rows.length, 20);
  assert.doesNotMatch(JSON.stringify(first), /DO-NOT-SEND/);
  await db.collection('sales').insertOne({ ...sale, sales_id: 'new' });
  const second = await get(url + '&cursor=' + first.nextCursor);
  const third = await get(url + '&cursor=' + second.nextCursor);
  assert.equal(third.nextCursor, null);
  assert.deepEqual(
    [...first.rows, ...second.rows, ...third.rows].map((x) => x.id),
    rows.map((x) => String(x._id)).reverse()
  );
  await get(url + '&cursor=bad', 400);
  const range = '?branchId=' + branchId + '&from=2026-10-05&to=2026-10-05';
  await get('sales' + range + '&cursor=' + first.nextCursor, 400);
  await get('sales/' + foreign + range, 404);
  await get('sales?period=all&branchId=' + new ObjectId(), 403);
  const detail = await get('sales/' + rows[0]._id + range);
  assert.equal(detail.items[0].name, 'Tea');
  assert.equal(detail.payments.receivedMinor, 50000);
  assert.equal(detail.facts, undefined);
  // Exercise additional variants through the same service and context builder.
  // This suite shares one HTTP client budget across all authenticated tests.
  const { readReceipts, receiptContext } = require('../src/services/business-receipts');
  const read = async (params = {}, id = String(rows[0]._id)) => {
    const user = await db.collection('users').findOne({ _id: f.user._id });
    const query = { branchId, from: '2026-10-05', to: '2026-10-05', receiptFacts: '1', ...params };
    return readReceipts(db, await receiptContext(f.access, user, query, id), query, id);
  };
  await assert.rejects(read(), { status: 404 });
  process.env.POSNIC_BUSINESS_RECEIPT_FACTS = '1';
  assert.equal((await get(discovery)).receiptFacts, undefined);
  assert.equal((await get(discovery + '&receiptFacts=1')).receiptFacts, 'receipt-facts-v1');
  await assert.rejects(read({}, null), { status: 400 });
  await assert.rejects(read({ orders: 'only' }), { status: 400 });
  await assert.rejects(read({}, String(foreign)), { status: 404 });
  const customer_id = new ObjectId();
  await db
    .collection('customers')
    .insertOne({
      _id: customer_id,
      license: f.license,
      branch_id: f.branch._id,
      name: 'Sample buyer',
      email: 'DO-NOT-SEND',
    });
  const change = (fields) =>
    db.collection('sales').updateOne({ _id: rows[0]._id }, { $set: fields });
  await change({
    customer_id,
    user_name: 'Sample staff',
    'items.0.item_price': 450,
    'items.0.tax_amount': 50,
  });
  assert.equal((await read()).facts.customer, null);
  process.env.POSNIC_BUSINESS_CUSTOMER_SALES = '1';
  const enriched = await read();
  assert.deepEqual(enriched.facts, {
    customer: 'Sample buyer',
    staff: 'Sample staff',
    lines: [{ name: 'Tea', unit: 'plate', quantity: '1', unitPriceMinor: 45000, taxMinor: 5000 }],
  });
  assert.doesNotMatch(JSON.stringify(enriched), /DO-NOT-SEND/);
  const permissions = (fields) =>
    db.collection('users').updateOne({ _id: f.user._id }, { $set: fields });
  await permissions({ 'access.customer.read': false });
  assert.equal((await read()).facts.customer, null);
  await permissions({ 'access.customer.read': true, 'access.item.read': false });
  const denied = (await read()).facts;
  assert.equal((await read({ receiptFacts: undefined })).items, null);
  assert.equal(denied.customer, null);
  assert.equal(denied.lines, null);
  await permissions({ 'access.item.read': true });
  assert.equal((await read({ receiptFacts: undefined })).facts, undefined);
  await change({
    'items.0.unit_price': 499,
    'items.0.tax_amount': null,
    user_name: 'private@example.invalid',
  });
  const ambiguous = (await read()).facts;
  assert.equal(ambiguous.lines[0].unitPriceMinor, null);
  assert.equal(ambiguous.lines[0].taxMinor, null);
  assert.equal(ambiguous.staff, null);
  await db
    .collection('customers')
    .updateOne({ _id: customer_id }, { $set: { branch_id: new ObjectId() } });
  assert.equal((await read()).facts.customer, null);
  await change({ customer_id: null });
  assert.equal((await read()).facts.customer, 'Walk-in');
  const original = require('../src/services/business-item-origin').originalItemFacts(
    rows[0],
    sale.date
  );
  await db
    .collection('sales')
    .updateOne(
      { _id: rows[0]._id },
      {
        $set: {
          business_item_origin: original,
          items_return_total: 500,
          items_return: [
            {
              returnArray: {
                returnObjId: new ObjectId(),
                returnDate: new Date('2026-10-06T06:00:00Z'),
                itemsTotalAmount: 500,
                returnValue: [item],
              },
            },
          ],
        },
      }
    );
  const returned = await get('sales/' + rows[0]._id + range);
  assert.equal(returned.receipt.refundsMinor, 50000);
  assert.equal((await read()).facts.lines, null);
  assert.equal(returned.salesAfterReturnsMinor, 0);
  assert.equal(returned.items[0].quantities[0].returnedMilli, 1000);
  const large = await db
    .collection('sales')
    .insertOne({
      ...sale,
      sales_total: 10500,
      items: Array.from({ length: 21 }, () => ({ ...item, item_id: String(new ObjectId()) })),
    });
  assert.equal((await get('sales/' + large.insertedId + range)).items.length, 21);
  const orders = url + '&orders=only';
  assert.equal((await get(discovery + '&orders=1')).onlineOrders, 'online-orders-v1');
  assert.equal((await get(discovery)).onlineOrders, undefined);
  const pending = {
    ...sale,
    channel: 'online',
    fulfilment: 'delivery',
    sale_process: 'KOT',
    payment_status: 'Unpaid',
    order_state: 'pending',
    token_id: 'DO-NOT-SEND',
    sales_id: 'O1',
  };
  const before = await get(url);
  const placed = await db
    .collection('sales')
    .insertMany([
      pending,
      { ...pending, channel: null, sale_method: 'Self-Order', order_state: 'accepted' },
      { ...pending, channel: 'marketplace', order_state: 'rejected' },
      { ...pending, channel: 'ecommerce', sale_process: 'cancelled' },
      { ...pending, channel: 'tableside', sale_method: 'Self-Order' },
      { ...pending, branch_id: new ObjectId() },
      { ...pending, license: new ObjectId() },
      { ...pending, training: true },
    ]);
  const list = await get(orders);
  assert.deepEqual(
    list.rows.map((r) => r.online.state),
    ['cancelled', 'rejected', 'accepted', 'pending']
  );
  assert.equal(list.rows.at(-1).orderTotalMinor, 50000);
  const orderKey = { _id: placed.insertedIds[0] };
  await db.collection('sales').updateOne(orderKey, { $set: { currencyCode: 'USD' } });
  await assert.rejects(
    read({ receiptFacts: undefined, orders: 'only' }, String(orderKey._id)),
    { status: 503 }
  );
  await db.collection('sales').updateOne(orderKey, { $unset: { currencyCode: 1 } });
  assert.deepEqual((await get(url)).rows, before.rows);
  const one = 'sales/' + placed.insertedIds[0] + range;
  await get(one, 404);
  const open = await get(one + '&orders=only');
  assert.equal(open.order.online.payment, 'unpaid');
  assert.equal(open.order.online.fulfilment, 'delivery');
  assert.deepEqual(open.lines, [{ name: 'Tea', unit: 'plate', quantity: 1 }]);
  assert.doesNotMatch(JSON.stringify([list, open]), /DO-NOT-SEND/);
  await permissions({ 'access.item.read': false });
  const restrictedOrder = await read(
    { receiptFacts: undefined, orders: 'only' },
    String(placed.insertedIds[0])
  );
  assert.equal(restrictedOrder.lines, null);
  assert.equal(restrictedOrder.order.online.fulfilment, 'delivery');
  assert.equal(restrictedOrder.order.orderTotalMinor, open.order.orderTotalMinor);
  const limited = await read({ receiptFacts: undefined }, String(large.insertedId));
  assert.equal(limited.items, null);
  assert.ok(limited.payments);
  await permissions({ 'access.item.read': true });
  const restored = await read(
    { receiptFacts: undefined, orders: 'only' },
    String(placed.insertedIds[0])
  );
  assert.deepEqual(restored.lines, open.lines);
  const restoredBill = await read({ receiptFacts: undefined }, String(large.insertedId));
  assert.equal(restoredBill.items.length, 21);
  await get(orders + '&cursor=' + first.nextCursor, 400);
  await get('sales/' + placed.insertedIds[5] + range + '&orders=only', 404);
  await get('sales/' + rows[0]._id + range + '&orders=only', 404);
  await db
    .collection('sales')
    .updateOne(
      { _id: placed.insertedIds[0] },
      { $set: { payment_status: 'Paid', order_state: 'accepted' } }
    );
  assert.equal((await get(one)).receipt.online, undefined);
  assert.equal((await get(one + '&orders=include')).receipt.online.channel, 'online');
  assert.equal((await get(orders)).rows.length, 4);
  assert.equal((await get(url + '&orders=include')).rows.filter((r) => r.online).length, 1);

  await db.collection('sales').insertMany(
    Array.from({ length: 21 }, (_, i) => ({
      ...pending,
      _id: new ObjectId(),
      sales_id: 'O-' + i,
    }))
  );
  const batch = await get(orders);
  const rest = await get(orders + '&cursor=' + batch.nextCursor);
  assert.equal(batch.rows.length, 20);
  assert.equal(rest.rows.length, 5);
  assert.equal(new Set([...batch.rows, ...rest.rows].map((r) => r.id)).size, 25);
  await get(url + '&cursor=' + batch.nextCursor, 400);

  await db.collection('users').updateOne({ _id: f.user._id }, { $set: { usertype: 'staff' } });
  await get(url, 403);
  await get(orders, 403);

  assert.doesNotMatch(JSON.stringify(detail), /DO-NOT-SEND/);
});

test('disabled owner pilot hides discovery and rejects even authenticated reads and writes', async () => {
  const f = await fixture();
  const value = await grant(f);
  const headers = {
    'x-forwarded-proto': 'https',
    authorization: 'Bearer ' + value.token,
    'content-type': 'application/json',
  };
  const root = base + '/api/business/v1';
  const oldRank = process.env.POSNIC_BUSINESS_RANKED_ITEMS;
  const rankUrl = root + '/discovery?insights=1&rankedItems=1';
  try {
    delete process.env.POSNIC_BUSINESS_RANKED_ITEMS;
    assert.equal((await (await fetch(rankUrl, { headers })).json()).rankedItemPaging, undefined);
    process.env.POSNIC_BUSINESS_RANKED_ITEMS = '1';
    assert.equal(
      (await (await fetch(rankUrl, { headers })).json()).rankedItemPaging,
      'ranked-items-v1'
    );
    assert.equal(
      (await (await fetch(root + '/discovery?insights=1', { headers })).json()).rankedItemPaging,
      undefined
    );
  } finally {
    if (oldRank === undefined) delete process.env.POSNIC_BUSINESS_RANKED_ITEMS;
    else process.env.POSNIC_BUSINESS_RANKED_ITEMS = oldRank;
  }
  const discovery = await fetch(root + '/discovery?owner=1&insights=1', { headers });
  assert.equal(discovery.status, 200);
  const info = await discovery.json();
  assert.equal(info.owner, undefined);
  assert.equal(info.insightReporting, 'bounded-insights-v1');
  assert.equal((await fetch(root + '/owner/v1/summary', { headers })).status, 404);
  const result = await fetch(root + '/owner/v1/transfers', { method: 'POST', headers, body: '{}' });
  assert.equal(result.status, 404);
  assert.equal(await db.collection('owner_transfers').countDocuments({ license: f.license }), 0);
});

test('website read grant is pinned, cannot rotate, write or outlive administrator access', async () => {
  const f = await fixture();
  await approve(f);
  const users = db.collection('users');
  await users.updateOne({ _id: f.user._id }, { $set: { usertype: 'super_admin' } });
  const rows = db.collection('business_authorizations'),
    filter = { _id: hash(f.request) };
  const read = { branchIds: [String(f.branch._id)], expiresAt: new Date(Date.now() + 90000) };
  await rows.updateOne(filter, { $set: { ownerRead: read } });
  await assert.rejects(f.access.exchange(f.request, f.verifier), is('access_denied'));
  await rows.updateOne(filter, {
    $set: { authorization: 'cloud-browser', stepUp: true, authenticatedAt: new Date() },
  });
  const value = await f.access.exchange(f.request, f.verifier);
  assert.equal(value.ownerRead, true);
  assert.equal(value.context, undefined);
  assert.equal(value.expiresAt, read.expiresAt.toISOString());
  const http = (path, method = 'GET') =>
    fetch(base + '/api/business/v1/' + path, {
      method,
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '192.0.2.38',
        authorization: 'Bearer ' + value.token,
      },
    });
  const summary = await http('owner/v1/summary');
  assert.equal(summary.status, 200);
  const { rows: shops } = await summary.json();
  assert.deepEqual(
    shops.map((x) => x.branchId),
    read.branchIds
  );
  assert.equal(shops[0].actions.includes('transfers'), false);
  const comparison = {
    version: 'cash-sale-v1', businessId: String(f.license), branchId: read.branchIds[0],
    saleId: String(new ObjectId()), itemId: String(new ObjectId()), movementId: String(new ObjectId()),
    drawerId: String(new ObjectId()), saleAt: Date.now(), drawerAt: Date.now() - 60000,
    number: 'QUICK-11', currency: 'INR', digits: 2, units: 3,
    billedMinor: 41400, taxMinor: 1400, expectedMinor: 42400, countedMinor: 42200,
  };
  const compare = (body, suffix = '') =>
    fetch(base + '/api/business/v1/owner/v1/recovery/compare' + suffix, {
      method: 'POST',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '192.0.2.38',
        authorization: 'Bearer ' + value.token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const previous = process.env.POSNIC_OWNER_RECOVERY_COMPARE;
  try {
    delete process.env.POSNIC_OWNER_RECOVERY_COMPARE;
    assert.equal((await compare(comparison)).status, 403);
    process.env.POSNIC_OWNER_RECOVERY_COMPARE = '1';
    const result = await compare(comparison);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await result.json(), {
      receipt: 'missing', shift: 'missing', stock: 'missing', reviewRequired: true,
    });
    assert.equal((await compare({ ...comparison, branchId: String(new ObjectId()) })).status, 403);
    assert.equal((await compare({ ...comparison, copy: {} })).status, 422);
    assert.equal((await compare({ ...comparison, extra: 'unexpected' })).status, 422);
    assert.equal((await compare(comparison, '?extra=1')).status, 422);
    assert.equal((await http('owner/v1/transfers', 'POST')).status, 403);
  } finally {
    if (previous === undefined) delete process.env.POSNIC_OWNER_RECOVERY_COMPARE;
    else process.env.POSNIC_OWNER_RECOVERY_COMPARE = previous;
  }
  assert.equal((await http('owner/v1/stock?branchId=' + new ObjectId() + '&q=tea')).status, 403);
  for (const path of [
    'owner/v1/transfers',
    'owner/v1/transfers/' + new ObjectId() + '/dispatch',
    'session/rotate',
  ])
    assert.equal((await http(path, 'POST')).status, 403);
  assert.equal((await http('sessions')).status, 403);
  await users.updateOne({ _id: f.user._id }, { $set: { usertype: 'admin' } });
  assert.equal((await http('owner/v1/summary')).status, 403);
  assert.equal((await http('session', 'DELETE')).status, 200);
});

test('Business online order decisions require explicit scope and the same pending ticket', async (t) => {
  for (const key of ['POSNIC_BUSINESS_RECEIPTS', 'POSNIC_BUSINESS_ORDER_DECISIONS']) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  process.env.POSNIC_BUSINESS_RECEIPTS = '1';
  const f = await fixture(),
    branchId = String(f.branch._id);
  const change = (fields) =>
    db.collection('users').updateOne({ _id: f.user._id }, { $set: fields });
  await change({ usertype: 'admin' });
  const value = await grant(f);
  // Model this owner as a separate client in the loopback Express fixture.
  const headers = {
    'x-forwarded-for': '192.0.2.41',
    'x-forwarded-proto': 'https',
    authorization: 'Bearer ' + value.token,
    'content-type': 'application/json',
  };
  const sales = db.collection('sales');
  const sale = {
    license: f.branch.license,
    branch_id: f.branch._id,
    channel: 'online',
    fulfilment: 'delivery',
    sales_id: 'QA1',
    date: new Date(),
    order_state: 'pending',
    sale_process: 'KOT',
    sales_total: 12,
    payment_status: 'Unpaid',
    items: [{ item_name: 'Tea', item_quantity: 2, item_unit: 'cup', privateNote: 'never-return' }],
  };
  const id = String((await sales.insertOne({ ...sale })).insertedId);
  const visit = async (path, status = 200, body) => {
    const response = await fetch(base + '/api/business/v1/' + path, {
      headers,
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data.error));
    assert.doesNotMatch(JSON.stringify(data), /never-return/);
    return data;
  };
  const route = 'sales/' + id,
    detail = route + '?branchId=' + branchId + '&orders=only&period=all';
  const discovery = 'discovery?insights=1&sales=1&orders=1&decisions=1';
  assert.equal((await visit(discovery)).orderDecisions, undefined);
  const post = (status, body) => visit(route + '/approval', status, body);
  await post(404, {});
  process.env.POSNIC_BUSINESS_ORDER_DECISIONS = '1';
  assert.equal((await visit(discovery)).orderDecisions, 'order-decisions-v1');
  assert.equal((await visit(detail)).decision, undefined);
  const review = () => visit(detail + '&decisions=1');
  const { revision } = (await review()).decision;
  const body = { revision, branchId, decision: 'accepted' };
  await post(400, { ...body, decision: 'cancel' });
  await post(403, { ...body, branchId: String(new ObjectId()) });
  await change({ 'access.sales.write': false });
  await post(403, body);
  assert.equal((await review()).decision, undefined);
  await change({ 'access.sales.write': true });
  const update = (fields) => sales.updateOne({ _id: new ObjectId(id) }, { $set: fields });
  const setCurrency = (currency) =>
    db.collection('branches').updateOne({ _id: f.branch._id }, { $set: { currency } });
  await setCurrency('GBP');
  await post(409, body);
  await setCurrency('INR');
  await update({ currencyCode: 'INR', currencyDigits: 2 });
  await post(409, body);
  body.revision = (await review()).decision.revision;
  await update({ 'items.0.item_quantity': 3 });
  await post(409, body);
  await update({ payment_status: 'Paid' });
  await post(409, body);
  await update({ payment_status: 'Unpaid', cancel_requested: true });
  await post(409, body);
  await update({ cancel_requested: false, change_requested: { items: [] } });
  await post(409, body);
  await update({ change_requested: null });
  body.revision = (await review()).decision.revision;
  assert.equal((await post(200, body)).state, 'accepted');
  await post(409, body);
  assert.equal((await review()).order.online.state, 'accepted');
  assert.equal((await review()).decision, undefined);
  const fresh = await sales.findOne({ _id: new ObjectId(id) });
  assert.equal(fresh.order_state_by, String(f.user._id));
  assert.equal(fresh.payment_status, 'Unpaid');
  assert.equal(fresh.items[0].item_quantity, 3);
  assert(fresh.updated_date instanceof Date);
  const otherId = String((await sales.insertOne({ ...sale, sales_id: 'QA2' })).insertedId);
  const other = await visit(detail.replace(id, otherId) + '&decisions=1');
  const decline = { branchId, decision: 'rejected', revision: other.decision.revision };
  await visit('sales/' + otherId + '/approval', 409, { ...decline, revision });
  const answer = await visit('sales/' + otherId + '/approval', 200, decline);
  assert.equal(answer.state, 'rejected');
  assert.equal((await sales.findOne({ _id: new ObjectId(otherId) })).order_state, 'rejected');
});

test('Business branch offers start paused, preserve scoped redemptions and reject stale changes', async (t) => {
  const flag = 'POSNIC_BUSINESS_OFFERS',
    old = process.env[flag];
  delete process.env[flag];
  t.after(() => {
    if (old === undefined) delete process.env[flag];
    else process.env[flag] = old;
  });
  const f = await fixture(),
    branchId = String(f.branch._id);
  const change = (fields) =>
    db.collection('users').updateOne({ _id: f.user._id }, { $set: fields });
  await change({ usertype: 'admin' });
  const { token } = await grant(f);
  const headers = {
    'x-forwarded-for': '192.0.2.42',
    'x-forwarded-proto': 'https',
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  };
  const visit = async (path, status = 200, body) => {
    const response = await fetch(base + '/api/business/v1/' + path, {
      headers,
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data.error));
    assert.doesNotMatch(JSON.stringify(data), /DO-NOT-SEND|customer_id|updated_by|created_by/);
    return data;
  };
  const list = 'offers?branchId=' + branchId;
  const post = (value, status = 200) => visit('offers', status, { branchId, ...value });
  const draft = {
    action: 'create',
    code: 'TEA15',
    type: 'percent',
    amount: 1500,
    minimum: 1000,
    cap: 400,
  };
  await visit(list, 404);
  await post(draft, 404);
  assert.equal((await visit('discovery?offers=1')).offers, undefined);
  process.env[flag] = '1';
  assert.equal((await visit('discovery?offers=1')).offers, 'branch-offers-v1');
  assert.equal((await visit('discovery')).offers, undefined);
  await post({ ...draft, active: true }, 400);
  await post({ ...draft, amount: 10001 }, 400);
  await post({ ...draft, branchId: String(new ObjectId()) }, 403);
  const { offer } = await post(draft);
  assert.equal(offer.active, false);
  assert.equal(offer.amount, 1500);
  await post(draft, 409);
  const col = db.collection('coupons');
  const selector = { _id: new ObjectId(offer.id) };
  const doc = await col.findOne(selector);
  assert.equal(String(doc.branch_id), branchId);
  assert.equal(String(doc.license), String(f.branch.license));
  const service = require('../src/services/coupon.service');
  assert.equal(service.computeDiscount(doc, 100).valid, false);
  const transition = (row, action) => ({ id: row.id, revision: row.revision, action });
  const live = (await post(transition(offer, 'activate'))).offer;
  assert.equal(live.active, true);
  assert.equal(service.computeDiscount(await col.findOne(selector), 100).discount, 4);
  await post(transition(offer, 'activate'), 409);
  const Base = require('../src/models/base.model');
  const original = Base.getDb, prior = Base.license;
  try {
    Base.license = f.branch.license;
    Base.getDb = async () => db;
    const till = new service(), saleId = new ObjectId();
    const redeem = () => till.apply(draft.code, { saleId, discount: 4, ctx: { branchId } });
    const attempts = await Promise.all(Array.from({ length: 8 }, redeem));
    assert.equal(attempts.filter((r) => r.data.discount === 4).length, 1);
    assert.equal(attempts.filter((r) => r.data.duplicate).length, 7);
    assert.equal(await db.collection('coupon_redemptions').countDocuments({ sale_id: saleId }), 1);
    assert.equal((await col.findOne(selector)).times_used, 1);
    const returns = await Promise.all(Array.from({ length: 8 }, () => till.reverse(saleId)));
    assert.equal(returns.reduce((sum, r) => sum + r.data.reversed, 0), 1);
    assert.equal((await col.findOne(selector)).times_used, 0);
    assert.equal((await redeem()).data.discount, 4);
  } finally {
    Base.license = prior;
    Base.getDb = original;
  }
  await post(transition(live, 'pause'), 409);
  const latest = (await visit(list)).rows[0];
  const paused = (await post(transition(latest, 'pause'))).offer;
  assert.equal(paused.active, false);
  const updated = (
    await post({ ...transition(paused, 'edit'), amount: 125, minimum: 0, cap: 0, type: 'fixed' })
  ).offer;
  assert.equal(updated.amount, 125);
  assert.equal(updated.used, 1);
  assert.equal(updated.active, false);
  const hidden = [
    { license: new ObjectId() },
    { branch_id: new ObjectId() },
    { branch_id: null },
    { customer_id: new ObjectId() },
    { usage_limit: 1 },
    { discount_budget: { total: 100 } },
    { quantity_rule: { minimum: 3 } },
  ];
  await col.insertMany(
    hidden.map((v, i) => ({ ...doc, _id: new ObjectId(), code: 'DO-NOT-SEND' + i, ...v }))
  );
  assert.equal((await visit(list)).rows.length, 1);
  await col.insertMany(
    Array.from({ length: 20 }, (_, i) => ({ ...doc, _id: new ObjectId(), code: 'MORE' + i }))
  );
  const first = await visit(list);
  assert.equal(first.rows.length, 20);
  const second = await visit(list + '&cursor=' + first.nextCursor);
  assert.equal(second.rows.length, 1);
  assert.equal(second.rows[0].id, offer.id);
  await change({ 'access.branch.write': false });
  await visit(list, 403);
  await post(transition(updated, 'activate'), 403);
  assert.equal((await col.findOne(selector)).active, false);
});
