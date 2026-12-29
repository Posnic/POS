'use strict';
// Test-only supervisor channel. Never connect to a real shop or a provider.
const { MongoClient } = require('mongodb');
const { listen } = require('../../examples/extensions/accounting-practice-connector.cjs');
let server, client;
const pending = new Map();
let next = 0;
function call(method, ...args) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    process.send({ method, args, id });
  });
}
process.on('disconnect', () => process.exit(0));
process.on('message', async (message) => {
  if (message.id) {
    const p = pending.get(message.id);
    pending.delete(message.id);
    return message.failed
      ? p.reject(Error('Practice callback refused'))
      : p.resolve(message.result);
  }
  if (message.stop) {
    server.closeAllConnections();
    server.close();
    await client.close();
    process.disconnect();
    return;
  }
  const { uri, secret, binding } = message;
  if (client || !/^mongodb:\/\/127\.0\.0\.1:\d+\/$/.test(uri))
    throw Error('Isolated fixture required');
  client = await MongoClient.connect(uri);
  server = await listen({
    db: client.db('practice_connector'),
    binding,
    secret: Buffer.from(secret, 'base64'),
    readEvent: (event) => call('readEvent', event),
    till: {
      read: () => call('read'),
      acknowledge: (...args) => call('acknowledge', ...args),
    },
  });
  process.send({ port: server.address().port });
});
