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

async function listen({ db, secret, binding, till, readEvent }) {
  if (
    db.databaseName !== 'practice_connector' ||
    typeof till?.read !== 'function' ||
    !Buffer.isBuffer(secret) ||
    secret.length !== 32 ||
    !/^[a-f0-9]{64}$/.test(binding.packageDigest) ||
    ![binding.license, binding.branchId, binding.userId].every((id) => /^[a-f0-9]{24}$/.test(id))
  )
    throw Error('Invalid practice configuration');
  const outbox = practiceOutbox(db, binding.shop, binding.company, readEvent);
  const seen = db.collection('practice_connector_requests');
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
        extensionId !== 'example.accounting' ||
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
        !Object.hasOwn(operations, operation) ||
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload)
      )
        return reject();
      const exporting = operation === 'practice.export';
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
      const result = exporting
        ? { status: await outbox.replay(till, payload.eventId) }
        : await outbox.reconcile(till);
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
module.exports = { connectorManifest, listen };
