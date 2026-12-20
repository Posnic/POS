'use strict';

const storage = require('../utils/s3');
const { configured } = require('./invoice-link');
const revision = require('../utils/quote-revision');

// Publish one reviewed snapshot. A definitive conflict may discard only
// the new, unreferenced object. Keep an uncertain write for reconciliation.
async function publish(repository, ctx, doc, b64, res, paperRevision) {
  const fail = (code, message) => res.status(code).json({ type: 'error', message });
  if (!configured())
    return fail(503, 'Quote links are not configured on this server - PDF, Email and WhatsApp text still work');
  if (doc.sale_pending) return fail(409, 'Review the updated quotation.');
  if (typeof b64 !== 'string' || !b64.startsWith('JVBERi0')) return fail(400, 'A rendered PDF is required');
  if (b64.length > 14 * 1024 * 1024) return fail(400, 'PDF too large');
  try {
    const rev = ((doc.share && doc.share.rev) || 0) + 1;
    const crypto = require('crypto');
    /*
     * q/<code>, matching the invoices' i/<code> (owner: short links,
     * nothing brandable in them). 12 url-safe chars = 72 random bits;
     * the rev still rides the recorded share, not the path. Old
     * quotes/... keys stay served.
     */
    const key = `${process.env.SHARE_LINK_PREFIX || ''}q/${crypto.randomBytes(9).toString('base64url')}`;
    const up = await storage.uploadObject({
      key,
      body: Buffer.from(b64, 'base64'),
      contentType: 'application/pdf',
      contentDisposition: `inline; filename="quote-${String(doc.quote_id || 'quote').replace(/[^\w.-]/g, '_')}.pdf"`,
    });
    const rec = await repository.recordShare(doc._id, { key, url: up.Location, rev }, ctx, doc);
    if (rec.conflict) {
      await storage.deleteObject(key);
      return fail(409, 'Review the updated quotation.');
    }
    if (!rec.status) return fail(503, 'Review the updated quotation.');
    const saved = { ...doc, ...rec.data };
    return res.json({
      type: 'success', message: 'Share recorded',
      data: { url: up.Location, rev, status: saved.status, updated_date: saved.updated_date,
        ...(paperRevision ? { paperRevision: paperRevision(saved) } : { shareRevision: revision(saved) }) },
    });
  } catch {
    return fail(503, 'Review the updated quotation.');
  }
}

module.exports = { configured, publish };
