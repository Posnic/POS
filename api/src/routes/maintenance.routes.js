'use strict';
const router = require('express').Router();
const { protect } = require('../middleware/auth');
const { loginLimiter } = require('../middleware/auth-rate-limit');
const User = require('../models/user.model');

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.app.locals.maintenanceAccess) return res.sendStatus(404);
  if (!req.socket.encrypted && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
    return res.status(403).json({ error: 'Use HTTPS or open maintenance on this computer.' });
  }
  next();
});

const handle = fn => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (error) {
    const code = [400, 401, 403, 409].includes(error.status) ? error.status : 503;
    res.status(code).json({ error: code === 503 ? 'Maintenance operation unavailable.' : error.message });
  }
};

router.get('/panel', (req, res) => res.sendFile('maintenance.html', { root: __dirname }));
router.get('/panel.js', (req, res) => res.sendFile('maintenance-panel.js', { root: __dirname }));
router.get('/owner', protect, (req, res) => {
  res.json({ available: req.user?.usertype === 'super_admin' && !req.session?.shadow });
});

router.post('/owner/:command', protect, loginLimiter, handle(async req => {
  // Confirm the actual owner's password. A delegated or impersonated session
  // alone must never be enough to issue or extend a grant.
  const owner = await User.findById(req.user._id).select('+password +license +usertype +activate');
  if (!owner || owner.activate === false || owner.usertype !== 'super_admin' || !owner.license || req.isApiKey || req.isScopedApiToken ||
      req.session?.shadow || typeof req.body?.password !== 'string' || !req.body.password ||
      !await owner.correctPassword(req.body.password, owner.password)) {
    throw Object.assign(new Error('Client owner confirmation required.'), { status: 403 });
  }
  return req.app.locals.maintenanceAccess.manage(String(owner.license), req.params.command, req.body);
}));

router.post('/actions/:action', handle(req => {
  const credential = /^Bearer (maint_[a-f0-9]{64})$/.exec(req.get('authorization') || '')?.[1];
  return req.app.locals.maintenanceAccess.run(credential, req.params.action, req.body || {});
}));
module.exports = router;
