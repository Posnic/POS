'use strict';

const express = require('express');
const controller = require('../controllers/ask-posnic.controller');
const { protect } = require('../middleware/auth');
const { knowledgeUpload } = require('../middleware/upload');
const { rateLimit } = require('express-rate-limit');

const router = express.Router();
router.use(protect);
router.use(require('../services/ai-assist-operator').requireOperator);
router.use(
  rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      const seconds = Math.max(1, Number(res.get('Retry-After')) || 60);
      res
        .set('Retry-After', String(seconds))
        .status(429)
        .json({
          type: 'error',
          code: 'ASSIST_RATE_LIMIT',
          retry_after_seconds: seconds,
          message: `AI Assist reached its request limit. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}. This request did not run.`,
        });
    },
    keyGenerator: (req) => {
      // Editing a cart must not exhaust the same operator's confirmation quota.
      const bucket =
        req.method === 'POST' && /^\/cash-sales\/calculate\/?$/i.test(req.path)
          ? 'draft-pricing'
          : 'assist';
      return `${bucket}:${String(req.tenantContext?.licenseId || req.user?.license || '')}:${String(req.user?._id || req.user?.id || '')}`;
    },
  })
);
const beta = require('../services/ai-assist-beta');
const models = require('../services/ai-assist-models');
router.use(beta.guard);
const access = require('../services/ai-assist-access');
// New non-read operations, including extension routes, require write mode
// unless deliberately exempted here. Use Express's own exact route matching
// so a status endpoint never grants access to a child action or another verb.
// Exemption only skips the mode check. Authentication, tenant, feature and
// service permissions (including final authorization at commit) still apply.
const modePolicy = express.Router();
const continueToHandler = (_req, _res, next) => next('router');
modePolicy.put('/access', continueToHandler);
modePolicy.delete(['/history', '/history/:id'], continueToHandler);
modePolicy.post(
  [
    // Chat, support, and personal feedback.
    '/ask',
    '/dictate',
    '/support',
    '/feedback',
    '/exchanges/:id/rating',
    // Lookups, previews and recovery. Services can require stricter access.
    '/cash-sales/search',
    '/cash-sales/calculate',
    '/cash-sales/preview',
    '/cash-sales/:id/status',
    '/cash-sales/:id/cancel',
    '/receipts/:id/refund-status',
    '/receipts/:id/refund-preview',
    '/restaurant/tickets/preview',
    '/restaurant/review-lines',
    '/restaurant/cart-line',
    '/purchases/search',
    '/physical-stock/search',
    '/reviews/:id/cancel',
    '/files/preview',
    '/deliveries/review',
    '/deliveries/status',
    '/supplier-payments/review',
    '/supplier-payments/status',
    // Report verification and export. Do not grant a wildcard under /reports.
    '/reports/purchase-review',
    '/reports/expenses',
    '/reports/accounts',
    '/reports/tax',
    '/reports/cash-flow',
    '/reports/registers',
    '/reports/earnings',
    '/reports/business-health',
    '/reports/customer-profile',
    '/reports/payment-reminders/verify',
    '/reports/supplier-balances',
    '/reports/supplier-prices',
    '/reports/purchase-orders',
    '/reports/settlements',
    '/reports/stock-movements/verify',
    '/reports/stock-planning',
    '/reports/product-ranking',
    '/reports/catalog',
    '/reports/sales',
    '/reports/item-options',
  ],
  continueToHandler
);
const settingsGuard = access.guard('settings');
modePolicy.use(['/schedules', '/shop-models'], (req, res, next) =>
  settingsGuard(req, res, (error) => (error ? next(error) : next('router')))
);
modePolicy.use(access.guard('write'));
router.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  return modePolicy(req, res, next);
});
const catalog = require('../services/ai-assist-catalog');
const files = require('../services/ai-assist-files');
const endpoint = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const verifiedRead = require('../services/ai-assist-verified-read');
const readEndpoint = (fn, options) => endpoint(verifiedRead(fn, options));
// All item pickers are read-only, even when the next step edits a transaction.
// Older clients omit report_branch. Never use a supplied ID to select a tenant.
const itemSearch = (fn, { requireWriteMode = true } = {}) =>
  readEndpoint(
    (req, res) => {
      const outlet = req.body?.report_branch;
      if (outlet !== undefined && outlet !== String(req.tenantContext.branchId))
        return res.status(403).json({
          type: 'error',
          message: 'The outlet changed. Search again in the current outlet.',
        });
      return fn(req, res);
    },
    { requireWriteMode }
  );
