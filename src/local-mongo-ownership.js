const path = require('path');
const fs = require('fs');

async function ownsMongo({ port, dataPath, uri, MongoClient = require('mongodb').MongoClient }) {
  let client;
  try {
    const target = new URL(uri || `mongodb://127.0.0.1:${port}/PosnicPro`);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) return false;
    target.hostname = '127.0.0.1';
    target.port = String(port);
    client = new MongoClient(target.toString(), { serverSelectionTimeoutMS: 2000, connectTimeoutMS: 2000 });
    await client.connect();
    const result = await client.db('admin').command({ getCmdLineOpts: 1 });
    const actual = result.parsed?.storage?.dbPath;
    if (!actual) return false;
    const normalize = value => {
      const resolved = fs.realpathSync(value);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return normalize(path.resolve(actual)) === normalize(path.resolve(dataPath));
  } catch (_) {
    return false;
  } finally {
    if (client) await client.close().catch(() => {});
  }
}
module.exports = { ownsMongo };
