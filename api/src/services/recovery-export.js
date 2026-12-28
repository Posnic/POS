'use strict';

// Run outside the Electron UI thread. This reader never connects to a database.
const { workerData, parentPort } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
// Electron workers have their own loader. Refresh the API runtime path
// prepared by the desktop server, including after a packaged relaunch.
if (workerData?.task === 'receipt-comparison') require('node:module')._initPaths();
const { BSON, ObjectId } = require('mongodb');
const { recoveryFacts } = require('./recovered-sale');

function check(ok) {
  if (!ok) throw Error('Receipt cannot be verified');
}
function id(value) {
  check(value instanceof ObjectId || (typeof value === 'string' && /^[a-f0-9]{24}$/.test(value)));
  return String(value);
}
function receiptFacts(manager, folder, number) {
  check(typeof number === 'string' && /^[a-zA-Z0-9_./-]{1,128}$/.test(number));
  const read = (name, max) => manager._readBackupFile(folder, name, folder, max);
  const manifest = JSON.parse(read('manifest.json', 1024 * 1024).toString('utf8'));
  check(
    manifest.dbName === manager.dbName &&
      manifest.version === '2.0' &&
      manifest.format === 'ejson' &&
      Array.isArray(manifest.collections)
  );
  const entries = new Map();
  const hashes = [];
  let count = 0;
  for (const row of manifest.collections) {
    check(
      row &&
        !row.error &&
        typeof row.name === 'string' &&
        !entries.has(row.name) &&
        Number.isSafeInteger(row.documents) &&
        row.documents >= 0 &&
        typeof row.hash === 'string' &&
        /^[a-f0-9]{64}$/.test(row.hash)
    );
    entries.set(row.name, row);
    count += row.documents;
    hashes.push(row.name + ':' + row.hash);
  }
  const digest = (input) => createHash('sha256').update(input).digest('hex');
  check(count === manifest.totalDocuments && digest(hashes.sort().join('|')) === manifest.dataHash);
  check(entries.get('_posnic_sync')?.documents > 0);
  function one(name, matches) {
    const entry = entries.get(name);
    check(entry && entry.documents > 0);
    const compressed = read(name + '.json.gz', 32 * 1024 * 1024);
    const raw = gunzipSync(compressed, { maxOutputLength: 64 * 1024 * 1024 });
    check(digest(raw) === entry.hash);
    const rows = BSON.EJSON.parse(raw.toString('utf8'));
    check(Array.isArray(rows) && rows.length === entry.documents);
    const selected = rows.filter(matches);
    check(selected.length === 1);
    return selected[0];
  }
  const sale = one('sales', (row) => row.sales_id === number);
  const branchId = id(sale.branch_id);
  one('sync_outbox', (row) => row.collection === 'sales' && id(row.documentId) === id(sale._id));
  const drawer = one('cashregister', (row) => id(row._id) === id(sale.cashregister_id));
  const movement = one(
    'stocklogs',
    (row) => row.reference === number && id(row.branch_id) === branchId
  );
  return recoveryFacts(
    id(sale.license),
    {
      id: branchId,
      currency: sale.currencyCode,
      currencyDigits: sale.currencyDigits,
    },
    { sale, drawer, movement }
  );
}

if (workerData?.task === 'receipt-comparison') {
  const Manager = require(workerData.managerPath);
  try {
    const manager = new Manager({ dbName: workerData.dbName });
    parentPort.postMessage(receiptFacts(manager, workerData.folder, workerData.number));
  } catch {
    parentPort.postMessage(null);
  }
}
module.exports = { receiptFacts };