const reportItemSearch = (fn) => itemSearch(fn, { requireWriteMode: false });
const shopModels = require('../services/ai-assist-shop-models');
router.post('/shop-models/catalog', endpoint(shopModels.catalog));
router.post('/shop-models', require('../config/demo-mode').demoGuard, endpoint(shopModels.save));
router.delete(
  '/shop-models/:id',
  require('../config/demo-mode').demoGuard,
  endpoint(shopModels.remove)
);
const kitchen = require('../services/ai-assist-kitchen');
router.post(
  '/restaurant/enable',
  endpoint(async (req, res) => {
    await access.requireMode(req, 'settings');
    const platform = require('../services/ask-posnic-platform.service');
    const { allowed } = require('../services/ai-assist-operator');
    const prefs = await platform.getPreferences(req);
    const branch = platform.scope(req).branch_id;
    if (
      !allowed(req.user, 'setting', 'write') ||
      !allowed(req.user, 'branch', 'write') ||
      !platform.capabilityAllowed(prefs, 'actions', req.user)
    )
      catalog.fail('Settings access is required.', 403);
    await require('../services/ai-assist-feature-review').consumeRestaurant(req);
    const conversation = req.body.conversation_id;
    const SettingsRepository = require('../repositories/settings.repository');
    const saved = await new SettingsRepository().saveGroup(
      'features',
      { table_options: true },
      { branchId: branch, licenseId: platform.scope(req).license },
      { level: 'branch' }
    );
    if (!saved.status) catalog.fail(saved.message);
    const state = await beta.featureState(branch, platform.scope(req).license);
    if (!state.restaurant)
      catalog.fail('Check Restaurant in Features. The change could not be verified.', 409);
    const data = {
      enabled_outlet: branch,
      intent: 'help',
      mode: 'feature_guide',
      feature: 'restaurant',
      answer:
        'Restaurant is on. Add your tables in Restaurant settings, then open KOT to take the first order.',
      page: 'settings/tableorder',
      conversation_id: conversation,
    };
    await platform.saveMessage(req, conversation, 'assistant', data);
    await platform.audit(req, 'restaurant_enabled', { branch_id: branch });
    return res.json({ type: 'success', data });
  })
);
router.get('/restaurant/tables', readEndpoint(kitchen.destinations));
router.post('/restaurant/tickets/preview', endpoint(kitchen.preview));
router.post('/restaurant/tickets/:id/confirm', endpoint(kitchen.confirm));
router.post(
  '/printer/sample',
  endpoint(async (req, res) => {
    const prefs = await require('../services/ask-posnic-platform.service').getPreferences(req);
    if (!require('../services/ai-assist-receipts').canPrintReceipt(req, prefs))
      return res
        .status(403)
        .json({ type: 'error', message: 'Your role needs sales and receipt reprint permission.' });
    await verifiedRead.begin(req, prefs)();
    await access.requireMode(req, 'write');
    return res.json({ type: 'success', data: { permitted: true } });
  })
);
router.post(
  '/receipts/:id/refund-status',
  endpoint(require('../services/ai-assist-receipts').refundStatus)
);
router.post(
  '/receipts/:id/refund-confirm',
  endpoint(require('../services/ai-assist-receipts').confirmRefund)
);
router.post(
  '/receipts/:id/refund-preview',
  endpoint(require('../services/ai-assist-receipts').previewRefund)
);
router.post('/receipts/:id/print', endpoint(require('../services/ai-assist-receipts').dispatch));
router.get(
  '/receipts/:id/print/:requestId',
  readEndpoint(require('../services/ai-assist-receipts').printStatus)
);
const reviewRestaurantLines = (forCart) =>
  readEndpoint(
    async (req, res) => {
      await kitchen.authorize(req, forCart);
      if (forCart) {
        if (
          typeof req.body?.item_id !== 'string' ||
          !/^[a-f\d]{24}$/i.test(req.body.item_id) ||
          typeof req.body.qty !== 'number' ||
          !Number.isFinite(req.body.qty)
        )
          catalog.fail('Review the item and quantity again.');
      }
      const model = await require('../controllers/dashboard.controller').ensureContext(req);
      let lines;
      const linesText = forCart ? req.body.qty + ' x ' + req.body.item_id : req.body?.lines_text;
      try {
        ({ lines } = await require('../services/ask-posnic-sale-draft.service').prepare(model, {
          lines_text: linesText,
        }));
      } catch (error) {
        catalog.fail(error.message);
      }
      if (forCart && lines[0]?.item_id !== req.body.item_id)
        catalog.fail('This item changed. Review the document again.');
      return res.json({
        type: 'success',
        data: { lines: lines.map(({ item_id, item_name, qty }) => ({ item_id, item_name, qty })) },
      });
    },
    { requireWriteMode: forCart }
  );
