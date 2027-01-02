const itemText = require('../utils/item-localization');
// src/models/sale_model.js
const mongoose = require('mongoose');
const { computeLineTax } = require('../services/tax-engine');
const { defineModel } = require('../db/model-registry');
const { currentConnection } = require('../db/tenant-context');
const { toJSON, paginate } = require('./plugins');
const { PAYMENT_STATUS } = require('../constants');
const { SALE_PROCESS_VALUES } = require('../constants/sales.constants');
const salesChannels = require('../utils/sales-channels');
const BaseModel = require('./base.model');
const { sendEmail } = require('../utils/email');

// Helper to match legacy PHP round() behavior

// Helper to safely coerce discount/tax/amount fields that may be null, empty
// strings, or legacy string values like "null" into numeric zeros. This is
// used across sales detail views and returnSalesOrder to prevent NaN from
// leaking into stored documents or frontend calculations.

// Register Item model before using it in references
require('./item.model');

// Repository singletons used by Mongoose hooks. These are intentionally
// lightweight and rely on BaseModel's static context (license, branch, etc.).

const saleItemSchema = new mongoose.Schema(
  {
    item: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Item',
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    barcode: String,
    sku: String,
    parcel_charge: { type: Number, min: 0 },
    quantity: {
      type: Number,
      required: true,
      /*
       * A gram, not a unit.
       *
       * This was 1, which is a whole kilo for anything sold by weight: a 300g
       * sale was refused outright with "less than minimum allowed value (1)"
       * after the till had already taken payment. Three decimals is what the
       * scale reports, so 0.001 is the smallest quantity that can mean anything.
       */
      min: 0.001,
    },
    unit_price: {
      type: Number,
      required: true,
      min: 0,
    },
    tax_rate: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    tax_amount: {
      type: Number,
      default: 0,
      min: 0,
    },
    discount: {
      type: Number,
      default: 0,
      min: 0,
    },
    total: {
      type: Number,
      min: 0,
    },

    default_language: { type: String, default: undefined },
    translations: { type: [{ _id: false, locale: String, name: String }], default: undefined },

    // PHP-compatible item-level mirror fields (from Api/src/model/sales_model.php::$itemsale)
    mobile_price_review: {
      type: {
        _id: false,
        original: Number,
        price: Number,
        reason: String,
        staff: mongoose.Schema.Types.ObjectId,
      },
      default: undefined,
    },
    receipt_mrp: { type: Number, min: 0 },
    sale_inline_item_price: {
      type: Number,
      default: 0,
      min: 0,
    },
    sale_inline_discount_value: {
      type: Number,
      default: 0,
      min: 0,
    },
    sale_inline_discount_pervalue: {
      type: Number,
      default: 0,
      min: 0,
    },
    item_status: {
      type: String,
      trim: true,
    },
    return: {
      type: Boolean,
      default: false,
    },
    item_sku: {
      type: String,
      trim: true,
    },
    item_discount: {
      type: Number,
      default: 0,
      min: 0,
    },
    item_discount_percentage: {
      type: Number,
      default: 0,
      min: 0,
    },
    item_available_quantity: {
      type: Number,
      default: 0,
      /*
       * No `min`. This is a SNAPSHOT of the item's stock at sale time, not
       * a quantity being sold - and stock legitimately goes negative on
       * items whose `negative_stock` flag allows overselling. With min: 0
       * the whole sale was refused ("Path `item_available_quantity` (-1) is
       * less than minimum allowed value (0)"), so one item already in the
       * red blocked the cashier from taking money for the entire basket.
       * A record of what stock WAS must never be able to fail validation.
       */
    },
    item_id: {
      type: String,
      trim: true,
    },
    item_unit: {
      type: String,
      trim: true,
    },
    total_amount: {
      type: Number,
      default: 0,
      min: 0,
    },
    barcode_id: {
      type: String,
      trim: true,
    },
    company_price_total: {
      type: Number,
      default: 0,
      min: 0,
    },
    category_id: {
      type: mongoose.Schema.Types.ObjectId,
    },
    category_name: {
      type: String,
      trim: true,
    },
    supplier_id: {
      type: mongoose.Schema.Types.ObjectId,
    },
    supplier_name: {
      type: String,
      trim: true,
    },
    tax: {
      type: Number,
      default: 0,
      min: 0,
    },
    tax_type: {
      type: String,
      trim: true,
    },
    igst_tax: {
      type: Number,
      default: 0,
      min: 0,
    },
    cgst_tax: {
      type: Number,
      default: 0,
      min: 0,
    },
    sgst_tax: {
      type: Number,
      default: 0,
      min: 0,
    },
    tax_name: {
      type: String,
      trim: true,
    },
    tax_fields: {
      type: mongoose.Schema.Types.Mixed,
    },
    track_inventory: {
      type: Boolean,
      default: true,
    },
    negative_stock: {
      type: Boolean,
      default: false,
    },
    priced_at_table: { type: Number, min: 0 },
    item_description: {
      type: String,
      trim: true,
    },
    /*
     * Structured modifiers (V2): what the customer picked from the item's
     * option sets, each with the price delta already inside the line price
     * the client sent. Stored for the KOT, the receipt and honesty - the
     * free-text item_description above stays for genuine comments.
     */
    modifiers: {
      type: [
        {
          group: { type: String, trim: true },
          name: { type: String, trim: true },
          price_delta: { type: Number, default: 0 },
        },
      ],
      default: undefined,
    },
  },
  { _id: false, strict: false }
);

const paymentSchema = new mongoose.Schema(
  {
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    date: {
      type: Date,
      default: Date.now,
    },
    method: {
      type: String,
      enum: ['cash', 'card', 'bank_transfer', 'credit', 'other'],
      required: true,
    },
    reference: {
      type: String,
      trim: true,
    },
    notes: {
      type: String,
      trim: true,
    },
    paper_order: { type: mongoose.Schema.Types.Mixed },
    order_photos: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    origin: { type: mongoose.Schema.Types.Mixed },
  },
  { _id: false }
);

