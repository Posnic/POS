'use strict';

/*
 * Invoices (INVOICING_MODULE_DESIGN). ACL: the sale permission, like quotes -
 * an invoice is a sales document. Reads need sale.read, anything that changes
 * an invoice needs sale.write.
 *
 * Money is never touched here. Issuing books the SALE (services/invoice-
 * booking); recording a payment pays that sale down (services/invoice-sync);
 * the invoice repeats what the sale then says.
 */

const InvoiceRepository = require('../repositories/invoice.repository');
const QuoteRepository = require('../repositories/quote.repository');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const invoiceSync = require('../services/invoice-sync');
const invoiceBooking = require('../services/invoice-booking');

const { pendingIds } = require('../helpers/counter-invoice-payments');
const repository = new InvoiceRepository();
const quotes = new QuoteRepository();

function contextOf(req) {
  const user = req.user || {};
  return {
    branchId:
      req.tenantContext?.branchId ||
      user.branch_id ||
      (Array.isArray(user.branch_access) && user.branch_access[0]?.branch_id) ||
      null,
    branchName: req.tenantContext?.branchName || user.branch_name || '',
    licenseId: req.tenantContext?.licenseId || user.license || null,
    userId: user._id || null,
    userName: user.username || user.email || '',
  };
}

// A sale can already hold a receipt while its invoice still shows the old balance.
// Expose only a transient flag, never another cashier's recovery credentials.
async function confirmationPending(invoice, context) {
  return (await pendingIds([invoice], context)).has(String(invoice._id));
}

function can(req, perm) {
  return moduleAccessAllowed(req.user, 'sales', perm);
}

const fail = (res, message, code = 400) =>
  res.status(code).json({ type: 'error', message, data: null });
const ok = (res, data, message, meta) =>
  res.json({ type: 'success', message, data, ...(meta ? { meta } : {}) });

