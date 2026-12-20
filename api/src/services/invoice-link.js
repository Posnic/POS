'use strict';

// Both layouts publish the exact PDF reviewed at the till. A hosted copy is
// a snapshot. A new link must never delete an earlier customer copy.
const storage = require('../utils/s3');

function configured() {
  const { bucket, publicUrl } = storage.s3Config();
  if (!bucket) return false;
  if (!publicUrl) return true;
  try {
    return new URL(publicUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

async function publish(repository, ctx, doc, b64, res) {
  const fail = (code, message) => res.status(code).json({ type: 'error', message });
  if (!configured()) {
    return res.status(503).json({
      type: 'error', code: 'links_unconfigured',
      message: 'Invoice links are not configured on this server - PDF, Email and WhatsApp text still work',
    });
  }
  if (doc.pending_receipt || doc.issue_pending) return fail(409, 'Invoice changed. Reopen it before sharing.');
  if (typeof b64 !== 'string' || !b64.startsWith('JVBERi0')) return fail(400, 'A rendered PDF is required');
  if (b64.length > 14 * 1024 * 1024) return fail(400, 'PDF too large');
  try {
    const crypto = require('crypto');
    /* b/<code>: bills, beside the sales' i/<code> and the quotes' q/<code>.
       12 url-safe chars = 72 random bits; the key is the secret. */
    const key = `${process.env.SHARE_LINK_PREFIX || ''}b/${crypto.randomBytes(9).toString('base64url')}`;
    const up = await storage.uploadObject({
      key,
      body: Buffer.from(b64, 'base64'),
      contentType: 'application/pdf',
      contentDisposition: `inline; filename="invoice-${String(doc.invoice_id || 'invoice').replace(/[^\w.-]/g, '_')}.pdf"`,
    });
    const recorded = await repository.recordShare(doc._id, { key, url: up.Location }, ctx, doc);
    if (recorded.conflict) {
      // A definite non-match means this new object never became current.
      // An ambiguous write must keep its object for reconciliation.
      await storage.deleteObject(key);
      return fail(409, 'Invoice changed. Reopen it before sharing.');
    }
    if (!recorded.status) return fail(503, 'Could not confirm the invoice link');
    return res.json({ type: 'success', data: { url: up.Location, ...recorded.data }, message: 'Invoice link ready' });
  } catch {
    return fail(503, 'Could not confirm the invoice link');
  }
}

module.exports = { configured, publish };
