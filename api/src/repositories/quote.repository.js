'use strict';

/*
 * Quotes (Lightspeed study LS2): a priced offer, printable and convertible,
 * and NOTHING else. A quote never touches stock, never records a payment,
 * never becomes revenue by itself - the sale it converts into does all of
 * that through the ordinary sale path, which sends source_quote_id so the
 * quote can be stamped converted. Only the local numbering counter may be
 * written alongside the quotation.
 */

const BaseModel = require('../models/base.model');
const { ObjectId } = require('mongodb');
const { ensureIndexOnce } = require('../db/ensure-index');
const docMath = require('../services/document-math');
const demoData = require('../services/demo-data');

const STATUSES = Object.freeze([
  'open',
  'draft',
  'sent',
  'accepted',
  'declined',
  'invoiced',
  'converted',
  'cancelled',
]);
// Older releases formed "declineed_date" from the action verb. Expose
// the historical instant without rewriting closed quotes on read.
function withDecisionDate(doc) {
  return doc.declined_date == null && doc.declineed_date != null
    ? { ...doc, declined_date: doc.declineed_date } : doc;
}

/* draft and sent behave like open: still editable, still convertible.
   accepted freezes edits (the promise is made); declined/converted/
   cancelled are history. invoiced (INVOICING_MODULE_DESIGN) means an
   invoice now carries the numbers: the quote is frozen like accepted, and
   it is the INVOICE that converts to the sale - which stamps the quote
   converted in turn, so the chain reads quote -> invoice -> sale. */
const EDITABLE = Object.freeze(['open', 'draft', 'sent']);
const FOOTER = Object.freeze(['payment', 'terms', 'custom', 'notes']);
const CONTACT = Object.freeze({
  customer_name: 300, customer_phone: 60, customer_address: 300, customer_email: 120, customer_gstin: 20,
});
const INSTRUCTIONS = Object.freeze({ payment_method: 60, bank_details: 500 });

function sectionFields(section) {
  if (section === 'contact') return CONTACT;
  if (section === 'instructions') return INSTRUCTIONS;
  return null;
}