module.exports = {
  async create(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.upsertInvoice(req.body || {}, '', contextOf(req));
      if (
        [
          'INVOICE_REQUEST_CONFLICT',
          'INVOICE_BASKET_MISMATCH',
          'INVOICE_CURRENCY_UNAVAILABLE',
        ].includes(r.code)
      )
        return res
          .status(409)
          .json({ type: 'error', code: r.code, message: r.message, data: null });
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices create:', error);
      return fail(res, error.message, 500);
    }
  },

  async update(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.upsertInvoice(req.body || {}, req.params.id, contextOf(req));
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices update:', error);
      return fail(res, error.message, 500);
    }
  },

  /*
   * Quote -> invoice. The invoice is created from the quote's own numbers as
   * a draft (a proforma), then the quote is stamped `invoiced` so it cannot
   * be converted twice. If the stamp is refused - the quote was invoiced
   * meanwhile - the invoice just created is removed again rather than left
   * as a second bill for one promise.
   */
  async fromQuote(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      const q = await quotes.getQuote(req.params.quoteId, ctx);
      if (!q.status) return fail(res, q.message, 404);
      const quote = q.data;
      if (quote.sale_pending)
        return fail(res, 'The quotation changed. Review it before continuing.', 409);
      await req.assistConversionClaim?.verify();
      if (quote.status === 'invoiced' && quote.invoice_id) {
        return ok(
          res,
          await require('../services/ai-assist-invoice-conversion').verified(req, {
            id: String(quote.invoice_id),
            invoice_id: quote.invoice_number || '',
            existing: true,
          }),
          'This quote already has an invoice'
        );
      }
      if (!['open', 'draft', 'sent', 'accepted'].includes(quote.status)) {
        return fail(res, 'Only an open or accepted quote can become an invoice');
      }
      if (
        req.assistQuoteVersion !== undefined &&
        String(quote.updated_date ? new Date(quote.updated_date).getTime() : '') !==
          req.assistQuoteVersion
      )
        return fail(
          res,
          'The quotation changed. Review the updated quotation before converting.',
          409
        );
      if (
        req.assistQuoteDigest &&
        require('../services/ai-assist-invoice-conversion').sourceDigest(quote) !==
          req.assistQuoteDigest
      )
        return fail(
          res,
          'The quotation changed. Review the updated quotation before converting.',
          409
        );
      const created = await repository.createFromQuote(quote, {
        ...ctx,
        conversionClaim: req.assistConversionClaim,
      });
      if (!created.status) return fail(res, created.message);
      const stamped = await quotes.transition(
        String(quote._id),
        'invoice',
        {
          invoice_id: created.data.id,
          invoice_number: created.data.invoice_id,
          quote_version: quote.updated_date ?? null,
        },
        ctx
      );
      if (!stamped.status) {
        await repository.deleteInvoice(created.data.id, ctx);
        return fail(res, stamped.message);
      }
      return ok(
        res,
        await require('../services/ai-assist-invoice-conversion').verified(req, created.data),
        'Invoice ' + created.data.invoice_id + ' created from the quote'
      );
    } catch (error) {
      if ([403, 409].includes(error.statusCode)) return fail(res, error.message, error.statusCode);
      console.error('Error in invoices fromQuote:', error);
      return fail(res, error.message, 500);
    }
  },

  async share(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      const found = await repository.getInvoice(req.params.id, ctx);
      if (!found.status) return fail(res, found.message, 404);
      const doc = found.data;
      if (await confirmationPending(doc, ctx))
        return fail(res, 'Check the original payment before continuing.', 409);
      const { s3Config, uploadObject } = require('../utils/s3');
      if (!s3Config().bucket) {
        return fail(
          res,
          'Invoice links are not configured on this server - PDF, Email and WhatsApp text still work',
          503
        );
      }
      const b64 = String((req.body && req.body.pdf_base64) || '');
      if (!b64) return fail(res, 'A rendered PDF is required', 400);
      if (b64.length > 14 * 1024 * 1024) return fail(res, 'PDF too large', 400);
      const rev = ((doc.share && doc.share.rev) || 0) + 1;
      const crypto = require('crypto');
      /* b/<code>: bills, beside the sales' i/<code> and the quotes' q/<code>.
         12 url-safe chars = 72 random bits; the key is the secret. */
      const key = `${process.env.SHARE_LINK_PREFIX || ''}b/${crypto.randomBytes(9).toString('base64url')}`;
      const up = await uploadObject({
        key,
        body: Buffer.from(b64, 'base64'),
        contentType: 'application/pdf',
        contentDisposition: `inline; filename="invoice-${String(doc.invoice_id || 'invoice').replace(/[^\w.-]/g, '_')}.pdf"`,
      });
      const rec = await repository.recordShare(req.params.id, { key, url: up.Location, rev }, ctx);
      if (!rec.status) return fail(res, rec.message);
      return ok(res, { url: up.Location, rev }, 'Invoice link ready');
    } catch (error) {
      console.error('Error in invoices share:', error);
      return fail(res, error.message, 500);
    }
  },

  async list(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      const r = await repository.listInvoices(
        {
          customerId: req.query.customer_id,
          status: req.query.status,
          limit: req.query.limit,
          page: req.query.page,
          search: req.query.search,
          field: req.query.field,
          exact: req.query.exact,
          from: req.query.from,
          to: req.query.to,
          sort: req.query.sort,
        },
        ctx
      );
      if (!r.status) return fail(res, r.message);
      const pending = await pendingIds(r.data, ctx);
      const rows = r.data.map((doc) =>
        pending.has(String(doc._id)) ? { ...doc, payment_confirmation_pending: true } : doc
      );
      return ok(res, rows, r.message, r.meta);
    } catch (error) {
      console.error('Error in invoices list:', error);
      return fail(res, error.message, 500);
    }
  },

  async summary(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.summary(contextOf(req));
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices summary:', error);
      return fail(res, error.message, 500);
    }
  },

  async getById(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      const r = await repository.getInvoice(req.params.id, ctx);
      if (!r.status) return fail(res, r.message, 404);
      const data = (await confirmationPending(r.data, ctx))
        ? { ...r.data, payment_confirmation_pending: true }
        : r.data;
      return ok(res, data, r.message);
    } catch (error) {
      console.error('Error in invoices getById:', error);
      return fail(res, error.message, 500);
    }
  },

  /* Issue: the draft becomes the sale. The server books it; nobody is sent
     to a till screen. Replay-safe. */
  async issue(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      // Classic sends an empty body. A review request must be explicit and complete.
      const { checkOnly, reviewedAt, reviewedTotal } = req.body || {};
      const reviewed =
        checkOnly !== undefined || reviewedAt !== undefined || reviewedTotal !== undefined;
      if (
        reviewed &&
        checkOnly !== true &&
        (checkOnly !== false ||
          typeof reviewedAt !== 'string' ||
          !Number.isFinite(Date.parse(reviewedAt)) ||
          !Number.isFinite(reviewedTotal) ||
          reviewedTotal < 0)
      ) {
        return fail(res, 'Check the invoice before continuing.', 400);
      }
      const r = await invoiceBooking.issueInvoice(req.params.id, contextOf(req), {
        checkOnly,
        review: reviewed && !checkOnly ? { at: reviewedAt, total: reviewedTotal } : undefined,
      });
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices issue:', error);
      return fail(res, error.message, 500);
    }
  },

  /*
   * cancel changes the document alone (drafts only). sync re-reads the sale:
   * the invoice is rewritten FROM the sale, never from what a client claims.
   */
  async transition(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      const action = String(req.body?.action || '');
      if (action === 'sync') {
        const found = await repository.getInvoice(req.params.id, ctx);
        if (!found.status) return fail(res, found.message, 404);
        if (!found.data.sale_id) return fail(res, 'This invoice has not been issued yet');
        if (await confirmationPending(found.data, ctx))
          return fail(res, 'Check the original payment before continuing.', 409);
        const r = await invoiceSync.syncSale(found.data.sale_id, {
          invoiceId: req.params.id,
          context: ctx,
        });
        return r.synced ? ok(res, r.data, r.message) : fail(res, r.message);
      }
      const r = await repository.transition(req.params.id, action, req.body || {}, ctx);
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices transition:', error);
      return fail(res, error.message, 500);
    }
  },

  // A status request must never issue a draft or open a new payment claim.
  async paymentStatus(req, res) {
    try {
      if (!can(req, 'write') || !can(req, 'read')) return fail(res, 'Unauthorized access', 403);
      const { request_id, register_id } = req.body || {};
      if (
        !invoiceSync.validPaymentRequestId(request_id) ||
        typeof register_id !== 'string' ||
        Object.keys(req.body).some((key) => !['request_id', 'register_id'].includes(key))
      )
        return fail(res, 'Invalid payment status request.', 400);
      const context = contextOf(req);
      const found = await repository.getInvoice(req.params.id, context);
      if (!found.status) return fail(res, found.message, 404);
      const invoice = found.data;
      const sale = await invoiceSync.loadInvoiceSale(invoice.sale_id, invoice._id, context);
      const receipt = sale?.invoice_payment_receipts?.find((row) => row.requestId === request_id);
      if (!receipt?.input || String(receipt.register_id || '') !== register_id)
        return fail(res, 'Payment not confirmed. Review the invoice before collecting again.', 409);
      const result = await invoiceSync.recordPayment(
        invoice,
        {
          ...receipt.input,
          request_id,
          register_id,
        },
        { ...context, counterPayment: true, explicitRecovery: true, checkExistingOnly: true }
      );
      if (!result.status) return fail(res, result.message, 409);
      return ok(res, { amount: result.data.amount }, result.message);
    } catch (error) {
      if (error.code === 'INVOICE_PAYMENT_PENDING') return fail(res, error.message, 503);
      return fail(
        res,
        'Check the original payment before continuing.',
        error.statusCode === 409 ? 409 : 500
      );
    }
  },

  /*
   * Record a payment, in full or in part. A draft is issued first - the
   * customer paying IS the moment the bill is real - so nobody has to press
   * two buttons to record one thing.
   */
  async payment(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      let found = await repository.getInvoice(req.params.id, ctx);
      if (!found.status) return fail(res, found.message, 404);
      let inv = found.data;
      if (req.assistInvoiceSale && String(inv.sale_id) !== req.assistInvoiceSale)
        return fail(res, 'Review the updated invoice before recording a payment', 409);
      if (inv.status === 'cancelled') return fail(res, 'This invoice was cancelled');
      if (
        req.body?.request_id !== undefined &&
        !invoiceSync.validPaymentRequestId(req.body.request_id)
      ) {
        return fail(res, 'Invalid payment request ID');
      }
      if (inv.status === 'paid' && !req.body?.request_id)
        return fail(res, 'This invoice is already paid');
      ctx.counterPayment = !req.assistInvoiceSale && !req.assistCollection;
      ctx.deviceId = require('../utils/device-id.util').getRequestDeviceId(req);
      if (!inv.sale_id) {
        if (ctx.counterPayment)
          await require('../services/invoice-register').target(
            await require('../models/base.model').getDb(),
            ctx,
            req.body || {}
          );
        const issued = await invoiceBooking.issueInvoice(req.params.id, ctx, {
          payment: req.body || {},
        });
        if (!issued.status) return fail(res, issued.message);
        found = await repository.getInvoice(req.params.id, ctx);
        if (!found.status) return fail(res, found.message, 404);
        inv = found.data;
      }
      const r = await invoiceSync.recordPayment(inv, req.body || {}, {
        ...ctx,
        // A different cashier's submission must not reconcile an interrupted receipt.
        explicitRecovery: ctx.counterPayment,
        reviewedBalance: req.assistInvoiceBalance,
        reviewedIdentity: req.assistPaymentIdentity,
        beforePayment: req.verifyAssistPayment,
        paymentClaimFilter: req.assistPaymentFilter,
      });
      if (r.status && req.assistCollection) {
        const { request_id, invoice_id, branch_id } = req.assistCollection;
        return ok(
          res,
          { ...r.data, payment_receipt: { request_id, invoice_id, branch_id } },
          r.message
        );
      }
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      if (error.code === 'INVOICE_PAYMENT_PENDING') return fail(res, error.message, 503);
      if (error.statusCode === 409) return fail(res, error.message, 409);
      if (error.statusCode === 403) return fail(res, error.message, 403);
      console.error('Error in invoices payment:', error);
      return fail(res, error.message, 500);
    }
  },

  async remove(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const r = await repository.deleteInvoice(req.params.id, contextOf(req));
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices remove:', error);
      return fail(res, error.message, 500);
    }
  },
};
