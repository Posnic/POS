'use strict';
const { cloudServerUrl, deviceAuthorization } = require('./cloud-activation');

async function linkedShop({ config, identity, fetch: request = globalThis.fetch }) {
  if (!config?.deviceToken || !config.gatewayUrl || !identity?.tenantDb) return null;
  const base = cloudServerUrl(config.gatewayUrl);
  const response = await request(`${base}/v1/device/identity`, {
    headers: { authorization: deviceAuthorization(config.deviceToken) },
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Cloud recovery is unavailable. Check your connection and try again.');
  const result = await response.json();
  if (result.tenantDb !== identity.tenantDb) throw new Error('The linked cloud shop could not be verified.');
  if (!result.connections?.cloud) throw new Error('Cloud recovery is unavailable for this shop.');
  const shop = new URL(cloudServerUrl(result.connections.cloud));
  if (shop.protocol !== 'https:') throw new Error('Cloud recovery requires a secure shop address.');
  return shop.origin;
}

async function recoveryAddress(options) {
  const origin = await linkedShop(options);
  return origin && new URL('/login.html#recover', origin).href;
}

// Only an origin travels to the browser. Web POS authorizes the browser
// independently and the desktop's active register and replica stay intact.
async function onlineAddress(options) {
  const { config, identity } = options;
  if (identity?.managed !== true || !config?.deviceId || config.deviceId !== identity.deviceId) return null;
  const origin = await linkedShop(options);
  return origin && new URL('/login.html', origin).href;
}
module.exports = { recoveryAddress, onlineAddress };
