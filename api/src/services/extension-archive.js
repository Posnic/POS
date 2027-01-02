'use strict';
const crypto = require('node:crypto');
const yauzl = require('yauzl');
const {
  safePath,
  verifyExtensionPackage,
  MAX_FILES,
  MAX_BYTES,
} = require('../../../src/extension-package');
const MAX_ARCHIVE_BYTES = 24 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 128 * 1024;
const failure = (code) => Object.assign(new Error(code), { code, status: 422 });

/** Read a bounded upload completely in memory. Nothing is extracted or
 * executed until every entry and the signed package have been verified.
 * The caller must also bound its HTTP/file input before allocating the buffer.
 */
async function readMembers(input, { connector = false, budget = MAX_BYTES } = {}) {
  if (!Buffer.isBuffer(input)) throw failure('extension_archive_size_invalid');
  const size = Buffer.byteLength(input);
  if (size === 0 || size > (connector ? 2 * 1024 * 1024 : MAX_ARCHIVE_BYTES))
    throw failure('extension_archive_size_invalid');
  const archive = Buffer.from(input);
  const zip = await new Promise((resolve, reject) =>
    yauzl.fromBuffer(
      archive,
      {
        lazyEntries: true,
        autoClose: true,
        decodeStrings: true,
        validateEntrySizes: true,
        strictFileNames: true,
      },
      (error, result) => (error ? reject(failure('extension_archive_invalid')) : resolve(result))
    )
  );
  if (zip.entryCount < (connector ? 1 : 3) || zip.entryCount > MAX_FILES * 4) {
    zip.close();
    throw failure('extension_archive_entry_limit');
  }
  return new Promise((resolve, reject) => {
    const spellings = new Map(),
      names = new Map(),
      files = new Map();
    let expanded = 0,
      readBytes = 0,
      count = 0,
      finished = false,
      active;
    const stop = (error) => {
      if (finished) return;
      finished = true;
      active?.destroy();
      zip.close();
      reject(error.code?.startsWith('extension_') ? error : failure('extension_archive_invalid'));
    };
    zip.on('error', stop);
    zip.on('entry', async (entry) => {
      try {
        if (++count > MAX_FILES * 4) throw failure('extension_archive_entry_limit');
        const directory = entry.fileName.endsWith('/');
        const name = directory ? entry.fileName.slice(0, -1) : entry.fileName;
        const key = name.toLowerCase();
        const type = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (!safePath(name) || names.has(key)) throw failure('extension_archive_path_invalid');
        // Implicit parent directories must have one spelling on every host.
        const components = name.split('/');
        let prefix = '';
        for (const part of components) {
          prefix = prefix ? prefix + '/' + part : part;
          const folded = prefix.toLowerCase();
          if (spellings.has(folded) && spellings.get(folded) !== prefix)
            throw failure('extension_archive_path_invalid');
          spellings.set(folded, prefix);
        }
        if (type && type !== (directory ? 0o040000 : 0o100000))
          throw failure('extension_archive_special_file');
        if (
          entry.externalFileAttributes & 0x400 ||
          (!directory && entry.externalFileAttributes & 0x10)
        )
          throw failure('extension_archive_special_file');
        if (entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod))
          throw failure('extension_archive_encoding_invalid');
        // A regular file cannot also be another entry's parent, including
        // case-folded Windows paths. Explicit directory entries are optional.
        for (const [existing, isDirectory] of names) {
          if (
            (!isDirectory && key.startsWith(`${existing}/`)) ||
            (!directory && existing.startsWith(`${key}/`))
          )
            throw failure('extension_archive_path_invalid');
        }
        names.set(key, directory);
        if (
          !Number.isSafeInteger(entry.uncompressedSize) ||
          entry.uncompressedSize < 0 ||
          !Number.isSafeInteger(entry.compressedSize) ||
          entry.compressedSize < 0
        )
          throw failure('extension_archive_size_invalid');
        if (directory) {
          if (entry.uncompressedSize || entry.compressedSize)
            throw failure('extension_archive_directory_payload');
          zip.readEntry();
          return;
        }
        if (connector && key === 'manifest.json') throw failure('extension_archive_path_invalid');
        if (files.size >= MAX_FILES + (connector ? 0 : 1))
          throw failure('extension_archive_entry_limit');
        const limit =
          name === 'manifest.json'
            ? MAX_MANIFEST_BYTES
            : name === 'desktop/connector.zip'
              ? 2 * 1024 * 1024
              : name === 'desktop/connector.json'
                ? MAX_MANIFEST_BYTES
                : budget;
        const totalLimit = budget + (connector ? 0 : MAX_MANIFEST_BYTES);
        expanded += entry.uncompressedSize;
        if (entry.uncompressedSize > limit || expanded > totalLimit)
          throw failure('extension_archive_expansion_limit');
        const stream = await new Promise((resolveStream, rejectStream) =>
          zip.openReadStream(entry, (error, value) =>
            error ? rejectStream(error) : resolveStream(value)
          )
        );
        active = stream;
        const chunks = [];
        let length = 0;
        for await (const chunk of stream) {
          length += chunk.length;
          readBytes += chunk.length;
          if (length > entry.uncompressedSize || length > limit || readBytes > totalLimit)
            throw failure('extension_archive_expansion_limit');
          chunks.push(chunk);
        }
        active = null;
        if (length !== entry.uncompressedSize) throw failure('extension_archive_size_invalid');
        files.set(name, Buffer.concat(chunks, length));
        if (!finished) zip.readEntry();
      } catch (error) {
        stop(error);
      }
    });
    zip.on('end', () => {
      if (finished) return;
      finished = true;
      resolve(files);
    });
    zip.readEntry();
  });
}

