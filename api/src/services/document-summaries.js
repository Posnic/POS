'use strict';

// Only the originating API owns the editable records. Reconcile in bounded
// key order so hard deletes, offline edits and pre-existing rows all converge
// without requiring a replica set, change streams or per-record requests.
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const { notSeededClause } = require('./demo-data');
const states = {
  quotes: ['open', 'draft', 'sent', 'accepted', 'declined', 'invoiced', 'converted', 'cancelled'],
  invoices: ['draft', 'unpaid', 'partial', 'paid', 'cancelled'],
};
const oid = (value) => value?._bsontype === 'ObjectId' && typeof value.toHexString === 'function';
const validDate = (value) => value instanceof Date && Number.isFinite(value.getTime());
const local = { _syncMeta: { $exists: false } };

function summary(kind, doc) {
  const number = kind === 'quotes' ? doc.quote_id : doc.invoice_id;
  const changed = doc.updated_date ?? doc.created_date;
  if (
    !(oid(doc._id) && oid(doc.license) && oid(doc.branch_id)) ||
    !validDate(changed) ||
    !states[kind].includes(doc.status) ||
    typeof number !== 'string' ||
    !number.trim() ||
    number.length > 100 ||
    !Number.isFinite(doc.total) ||
    doc.total < 0
  )
    return null;
  const pending = doc.sale_pending || doc.issue_pending || doc.pending_receipt;
  return {
    _id: kind + ':' + doc._id,
    license: doc.license,
    branch_id: doc.branch_id,
    number,
    changed,
    status: pending ? 'processing' : doc.status,
    total: doc.total,
  };
}

async function reconcile(db, kind, after = '', limit = 500) {
  if (!Object.hasOwn(states, kind)) throw new Error('Unknown document type');
  const prefix = kind + ':';
  const target = db.collection('document_summaries');
  // Read the previous state first. A concurrent publisher must not make
  // a newly inserted source look deleted in an earlier source scan.
  const prior = await target
    .find({ ...local, _id: { $gt: prefix + after, $lt: prefix + 'g' } })
    .sort({ _id: 1 })
    .limit(limit)
    .toArray();
  const sources = await db
    .collection(kind)
    .find(
      {
        ...notSeededClause(kind),
        ...local,
        _id: { $type: 'objectId', ...(after && { $gt: new ObjectId(after) }) },
      },
      {
        projection: {
          branch_id: 1,
          license: 1,
          [kind === 'quotes' ? 'quote_id' : 'invoice_id']: 1,
          updated_date: 1,
          created_date: 1,
          status: 1,
          total: 1,
          sale_pending: 1,
          issue_pending: 1,
          pending_receipt: 1,
        },
      }
    )
    .sort({ _id: 1 })
    .limit(limit)
    .toArray();
  // Stop at the shorter complete range. A source on the next page must
  // never appear to have been removed because the pages differ in length.
  const boundaries = [];
  if (sources.length === limit) boundaries.push(prefix + sources.at(-1)._id);
  if (prior.length === limit) boundaries.push(prior.at(-1)._id);
  const end = boundaries.sort()[0];
  const old = new Map(prior.map((row) => [row._id, row]));
  const changes = [];
  function stage(row, existing) {
    if (end && row._id > end) return;
    let revision = 1;
    if (existing) {
      const { revision: version, ...content } = existing;
      delete content.updated_date;
      delete content.published;
      if (isDeepStrictEqual(row, content)) return;
      revision = version + 1;
    }
    const replacement = { ...row, revision, updated_date: new Date() };
    changes.push(
      existing
        ? {
            replaceOne: {
              filter: { _id: row._id, ...local, revision: existing.revision },
              replacement,
            },
          }
        : { insertOne: { document: replacement } }
    );
  }
  for (const doc of sources) {
    const row = summary(kind, doc);
    if (!row) continue;
    const existing = old.get(row._id);
    if (
      existing &&
      (!existing.branch_id.equals(row.branch_id) || !existing.license.equals(row.license))
    )
      continue;
    stage(row, existing);
    old.delete(row._id);
  }
  for (const { _id, license, branch_id } of old.values())
    stage({ _id, license, branch_id, deleted: true }, old.get(_id));
  if (changes.length) {
    try {
      await target.bulkWrite(changes, { ordered: false });
    } catch (error) {
      // Another worker may have inserted the same immutable identity.
      if (
        error.code !== 11000 ||
        !error.writeErrors?.length ||
        error.writeErrors.some((e) => e.code !== 11000)
      )
        throw error;
    }
  }
  return end?.slice(prefix.length) || '';
}

function start({ tenants }) {
  const cursors = new WeakMap();
  let stopped = false,
    timer;
  async function tick() {
    let more = false;
    try {
      const seen = new Set();
      for (const { db, suspended } of tenants()) {
        if (stopped) return;
        if (!db || suspended || seen.has(db)) continue;
        seen.add(db);
        try {
          if (cursors.get(db)?.next > Date.now()) continue;
          const progress = cursors.get(db) || {};
          cursors.set(db, progress);
          for (const kind of Object.keys(states)) {
            if (progress[kind] === null) continue;
            progress[kind] = (await reconcile(db, kind, progress[kind])) || null;
            if (progress[kind]) more = true;
          }
          if (!progress.quotes && !progress.invoices) cursors.set(db, { next: Date.now() + 30000 });
        } catch (error) {
          console.error('[document summaries]', error.code || error.name);
        }
      }
    } catch (error) {
      console.error('[document summaries]', error.code || error.name);
    }
    if (!stopped) timer = setTimeout(tick, more ? 1000 : 30000).unref();
  }
  timer = setTimeout(tick, 1000).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
module.exports = { reconcile, start };
