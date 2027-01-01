'use strict';

// Missing versions are the pre-recovery generation. Incrementing the account
// version revokes both JWTs and sessions, including tokens issued in the same
// second as a reset. Password timestamps alone cannot do that.
const version = (value) => Number(value && value.authVersion) || 0;
const current = (user, credential) => version(user) === version(credential);
function stampSession(req, user, registration, token, claims) {
  if (!req?.session) return;
  req.session.authVersion = version(user);
  if (registration !== undefined) req.session.webPosRegistration = registration;
  else delete req.session.webPosRegistration;
  // Bind only freshly issued or verified tokens. Never store a bearer token.
  delete req.session.restoredLogin;
  if (!token) return;
  const verified = claims || require('jsonwebtoken').decode(token);
  req.session.restoredLogin = {
    user: String(user._id || user.id),
    digest: require('crypto').createHash('sha256').update(token).digest('hex'),
    expires: verified?.exp,
  };
}
module.exports = { version, current, stampSession };
