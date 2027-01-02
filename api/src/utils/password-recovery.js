'use strict';
const { randomBytes, createHash } = require('node:crypto');

function digest(token) {
  return createHash('sha256').update('password-reset-v1:').update(token).digest('hex');
}
function issue(user) {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    record: {
      digest: digest(token),
      subject: String(user._id),
      license: String(user.license || ''),
      email: user.email,
      version: user.authVersion ?? 0,
      expiresAt: new Date(Date.now() + 600000),
    },
  };
}
function current(user, token) {
  const record = user?.passwordRecovery;
  return (
    !!record &&
    record.digest === digest(token) &&
    record.subject === String(user._id) &&
    record.license === String(user.license || '') &&
    record.email === user.email &&
    record.version === (user.authVersion ?? 0) &&
    record.expiresAt instanceof Date &&
    record.expiresAt > new Date()
  );
}
function account(user) {
  return {
    _id: user._id,
    license: user.license ?? null,
    email: user.email,
    authVersion: user.authVersion ?? { $in: [null, 0] },
  };
}
function consume(user, token) {
  return {
    ...account(user),
    'passwordRecovery.digest': digest(token),
    'passwordRecovery.expiresAt': { $gt: new Date() },
  };
}
module.exports = { issue, digest, current, account, consume };
