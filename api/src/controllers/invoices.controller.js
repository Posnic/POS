'use strict';

/*
 * Invoices (INVOICING_MODULE_DESIGN). ACL: the sale permission, like quotes -
 * an invoice is a sales document. Reads need sale.read, anything that changes
 * an invoice needs sale.write. Deletion also requires sales.delete.
 *
 * Money is never touched here. Issuing books the SALE (services/invoice-
 * booking); recording a payment pays that sale down (services/invoice-sync);
 * the invoice repeats what the sale then says.
 */

const InvoiceRepository = require('../repositories/invoice.repository');
const QuoteRepository = require('../repositories/quote.repository');
const invoicePricing = require('./invoice-pricing');
const deletion = require('./invoice-deletion');
const invoiceSync = require('../services/invoice-sync');
const invoiceBooking = require('../services/invoice-booking');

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

function can(req, perm) {
  return req.user?.access?.sale?.[perm] !== false && req.user?.access?.sales?.[perm] !== false;
}

function present(invoice) {
  const { pending_receipt: command, ...doc } = invoice;
  if (command) doc.payment_check = { request_id: command.request_id, amount: command.amount };
  if (doc.payments) doc.payments = doc.payments.map(({ request_id, ...entry }) => entry);
  return doc;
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
  fromQuote(req, res) {
    return module.exports.convertQuotation(req, res, contextOf(req), req.params.quoteId);
  },

  async convertQuotation(req, res, ctx, id, revision) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const q = await quotes.getQuote(id, ctx);
      if (q.unavailable) return fail(res, 'Quotations unavailable.', 503);
      if (!q.status) return fail(res, q.message, 404);
      const quote = q.data;
      if (quote.status === 'invoiced' && quote.invoice_id) {
        const linked = await repository.getInvoice(quote.invoice_id, ctx);
        if (!linked.status || String(linked.data.source_quote_id) !== String(quote._id))
          return fail(res, 'Check the linked invoice before continuing.', 409);
        return ok(
          res,
          { id: String(quote.invoice_id), invoice_id: quote.invoice_number || '', existing: true },
          'This quote already has an invoice'
        );
      }
      if (quote.sale_pending) return fail(res, 'Review the updated quotation.', 409);
      if (!['open', 'draft', 'sent', 'accepted'].includes(quote.status)) {
        return fail(res, 'Only an open or accepted quote can become an invoice');
      }
      if (revision !== undefined && InvoiceRepository.quoteRevision(quote) !== revision)
        return fail(res, 'Review the updated quotation.', 409);
      const created = await repository.createFromQuote(quote, ctx);
      if (!created.status) return fail(res, created.message);
      const stamped = await quotes.transition(
        String(quote._id),
        'invoice',
        { invoice_id: created.data.id, invoice_number: created.data.invoice_id },
        ctx,
        quote
      );
      if (!stamped.status) {
        // A lost acknowledgement can mean the quote already points to this
        // draft. Never delete the linked invoice on an uncertain outcome.
        if (stamped.uncertain) {
          return fail(
            res,
            'Could not confirm conversion. Check the quote and invoices before retrying.',
            503
          );
        }
        const removed = await repository.deleteInvoice(created.data.id, { ...ctx, cleanupQuote: quote._id });
        if (!removed.status) {
          return fail(res, 'Check the extra invoice draft before continuing.', 409);
        }
        return fail(res, stamped.message);
      }
      return ok(
        res,
        created.data,
        'Invoice ' + created.data.invoice_id + ' created from the quote'
      );
    } catch (error) {
      console.error('Error in invoices fromQuote:', error);
      return fail(res, error.message, 500);
    }
  },

  async share(req, res) {
    try {
      if (!can(req, 'write')) return fail(res, 'Unauthorized access', 403);
      const ctx = contextOf(req);
      ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
      const found = await repository.getInvoice(req.params.id, ctx);
      if (!found.status) return fail(res, found.message, found.unavailable ? 503 : 404);
      if (req.body?.reviewedAt !== undefined &&
          new Date(req.body.reviewedAt).getTime() !== new Date(found.data.updated_date).getTime()) {
        return fail(res, 'Invoice changed. Reopen it before sharing.', 409);
      }
      return await require('../services/invoice-link').publish(repository, ctx, found.data, req.body?.pdf_base64, res);
    } catch {
      return fail(res, 'Could not create the link', 503);
    }
  },

  async list(req, res) {
    try {
      if (!can(req, 'read')) return fail(res, 'Unauthorized access', 403);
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
        contextOf(req)
      );
      return r.status ? ok(res, r.data.map(present), r.message, r.meta) : fail(res, r.message);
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
      if (!r.status) return fail(res, r.message, r.linkPending ? 409 : 404);
      const can_delete = await deletion.available(repository, r.data, ctx, req.user);
      return ok(res, { ...present(r.data), can_delete }, r.message);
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
      const r = await invoiceBooking.issueInvoice(req.params.id, {
        ...contextOf(req), ...invoicePricing(req), checkIssueOnly: req.body?.checkOnly === true, reviewedAt: req.body?.reviewedAt,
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
        ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
        const found = await repository.getInvoice(req.params.id, ctx);
        if (!found.status) return fail(res, found.message, 404);
        if (!found.data.sale_id) return fail(res, 'This invoice has not been issued yet');
        const r = await invoiceSync.refreshInvoice(found.data, ctx);
        return r.synced ? ok(res, r.data, r.message) : fail(res, r.message);
      }
      const r = await repository.transition(req.params.id, action, req.body || {}, ctx);
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message);
    } catch (error) {
      console.error('Error in invoices transition:', error);
      return fail(res, error.message, 500);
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
      if (inv.status === 'cancelled') return fail(res, 'This invoice was cancelled');
      const payment = req.body || {};
      if (payment.request_id !== undefined && (typeof payment.request_id !== 'string' ||
          !/^[a-zA-Z0-9:_-]{16,160}$/.test(payment.request_id)))
        return fail(res, 'Check the payment request.', 422);
      if (payment.checkOnly && !inv.sale_id) return fail(res, 'Check the invoice before continuing.', 409);
      if (inv.status === 'paid' && !payment.request_id && !inv.pending_receipt)
        return fail(res, 'This invoice is already paid');
      if (!invoiceSync.validAmount(req.body?.amount))
        return fail(res, 'Enter a positive amount with up to two decimal places.');
      if (!inv.sale_id) {
        if (payment.expectedBalance !== undefined && payment.expectedBalance !== inv.total)
          return fail(res, 'Check the amount against the invoice total.', 409);
        if (Number(req.body?.amount) > inv.total)
          return fail(res, 'Check the amount against the invoice total.');
        const issued = await invoiceBooking.issueInvoice(req.params.id, { ...ctx, ...invoicePricing(req), reviewedAt: inv.updated_date });
        if (!issued.status) return fail(res, issued.message);
        found = await repository.getInvoice(req.params.id, ctx);
        if (!found.status) return fail(res, found.message, 404);
        inv = found.data;
        if (!inv.sale_id) return fail(res, 'Reload the invoice to check its sale.', 409);
      }
      const r = await invoiceSync.recordPayment(inv, payment, ctx);
      return r.status ? ok(res, r.data, r.message) : fail(res, r.message, r.pending ? 503 : 409);
    } catch (error) {
      console.error('Error in invoices payment:', error.name);
      return fail(res, 'Check the recorded payment before continuing.', 503);
    }
  },

  async remove(req, res) {
    try {
      if (!deletion.canDeleteDraft(req.user)) return fail(res, 'Unauthorized access', 403);
      const reviewedAt = deletion.revision(req.query?.reviewedAt);
      if (!reviewedAt) return fail(res, 'Check the invoice before continuing.', 409);
      const ctx = { ...contextOf(req), reviewedAt };
      ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
      const r = await repository.deleteInvoice(req.params.id, ctx);
      return r.status ? ok(res, r.data, r.message) : fail(res, 'Check the invoice before continuing.', 409);
    } catch (error) {
      console.error('Error in invoices remove:', error);
      return fail(res, error.message, 500);
    }
  },
};