class QuoteRepository extends BaseModel {
  constructor() {
    super('quotes');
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

  /* Next quote number for the branch: QUO-000001 style, resilient to holes. */
  async _nextQuoteId(collection, wall) {
    return require('../services/document-number').nextDocumentNumber(
      await this.getCollection('counters'),
      collection,
      wall,
      'quote_id',
      'QUO-'
    );
  }

  /*
   * The money arithmetic moved to services/document-math when invoices
   * arrived: a quote becomes an invoice becomes a sale, and one copy of the
   * rounding rules is the only way the three documents agree. These thin
   * delegates keep the repository's own surface unchanged.
   */
  static _round2(n) {
    return docMath.round2(n);
  }

  static _discountOf(raw, gross) {
    return docMath.discountOf(raw, gross);
  }

  _normalizeLines(rows, markup = false) {
    return docMath.normalizeLines(rows, 'quote', { markup });
  }

  _normalizeCharges(rows) {
    return docMath.normalizeCharges(rows);
  }

  _normalizeBlocks(rows) {
    return docMath.normalizeBlocks(rows);
  }

  _normalizeLayout(value) {
    return docMath.normalizeLayout(value);
  }

  _validUntil(value) {
    return docMath.dateOrNull(value);
  }

  static editable(doc) {
    return EDITABLE.includes(doc.status) && !doc.sale_pending && !doc.invoice_id && !doc.converted_sale_id;
  }

  // A document date is a calendar day. JS rolls impossible days into the
  // next month, so require a round trip before writing anything.
  static validDay(value) {
    if (value === '' || value == null) return true;
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
    return docMath.dateOrNull(value)?.toISOString().slice(0, 10) === value;
  }

  async _writeReviewed(id, reviewedAt, fields, context) {
    const wall = this._wall(context);
    const reviewed = docMath.dateOrNull(reviewedAt);
    const changed = { status: false, conflict: true, message: 'Review the updated quotation.' };
    if (!wall || !ObjectId.isValid(String(id)) ||
        (reviewedAt != null && (!reviewed || reviewed.toISOString() !== reviewedAt))) return changed;
    const collection = await this.getCollection(this.collectionName);
    const key = { _id: new ObjectId(String(id)), ...wall, ...(await demoData.filterFor('quotes', context)) };
    const result = await collection.updateOne({
      ...key, status: { $in: EDITABLE }, sale_pending: null, invoice_id: null, converted_sale_id: null, updated_date: reviewed,
    }, { $set: {
      ...fields, updated_date: new Date(Math.max(Date.now(), (reviewed?.getTime() || 0) + 1)),
      updated_by: String(context.userName || ''),
    } });
    if (!result.matchedCount) {
      const current = await collection.findOne(key, { projection: { status: 1 } });
      if (current && !EDITABLE.includes(current.status)) {
        return { ...changed, message: 'This quote can no longer be edited - it is accepted, converted or closed' };
      }
      return changed;
    }
    return { status: true, data: { id: String(id) }, message: 'Quote updated' };
  }

  // Return only the requested fields, never a complete customer or quote.
  static section(doc, section) {
    if (section === 'layout' && QuoteRepository.editable(doc)) {
      const stored = docMath.normalizeLayout(doc.layout) || [];
      return {
        defaults: FOOTER,
        order: [...new Set([...stored.filter(key => FOOTER.includes(key)), ...FOOTER])],
        blocks: (doc.custom_blocks || []).map(block => ({ title: block.title || '', text: block.text || '' })),
      };
    }
    const fields = sectionFields(section);
    if (!fields || !QuoteRepository.editable(doc)) return null;
    return Object.fromEntries(Object.keys(fields).map(key => [key, String(doc[key] ?? '')]));
  }

  static canPrice(doc, rights) {
    return !!rights.editPrices && (rights.editDiscounts ||
      !(doc.discount || doc.items.some(line => line.discount)));
  }

  async editLines(id, data, context) {
    const reviewed = docMath.dateOrNull(data?.reviewedAt);
    const wall = this._wall(context);
    const conflict = { status: false, code: 409 };
    if (!wall || !ObjectId.isValid(id) || !data ||
        (data.reviewedAt !== null && (!reviewed || reviewed.toISOString() !== data.reviewedAt))) return conflict;
    const collection = await this.getCollection(this.collectionName);
    const doc = await collection.findOne({
      _id: new ObjectId(id), ...wall, ...(await demoData.filterFor('quotes', context)),
    });
    if (!doc || !QuoteRepository.editable(doc)) return conflict;
    const pricing = context.quotePricing === true;
    if (pricing && !QuoteRepository.canPrice(doc, context)) return { status: false, code: 403 };
    const result = await require('../services/document-lines')({ id, doc, data, context, reviewed, quotation: true, pricing });
    if (!result.fields) return result;
    const write = await this._writeReviewed(id, data.reviewedAt, result.fields, context);
    return write.status ? { status: true } : conflict;
  }

  // Inline saves never rebuild prices or touch the linked customer record.
  async editDetails(id, reviewedAt, data, context, classic = false) {
    const section = context.quoteSection;
    const limits = section === undefined ? { terms: 1500, notes: 2000 } : sectionFields(section);
    if (classic && !section) Object.assign(limits, CONTACT, INSTRUCTIONS);
    const invalid = { status: false, message: 'Check the quotation details.' };
    if (!data || typeof data !== 'object' || Array.isArray(data) || reviewedAt === undefined) return invalid;
    if (section === 'layout') {
      const { order, blocks } = data;
      if (Object.keys(data).some(key => !['order', 'blocks'].includes(key))) return invalid;
      const changes = {};
      if (order !== undefined) {
        if (!Array.isArray(order) || order.length !== FOOTER.length ||
            !FOOTER.every(key => order.includes(key))) return invalid;
        changes.layout = ['billto', 'items', 'charges', ...order];
      }
      if (blocks !== undefined) {
        if (!Array.isArray(blocks) || blocks.length > 10 || blocks.some(b =>
          typeof b?.title !== 'string' || typeof b.text !== 'string' ||
          b.title.length > 80 || b.text.length > 2000 || /[\r\n]/.test(b.title) ||
          (!b.title.trim() && !b.text.trim()))) return invalid;
        changes.custom_blocks = this._normalizeBlocks(blocks);
      }
      if (!Object.keys(changes).length) return invalid;
      return this._writeReviewed(id, reviewedAt, changes, context);
    }
    if (!limits) return invalid;
    const fields = {};
    for (const [key, value] of Object.entries(data)) {
      if (classic && key === 'layout' && Array.isArray(value)) {
        fields.layout = this._normalizeLayout(value);
        continue;
      }
      if (typeof value !== 'string') return invalid;
      if (key === 'valid_until') {
        if (section !== undefined || !QuoteRepository.validDay(value)) return invalid;
        fields.valid_until = this._validUntil(value);
      } else {
        if (!Object.hasOwn(limits, key) || value.length > limits[key]) return invalid;
        const text = value.trim();
        if ((key === 'customer_email' && text && !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(text)) ||
            (key === 'customer_phone' && text && !/\p{Nd}/u.test(text)) ||
            (!['customer_address', 'bank_details', 'terms', 'notes'].includes(key) && /[\r\n]/.test(text))) return invalid;
        fields[key] = text;
        // Old clients use note as a fallback for terms. Clearing must stick.
        if (key === 'terms' && !fields.terms) fields.note = '';
      }
    }
    if (!Object.keys(fields).length) return invalid;
    return this._writeReviewed(id, reviewedAt, fields, context);
  }

  /* Create (id empty) or update - open quotes only; history is not editable. */
  async upsertQuote(data = {}, id = '', context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };

      if (typeof data.valid_until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.valid_until) &&
          !QuoteRepository.validDay(data.valid_until)) {
        return { status: false, message: 'Check the quotation details.' };
      }
      if (data.pricing_mode !== undefined && !['discount', 'markup'].includes(data.pricing_mode)) {
        return {
          status: false,
          data: null,
          message: 'Choose discount or markup quotation pricing.',
        };
      }
      const markup = data.pricing_mode === 'markup';
      const parsed = this._normalizeLines(data.lines || data.items, markup);
      if (parsed.error) return { status: false, data: null, message: parsed.error };

