'use strict';
const { ObjectId } = require('mongodb');

// Counters and device_meta are installation-local, like sale numbering. The
// existing shared document formatter adds the till identity before sync.
async function nextPurchaseNumber(db, branchId, license, prefix = 'RID') {
  // Only canonical identifiers may enter a Mongo query; reject operator objects.
  const branchObjectId = new ObjectId(String(branchId));
  const licenseObjectId = new ObjectId(String(license));
  const counters = db.collection('counters');
  const key = {
    kind: 'purchase_id',
    branch_key: String(branchId),
    license_key: String(license),
  };
  const id = `purchase:${key.license_key}:${key.branch_key}`;
  if (!(await counters.findOne({ _id: id }))) {
    const rows = await db
      .collection('receivings')
      .find(
        { branch_id: branchObjectId, license: licenseObjectId },
        { projection: { receiving_id: 1 } }
      )
      .toArray();
    let seed = 0;
    const escapedPrefix = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const legacy = new RegExp(`^${escapedPrefix}([0-9]{1,12})$`);
    for (const row of rows) {
      const number = String(row.receiving_id || '');
      const match = number.match(/-([0-9]{1,12})$/) || number.match(legacy);
      if (match) seed = Math.max(seed, Number(match[1]));
    }
    try {
      await counters.updateOne(
        { _id: id },
        { $setOnInsert: { ...key, seq: seed } },
        { upsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  const result = await counters.findOneAndUpdate(
    { _id: id },
    { $inc: { seq: 1 } },
    { returnDocument: 'after' }
  );
  const sequence = (result?.value || result)?.seq;
  if (!Number.isSafeInteger(sequence) || sequence < 1)
    throw new Error('Could not allocate a purchase number.');
  return require('../repositories/sale.repository').buildDocNumber(
    prefix || 'P',
    branchId,
    sequence,
    {
      fallbackPrefix: prefix,
      numberingContext: { db, license },
    }
  );
}

module.exports = { nextPurchaseNumber };
