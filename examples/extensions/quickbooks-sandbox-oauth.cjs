'use strict';
// One confidential supervisor per sandbox binding. Nothing in this module goes
// into the extension archive. Persistence is opt-in via openSandboxOAuth.
const { randomBytes } = require('node:crypto');
const authorizeUrl = 'https://appcenter.intuit.com/connect/oauth2';
const tokenUrl = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const revokeUrl = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
const scope = 'com.intuit.quickbooks.accounting';
const denied = () => Error('Reconnect the approved sandbox company');
const token = s => typeof s === 'string' && /^[A-Za-z0-9._~+/=-]{1,8192}$/.test(s);
const fields = ['extensionId', 'packageDigest', 'license', 'branchId', 'userId', 'shop', 'company', 'realmId'];

const ownerFor = binding => Object.freeze(Object.fromEntries(fields.map(k => [k, binding?.[k]])));

function sandboxOAuth(options) {
  return create(options);
}

async function openSandboxOAuth(options, storage) {
  const owner = ownerFor(options.binding);
  const config = { ...options, binding:owner };
  const vault = await require('./quickbooks-sandbox-vault.cjs').openVault(
    storage, owner, config.clientId, config.redirectUri
  );
  return create(config, vault);
}

function create({ binding, clientId, clientSecret, redirectUri, assertAccess,
  fetcher = fetch, now = Date.now }, vault) {
  const owner = ownerFor(binding);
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
  let generation = 0, reservedUntil = 0;
  let checked = false;
  if (vault?.initial) {
    const saved = vault.initial;
    delete vault.initial;
    if (saved.status === 'active') grant = saved.grant;
    else if (saved.status === 'revoking') revokeToken = saved.refreshToken;
    else if (saved.status === 'authorizing') reservedUntil = saved.until;
    else throw denied();
  }
  async function check(operation) {
    const epoch = generation;
    if (closing || revokeToken || reservedUntil > now() || await assertAccess(owner, operation) !== true ||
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
      let rotated, reserved = false;
      try {
        // Reserve the only refresh attempt before sending it. A crash at
        // this point must never replay a possibly consumed refresh token.
        if (vault) {
          if (grant) await vault.save({ status:'revoking', refreshToken:grant.refreshToken });
          else {
            await vault.save({ status:'authorizing', until:started + 300000 });
            reserved = true;
          }
          if (closing) throw denied();
        }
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
        if (vault) {
          await vault.save({ status:'active', grant:next });
          if (closing) throw denied();
        }
        grant = next;
        checked = true;
        revokeToken = undefined;
      } catch {
        revokeToken = rotated ?? revokeToken ?? grant?.refreshToken;
        grant = undefined;
        checked = false;
        if (vault && rotated) await vault.save({ status:'revoking', refreshToken:rotated });
        else if (reserved) await vault.clear();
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
    if (vault) await vault.current();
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
    try { return await verify(bound, operation); }
    catch (error) { checked = false; throw error; }
  }

  async function verify(bound, operation) {
    if (!fields.every(k => bound?.[k] === owner[k]) ||
        !['sandbox.export','sandbox.reconcile'].includes(operation)) throw denied();
    const epoch = generation;
    if (flight) await flight;
    await check(operation);
    if (vault) {
      if (flight) await flight;
      await vault.current();
      if (flight) await flight;
    }
    if (epoch !== generation) throw denied();
    if (!grant || grant.refreshUntil <= now()) throw denied();
    if (grant.expiresAt <= now() + 60000) {
      await (flight || exchange({ grant_type:'refresh_token', refresh_token:grant.refreshToken }, operation));
      await check(operation);
    }
    if (epoch !== generation || !grant || closing) throw denied();
    checked = true;
    return true;
  }

  function authorization() {
    if (!checked || closing || revokeToken || !grant || grant.expiresAt <= now() || grant.refreshUntil <= now())
      throw denied();
    return Object.freeze({ ...owner, environment:'sandbox', accessToken:grant.accessToken,
      expiresAt:grant.expiresAt });
  }

  function disconnect() {
    if (closing) return closing;
    generation++;
    checked = false;
    pending = undefined;
    revokeToken ??= grant?.refreshToken;
    grant = undefined;
    closing = (async () => {
      await flight?.catch(() => {});
      if (revokeToken) {
        if (vault) await vault.save({ status:'revoking', refreshToken:revokeToken });
        await post(revokeUrl, { token:revokeToken });
        if (vault) await vault.clear();
        revokeToken = undefined;
      }
    })().finally(() => { closing = undefined; });
    return closing;
  }

  // Mount only on the private supervisor, behind its authenticated HTTPS session.
  // The resolver obtains both the session and the current binding from the host.
  function browserRoutes(resolveManager, returnPath) {
    const redirect = new URL(redirectUri);
    if (typeof resolveManager !== 'function' || typeof returnPath !== 'string' ||
        !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(returnPath) ||
        returnPath === redirect.pathname || returnPath === redirect.pathname + '/start')
      throw Error('Invalid sandbox browser configuration');
    const landing = redirect.origin + returnPath;
    async function handle(req, res, start) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      let destination = landing + '?quickbooks=retry';
      try {
        const raw = req.originalUrl || req.url;
        if (req.headers.host !== redirect.host || typeof raw !== 'string' || raw.length > 16384 ||
            (start ? req.method !== 'POST' || req.headers.origin !== redirect.origin ||
              raw !== redirect.pathname + '/start'
              : req.method !== 'GET' || !raw.startsWith(redirect.pathname + '?')))
          throw denied();
        const manager = await resolveManager(req);
        if (!manager || !fields.every(key => manager.binding?.[key] === owner[key])) throw denied();
        if (start) destination = await begin(manager.sessionId);
        else {
          await complete(manager.sessionId, redirect.origin + raw);
          destination = landing + '?quickbooks=connected';
        }
      } catch {
        // Never echo callback data or authentication errors, including on denial.
      }
      res.writeHead(303, { Location: destination });
      res.end();
    }
    return {
      start: (req, res) => handle(req, res, true),
      callback: (req, res) => handle(req, res, false),
    };
  }

  return { begin, complete, disconnect, authorization, assertAccess:ensure, browserRoutes };
}
module.exports = { sandboxOAuth, openSandboxOAuth };
