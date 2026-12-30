'use strict';

// Only used by the main process for an explicitly authorised, freshly checked
// copy. Never accept filenames, file paths or archive passwords from a caller.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const maxArchive = 64 * 1024 * 1024;
const maxExpanded = 256 * 1024 * 1024;
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function refuse() { throw Error('Portable backup unavailable'); }

// A transfer, access list or queued record can reference another outlet
// even when the record's own branch_id belongs to the device.
function checkBranches(value, allowed) {
  function checkId(id) {
    if (typeof id === 'string' && allowed.has(id)) return;
    if (id instanceof require('bson').ObjectId && allowed.has(id.toHexString())) return;
    refuse();
  }
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (Object.getPrototypeOf(node) !== Object.prototype && Object.getPrototypeOf(node) !== null) return;
    for (const [field, item] of Object.entries(node)) {
      if (/branch_?ids?$/i.test(field)) {
        if (item == null || item === '') continue;
        if (/ids$/i.test(field)) {
          if (!Array.isArray(item)) refuse();
          item.forEach(checkId);
        } else checkId(item);
      } else visit(item);
    }
  }
  visit(value);
}

function recipient(spki) {
  if (typeof spki !== 'string' || spki.length > 800 || !/^[A-Za-z0-9_-]+$/.test(spki)) refuse();
  const key = crypto.createPublicKey({key:Buffer.from(spki,'base64url'),format:'der',type:'spki'});
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 3072 ||
      key.asymmetricKeyDetails.publicExponent !== 65537n ||
      key.export({format:'der',type:'spki'}).toString('base64url') !== spki) refuse();
  return key;
}

async function seal(manifestText, read, { publicKey, branches }) {
  const key = recipient(publicKey);
  if (!Array.isArray(branches) || !branches.length || branches.length > 500 ||
      branches.some(id => typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) ||
      new Set(branches).size !== branches.length) refuse();
  const manifest = JSON.parse(manifestText);
  if (manifest.format !== 'ejson' || manifest.version !== '2.0' ||
      !Array.isArray(manifest.collections) || manifest.collections.length > 512 ||
      !manifest.collections.some(c => c.name === 'branches')) refuse();
  const allowed = new Set(branches);
  const {ZipWriter,Uint8ArrayReader,Uint8ArrayWriter} = require('@zip.js/zip.js');
  const password = crypto.randomBytes(32).toString('base64url');
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    password, encryptionStrength:3, zipCrypto:false, level:0, useWebWorkers:false
  });
  const names = new Set();
  const hashes = [];
  let bytes = 0, count = 0;
  for (const row of manifest.collections) {
    const name = row.name;
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,95}$/.test(name) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name) ||
        names.has(name.toLowerCase()) || row.error || !Number.isSafeInteger(row.size) ||
        row.size < 1 || (bytes += row.size) > maxArchive) refuse();
    names.add(name.toLowerCase());
    const filename = name + '.json.gz';
    const file = read(filename);
    if (file.length !== row.size) refuse();
    const json = zlib.gunzipSync(file,{maxOutputLength:maxExpanded});
    if (digest(json) !== row.hash) refuse();
    const docs = require('bson').EJSON.parse(json.toString('utf8'),{relaxed:false});
    if (!Array.isArray(docs) || docs.length !== row.documents) refuse();
    if (name === 'branches' && (docs.length !== allowed.size ||
        new Set(docs.map(d => String(d._id))).size !== allowed.size)) refuse();
    for (const doc of docs) {
      if (name === 'branches' && !allowed.has(String(doc._id))) refuse();
      checkBranches(doc, allowed);
    }
    count += docs.length;
    hashes.push(name + ':' + row.hash);
    await writer.add(filename,new Uint8ArrayReader(file));
  }
  if (digest(hashes.sort().join('|')) !== manifest.dataHash ||
      count !== manifest.totalDocuments || bytes !== manifest.totalSize) refuse();
  await writer.add('manifest.json',new Uint8ArrayReader(Buffer.from(manifestText)));
  const archive = Buffer.from(await writer.close());
  if (!archive.length || archive.length > maxArchive) refuse();
  const envelope = crypto.publicEncrypt({
    key, padding:crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash:'sha256'
  }, Buffer.from(JSON.stringify({password,sha256:digest(archive)})));
  return {archive, envelope:envelope.toString('base64url')};
}

module.exports = {seal};
