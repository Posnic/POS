'use strict';
// One confidential supervisor per sandbox binding. Nothing in this module goes
// into the extension archive. Losing the process requires a new authorization.
const { randomBytes } = require('node:crypto');
const authorizeUrl = 'https://appcenter.intuit.com/connect/oauth2';
const tokenUrl = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const revokeUrl = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
const scope = 'com.intuit.quickbooks.accounting';
const denied = () => Error('Reconnect the approved sandbox company');
const token = s => typeof s === 'string' && /^[A-Za-z0-9._~+/=-]{1,8192}$/.test(s);
const fields = ['extensionId', 'packageDigest', 'license', 'branchId', 'userId', 'shop', 'company', 'realmId'];

function sandboxOAuth({ binding, clientId, clientSecret, redirectUri, assertAccess,
  fetcher = fetch, now = Date.now }) {
  const owner = Object.freeze(Object.fromEntries(fields.map(k => [k, binding?.[k]])));
  if (owner.extensionId !== 'example.quickbooks-sandbox' ||
      !fields.every(k => typeof owner[k] === 'string' && owner[k]) ||
      !/^[a-f0-9]{64}$/.test(owner.packageDigest) ||
      !['license','branchId','userId'].every(k => /^[a-f0-9]{24}$/.test(owner[k])) ||
      !/^[1-9][0-9]{0,29}$/.test(owner.realmId) ||
      !token(clientId) || !token(clientSecret) || typeof assertAccess !== 'function' ||
      typeof redirectUri !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/[a-zA-Z0-9_/-]+$/.test(redirectUri) ||
      URL.parse(redirectUri)?.href !== redirectUri)
    throw Error('Invalid sandbox OAuth configuration');

  let pending, grant, flight, closing, revokeToken;
  let generation = 0;
  async function check(operation) {
    const epoch = generation;
    if (closing || revokeToken || await assertAccess(owner, operation) !== true ||
        epoch !== generation || closing || revokeToken)
      throw denied();
  }
  async function post(url, body) {
    try {
      const revoking = url === revokeUrl;
      const response = await fetcher(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {
          Accept: 'application/json',
          Authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'),
          'Content-Type': revoking ? 'application/json' : 'application/x-www-form-urlencoded',
        },
        body: revoking ? JSON.stringify(body) : new URLSearchParams(body).toString(),
      });
      if (response.redirected || response.status !== 200 || revoking) {
        await response.body?.cancel();
        if (revoking && response.status === 200 && !response.redirected) return;
        throw denied();
      }
      let bytes = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > 32768) throw denied();
        chunks.push(chunk);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw denied();
    }
  }

  function exchange(body, operation) {
    const started = now();
    flight = (async () => {
      let rotated;
      try {
        const result = await post(tokenUrl, body);
        if (!token(result?.access_token) || !token(result.refresh_token) ||
            result.token_type?.toLowerCase() !== 'bearer' || result.error ||
            (result.scope !== undefined && result.scope !== scope) ||
            !Number.isSafeInteger(result.expires_in) || result.expires_in <= 60 ||
            result.expires_in > 3600 || !Number.isSafeInteger(result.x_refresh_token_expires_in) ||
            result.x_refresh_token_expires_in < 1)
          throw denied();
        const next = { accessToken:result.access_token, refreshToken:result.refresh_token,
          expiresAt:started + result.expires_in * 1000,
          refreshUntil:started + Math.min(8640000, result.x_refresh_token_expires_in) * 1000 };
        // A disconnect during rotation must revoke the newest token.
        rotated = next.refreshToken;
        if (closing || await assertAccess(owner, operation) !== true || closing ||
            next.expiresAt <= now() + 60000 || next.refreshUntil <= now()) throw denied();
        grant = next;
        revokeToken = undefined;
      } catch {
        revokeToken = rotated ?? revokeToken ?? grant?.refreshToken;
        grant = undefined;
        throw denied();
      } finally {
        flight = undefined;
      }
    })();
    return flight;
  }

  async function begin(session) {
    const epoch = generation;
    await check('sandbox.export');
    if (epoch !== generation || !token(session) || session.length < 16 || flight || grant || pending?.until > now()) throw denied();
    const state = randomBytes(32).toString('hex');
    pending = { state, session, until:now() + 300000 };
    return authorizeUrl + '?' + new URLSearchParams({
      client_id:clientId, response_type:'code', scope, redirect_uri:redirectUri, state,
    });
  }

  async function complete(session, callback) {
    let url;
    try { url = new URL(callback); } catch { throw denied(); }
    const params = url.searchParams;
    if (!pending || pending.session !== session || pending.until <= now() ||
        url.origin + url.pathname !== redirectUri || url.username || url.password || url.hash ||
        params.getAll('state').length !== 1 || params.get('state') !== pending.state) throw denied();
    const attempt = pending;
    await check('sandbox.export');
    if (pending !== attempt || attempt.until <= now()) throw denied();
    pending = undefined;
    if (params.has('error') || params.getAll('code').length !== 1 ||
        params.getAll('realmId').length !== 1 || params.get('realmId') !== owner.realmId ||
        !token(params.get('code'))) throw denied();
    await exchange({ grant_type:'authorization_code', code:params.get('code'),
      redirect_uri:redirectUri }, 'sandbox.export');
  }

  async function ensure(bound, operation) {
    if (!fields.every(k => bound?.[k] === owner[k]) ||
        !['sandbox.export','sandbox.reconcile'].includes(operation)) throw denied();
    const epoch = generation;
    if (flight) await flight;
    await check(operation);
    if (epoch !== generation) throw denied();
    if (!grant || grant.refreshUntil <= now()) throw denied();
    if (grant.expiresAt <= now() + 60000) {
      await (flight || exchange({ grant_type:'refresh_token', refresh_token:grant.refreshToken }, operation));
      await check(operation);
    }
    if (epoch !== generation || !grant) throw denied();
    return true;
  }

  function authorization() {
    if (closing || revokeToken || !grant || grant.expiresAt <= now() || grant.refreshUntil <= now())
      throw denied();
    return Object.freeze({ ...owner, environment:'sandbox', accessToken:grant.accessToken,
      expiresAt:grant.expiresAt });
  }

  function disconnect() {
    if (closing) return closing;
    generation++;
    pending = undefined;
    revokeToken ??= grant?.refreshToken;
    grant = undefined;
    closing = (async () => {
      await flight?.catch(() => {});
      if (revokeToken) {
        await post(revokeUrl, { token:revokeToken });
        revokeToken = undefined;
      }
    })().finally(() => { closing = undefined; });
    return closing;
  }

  return { begin, complete, disconnect, authorization, assertAccess:ensure };
}
module.exports = { sandboxOAuth };
