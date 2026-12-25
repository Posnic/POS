'use strict';
const multer = require('multer');
const { moduleAdministrator, installationOwner } = require('../utils/account-authority');
const { resolveAccess } = require('../utils/access-resolver');
const { requestScope } = require('../utils/record-scope');
const { toObjectId } = require('../utils/tenant-context');

function permission(resource, action) {
  return (req, res, next) => {
    if (moduleAdministrator(req.user) || resolveAccess(req.user)[resource]?.[action] === true)
      return next();
    return res.status(403).json({ type: 'error', message: 'Permission required.' });
  };
}

// Bound in-flight multipart buffers and conversion work per API process.
const active = new Map();
let running = 0;
function singleFile(limit) {
  const parse = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limit, files: 1, fields: 8, fieldSize: 16384, parts: 10 },
  }).single('file');
  return (req, res, next) => {
    const tenant = String(requestScope(req).license);
    if (running >= 4 || (active.get(tenant) || 0) >= 2)
      return res
        .status(429)
        .json({ type: 'error', message: 'Uploads busy. Please retry shortly.' });
    running++;
    active.set(tenant, (active.get(tenant) || 0) + 1);
    const release = () => {
      res.off('close', release);
      res.off('finish', release);
      running--;
      const count = active.get(tenant) - 1;
      if (count) active.set(tenant, count);
      else active.delete(tenant);
    };
    res.once('close', release);
    res.once('finish', release);
    parse(req, res, (err) => {
      if (err || !req.file?.buffer?.length)
        return res
          .status(400)
          .json({ type: 'error', message: 'Choose a supported file within the size limit.' });
      return next();
    });
  };
}

async function raster(file, logo = false) {
  const types = {
    png: ['png', 'image/png'],
    jpg: ['jpeg', 'image/jpeg'],
    jpeg: ['jpeg', 'image/jpeg'],
    webp: ['webp', 'image/webp'],
  };
  const ext = require('node:path').extname(file.originalname).slice(1).toLowerCase();
  const expected = Object.hasOwn(types, ext) && types[ext];
  if (
    !expected ||
    (logo && ext === 'webp') ||
    expected[1] !== file.mimetype.replace(/^image\/jpg$/, 'image/jpeg')
  )
    throw new Error('Invalid image format');
  const image = require('sharp')(file.buffer, {
    limitInputPixels: logo ? 16000000 : 24000000,
    failOn: 'warning',
  });
  const meta = await image.metadata();
  if (meta.format !== expected[0] || (meta.pages || 1) !== 1) throw new Error('Invalid image');
  image.rotate();
  if (logo) image.resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).png();
  return image.toBuffer();
}

async function logoScope(req) {
  const { license, branch_id } = requestScope(req);
  const target = req.body?.target_branch_id;
  const id =
    target == null || target === '' ? branch_id : typeof target === 'string' && toObjectId(target);
  if (!id) return null;
  const projection = { _id: 1 };
  if (!id.equals(branch_id) && !installationOwner(req.user)) {
    const actor = toObjectId(req.user._id);
    if (
      !actor ||
      !(await req.db
        .collection('users')
        .findOne({ _id: actor, license, 'branch_access.branch_id': id }, { projection }))
    )
      return null;
  }
  const branch = await req.db.collection('branches').findOne({ _id: id, license }, { projection });
  return branch && { license, branch_id: id };
}

const denied = (res) => res.status(403).json({ type: 'error', message: 'Logo unavailable.' });
async function prepareLogo(req, res, next) {
  try {
    const scope = await logoScope(req);
    if (!scope) return denied(res);
    let buffer;
    try {
      buffer = await raster(req.file, true);
    } catch {
      return res.status(400).json({ type: 'error', message: 'Choose a valid PNG or JPEG logo.' });
    }
    const store = require('../utils/image-store');
    const key = store.keyFor({
      tenantId: scope.license,
      kind: 'logos',
      buffer,
      mimeType: 'image/png',
    });
    const url = store.urlFor(key);
    await store.saveLocal(key, buffer);
    await req.db
      .collection('branch_logo_assets')
      .updateOne({ ...scope, url }, { $setOnInsert: { createdAt: new Date() } }, { upsert: true });
    req.file = { filename: key };
    return next();
  } catch (err) {
    return next(err);
  }
}

async function confirmLogo(req, res, next) {
  try {
    const scope = await logoScope(req);
    const url = req.body?.setting_logo_value;
    if (!scope || typeof url !== 'string') return denied(res);
    if (
      url !== 'store.png' &&
      !(await req.db
        .collection('branch_logo_assets')
        .findOne({ ...scope, url }, { projection: { _id: 1 } }))
    )
      return denied(res);
    req.body.target_branch_id = String(scope.branch_id);
    return next();
  } catch (err) {
    return next(err);
  }
}
module.exports = { permission, singleFile, raster, prepareLogo, confirmLogo };
