'use strict';

// The direct browser bootstrap is limited to this machine. Host alone
// cannot select this policy, and proxied traffic always uses normal CSP.
const { isMultiTenant } = require('../db/tenant-context');
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
module.exports = function directLocal(req) {
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.POSNIC_DESKTOP === '1' ||
    isMultiTenant()
  )
    return false;
  if (
    req.secure ||
    req.socket?.encrypted ||
    !loopback.has(req.socket?.localAddress) ||
    !loopback.has(req.socket?.remoteAddress)
  )
    return false;
  if (Object.keys(req.headers).some((key) => /^(forwarded$|via$|x-forwarded-)/i.test(key)))
    return false;
  const host = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/i.exec(req.headers.host || '');
  return !!host && Number(host[2] || 80) === req.socket.localPort;
};