router.post('/restaurant/review-lines', reviewRestaurantLines(false));
router.post('/restaurant/cart-line', reviewRestaurantLines(true));
router.post('/purchases/search', itemSearch(controller.purchaseSearch));
router.post('/cash-sales/search', itemSearch(require('../services/ai-assist-cash-sales').search));
router.post(
  '/cash-sales/:id/repair-stock',
  endpoint(require('../services/ai-assist-cash-sales').repairStock)
);
router.post(
  '/cash-sales/:id/status',
  endpoint(require('../services/ai-assist-cash-sales').checkoutStatus)
);
router.post('/cash-sales/:id/cancel', endpoint(require('../services/ai-assist-cash-sales').cancel));
router.post('/cash-sales/:id/hold', (req, res, next) =>
  require('../services/ai-assist-cash-sales').confirm(req, res, next, true).catch(next)
);
router.post('/cash-sales/:id/confirm', (req, res, next) =>
  require('../services/ai-assist-cash-sales').confirm(req, res, next).catch(next)
);
router.post(
  '/cash-sales/calculate',
  endpoint(async (req, res) => {
    const data = await require('../services/ai-assist-cash-sales').calculate(req);
    res.json({ type: 'success', data });
  })
);
router.post(
  '/cash-sales/preview',
  endpoint(async (req, res) => {
    const data = await require('../services/ai-assist-cash-sales').preview(
      req,
      req.body?.lines_text
    );
    res.json({ type: 'success', data });
  })
);
router.post('/reports/stock-planning', readEndpoint(controller.stockPlanningExport));
router.post(
  '/reports/purchase-review',
  readEndpoint(require('../services/ai-assist-order-check').checkExport)
);
router.post(
  '/reports/expenses',
  readEndpoint(require('../services/ai-assist-spending').checkExport)
);
router.post(
  '/reports/accounts',
  readEndpoint(require('../services/ai-assist-open-accounts').checkExport)
);
router.post(
  '/reports/tax',
  readEndpoint(require('../services/ai-assist-tax-statement').checkExport)
);
router.post(
  '/reports/cash-flow',
  readEndpoint(require('../services/ai-assist-cash-flow').checkExport)
);
router.post(
  '/reports/registers',
  readEndpoint(require('../services/ai-assist-registers').checkExport)
);
router.post(
  '/reports/earnings',
  readEndpoint(require('../services/ai-assist-earnings').checkExport)
);
router.post(
  '/reports/business-health',
  readEndpoint(require('../services/ai-assist-business-health').checkExport)
);
router.post(
  '/reports/customer-profile',
  readEndpoint(require('../services/ai-assist-customer-purchases').checkExport)
);
router.post(
  '/reports/payment-reminders/verify',
  readEndpoint(require('../services/ai-assist-receivables').verifyDraft)
);
router.post(
  '/reports/supplier-balances',
  readEndpoint(require('../services/ai-assist-supplier-balances').exportRows)
);
router.post(
  '/reports/supplier-prices',
  readEndpoint(require('../services/ai-assist-supplier-prices').exportRows)
);
router.post(
  '/reports/purchase-orders',
  readEndpoint(require('../services/ai-assist-outstanding-orders').exportRows)
);
router.post(
  '/reports/settlements',
  readEndpoint(require('../services/ai-assist-settlements').compare)
);
router.post(
  '/reports/product-ranking',
  readEndpoint(require('../services/ai-assist-product-ranking').exportRows)
);
router.post(
  '/reports/catalog',
  readEndpoint(require('../services/ai-assist-catalog-review').exportRows)
);
router.post(
  '/reports/item-options',
  reportItemSearch(require('../services/ai-assist-price-estimate').search)
);
router.post(
  '/reports/sales',
  readEndpoint(async (req, res) => {
    const platform = require('../services/ask-posnic-platform.service');
    const dashboard = require('../controllers/dashboard.controller');
    const prefs = await platform.getPreferences(req);
    if (!require('../services/ai-assist-invoice-list').canExport(req, prefs))
      return res.status(403).json({ type: 'error', message: 'Sales report access is required.' });
    const { report_branch, from, to, tender, after, latest, payment_details } = req.body || {};
    const start = from === null ? null : new Date(from),
      end = new Date(to);
    if (
      report_branch !== String(req.tenantContext.branchId) ||
      (from !== null && (typeof from !== 'string' || !Number.isFinite(+start))) ||
      typeof to !== 'string' ||
      !Number.isFinite(+end) ||
      (start && start > end) ||
      (payment_details !== undefined &&
        (payment_details !== true || latest !== undefined || tender != null || !start)) ||
      (latest !== undefined &&
        (!Number.isInteger(latest) || latest < 1 || latest > 100 || after != null)) ||
      (after != null && (typeof after !== 'string' || !/^[a-f\d]{24}$/i.test(after))) ||
      (tender != null && !['cash', 'card', 'credit card', 'debit card', 'upi'].includes(tender))
    )
      return res
        .status(400)
        .json({ type: 'error', message: 'Run the sales report again for this outlet.' });
    const model = await dashboard.ensureContext(req);
    const data = await require('../services/ai-assist-largest-bill').read(
      req,
      model,
      'custom',
      tender || '',
      latest ? 'recent_sales' : 'export_sales',
      { start_date: start, end_date: end, label: 'selected dates', after, payment_details },
      undefined,
      undefined,
      latest ? { count: latest } : undefined
    );
    if (latest) {
      const rows = data.recent_sales.entries.map(({ id, receipt, date, amount }) => ({
        id,
        receipt,
        date,
        amount,
      }));
      return res.json({ type: 'success', data: { scope: data.scope, rows } });
    }
    return res.json({ type: 'success', data });
  })
);
router.put('/access', endpoint(access.set));
router.get(
  '/orders/status',
  readEndpoint(async (req, res) => {
    const service = require('../services/ai-assist-workflows'),
      prefs = await require('../services/ask-posnic-platform.service').getPreferences(req);
    return res.json({ type: 'success', data: { answer: await service.orderStatus(req, prefs) } });
  })
);
router.post('/files/preview', endpoint(files.preview));
router.get('/files/:id/recovery', readEndpoint(files.recover));
router.post('/files/:id/confirm', endpoint(files.confirm));
router.post(
  '/physical-stock/search',
  itemSearch(require('../services/ai-assist-physical-stock').search)
);
router.post(
  '/physical-stock/:id/:action',
  endpoint(require('../services/ai-assist-physical-stock').decide)
);
router.post('/transfers/:id/:action', endpoint(require('../services/ai-assist-transfer').decide));
router.post('/reviews/:id/confirm', endpoint(catalog.confirm));
router.post('/reviews/:id/cancel', endpoint(catalog.cancel));
router.get('/tax-rates/:id', readEndpoint(catalog.taxDetails));
router.get('/catalog/:id', readEndpoint(catalog.details));
const assistSettings = require('../services/ai-assist-settings');
function changeSetting(route) {
  return endpoint(async (req, res) => {
    const platform = require('../services/ask-posnic-platform.service');
    const preferences = await platform.getPreferences(req);
    await assistSettings.authorize(req, route, preferences);
    assistSettings.validate(route, req.body);
    await require('../services/ai-assist-feature-review').consumeSetting(req, route, preferences);
    const data = await assistSettings.applyReviewed(req, route);
    res.json({ type: 'success', data });
  });
}
router.patch('/receipt-auto-print', changeSetting('receipt-auto-print'));
router.patch('/receipt-footer', changeSetting('receipt-footer'));
router.patch('/response-language', changeSetting('response-language'));
router.patch(
  '/shop-models/:id',
  require('../config/demo-mode').demoGuard,
  endpoint(shopModels.change)
);
// A change detector for already-rendered data. This never grants access.
function operatorRevision(req, prefsForAccess) {
  const platform = require('../services/ask-posnic-platform.service');
  return require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        require('../services/ai-assist-operator').operatorScope(req),
        req.user.role,
        req.user.usertype,
        req.user.access,
        req.assistAccess.cloud,
        req.assistAccess.restaurant,
        ...['help', 'insights', 'actions'].map((name) =>
          platform.capabilityAllowed(prefsForAccess, name, req.user)
        ),
      ])
    )
    .digest('hex');
}

