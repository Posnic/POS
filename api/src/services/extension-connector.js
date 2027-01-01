'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_REQUEST = 768 * 1024;
const MAX_RESPONSE = 4 * 1024 * 1024;
class ConnectorError extends Error {}
const fail = (code, status = 403) => {
  throw Object.assign(new ConnectorError(code), { code, status });
};

// Operations are declared by the signed package. Transport destinations and
// secrets are provisioned by the operator, never by a package or browser.
function connectorOperations(value) {
  if (value === undefined) return Object.freeze({});
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('extension_connector_contract_invalid', 422);
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 64) fail('extension_connector_contract_invalid', 422);
  const result = Object.create(null);
  for (const [name, permissions] of entries) {
    if (
      !/^[a-z][a-zA-Z0-9.-]{1,79}$/.test(name) ||
      !Array.isArray(permissions) ||
      !permissions.length ||
      permissions.length > 3 ||
      permissions.some((p) => !['read', 'write', 'manage'].includes(p))
    )
      fail('extension_connector_contract_invalid', 422);
    result[name] = Object.freeze([...new Set(['read', ...permissions])]);
  }
  return Object.freeze(result);
}

async function configuration() {
  const filename = process.env.POSNIC_EXTENSION_CONNECTORS_FILE;
  if (!filename || !path.isAbsolute(filename)) fail('extension_connector_unavailable', 503);
  const handle = await fs.open(filename, 'r');
  let entries;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128 * 1024)
      fail('extension_connector_configuration_invalid', 503);
    const bytes = Buffer.alloc(128 * 1024 + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 128 * 1024) fail('extension_connector_configuration_invalid', 503);
    entries = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
  } finally {
    await handle.close();
  }
  if (!Array.isArray(entries) || entries.length > 256)
    fail('extension_connector_configuration_invalid', 503);
  return entries;
}

async function requestConnector({
  descriptor,
  scope,
  actor,
  input,
  db,
  load = configuration,
  fetcher = fetch,
}) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !['operation', 'payload'].includes(k)) ||
    typeof input.operation !== 'string' ||
    !Object.hasOwn(descriptor.connectorOperations || {}, input.operation)
  )
    fail('extension_connector_operation_forbidden');
  const permissions = descriptor.connectorOperations[input.operation];
  if (!permissions.every((p) => actor.permissions?.includes(p)))
    fail('extension_connector_permission_denied');
  const license = String(scope.license),
    branchId = String(scope.branchId);
  if (![license, branchId, actor.userId].every((v) => /^[a-f0-9]{24}$/.test(v || '')))
    fail('extension_connector_scope_invalid');
  let endpoint, secret;
  const desktopScope = {
    extensionId: descriptor.id,
    license,
    branchId,
    packageDigest: descriptor.packageDigest,
  };
  if (
    descriptor.desktopConnector &&
    (require('./extension-desktop-grants').active(desktopScope) ||
      (process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE))
  ) {
    try {
      ({ endpoint, secret } = await require('./extension-desktop-grants').resolve(
        db,
        desktopScope
      ));
    } catch {
      fail('extension_connector_not_provisioned', 503);
    }
  } else if (process.env.POSNIC_EXTENSION_GRANT_KEK !== undefined) {
    try {
      const store = require('./extension-grants').grants(
        db,
        Buffer.from(process.env.POSNIC_EXTENSION_GRANT_KEK, 'base64')
      );
      ({ endpoint, secret } = await store.resolve({
        extensionId: descriptor.id,
        license,
        branchId,
        packageDigest: descriptor.packageDigest,
      }));
    } catch {
      fail('extension_connector_not_provisioned', 503);
    }
  } else {
    const grants = (await load()).filter(
      (grant) =>
        grant.enabled === true &&
        grant.extensionId === descriptor.id &&
        grant.license === license &&
        grant.branchId === branchId &&
        grant.packageDigest === descriptor.packageDigest
    );
    if (grants.length !== 1) fail('extension_connector_not_provisioned', 503);
    const grant = grants[0];
    // A connector is a separately supervised local service, not a general HTTP
    // proxy. Remote service access belongs inside that isolated connector.

    try {
      endpoint = new URL(grant.endpoint);
    } catch {
      fail('extension_connector_configuration_invalid', 503);
    }
    if (
      endpoint.protocol !== 'http:' ||
      endpoint.hostname !== '127.0.0.1' ||
      !endpoint.port ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.pathname !== '/v1/requests' ||
      !path.isAbsolute(grant.secretFile || '')
    )
      fail('extension_connector_configuration_invalid', 503);
    secret = await fs.readFile(grant.secretFile);
  }
  if (secret.length < 32 || secret.length > 256)
    fail('extension_connector_configuration_invalid', 503);
  const body = JSON.stringify({
    protocol: 1,
    requestId: crypto.randomUUID(),
    issuedAt: Date.now(),
    extensionId: descriptor.id,
    packageDigest: descriptor.packageDigest,
    scope: { license, branchId },
    actor: { userId: actor.userId, permissions: [...actor.permissions] },
    operation: input.operation,
    payload: input.payload ?? {},
  });
  if (Buffer.byteLength(body) > MAX_REQUEST) fail('extension_connector_request_too_large', 413);
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetcher(endpoint.href, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-posnic-signature': signature },
      body,
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json'))
      fail('extension_connector_failed', 502);
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE)
      fail('extension_connector_response_too_large', 502);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > MAX_RESPONSE) {
        controller.abort();
        fail('extension_connector_response_too_large', 502);
      }
      chunks.push(Buffer.from(chunk));
    }
    let result;
    try {
      result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      fail('extension_connector_invalid_response', 502);
    }
    if (
      !result ||
      result.requestId !== JSON.parse(body).requestId ||
      !Object.hasOwn(result, 'result')
    )
      fail('extension_connector_invalid_response', 502);
    return result.result;
  } catch (error) {
    // Once dispatched, even a malformed or missing acknowledgement may
    // follow a successful provider write. Preserve existing transport codes.
    const failure =
      error instanceof ConnectorError
        ? error
        : Object.assign(new ConnectorError('extension_connector_unavailable'), {
            code: 'extension_connector_unavailable',
            status: 503,
          });
    if (permissions.includes('write') || permissions.includes('manage'))
      failure.outcomeUnknown = true;
    throw failure;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { connectorOperations, requestConnector, MAX_REQUEST, MAX_RESPONSE };
