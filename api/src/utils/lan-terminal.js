'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const https = require('node:https');
const { isIP } = require('node:net');
const terminal = new AsyncLocalStorage();
const serverRole = (p) => ['branch_server', 'business_server'].includes(p?.deviceType);

function profile() {
  const file = process.env.POSNIC_MANAGED_PROFILE;
  if (!file) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Only the peer on the physical socket identifies a local connection.
function allowPlain(socket) {
  if (
    !process.env.POSNIC_MANAGED_PROFILE ||
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket?.remoteAddress)
  )
    return true;
  try {
    const binding = profile();
    return binding?.managed === true && binding.devicePolicy?.deviceType === 'connected_desktop';
  } catch {
    return false;
  }
}

function restrict(assignment) {
  const scope = terminal.getStore();
  if (!scope || !assignment) return assignment;
  if (
    scope.deviceId !== assignment.deviceId ||
    scope.revision !== assignment.revision ||
    !serverRole(assignment) ||
    scope.expiresAt <= Date.now() ||
    !assignment.branches.includes(scope.branchId) ||
    !assignment.registers.some(
      (r) => r.branchId === scope.branchId && r.ids.includes(scope.registerId)
    )
  )
    return false;
  return {
    ...assignment,
    branches: [scope.branchId],
    registers: [{ branchId: scope.branchId, ids: [scope.registerId] }],
  };
}

async function authorize(db, socket) {
  if (!socket?.encrypted || !socket.authorized) return null;
  const cert = socket.getPeerCertificate();
  const fingerprint = cert?.fingerprint256?.replaceAll(':', '').toLowerCase();
  if (
    !fingerprint ||
    !/^[a-f0-9]{64}$/.test(fingerprint) ||
    !(Date.parse(cert.valid_to) > Date.now()) ||
    !(Date.parse(cert.valid_from) <= Date.now())
  )
    return null;
  const binding = profile();
  const p = binding?.devicePolicy;
  if (
    binding?.managed !== true ||
    !serverRole(p) ||
    p.mode !== 'selected' ||
    !binding.tenantDb ||
    !binding.deviceId ||
    !Number.isSafeInteger(p.revision)
  )
    return null;
  const authority = await db.collection('_posnic_sync').findOne({
    _id: '__lan_authority',
    tenantDb: binding.tenantDb,
    deviceId: binding.deviceId,
    revision: p.revision,
    generation: { $gt: 0 },
    expiresAt: { $gt: new Date() },
    'entries.fingerprint': fingerprint,
  });
  const row = authority?.entries.find((entry) => entry.fingerprint === fingerprint);
  if (
    !row ||
    !Number.isSafeInteger(authority.issuedAt) ||
    authority.issuedAt > Date.now() + 60000 ||
    !(authority.expiresAt instanceof Date) ||
    authority.expiresAt.getTime() - authority.issuedAt !== 86400000 ||
    !(await require('./managed-profile').permitted(db, row.branchId, row.registerId))
  )
    return null;
  return {
    branchId: row.branchId,
    registerId: row.registerId,
    revision: p.revision,
    deviceId: binding.deviceId,
    expiresAt: Math.min(+authority.expiresAt, Date.parse(cert.valid_to)),
  };
}

// Use site-provisioned certificates. Starting a server never provisions keys,
// changes the trust store or enables plaintext network access.
function createListener(db, localServer, { key, cert, ca }) {
  return https.createServer(
    { key, cert, ca, minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: true },
    async (req, res) => {
      const reject = () => {
        res.writeHead(403, { 'Cache-Control': 'no-store' });
        res.end();
      };
      let scope;
      try {
        scope = await authorize(db, req.socket);
      } catch {
        return reject();
      }
      if (!scope) return reject();
      terminal.run(scope, () => localServer.emit('request', req, res));
    }
  );
}

function start(db, localServer) {
  const env = process.env;
  if (!env.POSNIC_LAN_TLS_PORT) return;
  const port = Number(env.POSNIC_LAN_TLS_PORT);
  const host = env.POSNIC_LAN_TLS_HOST;
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !isIP(host) ||
    host === '0.0.0.0' ||
    host === '::' ||
    !serverRole(profile()?.devicePolicy)
  )
    return;
  const listener = createListener(db, localServer, {
    key: fs.readFileSync(env.POSNIC_LAN_TLS_KEY),
    cert: fs.readFileSync(env.POSNIC_LAN_TLS_CERT),
    ca: fs.readFileSync(env.POSNIC_LAN_TLS_CA),
  });
  // A previous desktop process may still be releasing the configured port.
  // Retry only transient bind failures, never a different address or protocol.
  const delays = [1000, 3000, 10000];
  let retry;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearTimeout(retry);
    listener.close();
    listener.closeAllConnections();
  };
  listener.on('error', (error) => {
    if (stopped) return;
    if (
      !listener.listening &&
      delays.length &&
      (error.code === 'EADDRINUSE' || error.code === 'EADDRNOTAVAIL')
    ) {
      clearTimeout(retry);
      retry = setTimeout(() => listener.listen(port, host), delays.shift());
      retry.unref();
      return;
    }
    console.warn('The encrypted terminal listener is unavailable.');
    if (!listener.listening) stop();
  });
  listener.once('listening', () => {
    if (stopped) stop();
  });
  listener.once('close', () => {
    stopped = true;
    clearTimeout(retry);
    localServer.off('close', stop);
  });
  localServer.once('close', stop);
  listener.listen(port, host);
  return listener;
}

module.exports = {
  restrict,
  start,
  allowPlain,
  createListener,
  approved: () => Boolean(terminal.getStore()),
};
