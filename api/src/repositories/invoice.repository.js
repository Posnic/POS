'use strict';

/*
 * Invoices (INVOICING_MODULE_DESIGN): the bill a customer is asked to pay.
 *
 * The governing rule, stated where the code lives:
 *
 *   AN INVOICE NEVER HOLDS MONEY. THE SALE DOES.
 *
 * An invoice is authored, shared and chased like a quote - lines, charges,
 * discounts, an A4 sheet, a due date. What it is NOT is a second ledger. The
 * accounting moment is still the sale: stock, tax, the customer's outstanding
 * balance and every report read the `sales` collection and nothing else.
 *
 * The international model (Zoho, Odoo, QuickBooks, GST practice): a DRAFT is
 * a proforma - editable, no stock, no tax. ISSUING it is the sale: the
 * server books the sale record itself (services/invoice-booking), stock
 * moves, the tax point is set, the numbers freeze. From then on the
 * invoice's unpaid/partial/paid state is a MIRROR of that sale's
 * payment_status, written by services/invoice-sync whenever the sale
 * changes. Recording a payment - in full or in part - settles the SALE and
 * the mirror follows. Nobody is walked through a till screen in between.
 *
 * So this repository writes only its own collection. It READS `branches` for
 * the shop's invoice defaults, exactly as quotes read their own. A test pins
 * that no write ever lands anywhere but `invoices`.
 *
 * Lifecycle:
 *   draft ──┬─ cancelled
 *           └─ (issue: the sale is booked) ─ unpaid ─ partial ─ paid
 * `overdue` is not a state; it is a fact about an ISSUED, still-owed invoice
 * past its due date, computed at read time so it can never go stale. A
 * proforma is not a receivable, so a draft is never overdue.
 */

const BaseModel = require('../models/base.model');
const { ObjectId } = require('mongodb');
const { ensureIndexOnce } = require('../db/ensure-index');
const docMath = require('../services/document-math');
const moment = require('moment-timezone');

// A due date encodes a calendar label in its UTC fields. Compare with
// the branch's calendar label, not the instant of local or UTC midnight.
function businessDay(branch, now = new Date()) {
  const zone = branch?.time_zone || process.env.DEFAULT_TIMEZONE;
  const day = moment.tz(now, typeof zone === 'string' && moment.tz.zone(zone) ? zone : 'UTC');
  return new Date(Date.UTC(day.year(), day.month(), day.date()));
}

const STATUSES = Object.freeze(['draft', 'unpaid', 'partial', 'paid', 'cancelled']);
/* Still authoring: the numbers may change. Once the sale exists they may not -
   a customer holds a document and the books hold a record, and they must
   agree. */
const EDITABLE = Object.freeze(['draft']);
/* Money is owed on these - issued, not yet paid off; what "overdue" applies to. */
const OWED = Object.freeze(['unpaid', 'partial']);
/* A sale has been recorded against these. */
const BOOKED = Object.freeze(['unpaid', 'partial', 'paid']);

const DEFAULT_PREFIX = 'INV-';
const DEFAULT_DUE_DAYS = 30;

class InvoiceRepository extends BaseModel {
  constructor() {
    super('invoices');
  }

  static get STATUSES() {
    return STATUSES;
  }

  static get OWED() {
    return OWED;
  }

  _wall(context) {
    const branchId = context && context.branchId;
    const licenseId = context && context.licenseId;
    if (!branchId || !ObjectId.isValid(String(branchId))) return null;
    const wall = { branch_id: new ObjectId(String(branchId)) };
    if (licenseId && ObjectId.isValid(String(licenseId))) {
      wall.license = new ObjectId(String(licenseId));
    }
    return wall;
  }

  /*
   * The shop's invoice defaults, from the branch document. The settings
   * group endpoint mirrors branch-level writes onto `branches`, so reading
   * it here sees what the Invoices settings pane saved. A lookup that fails
   * is a nicety missed, never a failed save - hence the empty object.
   */
  async _defaults(wall) {
    try {
      const branches = await this.getCollection('branches');
      const b = await branches.findOne(
        { _id: wall.branch_id, ...(wall.license ? { license: wall.license } : {}) },
        {
          projection: {
            currency: 1,
            currencyCode: 1,
            currencyDigits: 1,
            currency_code: 1,
            roundOff: 1,
            currency_text: 1,
            currency_type: 1,
            currency_digits: 1,
            invoice_prefix: 1,
            invoice_due_days: 1,
            time_zone: 1,
            invoice_terms: 1,
            quote_default_payment_method: 1,
            quote_default_bank_details: 1,
          },
        }
      );
      return b || {};
    } catch (e) {
      return {};
    }
  }

  static _prefixOf(defaults) {
    const raw = String((defaults && defaults.invoice_prefix) || '').trim();
    return (raw || DEFAULT_PREFIX).slice(0, 12);
  }

  static _dueDaysOf(defaults) {
    const n = parseInt(defaults && defaults.invoice_due_days, 10);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_DUE_DAYS;
    return Math.min(n, 365);
  }

