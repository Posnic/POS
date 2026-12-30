'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { createHash } = require('node:crypto');

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const snapshot = (records) =>
  hash([...records].sort((a, b) => String(a._id).localeCompare(String(b._id))));
const review = {
  status: false,
  message:
    'Review the original location import and current items before retrying. Nothing was written.',
};

// Called only after validating every row. The private ledger stores original
// changes, never guesses a price or quantity from the state after a sale.
async function locationHistory(repo, rows, matches, license, branchId, actor, fields) {
  const enabled = rows.some((row) => row.stock_locations);
  const skipped = new Map();
  const ledger = await repo.getCollection('csv_import_history');
  // Compare validated values, not the order in which the mapper saw fields.
  // Only sort keys and row fingerprints. The picking order is meaningful.
  const rowKeys = rows.map((row) =>
    hash(
      Object.keys(row)
        .sort()
        .map((key) => [key, row[key]])
    )
  );
  const digest = hash([license, branchId, [...rowKeys].sort()]);
  const legacy = hash([license, branchId, rows]);
  const members = rows.map((row) => hash([row.itemid, row.name]));
  const stockKeys = rows.map((row, i) => hash([members[i], row.available_quantity]));
  const ids = [...matches.values()].map((item) => item._id);
  // Match unfinished writes by file as well as by id. A deleted or renamed
  // item must not become a new insertion on the first retry.
  const entries = await ledger
    .find({
      license,
      $or: [
        { _id: { $in: [...ids, digest, legacy] } },
        { digest: { $in: [digest, legacy] }, done: { $ne: true } },
        { branchId, members: { $in: members } },
      ],
    })
    .toArray();
  const matchedIds = new Set(ids.map(String));
  const reserved = new Map();
  for (const entry of entries) {
    if (
      (entry.digest !== digest && entry.digest !== legacy) ||
      entry.done ||
      matchedIds.has(String(entry._id))
    )
      continue;
    // Only an explicitly prepared insert may be missing. Confirm that its
    // reserved id has never been used, including by a soft-deleted product.
    const row = rows[entry.rowKey ? rowKeys.indexOf(entry.rowKey) : entry.index];
    if (
      !entry.created ||
      !row ||
      matches.has(row) ||
      reserved.has(row) ||
      String(entry.branchId) !== String(branchId)
    )
      return { result: review };
    const db = await BaseModel.getDb();
    const exists = await db
      .collection('items')
      .findOne({ _id: entry._id, license }, { projection: { _id: 1 } });
    if (exists) return { result: review };
    reserved.set(row, entry);
  }
  const byId = new Map(entries.map((entry) => [String(entry._id), entry]));
  const receipt =
    byId.get(digest) ||
    byId.get(legacy) ||
    entries.find((entry) => entry.canonicalDigest === digest);
  if (receipt) {
    if (matches.size !== rows.length || receipt.snapshot !== snapshot(matches.values()))
      return { result: review };
    // After a crash an older receipt can still own unfinished item stamps.
    // Validate the original snapshot and every stamp before acknowledging any.
    const unfinished = [];
    for (const item of matches.values()) {
      const prior = byId.get(String(item._id));
      if (!prior || prior.done) continue;
      if (
        (prior.digest !== digest && prior.digest !== receipt._id) ||
        !prior.stamp?.equals(item.last_import_write) ||
        String(prior.branchId) !== String(branchId)
      )
        return { result: review };
      unfinished.push(prior);
    }
    if (unfinished.length && !receipt.members) {
      // Only the original layout proves what these older hashes represent.
      // Save the canonical evidence first, so another exit is safe too.
      if (receipt._id !== legacy) return { result: review };
      const upgraded = await ledger.updateOne(
        { _id: legacy, license, branchId, snapshot: receipt.snapshot, members: { $exists: false } },
        { $set: { canonicalDigest: digest, members, stockKeys, rowKeys } }
      );
      if (!upgraded.matchedCount) return { result: review };
    }
    for (const intent of unfinished) await acknowledge(intent);
    return {
      result: {
        status: true,
        data: [],
        message: 'Import already completed. ' + rows.length + ' unchanged. No items were written.',
      },
    };
  }

  // A receipt created before row fingerprints existed cannot prove that
  // a differently arranged sheet is a fresh stock adjustment.
  const uncertain = [];
  for (const [row, item] of matches) {
    const prior = byId.get(String(item._id));
    if (
      prior?.done &&
      prior.digest &&
      !prior.rowVersion &&
      Number(item.available_quantity) !== row.available_quantity
    )
      uncertain.push(prior.digest);
  }
  if (
    uncertain.length &&
    (await ledger.findOne({
      _id: { $in: uncertain },
      license,
      branchId,
      snapshot: { $exists: true },
      members: { $exists: false },
    }))
  )
    return { result: review };

  // Recovered quantities remain protected even if the location column is
  // removed, only one row is resubmitted or another row has been edited.
  const priorStock = new Set();
  const priorRows = new Set();
  for (const entry of entries) {
    for (const key of entry.stockKeys || []) priorStock.add(key);
    for (const key of entry.rowKeys || []) priorRows.add(key);
  }
  if (
    rows.some(
      (row, i) =>
        priorRows.has(rowKeys[i]) ||
        (priorStock.has(stockKeys[i]) &&
          Number(matches.get(row)?.available_quantity) !== row.available_quantity)
    )
  )
    return { result: review };

  const tracked = (doc) =>
    Object.fromEntries(
      fields.filter(({ field }) => doc[field] !== undefined).map(({ field }) => [field, doc[field]])
    );
  const prepared = new Map();
  const pending = [];
  const saved = new Map();
  for (const [row, item] of matches) {
    const entry = byId.get(String(item._id));
    if (!entry) continue;
    const same =
      enabled &&
      (entry.digest === digest || entry.digest === legacy) &&
      String(entry.branchId) === String(branchId);
    const applied = entry.stamp?.equals?.(item.last_import_write);
    if (entry.done) {
      if (same && applied) saved.set(row, item);
      continue;
    }
    if (!same || !entry.stamp || !entry.at || !entry.oldValues || !entry.newValues)
      return { result: review };
    if (!applied) {
      if (entry.before !== hash(item)) return { result: review };
      prepared.set(row, entry);
      continue;
    }
    // Stock can move independently after the write. Never replay it, and
    // never mistake an intervening price or location edit for a clean retry.
    if (
      Object.keys(entry.newValues).some(
        (field) => hash([item[field]]) !== hash([entry.newValues[field]])
      ) ||
      hash([item.stock_locations]) !== entry.locations
    )
      return { result: review };
    pending.push(entry);
    saved.set(row, item);
  }
  if (!enabled) return { skipped };

  async function record(intent) {
    return repo.logItemChanges(
      { _id: intent._id, branch_id: branchId, name: intent.name },
      intent.oldValues,
      intent.newValues,
      { userName: intent.userName, userId: intent.userId, locationImport: intent },
      'Import'
    );
  }

  async function acknowledge(intent) {
    const result = await ledger.replaceOne(
      { _id: intent._id, license, stamp: intent.stamp },
      { license, branchId, stamp: intent.stamp, digest, done: true, rowVersion: 2 }
    );
    if (!result.matchedCount) throw new Error('Import ownership changed. Review the items.');
  }

  // Keep recovery evidence until the entire mixed file has a receipt.
  const repairs = pending.filter((intent) => !intent.created);
  let repaired = 0;
  for (const intent of repairs) if (await record(intent)) repaired++;
  if (pending.length) for (const [row, item] of saved) skipped.set(row, item);

  // A second exit can occur after a new row is inserted but before finish.
  // Give that insert its own durable identity before it can become sellable.
  // A later retry may verify this row but must never turn it into an update.
  const created = [];
  const indices = pending.length ? new Map(rows.map((row, index) => [row, index])) : null;
  async function prepareInsert(row, document) {
    if (!pending.length) return;
    const prior = reserved.get(row);
    if (
      prior &&
      (hash(prior.newValues) !== hash(tracked(document)) ||
        prior.locations !== hash([document.stock_locations]))
    )
      throw new Error(review.message);
    const intent = prior || {
      rowKey: rowKeys[indices.get(row)],
      _id: new ObjectId(),
      license,
      branchId,
      digest,
      stamp: new ObjectId(),
      at: new Date(),
      created: true,
      oldValues: {},
      newValues: tracked(document),
      locations: hash([document.stock_locations]),
    };
    if (!prior) await ledger.insertOne(intent);
    created.push(intent);
    document._id = intent._id;
    document.last_import_write = intent.stamp;
  }

  async function prepare(row, item, changes) {
    const prior = prepared.get(row);
    if (prior) {
      if (hash(prior.newValues) !== hash(tracked(changes)))
        throw new Error('Resolved item values changed. Review the location import.');
      return prior;
    }
    const intent = {
      _id: item._id,
      license,
      branchId,
      digest,
      stamp: new ObjectId(),
      at: new Date(),
      name: changes.name,
      ...actor,
      before: hash(item),
      oldValues: tracked(item),
      newValues: tracked(changes),
      locations: hash([changes.stock_locations ?? item.stock_locations]),
    };
    // A competing worker cannot replace an unfinished intent.
    await ledger.replaceOne({ _id: item._id, license, done: true }, intent, { upsert: true });
    return intent;
  }

  async function finish(touched, parts) {
    if (!pending.length && !priorStock.size) return;
    if (skipped.size + touched.length !== rows.length)
      throw new Error('Recovery incomplete. Review the items before continuing.');
    await ledger.insertOne({
      _id: digest,
      license,
      branchId,
      members,
      stockKeys,
      rowKeys,
      snapshot: snapshot([...skipped.values(), ...touched]),
    });
    for (const intent of [...pending, ...created]) await acknowledge(intent);
    if (skipped.size) parts.push(skipped.size + ' previously saved');
    if (repaired) parts.push(repaired + (repaired === 1 ? ' history repair' : ' history repairs'));
  }

  return { skipped, prepare, prepareInsert, record, acknowledge, finish };
}

module.exports = locationHistory;
