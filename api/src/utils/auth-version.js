'use strict';

// Missing versions are the pre-recovery generation. Incrementing the account
// version revokes both JWTs and sessions, including tokens issued in the same
// second as a reset. Password timestamps alone cannot do that.
const version = (value) => Number(value && value.authVersion) || 0;
const current = (user, credential) => version(user) === version(credential);
// Only bind a freshly issued or verified JWT. The session must never
// contain a reusable bearer credential or inherit a previous login's binding.
function stampSession(req, user, token, claims) {
  if (!req?.session) return;
  req.session.authVersion = version(user);
  const verified = token ? claims || require('jsonwebtoken').decode(token) : null;
  if (verified?.webPosRegistration !== undefined)
    req.session.webPosRegistration = verified.webPosRegistration;
  else delete req.session.webPosRegistration;
  if (!token) {
    delete req.session.restoredLogin;
    return;
  }
  req.session.restoredLogin = {
    user: String(user._id || user.id),
    digest: require('crypto').createHash('sha256').update(token).digest('hex'),
    expires: verified?.exp,
  };
}
module.exports = { version, current, stampSession };
