'use strict';
// Run only as a disposable child of the local integration suite.
const uri = process.env.MONGODB_URI;
if (!process.send || process.env.NODE_ENV !== 'test' ||
    !/^mongodb:\/\/127\.0\.0\.1:\d+\/assist_workflows(?:\?|$)/.test(uri)) throw Error('Invalid test database');
const mongoose = require('mongoose');
const express = require('express');
const [point, oats] = process.argv.slice(2);
async function run() {
  global.fetch = async () => { throw Error('Offline test'); };
  await mongoose.connect(uri, { monitorCommands: true });
  const Base = require('../../src/models/base.model');
  const client = Base.mongoClient = mongoose.connection.getClient();
  Base.database = mongoose.connection.db;
  let pending;
  client.on('commandStarted', ({ command, requestId }) => {
    const op = command.updates?.[0];
    if (!op) return;
    if ((point === 'payment' && command.update === 'sales' && op.u.$set?.parked_checkout_attempt) ||
        (['reserve', 'release'].includes(point) && command.update === 'items' && (String(op.q._id) === oats) === (point === 'release') &&
          Object.keys(op.u[0]?.$set || {}).some(key => key.startsWith('parked_stock.'))) ||
        (point === 'register' && command.update === 'cashregister' && op.u.$push?.register_sales))
      pending = requestId;
  });
  client.on('commandSucceeded', ({ requestId, reply }) => {
    if (requestId === pending && reply.nModified === 1) process.exit(86);
  });
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(require('../../src/db/request-db').attachDb);
  app.use('/api/sales', require('../../src/routes/sales.routes'));
  const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.once('disconnect', () => process.exit());
}
run().catch(error => { console.error(error.message); process.exit(1); });
