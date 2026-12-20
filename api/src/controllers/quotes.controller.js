'use strict';

/*
 * Quotes (LS2). ACL: the sale permission - a quote is a sales document.
 * Reads need sale.read, anything that changes a quote needs sale.write.
 * Stock and payments are never touched here - see the repository header.
 */

const QuoteRepository = require('../repositories/quote.repository');

const repository = new QuoteRepository();
const canDeleteSalesDocument = require('./can-delete-sales-document');
const quoteRevision = require('../utils/quote-revision');

function contextOf(req) {
  const user = req.user || {};
  return {
    branchId:
      req.tenantContext?.branchId ||
      user.branch_id ||
      (Array.isArray(user.branch_access) && user.branch_access[0]?.branch_id) ||
      null,
    branchName: req.tenantContext?.branchName || user.branch_name || '',
    licenseId: req.tenantContext?.licenseId || user.license || user.license_id || null,
    userId: user._id || null,
    userName: user.username || user.email || '',
  };
}

function can(req, perm) {
  return req.user?.access?.sale?.[perm] !== false;
}

const fail = (res, message, code = 400) =>
  res.status(code).json({ type: 'error', message, data: null });
// `meta` rides alongside data (paging totals); omitted when there is none,
// so every existing caller sees exactly the payload it saw before.
const ok = (res, data, message, meta) =>
  res.json({ type: 'success', message, data, ...(meta ? { meta } : {}) });

module.exports = {
  async defaults(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const SettingsRepository = require('../repositories/settings.repository');
      const result = await new SettingsRepository().resolveGroup('documents', contextOf(req));
      if (!result.status) return fail(res, 'Could not load quotation pricing settings', 503);
      const values = result.data.values;
      return ok(
        res,
        {
          pricing_mode: values.quote_pricing_mode === 'markup' ? 'markup' : 'discount',
          show_markup: values.quote_show_markup === true,
        },
        'Quotation pricing defaults'
      );
    } catch (error) {
      return fail(res, 'Could not load quotation pricing settings', 503);
    }
  },

  async create(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.upsertQuote(req.body || {}, '', contextOf(req));
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in quotes create:', error);
      return fail(res, error.message, 500);
    }
  },

  async update(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      if (req.user?.access?.sales?.write === false) return fail(res, 'Unauthorized access', 403);
      const data = req.body || {};
      const ctx = contextOf(req);
      const r = data.inlineDetails
        ? await repository.editDetails(req.params.id, data.reviewedAt, data.inlineDetails, ctx, true)
        : await repository.upsertQuote(data, req.params.id, ctx);
      if (r.conflict) return fail(res, r.message, 409);
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in quotes update:', error);
      return fail(res, error.message, 500);
    }
  },

  /*
   * Share: the till renders the professional PDF (the same document the
   * user saw) and posts it here; it lands in S3 under an unguessable
   * random key (same convention as invoice links) and the quote records
   * the newest revision - an edited quote re-shares as a new file, so an
   * old link never silently shows different numbers.
   */
  async share(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const { s3Config, uploadObject } = require('../utils/s3');
      if (!s3Config().bucket) {
        return fail(
          res,
          'Quote links are not configured on this server - PDF, Email and WhatsApp text still work',
          503
        );
      }
      const b64 = String((req.body && req.body.pdf_base64) || '');
      if (!b64) return fail(res, 'A rendered PDF is required', 400);
      if (b64.length > 14 * 1024 * 1024) return fail(res, 'PDF too large', 400);
      const ctx = contextOf(req);
      const found = await repository.getQuote(req.params.id, ctx);
      if (!found.status) return fail(res, found.message, 404);
      const doc = found.data;
      if (doc.sale_pending) return fail(res, 'Review the updated quotation.', 409);
      const rev = ((doc.share && doc.share.rev) || 0) + 1;
      const crypto = require('crypto');
      /*
       * q/<code>, matching the invoices' i/<code> (owner: short links,
       * nothing brandable in them). 12 url-safe chars = 72 random bits;
       * the rev still rides the recorded share, not the path. Old
       * quotes/... keys stay served.
       */
      const key = `${process.env.SHARE_LINK_PREFIX || ''}q/${crypto.randomBytes(9).toString('base64url')}`;
      const up = await uploadObject({
        key,
        body: Buffer.from(b64, 'base64'),
        contentType: 'application/pdf',
        contentDisposition: `inline; filename="quote-${String(doc.quote_id || 'quote').replace(/[^\w.-]/g, '_')}.pdf"`,
      });
      const rec = await repository.recordShare(req.params.id, { key, url: up.Location, rev }, ctx);
      if (!rec.status) return fail(res, rec.message);
      return ok(res, { url: up.Location, rev }, 'Quote link ready');
    } catch (error) {
      console.error('Error in quotes share:', error);
      return fail(res, error.message, 500);
    }
  },

  async list(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.listQuotes(
        {
          customerId: req.query.customer_id,
          status: req.query.status,
          limit: req.query.limit,
          page: req.query.page,
          search: req.query.search,
          // which column to search, whether to anchor it, and the date window
          field: req.query.field,
          exact: req.query.exact,
          from: req.query.from,
          to: req.query.to,
          sort: req.query.sort,
        },
        contextOf(req)
      );
      return r.status ? ok(res, r.data, r.message, r.meta) : fail(res, r.message);
    } catch (error) {
      console.error('Error in quotes list:', error);
      return fail(res, error.message, 500);
    }
  },

  async getById(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      const r = await repository.getQuote(req.params.id, ctx);
      if (!r.status) return fail(res, r.message, 404);
      const mayDelete = canDeleteSalesDocument(req.user) && await repository.removable(r.data, ctx);
      const saleRevision = !r.data.sale_pending && !r.data.invoice_id && !r.data.converted_sale_id &&
        ['open', 'draft', 'sent', 'accepted'].includes(r.data.status) && can(req, 'write') ? quoteRevision(r.data) : null;
      return ok(res, { ...r.data, saleRevision, deleteRevision: mayDelete ? saleRevision : null }, r.message);
    } catch (error) {
      console.error('Error in quotes getById:', error);
      return fail(res, error.message, 500);
    }
  },

  async transition(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.transition(
        req.params.id,
        req.body?.action,
        req.body || {},
        contextOf(req)
      );
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in quotes transition:', error);
      return fail(res, error.message, 500);
    }
  },

  async remove(req, res) {
    try {
      if (!canDeleteSalesDocument(req.user)) return fail(res, 'Unauthorized access', 403);
      const r = await repository.deleteQuote(req.params.id, contextOf(req), req.query?.revision);
      return r.status ? ok(res, r.data, r.message) : fail(res, 'Quote changed. Reload it before trying again.', r.uncertain ? 503 : 409);
    } catch (error) {
      console.error('Error in quotes remove:', error);
      return fail(res, error.message, 500);
    }
  },
};
