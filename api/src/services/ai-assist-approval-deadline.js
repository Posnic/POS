'use strict';

// Only use the expiration from a verified approval. Loading the reviewed
// records can outlast the grant, even when the request started in time.
function deadline(claim) {
  const expires = new Date(claim.exp * 1000);
  if (!Number.isSafeInteger(claim.exp) || !Number.isFinite(expires.getTime()))
    throw Object.assign(new Error('Review this operation again.'), { statusCode: 409 });
  return expires;
}

function current(claim) {
  return deadline(claim).getTime() > Date.now();
}

// Compare against the database clock in the same operation that claims the
// movement or records payment. Never interrupt a movement after that claim.
function filter(claim) {
  return { $expr: { $gt: [deadline(claim), '$$NOW'] } };
}

module.exports = { current, filter };
