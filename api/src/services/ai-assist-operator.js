'use strict';

const { resolveAccess } = require('../utils/access-resolver');
const { keyFromRequest } = require('../middleware/api-key');

// Mounted after protect, which verifies the JWT or restores the signed-in POS session.
function requireOperator(req, res, next) {
  if (!req.user || req.isApiKey || req.isScopedApiToken || keyFromRequest(req)) {
    return res.status(403).json({ type: 'error', message: 'Sign in to POS to use AI Assist.' });
  }
  return next();
}

function allowed(user, module, verb) {
  if (!user) return false;
  const acl = resolveAccess(user);
  const values = module === 'sales' ? [acl.sales?.[verb], acl.sale?.[verb]] : [acl[module]?.[verb]];
  if (values.includes(false)) return false;
  if (module === 'pos' && acl.pos_manager_approval?.includes(verb)) return false;
  const owner = ['admin', 'owner', 'super_admin'].includes(
    String(user.usertype || user.role).toLowerCase()
  );
  return owner || values.includes(true);
}

module.exports = { requireOperator, allowed };
