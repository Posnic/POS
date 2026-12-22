'use strict';
const BaseModel = require('../models/base.model');

module.exports = async function writeStockMovement(write) {
  const db = await BaseModel.getDb();
  const topology = db.client?.topology?.description;
  const supportsTransactions =
    topology?.type === 'Sharded' ||
    Array.from(topology?.servers?.values() || []).some((server) => server.type === 'RSPrimary');
  if (!supportsTransactions) return write({});
  return db.client.withSession((session) =>
    session.withTransaction(() => write({ session }), { writeConcern: { w: 'majority' } })
  );
};
