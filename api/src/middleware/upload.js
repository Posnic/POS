const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Ensure upload directory exists
const uploadDir = require('../utils/uploads-path');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Configure multer storage
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  },
});

// File filter to allow only certain file types
const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/png', 'image/jpg'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only JPEG, JPG, and PNG files are allowed.'), false);
  }
};

// Initialize multer with configuration
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  },
  fileFilter: fileFilter,
});

/*
 * Turn what multer just wrote into a content-addressed key.
 *
 * Runs AFTER multer, and deliberately leaves req.file.path and .filename alone
 * so every controller that reads them today keeps working untouched. The only
 * addition is req.file.imageKey, which new code stores on the document instead
 * of a URL.
 *
 * The file moves from its random temporary name to uploads/<key>. Local first,
 * always: the person who just took the photo sees it on the item immediately,
 * with or without a working line. S3 comes later, on the background lane,
 * because an image is never worth delaying a sale for.
 *
 * A failure here does not fail the request. The upload already succeeded and
 * the old flat filename still resolves - so the worst case is an image that
 * did not get re-keyed, not a shop that cannot add a product.
 */
async function attachImageKey(req, res, next) {
  const files = req.file ? [req.file] : Array.isArray(req.files) ? req.files : [];
  if (!files.length) return next();

  const store = require('../utils/image-store');
  const fsp = require('fs/promises');

  for (const file of files) {
    try {
      if (!file || !file.path) continue;
      const buffer = await fsp.readFile(file.path);

      /* Cloud requests carry a tenant; a till does not, and keys under
         "local". Never taken from the request body - see keyFor(). */
      const tenantId = (req.tenant && (req.tenant._id || req.tenant.id)) || req.tenantId || null;

      const key = store.keyFor({
        tenantId,
        kind: req.imageKind || 'items',
        buffer,
        mimeType: file.mimetype,
      });

      await store.saveLocal(key, buffer);
      file.imageKey = key;
      file.imageUrl = store.urlFor(key);

      /* The temporary copy is now redundant - the same bytes live under the
         key. Left in place if it cannot be removed; a stray file is harmless
         next to a request that otherwise worked. */
      try {
        await fsp.unlink(file.path);
      } catch (e) {
        /* nothing */
      }
    } catch (e) {
      /* Keyed storage is an improvement on the flat filename, not a
         precondition for it. The upload stands either way. */
    }
  }

  return next();
}

const knowledgeUpload = multer({
  storage: typeof multer.memoryStorage === 'function' ? multer.memoryStorage() : undefined,
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10 },
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'text/plain',
      'text/markdown',
      'text/x-markdown',
      'application/octet-stream',
    ];
    if (allowed.includes(String(file.mimetype || '').toLowerCase())) cb(null, true);
    else cb(new Error('Only PDF, Markdown, and text files are supported.'), false);
  },
});

module.exports = upload;
module.exports.attachImageKey = attachImageKey;
module.exports.knowledgeUpload = knowledgeUpload;
