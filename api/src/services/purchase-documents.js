'use strict';
const { execFile } = require('node:child_process');
const { ObjectId } = require('mongodb');
const { requestScope } = require('../utils/record-scope');
const { raster } = require('../middleware/media');
const limit = 10 * 1024 * 1024;
const files = 'purchase_documents';

function pdf(buffer) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'TMP', 'TEMP', 'TMPDIR', 'PATH'])
    if (process.env[key]) env[key] = process.env[key];
  if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1')
    env.ELECTRON_RUN_AS_NODE = '1';
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--max-old-space-size=192', require.resolve('./purchase-pdf-worker')],
      { env, windowsHide: true, encoding: 'buffer', timeout: 30000, maxBuffer: limit },
      (err, output) => (err ? reject(err) : resolve(output))
    );
    child.stdin.on('error', reject);
    child.stdin.end(buffer);
  });
}

async function prepare(file) {
  const isPdf = file.mimetype === 'application/pdf';
  if (
    isPdf &&
    (!/\.pdf$/i.test(file.originalname) || !file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')))
  )
    throw new Error('Invalid PDF');
  const bytes = isPdf ? await pdf(file.buffer) : await raster(file);
  if (!bytes.length || bytes.length > limit) throw new Error('Document size');
  const type = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  return { bytes, type };
}

async function parent(req, attId) {
  const scope = requestScope(req);
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) return null;
  const filter = { ...scope, _id: new ObjectId(req.params.id) };
  if (attId) filter['attachments.id'] = attId;
  for (const name of ['receivings', 'purchase_orders']) {
    const collection = req.db.collection(name);
    if (await collection.findOne(filter, { projection: { _id: 1 } }))
      return { collection, filter, owner: { ...scope, purchase: filter._id, source: name } };
  }
  return null;
}

async function save(req, target) {
  let document;
  try {
    document = await prepare(req.file);
  } catch {
    return null;
  }
  const id = new ObjectId();
  const meta = {
    id: String(id),
    privateDocument: true,
    name: req.file.originalname.replace(/[\p{Cc}\p{Cf}\\/"<>]/gu, '_').slice(0, 120),
    type: document.type,
    size: document.bytes.length,
    date: new Date(),
    uploaded_by: req.user.username || '',
  };
  const storage = req.db.collection(files);
  await storage.insertOne({ _id: id, ...target.owner, ...document });
  const result = await target.collection.updateOne(target.filter, {
    $push: { attachments: meta },
    $set: { updated_date: meta.date },
  });
  if (!result.matchedCount) {
    await storage.deleteOne({ _id: id, ...target.owner });
    return null;
  }
  return meta;
}

async function download(req, res, next) {
  res.set({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  try {
    const id = req.params.attId;
    const target = /^[a-f\d]{24}$/.test(id) && (await parent(req, id));
    const doc =
      target &&
      (await req.db
        .collection(files)
        .findOne({ _id: new ObjectId(id), ...target.owner }, { promoteBuffers: true }));
    const ext = {
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    }[doc?.type];
    if (!ext || !Buffer.isBuffer(doc.bytes)) return res.sendStatus(404);
    return res
      .attachment('purchase-' + id + '.' + ext)
      .type(doc.type)
      .send(doc.bytes);
  } catch (err) {
    return next(err);
  }
}
module.exports = { parent, save, download, limit };