async function verifyStockMovementExport(req, res) {
  const platform = require('../services/ask-posnic-platform.service');
  const prefs = await platform.getPreferences(req);
  const { branch_id } = platform.scope(req);
  res.set('Cache-Control', 'no-store');
  const verify = verifiedRead.begin(req, prefs);
  if (
    !branch_id ||
    branch_id !== req.body?.report_branch ||
    !req.assistAccess?.cloud ||
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !require('../services/ai-assist-stock-movements').canRead(req) ||
    !(await require('../services/ai-assist-stock-outliers').visibleActors(req, req.body))
  )
    return res
      .status(403)
      .json({ type: 'error', message: 'Run the stock report again with your current access.' });
  const ledger =
    req.body.ledger_export === undefined
      ? {}
      : await require('../services/ai-assist-stock-movements').exportLedger(
          req,
          prefs,
          req.body.ledger_export
        );
  await verify();
  return res.json({
    type: 'success',
    data: { branch_id, accessRevision: operatorRevision(req, prefs), ...ledger },
  });
}
router.post('/reports/stock-movements/verify', endpoint(verifyStockMovementExport));

router.get(
  '/access',
  endpoint(async (req, res) => {
    const platform = require('../services/ask-posnic-platform.service');
    const prefsForAccess = await platform.getPreferences(req);
    const accessRevision = operatorRevision(req, prefsForAccess);
    res.set('Cache-Control', 'no-store');
    if (req.query.check === 'revision')
      return res.json({ type: 'success', data: { accessRevision } });
    if (req.query.check === 'campaign') return controller.campaignAccess(req, res, prefsForAccess);
    if (req.query.check === 'stock-ageing') {
      const { branch_id } = platform.scope(req);
      if (
        !branch_id ||
        req.query.branch !== branch_id ||
        !require('../services/ai-assist-stock-ageing').canRead(req, prefsForAccess)
      )
        return res
          .status(403)
          .json({ type: 'error', message: 'Inventory ageing access is required for this outlet.' });
      await verifiedRead.begin(req, prefsForAccess)();
      return res.json({ type: 'success', data: { accessRevision, branch_id } });
    }
    const prefs = await shopModels.preferences(req);
    const all = (await shopModels.list(req)).map((m) => ({
      ...m,
      visible: prefs.visible?.[m.id.slice(5)] !== false,
    }));
    const visible = all.filter((m) => m.visible);
    return res.json({
      type: 'success',
      data: {
        ...req.assistAccess,
        accessRevision,
        ...(await files.recoverySummary(req)),
        scheduleOwner: controller.scheduleOwner(req),
        reviewOperator: String(req.user._id),
        operatorScope: require('../services/ai-assist-operator').operatorScope(req),
        models: {
          ...models.options(req),
          shop: visible,
          defaultModel: visible.some((m) => m.id === prefs.defaultModel)
            ? prefs.defaultModel
            : 'standard',
          configured: shopModels.owner(req) ? all : undefined,
          publicDemo: require('../config/demo-mode').isDemoMode(),
          canConfigure: shopModels.owner(req),
          configurationScope: shopModels.owner(req)
            ? require('../services/ai-assist-operator').operatorScope(req)
            : undefined,
          endpoints: shopModels.owner(req) ? shopModels.endpoints() : [],
        },
        mode: await access.get(req),
      },
    });
  })
);
router.post('/support', require('../config/demo-mode').demoGuard, endpoint(beta.support));
router.post('/dictate', beta.dictate);
router.get('/capabilities', endpoint(controller.capabilities.bind(controller)));
router.get('/status', endpoint(controller.status.bind(controller)));
router.get('/preferences', readEndpoint(controller.preferences.bind(controller)));
router.put('/preferences', controller.savePreferences.bind(controller));
router.get('/recovery', readEndpoint(controller.recoveryStatus.bind(controller)));
const archive = require('../services/ai-assist-archive');
router.post('/exchanges/:id/rating', endpoint(archive.rate));
router.post(
  '/ask',
  models.authorize,
  require('../services/ask-posnic-metrics.service').observe,
  archive.resume,
  archive.capture,
  controller.ask.bind(controller)
);
// Draft content and source lists belong only to the current operator's review.
router.use('/documents', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.get('/documents', readEndpoint(controller.documents.bind(controller)));
router.get('/documents/:id', readEndpoint(controller.document.bind(controller)));
router.post('/documents', controller.addDocument.bind(controller));
router.post(
  '/documents/upload',
  // Authorize before buffering an upload or inspecting its content type.
  (req, res, next) =>
    require('../utils/access-resolver').isShopAdmin(req.user)
      ? next()
      : res.status(403).json({ type: 'error', message: 'Owner access is required.', data: null }),
  knowledgeUpload.single('file'),
  controller.uploadDocument.bind(controller)
);
router.post('/documents/import-bundle', controller.importKnowledgeBundle.bind(controller));
router.patch('/documents/:id/status', controller.documentStatus.bind(controller));
const historyStore = require('../services/ask-posnic-platform.service');
router.get('/history/manage', readEndpoint(historyStore.historyPage));
router.get('/history/:id', readEndpoint(controller.history.bind(controller)));
router.delete('/history/:id', endpoint(historyStore.removeChat));
router.get('/history', readEndpoint(controller.history.bind(controller)));
router.delete('/history', controller.deleteHistory.bind(controller));
router.get('/audit', readEndpoint(controller.audit.bind(controller)));
router.post('/feedback', controller.feedback.bind(controller));
router.post(
  '/actions/format-document-text',
  models.authorize,
  endpoint(controller.readPdfPage.bind(controller))
);
router.post(
  '/actions/read-pdf-page',
  models.authorize,
  endpoint(controller.readPdfPage.bind(controller))
);
router.post('/checkout/preview', controller.previewSale.bind(controller));
router.post('/actions/draft', controller.createDraft.bind(controller));
router.post('/deliveries/review', endpoint(require('../services/ai-assist-delivery').review));
router.post('/deliveries/status', endpoint(require('../services/ai-assist-delivery').status));
router.post('/deliveries/confirm', endpoint(require('../services/ai-assist-delivery').confirm));
router.post(
  '/supplier-payments/review',
  endpoint(require('../services/ai-assist-supplier-balances').review)
);
router.post(
  '/supplier-payments/status',
  endpoint(require('../services/ai-assist-supplier-balances').status)
);
router.post(
  '/supplier-payments/confirm',
  endpoint(require('../services/ai-assist-supplier-balances').confirm)
);
router.post('/expenses/decision', endpoint(require('../services/ai-assist-expenses').decide));
router.post(
  '/invoices/payment',
  endpoint(require('../services/ai-assist-invoice-payment').confirm)
);
router.post('/quotes/invoice', endpoint(require('../services/ai-assist-quote-invoice').confirm));
router.post('/actions/confirm', controller.confirmDraft.bind(controller));
router.get('/actions', readEndpoint(controller.actionHistory.bind(controller)));
router.get('/actions/:id', endpoint(controller.actionOutcome.bind(controller)));
router.post('/actions/:id/cancel', endpoint(controller.cancelDraft.bind(controller)));
router.post('/actions/:id/resume', controller.resumeDraft.bind(controller));
router.get('/supplier-messages', readEndpoint(controller.supplierMessages.bind(controller)));
router.get('/schedules', readEndpoint(controller.listSchedules.bind(controller)));
router.post('/schedules', controller.saveSchedule.bind(controller));
router.delete('/schedules/:id', controller.removeSchedule.bind(controller));
router.post('/schedules/:id/run', controller.runScheduleNow.bind(controller));
router.post('/schedules/:id/pause', controller.pauseSchedule.bind(controller));
router.post('/schedules/:id/resume', controller.resumeSchedule.bind(controller));
router.post('/schedules/run-due', controller.runSchedules.bind(controller));

router.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  return res.status(error.statusCode || 500).json({
    type: 'error',
    message: error.statusCode ? error.message : 'AI Assist could not complete the request.',
    ...(req.path === '/reports/catalog' &&
    error.statusCode === 403 &&
    error.code === 'ASSIST_CATALOG_FINANCIALS'
      ? { code: error.code }
      : {}),
    ...(['/cash-sales/calculate', '/cash-sales/preview'].includes(req.path) &&
    Number.isInteger(error.unavailableLine) &&
    error.unavailableLine >= 1 &&
    error.unavailableLine <= 30
      ? { unavailable_line: error.unavailableLine }
      : {}),
  });
});
module.exports = router;
