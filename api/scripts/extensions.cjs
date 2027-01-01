#!/usr/bin/env node
'use strict';
// Local maintenance entry point. It requires the installation's database and
// publisher trust configuration; it is not an HTTP route or an online licence
// activation service. Stop the API, keep its MongoDB available, then restart.
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({
  path: process.env.POSNIC_ENV_FILE || path.join(__dirname, '..', '.env'),
  quiet: true,
});
const { MongoClient } = require('mongodb');
const { stageExtensionArchive } = require('../src/services/extension-installation');
const { activateStagedVersion, pointer } = require('../src/services/extension-activation');
const { readExtensionFile } = require('../../src/extension-file');
const { MAX_ARCHIVE_BYTES } = require('../src/services/extension-archive');
async function main(args = process.argv.slice(2)) {
  const [command, first, second, ...rest] = args;
  const root = process.env.POSNIC_EXTENSIONS_ROOT;
  if (command === 'refresh-kit-review') {
    if (args.length !== 2) throw Error('Supply one absolute signed review file path.');
    try {
      const { refresh } = require('../src/services/extension-kit-review');
      console.log(JSON.stringify(await refresh(root, first)));
    } catch {
      throw Error('Kit review refused. Check the stopped host, inventory, history and signed decisions.');
    }
    return;
  }
  if (command === 'request-history-repair' || command === 'repair-history') {
    if (args.length !== 1) throw Error('History repair takes no arguments.');
    try {
      const { maintainHistory } = require('../src/services/extension-history-repair');
      console.log(JSON.stringify(await maintainHistory(root, command)));
    } catch {
      throw Error('History repair refused. Check the stopped host, storage, clock and signed decision.');
    }
    return;
  }
  const publicKey =
    process.env.POSNIC_EXTENSIONS_PUBLIC_KEY ||
    (process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE &&
      fs.readFileSync(process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE, 'utf8'));
  if (!root || !path.isAbsolute(root) || !publicKey)
    throw Error('Configure an absolute POSNIC_EXTENSIONS_ROOT and the publisher public key.');
  if (command === 'preflight') {
    if (args.length !== 1) throw Error('Usage: extensions.cjs preflight');
    const result = require('../src/services/extension-preflight').preflight({ root, publicKey });
    console.log(JSON.stringify(result));
    if (!result.ready) process.exitCode = 2;
    return;
  }
  if (command === 'repair-current' || command === 'repair-paired-current') {
    const paired = command === 'repair-paired-current';
    if (
      (paired ? rest.length !== 0 : rest.length !== 1 || !path.isAbsolute(rest[0])) ||
      !/^[a-z][a-z0-9.-]{2,99}$/.test(first) ||
      !/^[a-f0-9]{64}$/.test(second)
    )
      throw Error(
        paired ? 'Usage: extensions.cjs repair-paired-current <id> <manifest-sha256>' : 'Usage: extensions.cjs repair-current <id> <manifest-sha256> <absolute-zip-path>'
      );
    if (!process.env.MONGODB_URI) throw Error('Configure the installation database before repair.');
    const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    try {
      const bytes = paired ? undefined : readExtensionFile(rest[0], MAX_ARCHIVE_BYTES);
      await client.connect();
      const result = await require('../src/services/extension-package-repair').repairCurrent({
        root,
        publicKey,
        db: client.db(),
        id: first,
        packageDigest: second,
        bytes,
        paired,
      });
      console.log(JSON.stringify(result));
    } catch (error) {
      if (/^extension_[a-z_]+$/.test(error.code)) throw error;
      throw Error(
        'Repair stopped. Check the package, signed approval, installation database and storage. Keep the host stopped.'
      );
    } finally {
      await client.close();
    }
    return;
  }
  if (command === 'stage') {
    if (!first || second || rest.length)
      throw Error('Usage: extensions.cjs stage <signed-package.zip>');
    const staged = await stageExtensionArchive(readExtensionFile(first, MAX_ARCHIVE_BYTES), {
      root,
      publicKey,
    });
    console.log(
      JSON.stringify({
        id: staged.id,
        version: staged.version,
        packageDigest: staged.packageDigest,
        staged: true,
      })
    );
    return;
  }
  if (!['activate', 'rollback'].includes(command) || !/^[a-z][a-z0-9.-]{2,99}$/.test(first || ''))
    throw Error(
      'Usage: extensions.cjs activate <id> <version> [--license <id> --branch <id>] | rollback <id>'
    );
  const enableScopes = [];
  if (command === 'activate' && rest.length) {
    if (rest.length !== 4 || rest[0] !== '--license' || rest[2] !== '--branch')
      throw Error('Supply both --license and --branch.');
    enableScopes.push({ license: rest[1], branchId: rest[3] });
  }
  if (command === 'rollback' && (second || rest.length))
    throw Error('Usage: extensions.cjs rollback <id>');
  if (!process.env.MONGODB_URI)
    throw Error('The installation MONGODB_URI must be configured; no default database is assumed.');
  const version = command === 'rollback' ? pointer(path.join(root, first), 'previous') : second;
  if (!version) throw Error('No version selected or no previous version is available.');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const result = await activateStagedVersion({
      root,
      publicKey,
      db: client.db(),
      id: first,
      version,
      enableScopes,
    });
    console.log(JSON.stringify(result));
  } finally {
    await client.close();
  }
}
module.exports = { main };
if (require.main === module) main().catch((error) => {
  // Database URLs or provider secrets must never be included in CLI diagnostics.
  console.error(
    error.name?.startsWith('Mongo') ? 'Database operation failed.' : error.code || error.message
  );
  process.exitCode = 1;
});
