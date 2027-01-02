'use strict';

const { BSON } = require('mongodb');
const { setTimeout: delay } = require('node:timers/promises');

// Only batch identical, already authorised inventory queries waiting to start.
// Remove the entry BEFORE dispatch so even a write during an outstanding read
// is visible to a subsequent request. No completed results are cached.
const waiting = new WeakMap();
function stockQuery(collection, pipeline) {
  const run = () =>
    collection.aggregate(pipeline, { maxTimeMS: 15000, allowDiskUse: true }).toArray();
  if (!collection.client || !collection.namespace) return run();
  let queue = waiting.get(collection.client);
  if (!queue) {
    queue = new Map();
    waiting.set(collection.client, queue);
  }
  // Preserve BSON types and every scope, date, sort and filter in the key.
  const key = BSON.serialize({ namespace: collection.namespace, pipeline }).toString('base64');
  if (queue.has(key)) return queue.get(key);
  if (queue.size >= 128) return run();
  const task = delay(10).then(() => {
    queue.delete(key);
    return run();
  });
  queue.set(key, task);
  return task;
}

module.exports = stockQuery;
