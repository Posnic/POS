'use strict';
// Exercise only. The supervisor supplies the shop binding, isolated journal,
// trusted till adapter and synthetic settlement reader outside the signed ZIP.
const http = require('node:http');
const crypto = require('node:crypto');
const { practiceOutbox } = require('./accounting-practice-outbox.cjs');

const operations = {
  'practice.export': ['manage'],
  'practice.reconcile': ['manage'],
};
function connectorManifest(metadata) {
  if (metadata.id !== 'example.accounting') throw Error('Expected the practice package');
  return {
    ...metadata,
    version: '1.3.0-connector.2',
    requiredCapabilities: [...metadata.requiredCapabilities, 'connector.requests.v1'],
    connectorOperations: operations,
    accessPolicy: {
      ...metadata.accessPolicy,
      connectorOperations: {
        'practice.export': ['state.read', 'state.write', 'reports.export'],
        'practice.reconcile': ['state.read', 'reports.export'],
      },
      permissions: [
        ...metadata.accessPolicy.permissions,
        {
          id: 'reports.export',
          required: true,
          purpose:
            'Send reviewed demo event IDs to the local practice journal and compare synthetic receipts.',
        },
      ],
    },
  };
}

async function listen(options) {
  return serve(options, false);
}

const sandboxOperations = {
  'sandbox.export': ['manage'],
  'sandbox.reconcile': ['manage'],
};
function sandboxManifest(metadata) {
  const variant = connectorManifest(metadata);
  const { accessPolicy } = variant;
  // Only the supervisor may acknowledge a provider receipt. Never expose
  // the practice simulator's flush command to a sandbox package.
  const commands = { ...variant.commands };
  const permissions = { ...accessPolicy.commands };
  delete commands.flush;
  delete permissions.flush;
  commands.acknowledge = ['manage'];
  permissions.acknowledge = ['state.write', 'reports.export'];
  return {
    ...variant,
    id: 'example.quickbooks-sandbox',
    displayName: 'QuickBooks Online sandbox',
    version: '1.0.0-pilot.3',
    commands,
    connectorOperations: sandboxOperations,
    accessPolicy: {
      ...accessPolicy,
      commands: permissions,
      permissions: accessPolicy.permissions.map(p => p.id === 'reports.export'
        ? { ...p, purpose: 'Send approved synthetic sales and refunds to the connected Intuit sandbox company and read back its receipts.' }
        : p),
      connectorOperations: {
        'sandbox.export': accessPolicy.connectorOperations['practice.export'],
        'sandbox.reconcile': accessPolicy.connectorOperations['practice.reconcile'],
      },
    },
  };
}

async function listenSandbox(options) {
  return serve(options, true);
}

async function serve({ db, secret, binding: input, till, readEvent, sandbox }, external) {
  const binding = Object.freeze({ ...input });
  const extension = external ? 'example.quickbooks-sandbox' : 'example.accounting';
  const allowed = external ? sandboxOperations : operations;
  if (
    db.databaseName !== (external ? 'quickbooks_sandbox' : 'practice_connector') ||
    (external && (binding.extensionId !== extension || typeof sandbox?.authorization !== 'function' ||
      typeof sandbox.assertAccess !== 'function' || typeof till?.acknowledge !== 'function')) ||
    typeof till?.read !== 'function' ||
    !Buffer.isBuffer(secret) ||
    secret.length !== 32 ||
    !/^[a-f0-9]{64}$/.test(binding.packageDigest) ||
    ![binding.license, binding.branchId, binding.userId].every((id) => /^[a-f0-9]{24}$/.test(id))
  )
    throw Error('Invalid practice configuration');
  const getOutbox = (check) => external ? require('./quickbooks-sandbox.cjs').sandboxOutbox({
    db, shop: binding.shop, company: binding.company, realmId: binding.realmId, readEvent,
    fetcher: sandbox.fetcher, checkAccess: check,
    authorization() {
      const grant = sandbox.authorization();
      if (!grant || ['extensionId', 'packageDigest', 'license', 'branchId', 'userId'].some(
        key => grant[key] !== binding[key]
      )) throw Error('Sandbox grant changed');
      return grant;
    },
  }) : practiceOutbox(db, binding.shop, binding.company, readEvent);
  const seen = db.collection(external ? 'sandbox_connector_requests' : 'practice_connector_requests');
  await seen.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const server = http.createServer(async (req, res) => {
    const reject = () => res.writeHead(403).end();
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/v1/requests' ||
        req.headers['content-type'] !== 'application/json'
      )
        return reject();
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) return reject();
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      const signature = req.headers['x-posnic-signature'];
      if (
        !/^[a-f0-9]{64}$/.test(signature || '') ||
        !crypto.timingSafeEqual(
          Buffer.from(signature, 'hex'),
          crypto.createHmac('sha256', secret).update(raw).digest(),
        )
      )
        return reject();
      const {
        protocol,
        requestId,
        issuedAt,
        extensionId,
        packageDigest,
        scope,
        actor,
        operation,
        payload,
      } = JSON.parse(raw.toString('utf8'));
      if (
        protocol !== 1 ||
        extensionId !== extension ||
        packageDigest !== binding.packageDigest ||
        scope?.license !== binding.license ||
        scope?.branchId !== binding.branchId ||
        actor?.userId !== binding.userId ||
        !Array.isArray(actor.permissions) ||
        !['read', 'manage'].every((p) => actor.permissions.includes(p)) ||
        !Number.isSafeInteger(issuedAt) ||
        Math.abs(Date.now() - issuedAt) > 30000 ||
        typeof requestId !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(requestId) ||
        typeof operation !== 'string' || !Object.hasOwn(allowed, operation) ||
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload)
      )
        return reject();
      const exporting = operation === (external ? 'sandbox.export' : 'practice.export');
      if (
        exporting
          ? Object.keys(payload).length !== 1 ||
            typeof payload.eventId !== 'string' ||
            !/^demo-[a-zA-Z0-9-]{1,35}$/.test(payload.eventId)
          : Object.keys(payload).length
      )
        return reject();
      // Keep the replay fence longer than the entire accepted clock window.
      await seen.insertOne({
        _id: requestId,
        expires: new Date(Date.now() + 120000),
      });
      async function check() {
        if (external && (await sandbox.assertAccess(binding, operation)) !== true)
          throw Error('Sandbox access unavailable');
        return true;
      }
      await check();
      const scopedTill = external ? {
        async read() { await check(); return till.read(); },
        async acknowledge(...args) { await check(); return till.acknowledge(...args); },
      } : till;
      const outbox = getOutbox(check);
      const result = exporting
        ? { status: await outbox.replay(scopedTill, payload.eventId) }
        : await outbox.reconcile(scopedTill);
      await check();
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ requestId, result }));
    } catch {
      if (!res.headersSent) reject();
      else res.destroy();
    }
  });
  server.requestTimeout = 10000;
  server.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  return server;
}
module.exports = { connectorManifest, listen, sandboxManifest, listenSandbox };