  /*
   * Next invoice number for the branch: <prefix>000001, resilient to holes
   * AND to a prefix change - the trailing digits are what count, whatever
   * text sits before them, so renaming INV- to BILL- continues the sequence
   * rather than restarting it at 1 beside the old numbers.
   */
  async _nextInvoiceId(collection, wall, prefix, quoteClaim) {
    const rows = await collection
      .find({ branch_id: wall.branch_id }, { projection: { invoice_id: 1 } })
      .toArray();
    let max = 0;
    for (const r of rows) {
      const m = String((r && r.invoice_id) || '').match(/(\d+)\s*$/);
      const n = m ? Number(m[1]) : NaN;
      if (Number.isFinite(n)) max = Math.max(max, n);
    }
    // Reserve a number across simultaneous draft, quote and booked-order saves.
    // A failed save can leave a gap, but must never cause a number to be reused.
    const counters = await this.getCollection('counters');
    // Share the sales counter index without changing the historical sequence id.
    const scope = {
      kind: 'invoice_id',
      branch_key: String(wall.branch_id),
      license_key: String(wall.license || ''),
    };
    const counter = { _id: 'invoice-number:' + String(wall.branch_id) };
    if (quoteClaim) {
      // MongoDB disallows $expr in upsert filters. Initialize without
      // allocating a number, then claim it against the database clock.
      await counters.updateOne(counter, { $setOnInsert: { ...scope, seq: 0 } }, { upsert: true });
      await quoteClaim.verify();
    }
    const reservation = await counters.findOneAndUpdate(
      { ...counter, ...quoteClaim?.filter },
      [{ $set: { ...scope, seq: { $add: [{ $max: [{ $ifNull: ['$seq', 0] }, max] }, 1] } } }],
      { upsert: !quoteClaim, returnDocument: 'after', includeResultMetadata: false }
    );
    if (!reservation)
      throw Object.assign(new Error('Review the quotation again before creating the invoice.'), {
        statusCode: 409,
      });
    if (!Number.isSafeInteger(reservation.seq))
      throw new Error('Check the invoice number sequence.');
    return prefix + String(reservation.seq).padStart(6, '0');
  }