function nested(name, bytes) {
  return (
    /\.(zip|7z|rar|tar|gz|tgz|bz2|xz|jar|war|asar)$/i.test(name) ||
    /^(504b0304|504b0506|504b0708|377abcaf271c|526172211a07|1f8b08|425a68|fd377a585a00)/.test(
      bytes.subarray(0, 6).toString('hex')
    ) ||
    bytes.subarray(257, 262).toString('ascii') === 'ustar'
  );
}

// The host verifies the connector signer independently before granting native
// access. Inventory and hash checks apply even when only inspecting an upload.
async function readConnectorArchive(input, manifest, budget = MAX_BYTES) {
  if (
    !Array.isArray(manifest?.files) ||
    !manifest.files.length ||
    manifest.files.length > MAX_FILES ||
    typeof manifest.signature !== 'string' ||
    !manifest.signature
  )
    throw failure('extension_desktop_bundle_invalid');
  const files = await readMembers(input, { connector: true, budget });
  if (files.size !== manifest.files.length) throw failure('extension_desktop_bundle_invalid');
  const seen = new Set();
  for (const item of manifest.files) {
    const bytes = files.get(item?.path);
    if (
      !bytes ||
      seen.has(item.path) ||
      crypto.createHash('sha256').update(bytes).digest('hex') !== item.sha256
    )
      throw failure('extension_desktop_bundle_invalid');
    if (nested(item.path, bytes)) throw failure('extension_archive_nested');
    seen.add(item.path);
  }
  return files;
}

// Package verification errors have no HTTP status. Only expose known, actionable
// failures here. Never send signing details or raw verifier exceptions to a shop.
const verificationMessages = new Map([
  ['extension_unsigned', 'This package is unsigned. Choose a signed release approved by Posnic.'],
  [
    'extension_bad-signature',
    'This signature is not trusted. Download an approved ZIP from Posnic.',
  ],
  [
    'extension_signature-error',
    'The signature could not be verified. Check the signing key with your administrator.',
  ],
  [
    'extension_hash_invalid',
    'Package files have changed. Download a fresh copy of the approved ZIP.',
  ],
  [
    'extension_manifest_missing',
    'The ZIP has no package manifest. Choose a complete extension ZIP.',
  ],
  [
    'extension_manifest_invalid',
    'The package manifest is invalid. Choose a complete extension ZIP.',
  ],
]);

async function readArchive(input, options, verifyPackage) {
  const files = await readMembers(input);
  try {
    const bytes = files.get('manifest.json');
    if (!bytes) throw failure('extension_manifest_missing');
    const manifest = JSON.parse(bytes.toString('utf8'));
    files.delete('manifest.json');
    const metadata = verifyPackage(manifest, files, options);
    const dep = verifyPackage === verifyExtensionPackage && metadata.desktopConnector;
    let budget = MAX_BYTES;
    for (const [name, content] of files) {
      if (name === dep?.archive) continue;
      if (nested(name, content)) throw failure('extension_archive_nested');
      budget -= content.length;
    }
    if (dep) {
      const inner = JSON.parse(files.get(dep.manifest).toString('utf8'));
      if (inner?.kind !== 'connector:' + dep.name || inner.version !== dep.version)
        throw failure('extension_desktop_bundle_invalid');
      await readConnectorArchive(files.get(dep.archive), inner, budget);
    }
    return {
      manifest,
      manifestBytes: bytes,
      contents: files,
      metadata,
      packageDigest: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (error) {
    const message = verificationMessages.get(error.code);
    if (message) throw Object.assign(failure(error.code), { message });
    throw error.code?.startsWith('extension_') ? error : failure('extension_archive_invalid');
  }
}
const readExtensionArchive = (input, options) =>
  readArchive(input, options, verifyExtensionPackage);
const readSourceArchive = (input, options) =>
  readArchive(input, options, require('./extension-source-package').verifySourcePackage);
module.exports = {
  readExtensionArchive,
  readSourceArchive,
  readConnectorArchive,
  MAX_ARCHIVE_BYTES,
  MAX_MANIFEST_BYTES,
};
