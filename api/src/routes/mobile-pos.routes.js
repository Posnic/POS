'use strict';
const express = require('express');
const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { rateLimit } = require('express-rate-limit');
const { protect, signLegacyToken, handsetLifetimeSeconds } = require('../middleware/auth');
const handsets = require('../utils/handsets');
const mobile = require('../services/mobile-pos');
const { canProvisionOtherStaff } = require('../utils/mobile-pos-access');
const router = express.Router();
const wrap = (fn) => async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await fn(req));
  } catch (e) {
    if (!e.status) console.error('Mobile POS:', e);
    res.status(e.status || 500).json({
      error: {
        ...(e.status === 409 && e.closedCashReview && e.closedCashReview === req.body?.review
          ? { code: 'cash_review_closed', review: e.closedCashReview }
          : {}),
        message: e.status ? e.message : 'The server could not complete this action. Please retry.',
      },
    });
  }
};
const limiter = rateLimit({
  windowMs: 15 * 60000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

// Discovery exposes only public display names, never branch/staff identifiers.
router.get(
  '/discovery',
  rateLimit({ windowMs: 60000, limit: 60 }),
  wrap(async (req) => {
    const rows = await req.db
      .collection('branches')
      .find(
        { module_mobile_pos_enable: { $nin: [false, 0, '0', 'false'] } },
        { projection: { _id: 0, branch_name: 1 } }
      )
      .limit(10)
      .toArray();
    return {
      shopName: [
        ...new Set(rows.map((row) => String(row.branch_name || '').trim()).filter(Boolean)),
      ]
        .join(' · ')
        .slice(0, 160),
    };
  })
);

router.post(
  '/enrolment-proof',
  rateLimit({ windowMs: 60000, limit: 120, standardHeaders: true, legacyHeaders: false }),
  wrap(async (req) => {
    const { enrolmentId, nonce } = req.body || {};
    if (
      typeof enrolmentId !== 'string' ||
      !/^[\w-]{36}$/.test(enrolmentId) ||
      typeof nonce !== 'string' ||
      !/^[\w-]{43}$/.test(nonce)
    )
      mobile.fail('Invalid request.', 400);
    const grant = await req.db
      .collection('mobile_pair_codes')
      .findOne({ enrolmentId, expires: { $gt: new Date() } });
    if (!grant) mobile.fail('Waiting for till authorization.', 404);
    return { proof: crypto.createHmac('sha256', grant._id).update(nonce).digest('hex') };
  })
);

router.post(
  '/pair',
  limiter,
  wrap(async (req) => {
    const raw = String(req.body?.code || '')
      .replace(/[ -]/g, '')
      .toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(raw) || !handsets.deviceIdOf(req.body?.device))
      mobile.fail('Enter a valid pairing code.', 401);
    const codes = req.db.collection('mobile_pair_codes');
    const candidate = await codes.findOne({ _id: mobile.hash(raw), expires: { $gt: new Date() } });
    if (
      candidate?.deviceId &&
      (candidate.deviceId !== handsets.deviceIdOf(req.body.device) ||
        typeof req.body.codeVerifier !== 'string' ||
        !/^[\w-]{43}$/.test(req.body.codeVerifier) ||
        crypto.createHash('sha256').update(req.body.codeVerifier).digest('base64url') !==
          candidate.codeChallenge)
    )
      mobile.fail('This authorization belongs to another device.', 401);
    const code = await codes.findOneAndUpdate(
      {
        _id: mobile.hash(raw),
        expires: { $gt: new Date() },
        usedAt: { $exists: false },
      },
      { $set: { usedAt: new Date() } },
      { returnDocument: 'before' }
    );
    if (!code) mobile.fail('Pairing code expired or already used.', 401);
    const user = await req.db
      .collection('users')
      .findOne({ _id: code.userId, license: code.license, activate: true });
    const branch = await req.db
      .collection('branches')
      .findOne({ _id: code.branchId, license: code.license });
    if (!user || !branch || !mobile.settings(branch).enabled || !mobile.canConnect(user, branch))
      mobile.fail('This account cannot connect.', 403);
    if (!require('../utils/auth-version').current(user, code))
      mobile.fail('Pairing code is no longer valid. Generate a new code.', 401);
    if (
      !user.branch_access?.some((b) => String(b.branch_id) === String(code.branchId)) &&
      String(user.branch_id) !== String(code.branchId)
    )
      mobile.fail('Branch access was removed.', 403);
    req.handsetDevice = await handsets.remember(req.db, {
      device: req.body.device,
      user,
      ip: req.ip,
      branchId: code.branchId,
    });
    return { token: signLegacyToken(user, req, code.branchId, handsetLifetimeSeconds()) };
  })
);
// A random handle refers to an installation-local record, never a login code.
// A saved IP is only a hint. Prove possession before the phone reuses a token.
router.get(
  '/till-proof',
  rateLimit({ windowMs: 60000, limit: 180, standardHeaders: true, legacyHeaders: false }),
  wrap(async (req) => {
    const { handle, nonce } = req.query;
    if (
      typeof handle !== 'string' ||
      !/^[a-f0-9]{32}$/.test(handle) ||
      typeof nonce !== 'string' ||
      !/^[a-f0-9]{64}$/.test(nonce)
    )
      mobile.fail('Invalid request.', 400);
    const row = await req.db.collection('mobile_pair_codes').findOne({
      _id: 'travel:' + handle,
      expires: { $gt: new Date() },
    });
    if (!row) mobile.fail('Unknown till.', 404);
    const phone = await req.db.collection('handsets').findOne({
      device_id: row.deviceId,
      app: 'mobile-pos',
      user_id: row.staffId,
      branch_id: row.branchId,
      revoked: { $ne: true },
    });
    const status = phone ? 'active' : 'denied';
    return {
      status,
      proof: crypto
        .createHmac('sha256', Buffer.from(row.secret, 'hex'))
        .update(
          ['posnic-till-v1', handle, nonce, row.shopId, row.branchId, row.staffId, status].join(':')
        )
        .digest('hex'),
    };
  })
);
router.use(protect);
router.post(
  '/till-trust',
  limiter,
  wrap(async (req) => {
    const c = await mobile.context(req);
    if (!req.handsetDevice || !mobile.canConnect(req.user, c.branch))
      mobile.fail('This account cannot connect.', 403);
    const deviceId = req.handsetDevice;
    const branchId = String(c.branchId);
    const staffId = String(c.userId);
    const phone = await req.db.collection('handsets').findOne({
      device_id: deviceId,
      app: 'mobile-pos',
      user_id: staffId,
      branch_id: branchId,
      revoked: { $ne: true },
    });
    if (!phone) mobile.fail('This account cannot connect.', 403);
    const handle = crypto.randomBytes(16).toString('hex');
    const secret = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 30 * 86400000);
    const codes = req.db.collection('mobile_pair_codes');
    await codes.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    await codes.insertOne({
      _id: 'travel:' + handle,
      deviceId,
      shopId: c.shopId,
      branchId,
      staffId,
      secret,
      expires,
    });
    return { handle, secret, expires, branchId, staffId, shopId: c.shopId };
  })
);
router.get(
  '/wording',
  wrap(async (req) => {
    const c = await mobile.context(req);
    if (!mobile.canConnect(req.user, c.branch))
      mobile.fail('This account cannot use Mobile POS.', 403);
    const {
      WordingProfiles,
      resolveBundle,
      supportedLocales,
    } = require('../services/wording-profiles');
    const locale = req.query.locale;
    if (
      Object.keys(req.query).some((key) => key !== 'locale') ||
      typeof locale !== 'string' ||
      !supportedLocales().includes(locale)
    )
      mobile.fail('Choose a supported language.', 400);
    const service = new WordingProfiles(req.db.collection('settings'), c.license);
    return {
      ...resolveBundle(await service.read(), String(c.branchId), locale, service.labels),
      shopId: c.shopId,
      staffId: String(c.userId),
    };
  })
);
const inventory = require('../services/mobile-inventory');
const quickStock = require('../services/quick-stock');
router.get('/inventory/quick-stock', wrap(quickStock.lookup));
router.post('/inventory/quick-stock', wrap(quickStock.save));
router.get('/products/options', wrap(require('../services/mobile-products').options));
router.get('/products/lookup', wrap(require('../services/mobile-products').lookup));
router.post('/products', wrap(require('../services/mobile-products').create));
router.get('/availability-status', wrap(require('../services/item-availability').status));
router.get('/inventory/policy', wrap(inventory.policy));
router.post('/inventory/policy', wrap(inventory.policy));
router.get('/inventory/catalogue', wrap(inventory.catalogue));
router.post('/inventory/availability', wrap(require('../services/item-availability').change));
router.post('/inventory/items/:id/details', wrap(inventory.editDetails));
router.get('/inventory/items/:id/history', wrap(inventory.history));
router.get('/inventory/requests/:id', wrap(inventory.requestStatus));
router.post('/inventory/requests/:id/cancel', wrap(inventory.abandonRequest));
router.get('/inventory/operations', wrap(inventory.list));
router.post('/inventory/operations', wrap(inventory.prepare));
router.get('/inventory/operations/:id', wrap(inventory.get));
router.post('/inventory/operations/:id/confirm', wrap(inventory.confirm));
router.post('/inventory/operations/:id/cancel', wrap(inventory.cancel));
router.get('/photo-orders/options', wrap(require('../services/paper-order').mobileOptions));
router.post(
  '/photo-orders/recognize',
  rateLimit({ windowMs: 60000, limit: 6, standardHeaders: true, legacyHeaders: false }),
  wrap(require('../services/paper-order').mobileRecognize)
);
router.get('/bootstrap', wrap(mobile.bootstrap));
router.get('/catalogue/:version/:page', wrap(mobile.cataloguePage));
router.post('/sales', wrap(mobile.ingest));
router.post(
  '/upi',
  wrap((req) => mobile.ingest(req, { collectUpi: true, cancel: req.body?.cancel === true }))
);
router.post('/returns/status', wrap(require('../services/mobile-cash-recovery').status));
router.post('/returns/preview', wrap(require('../services/mobile-returns').preview));
const managerLimit = rateLimit({
  windowMs: 5 * 60000,
  limit: 5,
  skipSuccessfulRequests: true,
  skip: (req) => !req.body?.managerPin,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.tenantContext?.licenseId) + ':' + String(req.user._id),
});
router.post(
  '/approvals/price',
  managerLimit,
  wrap(require('../services/mobile-approvals').approvePrice)
);
router.post('/returns/confirm', managerLimit, wrap(require('../services/mobile-returns').confirm));
router.post('/customers/search', wrap(mobile.searchCustomers));
router.get('/receipts', wrap(mobile.receipts));
router.post('/delivery-status', wrap(mobile.deliveryStatus));
router.get(
  '/settings',
  wrap(async (req) => {
    if (!mobile.allowed(req.user, 'settings') && !mobile.allowed(req.user, 'plan', 'read'))
      mobile.fail('Settings access is required.', 403);
    const c = await mobile.context(req, false);
    const after = req.query.attentionAfter;
    const validId = /^[A-Za-z0-9_-]{1,128}$/;
    if (after !== undefined && (typeof after !== 'string' || !validId.test(after)))
      mobile.fail('Invalid receipt page.', 400);
    const attention = await req.db
      .collection('mobile_sales')
      .find(
        {
          license: c.license,
          branchId: c.branchId,
          ...(after ? { _id: { $gt: after } } : {}),
          $or: [
            { state: 'pending' },
            { policyReview: { $exists: true } },
            { 'issues.0': { $exists: true } },
          ],
        },
        {
          projection: {
            _id: 1,
            state: 1,
            issues: 1,
            policyReview: 1,
            'sale.receipt': 1,
            bound: {
              $or: [
                { $ne: [{ $type: '$drawer' }, 'missing'] },
                { $ne: [{ $type: '$cashDecision' }, 'missing'] },
              ],
            },
          },
        }
      )
      .sort({ _id: 1 })
      .limit(101)
      .toArray();
    const more = attention.length > 100;
    if (more) attention.pop();
    const canRecover = c.config.enabled && mobile.allowed(req.user, 'settings');
    const summary = {
      attentionScope: mobile.hash([c.license, c.branchId, c.userId].join(':')),
      attentionAfter: more ? attention[attention.length - 1]._id : null,
      attention: attention.map(({ bound, ...row }) => {
        if (Object.hasOwn(row, 'policyReview'))
          return {
            ...row,
            policyReview: true,
            state: 'pending',
            issues: [
              'Check this payment at the original till before retrying.',
              ...(row.issues || []),
            ],
          };
        return {
          ...row,
          canResume: Boolean(
            canRecover &&
            row.state === 'pending' &&
            !bound &&
            typeof row._id === 'string' &&
            validId.test(row._id)
          ),
        };
      }),
    };
    if (after || req.query.attentionOnly === '1') return summary;
    const { localAddresses, pairingTargets } = require('../utils/pairing');
    const addresses = await Promise.all(
      pairingTargets(
        { host: req.headers.host, port: process.env.PORT || 5555 },
        localAddresses()
      ).targets.map(async (a) => ({
        ...a,
        qr: await require('qrcode').toDataURL(a.url, { width: 180, margin: 1 }),
      }))
    );

    return {
      branch: c.branch.branch_name,
      pairingStaff: canProvisionOtherStaff(req.user)
        ? (
            await req.db
              .collection('users')
              .find(
                {
                  license: c.license,
                  activate: true,
                  $or: [
                    { branch_id: c.branchId },
                    { branch_id: String(c.branchId) },
                    { 'branch_access.branch_id': c.branchId },
                    { 'branch_access.branch_id': String(c.branchId) },
                  ],
                },
                { projection: { _id: 1, username: 1, name: 1, usertype: 1, role: 1, access: 1 } }
              )
              .limit(500)
              .toArray()
          )
            .filter((user) => mobile.canConnect(user, c.branch))
            .map((user) => ({ id: String(user._id), name: user.username || user.name || 'Staff' }))
        : [{ id: String(c.userId), name: req.user.username || req.user.name || 'Staff' }],
      currentStaffId: String(c.userId),
      ...c.config,
      addresses,
      ...summary,
      devices: (await handsets.list(req.db)).filter(
        (d) => !d.branch_id || String(d.branch_id) === String(c.branchId)
      ),
    };
  })
);
router.post(
  '/recover',
  wrap(async (req) => {
    if (!mobile.allowed(req.user, 'settings'))
      mobile.fail('Settings write permission is required.', 403);
    const c = await mobile.context(req);
    const selected = req.body?.journals;
    if (
      selected !== undefined &&
      (!Array.isArray(selected) ||
        !selected.length ||
        selected.length > 50 ||
        selected.some(
          (value) => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)
        ) ||
        new Set(selected).size !== selected.length)
    )
      mobile.fail('Choose up to 50 interrupted sales.', 400);
    const pending = await req.db
      .collection('mobile_sales')
      .find({
        license: c.license,
        branchId: c.branchId,
        state: 'pending',
        policyReview: { $exists: false },
        cashDecision: { $exists: false },
        drawer: { $exists: false },
        ...(selected ? { _id: { $in: selected } } : {}),
      })
      .limit(50)
      .toArray();
    for (const intent of pending)
      await mobile.finish(req.db, intent, { ...c, userId: intent.userId });
    return { recovered: pending.length };
  })
);
router.post(
  '/settings',
  wrap(async (req) => {
    if (!mobile.allowed(req.user, 'settings'))
      mobile.fail('Settings write permission is required.', 403);
    const c = await mobile.context(req, false),
      s = req.body || {};
    const historyDays = s.historyDays ?? c.config.historyDays;
    const historyMaxReceipts = s.historyMaxReceipts ?? c.config.historyMaxReceipts;
    if (
      !Number.isInteger(historyDays) ||
      historyDays < 1 ||
      historyDays > 365 ||
      !Number.isInteger(historyMaxReceipts) ||
      historyMaxReceipts < 100 ||
      historyMaxReceipts > 100000
    )
      mobile.fail(
        'Choose 1 to 365 history days and 100 to 100000 local receipts. Pending sales are always retained.'
      );
    if (
      !Number.isInteger(s.offlineHours) ||
      s.offlineHours < 1 ||
      s.offlineHours > 72 ||
      !Number.isInteger(s.quickTaxBps) ||
      s.quickTaxBps < 0 ||
      s.quickTaxBps > 10000
    )
      mobile.fail('Choose an offline period of 1 to 72 hours and a valid tax rate.');
    const config = {
      photoOrders: s.photoOrders === undefined ? c.config.photoOrders : s.photoOrders === true,
      historyDays,
      historyMaxReceipts,
      offlineHours: s.offlineHours,
      quickSale: s.quickSale === true,
      quickTaxBps: s.quickTaxBps,
      quickTaxInclusive: s.quickTaxInclusive === true,
      tillId: String(s.tillId || '')
        .trim()
        .slice(0, 128),
    };
    await req.db.collection('branches').updateOne(
      { _id: c.branchId, license: c.license },
      {
        $set: {
          ...Object.fromEntries(
            Object.entries(config).map(([key, value]) => ['mobile_pos.' + key, value])
          ),
          updated_date: new Date(),
        },
      }
    );
    return { saved: true };
  })
);
router.post(
  '/pair-codes',
  wrap(async (req) => {
    if (!mobile.allowed(req.user, 'settings') || !mobile.allowed(req.user, 'sales'))
      mobile.fail('Manager access is required.', 403);
    const c = await mobile.context(req);
    const targetId = req.body?.staffId || String(c.userId);
    if (typeof targetId !== 'string' || !/^[a-f0-9]{24}$/i.test(targetId))
      mobile.fail('Choose a valid staff account.');
    if (targetId !== String(c.userId) && !canProvisionOtherStaff(req.user))
      mobile.fail('Only an owner or administrator can pair another staff account.', 403);
    const target = await req.db
      .collection('users')
      .findOne({ _id: new ObjectId(targetId), license: c.license, activate: true });
    if (
      !target ||
      !mobile.canConnect(target, c.branch) ||
      (String(target.branch_id) !== String(c.branchId) &&
        !target.branch_access?.some((b) => String(b.branch_id) === String(c.branchId)))
    )
      mobile.fail('This staff account cannot sell in this branch.', 403);
    const code = crypto.randomBytes(6).toString('hex').toUpperCase();
    const expires = new Date(Date.now() + 5 * 60000);
    await req.db
      .collection('mobile_pair_codes')
      .createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    await req.db.collection('mobile_pair_codes').insertOne({
      _id: mobile.hash(code),
      userId: target._id,
      authVersion: require('../utils/auth-version').version(target),
      branchId: c.branchId,
      license: c.license,
      expires,
    });
    const { localAddresses, pairingTargets } = require('../utils/pairing');
    const pairingQr = await Promise.all(
      pairingTargets(
        { host: req.headers.host, port: process.env.PORT || 5555 },
        localAddresses()
      ).targets.map(async (target) => ({
        url: target.url,
        qr: await require('qrcode').toDataURL(JSON.stringify({ server: target.url, code }), {
          width: 240,
          margin: 2,
        }),
      }))
    );
    return {
      pairingQr,
      code: code.match(/.{4}/g).join('-'),
      expires,
      staffId: String(target._id),
      staffName: target.username || target.name || '',
    };
  })
);
router.post(
  '/devices/revoke',
  wrap(async (req) => {
    if (!mobile.allowed(req.user, 'settings'))
      mobile.fail('Settings write permission is required.', 403);
    const c = await mobile.context(req, false);
    const device = String(req.body.device || '');
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(device)) mobile.fail('Invalid device.');
    const row = await req.db.collection('handsets').findOne({ device_id: device });
    if (!row || (row.branch_id && String(row.branch_id) !== String(c.branchId)))
      mobile.fail('Device not found in this branch.', 404);
    await handsets.setRevoked(req.db, device, true, req.user.username);
    return { revoked: true };
  })
);
const counters = require('../services/mobile-receipt-counters');
async function counterContext(req) {
  const c = await mobile.context(req);
  if (
    !req.handsetDevice ||
    !mobile.allowed(req.user, 'sales') ||
    !mobile.allowed(req.user, 'pos', 'reprint_receipt')
  )
    mobile.fail('Receipt printing is not permitted for this user.', 403);
  return c;
}
router.get(
  '/receipt-counters',
  wrap(async (req) => {
    const c = await counterContext(req);
    return { branchId: String(c.branchId), counters: await counters.list(req.db, c) };
  })
);
router.post(
  '/receipt-counters/check',
  wrap(async (req) => {
    const c = await counterContext(req);
    const id = await counters.begin(req.db, c, req.handsetDevice, req.body?.counter);
    if (!id) mobile.fail('Counter unavailable or busy. Refresh the list and try again.', 409);
    require('../helpers/print-pace').announceJob(c.branchId);
    require('../helpers/bill-notify').notifyBillRequested({ branchId: c.branchId, count: 1 });
    return { id };
  })
);
router.get(
  '/receipt-counters/:counter/:id',
  wrap(async (req) => {
    const c = await counterContext(req);
    return {
      state: await counters.status(req.db, c, req.handsetDevice, req.params.counter, req.params.id),
    };
  })
);
const enqueueReceipt = wrap(async (req) => {
  const c = await mobile.context(req);
  if (!mobile.allowed(req.user, 'sales') || !req.handsetDevice)
    mobile.fail('This device cannot print.', 403);
  if (!mobile.allowed(req.user, 'pos', 'reprint_receipt'))
    mobile.fail('Receipt printing is not permitted for this user.', 403);
  const { id, saleId, document } = req.body || {};
  const target = req.params.counter;
  if (target && !counters.valid(target)) mobile.fail('Select a valid counter.', 400);
  if (typeof id !== 'string' || id.length > 120 || !['receipt', 'test'].includes(document))
    mobile.fail('Invalid print request.');
  if (document === 'test' && id.startsWith('receipt:')) mobile.fail('Invalid test identity.', 400);
  let payload;
  if (document === 'receipt') {
    if (id !== 'receipt:' + saleId) mobile.fail('Invalid receipt identity.');
    const key = mobile.hash(
      [String(c.license), String(c.branchId), req.handsetDevice, saleId].join(':')
    );
    const intent = await req.db.collection('mobile_sales').findOne({
      _id: key,
      state: 'complete',
      userId: c.userId,
      license: c.license,
      branchId: c.branchId,
      policyReview: { $exists: false },
    });
    if (!intent) mobile.fail('Sync this sale before sending its receipt to the till.', 409);
    const sale = await req.db
      .collection('sales')
      .findOne({ _id: intent.serverId, license: c.license, branch_id: c.branchId });
    payload = require('../helpers/bill-payload').buildBillPayload(sale, c.branch);
    payload.payments =
      intent.sale.payment.method === 'split'
        ? [
            { label: 'Cash', amount: intent.sale.payment.cashAmount / 100 },
            {
              label:
                intent.sale.payment.status === 'verified'
                  ? 'UPI (Razorpay verified)'
                  : 'UPI (staff confirmed)',
              amount: intent.sale.payment.upiAmount / 100,
            },
          ]
        : [
            {
              label:
                intent.sale.payment.method === 'upi'
                  ? intent.sale.payment.status === 'verified'
                    ? 'UPI (Razorpay verified)'
                    : 'UPI (staff confirmed)'
                  : sale.payment_mode || intent.sale.payment.method,
              amount:
                intent.sale.payment.method === 'cash'
                  ? intent.sale.payment.received / 100
                  : intent.sale.total / 100,
            },
          ];
    if (intent.sale.payment.method === 'multiple') {
      payload.payments = intent.sale.payment.rows.map((r) => ({
        label: r.label,
        amount: r.applied / 100,
      }));
      payload.change = intent.sale.payment.rows.reduce((sum, r) => sum + r.change, 0) / 100;
    }
    if (intent.sale.payment.method === 'cash') payload.change = intent.sale.payment.change / 100;
    payload.title = 'RECEIPT';
    if (payload.receiptDocument)
      Object.assign(payload.receiptDocument, {
        receipt_settled: true,
        payment_mode: sale.payment_mode || intent.sale.payment.method,
        received_amount:
          intent.sale.payment.method === 'cash'
            ? intent.sale.payment.received / 100
            : intent.sale.payment.method === 'multiple'
              ? intent.sale.payment.rows.reduce((sum, r) => sum + r.received, 0) / 100
              : intent.sale.total / 100,
        change_amount: ['cash', 'multiple'].includes(intent.sale.payment.method)
          ? payload.change
          : 0,
      });
  } else
    payload = {
      storeName: c.branch.branch_name || 'Posnic',
      billNo: 'TEST (NOT A SALE)',
      items: [{ name: 'MOBILE POS TEST PRINT', qty: 1, rate: 0, amount: 0 }],
      total: 0,
    };
  const jobId = new ObjectId(
    mobile.hash(String(c.branchId) + ':' + req.handsetDevice + ':' + id).slice(0, 24)
  );
  const Model = require('../models/print-job.model');
  const previous = await Model.findOne({ _id: jobId, branch_id: c.branchId }).lean();
  if (previous) {
    if ((previous.counter_id || null) !== (target || null))
      mobile.fail('Already sent. Check the original counter.', 409);
    return { id: String(jobId), status: previous.status };
  }
  if (target && !(await counters.verified(req.db, c, req.handsetDevice, target)))
    mobile.fail('Check this counter is online and ready before printing.', 409);
  await Model.updateOne(
    { _id: jobId },
    {
      $setOnInsert: {
        branch_id: c.branchId,
        counter_id: target || null,
        till_id: target ? 'counter:' + target : c.config.tillId || null,
        kind: 'bill',
        payload,
        label: 'Mobile POS receipt',
        status: 'queued',
        created_at: new Date(),
      },
    },
    { upsert: true }
  );
  const stored = await Model.findOne({ _id: jobId, branch_id: c.branchId }).lean();
  if (!stored || (stored.counter_id || null) !== (target || null))
    mobile.fail('Check the original counter.', 409);
  require('../helpers/print-pace').announceJob(c.branchId);
  require('../helpers/bill-notify').notifyBillRequested({ branchId: c.branchId, count: 1 });
  return { id: String(jobId), status: 'queued' };
});
router.post('/print-jobs', enqueueReceipt);
router.post('/receipt-counters/:counter/print-jobs', enqueueReceipt);
async function receiptStatus(req) {
  const c = await mobile.context(req);
  if (
    !req.handsetDevice ||
    !mobile.allowed(req.user, 'sales') ||
    !mobile.allowed(req.user, 'pos', 'reprint_receipt')
  )
    mobile.fail('This device cannot inspect receipt jobs.', 403);
  const saleId = req.params.saleId;
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(saleId)) mobile.fail('Invalid sale identity.');
  const key = mobile.hash(
    [String(c.license), String(c.branchId), req.handsetDevice, saleId].join(':')
  );
  const intent = await req.db.collection('mobile_sales').findOne({
    _id: key,
    state: 'complete',
    userId: c.userId,
    license: c.license,
    branchId: c.branchId,
  });
  if (!intent) mobile.fail('Receipt not available to this user.', 404);
  const jobId = new ObjectId(
    mobile.hash(String(c.branchId) + ':' + req.handsetDevice + ':receipt:' + saleId).slice(0, 24)
  );
  const Model = require('../models/print-job.model');
  const original = await Model.findOne({ _id: jobId, branch_id: c.branchId }).lean();
  const latest =
    original?.counter_id &&
    (await Model.findOne({
      receipt_root: jobId,
      branch_id: c.branchId,
      counter_id: original.counter_id,
    })
      .sort({ receipt_copy: -1 })
      .lean());
  return { c, Model, jobId, saleId, job: latest || original };
}
router.get(
  '/print-jobs/:saleId',
  wrap(async (req) => {
    const { job, saleId } = await receiptStatus(req);
    const states = ['queued', 'printing', 'needs_attention', 'done', 'failed'];
    return {
      saleId,
      state: job && states.includes(job.status) ? job.status : 'not_found',
      ...(job?.counter_id && job.status === 'done'
        ? { completedJob: String(job._id), counter: job.counter_id }
        : {}),
    };
  })
);
// Only an explicit request against the last completed copy may create another.
// Retries of the same confirmation share one ID even after the next copy finishes.
router.post(
  '/receipt-counters/:counter/reprint/:saleId',
  wrap(async (req) => {
    const { c, Model, jobId, job } = await receiptStatus(req);
    const { counter } = req.params;
    const { completedJob, confirm } = req.body || {};
    if (
      !counters.valid(counter) ||
      confirm !== true ||
      typeof completedJob !== 'string' ||
      !/^[a-f0-9]{24}$/.test(completedJob)
    )
      mobile.fail('Confirm the printed receipt first.', 400);
    if (!job || job.counter_id !== counter) mobile.fail('Check the original counter.', 409);
    const id = new ObjectId(mobile.hash('copy:' + jobId + ':' + completedJob).slice(0, 24));
    const existing = await Model.findOne({
      _id: id,
      branch_id: c.branchId,
      receipt_root: jobId,
      counter_id: counter,
    }).lean();
    if (existing) return { id: String(id), status: existing.status };
    if (
      String(job._id) !== completedJob ||
      job.status !== 'done' ||
      !(await counters.verified(req.db, c, req.handsetDevice, counter))
    )
      mobile.fail('Check the original counter and receipt status.', 409);
    await Model.updateOne(
      { _id: id },
      {
        $setOnInsert: {
          branch_id: c.branchId,
          counter_id: counter,
          till_id: job.till_id,
          kind: 'bill',
          payload: job.payload,
          label: 'Mobile POS receipt copy',
          status: 'queued',
          created_at: new Date(),
          receipt_root: jobId,
          receipt_copy: (job.receipt_copy || 0) + 1,
        },
      },
      { upsert: true }
    );
    require('../helpers/print-pace').announceJob(c.branchId);
    require('../helpers/bill-notify').notifyBillRequested({ branchId: c.branchId, count: 1 });
    return { id: String(id), status: 'queued' };
  })
);
module.exports = router;
