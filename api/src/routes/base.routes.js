const express = require('express');
const router = express.Router();
const BaseController = require('../controllers/base.controller');
const { protect, optionalProtect } = require('../middleware/auth');
const pkg = require('../../package.json');
const { rateLimit } = require('express-rate-limit');
const feedbackController = require('../controllers/help-feedback.controller');

const baseController = new BaseController();
const bindController = (handler) => handler.bind(baseController);

// Available to signed-in Community and Cloud users without Messaging or a
// paid sync subscription. No business data is written or queued for sync.
router.get('/help-feedback', protect, feedbackController.getContext);
router.post(
  '/help-feedback',
  protect,
  rateLimit({
    windowMs: 60000,
    limit: 3,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) =>
      `${req.tenantContext?.licenseId || ''}:${req.user?._id || req.user?.id || ''}`,
    handler: (_req, res) =>
      res
        .status(429)
        .json({ type: 'error', message: 'Please wait a minute before sending another message.' }),
  }),
  feedbackController.submit
);

// Health check endpoints (no auth required)
router.get('/', (req, res) => {
  return baseController.success(res, { status: 'running' }, 'API is running');
});

/*
 * Health, at two levels of detail.
 *
 * This used to answer every caller with the exact Node version, the platform,
 * the environment name and live memory figures. A monitor needs none of that -
 * it needs to know whether the answer arrives - while an attacker choosing
 * which published Node vulnerability to try wants precisely that list, and this
 * endpoint handed it over without being asked for a password.
 *
 * So the public answer is whether it is up. The detail is still there for
 * anyone who has logged in, which is who was ever meant to read it.
 */
router.get('/health', optionalProtect, async (req, res) => {
  // Only the explicit routing probe needs a database read. The opaque value
  // identifies this installation, never the process token, license or owner.
  if (req.get?.('x-shop-route') === '1') {
    res.set('Cache-Control', 'no-store');
    try {
      const receipt = await req.db.collection('installation_receipts').findOne(
        {},
        { sort: { completedAt: -1 }, projection: { _id: 0, routeId: 1 } }
      );
      // Older installations have no creation receipt. A verified binding
      // records only the routing identity, never a synthetic installation.
      const record = receipt || await req.db.collection('shop_route_bindings').findOne(
        { _id: 'legacy' },
        { projection: { _id: 0, routeId: 1 } }
      );
      if (typeof record?.routeId !== 'string' || !/^[a-f0-9-]{36}$/.test(record.routeId)) {
        return res.sendStatus(404);
      }
      return res.json({ status: 'UP', routeId: record.routeId });
    } catch {
      return res.sendStatus(503);
    }
  }
  const health = {
    status: 'UP',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  };

  if (req.user) {
    Object.assign(health, {
      /*
       * Which build is answering this till.
       *
       * A cloud shop has no installer to read a number off, so this is
       * the only version it can be asked for. It sits inside the
       * signed-in half deliberately: the reasoning above about not
       * handing an unauthenticated caller a shopping list applies to the
       * build number as much as to the Node version.
       */
      version: pkg.version,
      memory: process.memoryUsage(),
      node: process.version,
      platform: process.platform,
      env: process.env.NODE_ENV || 'development',
    });
  }

  return baseController.success(res, health, 'API is healthy');
});

// Autocomplete/suggestion endpoints
router.get(
  '/autoSuggestionTableField',
  protect,
  bindController(baseController.autoSuggestionTableField)
);
router.get(
  '/autoSuggestionReportTableField',
  protect,
  bindController(baseController.autoSuggestionReportTableField)
);
router.get('/getDefaultSuggest', protect, bindController(baseController.getDefaultSuggest));

module.exports = router;
