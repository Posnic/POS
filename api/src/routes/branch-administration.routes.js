'use strict';
const router = require('express').Router();
const { protect } = require('../middleware/auth');
const { loginLimiter } = require('../middleware/auth-rate-limit');
const confirmInstallationOwner = require('../middleware/confirm-installation-owner');
const service = require('../services/branch-administration');

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.secure && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
    return res.status(403).json({ error: 'Open this panel over HTTPS or on the till itself.' });
  }
  next();
});
const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (error) {
    const code = [400, 403].includes(error.status) ? error.status : 503;
    res
      .status(code)
      .json({ error: code === 503 ? 'Branch administration is unavailable.' : error.message });
  }
};
router.get('/panel', (req, res) => res.sendFile('branch-administration.html', { root: __dirname }));
router.get('/panel.js', (req, res) =>
  res.sendFile('branch-administration-panel.js', { root: __dirname })
);
router.post(
  '/owner/:branch/:command',
  protect,
  loginLimiter,
  handle(async (req) => {
    const owner = await confirmInstallationOwner(req);
    return service.manage(req.db, owner, req.params.branch, req.params.command, req.body);
  })
);
router.post(
  '/actions/:action',
  handle((req) => {
    const token = /^Bearer (branchadm_[a-f0-9]{64}\.[a-f0-9]{64})$/.exec(
      req.get('authorization') || ''
    )?.[1];
    return service.run(req.db, token, req.params.action, req.body || {});
  })
);
module.exports = router;
