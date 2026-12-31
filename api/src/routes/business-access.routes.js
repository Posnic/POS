'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const { MongoRateLimitStore } = require('../middleware/rate-limit-store');
const { perClientKey } = require('../middleware/rate-limit-key');
const { loginLimiter } = require('../middleware/auth-rate-limit');
const { createBusinessAccess, opaque, hash, validOpaque } = require('../services/business-access');
const router = express.Router();
const PATH = '/api/business/v1';
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const jsonForHtml = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    res
      .status(error.status || 500)
      .json({ error: { code: error.status ? error.code : 'server_unavailable' } });
  }
};
const limiter = (prefix, limit) =>
  rateLimit({
    store: new MongoRateLimitStore({ prefix }),
    keyGenerator: perClientKey,
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
  });
router.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  });
  // Express trusts only the deployment's configured proxy. Never infer HTTPS
  // from a caller-supplied body or arbitrary forwarding header here.
  if (!req.secure) return res.status(426).json({ error: { code: 'https_required' } });
  if (!req.db) return res.status(503).json({ error: { code: 'server_unavailable' } });
  try {
    const origin = new URL('https://' + req.get('host'));
    if (
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    )
      throw new Error();
    req.businessOrigin = origin.origin;
    req.businessAccess = createBusinessAccess(req.db);
    next();
  } catch {
    res.status(400).json({ error: { code: 'invalid_origin' } });
  }
});
router.get('/discovery', (_req, res) =>
  res.json({
    product: 'posnic-business',
    apiVersion: 1,
    issuer: _req.businessOrigin,
    ...(_req.query.offers === '1' && require('../services/business-offers').enabled()
      ? { offers: 'branch-offers-v1' }
      : {}),
    authorization: 'business-pkce-v1',
    audience: 'posnic-business',
    reporting: 'bounded-summary-v2',
    ...(_req.query.owner === '1' && process.env.POSNIC_OWNER_V1 === '1'
      ? { owner: 'owner-v1' }
      : {}),
    ...(_req.query.wording === '1' ? { wordingProfiles: 'published-wording-v1' } : {}),
    ...(_req.query.sales === '1' &&
    _req.query.insights === '1' &&
    process.env.POSNIC_BUSINESS_RECEIPTS === '1'
      ? {
          salesReporting: 'receipt-history-v1',
          ...(_req.query.receiptFacts === '1' && process.env.POSNIC_BUSINESS_RECEIPT_FACTS === '1'
            ? { receiptFacts: 'receipt-facts-v1' }
            : {}),
          ...(_req.query.orders === '1'
            ? {
                onlineOrders: 'online-orders-v1',
                ...(_req.query.decisions === '1' &&
                require('../services/business-order-decisions').enabled()
                  ? { orderDecisions: 'order-decisions-v1' }
                  : {}),
              }
            : {}),
        }
      : {}),
    ...(_req.query.insights === '1' &&
    _req.query.customers === '1' &&
    process.env.POSNIC_BUSINESS_CUSTOMER_SALES === '1'
      ? {
          customerReporting: 'customer-sales-v1',
          ...(_req.query.customerItems === '1' ? { customerItemPaging: 'customer-items-v1' } : {}),
        }
      : {}),
    ...(_req.query.insights === '1' &&
    _req.query.rankedItems === '1' &&
    process.env.POSNIC_BUSINESS_RANKED_ITEMS === '1'
      ? { rankedItemPaging: 'ranked-items-v1' }
      : {}),
    ...(_req.query.insights === '1' ? { insightReporting: 'bounded-insights-v1' } : {}),
    ...(_req.query.items === '1' ? { itemReporting: 'bounded-items-v1' } : {}),
    ...(_req.query.stock === '1' ? { stockReporting: 'bounded-stock-v1' } : {}),
    ...(_req.query.stockAlertPreferences === '1' && process.env.POSNIC_BUSINESS_STOCK_ALERTS === '1'
      ? { stockAlertPreferences: 'stock-alert-preferences-v1' }
      : {}),
    ...(_req.query.stockAlerts === '1' && process.env.POSNIC_BUSINESS_STOCK_ALERTS === '1'
      ? { stockAlerts: 'inbox-stock-v1' }
      : {}),
    ...(_req.query.registerSessions === '1'
      ? {
          registerReporting: 'bounded-register-session-v1',
          registerInbox: 'inbox-register-v1',
          registerSchedules: 'register-close-v1',
        }
      : {}),
    ...(_req.query.approvals === '1' && process.env.POSNIC_BUSINESS_DECISIONS === '1'
      ? { approvalAlerts: 'inbox-approval-v1' }
      : {}),
  })
);
router.post(
  '/requests',
  limiter('business-requests', 10),
  wrap(async (req, res) => {
    const result = await req.businessAccess.request(req.body || {});
    res.json({
      ...result,
      authorizationUrl: `${req.businessOrigin}${PATH}/authorize?request=${result.request}`,
    });
  })
);
router.get(
  '/authorize',
  limiter('business-consent-pages', 30),
  wrap(async (req, res) => {
    if (typeof req.query.request !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(req.query.request))
      return res.status(400).json({ error: { code: 'invalid_request' } });
    const row = await req.businessAccess.pending(req.query.request);
    if (!req.session) return res.status(503).json({ error: { code: 'server_unavailable' } });
    const csrf = opaque(),
      nonce = opaque();
    req.session.businessConsent = {
      requestHash: hash(req.query.request),
      csrf,
      expiresAt: Date.now() + 10 * 60_000,
    };
    res.set(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
    );
    res.type('html')
      .send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect Posnic Business</title><style>body{margin:0;background:#f5f7f8;color:#172b37;font:16px/1.55 system-ui}main{max-width:460px;margin:5vh auto;padding:28px;border-radius:20px;background:white}h1{line-height:1.2}label{display:block;margin:18px 0 5px}input,button{box-sizing:border-box;width:100%;font:inherit;padding:13px;border:1px solid #ccd8dd;border-radius:12px}button{margin-top:12px;background:#146b54;color:white;cursor:pointer}button.secondary{background:white;color:#146b54}button:disabled{opacity:.5}code{font-size:22px;letter-spacing:3px}p{color:#566a77}@media(max-width:520px){main{margin:16px;padding:22px}}</style><main><strong>Posnic Business</strong><h1>Connect your business</h1><p>Authorize <strong>${escape(row.deviceName)}</strong> to view permitted business information and review decisions your account allows. This connection cannot take sales.</p><p>Only continue if you started this request. Match this code with the one on your phone:</p><code>${escape(req.query.request.slice(-6).toUpperCase())}</code><form id="consent" method="post" action="${PATH}/approve"><label for="identifier">Email or username</label><input id="identifier" name="identifier" autocomplete="username" required maxlength="254" autocapitalize="none"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256"><button type="submit">Connect Business</button><button class="secondary" id="deny" type="button">Cancel request</button></form><p id="status" role="status" aria-live="polite">Your password stays in this browser. Posnic Business receives a separate session.</p><script nonce="${nonce}">
const form=document.getElementById('consent'),status=document.getElementById('status');
const headers={'Content-Type':'application/json'};
const globalCsrf=${jsonForHtml(res.get('X-CSRF-TOKEN') || '')};
if(globalCsrf)headers['X-XSRF-TOKEN']=globalCsrf;
async function decide(decision){
const buttons=[...document.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
try{const response=await fetch(${jsonForHtml(PATH + '/approve')},{method:'POST',credentials:'same-origin',redirect:'error',headers,body:JSON.stringify({request:${jsonForHtml(req.query.request)},csrf:${jsonForHtml(csrf)},decision,identifier:form.identifier.value,password:decision==='allow'?form.password.value:''})});
form.password.value='';
if(!response.ok){status.textContent=response.status===401?'Check your sign-in details and try again.':response.status===429?'Too many attempts. Please wait before trying again.':'This connection could not be authorized. Return to the app and start again.';return;}
form.hidden=true;status.textContent=decision==='allow'?'Connected. Return to Posnic Business.':'Request cancelled. You can close this page.';
if(decision==='allow'){
const open=document.createElement('a');open.href='com.posnic.business://authorized';open.textContent='Open Posnic Business';status.append(document.createElement('br'),open);
// No credential or authorization code travels through the app link. The phone
// still exchanges its own single-use PKCE request with this exact issuer.
if(/Android|iPhone|iPad|iPod/.test(navigator.userAgent))window.location.assign(open.href);
}
}catch{form.password.value='';status.textContent='Unable to reach the server. Please try again.';}finally{buttons.forEach(b=>b.disabled=false);}}
form.addEventListener('submit',e=>{e.preventDefault();decide('allow');});document.getElementById('deny').addEventListener('click',()=>decide('deny'));
</script></main></html>`);
  })
);
router.post(
  '/approve',
  loginLimiter,
  wrap(async (req, res) => {
    const body = req.body || {},
      consent = req.session?.businessConsent;
    if (
      !validOpaque(body.request) ||
      !validOpaque(body.csrf) ||
      !consent ||
      consent.requestHash !== hash(body.request) ||
      consent.expiresAt <= Date.now() ||
      req.get('origin') !== req.businessOrigin ||
      !validOpaque(consent.csrf) ||
      !crypto.timingSafeEqual(Buffer.from(body.csrf), Buffer.from(consent.csrf))
    ) {
      return res.status(403).json({ error: { code: 'invalid_consent' } });
    }
    const result = await req.businessAccess.decide(
      body.request,
      body.decision,
      body.identifier,
      body.password
    );
    delete req.session.businessConsent;
    res.json(result);
  })
);
router.post(
  '/token',
  limiter('business-token', 60),
  wrap(async (req, res) => {
    res.json(await req.businessAccess.exchange(req.body?.request, req.body?.codeVerifier));
  })
);
const token = (req) =>
  /^Bearer pb1_[A-Za-z0-9_-]{43}$/.test(req.get('authorization') || '')
    ? req.get('authorization').slice(7)
    : '';
const protectBusiness = async (req, res, next) => {
  try {
    req.businessIdentity = await req.businessAccess.authenticate(token(req));
    next();
  } catch (error) {
    res
      .status(error.status || 500)
      .json({ error: { code: error.status ? error.code : 'server_unavailable' } });
  }
};
// This authenticated handler consumes the exact-operation device grant before
// returning any data. It is separate from phone-session authentication because
// phone credentials must never authorize the till execution boundary.
const protectDeviceDecision = wrap(async (req, res) => {
  const authorization = req.get('authorization') || '';
  res.json(
    await require('../services/business-device-decisions').useDeviceGrant(
      req.db,
      authorization.startsWith('Bearer ') ? authorization.slice(7) : '',
      req.params.action,
      req.body
    )
  );
});
router.post(
  '/device-decisions/:action',
  limiter('business-device-decisions', 240),
  protectDeviceDecision
);
router.use(protectBusiness);
router.use(limiter('business-private', 120));
router.use((req, res, next) => {
  if (req.businessIdentity.session.ownerRead) {
    if (req.method === 'DELETE' && req.path === '/session') return next();
    if (
      req.method === 'POST' &&
      req.path === '/owner/v1/recovery/compare' &&
      process.env.POSNIC_OWNER_RECOVERY_COMPARE === '1'
    )
      return next();
    if (
      req.method !== 'GET' ||
      !/^\/owner\/v1\/(summary|stock|movements|report|statement)$/.test(req.path)
    )
      return res.status(403).json({ error: { code: 'forbidden' } });
  }
  next();
});
{
  const endpoint = (action) =>
    wrap(async (req, res) => {
      if (!req.businessIdentity.session.ownerRead && process.env.POSNIC_OWNER_V1 !== '1')
        return res.status(404).json({ error: { code: 'unavailable' } });
      const authenticate = () => req.businessAccess.authenticate(token(req));
      const context = await req.businessAccess.contextFor(req.businessIdentity.user);
      const data = req.method === 'GET' ? req.query : req.body;
      const result = await require('../services/owner').owner(
        req.db,
        req.businessIdentity,
        context,
        action,
        { ...data, ...req.params },
        authenticate
      );
      const current = await authenticate();
      if (!require('node:util').isDeepStrictEqual(current.user, req.businessIdentity.user))
        return res.status(403).json({ error: { code: 'forbidden' } });
      res.json(result);
    });
  router.post(
    '/owner/v1/recovery/compare',
    (req, res, next) => {
      if (
        !req.businessIdentity.session.ownerRead ||
        process.env.POSNIC_OWNER_RECOVERY_COMPARE !== '1'
      )
        return res.status(403).json({ error: { code: 'forbidden' } });
      if (
        !req.is('application/json') ||
        !req.body ||
        Object.hasOwn(req.body, 'copy') ||
        Object.keys(req.query).length
      )
        return res.status(422).json({ error: { code: 'unsupported' } });
      res.set('Cache-Control', 'no-store');
      next();
    },
    endpoint('compareRecovery')
  );
  router.get('/owner/v1/summary', endpoint('summary'));
  router.get('/owner/v1/stock', endpoint('stock'));
  router.get('/owner/v1/movements', endpoint('movements'));
  router.get('/owner/v1/report', endpoint('report'));
  router.get('/owner/v1/statement', endpoint('statement'));
  router.get('/owner/v1/transfers', endpoint('list'));
  router.get('/owner/v1/transfers/:id/history', endpoint('history'));
  router.get('/owner/v1/transfers/:id', endpoint('detail'));
  router.get('/owner/v1/operations/:operationId', endpoint('operation'));
  router.post('/owner/v1/transfers', endpoint('request'));
  router.post('/owner/v1/transfers/:id/approve', endpoint('approve'));
  router.post('/owner/v1/transfers/:id/dispatch', endpoint('dispatch'));
  router.post('/owner/v1/transfers/:id/receive', endpoint('receive'));
  router.post('/owner/v1/transfers/:id/cancel', endpoint('cancel'));
  router.post('/owner/v1/transfers/:id/hold', endpoint('hold'));
  router.post('/owner/v1/transfers/:id/writeoff', endpoint('writeoff'));
}
router.get(
  '/decisions',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-decisions').listDecisions(
        req.db,
        req.businessIdentity.session._id,
        req.query
      )
    )
  )
);
router.get(
  '/decisions/:id',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-decisions').readDecision(
        req.db,
        req.businessIdentity.session._id,
        req.params.id
      )
    )
  )
);
router.post(
  '/decisions/:id',
  limiter('business-decisions', 20),
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-decisions').decide(
        req.db,
        req.businessIdentity.session._id,
        req.params.id,
        req.body
      )
    )
  )
);
router.get(
  '/notifications/device',
  wrap(async (req, res) => {
    res.json(
      await require('../services/business-push').deviceStatus(req.db, req.businessIdentity, {
        includeLanguages: req.query.language === '1',
        includeChannels: req.query.channels === '2',
      })
    );
  })
);
router.post(
  '/notifications/device',
  limiter('business-push-registration', 10),
  wrap(async (req, res) => {
    res.json(
      await require('../services/business-push').registerDevice(
        req.db,
        req.businessIdentity,
        req.body
      )
    );
  })
);
router.delete(
  '/notifications/device',
  wrap(async (req, res) => {
    res.json(
      await require('../services/business-push').unregisterDevice(req.db, req.businessIdentity)
    );
  })
);
router.get(
  '/notifications/preferences/:branchId',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-notifications').getPreference(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId,
        { scheduleVersion: req.query.scheduleVersion === '2' ? 2 : 1 }
      )
    )
  )
);
router.post(
  '/notifications/preferences/:branchId',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-notifications').savePreference(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId,
        req.body,
        { scheduleVersion: req.query.scheduleVersion === '2' ? 2 : 1 }
      )
    )
  )
);
router.get(
  '/notifications/stock/:branchId',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-stock-notification-preferences').getStockPreference(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId
      )
    )
  )
);
router.post(
  '/notifications/stock/:branchId',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-stock-notification-preferences').saveStockPreference(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId,
        req.body
      )
    )
  )
);
router.get(
  '/notifications/approvals/:branchId',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-approval-notifications').getApprovalPreference(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId
      )
    )
  )
);
router.post(
  '/notifications/approvals/:branchId',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-approval-notifications').saveApprovalPreference(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId,
        req.body
      )
    )
  )
);
router.get(
  '/inbox',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-notifications').listInbox(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        {
          before: req.query.before,
          includeApprovals: req.query.approvals === '1',
          includeRegisters: req.query.registerSessions === '1',
          includeStock: req.query.stockAlerts === '1',
        }
      )
    )
  )
);
router.post(
  '/inbox/:id/read',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-notifications').markRead(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.id
      )
    )
  )
);
router.get(
  '/reporting/publishers/:branchId',
  wrap(async (req, res) => {
    res.json(
      await require('../services/business-publishers').listPublishers(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId
      )
    );
  })
);
router.post(
  '/reporting/publishers/:branchId',
  wrap(async (req, res) => {
    res.json(
      await require('../services/business-publishers').changePublisher(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.params.branchId,
        req.body
      )
    );
  })
);
router.get(
  '/overview',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-reports').readBusinessOverview(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.query,
        { cloud: true }
      )
    )
  )
);
const listBusinessReceipts = wrap(async (req, res) =>
  res.json(
    await require('../services/business-receipts').readReceipts(
      req.db,
      await require('../services/business-receipts').receiptContext(
        req.businessAccess,
        req.businessIdentity.user,
        req.query,
        req.params.id
      ),
      req.query,
      req.params.id
    )
  )
);
const branchOffers = wrap(async (req, res) =>
  res.json(
    await require('../services/business-offers').offers(req, () =>
      req.businessAccess.authenticate(token(req))
    )
  )
);
router.get('/offers', branchOffers);
router.post('/offers', limiter('business-offer-writes', 30), branchOffers);
router.get('/sales', listBusinessReceipts);
router.get('/sales/:id', listBusinessReceipts);
router.post(
  '/sales/:id/approval',
  limiter('business-order-approval', 30),
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-order-decisions').decide(
        req.db,
        req.businessAccess,
        req.businessIdentity.user,
        req.params.id,
        req.body,
        () => req.businessAccess.authenticate(token(req))
      )
    )
  )
);
router.get(
  '/insights',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-insights').readBusinessInsights(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user, {
          reporting: true,
          customers: req.query.customers === '1',
        }),
        req.query
      )
    )
  )
);
router.get(
  '/items',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-reports').readBusinessItems(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.query,
        { cloud: true }
      )
    )
  )
);
router.get(
  '/wording',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-wording').readBusinessWording(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.query
      )
    )
  )
);
router.get(
  '/context',
  wrap(async (req, res) => res.json(await req.businessAccess.contextFor(req.businessIdentity.user)))
);
router.get(
  '/stock',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-stock-reports').readStockSummary(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.query
      )
    )
  )
);
router.get(
  '/register-summaries',
  wrap(async (req, res) =>
    res.json(
      await require('../services/business-register-reports').readRegisterSummary(
        req.db,
        await req.businessAccess.contextFor(req.businessIdentity.user),
        req.query
      )
    )
  )
);
router.post(
  '/session/rotate',
  wrap(async (req, res) => res.json(await req.businessAccess.rotate(token(req))))
);
router.delete(
  '/session',
  wrap(async (req, res) => res.json(await req.businessAccess.revoke(token(req))))
);
router.get(
  '/sessions',
  wrap(async (req, res) => res.json(await req.businessAccess.listSessions(token(req))))
);
router.delete(
  '/sessions/:id',
  wrap(async (req, res) => res.json(await req.businessAccess.revoke(token(req), req.params.id)))
);
module.exports = router;