const saleSchema = new mongoose.Schema(
  {
    // ---- PHP-compatible legacy fields (mirroring Api/src/model/sales_model.php::$fields) ----

    receipt_quote: { type: mongoose.Schema.Types.Mixed },
    // Persist the service-validated outlet context on the Mongoose write path.
    outlet_id: { type: String },
    outlet_snapshot: { type: mongoose.Schema.Types.Mixed },
    room_reference: { type: String, trim: true, maxlength: 80 },

    // Branch & document identity
    branch_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Branch',
    },
    branch_name: {
      type: String,
      trim: true,
    },
    printing_address: {
      type: String,
      trim: true,
    },
    sales_id: {
      type: String,
      trim: true,
      index: true,
    },
    parked_checkout_attempt: String,
    parked_stock_local: Boolean,
    parked_release_pending: Boolean,
    // Inserted with the bill, cleared only after checkout side effects finish.
    assist_posting_pending: Boolean,
    billing_transaction_id: {
      type: String,
      trim: true,
    },
    business_decision_receipt: {
      type: new mongoose.Schema(
        {
          version: { type: Number, enum: [1], required: true, immutable: true },
          decisionId: { type: String, match: /^[a-f\d]{24}$/, required: true, immutable: true },
          revisionHash: { type: String, match: /^[a-f\d]{64}$/, required: true, immutable: true },
          executionId: { type: String, required: true, immutable: true },
          operationId: { type: String, required: true, immutable: true },
          approverId: { type: String, match: /^[a-f\d]{24}$/, required: true, immutable: true },
          requesterId: { type: String, match: /^[a-f\d]{24}$/, required: true, immutable: true },
          deviceId: { type: String, required: true, immutable: true },
          recordedAt: { type: Date, required: true, immutable: true },
          currency: { type: String, match: /^[A-Z]{3}$/, required: true, immutable: true },
          currencyDigits: { type: Number, enum: [2], required: true, immutable: true },
          payableMinor: { type: Number, required: true, immutable: true },
          discountMinor: { type: Number, required: true, immutable: true },
        },
        { _id: false, strict: 'throw' }
      ),
      default: undefined,
      immutable: true,
    },
    wallet_amount: {
      type: Number,
      default: 0,
    },

    created_date: {
      type: Date,
    },
    // PHP stores username/email in created_by. We mirror that here and
    // keep the actual User ObjectId in created_by_id.
    created_by: {
      type: String,
      trim: true,
    },
    created_by_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    license: {
      type: mongoose.Schema.Types.Mixed,
    },

    // Core sales fields
    order_date: { type: Date },
    settled_at: { type: Date },
    date: {
      type: Date,
      default: Date.now,
    },
    kitchen_closed: { type: Boolean, default: false },
    kitchen_required: { type: Boolean, default: false },
    floor_lifecycle: { type: Boolean, default: false },
    seating_request_id: { type: String },
    idempotency_key: { type: String },
    submission_payload_hash: { type: String },
    extension_stock_operation: { type: String },
    extension_id: { type: String },
    // Cloud-authoritative external posting receipt. Hydrated documents must
    // retain it so ordinary edit/payment guards cannot lose its ownership.
    external_sale: { type: mongoose.Schema.Types.Mixed, immutable: true },
    seating_primary_id: { type: String },
    seating_table_ids: { type: [String], default: undefined },
    floor_closed_at: { type: Date },
    floor_closed_transfer_id: { type: String },
    floor_closed_by: { type: String },
    sale_process: {
      type: String,
      enum: SALE_PROCESS_VALUES,
      default: 'Add',
      trim: true,
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    user_name: {
      type: String,
      trim: true,
    },

    category_id: {
      type: String,
      trim: true,
    },
    category_name: {
      type: String,
      trim: true,
    },
    referrer_id: {
      type: String,
      trim: true,
    },
    referrer_name: {
      type: String,
      trim: true,
    },

    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
    },
    customer_name: {
      type: String,
      trim: true,
    },
    einvoice_seller: mongoose.Schema.Types.Mixed,
    einvoice_currency: String,
    customer_legal_name: String,
    customer_pincode: String,
    customer_address: {
      type: String,
      trim: true,
    },
    customer_city: {
      type: String,
      trim: true,
    },
    customer_phone: String,
    place_of_supply: { type: String, trim: true },
    customer_creation_pending: { type: Boolean, default: false },
    customer_email: {
      type: String,
      trim: true,
    },
    customer_state: {
      type: String,
      trim: true,
    },
    customer_country: {
      type: String,
      trim: true,
    },
    country_sort: {
      type: String,
      trim: true,
    },
    customer_gst_type: {
      type: String,
      trim: true,
    },
    customer_gst_number: {
      type: String,
      trim: true,
    },
    /*
     * The registered business the invoice is made out to, when that is not the
     * customer's own name.
     *
     * A claimable invoice has to name the entity that holds the GSTIN, and a
     * customer record is very often a person: "Ramesh Kumar" printed above a
     * company's GSTIN is a defective invoice that fails at filing time rather
     * than at the counter. Copied onto the SALE rather than read back from the
     * customer, because a bill reprinted in March must say what it said in
     * September even if the company has since been renamed.
     */
    customer_company_name: {
      type: String,
      trim: true,
    },
    customer_balance: {
      type: Number,
      default: 0,
    },

    // Partial / payment status
    // Mirrors legacy PHP partial_check flag; can be stored as boolean or
    // string "true"/"false" depending on source.
    partial_check: {
      type: mongoose.Schema.Types.Mixed,
      default: false,
    },
    partial_balance: {
      type: Number,
      default: 0,
    },
    registrationId: String,
    tax_currency: String,
    tax_timezone: String,
    payment_status: {
      type: String,
      default: PAYMENT_STATUS.COMPLETED,
    },
    payment_pending: {
      type: Number,
      default: 0,
    },
    payment_mode: {
      type: String,
      default: 'Cash',
      trim: true,
    },

    cash_received: Number,
    change_due: Number,

    // PHP-style payment/sales descriptions
    payment_description: {
      type: String,
      trim: true,
    },
    sales_description: {
      type: String,
      trim: true,
    },
    discount_description: {
      type: String,
      trim: true,
    },

    // Normalized by sale-charges before checkout. Keep the exact breakdown
    // alongside the payable so reopening/printing never loses these amounts.
    charges: {
      type: [mongoose.Schema.Types.Mixed],
      default: undefined,
    },

    // Totals and aggregates
    currencyCode: String,
    currencyDigits: { type: Number, min: 0, max: 4 },
    sales_total: {
      type: Number,
      default: 0,
    },
    sales_round_off: {
      type: Number,
      default: 0,
    },
    round_off: {
      type: Number,
      default: 0,
    },
    sales_sub_total: {
      type: Number,
      default: 0,
    },
    items_total: {
      type: Number,
      default: 0,
    },
    items_return_total: {
      type: Number,
      default: 0,
    },
    return_round_off: {
      type: Number,
      default: 0,
    },
    items_subtotal: {
      type: Number,
      default: 0,
    },
    items_return_subtotal: {
      type: Number,
      default: 0,
    },
    total_companyprice: {
      type: Number,
      default: 0,
    },

    sgst: {
      type: Number,
      default: 0,
    },
    tax: {
      type: Number,
      default: 0,
      min: 0,
    },
    gst: {
      type: String,
      trim: true,
    },
    return_tax: {
      type: Number,
      default: 0,
    },
    discount: {
      type: Number,
      default: 0,
      min: 0,
    },
    return_discount: {
      type: Number,
      default: 0,
    },
    number_of_items_return: {
      type: Number,
      default: 0,
    },

    updated_date: {
      type: Date,
    },
    // PHP stores username/email in updated_by. We mirror that here and
    // keep the actual User ObjectId in updated_by_id.
    updated_by: {
      type: String,
      trim: true,
    },
    updated_by_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    number_of_items: {
      type: Number,
      default: 0,
    },

    items: [saleItemSchema],
    // Changes array for tracking cancellations and modifications
    changes: {
      type: Array,
      default: [],
    },
    // Return / aggregate fields
    items_return: {
      type: Array,
      default: [],
    },
    cashregister_id: {
      type: String,
      trim: true,
    },

    single_use_coupon: String,
    coupon_code: String,
    coupon_discount_value: Number,
    coupon_pricing: { type: mongoose.Schema.Types.Mixed },
    loyalty_redeem_points: Number,
    loyalty_redeem_value: Number,

    // Extra discount fields
    extra_discount: {
      type: Number,
      default: 0,
    },
    sale_extra_discount: {
      type: Number,
      default: 0,
    },
    extra_discount_type: {
      type: String,
      enum: ['price', 'percentage', 'percent'],
      default: 'price',
      trim: true,
    },
    return_extra_discount: {
      type: Number,
      default: 0,
    },
    // Ordered mobile payments in minor units. Merchant references stay in the restricted journal.
    mobile_tenders: {
      type: [
        {
          _id: false,
          id: String,
          label: String,
          received: Number,
          applied: Number,
          change: Number,
        },
      ],
      default: undefined,
    },
    // Multi-payment support
    multi_payment: {
      type: mongoose.Schema.Types.Mixed, // Object with payment methods as keys
    },

    // Restaurant/Table specific fields
    // dine_type, table_number already defined below
    table_id: {
      type: String,
      trim: true,
    },
    table_number: {
      type: String,
      trim: true,
      default: '',
    },
    dine_type: {
      type: String,
      trim: true,
      default: '',
    },
    person_count: {
      type: mongoose.Schema.Types.Mixed, // Can be string or number
    },
    /*
     * Where this sale came from, kept for as long as anything reads it.
     *
     * Superseded by `channel` / `channel_partner` / `fulfilment` below, and
     * still written in step with them by utils/sales-channels so a reader of
     * either finds the same answer. Years of sales carry only this.
     */
    sale_method: {
      type: String,
      trim: true,
    },

    /*
     * Where the order was captured: pos, kiosk, tableside, online, phone,
     * whatsapp, marketplace, ecommerce. See utils/sales-channels.js for why
     * this is three fields rather than one.
     */
    channel: {
      type: String,
      trim: true,
    },

    /* The outside business it arrived through - swiggy, zomato, ondc,
       opencart - and null for the shop's own channels. Separate from
       `channel` so a new aggregator is a row of settings, not a release. */
    channel_partner: {
      type: String,
      trim: true,
      default: null,
    },

    /* How the customer gets it: dine_in, takeaway, pickup, delivery.
       Independent of the channel, so a QR code at a table and the same page
       from somebody's sofa need not be different channels. */
    fulfilment: {
      type: String,
      trim: true,
      default: null,
    },

    salesperson_credit: { type: mongoose.Schema.Types.Mixed },
    salesperson_origin: { type: mongoose.Schema.Types.Mixed, select: false },

    /* What an aggregator kept, in money, at the rate configured when the sale
       was made. Stored rather than recomputed: a partner's rate changes, and
       last month's report must not change with it. */
    channel_commission: {
      type: Number,
      default: 0,
    },

    /*
     * The hotel, office or other building this order came from, copied onto
     * the sale rather than looked up from settings when a report runs.
     *
     * A hotel that renegotiates in March must not restate what it was owed in
     * February, and a standing delivery note that changes next month must not
     * rewrite what last month's driver was told. Null for the shop's own
     * tables, which are not anybody's venue. See utils/partner-venues.js.
     */
    venue: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    /* What that venue is owed on this order, in money, at the rate agreed
       when it was placed. Separate from channel_commission: an aggregator and
       a hotel can both take a cut of the same order. */
    venue_commission: {
      type: Number,
      default: 0,
    },

    /* Delivery, packing or service, charged on top of the food. Keyed off
       fulfilment rather than channel - see utils/sales-channels.js. */
    delivery_fee: {
      type: Number,
      default: 0,
    },

    payment_correction_pending: { type: mongoose.Schema.Types.Mixed },
    payment_corrections: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    paid_bill_corrections: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    captain_payment_plan: { type: String },
    seating_capacity_revision: { type: String },
    captain_transfer_allocation: { type: mongoose.Schema.Types.Mixed },
    captain_transfer_operations: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    captain_payment_version: { type: Number },
    captain_payments: { type: mongoose.Schema.Types.Mixed },
    denomination_values: {
      type: mongoose.Schema.Types.Mixed,
    },
    was_kot_proceeded: {
      type: Boolean,
      default: false,
    },

    // ---- Node-only / extended fields (no strict PHP order) ----
    wording_snapshot: { type: mongoose.Schema.Types.Mixed, immutable: true },

    // Keep branch as an optional reference only; PHP documents only store branch_id.
    branch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Branch',
    },
    logo: {
      type: String,
      trim: true,
    },
    order: {
      type: String,
      trim: true,
    },

    // Permanent public invoice link: the S3 key IS the secret. One key for
    // the sale's lifetime - createInvoiceLink answers the stored key on
    // every later call. Without this schema entry the strict schema silently
    // strips the $set and every share mints a fresh PDF.
    invoice_key: {
      type: String,
      trim: true,
    },

    /*
     * THE BILL A WAITER ASKED FOR FROM THE FLOOR.
     *
     * Three fields and not one, because "somebody wants this billed" and "the
     * bill came out of the printer" are different facts and the gap between
     * them is where a bill gets lost. The till polls for the first and stamps
     * the second, exactly as it already does for kitchen tickets.
     *
     * NONE OF THIS IS PAYMENT. A printed bill is a request for money, not a
     * receipt of it - payment_status is not touched from this path and there
     * is a test that says so. The cashier settles; the waiter asks.
     *
     * Declared here because the schema is STRICT: an undeclared field is
     * stripped without a word, which is how invoice_key and source_invoice_id
     * each shipped broken once already.
     */
    bill_requested_at: {
      type: Date,
    },
    /* Who asked, so a bill nobody collected can be traced to a person rather
       than to "the system". */
    bill_requested_by: {
      type: String,
      trim: true,
    },
    bill_printed_at: {
      type: Date,
    },

    // The invoice this sale was recorded from (INVOICING_MODULE_DESIGN).
    // Same lesson as invoice_key: the schema is strict, so an undeclared
    // field is stripped without a word and the invoice never learns it was
    // paid. Declared here, pinned by test, mirrored by services/invoice-sync.
    source_invoice_id: {
      type: mongoose.Schema.Types.ObjectId,
    },

    // For strict PHP parity we do not require subtotal/total on the document;
    // they may be omitted entirely when saving via the legacy sales service.
    subtotal: {
      type: Number,
      min: 0,
    },
    // For PHP 1:1 parity, do not require a Node-only 'total' field; it may
    // be omitted entirely when using the legacy sales.service processSale.
    total: {
      type: Number,
      min: 0,
    },
    payments: [paymentSchema],
    // Do not auto-create paid_amount/balance for PHP-mirrored documents;
    // they will be present only when explicitly set by non-legacy flows.
    paid_amount: {
      type: Number,
      min: 0,
    },
    balance: {
      type: Number,
    },
    notes: {
      type: String,
      trim: true,
    },

    customer: {
      type: mongoose.Schema.Types.ObjectId,
      // Keep as raw ObjectId; this codebase uses a legacy CustomerModel (not a registered Mongoose model).
    },
  },
  {
    timestamps: false,
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Add plugins
saleSchema.plugin(toJSON);
saleSchema.plugin(paginate);

// A product ID identifies inventory, but cannot distinguish two prices or
// discounts when a till reopens the same receipt for a partial return.
function desktopReceiptLines(sale, items) {
  if (!sale.idempotency_key?.startsWith('desktop-sale-')) return () => ({});
  const lines = require('../utils/order-line');
  // Once one tier has been returned the other can be the only remaining
  // line. Preserve its identity on subsequent saves. Never guess old IDs.
  if (!sale.isNew) return lines.identity;
  if (
    sale.sale_process !== 'Add' ||
    sale.payment_status !== 'Paid' ||
    sale.extension_stock_operation ||
    sale.seating_request_id
  )
    return () => ({});

  const seen = new Set();
  const repeated = new Set();
  for (const item of items) {
    const product = lines.product(item);
    if (seen.has(product)) repeated.add(product);
    seen.add(product);
  }
  return (item) => {
    if (!repeated.has(lines.product(item))) return {};
    // Also keep generated keys distinct from product keys of single lines.
    let id = lines.id(item);
    while (!id || seen.has(id)) id = new mongoose.Types.ObjectId().toHexString();
    seen.add(id);
    return { line_id: id };
  };
}

// Pre-save hook: Generate sales_id and sync fields
saleSchema.pre('save', async function () {
  if (this.external_sale)
    throw Object.assign(new Error('Marketplace sales require an extension adjustment.'), {
      status: 409,
    });
  const isLegacyPhpSale = this.sale_method === 'Live-Order';

  // STEP 1: Generate sales_id for new sales (PHP-style)
  if (this.isNew && !this.sales_id) {
    if (!this.branch && this.branch_id && !isLegacyPhpSale) {
      this.branch = this.branch_id;
    }

    // Fallback, non-DB-based sales_id generation for flows that do not
    // provide an explicit sales_id (service layer remains the primary
    // source of truth for sequential/prefixed IDs).
    if (!this.sales_id) {
      const fallbackId = `SID${Date.now()}`;
      this.sales_id = fallbackId;
    }
  }

  // STEP 2: Sync branch_id with branch
  if (this.branch && (!this.branch_id || this.isNew || this.isModified('branch'))) {
    this.branch_id = this.branch;
  }
  if (this.isNew && this.license && this.branch_id && this.constructor.db?.db) {
    // Never trust a caller-supplied snapshot for a new sale.
    this.wording_snapshot = await require('../services/document-wording-snapshot').capture(
      this.constructor.db.db.collection('settings'),
      this.license,
      this.branch_id
    );
  }

  const items = Array.isArray(this.items) ? this.items : [];
  let itemsTotal = 0;
  let itemsSubtotal = 0;
  let itemCount = 0;

  for (const item of items) {
    const qty = typeof item.quantity === 'number' ? item.quantity : Number(item.quantity) || 0;
    const lineTotal = typeof item.total === 'number' ? item.total : Number(item.total) || 0;
    itemsTotal += lineTotal;
    itemsSubtotal += lineTotal;
    itemCount += qty;
  }

  if (this.subtotal != null) {
    this.items_subtotal = this.subtotal;
  } else if (!this.items_subtotal) {
    this.items_subtotal = itemsSubtotal;
  }

  if (this.total != null) {
    this.items_total = this.total;
  } else if (!this.items_total) {
    this.items_total = itemsTotal;
  }

  if (!this.number_of_items || this.isNew || this.isModified('items')) {
    // PHP stores number_of_items as the number of item lines (sizeof($itemsale)),
    // not the total quantity. For legacy Live-Order sales, mirror that exactly.
    if (isLegacyPhpSale) {
      this.number_of_items = items.length;
    } else {
      this.number_of_items = itemCount;
    }
  }

  const totalAmount = typeof this.total === 'number' ? this.total : Number(this.total) || 0;
  const paidAmount =
    typeof this.paid_amount === 'number' ? this.paid_amount : Number(this.paid_amount) || 0;
  let balance = typeof this.balance === 'number' ? this.balance : Number(this.balance) || 0;

  // If legacy/ PHP-style flows (processSale) have already provided
  // explicit partial_balance and payment_pending, do not overwrite them
  // here. Only recompute when they are missing.
  const hasIncomingPartial =
    typeof this.partial_balance === 'number' && !Number.isNaN(this.partial_balance);
  const hasIncomingPending =
    typeof this.payment_pending === 'number' && !Number.isNaN(this.payment_pending);

  if (!hasIncomingPartial && !hasIncomingPending) {
    if (!balance && totalAmount && paidAmount <= totalAmount) {
      balance = totalAmount - paidAmount;
    }

    this.partial_balance = paidAmount;
    this.payment_pending = balance > 0 ? balance : 0;
  }

  // Sync PHP-style created_date/updated_date audit fields
  if (this.isModified('date') || !this.updated_date) {
    const baseDate = this.date || this.updated_date || this.created_date || new Date();
    this.updated_date = baseDate;
    if (!this.created_date) {
      this.created_date = baseDate;
    }
  } else if (!this.created_date) {
    this.created_date = this.date || this.updated_date || new Date();
  }

  // Sync PHP-style user/audit identifiers from created_by/updated_by when available
  // For legacy documents where created_by/updated_by were stored as ObjectIds,
  // keep backward compatibility by deriving *_id and user_id. For new
  // PHP-parity sales, created_by/updated_by are plain strings (username/email),
  // so these guards will safely skip.
  if (this.created_by && !this.created_by_id && mongoose.Types.ObjectId.isValid(this.created_by)) {
    this.created_by_id = this.created_by;
  }
  if (this.updated_by && !this.updated_by_id && mongoose.Types.ObjectId.isValid(this.updated_by)) {
    this.updated_by_id = this.updated_by;
  }
  if (!this.user_id && this.created_by && mongoose.Types.ObjectId.isValid(this.created_by)) {
    this.user_id = this.created_by;
  }

  if (!this.license && BaseModel && BaseModel.license) {
    this.license = BaseModel.license;
  }

  // For legacy PHP-style "Live-Order" sales, strip Node-only fields that
  // do not exist in the original PHP sales collection so that new
  // documents in Mongo are 1:1 replicas of PHP add-sale documents.
  if (isLegacyPhpSale) {
    // These fields are useful for extended Node flows but are not part of
    // the legacy PHP schema; remove them for Live-Order parity.
    this.set('customer_balance', undefined);
    this.set('sgst', undefined);
    this.set('number_of_items_return', undefined);
    this.set('payments', undefined);

    // Ensure optional PHP header fields are always present, even if blank.
    if (this.category_id === undefined || this.category_id === null) {
      this.set('category_id', '');
    }
    if (this.category_name === undefined || this.category_name === null) {
      this.set('category_name', '');
    }
    if (this.referrer_id === undefined || this.referrer_id === null) {
      this.set('referrer_id', '');
    }
    if (this.referrer_name === undefined || this.referrer_name === null) {
      this.set('referrer_name', '');
    }
    if (this.customer_email === undefined || this.customer_email === null) {
      this.set('customer_email', '');
    }

    // For Live-Order parity, rewrite each items[] entry to only contain
    // the PHP $itemsale structure fields, dropping all Node-only keys.
    const currentItems = Array.isArray(this.items) ? this.items : [];
    const lineIdentity = desktopReceiptLines(this, currentItems);
    const phpItems = currentItems.map((item) => {
      const src = item && typeof item.toObject === 'function' ? item.toObject() : item || {};

      return {
        ...(String(this.billing_transaction_id || '').startsWith('mobile:')
          ? require('../utils/order-line').identity(src)
          : lineIdentity(src)),
        ...(src.mobile_price_review ? { mobile_price_review: src.mobile_price_review } : {}),
        ...(src.unit_conversion ? { unit_conversion: src.unit_conversion } : {}),
        ...(src.pricing
          ? {
              pricing: src.pricing,
              unit_price: src.unit_price,
              item_base_price: src.item_base_price,
            }
          : {}),
        ...(src.receipt_mrp > 0 ? { receipt_mrp: src.receipt_mrp } : {}),
        sale_inline_item_price: src.sale_inline_item_price != null ? src.sale_inline_item_price : 0,
        sale_inline_discount_value:
          src.sale_inline_discount_value != null ? src.sale_inline_discount_value : 0,
        sale_inline_discount_pervalue:
          src.sale_inline_discount_pervalue != null ? src.sale_inline_discount_pervalue : 0,
        item_status: src.item_status != null ? src.item_status : '',
        return: src.return === true,
        item_name: src.item_name != null ? src.item_name : '',
        ...itemText.snapshot(src),
        item_sku: src.item_sku != null ? src.item_sku : '',
        ...require('../utils/kitchen-amount').snapshot(src),
        item_price: src.item_price != null ? src.item_price : 0,
        item_discount: src.item_discount != null ? src.item_discount : 0,
        item_discount_percentage:
          src.item_discount_percentage != null ? src.item_discount_percentage : 0,
        parcel_charge: Number(src.parcel_charge) || 0,
        item_quantity: src.item_quantity != null ? src.item_quantity : 0,
        item_available_quantity:
          src.item_available_quantity != null ? src.item_available_quantity : 0,
        item_id: src.item_id != null ? src.item_id : '',
        item_unit: src.item_unit != null ? src.item_unit : 'qty',
        total_amount: src.total_amount != null ? src.total_amount : 0,
        barcode_id: src.barcode_id != null ? src.barcode_id : '',
        company_price_total: src.company_price_total != null ? src.company_price_total : 0,
        category_id: src.category_id != null ? src.category_id : undefined,
        category_name: src.category_name != null ? src.category_name : '',
        supplier_id: src.supplier_id != null ? src.supplier_id : undefined,
        supplier_name: src.supplier_name != null ? src.supplier_name : '',
        item_description: src.item_description != null ? src.item_description : '',
        /*
         * The HSN or SAC code this line was billed under.
         *
         * Carried onto the SALE rather than looked up from the item when a
         * bill prints. A code can be corrected on the catalogue next month,
         * and a tax invoice reprinted afterwards has to say what was charged
         * at the time - a bill that quietly changes its own tax classification
         * on reprint is the kind of thing an audit finds.
         *
         * Empty for every sale made before this existed, which is why the
         * column only appears when a line actually carries one.
         */
        hsncode: src.hsncode != null ? String(src.hsncode) : '',
        modifiers: Array.isArray(src.modifiers) && src.modifiers.length ? src.modifiers : undefined,
        tax_components:
          Array.isArray(src.tax_components) && src.tax_components.length
            ? src.tax_components
            : undefined,
        tax: src.tax != null ? src.tax : 0,
        tax_type: src.tax_type != null ? src.tax_type : '',
        igst_tax: src.igst_tax != null ? src.igst_tax : 0,
        cgst_tax: src.cgst_tax != null ? src.cgst_tax : 0,
        sgst_tax: src.sgst_tax != null ? src.sgst_tax : 0,
        tax_name: src.tax_name != null ? src.tax_name : '',
        tax_amount: src.tax_amount != null ? src.tax_amount : 0,
        tax_fields: src.tax_fields != null ? src.tax_fields : undefined,
        track_inventory: src.track_inventory === true,
        negative_stock: src.negative_stock === true,
      };
    });

    this.set('items', phpItems);

    const normalizedItems = Array.isArray(this.items) ? this.items : [];
    for (const itemDoc of normalizedItems) {
      if (itemDoc && typeof itemDoc.set === 'function') {
        itemDoc.set('tax_rate', undefined);
        itemDoc.set('discount', undefined);
      }
    }
  }

  const changesArr = Array.isArray(this.changes) ? this.changes : [];
  if (changesArr.length) {
    const itemSkuMap = new Map();
    const itemsForMap = Array.isArray(this.items) ? this.items : [];

    for (const it of itemsForMap) {
      if (!it) continue;
      const src = it && typeof it.toObject === 'function' ? it.toObject() : it || {};

      const key = src && src.item_id != null ? String(src.item_id) : '';
      if (!key) continue;
      if (!itemSkuMap.has(key)) {
        const sku =
          src.item_sku != null ? src.item_sku : src.item_code != null ? src.item_code : '';
        itemSkuMap.set(key, sku);
      }
    }

    for (const change of changesArr) {
      const changeItems = Array.isArray(change && change.items) ? change.items : [];
      for (const changeItem of changeItems) {
        if (!changeItem) continue;
        if (changeItem.item_code === undefined || changeItem.item_code === null) {
          const id = changeItem.item_id != null ? String(changeItem.item_id) : '';
          let code = '';
          if (id && itemSkuMap.has(id)) {
            code = itemSkuMap.get(id) || '';
          }
          changeItem.item_code = code;
        }
      }
    }

    this.set('changes', changesArr);
  }
});

// PHP: getSaleQtyDetailModel
// Validate that the original sale quantities are still available in stock
// for the given sale id. Mirrors Api/src/model/sales_model.php::getSaleQtyDetailModel.
// Static method for exporting sales data (ported from PHP exportSalesOrder)
/*
 * Sales History's whitelisted sorts (bill total, item count, business date)
 * each walk one of these; created_date already rides the default listing.
 */
saleSchema.index(
  { source_invoice_id: 1, license: 1, branch_id: 1 },
  { partialFilterExpression: { source_invoice_id: { $exists: true } } }
);
saleSchema.index(
  { license: 1, branch_id: 1, 'salesperson_credit.at': 1 },
  { partialFilterExpression: { 'salesperson_credit.at': { $exists: true } } }
);
saleSchema.index({ license: 1, branch_id: 1, sales_total: -1 });
saleSchema.index({ license: 1, branch_id: 1, number_of_items: -1 });
saleSchema.index({ license: 1, branch_id: 1, date: -1 });
// Recent receipts use the id as a stable tie-breaker when timestamps coincide.
saleSchema.index({ license: 1, branch_id: 1, date: -1, _id: -1 });

saleSchema.index(
  { license: 1, billing_transaction_id: 1 },
  {
    unique: true,
    partialFilterExpression: { billing_transaction_id: { $type: 'string' } },
    name: 'unique_billing_transaction_per_license',
  }
);

const Sale = defineModel('Sale', saleSchema);

class LegacySaleModel {
  static collectionName = 'sales';

  static fields = {
    _id: { type: 'ObjectId', select: true, name: 'id' },
    branch_id: { type: 'ObjectId', select: true },
    logo: { type: 'String', select: true },
    branch_name: { type: 'String', select: true },
    paper_order: { type: 'Object', select: true },
    order_photos: { type: 'Array', select: true },
    origin: { type: 'Object', select: true },
    client: { type: 'Object', select: true },
    user_id: { type: 'String', select: true },
    user_name: { type: 'String', select: true },
    sales_id: { type: 'String', select: true },
    date: { type: 'Date', select: true },
    items: { type: 'Array', select: true },
    items_return: { type: 'Array', select: true },
    sale_process: { type: 'String', select: true },
    customer_id: { type: 'ObjectId', select: true },
    customer_name: { type: 'String', select: true },
    customer_address: { type: 'String', select: true },
    customer_phone: { type: 'String', select: true },
    customer_email: { type: 'String', select: true },
    customer_state: { type: 'String', select: true },
    place_of_supply: { type: 'String', select: true },
    customer_country: { type: 'String', select: true },
    customer_gst_type: { type: 'String', select: true },
    customer_gst_number: { type: 'String', select: true },
    customer_company_name: { type: 'String', select: true },
    payment_pending: { type: 'String', select: true },
    payment_mode: { type: 'String', select: true },
    partial_balance: { type: 'String', select: true },
    partial_check: { type: 'String', select: true },
    payment_description: { type: 'String', select: true },
    printing_address: { type: 'String', select: true },
    payment_status: { type: 'String', select: true },
    sales_description: { type: 'String', select: true },
    sales_total: { type: 'Number', select: true },
    sales_round_off: { type: 'Number', select: true },
    round_off: { type: 'Number', select: true },
    return_round_off: { type: 'Number', select: true },
    sales_sub_total: { type: 'Number', select: true },
    items_total: { type: 'Number', select: true },
    items_return_total: { type: 'Number', select: true },
    items_subtotal: { type: 'Number', select: true },
    items_return_subtotal: { type: 'Number', select: true },
    total_companyprice: { type: 'Number', select: true },
    tax: { type: 'Number', select: true },
    gst: { type: 'String', select: true },
    sgst: { type: 'Number', select: true },
    discount: { type: 'Number', select: true },
    return_tax: { type: 'Number', select: true },
    return_discount: { type: 'Number', select: true },
    number_of_items: { type: 'Number', select: true },
    number_of_items_return: { type: 'Number', select: true },
    created_date: { type: 'Date', select: true },
    updated_date: { type: 'Date', select: true },
    created_by_id: { type: 'ObjectId', select: false },
    created_by: { type: 'String', select: true },
    updated_by_id: { type: 'ObjectId', select: false },
    updated_by: { type: 'String', select: true },
    license: { type: 'ObjectId', select: false },
    wallet_amount: { type: 'Number', select: true },
    sale_extra_discount: { type: 'Number', select: true },
    extra_discount: { type: 'Number', select: true },
    coupon_code: { type: 'String', select: true },
    coupon_discount_value: { type: 'Number', select: true },
    coupon_pricing: { type: 'Object', select: true },
    loyalty_redeem_points: { type: 'Number', select: true },
    loyalty_redeem_value: { type: 'Number', select: true },
    tip_amount: { type: 'Number', select: true },
    tip_in_total: { type: 'Boolean', select: true },
    source_quote_id: { type: 'ObjectId', select: true },
    quote_price_honoured: { type: 'Boolean', select: true },
    source_invoice_id: { type: 'ObjectId', select: true },
    charges: { type: 'Mixed', select: true },
    outlet_id: { type: 'String', select: true },
    outlet_snapshot: { type: 'Mixed', select: true },
    room_reference: { type: 'String', select: true },
    discount_description: { type: 'String', select: true },
    return_extra_discount: { type: 'Number', select: true },
    extra_discount_type: { type: 'String', select: true },
    sale_method: { type: 'String', select: true },
    channel: { type: 'String', select: true },
    channel_partner: { type: 'String', select: true },
    fulfilment: { type: 'String', select: true },
    channel_commission: { type: 'Number', select: true },
    venue: { type: 'Object', select: true },
    venue_commission: { type: 'Number', select: true },
    delivery_fee: { type: 'Number', select: true },
    order: { type: 'String', select: true },
    multi_payment: { type: 'Array', select: true },
    table_id: { type: 'String', select: true },
    table_number: { type: 'String', select: true },
    dine_type: { type: 'String', select: true },
    person_count: { type: 'String', select: true },
    was_kot_proceeded: { type: 'Boolean', select: true },
    denomination_values: { type: 'Array', select: true },
  };
}

Sale.LegacySaleModel = LegacySaleModel;

/**
 * PHP: kioskReportPage()
 * Get kiosk sales report with pagination
 * @param {Object} value - { branchid, starting_date, ending_date, kiosk_method }
 * @param {Object} options - { page, limit }
 * @returns {Promise<Object>}
 */

/**
 * PHP: kioskSummaryReports()
 * Get kiosk sales summary with aggregation
 * @param {Object} value - { branchid, starting_date, ending_date, kiosk_method }
 * @returns {Promise<Object>}
 */

/**
 * PHP: kiosksGraphicalReportModel()
 * Get kiosk hourly payment chart data
 * @param {Object} value - { branchid, starting_date, ending_date, kiosk_method }
 * @returns {Promise<Object>}
 */

/**
 * PHP: kotDiscountReportPage($value, $options = [])
 * Get KOT discount reports - settled sales that originated from KOT with discounts
 *
 * @param {Object} data - Filter data with branchid array, starting_date, ending_date
 * @param {Object} options - Pagination options with limit and page
 * @returns {Promise<{status: boolean, total: number, list: Array, totals: Object}>}
 */

/**
 * PHP: kotTablewiseDetailsPage($value)
 * Get KOT table-wise detailed items report
 *
 * Returns one row per (sale, item) for the selected branch, date range
 * and optional list of table numbers.
 *
 * @param {Object} value - Filter data with branchid, starting_date, ending_date, tables[]
 * @returns {Promise<{status: boolean, data: Object, message: string}>}
 */
/**
 * PHP: updateOrderModel()
 * Update KOT order items and recalculate totals
 */
/**

/**
 * PHP: gstOneReportPage()
 * Generate GST-1 report with sales, returns, and product details
 */

/**
 * PHP: gstOneReportPageJson()
 * Generate GST-1 report in JSON format for GST portal
 */

/**
 * PHP: gstThreeReportPage()
 * Generate GST-3 report
 */

/**
 * Close sales payment
 * PHP: salesPaymentCloseModel()
 */

/**
 * PHP: sendDailySalesMail()
 * Send daily sales report email. Prefer Brevo when configured, otherwise
 * fall back to the generic email utility so the feature still works when
 * Sendinblue/Brevo is not set up.
 * @param {Object} input - { email, data: { product_details, payment_details, tax_details, branch_details, dine_details, table_summary, extra_discount } }
 * @returns {Promise<Object>}
 */
Sale.sendDailySalesMail = async function (input, shopTransport = null) {
  try {
    const { BrevoClient } = require('@getbrevo/brevo');
    const config = require('../config');

    // Currency sign (fallback)
    const currency = '₹'; // You can get this from settings if needed

    // Totals + product rows
    const product_values = [];
    let qty_total = 0;
    let price_total = 0; // subtotal sum
    let amount_total = 0; // grand total (incl tax)
    let profit_total = 0;
    let tax_total = 0;

    if (input.data?.product_details && Array.isArray(input.data.product_details)) {
      input.data.product_details.forEach((val, idx) => {
        const pQty = parseFloat(val.product_qty || 0);
        const pSubtotal = parseFloat(val.product_subtotal || 0);
        const pTotal = parseFloat(val.product_total || 0);
        const pProfit = parseFloat(val.product_profit || 0);
        const pTax = parseFloat(val.product_tax || 0);
        const pDiscount = parseFloat(val.product_discount || 0);

        qty_total += pQty;
        price_total += pSubtotal;
        amount_total += pTotal;
        profit_total += pProfit;
        tax_total += pTax;

        product_values[idx] = {
          product_name: val.product_name || '',
          product_sku: val.product_sku || '',
          product_qty: pQty,
          product_total: `${currency} ${pTotal.toFixed(2)}`,
          product_price: `${currency} ${pSubtotal.toFixed(2)}`,
          product_profit: `${currency} ${pProfit.toFixed(2)}`,
          product_discount: `-${currency} ${pDiscount.toFixed(2)}`,
          product_tax: `${currency} ${pTax.toFixed(2)}`,
        };
      });
    }

    // Payment rows + tender total
    const payment_values = [];
    let tender_total = 0;

    if (input.data?.payment_details && Array.isArray(input.data.payment_details)) {
      input.data.payment_details.forEach((c, i) => {
        const sale_payment = parseFloat(c.sale_payment || 0);
        tender_total += sale_payment;

        payment_values[i] = {
          payment_mode: c.payment_mode || '',
          sale_payment: `${currency} ${sale_payment.toFixed(2)}`,
        };
      });
    }

    // Taxes: use aggregated tax_details directly
    const taxValues = [];
    if (input.data?.tax_details && Array.isArray(input.data.tax_details)) {
      input.data.tax_details.forEach((row, j) => {
        const tax_name = row.tax_name || '';
        const total_tax = parseFloat(row.total_tax || 0);

        taxValues[j] = {
          tax_name: tax_name,
          amount: `${currency} ${total_tax.toFixed(2)}`,
        };
      });
    }

    // Table options flag
    const tableOptionsEnabled = false; // Set based on your settings

    // Dine Type (aggregated from API, with Pax)
    const dineValues = [];
    let dine_count_total = 0;
    let dine_amount_total = 0;
    let dine_pax_total = 0;

    if (tableOptionsEnabled && input.data?.dine_details && Array.isArray(input.data.dine_details)) {
      input.data.dine_details.forEach((drow, k) => {
        const dType = drow.dine_type || 'Unknown';
        const dCount = parseInt(drow.dine_count || 0);
        const dAmount = parseFloat(drow.dine_amount || 0);

        let rawPax = 0;
        if (drow.dine_pax !== undefined) {
          rawPax = parseFloat(drow.dine_pax);
        } else if (drow.pax !== undefined) {
          rawPax = parseFloat(drow.pax);
        } else if (drow.person_count !== undefined) {
          rawPax = parseFloat(drow.person_count);
        }

        const paxDisplay = rawPax > 0 ? rawPax : '';
        if (rawPax > 0) {
          dine_pax_total += rawPax;
        }

        dine_count_total += dCount;
        dine_amount_total += dAmount;

        dineValues[k] = {
          dine_type: dType,
          dine_count: dCount,
          dine_pax: paxDisplay,
          dine_amount: `${currency} ${dAmount.toFixed(2)}`,
        };
      });
    }

    // Table-wise summary
    const tableValues = [];
    let table_amount_total = 0;
    let table_pax_total = 0;

    if (
      tableOptionsEnabled &&
      input.data?.table_summary &&
      Array.isArray(input.data.table_summary)
    ) {
      input.data.table_summary.forEach((trow, idx) => {
        const tableNumber = trow.name || (trow.table_number ? String(trow.table_number) : '');
        if (!tableNumber) return;

        const tAmount = parseFloat(trow.total_amount || 0);
        const rawTablePax = parseFloat(trow.table_pax || 0);

        const tablePaxDisplay = rawTablePax > 0 ? rawTablePax : '';
        if (rawTablePax > 0) {
          table_pax_total += rawTablePax;
        }

        table_amount_total += tAmount;

        tableValues[idx] = {
          table_name: tableNumber,
          table_pax: tablePaxDisplay,
          table_amount: `${currency} ${tAmount.toFixed(2)}`,
        };
      });
    }

    // Branch details
    const branch = input.data?.branch_details || {};
    const from_date = branch.from_date || '';
    const to_date = branch.to_date || '';
    const sales_type = branch.sales_type || 'Daily';

    // Brevo / Sendinblue setup
    const apiKey =
      config.sendinblue_key || process.env.SENDINBLUE_KEY || process.env.BREVO_API_KEY || '';

    /* Owner rule: a shop that configured its own SMTP sends through it -
       before Brevo, before the platform chain. */
    if (shopTransport && shopTransport.shopOwned) {
      const subject = ((sales_type ? sales_type + ' ' : '') + 'sales report').trim();
      /* The layout every mail wears now - a report over shop SMTP was the
         last plain-text straggler. */
      const { brandFor, renderEmail, kvBlock } = require('../utils/email-layout');
      const brand = brandFor(shopTransport.branch || { branch_name: branch.branch_name });
      await shopTransport.transporter.sendMail({
        from: `${branch.branch_name || 'Posnic POS'} <${shopTransport.from}>`,
        to: input.email,
        subject,
        html: renderEmail({
          brand,
          title: subject.charAt(0).toUpperCase() + subject.slice(1),
          preheader: `Sales from ${from_date || '-'} to ${to_date || '-'}`,
          bodyHtml: kvBlock([
            ['Period', `${from_date || '-'} to ${to_date || '-'}`],
            ['Total quantity', qty_total],
            ['Subtotal', `${currency} ${price_total.toFixed(2)}`],
            ['Grand total', `${currency} ${amount_total.toFixed(2)}`],
            ['Profit', `${currency} ${profit_total.toFixed(2)}`],
            ['Tax total', `${currency} ${tax_total.toFixed(2)}`],
            ['Tender total', `${currency} ${tender_total.toFixed(2)}`],
          ]),
        }),
      });
      return { status: true, data: { sent: true }, message: 'Mail sent successfully' };
    }

    if (apiKey) {
      // Preferred path: use Brevo transactional template
      const client = new BrevoClient({ apiKey });

      const emailData = {
        to: [{ email: input.email || '' }],
        templateId: 6, // Brevo template ID
        params: {
          fromdate: from_date,
          todate: to_date,
          heading: (sales_type ? sales_type + ' ' : '') + 'sales report',

          qty_total: qty_total,
          price_total: `${currency} ${price_total.toFixed(2)}`,
          amount_total: `${currency} ${amount_total.toFixed(2)}`,
          profit_total: `${currency} ${profit_total.toFixed(2)}`,
          tender_total: `${currency} ${tender_total.toFixed(2)}`,
          tax_total: `${currency} ${tax_total.toFixed(2)}`,
          dine_count_total: dine_count_total,
          dine_amount_total: `${currency} ${dine_amount_total.toFixed(2)}`,
          dine_pax_total: dine_pax_total > 0 ? dine_pax_total : '',
          table_amount_total: `${currency} ${table_amount_total.toFixed(2)}`,
          table_pax_total: table_pax_total > 0 ? table_pax_total : '',

          store: branch,
          product: product_values,
          tax: taxValues,
          tender: payment_values,
          dine: dineValues,
          tables: tableValues,
          extra_discount: `${currency} ${parseFloat(
            input.data?.extra_discount?.total_sale_extra_discount || 0
          ).toFixed(2)}`,
        },
        headers: {
          'X-Mailin-custom': 'custom_header_1:custom_value_1|custom_header_2:custom_value_2',
        },
      };

      const result = await client.transactionalEmails.sendTransacEmail(emailData);
      return {
        status: true,
        data: result,
        message: 'Mail sent successfully',
      };
    }

    // Fallback: no Brevo key configured. Use the generic email helper which
    // itself falls back to a safe transport in development when SMTP is
    // missing, so we do not block the Quick Sale report feature.
    const subject = ((sales_type ? sales_type + ' ' : '') + 'sales report').trim();
    const messageLines = [
      `Sales report from ${from_date || '-'} to ${to_date || '-'}`,
      '',
      `Total quantity: ${qty_total}`,
      `Subtotal: ${currency} ${price_total.toFixed(2)}`,
      `Grand total: ${currency} ${amount_total.toFixed(2)}`,
      `Profit: ${currency} ${profit_total.toFixed(2)}`,
      `Tax total: ${currency} ${tax_total.toFixed(2)}`,
      `Tender total: ${currency} ${tender_total.toFixed(2)}`,
    ];

    await sendEmail({
      email: input.email,
      subject,
      message: messageLines.join('\n'),
    });

    return {
      status: true,
      data: null,
      message: 'Mail sent successfully',
    };
  } catch (error) {
    console.error('Error in sendDailySalesMail:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Mail failed',
    };
  }
};

/**
 * Generate Razorpay QR code for payment
 * @param {number} amount - Payment amount
 * @returns {Promise<Object>} Response with QR code data
 */
Sale.generateQrCodeModel = async function (amount) {
  try {
    const Razorpay = require('razorpay');
    const config = require('../config');
    const moment = require('moment-timezone');

    // Get payment gateway credentials from branch settings
    const branchId = BaseModel.currentBranch;
    const license = BaseModel.license;

    console.log('branchId:', branchId, 'type:', typeof branchId);
    console.log('license:', license, 'type:', typeof license);

    if (!branchId || !license) {
      throw new Error('Branch ID and license are required');
    }

    // Get branch settings to retrieve Razorpay credentials
    // Use raw collection because payment_gateway is stored as object but schema defines it as array
    const ObjectId = mongoose.Types.ObjectId;
    const queryId = branchId instanceof ObjectId ? branchId : new ObjectId(branchId);

    console.log('Querying branch with _id:', queryId);

    // Try 'branches' collection first (plural)
    let branchCollection = currentConnection(mongoose.connection).collection('branches');
    let branch = await branchCollection.findOne({ _id: queryId });

    // If not found, try 'branch' (singular)
    if (!branch) {
      console.log('Not found in branches, trying branch collection');
      branchCollection = currentConnection(mongoose.connection).collection('branch');
      branch = await branchCollection.findOne({ _id: queryId });
    }

    console.log('Branch found:', branch ? 'yes' : 'no');

    if (!branch) {
      throw new Error('Branch not found');
    }

    // Nothing about the gateway configuration is logged here, and that is
    // deliberate.
    //
    // This block used to dump `branch.payment_gateway` and `branch.settings`
    // whole, then print the Razorpay key id on its own line - while carefully
    // masking the secret two lines further down. The mask was pointless: the
    // object dumped above it contained the same secret in full. Every payment
    // wrote a live gateway credential into a log file that sits on a shop
    // counter and travels to us in support bundles.
    //
    // If this needs debugging again, log which source won - `payment_gateway`
    // or `settings` - and never the values.

    // payment_gateway can be an object, or might be in settings
    let paymentGatewayConfig = branch.payment_gateway || {};

    // If payment_gateway is empty array or object, check settings
    if (
      (!paymentGatewayConfig ||
        (Array.isArray(paymentGatewayConfig) && paymentGatewayConfig.length === 0) ||
        Object.keys(paymentGatewayConfig).length === 0) &&
      branch.settings?.payment_gateway
    ) {
      paymentGatewayConfig = branch.settings.payment_gateway;
    }
    /* Stored encrypted; decryptField passes through anything written before
       that change, so a shop configured on an older build still works. */
    const { decryptField } = require('../utils/secret-field');
    const paymentKey = decryptField(paymentGatewayConfig.key) || config.razorpay.keyId;
    const paymentSecret = decryptField(paymentGatewayConfig.secret) || config.razorpay.keySecret;

    if (!paymentKey || !paymentSecret) {
      throw new Error('Razorpay credentials not configured');
    }

    const api = new Razorpay({
      key_id: paymentKey,
      key_secret: paymentSecret,
    });

    // Calculate close_by timestamp (15 minutes from now)
    const timeZone = branch.time_zone || BaseModel.currentTimeZone || 'Asia/Kolkata';
    const now = moment().tz(timeZone);
    const closeBy = now.add(15, 'minutes').unix();

    // Create QR code
    const qrCodeResponse = await api.qrCode.create({
      type: 'upi_qr',
      name: 'Store Front Display',
      usage: 'single_use',
      fixed_amount: 1,
      payment_amount: parseFloat(amount) * 100, // Convert to paise
      description: 'For Store 1',
      close_by: closeBy,
      notes: { purpose: 'Test UPI QR code notes' },
    });

    // Store QR data in payment collection
    const Payment = currentConnection(mongoose.connection).collection('payment');
    const qrData = {
      id: qrCodeResponse.id,
      entity: qrCodeResponse.entity,
      created_at: qrCodeResponse.created_at,
      name: qrCodeResponse.name,
      usage: qrCodeResponse.usage,
      type: qrCodeResponse.type,
      image_url: qrCodeResponse.image_url,
      payment_amount: qrCodeResponse.payment_amount,
      status: qrCodeResponse.status,
      description: qrCodeResponse.description,
      fixed_amount: qrCodeResponse.fixed_amount,
      payments_amount_received: qrCodeResponse.payments_amount_received,
      payments_count_received: qrCodeResponse.payments_count_received,
      notes: qrCodeResponse.notes,
      customer_id: qrCodeResponse.customer_id,
      close_by: qrCodeResponse.close_by,
      payment_status: 'active',
      branch_id: branchId,
      license: license,
    };

    await Payment.insertOne(qrData);

    const responseData = {
      id: qrCodeResponse.id,
      image_url: qrCodeResponse.image_url,
    };

    return {
      status: true,
      data: responseData,
      message: 'QR Code Generate successfully',
    };
  } catch (error) {
    console.error('Error in generateQrCodeModel:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Failed to generate QR code',
    };
  }
};

const resolveKioskBranch = async (branchId) => {
  if (!branchId) return null;
  const ObjectId = mongoose.Types.ObjectId;
  const queryId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : null;
  const collections = ['branches', 'branch'];

  for (const name of collections) {
    const collection = currentConnection(mongoose.connection).collection(name);
    const query = queryId
      ? { $or: [{ 'online_ordering.store_id': branchId }, { _id: queryId }] }
      : { 'online_ordering.store_id': branchId };
    const branch = await collection.findOne(query);
    if (branch) return branch;
  }

  return null;
};

const withBranchContext = async (branch, handler) => {
  const previous = {
    currentBranch: BaseModel.currentBranch,
    license: BaseModel.license,
    currentTimeZone: BaseModel.currentTimeZone,
  };

  BaseModel.currentBranch = branch?._id || previous.currentBranch;
  BaseModel.license = branch?.license || previous.license;
  if (branch?.time_zone) {
    BaseModel.currentTimeZone = branch.time_zone;
  }

  try {
    return await handler();
  } finally {
    BaseModel.currentBranch = previous.currentBranch;
    BaseModel.license = previous.license;
    BaseModel.currentTimeZone = previous.currentTimeZone;
  }
};

Sale.generateRazorPayQrCodekioskModel = async function (data = {}) {
  try {
    const branch = await resolveKioskBranch(data.branchId);
    if (!branch) {
      return { status: false, data: null, message: 'Branch not found' };
    }

    return await withBranchContext(branch, () => Sale.generateQrCodeModel(data.amount));
  } catch (error) {
    console.error('Error in generateRazorPayQrCodekioskModel:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Failed to generate QR code',
    };
  }
};

Sale.getRazorPayQrStatusModel = async function (data = {}) {
  try {
    const branch = await resolveKioskBranch(data.branchId);
    if (!branch) {
      return { status: false, data: null, message: 'Branch not found' };
    }
    if (!data.qr_code_id) {
      return { status: false, data: null, message: 'QR code ID is required' };
    }

    return await withBranchContext(branch, () => Sale.getQrStatusModel(data.qr_code_id));
  } catch (error) {
    console.error('Error in getRazorPayQrStatusModel:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Failed to get QR status',
    };
  }
};

Sale.razorPayQrCodeCloseModel = async function (data = {}) {
  try {
    const branch = await resolveKioskBranch(data.branchId);
    if (!branch) {
      return { status: false, data: null, message: 'Branch not found' };
    }
    if (!data.qr_code_id) {
      return { status: false, data: null, message: 'QR code ID is required' };
    }

    return await withBranchContext(branch, () => Sale.qrCodeCloseModel(data.qr_code_id));
  } catch (error) {
    console.error('Error in razorPayQrCodeCloseModel:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Failed to close QR code',
    };
  }
};

/**
 * Close Razorpay QR code
 * @param {string} id - QR code ID
 * @returns {Promise<Object>} Response with close status
 */
Sale.qrCodeCloseModel = async function (id) {
  try {
    const Razorpay = require('razorpay');
    const config = require('../config');

    // Get payment gateway credentials from branch settings
    const branchId = BaseModel.currentBranch;
    const license = BaseModel.license;

    if (!branchId || !license) {
      throw new Error('Branch ID and license are required');
    }

    // Get branch settings to retrieve Razorpay credentials
    let branchCollection = currentConnection(mongoose.connection).collection('branches');
    const ObjectId = mongoose.Types.ObjectId;
    const queryId = branchId instanceof ObjectId ? branchId : new ObjectId(branchId);

    let branch = await branchCollection.findOne({ _id: queryId });

    if (!branch) {
      branchCollection = currentConnection(mongoose.connection).collection('branch');
      branch = await branchCollection.findOne({ _id: queryId });
    }

    if (!branch) {
      throw new Error('Branch not found');
    }

    // Get payment gateway config
    let paymentGatewayConfig = branch.payment_gateway || {};
    if (
      (!paymentGatewayConfig ||
        (Array.isArray(paymentGatewayConfig) && paymentGatewayConfig.length === 0) ||
        Object.keys(paymentGatewayConfig).length === 0) &&
      branch.settings?.payment_gateway
    ) {
      paymentGatewayConfig = branch.settings.payment_gateway;
    }

    /* Stored encrypted; decryptField passes through anything written before
       that change, so a shop configured on an older build still works. */
    const { decryptField } = require('../utils/secret-field');
    const paymentKey = decryptField(paymentGatewayConfig.key) || config.razorpay.keyId;
    const paymentSecret = decryptField(paymentGatewayConfig.secret) || config.razorpay.keySecret;

    if (!paymentKey || !paymentSecret) {
      throw new Error('Razorpay credentials not configured');
    }

    const api = new Razorpay({
      key_id: paymentKey,
      key_secret: paymentSecret,
    });

    // Close the QR code using Razorpay API
    // The close method is available on the fetched QR code object
    const qrCodeInstance = await api.qrCode.fetch(id);

    // Make a PATCH request to close the QR code
    const axios = require('axios');
    const auth = Buffer.from(`${paymentKey}:${paymentSecret}`).toString('base64');

    await axios({
      method: 'POST',
      url: `https://api.razorpay.com/v1/payments/qr_codes/${id}/close`,
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
    });

    return {
      status: true,
      data: 'ok',
      message: 'QR code closed successfully',
    };
  } catch (error) {
    console.error('Error in qrCodeCloseModel:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Failed to close QR code',
    };
  }
};

/**
 * Get QR code payment status from webhook
 * @param {string} id - QR code ID
 * @returns {Promise<Object>} Response with payment status
 */
Sale.getQrStatusModel = async function (id) {
  try {
    const RazorpayWebhook = currentConnection(mongoose.connection).collection('razorpay_webhook');

    const responseData = await RazorpayWebhook.findOne(
      { 'payload.qr_code.entity.id': id },
      { sort: { _id: -1 } }
    );

    const Payment = currentConnection(mongoose.connection).collection('payment');
    const paymentDoc = await Payment.findOne({ id });
    const paymentTransactionId = paymentDoc?._id?.toString() || null;

    // If webhook data exists, return it
    if (responseData) {
      // Check for payment data (may not exist in QR-only webhooks)
      const paymentEntity = responseData.payload?.payment?.entity || null;
      const paymentStatus = paymentEntity?.status || null;
      const transactionId = paymentTransactionId || responseData._id?.toString() || null;
      const items = paymentEntity
        ? [paymentEntity]
        : paymentStatus
          ? [{ status: paymentStatus }]
          : [];

      const status = {
        id: transactionId,
        transactionId,
        items,
        payment_status: paymentStatus,
        qr_status: responseData.payload?.qr_code?.entity?.status || null,
        event: responseData.event || null,
      };

      return {
        status: true,
        data: status,
        message: 'QR status retrieved successfully',
      };
    }

    // If no webhook data, fetch directly from Razorpay API
    const Razorpay = require('razorpay');
    const config = require('../config');

    // Get payment gateway credentials from branch settings
    const branchId = BaseModel.currentBranch;
    const license = BaseModel.license;

    if (!branchId || !license) {
      return {
        status: false,
        data: null,
        message: 'No webhook data found for this QR code',
      };
    }

    // Get branch settings to retrieve Razorpay credentials
    let branchCollection = currentConnection(mongoose.connection).collection('branches');
    const ObjectId = mongoose.Types.ObjectId;
    const queryId = branchId instanceof ObjectId ? branchId : new ObjectId(branchId);

    let branch = await branchCollection.findOne({ _id: queryId });

    if (!branch) {
      branchCollection = currentConnection(mongoose.connection).collection('branch');
      branch = await branchCollection.findOne({ _id: queryId });
    }

    if (!branch) {
      return {
        status: false,
        data: null,
        message: 'No webhook data found for this QR code',
      };
    }

    // Get payment gateway config
    let paymentGatewayConfig = branch.payment_gateway || {};
    if (
      (!paymentGatewayConfig ||
        (Array.isArray(paymentGatewayConfig) && paymentGatewayConfig.length === 0) ||
        Object.keys(paymentGatewayConfig).length === 0) &&
      branch.settings?.payment_gateway
    ) {
      paymentGatewayConfig = branch.settings.payment_gateway;
    }

    /* Stored encrypted; decryptField passes through anything written before
       that change, so a shop configured on an older build still works. */
    const { decryptField } = require('../utils/secret-field');
    const paymentKey = decryptField(paymentGatewayConfig.key) || config.razorpay.keyId;
    const paymentSecret = decryptField(paymentGatewayConfig.secret) || config.razorpay.keySecret;

    if (!paymentKey || !paymentSecret) {
      return {
        status: false,
        data: null,
        message: 'No webhook data found for this QR code',
      };
    }

    const api = new Razorpay({
      key_id: paymentKey,
      key_secret: paymentSecret,
    });

    // Fetch QR code details from Razorpay
    const qrCode = await api.qrCode.fetch(id);

    const paymentStatus = qrCode.payments_count_received > 0 ? 'captured' : null;
    const status = {
      id: qrCode.id,
      transactionId: paymentTransactionId,
      items: paymentStatus ? [{ status: paymentStatus }] : [],
      payment_status: paymentStatus,
      qr_status: qrCode.status,
      event: null,
      payments_amount_received: qrCode.payments_amount_received,
      payments_count_received: qrCode.payments_count_received,
    };

    return {
      status: true,
      data: status,
      message: 'QR status retrieved successfully',
    };
  } catch (error) {
    console.error('Error in getQrStatusModel:', error);
    return {
      status: false,
      data: null,
      message: error.message || 'Failed to get QR status',
    };
  }
};

/**
 * PHP: kioskOrderModel($data)
 * Process a kiosk order - calculate item totals, generate sales_id,
 * find/create customer, insert sale document, return receipt data.
 * Ported from Api/src/model/sales_model.php lines 8297-8764.
 */
Sale.kioskOrderModel = async function (data) {
  try {
    const ObjectId = mongoose.Types.ObjectId;
    const branchCollection = currentConnection(mongoose.connection).collection('branches');
    const branchDoc = await branchCollection.findOne({
      'online_ordering.store_id': data.branch,
    });
    if (!branchDoc) {
      return { status: false, data: null, message: 'Branch not found' };
    }

    const items = data.items;
    const itemResponse = [];
    const itemsale = [];
    const total_data = [];
    const total_company_data = [];
    const discount_data = [];
    const tax_data = [];
    const subtotal_data = [];

    const itemCollection = currentConnection(mongoose.connection).collection('items');

    for (const item of items) {
      let itemSubTaxTotalCalculation = 0.0;
      let itemDiscountAmountMultiple = 0.0;
      let itemDiscountPercentageMultiple = 0.0;
      const itemQuantity = parseFloat(item.item_quantity);

      const doc = await itemCollection.findOne({
        _id: new ObjectId(item.item_id),
        license: branchDoc.license,
      });
      if (!doc) {
        return {
          status: false,
          data: null,
          message: 'This product has already been removed, so you can not modify anything.',
        };
      }

      const discountAmount = parseFloat(doc.discount_amount) || 0;
      const discountPercentage = parseFloat(doc.discount_percentage) || 0;
      const authority = require('../services/pricing-authority');
      let pricing;
      try {
        pricing = authority.resolve({
          product: doc,
          branch: branchDoc,
          submitted: item.unit_price ?? item.item_price ?? item.price,
          channel: 'kiosk',
        });
      } catch (error) {
        return authority.failure(error);
      }
      const sellingPrice = pricing.selling_price;
      const itemAmount = sellingPrice * itemQuantity;
      const companyPrice = itemQuantity * (parseFloat(doc.company_price) || 0);
      total_company_data.push({ company_amount: companyPrice });

      const itemTax = parseFloat(doc.tax) || 0;
      let itemDiscountAmountTotalCalculation = 0;

      /*
       * T1: the ONE tax engine (tax-engine.js) computes this line - the
       * same six branches this block carried verbatim until the swap. The
       * recalc path has no legacy GST fallback, so gstAmount stays 0, and
       * the PHP-quirk locals the code below reads are reproduced exactly.
       */
      const engineLine = computeLineTax({
        itemAmount,
        sellingPrice,
        itemQuantity,
        itemTax,
        taxType: doc.tax_type,
        discountAmount,
        discountPercentage,
        gstAmount: 0,
      });
      itemDiscountAmountTotalCalculation = engineLine.total;
      itemSubTaxTotalCalculation = engineLine.tax;
      itemDiscountAmountMultiple = discountAmount > 0 ? discountAmount * itemQuantity : 0;
      itemDiscountPercentageMultiple =
        !(discountAmount > 0) && discountPercentage > 0 ? discountPercentage : 0;
      total_data.push({ totalsales_Amount: engineLine.total });
      tax_data.push({ tax_amount: engineLine.tax });
      discount_data.push({ discount_amount: engineLine.discount });
      subtotal_data.push({ subtotal_amount: engineLine.subtotal });

      // Running totals
      const sale_tot_amount = total_data.reduce((s, i) => s + i.totalsales_Amount, 0);
      const sale_subtotal_amount = subtotal_data.reduce((s, i) => s + i.subtotal_amount, 0);
      const sale_discount_amount = discount_data.reduce((s, i) => s + i.discount_amount, 0);
      const sale_tax_amount = tax_data.reduce((s, i) => s + i.tax_amount, 0);
      const sale_company_amount = total_company_data.reduce((s, i) => s + i.company_amount, 0);

      const availableQty = parseFloat(doc.available_quantity) || 0;
      const igst_value = 0.0;
      let csgst_value = (parseFloat(item.gst) || 0) / 2;
      if (branchDoc.indian_gst === 'gst_on') {
        csgst_value = (parseFloat(item.gst) || 0) / 2;
      }

      // Base price for inclusive tax
      let basePrice = sellingPrice;
      if (doc.tax_type === 'inclusive' && itemTax > 0) {
        basePrice = (sellingPrice * 100) / (100 + itemTax);
      }

      let discount_percentage_value = 0.0;
      if (discountPercentage > 0) {
        discount_percentage_value = (basePrice * discountPercentage) / 100;
      }

      itemResponse.push({
        item_name: doc.name,
        ...itemText.snapshot(doc),
        item_quantity: parseFloat(item.item_quantity),
        item_price: basePrice * parseFloat(item.item_quantity),
        item_base_price: basePrice,
        item_discount: discountAmount * parseFloat(item.item_quantity),
        item_discount_percentage: discount_percentage_value * parseFloat(item.item_quantity),
        item_tax: parseFloat(itemSubTaxTotalCalculation),
        item_total: parseFloat(itemDiscountAmountTotalCalculation),
        total_amount: parseFloat(itemDiscountAmountTotalCalculation),
        tax_type: doc.tax_type,
      });

      itemsale.push({
        pricing,
        sale_inline_item_price: sellingPrice,
        sale_inline_discount_value: discountAmount,
        sale_inline_discount_pervalue: discountPercentage,
        item_status: 'Add',
        return: false,
        item_name: doc.name,
        ...itemText.snapshot(doc),
        item_sku: doc.itemid,
        item_price: sellingPrice,
        item_discount: parseFloat(discountAmount),
        item_discount_percentage: parseInt(discountPercentage),
        item_quantity: parseFloat(item.item_quantity),
        item_available_quantity: parseFloat(availableQty),
        item_id: item.item_id || '',
        item_unit: doc.item_unit || 'qty',
        total_amount: parseFloat(itemDiscountAmountTotalCalculation),
        barcode_id: doc.barcode_id,
        company_price_total: parseFloat(companyPrice),
        category_id: doc.category_id,
        category_name: doc.category_name,
        supplier_id: doc.supplier_id,
        supplier_name: doc.supplier_name,
        tax: parseFloat(doc.tax) || 0,
        tax_type: doc.tax_type,
        igst_tax: parseFloat(igst_value),
        cgst_tax: parseFloat(csgst_value),
        sgst_tax: parseFloat(csgst_value),
        tax_name: doc.tax_name,
        tax_amount: parseFloat(item.gst) || 0,
        tax_fields: doc.tax_fields,
        track_inventory: doc.track_inventory,
        negative_stock: doc.negative_stock ?? false,
      });
    }

    // Final totals after all items
    const sale_tot_amount_final = total_data.reduce((s, i) => s + i.totalsales_Amount, 0);
    const sale_subtotal_amount = subtotal_data.reduce((s, i) => s + i.subtotal_amount, 0);
    const sale_discount_amount = discount_data.reduce((s, i) => s + i.discount_amount, 0);
    const sale_tax_amount = tax_data.reduce((s, i) => s + i.tax_amount, 0);
    const sale_company_amount = total_company_data.reduce((s, i) => s + i.company_amount, 0);

    // Generate date
    const now = new Date();
    const mongoDate = now;

    // Generate sales_id
    const saleCollection = currentConnection(mongoose.connection).collection('sales');
    const lastRecord = await saleCollection.findOne(
      { branch_id: branchDoc._id, license: branchDoc.license },
      { sort: { _id: -1 }, limit: 1 }
    );

    const prefixValue = branchDoc.sales_prefix || 'INV';
    let incrementVal = '000001';
    if (lastRecord && lastRecord.sales_id) {
      const subStringValue = lastRecord.sales_id.substring(3);
      const countValue = parseInt(subStringValue, 10) + 1;
      incrementVal = String(countValue).padStart(6, '0');
    }
    const prefixId = prefixValue + incrementVal;

    const insertData = {
      branch_id: branchDoc._id,
      branch_name: branchDoc.branch_name,
      printing_address: (branchDoc.printing_address || '').trim(),
      sales_id: prefixId,
      wallet_amount: 0.0,
      created_date: mongoDate,
      created_by: branchDoc.created_by,
      created_by_id: branchDoc.created_by_id,
      license: branchDoc.license,
    };

    const extraDiscount = 0.0;
    const salesExtraDiscount = extraDiscount;
    const itemsTotAmount = sale_tot_amount_final - extraDiscount;
    const roundOffValue =
      branchDoc.roundOff === true ? Math.round(itemsTotAmount) - itemsTotAmount : 0;
    const saleTotAmount = branchDoc.roundOff === true ? Math.round(itemsTotAmount) : itemsTotAmount;
    const partialCheck = false;
    const partialBalance = saleTotAmount;
    const paymentStatus = 'Paid';
    const paymentPending = 0.0;

    // Find or create customer
    const mobile = data.customerMobile || '';
    const last10 = mobile.replace(/\D/g, '').slice(-10);
    const customerCollection = currentConnection(mongoose.connection).collection('customers');
    let customerDetails = null;
    if (last10) {
      customerDetails = await customerCollection.findOne({
        phone: { $regex: new RegExp('^(\\+91)?' + last10 + '$') },
        license: branchDoc.license,
        branch_id: branchDoc._id,
      });
    }

    const customerCategoryId = customerDetails?.category_id || '';
    const customerCategoryName = customerDetails?.category_name || '';
    const customerReferrerId = customerDetails?.referrer_id || '';
    const customerReferrerName = customerDetails?.referrer_name || '';
    const customer_name = customerDetails?.name || 'Kiosk customer';
    const customer_address = customerDetails?.address || '';
    const customer_phone = customerDetails?.phone || data.customerMobile || '';
    const customer_email = customerDetails?.email || '';
    const customer_city = customerDetails?.city || branchDoc.city || '';
    const customer_state = customerDetails?.state || branchDoc.state || '';
    const customer_country = customerDetails?.country || branchDoc.country || '';
    const country_sort = branchDoc.sortname || 'IN';
    const customer_gst_type = customerDetails?.gst_type || 'consumer';
    const customer_gst_number = customerDetails?.gst_number || '';
    const customer_company_name = customerDetails?.company_name || '';
    const customer_gst = branchDoc.indian_gst === 'gst_on' ? 'enable' : 'disable';

    let customer_id;
    if (!customerDetails) {
      const insertResult = await customerCollection.insertOne({
        branch_id: branchDoc._id,
        branch_name: branchDoc.branch_name,
        created_date: mongoDate,
        created_by: branchDoc.created_by,
        created_by_id: branchDoc.created_by_id,
        name: customer_name,
        date: mongoDate,
        email: customer_email,
        phone: customer_phone,
        address: customer_address,
        country: customer_country,
        city: customer_city,
        category_id: customerCategoryId,
        category_name: customerCategoryName,
        referrer_id: customerReferrerId,
        referrer_name: customerReferrerName,
        state: customer_state,
        partial_balance: false,
        gst_type: customer_gst_type,
        gst_number: customer_gst_number,
        gst: customer_gst,
        updated_date: mongoDate,
        updated_by: branchDoc.updated_by,
        updated_by_id: branchDoc.updated_by_id,
        license: branchDoc.license,
      });
      customer_id = insertResult.insertedId;
    } else {
      customer_id = customerDetails._id;
    }

    const updateData = {
      date: mongoDate,
      sale_process: 'Add',
      user_id: branchDoc.online_ordering ? branchDoc.online_ordering.user_id || null : null,
      user_name: branchDoc.online_ordering ? branchDoc.online_ordering.user_name || null : null,
      category_id: customerCategoryId,
      category_name: customerCategoryName,
      referrer_id: customerReferrerId,
      referrer_name: customerReferrerName,
      customer_id: customer_id,
      customer_name: customer_name,
      customer_address: customer_address,
      customer_phone: customer_phone,
      customer_email: customer_email,
      customer_state: customer_state,
      customer_country: customer_country,
      country_sort: country_sort,
      customer_gst_type: customer_gst_type,
      customer_gst_number: customer_gst_number,
      customer_company_name: customer_company_name,
      partial_check: partialCheck,
      partial_balance: partialBalance,
      payment_status: paymentStatus,
      payment_pending: paymentPending,
      payment_mode: data.payment_status,
      /*
       * A machine standing in the shop, so the channel is known here rather
       * than taken on trust from the device.
       *
       * It used to store `data.sale_method` verbatim and nothing else, which
       * meant a machine that forgot to send it wrote nothing at all - and the
       * self-service report counts by channel, so that sale simply was not in
       * it. No error, just a smaller total.
       */
      ...salesChannels.describeSale({
        channel: salesChannels.CHANNEL.KIOSK,
        fulfilment: data.fulfilment || data.dine_type,
        sale_method: data.sale_method,
      }),
      sales_description: '',
      payment_description: '',
      sales_total: Math.round(saleTotAmount * 100) / 100,
      sales_round_off: Math.round(roundOffValue * 100) / 100,
      round_off: Math.round(roundOffValue * 100) / 100,
      sales_sub_total: parseFloat(sale_subtotal_amount),
      items_total:
        branchDoc.roundOff === true
          ? Math.round(itemsTotAmount)
          : Math.round(itemsTotAmount * 100) / 100,
      items_return_total: 0.0,
      return_round_off: 0.0,
      items_subtotal: parseFloat(sale_subtotal_amount),
      items_return_subtotal: 0.0,
      total_companyprice: parseFloat(sale_company_amount),
      tax: parseFloat(sale_tax_amount),
      gst: customer_gst,
      return_tax: 0.0,
      discount: parseFloat(sale_discount_amount),
      return_discount: 0.0,
      updated_date: mongoDate,
      updated_by: branchDoc.updated_by,
      updated_by_id: branchDoc.updated_by_id,
      number_of_items: itemsale.length,
      items: itemsale,
      items_return: [],
      cashregister_id: '',
      sale_extra_discount: Math.round(Math.abs(salesExtraDiscount) * 100) / 100,
      extra_discount_type: '',
      extra_discount: 0.0,
      return_extra_discount: 0.0,
      transaction_id: data.transactionId ? new ObjectId(data.transactionId) : null,
      token_id: data.tokenId,
      order: data.order,
    };

    const saleCollectionData = { ...insertData, ...updateData };
    const insertOneResult = await saleCollection.insertOne(saleCollectionData);

    const saleAddData = {
      sales_id: insertOneResult.insertedId.toString(),
      branch_name: branchDoc.branch_name,
      items: itemResponse,
      subtotal: parseFloat(sale_subtotal_amount),
      discount: parseFloat(sale_discount_amount),
      tax: parseFloat(sale_tax_amount),
      total: parseFloat(itemsTotAmount),
      tokenId: data.tokenId,
      payment_mode: data.payment_status,
    };

    return {
      status: true,
      data: saleAddData,
      message: 'Sale added successfully',
    };
  } catch (error) {
    console.error('Error in kioskOrderModel:', error);
    return { status: false, data: null, message: error.message };
  }
};

module.exports = Sale;