  /* The list index - same reasoning as quote_list_by_branch: the wall plus
     the sort, so listing is a walk and not a scan, per DATABASE. */
  async _ensureListIndex(collection) {
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, created_date: -1 },
      { name: 'invoice_list_by_branch' }
    );
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, due_date: 1 },
      { name: 'invoice_list_by_due' }
    );
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, total: -1 },
      { name: 'invoice_list_by_total' }
    );
  }

  async _today(wall, context) {
    // Counter requests already carry the authorized branch settings.
    const branch = context.branchSettings || (await this._defaults(wall));
    return businessDay(branch);
  }

  /* Overdue is a reading of the document, never a stored state. */
  static isOverdue(doc, now = new Date()) {
    if (!doc || !OWED.includes(doc.status)) return false;
    const due = doc.due_date ? new Date(doc.due_date) : null;
    return !!(
      due &&
      !Number.isNaN(due.getTime()) &&
      due < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
  }

  static _decorate(doc, now = new Date()) {
    if (!doc) return doc;
    const { issue_attempts, ...invoice } = doc;
    return {
      ...invoice,
      issue_pending: doc.status === 'draft' && Boolean(issue_attempts?.length),
      is_overdue: InvoiceRepository.isOverdue(doc, now),
    };
  }

  // Link an already booked order. Never call issueInvoice or book a second sale.
  async invoiceBookedOrder(sale, context, options) {
    const wall = this._wall(context);
    if (!wall?.license || !options.session)
      throw Object.assign(new Error('A transaction-enabled outlet is required.'), {
        statusCode: 409,
      });
    const sales = await this.getCollection('sales');
    const invoices = await this.getCollection('invoices');
    const snapshot = require('../services/invoice-sync').snapshotFromSale(sale);
    const data = InvoiceRepository.orderDocument(sale);
    const invoiceId = new ObjectId();
    // Linking the sale starts this transaction. Finish its invoice once linked,
    // even if the approval expires while the number is being reserved.
    await context.conversionClaim?.verify();
    const link = await sales.updateOne(
      { ...context.conversionClaim?.filter, ...wall, _id: sale._id, source_invoice_id: null },
      { $set: { source_invoice_id: String(invoiceId), updated_date: new Date() } },
      options
    );
    if (!link.modifiedCount)
      throw Object.assign(new Error('Review this order again.'), { statusCode: 409 });
    const now = new Date();
    const result = await this.upsertInvoice(data, '', context, null, {
      options,
      fields: {
        _id: invoiceId,
        ...wall,
        sale_id: sale._id,
        sale_number: sale.sales_id,
        sale_total: snapshot.total,
        payment_revision: snapshot.payment_revision,
        sale_payment_status: snapshot.payment_status,
        status: snapshot.balance ? 'unpaid' : 'paid',
        paid_amount: snapshot.paid_amount,
        balance: snapshot.balance,
        issued_date: now,
        synced_date: now,
        ...(!snapshot.balance ? { paid_date: sale.date || now } : {}),
      },
    });
    const saved = await invoices.findOne(
      {
        ...wall,
        _id: invoiceId,
        sale_id: sale._id,
        total: snapshot.total,
        tax_total: data.tax_total,
        balance: snapshot.balance,
        paid_amount: snapshot.paid_amount,
      },
      options
    );
    if (!saved || !result.status)
      throw Object.assign(new Error('Could not verify the order invoice.'), { statusCode: 409 });
    return result.data;
  }

  static orderDocument(sale) {
    function check(valid) {
      if (!valid)
        throw Object.assign(
          new Error(
            'Open Sales History to review this order. Only completed paid or unpaid orders with matching line totals and tax can be invoiced here.'
          ),
          { statusCode: 409 }
        );
    }
    check(
      ['Add', 'Edit'].includes(sale.sale_process) &&
        ['Paid', 'Unpaid'].includes(sale.payment_status) &&
        sale.sales_id &&
        Array.isArray(sale.items) &&
        sale.items.length &&
        !sale.charges?.length &&
        Number(sale.extra_discount || 0) === 0 &&
        Number(sale.items_return_total || 0) === 0 &&
        (sale.payment_status === 'Paid' || ObjectId.isValid(String(sale.customer_id)))
    );
    const lines = sale.items.map((line) => {
      const price = Number(line.item_price ?? line.sale_inline_item_price);
      const tax = Number(line.tax || 0);
      check(
        line.item_name &&
          Number.isFinite(price) &&
          price >= 0 &&
          Number(line.item_quantity) > 0 &&
          Number.isFinite(tax) &&
          tax >= 0 &&
          tax <= 100 &&
          (!tax || /^(inclusive|exclusive)$/i.test(line.tax_type)) &&
          ![
            line.item_discount,
            line.item_discount_percentage,
            line.sale_inline_discount_value,
            line.sale_inline_discount_pervalue,
          ].some((x) => Number(x || 0) !== 0)
      );
      return {
        item_id: line.item_id,
        item_name: line.item_name,
        qty: line.item_quantity,
        unit_price: price,
        tax_value: tax,
        tax_type: line.tax_type,
        description: line.item_description,
      };
    });
    const parsed = docMath.normalizeLines(lines, 'invoice');
    check(parsed.lines?.length === lines.length);
    const money = docMath.computeTotals({ lines: parsed.lines, charges: [] });
    check(
      money.total > 0 &&
        money.total === Number(sale.sales_total) &&
        money.tax_total === Number(sale.tax || 0)
    );
    return {
      lines,
      customer_id: sale.customer_id,
      customer_name: sale.customer_name,
      customer_phone: sale.customer_phone,
      customer_address: sale.customer_address,
      customer_gstin: sale.customer_gstin,
      reference: sale.sales_id,
      payment_method: sale.payment_mode,
      total: money.total,
      tax_total: money.tax_total,
    };
  }

  /* Create (id empty) or update - draft/sent only; a booked invoice's numbers
     belong to the sale that was recorded from it. */
  async upsertInvoice(data = {}, id = '', context = {}, conversionId = null, booking = null) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };

      const basket =
        !id &&
        !booking &&
        !conversionId &&
        !context.counterInvoice &&
        Object.hasOwn(data, 'basket_line_totals');
      let requestId, revision, recover;
      if (basket) {
        requestId = require('../services/classic-document-request').requestId(
          wall,
          context.userId,
          data.idempotencyKey,
          true
        );
        if (!requestId) return { status: false, data: null, message: 'Invalid invoice request.' };
        revision = require('../utils/order-request-fingerprint')(data);
        const invoices = await this.getCollection(this.collectionName);
        recover = async () => {
          const prior = await invoices.findOne(
            { ...wall, _id: requestId },
            { projection: { invoice_id: 1, classic_revision: 1, counter_removed: 1, status: 1 } }
          );
          if (!prior) return null;
          if (
            prior.counter_removed ||
            prior.classic_revision !== revision ||
            prior.status !== 'draft'
          )
            return {
              status: false,
              data: null,
              code: 'INVOICE_REQUEST_CONFLICT',
              message: 'Check Invoices before creating another draft.',
            };
          return {
            status: true,
            data: { id: String(requestId), invoice_id: prior.invoice_id, recovered: true },
            message: 'Invoice saved',
          };
        };
        const previous = await recover();
        if (previous) return previous;
      }
      const parsed = docMath.normalizeLines(data.lines || data.items, 'invoice');
      if (parsed.error) return { status: false, data: null, message: parsed.error };

      const money = basket
        ? docMath.basketTotals(parsed.lines, data)
        : docMath.computeTotals({
            lines: parsed.lines,
            charges: docMath.normalizeCharges(data.charges),
            discount: data.discount,
            clientTotal: data.total,
            clientTaxTotal: data.tax_total,
          });
      if (!money)
        return {
          status: false,
          data: null,
          code: 'INVOICE_BASKET_MISMATCH',
          message: 'This invoice cannot match the cart. Your cart is unchanged.',
        };

      const now = new Date();
      const collection = await this.getCollection(this.collectionName);

      const doc = {
        branch_id: wall.branch_id,
        branch_name: String(context.branchName || '').trim(),
        customer_id:
          data.customer_id && ObjectId.isValid(String(data.customer_id))
            ? new ObjectId(String(data.customer_id))
            : null,
        customer_name: String(data.customer_name || '').trim(),
        customer_phone: String(data.customer_phone || '').trim(),
        customer_address: String(data.customer_address || '')
          .trim()
          .slice(0, 300),
        customer_gstin: String(data.customer_gstin || '')
          .trim()
          .slice(0, 20),
        customer_email: String(data.customer_email || '')
          .trim()
          .slice(0, 120),
        payment_method: String(data.payment_method || '')
          .trim()
          .slice(0, 60),
        bank_details: String(data.bank_details || '')
          .trim()
          .slice(0, 500),
        terms: String(data.terms || '')
          .trim()
          .slice(0, 1500),
        /* A reference the CUSTOMER gave - their PO number, a job id - printed
           on the document because their accounts department matches on it. */
        reference: String(data.reference || '')
          .trim()
          .slice(0, 60),
        items: parsed.lines,
        charges: money.charges,
        discount: money.discount,
        charges_total: money.charges_total,
        custom_blocks: docMath.normalizeBlocks(data.custom_blocks),
        layout: docMath.normalizeLayout(data.layout),
        notes: String(data.notes || '')
          .trim()
          .slice(0, 2000),
        subtotal: money.subtotal,
        tax_total: money.tax_total,
        total: money.total,
        due_date: docMath.dateOrNull(data.due_date),
        updated_date: now,
        updated_by: String(context.userName || ''),
      };
      if (wall.license) doc.license = wall.license;

      if (id) {
        if (!ObjectId.isValid(String(id))) {
          return { status: false, data: null, message: 'Invalid invoice id' };
        }
        if ((await this.bookedSales(id, context)).length) {
          return {
            status: false,
            data: null,
            message: 'A sale already exists for this invoice. Use Issue to refresh its status.',
          };
        }
        /* An edit keeps the balance honest: nothing is owed on a draft, so
           the balance IS the total until a sale says otherwise. */
        // A till can legitimately start with zero adjustment. Keep the policy
        // separate from the amount and never identify a fee by its label.
        const original = await collection.findOne(
          { ...wall, _id: new ObjectId(String(id)), classic_revision: { $exists: true } },
          { projection: { charges: 1, classic_round_off: 1, currencyDigits: 1, currencyCode: 1 } }
        );
        if (original) {
          const settings = await this._defaults(wall);
          const policy = require('../utils/currency').counterPolicy(settings);
          if (
            !original.currencyCode ||
            policy.currencyCode !== original.currencyCode ||
            policy.currencyDigits !== original.currencyDigits
          )
            return { status: false, data: null, message: 'Review the invoice currency.' };
          const prior = original.charges?.at(-1);
          const marked = prior?.source === 'rounding';
          const enabled = original.classic_round_off ?? (marked ? true : undefined);
          if (enabled !== undefined && enabled !== (settings.roundOff === true))
            return { status: false, data: null, message: 'Review invoice rounding.' };
          if (enabled) {
            const last = doc.charges.at(-1);
            const delta = data.basket_rounding ?? (marked ? prior.sign * prior.computed : 0);
            const check = require('../services/sale-header').roundSaleTotal(
              doc.total - delta,
              true,
              original.currencyDigits
            );
            if (
              !Number.isFinite(delta) ||
              doc.charges.length !== (data.charges?.length ?? 0) ||
              check.total !== doc.total ||
              check.roundOff !== delta ||
              (data.basket_rounding !== undefined && data.total !== doc.total) ||
              (delta &&
                (last?.type !== 'amount' ||
                  last.sign * last.computed !== delta ||
                  last.name !== (marked ? prior.name : 'Rounding')))
            )
              return { status: false, data: null, message: 'Review invoice rounding.' };
            if (delta) last.source = 'rounding';
            doc.classic_round_off = true;
          } else if (data.basket_rounding !== undefined) {
            return { status: false, data: null, message: 'Review invoice rounding.' };
          }
        }
        doc.balance = money.total;
        doc.paid_amount = 0;
        const result = await collection.updateOne(
          {
            _id: new ObjectId(String(id)),
            ...wall,
            'issue_attempts.0': { $exists: false },
            status: { $in: EDITABLE },
          },
          { $set: doc }
        );
        if (!result.matchedCount) {
          return {
            status: false,
            data: null,
            message: 'This invoice can no longer be edited - it has been issued, or it is closed',
          };
        }
        return { status: true, data: { id: String(id) }, message: 'Invoice updated' };
      }

      /* A new invoice starts from the shop's invoice defaults wherever the
         editor sent nothing: payment method and bank details are shared with
         quotations (a shop has one bank account), the terms are the invoice's
         own, and the due date follows the shop's credit days. */
      const defaults = await this._defaults(wall);
      const moneyPolicy = context.counterInvoice
        ? require('../utils/currency').counterPolicy(context.branchSettings)
        : conversionId || basket
          ? require('../utils/currency').counterPolicy(defaults)
          : require('../utils/currency').policy(defaults);
      if (basket) {
        if (!moneyPolicy.currencyCode)
          return {
            status: false,
            data: null,
            code: 'INVOICE_CURRENCY_UNAVAILABLE',
            message: 'Recheck currency',
          };
        doc._id = requestId;
        if (data.basket_rounding !== undefined) {
          const last = doc.charges.at(-1);
          const delta = data.basket_rounding;
          const check = require('../services/sale-header').roundSaleTotal(
            doc.total - delta,
            defaults.roundOff,
            moneyPolicy.currencyDigits
          );
          if (
            !Number.isFinite(delta) ||
            !delta ||
            last?.type !== 'amount' ||
            last.sign * last.computed !== delta ||
            check.roundOff !== delta ||
            check.total !== doc.total
          )
            return {
              status: false,
              data: null,
              code: 'INVOICE_BASKET_MISMATCH',
              message: 'Review invoice rounding.',
            };
          last.source = 'rounding';
        }
        doc.classic_round_off = defaults.roundOff === true;
        if (doc.classic_round_off && !Number.isInteger(doc.total))
          return {
            status: false,
            data: null,
            code: 'INVOICE_BASKET_MISMATCH',
            message: 'Review invoice rounding.',
          };
        doc.classic_revision = revision;
      }
      if (
        conversionId &&
        !require('../services/quote-review').matchesCurrency(context.sourceQuoteMoney, moneyPolicy)
      )
        return {
          status: false,
          data: null,
          message:
            'Cannot verify the quotation currency for this outlet. Create a new quotation at current prices.',
        };
      if (context.counterInvoice) {
        doc._id = context.counterInvoice.id;
        doc.counter_revision = context.counterInvoice.revision;
        const last = doc.charges.at(-1);
        if (context.counterInvoice.rounding) {
          if (!last || last.sign * last.computed !== context.counterInvoice.rounding)
            return { status: false, data: null, message: 'Review invoice rounding.' };
          last.source = 'rounding';
        } else if (last?.name === 'Rounding') {
          // Distinguish a fee named by the operator from older generated rows.
          last.source = 'manual';
        }
        // Only the reviewed counter path can attach a verified roster identity.
        if (data.counter_seller) doc.counter_seller = data.counter_seller;
      }
      if ((context.counterInvoice || conversionId) && data.counter_units)
        doc.counter_units = data.counter_units;
      // Keep the cashier reason separate from notes printed on the customer document.
      if ((context.counterInvoice || conversionId) && data.counter_discount_note)
        doc.counter_discount_note = data.counter_discount_note;
      if (moneyPolicy.currencyCode) {
        doc.currencyCode = moneyPolicy.currencyCode;
        doc.currencyDigits = moneyPolicy.currencyDigits;
      }
      if (!doc.payment_method)
        doc.payment_method = String(defaults.quote_default_payment_method || '')
          .trim()
          .slice(0, 60);
      if (!doc.bank_details)
        doc.bank_details = String(defaults.quote_default_bank_details || '')
          .trim()
          .slice(0, 500);
      if (!doc.terms)
        doc.terms = String(defaults.invoice_terms || '')
          .trim()
          .slice(0, 1500);
      if (!doc.due_date) {
        const days = InvoiceRepository._dueDaysOf(defaults);
        doc.due_date = businessDay(defaults, now);
        doc.due_date.setUTCDate(doc.due_date.getUTCDate() + days);
      }

      doc.invoice_id = await this._nextInvoiceId(
        collection,
        wall,
        InvoiceRepository._prefixOf(defaults),
        conversionId ? context.conversionClaim : null
      );
      doc.status = 'draft';
      doc.issue_date = now;
      doc.paid_amount = 0;
      doc.balance = money.total;
      doc.sale_id = null;
      doc.sale_number = '';
      /* Lineage: the quote this invoice grew from, if any. */
      doc.source_quote_id =
        data.source_quote_id && ObjectId.isValid(String(data.source_quote_id))
          ? new ObjectId(String(data.source_quote_id))
          : null;
      doc.source_quote_number = String(data.source_quote_number || '')
        .trim()
        .slice(0, 40);
      doc.created_date = now;
      doc.created_by = String(context.userName || '');
      // The native quote conversion uses a stable id so a retry can
      // recover an invoice saved just before the quote update was interrupted.
      if (conversionId) {
        doc._id = conversionId;
        doc.source_quote_version = data.source_quote_version;
      }
      let inserted;
      try {
        if (booking) Object.assign(doc, booking.fields);
        inserted = await collection.insertOne(doc, booking?.options || {});
      } catch (error) {
        if (
          context.counterInvoice &&
          error.code === 11000 &&
          error.keyValue?._id?.equals?.(doc._id)
        )
          return { status: false, data: null, message: 'Check the original draft.' };
        if (recover && error.code === 11000) {
          const saved = await recover();
          if (saved) return saved;
        }
        if (!conversionId || error.code !== 11000) throw error;
        const invoice = await collection.findOne(
          { _id: conversionId, ...wall, source_quote_id: doc.source_quote_id },
          { projection: { invoice_id: 1, source_quote_version: 1 } }
        );
        if (!invoice) throw error;
        if (invoice.source_quote_version !== doc.source_quote_version)
          return {
            status: false,
            data: null,
            message:
              'The quotation changed while its invoice was being prepared. Review the existing draft invoice.',
          };
        return {
          status: true,
          data: { id: String(invoice._id), invoice_id: invoice.invoice_id },
          message: 'Invoice saved',
        };
      }
      return {
        status: true,
        data: { id: String(inserted.insertedId), invoice_id: doc.invoice_id },
        message: 'Invoice saved',
      };
    } catch (error) {
      if (booking || (conversionId && [403, 409].includes(error.statusCode))) throw error;
      console.error('Error in InvoiceRepository.upsertInvoice:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * Quote -> invoice. The quote's lines, charges and discount become the
   * invoice's, at the quoted prices - the promise the quote made is what the
   * invoice bills. Terms are the shop's INVOICE terms (a quotation's "valid
   * till" wording has no place on a bill); everything else carries over.
   */
  async createFromQuote(quote, context = {}) {
    if (!quote || !Array.isArray(quote.items) || !quote.items.length) {
      return { status: false, data: null, message: 'This quote has no lines to invoice' };
    }
    const payload = {
      lines: quote.items.map((l) => ({
        kind: l.kind,
        item_id: l.item_id ? String(l.item_id) : '',
        item_name: l.item_name,
        description: l.description || '',
        barcode_id: l.barcode_id || '',
        qty: l.qty,
        unit_price: l.unit_price,
        discount: l.discount ? { type: l.discount.type, value: l.discount.value } : undefined,
        tax_name: l.tax_name || '',
        tax_value: l.tax_value || 0,
        tax_type: l.tax_type || '',
      })),
      charges: (quote.charges || []).map((c) => ({
        name: c.name,
        type: c.type,
        value: c.value,
        sign: c.sign,
      })),
      discount: quote.discount
        ? { type: quote.discount.type, value: quote.discount.value }
        : undefined,
      customer_id: quote.customer_id ? String(quote.customer_id) : '',
      customer_name: quote.customer_name || '',
      customer_phone: quote.customer_phone || '',
      customer_address: quote.customer_address || '',
      customer_gstin: quote.customer_gstin || '',
      customer_email: quote.customer_email || '',
      payment_method: quote.payment_method || '',
      bank_details: quote.bank_details || '',
      custom_blocks: quote.custom_blocks || [],
      layout: quote.layout || undefined,
      notes: quote.notes || '',
      counter_discount_note: quote.counter_discount_note,
      counter_units: quote.counter_units,
      tax_total: quote.tax_total,
      total: quote.total,
      source_quote_id: String(quote._id || ''),
      source_quote_version: quote.updated_date ? new Date(quote.updated_date).toISOString() : '',
      source_quote_number: quote.quote_id || '',
    };
    const hash = require('node:crypto')
      .createHash('sha256')
      .update('posnic:invoice-from-quote:' + quote._id)
      .digest('hex');
    return this.upsertInvoice(
      payload,
      '',
      {
        ...context,
        sourceQuoteMoney: {
          currencyCode: quote.currencyCode,
          currencyDigits: quote.currencyDigits,
        },
      },
      new ObjectId(hash.slice(0, 24))
    );
  }

  async listInvoices(params = {}, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      const filter = { ...wall, counter_removed: { $ne: true } };
      if (params.invoiceId) filter._id = new ObjectId(params.invoiceId);
      const today = await this._today(wall, context);
      if (params.customerId) {
        if (!ObjectId.isValid(String(params.customerId))) throw new Error('Invalid customer');
        filter.customer_id = {
          $in: [String(params.customerId), new ObjectId(String(params.customerId))],
        };
      }
      const status = String(params.status || '');
      if (STATUSES.includes(status)) {
        filter.status = status;
      } else if (status === 'overdue') {
        /* the read-time fact, as a query: owed and past due */
        filter.status = { $in: OWED };
        filter.due_date = { $lt: today };
      } else if (status === 'due_today') {
        // Legacy default dates can carry a time within the stored calendar day.
        const tomorrow = new Date(today);
        tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
        filter.status = { $in: OWED };
        filter.due_date = { $gte: today, $lt: tomorrow };
      } else if (status === 'owed') {
        filter.status = { $in: OWED };
      }

      if (status === 'cancelled' && params.cancelledRange) {
        filter.cancelled_date = {
          $gte: params.cancelledRange.start_date,
          $lte: params.cancelledRange.end_date,
        };
      }
      const term = String(params.search || '')
        .trim()
        .slice(0, 80);
      if (term) {
        const safe = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rx =
          String(params.exact) === 'true' ? new RegExp(`^${safe}$`, 'i') : new RegExp(safe, 'i');
        const field = String(params.field || 'all');
        if (field === 'invoice_id') filter.invoice_id = rx;
        else if (field === 'customer_name') filter.customer_name = rx;
        else filter.$or = [{ customer_name: rx }, { invoice_id: rx }];
      }

      /* Date range on created_date, same day-end rule as quotes: a date-only
         "to" includes its whole day; a precise instant is kept as sent. */
      const range = {};
      const rawFrom = params.from ? String(params.from) : '';
      const rawTo = params.to ? String(params.to) : '';
      const from = rawFrom ? new Date(rawFrom) : null;
      const to = rawTo ? new Date(rawTo) : null;
      if (from && !Number.isNaN(from.getTime())) range.$gte = from;
      if (to && !Number.isNaN(to.getTime())) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawTo.trim())) to.setHours(23, 59, 59, 999);
        range.$lte = to;
      }
      if (Object.keys(range).length) filter.created_date = range;

      const limit = Math.min(Math.max(Number(params.limit) || 100, 1), 200);
      let page = Math.max(Number(params.page) || 1, 1);
      const collection = await this.getCollection(this.collectionName);
      await this._ensureListIndex(collection);

      const SORTS = {
        counter_recent: { created_date: -1, _id: -1 },
        cancelled_recent: { cancelled_date: -1, _id: -1 },
        recent: { created_date: -1 },
        total_desc: { total: -1, _id: -1 },
        total_asc: { total: 1, _id: -1 },
        due_asc: { due_date: 1, _id: -1 },
        due_desc: { due_date: -1, _id: -1 },
        balance_desc: { balance: -1, _id: -1 },
      };
      const sort = SORTS[String(params.sort || '')] || { created_date: -1 };

      /* A text search skips the count on purpose (see quotes): one extra row
         answers "is there more" without a second regex pass. */
      const countable = !term;
      let total = null;
      let rows;
      if (countable) {
        total = await collection.countDocuments(filter);
        // Resolve navigation against the current filtered count, including
        // changes since the operator last viewed this list.
        if (context.pageNavigation === 'last' || context.pageNavigation === 'bounded') {
          const last = Math.max(1, Math.ceil(total / limit));
          page = context.pageNavigation === 'last' ? last : Math.min(page, last);
        }
        rows = await collection
          .find(filter)
          .sort(sort)
          .skip((page - 1) * limit)
          .limit(limit)
          .toArray();
      } else {
        rows = await collection
          .find(filter)
          .sort(sort)
          .skip((page - 1) * limit)
          .limit(limit + 1)
          .toArray();
      }
      const hasMore = countable ? page * limit < total : rows.length > limit;
      if (!countable && rows.length > limit) rows = rows.slice(0, limit);

      return {
        status: true,
        data: rows.map((r) => InvoiceRepository._decorate(r, today)),
        businessDate: today.toISOString().slice(0, 10),
        meta: {
          total,
          page,
          limit,
          hasMore,
          pages: total === null ? null : Math.max(1, Math.ceil(total / limit)),
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in InvoiceRepository.listInvoices:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /* What the shop is owed, for the list's header strip: count and sum of
     every owed invoice, and of the overdue subset. Two cheap aggregations
     down the list index. */
  async summary(context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      const collection = await this.getCollection(this.collectionName);
      const today = await this._today(wall, context);
      const overdue = {
        $and: [{ $eq: [{ $type: '$due_date' }, 'date'] }, { $lt: ['$due_date', today] }],
      };
      const rows = await collection
        .aggregate([
          { $match: { ...wall, status: { $in: OWED } } },
          {
            $group: {
              _id: null,
              owed_count: { $sum: 1 },
              owed_total: { $sum: { $ifNull: ['$balance', '$total'] } },
              overdue_count: {
                $sum: { $cond: [overdue, 1, 0] },
              },
              overdue_total: {
                $sum: {
                  $cond: [overdue, { $ifNull: ['$balance', '$total'] }, 0],
                },
              },
            },
          },
        ])
        .toArray();
      const s = rows[0] || {};
      return {
        status: true,
        data: {
          owed_count: s.owed_count || 0,
          owed_total: docMath.round2(s.owed_total || 0),
          overdue_count: s.overdue_count || 0,
          overdue_total: docMath.round2(s.overdue_total || 0),
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in InvoiceRepository.summary:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getInvoice(id, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const collection = await this.getCollection(this.collectionName);
      const doc = await collection.findOne({
        _id: new ObjectId(String(id)),
        ...wall,
        counter_removed: { $ne: true },
      });
      if (!doc) return { status: false, data: null, message: 'Invoice not found' };
      const today =
        OWED.includes(doc.status) && doc.due_date ? await this._today(wall, context) : undefined;
      return { status: true, data: InvoiceRepository._decorate(doc, today), message: 'success' };
    } catch (error) {
      console.error('Error in InvoiceRepository.getInvoice:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async bookedSales(id, context) {
    const wall = this._wall(context);
    if (!wall?.license) throw new Error('Shop and outlet are required for invoice booking');
    const sales = await this.getCollection('sales');
    return sales
      .find(
        {
          ...wall,
          source_invoice_id: { $in: [new ObjectId(String(id)), String(id)] },
          sale_process: { $ne: 'Hold' },
        },
        { projection: { sales_id: 1 } }
      )
      .limit(2)
      .toArray();
  }

  async beginIssue(invoice, context, { reviewed = false } = {}) {
    const wall = this._wall(context);
    if (!wall?.license) return null;
    const collection = await this.getCollection(this.collectionName);
    const attempt = new ObjectId();
    const result = await collection.updateOne(
      {
        ...wall,
        _id: invoice._id,
        status: 'draft',
        sale_id: null,
        updated_date: invoice.updated_date || null,
        ...(reviewed ? { 'issue_attempts.0': { $exists: false } } : {}),
      },
      { $push: { issue_attempts: attempt } }
    );
    return result.matchedCount ? attempt : null;
  }

  async releaseIssue(invoice, attempt, context) {
    const wall = this._wall(context);
    if (!wall?.license) return;
    const collection = await this.getCollection(this.collectionName);
    // A declined submission releases only its own attempt. Other tills may still be booking.
    const remaining = { $setDifference: ['$issue_attempts', [attempt]] };
    await collection.updateOne(
      { ...wall, _id: invoice._id, status: 'draft', issue_attempts: attempt },
      [
        {
          $set: {
            issue_attempts: { $cond: [{ $gt: [{ $size: remaining }, 0] }, remaining, '$$REMOVE'] },
          },
        },
      ]
    );
  }

  /*
   * The mirror. A snapshot of the sale's payment state (built by
   * services/invoice-sync from the sale document) becomes the invoice's
   * status and balance. Replay-safe: the same snapshot twice is the same
   * document. A cancelled invoice is left alone - the sale that reached it
   * is somebody else's problem to explain, and silently un-cancelling a
   * document a customer was told is void would be worse.
   */
  async applySaleSnapshot(id, snapshot = {}, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const saleId =
        snapshot.sale_id && ObjectId.isValid(String(snapshot.sale_id))
          ? new ObjectId(String(snapshot.sale_id))
          : null;
      if (!saleId) return { status: false, data: null, message: 'A sale id is required' };

      const collection = await this.getCollection(this.collectionName);
      const doc = await collection.findOne({ _id: new ObjectId(String(id)), ...wall });
      if (!doc) return { status: false, data: null, message: 'Invoice not found' };
      if (doc.status === 'cancelled') {
        return { status: false, data: null, message: 'This invoice was cancelled' };
      }
      /* One invoice, one sale. A different sale arriving is refused, not
         merged - two tills booking the same invoice is a mistake to surface. */
      if (doc.sale_id && String(doc.sale_id) !== String(saleId)) {
        return {
          status: false,
          data: null,
          message: 'This invoice was already recorded as sale ' + (doc.sale_number || ''),
        };
      }

      /* What is owed is what the SALE says - a shop with round-off on books
         210 for a 209.85 document, and the customer pays the sale's figure.
         The printed total stays the document's own; sale_total is kept beside
         it so the sheet can show both when they differ. */
      const saleTotal = docMath.round2(
        Number.isFinite(Number(snapshot.total)) && Number(snapshot.total) > 0
          ? Number(snapshot.total)
          : Number(doc.total) || 0
      );
      const paid = Math.max(
        0,
        Math.min(saleTotal, docMath.round2(Number(snapshot.paid_amount) || 0))
      );
      const balance = docMath.round2(Math.max(0, saleTotal - paid));
      const status = balance <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
      const now = new Date();
      const set = {
        status,
        sale_id: saleId,
        sale_number: String(snapshot.sale_number || doc.sale_number || '').slice(0, 40),
        sale_total: saleTotal,
        paid_amount: paid,
        balance,
        sale_payment_status: String(snapshot.payment_status || '').slice(0, 20),
        payment_revision: snapshot.payment_revision || 0,
        synced_date: now,
        updated_date: now,
      };
      if (!doc.sale_id) set.issued_date = now;
      if (status === 'paid' && !doc.paid_date) set.paid_date = now;
      if (status !== 'paid' && doc.paid_date) set.paid_date = null;
      const result = await collection.updateOne(
        {
          _id: doc._id,
          ...wall,
          status: { $ne: 'cancelled' },
          sale_id: doc.sale_id || null,
          $or: [{ payment_revision: null }, { payment_revision: { $lte: set.payment_revision } }],
        },
        { $set: set, $unset: { issue_attempts: '' } }
      );
      if (!result.matchedCount) {
        const newer = await collection.findOne({
          _id: doc._id,
          ...wall,
          sale_id: saleId,
          status: { $ne: 'cancelled' },
          payment_revision: { $gt: set.payment_revision },
        });
        if (newer)
          return {
            status: true,
            message: 'Invoice already reflects a newer payment',
            data: {
              id: String(newer._id),
              status: newer.status,
              paid_amount: newer.paid_amount,
              balance: newer.balance,
            },
          };
        return {
          status: false,
          data: null,
          message: 'Invoice changed before its sale could be synchronized',
        };
      }
      return {
        status: true,
        data: { id: String(doc._id), status, paid_amount: paid, balance },
        message: 'Invoice ' + status,
      };
    } catch (error) {
      console.error('Error in InvoiceRepository.applySaleSnapshot:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * The one transition that needs no sale: cancel, while the document is a
   * draft. Once issued, stock and tax have moved and a customer may hold the
   * paper - the reversal is a return on the sale (a credit note is the
   * follow-up), never a word written over a record that says otherwise.
   */
  async transition(id, action, data = {}, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const collection = await this.getCollection(this.collectionName);
      const doc = await collection.findOne({ _id: new ObjectId(String(id)), ...wall });
      if (!doc) return { status: false, data: null, message: 'Invoice not found' };

      if (action === 'cancel') {
        if (doc.issue_attempts?.length) {
          return {
            status: false,
            data: null,
            message: 'This invoice is being issued. Refresh to see the sale before making changes.',
          };
        }
        if (doc.status === 'cancelled') {
          return { status: false, data: null, message: 'This invoice is already cancelled' };
        }
        if (doc.status !== 'draft') {
          return {
            status: false,
            data: null,
            message:
              'This invoice has been issued - reverse it with a return on sale ' +
              (doc.sale_number || '') +
              ' instead',
          };
        }
        if ((await this.bookedSales(id, context)).length) {
          return {
            status: false,
            data: null,
            message: 'A sale already exists for this invoice. Use Issue to refresh its status.',
          };
        }
        const result = await collection.updateOne(
          {
            _id: doc._id,
            ...wall,
            status: 'draft',
            sale_id: null,
            'issue_attempts.0': { $exists: false },
          },
          {
            $set: {
              status: 'cancelled',
              cancelled_date: new Date(),
              cancelled_by: context.userId || null,
              cancel_reason: String(data.reason || '')
                .trim()
                .slice(0, 200),
              updated_date: new Date(),
            },
          }
        );
        if (!result.matchedCount) {
          return {
            status: false,
            data: null,
            message: 'The invoice changed. Refresh to see its current status.',
          };
        }
        return { status: true, data: { id: String(doc._id) }, message: 'Invoice cancelled' };
      }

      return { status: false, data: null, message: 'Unknown action' };
    } catch (error) {
      console.error('Error in InvoiceRepository.transition:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * The document's own memory of a payment recorded against it: who, when,
   * how, which reference. The MONEY lives on the sale; this is the note on
   * the paper. Appended, never totalled - the balance comes from the sale.
   *
   * This method was lost once, between two edits of the block above it, and
   * the mirror's own tests did not notice because they mock this class. The
   * contract test in invoice.repository.test.js now reads the callers.
   */
  async recordPayment(id, entry = {}, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const collection = await this.getCollection(this.collectionName);
      const result = await collection.updateOne(
        {
          _id: new ObjectId(String(id)),
          ...wall,
          ...(entry.request_id ? { 'payments.request_id': { $ne: entry.request_id } } : {}),
        },
        {
          $push: {
            payments: {
              ...(entry.request_id ? { request_id: entry.request_id } : {}),
              amount: docMath.round2(Number(entry.amount) || 0),
              method: String(entry.method || '').slice(0, 40),
              reference: String(entry.reference || '').slice(0, 80),
              note: String(entry.note || '').slice(0, 200),
              date: entry.date instanceof Date ? entry.date : new Date(),
              by: String(entry.by || context.userName || '').slice(0, 80),
            },
          },
          $set: { updated_date: new Date() },
        }
      );
      if (
        !result.matchedCount &&
        entry.request_id &&
        (await collection.findOne(
          { _id: new ObjectId(String(id)), ...wall, 'payments.request_id': entry.request_id },
          { projection: { _id: 1 } }
        ))
      )
        return { status: true, message: 'Payment already noted' };
      if (!result.matchedCount) return { status: false, data: null, message: 'Invoice not found' };
      return { status: true, data: { id: String(id) }, message: 'Payment noted' };
    } catch (error) {
      console.error('Error in InvoiceRepository.recordPayment:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /* Share metadata: which S3 object currently represents this invoice, and
     when it first left the shop. Sharing changes no status - a shared draft
     is a proforma, a shared issued invoice is a bill - so `sent_date` is
     a fact on the record, not a state of it. */
  async recordShare(id, share, context) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const collection = await this.getCollection(this.collectionName);
      const result = await collection.updateOne(
        { _id: new ObjectId(String(id)), ...wall },
        {
          $set: {
            share: {
              key: String(share.key || ''),
              url: String(share.url || ''),
              rev: Number(share.rev) || 1,
              at: new Date(),
            },
            updated_date: new Date(),
          },
        }
      );
      if (!result.matchedCount) return { status: false, data: null, message: 'Invoice not found' };
      await collection.updateOne(
        { _id: new ObjectId(String(id)), ...wall, sent_date: { $exists: false } },
        { $set: { sent_date: new Date() } }
      );
      return { status: true, data: { rev: Number(share.rev) || 1 }, message: 'Share recorded' };
    } catch (error) {
      console.error('Error in InvoiceRepository.recordShare:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /* Delete: drafts only - an issued invoice has a sale behind it. */
  async deleteInvoice(id, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const collection = await this.getCollection(this.collectionName);
      if ((await this.bookedSales(id, context)).length) {
        return {
          status: false,
          data: null,
          message: 'A sale already exists for this invoice. Use Issue to refresh its status.',
        };
      }
      const editable = {
        _id: new ObjectId(String(id)),
        ...wall,
        'issue_attempts.0': { $exists: false },
        status: { $in: EDITABLE },
      };
      // Keep the scoped request id occupied even during an in-flight retry.
      // Erase all invoice content. Unkeyed drafts still use hard delete.
      const removed = await collection.updateOne(
        {
          ...editable,
          $or: [{ counter_revision: { $exists: true } }, { classic_revision: { $exists: true } }],
        },
        [{ $project: { _id: 1, branch_id: 1, license: 1, counter_removed: { $literal: true } } }]
      );
      if (removed.modifiedCount)
        return { status: true, data: { id: String(id) }, message: 'Invoice deleted' };
      const result = await collection.deleteOne({
        ...editable,
        counter_revision: { $exists: false },
        classic_revision: { $exists: false },
      });
      if (!result.deletedCount) {
        return {
          status: false,
          data: null,
          message: 'Only a draft can be deleted - an issued invoice is reversed on its sale',
        };
      }
      return { status: true, data: { id: String(id) }, message: 'Invoice deleted' };
    } catch (error) {
      console.error('Error in InvoiceRepository.deleteInvoice:', error);
      return { status: false, data: null, message: error.message };
    }
  }
}

module.exports = InvoiceRepository;
module.exports.BOOKED = BOOKED;
