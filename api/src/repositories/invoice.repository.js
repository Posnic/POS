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
 * Draft creation reserves a local invoice number and writes the invoice.
 * The shop's defaults come from `branches`. No draft operation writes a
 * payment, stock movement or sale.
 *
 * Lifecycle:
 *   draft ──┬─ cancelled
 *           └─ (issue: the sale is booked) ─ unpaid ─ partial ─ paid
 * `overdue` is not a state; it is a fact about an ISSUED, still-owed invoice
 * past its due date, computed at read time so it can never go stale. A
 * proforma is not a receivable, so a draft is never overdue.
 */

const BaseModel = require('../models/base.model');
const fingerprint = require('../utils/order-request-fingerprint');
const { ObjectId } = require('mongodb');
const { ensureIndexOnce } = require('../db/ensure-index');
const docMath = require('../services/document-math');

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

  // A due date is a calendar label. Store it at UTC midnight and compare
  // against the branch's current calendar label, including DST changes.
  static calendarDay(branch, at = Date.now()) {
    const moment = require('moment-timezone');
    const { branchTimezone, DEFAULT_TIMEZONE } = require('../utils/date-preference');
    const zone = branchTimezone(branch);
    const local = moment.tz(at, moment.tz.zone(zone) ? zone : DEFAULT_TIMEZONE);
    return new Date(Date.UTC(local.year(), local.month(), local.date()));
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
  async _nextInvoiceId(collection, wall, prefix) {
    return require('../services/document-number').nextDocumentNumber(
      await this.getCollection('counters'),
      collection,
      wall,
      'invoice_id',
      prefix
    );
  }

  /* The list index - same reasoning as quote_list_by_branch: the wall plus
     the sort, so listing is a walk and not a scan, per DATABASE. */
  async _ensureListIndex(collection) {
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, created_date: -1, _id: -1 },
      { name: 'invoice_list_by_branch_id' }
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

  /* Overdue is a reading of the document, never a stored state. */
  static isOverdue(doc, now = new Date()) {
    if (!doc || doc.pending_receipt || !OWED.includes(doc.status)) return false;
    const due = doc.due_date ? new Date(doc.due_date) : null;
    return !!(due && !Number.isNaN(due.getTime()) && due < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }

  static _decorate(doc, now = new Date()) {
    if (!doc) return doc;
    return { ...doc, is_overdue: InvoiceRepository.isOverdue(doc, now) };
  }

  /* Create (id empty) or update - draft/sent only; a booked invoice's numbers
     belong to the sale that was recorded from it. */
  async upsertInvoice(data = {}, id = '', context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };

      const parsed = docMath.normalizeLines(data.lines || data.items, 'invoice');
      if (parsed.error) return { status: false, data: null, message: parsed.error };

      const money = docMath.computeTotals({
        lines: parsed.lines,
        charges: docMath.normalizeCharges(data.charges),
        discount: data.discount,
        clientTotal: data.total,
        clientTaxTotal: data.tax_total,
      });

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
      if (data.due_date && (!doc.due_date || (typeof data.due_date === 'string' &&
          data.due_date.slice(0, 10) !== doc.due_date.toISOString().slice(0, 10))))
        return { status: false, message: 'Enter a valid due date.' };
      if (wall.license) doc.license = wall.license;

      if (id) {
        if (!ObjectId.isValid(String(id))) {
          return { status: false, data: null, message: 'Invalid invoice id' };
        }
        if (await this.hasBooking(id, context))
          return { status: false, message: 'Check invoice status before trying to issue again.' };
        /* An edit keeps the balance honest: nothing is owed on a draft, so
           the balance IS the total until a sale says otherwise. */
        doc.balance = money.total;
        doc.paid_amount = 0;
        const reviewed = docMath.dateOrNull(data.reviewedAt);
        if (reviewed) {
          doc.updated_date = new Date(Math.max(now.getTime(), reviewed.getTime() + 1));
          // A full Classic form save reconstructs normalized lines. Only carry
          // forward a server-recorded override for the same product and price.
          const prior = await collection.findOne({
            _id: new ObjectId(String(id)), ...wall, updated_date: reviewed,
            status: 'draft', issue_pending: null, sale_id: null, 'items.counter_price_override': true,
          }, { projection: { items: 1 } });
          const pending = (prior?.items || []).filter(line => line.counter_price_override && line.item_id);
          for (const line of doc.items) {
            const index = pending.findIndex(old => String(old.item_id) === String(line.item_id) &&
              old.unit_price === line.unit_price);
            if (index < 0) continue;
            pending.splice(index, 1);
            line.counter_price_override = true;
          }
        }
        const result = await collection.updateOne(
          { _id: new ObjectId(String(id)), ...wall, status: { $in: EDITABLE }, sale_id: null,
            issue_pending: null, pending_receipt: null, paid_amount: { $in: [null, 0] }, updated_date: reviewed },
          { $set: doc }
        );
        if (!result.matchedCount) {
          const current = await collection.findOne(
            { _id: new ObjectId(String(id)), ...wall }, { projection: { status: 1, sale_id: 1 } }
          );
          if (current?.status === 'draft' && !current.sale_id)
            return { status: false, data: null, message: 'This draft changed. Reload the invoice before editing.' };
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
      // Keep an explicit blank on a reviewed quote. Older quotes that
      // never stored these fields still inherit the shop defaults.
      if (!doc.payment_method && !context.quoteHasMethod)
        doc.payment_method = String(defaults.quote_default_payment_method || '')
          .trim()
          .slice(0, 60);
      if (!doc.bank_details && !context.quoteHasBank)
        doc.bank_details = String(defaults.quote_default_bank_details || '')
          .trim()
          .slice(0, 500);
      if (!doc.terms)
        doc.terms = String(defaults.invoice_terms || '')
          .trim()
          .slice(0, 1500);
      if (!doc.due_date) {
        const days = InvoiceRepository._dueDaysOf(defaults);
        doc.due_date = InvoiceRepository.calendarDay(defaults, now.getTime());
        doc.due_date.setUTCDate(doc.due_date.getUTCDate() + days);
      }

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
      // Mongo's unique _id protects concurrent retries of the same stored
      // quote, even on standalone tills without multi-document transactions.
      // Only createFromQuote supplies the server-side snapshot.
      if (context.quoteRevision) {
        doc._id = new ObjectId(context.quoteRevision.slice(0, 24));
        const prior = await collection.findOne({ ...wall, source_quote_id: doc.source_quote_id });
        if (prior) return this._resumeDraft(prior, doc);
      }
      // Only the server can supply the scoped cart submission identity.
      if (context.cartInvoiceId instanceof ObjectId) doc._id = context.cartInvoiceId;
      doc.invoice_id = await this._nextInvoiceId(
        collection,
        wall,
        InvoiceRepository._prefixOf(defaults)
      );
      let inserted;
      try {
        inserted = await collection.insertOne(doc);
      } catch (error) {
        if (!context.quoteRevision) throw error;
        const saved = await collection.findOne({ ...wall, _id: doc._id });
        if (!saved) throw error;
        return this._resumeDraft(saved, doc);
      }
      return {
        status: true,
        data: { id: String(inserted.insertedId), invoice_id: doc.invoice_id },
        message: 'Invoice saved',
      };
    } catch (error) {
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
  static quoteRevision(quote) {
    return fingerprint({ quotation: JSON.parse(JSON.stringify(quote)) });
  }

  _resumeDraft(saved, doc) {
    if (
      !doc._id.equals(saved._id) ||
      !doc.source_quote_id.equals(saved.source_quote_id) ||
      saved.status !== 'draft' || saved.issue_pending ||
      saved.updated_date?.getTime() !== saved.created_date?.getTime() ||
      saved.total !== doc.total
    ) {
      return { status: false, message: 'Review the existing invoice before converting this quote.' };
    }
    return {
      status: true,
      data: { id: String(saved._id), invoice_id: saved.invoice_id, existing: true },
    };
  }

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
      tax_total: quote.tax_total,
      total: quote.total,
      source_quote_id: String(quote._id || ''),
      source_quote_number: quote.quote_id || '',
    };
    return this.upsertInvoice(payload, '', {
      ...context,
      quoteRevision: InvoiceRepository.quoteRevision(quote),
      quoteHasMethod: typeof quote.payment_method === 'string',
      quoteHasBank: typeof quote.bank_details === 'string',
    });
  }

  // Retained lines are identified by original position. Only server-priced
  // catalogue products may be appended. A retry can observe the result even
  // after the catalogue changes, without reapplying positional removals.
  async editLines(id, data, context) {
    const wall = this._wall(context);
    const reviewed = docMath.dateOrNull(data.reviewedAt);
    const conflict = { status: false, code: 409 };
    const invalid = { status: false, code: 422 };
    if (!wall || !ObjectId.isValid(id) || !reviewed) return conflict;
    const collection = await this.getCollection(this.collectionName);
    const filter = { _id: new ObjectId(id), ...wall, ...context.invoiceVisibility,
      status: 'draft', issue_pending: null, sale_id: null, pending_receipt: null, paid_amount: 0 };
    const doc = await collection.findOne(filter);
    if (!doc || await this.hasBooking(id, context)) return conflict;
    const changeBuyer = Object.hasOwn(data, 'buyerId');
    const rows = changeBuyer ? doc.items.map(item => ({ qty: item.qty, description: item.description || '' })) : data.lines;
    if (!Array.isArray(rows) || !rows.length) return invalid;
    const revisionOf = fields => fingerprint({ id, rows, ...(changeBuyer ? { buyerId: data.buyerId } : {}), adjustments: data.adjustments, invoiceDiscount: data.invoiceDiscount, fields: JSON.parse(JSON.stringify(fields)) });
    if (doc.updated_date?.getTime() !== reviewed.getTime()) {
      const keys = ['items', 'subtotal', 'tax_total', 'discount', 'charges', 'charges_total', 'total', 'balance'];
      if (changeBuyer) keys.push('customer_id', 'customer_name', 'customer_phone', 'customer_email', 'customer_address', 'customer_gstin');
      const current = Object.fromEntries(keys.map(key => [key, doc[key]]));
      return data.confirm === revisionOf(current) ? { status: true } : conflict;
    }
    const keep = rows.slice(0, doc.items.length);
    const additions = rows.slice(doc.items.length);
    const retained = keep.filter(row => row?.remove !== true);
    if (keep.length !== doc.items.length || keep.some(row => !row || row.product !== undefined) ||
        (!retained.length && !additions.length) ||
        (additions.length && retained.length + additions.length > 100) ||
        additions.some(row => !row || row.remove !== undefined || (row.custom !== undefined
          ? row.product !== undefined : typeof row.product !== 'string' || !/^[a-f0-9]{24}$/.test(row.product))) ||
        [...retained, ...additions].some(row => !row || !Number.isFinite(row.qty) || row.qty <= 0 ||
          !Number.isSafeInteger(Math.round(row.qty * 1000)) || Math.round(row.qty * 1000) / 1000 !== row.qty ||
          typeof row.description !== 'string' || row.description.length > 500)) return invalid;
    // Older cart drafts may have a total or tax supplied outside the
    // document lines. Never erase that adjustment during an item edit.
    const calculate = lines => docMath.computeTotals({
      lines, charges: docMath.normalizeCharges(doc.charges), discount: doc.discount,
    });
    const original = docMath.normalizeLines(doc.items, 'invoice').lines;
    if (!original || original.length !== doc.items.length) return invalid;
    const previous = calculate(original);
    if (previous.total !== doc.total || previous.tax_total !== doc.tax_total ||
        previous.charges.length !== (doc.charges || []).length) return { status: false, code: 412 };
    const proposed = doc.items.flatMap((item, i) => keep[i].remove === true ? [] : [{
      ...item, qty: keep[i].qty, description: keep[i].description.trim(),
    }]);
    let buyer;
    if (changeBuyer) {
      if (!context.resolveBuyer || !context.creditAllowed || String(doc.customer_id) === data.buyerId) return invalid;
      buyer = await context.resolveBuyer(data.buyerId);
      if (!buyer) return { status: false, code: 404 };
      // Replace catalogue price decisions as a group. Never transfer an
      // override or an account-specific product discount to another buyer.
      const catalogue = proposed.filter(line => line.item_id && line.kind !== 'custom');
      const inputs = catalogue.map(line => ({ product: String(line.item_id), qty: line.qty }));
      const priced = inputs.length ? await context.priceAdditions(inputs, buyer.customer_id) : [];
      if (!priced || priced.length !== inputs.length) return { status: false, code: 424 };
      for (const [index, line] of catalogue.entries()) {
        const next = priced[index];
        if (String(next.item_id) !== String(line.item_id) || next.qty !== line.qty) return invalid;
        Object.assign(line, next, { description: line.description, barcode_id: line.barcode_id || '' });
        delete line.counter_price_override;
      }
    }
    if (additions.length) {
      const ids = new Set(proposed.map(line => String(line.item_id)));
      const catalogue = additions.filter(row => row.product);
      for (const row of catalogue) {
        if (ids.has(row.product)) return invalid;
        ids.add(row.product);
      }
      const priced = catalogue.length ? await context.priceAdditions(catalogue, doc.customer_id) : [];
      if (!priced) return { status: false, code: 424 };
      if (priced.length !== catalogue.length) return invalid;
      let next = 0;
      for (const row of additions) {
        const source = row.product ? priced[next++] : { kind: 'custom', item_id: null, barcode_id: '' };
        proposed.push({ ...source, description: row.description.trim(), qty: row.qty });
      }
    }
    const denied = { status: false, code: 403 };
    const cents = value => Number.isFinite(value) && value >= 0 &&
      Number.isSafeInteger(Math.round(value * 100)) && Math.round(value * 100) / 100 === value;
    const validDiscount = value => value === null || (value && ['amount', 'percent'].includes(value.type) &&
      cents(value.value) && (value.type !== 'percent' || value.value <= 100));
    const edits = [...retained, ...additions];
    let taxes;
    for (const [i, line] of proposed.entries()) {
      const { price, lineDiscount, custom } = edits[i];
      if (custom !== undefined) {
        if (!context.editCustom) return denied;
        if (line.kind !== 'custom' || line.item_id || typeof custom?.name !== 'string' ||
            !custom.name.trim() || custom.name.trim().length > 200 || !cents(custom.price) ||
            custom.price <= 0 || custom.price > 1000000 || !['inclusive', 'exclusive'].includes(custom.mode))
          return invalid;
        let rate = 0, name = '';
        if (custom.tax !== '') {
          taxes ??= await context.invoiceTaxes();
          const current = taxes.find(tax => tax.id === custom.tax);
          if (!current || current.rate !== custom.rate || current.name !== custom.taxName)
            return { status: false, code: 409 };
          rate = current.rate;
          name = current.name;
        }
        Object.assign(line, { item_name: custom.name.trim(), unit_price: custom.price,
          tax_name: name, tax_value: rate, tax_type: rate ? custom.mode : '' });
      }
      if (price !== undefined && price !== line.unit_price) {
        if (!context.editPrices) return denied;
        if (!line.item_id || line.kind !== 'item' || !cents(price) || price <= 0 || price > 1000000) return invalid;
        line.unit_price = price;
        line.counter_price_override = true;
      }
      if (lineDiscount !== undefined) {
        if (!context.editDiscounts) return denied;
        if (!validDiscount(lineDiscount)) return invalid;
        line.discount = lineDiscount;
      }
      if (line.discount?.type === 'amount' && line.discount.value > docMath.round2(line.unit_price * line.qty))
        return invalid;
    }
    const overrides = proposed.filter(line => line.counter_price_override === true);
    if (overrides.length) {
      if (!context.editPrices) return denied;
      if (!await context.checkPrices(overrides, doc.customer_id)) return { status: false, code: 406 };
    }
    const { lines } = docMath.normalizeLines(proposed, 'invoice');
    if (!lines || lines.length !== proposed.length ||
        lines.some(line => !Number.isSafeInteger(Math.round(line.line_total * 100)))) return invalid;
    if (data.invoiceDiscount !== undefined) {
      if (!context.editDiscounts) return denied;
      if (!validDiscount(data.invoiceDiscount)) return invalid;
      doc.discount = data.invoiceDiscount;
    }
    if (data.adjustments !== undefined) {
      if (!context.editCharges) return denied;
      const charges = data.adjustments;
      if (!Array.isArray(charges) || charges.length > 20 || charges.some(c =>
        typeof c?.name !== 'string' || !c.name.trim() || c.name.trim().length > 60 ||
        ![1, -1].includes(c.sign) || !['amount', 'percent'].includes(c.type) ||
        !cents(c.value) || !c.value || (c.type === 'percent' && c.value > 100))) return invalid;
      if (!context.editDiscounts && [...charges, ...(doc.charges || [])].some(c => c.sign < 0)) return denied;
      doc.charges = charges;
    }
    const money = calculate(lines);
    const deductions = money.charges.reduce((sum, c) => sum + (c.sign === -1 ? c.computed : 0), 0);
    if (docMath.round2(deductions + (money.discount?.computed || 0)) > money.subtotal ||
        (data.adjustments !== undefined && money.charges.some(c => !c.computed))) return invalid;
    if (doc.discount?.type === 'amount' && doc.discount.value > money.subtotal) return invalid;
    if (!Number.isSafeInteger(Math.round(money.total * 100)) || money.total <= 0) return invalid;
    const items = lines.map((line, i) => ({ ...proposed[i], discount: line.discount,
      line_total: line.line_total, tax_amount: line.tax_amount }));
    const fields = { items, ...money, balance: money.total, ...buyer };
    const revision = revisionOf(fields);
    if (data.confirm !== null && data.confirm !== revision) return additions.length || changeBuyer ? { status: false, code: 428 } : conflict;
    if (!context.allowLines(fields)) return { status: false, code: 403 };
    if (changeBuyer && !await context.creditAllowed(buyer.customer_id, money.total))
      return { status: false, code: 402 };
    if (data.confirm === null) return { status: true, preview: {
      ...(changeBuyer ? { buyer } : {}),
      revision, total: money.total, tax: money.tax_total, discount: money.discount?.computed || 0,
      charges: money.charges.map(c => ({ name: c.name, amount: c.computed * c.sign })),
      lines: items.map(line => ({ name: line.item_name, price: line.unit_price, tax: line.tax_amount, taxType: line.tax_type, total: line.line_total, discount: line.discount?.computed || 0 })),
    } };
    const result = await collection.updateOne({ ...filter, updated_date: reviewed }, {
      $set: { ...fields, updated_by: context.userName, updated_date: new Date(Math.max(Date.now(), reviewed.getTime() + 1)) },
    });
    return result.matchedCount ? { status: true } : conflict;
  }

  // A details edit never replaces line prices, totals, layout or sale links.
  async editDetails(id, data, context) {
    const wall = this._wall(context);
    const reviewed = docMath.dateOrNull(data.reviewedAt);
    const conflict = { status: false, code: 409 };
    if (!wall || !ObjectId.isValid(id) || !reviewed) return conflict;
    const due = docMath.dateOrNull(data.due_date);
    if (data.due_date !== '' && (!due || due.toISOString().slice(0, 10) !== data.due_date))
      return { status: false, code: 422 };
    const fields = { due_date: due };
    // Contact overrides belong to this document. Account identity and tax
    // registration cannot be changed through the details editor.
    for (const [key, limit] of [['customer_email', 120], ['customer_phone', 60], ['customer_address', 300]]) {
      if (!Object.hasOwn(data, key)) continue;
      if (typeof data[key] !== 'string' || data[key].length > limit) return { status: false, code: 422 };
      const value = data[key].trim();
      if ((key === 'customer_email' && value && !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(value)) ||
          (key === 'customer_phone' && value && (!/\p{Nd}/u.test(value) || /[\r\n]/.test(value))))
        return { status: false, code: 422 };
      fields[key] = value;
    }
    for (const [key, limit] of [['reference', 60], ['terms', 1500], ['notes', 2000]]) {
      if (typeof data[key] !== 'string' || data[key].length > limit) return { status: false, code: 422 };
      fields[key] = data[key].trim();
    }
    const collection = await this.getCollection(this.collectionName);
    const filter = { _id: new ObjectId(id), ...wall, ...context.invoiceVisibility,
      status: 'draft', issue_pending: null, sale_id: null, pending_receipt: null, paid_amount: { $in: [null, 0] } };
    if (await this.hasBooking(id, context)) return conflict;
    const result = await collection.updateOne({ ...filter, updated_date: reviewed }, {
      $set: { ...fields, updated_by: context.userName, updated_date: new Date(Math.max(Date.now(), reviewed.getTime() + 1)) },
    });
    if (result.matchedCount) return { status: true };
    // A retry after a lost reply can acknowledge the same values, never
    // overwrite a later edit or report success on a booked invoice.
    return await collection.findOne({ ...filter, ...fields }, { projection: { _id: 1 } })
      ? { status: true } : conflict;
  }

  async listInvoices(params = {}, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      const filter = { ...wall, ...context.invoiceVisibility };
      const now = InvoiceRepository.calendarDay(await this._defaults(wall));
      if (params.customerId) {
        if (!ObjectId.isValid(String(params.customerId))) throw new Error('Invalid customer');
        filter.customer_id = {
          $in: [String(params.customerId), new ObjectId(String(params.customerId))],
        };
      }
      const status = String(params.status || '');
      if (status === 'collecting') {
        filter.pending_receipt = { $ne: null };
      } else if (status === 'pending') {
        filter.issue_pending = { $ne: null };
      } else if (STATUSES.includes(status)) {
        filter.status = status;
        if (status === 'draft' && context.invoiceSummary) filter.issue_pending = null;
      } else if (status === 'overdue') {
        /* the read-time fact, as a query: owed and past due */
        filter.status = { $in: OWED };
        filter.due_date = { $lt: now };
      } else if (status === 'owed') {
        filter.status = { $in: OWED };
      }

      if (filter.status && status !== 'draft') filter.pending_receipt = null;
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
      const page = Math.max(Number(params.page) || 1, 1);
      const collection = await this.getCollection(this.collectionName);
      await this._ensureListIndex(collection);

      const SORTS = {
        recent: { created_date: -1, _id: -1 },
        total_desc: { total: -1, _id: -1 },
        total_asc: { total: 1, _id: -1 },
        due_asc: { due_date: 1, _id: -1 },
        due_desc: { due_date: -1, _id: -1 },
        balance_desc: { outstanding: -1, _id: -1 },
      };
      const sort = Object.hasOwn(SORTS, params.sort) ? SORTS[params.sort] : SORTS.recent;

      /* A text search skips the count on purpose (see quotes): one extra row
         answers "is there more" without a second regex pass. */
      const countable = !term;
      let total = null;
      const totals = context.invoiceSummary ? await this.summary(context, filter, now) : null;
      if (totals && !totals.status) return totals;
      if (countable) total = await collection.countDocuments(filter);
      const projection = context.invoiceSummary ? {
        invoice_id: 1, status: 1, total: 1, balance: 1, due_date: 1, created_date: 1, issue_pending: 1, 'pending_receipt._id': 1,
        ...(context.includeBuyer ? { customer_name: 1 } : {}),
      } : undefined;
      const size = countable ? limit : limit + 1;
      const skip = (page - 1) * limit;
      // A draft stores its face value in balance but is not a receivable.
      let rows = sort === SORTS.balance_desc
        ? await collection.aggregate([
          { $match: filter },
          { $addFields: { outstanding: {
            $cond: [{ $and: [{ $in: ['$status', OWED] }, { $eq: [{ $ifNull: ['$pending_receipt', null] }, null] }] }, { $ifNull: ['$balance', '$total'] }, 0],
          } } },
          { $sort: sort }, { $skip: skip }, { $limit: size },
          { $project: projection || { outstanding: 0 } },
        ]).toArray()
        : await collection.find(filter, { projection }).sort(sort).skip(skip).limit(size).toArray();
      const hasMore = countable ? page * limit < total : rows.length > limit;
      if (!countable && rows.length > limit) rows = rows.slice(0, limit);

      return {
        status: true,
        data: rows.map((r) => InvoiceRepository._decorate(r, now)),
        meta: {
          ...(totals ? { totals: totals.data } : {}),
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
  async summary(context = {}, selection = {}, cutoff) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      const collection = await this.getCollection(this.collectionName);
      const now = cutoff || InvoiceRepository.calendarDay(await this._defaults(wall));
      const overdue = { $and: [
        { $eq: [{ $type: '$due_date' }, 'date'] }, { $lt: ['$due_date', now] },
      ] };
      const rows = await collection
        .aggregate([
          { $match: { $and: [selection, { ...wall, ...context.invoiceVisibility, pending_receipt: null, status: { $in: OWED } }] } },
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
      const doc = await collection.findOne({ _id: new ObjectId(String(id)), ...wall, ...context.invoiceVisibility });
      if (!doc) return { status: false, data: null, message: 'Invoice not found' };
      const today = doc.due_date && OWED.includes(doc.status)
        ? InvoiceRepository.calendarDay(await this._defaults(wall)) : undefined;
      return { status: true, data: InvoiceRepository._decorate(doc, today), message: 'success' };
    } catch (error) {
      console.error('Error in InvoiceRepository.getInvoice:', error);
      return { status: false, unavailable: true, data: null, message: error.message };
    }
  }

  // A legacy sale can predate the issue reservation and still be waiting
  // for its invoice snapshot. Keep the draft intact for recovery.
  async hasBooking(id, context) {
    const wall = this._wall(context);
    if (!wall) return true;
    const sales = await this.getCollection('sales');
    return !!await sales.findOne({ ...wall, source_invoice_id: { $in: [new ObjectId(String(id)), String(id)] } }, { projection: { _id: 1 } });
  }

  // Reserve the future sale ID on the authoritative invoice before any
  // instant item or stock work. Never expire an uncertain booking on a timer.
  async reserveIssue(invoice, context) {
    const wall = this._wall(context);
    if (!wall) return { status: false, message: 'Branch ID not found' };
    const key = { ...wall, _id: invoice._id };
    const sales = await this.getCollection('sales');
    // Include older bookings that predate the reservation. A conflict needs
    // reconciliation, never a guess about which sale belongs to the buyer.
    const records = await sales.find(
      { ...wall, source_invoice_id: { $in: [invoice._id, String(invoice._id)] } },
      { projection: { _id: 1, sales_id: 1 } }
    ).limit(2).toArray();
    if (records.length > 1 ||
        (records.length && invoice.issue_pending && !records[0]._id.equals(invoice.issue_pending)))
      return { status: false, message: 'Check the sales linked to this invoice before continuing.' };
    if (records.length) return { status: true, existing: records[0] };
    const pending = { status: false, message: 'Check invoice status before trying to issue again.' };
    if (invoice.issue_pending || context.checkIssueOnly) return pending;
    const invoices = await this.getCollection(this.collectionName);
    const saleId = new ObjectId();
    const result = await invoices.updateOne(
      { ...key, status: 'draft', sale_id: null, issue_pending: null, pending_receipt: null,
        paid_amount: { $in: [null, 0] }, updated_date: invoice.updated_date ?? null },
      { $set: { issue_pending: saleId } }
    );
    return result.matchedCount ? { status: true, saleId } : pending;
  }

  async releaseIssue(invoice, saleId, context) {
    const wall = this._wall(context);
    if (!wall || !saleId) return;
    const invoices = await this.getCollection(this.collectionName);
    await invoices.updateOne(
      { ...wall, _id: invoice._id, status: 'draft', sale_id: null, issue_pending: saleId },
      { $unset: { issue_pending: '' } }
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
      const reviewed = context.reviewedInvoice;
      if (reviewed && (String(doc.sale_id) !== String(reviewed.sale_id) ||
          new Date(doc.updated_date ?? 0).getTime() !== new Date(reviewed.updated_date ?? 0).getTime() ||
          doc.status !== reviewed.status || doc.balance !== reviewed.balance ||
          doc.paid_amount !== reviewed.paid_amount || doc.pending_receipt || doc.issue_pending)) {
        return { status: false, message: 'Reload the invoice to check its sale.' };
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
      const now = new Date(Math.max(Date.now(), (new Date(doc.updated_date ?? 0).getTime() || 0) + 1));
      const set = {
        status,
        sale_id: saleId,
        sale_number: String(snapshot.sale_number || doc.sale_number || '').slice(0, 40),
        sale_total: saleTotal,
        paid_amount: paid,
        balance,
        sale_payment_status: String(snapshot.payment_status || '').slice(0, 20),
        synced_date: now,
        updated_date: now,
      };
      if (!doc.sale_id) set.issued_date = now;
      if (status === 'paid' && !doc.paid_date) set.paid_date = now;
      if (status !== 'paid' && doc.paid_date) set.paid_date = null;
      const result = await collection.updateOne(
        {
          _id: doc._id, ...wall, status: doc.status, updated_date: doc.updated_date ?? null,
          sale_id: doc.sale_id || null, issue_pending: { $in: [null, saleId] },
          'pending_receipt._id': context.receiptId || null,
          ...(reviewed ? { balance: doc.balance ?? null, paid_amount: doc.paid_amount ?? null } : {}),
        },
        { $set: set, $unset: { issue_pending: '' } }
      );
      if (!result.matchedCount) return { status: false, message: 'Reload the invoice to check its sale.' };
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
      const doc = await collection.findOne({ _id: new ObjectId(String(id)), ...wall, ...context.invoiceVisibility });
      if (!doc) return { status: false, data: null, message: 'Invoice not found' };

      if (action === 'cancel') {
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
        const changed = { status: false, data: null, message: 'Invoice changed. Reload before cancelling.' };
        if (data.reviewedAt && Date.parse(data.reviewedAt) !== doc.updated_date?.getTime())
          return changed;
        if (await this.hasBooking(id, context)) return changed;
        const result = await collection.updateOne(
          { _id: doc._id, ...wall, ...context.invoiceVisibility, status: 'draft', sale_id: null, issue_pending: null,
            pending_receipt: null, paid_amount: { $in: [null, 0] }, updated_date: doc.updated_date ?? null },
          {
            $set: {
              status: 'cancelled',
              cancelled_date: new Date(),
              updated_by: String(context.userName || ''),
              cancel_reason: String(data.reason || '')
                .trim()
                .slice(0, 200),
              updated_date: new Date(),
            },
          }
        );
        if (!result.matchedCount) return changed;
        return { status: true, data: { id: String(doc._id) }, message: 'Invoice cancelled' };
      }

      return { status: false, data: null, message: 'Unknown action' };
    } catch (error) {
      console.error('Error in InvoiceRepository.transition:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  // A pending receipt is local recovery state, never a remote instruction.
  // Keep the original amounts until the sale, ledger and note all agree.
  async reserveReceipt(invoice, command, context) {
    const wall = this._wall(context);
    if (!wall) return false;
    const collection = await this.getCollection(this.collectionName);
    const result = await collection.updateOne({
      _id: invoice._id, ...wall, sale_id: invoice.sale_id, status: invoice.status,
      updated_date: invoice.updated_date ?? null, balance: invoice.balance ?? null,
      pending_receipt: null, 'payments.request_id': { $ne: command.request_id },
    }, { $set: { pending_receipt: command } });
    return result.matchedCount === 1;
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
          _id: new ObjectId(String(id)), ...wall,
          ...(entry._id ? {
            'pending_receipt._id': entry._id, 'payments.request_id': { $ne: entry.request_id },
            sale_id: entry.sale_id, balance: entry.balance_after,
          } : {}),
        },
        {
          ...(entry._id ? { $unset: { pending_receipt: '' } } : {}),
          $push: {
            payments: {
              ...(entry._id ? { request_id: entry.request_id, balance_after: entry.balance_after } : {}),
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
  async recordShare(id, share, context, reviewed) {
    const wall = this._wall(context);
    if (!wall || !reviewed || String(reviewed._id) !== String(id) || !ObjectId.isValid(String(id))) {
      return { status: false, conflict: true };
    }
    // The upload can race a second till. Commit the pointer and first-share
    // time together, only if this is still the document we actually read.
    const rev = Number(reviewed.share?.rev ?? 0) + 1;
    const at = new Date(Math.max(Date.now(), new Date(reviewed.updated_date ?? 0).getTime() + 1));
    const collection = await this.getCollection(this.collectionName);
    const result = await collection.updateOne(
      {
        _id: new ObjectId(String(id)), ...wall, ...context.invoiceVisibility,
        updated_date: reviewed.updated_date ?? null, 'share.rev': reviewed.share?.rev ?? null,
        status: reviewed.status, sale_id: reviewed.sale_id ?? null, total: reviewed.total,
        paid_amount: reviewed.paid_amount ?? null, balance: reviewed.balance ?? null,
        pending_receipt: null, issue_pending: null,
      },
      {
        $set: {
          share: { key: share.key, url: share.url, rev, at },
          updated_date: at,
          ...(!reviewed.sent_date ? { sent_date: at } : {}),
        },
      }
    );
    if (!result.matchedCount) return { status: false, conflict: true };
    return { status: true, data: { rev, updated_date: at }, message: 'Share recorded' };
  }

  // Keep the document behind an invoiced quote. Only a refused conversion
  // can discard its own unchanged, unlinked draft through cleanupQuote.
  async hasQuote(id, context) {
    const wall = this._wall(context);
    if (!wall) return true;
    const quotes = await this.getCollection('quotes');
    return !!await quotes.findOne({
      ...wall, invoice_id: { $in: [new ObjectId(String(id)), String(id)] },
    }, { projection: { _id: 1 } });
  }

  async deleteInvoice(id, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid invoice id' };
      }
      const collection = await this.getCollection(this.collectionName);
      if (await this.hasBooking(id, context))
        return { status: false, message: 'Check invoice status before trying to issue again.' };
      if (await this.hasQuote(id, context))
        return { status: false, message: 'Cancel the draft to keep its link to the quote.' };
      const result = await collection.deleteOne({
        ...context.invoiceVisibility,
        ...(context.reviewedAt ? { updated_date: context.reviewedAt } : {}),
        'payments.0': { $exists: false },
        pending_receipt: null,
        paid_amount: { $in: [null, 0] },
        _id: new ObjectId(String(id)),
        ...wall,
        status: { $in: EDITABLE },
        sale_id: null,
        issue_pending: null,
        ...(context.cleanupQuote ? {
          source_quote_id: context.cleanupQuote,
          $expr: { $eq: ['$created_date', '$updated_date'] },
        } : { source_quote_id: null }),
      });
      if (!result.deletedCount) {
        const current = await collection.findOne(
          { _id: new ObjectId(String(id)), ...wall, ...context.invoiceVisibility },
          { projection: { status: 1, source_quote_id: 1 } }
        );
        if (current?.status === 'draft' && current.source_quote_id) {
          return { status: false, data: null, message: 'Cancel the draft to keep its link to the quote.' };
        }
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
