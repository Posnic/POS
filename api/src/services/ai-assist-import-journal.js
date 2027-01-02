'use strict';

const { ObjectId } = require('mongodb');

// Only standalone imports need checkpoints. The review owns the write plan,
// while the product carries a single replaceable marker from its last import.
const lease = () => new Date(Date.now() + 60000);

async function claimImport(reviews, filter) {
  const run = new ObjectId();
  const claimed = await reviews.updateOne(
    {
      ...filter,
      expires: { $gt: new Date() },
      $or: [
        { state: { $in: ['pending', 'interrupted'] } },
        { state: 'executing', leaseUntil: { $lte: new Date() } },
      ],
    },
    { $set: { state: 'executing', run, leaseUntil: lease() } }
  );
  if (!claimed.modifiedCount) return null;
  const owner = { _id: filter._id, session: filter.session, run, state: 'executing' };
  const current = await reviews.findOne(owner, {
    projection: { writes: 1, history: 1, 'counts.fingerprint': 1 },
  });
  if (!current) throw new Error('Import ownership changed.');
  const writes = current.writes || [];
  return {
    owner,
    writes,
    history: current.history,
    reviewedFingerprint: current.counts?.fingerprint,
    async prepare(index, before, history) {
      const prior = writes[index];
      const write = prior || {
        id: before ? before[0] : new ObjectId(),
        stamp: new ObjectId(),
        at: new Date(),
        before,
      };
      const saved = await reviews.updateOne(owner, {
        ...(prior ? {} : { $push: { writes: write } }),
        $set: { history, leaseUntil: lease() },
      });
      if (!saved.matchedCount) throw new Error('Import ownership changed.');
      return write;
    },
  };
}

module.exports = { claimImport };
