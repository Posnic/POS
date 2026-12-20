'use strict';
const { randomUUID } = require('node:crypto');
const { fail } = require('../utils/branch-access');

// Shared by workers of this installation, never by the sales sync stream.
// A missing marker is ambiguous on older installations. Do not adopt it.
async function issue(db, license) {
  const origins = db.collection('payment_correction_origins');
  const key = { _id: license };
  await origins.updateOne(key, { $setOnInsert: { origin: randomUUID() } }, { upsert: true });
  const row = await origins.findOne(key);
  if (!row?.origin) fail('Cannot verify the original installation.', 409);
  return row.origin;
}

async function owns(db, license, job) {
  if (typeof job?.origin !== 'string' || !job.origin) return false;
  const row = await db.collection('payment_correction_origins').findOne({ _id: license });
  return job.origin === row?.origin;
}

async function requireOrigin(db, license, job) {
  if (!await owns(db, license, job))
    fail('Check this correction on the original installation before continuing.', 409);
}

module.exports = { issue, owns, requireOrigin };
