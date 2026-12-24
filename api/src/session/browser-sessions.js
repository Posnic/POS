'use strict';

const { createHmac } = require('node:crypto');
const session = require('express-session');
const { parse } = require('cookie');
const { Router } = require('express');
const { protect } = require('../middleware/csrf');
const { authCookieOptions, isProduction } = require('../utils/auth-cookie');
const directLocal = require('../middleware/direct-local');

module.exports = function browserSessions(options, createStore) {
  // express-session installs its cookie generator on the store instance.
  // Sharing an instance would silently replace the network policy at startup.
  const networkStore = createStore();
  const localStore = createStore();
  if (networkStore === localStore) throw new Error('Separate session stores required');
  const production = isProduction();
  const { maxAge } = options.cookie;
  const standard = session({
    ...options,
    store: networkStore,
    cookie: production
      ? { ...authCookieOptions(), secure: true, maxAge }
      : { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge },
  });
  // WebKit needs a separate cookie for same-machine standalone HTTP.
  const local = session({
    ...options,
    store: localStore,
    name: 'posnic.loopback',
    secret: createHmac('sha256', options.secret[0])
      .update('posnic-loopback-session-v1')
      .digest('hex'),
    proxy: false,
    cookie: { httpOnly: true, sameSite: 'strict', secure: 'auto', maxAge },
  });

  // Expose only the protected chain. Both stores must finish loading the
  // credential before validation, and no application route can run in between.
  const middleware = Router();
  middleware.use(
    function loadSession(req, res, next) {
      if (directLocal(req)) return local(req, res, next);
      return standard(req, res, (err) => {
        // Also restore the policy on rolling sessions loaded from storage.
        if (!err && production && req.session?.cookie) {
          Object.assign(req.session.cookie, authCookieOptions());
        }
        next(err);
      });
    },
    function protectBrowser(req, res, next) {
      // express-session verifies its own signed cookie. Only the JWT is needed
      // by application handlers. Publish it after checking the browser write.
      const jwt = parse(req.headers.cookie || '').jwt;
      return protect(
        req,
        res,
        () => {
          req.cookies = jwt ? { jwt } : {};
          next();
        },
        jwt
      );
    }
  );
  return {
    middleware,
    async close() {
      // Standalone only. Do not instantiate an unused pool or close tenant clients.
      await Promise.all([networkStore, localStore].map(async (store) => store._baseStore?.close()));
    },
  };
};