      /* Money authority (QUOTATION_MODULE_DESIGN rule 4) lives in
         document-math.computeTotals, shared with invoices. */
      const money = docMath.computeTotals({
        lines: parsed.lines,
        charges: this._normalizeCharges(data.charges),
        discount: markup ? null : data.discount,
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
        // Professional quotation fields (owner spec): all presence-tolerant
        // strings the preview edits in place.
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
        items: parsed.lines,
        pricing_mode: markup ? 'markup' : 'discount',
        show_markup: markup && data.show_markup === true,
        charges: money.charges,
        discount: money.discount,
        charges_total: money.charges_total,
        custom_blocks: this._normalizeBlocks(data.custom_blocks),
        layout: this._normalizeLayout(data.layout),
        notes: String(data.notes || '')
          .trim()
          .slice(0, 2000),
        subtotal: money.subtotal,
        tax_total: money.tax_total,
        total: money.total,
        valid_until: this._validUntil(data.valid_until),
        note: String(data.note || '')
          .trim()
          .slice(0, 500),
        updated_date: now,
        updated_by: String(context.userName || ''),
      };
      if (wall.license) doc.license = wall.license;

      if (id) {
        // Full Classic forms omit footer controls. Only an explicit update
        // may replace a saved order or remove the operator's custom text.
        if (data.layout === undefined) delete doc.layout;
        if (data.custom_blocks === undefined) delete doc.custom_blocks;
        return await this._writeReviewed(id, data.reviewedAt, doc, context);
      }

      /* A new quote starts from the shop's quotation defaults (settings)
         wherever the sale screen sent nothing - each stays editable on the
         quote's preview. A defaults lookup that fails is only a nicety
         missed, never a failed save. */
      if (!doc.payment_method || !doc.bank_details || !doc.terms) {
        try {
          const branches = await this.getCollection('branches');
          const b = await branches.findOne(
            { _id: wall.branch_id, ...(wall.license ? { license: wall.license } : {}) },
            {
              projection: {
                quote_default_payment_method: 1,
                quote_default_bank_details: 1,
                quote_default_terms: 1,
              },
            }
          );
          if (b) {
            if (!doc.payment_method)
              doc.payment_method = String(b.quote_default_payment_method || '')
                .trim()
                .slice(0, 60);
            if (!doc.bank_details)
              doc.bank_details = String(b.quote_default_bank_details || '')
                .trim()
                .slice(0, 500);
            if (!doc.terms)
              doc.terms = String(b.quote_default_terms || '')
                .trim()
                .slice(0, 1500);
          }
        } catch (e) {
          /* defaults are a nicety */
        }
      }

      if (context.cartQuoteId instanceof ObjectId) doc._id = context.cartQuoteId;
      doc.quote_id = await this._nextQuoteId(collection, wall);
      doc.status = context.askPosnicAction ? 'draft' : 'open';
      doc.converted_sale_id = null;
      doc.created_date = now;
      doc.created_by = String(context.userName || '');
      const inserted = await require('../services/ask-posnic-action-identity').insertOnce(
        collection,
        doc,
        context
      );
      return {
        status: true,
        data: { id: String(inserted.insertedId), quote_id: inserted.document.quote_id },
        message: 'Quote saved',
      };
    } catch (error) {
      console.error('Error in QuoteRepository.upsertQuote:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * Quote list: status filter, free-text search and paging all decided
   * HERE. They used to be decided in the browser over whatever the first
   * 100 rows happened to be, which was not merely slow - past 100 quotes a
   * search for an older one returned "no quotes here yet" for a quote that
   * plainly exists, and the pager only ever walked that same first 100.
   * `meta` carries the true total so the pager knows how far the list goes.
   */
  /*
   * The index the quote list needs.
   *
   * Without it every list request is a full collection scan, and the cost is
   * paid three times over:
   *
   *   - the scan itself, on a filter that is always branch + license
   *   - AGAIN for countDocuments, which the pager needs and which runs the
   *     same filter a second time on every request
   *   - and the sort. Sorting created_date with no index behind it happens in
   *     memory, which Mongo caps at 32MB. Past that it does not get slower, it
   *     ERRORS - so the list would go from working to "Could not load quotes"
   *     at some unannounced number of quotes.
   *
   * `{ branch_id, license, created_date }` fixes all three: Mongo walks only
   * this branch's quotes, already in the order the list wants them.
   *
   * It does NOT help the search regex - /term/i is unanchored and
   * case-insensitive, so no index can serve it. But the wall runs first, so
   * the regex is then tested against one branch's quotes rather than every
   * quote in the database, which is where the real cost was.
   *
   * Best-effort and once per process, following the sales precedent: an index
   * build that fails must never fail a page load.
   */
  async _ensureListIndex(collection) {
    /* Once per DATABASE, not once per process. Each shop has its own database
       and one process serves many, so a static boolean would give the index to
       whichever shop happened to ask first and to nobody else. */
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, created_date: -1, _id: -1 },
      { name: 'quote_list_by_branch_stable' }
    );
    /* The whitelisted sorts (high amount, valid-till) walk these. */
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, total: -1, _id: -1 },
      { name: 'quote_list_by_total_stable' }
    );
    await ensureIndexOnce(
      collection,
      { branch_id: 1, license: 1, valid_until: 1, _id: -1 },
      { name: 'quote_list_by_valid_until_stable' }
    );
  }

  async listQuotes(params = {}, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      /* Sample quotes go with the sample sales when the switch goes off. */
      const filter = { ...wall, ...(await demoData.filterFor('quotes', context)) };
      if (params.customerId) {
        if (!ObjectId.isValid(String(params.customerId))) throw new Error('Invalid customer');
        filter.customer_id = {
          $in: [String(params.customerId), new ObjectId(String(params.customerId))],
        };
      }
      if (params.status && STATUSES.includes(String(params.status))) {
        filter.status = String(params.status);
      }
      /*
       * Free text, plus the two filters that actually get used on a long
       * list: WHICH field, and WHEN.
       *
       * `field` narrows the search to one column instead of both. `exact`
       * anchors it, and anchoring is not cosmetic: /^QUO-000012$/ can be
       * served by an index where /QUO/ cannot. A shop that searches by quote
       * number gets a seek instead of a scan of its whole history, which is
       * the difference that matters once the list is long.
       */
      const term = String(params.search || '')
        .trim()
        .slice(0, 80);
      if (term) {
        // user text becomes a regex: escape it, or a stray '(' is a 500
        const safe = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const rx =
          String(params.exact) === 'true' ? new RegExp(`^${safe}$`, 'i') : new RegExp(safe, 'i');
        const field = String(params.field || 'all');
        if (field === 'quote_id') {
          // Searching a number must not replace the sample-data exclusion.
          if (filter.quote_id) filter.$and = [{ quote_id: filter.quote_id }];
          filter.quote_id = rx;
        } else if (field === 'customer_name') filter.customer_name = rx;
        else filter.$or = [{ customer_name: rx }, { quote_id: rx }];
      }

      /*
       * Date range on created_date. The list index is
       * { branch_id, license, created_date }, so a range is a seek down that
       * index and the sort it already needs comes free from the same walk.
       *
       * `to` is pushed to the END of its day. Picking 21 Aug means "including
       * the 21st"; comparing against midnight would silently drop a day of
       * quotes and read as data loss.
       */
      const range = {};
      const rawFrom = params.from ? String(params.from) : '';
      const rawTo = params.to ? String(params.to) : '';
      const from = rawFrom ? new Date(rawFrom) : null;
      const to = rawTo ? new Date(rawTo) : null;
      if (from && !Number.isNaN(from.getTime())) range.$gte = from;
      if (to && !Number.isNaN(to.getTime())) {
        /* Only a DATE-ONLY value gets pushed to the end of its day.
           "2026-08-21" means "including the 21st", and comparing it against
           midnight would silently drop a day. But the filter bar now sends a
           precise instant, and forcing 23:59 onto that would widen a range the
           user deliberately narrowed - "up to 2pm" would quietly mean "up to
           midnight". The presence of a time is what tells the two apart. */
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawTo.trim())) to.setHours(23, 59, 59, 999);
        range.$lte = to;
      }
      if (Object.keys(range).length) filter.created_date = range;
      const limit = Math.min(Math.max(Number(params.limit) || 100, 1), 200);
      const page = Math.max(Number(params.page) || 1, 1);
      const collection = await this.getCollection(this.collectionName);
      await this._ensureListIndex(collection);

      /*
       * The exact total is the most expensive thing on this screen and the
       * least useful, so it is only paid for when it is cheap.
       *
       * countDocuments runs the whole filter a SECOND time. Branch, status and
       * a date range are all served by the list index, so counting them is a
       * seek and worth having - real totals, real page numbers. An unanchored
       * regex cannot use any index, so counting a text search means running
       * that regex across every candidate row, twice per request.
       *
       * Nobody acts on "1,247 quotes". They act on "is mine here" and "is
       * there more". The second needs ONE extra row, not a count: ask for
       * limit + 1, and if it comes back there is a next page. One query
       * instead of two, on exactly the case that would hurt.
       */
      const countable = !term;
      let total = null;
      let rows;

      /*
       * Sort, whitelisted (owner: high amount, valid-till, date). Only
       * these names reach the query - a raw client field would sort by
       * anything on the document.
       */
      const QUOTE_SORTS = {
        recent: { created_date: -1, _id: -1 },
        total_desc: { total: -1, _id: -1 },
        total_asc: { total: 1, _id: -1 },
        valid_asc: { valid_until: 1, _id: -1 },
        valid_desc: { valid_until: -1, _id: -1 },
      };
      const sort = Object.hasOwn(QUOTE_SORTS, params.sort)
        ? QUOTE_SORTS[params.sort] : QUOTE_SORTS.recent;
      const options = context.quoteSummary ? {
        projection: { quote_id: 1, status: 1, sale_pending: 1, created_date: 1, valid_until: 1, total: 1,
          ...(context.includeBuyer ? { customer_name: 1 } : {}) },
      } : {};

      if (countable) {
        total = await collection.countDocuments(filter);
        rows = await collection
          .find(filter, options)
          .sort(sort)
          .skip((page - 1) * limit)
          .limit(limit)
          .toArray();
      } else {
        rows = await collection
          .find(filter, options)
          .sort(sort)
          .skip((page - 1) * limit)
          .limit(limit + 1)
          .toArray();
      }

      // the probe row is proof of a next page, never something to display
      const hasMore = countable ? page * limit < total : rows.length > limit;
      if (!countable && rows.length > limit) rows = rows.slice(0, limit);

      return {
        status: true,
        data: rows.map(withDecisionDate),
        meta: {
          total,
          page,
          limit,
          hasMore,
          // pages is only honest when a total was actually measured
          pages: total === null ? null : Math.max(1, Math.ceil(total / limit)),
        },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in QuoteRepository.listQuotes:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getQuote(id, context = {}) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid quote id' };
      }
      const collection = await this.getCollection(this.collectionName);
      const doc = await collection.findOne({
        _id: new ObjectId(String(id)), ...wall, ...(await demoData.filterFor('quotes', context)),
      });
      if (!doc) return { status: false, data: null, message: 'Quote not found' };
      return { status: true, data: withDecisionDate(doc), message: 'success' };
    } catch (error) {
      console.error('Error in QuoteRepository.getQuote:', error);
      return { status: false, data: null, unavailable: true, message: error.message };
    }
  }

  /*
   * Transitions: convert (open -> converted, stamping the sale that came
   * from it) and cancel (open -> cancelled). Converting an already
   * converted quote with the SAME sale id is a replay and succeeds;
   * with a different sale id it is refused - one quote, one sale.
   */
  async transition(id, action, data = {}, context = {}, sourceQuote = null) {
    try {
      const wall = this._wall(context);
      if (!wall) return { status: false, data: null, message: 'Branch ID not found' };
      if (!ObjectId.isValid(String(id))) {
        return { status: false, data: null, message: 'Invalid quote id' };
      }
      const collection = await this.getCollection(this.collectionName);
      const doc = await collection.findOne({ _id: new ObjectId(String(id)), ...wall });
      if (!doc) return { status: false, data: null, message: 'Quote not found' };

      if (action === 'check-sale') {
        const record = await this.getQuote(id, context);
        const pending = record.data?.sale_pending;
        if (!record.status || !pending || !wall.license ||
            !await require('../services/quote-booking').recover(await BaseModel.getDb(),
              { _id: doc._id, ...wall }, pending))
          return { status: false, message: 'Review the updated quotation.' };
        return { status: true, data: { id: String(doc._id) }, message: 'Quote converted' };
      }
      if (doc.sale_pending) return { status: false, conflict: true, message: 'Review the updated quotation.' };

      // Classic supplies the status and date it displayed. Modern supplies a
      // server-verified snapshot. Neither may close a quote changed meanwhile.
      const decision = ['accept', 'decline', 'cancel'].includes(action) &&
        (sourceQuote || Object.hasOwn(data, 'reviewedAt'));
      if (decision) {
        const expected = sourceQuote ? sourceQuote.updated_date?.toISOString() ?? null : data.reviewedAt;
        if (!QuoteRepository.editable(doc) || (sourceQuote?.status ?? data.reviewedStatus) !== doc.status ||
            expected !== (doc.updated_date?.toISOString() ?? null)) {
          return { status: false, conflict: true, message: 'Quote changed. Reload it before trying again.' };
        }
      }

      // Check the state in the write itself. Invoice creation starts before
      // this read, so its guard must cover the copy used to price the draft.
      // Keep literal message properties discoverable by the server language inventory.
      const commit = async (update, { message }) => {
        const original = sourceQuote || doc;
        const key = { _id: doc._id, ...wall };
        const result = await collection.updateOne(
          { ...key, sale_pending: null, status: original.status, updated_date: original.updated_date ?? null,
            ...(action === 'convert' && context.sourceInvoiceId ? { invoice_id: doc.invoice_id, converted_sale_id: null } : {}),
            ...(decision ? { invoice_id: null, converted_sale_id: null } : {}) },
          update
        );
        const success = { status: true, data: { id: String(doc._id) }, message };
        if (result.matchedCount) return success;
        const current = await collection.findOne(key);
        const target = update.$set;
        if (current?.status === target.status) {
          if (action === 'send') return success;
          if (target.invoice_id && target.invoice_id.equals(current.invoice_id)) return success;
          if (
            target.converted_sale_id &&
            target.converted_sale_id.equals(current.converted_sale_id)
          ) {
            return success;
          }
        }
        return {
          status: false,
          data: null,
          message: 'Quote changed. Reload it before trying again.',
        };
      };

      if (action === 'cancel') {
        if (doc.status === 'converted' || doc.status === 'cancelled') {
          return { status: false, data: null, message: 'This quote is already closed' };
        }
        if (doc.status === 'invoiced') {
          return {
            status: false,
            data: null,
            message: 'This quote became an invoice - cancel the invoice instead',
          };
        }
        return await commit(
          { $set: { status: 'cancelled', updated_date: new Date() } },
          { message: 'Quote cancelled' }
        );
      }

      /*
       * The quote left the shop (emailed, WhatsApped, linked): open/draft
       * become 'sent'. Idempotent and quiet - re-sending an already-sent
       * quote succeeds without touching it, and history states refuse.
       */
      if (action === 'send') {
        if (doc.status === 'sent') {
          return { status: true, data: { id: String(doc._id) }, message: 'Quote already sent' };
        }
        if (!EDITABLE.includes(doc.status)) {
          return { status: false, data: null, message: 'This quote is closed - nothing to send' };
        }
        return await commit(
          { $set: { status: 'sent', sent_date: new Date(), updated_date: new Date() } },
          { message: 'Quote marked sent' }
        );
      }

      /* The customer said yes / no. Accepting freezes edits - the numbers
         are now a promise; converting is still allowed (that IS the point). */
      if (action === 'accept' || action === 'decline') {
        if (!EDITABLE.includes(doc.status)) {
          return {
            status: false,
            data: null,
            message: 'Only an open quote can be accepted or declined',
          };
        }
        const status = action === 'accept' ? 'accepted' : 'declined';
        const decided = new Date();
        return await commit(
          { $set: { status, [status + '_date']: decided, updated_date: decided } },
          { message: 'Quote ' + status }
        );
      }

      /*
       * The quote became an invoice (INVOICING_MODULE_DESIGN): the invoice
       * repository creates the document and then stamps the quote here. One
       * quote, one invoice - a replay with the same invoice id succeeds, a
       * different one is refused.
       */
      if (action === 'invoice') {
        const invoiceId =
          data.invoice_id && ObjectId.isValid(String(data.invoice_id))
            ? new ObjectId(String(data.invoice_id))
            : null;
        if (!invoiceId) return { status: false, data: null, message: 'An invoice id is required' };
        if (doc.status === 'invoiced') {
          const same = doc.invoice_id && String(doc.invoice_id) === String(invoiceId);
          return same
            ? { status: true, data: { id: String(doc._id) }, message: 'Quote already invoiced' }
            : { status: false, data: null, message: 'This quote already has an invoice' };
        }
        if (!EDITABLE.includes(doc.status) && doc.status !== 'accepted') {
          return {
            status: false,
            data: null,
            message: 'Only an open or accepted quote can become an invoice',
          };
        }
        return await commit(
          {
            $set: {
              status: 'invoiced',
              invoice_id: invoiceId,
              invoice_number: String(data.invoice_number || '').slice(0, 40),
              invoiced_date: new Date(),
              updated_date: new Date(),
            },
          },
          { message: 'Quote invoiced' }
        );
      }

      if (action === 'convert') {
        // A legacy, one-sided invoice reference cannot close another offer.
        if (context.sourceInvoiceId && (!wall.license || !['invoiced', 'converted'].includes(doc.status) ||
            String(doc.invoice_id) !== context.sourceInvoiceId))
          return { status: false, message: 'Review the updated quotation.' };
        const saleId =
          data.sale_id && ObjectId.isValid(String(data.sale_id))
            ? new ObjectId(String(data.sale_id))
            : null;
        if (doc.status === 'converted') {
          const same =
            saleId && doc.converted_sale_id && String(doc.converted_sale_id) === String(saleId);
          return same
            ? { status: true, data: { id: String(doc._id) }, message: 'Quote already converted' }
            : { status: false, data: null, message: 'This quote was already converted to a sale' };
        }
        /* invoiced joins the list: the invoice's own conversion stamps the
           quote it came from, closing the chain. */
        if (
          !EDITABLE.includes(doc.status) &&
          doc.status !== 'accepted' &&
          doc.status !== 'invoiced'
        ) {
          return {
            status: false,
            data: null,
            message: 'Only an open or accepted quote can be converted',
          };
        }
        return await commit(
          {
            $set: {
              status: 'converted',
              converted_sale_id: saleId,
              converted_date: new Date(),
              updated_date: new Date(),
            },
          },
          { message: 'Quote converted' }
        );
      }

      return { status: false, data: null, message: 'Unknown action' };
    } catch (error) {
      console.error('Error in QuoteRepository.transition:', error);
      return { status: false, data: null, uncertain: true, message: error.message };
    }
  }

  /* Share metadata: which S3 object currently represents this quote. Any
     status may share - sending a converted quote's record is legitimate.
     Revisions are the caller's job; this only persists the newest one. */
  async recordShare(id, share, context, reviewed) {
    try {
      const wall = this._wall(context);
      if (!wall || !reviewed || String(id) !== String(reviewed._id))
        return { status: false, conflict: true };
      const collection = await this.getCollection(this.collectionName);
      const now = new Date();
      const changes = {
        share: { key: share.key, url: share.url, rev: share.rev, at: now },
        updated_date: now,
        ...(['open','draft'].includes(reviewed.status) ? { status: 'sent', sent_date: now } : {}),
      };
      const result = await collection.updateOne({
        _id: reviewed._id, ...wall, sale_pending: null, status: reviewed.status,
        updated_date: reviewed.updated_date ?? null, 'share.rev': reviewed.share?.rev ?? null,
      }, { $set: changes });
      if (!result.matchedCount) return { status: false, conflict: true, message: 'Quote not found' };
      return { status: true, data: changes, message: 'Share recorded' };
    } catch {
      return { status: false, uncertain: true };
    }
  }

  // An interrupted conversion may have created a sale or invoice before
  // its forward link was recorded. Never remove the source in that case.
  async removable(doc, context) {
    return QuoteRepository.editable(doc) && !await this.hasConversion(doc, context);
  }

  async hasConversion(doc, context) {
    const wall = this._wall(context);
    if (!wall) return true;
    const query = { ...wall, source_quote_id: { $in: [doc._id, String(doc._id)] } };
    for (const name of ['invoices', 'sales']) {
      const collection = await this.getCollection(name);
      // Most sales have no source quote. A miss should not scan the shop's history.
      await ensureIndexOnce(collection, { source_quote_id: 1 }, { sparse: true, name: name + '_source_quote' });
      if (await collection.findOne(query, { projection: { _id: 1 } })) return true;
    }
    return false;
  }

  async deleteQuote(id, context = {}, revision) {
    try {
      const wall = this._wall(context);
      const changed = { status: false, data: null, message: 'Quote changed. Reload it before trying again.' };
      if (!wall || !ObjectId.isValid(String(id)) || typeof revision !== 'string' || !revision) return changed;
      const { status, data: doc } = await this.getQuote(id, context);
      if (!status || !doc || revision !== require('../utils/quote-revision')(doc) ||
          !await this.removable(doc, context)) return changed;
      const collection = await this.getCollection(this.collectionName);
      const result = await collection.deleteOne({
        _id: doc._id, ...wall, status: doc.status, updated_date: doc.updated_date ?? null,
        converted_sale_id: null, invoice_id: null, sale_pending: null,
      });
      if (!result.deletedCount) {
        return { status: false, data: null, message: 'Only an open quote can be deleted' };
      }
      return { status: true, data: { id: String(id) }, message: 'Quote deleted' };
    } catch (error) {
      console.error('Error in QuoteRepository.deleteQuote:', error);
      return { status: false, uncertain: true, data: null, message: error.message };
    }
  }
}

module.exports = QuoteRepository;
