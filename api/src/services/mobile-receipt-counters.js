'use strict';
const { ObjectId } = require('mongodb');
const { randomUUID } = require('node:crypto');
const table = (db) => db.collection('mobile_receipt_counters');
const scope = (branchId, counter) => ({ branchId: new ObjectId(String(branchId)), counter });
const valid = (id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const online = () => ({ seen: { $gte: new Date(Date.now() - 125000) } });
const key = (branchId, id) => String(branchId) + '/' + id;

// Called only from the authenticated desktop bill poll. Probes never become print jobs.
async function poll(req) {
  const { branchId, tillId, counterProtocol } = req.body;
  if (
    counterProtocol !== 1 ||
    !valid(req.printCounter) ||
    !ObjectId.isValid(String(branchId)) ||
    !req.db
  )
    return null;
  const db = req.db;
  const branch = await db
    .collection('branches')
    .findOne({ _id: new ObjectId(String(branchId)) }, { projection: { license: 1 } });
  if (!branch?.license) return null;
  const counter = req.printCounter;
  const _id = key(branchId, counter);
  const row = await table(db).findOneAndUpdate(
    { _id },
    {
      $set: {
        ...scope(branchId, counter),
        license: branch.license,
        name: String(tillId || '')
          .trim()
          .slice(0, 80),
        seen: new Date(),
      },
    },
    {
      upsert: true,
      returnDocument: 'after',
      includeResultMetadata: false,
      projection: { check: 1 },
    }
  );
  if (!row?.check || row.check.until <= new Date() || typeof row.check.ready === 'boolean')
    return null;
  return row.check.id;
}
async function reply(req) {
  const { branchId, probe, ready } = req.body;
  if (
    !valid(req.printCounter) ||
    !ObjectId.isValid(String(branchId)) ||
    typeof probe !== 'string' ||
    typeof ready !== 'boolean'
  )
    return false;
  const result = await table(req.db).updateOne(
    {
      _id: key(branchId, req.printCounter),
      'check.id': probe,
      'check.until': { $gt: new Date() },
      'check.ready': { $exists: false },
    },
    { $set: { 'check.ready': ready } }
  );
  return result.matchedCount === 1;
}
async function list(db, c) {
  const rows = await table(db)
    .find(
      { branchId: c.branchId, license: c.license, ...online() },
      { projection: { counter: 1, name: 1 } }
    )
    .toArray();
  return rows
    .filter((r) => valid(r.counter) && r.name)
    .map((r) => ({ id: r.counter, name: r.name }));
}
async function begin(db, c, device, counter) {
  if (!valid(counter)) return null;
  const id = randomUUID();
  const check = { id, device, user: c.userId, until: new Date(Date.now() + 90000) };
  const result = await table(db).updateOne(
    {
      ...scope(c.branchId, counter),
      license: c.license,
      ...online(),
      $or: [
        { 'check.until': { $lte: new Date() } },
        { 'check.id': { $exists: false } },
        { 'check.device': device },
        { 'check.ready': { $exists: true } },
      ],
    },
    { $set: { check } }
  );
  return result.matchedCount === 1 ? id : null;
}
async function status(db, c, device, counter, id) {
  if (!valid(counter) || typeof id !== 'string') return 'expired';
  const row = await table(db).findOne({
    ...scope(c.branchId, counter),
    license: c.license,
    'check.id': id,
    'check.device': device,
    'check.user': c.userId,
    'check.until': { $gt: new Date() },
  });
  if (!row) return 'expired';
  if (row.check.ready === false) return 'failed';
  if (row.check.ready !== true) return 'waiting';
  const confirmed = await table(db).updateOne(
    { _id: row._id, 'check.id': id, 'check.ready': true },
    { $addToSet: { verifiedDevices: device } }
  );
  return confirmed.matchedCount === 1 ? 'ready' : 'expired';
}
async function verified(db, c, device, counter) {
  if (!valid(counter)) return false;
  const row = await table(db).findOne(
    { ...scope(c.branchId, counter), license: c.license, verifiedDevices: device, ...online() },
    { projection: { _id: 1 } }
  );
  return !!row;
}
module.exports = { verified, poll, reply, list, begin, status, valid };
