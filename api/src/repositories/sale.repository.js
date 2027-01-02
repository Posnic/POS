const { recordedUserName } = require('../utils/recorded-user-name');
const { reportableSales, reportSaleTotal } = require('../helpers/reportable-sales');
const { stockBalance, stockBalanceExpression } = require('../helpers/selling-units');
const pricingAuthority = require('../services/pricing-authority');
const Money = require('../utils/currency');
const serviceLine = require('../utils/service-line');
const orderLine = require('../utils/order-line');
const kitchenActor = require('../helpers/kitchen-actor');
const itemText = require('../utils/item-localization');
const mongoose = require('mongoose');
const { currentConnection } = require('../db/tenant-context');
const { ObjectId } = require('mongodb');
const crypto = require('crypto');
const BaseModel = require('../models/base.model');
const datePreference = require('../utils/date-preference');
const { WALK_IN_NAME } = require('../utils/walk-in');
const tradingDay = require('../utils/trading-day');
const demoData = require('../services/demo-data');
const { ensureIndexOnce } = require('../db/ensure-index');
const { formatDate } = require('../utils/helpers');
const { notifyKotReady } = require('../helpers/kot-notify');
const { notifyBillRequested } = require('../helpers/bill-notify');
const { queuePrintJob } = require('./print-job.repository');
const { buildBillPayload, isDialable, sessionName } = require('../helpers/bill-payload');
const { orderSource } = require('../utils/order-source');

/*
 * The shop, plus the dayparts if the bill is going to name the service.
 *
 * Dayparts live in the settings collection, not on the branch, because they
 * were defined for the menu. The bill reuses them rather than asking a shop to
 * write out "Lunch is 12 to 3" a second time in different words - two lists
 * that can disagree is how a bill comes to say Dinner while the kitchen is
 * serving lunch.
 *
 * Only read when the switch is on, so a shop that does not print the session
 * pays nothing for it. A failure is not fatal: a bill with no session line is
 * still a bill.
 */
async function withDayparts(shop) {
  const on =
    shop &&
    (shop.bill_print_session === true ||
      shop.bill_print_session === 'true' ||
      Object.values(shop.receipt_designs?.layouts || {}).some((layout) =>
        layout.blocks?.some((block) => block.type === 'field' && block.field === 'session')
      ));
  if (!on) return shop;
  try {
    const settings = await new BaseModel('settings').getCollection('settings');
    const doc = await settings.findOne({ menu_dayparts: { $exists: true } });
    return { ...shop, menu_dayparts: (doc && doc.menu_dayparts) || [] };
  } catch (e) {
    console.error('Could not read the dayparts for the bill session:', e && e.message);
    return shop;
  }
}

const { notifyOrderAttention, notifyOrderResolved } = require('../helpers/order-attention');
/* The one definition of what a code is worth. The till, the handset and the
   customer's page all price a coupon through this. */
const CouponService = require('../services/coupon.service');
const coupons = new CouponService();
const orderApproval = require('../utils/order-approval');
const billNumber = require('../utils/bill-number');
const orderProgress = require('../utils/order-progress');
const spiceLevel = require('../utils/spice-level');
const waiterCall = require('../utils/waiter-call');
const readyBy = require('../utils/ready-by');
const { kitchenLoad, typicalRound } = require('../utils/kitchen-load');
const StockLogsRepository = require('./stock-log.repository');
const { PAYMENT_STATUS } = require('../constants');
const moment = require('moment-timezone');
const onlineOrdering = require('../utils/online-ordering');

/*
 * The two ways this estate spells takeaway.
 *
 * Not a tidy-up waiting to happen: both are already in the data, written by
 * different screens over different years, and getTablesWithActiveOrders has
 * always read both. Anything that filters on dine_type has to take both or it
 * silently answers about half the orders.
 */
const TAKEAWAY_SAID = ['Take away', 'Takeaway'];
const salesChannels = require('../utils/sales-channels');
const itemChannels = require('../utils/item-channels');
const partnerVenues = require('../utils/partner-venues');

/* The fallback when channelState has no sentence of its own. It never should,
   but a refusal with an empty message would tell a customer nothing. */
const ONLINE_ORDERING_DISABLED = 'Online ordering is not enabled for this branch.';

/*
 * How long a till's claim on a kitchen ticket lasts.
 *
 * Long enough to cover a poll, a print and a report on a slow printer; short
 * enough that a till which died mid-print has its work picked up by the other
 * one before anybody at a pass notices. The cost of being wrong in the short
 * direction is a duplicate, and in the long direction a delay, so it is set
 * where a real print comfortably fits.
 */
const KOT_CLAIM_MS = 45 * 1000;

/*
 * The shop's own answering speed, remembered for a few minutes.
 *
 * Every phone watching an order asks for this on every poll, and the answer
 * is a property of the SHOP that moves over days. Reading fifty sales per
 * poll per phone to produce the same number would be the whole cost of this
 * feature, for nothing.
 */
const ACCEPT_HISTORY_DAYS = 14;
const ACCEPT_HISTORY_ORDERS = 50;
const ACCEPT_ENOUGH_ORDERS = 5;
const ACCEPT_OUTLIER_MINUTES = 120;
const ACCEPT_CACHE_MS = 5 * 60 * 1000;
const ACCEPT_MINUTES_CACHE = new Map();

const activeTenantFilter = () => ({
  ...(BaseModel.license ? { license: BaseModel.license } : {}),
  ...(BaseModel.currentBranch ? { branch_id: BaseModel.currentBranch } : {}),
});

/*
 * GST place-of-supply code for a B2B invoice.
 *
 * A GSTIN's first two digits ARE the state code (35AAAA...), so the
 * customer's own number is the authoritative source and needs no table.
 * The stored state NAME is the fallback for rows whose GSTIN is missing
 * or malformed. Returns '' when neither resolves - better an empty field
 * the shop can see and fix than a wrong state silently filed.
 */
let _gstStateByName = null;
const gstStateCode = (gstin, stateName) => {
  const num = String(gstin || '').trim();
  if (/^\d{2}/.test(num)) return num.slice(0, 2);
  const name = String(stateName || '')
    .trim()
    .toLowerCase();
  if (!name) return '';
  if (/^\d{2}$/.test(name)) return name;
  if (!_gstStateByName) {
    _gstStateByName = new Map();
    try {
      const list = require('../json/gst_state_code.json').gststate || [];
      for (const row of list) {
        _gstStateByName.set(String(row.value || '').toLowerCase(), String(row.id || ''));
      }
    } catch (e) {
      /* file unreadable: GSTIN-derived codes still work */
    }
  }
  return _gstStateByName.get(name) || '';
};

const round = (value, decimals = 2) => {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  return value && !Number.isNaN(value) ? Math.round(value * factor) / factor : 0;
};

const toNumberSafe = (value, fallback = 0) => {
  if (value === null || typeof value === 'undefined') {
    return 0;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed === 'null' || trimmed === 'nan') {
      return 0;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : 0;
  }

  const fb = Number(fallback);
  return Number.isFinite(fb) ? fb : 0;
};

const roundQty = (value) => Math.round(toNumberSafe(value, 0) * 1000) / 1000;

function recordedReturnLineTotal(line) {
  const value = line.total_amount ?? line.total ?? line.items_total;
  return value != null && String(value).trim() !== '' && Number.isFinite(Number(value))
    ? Number(value)
    : toNumberSafe(line.item_quantity) * toNumberSafe(line.item_price);
}

const normalizeReturnItemKey = (item = {}) =>
  String(item.line_id || item.item_id || item.item || item.id || item._id || '');

const addQtyToMap = (map, key, qty) => {
  if (!key) return;
  map.set(key, roundQty((map.get(key) || 0) + roundQty(qty)));
};

const buildReturnedQtyMap = (itemsReturnBlocks = []) => {
  const returned = new Map();
  if (!Array.isArray(itemsReturnBlocks)) return returned;

  for (const block of itemsReturnBlocks) {
    const values = block?.returnArray?.returnValue;
    if (!Array.isArray(values)) continue;

    for (const item of values) {
      addQtyToMap(returned, normalizeReturnItemKey(item), item.item_quantity);
    }
  }

  return returned;
};

// With one paid line, successive returns must use the same original unit
// value. Reusing rounded line totals can shift a cent between visits.
function singleLineRefundTarget(lines, history, returned, incoming, paid, currencyDigits) {
  if (lines.length !== 1 || incoming.size !== 1) return null;
  const line = lines[0];
  const key = normalizeReturnItemKey(line);
  if (!key || !incoming.has(key)) return null;
  for (const entry of history) {
    const prior = entry?.returnValue;
    if (
      !Array.isArray(prior) ||
      prior.length !== 1 ||
      normalizeReturnItemKey(prior[0]) !== key ||
      !(Number(prior[0].item_quantity) > 0) ||
      Number(prior[0].item_price) !== Number(line.item_price)
    )
      return null;
  }
  const previous = returned.get(key) || 0;
  const purchased = Math.round(roundQty(previous + Number(line.item_quantity)) * 1000);
  const cumulative = Math.round(roundQty(previous + incoming.get(key)) * 1000);
  if (
    !Number.isSafeInteger(purchased) ||
    !Number.isSafeInteger(cumulative) ||
    cumulative <= 0 ||
    cumulative > purchased
  )
    return null;
  const money = { currencyDigits };
  const minor = BigInt(Money.toMinor(paid, money));
  const divisor = BigInt(purchased);
  const target = (minor * BigInt(cumulative) + divisor / 2n) / divisor;
  return Money.fromMinor(Number(target), money);
}

// Keep the ratio exact until the final currency rounding. For example,
// 18.00 paid on 18.24 of goods gives 4.875 for a line worth 4.94.
function mixedRefundTarget(weights, paid, currencyDigits) {
  let gross = 0n;
  let returned = 0n;
  let denominator = 1n;
  let scale = 0;
  for (const { value, quantity, cumulative } of weights) {
    // Discard only a single floating-point step left by price multiplication.
    const trimmed = Number(value.toPrecision(15));
    const amount = Math.abs(value - trimmed) <= Number.EPSILON * value ? trimmed : value;
    const [base, exponent = '0'] = String(amount).split('e');
    const [whole, fraction = ''] = base.split('.');
    const places = fraction.length - Number(exponent);
    if (places > scale) {
      const factor = 10n ** BigInt(places - scale);
      returned *= factor;
      gross *= factor;
      scale = places;
    }
    const units = BigInt(whole + fraction) * 10n ** BigInt(scale - places);
    gross += units;
    if (!cumulative || !units) continue;
    if (cumulative === quantity) {
      returned += units * denominator;
      continue;
    }
    const count = BigInt(Math.round(quantity * 1000));
    const back = BigInt(Math.round(cumulative * 1000));
    // Share the denominator across lines with the same pack or weight.
    let a = denominator;
    let b = count;
    while (b) [a, b] = [b, a % b];
    denominator *= count / a;
    returned = returned * (count / a) + units * back * (denominator / count);
  }
  const money = { currencyDigits };
  const minor = BigInt(Money.toMinor(paid, money));
  const divisor = gross * denominator;
  return Money.fromMinor(Number((minor * returned + divisor / 2n) / divisor), money);
}

// Preserve the original weights of a mixed rounded receipt. Both the returned
// and the remaining line amounts are rounded for display after each visit.
function mixedRefundAllocation(lines, history, remaining, returned, incoming) {
  const basis = history.length
    ? history[0]?.refund_line_basis
    : lines.map((line) => ({
        key: normalizeReturnItemKey(line),
        quantity: roundQty(line.item_quantity),
        gross: recordedReturnLineTotal(line),
      }));
  if (!Array.isArray(basis) || basis.length < 2) return null;
  const keys = new Set([...remaining.keys(), ...returned.keys()]);
  if (keys.size !== basis.length) return null;
  let gross = 0;
  const weights = [];
  for (const row of basis) {
    if (!row || !keys.delete(row.key)) return null;
    const prior = returned.get(row.key) || 0;
    const quantity = roundQty(prior + (remaining.get(row.key) || 0));
    const cumulative = roundQty(prior + (incoming.get(row.key) || 0));
    if (
      quantity <= 0 ||
      !Number.isSafeInteger(Math.round(quantity * 1000)) ||
      quantity !== row.quantity ||
      cumulative < 0 ||
      cumulative > quantity ||
      !Number.isFinite(row.gross) ||
      row.gross < 0
    )
      return null;
    gross += row.gross;
    weights.push({ value: row.gross, quantity, cumulative });
  }
  return gross > 0 && Number.isFinite(gross) ? { basis, gross, weights } : null;
}

const buildReturnSignature = (saleObjectId, returnItems = [], payload = {}) => {
  const normalizedItems = (Array.isArray(returnItems) ? returnItems : [])
    .map((item) => ({
      item_id: normalizeReturnItemKey(item),
      qty: roundQty(item.item_quantity),
      price: round(toNumberSafe(item.item_price, 0), 2),
      total: round(toNumberSafe(item.total_amount, 0), 2),
    }))
    .filter((item) => item.item_id && item.qty > 0)
    .sort((a, b) => a.item_id.localeCompare(b.item_id));

  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        sale_id: String(saleObjectId),
        items: normalizedItems,
        extra_discount: round(toNumberSafe(payload.extra_discount, 0), 2),
        extra_discount_type: payload.extra_discount_type || '',
        round_off_check: Boolean(payload.round_off_check),
      })
    )
    .digest('hex');
};

/**
 * How many copies of a floor-requested bill this shop wants.
 *
 * A count, not a switch, and read defensively: the settings form posts a
 * string, a branch saved before this existed has nothing at all, and neither
 * may turn into NaN copies. One is the answer to every unclear case, because
 * one is what every shop prints today.
 *
 * Capped at three so a number that arrived by some other route cannot spend a
 * roll of paper on a single table.
 */
function billCopies(branch, asked) {
  /*
   * THE HANDSET DECIDES, THE SHOP IS THE FALLBACK.
   *
   * Owner: "its better two copies from captain itself... if its from desktop
   * sometimes... then configuration change reequired pos guy wont have
   * permission. lets keep in app itself."
   *
   * He is right about who should hold it. The person who wants a second copy
   * is the one holding the phone, and making them find somebody with access to
   * the till's settings page is how a setting stays wrong for a year.
   *
   * So a request may name a number and it is honoured. When it does not - an
   * older handset, a request from anywhere else - the shop's own setting
   * answers, and that defaults to one. Nothing prints twice by surprise.
   *
   * CLAMPED HERE, WHEREVER IT CAME FROM. A phone is not allowed to spend a
   * roll of paper on one table, and neither is a stray value in a branch
   * document.
   */
  const said = Number(asked);
  if (Number.isFinite(said) && said >= 1) return Math.min(Math.floor(said), 3);

  const shopSays = Number(branch && branch.bill_print_copies);
  if (!Number.isFinite(shopSays) || shopSays < 1) return 1;
  return Math.min(Math.floor(shopSays), 3);
}

class SalesRepository {
  constructor(defaultModel) {
    this.defaultModel = defaultModel || null;
  }

  getModel(SaleModel) {
    if (SaleModel) {
      return SaleModel;
    }

    if (!this.defaultModel) {
      this.defaultModel = require('../models/sale.model');
    }

    return this.defaultModel;
  }

  async finishMovementRepair(sale, scope) {
    const db = await BaseModel.getDb();
    const sales = db.collection('sales');
    const filter = {
      ...scope,
      _id: sale._id,
      sales_id: sale.sales_id,
      created_by_id: sale.created_by_id,
      sales_total: sale.sales_total,
      payment_status: sale.payment_status,
      sale_process: sale.sale_process,
      items_return_total: sale.items_return_total ?? null,
      refund_reconciliation_pending: { $ne: true },
      payment_correction_pending: { $ne: true },
      is_deleted: { $nin: [true, 1, '1'] },
    };
    const result = await sales.updateOne(
      { ...filter, assist_posting_pending: true },
      require('../services/checkout-audit').finishPosting(filter, sale, true)
    );
    if (result.modifiedCount === 1) return true;
    return Boolean(
      await sales.findOne(
        {
          ...filter,
          assist_posting_pending: { $exists: false },
          assist_stock_repaired_at: { $exists: true },
        },
        { projection: { _id: 1 } }
      )
    );
  }

  async create(data, { SaleModel, reservedSaleId } = {}) {
    const Model = this.getModel(SaleModel);
    const doc = new Model({
      ...(reservedSaleId ? { _id: reservedSaleId } : {}),
      ...data,
      origin: require('../utils/sale-origin').stamp(data),
    });
    try {
      await doc.save();
    } catch (error) {
      // Only reconcile a fresh checkout attempt. A competing receipt with the
      // same transaction key must never run this attempt's stock posting.
      if (
        data._id ||
        !doc._id ||
        !doc.license ||
        !doc.branch_id ||
        !/^assist-(cash|hold)-[a-f0-9]{24}$/.test(doc.billing_transaction_id || '') ||
        error.code === 11000 ||
        error instanceof mongoose.Error.ValidationError
      )
        throw error;
      let saved;
      try {
        saved = await Model.collection.findOne(
          {
            _id: doc._id,
            license: doc.license,
            branch_id: doc.branch_id,
            billing_transaction_id: doc.billing_transaction_id,
            sales_id: doc.sales_id,
            sales_total: doc.sales_total,
            payment_status: doc.payment_status,
          },
          { readPreference: 'primary', readConcern: { level: 'majority' } }
        );
      } catch (lookupError) {
        throw Object.assign(
          new Error('Checkout verification unavailable', { cause: lookupError }),
          { checkoutUncertain: true }
        );
      }
      if (saved) return Model.hydrate(saved);
      if (
        /Network|Timeout|WriteConcern/.test(error.name) ||
        error.hasErrorLabel?.('RetryableWriteError')
      )
        throw Object.assign(new Error('Checkout outcome unknown', { cause: error }), {
          checkoutUncertain: true,
        });
      throw error;
    }
    return doc;
  }

  async paginate(filter, options, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.paginate(filter, options);
  }

  async getLegacyDetails(id, { SaleModel, snapshot, sessionDates } = {}) {
    try {
      if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        return { status: false, data: null, message: 'Invalid sale id' };
      }

      const saleObjectId = new mongoose.Types.ObjectId(id);
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');
      const recycleBinCollection = db.collection('recycle_bin');
      const customersCollection = db.collection('customers');
      const branchesCollection = db.collection('branches');

      const filter = {
        _id: saleObjectId,
        ...(BaseModel.license ? { license: BaseModel.license } : {}),
        ...(BaseModel.currentBranch ? { branch_id: BaseModel.currentBranch } : {}),
      };

      if (sessionDates) filter.date = sessionDates;
      let saleDoc = snapshot || (await salesCollection.findOne(filter));
      if (
        sessionDates &&
        (!saleDoc ||
          !(
            saleDoc.date instanceof Date &&
            saleDoc.date >= sessionDates.$gte &&
            saleDoc.date <= sessionDates.$lte
          ))
      ) {
        return { status: false, data: null, message: 'Sale not found' };
      }

      // Fallback for deleted sales: if the sale is not present in the live
      // `sales` collection, try to load a backup copy from the
      // `recycle_bin`. This enables viewing / printing sales that have been
      // moved to the Recycle Bin while keeping the primary behaviour
      // unchanged for active sales.
      if (!saleDoc) {
        const recycleFilter = {
          _id: saleObjectId,
          document_name: 'sales',
          body_discarded: { $ne: true },
          ...(BaseModel.currentBranch ? { branch_id: BaseModel.currentBranch } : {}),
          ...(BaseModel.license ? { license: BaseModel.license } : {}),
        };

        const backupDoc = await recycleBinCollection.findOne(recycleFilter);

        if (!backupDoc) {
          return { status: false, data: null, message: 'Sale not found' };
        }

        saleDoc = backupDoc;
      }

      const doc = { ...saleDoc };
      doc.receipt_discount = require('../helpers/bill-payload').receiptDiscount(doc, doc);
      // Preserve exact transferred amounts before legacy display normalization
      // changes line aliases or derives totals from unit prices.
      const transferredBill = saleDoc.captain_transfer_allocation
        ? require('../helpers/bill-payload').buildBillPayload(
            saleDoc,
            saleDoc.captain_transfer_allocation
          )
        : null;

      // Normalise legacy extra discount fields so that the sales edit and
      // return screens always receive meaningful values, even for older
      // PHP-created sales that only stored sale_extra_discount.
      const rawExtraDiscValue =
        doc.extra_discount !== undefined && doc.extra_discount !== null
          ? Number(doc.extra_discount)
          : 0;
      const rawSaleExtraDiscValue =
        doc.sale_extra_discount !== undefined && doc.sale_extra_discount !== null
          ? Number(doc.sale_extra_discount)
          : 0;

      const extraDiscNum = Number.isFinite(rawExtraDiscValue) ? rawExtraDiscValue : 0;
      const saleExtraDiscNum = Number.isFinite(rawSaleExtraDiscValue) ? rawSaleExtraDiscValue : 0;

      let extraDiscountTypeRaw =
        typeof doc.extra_discount_type === 'string'
          ? doc.extra_discount_type.toLowerCase().trim()
          : '';

      // Map legacy labels to the values expected by the frontend helpers
      if (extraDiscountTypeRaw === 'percentage') {
        extraDiscountTypeRaw = 'percent';
      } else if (extraDiscountTypeRaw === 'fixed' || extraDiscountTypeRaw === 'amount') {
        extraDiscountTypeRaw = 'price';
      }

      if (extraDiscountTypeRaw) {
        doc.extra_discount_type = extraDiscountTypeRaw;
      }

      // For legacy amount-based discounts that only persisted the final
      // sale_extra_discount, backfill extra_discount so the edit form can
      // display the correct value. Percent-based discounts already store the
      // input percentage in extra_discount, so we leave those untouched.
      if (
        (typeof doc.extra_discount === 'undefined' ||
          doc.extra_discount === null ||
          extraDiscNum === 0) &&
        saleExtraDiscNum > 0 &&
        extraDiscountTypeRaw !== 'percent'
      ) {
        doc.extra_discount = saleExtraDiscNum;
      }

      const rawSaleGst =
        doc.gst !== undefined && doc.gst !== null ? String(doc.gst).toLowerCase() : '';
      const isSaleGstEnabled = rawSaleGst === 'enable' || rawSaleGst === 'gst_on';

      // Backfill legacy note fields for Node-created sales so that
      // sales_view.js can always rely on sales_description and
      // payment_description even when only generic notes + payments
      // were stored by the Node controllers.
      if (
        (typeof doc.sales_description === 'undefined' ||
          doc.sales_description === null ||
          (typeof doc.sales_description === 'string' && !doc.sales_description.trim())) &&
        typeof doc.notes === 'string' &&
        doc.notes.trim()
      ) {
        doc.sales_description = doc.notes;
      }

      if (
        typeof doc.payment_description === 'undefined' ||
        doc.payment_description === null ||
        (typeof doc.payment_description === 'string' && !doc.payment_description.trim())
      ) {
        let paymentNote = '';
        if (Array.isArray(doc.payments) && doc.payments.length > 0) {
          const firstPayment = doc.payments[0] || {};
          if (typeof firstPayment.reference === 'string' && firstPayment.reference.trim()) {
            paymentNote = firstPayment.reference.trim();
          } else if (typeof firstPayment.notes === 'string' && firstPayment.notes.trim()) {
            paymentNote = firstPayment.notes.trim();
          }
        }

        if (paymentNote) {
          doc.payment_description = paymentNote;
        }
      }

      // Legacy screens expect these identifiers
      if (!doc.sales_id && doc.invoice_number) {
        doc.sales_id = doc.invoice_number;
      }
      if (!doc.invoice_number && doc.sales_id) {
        doc.invoice_number = doc.sales_id;
      }
      if (!doc.sale_no) {
        doc.sale_no = doc.sales_id || doc.invoice_number || (doc._id ? doc._id.toString() : '');
      }

      let branchDoc = null;
      let branchHasGstOn = false;
      const branchId = doc.branch_id || doc.branch || BaseModel.currentBranch || null;

      if (branchId) {
        let normalizedBranchId = branchId;
        if (branchId instanceof mongoose.Types.ObjectId) {
          normalizedBranchId = branchId;
        } else if (mongoose.Types.ObjectId.isValid(String(branchId))) {
          normalizedBranchId = new mongoose.Types.ObjectId(String(branchId));
        }

        branchDoc = await branchesCollection.findOne({
          _id: normalizedBranchId,
          ...(BaseModel.license ? { license: BaseModel.license } : {}),
        });
        if (branchDoc && branchDoc._id) {
          doc.branch_id = branchDoc._id;

          // Track whether this branch has Indian GST enabled so that the
          // legacy sales view model can mirror PHP behaviour and always
          // enable the GST card whenever GST is configured for the branch.
          //
          // Primary signal: explicit indian_gst === 'gst_on'.
          const rawIndianGst =
            typeof branchDoc.indian_gst === 'string' ? branchDoc.indian_gst.toLowerCase() : '';
          const hasExplicitGstOn = rawIndianGst === 'gst_on';

          // Fallback signal: Indian branch with a configured GSTIN number.
          // Some historical records or UI flows may persist only the GSTIN
          // without explicitly updating indian_gst. In that scenario PHP
          // still treats the branch as GST-enabled, so we mirror that here.
          const country = (branchDoc.country || '').toString().toLowerCase().trim();
          const rawBranchGstin =
            typeof branchDoc.branch_gstin_number === 'string'
              ? branchDoc.branch_gstin_number.trim()
              : '';
          const hasGstinNumber = rawBranchGstin !== '';

          if (hasExplicitGstOn || (country === 'india' && hasGstinNumber)) {
            branchHasGstOn = true;
          }

          // Expose branch-level GSTIN and printing address on the sale doc so that
          // legacy frontend views (sales_view.js) and print templates can access
          // them without issuing a separate branch query. Only backfill these
          // fields when the sale document itself does not already carry values.
          if (
            hasGstinNumber &&
            (typeof doc.branch_gstin_number === 'undefined' ||
              doc.branch_gstin_number === null ||
              (typeof doc.branch_gstin_number === 'string' && !doc.branch_gstin_number.trim()))
          ) {
            doc.branch_gstin_number = rawBranchGstin;
          }

          if (
            typeof doc.printing_address === 'undefined' ||
            doc.printing_address === null ||
            (typeof doc.printing_address === 'string' && !doc.printing_address.trim())
          ) {
            if (typeof branchDoc.printing_address === 'string') {
              doc.printing_address = branchDoc.printing_address;
            }
          }
        }
      }

      let print_sale_notes = false;
      let customer_print = true;
      let print_logoimg = false;
      let receipt_barcode = true;
      let logo = '';
      if (branchDoc) {
        if (typeof branchDoc.print_sale_notes === 'boolean') {
          print_sale_notes = branchDoc.print_sale_notes;
        }
        if (typeof branchDoc.customer_print === 'boolean') {
          customer_print = branchDoc.customer_print;
        }
        if (typeof branchDoc.print_logoimg === 'boolean') {
          print_logoimg = branchDoc.print_logoimg;
        }
        if (typeof branchDoc.receipt_barcode === 'boolean') {
          receipt_barcode = branchDoc.receipt_barcode;
        }
        if (branchDoc.logo) {
          logo = branchDoc.logo;
        }
      }

      doc.customer_print = customer_print;
      doc.print_logoimg = print_logoimg;
      doc.print_savings = branchDoc?.print_savings === true;
      doc.print_sale_notes = print_sale_notes;
      doc.receipt_barcode = receipt_barcode;
      // Read the saved footer for every print, including an explicit removal.
      // A browser's settings cache may still contain an older shop image.
      doc.footer_image = String(branchDoc?.footer_image || '');
      doc.footer_image_caption = String(branchDoc?.footer_image_caption || '');
      doc.receipt_designs = branchDoc?.receipt_designs || null;
      if (doc.receipt_designs) {
        for (const key of [
          'branch_name',
          'printing_address',
          'store_telephone',
          'store_email',
          'website',
          'table_options',
          'branch_fssai_number',
          'country',
          'invoice_terms',
          'quote_default_signature',
        ]) {
          doc[key] = branchDoc[key];
        }
        doc.logo = branchDoc.logo || '';
        doc.order_source = orderSource(doc);
        doc.serving_session = sessionName(doc, await withDayparts(branchDoc));
      }
      if (logo && !doc.logo) {
        doc.logo = logo;
      }

      let customerObjectId = null;
      if (doc.customer_id) {
        if (doc.customer_id instanceof mongoose.Types.ObjectId) {
          customerObjectId = doc.customer_id;
        } else if (mongoose.Types.ObjectId.isValid(String(doc.customer_id))) {
          customerObjectId = new mongoose.Types.ObjectId(String(doc.customer_id));
        }
      } else if (doc.customer) {
        if (doc.customer instanceof mongoose.Types.ObjectId) {
          customerObjectId = doc.customer;
        } else if (mongoose.Types.ObjectId.isValid(String(doc.customer))) {
          customerObjectId = new mongoose.Types.ObjectId(String(doc.customer));
        }
        if (customerObjectId && !doc.customer_id) {
          doc.customer_id = customerObjectId;
        }
      }

      if (customerObjectId) {
        const customerFilter = {
          _id: customerObjectId,
          ...(BaseModel.license ? { license: BaseModel.license } : {}),
          ...(BaseModel.currentBranch ? { branch_id: BaseModel.currentBranch } : {}),
        };

        const customerData = await customersCollection.findOne(customerFilter);

        if (customerData) {
          doc.customer_name = doc.customer_name || customerData.name || '';
          doc.customer_phone = doc.customer_phone || customerData.phone || '';
          doc.customer_email = doc.customer_email || customerData.email || '';
          doc.customer_address = doc.customer_address || customerData.address || '';
          doc.customer_state = doc.customer_state || customerData.state || '';
          doc.customer_country = customerData.country || doc.customer_country || '';
          doc.customer_gst_type = doc.customer_gst_type || customerData.gst_type || '';
          doc.customer_gst_number = doc.customer_gst_number || customerData.gst_number || '';
          doc.customer_company_name = doc.customer_company_name || customerData.company_name || '';
          const balanceValue =
            typeof customerData.balance === 'number'
              ? customerData.balance
              : Number(customerData.balance || 0) || 0;
          doc.customer_balance = balanceValue;

          const rawPartial = customerData.partial_balance;
          let customerPartial = false;
          if (typeof rawPartial === 'boolean') {
            customerPartial = rawPartial;
          } else if (typeof rawPartial === 'string') {
            const trimmed = rawPartial.trim().toLowerCase();
            customerPartial = trimmed === 'true' || trimmed === '1';
          } else if (typeof rawPartial === 'number') {
            customerPartial = rawPartial === 1;
          }
          doc.customer_partial = customerPartial;
        }
      }

      if (typeof doc.customer_balance === 'undefined') {
        doc.customer_balance = 0.0;
      }

      // Normalize nested structures to match legacy PHP Extended JSON expectations
      // used by sales_view.js, particularly for tax fields and return items.

      // Helper to wrap ObjectId/string into { $oid: "..." }
      const wrapObjectIdForLegacy = (value) => {
        if (!value) return value;
        // If already in { $oid: ... } form, keep as-is
        if (typeof value === 'object' && value.$oid) {
          return value;
        }

        let hex = null;
        if (value instanceof mongoose.Types.ObjectId) {
          hex = value.toString();
        } else if (typeof value === 'string') {
          hex = value;
        } else if (
          typeof value === 'object' &&
          value._bsontype === 'ObjectID' &&
          typeof value.toString === 'function'
        ) {
          // Raw BSON ObjectId from mongodb driver
          hex = value.toString();
        }

        if (!hex) return value;
        return { $oid: hex };
      };

      // Helper to wrap Date/number/string into { $date: { $numberLong: "..." } }
      const wrapDateForLegacy = (value) => {
        if (!value) return value;

        // Already in legacy extended JSON
        if (
          typeof value === 'object' &&
          value.$date &&
          typeof value.$date === 'object' &&
          Object.prototype.hasOwnProperty.call(value.$date, '$numberLong')
        ) {
          return value;
        }

        let dateObj = null;
        if (value instanceof Date) {
          dateObj = value;
        } else if (typeof value === 'number') {
          const d = new Date(value);
          if (!Number.isNaN(d.getTime())) dateObj = d;
        } else if (typeof value === 'string') {
          const ts = Date.parse(value);
          if (!Number.isNaN(ts)) {
            dateObj = new Date(ts);
          }
        }

        if (!dateObj) return value;

        return {
          $date: {
            $numberLong: String(dateObj.getTime()),
          },
        };
      };

      // Helper to safely coerce discount/tax/amount fields that may be
      // null, empty strings, or legacy string values like "null" into
      // numeric zeros. This prevents the sales_view.js templates from
      // rendering "null%" in the Return Line Item card.
      const toNumberSafeLocal = (value, fallback = 0) => {
        if (value === null || typeof value === 'undefined') {
          return 0;
        }
        if (typeof value === 'number') {
          return Number.isFinite(value) ? value : 0;
        }
        if (typeof value === 'string') {
          const trimmed = value.trim().toLowerCase();
          if (!trimmed || trimmed === 'null' || trimmed === 'nan') {
            return 0;
          }
          const num = Number(trimmed);
          return Number.isFinite(num) ? num : 0;
        }

        const fb = Number(fallback);
        return Number.isFinite(fb) ? fb : 0;
      };

      // Build a lookup of item_id -> item_price from return line items so that
      // fully returned lines in the main items array (which may have quantity 0
      // and item_price 0) can still display a meaningful price in the Line Item
      // section of sales_view.js.
      const returnPriceByItemId = new Map();
      if (Array.isArray(doc.items_return)) {
        doc.items_return.forEach((entry) => {
          if (!entry || typeof entry !== 'object') return;
          const ra =
            entry.returnArray && typeof entry.returnArray === 'object' ? entry.returnArray : null;
          if (!ra || !Array.isArray(ra.returnValue)) return;

          ra.returnValue.forEach((line) => {
            if (!line || typeof line !== 'object') return;
            const rawId = line.item_id || line.item || line.itemId;
            if (!rawId) return;
            const key = String(rawId);
            const price = toNumberSafeLocal(line.item_price, 0);
            if (price > 0 && !returnPriceByItemId.has(key)) {
              returnPriceByItemId.set(key, price);
            }
          });
        });
      }

      // Build a lookup of item_id -> HSN/tax code from the items collection so
      // that legacy sales that never persisted tax_name on line items (only
      // hsncode on the item master) can still display the correct HSN-like code
      // in the Tax Details block.
      const itemHsnById = new Map();
      if (Array.isArray(doc.items) && doc.items.length) {
        const uniqueItemObjectIds = [];
        const seenItemIds = new Set();

        for (const line of doc.items) {
          if (!line || typeof line !== 'object') continue;
          const rawId = line.item_id || line.item || line.itemId;
          if (!rawId) continue;
          const idStr = String(rawId);
          if (!mongoose.Types.ObjectId.isValid(idStr)) continue;
          if (seenItemIds.has(idStr)) continue;
          seenItemIds.add(idStr);
          uniqueItemObjectIds.push(new mongoose.Types.ObjectId(idStr));
        }

        if (uniqueItemObjectIds.length) {
          const itemsCollection = db.collection('items');
          const itemFilter = { _id: { $in: uniqueItemObjectIds } };
          if (BaseModel.license) {
            itemFilter.license = BaseModel.license;
          }
          if (BaseModel.currentBranch) {
            itemFilter.branch_id = BaseModel.currentBranch;
          }
          if (BaseModel.currentBranchName) {
            itemFilter.branch_name = BaseModel.currentBranchName;
          }

          const itemDocs = await itemsCollection.find(itemFilter).toArray();

          itemDocs.forEach((it) => {
            if (!it || !it._id) return;
            const key = String(it._id);

            // Only treat explicit HSN fields as HSN/tax codes for the
            // purposes of non-GST Tax Details. Falling back to tax_name here
            // would incorrectly classify simple percentage taxes (e.g. "5% Tax")
            // as HSN-based and cause the Tax Details block to appear even when
            // there is no HSN.
            const hsn = (it.hsncode || it.hsn_code || '').toString().trim();
            if (hsn) {
              itemHsnById.set(key, hsn);
            }
          });
        }
      }

      // For legacy PHP parity under non-GST flows we need to selectively
      // expose per-line tax_fields arrays:
      //   - When GST is enabled for the sale, always expose tax_fields so the
      //     GST / Tax Details cards can be built.
      //   - When GST is disabled, expose tax_fields only for:
      //       * HSN-based tax without group (single line in Tax Details)
      //       * Group tax (split component rows).
      //     Plain single-rate tax (no HSN / group) should not produce any Tax
      //     Details rows, so we will normalise tax_fields to a neutral object
      //     for those lines.

      if (Array.isArray(doc.items)) {
        doc.items = doc.items.map((item) => {
          if (!item || typeof item !== 'object') return item;
          const cloned = { ...item };

          // Frontend legacy sales view expects PHP-style keys
          // Map from the Mongoose sale item schema fields if needed.
          if (typeof cloned.item_name === 'undefined' && typeof cloned.name !== 'undefined') {
            cloned.item_name = cloned.name;
          }
          if (
            typeof cloned.item_quantity === 'undefined' &&
            typeof cloned.quantity !== 'undefined'
          ) {
            cloned.item_quantity = cloned.quantity;
          }
          if (
            typeof cloned.item_price === 'undefined' &&
            typeof cloned.unit_price !== 'undefined'
          ) {
            cloned.item_price = cloned.unit_price;
          }
          if (
            typeof cloned.item_discount === 'undefined' &&
            typeof cloned.discount !== 'undefined'
          ) {
            cloned.item_discount = cloned.discount;
          }
          if (typeof cloned.gst === 'undefined' && typeof cloned.tax_amount !== 'undefined') {
            cloned.gst = cloned.tax_amount;
          }
          if (typeof cloned.tax_rate === 'undefined') {
            // keep
            cloned.tax_rate = cloned.item_tax_rate;
          }
          if (typeof cloned.total_amount === 'undefined' && typeof cloned.total !== 'undefined') {
            cloned.total_amount = cloned.total;
          }

          // Provide tax / discount fields used by Frontend sales_view.js.
          // Normalise tax to a pure numeric value (e.g. "0%" -> 0) so that
          // the legacy JS calculations do not end up dividing by NaN, which
          // would render the line price as 0.00 in the view modal.
          const rawTaxValue =
            typeof cloned.tax !== 'undefined'
              ? cloned.tax
              : (cloned.item_tax_rate ?? cloned.tax_rate ?? 0);
          cloned.tax = toNumberSafe(rawTaxValue, 0);

          // Canonicalise tax_type to 'exclusive' | 'inclusive' regardless of
          // how it was stored (e.g. 'Exc', 'Inc', 'exclusive', 'inclusive').
          const taxTypeSource = cloned.tax_type ?? cloned.taxType ?? 'exclusive';
          const taxTypeStr = taxTypeSource.toString().trim().toLowerCase();
          if (taxTypeStr.startsWith('inc')) {
            cloned.tax_type = 'inclusive';
          } else {
            // Default / all other prefixes map to exclusive to match PHP.
            cloned.tax_type = 'exclusive';
          }
          const hasLegacyTaxFields =
            Array.isArray(cloned.tax_fields) && cloned.tax_fields.length > 0;
          const numericTaxValue = toNumberSafe(cloned.tax, 0);

          // Prefer the existing tax_name set at save-time (PHP stores
          // $documents['tax_name'] on each line). Only backfill when
          // the sale document truly has no tax_name/HSN information.
          let currentTaxName = typeof cloned.tax_name === 'string' ? cloned.tax_name.trim() : '';

          let hsnCandidate = '';

          // Only derive HSN labels when either GST is enabled for this sale
          // or when there are no per-line tax_fields to drive the Tax Details
          // breakdown. When GST is off and tax_fields are present (group tax),
          // PHP leaves the HSN blank so the frontend shows each component
          // rate (e.g. "3% Tax", "5% Tax") instead of collapsing them under a
          // single generic "TAX X%" label.
          const shouldApplyHsnLabel = isSaleGstEnabled || !hasLegacyTaxFields;

          if (numericTaxValue > 0 && shouldApplyHsnLabel) {
            // First, prefer HSN/tax_name from the line itself
            hsnCandidate = (cloned.hsncode ?? cloned.hsn_code ?? '').toString().trim();

            if (!hsnCandidate) {
              const rawItemId = cloned.item_id || cloned.item || cloned.itemId;
              const itemKey = rawItemId ? String(rawItemId) : '';
              if (itemKey && itemHsnById.has(itemKey)) {
                hsnCandidate = itemHsnById.get(itemKey) || '';
              }
            }

            // Expose resolved HSN to the frontend so that sales_view.js can
            // reliably display HSN-based Tax Details even when legacy sales
            // never stored hsncode on the line items.
            if (hsnCandidate && !cloned.hsncode && !cloned.hsn_code) {
              cloned.hsncode = hsnCandidate;
            }

            if (!currentTaxName) {
              // No tax_name persisted: mirror PHP by using the HSN code when
              // available, otherwise fall back to a generic TAX <rate>% label.
              currentTaxName = hsnCandidate || `TAX ${numericTaxValue}%`;
            } else if (hsnCandidate) {
              // Whenever we can resolve an HSN/tax code from the item master
              // or item document, prefer that over any existing generic
              // "TAX X%" style labels so the Tax Details block matches the
              // PHP UI which shows the HSN code.
              currentTaxName = hsnCandidate;
            }
          }

          if (typeof cloned.tax_name === 'undefined' || cloned.tax_name === null) {
            cloned.tax_name = (currentTaxName || cloned.taxName || '').toString();
          } else if (currentTaxName && cloned.tax_name !== currentTaxName) {
            // Keep the upgraded HSN label if we resolved one above.
            cloned.tax_name = currentTaxName;
          }
          if (typeof cloned.igst_tax === 'undefined') {
            cloned.igst_tax = Number(cloned.igst_tax ?? cloned.igstTax ?? 0) || 0;
          }
          if (typeof cloned.cgst_tax === 'undefined') {
            cloned.cgst_tax = Number(cloned.cgst_tax ?? cloned.cgstTax ?? 0) || 0;
          }

          // For Indian GST-enabled sales that do not carry an explicit
          // IGST/CGST/SGST breakdown on the stored line item (common in
          // legacy PHP data where only a per-line GST amount was persisted),
          // reconstruct the component amounts so that the GST Tax Details
          // card in sales_view.js can mirror the PHP UI (CGST/SGST for
          // intra-state, IGST for inter-state).
          if (isSaleGstEnabled) {
            const currentIgst = toNumberSafe(cloned.igst_tax, 0);
            const currentCgst = toNumberSafe(cloned.cgst_tax, 0);
            const currentSgst = toNumberSafe(cloned.sgst_tax, 0);

            if (!currentIgst && !currentCgst && !currentSgst) {
              const perLineGstAmount = toNumberSafe(
                cloned.gst ?? cloned.tax_amount ?? cloned.item_tax ?? 0,
                0
              );

              if (perLineGstAmount > 0) {
                const customerState = (doc.place_of_supply || doc.customer_state || '')
                  .toString()
                  .trim();
                const branchState = (branchDoc?.state || '').toString().trim();

                const isInterState = require('../helpers/gst-place').isInterState(
                  branchState,
                  customerState
                );

                if (isInterState) {
                  cloned.igst_tax = perLineGstAmount;
                  cloned.cgst_tax = 0;
                  cloned.sgst_tax = 0;
                } else {
                  const half = perLineGstAmount / 2;
                  cloned.igst_tax = 0;
                  cloned.cgst_tax = half;
                  cloned.sgst_tax = half;
                }
              }
            }
          }

          // Frontend KOT updateTotalDisplay expects selling_price field
          if (typeof cloned.selling_price === 'undefined') {
            cloned.selling_price =
              Number(cloned.sale_inline_item_price ?? cloned.item_price ?? cloned.price ?? 0) || 0;
          }

          // Normalize discount fields for frontend calculations
          if (typeof cloned.discount_amount === 'undefined') {
            cloned.discount_amount =
              Number(
                cloned.sale_inline_discount_value ?? cloned.item_discount ?? cloned.discount ?? 0
              ) || 0;
          }
          if (typeof cloned.discount_percentage === 'undefined') {
            cloned.discount_percentage =
              Number(
                cloned.sale_inline_discount_pervalue ?? cloned.item_discount_percentage ?? 0
              ) || 0;
          }
          if (typeof cloned.item_discount_percentage === 'undefined') {
            cloned.item_discount_percentage =
              Number(cloned.discount_percentage ?? cloned.sale_inline_discount_pervalue ?? 0) || 0;
          }
          if (typeof cloned.item_discount === 'undefined') {
            cloned.item_discount =
              Number(
                cloned.discount_amount ?? cloned.sale_inline_discount_value ?? cloned.discount ?? 0
              ) || 0;
          }
          if (typeof cloned.item_unit === 'undefined') {
            cloned.item_unit = (
              cloned.item_unit ??
              cloned.unit ??
              cloned.unit_name ??
              'qty'
            ).toString();
          }

          if (typeof cloned.item_id === 'undefined') {
            if (cloned.item) cloned.item_id = cloned.item;
            else if (cloned.itemId) cloned.item_id = cloned.itemId;
            // A third branch assigned item_id to itself. It sat inside a block
            // that only runs when item_id is undefined, so it could never be
            // reached, and it did nothing if it had been.
          }

          if (typeof cloned.item_tax === 'undefined') {
            if (typeof cloned.gst !== 'undefined') cloned.item_tax = cloned.gst;
            else if (typeof cloned.tax_amount !== 'undefined') {
              cloned.item_tax = cloned.tax_amount;
            }
          }

          if (
            typeof cloned.item_discount_amount === 'undefined' &&
            typeof cloned.item_discount !== 'undefined'
          ) {
            cloned.item_discount_amount = cloned.item_discount;
          }

          if (typeof cloned.item_total === 'undefined') {
            if (typeof cloned.total_amount !== 'undefined') {
              cloned.item_total = cloned.total_amount;
            } else if (typeof cloned.total !== 'undefined') {
              cloned.item_total = cloned.total;
            }
          }

          // Additional aliases used by some legacy JS templates
          const qtyNum = toNumberSafe(cloned.item_quantity, 0);
          // Normalise quantity to a number so frontend code that calls
          // item_quantity.toFixed(2) (e.g. in addSalesLineItems for return
          // flows) never throws when we loaded quantities as strings like
          // "1.00" from Mongo.
          cloned.item_quantity = qtyNum;

          let priceNum = toNumberSafe(cloned.item_price, 0);

          // First, try to reconstruct price from total / quantity whenever
          // quantity is positive.
          if ((priceNum === 0 || !Number.isFinite(priceNum)) && qtyNum > 0) {
            const lineTotalCandidate =
              typeof cloned.item_total !== 'undefined'
                ? cloned.item_total
                : typeof cloned.total_amount !== 'undefined'
                  ? cloned.total_amount
                  : cloned.total;
            const lineTotalNum = toNumberSafe(lineTotalCandidate, 0);
            if (lineTotalNum > 0) {
              priceNum = lineTotalNum / qtyNum;
              cloned.item_price = priceNum;
            }
          }

          // If price is still zero (for example, fully returned items where
          // quantity is 0), fall back to the price recorded on the
          // corresponding return line.
          if (priceNum === 0 || !Number.isFinite(priceNum)) {
            let mappedPrice;

            // Primary match: by item id
            const rawItemId = cloned.item_id || cloned.item || cloned.itemId;
            if (rawItemId) {
              mappedPrice = returnPriceByItemId.get(String(rawItemId));
            }

            // Safe fallback: when there is only a single distinct return price
            // recorded (common case: one-line sale with one return), reuse that
            // price even if ids do not line up perfectly.
            if ((!mappedPrice || mappedPrice <= 0) && returnPriceByItemId.size === 1) {
              const first = returnPriceByItemId.values().next().value;
              if (typeof first !== 'undefined') {
                mappedPrice = first;
              }
            }

            if (mappedPrice && mappedPrice > 0) {
              priceNum = mappedPrice;
              cloned.item_price = mappedPrice;
            }
          }

          // At this point, ensure item_price is always a pure number. The
          // legacy sales_view.js code calls price.toFixed(2) on
          // data.items[i].item_price; if we leave item_price as a string such
          // as "25000" the browser will throw a TypeError. Keeping this field
          // numeric also matches the original PHP JSON output.
          cloned.item_price = Number.isFinite(priceNum) ? priceNum : 0;

          if (typeof cloned.price === 'undefined') {
            cloned.price = priceNum;
          }

          if (
            cloned.total_amount === null ||
            typeof cloned.total_amount === 'undefined' ||
            !Number.isFinite(Number(cloned.total_amount))
          ) {
            const effectivePrice = Number.isFinite(priceNum) ? priceNum : 0;
            cloned.total_amount = qtyNum * effectivePrice;
          } else {
            cloned.total_amount = toNumberSafe(cloned.total_amount, 0);
          }

          // Decide how to expose tax_fields to the legacy frontend.
          // When GST is enabled we always expose arrays so the GST / IGST
          // breakdown cards can be built. When GST is disabled we only want
          // Tax Details for HSN-based and group-tax lines:
          //   - Group tax  -> keep component tax_fields array
          //   - HSN single -> expose empty array so sales_view.js uses the
          //                   "length === 0 && tax > 0" branch
          //   - Plain rate -> expose neutral object so `.length` is undefined
          const hasGroupTax = hasLegacyTaxFields;
          const hasHsnLabel = Boolean(hsnCandidate);
          const hasAnyTax = numericTaxValue > 0;
          const hasTaxFieldMatchingTopLevelRate =
            Array.isArray(cloned.tax_fields) &&
            cloned.tax_fields.some((taxItem) => {
              if (!taxItem || typeof taxItem !== 'object') return false;
              const fieldValue =
                typeof taxItem.tax_value !== 'undefined'
                  ? toNumberSafe(taxItem.tax_value, NaN)
                  : toNumberSafe(taxItem.tax, NaN);
              const fieldName = (taxItem.tax_name || '').toString().trim();
              const matchesValue = Number.isFinite(fieldValue) && fieldValue === numericTaxValue;
              const matchesName = !!currentTaxName && fieldName === currentTaxName;
              return matchesValue || matchesName;
            });

          let treatAsGroupTax = hasGroupTax;
          if (
            !isSaleGstEnabled &&
            treatAsGroupTax &&
            hasAnyTax &&
            !hasHsnLabel &&
            hasTaxFieldMatchingTopLevelRate
          ) {
            treatAsGroupTax = false;
          }

          if (isSaleGstEnabled) {
            // GST enabled: keep arrays and wrap tax_id for legacy Extended JSON.
            if (Array.isArray(cloned.tax_fields)) {
              cloned.tax_fields = cloned.tax_fields.map((taxItem) => {
                if (!taxItem || typeof taxItem !== 'object') return taxItem;
                const t = { ...taxItem };
                t.tax_id = wrapObjectIdForLegacy(t.tax_id);
                return t;
              });
            } else {
              // No array stored: normalise to empty array so `.length` checks
              // in sales_view.js remain safe.
              cloned.tax_fields = [];
            }
          } else {
            // GST disabled: mirror PHP behaviour for non-GST sales.
            if (treatAsGroupTax) {
              // Group tax: keep split component breakdown.
              if (Array.isArray(cloned.tax_fields)) {
                cloned.tax_fields = cloned.tax_fields.map((taxItem) => {
                  if (!taxItem || typeof taxItem !== 'object') return taxItem;
                  const t = { ...taxItem };
                  t.tax_id = wrapObjectIdForLegacy(t.tax_id);
                  return t;
                });
              } else {
                cloned.tax_fields = [];
              }
            } else if (hasAnyTax && hasHsnLabel) {
              // HSN-coded tax without group: force an empty array so the
              // frontend uses the HSN fallback branch.
              cloned.tax_fields = [];
            } else if (hasAnyTax) {
              // Plain single tax rate (no HSN / group): neutral object hides
              // the Tax Details card because `.length` is undefined.
              cloned.tax_fields = {};
            } else {
              // No tax at all: still normalise to a neutral object so access is
              // always safe.
              cloned.tax_fields = {};
            }
          }

          return cloned;
        });
      }

      // Ensure items_return[].returnArray fields follow legacy shape and
      // normalise individual return line items early so no consumer ever
      // sees null discount/tax values.
      if (Array.isArray(doc.items_return)) {
        doc.items_return = doc.items_return.map((entry) => {
          if (!entry || typeof entry !== 'object') return entry;
          const clonedEntry = { ...entry };

          if (clonedEntry.returnArray && typeof clonedEntry.returnArray === 'object') {
            const ra = { ...clonedEntry.returnArray };
            ra.returnDate = wrapDateForLegacy(ra.returnDate);
            ra.returnObjId = wrapObjectIdForLegacy(ra.returnObjId);

            const values = Array.isArray(ra.returnValue) ? ra.returnValue : [];
            ra.returnValue = values.map((item) => {
              if (!item || typeof item !== 'object') return item;
              const line = { ...item };

              // Coerce legacy string/null values into safe numbers so the
              // frontend never sees "null" or NaN for discount / tax fields.
              line.item_discount = toNumberSafe(line.item_discount, 0);
              line.item_discount_percentage = toNumberSafe(line.item_discount_percentage, 0);
              line.tax = toNumberSafe(line.tax, 0);
              line.igst_tax = toNumberSafe(line.igst_tax, 0);
              line.cgst_tax = toNumberSafe(line.cgst_tax, 0);
              line.sgst_tax = toNumberSafe(line.sgst_tax, 0);

              // Canonicalise tax_type and tax_name to the same shapes used by
              // the main items array so sales_view.js can safely rely on them
              // for price / GST breakdown calculations.
              const taxTypeSource = line.tax_type ?? line.taxType ?? 'exclusive';
              const taxTypeStr = taxTypeSource.toString().trim().toLowerCase();
              if (taxTypeStr.startsWith('inc')) {
                line.tax_type = 'inclusive';
              } else {
                // Default / all other prefixes map to exclusive to match PHP.
                line.tax_type = 'exclusive';
              }

              if (typeof line.tax_name === 'undefined') {
                line.tax_name = (line.tax_name ?? line.taxName ?? '').toString();
              }

              // Decide how to expose tax_fields for return lines. Behaviour
              // mirrors the main items array so that the Tax Details card shows
              // rows only for HSN-based and group-tax returns when GST is
              // disabled.
              const hasGroupTax = Array.isArray(line.tax_fields) && line.tax_fields.length > 0;
              const numericReturnTax = toNumberSafe(line.tax, 0);
              const hasAnyReturnTax = numericReturnTax > 0;
              const taxNameStr = (line.tax_name || '').toString().trim();
              const looksLikeGenericTax = /^tax\s+/i.test(taxNameStr);
              const hasHsnLabel =
                hasAnyReturnTax && !hasGroupTax && !!taxNameStr && !looksLikeGenericTax;

              if (isSaleGstEnabled) {
                if (Array.isArray(line.tax_fields)) {
                  line.tax_fields = line.tax_fields.map((taxItem) => {
                    if (!taxItem || typeof taxItem !== 'object') return taxItem;
                    const t = { ...taxItem };
                    t.tax_id = wrapObjectIdForLegacy(t.tax_id);
                    return t;
                  });
                } else {
                  line.tax_fields = [];
                }
              } else {
                if (hasGroupTax) {
                  if (Array.isArray(line.tax_fields)) {
                    line.tax_fields = line.tax_fields.map((taxItem) => {
                      if (!taxItem || typeof taxItem !== 'object') return taxItem;
                      const t = { ...taxItem };
                      t.tax_id = wrapObjectIdForLegacy(t.tax_id);
                      return t;
                    });
                  } else {
                    line.tax_fields = [];
                  }
                } else if (hasAnyReturnTax && hasHsnLabel) {
                  // HSN-based return line without group
                  line.tax_fields = [];
                } else if (hasAnyReturnTax) {
                  // Plain tax-rate return: hide Tax Details card rows.
                  line.tax_fields = {};
                } else {
                  line.tax_fields = {};
                }
              }

              if (
                line.total_amount === null ||
                typeof line.total_amount === 'undefined' ||
                !Number.isFinite(Number(line.total_amount))
              ) {
                const qty = toNumberSafe(line.item_quantity, 0);
                const price = toNumberSafe(line.item_price, 0);
                line.total_amount = qty * price;
              } else {
                line.total_amount = toNumberSafe(line.total_amount, 0);
              }

              // Normalise item_unit for safety in the return line item table.
              if (typeof line.item_unit === 'undefined' || line.item_unit === null) {
                line.item_unit = 'qty';
              }

              return line;
            });

            clonedEntry.returnArray = ra;
          }

          return clonedEntry;
        });
      }

      const normalized = BaseModel.simplifyFields(doc);

      // Ensure legacy note fields are always strings for frontend checks and
      // mirror PHP behaviour, where Sale Note / Payment Note are stored on the
      // main sales document and reused for partial/full returns.
      if (normalized && typeof normalized === 'object') {
        // Display dates lose precision during normalization; edits need the exact revision.
        const revisionDate = new Date(saleDoc.updated_date || saleDoc.created_date || 0);
        if (saleDoc.salesperson_credit) normalized.salesperson_credit = saleDoc.salesperson_credit;
        normalized.order_revision = Number.isFinite(revisionDate.getTime())
          ? revisionDate.toISOString()
          : null;
        const firstNonEmptyString = (...values) => {
          for (const value of values) {
            if (typeof value === 'string' && value.trim() !== '') {
              return value;
            }
          }
          return '';
        };

        normalized.sales_description = firstNonEmptyString(
          normalized.sales_description,
          doc.sales_description,
          doc.notes
        );

        normalized.payment_description = firstNonEmptyString(
          normalized.payment_description,
          doc.payment_description
        );

        normalized.discount_description = firstNonEmptyString(
          normalized.discount_description,
          doc.discount_description
        );
      }

      // Ensure expected top-level totals exist for the sales view modal
      if (normalized && typeof normalized === 'object') {
        if (!Array.isArray(normalized.items_return)) {
          normalized.items_return = [];
        }

        // Ensure every items_return entry has the expected legacy shape
        if (Array.isArray(normalized.items_return) && normalized.items_return.length) {
          normalized.items_return = normalized.items_return
            .map((entry) => {
              if (!entry || typeof entry !== 'object') return null;
              const cloned = { ...entry };
              const raRaw =
                cloned.returnArray && typeof cloned.returnArray === 'object'
                  ? cloned.returnArray
                  : {};

              const ra = { ...raRaw };

              if (!ra.returnDate) {
                const dt = normalized.date || normalized.createdAt || new Date();
                const t = dt instanceof Date ? dt.getTime() : Date.parse(dt);
                ra.returnDate = {
                  $date: {
                    $numberLong: String(Number.isFinite(t) ? t : Date.now()),
                  },
                };
              }

              if (!ra.returnObjId) {
                const oid =
                  (ra.returnObjId && ra.returnObjId.$oid) ||
                  (normalized._id && normalized._id.$oid) ||
                  normalized._id ||
                  '';
                ra.returnObjId = { $oid: String(oid) };
              }

              if (!ra.returnId) {
                ra.returnId = String(ra.return_id || ra.returnId || '');
              }

              if (!Array.isArray(ra.returnValue)) {
                ra.returnValue = [];
              }

              // Normalise individual return line items so the view never
              // displays `null%` for discount or tax and always has a
              // sensible total_amount.
              ra.returnValue = ra.returnValue.map((item) => {
                if (!item || typeof item !== 'object') return item;
                const line = { ...item };

                // Coerce legacy string/null values into safe numbers so the
                // frontend never sees "null" for discount/tax fields.
                line.item_discount = toNumberSafe(line.item_discount, 0);
                line.item_discount_percentage = toNumberSafe(line.item_discount_percentage, 0);
                line.tax = toNumberSafe(line.tax, 0);

                if (
                  line.total_amount === null ||
                  typeof line.total_amount === 'undefined' ||
                  !Number.isFinite(Number(line.total_amount))
                ) {
                  const qty = toNumberSafe(line.item_quantity, 0);
                  const price = toNumberSafe(line.item_price, 0);
                  line.total_amount = qty * price;
                } else {
                  line.total_amount = toNumberSafe(line.total_amount, 0);
                }

                return line;
              });

              if (typeof ra.roundOff === 'undefined') ra.roundOff = 0;
              if (typeof ra.extraDiscount === 'undefined') ra.extraDiscount = 0;
              if (typeof ra.itemsTotalAmount === 'undefined') ra.itemsTotalAmount = 0;

              cloned.returnArray = ra;
              return cloned;
            })
            .filter(Boolean);
        }

        if (typeof normalized.items_return_total === 'undefined') {
          normalized.items_return_total = 0;
        }
        if (typeof normalized.items_return_subtotal === 'undefined') {
          normalized.items_return_subtotal = 0;
        }
        if (typeof normalized.return_discount === 'undefined') {
          normalized.return_discount = 0;
        }
        if (typeof normalized.return_tax === 'undefined') {
          normalized.return_tax = 0;
        }
        if (typeof normalized.return_round_off === 'undefined') {
          normalized.return_round_off = 0;
        }
        if (typeof normalized.return_extra_discount === 'undefined') {
          normalized.return_extra_discount = 0;
        }
        if (typeof normalized.items_subtotal === 'undefined') {
          normalized.items_subtotal = normalized.subtotal ?? normalized.sales_sub_total ?? 0;
        }

        const gstItems = Array.isArray(normalized.items) ? normalized.items : [];
        if (gstItems.length) {
          let igstTotal = 0;
          let cgstTotal = 0;
          let sgstTotal = 0;

          for (const it of gstItems) {
            if (!it || typeof it !== 'object') continue;
            igstTotal += Number(it.igst_tax || 0);
            cgstTotal += Number(it.cgst_tax || 0);
            sgstTotal += Number(it.sgst_tax || 0);
          }

          if (igstTotal || cgstTotal || sgstTotal) {
            if (typeof normalized.igst === 'undefined') {
              normalized.igst = round(igstTotal, 2);
            }
            if (typeof normalized.cgst === 'undefined') {
              normalized.cgst = round(cgstTotal, 2);
            }
            if (typeof normalized.sgst === 'undefined') {
              normalized.sgst = round(sgstTotal, 2);
            }
          }

          const rawGstDoc =
            doc.gst !== undefined && doc.gst !== null ? String(doc.gst).toLowerCase() : '';
          const rawGstNorm =
            normalized.gst !== undefined && normalized.gst !== null
              ? String(normalized.gst).toLowerCase()
              : '';

          // Detect whether this sale already carries an explicit GST flag
          // ("enable" / "disable" / "gst_on" / "gst_off"). When present,
          // we must respect it exactly as stored so that gst=disable sales
          // continue to show the non-GST Tax Details block, mirroring the
          // original PHP behaviour.
          const hasExplicitGstFlag = Boolean(rawGstDoc || rawGstNorm);

          let gstEnabled = false;

          if (hasExplicitGstFlag) {
            gstEnabled =
              rawGstDoc === 'enable' ||
              rawGstDoc === 'gst_on' ||
              rawGstNorm === 'enable' ||
              rawGstNorm === 'gst_on';
          } else if (igstTotal || cgstTotal || sgstTotal) {
            // Legacy sales that never persisted a gst flag but clearly use
            // IGST / CGST / SGST should behave as GST-enabled in the view
            // modal so the Indian GST card appears.
            gstEnabled = true;
          } else if (branchHasGstOn) {
            // Fallback: very old sales without a gst flag or GST tax values
            // on a branch that is configured for Indian GST. In this narrow
            // case, follow the branch configuration.
            gstEnabled = true;
          }

          normalized.gst = gstEnabled ? 'enable' : 'disable';
        } else if (typeof normalized.gst === 'undefined' || normalized.gst === null) {
          normalized.gst = 'disable';
        }

        if (
          typeof normalized.sales_total !== 'undefined' &&
          typeof normalized.items_total === 'undefined'
        ) {
          normalized.items_total = normalized.sales_total;
        }
        if (
          typeof normalized.total !== 'undefined' &&
          typeof normalized.items_total === 'undefined'
        ) {
          normalized.items_total = normalized.total;
        }
        if (
          typeof normalized.subtotal === 'undefined' &&
          typeof normalized.sales_sub_total !== 'undefined'
        ) {
          normalized.subtotal = normalized.sales_sub_total;
        }

        // Ensure sale_no and status exist
        if (typeof normalized.sale_no === 'undefined') {
          normalized.sale_no =
            normalized.sales_id || normalized.invoice_number || normalized._id || '';
        }
        if (typeof normalized.status === 'undefined') {
          normalized.status = normalized.payment_status || '';
        }

        // PHP-style payment_status label normalization for view modal
        const rawStatus = (normalized.payment_status ?? '').toString().trim().toLowerCase();
        const paidAmt = Number(normalized.paid_amount ?? normalized.paidAmount ?? 0) || 0;
        if (rawStatus === 'completed' || rawStatus === 'paid') {
          normalized.payment_status = 'Paid';
        } else if (rawStatus === 'cancelled' || rawStatus === 'canceled') {
          normalized.payment_status = 'Cancelled';
        } else if (rawStatus === 'pending') {
          normalized.payment_status = paidAmt <= 0 ? 'Unpaid' : 'Pending';
        }

        // As a final safeguard, recompute item totals if the document is missing them.
        const items = Array.isArray(normalized.items) ? normalized.items : [];
        if (items.length) {
          const sum = items.reduce((acc, it) => {
            const line = Number(it?.item_total ?? it?.total_amount ?? it?.total ?? 0) || 0;
            return acc + line;
          }, 0);

          if (
            typeof normalized.items_total === 'undefined' ||
            Number(normalized.items_total) === 0
          ) {
            normalized.items_total = round(sum, 2);
          }
          if (typeof normalized.sales_total === 'undefined') {
            normalized.sales_total = normalized.items_total;
          }
          if (typeof normalized.total === 'undefined') {
            normalized.total = normalized.sales_total;
          }
        }

        // Normalise the primary date fields using the business timezone so
        // that the sale details modal matches the Sales History list. For
        // normal sales we keep the original sale date, but for
        // PartialReturn / FullReturn we prefer the last updated timestamp
        // (the time the return was completed), which is what the Sales
        // History grid displays.
        const tz = branchDoc?.time_zone || BaseModel.currentTimeZone || 'Asia/Kolkata';

        let dateSource = null;
        const process = (doc.sale_process || '').toString();
        if (process === 'PartialReturn' || process === 'FullReturn') {
          dateSource =
            doc.updated_date ||
            doc.updatedAt ||
            doc.date ||
            doc.created_date ||
            doc.createdAt ||
            null;
        } else {
          dateSource =
            doc.settled_at ||
            doc.date ||
            doc.created_date ||
            doc.createdAt ||
            doc.updated_date ||
            doc.updatedAt ||
            null;
        }

        if (dateSource) {
          const formatted = formatDate(dateSource, { timeZone: tz });
          if (formatted) {
            normalized.date = formatted;
            normalized.created_date = formatDate(doc.created_date || doc.createdAt || dateSource, {
              timeZone: tz,
            });
            // A paid receipt carries the saved settlement clock, not the kitchen's
            // order clock or the time a later correction/reprint was requested.
            normalized.receipt_date = formatDate(
              (process === 'PartialReturn' || process === 'FullReturn' ? dateSource : null) ||
                doc.settled_at ||
                (normalized.payment_status === 'Paid' ? doc.date : null) ||
                doc.created_date ||
                doc.createdAt ||
                dateSource,
              { timeZone: tz }
            );
            normalized.receipt_date_order = 'mdy';
          }
        }
      }

      // Ordinary bills and payment use sales_total/sales_sub_total. Older KOT
      // edits left the receipt aliases at the first order's amount. Never let
      // those stale aliases change a reprint after payment. Returns retain
      // their separate remaining-item totals; transferred bills use allocation.
      const hasReturns =
        /return|exchange/i.test(String(saleDoc.sale_process || '')) ||
        (Array.isArray(saleDoc.items_return) && saleDoc.items_return.length > 0) ||
        (Array.isArray(saleDoc.returnArray) && saleDoc.returnArray.length > 0);
      if (!hasReturns && !transferredBill) {
        for (const [source, targets] of [
          ['sales_total', ['items_total', 'total']],
          ['sales_sub_total', ['items_subtotal', 'subtotal']],
        ]) {
          const value = saleDoc[source];
          if (
            value !== undefined &&
            value !== null &&
            value !== '' &&
            Number.isFinite(Number(value))
          ) {
            for (const target of targets) normalized[target] = Number(value);
          }
        }
      }
      if (['PartialReturn', 'FullReturn'].includes(saleDoc.sale_process) && !transferredBill) {
        for (const [source, targets] of [
          ['items_total', ['sales_total', 'total']],
          ['items_subtotal', ['sales_sub_total', 'subtotal']],
        ]) {
          const value = saleDoc[source];
          if (value != null && value !== '' && Number.isFinite(Number(value))) {
            for (const target of targets) normalized[target] = Number(value);
          }
        }
      }

      // Older extension credit receipts used the partial label even before collection.
      // Derive the display from the remaining balance without rewriting the ledger.
      if (
        saleDoc.external_sale?.paymentBasis === 'customer-credit' &&
        /^(unpaid|partial[l]?y paid|paid)$/i.test(saleDoc.payment_status) &&
        Number.isFinite(saleDoc.payment_pending) &&
        Number.isFinite(saleDoc.sales_total) &&
        saleDoc.payment_pending >= 0 &&
        saleDoc.payment_pending <= saleDoc.sales_total
      ) {
        if (
          saleDoc.invoice_payment_pending &&
          saleDoc.invoice_payment_receipts?.some(
            (entry) => entry.directCredit && entry.requestId === saleDoc.invoice_payment_pending
          )
        )
          normalized.credit_payment_resume = saleDoc.invoice_payment_pending;
        normalized.credit_payment_revision = saleDoc.invoice_payment_receipts?.length || 0;
        const due = saleDoc.payment_pending;
        normalized.paid_amount = Math.round((saleDoc.sales_total - due) * 100) / 100;
        normalized.payment_status =
          due === 0 ? 'Paid' : normalized.paid_amount > 0 ? 'Partialy Paid' : 'Unpaid';
        if (normalized.status === saleDoc.payment_status)
          normalized.status = normalized.payment_status;
      }

      normalized.restaurant_details = require('../helpers/restaurant-sale-details')(
        saleDoc,
        BaseModel.currentTimeZone
      );
      if (transferredBill) normalized.transferred_bill = transferredBill;
      // Older bills without a snapshot use the same precision as the server-rendered lines.
      if (!(saleDoc.currencyCode || saleDoc.currency_code)) {
        normalized.receipt_currency_digits = Money.policy(branchDoc || {}).currencyDigits;
      }
      normalized.receipt_line_rows =
        transferredBill?.items ||
        require('../helpers/bill-payload').itemLines(saleDoc, branchDoc || {});
      normalized.number_format = branchDoc?.number_format || 'auto';
      normalized.branch_country = require('../helpers/receipt-design').countryCode(branchDoc);
      normalized.receipt_tax_rows =
        transferredBill?.taxes ||
        require('../helpers/bill-payload').taxRows(saleDoc, branchDoc || {});

      return {
        status: true,
        data: normalized,
        message: 'get successfully',
      };
    } catch (error) {
      console.error('Error in getSalesDetailsLegacy:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async deleteSales(
    ids,
    { SaleModel, requireRecycleBackup = false, strictCleanup = false, expectedHold = false } = {}
  ) {
    const scopedId = (value) => (strictCleanup ? { $in: [value, String(value)] } : value);
    const captainEdits = [];
    let deletionStarted = false;
    let deletionCompleted = false;
    const releases = new Map();
    try {
      if (!Array.isArray(ids) || ids.length === 0) {
        return { status: false, data: null, message: 'No IDs provided' };
      }

      // Ensure BaseModel has an initialized Mongo connection for recycle_bin
      // backups and data_change_log.
      const base = new BaseModel('sales');
      await base.getCollection('recycle_bin');

      const objectIds = ids
        .map((id) => {
          if (!id) return null;
          const str = String(id).trim();
          return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
        })
        .filter((oid) => oid);

      if (objectIds.length === 0) {
        return { status: false, data: null, message: 'No valid IDs provided' };
      }

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');
      const transactionCollection = db.collection('transaction');
      const customersCollection = db.collection('customers');
      const cashRegisterCollection = db.collection('cashregister');
      const branchesCollection = db.collection('branches');
      const itemsCollection = db.collection('items');
      const stockLogsRepository = new StockLogsRepository();

      const paymentCandidates = await salesCollection
        .find({
          _id: { $in: objectIds },
          ...(BaseModel.license ? { license: scopedId(BaseModel.license) } : {}),
          ...(BaseModel.currentBranch ? { branch_id: scopedId(BaseModel.currentBranch) } : {}),
        })
        .toArray();
      // A previous attempt or sync may have retained a snapshot while the sale
      // is still live. Never overwrite it or replay a possibly partial stock
      // adjustment. Check the entire selection before marking any row deleted.
      if (requireRecycleBackup && paymentCandidates.length) {
        const existing = await db.collection('recycle_bin').findOne(
          {
            _id: { $in: paymentCandidates.map((sale) => sale._id) },
            document_name: 'sales',
            ...(BaseModel.license ? { license: scopedId(BaseModel.license) } : {}),
            ...(BaseModel.currentBranch ? { branch_id: scopedId(BaseModel.currentBranch) } : {}),
          },
          { projection: { _id: 1 } }
        );
        if (existing) {
          return {
            status: false,
            statusCode: 409,
            data: null,
            message:
              'A selected sale already has a Recycle Bin record. Check payments and stock before retrying.',
          };
        }
      }
      for (const sale of paymentCandidates) {
        if (sale.external_sale)
          throw Object.assign(
            new Error('Marketplace sales must be adjusted through their extension, not deleted.'),
            { statusCode: 409 }
          );
        if (sale.captain_payment_plan && sale.payment_status === 'Paid' && objectIds.length !== 1)
          throw Object.assign(
            new Error(
              'Delete paid restaurant bills one at a time so each payment journal can be retained safely.'
            ),
            { statusCode: 409 }
          );
        if (sale.captain_payment_plan && sale.payment_status === 'Paid' && !requireRecycleBackup)
          throw Object.assign(
            new Error('Deleting a paid restaurant sale requires a retained Recycle Bin backup.'),
            { statusCode: 409 }
          );
        const deletion = await require('../services/restaurant-sale-delete').begin(db, sale);
        captainEdits.push(deletion);
      }

      const licenseFilter = BaseModel.license ? { license: scopedId(BaseModel.license) } : {};

      const salesFilter = {
        _id: { $in: objectIds },
        ...licenseFilter,
        external_sale: { $exists: false },
        $or: [
          { captain_payment_plan: { $exists: false } },
          ...captainEdits.filter((entry) => entry.filter).map((entry) => entry.filter),
        ],
        ...(BaseModel.currentBranch ? { branch_id: scopedId(BaseModel.currentBranch) } : {}),
      };

      const salesDocs = await salesCollection.find(salesFilter).toArray();
      if (expectedHold && (salesDocs.length !== 1 || salesDocs[0].sale_process !== 'Hold')) {
        return {
          status: false,
          statusCode: 409,
          message: 'The parked sale changed. Refresh sales.',
        };
      }
      // Check every local reservation before claiming any or creating backups.
      const parked = require('../services/parked-stock');
      const claims = new Map();
      for (const doc of salesDocs) {
        const claim = await parked.prepare(db, doc);
        if (claim) claims.set(String(doc._id), claim);
      }
      if (requireRecycleBackup || strictCleanup) {
        for (const doc of salesDocs) {
          const retained = { ...doc };
          delete retained.captain_edit_token;
          delete retained.captain_edit_until;
          const backup = await BaseModel.deletedDocumentBackup('sales', retained, {
            requireRetention: requireRecycleBackup,
          });
          if (!backup || backup.status !== true) {
            throw Object.assign(
              new Error(
                backup?.message === 'Enable Recycle Bin before deleting sales'
                  ? backup.message
                  : 'Sale was not deleted. The Recycle Bin backup failed. Ask an administrator to check storage and the existing backups.'
              ),
              { statusCode: 409 }
            );
          }
        }
      }

      for (const [saleId, claim] of claims) releases.set(saleId, await claim());
      // Write change logs for each sale id (PHP BaseModel::changeLog parity)
      for (const { _id: oid } of salesDocs) {
        try {
          await base.changeLog('sales', BaseModel.loggedUser, oid, 'delete');
        } catch (e) {
          // changeLog is non-throwing by design; ignore failures.
        }
      }

      // Mark before side effects. A failed clean-start deletion must never
      // restore stock twice on retry, even after restarting the app.
      if (strictCleanup) {
        for (const doc of salesDocs) {
          if (doc.demo_cleanup_pending)
            throw new Error('An interrupted demo sale cleanup needs review before retrying.');
          const claimed = await salesCollection.updateOne(
            {
              _id: doc._id,
              branch_id: doc.branch_id,
              license: doc.license,
              updated_date: doc.updated_date,
              demo_cleanup_pending: { $exists: false },
            },
            { $set: { demo_cleanup_pending: true, updated_date: new Date() } }
          );
          if (!claimed.matchedCount)
            throw new Error('The sale changed during demo cleanup. Refresh and retry.');
        }
      }
      const referenceIds = salesDocs.flatMap(({ _id }) =>
        strictCleanup ? [_id, String(_id)] : [_id]
      );
      // Deleting an invoice does not move money. Keep posted tenders for
      // both active and historical sessions, including legacy records.
      // Only clean loose references in uninitialized register placeholders.
      deletionStarted = true;
      try {
        await cashRegisterCollection.updateMany(
          {
            'register_sales.sales_id': { $in: referenceIds },
            register_id: { $exists: false },
            register_status: { $exists: false },
            register_opendate: { $exists: false },
            register_closedate: { $exists: false },
            opening_float: { $exists: false },
            closing_tenders: { $exists: false },
            ...licenseFilter,
            ...(BaseModel.currentBranch ? { branch_id: scopedId(BaseModel.currentBranch) } : {}),
          },
          {
            ...(strictCleanup ? { $set: { updated_date: new Date() } } : {}),
            $pull: {
              register_sales: {
                sales_id: { $in: referenceIds },
              },
            },
          }
        );
      } catch (e) {
        if (strictCleanup || captainEdits.some((entry) => entry.filter)) throw e;
        // Do not block delete flow on register cleanup issues
        console.error('Error cleaning cashregister for deleted sales:', e);
      }

      const now = new Date();

      for (const doc of salesDocs) {
        if (!doc) continue;

        const saleId = doc._id;
        const customerId = doc.customer_id || doc.customer || null;
        const branchId = doc.branch_id || doc.branch || BaseModel.currentBranch || null;
        const licenseId = doc.license || BaseModel.license || null;

        // Handle partial customer transactions (wallet) when partial_check is true
        const partialCheck = doc.partial_check === 'true' || doc.partial_check === true;

        if (partialCheck && customerId) {
          try {
            const txFilter = {
              sale_id: strictCleanup ? { $in: [saleId, String(saleId)] } : saleId,
              customer_id: customerId,
            };
            if (branchId) {
              txFilter.branch_id = branchId;
            }
            if (licenseId) {
              txFilter.license = licenseId;
            }

            const txDocs = await transactionCollection.find(txFilter).toArray();
            for (const tx of txDocs) {
              const retained = await BaseModel.deletedDocumentBackup('transaction', tx);
              if (strictCleanup && !retained?.status)
                throw new Error('Could not retain the payment deletion record.');
            }

            await transactionCollection.deleteMany(txFilter);

            const customerMatchAnd = [{ customer_id: customerId }];
            if (branchId) {
              customerMatchAnd.push({ branch_id: branchId });
            }
            if (licenseId) {
              customerMatchAnd.push({ license: licenseId });
            }

            const aggregateMatch = customerMatchAnd.length > 0 ? { $and: customerMatchAnd } : {};

            const walletAgg = await transactionCollection
              .aggregate([
                { $match: aggregateMatch },
                {
                  $group: {
                    _id: null,
                    totalInAmount: {
                      $sum: {
                        $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0],
                      },
                    },
                    totalOutAmount: {
                      $sum: {
                        $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0],
                      },
                    },
                  },
                },
                {
                  $addFields: {
                    totalAmountDue: {
                      $subtract: ['$totalInAmount', '$totalOutAmount'],
                    },
                  },
                },
              ])
              .toArray();

            let totalWalletAmount = 0;
            if (walletAgg.length > 0) {
              const row = walletAgg[0];
              totalWalletAmount =
                typeof row.totalAmountDue === 'number'
                  ? row.totalAmountDue
                  : Number(row.totalAmountDue || 0) || 0;
            }

            const customerFilter = {
              _id: customerId,
            };
            if (branchId) {
              customerFilter.branch_id = branchId;
            }
            if (licenseId) {
              customerFilter.license = licenseId;
            }

            await customersCollection.updateOne(customerFilter, {
              $set: {
                balance: totalWalletAmount,
                ...(strictCleanup ? { updated_date: new Date() } : {}),
              },
            });
          } catch (e) {
            if (strictCleanup || captainEdits.some((entry) => entry.filter)) throw e;
            console.error('Error updating customer wallet during sale delete:', e);
          }
        }

        // Backup sales document to recycle_bin
        try {
          if (!requireRecycleBackup && !strictCleanup)
            await BaseModel.deletedDocumentBackup('sales', doc);
        } catch (e) {
          console.error('Error backing up deleted sale document:', e);
        }

        // Only restore verified reserved units for a parked cart.
        const reserved = releases.get(String(doc._id));
        const saleProcess = doc.sale_process || null;
        if (!reserved && saleProcess && String(saleProcess).toLowerCase() === 'hold') {
          continue;
        }

        const branchForStock = branchId || BaseModel.currentBranch || doc.branch_id || doc.branch;
        let branchSettings = null;
        if (branchForStock) {
          try {
            let normalizedBranchId = branchForStock;
            if (branchForStock instanceof mongoose.Types.ObjectId) {
              normalizedBranchId = branchForStock;
            } else if (mongoose.Types.ObjectId.isValid(String(branchForStock))) {
              normalizedBranchId = new mongoose.Types.ObjectId(String(branchForStock));
            }

            branchSettings = await branchesCollection.findOne({
              _id: normalizedBranchId,
            });
          } catch (e) {
            if (strictCleanup || captainEdits.some((entry) => entry.filter)) throw e;
            console.error('Error loading branch settings for sale delete stock log:', e);
          }
        }

        const stockLogStatus = [true, 'true'].includes(branchSettings?.stock_management_log);

        const items = reserved || (Array.isArray(doc.items) ? doc.items : []);
        const salesIdentifier = doc.sales_id || doc.invoice_number || (saleId && saleId.toString());

        for (const item of items) {
          try {
            const rawItemId = item.item_id || item.item || item.id;
            if (!rawItemId) continue;

            const quantity =
              item.item_quantity != null
                ? item.item_quantity
                : item.quantity != null
                  ? item.quantity
                  : 0;
            const itemQty = require('../helpers/selling-units').stockQuantity(item, quantity || 0);
            if (!Number.isFinite(itemQty) || itemQty <= 0) continue;

            let itemObjectId = null;
            if (
              rawItemId &&
              typeof rawItemId === 'object' &&
              rawItemId._bsontype === 'ObjectID' &&
              typeof rawItemId.toString === 'function'
            ) {
              itemObjectId = new mongoose.Types.ObjectId(rawItemId.toString());
            } else if (mongoose.Types.ObjectId.isValid(String(rawItemId))) {
              itemObjectId = new mongoose.Types.ObjectId(String(rawItemId));
            }

            if (!itemObjectId) continue;

            const itemFilter = {
              _id: { $eq: itemObjectId },
            };
            if (licenseId) {
              itemFilter.license = { $eq: licenseId };
            }

            if (reserved) Object.assign(itemFilter, parked.itemScope(branchForStock));
            // Capture the balance at the instant of this movement. A separate
            // lookup can become stale while another receipt changes the SKU.
            const itemDoc = await itemsCollection.findOneAndUpdate(
              { ...itemFilter, track_inventory: { $in: [true, 'true'] } },
              [
                {
                  $set: {
                    available_quantity: stockBalanceExpression(
                      { $ifNull: ['$available_quantity', 0] },
                      itemQty
                    ),
                    updated_date: now,
                  },
                },
              ],
              { returnDocument: 'before', includeResultMetadata: false }
            );
            if (!itemDoc && reserved) throw new Error('Reserved item unavailable');
            if (!itemDoc) continue;
            const openingBalance = Number(itemDoc.available_quantity || 0);
            const availableQuantity = stockBalance(openingBalance, itemQty);
            if (stockLogStatus) {
              const countStr = String(itemQty);

              const stockLog = await stockLogsRepository.createStockLog({
                stocklog: stockLogStatus,
                branch_id: branchForStock,
                view_item_id: itemObjectId,
                item_barcode_id: itemDoc.barcode_id || '',
                item_name: item.item_name || item.name || itemDoc.name || '',
                item_quantity: itemQty,
                process: 'Delete Sale',
                reference: salesIdentifier || '',
                opening_balance: openingBalance,
                closing_balance: availableQuantity,
                count: countStr,
                date: now,
                action: 'Add',
                changed_by_userid: BaseModel.loggedUser,
                changed_by: BaseModel.loggedUserName || 'System',
              });
              if (
                (reserved || strictCleanup || captainEdits.some((entry) => entry.filter)) &&
                stockLog?.status === false
              )
                throw new Error('Stock log could not be saved during deletion.');
            }
          } catch (e) {
            if (reserved || strictCleanup || captainEdits.some((entry) => entry.filter)) throw e;
            console.error('Error restoring stock for deleted sale item:', e);
          }
        }
      }

      const deleted = await salesCollection.deleteMany(salesFilter);
      if (typeof deleted?.deletedCount === 'number' && deleted.deletedCount !== salesDocs.length)
        throw new Error('Sale deletion was interrupted and needs review.');
      deletionCompleted = true;

      return {
        status: true,
        data: objectIds.map((oid) => oid.toString()),
        message: 'success',
      };
    } catch (error) {
      console.error('Error in deleteSaleCollectionData:', error);
      const needsReview =
        deletionStarted &&
        (releases.size || strictCleanup || captainEdits.some((entry) => entry.filter));
      return {
        status: false,
        statusCode: needsReview ? 409 : error.statusCode || error.status || 500,
        data: null,
        message: needsReview
          ? 'Sale deletion was interrupted. Payment and stock cleanup need review before retrying.'
          : error.message,
      };
    } finally {
      for (const deletion of captainEdits)
        await deletion.finish({ completed: deletionCompleted, started: deletionStarted });
    }
  }

  async getById(id, { SaleModel } = {}) {
    if (!id) return null;
    const Model = this.getModel(SaleModel);
    const tenant = activeTenantFilter();
    return Object.keys(tenant).length ? Model.findOne({ _id: id, ...tenant }) : Model.findById(id);
  }

  async findById(id, { projection, populate, SaleModel } = {}) {
    if (!id) return null;
    const Model = this.getModel(SaleModel);

    const tenant = activeTenantFilter();
    let query = Object.keys(tenant).length
      ? Model.findOne({ _id: id, ...tenant })
      : Model.findById(id);

    if (projection) {
      query = query.select(projection);
    }

    if (populate) {
      // Allow single path or array of populate specs
      if (Array.isArray(populate)) {
        populate.forEach((pop) => {
          query = query.populate(pop);
        });
      } else {
        query = query.populate(populate);
      }
    }

    return query.lean();
  }

  async save(sale) {
    if (!sale) return null;
    if (!sale.isNew && sale.external_sale)
      throw Object.assign(new Error('Marketplace sales require an extension adjustment.'), {
        status: 409,
      });
    if (!sale.isNew && typeof sale.$where !== 'function') {
      if (sale.captain_payment_plan) {
        await require('../services/captain-payment-guard').mutable(await BaseModel.getDb(), sale);
        sale.set('captain_payment_plan', undefined);
      }
      const expectedCapacity = Object.prototype.hasOwnProperty.call(
        sale.$where || {},
        'seating_capacity_revision'
      )
        ? sale.$where.seating_capacity_revision
        : (sale.seating_capacity_revision ?? { $exists: false });
      sale.$where = {
        ...(sale.$where || {}),
        external_sale: { $exists: false },
        captain_payment_plan: { $exists: false },
        seating_capacity_revision: expectedCapacity,
      };
    }
    return sale.save();
  }

  async updateWalletAmount(saleId, walletAmount) {
    try {
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const result = await salesCollection.updateOne(
        {
          _id: new mongoose.Types.ObjectId(saleId),
          license: BaseModel.license,
          external_sale: { $exists: false },
        },
        {
          $set: {
            wallet_amount: parseFloat(walletAmount),
          },
        }
      );

      return result.modifiedCount > 0;
    } catch (error) {
      console.error('Error updating wallet amount:', error);
      return false;
    }
  }

  async aggregate(pipeline, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.aggregate(pipeline);
  }

  async find(match, projection, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    let query = Model.find(match);
    if (projection) {
      query = query.select(projection);
    }
    return query.lean();
  }

  async findOne(match, projection, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    let query = Model.findOne(match);
    if (projection) {
      query = query.select(projection);
    }
    return query.lean();
  }

  async countDocuments(match, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.countDocuments(match);
  }

  async getSaleForReceipt(id, { SaleModel } = {}) {
    if (!id) return null;
    const Model = this.getModel(SaleModel);
    return Model.findOne({
      $or: [{ _id: id }, { sales_id: id }],
    }).populate('branch_id');
  }

  async getSaleForCustomerPrint(id, { SaleModel } = {}) {
    if (!id) return null;
    const Model = this.getModel(SaleModel);
    return Model.findOne({
      $or: [{ _id: id }, { sales_id: id }],
    })
      .populate('branch_id')
      .populate('items.item_id')
      .lean();
  }

  async userReportPage(data, options, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(data.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      const rawBranch = data.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const branchObjectIds = (branchIds || [])
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [
        { branch_id: { $in: branchObjectIds } },
        { updated_date: { $gte: fromDate, $lte: toDate } },
      ];
      if (BaseModel.license) {
        andConditions.push({ license: BaseModel.license });
      }

      /** @type {Record<string, any>} */
      const filters = { $and: andConditions };
      if (data.user_id && mongoose.Types.ObjectId.isValid(data.user_id)) {
        filters.user_id = new mongoose.Types.ObjectId(data.user_id);
      }

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const pipeline = [
        { $unwind: '$items' },
        { $match: filters },
        {
          $addFields: {
            sales_total_num: {
              ...reportSaleTotal(),
            },
            tax_num: { $toDouble: { $ifNull: ['$tax', 0] } },
            company_price_total_num: {
              $toDouble: { $ifNull: ['$items.company_price_total', 0] },
            },
          },
        },
        {
          $group: {
            _id: { user_id: '$user_id', sale_id: '$_id' },
            user_name: { $first: '$user_name' },
            tax: { $first: '$tax_num' },
            cost: { $sum: '$company_price_total_num' },
            sales_total: { $first: reportSaleTotal() },
            refund_total: { $first: '$items_return_total' },
          },
        },
        {
          $group: {
            _id: { user_id: '$_id.user_id' },
            user_name: { $last: '$user_name' },
            profit: { $sum: { $subtract: ['$sales_total', { $add: ['$tax', '$cost'] }] } },
            sales_total: { $sum: '$sales_total' },
            sales_avg: { $avg: '$sales_total' },
            refund_total: { $sum: '$refund_total' },
            sales_count: { $sum: 1 },
          },
        },
        {
          $facet: {
            rows: [
              { $sort: { sales_total: -1, '_id.user_id': 1 } },
              { $skip: skip },
              { $limit: limit },
            ],
            totals: [
              {
                $group: {
                  _id: null,
                  employees: { $sum: 1 },
                  sales: { $sum: '$sales_count' },
                  amount: { $sum: '$sales_total' },
                },
              },
            ],
          },
        },
      ];
      const [report] = await salesCollection.aggregate(pipeline, { allowDiskUse: true }).toArray();
      const summary = report.totals[0] || { employees: 0, sales: 0, amount: 0 };
      const salesList = report.rows;
      const list = salesList.map((doc) => {
        const id = doc._id || {};
        return {
          user_name: doc.user_name,
          user_id: id.user_id,
          sales_payment: round(doc.sales_total || 0, 2),
          refund_payment: round(doc.refund_total || 0, 2),
          sales_count: doc.sales_count || 0,
          sales_profit: round(doc.profit || 0, 2),
          sales_avg: round(doc.sales_avg || 0, 2),
        };
      });

      const total = summary.employees;

      return {
        status: true,
        list,
        summary: { sales: summary.sales, amount: round(summary.amount, 2) },
        pagination: {
          page,
          limit,
          total,
          pages: Math.max(Math.ceil(total / (limit || 1)), 1),
        },
        message: 'Get Successfully',
      };
    } catch (error) {
      console.error('Error in userReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getUserGraphicalReports(value = {}, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(value.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(value.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      const rawBranch = value.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const branchObjectIds = (branchIds || [])
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [
        {
          branch_id: { $in: branchObjectIds },
          ...reportableSales(),
        },
        {
          updated_date: { $gte: fromDate, $lte: toDate },
          ...(BaseModel.license ? { license: BaseModel.license } : {}),
        },
      ];

      const condition = { $and: andConditions };
      if (value.user_id && mongoose.Types.ObjectId.isValid(value.user_id)) {
        condition.user_id = new mongoose.Types.ObjectId(value.user_id);
      }

      const db = await BaseModel.getDb();
      const collection = db.collection('sales');

      const pipeline = [
        { $match: condition },
        {
          $project: {
            items_total: reportSaleTotal(),
            h: {
              $dayOfWeek: {
                date: '$updated_date',
                timezone: timeZone,
              },
            },
          },
        },
        {
          $group: {
            _id: '$h',
            totalValue: { $sum: reportSaleTotal() },
          },
        },
      ];

      const salesData = await collection.aggregate(pipeline).toArray();

      if (!Array.isArray(salesData) || salesData.length === 0) {
        return {
          status: true,
          data: [],
          message: '',
        };
      }

      const days = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
      const totalsByIndex = new Array(7).fill(0);

      for (const doc of salesData) {
        const dow = typeof doc._id === 'number' ? doc._id : Number(doc._id) || 0;
        if (dow >= 1 && dow <= 7) {
          const idx = dow === 7 ? 0 : dow; // 7 -> 0 (Sat), 1..6 -> 1..6
          totalsByIndex[idx] += Number(doc.totalValue || 0);
        }
      }

      const arrSalesPurchase = [];
      for (let m = 0; m < 7; m++) {
        arrSalesPurchase.push({
          week: days[m],
          sales: round(totalsByIndex[m] || 0, 2),
        });
      }

      return {
        status: true,
        data: arrSalesPurchase,
        message: 'Graphical report successfully',
      };
    } catch (error) {
      console.error('Error in getUserGraphicalReports:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async returnSalesReportPage(data = {}, options = {}, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTs = BaseModel.startingDate
        ? BaseModel.startingDate(data.starting_date, timeZone)
        : Date.parse(data.starting_date || '') || 0;
      const toTs = BaseModel.endingDate
        ? BaseModel.endingDate(data.ending_date, timeZone)
        : Date.parse(data.ending_date || '') || Date.now();

      const fromDate = new Date(fromTs || 0);
      const toDate = new Date(toTs || Date.now());

      const branchIds = Array.isArray(data.branchid) ? data.branchid : [];
      const branchObjectIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      if (branchObjectIds.length) {
        andConditions.push({ branch_id: { $in: branchObjectIds } });
      }
      andConditions.push({
        sale_process: { $in: ['PartialReturn', 'FullReturn'] },
      });

      if (!mongoose.Types.ObjectId.isValid(data.license)) throw Error('Missing license');
      andConditions.push({ license: new mongoose.Types.ObjectId(String(data.license)) });
      if (data.customer) {
        if (!mongoose.Types.ObjectId.isValid(data.customer)) throw Error('Invalid customer');
        andConditions.push({
          customer_id: {
            $in: [String(data.customer), new mongoose.Types.ObjectId(String(data.customer))],
          },
        });
      }
      const filters = { $and: andConditions };
      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const stages = [
        { $match: filters },
        { $unwind: '$items_return' },
        { $unwind: '$items_return.returnArray' },
        { $set: { event: '$items_return.returnArray' } },
        {
          $set: {
            eventDate: {
              $convert: {
                input: {
                  $ifNull: [
                    '$event.returnDate',
                    { $arrayElemAt: ['$event.returnValue.return_date', 0] },
                  ],
                },
                to: 'date',
                onError: null,
                onNull: null,
              },
            },
          },
        },
        { $match: { eventDate: { $gte: fromDate, $lte: toDate } } },
      ];
      if (data.search) {
        const literal = new RegExp(data.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        stages.push({
          $match: {
            $or: ['sales_id', 'customer_name', 'event.returnId', 'event.returnValue.return_id'].map(
              (k) => ({ [k]: literal })
            ),
          },
        });
      }
      stages.push({
        $project: {
          sale_id: '$sales_id',
          customer_name: 1,
          payment_mode: 1,
          date: '$eventDate',
          ref: '$event.returnId',
          count: { $size: { $ifNull: ['$event.returnValue', []] } },
          amount: {
            $ifNull: ['$event.itemsTotalAmount', { $sum: '$event.returnValue.total_amount' }],
          },
        },
      });
      const sort =
        options.sort === 'new'
          ? { date: -1, _id: -1, ref: 1 }
          : { amount: -1, date: -1, _id: -1, ref: 1 };
      const [result] = await salesCollection
        .aggregate([
          ...stages,
          {
            $facet: {
              list: [{ $sort: sort }, { $skip: skip }, { $limit: limit }],
              counts: [{ $count: 'total' }],
            },
          },
        ])
        .toArray();
      const list = result.list.map((row) => ({
        id: row._id,
        sale_id: row.sale_id,
        customer_name: row.customer_name,
        payment_mode: row.payment_mode,
        date: formatDate(row.date),
        return: round(row.amount || 0, 2),
        count: row.count,
      }));
      const total = result.counts[0]?.total || 0;
      return {
        status: true,
        list,
        pagination: {
          page,
          limit,
          total,
          pages: Math.max(Math.ceil(total / (limit || 1)), 1),
        },
        message: 'Get Successfully',
      };
    } catch (error) {
      console.error('Error in returnSalesReportPage:', error);
      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      return {
        status: false,
        list: null,
        pagination: {
          page: 1,
          limit,
          total: 0,
          pages: 1,
        },
        message: error.message,
      };
    }
  }

  async returnProductReportPage(data = {}, options = {}, { SaleModel } = {}) {
    try {
      const rawBranch = data.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const branchObjectIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      if (branchObjectIds.length) {
        andConditions.push({ branch_id: { $in: branchObjectIds } });
      }

      if (data.sales_id && mongoose.Types.ObjectId.isValid(data.sales_id)) {
        andConditions.push({ _id: new mongoose.Types.ObjectId(data.sales_id) });
      }

      if (BaseModel.license) {
        andConditions.push({ license: BaseModel.license });
      }

      const filters = andConditions.length ? { $and: andConditions } : {};

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : BaseModel.limit;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const pipeline = [
        { $unwind: '$items_return' },
        { $unwind: '$items_return.returnArray' },
        { $unwind: '$items_return.returnArray.returnValue' },
        { $match: filters },
        {
          $group: {
            _id: {
              sales_id: '$sales_id',
              item_id: '$items_return.returnArray.returnValue.item_id',
              item_name: '$items_return.returnArray.returnValue.item_name',
              customer_name: '$customer_name',
              customer_phone: '$customer_phone',
              customer_email: '$customer_email',
              customer_address: '$customer_address',
              user_name: '$user_name',
              branch_name: '$branch_name',
            },
            item_quantity: {
              $sum: '$items_return.returnArray.returnValue.item_quantity',
            },
            total_amount: {
              $sum: '$items_return.returnArray.returnValue.total_amount',
            },
          },
        },
        {
          $facet: {
            rows: [
              { $sort: { total_amount: -1, '_id.item_id': 1 } },
              { $skip: skip },
              { $limit: limit },
            ],
            totals: [
              {
                $group: {
                  _id: null,
                  products: { $sum: 1 },
                  quantity: { $sum: '$item_quantity' },
                  amount: { $sum: '$total_amount' },
                },
              },
            ],
          },
        },
      ];

      const [report = {}] = await salesCollection
        .aggregate(pipeline, { allowDiskUse: true })
        .toArray();
      const summary = report.totals?.[0] || { products: 0, quantity: 0, amount: 0 };
      const aggResults = report.rows || [];
      const list = [];
      const customDetails = {
        sales_id: null,
        customer_name: null,
        customer_phone: null,
        customer_email: null,
        customer_address: null,
        user_name: null,
        branch_name: null,
      };

      for (const doc of aggResults) {
        const id = doc._id || {};
        list.push({
          _id: id.item_id ? id.item_id.toString() : '',
          name: id.item_name || '',
          total_amount: round(doc.total_amount || 0, 2),
          item_quantity: round(doc.item_quantity || 0, 2),
        });

        if (!customDetails.sales_id && id.sales_id) {
          customDetails.sales_id = id.sales_id;
          customDetails.customer_name = id.customer_name || '';
          customDetails.customer_phone = id.customer_phone || '';
          customDetails.customer_email = id.customer_email || '';
          customDetails.customer_address = id.customer_address || '';
          customDetails.user_name = id.user_name || '';
          customDetails.branch_name = id.branch_name || '';
        }
      }

      const total = summary.products;
      return {
        status: true,
        list,
        summary: { quantity: summary.quantity, amount: round(summary.amount, 2) },
        pagination: {
          page,
          limit,
          total,
          pages: Math.max(Math.ceil(total / (limit || 1)), 1),
        },
        message: 'Get Successfully',
      };
    } catch (error) {
      console.error('Error in productBasedReportPage:', error);
      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      return {
        status: false,
        list: null,
        pagination: {
          page: 1,
          limit,
          total: 0,
          pages: 1,
        },
        message: error.message,
      };
    }
  }

  async pendingSalesReportPage(data, options, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTs = BaseModel.startingDate
        ? BaseModel.startingDate(data.starting_date, timeZone)
        : Date.parse(data.starting_date || '') || 0;
      const toTs = BaseModel.endingDate
        ? BaseModel.endingDate(data.ending_date, timeZone)
        : Date.parse(data.ending_date || '') || Date.now();

      const fromDate = new Date(fromTs || 0);
      const toDate = new Date(toTs || Date.now());

      const branchIds = Array.isArray(data.branchid) ? data.branchid : [];
      const branchObjectIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      if (branchObjectIds.length) {
        andConditions.push({ branch_id: { $in: branchObjectIds } });
      }
      andConditions.push({ sale_process: { $in: ['Add', 'Edit', 'PartialReturn'] } });

      const dateAndPayment = {
        updated_date: { $gte: fromDate, $lte: toDate },
        $or: [
          { payment_status: 'Partialy Paid' },
          { payment_status: PAYMENT_STATUS.PENDING },
          { payment_pending: { $gt: 0 } },
        ],
      };
      if (BaseModel.license) {
        dateAndPayment.license = BaseModel.license;
      }
      andConditions.push(dateAndPayment);

      const filters = { $and: andConditions };

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const pipeline = [
        { $match: filters },
        {
          $group: {
            _id: {
              date: '$updated_date',
              id: '$_id',
              sales_id: '$sales_id',
              user_name: '$user_name',
              customer_name: '$customer_name',
              customer_phone: '$customer_phone',
              number_of_items: '$number_of_items',
            },
            pending_amount: { $sum: reportSaleTotal() },
            partial_amount: { $sum: '$partial_balance' },
            due_amount: { $sum: '$payment_pending' },
          },
        },
        { $sort: { pending_amount: -1 } },
        { $skip: skip },
        { $limit: limit },
      ];

      const aggResults = await salesCollection.aggregate(pipeline).toArray();

      const list = (aggResults || []).map((doc) => {
        const id = doc._id || {};
        const rawDate = id.date;
        const formattedDate = rawDate ? formatDate(rawDate) : null;
        return {
          date: formattedDate,
          id: id.id,
          sale_id: id.sales_id,
          customer_name: id.customer_name,
          customer_phone: id.customer_phone,
          pending_amount: round(doc.pending_amount || 0, 2),
          partial_amount: round(doc.partial_amount || 0, 2),
          due_amount: round(doc.due_amount || 0, 2),
          number_of_items: id.number_of_items,
        };
      });

      const total = await salesCollection.countDocuments(filters);

      return {
        status: true,
        list,
        pagination: {
          page,
          limit,
          total,
          pages: Math.max(Math.ceil(total / (limit || 1)), 1),
        },
        message: 'Get Successfully',
      };
    } catch (error) {
      console.error('Error in pendingSalesReportPage:', error);
      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      return {
        status: false,
        list: null,
        pagination: {
          page: 1,
          limit,
          total: 0,
          pages: 1,
        },
        message: error.message,
      };
    }
  }

  async pendingCustomerReportPage(data = {}, options = {}, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTs = BaseModel.startingDate
        ? BaseModel.startingDate(data.starting_date, timeZone)
        : Date.parse(data.starting_date || '') || 0;
      const toTs = BaseModel.endingDate
        ? BaseModel.endingDate(data.ending_date, timeZone)
        : Date.parse(data.ending_date || '') || Date.now();

      const fromDate = new Date(fromTs || 0);
      const toDate = new Date(toTs || Date.now());

      const branchIds = Array.isArray(data.branchid) ? data.branchid : [];
      const branchObjectIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      if (branchObjectIds.length) {
        andConditions.push({ branch_id: { $in: branchObjectIds } });
      }
      andConditions.push({ sale_process: { $in: ['Add', 'Edit', 'PartialReturn'] } });

      const dateAndPayment = {
        updated_date: { $gte: fromDate, $lte: toDate },
        $or: [
          { payment_status: 'Partialy Paid' },
          { payment_status: PAYMENT_STATUS.PENDING },
          { payment_pending: { $gt: 0 } },
        ],
      };
      if (BaseModel.license) {
        dateAndPayment.license = BaseModel.license;
      }
      andConditions.push(dateAndPayment);

      const filters = { $and: andConditions };

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const pipeline = [
        { $match: filters },
        {
          $group: {
            _id: {
              customer_id: '$customer_id',
              customer_name: '$customer_name',
              customer_phone: '$customer_phone',
              referrer: { $ifNull: ['$referrer_name', '--'] },
            },
            number_of_items: { $sum: '$number_of_items' },
            pending_amount: { $sum: reportSaleTotal() },
            partial_amount: { $sum: '$partial_balance' },
            due_amount: { $sum: '$payment_pending' },
          },
        },
        { $sort: { pending_amount: -1 } },
        { $skip: skip },
        { $limit: limit },
      ];

      const aggResults = await salesCollection.aggregate(pipeline).toArray();

      const list = (aggResults || []).map((doc) => {
        const id = doc._id || {};
        return {
          customer_id: id.customer_id ? id.customer_id.toString() : '',
          customer_name: id.customer_name || '',
          customer_phone: id.customer_phone || '',
          sales_payment: round(doc.pending_amount || 0, 2),
          partial_balance: round(doc.partial_amount || 0, 2),
          due_balance: round(doc.due_amount || 0, 2),
          sales_count: doc.number_of_items || 0,
          referrer: id.referrer || '--',
        };
      });

      const countPipeline = [
        { $match: filters },
        {
          $group: {
            _id: {
              customer_id: '$customer_id',
              customer_name: '$customer_name',
              customer_phone: '$customer_phone',
            },
          },
        },
        { $count: 'total' },
      ];

      const countDocs = await salesCollection.aggregate(countPipeline).toArray();
      const total = (countDocs[0] && countDocs[0].total) || 0;

      return {
        status: true,
        list,
        pagination: {
          page,
          limit,
          total,
          pages: Math.max(Math.ceil(total / (limit || 1)), 1),
        },
        message: 'Get Successfully',
      };
    } catch (error) {
      console.error('Error in pendingCustomerReportPage:', error);
      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : 5;
      return {
        status: false,
        list: null,
        pagination: {
          page: 1,
          limit,
          total: 0,
          pages: 1,
        },
        message: error.message,
      };
    }
  }

  async taxSalesReportPage(data, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      // Match legacy PHP BaseModel::startingDate / endingDate behaviour
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(data.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      // Convert branch IDs to ObjectIds (same as PHP array_merge of ObjectIDs)
      const branchIds = Array.isArray(data.branchid) ? data.branchid : [];
      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      // Build filters for items with tax amount > 0, including license scope
      const firstClause = {
        branch_id: { $in: objectBranchIds },
        ...reportableSales(),
      };

      const secondClause = {
        updated_date: { $gte: fromDate, $lte: toDate },
        'items.tax_amount': { $gt: 0 },
        ...(BaseModel.license ? { license: BaseModel.license } : {}),
      };

      const filter = {
        $and: [firstClause, secondClause],
      };

      // Aggregate pipeline mirroring PHP implementation
      const pipeline = [
        { $unwind: '$items' },
        { $match: filter },
        {
          $group: {
            _id: { items: '$items' },
          },
        },
        { $sort: { _id: -1 } },
      ];

      const results = await Model.aggregate(pipeline);

      // Transform results using BaseModel.simplifyFields like PHP simplifyFields
      const rawTaxData = Array.isArray(results)
        ? results.map((doc) => BaseModel.simplifyFields(doc))
        : [];

      // Normalize tax_name for legacy frontend expectations:
      // when items.tax_fields === null and items.tax > 0, tax_name must be
      // a non-empty string so existing JS can safely call slice() on it.
      const taxData = rawTaxData.map((doc) => {
        try {
          const items = doc && doc._id && doc._id.items;
          if (!items) return doc;

          const hasNullTaxFields = items.tax_fields === null;
          const hasPositiveTax =
            items.tax !== undefined && items.tax !== null && Number(items.tax) > 0;

          if (hasNullTaxFields && hasPositiveTax) {
            const currentName = items.tax_name;
            const isValidString = typeof currentName === 'string' && currentName.trim().length > 0;

            if (!isValidString) {
              const numericTax = Number(items.tax);
              if (Number.isFinite(numericTax) && numericTax > 0) {
                // e.g. "5% Tax" for tax = 5
                items.tax_name = `${numericTax}% Tax`;
              } else {
                items.tax_name = 'Tax';
              }
            }
          }
        } catch (e) {
          // Keep original doc if normalization fails
        }
        return doc;
      });

      const responseData = {
        tax_details: taxData,
      };

      return {
        status: true,
        data: responseData,
        message: 'Get tax details successfully',
      };
    } catch (error) {
      console.error('Error in taxSalesReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /*
   * The item/category details tables send these rows to the client RAW, and
   * the client renders row.items_total.toFixed(2) per row - so one sale
   * document without the denormalised totals (demo-seeded sales carry
   * sales_total only; imports and old PHP data vary too) white-paged the
   * whole details view. The totals are answered here with the same fallbacks
   * the sales list formatter uses, so every row is renderable.
   */
  _renderableSaleRows(rawList) {
    const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
    return (rawList || []).map((doc) => {
      if (doc.captain_transfer_allocation) {
        const bill = buildBillPayload(doc, doc.captain_transfer_allocation);
        const currency = Money.policy(doc.captain_transfer_allocation);
        return {
          ...doc,
          items_total: bill.total,
          items_return_total: Money.fromMinor(
            Money.toMinor(Number(doc.items_return_total) || 0, currency),
            currency
          ),
          currencyCode: currency.currencyCode,
          currencyDigits: currency.currencyDigits,
        };
      }
      return {
        ...doc,
        items_total: round2(doc.items_total ?? doc.sales_total ?? doc.total ?? 0),
        items_return_total: round2(doc.items_return_total ?? 0),
      };
    });
  }

  async _saleActivityTotals(Model, matchFilter) {
    // Stream the complete history: page totals omit sales, while a raw Mongo
    // sum bypasses the saved transfer allocation and its integrity checks.
    const cursor = Model.find(matchFilter).lean().cursor();
    const groups = new Map();
    try {
      for await (const doc of cursor) {
        const [row] = this._renderableSaleRows([doc]);
        const code = /^[A-Z]{3}$/.test(row.currencyCode || '') ? row.currencyCode : '';
        const digits =
          Number.isInteger(row.currencyDigits) && row.currencyDigits >= 0 && row.currencyDigits <= 4
            ? row.currencyDigits
            : 2;
        const group = groups.get(code) || {
          currencyCode: code,
          currencyDigits: digits,
          sale: 0n,
          returned: 0n,
        };
        group.currencyDigits = Math.max(group.currencyDigits, digits);
        // Four-place integer accumulation avoids floating point drift between
        // bills. Keep legacy unknown currency separate from named currencies.
        const minor = (amount) => {
          const value = Math.round(Number(amount) * 10000);
          if (!Number.isSafeInteger(value))
            throw new Error('Activity amount is outside the supported range.');
          return BigInt(value);
        };
        group.sale += minor(row.items_total);
        group.returned += minor(row.items_return_total);
        groups.set(code, group);
      }
    } finally {
      await cursor.close();
    }
    const amount = (value) => {
      const number = Number(value);
      if (!Number.isSafeInteger(number))
        throw new Error('Activity total is outside the supported range.');
      return number / 10000;
    };
    return [...groups.values()]
      .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode))
      .map((group) => ({
        currencyCode: group.currencyCode,
        currencyDigits: group.currencyDigits,
        total: amount(group.sale),
        return_total: amount(group.returned),
      }));
  }

  _lineActivityCurrencyTotals(sales, returns) {
    const groups = new Map();
    for (const [rows, field] of [
      [sales, 'total'],
      [returns, 'return_total'],
    ]) {
      for (const row of rows) {
        const code =
          typeof row._id?.code === 'string' && /^[A-Z]{3}$/.test(row._id.code) ? row._id.code : '';
        const digits =
          Number.isInteger(row._id?.digits) && row._id.digits >= 0 && row._id.digits <= 4
            ? row._id.digits
            : 2;
        const group = groups.get(code) || {
          currencyCode: code,
          currencyDigits: digits,
          total: 0,
          return_total: 0,
        };
        group.currencyDigits = Math.max(group.currencyDigits, digits);
        group[field] += Number(row.total_amount) || 0;
        groups.set(code, group);
      }
    }
    return [...groups.values()]
      .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode))
      .map((group) => ({
        ...group,
        total: Money.fromMinor(Money.toMinor(group.total, group), group),
        return_total: Money.fromMinor(Money.toMinor(group.return_total, group), group),
      }));
  }

  async itemSaleDetailsPage(value, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      // Normalize branch ids (may come as single value or array)
      const rawBranch = value.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      const rawItemId = value.item_id;

      // If no item_id is provided at all, mirror PHP shape but return an
      // empty, successful payload instead of an error so the frontend can
      // show an empty Activities table without a toast.
      if (!rawItemId) {
        const limit = parseInt(options.limit, 10) || 5;
        const page = parseInt(options.page, 10) || 1;

        const emptyTable = {
          status: true,
          data: {
            list: [],
            total: 0,
            current_page: page,
            total_pages: 0,
            per_page: limit,
          },
          message: 'Get Successfully',
        };

        return {
          status: true,
          data: {
            sale: [],
            return: [],
            table: emptyTable,
          },
          message: 'get detail successfully',
        };
      }

      // Support both string and ObjectId item_id representations. This keeps
      // compatibility with legacy PHP data (where item_id was often stored as
      // a plain string) and newer Node-created sales (which may use ObjectId).
      const itemIdCandidates = [rawItemId];
      if (mongoose.Types.ObjectId.isValid(rawItemId)) {
        itemIdCandidates.push(new mongoose.Types.ObjectId(rawItemId));
      }

      const branchCondition =
        objectBranchIds.length > 0 ? { branch_id: { $in: objectBranchIds } } : null;

      // Filters used for the main table (sales that have this item either in items or return items)
      const tableFilters = {
        $and: [
          branchCondition,
          {
            $or: [
              { 'items.item_id': { $in: itemIdCandidates } },
              {
                'items_return.returnArray.returnValue.item_id': {
                  $in: itemIdCandidates,
                },
              },
            ],
          },
        ].filter(Boolean),
      };

      // Filters for sales side (items only)
      const filters = {
        $and: [branchCondition, { 'items.item_id': { $in: itemIdCandidates } }].filter(Boolean),
      };

      // Filters for returns side (items_return only)
      const returnFilters = {
        $and: [
          branchCondition,
          {
            'items_return.returnArray.returnValue.item_id': {
              $in: itemIdCandidates,
            },
          },
        ].filter(Boolean),
      };

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);
      const sort = options.sort || { _id: 1 };

      // Fetch paginated list for table (similar to PHP parent::page result)
      const list = this._renderableSaleRows(
        await Model.find(tableFilters).sort(sort).skip(skip).limit(limit).lean()
      );

      const totalCount = await Model.countDocuments(tableFilters);

      const tableData = {
        status: true,
        data: {
          list,
          total: totalCount,
          current_page: page,
          total_pages: limit ? Math.ceil(totalCount / limit) : 0,
          per_page: limit,
        },
        message: 'Get Successfully',
      };

      // Aggregate total quantity for sales side
      const salesList = await Model.aggregate([
        { $match: filters },
        { $unwind: '$items' },
        {
          $match: {
            ...filters,
            // Cancelled preparations stay in audit history but are not sales.
            // Returns retain their separate existing gross/return accounting.
            sale_process: { $not: /^(cancelled|canceled)$/i },
            'items.cancelled': { $in: [null, false, 0, ''] },
            'items.status': { $not: /^(cancelled|canceled)$/i },
            $expr: {
              $gt: [
                {
                  $convert: {
                    input: { $ifNull: ['$items.item_quantity', '$items.quantity'] },
                    to: 'double',
                    onError: 0,
                    onNull: 0,
                  },
                },
                0,
              ],
            },
          },
        },
        {
          $group: {
            _id: {
              code: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyCode',
                  { $ifNull: ['$currencyCode', ''] },
                ],
              },
              digits: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyDigits',
                  { $ifNull: ['$currencyDigits', 2] },
                ],
              },
            },
            total_amount: {
              $sum: {
                $ifNull: ['$items.total_amount', { $ifNull: ['$items.total', 0] }],
              },
            },
            total_qty: {
              $sum: {
                $ifNull: ['$items.item_quantity', '$items.quantity'],
              },
            },
          },
        },
      ]);

      const salesValues = salesList.length
        ? [salesList.reduce((sum, doc) => sum + (Number(doc.total_qty) || 0), 0)]
        : [];

      // Aggregate total quantity for returns side
      const returnList = await Model.aggregate([
        { $unwind: '$items_return' },
        { $unwind: '$items_return.returnArray' },
        { $unwind: '$items_return.returnArray.returnValue' },
        { $match: returnFilters },
        {
          $group: {
            _id: {
              code: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyCode',
                  { $ifNull: ['$currencyCode', ''] },
                ],
              },
              digits: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyDigits',
                  { $ifNull: ['$currencyDigits', 2] },
                ],
              },
            },
            total_amount: {
              $sum: '$items_return.returnArray.returnValue.total_amount',
            },
            total_qty: {
              $sum: '$items_return.returnArray.returnValue.item_quantity',
            },
          },
        },
      ]);

      const returnValues = returnList.length
        ? [returnList.reduce((sum, doc) => sum + (Number(doc.total_qty) || 0), 0)]
        : [];

      const currencyTotals = this._lineActivityCurrencyTotals(salesList, returnList);
      const saleAmount = currencyTotals.length === 1 ? currencyTotals[0].total : 0;
      const returnAmount = currencyTotals.length === 1 ? currencyTotals[0].return_total : 0;

      const arrTableData = {
        sale: salesValues,
        return: returnValues,
        sale_amount: saleAmount,
        currency_totals: currencyTotals,
        return_amount: returnAmount,
        table: tableData,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in itemSaleDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async categorySaleDetailsPage(value, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      // Normalize branch ids (may come as single value or array)
      const rawBranch = value.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      if (!value.category_id || !mongoose.Types.ObjectId.isValid(value.category_id)) {
        return {
          status: false,
          data: null,
          message: 'Invalid category id',
        };
      }

      const categoryObjectId = new mongoose.Types.ObjectId(value.category_id);

      // Filters used for the main table (sales that have category either in items or return items)
      const tableFilters = {
        $and: [
          { branch_id: { $in: objectBranchIds } },
          {
            $or: [
              { 'items.category_id': categoryObjectId },
              {
                'items_return.returnArray.returnValue.category_id': categoryObjectId,
              },
            ],
          },
        ],
      };

      // Filters for sales side (items only)
      const filters = {
        $and: [{ branch_id: { $in: objectBranchIds } }, { 'items.category_id': categoryObjectId }],
      };

      // Filters for returns side (items_return only)
      const returnFilters = {
        $and: [
          { branch_id: { $in: objectBranchIds } },
          {
            'items_return.returnArray.returnValue.category_id': categoryObjectId,
          },
        ],
      };

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);
      const sort = options.sort || { _id: 1 };

      // Fetch paginated list for table (similar to PHP parent::page result)
      const list = this._renderableSaleRows(
        await Model.find(tableFilters).sort(sort).skip(skip).limit(limit).lean()
      );

      const totalCount = await Model.countDocuments(tableFilters);

      const tableData = {
        status: true,
        data: {
          list,
          total: totalCount,
          current_page: page,
          total_pages: limit ? Math.ceil(totalCount / limit) : 0,
          per_page: limit,
        },
        message: 'Get Successfully',
      };

      // Aggregate total quantity for sales side
      const salesList = await Model.aggregate([
        { $match: filters },
        { $unwind: '$items' },
        {
          $match: {
            ...filters,
            // Cancelled preparations stay in audit history but are not sales.
            // Returns retain their separate existing gross/return accounting.
            sale_process: { $not: /^(cancelled|canceled)$/i },
            'items.cancelled': { $in: [null, false, 0, ''] },
            'items.status': { $not: /^(cancelled|canceled)$/i },
            $expr: {
              $gt: [
                {
                  $convert: {
                    input: { $ifNull: ['$items.item_quantity', '$items.quantity'] },
                    to: 'double',
                    onError: 0,
                    onNull: 0,
                  },
                },
                0,
              ],
            },
          },
        },
        {
          $group: {
            _id: {
              code: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyCode',
                  { $ifNull: ['$currencyCode', ''] },
                ],
              },
              digits: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyDigits',
                  { $ifNull: ['$currencyDigits', 2] },
                ],
              },
            },
            total_amount: {
              $sum: {
                $ifNull: ['$items.total_amount', { $ifNull: ['$items.total', 0] }],
              },
            },
            total_qty: {
              $sum: {
                $ifNull: ['$items.item_quantity', '$items.quantity'],
              },
            },
          },
        },
      ]);

      const salesValues = salesList.length
        ? [salesList.reduce((sum, doc) => sum + (Number(doc.total_qty) || 0), 0)]
        : [];

      // Aggregate total quantity for returns side
      const returnList = await Model.aggregate([
        { $unwind: '$items_return' },
        { $unwind: '$items_return.returnArray' },
        { $unwind: '$items_return.returnArray.returnValue' },
        { $match: returnFilters },
        {
          $group: {
            _id: {
              code: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyCode',
                  { $ifNull: ['$currencyCode', ''] },
                ],
              },
              digits: {
                $ifNull: [
                  '$captain_transfer_allocation.currencyDigits',
                  { $ifNull: ['$currencyDigits', 2] },
                ],
              },
            },
            total_amount: {
              $sum: '$items_return.returnArray.returnValue.total_amount',
            },
            total_qty: {
              $sum: '$items_return.returnArray.returnValue.item_quantity',
            },
          },
        },
      ]);

      const returnValues = returnList.length
        ? [returnList.reduce((sum, doc) => sum + (Number(doc.total_qty) || 0), 0)]
        : [];

      const currencyTotals = this._lineActivityCurrencyTotals(salesList, returnList);
      const saleAmount = currencyTotals.length === 1 ? currencyTotals[0].total : 0;
      const returnAmount = currencyTotals.length === 1 ? currencyTotals[0].return_total : 0;

      const arrTableData = {
        sale: salesValues,
        return: returnValues,
        sale_amount: saleAmount,
        currency_totals: currencyTotals,
        return_amount: returnAmount,
        table: tableData,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in categorySaleDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async userSalesDetailsPage(value, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      const arrayMerge = [];
      if (value.branchid && Array.isArray(value.branchid)) {
        for (let i = 0; i < value.branchid.length; i++) {
          if (mongoose.Types.ObjectId.isValid(value.branchid[i])) {
            arrayMerge.push(new mongoose.Types.ObjectId(value.branchid[i]));
          }
        }
      }

      if (!value.user_id || !mongoose.Types.ObjectId.isValid(value.user_id) || !arrayMerge.length) {
        return {
          status: false,
          data: null,
          message: 'Invalid branch or user id',
        };
      }

      // Match PHP filter structure exactly - user_id and license in same object
      const filters = {
        $and: [
          { branch_id: { $in: arrayMerge } },
          {
            user_id: new mongoose.Types.ObjectId(value.user_id),
            license: new mongoose.Types.ObjectId(options.license || value.license),
          },
        ],
      };

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);
      const sort = options.sort || { _id: 1 };

      const list = this._renderableSaleRows(
        await Model.find(filters).sort(sort).skip(skip).limit(limit).lean()
      );

      const totalCount = await Model.countDocuments(filters);

      const tableData = {
        status: true,
        data: {
          list,
          total: totalCount,
          current_page: page,
          total_pages: limit ? Math.ceil(totalCount / limit) : 0,
          per_page: limit,
        },
        message: 'Get Successfully',
      };

      // Aggregation match filter - same structure as find()
      const salesList = await Model.aggregate([
        { $match: filters },
        {
          $group: {
            _id: '$user_id',
            total_amount: { $sum: '$sales_total' },
          },
        },
      ]);

      const total = [];
      for (const doc of salesList) {
        total.push(round(doc.total_amount || 0, 2));
      }

      const arrTableData = {
        table: tableData,
        total,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in userSalesDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async returnProductViewPage(id, { SaleModel } = {}) {
    try {
      if (!id) {
        return {
          status: false,
          data: null,
          message: 'Return id is required',
        };
      }

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const filters = {
        'items_return.returnArray.returnValue.return_id': id,
      };

      const branchId = BaseModel.currentBranch || null;
      if (branchId && mongoose.Types.ObjectId.isValid(String(branchId))) {
        filters.branch_id = new mongoose.Types.ObjectId(String(branchId));
      }

      if (BaseModel.license) {
        filters.license = BaseModel.license;
      }

      const pipeline = [
        { $unwind: '$items_return' },
        { $unwind: '$items_return.returnArray' },
        { $unwind: '$items_return.returnArray.returnValue' },
        { $match: filters },
        {
          $group: {
            _id: {
              return_id: '$items_return.returnArray.returnValue.return_id',
              return_date: '$items_return.returnArray.returnValue.return_date',
              customer_name: '$customer_name',
              customer_phone: '$customer_phone',
              customer_email: '$customer_email',
              customer_address: '$customer_address',
            },
            item_id: {
              $first: '$items_return.returnArray.returnValue.item_id',
            },
            item_name: {
              $first: '$items_return.returnArray.returnValue.item_name',
            },
            item_price: {
              $first: '$items_return.returnArray.returnValue.item_price',
            },
            item_discount: {
              $first: '$items_return.returnArray.returnValue.item_discount',
            },
            item_discount_percentage: {
              $first: '$items_return.returnArray.returnValue.item_discount_percentage',
            },
            item_quantity: {
              $first: '$items_return.returnArray.returnValue.item_quantity',
            },
            tax: {
              $first: '$items_return.returnArray.returnValue.tax',
            },
            tax_type: {
              $first: '$items_return.returnArray.returnValue.tax_type',
            },
            total_amount: {
              $first: '$items_return.returnArray.returnValue.total_amount',
            },
            payment_mode: {
              $first: '$items_return.returnArray.returnValue.payment_mode',
            },
          },
        },
      ];

      const salesList = await salesCollection.aggregate(pipeline).toArray();

      const productValues = [];

      // Local helper to wrap Date/number/string into legacy Extended JSON
      const wrapDateForLegacyLocal = (value) => {
        if (!value) return value;
        if (
          typeof value === 'object' &&
          value.$date &&
          typeof value.$date === 'object' &&
          Object.prototype.hasOwnProperty.call(value.$date, '$numberLong')
        ) {
          return value;
        }
        let dateObj = null;
        if (value instanceof Date) {
          dateObj = value;
        } else if (typeof value === 'number') {
          const d = new Date(value);
          if (!Number.isNaN(d.getTime())) dateObj = d;
        } else if (typeof value === 'string') {
          const ts = Date.parse(value);
          if (!Number.isNaN(ts)) {
            dateObj = new Date(ts);
          }
        }
        if (!dateObj) return value;
        return {
          $date: {
            $numberLong: String(dateObj.getTime()),
          },
        };
      };

      for (const doc of salesList) {
        const c = doc._id || {};

        const price = Number(doc.item_price ?? 0);
        const qty = Number(doc.item_quantity ?? 0);
        const discount = Number(doc.item_discount ?? 0);
        const discountPct = Number(doc.item_discount_percentage ?? 0);
        const taxRate = Number(doc.tax ?? 0);
        const taxType = String(doc.tax_type || '').toLowerCase();

        let subPrice;
        if (taxType === 'inclusive') {
          const taxPrice = (price * taxRate) / (100 + taxRate || 1);
          subPrice = (price - taxPrice) * qty;
        } else {
          subPrice = price * qty;
        }

        let itemDiscountAmountMultiple;
        let totalDiscount;
        if (discount > 0) {
          itemDiscountAmountMultiple = subPrice - discount * qty;
          totalDiscount = discount * qty;
        } else if (discountPct > 0) {
          itemDiscountAmountMultiple = subPrice - subPrice * (discountPct / 100);
          totalDiscount = subPrice * (discountPct / 100);
        } else {
          itemDiscountAmountMultiple = subPrice;
          totalDiscount = 0;
        }

        const taxPrice = (itemDiscountAmountMultiple * taxRate) / 100;
        const totalPrice = itemDiscountAmountMultiple + taxPrice;

        productValues.push({
          return_id: c.return_id,
          return_date: wrapDateForLegacyLocal(c.return_date),
          customer_name: c.customer_name,
          customer_phone: c.customer_phone,
          customer_email: c.customer_email,
          customer_address: c.customer_address,
          subtotal: subPrice,
          sale_discount: totalDiscount,
          sale_tax: taxPrice,
          finaltotal: totalPrice,
          item_id: doc.item_id,
          item_name: doc.item_name,
          item_price: doc.item_price,
          item_discount: doc.item_discount,
          item_discount_percentage: doc.item_discount_percentage,
          item_quantity: doc.item_quantity,
          tax: doc.tax,
          tax_type: doc.tax_type,
          total_amount: doc.total_amount,
          payment_mode: doc.payment_mode,
        });
      }

      return {
        status: true,
        data: productValues,
        message: 'Get detail successfully',
      };
    } catch (error) {
      console.error('Error in returnProductViewPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async paymentSalesTransactionReportPage(data, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(data.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      const branchIds = Array.isArray(data.branchid) ? data.branchid : [];
      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const firstClause = {
        branch_id: { $in: objectBranchIds },
        ...reportableSales(),
        // Transferred guest checks are transactions only once their allocation
        // has a recorded tender. Ordinary desktop KOT bills have no allocation
        // and do not require a Captain-specific payment ledger.
        $or: [
          { sale_process: { $ne: 'KOT' } },
          { captain_transfer_allocation: { $exists: false } },
          { 'captain_payments.0': { $exists: true } },
        ],
      };

      const secondClause = {
        date: { $gte: fromDate, $lte: toDate },
        ...(BaseModel.license ? { license: BaseModel.license } : {}),
      };

      const filters = {
        $and: [firstClause, secondClause],
      };

      if (data.payment_mode && data.payment_mode !== 'All') {
        filters.payment_mode = data.payment_mode;
      }

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const projection = {
        _id: 1,
        branch_id: 1,
        branch_name: 1,
        user_id: 1,
        user_name: 1,
        'origin.actor_name': 1,
        sales_id: 1,
        date: 1,
        items: 1,
        items_return: 1,
        sale_process: 1,
        customer_id: 1,
        customer_name: 1,
        customer_address: 1,
        customer_phone: 1,
        customer_email: 1,
        customer_state: 1,
        place_of_supply: 1,
        customer_country: 1,
        customer_gst_type: 1,
        customer_gst_number: 1,
        payment_pending: 1,
        payment_mode: 1,
        partial_balance: 1,
        partial_check: 1,
        payment_description: 1,
        printing_address: 1,
        payment_status: 1,
        sales_description: 1,
        sales_total: 1,
        sales_round_off: 1,
        round_off: 1,
        return_round_off: 1,
        sales_sub_total: 1,
        items_total: 1,
        paid_amount: 1,
        captain_payments: 1,
        'captain_transfer_allocation.currencyDigits': 1,
        items_return_total: 1,
        items_subtotal: 1,
        items_return_subtotal: 1,
        total_companyprice: 1,
        tax: 1,
        gst: 1,
        sgst: 1,
        discount: 1,
        return_tax: 1,
        return_discount: 1,
        number_of_items: 1,
        number_of_items_return: 1,
        created_date: 1,
        updated_date: 1,
        created_by: 1,
        updated_by: 1,
        wallet_amount: 1,
        sale_extra_discount: 1,
        extra_discount: 1,
        discount_description: 1,
        return_extra_discount: 1,
        extra_discount_type: 1,
        sale_method: 1,
        order: 1,
        multi_payment: 1,
        table_id: 1,
        table_number: 1,
        dine_type: 1,
        person_count: 1,
        was_kot_proceeded: 1,
        denomination_values: 1,
      };

      const rawList = await Model.find(filters)
        .select(projection)
        .sort({ date: -1 })
        .skip(skip)
        .limit(limit)
        .lean();

      const list = (Array.isArray(rawList) ? rawList : []).map((row) => {
        row = {
          ...row,
          user_name: recordedUserName(row.user_name, row.created_by, row.origin?.actor_name),
        };
        if (!row.captain_payments?.length || row.payment_status !== 'Paid') return row;
        const digits = row.captain_transfer_allocation?.currencyDigits;
        return {
          ...row,
          report_amount: row.paid_amount,
          currencyDigits: Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 2,
        };
      });

      const total = await Model.countDocuments(filters);

      return {
        status: true,
        data: {
          list,
          pagination: {
            page,
            limit,
            total,
            pages: Math.max(Math.ceil(total / (limit || 1)), 1),
          },
        },
        message: 'Get payment sales transaction details successfully',
      };
    } catch (error) {
      console.error('Error in paymentSalesTransactionReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getPaymentSaleTypeReport(data = {}, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(data.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      // Branch ids
      const rawBranch = data.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      if (objectBranchIds.length) {
        andConditions.push({ branch_id: { $in: objectBranchIds } });
      }
      andConditions.push({ date: { $gte: fromDate, $lte: toDate } });
      if (BaseModel.license) {
        andConditions.push({ license: BaseModel.license });
      }

      const filters = { $and: andConditions };

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const cursor = salesCollection.find(filters, {
        projection: {
          payment_mode: 1,
          'captain_transfer_allocation.currencyDigits': 1,
          multi_payment: 1,
          items_total: 1,
          payment_status: 1,
          partial_balance: 1,
          payment_pending: 1,
          items_return_total: 1,
        },
        limit: 50000,
        batchSize: 1000,
      });

      const methodTotals = {};

      const docs = await cursor.toArray();
      // Retain the finest persisted precision in this report. Legacy payments
      // remain in hundredths; transferred bills may require thousandths.
      const reportDigits = docs.reduce((digits, doc) => {
        const saved = doc.captain_transfer_allocation?.currencyDigits;
        return Number.isInteger(saved) && saved >= 0 && saved <= 4
          ? Math.max(digits, saved)
          : digits;
      }, 2);

      const round = (value, decimals = 2) => {
        const num = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(num)) return 0;
        const factor = Math.pow(10, decimals);
        return value && !Number.isNaN(value) ? Math.round(value * factor) / factor : 0;
      };

      for (const doc of docs) {
        const saleTotal = Number(doc.items_total || 0);
        const paymentPending = Number(doc.payment_pending || 0);
        // Checkout also stores the full tender in partial_balance for paid sales.
        // Legacy rows without a status need both a collection and a remaining balance.
        const status = String(doc.payment_status || '')
          .trim()
          .toLowerCase();
        const collected = Number(doc.partial_balance || 0);
        const partialBalance =
          paymentPending > 0 && collected > 0 && !['paid', 'completed', 'unpaid'].includes(status)
            ? collected
            : 0;
        const refundTotal = Number(doc.items_return_total || 0);

        let multiPaymentArr = null;
        const raw = doc.multi_payment;
        if (raw !== undefined && raw !== null && raw !== '') {
          if (Array.isArray(raw)) {
            multiPaymentArr = raw;
          } else if (typeof raw === 'object') {
            multiPaymentArr = raw;
          } else if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed !== '') {
              try {
                const decoded = JSON.parse(trimmed);
                if (decoded && typeof decoded === 'object') {
                  multiPaymentArr = decoded;
                }
              } catch (e) {}
            }
          }
        }

        let usedMulti = false;
        if (
          multiPaymentArr &&
          typeof multiPaymentArr === 'object' &&
          Object.keys(multiPaymentArr).length > 0
        ) {
          let sumMulti = 0.0;
          for (const amount of Object.values(multiPaymentArr)) {
            const num = Number(amount) || 0;
            if (num > 0) {
              sumMulti += num;
            }
          }

          if (sumMulti > 0) {
            for (const [method, amount] of Object.entries(multiPaymentArr)) {
              const num = Number(amount) || 0;
              if (num <= 0) continue;

              usedMulti = true;

              let displayName = String(method || '').trim();
              if (!displayName) {
                displayName = 'N/A';
              }
              const methodKey = displayName.replace(/\s+/g, '').toLowerCase();

              if (!methodTotals[methodKey]) {
                methodTotals[methodKey] = {
                  sales_payment_mode: displayName,
                  sales_payment: 0.0,
                  partial_amount: 0.0,
                  outstanding_amount: 0.0,
                  refund_payment: 0.0,
                  sales_count: 0,
                };
              }

              const ratio = sumMulti > 0 ? num / sumMulti : 0.0;

              methodTotals[methodKey].sales_payment += num;
              methodTotals[methodKey].partial_amount += partialBalance * ratio;
              methodTotals[methodKey].outstanding_amount += paymentPending * ratio;
              methodTotals[methodKey].refund_payment += refundTotal * ratio;
              methodTotals[methodKey].sales_count += 1;
            }
          }
        }

        if (!usedMulti) {
          let mode = doc.payment_mode ? String(doc.payment_mode).trim() : '';
          if (!mode) {
            mode = 'N/A';
          }

          const methodKey = mode.replace(/\s+/g, '').toLowerCase();
          if (!methodTotals[methodKey]) {
            methodTotals[methodKey] = {
              sales_payment_mode: mode,
              sales_payment: 0.0,
              partial_amount: 0.0,
              outstanding_amount: 0.0,
              refund_payment: 0.0,
              sales_count: 0,
            };
          }

          methodTotals[methodKey].sales_payment += saleTotal;
          methodTotals[methodKey].partial_amount += partialBalance;
          methodTotals[methodKey].outstanding_amount += paymentPending;
          methodTotals[methodKey].refund_payment += refundTotal;
          methodTotals[methodKey].sales_count += 1;
        }
      }

      const salesValues = Object.values(methodTotals)
        .filter((totals) => {
          const paymentMode = String(totals.sales_payment_mode || '').trim();
          return paymentMode !== '' && paymentMode.toLowerCase() !== 'n/a' && paymentMode !== 'N/A';
        })
        .map((totals) => ({
          sales_payment_mode: totals.sales_payment_mode,
          sales_payment: round(totals.sales_payment || 0, reportDigits),
          partial_amount: round(totals.partial_amount || 0, reportDigits),
          outstanding_amount: round(totals.outstanding_amount || 0, reportDigits),
          refund_payment: round(totals.refund_payment || 0, reportDigits),
          sales_count: Number(totals.sales_count || 0),
        }));

      salesValues.sort((a, b) => {
        const av = a.sales_payment || 0;
        const bv = b.sales_payment || 0;
        if (av === bv) return 0;
        return av < bv ? 1 : -1;
      });

      const graphicalData = {
        payment: salesValues,
        currencyDigits: reportDigits,
      };

      return {
        status: true,
        data: graphicalData,
        message: 'Get payment details successfully',
      };
    } catch (error) {
      console.error('Error in getPaymentSaleTypeReport:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async paymentReturnSalesTranscationReportTable(data, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(data.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      const branchIds = Array.isArray(data.branchid) ? data.branchid : [];
      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const firstClause = {
        branch_id: { $in: objectBranchIds },
        sale_process: { $in: ['PartialReturn', 'FullReturn'] },
      };

      const secondClause = {
        date: { $gte: fromDate, $lte: toDate },
        ...(BaseModel.license ? { license: BaseModel.license } : {}),
      };

      const filters = {
        $and: [firstClause, secondClause],
      };

      if (data.payment_mode && data.payment_mode !== 'All') {
        filters.payment_mode = data.payment_mode;
      }

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const projection = {
        _id: 1,
        branch_id: 1,
        branch_name: 1,
        user_id: 1,
        user_name: 1,
        'origin.actor_name': 1,
        sales_id: 1,
        date: 1,
        items: 1,
        items_return: 1,
        sale_process: 1,
        customer_id: 1,
        customer_name: 1,
        customer_address: 1,
        customer_phone: 1,
        customer_email: 1,
        customer_state: 1,
        place_of_supply: 1,
        customer_country: 1,
        customer_gst_type: 1,
        customer_gst_number: 1,
        payment_pending: 1,
        payment_mode: 1,
        partial_balance: 1,
        partial_check: 1,
        payment_description: 1,
        printing_address: 1,
        payment_status: 1,
        sales_description: 1,
        sales_total: 1,
        sales_round_off: 1,
        round_off: 1,
        return_round_off: 1,
        sales_sub_total: 1,
        items_total: 1,
        items_return_total: 1,
        items_subtotal: 1,
        items_return_subtotal: 1,
        total_companyprice: 1,
        tax: 1,
        gst: 1,
        sgst: 1,
        discount: 1,
        return_tax: 1,
        return_discount: 1,
        number_of_items: 1,
        number_of_items_return: 1,
        created_date: 1,
        updated_date: 1,
        created_by: 1,
        updated_by: 1,
        wallet_amount: 1,
        sale_extra_discount: 1,
        extra_discount: 1,
        discount_description: 1,
        return_extra_discount: 1,
        extra_discount_type: 1,
        sale_method: 1,
        order: 1,
        multi_payment: 1,
        table_id: 1,
        table_number: 1,
        dine_type: 1,
        person_count: 1,
        was_kot_proceeded: 1,
        denomination_values: 1,
      };

      const rawList = await Model.find(filters)
        .select(projection)
        .sort({ date: -1 })
        .skip(skip)
        .limit(limit)
        .lean();

      const list = (Array.isArray(rawList) ? rawList : []).map((row) => ({
        ...row,
        user_name: recordedUserName(row.user_name, row.created_by, row.origin?.actor_name),
      }));

      const total = await Model.countDocuments(filters);

      return {
        status: true,
        data: {
          list,
          pagination: {
            page,
            limit,
            total,
            pages: Math.max(Math.ceil(total / (limit || 1)), 1),
          },
        },
        message: 'Get payment return sales transaction details successfully',
      };
    } catch (error) {
      console.error('Error in paymentReturnSalesTranscationReportTable:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getPaymentGraphicalReports(data, { SaleModel } = {}) {
    try {
      // Match legacy PHP BaseModel::startingDate / endingDate behaviour
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTimestamp = BaseModel.startingDate(data.starting_date, timeZone);
      const toTimestamp = BaseModel.endingDate(data.ending_date, timeZone);

      const fromDate = new Date(fromTimestamp || 0);
      const toDate = new Date(toTimestamp || Date.now());

      // Branch ids
      const rawBranch = data.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      if (objectBranchIds.length) {
        andConditions.push({ branch_id: { $in: objectBranchIds } });
      }
      andConditions.push({ date: { $gte: fromDate, $lte: toDate } });
      if (BaseModel.license) {
        andConditions.push({ license: BaseModel.license });
      }

      const filters = { $and: andConditions };

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const cursor = salesCollection.find(filters, {
        projection: {
          payment_mode: 1,
          multi_payment: 1,
          items_total: 1,
          items_return_total: 1,
        },
        limit: 50000,
        batchSize: 1000,
      });

      /** @type {Record<string, { sales_payment_mode: string, sales_payment: number, sales_return_total: number }>} */
      const methodTotals = {};

      const docs = await cursor.toArray();

      // Local helper copied from sale.model.js to match legacy rounding behaviour
      const round = (value, decimals = 2) => {
        const num = typeof value === 'number' ? value : Number(value);
        if (!Number.isFinite(num)) return 0;
        const factor = Math.pow(10, decimals);
        return value && !Number.isNaN(value) ? Math.round(value * factor) / factor : 0;
      };

      for (const doc of docs) {
        const itemsTotal = Number(doc.items_total || 0);
        const itemsReturn = Number(doc.items_return_total || 0);

        let multiPaymentArr = null;
        const raw = doc.multi_payment;
        if (raw !== undefined && raw !== null && raw !== '') {
          if (Array.isArray(raw)) {
            multiPaymentArr = raw;
          } else if (typeof raw === 'object') {
            multiPaymentArr = raw;
          } else if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed !== '') {
              try {
                const decoded = JSON.parse(trimmed);
                if (decoded && typeof decoded === 'object') {
                  multiPaymentArr = decoded;
                }
              } catch (e) {
                // Ignore malformed JSON and fall back to single payment_mode
              }
            }
          }
        }

        let usedMulti = false;
        if (
          multiPaymentArr &&
          typeof multiPaymentArr === 'object' &&
          Object.keys(multiPaymentArr).length > 0
        ) {
          // First compute the sum of positive multi_payment amounts.
          let sumMulti = 0.0;
          for (const amount of Object.values(multiPaymentArr)) {
            const num = Number(amount) || 0;
            if (num > 0) {
              sumMulti += num;
            }
          }

          if (sumMulti > 0) {
            for (const [method, amount] of Object.entries(multiPaymentArr)) {
              const num = Number(amount) || 0;
              if (num <= 0) continue;

              usedMulti = true;

              // Normalise key: lowercase, no spaces; keep first
              // seen variant as display label.
              let displayName = String(method || '').trim();
              if (!displayName) {
                displayName = 'N/A';
              }
              const methodKey = displayName.replace(/\s+/g, '').toLowerCase();

              if (!methodTotals[methodKey]) {
                methodTotals[methodKey] = {
                  sales_payment_mode: displayName,
                  sales_payment: 0.0,
                  sales_return_total: 0.0,
                };
              }

              // Amount actually taken via this method.
              methodTotals[methodKey].sales_payment += num;

              // Allocate returns proportionally to the payment split.
              const ratio = sumMulti > 0 ? num / sumMulti : 0.0;
              methodTotals[methodKey].sales_return_total += itemsReturn * ratio;
            }
          }
        }

        // Fallback: no usable multi_payment found; treat the whole bill
        // as belonging to its single payment_mode value.
        if (!usedMulti) {
          let mode = doc.payment_mode ? String(doc.payment_mode).trim() : '';
          if (!mode) {
            mode = 'N/A';
          }

          const methodKey = mode.replace(/\s+/g, '').toLowerCase();
          if (!methodTotals[methodKey]) {
            methodTotals[methodKey] = {
              sales_payment_mode: mode,
              sales_payment: 0.0,
              sales_return_total: 0.0,
            };
          }

          methodTotals[methodKey].sales_payment += itemsTotal;
          methodTotals[methodKey].sales_return_total += itemsReturn;
        }
      }

      // Normalise into the expected array format; sort by sales_payment
      // descending so the most-used modes appear first.
      const salesValues = Object.values(methodTotals)
        .filter((totals) => {
          const paymentMode = String(totals.sales_payment_mode || '').trim();
          return paymentMode !== '' && paymentMode.toLowerCase() !== 'n/a' && paymentMode !== 'N/A';
        })
        .map((totals) => ({
          sales_payment_mode: totals.sales_payment_mode,
          sales_payment: round(totals.sales_payment || 0, 2),
          sales_return_total: round(totals.sales_return_total || 0, 2),
        }));

      salesValues.sort((a, b) => {
        const av = a.sales_payment || 0;
        const bv = b.sales_payment || 0;
        if (av === bv) return 0;
        return av < bv ? 1 : -1; // descending
      });

      const graphicalData = {
        sales: salesValues,
      };

      return {
        status: true,
        data: graphicalData,
        message: 'Graphical report successfully',
      };
    } catch (error) {
      console.error('Error in getPaymentGraphicalReports:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async customerSaleDetailsPage(value, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      // Normalize branch ids (may come as single value or array)
      const rawBranch = value.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      // Validate customer id & branches
      if (
        !value.customer_id ||
        !mongoose.Types.ObjectId.isValid(value.customer_id) ||
        !objectBranchIds.length
      ) {
        return {
          status: false,
          data: null,
          message: 'Invalid branch or customer id',
        };
      }

      const customerObjectId = new mongoose.Types.ObjectId(value.customer_id);

      // Match legacy PHP fields (branch_id + customer_id) and also support
      // new Mongoose-based sales using the `customer` ref field.
      const matchFilter = {
        $and: [
          { branch_id: { $in: objectBranchIds } },
          {
            $or: [{ customer_id: customerObjectId }, { customer: customerObjectId }],
          },
        ],
      };

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);
      const sort = options.sort || { _id: 1 };

      // Fetch paginated list of sales for this customer
      const list = this._renderableSaleRows(
        await Model.find(matchFilter).sort(sort).skip(skip).limit(limit).lean()
      );

      const totalCount = await Model.countDocuments(matchFilter);

      // Build table structure compatible with PHP BaseModel::page
      const tableData = {
        status: true,
        data: {
          list,
          total: totalCount,
          current_page: page,
          total_pages: limit ? Math.ceil(totalCount / limit) : 0,
          per_page: limit,
        },
        message: 'Get Successfully',
      };

      const currencyTotals = await this._saleActivityTotals(Model, matchFilter);
      // Old clients receive a numeric total only when it represents one
      // currency. Updated clients render every currency group explicitly.
      const totals = currencyTotals.length === 1 ? [currencyTotals[0].total] : [];
      const returnTotals = currencyTotals.length === 1 ? [currencyTotals[0].return_total] : [];

      const arrTableData = {
        table: tableData,
        currency_totals: currencyTotals,
        total: totals,
        return_total: returnTotals,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in customerSaleDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async customerCategorySaleDetailsPage(value, options = {}, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      // Normalize branch ids (may come as single value or array)
      const rawBranch = value.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const objectBranchIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      // Validate category id & branches
      if (
        !value.category_id ||
        !mongoose.Types.ObjectId.isValid(value.category_id) ||
        !objectBranchIds.length
      ) {
        return {
          status: false,
          data: null,
          message: 'Invalid branch or category id',
        };
      }

      const categoryObjectId = new mongoose.Types.ObjectId(value.category_id);

      const matchFilter = {
        $and: [{ branch_id: { $in: objectBranchIds } }, { category_id: categoryObjectId }],
      };

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);
      const sort = options.sort || { _id: 1 };

      // Fetch paginated list of sales for this customer category
      const list = this._renderableSaleRows(
        await Model.find(matchFilter).sort(sort).skip(skip).limit(limit).lean()
      );

      const totalCount = await Model.countDocuments(matchFilter);

      const tableData = {
        status: true,
        data: {
          list,
          total: totalCount,
          current_page: page,
          total_pages: limit ? Math.ceil(totalCount / limit) : 0,
          per_page: limit,
        },
        message: 'Get Successfully',
      };

      const currencyTotals = await this._saleActivityTotals(Model, matchFilter);
      // Old clients receive a numeric total only when it represents one
      // currency. Updated clients render every currency group explicitly.
      const totals = currencyTotals.length === 1 ? [currencyTotals[0].total] : [];
      const returnTotals = currencyTotals.length === 1 ? [currencyTotals[0].return_total] : [];

      const arrTableData = {
        table: tableData,
        currency_totals: currencyTotals,
        return_total: returnTotals,
        total: totals,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'get detail successfully',
      };
    } catch (error) {
      console.error('Error in customerCategorySaleDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async returnSalesOrder(
    payload = {},
    {
      SaleModel,
      deviceId,
      preview: review = false,
      expectedRefund,
      expectedVersion,
      mobileReviewId,
      reviewDevice,
      tillReturnRequestId,
      recordRefundAudit,
      beforeRefund,
      reviewExpires,
      conflictRetries = 0,
    } = {}
  ) {
    const preview = review || payload?.preview;
    if (preview && preview !== true && preview !== 'true') {
      return { status: false, statusCode: 400, message: 'Invalid refund preview request' };
    }
    let returnLockContext = null;
    let refundSession;
    const incompleteRefund =
      'This receipt has an unfinished refund. Check its stock movements and register totals before issuing another refund.';
    const releaseReturnLock = async () => {
      if (!returnLockContext) return;
      const { salesCollection, saleObjectId, licenseFilter, signature, token } = returnLockContext;
      try {
        await salesCollection.updateOne(
          {
            _id: saleObjectId,
            ...licenseFilter,
            'return_refund_lock.signature': signature,
            'return_refund_lock.token': token,
          },
          { $unset: { return_refund_lock: '' } }
        );
      } catch (unlockError) {
        console.error('Error releasing return/refund lock:', unlockError);
      } finally {
        returnLockContext = null;
      }
    };

    try {
      if (!payload || typeof payload !== 'object' || Object.keys(payload).length === 0) {
        return {
          status: false,
          data: null,
          message: 'Return sales value is null',
        };
      }

      const MongooseObjectId = mongoose.Types.ObjectId;

      const partialCheck = String(payload.partial_check) === 'true';
      const paymentPending = Number(payload.payment_pending || 0);

      if (partialCheck && paymentPending > 0) {
        return {
          status: false,
          data: null,
          message: 'Please complete your transaction',
        };
      }

      const rawSaleId =
        payload.sales_id || payload.id || payload.sale_id || payload.sales_document_id || null;

      if (!rawSaleId || !MongooseObjectId.isValid(String(rawSaleId))) {
        return {
          status: false,
          data: null,
          message: 'Sales id is missing or invalid',
        };
      }

      const saleObjectId = new MongooseObjectId(String(rawSaleId));

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');
      const branchesCollection = db.collection('branches');
      const itemsCollection = db.collection('items');

      const licenseFilter = BaseModel.license ? { license: BaseModel.license } : {};

      let saleDocument = await salesCollection.findOne({
        _id: saleObjectId,
        ...activeTenantFilter(),
      });

      if (!saleDocument) {
        return {
          status: false,
          data: null,
          message: 'Sale not found',
        };
      }

      if (saleDocument.external_sale)
        return {
          status: false,
          data: null,
          message:
            'Use the marketplace extension to record the refund and physical return separately.',
        };
      const reviewed = [
        mobileReviewId,
        tillReturnRequestId,
        recordRefundAudit,
        expectedRefund,
        expectedVersion,
        reviewExpires,
        beforeRefund,
      ].some((value) => value !== undefined);
      const recovery = require('../services/return-stock-recovery');
      const identity =
        !preview &&
        !reviewed &&
        recovery.scope(saleDocument, BaseModel.loggedUser, payload, deviceId, BaseModel);
      if (saleDocument.refund_reconciliation_pending) {
        if (
          identity &&
          (await recovery
            .resume(db, saleDocument, identity, payload.expected_return_count)
            .catch(() => false))
        )
          return {
            status: false,
            statusCode: 409,
            data: null,
            message: 'Return history changed. Reopen the receipt and review the remaining items.',
          };
        return { status: false, statusCode: 409, data: null, message: incompleteRefund };
      }

      const branchId =
        saleDocument.branch_id || saleDocument.branch || BaseModel.currentBranch || null;

      let branchSettings = null;
      if (branchId) {
        let normalizedBranchId = branchId;
        if (branchId instanceof MongooseObjectId) {
          normalizedBranchId = branchId;
        } else if (MongooseObjectId.isValid(String(branchId))) {
          normalizedBranchId = new MongooseObjectId(String(branchId));
        }

        try {
          branchSettings = await branchesCollection.findOne({
            _id: normalizedBranchId,
            ...(BaseModel.license ? { license: BaseModel.license } : {}),
          });
        } catch (e) {
          console.error('Error loading branch settings for return sales:', e);
        }
      }

      const licenseId = saleDocument.license || BaseModel.license || null;

      let items, returnItems;
      try {
        const { reconcile } = require('../utils/order-line');
        const saved = saleDocument.items || [];
        items = reconcile(Array.isArray(payload.items) ? payload.items : [], saved);
        returnItems = reconcile(
          Array.isArray(payload.items_return) ? payload.items_return : [],
          saved
        );
      } catch (error) {
        if (
          error.message !== 'invalid_order_line' &&
          error.message !== 'order_line_product_changed'
        ) {
          throw error;
        }
        // Existing server message key. The till translates this exact text.
        return { status: false, statusCode: 409, data: null, message: 'Invalid item' };
      }
      const now = new Date();

      if (!returnItems.length) {
        return {
          status: false,
          data: null,
          message: 'No return items provided',
        };
      }

      const returnSignature = buildReturnSignature(saleObjectId, returnItems, payload);
      const existingReturnTransactions = Array.isArray(saleDocument.return_refund_transactions)
        ? saleDocument.return_refund_transactions
        : [];

      // New tills identify the exact return history displayed for this operation.
      // Older tills retain content-based duplicate detection.
      if (
        tillReturnRequestId &&
        existingReturnTransactions.some((entry) => entry.till_request_id === tillReturnRequestId)
      ) {
        return {
          status: false,
          statusCode: 409,
          message: 'Check the saved refund before continuing.',
        };
      }
      const expectedCount = payload.expected_return_count;
      const versioned = expectedCount !== undefined;
      const priorCount = Array.isArray(saleDocument.items_return)
        ? saleDocument.items_return.length
        : 0;
      if (
        versioned &&
        (!Number.isSafeInteger(expectedCount) || expectedCount < 0 || expectedCount !== priorCount)
      ) {
        return {
          status: false,
          statusCode: 409,
          data: null,
          message: 'Return history changed. Reopen the receipt and review the remaining items.',
        };
      }
      // Older tills sent zero discounts as price, percent or no type. Keep
      // writing the original signature and recognize all three stored forms.
      const legacySignatures = new Set([returnSignature]);
      if (!versioned && Number(payload.extra_discount ?? 0) === 0) {
        for (const type of ['price', 'percent', '']) {
          legacySignatures.add(
            buildReturnSignature(saleObjectId, returnItems, {
              ...payload,
              extra_discount_type: type,
            })
          );
        }
      }
      if (
        !versioned &&
        existingReturnTransactions.some((entry) => legacySignatures.has(entry?.signature))
      ) {
        return {
          status: false,
          statusCode: 409,
          data: null,
          message: 'This refund has already been processed for this sale',
        };
      }

      if (!branchSettings)
        return {
          status: false,
          data: null,
          message: 'Branch settings unavailable. Refresh before returning stock.',
        };
      require('../utils/correction-window').assertAllowed({
        branch: branchSettings,
        key: 'sales_return_days',
        record: saleDocument,
      });

      const lockExpiry = new Date(now.getTime() - 2 * 60 * 1000);
      const lockToken = new MongooseObjectId().toHexString();
      // A reviewed Assist return can race an outlet transfer, withdrawal or
      // correction. Keep both writes conditional on the original receipt.
      const reviewedSale = expectedVersion
        ? [
            activeTenantFilter(),
            require('../services/ai-assist-recorded-sales').recordedSales(),
            {
              payment_correction_pending: { $exists: false },
              refund_reconciliation_pending: { $exists: false },
            },
            require('../utils/refund-version').writeFilter(saleDocument),
          ]
        : [];
      const changed = () =>
        Object.assign(new Error('Review the return again before confirming.'), { statusCode: 409 });
      if (mobileReviewId !== undefined) {
        if (
          preview ||
          !versioned ||
          typeof mobileReviewId !== 'string' ||
          !/^[a-f0-9]{24}$/.test(mobileReviewId) ||
          !reviewDevice ||
          !Number.isFinite(expectedRefund) ||
          expectedRefund <= 0 ||
          !(reviewExpires instanceof Date && reviewExpires.getTime() > Date.now()) ||
          typeof beforeRefund !== 'function' ||
          !BaseModel.loggedUser ||
          !BaseModel.license ||
          !BaseModel.currentBranch ||
          String(saleDocument.user_id) !== String(BaseModel.loggedUser) ||
          require('../utils/refund-version').version(saleDocument) !== expectedVersion ||
          !['paid', 'completed'].includes(String(saleDocument.payment_status).toLowerCase())
        )
          return { status: false, statusCode: 409, data: null, message: changed().message };
        reviewedSale.push({
          user_id: saleDocument.user_id,
          'return_refund_transactions.mobile_review_id': { $ne: mobileReviewId },
          $expr: { $gt: [reviewExpires, '$$NOW'] },
        });
      }
      const checkRefundAccess = async () => {
        try {
          if ((await beforeRefund()) === false)
            throw Object.assign(new Error('Refund access changed.'), { statusCode: 403 });
          if (mobileReviewId !== undefined) {
            // The approval token is supplied after claiming the immutable selection.
            const selection = { ...payload };
            delete selection.approval_token;
            // Bind every review lookup to the persisted receipt and authenticated scope.
            const receiptId = (saved, active) => {
              const hex = String(saved);
              if (!/^[a-f0-9]{24}$/.test(hex) || hex !== String(active)) throw changed();
              return new MongooseObjectId(hex);
            };
            const claimed = await db.collection('mobile_return_reviews').findOne({
              _id: new MongooseObjectId(mobileReviewId),
              license: receiptId(saleDocument.license, BaseModel.license),
              branchId: receiptId(saleDocument.branch_id, BaseModel.currentBranch),
              userId: receiptId(saleDocument.user_id, BaseModel.loggedUser),
              state: 'processing',
              expires: { $gt: new Date() },
            });
            // Compare the submitted selection as data, outside the database filter.
            const { isDeepStrictEqual } = require('node:util');
            if (
              !claimed ||
              !isDeepStrictEqual(claimed.device, reviewDevice) ||
              claimed.amount !== expectedRefund ||
              claimed.version !== expectedVersion ||
              !isDeepStrictEqual(claimed.expires, reviewExpires) ||
              !isDeepStrictEqual(claimed.payload, selection)
            ) {
              throw changed();
            }
          }
        } catch (error) {
          if (![403, 409].includes(error.statusCode)) throw error;
          await releaseReturnLock();
          return {
            status: false,
            statusCode: error.statusCode,
            data: null,
            message: error.message,
          };
        }
      };
      // Match again when acquiring the lock and when posting the refund.
      // Receipts created before the first return may lack items_return.
      const historyGuard = versioned
        ? priorCount === 0
          ? { $or: [{ items_return: { $exists: false } }, { items_return: { $size: 0 } }] }
          : { items_return: { $size: priorCount } }
        : { 'return_refund_transactions.signature': { $nin: [...legacySignatures] } };
      if (!preview) {
        const denied = beforeRefund && (await checkRefundAccess());
        if (denied) return denied;
        const lockResult = await salesCollection.updateOne(
          {
            _id: saleObjectId,
            ...licenseFilter,
            // Do not start a refund after the reviewed deadline, including on
            // transaction retries. A successful lock can finish its settlement.
            ...(reviewExpires ? { $expr: { $gt: [reviewExpires, '$$NOW'] } } : {}),
            payment_correction_pending: { $exists: false },
            refund_reconciliation_pending: { $exists: false },
            $and: [
              ...reviewedSale,
              {
                $or: [
                  { return_refund_lock: { $exists: false } },
                  { 'return_refund_lock.locked_at': { $lt: lockExpiry } },
                ],
              },
              historyGuard,
            ],
          },
          {
            $set: {
              return_refund_lock: {
                token: lockToken,
                signature: returnSignature,
                locked_at: now,
                locked_by: BaseModel.loggedUser || null,
                locked_by_name: BaseModel.loggedUserName || 'System',
              },
            },
          }
        );

        if (!lockResult.modifiedCount) {
          const conflict = { status: false, statusCode: 409, data: null };
          if (reviewExpires && reviewExpires <= new Date())
            return {
              ...conflict,
              message: 'This review expired. Check Sales History before retrying.',
            };
          return {
            ...conflict,
            message: expectedVersion
              ? 'This bill is unavailable for refund. Review Sales History.'
              : 'Refund is already processing or already completed for this sale',
          };
        }

        returnLockContext = {
          salesCollection,
          saleObjectId,
          licenseFilter,
          signature: returnSignature,
          token: lockToken,
        };

        saleDocument =
          (await salesCollection.findOne({ _id: saleObjectId, ...licenseFilter })) || saleDocument;
      }

      const { currencyDigits } = require('../utils/currency').snapshot(saleDocument);
      const remainingQtyByItem = new Map();
      const savedLines = Array.isArray(saleDocument.items) ? saleDocument.items : [];
      const mobileBill =
        (preview || mobileReviewId) &&
        /^mobile:[a-f0-9]{64}$/.test(saleDocument.billing_transaction_id);
      const originalSaleItems = mobileBill
        ? require('../utils/mobile-quick-line').identify(
            saleDocument.billing_transaction_id.slice(7),
            savedLines
          )
        : savedLines;
      for (const item of originalSaleItems) {
        addQtyToMap(remainingQtyByItem, normalizeReturnItemKey(item), item.item_quantity);
      }

      const previouslyReturnedQtyByItem = buildReturnedQtyMap(saleDocument.items_return);
      const incomingReturnQtyByItem = new Map();
      for (const item of returnItems) {
        addQtyToMap(incomingReturnQtyByItem, normalizeReturnItemKey(item), item.item_quantity);
      }

      const overReturnItems = [];
      for (const [itemId, incomingQty] of incomingReturnQtyByItem.entries()) {
        const remainingQty = roundQty(remainingQtyByItem.get(itemId) || 0);
        const alreadyReturnedQty = roundQty(previouslyReturnedQtyByItem.get(itemId) || 0);
        const originalQty = roundQty(remainingQty + alreadyReturnedQty);

        if (incomingQty <= 0 || incomingQty > remainingQty + 0.0001) {
          const returnLine =
            returnItems.find((item) => normalizeReturnItemKey(item) === itemId) || {};
          overReturnItems.push({
            item_id: itemId,
            item_name: returnLine.item_name || returnLine.name || '',
            original_quantity: originalQty,
            already_returned_quantity: alreadyReturnedQty,
            remaining_quantity: remainingQty,
            requested_quantity: incomingQty,
          });
        }
      }

      if (overReturnItems.length) {
        await releaseReturnLock();
        return {
          status: false,
          statusCode: 409,
          data: {
            items: overReturnItems,
          },
          message: 'Return quantity cannot exceed the remaining sale quantity',
        };
      }

      const firstNonEmptyFromArray = (arr, key) => {
        if (!Array.isArray(arr)) return null;
        for (const entry of arr) {
          if (entry && typeof entry[key] === 'string' && entry[key].trim() !== '') {
            return entry[key];
          }
        }
        return null;
      };

      const salesDescriptionFromPayload =
        firstNonEmptyFromArray(returnItems, 'sales_description') ||
        firstNonEmptyFromArray(items, 'sales_description') ||
        (typeof payload.sales_description === 'string' ? payload.sales_description : null);

      const paymentDescriptionFromPayload =
        firstNonEmptyFromArray(returnItems, 'payment_description') ||
        firstNonEmptyFromArray(items, 'payment_description') ||
        (typeof payload.payment_description === 'string' ? payload.payment_description : null);

      const discountDescriptionFromPayload =
        firstNonEmptyFromArray(returnItems, 'discount_description') ||
        firstNonEmptyFromArray(items, 'discount_description') ||
        (typeof payload.discount_description === 'string' ? payload.discount_description : null);

      // The receipt owns its remaining lines, including historical prices, tax and
      // units. A partial return subtracts only the recorded share being refunded.
      const itemsSale = [];
      // Keep the paid line's tax amounts conserved across successive returns.
      function allocatedTax(line, quantity, remaining = false) {
        const result = {};
        for (const key of ['tax_amount', 'igst_tax', 'cgst_tax', 'sgst_tax']) {
          if (line?.[key] == null) continue;
          const value = toNumberSafe(line[key]);
          const precision = key === 'tax_amount' ? currencyDigits : 4;
          const share = round((value * quantity) / Number(line.item_quantity), precision);
          result[key] = remaining ? round(value - share, precision) : share;
        }
        return result;
      }
      for (const line of originalSaleItems) {
        const returnedQty = incomingReturnQtyByItem.get(normalizeReturnItemKey(line)) || 0;
        if (!returnedQty) {
          itemsSale.push({ ...line, total_amount: recordedReturnLineTotal(line) });
          continue;
        }
        const originalQty = toNumberSafe(line.item_quantity);
        const remainingQty = roundQty(originalQty - returnedQty);
        if (remainingQty <= 0) continue;
        const gross = recordedReturnLineTotal(line);
        const returnedGross = round((gross * returnedQty) / originalQty, currencyDigits);
        const remainingAmount = round(gross - returnedGross, currencyDigits);
        // A split table order has both kitchen and till fields. Receipt readers
        // prefer quantity over item_quantity, even after a partial return.
        const aliases = {};
        if (saleDocument.captain_transfer_allocation) {
          if ('quantity' in line) aliases.quantity = remainingQty;
          if ('qty' in line) aliases.qty = remainingQty;
          if ('total' in line) aliases.total = remainingAmount;
          if ('item_total' in line) aliases.item_total = remainingAmount;
          if ('totalSubminor' in line)
            aliases.totalSubminor = Math.round(remainingAmount * 10 ** currencyDigits) * 1000000;
          if (line.item_subtotal != null) {
            const base = toNumberSafe(line.item_subtotal);
            aliases.item_subtotal = round(
              base - round((base * returnedQty) / originalQty, currencyDigits),
              currencyDigits
            );
          }
        }
        itemsSale.push({
          ...line,
          ...aliases,
          item_quantity: remainingQty,

          ...allocatedTax(line, returnedQty, true),
          total_amount: remainingAmount,
          ...(line.company_price_total != null
            ? {
                company_price_total:
                  (toNumberSafe(line.company_price_total) * remainingQty) / originalQty,
              }
            : {}),
        });
      }

      // Use the persisted refund identity for both the receipt and its lines.
      // Separate returns can happen in the same clock tick on different tills.
      const returnObjId = new MongooseObjectId();
      const returnId = 'RFS' + returnObjId.toHexString();
      const itemsReturn = [];
      const effects = [];
      let itemsTotalAmount = 0;

      const available = { $ifNull: ['$available_quantity', 0] };
      const balanceInput = { $cond: [{ $eq: [available, ''] }, 0, available] };
      const returnFlag = true;
      const process = 'Return';

      for (const item of returnItems) {
        // Quick sale lines have a receipt identity but no catalogue item.
        // Only trust an instant line on the persisted mobile bill.
        const rawItemId = item.item_id || item.item || item.id;
        const originalLine = originalSaleItems.find(
          (line) =>
            line &&
            normalizeReturnItemKey(line) === normalizeReturnItemKey(item) &&
            String(line.item_id || line.item || line.itemId || '') === String(rawItemId || '')
        );
        const counterAmount =
          originalLine?.item_status === 'instant' &&
          originalLine.track_inventory === false &&
          String(rawItemId) === require('../services/quick-sale').identity(saleDocument.license);
        const instant =
          counterAmount ||
          (!rawItemId &&
            mobileBill &&
            originalLine?.item_status === 'instant' &&
            /^[a-f0-9]{24}$/.test(originalLine.line_id));
        if (!instant && (!rawItemId || !MongooseObjectId.isValid(String(rawItemId)))) continue;

        const itemFilter = instant
          ? null
          : {
              _id: new MongooseObjectId(String(rawItemId)),
              ...(licenseId ? { license: licenseId } : {}),
            };
        // Validate every returned line before persisting the receipt or restocking any SKU.
        const [itemDoc] = instant
          ? [{ track_inventory: false }]
          : await itemsCollection
              .aggregate([
                { $match: itemFilter },
                {
                  $set: {
                    returnOpeningBalance: {
                      $convert: { input: balanceInput, to: 'double', onError: null },
                    },
                  },
                },
              ])
              .toArray();
        if (!itemDoc) {
          throw Object.assign(
            new Error(
              'A returned item is missing from the catalog. Review the receipt before retrying.'
            ),
            { status: 409 }
          );
        }
        if (
          (itemDoc.track_inventory === true || itemDoc.track_inventory === 'true') &&
          !Number.isFinite(itemDoc.returnOpeningBalance)
        ) {
          throw Object.assign(
            new Error(
              'Correct the stock balance for ' +
                (itemDoc.name || rawItemId) +
                ' before retrying this return.'
            ),
            { status: 409 }
          );
        }

        const qty = toNumberSafe(item.item_quantity, 0);
        const originalQty = toNumberSafe(originalLine?.item_quantity);
        const price = toNumberSafe(originalLine?.item_price ?? item.item_price);
        // Paid line totals include line-level discounts and tax. Allocate the
        // remaining recorded value in proportion to the quantity coming back.
        const totalAmount =
          originalQty > 0
            ? round((recordedReturnLineTotal(originalLine) * qty) / originalQty, currencyDigits)
            : toNumberSafe(item.total_amount ?? qty * price);
        const companyPrice =
          originalQty > 0 && Number.isFinite(Number(originalLine?.company_price_total))
            ? (qty * Number(originalLine.company_price_total)) / originalQty
            : require('../helpers/selling-units').stockQuantity(originalLine || item, qty) *
              toNumberSafe(itemDoc.company_price, 0);

        const discountAmountRaw = toNumberSafe(originalLine && originalLine.item_discount, 0);
        const discountPercentageRaw = toNumberSafe(
          originalLine && originalLine.item_discount_percentage,
          0
        );
        const discountAmount = discountAmountRaw > 0 ? discountAmountRaw : 0;
        const discountPercentage = discountAmountRaw === 0 ? discountPercentageRaw : 0;

        const storedTaxType = originalLine?.tax_type ?? item.tax_type;
        const taxType = ['exc', 'exclusive'].includes(String(storedTaxType).toLowerCase())
          ? 'exclusive'
          : 'inclusive';
        const taxSource =
          originalLine?.tax ?? originalLine?.tax_rate ?? originalLine?.item_tax_rate;
        const components = allocatedTax(originalLine, qty);
        const igst = components.igst_tax || 0,
          cgst = components.cgst_tax || 0,
          sgst = components.sgst_tax || 0;
        const taxAmount = components.tax_amount ?? (igst || cgst + sgst);
        const taxValue = toNumberSafe(taxSource, 0);

        // Only a server-held Assist review can change the native restock policy.
        const damaged =
          (preview || expectedRefund !== undefined) && item.refund_condition === 'damaged';
        const tracked = itemDoc.track_inventory === true || itemDoc.track_inventory === 'true';
        const restock =
          tracked && !damaged
            ? require('../helpers/selling-units').stockQuantity(originalLine || item, qty)
            : 0;
        effects.push({ key: normalizeReturnItemKey(item), tracked, restock, damaged });

        itemsReturn.push({
          unit_conversion: originalLine && originalLine.unit_conversion,
          item_status: process,
          ...(damaged
            ? {
                refund_condition: 'damaged',
                restocked_quantity: 0,
                ...(!(
                  originalQty > 0 &&
                  Number(originalLine?.company_price_total) > 0 &&
                  Number.isFinite(Number(originalLine.company_price_total))
                ) && { cost_unverified: true }),
              }
            : {}),
          return: returnFlag,
          item_name: originalLine?.item_name || item.item_name,
          item_sku:
            (originalLine && (originalLine.item_sku || originalLine.item_code)) ||
            itemDoc.itemid ||
            itemDoc.sku ||
            '',
          item_price: price,
          item_discount: discountAmount,
          item_discount_percentage: discountPercentage,
          item_quantity: qty,
          ...require('../utils/order-line').identity(item),
          item_id: instant && !counterAmount ? '' : rawItemId,
          total_amount: totalAmount,
          barcode_id: itemDoc.barcode_id,
          company_price_total: companyPrice,
          category_id: itemDoc.category_id,
          category_name: itemDoc.category_name,
          supplier_id: itemDoc.supplier_id,
          supplier_name: itemDoc.supplier_name,
          tax: taxValue,
          tax_name: originalLine?.tax_name ?? itemDoc.tax_name,
          tax_amount: taxAmount,
          tax_type: taxType,
          return_id: returnId,
          return_date: now,
          igst_tax: igst,
          cgst_tax: cgst,
          sgst_tax: sgst,
          tax_fields: originalLine?.tax_fields ?? itemDoc.tax_fields,
          item_unit: (originalLine && originalLine.item_unit) || item.item_unit || 'qty',
        });

        itemsTotalAmount += totalAmount;
      }

      const invoiceDiscountType = String(saleDocument.extra_discount_type || '')
        .trim()
        .toLowerCase();
      const invoicePercentage = ['percent', 'percentage'].includes(invoiceDiscountType);
      const invoiceAmount = ['amount', 'flat', 'price', 'fixed'].includes(invoiceDiscountType);
      const returnDiscountType = invoicePercentage
        ? 'percent'
        : invoiceAmount
          ? 'amount'
          : payload.extra_discount_type;
      const discountValue = toNumberSafe(
        invoicePercentage || invoiceAmount ? saleDocument.extra_discount : payload.extra_discount,
        0
      );
      let extraDiscount =
        returnDiscountType === 'percent' ? (itemsTotalAmount * discountValue) / 100 : discountValue;
      let originalBillDiscount;
      if ((invoiceAmount || invoicePercentage) && discountValue > 0) {
        const lineTotal = (sum, line) => sum + recordedReturnLineTotal(line);
        let previouslyReturned = 0;
        let allocatedDiscount = 0;
        for (const block of saleDocument.items_return || []) {
          const history = block?.returnArray;
          previouslyReturned += (history?.returnValue || []).reduce(lineTotal, 0);
          allocatedDiscount += toNumberSafe(history?.extraDiscount, 0);
        }
        const originalTotal = previouslyReturned + saleDocument.items.reduce(lineTotal, 0);
        const percentageDiscountAt = (gross) => {
          const { percentageSplit, round2 } = require('../services/sale-header');
          const split = percentageSplit(gross, discountValue, currencyDigits);
          if (split) return split.discount;
          // Retain fractional line precision for weighed goods and legacy rates.
          const net = round2(gross - gross * (discountValue / 100), currencyDigits);
          return round(gross - net, currencyDigits);
        };
        originalBillDiscount = invoicePercentage
          ? percentageDiscountAt(originalTotal)
          : discountValue;
        // Allocate against cumulative gross value, then carry the remaining cents on the receipt.
        const returnedGross = previouslyReturned + itemsTotalAmount;
        const cumulativeDiscount = invoicePercentage
          ? percentageDiscountAt(returnedGross)
          : originalTotal > 0
            ? round((discountValue * returnedGross) / originalTotal, currencyDigits)
            : 0;
        extraDiscount = Math.max(
          0,
          Math.min(itemsTotalAmount, round(cumulativeDiscount - allocatedDiscount, currencyDigits))
        );
      }
      const itemsTotMinusExtraDisc = itemsTotalAmount - extraDiscount;
      const promotionValue =
        toNumberSafe(saleDocument.coupon_discount_value, 0) +
        toNumberSafe(saleDocument.loyalty_redeem_value, 0);
      let remainingPaidTotal;
      const couponRefund = CouponService.refund(
        saleDocument,
        previouslyReturnedQtyByItem,
        incomingReturnQtyByItem
      );
      const roundOffCheck = payload.round_off_check === true;
      let returnItemsTotalAmount = roundOffCheck
        ? round(itemsTotMinusExtraDisc)
        : itemsTotMinusExtraDisc;
      const sumLines = (lines) =>
        lines.reduce((sum, line) => sum + recordedReturnLineTotal(line), 0);
      const history = (saleDocument.items_return || []).map((block) => block?.returnArray);
      const priorGross = history.reduce(
        (sum, entry) => sum + sumLines(entry?.returnValue || []),
        0
      );
      const receiptRounding = toNumberSafe(saleDocument.sales_round_off, 0);
      const allocation =
        receiptRounding !== 0 && !promotionValue && !couponRefund
          ? mixedRefundAllocation(
              originalSaleItems,
              history,
              remainingQtyByItem,
              previouslyReturnedQtyByItem,
              incomingReturnQtyByItem
            )
          : null;
      const originalGross = allocation?.gross ?? priorGross + sumLines(originalSaleItems);
      const netMerchandise = round(
        originalGross -
          (originalBillDiscount || 0) -
          promotionValue +
          toNumberSafe(saleDocument.sales_round_off, 0),
        currencyDigits
      );
      const recordedTotal = toNumberSafe(saleDocument.sales_total, 0);
      // Older checkouts omitted promotional fields. When the saved tender
      // independently confirms a lower total, honour that payment on returns.
      const tender = saleDocument.multi_payment;
      const hasTender =
        tender &&
        !Array.isArray(tender) &&
        typeof tender === 'object' &&
        Object.keys(tender).length > 0;
      const tenderTotal =
        hasTender &&
        round(
          Object.values(tender).reduce((sum, amount) => sum + toNumberSafe(amount, 0), 0),
          currencyDigits
        );
      const hasVerifiedLowerPayment =
        saleDocument.sales_total != null &&
        hasTender &&
        tenderTotal === recordedTotal &&
        recordedTotal < netMerchandise;
      // A rounded checkout can be above or below the sum of its lines.
      // Allocate that difference across returns using the original receipt.
      // Weighed lines retain fractions of a minor unit. Reconstructing a
      // percentage discount from rounded return lines can differ by one unit.
      const cashMatches =
        Number.isFinite(saleDocument.cash_received) &&
        Number.isFinite(saleDocument.change_due) &&
        round(saleDocument.cash_received - saleDocument.change_due, currencyDigits) ===
          recordedTotal;
      const roundingDelta = round(Math.abs(recordedTotal - netMerchandise), currencyDigits);
      const reconciledCash =
        cashMatches &&
        roundingDelta <= 1 / 10 ** currencyDigits &&
        !saleDocument.delivery_fee &&
        !saleDocument.charges?.length &&
        !promotionValue;
      const roundedReceipt =
        saleDocument.sales_total != null &&
        ((receiptRounding !== 0 && recordedTotal === netMerchandise) ||
          (reconciledCash && (roundingDelta > 0 || receiptRounding !== 0)));
      if (couponRefund) {
        returnItemsTotalAmount = couponRefund.amount;
        remainingPaidTotal = couponRefund.remaining;
      } else if (promotionValue > 0 || hasVerifiedLowerPayment || roundedReceipt) {
        // Split the paid merchandise amount cumulatively so that separate
        // visits cannot create extra cash or lose a cent.
        const priorPaid = history.reduce(
          (sum, entry) => sum + toNumberSafe(entry?.itemsTotalAmount, 0),
          0
        );
        const paid = Math.max(
          0,
          reconciledCash ? recordedTotal : Math.min(netMerchandise, recordedTotal)
        );
        const share =
          originalGross > 0 ? Math.min(1, (priorGross + itemsTotalAmount) / originalGross) : 0;
        const target = allocation
          ? mixedRefundTarget(allocation.weights, paid, currencyDigits)
          : ((roundedReceipt && receiptRounding !== 0 && originalGross > 0
              ? singleLineRefundTarget(
                  originalSaleItems,
                  history,
                  previouslyReturnedQtyByItem,
                  incomingReturnQtyByItem,
                  paid,
                  currencyDigits
                )
              : null) ?? round(paid * share, currencyDigits));
        returnItemsTotalAmount = Math.max(0, round(target - priorPaid, currencyDigits));
        remainingPaidTotal = Math.max(
          0,
          round(paid - priorPaid - returnItemsTotalAmount, currencyDigits)
        );
      } else if (
        recordedTotal > 0 &&
        ['paid', 'completed'].includes(String(saleDocument.payment_status).toLowerCase()) &&
        netMerchandise === recordedTotal &&
        (cashMatches || (hasTender && tenderTotal === recordedTotal)) &&
        !saleDocument.delivery_fee &&
        !saleDocument.charges?.length &&
        !roundOffCheck &&
        history.every(
          (entry) => Number.isFinite(entry?.itemsTotalAmount) && entry.itemsTotalAmount >= 0
        )
      ) {
        // Rounding the remaining lines again can disagree with the drawer.
        // Use confirmed refunds for the balance. Only carry a single unit
        // of rounding into the final refund on a paid merchandise receipt.
        const refunded = history.reduce((sum, entry) => sum + entry.itemsTotalAmount, 0);
        const available = Math.max(0, round(recordedTotal - refunded, currencyDigits));
        const proposed = Math.max(0, round(returnItemsTotalAmount, currencyDigits));
        const residue = round(available - proposed, currencyDigits);
        returnItemsTotalAmount =
          itemsTotalAmount > 0 &&
          sumLines(itemsSale) === 0 &&
          Math.abs(residue) <= 1 / 10 ** currencyDigits
            ? available
            : Math.min(available, proposed);
        remainingPaidTotal = round(available - returnItemsTotalAmount, currencyDigits);
      }
      const roundOffValue =
        promotionValue > 0 || hasVerifiedLowerPayment
          ? 0
          : round(returnItemsTotalAmount - itemsTotMinusExtraDisc, currencyDigits);

      const receiptVersion =
        preview || expectedVersion
          ? require('../utils/refund-version').version(saleDocument)
          : undefined;
      const changedStock =
        expectedRefund !== undefined &&
        returnItems.some(
          (line, i) =>
            line.reviewed_restock !== undefined &&
            (line.reviewed_restock !== effects[i]?.restock ||
              line.reviewed_tracking !== effects[i]?.tracked)
        );
      if (
        expectedRefund !== undefined &&
        (changedStock ||
          round(returnItemsTotalAmount, currencyDigits) !== expectedRefund ||
          receiptVersion !== expectedVersion ||
          !['paid', 'completed'].includes(String(saleDocument.payment_status).toLowerCase()))
      ) {
        await releaseReturnLock();
        return {
          status: false,
          statusCode: 409,
          message: 'The refund changed. Preview it again before confirming.',
        };
      }
      if (preview) {
        return {
          status: true,
          data: {
            currencyDigits,
            return_amount: round(returnItemsTotalAmount, currencyDigits),
            expected_return_count: priorCount,
            receipt_version: receiptVersion,
            // Use the same line identity and precision as the over-return check.
            stock_effects: effects,
            line_balances: Array.from(remainingQtyByItem, ([key, remaining]) => {
              const returned = previouslyReturnedQtyByItem.get(key) || 0;
              return { key, remaining, returned, purchased: roundQty(remaining + returned) };
            }),
            items: itemsReturn.map((line) => ({
              name: line.item_name,
              quantity: line.item_quantity,
            })),
          },
        };
      }

      const returnRegisterId =
        await require('../services/business-return-register').verifiedReturnRegister(db, {
          sessionId: payload.return_register_id,
          license: licenseId,
          branchId,
          actorId: BaseModel.loggedUser,
          deviceId,
          at: now,
        });

      if (
        !returnRegisterId &&
        branchSettings?.cash_register_enable !== false &&
        branchSettings?.register?.length
      )
        throw Object.assign(new Error('Resume your register before recording this refund'), {
          status: 409,
        });
      const itemsReturnData = {
        returnArray: {
          returnObjId,
          returnId,
          returnDate: now,
          ...(returnRegisterId ? { cashregister_id: returnRegisterId } : {}),
          returnValue: itemsReturn,
          ...(allocation && roundedReceipt && !history.length
            ? { refund_line_basis: allocation.basis }
            : {}),
          roundOff: round(roundOffValue, currencyDigits),
          itemsTotalAmount: round(returnItemsTotalAmount, currencyDigits),
          extraDiscount: round(Math.abs(extraDiscount), currencyDigits),
          extraDiscountType: returnDiscountType,
        },
      };

      // The reservation is reversible. Recheck after item and register lookups,
      // then settle uninterrupted once the first financial write begins.
      const denied = beforeRefund && (await checkRefundAccess());
      if (denied) return denied;
      const topology = db.client?.topology?.description;
      if (
        topology?.type === 'Sharded' ||
        [...(topology?.servers?.values() || [])].some((server) => server.type === 'RSPrimary')
      ) {
        refundSession = db.client.startSession();
        refundSession.startTransaction({ writeConcern: { w: 'majority' } });
      }
      const refundOptions = refundSession ? { session: refundSession } : {};
      const drawer =
        returnRegisterId &&
        (await require('../services/business-return-register').reserveRefund(
          db,
          {
            id: returnRegisterId,
            actor: BaseModel.loggedUser,
            device: deviceId,
            invoice: saleDocument,
            lockToken,
            returnObjId,
            returnId,
            amount: round(returnItemsTotalAmount, currencyDigits),
            digits: currencyDigits,
            at: now,
          },
          refundOptions
        ));
      let drawerTotals;
      let fullLoyaltyReturn = false;
      const originalTax = require('../services/tax-reporting/snapshot').originalTaxSnapshot(
        saleDocument
      );
      const beforeReturn = saleDocument;
      let record = null;
      if (identity && !refundSession && !drawer && !returnRegisterId) {
        const plan = [];
        await restoreStock(plan);
        if (plan.length) {
          const updates = calculateTotals({
            ...saleDocument,
            items_return: [...(saleDocument.items_return || []), itemsReturnData],
          });
          const loyalty = saleDocument.customer_id
            ? {
                returnedShare: fullLoyaltyReturn
                  ? 1
                  : originalGross > 0
                    ? (priorGross + itemsTotalAmount) / originalGross
                    : 0,
              }
            : null;
          record = await recovery.stage(
            db,
            identity,
            itemsReturnData.returnArray,
            updates,
            plan,
            loyalty
          );
        }
      }
      const pushReturnResult = await salesCollection
        .updateOne(
          {
            _id: saleObjectId,
            ...licenseFilter,
            'return_refund_lock.token': lockToken,
            ...historyGuard,
            ...(reviewedSale.length ? { $and: reviewedSale } : {}),
          },
          require('../services/business-item-origin').withOriginalItemFacts(
            saleDocument,
            {
              $set: {
                ...(originalTax ? { original_tax_snapshot: originalTax } : {}),
                ...(saleDocument.salesperson_credit &&
                !saleDocument.salesperson_origin &&
                !saleDocument.items_return?.length
                  ? {
                      salesperson_origin: require('../services/sales-team-report').original(
                        saleDocument
                      ),
                    }
                  : {}),
                refund_reconciliation_pending: {
                  return_id: itemsReturnData.returnArray.returnId,
                  started_at: now,
                },
              },
              $push: {
                items_return: itemsReturnData,
                return_refund_transactions: {
                  ...(mobileReviewId ? { mobile_review_id: mobileReviewId } : {}),
                  ...(tillReturnRequestId ? { till_request_id: tillReturnRequestId } : {}),
                  signature: returnSignature,
                  return_obj_id: returnObjId,
                  return_id: itemsReturnData.returnArray.returnId,
                  amount: round(returnItemsTotalAmount, currencyDigits),
                  item_count: itemsReturn.length,
                  created_at: now,
                  ...(returnRegisterId ? { cashregister_id: returnRegisterId } : {}),
                  created_by: BaseModel.loggedUser || null,
                  created_by_name: BaseModel.loggedUserName || 'System',
                },
              },
            },
            now
          ),
          refundOptions
        )
        .catch((cause) => {
          if (refundSession) throw cause;
          throw Object.assign(
            new Error(
              'Refund could not be confirmed. Check the receipt and register before retrying.',
              { cause }
            ),
            { status: 409 }
          );
        });

      if (!pushReturnResult.modifiedCount) {
        await recovery.discard(db, record);
        if (drawer) await drawer.cancel();
        await releaseReturnLock();
        return {
          status: false,
          statusCode: 409,
          data: null,
          message: expectedVersion
            ? 'This bill is unavailable for refund. Review Sales History.'
            : 'Refund could not be saved because another return changed this sale',
        };
      }

      async function restoreStock(plan) {
        const staged = new Map();
        const stockLogsRepository = new StockLogsRepository();

        for (const item of returnItems) {
          if (expectedRefund !== undefined && item.refund_condition === 'damaged') continue;
          const rawItemId = item.item_id || item.item || item.id;
          if (!rawItemId || !MongooseObjectId.isValid(String(rawItemId))) {
            continue;
          }

          const itemObjectId = new MongooseObjectId(String(rawItemId));
          const itemFilter = {
            _id: itemObjectId,
            ...(licenseId ? { license: licenseId } : {}),
          };

          const sourceLine =
            originalSaleItems.find(
              (line) =>
                normalizeReturnItemKey(line) === normalizeReturnItemKey(item) &&
                String(line.item_id || line.item) === String(rawItemId)
            ) || {};
          if (
            sourceLine.item_status === 'instant' &&
            sourceLine.track_inventory === false &&
            String(rawItemId) === require('../services/quick-sale').identity(saleDocument.license)
          )
            continue;
          const itemQty = require('../helpers/selling-units').stockQuantity(
            sourceLine,
            item.item_quantity || 0
          );
          if (!itemQty || itemQty <= 0) {
            continue;
          }

          // Other receipts may restock the same SKU while this receipt is locked.
          // Take the movement's opening balance from the atomic update's pre-image.
          const openingQuantity = { $toDouble: balanceInput };
          const itemDoc = plan
            ? staged.get(String(itemObjectId)) ||
              (await itemsCollection.findOne({
                ...itemFilter,
                track_inventory: { $in: [true, 'true'] },
              }))
            : await itemsCollection.findOneAndUpdate(
                { ...itemFilter, track_inventory: { $in: [true, 'true'] } },
                [
                  {
                    $set: {
                      available_quantity: stockBalanceExpression(openingQuantity, itemQty),
                      // Sync reads the item independently of the refund and its stock log.
                      updated_date: '$$NOW',
                    },
                  },
                ],
                { returnDocument: 'before', includeResultMetadata: false, ...refundOptions }
              );
          if (!itemDoc) continue;
          const openingBalance = Number(itemDoc.available_quantity || 0);
          const closingBalance = stockBalance(openingBalance, itemQty);
          const stockLog = {
            operationId: new MongooseObjectId().toHexString(),
            stocklog: true,
            branch_id: branchId,
            view_item_id: itemObjectId,
            item_barcode_id: itemDoc.barcode_id || '',
            item_name: sourceLine.item_name || itemDoc.name || item.item_name || '',
            item_quantity: itemQty,
            process: 'Return Sale',
            reference: payload.alternative_id || saleDocument.alternative_id || saleObjectId,
            opening_balance: openingBalance,
            closing_balance: closingBalance,
            count: String(itemQty),
            date: now,
            action: 'Add',
            changed_by_userid: BaseModel.loggedUser,
            changed_by: BaseModel.loggedUserName || 'System',
          };
          if (plan) {
            const operationId = new MongooseObjectId();
            plan.push({
              previous: itemDoc.last_return_stock_id ?? null,
              raw: itemDoc.available_quantity ?? null,
              log: { ...stockLog, operationId },
            });
            staged.set(String(itemObjectId), {
              ...itemDoc,
              available_quantity: closingBalance,
              last_return_stock_id: operationId,
            });
            continue;
          }
          // An acknowledgement can be lost after the stock log is inserted.
          // Retry only the idempotent log upsert. The item balance already changed.
          const writeLog = () =>
            stockLogsRepository.createStockLog(
              stockLog,
              refundSession && { db, session: refundSession }
            );
          const logged = await writeLog();
          if (!logged.status && (refundSession || !(await writeLog()).status))
            throw new Error('Refund stock movement could not be recorded');
        }
      }
      try {
        if (record) await recovery.apply(db, record);
        else await restoreStock();
      } catch (e) {
        // Retry only a server-aborted stock write. An ambiguous commit must
        // never restart the refund, even when the client loses its connection.
        if (refundSession && e.code === 112 && e.hasErrorLabel?.('TransientTransactionError')) {
          await refundSession.abortTransaction();
          await releaseReturnLock();
          if (conflictRetries < 8) {
            await refundSession.endSession();
            refundSession = null;
            const delay = Math.min(250, 10 * 2 ** conflictRetries);
            await new Promise((resolve) =>
              setTimeout(resolve, delay + Math.floor(Math.random() * delay))
            );
            return this.returnSalesOrder(payload, {
              SaleModel,
              deviceId,
              preview,
              expectedRefund,
              expectedVersion,
              mobileReviewId,
              reviewDevice,
              tillReturnRequestId,
              recordRefundAudit,
              beforeRefund,
              reviewExpires,
              conflictRetries: conflictRetries + 1,
            });
          }
        }
        console.error('Error updating stock for return sale:', e);
        throw Object.assign(new Error(incompleteRefund), { status: 409 });
      }

      function calculateTotals(saleDocument) {
        const extra_discount = Number(saleDocument.extra_discount || 0);
        let return_extra_discount = 0;
        let return_sale_amount = 0;
        let return_round_off = 0;
        let return_sale_amount_round = 0;
        const returnDiscountData = [];
        const returnTaxData = [];
        const returnSubtotalData = [];
        let return_sale_company_amount = 0;

        const itemsReturnBlocks = Array.isArray(saleDocument.items_return)
          ? saleDocument.items_return
          : [];

        for (const block of itemsReturnBlocks) {
          if (!block || !block.returnArray) continue;
          const ra = block.returnArray;

          return_round_off += Number(ra.roundOff || 0);
          return_sale_amount_round += Number(ra.itemsTotalAmount || 0);
          return_extra_discount += Number(ra.extraDiscount || 0);

          const values = Array.isArray(ra.returnValue) ? ra.returnValue : [];
          for (const documents of values) {
            const itemQuantity = Number(documents.item_quantity || 0);
            const itemPrice = Number(documents.item_price || 0);
            const itemAmount = itemPrice * itemQuantity;
            const itemTax = Number(documents.tax || 0);

            return_sale_company_amount += Number(documents.company_price_total || 0);

            return_sale_amount += Number(documents.total_amount || 0);

            const itemDiscount = Number(documents.item_discount || 0);
            const itemDiscountPercentage = Number(documents.item_discount_percentage || 0);
            const taxTypeDoc = documents.tax_type === 'exclusive' ? 'exclusive' : 'inclusive';

            let itemDiscountAmountMultiple;

            if (itemDiscount > 0 && itemTax > 0) {
              itemDiscountAmountMultiple = itemDiscount * itemQuantity;
              let subTotal = itemAmount - itemDiscountAmountMultiple;
              if (taxTypeDoc === 'exclusive') {
                const itemSubTaxTotalCalculation = (subTotal / 100) * itemTax;
                returnTaxData.push({ tax_amount: itemSubTaxTotalCalculation });
                returnDiscountData.push({
                  discount_amount: itemDiscountAmountMultiple,
                });
                returnSubtotalData.push({
                  subtotal_amount: subTotal + itemDiscountAmountMultiple,
                });
              } else {
                const taxPrice = (itemPrice * itemTax) / (100 + itemTax);
                const taxItemPrice = itemPrice - taxPrice;
                const taxDiscountMultiple = taxItemPrice * itemQuantity;
                const taxQuantityMultiple = taxDiscountMultiple - itemDiscountAmountMultiple;
                subTotal = taxQuantityMultiple;
                const itemSubTaxTotalCalculation = (subTotal / 100) * itemTax;
                returnTaxData.push({ tax_amount: itemSubTaxTotalCalculation });
                returnDiscountData.push({
                  discount_amount: itemDiscountAmountMultiple,
                });
                returnSubtotalData.push({
                  subtotal_amount: subTotal + itemDiscountAmountMultiple,
                });
              }
            } else if (itemDiscountPercentage > 0 && itemTax > 0) {
              const itemDiscountPercentageMultiple = itemDiscountPercentage;
              const itemTaxTotalCalculation =
                itemAmount - itemAmount * (itemDiscountPercentageMultiple / 100);
              if (taxTypeDoc === 'exclusive') {
                const itemSubTaxTotalCalculation = (itemTaxTotalCalculation / 100) * itemTax;
                itemDiscountAmountMultiple = itemAmount * (itemDiscountPercentageMultiple / 100);
                returnTaxData.push({ tax_amount: itemSubTaxTotalCalculation });
                returnDiscountData.push({
                  discount_amount: itemDiscountAmountMultiple,
                });
                returnSubtotalData.push({
                  subtotal_amount: itemTaxTotalCalculation + itemDiscountAmountMultiple,
                });
              } else {
                const taxPrice = (itemPrice * itemTax) / (100 + itemTax);
                const taxItemPrice = itemPrice - taxPrice;
                const taxDiscountMultiple = taxItemPrice * itemQuantity;
                itemDiscountAmountMultiple =
                  taxDiscountMultiple * (itemDiscountPercentageMultiple / 100);
                const taxQuantityMultiple = taxDiscountMultiple - itemDiscountAmountMultiple;
                const itemSubTaxTotalCalculation = (taxQuantityMultiple / 100) * itemTax;
                returnTaxData.push({ tax_amount: itemSubTaxTotalCalculation });
                returnDiscountData.push({
                  discount_amount: itemDiscountAmountMultiple,
                });
                returnSubtotalData.push({
                  subtotal_amount: taxQuantityMultiple + itemDiscountAmountMultiple,
                });
              }
            } else if (itemTax > 0) {
              if (taxTypeDoc === 'exclusive') {
                const itemSubTaxTotalCalculation = (itemAmount / 100) * itemTax;
                const subtotal = itemAmount + itemSubTaxTotalCalculation;
                returnTaxData.push({ tax_amount: itemSubTaxTotalCalculation });
                returnDiscountData.push({ discount_amount: 0 });
                returnSubtotalData.push({
                  subtotal_amount: subtotal - itemSubTaxTotalCalculation,
                });
              } else {
                const taxPrice = (itemPrice * itemTax) / (100 + itemTax);
                const taxItemPrice = itemPrice - taxPrice;
                const taxDiscountMultiple = taxItemPrice * itemQuantity;
                const taxQuantityMultiple = taxDiscountMultiple;
                const itemSubTaxTotalCalculation = (taxQuantityMultiple / 100) * itemTax;
                returnTaxData.push({ tax_amount: itemSubTaxTotalCalculation });
                returnDiscountData.push({ discount_amount: 0 });
                returnSubtotalData.push({ subtotal_amount: itemAmount });
              }
            } else if (itemDiscount > 0) {
              itemDiscountAmountMultiple = itemDiscount * itemQuantity;
              returnTaxData.push({ tax_amount: 0 });
              returnDiscountData.push({
                discount_amount: itemDiscountAmountMultiple,
              });
              returnSubtotalData.push({ subtotal_amount: itemAmount });
            } else if (itemDiscountPercentage > 0) {
              const itemDiscountPercentageMultiple = itemDiscountPercentage;
              returnTaxData.push({ tax_amount: 0 });
              returnDiscountData.push({
                discount_amount: itemAmount * (itemDiscountPercentageMultiple / 100),
              });
              returnSubtotalData.push({ subtotal_amount: itemAmount });
            } else {
              returnTaxData.push({ tax_amount: 0 });
              returnDiscountData.push({ discount_amount: 0 });
              returnSubtotalData.push({ subtotal_amount: itemAmount });
            }
          }
        }

        const return_sale_subtotal_amount = returnSubtotalData.reduce(
          (sum, row) => sum + Number(row.subtotal_amount || 0),
          0
        );
        const return_sale_discount_amount = returnDiscountData.reduce(
          (sum, row) => sum + Number(row.discount_amount || 0),
          0
        );
        const calculatedReturnTax = returnTaxData.reduce(
          (sum, row) => sum + Number(row.tax_amount || 0),
          0
        );

        const itemsArray = Array.isArray(itemsSale) ? itemsSale : [];
        let sale_total_amount = itemsArray.reduce((sum, row) => {
          if (!row || typeof row !== 'object') return sum;

          const lineTotal = toNumberSafe(row.total_amount ?? row.total ?? row.items_total, 0);

          return sum + lineTotal;
        }, 0);

        if (!itemsArray.length) {
          sale_total_amount = 0;
        }

        const base_sale_subtotal = Number(
          saleDocument.items_subtotal ?? saleDocument.sales_sub_total ?? sale_total_amount
        );
        const base_sale_discount = Number(saleDocument.discount || 0);
        const base_sale_tax = Number(saleDocument.tax || 0);

        const sale_subtotal_amount = Math.max(
          base_sale_subtotal -
            (return_sale_subtotal_amount - toNumberSafe(saleDocument.items_return_subtotal)),
          0
        );
        const sale_discount_amount = Math.max(
          base_sale_discount -
            (return_sale_discount_amount - toNumberSafe(saleDocument.return_discount)),
          0
        );
        // The return lines already split the paid tax in currency units.
        // Recomputing it from rates on each refund can leave a rounding residue.
        // Legacy receipts without reconciled line tax still need the rate calculation.
        const lineTax = (lines) =>
          round(
            lines.reduce((sum, line) => sum + Number(line.tax_amount), 0),
            currencyDigits
          );
        const paidTax = round(base_sale_tax, currencyDigits);
        const previousTax = toNumberSafe(saleDocument.return_tax);
        const hasPaidAllocation =
          originalSaleItems.every(
            (line) => line.tax_amount != null && Number(line.tax_amount) >= 0
          ) && lineTax(originalSaleItems) === paidTax;
        const sale_tax_amount = hasPaidAllocation
          ? lineTax(itemsArray)
          : Math.max(base_sale_tax - (calculatedReturnTax - previousTax), 0);
        const return_sale_tax_amount = hasPaidAllocation
          ? previousTax + (paidTax - sale_tax_amount)
          : calculatedReturnTax;

        let sale_company_amount = itemsArray.reduce((sum, row) => {
          if (!row || typeof row !== 'object') return sum;
          const cp = toNumberSafe(row.company_price_total, 0);
          return sum + cp;
        }, 0);

        if (!Number.isFinite(sale_company_amount)) {
          sale_company_amount = 0;
        }

        const updatedRoundOffValue =
          roundedReceipt && promotionValue === 0
            ? receiptRounding - return_round_off
            : roundOffCheck
              ? round(sale_total_amount) - sale_total_amount
              : 0;
        const updatedItemsTotalAmount = roundOffCheck
          ? round(sale_total_amount)
          : sale_total_amount;

        let extraDiscSubReturnExtradisc = extra_discount - return_extra_discount;
        if (originalBillDiscount !== undefined) {
          extraDiscSubReturnExtradisc = Math.max(
            0,
            round(originalBillDiscount - return_extra_discount, currencyDigits)
          );
        } else if (returnDiscountType === 'percent') {
          extraDiscSubReturnExtradisc = sale_total_amount * (extra_discount / 100);
        }

        // Zero is a recorded refund too. A fully discounted return must not
        // fall back to the undiscounted line sum merely because its total is 0.
        const recordedReturnTotals =
          itemsReturnBlocks.length > 0 &&
          itemsReturnBlocks.every(
            (block) =>
              typeof block?.returnArray?.itemsTotalAmount === 'number' &&
              Number.isFinite(block.returnArray.itemsTotalAmount)
          );
        if (return_sale_amount_round !== 0 || recordedReturnTotals) {
          return_sale_amount = return_sale_amount_round;
        }

        // A complimentary or fully discounted line can still be returned to stock.
        const updatedSaleProcess = itemsArray.some((row) => toNumberSafe(row?.item_quantity) > 0)
          ? 'PartialReturn'
          : 'FullReturn';

        fullLoyaltyReturn = updatedSaleProcess === 'FullReturn';
        const finalItemsArray = updatedSaleProcess === 'FullReturn' ? [] : itemsArray;
        const finalNumberOfItems = updatedSaleProcess === 'FullReturn' ? 0 : itemsArray.length || 0;

        const updateData = {
          sale_process: updatedSaleProcess,
          ...(couponRefund ? { coupon_pricing: couponRefund.pricing } : {}),
          gst: branchSettings && branchSettings.indian_gst === 'gst_on' ? 'enable' : 'disable',
          multi_payment:
            saleDocument &&
            saleDocument.multi_payment !== undefined &&
            saleDocument.multi_payment !== null
              ? saleDocument.multi_payment
              : [],
          updated_date: now,
          updated_by: BaseModel.loggedUserName,
          updated_by_id: BaseModel.loggedUser,
          items: finalItemsArray,
          number_of_items: finalNumberOfItems,
          tax: round(sale_tax_amount, currencyDigits),
          discount: round(sale_discount_amount, currencyDigits),
          items_total:
            remainingPaidTotal ??
            round(updatedItemsTotalAmount - extraDiscSubReturnExtradisc, currencyDigits),
          items_subtotal: sale_subtotal_amount,
          return_tax: round(return_sale_tax_amount, currencyDigits),
          return_discount: round(return_sale_discount_amount, currencyDigits),
          items_return_total: round(return_sale_amount, currencyDigits),
          return_round_off: round(return_round_off, currencyDigits),
          items_return_subtotal: return_sale_subtotal_amount,
          sales_description:
            salesDescriptionFromPayload &&
            typeof salesDescriptionFromPayload === 'string' &&
            salesDescriptionFromPayload.trim() !== ''
              ? salesDescriptionFromPayload
              : saleDocument.sales_description || '',
          payment_description:
            paymentDescriptionFromPayload &&
            typeof paymentDescriptionFromPayload === 'string' &&
            paymentDescriptionFromPayload.trim() !== ''
              ? paymentDescriptionFromPayload
              : saleDocument.payment_description || '',
          discount_description:
            discountDescriptionFromPayload &&
            typeof discountDescriptionFromPayload === 'string' &&
            discountDescriptionFromPayload.trim() !== ''
              ? discountDescriptionFromPayload
              : saleDocument.discount_description || '',
          notes:
            salesDescriptionFromPayload &&
            typeof salesDescriptionFromPayload === 'string' &&
            salesDescriptionFromPayload.trim() !== ''
              ? salesDescriptionFromPayload
              : saleDocument.notes || saleDocument.sales_description || '',
          round_off: round(updatedRoundOffValue, currencyDigits),
          sale_extra_discount: round(Math.abs(extraDiscSubReturnExtradisc), currencyDigits),
          return_extra_discount: round(Math.abs(return_extra_discount), currencyDigits),
          total_companyprice: sale_company_amount,
        };
        return {
          ...updateData,
          ...require('../utils/transfer-allocation').returnReceiptFields(
            beforeReturn,
            updateData,
            branchSettings || {},
            itemsReturnData.returnArray.itemsTotalAmount
          ),
        };
      }
      try {
        const updateData =
          record?.updates ||
          calculateTotals(
            (await salesCollection.findOne(
              { _id: saleObjectId, ...licenseFilter },
              refundOptions
            )) || saleDocument
          );
        if (!record) {
          const updatedSale = await salesCollection.updateOne(
            {
              _id: saleObjectId,
              ...licenseFilter,
              'return_refund_lock.token': lockToken,
            },
            {
              $set: updateData,
            },
            refundOptions
          );
          if (!updatedSale.matchedCount) throw new Error('Refund lock lost while updating totals');
        }
        drawerTotals = updateData;
      } catch (aggErr) {
        console.error('Error updating sale aggregates for return:', aggErr);
        throw Object.assign(new Error(incompleteRefund), { status: 409 });
      }
      if (saleDocument.customer_id) {
        const LoyaltyService = require('../services/loyalty.service');
        const returnedShare = fullLoyaltyReturn
          ? 1
          : originalGross > 0
            ? (priorGross + itemsTotalAmount) / originalGross
            : 0;
        const loyalty = new LoyaltyService();
        const reconcile = () =>
          loyalty.reverse(
            saleObjectId,
            {
              userId: BaseModel.loggedUser,
              userName: BaseModel.loggedUserName,
            },
            {
              returnedShare,
              returnId: itemsReturnData.returnArray.returnId,
              session: refundSession,
            }
          );
        try {
          await reconcile();
        } catch (error) {
          if (refundSession) throw error;
          await reconcile();
        }
      }
      const settled = await salesCollection
        .updateOne(
          {
            _id: saleObjectId,
            ...licenseFilter,
            'return_refund_lock.token': lockToken,
            'refund_reconciliation_pending.return_id': itemsReturnData.returnArray.returnId,
            ...(drawer && !refundSession
              ? {
                  return_refund_transactions: {
                    $elemMatch: {
                      return_id: returnId,
                      cashregister_id: returnRegisterId,
                      created_at: now,
                    },
                  },
                }
              : {}),
          },
          {
            $unset: {
              refund_reconciliation_pending: 1,
              ...(!drawer && !reviewed && beforeReturn.captain_transfer_allocation
                ? { return_refund_lock: 1 }
                : {}),
            },
            ...(record ? { $set: drawerTotals } : {}),
            ...(drawer && !refundSession
              ? {
                  $set: {
                    'return_refund_transactions.$.drawer_settlement':
                      drawer.settlement(drawerTotals),
                  },
                }
              : {}),
          },
          refundSession ? refundOptions : { writeConcern: { j: true } }
        )
        .catch((error) => {
          if (!record) throw error;
          throw Object.assign(new Error(incompleteRefund, { cause: error }), { status: 409 });
        });
      if (!settled.matchedCount) throw Object.assign(new Error(incompleteRefund), { status: 409 });
      await recovery.discard(db, record);
      if (drawer) {
        try {
          await drawer.finish(drawerTotals);
        } catch (error) {
          if (refundSession) throw error;
          throw Object.assign(new Error('Refund posting not confirmed', { cause: error }), {
            status: 409,
            message:
              'Refund recorded. Do not refund again. Check the receipt and review the register before closing.',
          });
        }
      }

      const printFlag =
        payload.print === 'on' ||
        payload.print === true ||
        payload.print === 'true' ||
        (branchSettings && branchSettings.printall === true);

      const refundData = {
        print: printFlag,
        sale_id: String(returnObjId || saleObjectId),
        return_id: itemsReturnData.returnArray.returnId,
        currencyDigits,
        return_amount: round(returnItemsTotalAmount, currencyDigits),
        returned_items: itemsReturn.map((item) => ({
          ...(item.refund_condition
            ? { condition: item.refund_condition, restocked_quantity: 0 }
            : {}),
          item_id: item.item_id,
          item_name: item.item_name,
          quantity: item.item_quantity,
          total_amount: item.total_amount,
        })),
        refund_reason:
          salesDescriptionFromPayload ||
          paymentDescriptionFromPayload ||
          discountDescriptionFromPayload ||
          payload.reason ||
          '',
      };
      if (refundSession) {
        if (recordRefundAudit) await recordRefundAudit(refundData, { db, session: refundSession });
        await refundSession.commitTransaction();
      }

      await releaseReturnLock();

      /* A return changed the sale record (and possibly minted a return doc):
         both must reach the cloud on the critical lane, not the 15s scan.
         Fire-safe; no-op in the cloud. */
      try {
        const { enqueue, REASONS } = require('../sync/outbox');
        enqueue({ collection: 'sales', documentId: saleObjectId, reason: REASONS.RETURN });
        if (returnObjId && String(returnObjId) !== String(saleObjectId)) {
          enqueue({ collection: 'sales', documentId: returnObjId, reason: REASONS.RETURN });
        }
        require('../sync/nudge').nudgeSyncAgent();
      } catch (e) {
        /* accelerator only */
      }

      return {
        status: true,
        auditCommitted: Boolean(refundSession && recordRefundAudit),
        data: refundData,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in returnSalesOrder:', error);
      if (refundSession?.inTransaction()) await refundSession.abortTransaction();
      await releaseReturnLock();
      return {
        status: false,
        ...([403, 409].includes(error.statusCode)
          ? { statusCode: error.statusCode }
          : error.status === 409
            ? { statusCode: 409 }
            : refundSession
              ? { statusCode: 503 }
              : {}),
        data: null,
        message:
          refundSession && error.message === incompleteRefund
            ? 'The refund could not be completed. Refresh the receipt and try again.'
            : error.message,
      };
    } finally {
      if (refundSession) await refundSession.endSession();
    }
  }

  async exportSalesOrder(data = [], { SaleModel } = {}) {
    try {
      let ids = [];

      if (Array.isArray(data)) {
        ids = data;
      } else if (data && Array.isArray(data.data)) {
        ids = data.data;
      } else if (typeof data === 'string') {
        try {
          const parsed = JSON.parse(data);
          if (Array.isArray(parsed)) {
            ids = parsed;
          }
        } catch (e) {}
      }

      if (!ids.length) {
        return {
          status: false,
          data: null,
          message: 'No IDs provided',
        };
      }

      const objectIds = ids
        .map((id) => (id != null ? String(id).trim() : ''))
        .filter((id) => id && mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      if (!objectIds.length) {
        return {
          status: false,
          data: null,
          message: 'No valid IDs provided',
        };
      }

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const filter = {
        _id: { $in: objectIds },
      };

      if (BaseModel.license) {
        filter.license = BaseModel.license;
      }

      const cursor = salesCollection.find(filter, {
        sort: { _id: -1 },
        projection: {
          sales_id: 1,
          customer_name: 1,
          customer_address: 1,
          customer_phone: 1,
          customer_email: 1,
          payment_mode: 1,
          payment_description: 1,
          sales_description: 1,
          sales_sub_total: 1,
          sales_total: 1,
        },
      });

      const docs = await cursor.toArray();

      return {
        status: true,
        data: docs,
        message: 'Sale Data Exported',
      };
    } catch (error) {
      console.error('Error in exportSalesOrder:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async getSalesDataChanges(from, { SaleModel } = {}) {
    const collectionName = 'sales';
    const base = new BaseModel(collectionName);

    // Mirror legacy BaseModel::getAllDataChanges behaviour used in the
    // Sale model static getDataChanges, but keep the logic in the
    // repository layer instead of the Mongoose model.
    return base.getAllDataChanges(collectionName, 'sales', from, null);
  }

  async getReturnSalesDetails(salesId, { SaleModel } = {}) {
    try {
      if (!salesId || !mongoose.Types.ObjectId.isValid(salesId)) {
        return { status: false, data: null, message: 'Invalid sale id' };
      }

      const saleObjectId = new mongoose.Types.ObjectId(salesId);
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const filter = {
        _id: saleObjectId,
        ...activeTenantFilter(),
      };

      const saleDoc = await salesCollection.findOne(filter);

      if (!saleDoc) {
        return { status: false, data: null, message: 'Sale not found' };
      }

      const normalized = BaseModel.simplifyFields(saleDoc);

      return {
        status: true,
        data: normalized,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getReturnSalesDetails:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getReturnPrintDetails(id, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        return { status: false, data: null, message: 'Invalid return id' };
      }

      const returnObjId = new mongoose.Types.ObjectId(id);

      const matchStage = {
        ...activeTenantFilter(),
        'items_return.returnArray.returnObjId': returnObjId,
      };

      const pipeline = [
        { $match: matchStage },
        { $unwind: '$items_return' },
        { $unwind: '$items_return.returnArray' },
        { $unwind: '$items_return.returnArray.returnValue' },
        { $match: { 'items_return.returnArray.returnObjId': returnObjId } },
        {
          $project: {
            sales_id: '$sales_id',
            currencyDigits: 1,
            currency_digits: 1,
            customer_name: '$customer_name',
            customer_phone: '$customer_phone',
            customer_email: '$customer_email',
            customer_address: '$customer_address',
            customer_print: '$customer_print',
            print_savings: '$print_savings',
            print_sale_notes: '$print_sale_notes',
            sales_description: '$sales_description',
            gst: '$gst',
            return_tax: '$return_tax',
            return_discount: '$return_discount',
            items_return_subtotal: '$items_return_subtotal',
            items_return_total: '$items_return_total',
            payment_mode: '$payment_mode',
            return_id: '$items_return.returnArray.returnId',
            return_date: '$items_return.returnArray.returnDate',
            item_id: '$items_return.returnArray.returnValue.item_id',
            item_name: '$items_return.returnArray.returnValue.item_name',
            item_price: '$items_return.returnArray.returnValue.item_price',
            item_discount: '$items_return.returnArray.returnValue.item_discount',
            item_discount_percentage:
              '$items_return.returnArray.returnValue.item_discount_percentage',
            item_quantity: '$items_return.returnArray.returnValue.item_quantity',
            item_unit: '$items_return.returnArray.returnValue.item_unit',
            tax: '$items_return.returnArray.returnValue.tax',
            igst_tax: '$items_return.returnArray.returnValue.igst_tax',
            cgst_tax: '$items_return.returnArray.returnValue.cgst_tax',
            sgst_tax: '$items_return.returnArray.returnValue.sgst_tax',
            tax_name: '$items_return.returnArray.returnValue.tax_name',
            tax_type: '$items_return.returnArray.returnValue.tax_type',
            tax_fields: '$items_return.returnArray.returnValue.tax_fields',
            total_amount: '$items_return.returnArray.returnValue.total_amount',
            roundOff: '$items_return.returnArray.roundOff',
            itemsTotalAmount: '$items_return.returnArray.itemsTotalAmount',
            extraDiscount: '$items_return.returnArray.extraDiscount',
          },
        },
      ];

      const docs = await Model.aggregate(pipeline);

      if (!docs || !docs.length) {
        return {
          status: false,
          data: null,
          message: 'Sales Details Not Found',
        };
      }

      const numberOrZero = (value, fallback = 0) => {
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        const num = Number(value);
        if (Number.isFinite(num)) return num;
        const fb = Number(fallback);
        return Number.isFinite(fb) ? fb : 0;
      };

      const normalizeTaxFields = (fields) => {
        if (!Array.isArray(fields)) return [];
        return fields.map((t) => {
          if (!t || typeof t !== 'object') return t;
          const out = { ...t };
          if (out.tax_id && typeof out.tax_id === 'object' && out.tax_id.$oid) {
            return out;
          }
          let hex = null;
          if (out.tax_id instanceof mongoose.Types.ObjectId) {
            hex = out.tax_id.toString();
          } else if (typeof out.tax_id === 'string') {
            hex = out.tax_id;
          } else if (
            out.tax_id &&
            out.tax_id._bsontype === 'ObjectID' &&
            typeof out.tax_id.toString === 'function'
          ) {
            hex = out.tax_id.toString();
          }
          if (hex) {
            out.tax_id = { $oid: hex };
          }
          return out;
        });
      };

      const first = docs[0];

      const tz = BaseModel.currentTimeZone || 'Asia/Kolkata';

      const { currencyDigits } = require('../utils/currency').snapshot(first);
      const custom_data = {
        currencyDigits,
        sales_id: first.sales_id || '',
        return_id: first.return_id || '',
        date: formatDate(first.return_date || first.date, { timeZone: tz }),
        customer_name: first.customer_name || '',
        customer_phone: first.customer_phone || '',
        customer_email: first.customer_email || '',
        customer_address: first.customer_address || '',
        customer_print: typeof first.customer_print === 'boolean' ? first.customer_print : true,
        print_savings: first.print_savings === true,
        print_sale_notes: first.print_sale_notes === true,
        sales_description: first.sales_description || '',
        gst: first.gst || '',
        tax: round(numberOrZero(first.return_tax, 0), currencyDigits),
        discount: round(numberOrZero(first.return_discount, 0), currencyDigits),
        payment_mode: first.payment_mode || '',
        receipt_barcode: true,
      };

      const return_data = docs.map((row) => {
        const taxFields = normalizeTaxFields(row.tax_fields);
        return {
          item_id: row.item_id,
          item_name: row.item_name,
          item_quantity: numberOrZero(row.item_quantity, 0),
          item_price: numberOrZero(row.item_price, 0),
          item_total_amount: numberOrZero(row.total_amount, 0),
          item_discount: numberOrZero(row.item_discount, 0),
          item_discount_percentage: numberOrZero(row.item_discount_percentage, 0),
          item_return_discount: numberOrZero(row.item_discount, 0),
          item_tax: numberOrZero(row.tax, 0),
          item_tax_name: row.tax_name || '',
          item_tax_type: row.tax_type || 'exclusive',
          item_tax_fields: taxFields,
          item_igst_tax: numberOrZero(row.igst_tax, 0),
          item_cgst_tax: numberOrZero(row.cgst_tax, 0),
          item_sgst_tax: numberOrZero(row.sgst_tax, 0),
          item_unit: row.item_unit && typeof row.item_unit === 'string' ? row.item_unit : 'qty',
          roundOff: numberOrZero(row.roundOff, 0),
          extraDiscount: numberOrZero(row.extraDiscount, 0),
          itemsTotalAmount: numberOrZero(row.itemsTotalAmount, 0),
        };
      });

      return {
        status: true,
        data: { custom_data, return_data },
        message: 'Get detail successfully',
      };
    } catch (error) {
      console.error('Error in returnPrintDetailsPage:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async getSalesAjaxList(query, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.getSalesAjaxList(query);
  }

  async getSaleQtyDetail(id, { SaleModel } = {}) {
    try {
      const ObjectId = mongoose.Types.ObjectId;

      if (!id || !ObjectId.isValid(String(id))) {
        return {
          status: false,
          data: null,
          message: 'Invalid sale id',
        };
      }

      const saleObjectId = new ObjectId(String(id));
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');
      const itemsCollection = db.collection('items');

      const condition = {
        _id: saleObjectId,
      };

      if (BaseModel.currentBranch) {
        let branchId = BaseModel.currentBranch;
        if (!(branchId instanceof ObjectId) && ObjectId.isValid(String(branchId))) {
          branchId = new ObjectId(String(branchId));
        }
        condition.branch_id = branchId;
      }
      if (BaseModel.license) {
        condition.license = BaseModel.license;
      }

      const pipeline = [
        { $unwind: '$items' },
        { $match: condition },
        {
          $group: {
            _id: {
              item_id: '$items.item_id',
              sale_quantity: '$items.item_quantity',
              sale_available_quantity: '$items.item_available_quantity',
            },
          },
        },
      ];

      const cursor = salesCollection.aggregate(pipeline);
      const saleData = [];

      for await (const doc of cursor) {
        const groupId = doc && doc._id;
        if (!groupId) continue;

        saleData.push({
          item_id: groupId.item_id,
          sale_quantity: Number(groupId.sale_quantity || 0),
          sale_available_quantity: Number(groupId.sale_available_quantity || 0),
        });
      }

      let saleQuantity = 0;
      let itemQuantity = 0;

      // Mirror PHP behaviour: iterate over grouped items and keep the
      // last pair of saleQuantity / itemQuantity encountered.
      for (const item of saleData) {
        saleQuantity = Number(item.sale_quantity || 0);

        const rawItemId = item.item_id;
        if (!rawItemId || !ObjectId.isValid(String(rawItemId))) {
          continue;
        }

        const itemObjectId = new ObjectId(String(rawItemId));
        const itemFilter = {
          _id: itemObjectId,
        };
        if (BaseModel.license) {
          itemFilter.license = BaseModel.license;
        }

        const itemDoc = await itemsCollection.findOne(itemFilter);
        if (!itemDoc) {
          continue;
        }

        itemQuantity = Number(itemDoc.available_quantity || 0);
      }

      if (saleQuantity <= itemQuantity) {
        return {
          status: true,
          data: null,
          message: 'Available',
        };
      }

      return {
        status: false,
        data: null,
        message: 'Not available instock',
      };
    } catch (error) {
      console.error('Error in getSaleQtyDetailModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async gstOneReportPage(data, { SaleModel } = {}) {
    try {
      // Parse dates
      const { gstRange, gstDate } = require('../utils/gst-calendar');
      const [fromDate, toDate] = gstRange(data.starting_date, data.ending_date);

      // Get current branch and license from session/context
      // This should be passed from the controller
      const branchId = data.branch_id ? new ObjectId(data.branch_id) : null;
      const license = data.license ? new ObjectId(data.license) : null;
      const branchState = data.branch_state || '';

      if (!branchId || !license) {
        return {
          status: false,
          data: null,
          message: 'Branch ID and License are required',
        };
      }

      // Main filter for registered customers (regular/composite)
      const filters = {
        $and: [
          {
            branch_id: branchId,
            customer_gst_type: { $in: ['regular', 'composite'] },
          },
          {
            date: { $gte: fromDate, $lte: toDate },
            gst: 'enable',
            license,
          },
        ],
      };

      const salesCollection = currentConnection(mongoose.connection).collection('sales');

      // 1. Sales details (registered customers)
      const salesList = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: filters },
          {
            $group: {
              _id: {
                item_sales_id: '$sales_id',
                item_date: '$date',
                item_customer_state: { $ifNull: ['$place_of_supply', '$customer_state'] },
                item_customer_gst_number: '$customer_gst_number',
                item_tax: '$items.tax',
                item_subtotal: '$items_subtotal',
                total_amount: '$items.total_amount',
                item_igst_tax: '$items.igst_tax',
                item_cgst_tax: '$items.cgst_tax',
                item_sgst_tax: '$items.sgst_tax',
                csgst_multiply: {
                  $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
                },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      const salesValues = salesList.map((item) => {
        const multipleValue =
          item._id.item_igst_tax > 0 ? item._id.item_igst_tax : item._id.csgst_multiply;

        return {
          item_sales_id: item._id.item_sales_id || '',
          item_date: item._id.item_date ? gstDate(item._id.item_date) : '',
          item_customer_state: item._id.item_customer_state || '',
          item_customer_gst_number: item._id.item_customer_gst_number || '',
          item_total: Math.round(item._id.total_amount * 100) / 100,
          item_tax: Math.round(item._id.item_tax * 100) / 100,
          item_subtotal: Math.round((item._id.total_amount - multipleValue) * 100) / 100,
          item_igst_tax: Math.round(item._id.item_igst_tax * 100) / 100,
          item_cgst_tax: Math.round(item._id.item_cgst_tax * 100) / 100,
          item_sgst_tax: Math.round(item._id.item_sgst_tax * 100) / 100,
        };
      });

      // 2. Return details
      const returnSalesList = await salesCollection
        .aggregate([
          { $unwind: '$items_return' },
          { $unwind: '$items_return.returnArray' },
          {
            $unwind: {
              path: '$items_return.returnArray.returnValue',
              includeArrayIndex: 'returnLine',
            },
          },
          { $match: filters },
          {
            $group: {
              _id: {
                return_sales_id: '$sales_id',
                return_sales_date: '$date',
                return_customer_state: { $ifNull: ['$place_of_supply', '$customer_state'] },
                // the credit-note rows printed a placeholder GSTIN; carry
                // the real one so the 9B table shows the actual customer
                return_customer_gst_number: '$customer_gst_number',
                returnLine: '$returnLine',
                return_id: {
                  $ifNull: [
                    '$items_return.returnArray.returnId',
                    '$items_return.returnArray.returnValue.return_id',
                  ],
                },
                return_date: '$items_return.returnArray.returnValue.return_date',
                return_tax: '$items_return.returnArray.returnValue.tax',
                return_subtotal: '$items_return_subtotal',
                return_total: '$items_return.returnArray.returnValue.total_amount',
                return_igst_tax: '$items_return.returnArray.returnValue.igst_tax',
                return_cgst_tax: '$items_return.returnArray.returnValue.cgst_tax',
                return_sgst_tax: '$items_return.returnArray.returnValue.sgst_tax',
                return_csgst_multiply: {
                  $sum: {
                    $add: [
                      '$items_return.returnArray.returnValue.cgst_tax',
                      '$items_return.returnArray.returnValue.sgst_tax',
                    ],
                  },
                },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      const returnSalesValues = returnSalesList.map((item) => {
        const returnMultipleValue =
          item._id.return_igst_tax > 0 ? item._id.return_igst_tax : item._id.return_csgst_multiply;

        return {
          return_id: item._id.return_id || '',
          return_date: item._id.return_date ? gstDate(item._id.return_date) : '',
          return_sales_id: item._id.return_sales_id || '',
          return_sales_date: item._id.return_sales_date ? gstDate(item._id.return_sales_date) : '',
          return_customer_state: item._id.return_customer_state || '',
          return_customer_gst_number: item._id.return_customer_gst_number || '',
          return_total: Math.round(item._id.return_total * 100) / 100,
          return_tax: Math.round(item._id.return_tax * 100) / 100,
          return_subtotal: Math.round((item._id.return_total - returnMultipleValue) * 100) / 100,
          return_igst_tax: Math.round(item._id.return_igst_tax * 100) / 100,
          return_cgst_tax: Math.round(item._id.return_cgst_tax * 100) / 100,
          return_sgst_tax: Math.round(item._id.return_sgst_tax * 100) / 100,
        };
      });

      // 3. Product details
      const productList = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: filters },
          {
            $group: {
              _id: {
                item_name: '$items.item_name',
                tax_name: '$items.tax_name',
                tax_fields: '$items.tax_fields',
              },
              total_amount: { $sum: '$items.total_amount' },
              subtotal_amount: { $sum: '$items.total_amount' },
              tax: { $sum: '$items.tax' },
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
              total_qty: { $sum: '$items.item_quantity' },
              csgst_multiply: {
                $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      const productValues = productList.map((item) => {
        const hsn =
          (!item._id.tax_fields || item._id.tax_fields.length === 0) && item.tax > 0
            ? item._id.tax_name
            : '';
        const productMultipleValue = item.igst_tax + item.csgst_multiply;

        return {
          product_name: item._id.item_name || '',
          product_hsn: hsn,
          product_qty: item.total_qty || 0,
          product_total: Math.round(item.total_amount * 100) / 100,
          product_subtotal: Math.round((item.subtotal_amount - productMultipleValue) * 100) / 100,
          product_tax: Math.round(item.tax * 100) / 100,
          product_igst: Math.round(item.igst_tax * 100) / 100,
          product_cgst: Math.round(item.cgst_tax * 100) / 100,
          product_sgst: Math.round(item.sgst_tax * 100) / 100,
        };
      });

      // 4. Interstate unregistered sales details (consumer)
      const interFilter = {
        $and: [
          {
            branch_id: branchId,
            $expr: { $ne: [{ $ifNull: ['$place_of_supply', '$customer_state'] }, branchState] },
            customer_gst_type: { $in: ['consumer'] },
          },
          {
            date: { $gte: fromDate, $lte: toDate },
            gst: 'enable',
            license,
          },
        ],
      };

      const salesInterList = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: interFilter },
          {
            $group: {
              _id: {
                item_sales_id: '$sales_id',
                item_date: '$date',
                item_customer_state: { $ifNull: ['$place_of_supply', '$customer_state'] },
                item_customer_gst_number: '$customer_gst_number',
                item_tax: '$items.tax',
                item_subtotal: '$items_subtotal',
                item_total: '$items.total_amount',
                item_igst_tax: '$items.igst_tax',
                item_cgst_tax: '$items.cgst_tax',
                item_sgst_tax: '$items.sgst_tax',
                csgst_multiply: {
                  $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
                },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      const salesUnregValues = salesInterList.map((item) => {
        const multipleValue =
          item._id.item_igst_tax > 0 ? item._id.item_igst_tax : item._id.csgst_multiply;

        return {
          customer_state: item._id.item_customer_state || '',
          item_total: Math.round(item._id.item_subtotal * 100) / 100,
          item_tax: Math.round(item._id.item_tax * 100) / 100,
          item_subtotal: Math.round((item._id.item_total - multipleValue) * 100) / 100,
          item_igst_tax: Math.round(item._id.item_igst_tax * 100) / 100,
          item_cgst_tax: Math.round(item._id.item_cgst_tax * 100) / 100,
          item_sgst_tax: Math.round(item._id.item_sgst_tax * 100) / 100,
        };
      });

      const arrTableData = {
        sales_data: salesValues,
        intersales_data: salesUnregValues,
        returns_data: returnSalesValues,
        product_data: productValues,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in gstOneReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /*
   * The Tax Payable view (PURCHASE_TAX_PLAN P4/G4): the plain-words answer
   * to "how much do I owe this period" that every regime gets.
   *
   * Month by month: output tax collected on sales | input tax paid on
   * credit-claimable purchases | net payable per head, with the credits
   * applied in the statutory order - IGST credit spends against IGST, then
   * CGST, then SGST; CGST credit against CGST then IGST; SGST against SGST
   * then IGST; CGST and SGST NEVER pay each other. Single-head regimes fall
   * out naturally: their cgst/sgst columns are simply zero.
   *
   * Purchases whose itc_eligible flag is false are excluded from the input
   * side; ABSENT means eligible - every purchase recorded before the flag
   * existed keeps the credit it always represented.
   */
  async taxPayablePage(data) {
    try {
      const { starting_date, ending_date, branch_id, license } = data;
      const FromDate = new Date(starting_date);
      const ToDate = new Date(ending_date);
      const salesCollection = currentConnection(mongoose.connection).collection('sales');
      const receivingsCollection = currentConnection(mongoose.connection).collection('receivings');

      const branch = await currentConnection(mongoose.connection)
        .collection('branches')
        .findOne(
          { _id: new ObjectId(branch_id), license: new ObjectId(license) },
          { projection: { time_zone: 1, currency: 1 } }
        );
      const timezone = branch?.time_zone || data.timeZone || process.env.DEFAULT_TIMEZONE || 'UTC';
      const localDate = { date: '$date', timezone };
      const monthKey = { year: { $year: localDate }, month: { $month: localDate } };
      const code = require('../utils/currency-label').currencyCode(branch?.currency);
      const headSums = {
        currencies: { $addToSet: { $ifNull: ['$currencyCode', code || ''] } },
        igst: { $sum: { $toDecimal: { $ifNull: ['$items.igst_tax', 0] } } },
        cgst: { $sum: { $toDecimal: { $ifNull: ['$items.cgst_tax', 0] } } },
        sgst: { $sum: { $toDecimal: { $ifNull: ['$items.sgst_tax', 0] } } },
        taxable: { $sum: { $ifNull: ['$items.subtotal', '$items.total_amount'] } },
      };

      const scope = {
        branch_id: new ObjectId(branch_id),
        license: new ObjectId(license),
        is_deleted: { $ne: true },
        deleted: { $ne: true },
        training: { $ne: true },
        is_training: { $ne: true },
        date: { $gte: FromDate, $lte: ToDate },
        del_status: { $nin: [1, '1', true] },
      };

      const [salesRows, purchaseRows] = await Promise.all([
        salesCollection
          .aggregate([
            {
              $match: {
                ...scope,
                payment_status: { $ne: 'Cancelled' },
                sale_process: { $nin: ['FullReturn', 'Cancelled', 'Void'] },
              },
            },
            { $unwind: '$items' },
            { $group: { _id: monthKey, ...headSums } },
          ])
          .toArray(),
        receivingsCollection
          .aggregate([
            {
              $match: {
                ...scope,
                itc_eligible: { $ne: false },
                receiving_status: { $in: ['Received', 'PartialReturn'] },
              },
            },
            { $unwind: '$items' },
            { $group: { _id: monthKey, ...headSums } },
          ])
          .toArray(),
      ]);

      // Preserve decimal precision until each monthly tax head is rounded.
      let aggregateMinor = 0;
      try {
        for (const row of salesRows.concat(purchaseRows)) {
          for (const head of ['igst', 'cgst', 'sgst']) {
            const units = Money.toMinor(String(row[head]), { currencyDigits: 2 });
            aggregateMinor += Math.abs(units);
            if (!Number.isSafeInteger(aggregateMinor)) throw new Error('Tax total out of range');
            row[head] = units / 100;
          }
        }
      } catch {
        return {
          status: false,
          code: 'INVALID_TAX_VALUE',
          data: null,
          message: 'Review invalid tax totals on sales and purchases before running this report.',
        };
      }
      const codes = new Set(
        [code, ...salesRows.concat(purchaseRows).flatMap((row) => row.currencies)].filter(Boolean)
      );
      if (codes.size > 1)
        return {
          status: false,
          code: 'TAX_CURRENCY_MISMATCH',
          data: null,
          message:
            'Tax Payable requires a single outlet currency. Check the currency on sales and purchases.',
        };
      const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
      const months = new Map();
      const bucket = (id) => {
        const key = `${id.year}-${String(id.month).padStart(2, '0')}`;
        if (!months.has(key)) {
          months.set(key, {
            period: key,
            output: { igst: 0, cgst: 0, sgst: 0, taxable: 0 },
            input: { igst: 0, cgst: 0, sgst: 0, taxable: 0 },
          });
        }
        return months.get(key);
      };
      for (const row of salesRows) {
        const b = bucket(row._id).output;
        b.igst = r2(row.igst);
        b.cgst = r2(row.cgst);
        b.sgst = r2(row.sgst);
        b.taxable = r2(row.taxable);
      }
      for (const row of purchaseRows) {
        const b = bucket(row._id).input;
        b.igst = r2(row.igst);
        b.cgst = r2(row.cgst);
        b.sgst = r2(row.sgst);
        b.taxable = r2(row.taxable);
      }

      const rows = Array.from(months.values()).sort((a, b) => a.period.localeCompare(b.period));
      const { netTaxHeads } = require('../utils/tax-netting');
      for (const m of rows) {
        const netted = netTaxHeads(m.output, m.input);
        m.net = netted.net;
        m.credit_carried = netted.credit_carried;
        m.output.total = r2(m.output.igst + m.output.cgst + m.output.sgst);
        m.input.total = r2(m.input.igst + m.input.cgst + m.input.sgst);
      }

      return { status: true, data: { months: rows }, message: 'success' };
    } catch (error) {
      if (error.codeName === 'ConversionFailure')
        return {
          status: false,
          code: 'INVALID_TAX_VALUE',
          data: null,
          message: 'Review invalid tax amounts on sales and purchases before running this report.',
        };
      console.error('Error in taxPayablePage:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /*
   * The purchase register beneath the payable view: every purchase in the
   * period with its tax identity - supplier, tax-ID, the three heads, the
   * credit flag and whether the declared invoice total disagreed. The
   * accountant's working paper, exportable like every other report.
   */
  async taxPayableRegisterPage(data) {
    try {
      const { starting_date, ending_date, branch_id, license } = data;
      const receivingsCollection = currentConnection(mongoose.connection).collection('receivings');
      const rows = await receivingsCollection
        .aggregate([
          {
            $match: {
              branch_id: new ObjectId(branch_id),
              license: new ObjectId(license),
              date: { $gte: new Date(starting_date), $lte: new Date(ending_date) },
            },
          },
          {
            $project: {
              receiving_id: 1,
              receiving_status: 1,
              date: 1,
              supplier_name: 1,
              supplier_gst_number: 1,
              supplier_invoice_number: 1,
              itc_eligible: 1,
              invoice_total_declared: 1,
              invoice_total_mismatch: 1,
              total_amount: 1,
              subtotal_amount: 1,
              has_document: { $gt: [{ $size: { $ifNull: ['$image', []] } }, 0] },
              igst: {
                $sum: {
                  $map: {
                    input: { $ifNull: ['$items', []] },
                    as: 'i',
                    in: { $ifNull: ['$$i.igst_tax', 0] },
                  },
                },
              },
              cgst: {
                $sum: {
                  $map: {
                    input: { $ifNull: ['$items', []] },
                    as: 'i',
                    in: { $ifNull: ['$$i.cgst_tax', 0] },
                  },
                },
              },
              sgst: {
                $sum: {
                  $map: {
                    input: { $ifNull: ['$items', []] },
                    as: 'i',
                    in: { $ifNull: ['$$i.sgst_tax', 0] },
                  },
                },
              },
            },
          },
          { $sort: { date: -1 } },
        ])
        .toArray();
      return { status: true, data: { list: rows }, message: 'success' };
    } catch (error) {
      console.error('Error in taxPayableRegisterPage:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  async gstThreeReportPage(data, { SaleModel } = {}) {
    try {
      const { starting_date, ending_date, branch_id, license, branch_state } = data;
      const { gstRange } = require('../utils/gst-calendar');
      const [FromDate, ToDate] = gstRange(starting_date, ending_date);

      const salesCollection = currentConnection(mongoose.connection).collection('sales');
      const receivingsCollection = currentConnection(mongoose.connection).collection('receivings');

      const filters = {
        $and: [
          { branch_id: new ObjectId(branch_id) },
          {
            date: { $gte: FromDate, $lte: ToDate },
            gst: 'enable',
            'items.tax': { $gt: 0 },
            payment_status: { $ne: 'Cancelled' },
            license: new ObjectId(license),
            del_status: { $nin: [1, '1', true] },
          },
        ],
      };

      // Sale details with tax > 0
      const sales_list = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: filters },
          {
            $group: {
              _id: null,
              subtotal_amount: { $sum: '$items.total_amount' },
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
              tax: { $sum: '$items.tax' },
              csgst_multiply: {
                $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      let sale_subamount = 0;
      let sale_igst = 0;
      let sale_cgst = 0;
      let sale_sgst = 0;
      for (const c of sales_list) {
        sale_subamount +=
          Math.round((c.subtotal_amount - c.igst_tax - c.cgst_tax - c.sgst_tax) * 100) / 100;
        sale_cgst += c.cgst_tax;
        sale_igst += c.igst_tax;
        sale_sgst += c.sgst_tax;
      }

      // Tax value zero sales
      const tax_filters = {
        $and: [
          { branch_id: new ObjectId(branch_id) },
          {
            date: { $gte: FromDate, $lte: ToDate },
            gst: 'enable',
            'items.tax': { $lte: 0 },
            payment_status: { $ne: 'Cancelled' },
            license: new ObjectId(license),
            del_status: { $nin: [1, '1', true] },
          },
        ],
      };

      const sales_tax_list = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: tax_filters },
          {
            $group: {
              _id: null,
              sub_amount: { $sum: '$items.total_amount' },
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
              tax: { $sum: '$items.tax' },
              csgst_multiply: {
                $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      let saletax_subamount = 0;
      let saletax_igst = 0;
      let saletax_cgst = 0;
      let saletax_sgst = 0;
      for (const c of sales_tax_list) {
        const sales_multiple_value = c.igst_tax + c.csgst_multiply;
        saletax_subamount += Math.round((c.sub_amount - sales_multiple_value) * 100) / 100;
        saletax_cgst += c.cgst_tax;
        saletax_igst += c.igst_tax;
        saletax_sgst += c.sgst_tax;
      }

      // Purchase details
      const purchase_filters = {
        $and: [
          {
            branch_id: new ObjectId(branch_id),
            supplier_gst_type: { $in: ['regular'] },
            itc_eligible: { $ne: false },
          },
          {
            date: { $gte: FromDate, $lte: ToDate },
            receiving_status: 'Received',
            gst: 'enable',
            license: new ObjectId(license),
            del_status: { $nin: [1, '1', true] },
          },
        ],
      };

      const purchase_list = await receivingsCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: purchase_filters },
          {
            $group: {
              _id: null,
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      let purchase_igst = 0;
      let purchase_cgst = 0;
      let purchase_sgst = 0;
      for (const c of purchase_list) {
        purchase_igst += c.igst_tax;
        purchase_cgst += c.cgst_tax;
        purchase_sgst += c.sgst_tax;
      }

      // Unregister, Composite interstate sales details
      const inter_filter = {
        $and: [
          {
            branch_id: new ObjectId(branch_id),
            $expr: { $ne: [{ $ifNull: ['$place_of_supply', '$customer_state'] }, branch_state] },
            customer_gst_type: { $in: ['consumer', 'composite'] },
          },
          {
            date: { $gte: FromDate, $lte: ToDate },
            gst: 'enable',
            license: new ObjectId(license),
            del_status: { $nin: [1, '1', true] },
          },
        ],
      };

      const interstate_list = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: inter_filter },
          {
            $group: {
              _id: {
                item_customer_state: { $ifNull: ['$place_of_supply', '$customer_state'] },
                customer_gst_type: '$customer_gst_type',
              },
              total_amount: { $sum: '$items_subtotal' },
              subtotal_amount: { $sum: '$items.total_amount' },
              tax: { $sum: '$items.tax' },
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
              csgst_multiply: {
                $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      const intersales_values = [];
      for (const c of interstate_list) {
        const sales_multiple_value = c.igst_tax + c.csgst_multiply;
        intersales_values.push({
          taxable_total: Math.round((c.subtotal_amount - sales_multiple_value) * 100) / 100,
          customer_state: c._id.item_customer_state,
          customer_gsttype: c._id.customer_gst_type,
          sales_igst: c.igst_tax,
        });
      }

      // Unregister, Composite interstate purchase details
      const inter_purchase_filter = {
        $and: [
          {
            branch_id: new ObjectId(branch_id),
            supplier_state: { $not: { $eq: branch_state } },
            supplier_gst_type: { $in: ['consumer', 'composite'] },
          },
          {
            date: { $gte: FromDate, $lte: ToDate },
            receiving_status: 'Received',
            gst: 'enable',
            license: new ObjectId(license),
            del_status: { $nin: [1, '1', true] },
          },
        ],
      };

      const interstate_purchase_list = await receivingsCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: inter_purchase_filter },
          {
            $group: {
              _id: { supplier_gst_type: '$supplier_gst_type' },
              subtotal_amount: { $sum: '$items.total_amount' },
              tax: { $sum: '$items.tax' },
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
              csgst_multiply: {
                $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      let interpurchase_subamount = 0;
      for (const c of interstate_purchase_list) {
        const sales_multiple_value = c.igst_tax + c.csgst_multiply;
        interpurchase_subamount +=
          Math.round((c.subtotal_amount - sales_multiple_value) * 100) / 100;
      }

      // Unregister, Composite Intrastate purchase details
      const intra_filter = {
        $and: [
          {
            branch_id: new ObjectId(branch_id),
            supplier_state: { $eq: branch_state },
            supplier_gst_type: { $in: ['consumer', 'composite'] },
          },
          {
            date: { $gte: FromDate, $lte: ToDate },
            receiving_status: 'Received',
            gst: 'enable',
            license: new ObjectId(license),
            del_status: { $nin: [1, '1', true] },
          },
        ],
      };

      const intrastate_list = await receivingsCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: intra_filter },
          {
            $group: {
              _id: { supplier_gst_type: '$supplier_gst_type' },
              subtotal_amount: { $sum: '$items.total_amount' },
              tax: { $sum: '$items.tax' },
              igst_tax: { $sum: '$items.igst_tax' },
              cgst_tax: { $sum: '$items.cgst_tax' },
              sgst_tax: { $sum: '$items.sgst_tax' },
              csgst_multiply: {
                $sum: { $add: ['$items.cgst_tax', '$items.sgst_tax'] },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray();

      let intrapurchase_subamount = 0;
      for (const c of intrastate_list) {
        const sales_multiple_value = c.igst_tax + c.csgst_multiply;
        intrapurchase_subamount +=
          Math.round((c.subtotal_amount - sales_multiple_value) * 100) / 100;
      }

      const arrTableData = {
        sub_amount: sale_subamount,
        igst: sale_igst,
        cgst: sale_cgst,
        sgst: sale_sgst,
        salestax_subamount: saletax_subamount,
        salestax_igst: saletax_igst,
        salestax_cgst: saletax_cgst,
        salestax_sgst: saletax_sgst,
        purchasetax_igst: purchase_igst,
        purchasetax_cgst: purchase_cgst,
        purchasetax_sgst: purchase_sgst,
        sales_interdata: intersales_values,
        purchase_interstatedata: interpurchase_subamount,
        intra_state_purchase: intrapurchase_subamount,
      };

      return {
        status: true,
        data: arrTableData,
        message: 'success',
      };
    } catch (error) {
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /*
   * GSTR-1 B2B section for the government offline tool.
   *
   * Rewritten 2026-08-20 - the previous shape could not be filed:
   *   - CGST and SGST were summed into `csamt`, which is the CESS field.
   *     The correct fields are `camt` and `samt`; cess stays 0 until the
   *     product actually records cess.
   *   - Every aggregation row became its own b2b entry, so one customer
   *     appeared many times and one invoice split across entries. The
   *     tool needs ONE entry per GSTIN holding all of its invoices, and
   *     one `itms` line per TAX RATE inside each invoice.
   *   - `rt` summed the rate column across items (9 + 9 = 18%), and both
   *     `pos` (place of supply) and `num` were hardcoded.
   * Money is summed per (invoice, rate) in Mongo, then assembled here.
   */
  async gstOneReportPageJson(data, { SaleModel } = {}) {
    try {
      const { gstRange, gstDate } = require('../utils/gst-calendar');
      const [fromDate, toDate] = gstRange(data.starting_date, data.ending_date);

      const branchId = data.branch_id ? new ObjectId(data.branch_id) : null;
      const license = data.license ? new ObjectId(data.license) : null;

      if (!branchId || !license) {
        return {
          status: false,
          data: null,
          message: 'Branch ID and License are required',
        };
      }

      // Registered customers only - B2B is what this section reports.
      const filters = {
        $and: [
          {
            branch_id: branchId,
            customer_gst_type: { $in: ['regular', 'composite'] },
          },
          {
            date: { $gte: fromDate, $lte: toDate },
            gst: 'enable',
            license,
          },
        ],
      };

      const salesCollection = currentConnection(mongoose.connection).collection('sales');

      // One row per (invoice, tax rate) - the exact grain of an `itms` line.
      const rows = await salesCollection
        .aggregate([
          { $unwind: '$items' },
          { $match: filters },
          {
            $group: {
              _id: {
                sales_id: '$sales_id',
                ctin: '$customer_gst_number',
                rate: '$items.tax',
              },
              date: { $first: '$date' },
              customer_state: { $first: '$customer_state' },
              place_of_supply: { $first: '$place_of_supply' },
              invoice_value: { $first: '$sales_total' },
              items_value: { $sum: '$items.total_amount' },
              igst: { $sum: '$items.igst_tax' },
              cgst: { $sum: '$items.cgst_tax' },
              sgst: { $sum: '$items.sgst_tax' },
            },
          },
          { $sort: { '_id.ctin': 1, '_id.sales_id': 1, '_id.rate': 1 } },
        ])
        .toArray();

      const gstOne = require('../services/tax-reporting/b2b').b2b(
        rows.map((row) => {
          const ctin = String(row._id.ctin || '').trim();
          const inum = String(row._id.sales_id || '').trim();
          const d = row.date ? new Date(row.date) : null;
          const idt = d && !Number.isNaN(d.getTime()) ? gstDate(d).replaceAll('/', '-') : '';
          const igst = round(Number(row.igst) || 0);
          const cgst = round(Number(row.cgst) || 0);
          const sgst = round(Number(row.sgst) || 0);

          return {
            ctin,
            inum,
            idt,
            val: round(Number(row.invoice_value) || 0),
            pos: row.place_of_supply
              ? gstStateCode('', row.place_of_supply)
              : gstStateCode(ctin, row.customer_state),
            detail: {
              rt: round(Number(row._id.rate) || 0),
              // taxable value = what the lines came to, less their tax
              txval: round((Number(row.items_value) || 0) - (igst + cgst + sgst)),
              iamt: igst,
              camt: cgst,
              samt: sgst,
              csamt: 0,
            },
          };
        })
      );

      return {
        status: true,
        data: gstOne,
        message: 'success',
      };
    } catch (error) {
      console.error('Error in gstOneReportPageJson:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async sendDailySalesMail(input, { SaleModel, shopTransport } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.sendDailySalesMail(input, shopTransport);
  }

  async salesPaymentCloseModel(data, { SaleModel } = {}) {
    try {
      if (!data.sales || data.sales.length === 0) {
        return {
          status: false,
          data: null,
          message: 'empty value',
        };
      }

      const db = await BaseModel.getDb();
      const saleCollection = db.collection('sales');
      const transactionCollection = db.collection('transaction');
      const customerCollection = db.collection('customers');

      // Get context from value
      const license = data.license;
      const branch_id = data.branch_id;
      const loggedUserName = data.loggedUserName;
      const loggedUserId = data.loggedUserId;

      // Process each sale
      for (const saleData of data.sales) {
        // Build query filter
        const saleQuery = {
          _id: new ObjectId(saleData.id),
          license,
        };

        // Only add branch_id if it's valid
        if (branch_id && ObjectId.isValid(branch_id)) {
          saleQuery.branch_id = new ObjectId(branch_id);
        }

        // Get sale details first
        const saleDetails = await saleCollection.findOne(saleQuery);
        if (!saleDetails) throw new Error('Sale unavailable in this outlet.');
        await require('../services/captain-payment-guard').mutable(db, saleDetails);

        if (data.id && String(saleDetails.customer_id) !== String(data.id))
          throw new Error('order_changed');
        const money = require('../utils/currency');
        const currency = money.snapshot(saleDetails);
        const amount = Number(saleData.amount);
        if (
          !Number.isFinite(amount) ||
          amount <= 0 ||
          money.fromMinor(money.toMinor(amount, currency), currency) !== amount
        )
          throw new Error('Enter a valid settlement amount.');
        let settlement = saleDetails.wallet_settlement;
        const status = String(saleDetails.payment_status || '')
          .trim()
          .toLowerCase();
        if (!['paid', 'completed'].includes(status)) {
          if (
            !['unpaid', 'pending', 'partial', 'partialy paid', 'partially paid'].includes(status) ||
            !['Add', 'Edit', 'PartialReturn'].includes(saleDetails.sale_process)
          )
            throw new Error('order_changed');
          const paid = money.toMinor(
            saleDetails.partial_balance ?? saleDetails.paid_amount ?? 0,
            currency
          );
          const due =
            saleDetails.payment_pending == null
              ? money.toMinor(
                  saleDetails.sales_total ?? saleDetails.total ?? saleDetails.items_total,
                  currency
                ) - paid
              : money.toMinor(saleDetails.payment_pending, currency);
          // Legacy credit receipts may have incorrectly copied the entire
          // total into partial_balance. Never add a second payment to them.
          if (status === 'unpaid' && paid !== 0) throw new Error('order_changed');
          if (
            money.toMinor(amount, currency) !== due ||
            money.toMinor(saleData.paidamount ?? 0, currency) !== paid
          )
            throw new Error('order_changed');
          settlement = { amount, at: new Date() };
          const wallet = money.toMinor(saleDetails.wallet_amount ?? 0, currency);
          const changed = await saleCollection.updateOne(
            {
              ...saleQuery,
              captain_payment_plan: { $exists: false },
              payment_status: saleDetails.payment_status ?? null,
              payment_pending: saleDetails.payment_pending ?? null,
              partial_balance: saleDetails.partial_balance ?? null,
              paid_amount: saleDetails.paid_amount ?? null,
              wallet_amount: saleDetails.wallet_amount ?? null,
            },
            {
              $set: {
                partial_balance: money.fromMinor(paid + due, currency),
                payment_pending: 0,
                payment_status: 'Paid',
                wallet_amount: money.fromMinor(wallet + due, currency),
                wallet_settlement: settlement,
                floor_lifecycle:
                  saleDetails.floor_lifecycle === true || saleDetails.sale_process === 'KOT',
                kitchen_required:
                  saleDetails.kitchen_required === true || saleDetails.sale_process === 'KOT',
                updated_date: settlement.at,
                updated_by: loggedUserName,
                updated_by_id: loggedUserId ? new ObjectId(loggedUserId) : undefined,
              },
            }
          );
          if (!changed.matchedCount) {
            const current = await saleCollection.findOne(saleQuery);
            if (current?.payment_status !== 'Paid' || current.wallet_settlement?.amount !== amount)
              throw new Error('order_changed');
            settlement = current.wallet_settlement;
          }
        } else if (!settlement) {
          continue;
        }
        if (settlement.amount !== amount) throw new Error('order_changed');

        if (saleDetails.payment_status !== 'Paid') {
          try {
            const branch = await db
              .collection('branches')
              .findOne({ _id: saleDetails.branch_id, license });
            await require('../services/paid-quick-items').afterPayment(
              db,
              {
                branch,
                branchId: saleDetails.branch_id,
                license,
                userId: loggedUserId,
              },
              saleDetails.items
            );
          } catch {
            console.warn('[settlement] Could not check quick item preference.');
          }
        }

        // Unpaid sales can have no debit row yet. Repairs of the same settlement
        // use one stable row identity even when two clients retry concurrently.
        const transactionFilter = {
          sale_id: saleDetails._id,
          license,
          branch_id: saleDetails.branch_id,
        };
        const own = await transactionCollection.findOne(transactionFilter, {
          projection: { _id: 1 },
        });
        const debitKey = { ...transactionFilter, _id: own?._id ?? saleDetails._id };
        const debit = {
          description: 'Edit sale',
          amount: settlement.amount,
          type: 'out',
          pending: 0,
          updated_date: settlement.at,
        };
        const insertDebit = {
          customer_id:
            saleDetails.customer_id && ObjectId.isValid(String(saleDetails.customer_id))
              ? new ObjectId(String(saleDetails.customer_id))
              : saleDetails.customer_id,
          customer_name: saleDetails.customer_name,
          date: settlement.at,
          created_date: settlement.at,
        };
        try {
          await transactionCollection.updateOne(
            debitKey,
            { $set: debit, $setOnInsert: insertDebit },
            { upsert: true }
          );
        } catch (error) {
          if (error.code !== 11000) throw error;
          const repaired = await transactionCollection.updateOne(debitKey, { $set: debit });
          if (!repaired.matchedCount) throw error;
        }

        /* A settled sale that came from an invoice tells the invoice it is
           paid (INVOICING_MODULE_DESIGN) - fire-safe, after the sale's own
           writes have landed. */
        if (saleDetails.source_invoice_id) {
          await require('../services/invoice-sync').afterSaleSettled(saleDetails._id);
        }
      }

      /* A settlement with no customer to recompute (a walk-in sale marked
         paid from its invoice) stops here: the sales are settled, and there
         is no ledger to total. Before this guard, ObjectId(undefined) threw
         AFTER the sales were already marked paid. */
      if (!data.id || !ObjectId.isValid(String(data.id))) {
        return { status: true, data: 0, message: 'Sales settled successfully' };
      }

      // Recalculate customer balance
      const filters = {
        customer_id: new ObjectId(data.id),
        license,
      };

      if (branch_id && ObjectId.isValid(branch_id)) {
        filters.branch_id = new ObjectId(branch_id);
      }

      const aggregateResult = await transactionCollection
        .aggregate([
          { $match: filters },
          {
            $group: {
              _id: null,
              totalInAmount: {
                $sum: { $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0] },
              },
              totalOutAmount: {
                $sum: { $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0] },
              },
            },
          },
          {
            $addFields: {
              totalAmountDue: {
                $subtract: ['$totalInAmount', '$totalOutAmount'],
              },
            },
          },
        ])
        .toArray();

      const totalWalletAmount = aggregateResult.length > 0 ? aggregateResult[0].totalAmountDue : 0;

      // Build customer update filter
      const customerFilter = {
        _id: new ObjectId(data.id),
        license,
      };

      if (branch_id && ObjectId.isValid(branch_id)) {
        customerFilter.branch_id = new ObjectId(branch_id);
      }

      // Update customer balance
      await customerCollection.updateOne(customerFilter, {
        $set: {
          balance: totalWalletAmount,
        },
      });

      return {
        status: true,
        data: totalWalletAmount,
        message: 'Sales settled successfully',
      };
    } catch (error) {
      console.error('Error in salesPaymentCloseModel:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  /*
   * qrCodeCloseModel was defined twice in this class. A later definition
   * replaces an earlier one, so this first version never ran - the live one
   * follows immediately below. Removed rather than merged.
   */

  async qrSalePayementUpdateModel(id, saleid, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.qrSalePayementUpdateModel(id, saleid);
  }

  async generateQrCodeModel(amount, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.generateQrCodeModel(amount);
  }

  async getQrStatusModel(id, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.getQrStatusModel(id);
  }

  async qrCodeCloseModel(id, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.qrCodeCloseModel(id);
  }

  async kioskOrderModel(data, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    const result = await Model.kioskOrderModel(data);

    /*
     * The machine made a noise too.
     *
     * The alarm was wired for the online storefront and stopped there, so an
     * order placed on the shop's own terminal landed in silence - the one
     * channel where a ticket is printing in another room and nobody at the
     * till has any reason to be looking at a screen.
     *
     * A CHIME, never the alarm. The customer is standing at the machine and
     * the ticket prints on its own, so this is information rather than a task.
     * The insistent repeated sound is for an order WAITING on a person, and
     * using it here would teach staff to ignore the one that matters.
     */
    if (result && result.status === true) {
      const placed = result.data || {};
      notifyOrderAttention({
        branchId: String(data?.branch || data?.branch_id || BaseModel.currentBranch || ''),
        saleId: String(placed.sale_id || placed.sales_id || ''),
        alert: 'received',
        state: 'accepted',
        total: Number(placed.total) || 0,
      });
    }

    return result;
  }

  async generateRazorPayQrCodekioskModel(data, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.generateRazorPayQrCodekioskModel(data);
  }

  async getRazorPayQrStatusModel(data, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.getRazorPayQrStatusModel(data);
  }

  async razorPayQrCodeCloseModel(data, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.razorPayQrCodeCloseModel(data);
  }

  async phonepeQrModel({ SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.phonepeQrModel();
  }

  async phonepeQrStatusModel({ SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.phonepeQrStatusModel();
  }

  async createRazorPayMobileModel(data, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.createRazorPayMobileModel(data);
  }

  async fetchRazorPayQrStatusMobileModel(data, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.fetchRazorPayQrStatusMobileModel(data);
  }

  async fetchLastSaleModel(branchId, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.fetchLastSaleModel(branchId);
  }

  async kitchenPrintModel(branchId, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.kitchenPrintModel(branchId);
  }

  /*
   * =====================================================================
   * THE BILL, ASKED FOR FROM THE FLOOR.
   * =====================================================================
   *
   * The waiter is standing at the table when the guest asks for the bill.
   * Walking to the till to ask somebody else to press a button is the exact
   * errand a handset exists to remove, and every restaurant POS worth the name
   * lets the floor fire it - Toast, Square, Lightspeed, MICROS, Petpooja.
   *
   * WHAT THE HANDSET MAY AND MAY NOT DO. It may ASK for the bill. It may not
   * say the bill was paid. Payment collection uses the separate Captain payments endpoint, with
   * manager configuration, sales permissions and an idempotent journal.
   * Nothing on this print-only path writes payment_status.
   *
   * WHERE IT PRINTS. The cashier's receipt printer, never the kitchen's. They
   * are different documents, not one document in two places: a KOT is
   * departmental and carries only its own lines, a bill is single and carries
   * the totals, the tax and the shop header. printer-targets.js has always
   * modelled this - a LIST of printerNames for KOT, one printerName for the
   * receipt - and this rides that split rather than inventing another.
   *
   * HOW IT TRAVELS. Exactly the way a kitchen ticket does, because that path
   * is proven: the request is a mark on the sale, the till polls for marks it
   * has not served, prints, and stamps them done. No socket to the phone, no
   * printer on the phone, and a till that was switched off catches up when it
   * comes back rather than losing the bill.
   */

  /**
   * A waiter asks for the bill for a table.
   *
   * Marks every open ticket for that table, because a table that ordered three
   * times has three tickets and the guest is asking for one bill covering all
   * of them. Already-requested tickets are left with their original timestamp:
   * asking twice is somebody wondering where the bill got to, not a second
   * bill.
   */
  async requestBillPrintModel(branchId, tableNumber, askedBy, { SaleModel, copies, saleId } = {}) {
    const copiesAsked = copies;
    try {
      const Model = this.getModel(SaleModel);
      const table = String(tableNumber == null ? '' : tableNumber).trim();
      const takeawayId = saleId == null ? null : String(saleId);
      if (
        takeawayId !== null &&
        (!/^[a-f\d]{24}$/i.test(takeawayId) || !/^[a-f\d]{24}$/i.test(String(branchId)))
      ) {
        return { status: false, message: 'Choose a valid Take Away order and branch', data: null };
      }
      if (!table && !takeawayId) {
        return { status: false, message: 'No table was named', data: null };
      }

      const query = {
        sale_process: { $regex: 'KOT', $options: 'i' },
        ...(takeawayId
          ? {
              _id: new mongoose.Types.ObjectId(takeawayId),
              dine_type: /^take[\s_-]*away$/i,
              floor_closed_at: { $exists: false },
            }
          : { table_number: table }),
        /*
         * Only what is still open. A settled ticket has had its bill.
         *
         * The literal, not PAYMENT_STATUS.UNPAID - there is no such member.
         * PAYMENT_STATUS carries pending/completed/failed/refunded, and this
         * column holds the word 'Unpaid' that createOnlineOrder writes and
         * getTablesWithActiveOrders reads. Reaching for the constant would
         * have put `undefined` in the query, which Mongo answers by matching
         * every document where the field is missing.
         */
        payment_status: 'Unpaid',
        bill_printed_at: { $in: [null, undefined] },
      };
      if (branchId) {
        query.branch_id = ObjectId.isValid(String(branchId))
          ? new mongoose.Types.ObjectId(String(branchId))
          : branchId;
      }
      /*
       * NO LICENCE CLAUSE, BECAUSE THE FLOOR HAS NONE.
       *
       * getTablesWithActiveOrders - the query that decides a table is even on
       * screen - matches branch, sale_process and payment_status and nothing
       * else. Adding `license` here made this narrower than the thing that
       * offered the button: the table appeared, the waiter tapped Print bill,
       * and the answer was "Nothing is open on that table" about an order they
       * were looking at.
       *
       * Reproduced against a real database: with BaseModel.license unset it
       * works, with it set the same ticket vanishes. A sale written by the
       * handset carries no licence field of its own, so the clause matched
       * nothing at all.
       *
       * It is not a boundary being dropped either. Each shop has its own
       * DATABASE - the connection is the tenancy boundary, which is why the
       * floor query has never needed this and why the two are safe to agree.
       */
      /*
       * WHICH TICKETS THIS TAP IS ASKING FOR, decided before anything is
       * written.
       *
       * A waiter walking to the counter taps Print bill again, because nothing
       * has come out yet. That second tap must not put the same bill on the
       * queue a second time - and it did: the queue below was guarded by how
       * many tickets are OPEN, not by how many this tap actually marked, so
       * two taps meant two bills. With copies set to two it would have been
       * four.
       *
       * The intent was always here - the update deliberately skips a ticket
       * that already carries a timestamp - it simply never reached the queue.
       * Taking the ids first is what joins the two: whatever was unasked a
       * moment ago is what gets printed, and a repeat tap has an empty list.
       */
      const asking = await Model.find(
        { ...query, bill_requested_at: { $in: [null, undefined] } },
        { _id: 1 }
      )
        .limit(20)
        .lean();
      const askedIds = asking.map((row) => row._id);

      const result = await Model.updateMany(
        { ...query, bill_requested_at: { $in: [null, undefined] } },
        {
          $set: {
            bill_requested_at: new Date(),
            bill_requested_by: String(askedBy || '').trim(),
          },
        }
      );

      /* Asked for a second time, or asked for a table with nothing open. The
         caller is told which, because "the bill is already on its way" and
         "there is nothing to bill" send a waiter to two different places. */
      const waiting = await Model.countDocuments(query);

      /*
       * AND THE COUNTER HEARS ABOUT IT NOW, not on the next poll.
       *
       * On the shop's own Wi-Fi this call is being handled BY THE TILL - the
       * API is require()d into the desktop's main process - so this emit
       * reaches the printer in the same tick and the paper starts before the
       * waiter has put the phone down. A cloud shop cannot be reached from
       * outside, so the poll underneath is what serves it; this costs nothing
       * there.
       *
       * Only when something was actually marked. Announcing a request that
       * changed nothing would wake the printer to find an empty list.
       */
      if (askedIds.length > 0) {
        /*
         * ON THE QUEUE, CARRYING WHAT TO PRINT.
         *
         * This is what makes a cloud shop work at all. The flag on the sale
         * only ever reaches a till looking at the SAME database; a job carries
         * the bill with it, so a till asks "anything for me?" and prints the
         * answer without owning the sale or waiting for anything to sync.
         *
         * One job per open ticket, because that is what comes out of the
         * printer - a table with three rounds has three tickets and the
         * counter wants all three.
         */
        const open = await Model.find({ _id: { $in: askedIds } }).lean();

        /*
         * THE SHOP'S LETTERHEAD, READ ONCE.
         *
         * On the shop's own database this is a local lookup. It has to happen
         * HERE and not on the till, because a till paired to a cloud tenant
         * does not have this database - anything it would have to look up is
         * something it cannot look up.
         *
         * A branch that cannot be read is not fatal. A bill with no letterhead
         * is still a bill, and losing a guest's bill over a cosmetic failure
         * would be the wrong trade.
         */
        let shop = {};
        try {
          const BranchModel = require('../models/branch.model');
          const id = ObjectId.isValid(String(branchId))
            ? new mongoose.Types.ObjectId(String(branchId))
            : branchId;
          shop = (await BranchModel.findById(id).lean()) || {};
        } catch (e) {
          console.error('Could not read the shop for the bill header:', e && e.message);
        }

        /*
         * HOW MANY COME OUT OF THE PRINTER.
         *
         * Owner: "when captain app send print bill we need to have 2 copies
         * actually." A restaurant hands one to the guest and keeps one, and
         * the second used to be a second walk to the printer.
         *
         * ONE JOB PER COPY, rather than one job that says "twice". Every till
         * already on a shop floor drains this queue and prints what it is
         * handed, so a shop gets its second copy the moment it changes the
         * setting - with no new version of the desktop app. It is also the
         * truer shape: each copy succeeds or fails on its own, and a printer
         * that jams on one leaves a job to retry rather than a job half done.
         */
        const copies = billCopies(shop, copiesAsked);

        for (const sale of open) {
          const label = takeawayId
            ? 'Take Away ' + (sale.takeaway_number || sale.token_id || sale.sales_id || takeawayId)
            : `Table ${table}`;
          for (let copy = 1; copy <= copies; copy += 1) {
            await queuePrintJob({
              branchId,
              kind: 'bill',
              saleId: sale._id,
              /* The counter reads these as they come off: "(2 of 2)" says the
                 pair belongs to one table rather than two bills for it. */
              label: copies > 1 ? `${label} (${copy} of ${copies})` : label,
              /*
               * BUILT FOR THE PRINTER, not handed over raw.
               *
               * This used to pass the sale document itself, with a comment
               * claiming escpos-receipt rendered from exactly that shape. It does
               * not. The renderer wants a view model - `items[].name`, `total` -
               * and the document has `items[].item_name` and `sales_total`, so
               * every lookup missed and the paper came out with a header, an
               * empty item table and a total of 0.00. helpers/bill-payload.js
               * has the full account.
               */
              payload: buildBillPayload(sale, await withDayparts(shop)),
            });
          }
        }

        notifyBillRequested({
          branchId,
          table,
          count: result && typeof result.modifiedCount === 'number' ? result.modifiedCount : 0,
        });
      }

      return {
        status: waiting > 0,
        message:
          waiting > 0 ? 'The bill is on its way to the counter' : 'Nothing is open on that table',
        data: {
          table_number: table,
          marked: result && typeof result.modifiedCount === 'number' ? result.modifiedCount : 0,
          waiting,
        },
      };
    } catch (error) {
      console.error('Error in requestBillPrintModel:', error);
      return { status: false, message: 'Could not ask for the bill', data: null };
    }
  }

  /**
   * The bills the till has been asked for and has not printed yet.
   *
   * Shaped like multiKitchenPrintModel's answer on purpose: the desktop
   * already knows how to read a list of sales, print them and report back, and
   * a second shape would be a second thing to keep working.
   */
  async pendingBillPrintsModel(branchId, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      const query = {
        bill_requested_at: { $ne: null, $exists: true },
        bill_printed_at: { $in: [null, undefined] },
      };
      if (branchId) {
        query.branch_id = ObjectId.isValid(String(branchId))
          ? new mongoose.Types.ObjectId(String(branchId))
          : branchId;
      }
      /* Same reason as the request above: a licence clause here made the till
         blind to the very bills the handset had just asked for. Found by
         running the two halves in sequence rather than each on its own. */

      const sales = await Model.find(query).sort({ bill_requested_at: 1, _id: 1 }).limit(20).lean();

      /*
       * BUILT FOR THE PRINTER HERE TOO, and that fixes tills already in shops.
       *
       * This route is the old one - the queue replaced it - but every till
       * installed before this build still asks it, and it was handing over the
       * sale document raw. src/escpos-receipt.js cannot read a document: it
       * wants `items[].name` and `total`, the document has `items[].item_name`
       * and `sales_total`, so what came out of those printers was a header, an
       * empty item table and a total of 0.00.
       *
       * Fixing it on this side fixes every one of them, with nobody installing
       * anything. A till that updates uses the queue and never comes here
       * again; one that never updates starts printing real bills tonight.
       *
       * `_id` is carried through because the till sends it straight back to
       * markBillPrinted, and a bill it cannot report is a bill it prints again
       * on every pass for ever.
       */
      let shop = {};
      try {
        const BranchModel = require('../models/branch.model');
        const id = ObjectId.isValid(String(branchId))
          ? new mongoose.Types.ObjectId(String(branchId))
          : branchId;
        if (id) shop = (await BranchModel.findById(id).lean()) || {};
      } catch (e) {
        console.error('Could not read the shop for the bill header:', e && e.message);
      }

      const withParts = await withDayparts(shop);
      const forThePrinter = sales.map((sale) => ({
        _id: sale._id,
        ...buildBillPayload(sale, withParts),
      }));

      return { status: true, message: 'success', data: forThePrinter };
    } catch (error) {
      console.error('Error in pendingBillPrintsModel:', error);
      return { status: false, message: 'Could not read pending bills', data: [] };
    }
  }

  /**
   * The till says the paper came out.
   *
   * Stamped only after the print, so a till that dies mid-job asks again when
   * it comes back rather than a guest waiting at a table for a bill the system
   * believes it already produced.
   */
  async markBillPrintedModel(saleIds, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);
      const ids = (Array.isArray(saleIds) ? saleIds : [saleIds])
        .map((id) => String(id || ''))
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      if (!ids.length) {
        return { status: false, message: 'No valid sale IDs to mark as billed.', data: null };
      }

      /* Addressed by _id, which the till only knows because this same code
         handed it over a moment ago. A licence clause would have let a bill
         print and then refused to record that it had - so it would print again
         on the next pass, for ever. */
      const query = { _id: { $in: ids } };

      const result = await Model.updateMany(query, { $set: { bill_printed_at: new Date() } });
      return {
        status: true,
        message: 'success',
        data: {
          marked: result && typeof result.modifiedCount === 'number' ? result.modifiedCount : 0,
        },
      };
    } catch (error) {
      console.error('Error in markBillPrintedModel:', error);
      return { status: false, message: 'Could not mark the bill printed', data: null };
    }
  }

  /*
   * ONE TICKET, ONE TILL.
   *
   * This hands out the kitchen's work, and it took a branch and nothing else:
   * no till, no claim, no lease. Two machines polling the same shop were
   * handed the SAME sales and both printed them. Nobody has seen that because
   * only one till in a shop is configured with kitchen printers - which is
   * also exactly why a shop with two tills has no standby: the second one
   * cannot be given the printers without doubling every ticket.
   *
   * A till that says who it is now CLAIMS what it is handed, the same way the
   * bill queue already does. A claim only ever narrows what a till is offered,
   * so it cannot cause a missing ticket; a till that dies mid-print has its
   * claim expire and the other one picks the work up, which is the standby.
   *
   * A TILL THAT SENDS NO ID BEHAVES EXACTLY AS BEFORE. Ninety shops are
   * running builds that do not send one, and this is the path that feeds every
   * kitchen: it must be a no-op for them until their till updates.
   */
  async multiKitchenPrintModel(branchId, { tillId = '', onlySaleId, counterUntil } = {}) {
    try {
      const db = await BaseModel.getDb();
      const branchCollection = db.collection('branches');
      const salesCollection = db.collection('sales');

      // Accept ObjectId or kiosk.store_id
      let branchData = null;
      if (mongoose.Types.ObjectId.isValid(String(branchId))) {
        branchData = await branchCollection.findOne({
          _id: new mongoose.Types.ObjectId(String(branchId)),
        });
      }
      if (!branchData) {
        branchData = await branchCollection.findOne({ 'online_ordering.store_id': branchId });
      }
      if (!branchData) {
        return {
          status: false,
          message: 'Branch not found for the given branch/store ID.',
          data: null,
        };
      }

      const branchObjectId = branchData._id;
      const todayStart = new Date(new Date().setHours(0, 0, 0, 0));
      const todayEnd = new Date(new Date().setHours(0, 0, 0, 0) + 86400000);

      /*
       * Somebody else's, and recently enough that they are probably still
       * printing it. Absent for a till that sends no id, which leaves the
       * query exactly as it was.
       */
      /*
       * WHAT IS ACTUALLY UNPRINTED, rather than the newest few of the day.
       *
       * Owner: "cancel not pritingin." From his own till's log:
       *
       *   [KOT] sale event -> printing now (cancelled)
       *   [KOT] API ... message="Get unprinted sales successfully" sales=0
       *
       * and from its database: 25 cancelled sales that day against a query
       * that took the OLDEST 20. Everything cancelled after the twentieth was
       * outside the window, so the server answered "nothing to print" and the
       * kitchen never heard about a single one of them. The last cancellation
       * that printed was 13:02; every one from 13:17 on printed nothing.
       *
       * The limits were meant as a safety valve against a huge day and were
       * doing something else entirely: silently dropping work. A shop that
       * cancels twenty orders stopped printing cancellations for the rest of
       * the day, and nothing said so anywhere.
       *
       * So the QUERY asks the question the loop below asks: are there changes
       * past the last printed one. The limits stay, and now they bound a set
       * that is genuinely outstanding rather than slicing the day.
       *
       * Read defensively: last_printed_change_index is -1 on a sale that has
       * never printed, and some older documents carry it as a string.
       */
      const hasUnprintedChanges = require('../helpers/unprinted-kitchen-changes')();

      const mine = String(tillId || '').trim();
      const ordinaryClaim = mine
        ? {
            $or: [
              { kot_claimed_at: null },
              { kot_claimed_at: { $exists: false } },
              { kot_claimed_at: { $lt: new Date(Date.now() - KOT_CLAIM_MS) } },
              /* My own claim never blocks me: a till that crashed mid-print
                 must be able to try again on its very next poll, not in
                 forty-five seconds. */
              { kot_claimed_by: mine },
            ],
          }
        : {};
      // A browser dialog must not race the background kitchen printer, including
      // older tills without an ID. A counter holds its ticket until confirmed.
      const notSomebodyElses = {
        $and: [
          ordinaryClaim,
          {
            $or: [
              { kot_counter_until: { $exists: false } },
              { kot_counter_until: { $lte: new Date() } },
            ],
          },
          ...(counterUntil
            ? [
                {
                  $or: [
                    { kot_legacy_until: { $exists: false } },
                    { kot_legacy_until: { $lte: new Date() } },
                  ],
                },
              ]
            : []),
        ],
      };
      const selectedSale = onlySaleId
        ? { _id: new mongoose.Types.ObjectId(String(onlySaleId)) }
        : {};

      const kotSales = await salesCollection
        .find(
          {
            branch_id: branchObjectId,
            sale_process: { $regex: 'KOT', $options: 'i' },
            ...(onlySaleId ? selectedSale : { created_date: { $gte: todayStart, $lt: todayEnd } }),
            ...hasUnprintedChanges,
            ...notSomebodyElses,
          },
          // Revisit the least recently attempted tickets first. A batch of
          // failed printers must not permanently hide later pending orders.
          { sort: { kot_claimed_at: 1, created_date: 1, _id: 1 }, limit: 50 }
        )
        .toArray();

      const cancelledSales = await salesCollection
        .find(
          {
            branch_id: branchObjectId,
            sale_process: { $regex: 'cancelled', $options: 'i' },
            ...(onlySaleId ? selectedSale : { created_date: { $gte: todayStart, $lt: todayEnd } }),
            ...hasUnprintedChanges,
            ...notSomebodyElses,
          },
          { sort: { kot_claimed_at: 1, created_date: 1, _id: 1 }, limit: 20 }
        )
        .toArray();

      const allSales = [...kotSales, ...cancelledSales];

      if (allSales.length === 0) {
        return {
          status: true,
          message: 'No unprinted KOT sales found for the specified branch.',
          data: [],
        };
      }

      const processedSales = [];

      for (const sale of allSales) {
        const changes = Array.isArray(sale.changes) ? sale.changes : [];
        const lastPrintedChangeIndex =
          sale.last_printed_change_index !== undefined && sale.last_printed_change_index !== null
            ? parseInt(sale.last_printed_change_index, 10)
            : -1;

        const printJobs = [];
        let hasNewChanges = false;
        let highestPrintedIndex = lastPrintedChangeIndex;

        for (let i = 0; i < changes.length; i++) {
          if (i <= lastPrintedChangeIndex) continue;

          hasNewChanges = true;
          const change = changes[i];
          const items = Array.isArray(change.items) ? change.items : [];
          const addItems = items.filter(
            (it) =>
              !it.held && ['add', 'fire', 'amend'].includes(String(it.process || '').toLowerCase())
          );
          const cancelItems = items.filter(
            (it) => !it.held && String(it.process || '').toLowerCase() === 'cancel'
          );

          if (addItems.length > 0) {
            printJobs.push({
              type: i === 0 ? 'new' : 'modified',
              timestamp: change.timestamp || null,
              items: addItems,
              preparation_note:
                typeof change.preparation_note === 'string' ? change.preparation_note : '',
              change_index: i + 1,
            });
            highestPrintedIndex = i;
          }
          if (cancelItems.length > 0) {
            printJobs.push({
              type: 'cancel',
              timestamp: change.timestamp || null,
              items: cancelItems,
              preparation_note:
                typeof change.preparation_note === 'string' ? change.preparation_note : '',
              change_index: i + 1,
            });
            highestPrintedIndex = i;
          }
          if (
            change.note_only === true &&
            typeof change.preparation_note === 'string' &&
            items.length === 0
          ) {
            printJobs.push({
              type: 'modified',
              timestamp: change.timestamp || null,
              items: [],
              change_index: i + 1,
              preparation_note: change.preparation_note,
              note_only: true,
            });
            highestPrintedIndex = i;
          }
        }

        if (hasNewChanges && printJobs.length > 0) {
          sale.money = Money.policy(branchData);
          sale.print_jobs = printJobs;
          sale.new_last_printed_change_index = highestPrintedIndex;
          processedSales.push(sale);
        }
      }

      /*
       * THE QUEUE WATCHES, AND PRINTS NOTHING.
       *
       * Step 1 of Stage 2 in the print roadmap: record what the queue believes
       * should print, let the old path keep printing exactly as it does, and
       * compare the two. Ninety shops feed their kitchens through this
       * function, so nothing here may change what comes out of a printer -
       * rows are written with status `shadow`, which no till ever claims.
       *
       * Awaited rather than fired and forgotten, so a slow write shows up as a
       * slow poll rather than as a promise nobody is holding. Its own failures
       * are swallowed inside: a bystander must never cost a service.
       */
      try {
        const shadow = require('./kot-shadow.repository');
        await shadow.recordExpected(processedSales, { branchId: branchObjectId });
      } catch (e) {
        console.warn('[kot-shadow] not recorded:', e && e.message);
      }

      /*
       * And this till has taken them.
       *
       * Stamped on exactly what is being HANDED OVER, not on everything the
       * query read: a sale with no new changes is not being printed by anybody
       * and claiming it would hide it from the other till for no reason.
       *
       * Never fatal. A claim that cannot be written leaves the old behaviour -
       * two tills might both print - and that is far better than a kitchen
       * that gets nothing because a bookkeeping write failed.
       */
      const claimed = [];
      for (const sale of processedSales) {
        try {
          // Check and take in one write: two readers can see the same pending
          // ticket, but only one may hand it to a printer.
          const result = await salesCollection.updateOne(
            {
              _id: sale._id,
              ...notSomebodyElses,
              last_printed_change_index: sale.last_printed_change_index ?? null,
            },
            {
              $set: {
                ...(mine
                  ? { kot_claimed_by: mine, kot_claimed_at: new Date() }
                  : { kot_legacy_until: new Date(Date.now() + KOT_CLAIM_MS) }),
                ...(counterUntil
                  ? {
                      kot_counter_until: counterUntil,
                      kot_counter_index: sale.new_last_printed_change_index,
                      kot_counter_keys: require('../utils/kot-job-key')
                        .kotJobKeys(sale)
                        .map((job) => job.key),
                    }
                  : {}),
              },
            }
          );
          if (result.matchedCount) claimed.push(sale);
        } catch (e) {
          if (counterUntil) throw e;
          console.warn('[kot] could not record which till took these:', e && e.message);
          claimed.push(sale);
        }
      }

      return { status: true, message: 'Get unprinted sales successfully', data: claimed };
    } catch (error) {
      console.error('Error in multiKitchenPrintModel:', error);
      return {
        status: false,
        message: 'Error fetching unprinted sales: ' + error.message,
        data: [],
      };
    }
  }

  /**
   * WHAT THE KITCHEN IS ACTUALLY COOKING, for the screen on the wall.
   *
   * A different question from "what should print", and the kitchen screen had
   * been asking nobody at all: `setTickets` - the only way anything reaches
   * those screens - was exported and called from nowhere, so a screen opened
   * on a wall showed an empty list for ever. Setup mode fills itself with
   * sample tickets, which is the worst possible shape for that bug: it demos
   * perfectly and does nothing in service.
   *
   * WHY NOT FEED IT FROM THE PRINT POLL, which is the obvious idea:
   *
   *   - that poll returns only what has NOT printed yet, so a ticket would
   *     vanish off the wall the instant it came out of the printer, which is
   *     precisely when the kitchen starts cooking it;
   *   - and it now claims what it hands out, so a ticket taken by the other
   *     till would never appear at all.
   *
   * Tracked kitchen orders remain until served or cancelled, independently of
   * billing. Legacy receipts retain their historical billing boundary.
   */
  async serveKitchenItems({ saleId, branchId, items, actor, all }) {
    if (
      !mongoose.Types.ObjectId.isValid(String(saleId)) ||
      !mongoose.Types.ObjectId.isValid(String(branchId)) ||
      (all !== true && (!Array.isArray(items) || !items.length || items.length > 200))
    ) {
      return { status: false, message: 'Invalid service request' };
    }
    const db = await BaseModel.getDb();
    const collection = db.collection('sales');
    const scope = {
      _id: new mongoose.Types.ObjectId(String(saleId)),
      branch_id: new mongoose.Types.ObjectId(String(branchId)),
      ...require('../helpers/kitchen-eligibility').kitchenEligibility(),
      ...activeTenantFilter(),
    };
    const sale = await collection.findOne(scope);
    if (!sale) return { status: false, message: 'Open order not found' };
    const rounds = require('../helpers/kitchen-rounds').rounds;
    const lines = rounds(sale).flatMap((round) => round.items);
    if (all === true)
      items = lines
        .filter((line) => !line.held && line.remaining > 0)
        .map((line) => ({ id: line.id, quantity: line.quantity }));
    const service = { ...(sale.kitchen_service || {}) };
    for (const requested of items) {
      const line = lines.find((row) => row.id === requested.id);
      const quantity = Number(requested.quantity);
      if (
        !line ||
        line.held ||
        !Number.isFinite(quantity) ||
        quantity < 0 ||
        quantity > line.quantity
      ) {
        return { status: false, message: 'Order changed. Refresh before marking items served.' };
      }
      // Absolute totals make retrying the same tap safe on slow connections.
      if (quantity > line.served)
        service[line.id] = { quantity, at: new Date(), by: String(actor || '') };
    }
    const result = await collection.updateOne(
      {
        ...scope,
        captain_payment_plan: { $not: /^restructure:/ },
        changes: sale.changes === undefined ? { $exists: false } : sale.changes,
        items: sale.items,
        kitchen_service:
          sale.kitchen_service === undefined ? { $exists: false } : sale.kitchen_service,
      },
      {
        $set: {
          kitchen_service: service,
          updated_date: new Date(),
          kitchen_closed: !rounds({ ...sale, kitchen_service: service }).some((r) =>
            r.items.some((i) => i.remaining > 0)
          ),
        },
      }
    );
    if (!result.matchedCount)
      return { status: false, message: 'Order changed. Refresh before marking items served.' };
    await require('../services/takeaway-completion').recover(
      db,
      { branchId: sale.branch_id, license: sale.license },
      sale._id
    );
    // Only notify after the write succeeds. Cloud/other processes still use the normal poll.
    try {
      process.emit('posnic:kitchen-served', { branchId: String(branchId), saleId: String(saleId) });
    } catch (error) {
      console.warn('[kitchen] Could not request screen refresh:', error.message);
    }
    return {
      status: true,
      message: 'Items marked served',
      data: rounds({ ...sale, kitchen_service: service }),
    };
  }

  async kitchenScreenWording(branchId) {
    if (!mongoose.Types.ObjectId.isValid(String(branchId)))
      throw Object.assign(new Error('Choose an orders branch.'), { status: 400 });
    if (BaseModel.currentBranch && String(BaseModel.currentBranch) !== String(branchId))
      throw Object.assign(new Error('Branch not found.'), { status: 403 });
    const db = await BaseModel.getDb();
    const branch = await db.collection('branches').findOne({
      _id: new mongoose.Types.ObjectId(String(branchId)),
      ...(BaseModel.license ? { license: BaseModel.license } : {}),
    });
    if (!branch?.license) throw Object.assign(new Error('Branch not found.'), { status: 403 });
    const { WordingProfiles, resolveBundle } = require('../services/wording-profiles');
    const profiles = new WordingProfiles(db.collection('settings'), branch.license);
    const state = await profiles.read();
    const bundles = {};
    for (const locale of new Set([
      'en',
      ...Object.keys(state.assignments?.[String(branchId)] || {}),
    ]))
      bundles[locale] = resolveBundle(
        state,
        String(branchId),
        locale,
        profiles.labels
      ).sourceValues;
    return { branchId: String(branchId), bundles };
  }

  async kitchenScreenTickets(branchId) {
    try {
      const db = await BaseModel.getDb();
      const branchObjectId = mongoose.Types.ObjectId.isValid(String(branchId))
        ? new mongoose.Types.ObjectId(String(branchId))
        : branchId;

      const rows = await db
        .collection('sales')
        .find(
          {
            branch_id: branchObjectId,
            ...require('../helpers/kitchen-eligibility').kitchenEligibility({
              excludeClosed: true,
            }),
            ...activeTenantFilter(),
          },
          {
            sort: { created_date: 1 },
            projection: {
              sales_id: 1,
              token_id: 1,
              takeaway_number: 1,
              table_number: 1,
              'outlet_snapshot.name': 1,
              room_reference: 1,
              venue: 1,
              created_date: 1,
              date: 1,
              items: 1,
              changes: 1,
              kitchen_service: 1,
              kitchen_actor: 1,
              kitchen_work: 1,
              kitchen_required: 1,
              payment_status: 1,
              fulfilment: 1,
              dine_type: 1,
              captain_payments: 1,
              bill_requested_at: 1,
              bill_printed_at: 1,
            },
          }
        )
        .toArray();

      /* The shape the screen draws, and nothing else. A kitchen screen hangs
         where staff need preparation amounts, but never customer contact details. */
      const branch = await db
        .collection('branches')
        .findOne({ _id: branchObjectId, ...activeTenantFilter() });
      const tickets = rows.flatMap((sale) =>
        require('../helpers/kitchen-rounds').tickets(sale, branch?.kitchen_board_settings)
      );

      const ownerIds = [...new Set(tickets.map((ticket) => ticket.owner))]
        .filter((id) => /^[a-f0-9]{24}$/i.test(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      if (ownerIds.length) {
        const staff = await db
          .collection('users')
          .find(
            { _id: { $in: ownerIds }, ...activeTenantFilter() },
            { projection: { firstname: 1, lastname: 1, name: 1 } }
          )
          .toArray();
        const names = new Map(
          staff.map((user) => [
            String(user._id),
            [user.firstname, user.lastname].filter(Boolean).join(' ').trim() ||
              String(user.name || ''),
          ])
        );
        tickets.forEach((ticket) => {
          ticket.ownerName = ticket.ownerName || names.get(ticket.owner) || '';
        });
      }

      // Explicit cancellation events only: served or paid dishes must not look cancelled.
      const cancelled = await db
        .collection('sales')
        .find(
          {
            branch_id: branchObjectId,
            ...activeTenantFilter(),
            $or: [
              { kitchen_required: true },
              { sale_process: { $regex: 'KOT', $options: 'i' } },
              { table_number: { $exists: true, $nin: ['', null] } },
            ],
            changes: {
              $elemMatch: {
                timestamp: { $gte: new Date(Date.now() - 300000) },
                items: { $elemMatch: { process: 'cancel', held: { $ne: true } } },
              },
            },
          },
          { projection: { table_number: 1, changes: 1 } }
        )
        .toArray();
      tickets.push(
        ...cancelled.flatMap((sale) => require('../helpers/kitchen-rounds').cancellations(sale))
      );

      return { status: true, message: 'success', data: tickets };
    } catch (error) {
      console.error('Error in kitchenScreenTickets:', error);
      return { status: false, message: 'Could not read the kitchen', data: [] };
    }
  }

  async markKitchenPrintedModel(saleIds, printedIndexes, printedKeys = []) {
    try {
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      if (!Array.isArray(saleIds) || saleIds.length === 0) {
        return { status: false, message: 'Invalid saleIds provided.', data: null };
      }

      const validIds = saleIds.filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
      if (validIds.length === 0) {
        return { status: false, message: 'No valid sale IDs to mark as printed.', data: null };
      }

      const now = new Date();
      let modifiedCount = 0;

      for (const saleId of validIds) {
        const saleIdStr = String(saleId);
        const saleObjId = new mongoose.Types.ObjectId(saleIdStr);
        const indexes = printedIndexes || {};

        let lastChangeIndex;

        if (indexes[saleIdStr] !== undefined) {
          lastChangeIndex = parseInt(indexes[saleIdStr], 10);
        } else {
          const sale = await salesCollection.findOne({
            _id: saleObjId,
            ...activeTenantFilter(),
          });
          if (!sale) continue;
          const changes = Array.isArray(sale.changes) ? sale.changes : [];
          lastChangeIndex = changes.length > 0 ? changes.length - 1 : -1;
        }

        const result = await salesCollection.updateOne(
          { _id: saleObjId, ...activeTenantFilter() },
          {
            $set: {
              kitchen_printed: true,
              kitchen_printed_at: now,
              last_printed_change_index: lastChangeIndex,
              /* Done with, so the claim goes. Leaving it would keep the sale
                 hidden from the other till for the rest of the window, which
                 matters the moment an amendment arrives for the same table. */
              kot_claimed_by: '',
              kot_claimed_at: null,
            },
            $unset: { kot_legacy_until: '' },
          }
        );
        if (result.modifiedCount > 0) modifiedCount++;
      }

      /*
       * Close the watching rows for what the till just reported.
       *
       * By ticket name when the till sent them, by sale when it did not - an
       * older build sends only sale ids, and leaving its rows open for ever
       * would report the whole estate as failing on the first read.
       */
      try {
        const shadow = require('./kot-shadow.repository');
        const branchOf = await salesCollection.findOne(
          { _id: validIds[0] },
          { projection: { branch_id: 1 } }
        );
        if (branchOf && branchOf.branch_id) {
          await shadow.markShadowPrinted(printedKeys, {
            branchId: branchOf.branch_id,
            saleIds: validIds,
          });
        }
      } catch (e) {
        console.warn('[kot-shadow] not closed:', e && e.message);
      }

      return {
        status: true,
        message: 'Sales marked as printed successfully.',
        data: { matched_count: validIds.length, modified_count: modifiedCount },
      };
    } catch (error) {
      console.error('Error in markKitchenPrintedModel:', error);
      return {
        status: false,
        message: 'Error marking sales as printed: ' + error.message,
        data: null,
      };
    }
  }

  /*
   * @param {object} opts
   * @param {boolean} [opts.staffOrder]  a SIGNED-IN member of staff placed this,
   *   which on this endpoint means a captain handset. Set by the route, never
   *   from the body - the body is written by the device being described.
   */
  /**
   * The shop's own walk-in customer, for a guest who gave no details.
   *
   * Owner, holding a bill with an invented phone number on it: "until captain
   * enter guest nuber better keep guest as walk in."
   *
   * Every branch has one - the till attaches it to counter sales, and the
   * installer and the settings screen both keep it healed. An order taken at a
   * table belongs to exactly the same person: somebody who walked in and did
   * not leave a number. Until the handset asks for one, that is the honest
   * answer, and it is better than the two this had before - a blank, which
   * reads as data lost, or a made-up number, which reads as data.
   *
   * Read-only and best effort: a shop whose walk-in record has been deleted
   * still gets its sale, with the name and no id. A sale must never fail over
   * who the guest is.
   *
   * @param {object} db          the tenant connection
   * @param {object} branchDoc   the branch this sale belongs to
   * @returns {Promise<{id: ObjectId|null, name: string}>}
   */
  async _walkInCustomer(db, branchDoc) {
    const name = WALK_IN_NAME;
    try {
      const customers = db.collection('customers');
      const scope = {
        branch_id: branchDoc._id,
        ...(branchDoc.license ? { license: branchDoc.license } : {}),
      };

      if (branchDoc.default_customer) {
        const pointed = await customers.findOne({
          _id: new mongoose.Types.ObjectId(String(branchDoc.default_customer)),
          ...scope,
        });
        if (pointed) return { id: pointed._id, name: pointed.name || name };
      }

      /* The pointer is not always set - older branches, restored data - so the
         record is found by what it is called, the way settings heals it. */
      const found = await customers.findOne({ name: { $regex: /walk[- ]?in/i }, ...scope });
      if (found) return { id: found._id, name: found.name || name };
    } catch (e) {
      console.error('walk-in lookup failed, order continues:', e.message);
    }
    return { id: null, name };
  }

  async createOnlineOrder(
    data,
    {
      SaleModel,
      staffOrder = false,
      seatingProtocol = false,
      reviewCoupon = false,
      paperOrder = null,
      trustedCheckout = false,
    } = {}
  ) {
    try {
      const db = await BaseModel.getDb();

      const {
        branch,
        items = [],
        customerMobile,
        transactionId,
        tokenId: clientTokenId,
        sale_method,
        order,
        note,
        kiosk_discount_amount,
        kiosk_discount_description,
        /* A coupon code the customer typed. The CODE, never a discount: the
           shop prices its own offers, and a page that could name the value of
           a coupon could name one nobody published. */
        coupon_code,
        kiosk_table_no,
        kiosk_table_id,
        dine_type,
        person_count,
        idempotencyKey,
        /*
         * Where the customer is sitting, read by the page out of the URL it
         * was opened on.
         *
         *   /order/AZ100/table/5        no venue: the shop's own floor
         *   /order/AZ100/venue/RC/123   Royal Club Hotel, room 123
         *
         * `destination` is what the customer CONFIRMED at checkout, which may
         * correct the room the link claimed. See utils/partner-venues.
         */
        venue,
        unit,
        destination,
        /* The shop's own table, as the printed code named it (the customer
           page) - the captain app says it as kiosk_table_no. */
        table,
        /*
         * WHERE THE ORDER CAME FROM, for a shop that one evening is looking
         * at fifteen orders nobody is going to collect. The controller fills
         * this in from the request; the page adds what only it knows.
         *
         * Written and never read back out to a customer. Nothing in the
         * product acts on it yet, deliberately: blocking somebody is a
         * decision a shopkeeper makes, and there is no point building the
         * decision before there is anything to decide it from.
         */
        client,
        /* Who a delivery goes to. The phone is customerMobile above. */
        customer_name,
        customer_address,
      } = data;

      if (!branch) {
        return { status: false, message: 'Branch is required', data: null };
      }

      const branchCollection = db.collection('branches');
      const branchSelector = ObjectId.isValid(String(branch))
        ? { $or: [{ _id: new ObjectId(String(branch)) }, { 'online_ordering.store_id': branch }] }
        : { 'online_ordering.store_id': branch };
      if (BaseModel.license) branchSelector.license = BaseModel.license;
      const branchDoc = await branchCollection.findOne(branchSelector);
      const wantedCoupon = String(coupon_code || '').trim();
      // Compare the original pricing inputs, before the server enriches the lines.
      // Transport metadata can change when a client reconnects.
      const requestDigest = wantedCoupon
        ? require('node:crypto')
            .createHash('sha256')
            .update(
              JSON.stringify(
                {
                  code: wantedCoupon.toUpperCase(),
                  fulfilment: data.fulfilment,
                  items,
                  order,
                  dine_type,
                  sale_method,
                  venue,
                  unit,
                  destination,
                  table,
                  kiosk_table_id,
                  kiosk_table_no,
                  person_count,
                  kiosk_discount_amount,
                  note,
                  customer_id: data.customer_id,
                  customerMobile,
                  customer_name,
                  customer_address,
                },
                (_, value) => {
                  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
                  return Object.fromEntries(
                    Object.keys(value)
                      .sort()
                      .map((key) => [key, value[key]])
                  );
                }
              )
            )
            .digest('hex')
        : null;
      const retryAnswer = (saved) => {
        if (wantedCoupon || saved.coupon_code || saved.coupon_id) {
          if (
            !requestDigest ||
            saved.coupon_request_digest !== requestDigest ||
            !branchDoc ||
            String(saved.branch_id) !== String(branchDoc._id) ||
            String(saved.license) !== String(branchDoc.license)
          ) {
            return {
              status: false,
              data: { state: 'coupon_refused', code: wantedCoupon },
              message: 'Coupon checkout could not be confirmed. Review your order before retrying.',
            };
          }
        }
        return this._duplicateOrderAnswer(saved);
      };
      const previousOrder = () =>
        db.collection('sales').findOne({
          idempotency_key: String(idempotencyKey),
          ...(BaseModel.license ? { license: BaseModel.license } : {}),
        });

      /*
       * The same order, sent twice, is one order.
       *
       * A waiter taps send, the Wi-Fi drops before the reply arrives, and the
       * app cannot tell "never reached the kitchen" from "reached it and the
       * answer was lost". Without this the safe choice is to refuse to retry
       * and make somebody check the kitchen screen; with it, sending again is
       * free, which is what lets a handset hold an order and send it when the
       * network returns.
       *
       * Both apps have been sending idempotencyKey for as long as they have
       * existed. Nothing read it: the field was destructured nowhere and
       * stored nowhere, so every retry wrote another ticket.
       */
      if (idempotencyKey) {
        await this._ensureIdempotencyIndex(db);
        const already = await previousOrder();
        if (already) return retryAnswer(already);
      }

      if (!branchDoc) {
        return { status: false, message: 'Branch not found', data: null };
      }
      /*
       * Online ordering is opt-in, and it can be shut for four unrelated
       * reasons. This endpoint is anonymous by design (a customer's phone has
       * no credentials) and reachable from the internet, so the ONLY thing
       * standing between a stranger and a shop's kitchen queue is this check:
       * a branch that never configured an online identity must not accept
       * orders addressed by its raw database id, which appears in every
       * authenticated response and is no secret. Nor may a shop that is in
       * menu mode, paused, or outside its opening hours.
       *
       * The customer's page hides its cart in all of those states. That is a
       * courtesy. This is the control, and it runs the same computation so the
       * two cannot drift.
       *
       * The config used to live in `branch.kiosk`, an array of one, and this
       * guard read it as an object (`branchDoc.kiosk.store_id`). That is
       * `undefined` on an array, so it fired for every branch and refused
       * every order ever placed against this API. It survived because live
       * traffic still reached the old PHP backend and because the unit test
       * mocked the object shape nothing wrote. The field is a plain object
       * now, so the two readers cannot disagree again.
       */
      const onlineEntry = onlineOrdering.storefront(branchDoc);
      const onlineState = onlineOrdering.channelState(onlineEntry, {
        timeZone: branchDoc.time_zone,
      });
      if (!onlineState.accepting) {
        return {
          status: false,
          message: onlineState.message || ONLINE_ORDERING_DISABLED,
          data: { state: onlineState.state, opens_at: onlineState.opens_at },
        };
      }
      const branchObjectId = branchDoc._id;

      /*
       * The serving periods, and the clock they are judged against.
       *
       * Read once for the whole order rather than per line, and in the
       * BRANCH's timezone - whether it is lunchtime is a question about where
       * the kitchen is, not where the customer is holding their phone.
       */
      let servingPeriods = [];
      try {
        const settingsCollection = db.collection('settings');
        const settingsDoc = await settingsCollection.findOne({ menu_dayparts: { $exists: true } });
        servingPeriods = onlineOrdering.normalizeDayparts(
          (settingsDoc && settingsDoc.menu_dayparts) || []
        );
      } catch (e) {
        /* No periods configured is the normal state and means everything is
           served all day, which is also the safe answer if this fails. */
        console.warn('[order] could not read serving periods:', e.message);
      }
      /*
       * Does an order from this shop go straight to the kitchen?
       *
       * Read from the same settings document as the serving periods. If it
       * cannot be read at all, approvalMode answers AUTO - see
       * utils/order-approval for why that is the survivable direction.
       */
      let approvalSetting = 'auto';
      try {
        const settingsCollection = db.collection('settings');
        const approvalDoc = await settingsCollection.findOne({
          online_order_approval: { $exists: true },
        });
        approvalSetting = (approvalDoc && approvalDoc.online_order_approval) || 'auto';
      } catch (e) {
        console.warn('[order] could not read the approval setting:', e.message);
      }

      /*
       * Whose floor this order is coming from, and what it costs to get there.
       *
       * A restaurant's own table nine and room 123 of the hotel across the
       * road arrive through the same storefront and are not the same order:
       * the room pays the agreed markup, the hotel is owed its cut, and
       * somebody has to carry the food over.
       *
       * Both are read here rather than trusted from the page. The customer's
       * phone tells us WHICH venue the code named; it does not get to say what
       * that venue's markup is.
       */
      let venues = [];
      let shopCharges = {};
      try {
        const settingsCollection = db.collection('settings');
        const venueDoc = await settingsCollection.findOne({ partner_venues: { $exists: true } });
        venues = partnerVenues.normalizeVenues((venueDoc && venueDoc.partner_venues) || []);
        const chargeDoc = await settingsCollection.findOne({ channel_charges: { $exists: true } });
        shopCharges = (chargeDoc && chargeDoc.channel_charges) || {};
      } catch (e) {
        return {
          status: false,
          message: 'Pricing settings could not be loaded. Try again before placing the order.',
          data: { state: 'pricing_rule_unavailable' },
        };
      }

      // Preserve idempotent recovery, but never create a new dine-in ticket
      // without a destination, including requests from older handsets.
      const requestedService = String(order || dine_type || data.fulfilment || 'Dine-in')
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, '');
      const requestedTable = kiosk_table_no ?? table;
      const hasTable =
        ['string', 'number'].includes(typeof requestedTable) &&
        String(requestedTable).trim() !== '';
      if (
        staffOrder &&
        !['takeaway', 'pickup', 'delivery'].includes(requestedService) &&
        !hasTable &&
        !venue &&
        branchDoc?.captain_allow_unassigned !== true
      ) {
        return {
          status: false,
          message: 'Choose a table first.',
          data: { code: 'TABLE_REQUIRED' },
        };
      }

      if (
        staffOrder &&
        requestedService === 'dinein' &&
        branchDoc?.restaurant_require_guests === true &&
        (!Number.isInteger(Number(person_count)) ||
          Number(person_count) < 1 ||
          Number(person_count) > 1000)
      ) {
        return {
          status: false,
          message: 'Enter the number of guests.',
          data: { code: 'GUESTS_REQUIRED' },
        };
      }

      if (staffOrder && requestedService === 'room') {
        const scoped = await new (require('./settings.repository'))().resolveGroup('channels', {
          branchId: branchObjectId,
          licenseId: branchDoc.license,
        });
        if (scoped.status !== true)
          return {
            status: false,
            message: 'Room settings could not be loaded. Try again.',
            data: null,
          };
        venues = partnerVenues.normalizeVenues(scoped.data?.values?.partner_venues);
      }
      const servicePoint = partnerVenues.resolveServicePoint(
        { table: String(kiosk_table_no || table || '').trim(), venue, unit },
        venues
      );
      if (venue && !servicePoint.venue)
        return {
          status: false,
          message: 'Venue pricing is unavailable. Refresh the menu or contact the restaurant.',
          data: { state: 'pricing_rule_unavailable' },
        };
      const staffRoom = staffOrder && requestedService === 'room';
      if (
        staffRoom &&
        (!servicePoint.venue?.staff_orders_enabled ||
          !String(unit || '').trim() ||
          String(unit).trim().length > 40 ||
          Array.from(String(unit)).some((ch) => ch.charCodeAt(0) < 32) ||
          servicePoint.label.length > 200)
      )
        return {
          status: false,
          message: 'Choose an enabled venue and enter a room number (up to 40 characters).',
          data: { code: 'ROOM_REQUIRED' },
        };
      // Staff room menus use house prices; web venue markup remains a separate policy.
      if (staffRoom) servicePoint.venue = { ...servicePoint.venue, price_adjust_percent: 0 };
      /* Where the food actually goes, as the customer confirmed it. Null for
         the shop's own floor, which needs no address. */
      const deliverTo = partnerVenues.confirmDestination(servicePoint, destination || {});

      /*
       * ONE OPEN ORDER PER TABLE, unless this shop says otherwise.
       *
       * Owner: "basically two orders in single table not possible", and then
       * "by default one order per tabel... multiple order or only one order or
       * maximum number of order. keep the settings."
       *
       * Two orders on one table was first reported as a duplicate-order bug,
       * and the duplicate itself is fixed (a key on the order, a unique index
       * behind it). This is the different, deliberate case: a second order,
       * genuinely placed, on a table that already has one open. On most floors
       * that is a mistake - somebody chose the wrong table - and the cost of
       * finding out is a bill split in two at the end of the meal.
       *
       * Enforced HERE rather than on the handset because there is more than
       * one handset, and because two waiters can tap Send on the same table in
       * the same second. A client-side check is a courtesy; this is the rule.
       *
       * ADDING TO AN ORDER IS NOT PLACING ONE. This runs only on the path that
       * creates a new sale; editing an existing ticket goes elsewhere entirely
       * and is untouched, which is what makes a limit of 1 usable rather than
       * infuriating.
       */
      /*
       * AND ONLY WHERE THERE ARE TABLES.
       *
       * Owner: "table restriction and restaurant oriented stuff only when
       * restaurant enabled. otherwise treat that as normal retail shop."
       *
       * This asked whether a table NUMBER had arrived and never whether the
       * shop runs table service. A retail counter has no tables, but a
       * printed code can still carry a segment - a venue, a unit, a code
       * reused from a floor plan somebody abandoned - and the moment one did,
       * a hardware shop was refusing a customer's order with "Table 5 already
       * has an open order".
       *
       * The switch is the branch's own, read the way every other reader here
       * reads it: `table_options` is declared Boolean on the branch document,
       * so `=== true` is the honest comparison for this source. The tolerant
       * string reading in item.repository.js is for SETTINGS values, which are
       * a different shape from a different writer.
       */
      const runsTableService = branchDoc.table_options === true && !staffRoom;
      const openTableLimit = Number(branchDoc.table_order_limit ?? 1);
      const wantsTable = String(servicePoint.label || kiosk_table_no || table || '').trim();
      const seating = require('../services/seating-claims');
      const seatingScope = { branchId: branchObjectId, license: branchDoc.license };
      let seatingClaim = null;
      let seatingTable = null;
      if (data.seating_request_id) {
        if (!staffOrder || !runsTableService)
          throw new Error('Sign in to submit a seating request.');
        seatingClaim = await seating.forOrder(db, seatingScope, {
          request_id: data.seating_request_id,
          actor: kitchenActor().id,
          table: wantsTable,
          table_id: kiosk_table_id,
          guests: person_count,
        });
        if (seatingClaim.order_id) {
          const previous = await db.collection('sales').findOne({
            _id: new ObjectId(seatingClaim.order_id),
            branch_id: branchObjectId,
            license: branchDoc.license,
            seating_request_id: seatingClaim.id,
          });
          if (previous) return retryAnswer(previous);
        }
      }
      if (runsTableService && wantsTable) {
        const configuredTable = await db.collection('tableorder').findOne({
          branch_id: branchObjectId,
          license: branchDoc.license,
          tableorder_value: wantsTable,
        });
        seatingTable = configuredTable;
        if (
          configuredTable &&
          ['held', 'cleaning'].includes(
            require('../services/table-cleaning').state(configuredTable, branchDoc)
          )
        )
          return { status: false, message: 'This table is not available.', data: null };
        if (
          configuredTable &&
          !require('../utils/table-details').accommodates(
            seatingClaim || configuredTable,
            person_count || 1
          )
        )
          // This refusal precedes seating reservation and ticket insertion.
          // Never use this signal for a failed update or uncertain write.
          return {
            status: false,
            message: 'Choose a table with enough seats.',
            data:
              staffOrder && data.client?.app === 'desktop-kot-v2' && !seatingClaim && idempotencyKey
                ? {
                    state: 'table_capacity_exceeded',
                    capacity: require('../utils/table-details').view(configuredTable).max_capacity,
                  }
                : null,
          };
      }

      if (runsTableService && openTableLimit > 0 && wantsTable) {
        const openNow = await db.collection('sales').countDocuments({
          branch_id: branchObjectId,
          ...require('../helpers/floor-eligibility').tableOccupancy(),
          table_number: wantsTable,
        });
        if (openNow >= openTableLimit) {
          return {
            status: false,
            message:
              openTableLimit === 1
                ? `Table ${wantsTable} already has an open order. Add to it, or settle it first.`
                : `Table ${wantsTable} already has ${openNow} open orders, which is the most this shop allows.`,
            data: { table_number: wantsTable, open_orders: openNow, limit: openTableLimit },
          };
        }
      }

      const monetary = Money.policy(branchDoc);
      const round = (value) => Money.fromMinor(Money.toMinor(value, monetary), monetary);
      const orderLocal = moment().tz(onlineOrdering.normalizeTimeZone(branchDoc.time_zone));
      const orderDay = orderLocal.day();
      const orderMinutes = orderLocal.hours() * 60 + orderLocal.minutes();

      // Map items - use raw shape (no Mongoose ObjectId for item ref to avoid validation errors)
      const itemCollection = db.collection('items');
      if (!staffOrder && items.some((item) => item.held === true)) {
        return { status: false, message: 'Sign in to hold a course.', data: null };
      }
      const saleItems = [];
      orderLine.validate(items);
      for (const item of items) {
        /* Priced and checked in one place, shared with a line added to an
           order that has already gone. A refusal is returned as it stands. */
        const priced = await this._priceOnlineLine(item, {
          itemCollection,
          branchDoc,
          branchObjectId,
          servingPeriods,
          orderDay,
          orderMinutes,
          servicePoint,
          channel: staffOrder ? 'tableside' : 'online',
          captainPriceClient: staffOrder ? client : null,
        });
        if (priced.status === false) return priced;
        saleItems.push(priced.line);
      }

      const subtotal = round(
        saleItems.reduce((s, i) => s + round(i.item_subtotal ?? i.unit_price * i.quantity), 0)
      );
      const totalTax = round(saleItems.reduce((s, i) => s + i.tax_amount, 0));
      // Only an authenticated checkout may supply a manual discount. Public
      // coupon codes are priced independently against the shop's own offers.
      const manual = trustedCheckout === true ? (kiosk_discount_amount ?? 0) : 0;
      const amount =
        typeof manual === 'string' || typeof manual === 'number' ? Number(manual) : NaN;
      const orderTotal = round(saleItems.reduce((s, i) => s + i.total, 0));
      if (!Number.isFinite(amount) || amount < 0 || amount > orderTotal) {
        return {
          status: false,
          data: { state: 'invalid_discount' },
          message: 'Enter a discount between zero and the order total.',
        };
      }
      const discountAmt = round(amount);
      const itemDiscountTotal = round(
        saleItems.reduce((s, i) => s + Number(i.item_discount || 0), 0)
      );
      const foodTotal = round(orderTotal - discountAmt);

      /*
       * What this order owes on top of the food.
       *
       * Keyed by FULFILMENT, not by channel: a fee exists because somebody
       * drives the food somewhere, not because the order arrived through a
       * particular app. The same storefront serves a table (no fee), a
       * takeaway (a packing charge, maybe) and a hotel room (delivery).
       *
       * Checked here as well as on the page. A minimum order is a rule about
       * what the shop is willing to send out, and a stale tab or a direct POST
       * must not get past it.
       */
      const fulfilment = salesChannels.normalizeFulfilment(data.fulfilment || order || dine_type);
      const charge = salesChannels.chargesFor(fulfilment, foodTotal, shopCharges);
      if (!charge.allowed) {
        return {
          status: false,
          data: { state: 'below_minimum', minimum: charge.minimum },
          message: `Orders for this start at ${charge.minimum}.`,
        };
      }
      /*
       * THE COUPON, PRICED HERE AND NOWHERE ELSE.
       *
       * The customer's page sends the code it was given. What it is worth is
       * worked out from the shop's own coupon document, by the same service
       * the till uses - there is one definition of what a code is worth, and
       * this is a third door onto it rather than a third copy.
       *
       * AFTER the minimum-order check on purpose. A minimum is a rule about
       * what a shop is willing to send out, and a coupon must not be a way
       * around it: `charge` is computed on the food BEFORE any coupon, so a
       * 200 minimum still means 200 of food.
       *
       * AN UNKNOWN CODE REFUSES THE ORDER rather than quietly dropping the
       * discount. Somebody who typed a code, saw a price and pressed pay must
       * not be charged more than the number they agreed to. Silently ignoring
       * it is the one outcome nobody would forgive.
       */
      let couponDiscount = 0;
      let couponUsed = null;
      if (wantedCoupon) {
        // A guest has no till session. Use the licence of the resolved storefront.
        const said = await coupons.validate(
          wantedCoupon,
          { billTotal: foodTotal, branchId: branchObjectId },
          branchDoc.license || null
        );
        if (!said || said.valid !== true || !said.data) {
          if (idempotencyKey) {
            const saved = await previousOrder();
            if (saved) return retryAnswer(saved);
          }
          return {
            status: false,
            data: { state: 'coupon_refused', code: wantedCoupon },
            message: (said && said.message) || 'That code cannot be used on this order.',
          };
        }
        couponDiscount = round(Number(said.data.discount) || 0);
        couponUsed = said.data;
      }

      const deliveryFee = round(charge.fee);
      /* Never below zero, and never against the delivery fee: a coupon is an
         offer on the food, and a shop that ends up paying somebody to collect
         an order has been given a rule it did not write. */
      const afterCoupon = Math.max(0, round(foodTotal - couponDiscount));
      const roomCharge = staffRoom
        ? await require('../services/room-charge').create(
            db,
            servicePoint.venue,
            data.room_charge_accepted,
            Math.max(0, afterCoupon - totalTax),
            branchDoc,
            data.room_charge_quote
          )
        : null;
      const orderCharges = require('../services/parcel-charge').withParcelCharge(
        roomCharge ? [roomCharge] : [],
        fulfilment || dine_type,
        saleItems
      );
      const parcelAmount = orderCharges.find((c) => c.source === 'parcel')?.amount || 0;
      const roomChargeTotal = roomCharge ? roomCharge.amount + roomCharge.tax_amount : 0;
      const rounded = require('../services/sale-header').roundSaleTotal(
        round(afterCoupon + deliveryFee + roomChargeTotal + parcelAmount),
        branchDoc.roundOff,
        monetary.currencyDigits
      );
      const finalTotal = rounded.total;

      // A public basket must show the shop's current price before placing a coupon order.
      // The reference acknowledges a quote only. All amounts are recalculated on submission.
      if (reviewCoupon && couponUsed) {
        const quote = {
          total: finalTotal,
          saving: couponDiscount,
          currency: monetary.currency,
          digits: monetary.currencyDigits,
        };
        const reference = require('node:crypto')
          .createHash('sha256')
          .update(JSON.stringify([branchObjectId, requestDigest, couponUsed.couponId, quote]))
          .digest('hex');
        if (data.coupon_review !== reference) {
          return {
            status: false,
            message: 'Confirm your order total after the coupon.',
            data: { state: 'coupon_review', reference, ...quote },
          };
        }
      }

      /*
       * What the venue is owed, worked out once and stored on the order.
       *
       * On the FOOD, not on the delivery fee: the fee covers the restaurant's
       * own cost of carrying the food across the road, and paying a
       * commission on a cost is paying twice for the same trip.
       *
       * Stored rather than computed at report time, because the rate can
       * change: a hotel that renegotiates in March must not silently restate
       * what it was owed in February.
       */
      const venueCommission = partnerVenues.commissionFor(foodTotal, servicePoint.venue);
      const branchName = branchDoc.name || branchDoc.branch_name || '';

      const now = new Date();
      // Generate a human-readable sales_id for kiosk/QR orders using the
      // same branch-prefix + running-number logic as normal sales inserts.
      // If anything fails, fall back to SID+timestamp so the KOT log
      // still has a stable identifier.
      let salesId;
      try {
        salesId = await this.generateSalesIdForBranch(branchObjectId);
      } catch (e) {
        console.error(
          'Failed to generate sequential sales_id for an online order; using fallback SID timestamp:',
          e.message
        );
        salesId = `SID${now.getTime()}`;
      }

      // Seed initial changes array so multiKitchenPrintModel can detect
      // this brand-new KOT order and send it to the KOT printers.
      // This mirrors the structure used by updateOrder/cancel flows,
      // but marks every line as an "add" change.
      const changesItems = saleItems
        .map((si) => {
          const qty = Number(si.item_quantity || si.quantity || 0);
          const price = Number(si.unit_price || 0);
          const total = round(price * qty);
          return {
            item_id: String(si.item_id || ''),
            ...serviceLine.metadata(si),
            ...require('../utils/kitchen-amount').snapshot(si),
            item_name: String(si.item_name || ''),
            ...itemText.snapshot(si),
            item_quantity: qty,
            process: 'add',
            item_code: '',
            unit: 'qty',
            price,
            total,
            /* See the note at the cancel flow below: this list is what the
               kitchen ticket is printed from. */
            item_description: String(si.item_description || ''),
            /* And for the same reason: a level stored on the sale and absent
               from the change record never reaches the paper. */
            spice_level: spiceLevel.levelOf(si.spice_level),
          };
        })
        .filter((it) => it.item_id && it.item_quantity > 0);

      // Use raw MongoDB insert to bypass Mongoose schema validators
      /*
       * The method somebody intends to pay by, and whether they already have.
       *
       * Callers have always put a METHOD in `payment_status` - the captain app
       * sends "cash", the QR page sends "Upi" - so the two are separated here
       * rather than at every caller, which keeps handsets already in the field
       * working without an update.
       */
      const said = String(data.payment_status || '')
        .trim()
        .toLowerCase();
      const claimsPaid = said === 'paid' || said === 'completed';
      // This capability comes from the guarded controller, never the body.
      const paidUpFront = trustedCheckout === true && claimsPaid;
      const paymentMethod =
        data.payment_mode ||
        (said && !claimsPaid ? said.charAt(0).toUpperCase() + said.slice(1) : 'Cash');

      /*
       * HOW MANY THINGS ARE ON THIS SALE.
       *
       * The sales list read 0 items on an order that opened to show two. The
       * model sets `number_of_items` in a pre-save hook - but this writes
       * through the raw driver, and a raw insert runs no mongoose hooks at
       * all, so the field was simply never written for a captain or QR order.
       *
       * Computed the same way the hook does (the sum of the quantities, not
       * the number of lines), so a sale taken at a table and one taken at the
       * counter count the same way in the same list.
       */
      const numberOfItems = saleItems.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);

      /*
       * Did anybody say who this is for?
       *
       * A customer on the storefront types a number, and a delivery carries a
       * name and an address. A waiter at a table has neither, and the handset
       * used to invent a number so the field was not empty - which printed on
       * a bill and sits in the phone column of every report.
       *
       * A number that cannot be dialled is nobody's: a placeholder is written
       * as one repeated digit, and no real subscriber number is under 7 digits
       * or over 15. Judged here the same way the printed bill judges it, so a
       * sale and its receipt cannot disagree about whether a guest is known.
       */
      const saidPhone = isDialable(customerMobile);
      const saidName = String(customer_name || '').trim().length > 0;
      const anonymous = !saidPhone && !saidName;
      const walkIn = anonymous ? await this._walkInCustomer(db, branchDoc) : { id: null, name: '' };

      const salesCollection = db.collection('sales');
      const clientRecord = this._clientFacts(client);
      /*
       * The estimate, from what this shop has actually told us: the slowest
       * dish on this order, plus what the queue was adding when it arrived.
       *
       * Non-fatal on purpose, like every other read in this method that is
       * not the order itself. An order that saves without an estimate is an
       * order; one that fails to save because a count timed out is a customer
       * standing in a hotel room with no dinner.
       */
      let readyMinutes = 0;
      try {
        let queueMinutes = 0;
        if (branchDoc.table_options === true) {
          const tableCount = await db
            .collection('tableorder')
            .countDocuments(
              branchDoc.license
                ? { branch_id: branchObjectId, license: branchDoc.license }
                : { branch_id: branchObjectId }
            );
          const openFilter = {
            sale_process: { $regex: 'KOT', $options: 'i' },
            payment_status: 'Unpaid',
            bill_printed_at: { $in: [null, undefined] },
            branch_id: branchObjectId,
          };
          if (branchDoc.license) openFilter.license = branchDoc.license;
          queueMinutes = kitchenLoad({
            tableService: true,
            open: await salesCollection.countDocuments(openFilter),
            capacity: tableCount,
            round: typicalRound(saleItems.map((line) => line.prep_minutes)),
          }).extra_minutes;
        }
        readyMinutes = readyBy.cookingMinutes({ lines: saleItems, queueMinutes });
      } catch (e) {
        console.warn('[online order] could not estimate the wait:', e.message);
      }

      // Generate token ID
      const isTakeaway =
        String(dine_type || order || '')
          .toLowerCase()
          .replace(/[\s_-]/g, '') === 'takeaway';
      const takeawayNumber = isTakeaway
        ? await require('../services/takeaway-number').allocate(
            db,
            { branchId: branchObjectId, license: branchDoc.license },
            data.takeaway_request_id || idempotencyKey || crypto.randomUUID(),
            idempotencyKey || crypto.randomUUID()
          )
        : null;
      const tokenId = takeawayNumber
        ? String(takeawayNumber)
        : String(clientTokenId || Math.floor(Math.random() * 900) + 100);

      let selectedCustomer = null;
      if (staffOrder && data.customer_id) {
        if (!ObjectId.isValid(String(data.customer_id))) throw new Error('Choose a customer.');
        const person = await db.collection('customers').findOne({
          _id: new ObjectId(String(data.customer_id)),
          branch_id: branchObjectId,
          license: branchDoc.license,
        });
        if (!person) throw new Error('Customer not found in this branch.');
        selectedCustomer = {
          customer_id: person._id,
          customer_name: String(person.name || ''),
          customer_phone: String(person.phone || ''),
          customer_address: String(person.address || ''),
        };
      }
      const saleDocument = {
        /* What makes a resend safe. Absent on orders taken before this
           shipped, which is why the lookup above is skipped without one. */
        ...(idempotencyKey ? { idempotency_key: String(idempotencyKey) } : {}),
        branch: branchObjectId,
        branch_id: branchObjectId,
        branch_name: branchName,
        license: branchDoc.license || BaseModel.license,
        sales_id: salesId,
        kitchen_required: true,
        floor_lifecycle: true,
        sale_process: 'KOT',
        /*
         * A KOT IS NOT PAID. It is a ticket for a kitchen.
         *
         * Owner: "Until customer pays it will not become paid. First captain
         * orders, it goes to print to kitchen and service department. Once
         * service complete reception will take bill print. Even that time bill
         * is not paid. After giving to customer, customer pays with cash or
         * preferred method in his table. After paid now user able to take the
         * bill."
         *
         * What was here wrote the CALLER'S PAYMENT METHOD into the status
         * field and defaulted the rest to "Paid". The captain app sends
         * `payment_status: "cash"` and the QR page sends "Upi" - both of them
         * methods - so every table order has been stored with a payment_status
         * of "cash" or "Upi" for the whole life of the feature.
         *
         * Two things fell out of that, and both were reported together:
         *
         *   The table never appeared on the handset's home screen.
         *   getTablesWithActiveOrders looks for payment_status 'Unpaid', and
         *   "cash" is not that, so a waiter took an order and the floor showed
         *   nothing. It has never worked for a captain order.
         *
         *   And the sale read as settled the moment it was taken, so a bill
         *   could be closed before anybody had handed over money.
         *
         * So the value is read as what it is - a method - and the status is
         * Unpaid unless the caller explicitly says otherwise. A genuinely
         * prepaid order sends 'paid' or 'completed' and still lands as Paid.
         */
        payment_status: paidUpFront ? 'Paid' : 'Unpaid',
        payment_mode: paymentMethod,
        /* The hook that normally writes this does not run on a raw insert. */
        number_of_items: numberOfItems,
        /*
         * The customer's own device, through the shop's own storefront.
         *
         * `order` carries what the page asked for - dine in, takeaway - and
         * that is the FULFILMENT, not the channel: a QR code at a table and
         * the same page from somebody's sofa are one channel with two
         * answers to "how does this reach them". `sale_method` is still
         * written, in step, by describeSale.
         */
        /*
         * WHOSE DEVICE THIS WAS, and it is not always the customer's.
         *
         * This said ONLINE for every order that came through here, and two
         * different devices come through here: a customer's own phone on the
         * shop's storefront, and a waiter's captain handset. So a waiter's
         * order was recorded as a customer's, and once the source started
         * printing on the paper it said so out loud - the owner sent back a
         * kitchen ticket reading "From: Customer phone" for an order he had
         * just placed on the handset himself.
         *
         * It was invisible until then, which is the point worth keeping: the
         * field was wrong for as long as it existed and nothing showed it.
         * Reports by channel, every one of them, were wrong in the same way.
         *
         * The route knows. /sales/qrOrder is behind protectOrKioskKey, so a
         * signed-in user there is staff on a handset; the customer storefront
         * is anonymous. Read from the request, never from the body.
         */
        ...salesChannels.describeSale({
          channel: staffOrder ? salesChannels.CHANNEL.TABLESIDE : salesChannels.CHANNEL.ONLINE,
          fulfilment,
          sale_method,
        }),
        dine_type: dine_type || 'Dine-in',
        /* The service point, in the words the kitchen and the driver read.
           A hotel room says the hotel and the room; the shop's own table says
           the table, exactly as it always did. */
        table_number: servicePoint.label || kiosk_table_no || '',
        table_id: staffRoom ? '' : kiosk_table_id || '',
        venue: deliverTo,
        ...(orderCharges.length ? { charges: orderCharges } : {}),
        venue_commission: venueCommission,
        delivery_fee: deliveryFee,
        person_count: person_count || 0,
        items: saleItems,
        subtotal,
        total: finalTotal,
        sales_total: finalTotal,
        round_off: rounded.roundOff,
        sales_round_off: rounded.roundOff,
        sales_sub_total: subtotal,
        tax: totalTax + (roomCharge?.tax_amount || 0),
        discount: round(itemDiscountTotal + discountAmt + couponDiscount),
        extra_discount: discountAmt,
        /*
         * What the coupon took off, and which coupon. Stored rather than
         * recomputed: the offer can be edited or withdrawn tomorrow, and a
         * bill has to keep saying what this customer was actually charged.
         */
        coupon_code: couponUsed ? String(couponUsed.code || '') : '',
        coupon_id: couponUsed ? couponUsed.couponId : null,
        ...(couponUsed?.singleUseCoupon ? { single_use_coupon: couponUsed.singleUseCoupon } : {}),
        coupon_discount: couponDiscount,
        ...(requestDigest
          ? {
              coupon_request_digest: requestDigest,
              coupon_discount_value: couponDiscount,
              coupon_pricing: CouponService.allocation(
                saleItems,
                couponDiscount,
                monetary,
                Math.min(finalTotal, Math.max(0, afterCoupon + rounded.roundOff))
              ),
              money: monetary,
              coupon_round_off: branchDoc.roundOff,
            }
          : {}),
        extra_discount_type: 'price',
        discount_description: trustedCheckout === true ? kiosk_discount_description || '' : '',
        customer_phone: customerMobile || '',
        /* For a delivery: who, and where. */
        customer_name: String(customer_name || '')
          .trim()
          .slice(0, 80),
        customer_address: String(customer_address || '')
          .trim()
          .slice(0, 300),
        /*
         * WHO THIS IS FOR, when nobody said.
         *
         * AFTER the three lines above on purpose: a later key wins in an
         * object literal, and this must be able to replace the blank name they
         * write. A guest who gave a name or a number keeps it - `anonymous` is
         * false and nothing here applies.
         */
        ...(anonymous
          ? { customer_id: walkIn.id, customer_name: walkIn.name, customer_phone: '' }
          : {}),
        ...(selectedCustomer || {}),
        /* "null" is what a page stores when it stores nothing, and it was
           reaching tickets as a note. */
        notes: note && String(note) !== 'null' ? String(note).trim().slice(0, 300) : '',
        order: order || '',
        date: now,
        created_date: now,
        updated_date: now,
        transaction_id: transactionId || '',
        token_id: tokenId,
        ...(takeawayNumber ? { takeaway_number: takeawayNumber } : {}),
        /* The device this came from; see the note beside `client` above.
           Worked out once: calling twice would stamp two different times. */
        ...(clientRecord ? { client: clientRecord } : {}),
        ...(paperOrder ? { paper_order: paperOrder } : {}),
        // Initial change log entry for KOT printing
        kitchen_actor: staffOrder ? kitchenActor() : null,
        changes: changesItems.length
          ? [
              {
                timestamp: now,
                items: changesItems,
                kitchen_actor: staffOrder ? kitchenActor() : null,
              },
            ]
          : [],
        /*
         * HOW LONG THE KITCHEN SHOULD TAKE, worked out once and kept.
         *
         * A customer places an order, gets a token and hears nothing; on every
         * food app they have used, the next thing they see is a time. Nothing
         * here knows when food is actually FINISHED - no cook marks a ticket
         * done - so this is an estimate from the shop's own numbers and is
         * offered as one: the slowest dish on the order, plus whatever the
         * queue was when it arrived.
         *
         * Frozen at this moment rather than recomputed on every refresh: a
         * promise that moves while somebody watches it is worse than one that
         * is a little wrong. 0 means the shop has stated no prep times and the
         * page says nothing at all. See utils/ready-by.js.
         */
        ready_minutes: readyMinutes,
      };
      saleDocument.receipt_quote = require('../helpers/receipt-quote').select(
        branchDoc?.receipt_designs?.quoteFooter,
        saleDocument.sales_id
      );

      /* A number taken a moment ago is taken again, not handed to the
         customer as a database error. */
      let insertResult;
      // Enabled by the server dispatcher for configured tables. Old handsets
      // need no new seating field to participate.
      if (!seatingClaim && seatingProtocol && seatingTable) {
        if (!staffOrder && !idempotencyKey) throw new Error('An order request ID is required.');
        const requestKey =
          (staffOrder ? 'order-' : 'customer-') +
          crypto
            .createHash('sha256')
            .update(String(idempotencyKey || crypto.randomUUID()))
            .digest('hex')
            .slice(0, 40);
        const actorId = staffOrder ? kitchenActor().id : requestKey;
        if (!actorId) throw new Error('Sign in to reserve a table.');
        seatingClaim = await seating.reserve(db, seatingScope, {
          request_id: requestKey,
          actor: actorId,
          table_ids: [String(seatingTable._id)],
          primary_id: String(seatingTable._id),
          guests: Number(person_count) || 1,
        });
      }
      if (seatingClaim) {
        const previous = await seating.prepareOrder(db, seatingScope, seatingClaim, saleDocument);
        if (previous) return retryAnswer(previous);
      }
      try {
        const insert = (session) =>
          this.insertSaleWithFreshNumber(salesCollection, saleDocument, branchObjectId, {
            ...(session ? { session, attempts: 1 } : {}),
            quotePolicy: branchDoc?.receipt_designs?.quoteFooter,
          });
        insertResult = couponUsed
          ? await coupons.commitOrder(db, saleDocument, couponUsed, foodTotal, insert)
          : await insert();
      } catch (error) {
        if (seatingClaim && error.code === 11000) {
          const previous = await salesCollection.findOne({
            _id: saleDocument._id,
            branch_id: branchObjectId,
            license: branchDoc.license,
            seating_request_id: seatingClaim.id,
          });
          if (previous) return retryAnswer(previous);
        }
        /*
         * TWO TAPS AT THE SAME INSTANT.
         *
         * The lookup above is a read followed by a write, so two copies of one
         * order can both read "nothing there" and both insert. That is not
         * theory: a waiter double-tapped Send on table 5 and the floor came
         * back showing the table twice, with cancelling one cancelling both.
         *
         * The unique index is what actually decides it. Whichever insert lands
         * second is refused by the database, and rather than surfacing that as
         * a failure to the handset - which would make the waiter send a third
         * time - the order the winner wrote is handed back as though this
         * request had created it. Same answer, one order.
         */
        if (idempotencyKey && (couponUsed || this.isDuplicateIdempotencyError(error))) {
          const winner = await previousOrder();
          if (winner) return retryAnswer(winner);
        }
        if (couponUsed) {
          return {
            status: false,
            data: { state: 'coupon_refused', code: wantedCoupon },
            message: 'Coupon checkout could not be confirmed. Review your order before retrying.',
          };
        }
        throw error;
      }
      salesId = saleDocument.sales_id;

      const insertedId = insertResult.insertedId.toString();

      /*
       * The kitchen is told only if this shop lets orders through on their own.
       *
       * The order is SAVED either way. Approval gates the ticket, not the
       * record: refusing to save would lose a customer's order on a network
       * they cannot see and cannot retry into, where holding it means the worst
       * case is a wait and a queue somebody can act on.
       *
       * A ticket printed is food started and food started is money spent, which
       * is why a shop taking orders from a hotel across the road wants to look
       * first - is the kitchen still open, is that dish really on, is this a
       * prank at 2am.
       */
      const arrival = orderApproval.decideOnArrival(approvalSetting);

      await salesCollection.updateOne(
        { _id: insertResult.insertedId },
        { $set: { order_state: arrival.state, order_state_at: new Date() } }
      );

      if (arrival.printKitchenTicket) {
        /* The printer is in this process. Tell it now rather than letting it
           find this ticket on its next poll - a kitchen ticket that arrives
           after the customer does is the whole reason this is event driven. */
        notifyKotReady({ branchId: String(branchObjectId), saleId: insertedId, reason: 'created' });
      }

      /*
       * And make a noise, either way.
       *
       * Auto-approved is a short chime: the ticket is already printing, so this
       * only has to tell whoever is at the till that it happened. Waiting is an
       * alarm, because nobody is watching a screen they have no reason to be
       * watching - the owner's words were "looking at another page, or watching
       * a movie".
       */
      notifyOrderAttention({
        branchId: String(branchObjectId),
        saleId: insertedId,
        alert: arrival.alert,
        state: arrival.state,
        total: finalTotal,
        ticket: {
          table: saleDocument.table_number || '',
          items: (saleDocument.items || []).filter((item) => !item.held),
        },
      });

      return {
        status: true,
        message: 'Order placed successfully',
        data: {
          tokenId,
          sale_id: insertedId,
          /* How it travels and where, so the receipt can say which table and
             name the fee for the way chosen (delivery_fee is already here). */
          fulfilment,
          table_number: servicePoint.label || kiosk_table_no || table || '',
          sales_id: salesId,
          branch_name: branchName,
          items: saleItems,
          subtotal,
          discount: saleDocument.discount,
          tax: totalTax + (roomCharge?.tax_amount || 0),
          ...(orderCharges.length ? { charges: orderCharges } : {}),
          delivery_fee: deliveryFee,
          total: finalTotal,
          /* Echoed back so the confirmation screen can say "we will bring it
             to Royal Club Hotel, Room 123" rather than repeating what the
             customer typed and hoping it was recorded. */
          deliver_to: deliverTo,
          /* What was actually written, not what was asked for. The receipt
             screen said "Paid" on an order nobody had paid for. */
          payment_status: paidUpFront ? 'Paid' : 'Unpaid',
          payment_mode: paymentMethod,
        },
      };
    } catch (error) {
      console.error('Error in createOnlineOrder:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /**
   * What this shop owes its venues and its aggregators, over a date range.
   *
   * THE REPORT THAT MAKES A TIE-UP POSSIBLE.
   *
   * A restaurant with nine tables agrees a deal with the hotel across the road
   * and, at the end of the month, somebody has to work out what is owed. Doing
   * that from a sales list is an evening of arithmetic and a disagreement; the
   * hotel has its own number, and neither side can check the other's.
   *
   * Grouped by venue AND by partner, because a shop can owe both on the same
   * day: a hotel takes a cut of the orders from its rooms, an aggregator takes
   * a cut of the ones from its app, and they are unrelated deals.
   *
   * READS THE STORED COMMISSION, never recomputes it. The rate was agreed when
   * the order was placed; a hotel that renegotiates in March must not restate
   * what it was owed in February, and a report that recalculates would do
   * exactly that, silently, with no way to notice.
   */
  async commissionReport(value = {}) {
    try {
      const baseModel = new BaseModel('sales');
      const zone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const period = require('../helpers/daily-report-period').dailyReportPeriod(
        { starting_date: value.starting_date, ending_date: value.ending_date },
        zone
      );

      const branchIds = [];
      if (Array.isArray(value.branchid)) {
        value.branchid.forEach((id) => {
          if (id && mongoose.Types.ObjectId.isValid(String(id))) {
            branchIds.push(new mongoose.Types.ObjectId(String(id)));
          }
        });
      }

      const range = {
        ...reportableSales(),
        date: { $gte: period.start, $lt: period.end },
        license: BaseModel.license,
      };
      if (branchIds.length) range.branch_id = { $in: branchIds };

      const collection = await baseModel.getCollection('sales');

      /* One row per venue: what its guests spent, and what the shop owes. */
      const venues = await collection
        .aggregate([
          { $match: { ...range, 'venue.venue_code': { $exists: true, $ne: '' } } },
          {
            $group: {
              _id: '$venue.venue_code',
              name: { $first: '$venue.venue_name' },
              orders: { $sum: 1 },
              sales: { $sum: { $toDouble: { $ifNull: ['$total', 0] } } },
              commission: { $sum: { $toDouble: { $ifNull: ['$venue_commission', 0] } } },
            },
          },
          { $sort: { commission: -1 } },
        ])
        .toArray();

      /* And one per aggregator, from the commission the sale recorded when it
         was made. */
      const partners = await collection
        .aggregate([
          { $match: { ...range, channel_partner: { $nin: [null, ''] } } },
          {
            $group: {
              _id: '$channel_partner',
              orders: { $sum: 1 },
              feesPending: {
                $sum: { $cond: [{ $eq: ['$external_sale.feeStatus', 'unknown'] }, 1, 0] },
              },
              sales: { $sum: { $toDouble: { $ifNull: ['$total', 0] } } },
              commission: { $sum: { $toDouble: { $ifNull: ['$channel_commission', 0] } } },
            },
          },
          { $sort: { commission: -1 } },
        ])
        .toArray();

      const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
      const shape = (rows, kind) =>
        rows.map((row) => ({
          kind,
          code: String(row._id || ''),
          name: row.name || String(row._id || ''),
          orders: Number(row.orders) || 0,
          sales: money(row.sales),
          feesPending: Number(row.feesPending) || 0,
          commission: row.feesPending ? null : money(row.commission),
          /* What the shop actually keeps. The number the report exists for:
             a month that looks like 90,000 of sales through partners is
             67,500 once their cut is out, and a shop planning on the first
             figure is planning on money it never had. */
          net: row.feesPending
            ? null
            : money((Number(row.sales) || 0) - (Number(row.commission) || 0)),
        }));

      const rows = [...shape(venues, 'venue'), ...shape(partners, 'partner')];

      return {
        status: true,
        message: 'OK',
        data: {
          rows,
          totals: {
            orders: rows.reduce((sum, r) => sum + r.orders, 0),
            sales: money(rows.reduce((sum, r) => sum + r.sales, 0)),
            feesPending: rows.reduce((sum, r) => sum + r.feesPending, 0),
            commission: rows.some((r) => r.feesPending)
              ? null
              : money(rows.reduce((sum, r) => sum + r.commission, 0)),
            net: rows.some((r) => r.feesPending)
              ? null
              : money(rows.reduce((sum, r) => sum + r.net, 0)),
          },
        },
      };
    } catch (error) {
      console.error('Error in commissionReport:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /*
   * A TABLE ASKING SOMEBODY TO COME OVER.
   *
   * Owner: "example he is in table 7 and wants to call waiter or captain...
   * coz everytime its annoying people see waiters to turn back."
   *
   * Its own collection rather than a field on a sale, because a call is not
   * about an order. A table calls before it has ordered, after it has eaten,
   * and on an evening when it orders nothing at all - and hanging it off a
   * sale would mean the one case that matters most, a table nobody has
   * reached yet, has nothing to hang it on.
   *
   * ONE OPEN CALL PER TABLE. A customer who taps three times has asked once
   * and doubted the button; three cards would be three jobs nobody needs.
   * Answering the second tap with the first call is the honest reply, and it
   * is also what they wanted to know: yes, it went.
   */
  async callTheWaiter({ branch, table, client } = {}) {
    const wanted = waiterCall.tableOf(table);
    if (!wanted) return { status: false, message: 'no_table', data: null };

    const db = await BaseModel.getDb();

    /*
     * The store ADDRESS from the path, resolved the same way an order from
     * the same page is. Never a branch id from the body: a caller naming one
     * shop in the URL and another in the payload leaves two readers to
     * disagree about which one they meant.
     */
    const selector = ObjectId.isValid(String(branch))
      ? { $or: [{ _id: new ObjectId(String(branch)) }, { 'online_ordering.store_id': branch }] }
      : { 'online_ordering.store_id': branch };
    if (BaseModel.license) selector.license = BaseModel.license;
    const branchDoc = await db.collection('branches').findOne(selector);
    if (!branchDoc) return { status: false, message: 'not_found', data: null };

    /*
     * Only where a shop actually runs table service. A takeaway counter has
     * no waiters walking a floor, and a call there would sit in a queue
     * nobody is looking at for a person who is not coming.
     */
    if (branchDoc.table_options !== true) {
      return { status: false, message: 'no_table_service', data: null };
    }

    const calls = db.collection('waitercalls');
    const branchObjectId = branchDoc._id;
    const branchId = branchDoc._id;

    const standing = await calls
      .find({ branch_id: branchObjectId, seen_at: { $in: [null, undefined] } })
      .limit(50)
      .toArray();
    if (waiterCall.alreadyCalling(standing, wanted)) {
      return { status: true, message: 'already_calling', data: { table: wanted, again: true } };
    }

    const at = new Date();
    const record = {
      branch_id: branchObjectId,
      table_number: wanted,
      called_at: at,
      seen_at: null,
      /*
       * THE ROW MUST CARRY ITS DATE OR IT NEVER LEAVES THIS DATABASE.
       *
       * This is a native insert, so nothing stamps it. The sync agent finds
       * work with { updated_date: { $exists: true } } and the gateway sends
       * a till only rows whose updated_date moved. A call written without one
       * sits in the cloud for ever, and the person at the table keeps
       * waving. Same trap as the settings save (#838).
       */
      created_date: at,
      updated_date: at,
      /* What the device was, for a shop wondering later where a run of calls
         came from. Never anything that identifies the person. */
      client: client && typeof client === 'object' ? client : null,
    };
    if (BaseModel.license) record.license = BaseModel.license;
    const written = await calls.insertOne(record);

    /*
     * The same alarm an order waiting for approval raises. A call is exactly
     * that kind of thing: nobody is watching a screen they have no reason to
     * watch, and a person is sitting at a table waiting.
     */
    notifyOrderAttention({
      branchId: String(branchId || ''),
      saleId: String(written.insertedId),
      alert: 'waiting',
    });

    return { status: true, message: 'Calling', data: { table: wanted, again: false } };
  }

  /** The calls still wanting somebody, oldest first. See utils/waiter-call.js. */
  async openWaiterCalls({ branchId } = {}) {
    try {
      const db = await BaseModel.getDb();
      const filter = { seen_at: { $in: [null, undefined] } };
      /*
       * A branch when the caller has one - the queue always does. The till
       * asking on its own behalf after a sync pull has none and wants every
       * branch this installation serves; `{ branch_id: undefined }` would have
       * matched nothing and rung for nobody.
       */
      if (branchId !== undefined && branchId !== null && String(branchId) !== '') {
        filter.branch_id = ObjectId.isValid(String(branchId))
          ? new ObjectId(String(branchId))
          : branchId;
      }
      if (BaseModel.license) filter.license = BaseModel.license;

      const rows = await db
        .collection('waitercalls')
        .find(filter)
        .sort({ called_at: 1 })
        .limit(50)
        .toArray();

      /* The window is applied HERE rather than in the query so one rule about
         what "open" means lives in one file, and a stale row still gets
         cleared by the next acknowledgement rather than lingering invisibly. */
      const open = rows.filter((row) => waiterCall.stillOpen(row));

      /*
       * AND ONE THAT AGED OUT STOPS THE ALARM TOO.
       *
       * A call raises the repeating alarm, and that alarm runs until something
       * says the thing was dealt with. A call nobody ever answered drops out
       * of the window at twenty minutes and stops being drawn on every screen
       * - so without this the till goes on escalating about something no
       * screen can show and nobody can answer. An alarm that cannot be
       * answered is exactly the kind that teaches people to ignore alarms.
       *
       * Said from here because this is what the till and the handset both
       * poll, so the silence arrives wherever somebody is actually watching.
       */
      rows
        .filter((row) => !waiterCall.stillOpen(row))
        .forEach((row) => {
          notifyOrderResolved({
            branchId: String(branchId || ''),
            saleId: String(row._id),
            state: 'unanswered',
          });
        });

      return open.map((row) => ({
        call_id: String(row._id),
        branch_id: String(row.branch_id || ''),
        table_number: String(row.table_number || ''),
        called_at: row.called_at || null,
      }));
    } catch (e) {
      /* A queue that cannot be read must not take the orders down with it. */
      console.warn('[waiter calls] could not be read:', e.message);
      return [];
    }
  }

  /**
   * Somebody is going.
   *
   * There is nothing to refuse here - a table wants a person, and the only
   * answer is that one is coming - so this marks it seen rather than asking
   * for a decision. Same shape as acknowledging an order the customer already
   * cancelled: one button, and it says what it does.
   */
  async seeWaiterCall({ branchId, callId } = {}) {
    if (!ObjectId.isValid(String(callId))) {
      return { status: false, message: 'not_found', data: null };
    }
    const db = await BaseModel.getDb();
    const filter = { _id: new ObjectId(String(callId)) };
    if (ObjectId.isValid(String(branchId))) filter.branch_id = new ObjectId(String(branchId));
    if (BaseModel.license) filter.license = BaseModel.license;

    const done = await db.collection('waitercalls').updateOne(filter, {
      /* updated_date moves too, or the cloud never learns the call was
         answered and the ordering page keeps saying "already calling". */
      $set: {
        seen_at: new Date(),
        seen_by: BaseModel.loggedUserName || '',
        updated_date: new Date(),
      },
    });
    if (!done.matchedCount) return { status: false, message: 'not_found', data: null };

    /*
     * AND THE ALARM STOPS.
     *
     * A call raises the same repeating alarm an order waiting for approval
     * raises, and until now NOTHING could ever stop it: the only thing that
     * announced a resolution was the sweeper that decides unanswered orders,
     * and a call does not live in the sales collection. So a table called
     * once and the desktop till escalated about it for the rest of the day,
     * long after the waiter had walked over.
     *
     * Said from the server rather than from the page that pressed the button,
     * because the person who answers is usually holding the handset and the
     * till making the noise never hears from it.
     */
    notifyOrderResolved({
      branchId: String(branchId || ''),
      saleId: String(callId),
      state: 'seen',
    });

    return { status: true, message: 'On the way', data: { call_id: String(callId) } };
  }

  /**
   * Orders waiting for somebody to say yes.
   *
   * The queue behind the alarm. A shop in manual mode holds every incoming
   * online order until a person accepts it, and this is the only place those
   * orders are visible - the kitchen has not been told, so a ticket never
   * printed and the sales list is not where anybody would look.
   *
   * Newest LAST, deliberately. A queue is worked from the top, and the person
   * who has been waiting longest should be served first.
   */
  async pendingOnlineOrders({ branchId } = {}) {
    try {
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      /*
       * Three things need somebody: an order waiting to be accepted, one
       * whose customer has asked to call it off after the window closed, and
       * one whose customer has asked for it to be CHANGED after it closed.
       * They belong in the same queue because they are the same job - a
       * person deciding - and a second screen is a screen nobody opens.
       */
      const filter = {
        $or: [
          { order_state: orderApproval.ORDER_STATE.PENDING },
          { cancel_requested: true, sale_process: 'KOT' },
          { 'change_requested.at': { $exists: true }, sale_process: 'KOT' },
          /*
           * AND ONE THE CUSTOMER HAS ALREADY CALLED OFF, until somebody has
           * seen it. Nothing here waits on a decision - it is cancelled - but
           * a ticket printed and a kitchen may be working on it, so the shop
           * has to be told rather than left to notice. Cleared by
           * acknowledging it.
           */
          { cancel_seen: false, customer_cancelled_at: { $exists: true } },
        ],
        ...activeTenantFilter(),
      };
      const branch = branchId || BaseModel.currentBranch;
      if (branch && ObjectId.isValid(String(branch))) {
        filter.branch_id = new ObjectId(String(branch));
      }

      const rows = await salesCollection
        .find(filter, {
          projection: {
            _id: 1,
            sales_id: 1,
            token_id: 1,
            table_number: 1,
            venue: 1,
            items: 1,
            total: 1,
            delivery_fee: 1,
            notes: 1,
            customer_phone: 1,
            /* Who a delivery goes to and where, and how many at the table. */
            customer_name: 1,
            customer_address: 1,
            person_count: 1,
            fulfilment: 1,
            created_date: 1,
            order_state_at: 1,
            cancel_requested: 1,
            cancel_requested_at: 1,
            change_requested: 1,
            /* Already off, and not yet seen by anybody here. */
            customer_cancelled_at: 1,
            cancel_seen: 1,
            sale_process: 1,
          },
        })
        .sort({ created_date: 1 })
        .limit(100)
        .toArray();

      /*
       * The calls ride along in their own key rather than mixed into `data`.
       *
       * A staff screen that has not been taught the word yet reads `data` and
       * is unaffected; one that has reads `calls`. Merging them into the order
       * list would have an older handset draw a table's call as a NEW ORDER,
       * with an accept button that means nothing - a regression shipped to a
       * client by a change on the server, which is the worst kind.
       */
      const calls = await this.openWaiterCalls({ branchId: branch });

      return {
        status: true,
        message: 'OK',
        calls,
        data: rows.map((row) => ({
          sale_id: String(row._id),
          sales_id: row.sales_id || '',
          token_id: row.token_id || '',
          /* The customer has asked for this one to be called off; the shop
             decides, with the same two buttons. */
          cancel_requested: row.cancel_requested === true,
          cancel_requested_at: row.cancel_requested_at || null,
          /* What the customer has asked to have changed, in dish names and
             quantities, so the person deciding can read it at a glance. */
          change_requested:
            row.change_requested && Array.isArray(row.change_requested.items)
              ? { items: row.change_requested.items, at: row.change_requested.at || null }
              : null,
          /* Where it is going, in the words a person reads: a table number, or
             the hotel and the room. */
          destination: (row.venue && row.venue.label) || row.table_number || '',
          venue_name: (row.venue && row.venue.venue_name) || '',
          delivery_note: (row.venue && row.venue.delivery_note) || '',
          fulfilment: row.fulfilment || '',
          items: (row.items || []).map((item) => ({
            name: item.item_name || item.name || '',
            quantity: Number(item.item_quantity || item.quantity || 0),
            /* "Less spicy": what the customer typed for this line. It was
               on the sale and printed on the ticket, and never shown to the
               person deciding whether to accept the order. */
            note: item.item_description || '',
            /*
             * And how hot they asked for it, for the same reason. This is the
             * screen where an order is refused, and "we cannot make that one
             * mild" is a reason to refuse it - which nobody can act on if the
             * request is only visible on the paper in the kitchen.
             */
            spice: spiceLevel.levelOf(item.spice_level),
          })),
          total: Number(row.total) || 0,
          delivery_fee: Number(row.delivery_fee) || 0,
          note: row.notes || '',
          /*
           * A NUMBER NOBODY CAN RING IS NOT INFORMATION.
           *
           * Owner's screenshot of this queue: a row reading "+91null". The
           * customer pages cannot write that any more - the read that built
           * it now refuses the word - but orders taken before that fix still
           * carry it, and a device we do not control could send one tomorrow.
           *
           * The bill already answers this, and answers it the right way:
           * isDialable asks "could this be dialled" rather than "is this
           * Indian", so it is right for Puducherry and for anywhere else.
           * The queue was simply not asking. Printing a number nobody can
           * ring is worse than printing nothing, because it looks like
           * information - and on this screen somebody may try to ring it.
           */
          customer_phone: isDialable(row.customer_phone) ? String(row.customer_phone) : '',
          customer_name: row.customer_name || '',
          customer_address: row.customer_address || '',
          person_count: Number(row.person_count) || 0,
          placed_at: row.created_date || row.order_state_at || null,
        })),
      };
    } catch (error) {
      console.error('Error in pendingOnlineOrders:', error);
      return { status: false, message: error.message, data: [] };
    }
  }

  /**
   * Accepting or turning away an order that was held.
   *
   * The kitchen is told exactly once, on the move from pending to accepted.
   * utils/order-approval decides whether the move is legal and whether it
   * prints, so a double-tap on a slow screen cannot produce two tickets - and
   * two tickets for one order is two lots of food.
   */
  async decideOnOrder({ saleId, decision, reason, by } = {}) {
    try {
      if (!saleId || !ObjectId.isValid(String(saleId))) {
        return { status: false, message: 'Enter must correct order id', data: null };
      }

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');
      const _id = new ObjectId(String(saleId));
      /* The tenant is server context, not a query supplied by the customer.
         Keep it literal when this raw Mongo collection is used so an object
         can never turn into an operator. */
      const tenantFilter = {
        ...(BaseModel.license ? { license: { $eq: BaseModel.license } } : {}),
        ...(BaseModel.currentBranch ? { branch_id: { $eq: BaseModel.currentBranch } } : {}),
      };

      const sale = await salesCollection.findOne(
        { _id: { $eq: _id }, ...tenantFilter },
        {
          projection: {
            order_state: 1,
            branch_id: 1,
            /* Enough to cancel it here, where the customer has asked for
               that: the lines go to the kitchen as cancellations. */
            cancel_requested: 1,
            /* And enough to APPLY what they asked to have changed, which is
               the same job through changeCustomerOrderItems. */
            change_requested: 1,
            /*
             * AND ENOUGH TO SEE THAT IT IS ALREADY OFF.
             *
             * These two are read a few lines below to answer "the customer
             * already cancelled this, so either button just means seen". They
             * were not projected, so that branch could never fire: the read
             * came back without the fields, `undefined === false` is false,
             * and an order the customer had called off fell through to the
             * approval state machine instead. If its state was already
             * accepted the machine said "no change", reported success, and
             * left the row exactly where it was - so the order sat in the
             * queue and NEITHER BUTTON COULD SHIFT IT. Owner: "online order
             * even i accept it not working."
             */
            cancel_seen: 1,
            customer_cancelled_at: 1,
            sale_process: 1,
            payment_status: 1,
            delivery_fee: 1,
            venue: 1,
            venue_commission: 1,
            created_date: 1,
            date: 1,
            license: 1,
            items: 1,
            changes: 1,
            token_id: 1,
            total: 1,
          },
        }
      );
      if (!sale) {
        return { status: false, message: 'Order not found', data: null };
      }

      /*
       * AN ORDER THE CUSTOMER ALREADY CALLED OFF: SEEN, NOT DECIDED.
       *
       * It is cancelled. Nothing here is waiting on a yes or a no, and
       * pretending otherwise would put two meaningless buttons in front of
       * somebody in a hurry. It sits in the queue only so a person learns
       * that a ticket they may be cooking has been pulled; either button
       * means "I have seen this", and it leaves.
       */
      if (sale.cancel_seen === false && sale.customer_cancelled_at) {
        await salesCollection.updateOne(
          { _id: { $eq: _id }, ...tenantFilter },
          { $set: { cancel_seen: true, cancel_seen_at: new Date() } }
        );
        return {
          status: true,
          message: 'Order was cancelled by the customer',
          data: { sale_id: String(saleId), seen: true, cancelled: true },
        };
      }

      /*
       * THE CUSTOMER ASKED FOR THIS ONE TO BE CALLED OFF.
       *
       * Answered here rather than through the approval states, because those
       * are about whether the kitchen may start and this is about whether
       * the order lives. An order somebody asks to cancel is usually one the
       * shop already accepted, so a transition has nothing to say about it.
       * Either answer ends the request, so the queue does not keep asking.
       */
      /*
       * THE CUSTOMER ASKED FOR THIS ONE TO BE CHANGED.
       *
       * Same shape as the cancellation above and for the same reason: the
       * approval states are about whether the kitchen may start, and this is
       * about what it should cook. Answered first, because an order can carry
       * a change request and a cancellation at once and the cancellation is
       * the bigger decision - a shop that says "cancel" has answered both.
       *
       * ACCEPTING RUNS IT THROUGH THE ORDINARY DOOR. changeCustomerOrderItems
       * is what the customer's own plus and minus use inside the window: it
       * prices new lines the way the order was priced, refuses a dish that is
       * off the menu or out of its hours, writes the kitchen's amendment
       * ticket, and turns an order stripped to nothing into a cancellation.
       * None of that should have a second implementation just because a
       * person pressed the button instead of a phone.
       */
      /*
       * THE SCREEN AND THIS FUNCTION MUST AGREE ON WHAT A CHANGE REQUEST IS.
       *
       * The queue puts an order here on `change_requested.at`. The screen
       * decides which buttons to draw on `change_requested.items.length`, and
       * a request with an empty list therefore reads as an ordinary new order
       * - so the button sends `accepted`, which is a word this branch did not
       * answer to. It fell through to the state machine, the request was
       * never cleared, and the order stayed in the queue no matter how many
       * times anybody pressed Accept.
       *
       * So `accepted` and `rejected` are answered here too. A person pressing
       * the only button on the card has decided; which word the screen
       * happened to send is not something the shop should have to know.
       */
      /*
       * AN EMPTY REQUEST IS NOT A REQUEST TO EMPTY THE ORDER.
       *
       * changeCustomerOrderItems takes ABSOLUTE quantities, so handing it an
       * empty list means "the order is now nothing", which it correctly turns
       * into a cancellation. That is right when a customer really did remove
       * every line. It is very wrong here: a request with no items in it
       * draws as an ordinary new order - the card decides on
       * `items.length` - so a person reading "New order" and pressing
       * "Accept and print" would have CANCELLED it.
       *
       * So an empty request is answered by clearing it, and the order carries
       * on through the approval states below, which is what the card said the
       * button would do. Found by writing the test for the stuck queue and
       * watching it fail on the accept, not on the clear.
       */
      if (
        sale.change_requested &&
        Array.isArray(sale.change_requested.items) &&
        sale.change_requested.items.length === 0 &&
        sale.cancel_requested !== true
      ) {
        const answeredAt = new Date();
        await salesCollection.updateOne(
          { _id: { $eq: _id }, ...tenantFilter },
          {
            $set: {
              change_requested: null,
              change_decided_at: answeredAt,
              change_decided_by: BaseModel.loggedUserName || '',
              updated_date: answeredAt,
            },
          }
        );
        /* Deliberately NOT a return: the order still has to be accepted or
           rejected, and the state machine below is what does that. Clearing
           the request here is only what gets it out of the queue. */
      }

      if (
        sale.change_requested &&
        Array.isArray(sale.change_requested.items) &&
        sale.change_requested.items.length > 0 &&
        sale.cancel_requested !== true &&
        ['accept', 'accepted', 'reject', 'rejected', 'keep'].includes(decision)
      ) {
        const answeredAt = new Date();
        const said = {
          change_requested: null,
          change_decided_at: answeredAt,
          change_decided_by: BaseModel.loggedUserName || '',
          updated_date: answeredAt,
        };
        if (decision !== 'accept' && decision !== 'accepted') {
          await salesCollection.updateOne({ _id: { $eq: _id }, ...tenantFilter }, { $set: said });
          return {
            status: true,
            message: 'The order stands',
            data: { sale_id: String(saleId), changed: false },
          };
        }
        const done = await this.changeCustomerOrderItems(
          sale,
          sale.change_requested.items.map((one) => ({
            item_id: one.item_id,
            quantity: one.quantity,
          })),
          /* A person at the shop is applying this. If it strips the order to
             nothing - which is a cancellation - they have already been told. */
          { alreadyKnown: true }
        );
        /* The request is answered either way. A shop that pressed accept and
           met a refusal - the dish went off the menu while the order sat in
           the queue - must not be asked the same question again forever. */
        await salesCollection.updateOne({ _id: { $eq: _id }, ...tenantFilter }, { $set: said });
        if (!done.status) return done;
        return {
          status: true,
          message: 'Order updated',
          data: { sale_id: String(saleId), changed: true, ...(done.data || {}) },
        };
      }

      /* Same agreement as the change branch above: whichever word the screen
         sent, a person has answered the request in front of them. */
      if (
        sale.cancel_requested === true &&
        ['cancel', 'keep', 'accepted', 'rejected'].includes(decision)
      ) {
        const answeredAt = new Date();
        const said = {
          cancel_requested: false,
          cancel_decided_at: answeredAt,
          cancel_decided_by: BaseModel.loggedUserName || '',
          updated_date: answeredAt,
        };
        /* `rejected` means "no, do not cancel it" - the order stands. The
           screen's own wording ("Keep the order") is the truth of it. */
        if (decision === 'keep' || decision === 'rejected') {
          await salesCollection.updateOne({ _id: { $eq: _id }, ...tenantFilter }, { $set: said });
          return {
            status: true,
            message: 'The order stands',
            data: { sale_id: String(saleId), cancelled: false },
          };
        }
        /* A person at the shop is deciding this right now, so it is not
           something the shop needs telling about afterwards. */
        const done = await this.cancelCustomerOrder(sale, { alreadyKnown: true });
        if (sale.coupon_request_digest && !done.status) return done;
        await salesCollection.updateOne({ _id: { $eq: _id }, ...tenantFilter }, { $set: said });
        if (!done.status) return done;
        return {
          status: true,
          message: 'Order cancelled',
          data: { sale_id: String(saleId), cancelled: true },
        };
      }

      return await require('../services/apply-order-decision').applyOrderDecision({
        sales: salesCollection,
        filter: { _id: { $eq: _id }, ...tenantFilter },
        state: sale.order_state,
        branchId: String(sale.branch_id || BaseModel.currentBranch || ''),
        actor: BaseModel.loggedUserName,
        decision,
        reason,
        by,
      });
    } catch (error) {
      console.error('Error in decideOnOrder:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /*
   * The id of the newest sale on this branch.
   *
   * The multi-till poller asks for this while the sales list is open and
   * refreshes the table when the id changes, so a sale rung up on another till
   * appears without anyone pressing refresh.
   *
   * It used to call Model.getNewSaleModel(), which no model has ever defined.
   * The route in front of it answered 403 to everyone - it sat in the no-auth
   * block while demanding a permission - so the call never ran and the
   * TypeError behind it stayed hidden. Fixing the route uncovered this one.
   *
   * Deliberately the cheapest query that answers the question: one document,
   * one field, newest first. It runs on a timer, so anything more would be
   * paid over and over for a value that is usually unchanged.
   */
  async getNewSaleModel({ SaleModel } = {}) {
    try {
      const { ObjectId } = require('mongodb');
      const Model = this.getModel(SaleModel);

      const branchId = BaseModel.currentBranch;
      const query = {};
      if (branchId) {
        query.branch_id = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      }
      if (BaseModel.license) query.license = BaseModel.license;

      const latest = await Model.findOne(query)
        .sort({ created_date: -1 })
        .select({ _id: 1 })
        .lean();

      return {
        status: true,
        // null on a branch with no sales yet: the poller stores it and waits,
        // which is exactly right for a till that has not sold anything today
        data: { sales_document_id: latest ? String(latest._id) : null },
        message: 'success',
      };
    } catch (error) {
      console.error('Error in getNewSaleModel:', error);
      return { status: false, data: null, message: error.message };
    }
  }

  /**
   * ONE WAITER'S OWN DAY.
   *
   * Owner: "total sales today current user done or some dashboard you can
   * give. but no on the first page. seperate page. sales history of own and
   * table wise seperate."
   *
   * Not getOrderHistory with a filter. That call takes a userId today and
   * ignores it, and it must keep ignoring it: the floor needs every table's
   * orders whoever took them, because any waiter can pick up any table. This
   * is a different question - what have I sold today - and it gets its own
   * door.
   *
   * WHOSE DAY IS DECIDED BY THE CALLER, not by the request body. The
   * controller passes the id off the token, so a handset cannot ask for
   * somebody else's figures by typing a different number.
   *
   * Tableside orders retain the original captain in client.staff_id.
   * That identity takes precedence over cashier fields after payment.
   * Older desktop rows use user_id or created_by_id instead.
   *
   * Cancelled sales are left out of the money and counted separately: a day
   * that reads higher because somebody cancelled four orders is a day nobody
   * can trust.
   */
  async myDayModel(branchId, userId, day, { SaleModel } = {}) {
    try {
      const { ObjectId } = require('mongodb');
      const Model = this.getModel(SaleModel);

      if (!userId)
        return { total: 0, paid_total: 0, orders: 0, cancelled: 0, tables: [], recent: [] };

      const from = new Date(day);
      from.setHours(0, 0, 0, 0);
      const to = new Date(from);
      to.setDate(to.getDate() + 1);

      const query = {
        ...require('../helpers/captain-sales-owner')(userId),
        $and: [
          {
            $or: [{ created_date: { $gte: from, $lt: to } }, { date: { $gte: from, $lt: to } }],
          },
        ],
      };
      if (branchId) {
        query.branch_id = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;
      }
      if (BaseModel.license) query.license = BaseModel.license;

      const docs = await Model.find(query)
        .select(
          '_id token_id sales_id sales_total total table_number created_date date sale_process payment_status order_state paid_amount partial_balance'
        )
        .sort({ created_date: -1, date: -1 })
        .lean();
      const isCancelled = (doc) =>
        [doc.sale_process, doc.payment_status, doc.order_state].some((value) =>
          ['cancel', 'cancelled'].includes(String(value || '').toLowerCase())
        );

      const tables = new Map();
      let total = 0;
      let paidTotal = 0;
      let orders = 0;
      let cancelled = 0;

      for (const doc of docs) {
        if (isCancelled(doc)) {
          cancelled += 1;
          continue;
        }

        const amount = Number(doc.sales_total ?? doc.total ?? 0) || 0;
        total += amount;
        // This is the paid portion of these orders, not cash collected during this day.
        const recordedPaid =
          String(doc.payment_status || '').toLowerCase() === 'paid'
            ? amount
            : Number(doc.paid_amount ?? doc.partial_balance ?? 0);
        paidTotal += Math.min(
          Math.max(0, amount),
          Math.max(0, Number.isFinite(recordedPaid) ? recordedPaid : 0)
        );
        orders += 1;

        /* A takeaway has no table and still has money in it, so it is a row
           of its own rather than something to drop. */
        const table = String(doc.table_number || '').trim() || 'No table';
        const held = tables.get(table) || { table, total: 0, orders: 0 };
        held.total += amount;
        held.orders += 1;
        tables.set(table, held);
      }

      const recent = docs.slice(0, 20).map((doc) => ({
        order_id: doc.token_id || doc.sales_id || String(doc._id).slice(-6),
        table_number: doc.table_number || '',
        total_amount: Number(doc.sales_total ?? doc.total ?? 0) || 0,
        created_at: doc.created_date || doc.date,
        cancelled: isCancelled(doc),
      }));

      return {
        total,
        paid_total: paidTotal,
        orders,
        cancelled,
        /* Biggest table first: the question behind this screen is usually
           "which table have I put the most through". */
        tables: [...tables.values()].sort((a, b) => b.total - a.total),
        recent,
      };
    } catch (error) {
      console.error('myDayModel failed:', error);
      throw error;
    }
  }

  async getOrderHistoryModel(branchId, limit, page, status, userId, { SaleModel } = {}) {
    try {
      const { ObjectId } = require('mongodb');
      const Model = this.getModel(SaleModel);

      const branchObjectId = ObjectId.isValid(branchId) ? new ObjectId(branchId) : branchId;

      const query = { branch_id: branchObjectId };

      if (status === 'completed') {
        query.payment_status = { $in: ['Completed', 'completed', 'Paid', 'paid'] };
      } else if (status === 'cancelled') {
        query.sale_process = { $in: ['Cancel', 'cancel', 'Cancelled', 'cancelled'] };
      } else if (status === 'pending') {
        query.payment_status = { $nin: ['Completed', 'completed', 'Paid', 'paid'] };
        query.sale_process = { $nin: ['Cancel', 'cancel', 'Cancelled', 'cancelled'] };
      }

      const safeLimit = parseInt(limit, 10) || 50;
      const safePage = parseInt(page, 10) || 1;
      const skip = (safePage - 1) * safeLimit;

      const docs = await Model.find(query)
        .sort({ created_date: -1, date: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean();

      const orders = docs.map((doc) => {
        let derivedStatus = 'pending';
        const ps = (doc.payment_status || '').toLowerCase();
        const sp = (doc.sale_process || '').toLowerCase();
        if (sp === 'cancel' || sp === 'cancelled') {
          derivedStatus = 'cancelled';
        } else if (ps === 'completed' || ps === 'paid') {
          derivedStatus = 'completed';
        }

        const items = (Array.isArray(doc.items) ? doc.items : []).map((item) => ({
          id: item.item_id || '',
          item_id: item.item_id || '',
          ...serviceLine.metadata(item),
          modifiers: item.modifiers || [],
          name: item.item_name || item.name || '',
          item_name: item.item_name || item.name || '',
          ...itemText.snapshot(item),
          quantity: item.item_quantity || item.quantity || 1,
          item_quantity: item.item_quantity || item.quantity || 1,
          price: item.item_price || item.unit_price || 0,
          unit_price: item.item_price || item.unit_price || 0,
          tax_price: item.tax_amount || item.tax || 0,
          discount_price: item.item_discount || item.discount || 0,
          item_description: item.item_description || '',
        }));

        return {
          _id: String(doc._id),
          order_id: doc.token_id || doc.sales_id || String(doc._id).slice(-6),
          table_number: doc.table_number || '',
          table_id: doc.table_id || '',
          dine_type: doc.dine_type || 'Dine-in',
          status: derivedStatus,
          created_at: doc.created_date || doc.date,
          created_date: doc.created_date || doc.date,
          updated_date: doc.updated_date || doc.created_date || doc.date,
          ...(doc.seating_request_id
            ? {
                seating_request_id: doc.seating_request_id,
                seating_primary_id: doc.seating_primary_id,
                seating_table_ids: doc.seating_table_ids,
              }
            : {}),
          assigned_staff: doc.assigned_staff,
          ...(doc.paper_order?.id ? { paper_order: { id: doc.paper_order.id } } : {}),
          ...(Array.isArray(doc.order_photos)
            ? { order_photos: doc.order_photos.map((photo) => ({ id: photo.id })) }
            : {}),
          kitchen_rounds: require('../helpers/kitchen-rounds').rounds(doc),
          preparation_note: String(doc.preparation_note || ''),
          preparation_notes: true,
          item_transfer: true,
          total_amount: doc.sales_total || doc.total || 0,
          subtotal: doc.sales_sub_total || doc.subtotal || 0,
          charges: (doc.charges || []).map((c) => ({
            name: c.name,
            source: c.source,
            percent: c.percent,
            amount: c.amount,
            tax_amount: c.tax_amount,
          })),
          tax: doc.tax || 0,
          discount: doc.discount || 0,
          pricing_preview: true,
          transfer_allocated: !!doc.captain_transfer_allocation,
          ...require('../services/captain-transfer-discount').editorValue(doc),
          customer_name: doc.customer_name || '',
          person_count: doc.person_count || '',
          kiosk_table_no: doc.table_number || '',
          kiosk_table_id: doc.table_id || '',
          items,
        };
      });

      return { status: true, message: 'Order history fetched', data: { orders } };
    } catch (error) {
      console.error('Error in getOrderHistoryModel:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  async updateOrderModel(
    orderId,
    items,
    totalAmount,
    status,
    extraDiscountType,
    extraDiscount,
    discountDescription,
    newTableNo,
    dineType,
    personCount,
    {
      SaleModel,
      newTableId,
      seenAt,
      editPolicy,
      preparationNote,
      charges,
      preview = false,
      previewContext,
    } = {}
  ) {
    let finishCaptainEdit;
    let finishCapacityEdit;
    try {
      // Preview is an internal read-only calculation, never a cancellation or
      // seating operation. Its HTTP adapter must supply authenticated scope.
      if (
        preview &&
        (status !== 'modified' ||
          newTableNo != null ||
          dineType != null ||
          personCount != null ||
          newTableId !== undefined)
      )
        throw new Error('Only item and discount changes can be previewed.');
      if (editPolicy?.previewOnly && !preview) throw new Error('Preview cannot authorize a save.');
      if (
        previewContext &&
        (!preview || !previewContext.db || !previewContext.branchId || !previewContext.license)
      )
        throw new Error('Invalid preview scope.');
      const db = previewContext ? previewContext.db : await BaseModel.getDb();
      const previewScope = previewContext
        ? { branch_id: previewContext.branchId, license: previewContext.license }
        : activeTenantFilter();
      const salesCollection = db.collection('sales');
      const itemCollection = db.collection('items');

      const orderObjectId = new mongoose.Types.ObjectId(orderId);
      const orderDoc = await salesCollection.findOne({
        _id: orderObjectId,
        ...previewScope,
      });

      if (!orderDoc) {
        return { status: false, message: 'Order not found', data: [] };
      }

      if (
        preview &&
        (orderDoc.sale_process !== 'KOT' ||
          orderDoc.payment_status !== 'Unpaid' ||
          Object.prototype.hasOwnProperty.call(orderDoc, 'floor_closed_at') ||
          ['pending', 'rejected', 'cancelled'].includes(orderDoc.order_state) ||
          new Date(orderDoc.captain_edit_until || 0).getTime() >= Date.now() ||
          Object.prototype.hasOwnProperty.call(orderDoc, 'captain_payment_plan'))
      )
        throw new Error('Order changed. Refresh before continuing.');

      if (status === 'cancelled' && String(orderDoc.sale_process).toLowerCase() === 'cancelled') {
        await require('../services/cancelled-order-cleanup').finish(db, orderDoc);
        return { status: true, message: 'Order cancelled', data: { order_id: orderId } };
      }

      const editFilter = {
        ...(preview ? previewScope : {}),
        _id: orderObjectId,
        captain_payment_plan: { $exists: false },
        seating_capacity_revision: orderDoc.seating_capacity_revision ?? { $exists: false },
        items: editPolicy?.expectedItems || orderDoc.items,
        changes:
          (editPolicy ? editPolicy.expectedChanges : orderDoc.changes) === undefined
            ? { $exists: false }
            : editPolicy
              ? editPolicy.expectedChanges
              : orderDoc.changes,
        ...(editPolicy ? { branch_id: editPolicy.branchId, license: editPolicy.license } : {}),
      };
      // Legacy seating writers may leave updated_date unchanged. Never apply
      // a delayed item/cover save against a different seating snapshot.
      for (const field of [
        'person_count',
        'table_number',
        'table_id',
        'dine_type',
        'seating_request_id',
        'seating_primary_id',
        'seating_table_ids',
      ])
        editFilter[field] = orderDoc[field] === undefined ? { $exists: false } : orderDoc[field];
      // Payment and closure can finish while this edit reads the catalogue,
      // without changing its items or seating revision. Preserve that newer
      // state instead of amending/cancelling a check from the older snapshot.
      for (const field of [
        'payment_status',
        'paid_amount',
        'partial_balance',
        'partial_amounts',
        'payment_pending',
        'sale_process',
        'floor_closed_at',
        'order_state',
      ])
        editFilter[field] = orderDoc[field] === undefined ? { $exists: false } : orderDoc[field];
      const actor = editPolicy?.actor || {
        id: String(BaseModel.loggedUser || ''),
        name: BaseModel.loggedUserName || 'Staff',
      };
      const audit = {
        at: new Date(),
        actor,
        reason: editPolicy?.reason || '',
        approved_by: editPolicy?.approvedBy || [],
        action: status === 'cancelled' ? 'cancel' : 'modify',
      };
      const shop = await db
        .collection('branches')
        .findOne({ _id: orderDoc.branch_id, license: orderDoc.license });
      const monetary = Money.policy(shop || {});
      if (charges !== undefined && orderDoc.captain_transfer_allocation)
        throw new Error('Additional charges cannot be changed on a transferred bill.');
      if (charges !== undefined && preview)
        throw new Error('Charges cannot be changed in an item preview.');
      const savedCharges = Array.isArray(orderDoc.charges) ? orderDoc.charges : [];
      let normalizedCharges =
        charges === undefined
          ? savedCharges
          : [
              ...savedCharges.filter(
                (c) =>
                  c.source === 'outlet' ||
                  (c.source === 'room' &&
                    Array.isArray(charges) &&
                    charges.some((v) => v?.source === 'room'))
              ),
              ...(await require('../services/sale-charges').normalizeSaleCharges(
                Array.isArray(charges)
                  ? charges.filter((c) => !['outlet', 'room', 'parcel'].includes(c?.source))
                  : charges,
                savedCharges.filter((c) => c.source !== 'outlet'),
                {
                  branchSettings: shop || {},
                  branchId: orderDoc.branch_id,
                  licenseId: orderDoc.license,
                }
              )),
            ];
      editFilter.charges = orderDoc.charges === undefined ? { $exists: false } : orderDoc.charges;
      if (charges !== undefined) audit.charges = { before: savedCharges, after: normalizedCharges };
      const orderSeating =
        orderDoc.seating_request_id || shop?.table_options === true
          ? await require('../services/seating-claims').forEdit(
              db,
              { branchId: orderDoc.branch_id, license: orderDoc.license },
              orderDoc,
              { table: newTableNo, guests: personCount, dine_type: dineType },
              { cancelling: status === 'cancelled' }
            )
          : null;
      if (status !== 'cancelled' && shop?.table_options === true && (newTableNo || personCount)) {
        const destination = String(newTableNo || orderDoc.table_number || '');
        const configuredTable = await db.collection('tableorder').findOne({
          branch_id: orderDoc.branch_id,
          license: orderDoc.license,
          tableorder_value: destination,
        });
        if (destination !== String(orderDoc.table_number || '')) {
          await require('../services/table-move-check').check(db, orderDoc, configuredTable, {
            id: newTableId,
            guests: personCount,
          });
        }
        if (
          configuredTable &&
          !require('../utils/table-details').accommodates(
            orderSeating || configuredTable,
            personCount || orderDoc.person_count || 1
          )
        )
          return { status: false, message: 'Choose a table with enough seats.', data: null };
      }

      if (!preview)
        finishCaptainEdit = await require('../services/captain-payment-guard').beginEdit(
          db,
          orderDoc
        );

      /*
       * A SAVE WRITTEN AGAINST A VIEW THAT HAS MOVED ON.
       *
       * The client sends the whole order, and what it does not send is
       * deleted - that is how a cancelled dish is cancelled, and it is right.
       * It is also why two handsets are dangerous: waiter A adds a biryani at
       * 19:00, waiter B saves at 19:01 from a screen opened at 18:58, B's list
       * has no biryani, and the till removes it. The kitchen has cooked it and
       * the bill no longer has it. Nobody is told.
       *
       * So a caller may say which version of the order it was looking at, and
       * a save written against an older one is refused rather than applied.
       * The client reloads, sees what changed, and decides again - which is
       * the only safe answer, because only a person knows whether the biryani
       * was meant to go.
       *
       * SILENCE STILL MEANS YES. A caller that sends no `seen_at` is treated
       * exactly as before: handsets in the wild are older than this code, and
       * refusing their saves would turn a data-loss bug into an outage.
       */
      if (seenAt) {
        const seen = new Date(seenAt).getTime();
        const lastChanged = new Date(orderDoc.updated_date || orderDoc.created_date || 0).getTime();

        /* An unreadable timestamp is not a conflict. It is a caller this
           check cannot help, and blocking it would help nobody either. */
        if (Number.isFinite(seen) && Number.isFinite(lastChanged) && lastChanged > seen) {
          return {
            status: false,
            message: 'order_changed',
            data: { updated_date: orderDoc.updated_date || orderDoc.created_date || null },
          };
        }
      }

      // Get license from order document for proper multi-tenant filtering

      // ---------- CANCEL FLOW ----------
      if (status && status === 'cancelled') {
        const mongoDate = new Date();
        const updateFields = {
          sale_process: 'cancelled',
          ...(orderDoc.seating_request_id
            ? { floor_closed_at: mongoDate, floor_closed_by: actor.id || null }
            : {}),
          payment_status: 'Cancelled',
          payment_pending: 0.0,
          updated_date: mongoDate,
          updated_by: actor.name,
          updated_by_id: actor.id || null,
        };

        const existingItems = Array.isArray(orderDoc.items) ? orderDoc.items : [];
        const existingChanges = Array.isArray(orderDoc.changes) ? [...orderDoc.changes] : [];
        const changesItems = [];

        for (const ex of existingItems) {
          const idStr = ex.item_id ? String(ex.item_id) : '';
          if (!idStr) continue;
          const qty = parseFloat(ex.item_quantity || 0);
          if (qty <= 0) continue;
          const price = parseFloat(ex.item_price || 0);
          /*
           * THE NOTE TRAVELS WITH THE ITEM.
           *
           * A change record is what the kitchen ticket is printed FROM - the poller
           * builds its print jobs out of `changes[].items`, not out of `sale.items` - and
           * this list carried seven fields, none of them the note. So "less spicy" was
           * stored correctly on the sale and never reached the paper.
           *
           * Owner: "when item print, item notes not printed. example \"less spicy\" not
           * printed in the kot. its bad very bad". He is right that it is bad: the note
           * is the one line on a ticket the kitchen cannot work out for itself, and a
           * customer who asked for something and did not get it blames the restaurant.
           */
          changesItems.push({
            item_id: idStr,
            item_name: String(ex.item_name || ''),
            ...itemText.snapshot(ex),
            ...serviceLine.metadata(ex),
            item_quantity: qty,
            /* The typed note if the line has one. A cancellation ticket is
               read by the same cook as the order, so it follows the same rule:
               the waiter's words, never the menu's. */
            item_description: String(ex.item_note || ex.item_description || ''),
            spice_level: spiceLevel.levelOf(ex.spice_level),
            process: 'cancel',
            item_code: String(ex.item_sku || ''),
            unit: String(ex.item_unit || 'qty'),
            price,
            total: price * qty,
          });
        }

        if (changesItems.length > 0) {
          existingChanges.push({
            timestamp: mongoDate,
            items: changesItems,
            actor,
            reason: audit.reason,
            kitchen_actor: kitchenActor(),
          });
          updateFields.changes = existingChanges;
          updateFields.kitchen_closed = false;
        }

        const updateResult = await salesCollection.updateOne(editFilter, {
          $set: updateFields,
          $push: { captain_audit: audit },
        });

        /*
         * AND THE KITCHEN IS TOLD AT ONCE, exactly as a new order tells it.
         *
         * A cancellation wrote its change record and returned here, one
         * branch short of the notify the edit flow below does reach. Nothing
         * was lost - the poller's thirty second safety net found the ticket -
         * but the paper waited on a timer. Measured on the owner's counter:
         * two cancellations at 18:38:57 and 18:39:01, both printed by the
         * 18:39:24 poll, so 23 and 27 seconds of waiting followed by a 57 ms
         * print. "when i very first time it took only few seconds to print.
         * then after than it took almot 30 to 60 seconds."
         *
         * Two rounds of work had already made a cancelled ticket cheap to
         * send: the byte path it was barred from, and a struck line cut from
         * 1,736 bytes to 188. Neither could show while the ticket was found
         * by a timer rather than told about. This is the last of that job.
         *
         * Gated on a change record existing, because `changes[].items` is
         * what the poller builds a cancellation ticket out of. A cancellation
         * with nothing printable must not wake the printer.
         */
        if (updateResult.modifiedCount > 0 && changesItems.length > 0) {
          notifyKotReady({
            branchId: String(orderDoc?.branch_id || ''),
            saleId: String(orderId),
            reason: 'cancelled',
            table: orderDoc.table_number,
            items: changesItems,
            revision: existingChanges.length,
            whole: true,
          });
        }

        if (updateResult.modifiedCount > 0 && orderDoc.seating_request_id) {
          await require('../services/cancelled-order-cleanup').finish(db, orderDoc);
        }

        return updateResult.modifiedCount > 0
          ? {
              status: true,
              message: 'Order cancelled',
              data: { order_id: orderId },
            }
          : {
              status: false,
              message: 'order_changed',
              data: [],
            };
      }

      // ---------- EDIT FLOW ----------
      const existingItems = Array.isArray(orderDoc.items) ? orderDoc.items : [];
      const needsRules = items.some(
        (item) => !existingItems.find((old) => orderLine.key(old) === orderLine.key(item))?.pricing
      );
      const pricingContext = needsRules ? await pricingAuthority.loadContext(db, orderDoc) : {};
      orderLine.validate(existingItems);
      orderLine.validate(items);
      const oldItemsData = {};

      for (const ex of existingItems) {
        const idStr = orderLine.key(ex);
        if (!idStr) continue;
        oldItemsData[idStr] = {
          item_id: orderLine.product(ex),
          ...serviceLine.metadata(ex),
          quantity: parseFloat(ex.item_quantity || 0),
          name: String(ex.item_name || ''),
          /* Carried so a REMOVED line can still say which one it was. Two of
             the same dish on one table are told apart by the note, and by how
             hot each of them was to be. */
          description: String(ex.item_description || ''),
          spice_level: spiceLevel.levelOf(ex.spice_level),
          item_code: String(ex.item_sku || ''),
          price: parseFloat(ex.item_price || 0),
          unit: String(ex.item_unit || 'qty'),
        };
      }

      const changesItems = [];
      const existingChanges = Array.isArray(orderDoc.changes) ? [...orderDoc.changes] : [];
      const existingIndex = {};
      existingItems.forEach((ex, idx) => {
        const key = orderLine.key(ex);
        if (key) existingIndex[key] = idx;
      });

      const incomingProductIds = [];
      const updatedItems = [...existingItems];

      for (let item of items) {
        // Accept item_id as fallback when product_id is absent (KOT / kiosk items)
        const rawId = item.product_id || item.item_id || '';
        if (!rawId) throw new Error('An item id is required.');
        const productId = String(rawId);
        const lineKey = orderLine.key(item);
        const previousLine = existingItems[existingIndex[lineKey]];
        if (previousLine && orderLine.product(previousLine) !== productId) {
          throw new Error('invalid_order_line');
        }
        // Existing held food is released only through the idempotent fire action.
        if (previousLine) item.held = previousLine.held === true;
        const preparation = serviceLine.metadata({ ...previousLine, ...item });
        const newNote =
          item.item_description != null
            ? String(item.item_description)
            : String(previousLine?.item_description || '');
        if (
          previousLine &&
          (JSON.stringify(preparation) !== JSON.stringify(serviceLine.metadata(previousLine)) ||
            newNote !== String(previousLine.item_description || ''))
        ) {
          changesItems.push({
            ...preparation,
            item_id: productId,
            item_name: previousLine.item_name || item.name || '',
            item_quantity: Number(previousLine.item_quantity || previousLine.quantity || 0),
            item_description: newNote,
            process: 'amend',
            instruction_only: true,
            spice_level: spiceLevel.levelOf(item.spice_level ?? previousLine.spice_level),
          });
        }
        const qty = parseFloat(item.quantity || item.item_quantity || 0);
        const submittedPrice =
          item.price ?? item.unit_price ?? item.item_base_price ?? item.item_price;
        // Staff amendments retain the stored agreed price, even with a stale menu.
        const assertedPrice = orderDoc.channel === 'tableside' ? undefined : submittedPrice;
        if (!Number.isFinite(qty) || qty <= 0)
          throw new Error('Quantity must be greater than zero.');

        const oldQty = oldItemsData[lineKey] ? parseFloat(oldItemsData[lineKey].quantity) : 0;
        if (oldItemsData[lineKey]) delete oldItemsData[lineKey];

        // A sealed transfer allocation is already a server-owned monetary
        // record. Retained portions are reconciled against that record below,
        // without certifying them against today's catalogue or tax rates.
        if (previousLine && orderDoc.captain_transfer_allocation && qty <= oldQty) {
          require('../utils/transfer-allocation').read(orderDoc, shop || {});
          pricingAuthority.assertPrice(
            assertedPrice,
            Number(
              previousLine.unit_price ?? previousLine.item_base_price ?? previousLine.item_price
            ),
            (n) => Money.fromMinor(Money.toMinor(n, monetary), monetary),
            previousLine.item_name
          );
          if (
            item.modifiers !== undefined &&
            JSON.stringify(item.modifiers) !== JSON.stringify(previousLine.modifiers || [])
          )
            throw new pricingAuthority.PricingError(
              'item_modifiers_changed',
              'Add a separate line to change priced modifiers.'
            );
          updatedItems[existingIndex[lineKey]] = {
            ...previousLine,
            ...preparation,
            quantity: qty,
            item_quantity: qty,
            item_description: newNote,
            spice_level: spiceLevel.levelOf(item.spice_level ?? previousLine.spice_level),
          };
          if (qty < oldQty)
            changesItems.push({
              item_id: productId,
              ...preparation,
              item_name: previousLine.item_name,
              item_quantity: oldQty - qty,
              process: 'cancel',
              item_description: newNote,
              ...require('../utils/kitchen-amount').snapshot(previousLine),
            });
          incomingProductIds.push(lineKey);
          continue;
        }

        let itemDoc = null;
        if (mongoose.Types.ObjectId.isValid(productId)) {
          itemDoc = await itemCollection.findOne({
            _id: new mongoose.Types.ObjectId(productId),
            license: orderDoc.license,
          });
        }
        if (!itemDoc) {
          if (!previousLine) throw new Error('This product has been removed.');
          if (!previousLine.pricing) {
            if (qty > oldQty)
              throw new Error(
                'Item pricing cannot be verified. Review this legacy order before adding quantities.'
              );
            pricingAuthority.assertPrice(
              assertedPrice,
              Number(
                previousLine.unit_price ?? previousLine.item_base_price ?? previousLine.item_price
              ),
              (n) => Money.fromMinor(Money.toMinor(n, monetary), monetary),
              previousLine.item_name
            );
            updatedItems[existingIndex[lineKey]] = {
              ...this._scaleOrderLine(previousLine, oldQty, qty, monetary),
              ...preparation,
              item_description: newNote,
            };
            if (qty < oldQty)
              changesItems.push({
                item_id: productId,
                ...preparation,
                item_name: previousLine.item_name,
                item_quantity: oldQty - qty,
                process: 'cancel',
                item_description: newNote,
                ...require('../utils/kitchen-amount').snapshot(previousLine),
              });
            incomingProductIds.push(lineKey);
            continue;
          }
          itemDoc = { _id: productId, name: previousLine.item_name };
        }
        if (
          itemDoc.branch_id &&
          String(itemDoc.branch_id) !== String(orderDoc.branch_id) &&
          !(itemDoc.branch_access || []).some(
            (b) => String(b.branch_id) === String(orderDoc.branch_id)
          )
        )
          throw new Error('Item does not belong to this branch.');
        let pricing;
        let amounts;
        try {
          if (previousLine) {
            const storedUnit =
              previousLine.unit_price ?? previousLine.item_base_price ?? previousLine.item_price;
            // Desktop retains the agreed selling price; older clients retain the
            // tax-exclusive unit. Both are server-owned values on this saved line.
            // Never compare an inclusive selling price to its exclusive base.
            const roundStored = (n) => Money.fromMinor(Money.toMinor(n, monetary), monetary);
            const retainsSellingPrice =
              previousLine.pricing?.version === 1 &&
              submittedPrice !== undefined &&
              roundStored(submittedPrice) === roundStored(previousLine.pricing.selling_price);
            pricingAuthority.assertPrice(
              assertedPrice,
              Number(retainsSellingPrice ? previousLine.pricing.selling_price : storedUnit),
              (n) => Money.fromMinor(Money.toMinor(n, monetary), monetary),
              previousLine.item_name
            );
            if (
              item.modifiers !== undefined &&
              JSON.stringify(item.modifiers) !== JSON.stringify(previousLine.modifiers || [])
            )
              throw new pricingAuthority.PricingError(
                'item_modifiers_changed',
                'Add a separate line to change priced modifiers.'
              );
            pricing = pricingAuthority.resolve({
              product: itemDoc,
              branch: shop || {},
              previous: previousLine,
              submitted: previousLine.pricing
                ? undefined
                : Number(previousLine.sale_inline_item_price ?? storedUnit),
              ...pricingContext,
              channel: orderDoc.channel || 'counter',
            });
          } else {
            if ([1, '1', true].includes(itemDoc.del_status))
              throw new Error('This product has been removed.');
            const extras = await this._priceModifiers(item.modifiers, itemDoc, shop || {});
            if (extras.status === false) return extras;
            pricing = pricingAuthority.resolve({
              product: itemDoc,
              branch: shop || {},
              submitted: require('../services/captain-price-contract').submittedPrice({
                item: { unit_price: submittedPrice },
                product: itemDoc,
                branch: shop || {},
                staffOrder: orderDoc.channel === 'tableside',
              }),
              extras: extras.delta,
              ...pricingContext,
              channel: orderDoc.channel || 'counter',
            });
            item = { ...item, modifiers: extras.lines };
          }
          amounts = pricingAuthority.calculate(
            pricing,
            qty,
            shop || {},
            Number(previousLine?.sale_inline_discount_value ?? itemDoc.discount_amount ?? 0),
            Number(previousLine?.item_discount_percentage ?? itemDoc.discount_percentage ?? 0)
          );
        } catch (error) {
          return pricingAuthority.failure(error);
        }
        const price = amounts.unit_price;

        let changeQty = 0;
        let changeProcess = '';
        if (qty > oldQty) {
          changeProcess = 'add';
          changeQty = qty - oldQty;
        } else if (qty < oldQty) {
          changeProcess = 'cancel';
          changeQty = oldQty - qty;
        }

        if (changeQty > 0) {
          changesItems.push({
            item_id: productId,
            ...preparation,
            item_name: String(itemDoc.name || item.name || ''),
            ...require('../utils/kitchen-amount').forSaleItem(itemDoc, item, price),
            ...itemText.snapshot(itemDoc),
            item_quantity: changeQty,
            /* From the request first: an amendment carries the note the person
               just typed, and the stored copy is the one before it. */
            item_description: String(item.item_note || item.item_description || ''),
            // Legacy tickets without a line ID suppress catalogue descriptions.
            // Keep the explicit kitchen instruction separate on the new round.
            ...(typeof item.item_note === 'string' ? { item_note: item.item_note } : {}),
            /*
             * Same order for the spice level, and the stored line is read
             * through existingIndex rather than oldItemsData because that map
             * has had this id deleted from it a few lines above.
             */
            spice_level: spiceLevel.levelOf(
              item.spice_level != null
                ? item.spice_level
                : (updatedItems[existingIndex[lineKey]] || {}).spice_level
            ),
            process: changeProcess,
            item_code: String(itemDoc.itemid || ''),
            unit: String(itemDoc.item_unit || itemDoc.unit || 'qty'),
            price,
            total: price * changeQty,
          });
        }

        incomingProductIds.push(lineKey);
        const nextLine = {
          ...previousLine,
          ...amounts,
          parcel_charge: previousLine
            ? Number(previousLine.parcel_charge) || 0
            : Number(itemDoc.parcel_charge) || 0,
          item_id: productId,
          ...preparation,
          ...require('../utils/kitchen-amount').forSaleItem(itemDoc, item, pricing.selling_price),
          item_name: previousLine?.item_name || itemDoc.name || '',
          ...itemText.snapshot(itemDoc),
          item_sku: itemDoc.itemid || '',
          item_unit: itemDoc.unit || 'qty',
          category_id: itemDoc.category_id || null,
          category_name: itemDoc.category_name || '',
          supplier_id: itemDoc.supplier_id || null,
          supplier_name: itemDoc.supplier_name || '',
          tax_name: previousLine?.tax_name || itemDoc.tax_name || '',
          tax_fields: previousLine?.tax_fields || itemDoc.tax_fields || [],
          item_description: String(
            item.item_note ?? item.item_description ?? previousLine?.item_description ?? ''
          ),
          spice_level: spiceLevel.levelOf(item.spice_level ?? previousLine?.spice_level),
          prep_minutes: previousLine?.prep_minutes ?? Number(itemDoc.prep_minutes || 0),
          modifiers: previousLine?.modifiers || item.modifiers || [],
          track_inventory: itemDoc.track_inventory || false,
          negative_stock: itemDoc.negative_stock || false,
          company_price_total: Number(itemDoc.company_price || 0) * qty,
        };
        // The reconciled allocation owns a mixture of historical and newly
        // added portions; a new-item quote must not certify all old portions.
        if (previousLine && orderDoc.captain_transfer_allocation && !previousLine.pricing)
          delete nextLine.pricing;
        if (previousLine) updatedItems[existingIndex[lineKey]] = nextLine;
        else updatedItems.push({ ...nextLine, item_status: 'Add', return: false });
      }

      for (const remItemData of Object.values(oldItemsData)) {
        const remQty = parseFloat(remItemData.quantity || 0);
        if (remQty <= 0) continue;
        const remPrice = parseFloat(remItemData.price || 0);
        changesItems.push({
          item_id: remItemData.item_id,
          ...serviceLine.metadata(remItemData),
          item_name: String(remItemData.name || ''),
          ...itemText.snapshot(remItemData),
          item_quantity: remQty,
          item_description: String(remItemData.description || ''),
          spice_level: spiceLevel.levelOf(remItemData.spice_level),
          process: 'cancel',
          item_code: String(remItemData.item_code || ''),
          unit: String(remItemData.unit || 'qty'),
          price: remPrice,
          total: remPrice * remQty,
        });
      }

      const finalItems = updatedItems.filter((ex) => {
        if (!ex.item_id) return false;
        return incomingProductIds.includes(orderLine.key(ex));
      });

      let itemsSub = 0;
      let taxTotal = 0;
      let itemDiscountTotal = 0;
      let grossSubtotal = 0;
      for (const it of finalItems) {
        itemsSub += parseFloat(it.total_amount || 0);
        taxTotal += parseFloat(it.tax_amount || 0);
        itemDiscountTotal += parseFloat(it.item_discount || 0);
        grossSubtotal += Number(
          it.item_subtotal ?? parseFloat(it.item_quantity || 0) * parseFloat(it.item_price || 0)
        );
      }

      const baseSubtotal = grossSubtotal;
      const discountType = extraDiscountType || null;
      const discountVal = parseFloat(extraDiscount || 0);
      let extraDiscountAmount = 0;

      if (discountType === 'percent' && discountVal > 0) {
        extraDiscountAmount = ((baseSubtotal - itemDiscountTotal) * discountVal) / 100;
      } else if (discountType === 'amount' && discountVal > 0) {
        extraDiscountAmount = discountVal;
      }
      if (extraDiscountAmount > itemsSub) extraDiscountAmount = itemsSub;

      if (!orderDoc.captain_transfer_allocation)
        normalizedCharges = require('../services/parcel-charge').withParcelCharge(
          normalizedCharges,
          dineType || orderDoc.fulfilment || orderDoc.dine_type,
          finalItems
        );
      if (!orderDoc.captain_transfer_allocation)
        normalizedCharges = normalizedCharges.map((c) =>
          c.source === 'room'
            ? require('../services/room-charge').recalculate(
                c,
                status === 'cancelled' ? 0 : Math.max(0, itemsSub - taxTotal - extraDiscountAmount),
                shop
              )
            : c
        );
      const chargeTotal = normalizedCharges.reduce(
        (sum, charge) => sum + Number(charge.amount || 0),
        0
      );
      const chargeTax = normalizedCharges.reduce(
        (sum, charge) => sum + Number(charge.tax_amount || 0),
        0
      );
      const salesTotal = itemsSub - extraDiscountAmount + chargeTotal + chargeTax;
      const rounded = require('../services/sale-header').roundSaleTotal(
        salesTotal,
        shop?.roundOff,
        monetary.currencyDigits
      );
      taxTotal += chargeTax;
      const mongoDate = new Date();
      const note =
        preparationNote === undefined ? orderDoc.preparation_note : String(preparationNote).trim();
      const noteChanged =
        preparationNote !== undefined && note !== String(orderDoc.preparation_note || '');
      if (changesItems.length > 0 || noteChanged) {
        existingChanges.push({
          timestamp: mongoDate,
          items: changesItems,
          ...(typeof note === 'string' ? { preparation_note: note } : {}),
          ...(noteChanged && changesItems.length === 0 ? { note_only: true } : {}),
          actor,
          reason: audit.reason,
          kitchen_actor: kitchenActor(),
        });
      }

      const updateFields = {
        items: finalItems,
        charges: normalizedCharges,
        changes: existingChanges,
        kitchen_required: true,
        floor_lifecycle: true,
        kitchen_closed: false,
        subtotal: baseSubtotal,
        sales_sub_total: baseSubtotal,
        items_subtotal: baseSubtotal,
        sales_total: rounded.total,
        total: rounded.total,
        items_total: rounded.total,
        round_off: rounded.roundOff,
        sales_round_off: rounded.roundOff,
        tax: taxTotal,
        discount: itemDiscountTotal,
        return_tax: 0,
        return_discount: 0,
        number_of_items: finalItems.length,
        updated_date: mongoDate,
        updated_by: actor.name,
        sale_process: 'KOT',
      };

      if (extraDiscountType !== null) updateFields.extra_discount_type = String(extraDiscountType);
      if (extraDiscount !== null) {
        updateFields.extra_discount = parseFloat(extraDiscount);
        updateFields.sale_extra_discount = extraDiscountAmount;
      }
      if (discountDescription !== null)
        updateFields.discount_description = String(discountDescription);
      if (preparationNote !== undefined) updateFields.preparation_note = note;
      if (newTableNo != null && newTableNo !== '') updateFields.table_number = String(newTableNo);

      /*
       * THE TABLE'S ID MOVES WITH ITS NUMBER.
       *
       * A waiter moving an order to another table sends both, and only the
       * number was ever written. The order then read "table 12" while still
       * pointing at table 4's id, and nothing said so, because the floor is
       * drawn by number: the screens agreed while the record did not.
       *
       * An empty id is allowed through on purpose. A table typed in by hand
       * has no id, and leaving the old one there would be the same lie.
       */
      if (newTableId !== undefined && newTableId !== null) {
        updateFields.table_id = String(newTableId);
      } else if (
        updateFields.table_number !== undefined &&
        String(updateFields.table_number) !== String(orderDoc?.table_number ?? '')
      ) {
        /*
         * Moved by a caller that does not know table ids - the till's own KOT
         * screen sends the number alone. Clearing beats keeping a pointer to
         * the table the order has just left: wrong and visible is recoverable,
         * wrong and invisible is what this whole fix is about.
         */
        updateFields.table_id = '';
      }
      if (dineType != null && dineType !== '') updateFields.dine_type = String(dineType);
      // Partial desktop edits omit seating fields. Do not turn an omitted
      // cover count into NaN (or an omitted table/type into "undefined").
      if (personCount != null && personCount !== '')
        updateFields.person_count = parseInt(personCount, 10);

      if (orderDoc.captain_transfer_allocation) {
        const transferEdit = require('../services/captain-transfer-edit');
        const reconciled = transferEdit.reconcile(orderDoc, updateFields, shop || {});
        if (!reconciled)
          throw new Error(
            'Transferred item amounts need reconciliation before this edit can be saved.'
          );
        for (const key of Object.keys(updateFields)) delete updateFields[key];
        Object.assign(updateFields, reconciled);
        // An unpaid split has its own outstanding amounts. Refresh both in
        // the same write, without replacing a tender from another terminal.
        const { paidAmount, transferPaymentFilter } = require('../services/captain-sale-payment');
        if (
          orderDoc.payment_status === 'Unpaid' &&
          paidAmount(orderDoc) === 0 &&
          Number(orderDoc.partial_balance || 0) === 0 &&
          !orderDoc.captain_payments?.length &&
          !orderDoc.payment_correction_pending
        ) {
          Object.assign(editFilter, transferPaymentFilter(orderDoc));
          updateFields.balance = updateFields.payment_pending = reconciled.sales_total;
        }
      }

      if (preview) {
        // Detect an order change during catalogue reads without taking a lease.
        const financialFields = Object.fromEntries(
          [
            'sales_total',
            'sales_sub_total',
            'tax',
            'discount',
            'round_off',
            'extra_discount',
            'sale_extra_discount',
            'extra_discount_type',
            'captain_transfer_allocation',
            'items_subtotal',
            'items_total',
            'order_state',
            'updated_date',
            'captain_edit_until',
          ].map((key) => [key, orderDoc[key] === undefined ? { $exists: false } : orderDoc[key]])
        );
        if (
          !(await salesCollection.findOne({
            ...editFilter,
            ...financialFields,
            payment_status: 'Unpaid',
            sale_process: 'KOT',
            floor_closed_at: { $exists: false },
          }))
        )
          return { status: false, message: 'order_changed', data: [] };
        return {
          status: true,
          data: {
            items: updateFields.items,
            subtotal: updateFields.sales_sub_total,
            tax: updateFields.tax,
            discount: updateFields.discount,
            total_amount: updateFields.sales_total,
            round_off: updateFields.round_off,
            currency: monetary,
            revision: require('node:crypto')
              .createHash('sha256')
              .update(JSON.stringify(orderDoc))
              .digest('hex'),
          },
        };
      }

      if (orderDoc.seating_request_id || shop?.table_options === true) {
        const seating = require('../services/seating-claims');
        const scope = { branchId: orderDoc.branch_id, license: orderDoc.license };
        const permit = await seating.reserveEditCapacity(db, scope, orderDoc, {
          table: updateFields.table_number,
          guests: updateFields.person_count,
          dine_type: updateFields.dine_type,
          sale_process: updateFields.sale_process,
        });
        if (permit) {
          updateFields.seating_capacity_revision = permit.id;
          finishCapacityEdit = () => seating.reconcileEditCapacity(db, scope, permit.id);
        }
      }
      const updateResult = await salesCollection.updateOne(editFilter, {
        $set: updateFields,
        $push: { captain_audit: audit },
      });

      /* An amended table order needs a fresh ticket in the kitchen just as much
         as a new one does, and the same event carries it. */
      if (updateResult.modifiedCount > 0) {
        notifyKotReady({
          branchId: String(updateFields.branch_id || orderDoc?.branch_id || ''),
          saleId: String(orderId),
          reason: 'updated',
          table: updateFields.table_number || orderDoc.table_number,
          items: changesItems,
          revision: existingChanges.length,
        });
      }

      return updateResult.modifiedCount > 0
        ? {
            status: true,
            message: 'Order updated',
            data: {
              order_id: orderId,
              items_updated: finalItems.length,
              total_amount: updateFields.sales_total,
            },
          }
        : {
            status: false,
            message: 'order_changed',
            data: [],
          };
    } catch (error) {
      if (error instanceof pricingAuthority.PricingError) return pricingAuthority.failure(error);
      console.error('Error in updateOrderModel:', error);
      return {
        status: false,
        message: error.message || 'Failed to update order',
        data: [],
      };
    } finally {
      if (finishCapacityEdit) {
        try {
          await finishCapacityEdit();
        } catch (error) {
          console.error('Order capacity reconciliation pending:', error);
        }
      }
      if (finishCaptainEdit) {
        try {
          await finishCaptainEdit();
        } catch (error) {
          // The edit lease expires independently; releasing it must not replace
          // the durable order result with a failure after the write committed.
          console.error('Order edit lease cleanup pending:', error);
        }
      }
    }
  }

  /* ------------------------------- the customer's own order, after it went */

  /*
   * One line of an online order: priced, and checked the way the front door
   * checks it.
   *
   * Shared by an order being placed and by a line added to one that has
   * already gone, so a dish added afterwards costs exactly what the same
   * dish ordered a minute earlier cost, and meets exactly the same refusals:
   * an id that is not one, a dish this branch does not sell, a dish outside
   * its serving period, a dish the shop took off the online channel.
   *
   * Answers either a REFUSAL - the very object the caller returns, written
   * once here so neither caller invents wording of its own - or { line }.
   * A refusal is the one with status === false.
   */
  /**
   * Was this dish's price set TODAY, where the shop is?
   *
   * Part of the daily_price / price_set_on contract. A dish priced from the
   * morning's market is an ordinary dish once somebody has entered the
   * morning's number; the question is only ever "is that number from today".
   *
   * THE SHOP'S TIMEZONE, never the server's. A till in Chennai and a process
   * in a data centre disagree about when a day starts, and the hours they
   * disagree about are the evening - a restaurant's busiest. Getting this
   * wrong would mean a price entered at 8pm counting as yesterday's, and the
   * handset asking a waiter for a number that is already on the screen.
   *
   * An absent or unreadable date is "not today", which is the safe way round:
   * the waiter is asked, rather than a stale price being charged quietly.
   *
   * @param {*} setOn what price_set_on holds
   * @param {object} [branch] the branch, for its timezone
   */
  _pricedToday(setOn, branch) {
    /*
     * The rule lives in utils/trading-day.js now. It was written out here, and
     * its own comment warned that four screens carried the same constant; a
     * fifth caller was about to copy it again for dishes marked off for the
     * night. One copy, so there is one rule.
     */
    return tradingDay.isToday(setOn, branch);
  }

  /*
   * WHAT THE EXTRAS COST, DECIDED BY THE SHOP.
   *
   * A handset says WHICH options the table asked for. It does not say what
   * they cost, and if it did it would not be believed: the price of extra
   * cheese is the shop's to set, and a client that could name a price could
   * also name a discount nobody agreed to.
   *
   * So the names are matched against the groups this dish actually carries,
   * and the money comes from those documents. An option the shop does not
   * offer on this dish is refused rather than ignored - a phone asking for it
   * is either holding a stale menu or asking for something the kitchen will
   * not make, and both are worth stopping before a ticket prints.
   *
   * HOW MANY is left to the screen that asked. Min and max are drawn there,
   * and a shop that tightens them after a phone cached its menu should not
   * have that phone's orders refused at the till. Duplicates are folded and a
   * group's ceiling is honoured where it has one, because charging twice for
   * one tick is a different kind of wrong.
   */
  async _priceModifiers(chosen, itemDoc, branchDoc) {
    const asked = Array.isArray(chosen) ? chosen.filter((one) => one && one.name) : [];
    if (!asked.length) return { status: true, delta: 0, lines: [] };

    const refuse = (name) => ({
      status: false,
      data: { state: 'item_option_unknown', item: itemDoc.name || '', option: name },
      message: `${itemDoc.name || 'That dish'} does not come with ${name}.`,
    });

    const ids = (itemDoc.modifier_group_ids || [])
      .map((id) => String(id))
      .filter((id) => ObjectId.isValid(id));

    if (!ids.length) return refuse(asked[0].name);

    const collection = (await BaseModel.getDb()).collection('modifier_groups');
    const docs = await collection
      .find({
        _id: { $in: ids.map((id) => new ObjectId(id)) },
        license: branchDoc.license || BaseModel.license,
      })
      .toArray();

    /* group name -> option name -> what the shop charges for it. */
    const offered = new Map();
    const ceilings = new Map();
    for (const doc of docs) {
      const groupName = String(doc.name || '');
      const options = new Map();
      for (const option of doc.options || []) {
        options.set(String(option.name || ''), Number(option.price_delta) || 0);
      }
      offered.set(groupName, options);
      ceilings.set(groupName, Number(doc.max) || 0);
    }

    /** The group that offers this option, when the client did not say. */
    const groupOffering = (optionName) => {
      for (const [groupName, options] of offered) {
        if (options.has(optionName)) return groupName;
      }
      return null;
    };

    const lines = [];
    const taken = new Map();

    for (const one of asked) {
      const wanted = String(one.name);

      /*
       * A client that names the group is taken at its word about which
       * question it was answering. One that does not is matched on the option
       * name alone: refusing an order over a missing label helps nobody, and
       * the price is the shop's either way.
       */
      const groupName =
        one.group != null && offered.has(String(one.group))
          ? String(one.group)
          : groupOffering(wanted);

      if (!groupName || !offered.get(groupName).has(wanted)) return refuse(wanted);

      const already = taken.get(groupName) || [];
      if (already.includes(wanted)) continue;

      const ceiling = ceilings.get(groupName) || 0;
      if (ceiling > 0 && already.length >= ceiling) continue;

      taken.set(groupName, already.concat(wanted));
      lines.push({
        group: groupName,
        name: wanted,
        price_delta: offered.get(groupName).get(wanted),
      });
    }

    const delta = lines.reduce((sum, one) => sum + one.price_delta, 0);
    return { status: true, delta, lines };
  }

  async _priceOnlineLine(item, where) {
    const {
      itemCollection,
      branchDoc,
      branchObjectId,
      servingPeriods,
      orderDay,
      orderMinutes,
      servicePoint,
    } = where;
    const monetary = Money.policy(branchDoc);
    const round = (value) => Money.fromMinor(Money.toMinor(value, monetary), monetary);
    const qty = Number(item.item_quantity) || 1;
    const itemId = String(item.item_id || '');
    if (!ObjectId.isValid(itemId)) {
      return { status: false, message: 'Enter must correct item id', data: null };
    }
    const itemDoc = await itemCollection.findOne({
      _id: new ObjectId(itemId),
      license: branchDoc.license || BaseModel.license,
      $or: [{ branch_id: branchObjectId }, { 'branch_access.branch_id': branchObjectId }],
    });
    if (!itemDoc) {
      return {
        status: false,
        data: null,
        message: 'This product has already been removed, so you can not modify anything.',
      };
    }

    /*
     * Breakfast at four in the afternoon.
     *
     * The page greys out a dish outside its serving period, and that is a
     * courtesy - a stale tab, a shared link, or somebody posting straight
     * to this endpoint all reach here with a dosa in the basket long after
     * the griddle is cold. The kitchen finds out when the ticket prints,
     * which is the worst moment for everyone.
     *
     * Named in the refusal, because "something in your order is not
     * available" sends a customer hunting through their own basket.
     */
    const timing = onlineOrdering.itemAvailability(itemDoc, servingPeriods, orderDay, orderMinutes);
    if (!timing.available) {
      const when = timing.periods.length ? ` It is served at ${timing.periods.join(' and ')}.` : '';
      return {
        status: false,
        data: { state: 'item_out_of_hours', item: itemDoc.name || '' },
        message: `${itemDoc.name || 'That dish'} is not being served right now.${when}`,
      };
    }

    /*
     * And a dish the shop took off the online channel by hand.
     *
     * The menu and the ordering page both leave it out, so reaching here
     * with one is a stale tab or a direct post - and either way the
     * kitchen must not see it. Same helper the channel screen uses, so
     * "off online" means one thing everywhere.
     */
    const onChannel = itemChannels.availableOn(itemDoc, salesChannels.CHANNEL.ONLINE, orderMinutes);
    if (!onChannel.available) {
      return {
        status: false,
        data: { state: 'item_not_on_channel', item: itemDoc.name || '' },
        message: `${itemDoc.name || 'That dish'} is not available for online orders.`,
      };
    }

    /*
     * The price THIS service point pays.
     *
     * A hotel room is quoted the marked-up price, because the hotel takes
     * a cut of it and the restaurant is not paying that out of a plate of
     * biryani. The shop's own tables are quoted the house price, which is
     * what priceFor returns when there is no venue.
     *
     * Applied to the selling price before anything is split out of it, so
     * tax, discount and the inclusive/exclusive arithmetic below all work
     * on the number the customer was actually shown.
     */
    // Catalogue, configured channel rules and explicit variable-price modes
    // are resolved by the same authority used by checkout and amendments.
    const extras = await this._priceModifiers(item.modifiers, itemDoc, branchDoc);
    if (extras.status === false) return extras;
    let pricing;
    let amounts;
    try {
      pricing = pricingAuthority.resolve({
        product: itemDoc,
        branch: branchDoc,
        submitted: require('../services/captain-price-contract').submittedPrice({
          item,
          product: itemDoc,
          branch: branchDoc,
          venue: servicePoint.venue,
          extras: extras.delta,
          client: where.captainPriceClient,
          staffOrder: where.channel === 'tableside',
        }),
        extras: extras.delta,
        venue: servicePoint.venue,
        channel: where.channel || 'online',
      });
      amounts = pricingAuthority.calculate(
        pricing,
        qty,
        branchDoc,
        Number(itemDoc.discount_amount || 0),
        Number(itemDoc.discount_percentage || 0)
      );
    } catch (error) {
      return pricingAuthority.failure(error);
    }
    const dynamic = ['variable', 'quick_item'].includes(pricing.source);
    const oneOff = itemDoc.item_status === 'instant';
    const asked = pricing.selling_price;
    const catalogue = pricing.selling_price;
    const baseUnitPrice = amounts.unit_price;
    const taxAmt = amounts.tax_amount;
    const itemTotal = amounts.total;
    const discountUnit = amounts.item_discount / qty;
    const discountPercentage = Number(itemDoc.discount_percentage || 0);

    return {
      line: {
        ...amounts,
        parcel_charge: Number(itemDoc.parcel_charge) || 0,
        item_id: itemId,
        ...serviceLine.metadata(item),
        item_name: itemDoc.name || item.item_name || '',
        ...itemText.snapshot(itemDoc),
        name: itemDoc.name || item.item_name || '',
        quantity: qty,
        unit_price: round(baseUnitPrice),
        tax_amount: taxAmt,
        total: itemTotal,
        /*
         * WHAT THE KITCHEN NEEDS TO KNOW ABOUT THE MONEY, and only where it
         * does.
         *
         * Owner: "lets customer wants to have fish for rs500 so that kitchen
         * will prepare according to that."
         *
         * For a whole fish, a crab, or something a waiter typed in at the
         * table, the PRICE IS THE SPECIFICATION. Five hundred rupees of fish
         * is a particular fish; the kitchen cannot pick one from the name
         * alone. For an ordinary dish off the card it is noise - a cook does
         * not choose a biryani differently because it costs 220 - and a ticket
         * that prints money on every line is one where the line that matters
         * stops standing out.
         *
         * So it travels only for the two kinds that were priced at the table:
         * a dish the shop prices on the day, and a one-off somebody invented
         * for this bill.
         */
        ...(dynamic || oneOff ? { priced_at_table: round(dynamic ? asked : catalogue) } : {}),
        /*
         * What the table actually asked for, kept beside the money it cost.
         * The kitchen ticket needs it to cook the right thing and the bill
         * needs it to explain a price that is not the one on the card.
         */
        ...(extras.lines.length ? { modifiers: extras.lines } : {}),
        /*
         * THE CUSTOMER'S NOTE, not the catalogue's blurb.
         *
         * The kitchen ticket prints this line under the dish. It carried
         * the item's marketing description - "charred on skewers, with
         * mint chutney" on every ticket - and it carried it INSTEAD of
         * anything the waiter or the customer had typed, because the
         * catalogue text won the ||. "Less spicy" is what a kitchen needs
         * to read; the description it already knows.
         */
        item_description: String(item.item_note || item.item_description || '')
          .trim()
          .slice(0, 200),
        /*
         * HOW HOT, AS A NUMBER AND NOT AS A SENTENCE.
         *
         * The obvious build appends "less spicy" to the note above, and it is
         * wrong twice: a customer reading a Tamil menu writes Tamil, so the
         * ticket carries prose the kitchen may misread, and prose cannot be
         * counted afterwards. A level prints identically on every ticket
         * whatever language the order was placed in, and a shop can learn that
         * four orders in ten ask for mild.
         *
         * levelOf refuses anything that is not 1, 2 or 3, so a device sending
         * nonsense gets no promise made about somebody's food.
         */
        spice_level: spiceLevel.levelOf(item.spice_level),
        /*
         * How long the kitchen says this dish takes, copied onto the line at
         * the moment of ordering. On the LINE rather than looked up later
         * because the shop may retime a section next week, and an order
         * already placed should keep the estimate it was given.
         */
        prep_minutes: Number(itemDoc.prep_minutes) || 0,
        // receipt-facing fields
        item_base_price: round(baseUnitPrice),
        item_quantity: qty,
        item_tax: taxAmt,
        item_discount: round(discountUnit * qty),
        item_discount_percentage: discountPercentage,
        item_total: itemTotal,
      },
    };
  }

  /*
   * WHAT WE KEEP ABOUT WHERE AN ORDER CAME FROM.
   *
   * An address, what the browser calls itself, the random id that browser
   * keeps for itself - and, from a handset, the phone's model, the version of
   * the app, and the name of the waiter signed into it.
   *
   * Everything is cut to a length and anything not named here is DROPPED, so a
   * crafted payload cannot turn a sale into storage of its own. The list is
   * the point: adding a field is a decision, not something a caller can make
   * for us.
   *
   * Nothing here is shown to a customer - customerOrderView is deliberately
   * built from a different set of fields, and this is not among them.
   */
  _clientFacts(client) {
    const from = client && typeof client === 'object' ? client : {};
    /* Control characters go by code point, not by a regular expression: a
       regex holding them is refused by the linter, for the good reason that
       nobody can read one. */
    const text = (value, max) => {
      let out = '';
      for (const character of String(value == null ? '' : value)) {
        const code = character.codePointAt(0);
        if (code >= 32 && code !== 127) out += character;
      }
      return out.trim().slice(0, max);
    };
    const facts = {};
    const ip = text(from.ip, 64);
    if (ip) facts.ip = ip;
    const agent = text(from.user_agent, 300);
    if (agent) facts.user_agent = agent;
    const device = text(from.device_id, 40);
    if (device) facts.device_id = device;
    const language = text(from.language, 24);
    if (language) facts.language = language;
    const platform = text(from.platform, 60);
    if (platform) facts.platform = platform;
    const screen = text(from.screen, 24);
    if (/^\d{2,5}x\d{2,5}$/.test(screen)) facts.screen = screen;
    const zone = text(from.time_zone, 60);
    if (zone) facts.time_zone = zone;
    const referrer = text(from.referrer, 200);
    if (referrer) facts.referrer = referrer;

    /*
     * WHAT THE HANDSET KNOWS ABOUT ITSELF, and who is holding it.
     *
     * Owner: "every order should have some details. example what mobile, user
     * agent, ip address, mobile type or user account whatever infromation app
     * can know do it."
     *
     * A user agent names a browser engine, which on an Android app is the same
     * string for every phone in the building. When an order goes wrong the
     * question is which HANDSET and whose hands, so the app says the model it
     * reads from the device, the version it is running, and the name of the
     * waiter signed into it.
     *
     * The staff fields are set by the route from the session, never from the
     * body - a phone may describe its own hardware, but it does not get to
     * name who was holding it.
     */
    const app = text(from.app, 40);
    if (app) facts.app = app;
    const appVersion = text(from.app_version, 24);
    if (appVersion) facts.app_version = appVersion;
    const model = text(from.device_model, 80);
    if (model) facts.device_model = model;
    const network = text(from.network, 24);
    if (network) facts.network = network;
    const staffId = text(from.staff_id, 40);
    if (staffId) facts.staff_id = staffId;
    const staffName = text(from.staff_name, 80);
    if (staffName) facts.staff_name = staffName;

    facts.at = new Date();
    return Object.keys(facts).length > 1 ? facts : null;
  }

  /**
   * What this order will be asked back for by the phone that placed it:
   * where it has got to, and what was on it. Never the whole sale document -
   * that carries the shop's costs, its margins and the device the order came
   * from, none of which is the customer's.
   */
  customerOrderView(order) {
    if (!order) return null;
    const process = String(order.sale_process || '');
    const paymentStatus = String(order.payment_status || '');
    const cancelled = process === 'cancelled' || paymentStatus === 'Cancelled';
    return {
      order_id: String(order._id),
      token: String(order.token_id || ''),
      /*
       * The shop's own number for it, which is the one printed on the bill
       * and the one staff read off the queue. A customer holding the order
       * may quote either that or the token, so the assistant is given both;
       * it is on their receipt already, and this read is only reached with
       * the order's id AND its token.
       */
      bill_no: String(order.sales_id || ''),
      placed_at: order.created_date || order.date || null,
      /*
       * When the kitchen usually has this ready, and how long that is.
       *
       * Counted from when the kitchen was TOLD, which on a shop that holds
       * orders for approval is not when the order was placed - counting from
       * the tap would have the food ready before anybody started it.
       *
       * Both sent: the instant for a clock time, the minutes for a page that
       * would rather say "about 25 minutes". Empty and zero mean the shop has
       * stated no prep times, and the page then says nothing.
       */
      ready_minutes: Number(order.ready_minutes) || 0,
      ready_by: readyBy.readyBy(
        order.order_state_at || order.created_date || order.date,
        order.ready_minutes
      ),
      /* The three words a customer actually wants: is it off, is it paid,
         has the shop accepted it. */
      state: cancelled ? 'cancelled' : String(order.order_state || 'accepted'),
      cancelled,
      paid: paymentStatus === 'Paid',
      /* A bill is a record of money that has changed hands. Until it has,
         there is nothing to hand anybody. */
      bill_ready: paymentStatus === 'Paid' && !cancelled,
      payment_status: paymentStatus,
      payment_mode: String(order.payment_mode || ''),
      /*
       * WHERE IT HAS GOT TO, as a trail of what has actually happened.
       *
       * Stage 5's whole point, and the reason it lives here rather than in
       * the service: every door a customer's phone can reach this order
       * through - the read, the history page's bulk read, a change, a
       * cancellation - is drawn from this one shape, so none of them can
       * describe the same order differently. See utils/order-progress.
       */
      progress: orderProgress.progressOf(order),
      /* Asked for, and waiting on the shop. */
      cancel_requested: order.cancel_requested === true,
      fulfilment: String(order.fulfilment || ''),
      table_number: String(order.table_number || ''),
      items: (Array.isArray(order.items) ? order.items : []).map((line) => ({
        item_id: String(line.item_id || ''),
        name: String(line.item_name || line.name || ''),
        quantity: Number(line.item_quantity != null ? line.item_quantity : line.quantity || 0),
        note: String(line.item_description || ''),
        spice: spiceLevel.levelOf(line.spice_level),
        total: Number(line.total != null ? line.total : line.item_total || 0),
      })),
      total: Number(order.total != null ? order.total : order.sales_total || 0),
      tax: Number(order.tax || 0),
      discount: Number(order.discount || 0),
      delivery_fee: Number(order.delivery_fee || 0),
      shop: String(order.branch_name || ''),
    };
  }

  /**
   * HOW LONG THIS SHOP USUALLY TAKES TO ANSWER, from its own history.
   *
   * Stage 5 asks for "an ETA computed from the shop's own history", and this
   * is the only ETA the data can honestly produce. There is no cooking time
   * in here: nothing marks an order ready, so any minutes-until-food figure
   * would be invented, and an invented ETA is worse than none - it is the
   * number a customer waits against and then complains about.
   *
   * What the data does hold is how long orders sit in the approval queue
   * before somebody works it, and that is the minute a waiting customer is
   * actually anxious about: has anyone seen this at all. So the answer is
   * about acceptance, and the page words it as a description of the past
   * rather than a promise about this order.
   *
   * Null rather than a guess whenever the history is too thin, too old or
   * unreadable. A shop with four orders behind it gets no figure.
   */
  async typicalAcceptMinutes(branchId) {
    const key = String(branchId || '');
    if (!key) return null;

    const cached = ACCEPT_MINUTES_CACHE.get(key);
    if (cached && cached.until > Date.now()) return cached.minutes;

    let minutes = null;
    try {
      const db = await BaseModel.getDb();
      const branchObjectId = mongoose.Types.ObjectId.isValid(key)
        ? new mongoose.Types.ObjectId(key)
        : branchId;
      /*
       * BOUNDED BY _id, which every collection indexes.
       *
       * An ObjectId carries the second it was made, so `_id` above a
       * fortnight ago is both a date range and an index walk - and the walk
       * STOPS at the fortnight. Ranging on created_date instead would leave
       * Mongo sorting a shop's entire sales collection in memory on a
       * collection with no index for it, which on a busy shop is the kind of
       * query that takes the rest of the process down with it.
       *
       * The minutes are still computed from created_date, which is the field
       * that means what it says.
       */
      const since = Date.now() - ACCEPT_HISTORY_DAYS * 86400000;
      const rows = await db
        .collection('sales')
        .find(
          {
            branch_id: branchObjectId,
            _id: { $gte: mongoose.Types.ObjectId.createFromTime(Math.floor(since / 1000)) },
            order_state: 'accepted',
            order_state_by: { $nin: [null, ''] },
            order_state_at: { $ne: null },
            ...activeTenantFilter(),
          },
          { projection: { created_date: 1, order_state_at: 1 } }
        )
        .sort({ _id: -1 })
        .limit(ACCEPT_HISTORY_ORDERS)
        .toArray();

      const waits = rows
        .map((row) => {
          const from = new Date(row.created_date).getTime();
          const to = new Date(row.order_state_at).getTime();
          return Number.isFinite(from) && Number.isFinite(to) ? (to - from) / 60000 : NaN;
        })
        /* An order accepted an hour later is a shop that had gone home, not a
           shop that is slow. Leaving those in drags the middle of a busy
           evening out to a number no customer would recognise. */
        .filter((wait) => Number.isFinite(wait) && wait >= 0 && wait <= ACCEPT_OUTLIER_MINUTES)
        .sort((a, b) => a - b);

      if (waits.length >= ACCEPT_ENOUGH_ORDERS) {
        const middle = waits[Math.floor(waits.length / 2)];
        minutes = Math.max(1, Math.ceil(middle));
      }
    } catch (error) {
      /* A figure nobody can read is simply not shown. It is decoration on a
         status page, and a status page must not fail over decoration. */
      console.warn('[order-progress] could not read the accept history:', error && error.message);
      minutes = null;
    }

    ACCEPT_MINUTES_CACHE.set(key, { minutes, until: Date.now() + ACCEPT_CACHE_MS });
    return minutes;
  }

  /** One order of this branch's, by its id. Nothing wider: no list, no search. */
  async findCustomerOrder({ branchId, orderId }) {
    if (!mongoose.Types.ObjectId.isValid(String(orderId || ''))) return null;
    const db = await BaseModel.getDb();
    const branchObjectId = mongoose.Types.ObjectId.isValid(String(branchId))
      ? new mongoose.Types.ObjectId(String(branchId))
      : branchId;
    return db.collection('sales').findOne({
      _id: new mongoose.Types.ObjectId(String(orderId)),
      branch_id: branchObjectId,
    });
  }

  /*
   * One line of an order, at a different quantity.
   *
   * EXACT, and it has to be. Every money field on an online order's line is
   * linear in its quantity: the unit price, the tax, the discount and the
   * total were each worked out per unit when the order was taken and
   * multiplied up. Scaling a line to a new quantity therefore reproduces
   * exactly what that order would have cost had it been placed that way - and
   * it does it from the order's OWN stored prices, so a customer is held to
   * the price they were quoted rather than to whatever the catalogue says by
   * the time they change their mind.
   */
  _scaleOrderLine(line, was, now, monetary) {
    if (!(was > 0) || now === was) return { ...line, item_quantity: now, quantity: now };
    const factor = now / was;
    const scale = (value) =>
      monetary
        ? Money.fromMinor(Money.toMinor(Number(value || 0) * factor, monetary), monetary)
        : round(Number(value || 0) * factor);
    const scaled = { ...line, item_quantity: now, quantity: now };
    for (const field of [
      'tax_amount',
      'item_tax',
      'total',
      'item_total',
      'total_amount',
      'item_discount',
      'company_price_total',
      'item_subtotal',
      'cgst_tax',
      'sgst_tax',
      'igst_tax',
    ]) {
      if (line[field] !== undefined) scaled[field] = scale(line[field]);
    }
    return scaled;
  }

  /** What the order's totals come to, from its lines. */
  _onlineOrderTotals(lines, orderDoc, money) {
    const rounded = money ? (value) => Money.fromMinor(Money.toMinor(value, money), money) : round;
    const qtyOf = (l) => Number(l.item_quantity != null ? l.item_quantity : l.quantity || 0);
    const unitOf = (l) => Number(l.unit_price != null ? l.unit_price : l.item_price || 0);
    const lineTotalOf = (l) =>
      Number(l.total != null ? l.total : l.item_total || l.total_amount || 0);
    const subtotal = rounded(
      lines.reduce((s, l) => s + Number(l.item_subtotal ?? unitOf(l) * qtyOf(l)), 0)
    );
    const tax = rounded(lines.reduce((s, l) => s + Number(l.tax_amount || l.item_tax || 0), 0));
    const itemDiscount = rounded(lines.reduce((s, l) => s + Number(l.item_discount || 0), 0));
    const extra = Number((orderDoc && orderDoc.extra_discount) || 0);
    const food = rounded(lines.reduce((s, l) => s + lineTotalOf(l), 0) - extra);
    const charges = require('../services/parcel-charge').withParcelCharge(
      orderDoc?.charges,
      orderDoc?.fulfilment || orderDoc?.dine_type,
      lines
    );
    const total = rounded(
      food +
        Number(orderDoc?.delivery_fee || 0) +
        charges.reduce((sum, c) => sum + Number(c.amount) + Number(c.tax_amount || 0), 0)
    );
    return {
      ...(money ? { food } : {}),
      subtotal,
      tax,
      total,
      ...(charges.length || orderDoc?.charges ? { charges } : {}),
      discount: rounded(itemDiscount + extra),
      number_of_items: lines.reduce((s, l) => s + qtyOf(l), 0),
    };
  }

  /*
   * The customer changed their mind about something already on the ticket.
   *
   * The kitchen is told the difference, line by line, through the same
   * changes log a waiter's amendment writes, so a screen or a printer that
   * already knows how to show "one biryani cancelled" needs nothing new.
   */
  async changeCustomerOrderItems(orderDoc, wanted, how = {}) {
    const db = await BaseModel.getDb();
    const salesCollection = db.collection('sales');
    await require('../services/captain-payment-guard').mutable(db, orderDoc);
    const pricedCoupon = !!(orderDoc.coupon_id || orderDoc.coupon_code);
    const review = {
      status: false,
      message: 'Review the coupon against the current bill.',
      data: null,
    };
    if (
      pricedCoupon &&
      (!orderDoc.coupon_request_digest ||
        !orderDoc.money ||
        orderDoc.venue ||
        orderDoc.delivery_fee ||
        orderDoc.venue_commission ||
        orderDoc.transaction_id ||
        orderDoc.paid_amount ||
        orderDoc.payment_status !== 'Unpaid')
    )
      return review;
    const money = pricedCoupon ? orderDoc.money : undefined;
    const lines = Array.isArray(orderDoc.items) ? orderDoc.items : [];

    const asked = new Map();
    for (const want of Array.isArray(wanted) ? wanted : []) {
      const id = String((want && want.item_id) || '');
      const qty = Math.round(Number(want && want.quantity));
      if (!id || !Number.isFinite(qty)) continue;
      asked.set(id, Math.max(0, Math.min(20, qty)));
    }
    if (!asked.size) return { status: false, message: 'nothing_asked', data: null };

    /*
     * A dish that is not on the order yet is ADDED, priced exactly the way
     * the order itself was priced. Asking for nought of something that was
     * never there is not a change, it is a typo, and is ignored.
     */
    const onOrder = new Set(lines.map((l) => String(l.item_id || '')));
    const adding = [...asked.entries()].filter(([id, qty]) => !onOrder.has(id) && qty > 0);
    const added = [];
    if (adding.length) {
      const priced = await this._priceAddedLines(orderDoc, adding);
      if (priced.status === false) return priced;
      added.push(...priced.lines);
    }

    const changes = [];
    const kept = [];
    for (const line of lines) {
      const id = String(line.item_id || '');
      const was = Number(line.item_quantity != null ? line.item_quantity : line.quantity || 0);
      const now = asked.has(id) ? asked.get(id) : was;
      if (now !== was) {
        const unit = Number(line.unit_price != null ? line.unit_price : line.item_price || 0);
        const moved = Math.abs(now - was);
        changes.push({
          item_id: id,
          item_name: String(line.item_name || line.name || ''),
          ...require('../utils/kitchen-amount').snapshot(line),
          item_quantity: moved,
          process: now > was ? 'add' : 'cancel',
          item_code: String(line.item_sku || ''),
          unit: String(line.item_unit || 'qty'),
          price: unit,
          total: round(unit * moved),
        });
      }
      if (now > 0) kept.push(this._scaleOrderLine(line, was, now, money));
    }

    for (const line of added) {
      const qty = Number(line.item_quantity != null ? line.item_quantity : line.quantity || 0);
      const unit = Number(line.unit_price != null ? line.unit_price : line.item_price || 0);
      changes.push({
        item_id: String(line.item_id || ''),
        item_name: String(line.item_name || line.name || ''),
        ...require('../utils/kitchen-amount').snapshot(line),
        item_quantity: qty,
        process: 'add',
        item_code: String(line.item_sku || ''),
        unit: String(line.item_unit || 'qty'),
        price: unit,
        total: round(unit * qty),
      });
      kept.push(line);
    }

    if (!changes.length) return { status: false, message: 'nothing_changed', data: null };
    /* Every line gone is a cancelled order, and who asked for that is
       whoever asked for the change: a customer taking their own order to
       nothing must still be announced, a shop applying a change request has
       already been told. */
    if (!kept.length) return this.cancelCustomerOrder(orderDoc, how);

    const totals = this._onlineOrderTotals(kept, orderDoc, money);
    const at = new Date();
    const log = Array.isArray(orderDoc.changes) ? [...orderDoc.changes] : [];
    log.push({ timestamp: at, items: changes });

    const values = {
      items: kept,
      changes: log,
      ...(totals.charges ? { charges: totals.charges } : {}),
      subtotal: totals.subtotal,
      sales_sub_total: totals.subtotal,
      items_subtotal: totals.subtotal,
      total: totals.total,
      sales_total: totals.total,
      items_total: totals.total,
      tax: totals.tax,
      discount: totals.discount,
      number_of_items: totals.number_of_items,
      updated_date: at,
      updated_by: 'Customer',
    };
    if (pricedCoupon) {
      const revised = await coupons.amendOrder(
        db,
        orderDoc,
        values,
        totals.food,
        money,
        orderDoc.coupon_round_off
      );
      if (revised === null) return review;
      totals.total = revised;
    } else {
      const result = await salesCollection.updateOne(
        { _id: orderDoc._id, captain_payment_plan: { $exists: false } },
        { $set: values }
      );
      if (!result.modifiedCount) return { status: false, message: 'nothing_changed', data: null };
    }

    notifyKotReady({
      branchId: String(orderDoc.branch_id || ''),
      saleId: String(orderDoc._id),
      reason: 'updated',
      table: orderDoc.table_number,
      items: changes,
      revision: log.length,
    });

    return {
      status: true,
      message: 'Order updated',
      data: {
        order_id: String(orderDoc._id),
        token_id: String(orderDoc.token_id || ''),
        items: kept.map((l) => ({
          item_id: String(l.item_id || ''),
          name: String(l.item_name || l.name || ''),
          quantity: Number(l.item_quantity != null ? l.item_quantity : l.quantity || 0),
        })),
        total: totals.total,
      },
    };
  }

  /**
   * The customer wants the order changed, and the window has closed - so ASK.
   *
   * Owner, on the history page: "why order history dont have any option to
   * other than cancel? coz of time?" It was: past the window the plus and
   * minus went away and only Cancel remained, which is an odd thing to offer
   * somebody whose actual wish is one more naan. If a customer may ask the
   * shop to call an order OFF after the kitchen has it, they may ask for it
   * to be CHANGED, and the kitchen decides either way.
   *
   * Nothing is changed here. What they asked for is recorded on the order and
   * announced into the same queue the shop already accepts orders from, and a
   * person applies it or refuses it there - see decideOnOrder.
   *
   * @param {object} orderDoc
   * @param {Array<{item_id: string, quantity: number}>} wanted
   * @param {Array} lines the order's lines, for naming what was asked
   */
  async requestCustomerChange(orderDoc, wanted, lines) {
    const db = await BaseModel.getDb();
    const at = new Date();

    /*
     * Said in dish names, not ids.
     *
     * The person reading this is standing at a till deciding in a hurry, and
     * "2 to 3 Chicken Biryani" is a decision they can make. A row of
     * twenty-four character ids is not.
     */
    const onOrder = new Map(
      (Array.isArray(lines) ? lines : []).map((line) => [
        String(line.item_id || ''),
        {
          name: String(line.item_name || line.name || ''),
          quantity: Number(line.item_quantity != null ? line.item_quantity : line.quantity || 0),
        },
      ])
    );
    const asked = [];
    for (const one of Array.isArray(wanted) ? wanted : []) {
      const id = String((one && one.item_id) || '');
      if (!id) continue;
      const quantity = Math.max(0, Math.round(Number(one.quantity) || 0));
      const was = onOrder.get(id);
      asked.push({
        item_id: id,
        /* A dish that is not on the order yet has no name here; the queue
           fills it in from the menu when it draws the card. */
        name: was ? was.name : String(one.name || ''),
        was: was ? was.quantity : 0,
        quantity,
      });
    }
    if (!asked.length) return { status: false, message: 'nothing_asked', data: null };

    const result = await db.collection('sales').updateOne(
      { _id: orderDoc._id },
      {
        $set: {
          /* The LAST thing they asked for, not a pile of them. A customer who
             changes their mind twice before anybody looks meant the second
             one, and a till asked to work through a history of wishes is a
             till that gets it wrong. */
          change_requested: { items: asked, at },
          updated_date: at,
        },
      }
    );
    if (!result.matchedCount) return { status: false, message: 'not_found', data: null };

    notifyOrderAttention({
      branchId: String(orderDoc.branch_id || ''),
      saleId: String(orderDoc._id),
      alert: 'waiting',
      state: 'change_requested',
      total: Number(orderDoc.total || 0),
    });

    return {
      status: true,
      message: 'Change requested',
      data: {
        order_id: String(orderDoc._id),
        token_id: String(orderDoc.token_id || ''),
        change_requested: true,
        items: asked,
      },
    };
  }

  /*
   * Dishes added to an order that has already gone, priced the way the order
   * was priced.
   *
   * Everything the front door checks is checked again here, by the same
   * method: a dish out of its serving period, or one the shop has taken off
   * the online channel, cannot be slipped onto an order after the fact any
   * more than it could be ordered in the first place. The service point
   * comes off the order itself, so a hotel room keeps its marked-up price.
   */
  async _priceAddedLines(orderDoc, adding) {
    const db = await BaseModel.getDb();
    const branchObjectId = orderDoc.branch_id;
    const branchDoc = await db.collection('branches').findOne({ _id: branchObjectId });
    if (!branchDoc) return { status: false, message: 'not_found', data: null };

    /* The same clock the order was taken by, in the shop's own time zone. */
    const now = new Date();
    const local = moment(now).tz(branchDoc.time_zone || 'Asia/Calcutta');
    const orderDay = local.day();
    const orderMinutes = local.hours() * 60 + local.minutes();
    /* The serving periods, read the way the order read them. */
    let servingPeriods = [];
    try {
      const settingsDoc = await db
        .collection('settings')
        .findOne({ menu_dayparts: { $exists: true } });
      servingPeriods = onlineOrdering.normalizeDayparts(
        (settingsDoc && settingsDoc.menu_dayparts) || []
      );
    } catch (e) {
      /* No dayparts is every dish served all day, which is what a shop that
         never set one means. */
    }

    /*
     * House prices, always. An order bound for a hotel room cannot be
     * changed from a phone at all - customer-order.service refuses it as
     * at_the_counter, because its total carries a markup and a commission
     * that are not the customer's to move - so there is no marked-up case
     * to reproduce here, and inventing one would be a guess about money.
     */
    const servicePoint = { venue: null };

    const lines = [];
    for (const [itemId, quantity] of adding) {
      const priced = await this._priceOnlineLine(
        { item_id: itemId, item_quantity: quantity },
        {
          itemCollection: db.collection('items'),
          branchDoc,
          branchObjectId,
          servingPeriods,
          orderDay,
          orderMinutes,
          servicePoint,
        }
      );
      if (priced.status === false) return priced;
      lines.push(priced.line);
    }
    return { status: true, lines };
  }

  /*
   * The customer has asked the shop to cancel an order the kitchen has
   * already had a while.
   *
   * Recorded on the order and announced, so it turns up where a shop is
   * already looking - the queue it accepts orders from - rather than in a
   * screen somebody has to remember to open. Nothing is cancelled here:
   * that is the shop's call, and a kitchen that has cooked it needs to say
   * so.
   */
  async requestCustomerCancel(orderDoc) {
    const db = await BaseModel.getDb();
    const at = new Date();
    const result = await db.collection('sales').updateOne(
      {
        _id: orderDoc._id,
        ...(orderDoc.coupon_request_digest
          ? {
              license: orderDoc.license,
              branch_id: orderDoc.branch_id,
              payment_status: 'Unpaid',
              cancel_requested: { $ne: true },
              updated_date: orderDoc.updated_date ?? null,
            }
          : {}),
      },
      {
        $set: {
          cancel_requested: true,
          cancel_requested_at: at,
          updated_date: at,
        },
      }
    );
    if (!result.matchedCount) return { status: false, message: 'not_found', data: null };

    notifyOrderAttention({
      branchId: String(orderDoc.branch_id || ''),
      saleId: String(orderDoc._id),
      alert: 'waiting',
      state: 'cancel_requested',
      total: Number(orderDoc.total || 0),
    });

    return {
      status: true,
      message: 'Cancellation requested',
      data: {
        order_id: String(orderDoc._id),
        token_id: String(orderDoc.token_id || ''),
        cancel_requested: true,
      },
    };
  }

  /*
   * The whole order, called off.
   *
   * The record stays and is marked cancelled - a shop that cooked half of it
   * needs to see that it existed - and every line goes to the kitchen as a
   * cancellation, the same shape the console writes.
   */
  /**
   * Call an order off.
   *
   * @param {object} orderDoc
   * @param {{alreadyKnown?: boolean}} [how]
   *   alreadyKnown: somebody at the shop decided this, so it must NOT be
   *   stamped as something the shop still has to be told about. Accepting a
   *   customer's cancellation request runs through here, and stamping that
   *   put the order straight back in the queue asking to be acknowledged -
   *   a second decision on something a person had just decided.
   */
  async cancelCustomerOrder(orderDoc, how = {}) {
    const db = await BaseModel.getDb();
    const salesCollection = db.collection('sales');
    await require('../services/captain-payment-guard').mutable(db, orderDoc);
    // Leave uncertain settlement for the existing shop review workflow.
    if (
      orderDoc.coupon_request_digest &&
      (orderDoc.transaction_id ||
        orderDoc.paid_amount ||
        (orderDoc.payment_pending &&
          Number(orderDoc.payment_pending) !== Number(orderDoc.sales_total)))
    ) {
      if (how.alreadyKnown || orderDoc.payment_status !== 'Unpaid') {
        return {
          status: false,
          message: 'Review the payment before cancelling this order.',
          data: null,
        };
      }
      const asked = await this.requestCustomerCancel(orderDoc);
      if (asked.status) asked.data.requested = true;
      return asked;
    }
    const at = new Date();
    const lines = Array.isArray(orderDoc.items) ? orderDoc.items : [];
    const changes = lines
      .map((line) => {
        const qty = Number(line.item_quantity != null ? line.item_quantity : line.quantity || 0);
        if (!(qty > 0)) return null;
        const unit = Number(line.unit_price != null ? line.unit_price : line.item_price || 0);
        return {
          item_id: String(line.item_id || ''),
          item_name: String(line.item_name || line.name || ''),
          item_quantity: qty,
          process: 'cancel',
          item_code: String(line.item_sku || ''),
          unit: String(line.item_unit || 'qty'),
          price: unit,
          total: round(unit * qty),
        };
      })
      .filter(Boolean);

    const log = Array.isArray(orderDoc.changes) ? [...orderDoc.changes] : [];
    if (changes.length) log.push({ timestamp: at, items: changes });

    const cancellation = {
      $set: {
        sale_process: 'cancelled',
        /*
         * THE SHOP HAS TO LEARN THIS, AND IT NEVER DID.
         *
         * Owner: "when i asked cancel, deskto didnt show anthing."
         *
         * Inside the window a customer's cancellation simply happens - no
         * request, nothing to decide - and the only thing told about it
         * was the PRINTER, over the desktop process bus. Nothing reached a
         * screen: no badge, no chime, no row in the queue. The order left
         * the floor silently, and it is the worse of the two cases,
         * because the ticket printed the moment the order landed and
         * somebody may already be cooking it.
         *
         * So it is stamped, and the queue carries it (pendingOnlineOrders)
         * until a person has seen it. There is nothing here to approve;
         * there is something to KNOW.
         */
        /* Only where the shop has not been part of it; see the note on
             this function's `alreadyKnown`. */
        ...(how.alreadyKnown ? {} : { customer_cancelled_at: new Date(), cancel_seen: false }),
        payment_status: 'Cancelled',
        payment_pending: 0,
        changes: log,
        updated_date: at,
        updated_by: 'Customer',
      },
    };
    const result =
      orderDoc.coupon_request_digest && orderDoc.coupon_id
        ? await coupons.cancelUnpaidOrder(db, orderDoc, cancellation)
        : await salesCollection.updateOne(
            { _id: orderDoc._id, captain_payment_plan: { $exists: false } },
            cancellation
          );
    if (!result.modifiedCount) return { status: false, message: 'nothing_changed', data: null };

    notifyKotReady({
      branchId: String(orderDoc.branch_id || ''),
      saleId: String(orderDoc._id),
      reason: 'cancelled',
      table: orderDoc.table_number,
      items: changes,
      revision: log.length,
      whole: true,
    });

    return {
      status: true,
      message: 'Order cancelled',
      data: {
        order_id: String(orderDoc._id),
        token_id: String(orderDoc.token_id || ''),
        cancelled: true,
        total: 0,
      },
    };
  }

  async getFrequentItemsForBranch(branchId, limit, { SaleModel } = {}) {
    try {
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const branchObjectId = mongoose.Types.ObjectId.isValid(String(branchId))
        ? new mongoose.Types.ObjectId(String(branchId))
        : branchId;

      const pipeline = [
        {
          $match: {
            branch_id: branchObjectId,
            ...reportableSales(),
            license: BaseModel.license,
          },
        },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.item_id',
            name: { $first: '$items.item_name' },
            count: { $sum: 1 },
            price: { $first: '$items.item_price' },
          },
        },
        { $sort: { count: -1 } },
        { $limit: Number(limit) || 10 },
        {
          $project: {
            _id: 0,
            item_id: '$_id',
            name: 1,
            count: 1,
            price: 1,
          },
        },
      ];

      const items = await salesCollection.aggregate(pipeline).toArray();
      return { status: true, message: 'Frequent items fetched', data: items };
    } catch (error) {
      console.error('Error in getFrequentItemsForBranch:', error);
      return { status: false, message: error.message, data: [] };
    }
  }

  async getKotDiscountReports(data, options, { SaleModel } = {}) {
    try {
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const FromDate = BaseModel.startingDate(data.starting_date, BaseModel.currentTimeZone);
      const ToDate = BaseModel.endingDate(data.ending_date, BaseModel.currentTimeZone);

      const branchObjectIds = (data.branchid || []).map(
        (id) => new mongoose.Types.ObjectId(String(id))
      );

      const discountFilter = {
        $or: [
          { sale_extra_discount: { $gt: 0 } },
          { 'items.item_discount': { $gt: 0 } },
          { 'items.item_discount_percentage': { $gt: 0 } },
        ],
      };

      const filters = {
        $and: [
          { branch_id: { $in: branchObjectIds } },
          reportableSales(),
          { was_kot_proceeded: true },
          { updated_date: { $gte: FromDate, $lte: ToDate } },
          { license: BaseModel.license },
          discountFilter,
        ],
      };

      const limit = options.limit || 5;
      const page = options.page || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const pipeline = [
        { $match: filters },
        { $unwind: '$items' },
        {
          $addFields: {
            price_num: {
              $let: {
                vars: {
                  taxPct: { $ifNull: ['$items.tax', 0] },
                  line: {
                    $multiply: [
                      { $toDouble: { $ifNull: ['$items.item_price', 0] } },
                      { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
                    ],
                  },
                },
                in: {
                  $cond: [
                    {
                      $gt: [
                        {
                          $add: [1, { $divide: ['$$taxPct', 100] }],
                        },
                        0,
                      ],
                    },
                    {
                      $divide: ['$$line', { $add: [1, { $divide: ['$$taxPct', 100] }] }],
                    },
                    0,
                  ],
                },
              },
            },
          },
        },
        {
          $group: {
            _id: {
              id: '$_id',
              sales_id: '$sales_id',
              date: '$date',
              updated_date: '$updated_date',
              table_number: '$table_number',
            },
            item_discount_total: {
              $sum: {
                $cond: [
                  { if: { $gt: ['$items.item_discount', 0] } },
                  {
                    then: {
                      $multiply: [
                        { $toDouble: { $ifNull: ['$items.item_discount', 0] } },
                        { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
                      ],
                    },
                  },
                  {
                    else: {
                      $cond: [
                        {
                          if: {
                            $and: [
                              {
                                $gt: ['$items.item_discount_percentage', 0],
                              },
                              { $eq: ['$items.tax_type', 'exclusive'] },
                            ],
                          },
                        },
                        {
                          then: {
                            $divide: [
                              {
                                $multiply: [
                                  {
                                    $toDouble: {
                                      $ifNull: ['$items.total_amount', 0],
                                    },
                                  },
                                  {
                                    $toDouble: {
                                      $ifNull: ['$items.item_discount_percentage', 0],
                                    },
                                  },
                                ],
                              },
                              100,
                            ],
                          },
                        },
                        {
                          else: {
                            $cond: [
                              {
                                if: {
                                  $and: [
                                    {
                                      $gt: ['$items.item_discount_percentage', 0],
                                    },
                                    { $eq: ['$items.tax_type', 'inclusive'] },
                                  ],
                                },
                              },
                              {
                                then: {
                                  $divide: [
                                    {
                                      $multiply: [
                                        '$price_num',
                                        {
                                          $toDouble: {
                                            $ifNull: ['$items.item_discount_percentage', 0],
                                          },
                                        },
                                      ],
                                    },
                                    100,
                                  ],
                                },
                              },
                              { else: 0 },
                            ],
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            },
            extra_discount_total: {
              $first: { $toDouble: { $ifNull: ['$sale_extra_discount', 0] } },
            },
            net_amount: {
              $first: { $toDouble: { $ifNull: ['$sales_total', 0] } },
            },
            extra_discount_type: {
              $first: { $ifNull: ['$extra_discount_type', ''] },
            },
            extra_discount: {
              $first: { $toDouble: { $ifNull: ['$extra_discount', 0] } },
            },
            has_item_percent: {
              $max: {
                $cond: [
                  { if: { $gt: ['$items.item_discount_percentage', 0] } },
                  { then: 1 },
                  { else: 0 },
                ],
              },
            },
          },
        },
        { $sort: { '_id.updated_date': -1, '_id.sales_id': -1 } },
        { $skip: skip },
        { $limit: limit },
      ];

      const results = await salesCollection
        .aggregate(pipeline, {
          allowDiskUse: true,
        })
        .toArray();

      const salesValues = [];
      let totalAmount = 0;
      let totalDiscountPrice = 0;
      let totalNetAmount = 0;

      for (const c of results) {
        const updatedDate = c._id?.updated_date || c._id?.date || null;
        const itemDisc = c.item_discount_total || 0;
        const extraDisc = c.extra_discount_total || 0;
        const netAmount = c.net_amount || 0;
        const tableNumber = String(c._id?.table_number || '').trim();
        const extraDiscountType = c.extra_discount_type || '';
        const extraDiscountRaw = c.extra_discount || 0;
        const hasItemPercent = c.has_item_percent || 0;

        let formattedTable = 'TA';
        if (tableNumber !== '') {
          const lowerTable = tableNumber.toLowerCase();
          if (lowerTable === 'take away' || lowerTable === 'takeaway') {
            formattedTable = 'TA';
          } else {
            formattedTable = tableNumber;
          }
        }

        const totalDiscount = itemDisc + extraDisc;
        const totalAmountValue = netAmount + totalDiscount;

        salesValues.push({
          id: c._id.id,
          sales_id: c._id.sales_id,
          table_number: formattedTable,
          string_date: updatedDate ? formatDate(updatedDate) : null,
          total_amount: Math.round(totalAmountValue * 100) / 100,
          item_discount_total: Math.round(itemDisc * 100) / 100,
          extra_discount_total: Math.round(extraDisc * 100) / 100,
          total_discount: Math.round(totalDiscount * 100) / 100,
          net_amount: Math.round(netAmount * 100) / 100,
          extra_discount_type: extraDiscountType,
          extra_discount_value: Math.round(extraDiscountRaw * 100) / 100,
          has_item_percent: hasItemPercent,
        });

        totalAmount += totalAmountValue;
        totalDiscountPrice += totalDiscount;
        totalNetAmount += netAmount;
      }

      const countPipeline = [{ $match: filters }, { $group: { _id: { id: '$_id' } } }];
      const countResults = await salesCollection.aggregate(countPipeline).toArray();
      const total = countResults.length;

      return {
        status: true,
        total,
        current_page: page,
        total_pages: Math.ceil(total / limit),
        per_page: limit,
        list: salesValues,
        totals: {
          total_amount: Math.round(totalAmount * 100) / 100,
          total_discount_price: Math.round(totalDiscountPrice * 100) / 100,
          total_net_amount: Math.round(totalNetAmount * 100) / 100,
          total_count: salesValues.length,
        },
        message: 'Get successfully',
      };
    } catch (error) {
      console.error('Error in getKotDiscountReports:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to fetch KOT discount reports',
      };
    }
  }

  async kotTablewiseDetailsPage(data, { SaleModel } = {}) {
    try {
      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const FromDate = BaseModel.startingDate(data.starting_date, BaseModel.currentTimeZone);
      const ToDate = BaseModel.endingDate(data.ending_date, BaseModel.currentTimeZone);

      const branchId = new mongoose.Types.ObjectId(String(data.branchid));

      const filters = {
        $and: [
          reportableSales(),
          { date: { $gte: FromDate, $lte: ToDate } },
          { branch_id: branchId },
          { license: BaseModel.license },
          { was_kot_proceeded: true },
        ],
      };

      let tablesParam = data.tables || [];
      if (!Array.isArray(tablesParam)) {
        tablesParam = [tablesParam];
      }
      const tableNumbers = [];
      for (const t of tablesParam) {
        if (t !== null && t !== undefined) {
          const tStr = String(t).trim();
          if (tStr !== '') {
            tableNumbers.push(tStr);
          }
        }
      }
      if (tableNumbers.length > 0) {
        filters.$and.push({ table_number: { $in: tableNumbers } });
      }

      /*
       * $nin, not two $ne keys.
       *
       * This was `{ $exists: true, $ne: null, $ne: "" }`. The two $ne are the
       * same key in one object literal, so the second silently replaced the
       * first and only the empty string was excluded - every row with a null
       * table_number passed a filter written to exclude exactly those.
       */
      filters.$and.push({
        table_number: { $exists: true, $nin: [null, ''] },
      });

      const pipeline = [
        { $match: filters },
        { $unwind: '$items' },
        {
          $addFields: {
            price_num: {
              $let: {
                vars: {
                  taxPct: { $ifNull: ['$items.tax', 0] },
                  line: {
                    $multiply: [
                      { $toDouble: { $ifNull: ['$items.item_price', 0] } },
                      { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
                    ],
                  },
                },
                in: {
                  $cond: [
                    {
                      $gt: [
                        {
                          $add: [1, { $divide: ['$$taxPct', 100] }],
                        },
                        0,
                      ],
                    },
                    {
                      $divide: ['$$line', { $add: [1, { $divide: ['$$taxPct', 100] }] }],
                    },
                    0,
                  ],
                },
              },
            },
          },
        },
        {
          $group: {
            _id: {
              id: '$_id',
              sales_id: '$sales_id',
              date: '$date',
              updated_date: '$updated_date',
              table_number: '$table_number',
              dine_type: '$dine_type',
              person_count: '$person_count',
              item_id: '$items.item_id',
              item_name: '$items.item_name',
              item_price: '$items.item_price',
            },
            qty: {
              $sum: { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
            },
            line_total: {
              $sum: { $toDouble: { $ifNull: ['$items.total_amount', 0] } },
            },
            base_total: {
              $sum: {
                $multiply: [
                  { $toDouble: { $ifNull: ['$items.item_price', 0] } },
                  { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
                ],
              },
            },
            pre_tax_total: {
              $sum: '$price_num',
            },
            tax_total: {
              $sum: {
                $let: {
                  vars: {
                    priceTotal: {
                      $multiply: [
                        { $toDouble: { $ifNull: ['$items.item_price', 0] } },
                        { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
                      ],
                    },
                    itemDiscount: {
                      $cond: {
                        if: { $gt: ['$items.item_discount', 0] },
                        then: {
                          $multiply: [
                            {
                              $toDouble: {
                                $ifNull: ['$items.item_discount', 0],
                              },
                            },
                            {
                              $toDouble: {
                                $ifNull: ['$items.item_quantity', 0],
                              },
                            },
                          ],
                        },
                        else: 0,
                      },
                    },
                    taxRate: { $toDouble: { $ifNull: ['$items.tax', 0] } },
                  },
                  in: {
                    $cond: {
                      if: { $eq: ['$items.tax_type', 'inclusive'] },
                      then: {
                        $divide: [
                          {
                            $multiply: [
                              {
                                $subtract: ['$$priceTotal', '$$itemDiscount'],
                              },
                              '$$taxRate',
                            ],
                          },
                          { $add: [100, '$$taxRate'] },
                        ],
                      },
                      else: {
                        $divide: [
                          {
                            $multiply: [
                              {
                                $subtract: ['$$priceTotal', '$$itemDiscount'],
                              },
                              '$$taxRate',
                            ],
                          },
                          100,
                        ],
                      },
                    },
                  },
                },
              },
            },
            item_discount_total: {
              $sum: {
                $cond: {
                  if: { $gt: ['$items.item_discount', 0] },
                  then: {
                    $multiply: [
                      { $toDouble: { $ifNull: ['$items.item_discount', 0] } },
                      { $toDouble: { $ifNull: ['$items.item_quantity', 0] } },
                    ],
                  },
                  else: {
                    $cond: {
                      if: {
                        $and: [
                          { $gt: ['$items.item_discount_percentage', 0] },
                          { $eq: ['$items.tax_type', 'exclusive'] },
                        ],
                      },
                      then: {
                        $divide: [
                          {
                            $multiply: [
                              {
                                $toDouble: {
                                  $ifNull: ['$items.total_amount', 0],
                                },
                              },
                              {
                                $toDouble: {
                                  $ifNull: ['$items.item_discount_percentage', 0],
                                },
                              },
                            ],
                          },
                          100,
                        ],
                      },
                      else: {
                        $cond: {
                          if: {
                            $and: [
                              {
                                $gt: ['$items.item_discount_percentage', 0],
                              },
                              { $eq: ['$items.tax_type', 'inclusive'] },
                            ],
                          },
                          then: {
                            $divide: [
                              {
                                $multiply: [
                                  '$price_num',
                                  {
                                    $toDouble: {
                                      $ifNull: ['$items.item_discount_percentage', 0],
                                    },
                                  },
                                ],
                              },
                              100,
                            ],
                          },
                          else: 0,
                        },
                      },
                    },
                  },
                },
              },
            },
            extra_discount_total: {
              $first: { $toDouble: { $ifNull: ['$sale_extra_discount', 0] } },
            },
            sales_total: {
              $first: { $toDouble: { $ifNull: ['$sales_total', 0] } },
            },
            payment_mode: {
              $first: { $ifNull: ['$payment_mode', ''] },
            },
            multi_payment: {
              $first: { $ifNull: ['$multi_payment', null] },
            },
          },
        },
        {
          $sort: {
            '_id.table_number': 1,
            '_id.updated_date': 1,
            '_id.sales_id': 1,
            '_id.item_name': 1,
          },
        },
      ];

      const results = await salesCollection
        .aggregate(pipeline, {
          allowDiskUse: true,
        })
        .toArray();

      const list = results.map((row) => {
        const id = row._id || {};
        const updatedDate = id.updated_date || id.date || null;
        const personCount = parseInt(id.person_count) || 0;

        let qty = row.qty || 0;
        const lineTotal = row.line_total || 0;
        const baseTotal = row.base_total || 0;
        const preTaxTotal = row.pre_tax_total || 0;
        let taxTotal = row.tax_total || 0;
        let itemDisc = row.item_discount_total || 0;
        let extraDisc = row.extra_discount_total || 0;

        if (qty < 0) qty = 0;
        if (taxTotal < 0) taxTotal = 0;
        if (itemDisc < 0) itemDisc = 0;
        if (extraDisc < 0) extraDisc = 0;

        let salesTotal = row.sales_total || 0;
        if (salesTotal < 0) salesTotal = 0;

        let baseLineAmount = preTaxTotal;
        if (baseLineAmount <= 0) baseLineAmount = baseTotal;
        if (baseLineAmount <= 0) baseLineAmount = lineTotal - taxTotal + itemDisc;
        if (baseLineAmount < 0) baseLineAmount = 0;

        const amountDisplay = Math.round(baseLineAmount * 100) / 100;
        let amountWithoutTax = amountDisplay - itemDisc;
        if (amountWithoutTax < 0) amountWithoutTax = 0;

        let taxRecalc = lineTotal - amountWithoutTax;
        if (taxRecalc < 0) taxRecalc = 0;

        return {
          id: id.id,
          sales_id: id.sales_id || '',
          table_number: id.table_number || '',
          string_date: updatedDate ? formatDate(updatedDate) : null,
          item_name: id.item_name || '',
          qty: qty,
          amount: Math.round(amountDisplay * 100) / 100,
          tax: Math.round(taxRecalc * 100) / 100,
          discount: Math.round(itemDisc * 100) / 100,
          extra_discount: Math.round(extraDisc * 100) / 100,
          total: Math.round(lineTotal * 100) / 100,
          order_type: id.dine_type || '',
          pax: personCount,
          sales_total: Math.round(salesTotal * 100) / 100,
          payment_mode: row.payment_mode || '',
          multi_payment: row.multi_payment || null,
        };
      });

      return {
        status: true,
        data: {
          list,
          total: list.length,
        },
        message: 'Get successfully',
      };
    } catch (error) {
      console.error('Error in kotTablewiseDetailsPage:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to fetch KOT table-wise details',
      };
    }
  }

  async pendingCustomerCategoryReportPage(data, options, { SaleModel } = {}) {
    try {
      const timeZone = BaseModel.currentTimeZone || 'Asia/Kolkata';
      const fromTs = BaseModel.startingDate
        ? BaseModel.startingDate(data.starting_date, timeZone)
        : Date.parse(data.starting_date || '') || 0;
      const toTs = BaseModel.endingDate
        ? BaseModel.endingDate(data.ending_date, timeZone)
        : Date.parse(data.ending_date || '') || Date.now();

      const fromDate = new Date(fromTs || 0);
      const toDate = new Date(toTs || Date.now());

      const rawBranch = data.branchid;
      const branchIds = Array.isArray(rawBranch) ? rawBranch : rawBranch ? [rawBranch] : [];

      const branchObjectIds = branchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      const andConditions = [];
      andConditions.push(reportableSales());
      if (branchObjectIds.length) {
        andConditions.push({ branch_id: { $in: branchObjectIds } });
      }
      andConditions.push({
        updated_date: { $gte: fromDate, $lte: toDate },
      });
      andConditions.push({ category_id: { $ne: '' } });
      andConditions.push({
        $or: [
          { payment_status: 'Partialy Paid' },
          { payment_status: PAYMENT_STATUS.PENDING },
          { payment_pending: { $gt: 0 } },
        ],
      });
      if (BaseModel.license) {
        andConditions.push({ license: BaseModel.license });
      }

      const filters = { $and: andConditions };

      const limit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : BaseModel.limit;
      const page = parseInt(options.page, 10) > 0 ? parseInt(options.page, 10) : 1;
      const skip = Math.max(0, (page - 1) * limit);

      const db = await BaseModel.getDb();
      const salesCollection = db.collection('sales');

      const pipeline = [
        { $match: filters },
        {
          $group: {
            _id: {
              category_id: '$category_id',
              category_name: '$category_name',
            },
            number_of_items: { $sum: '$number_of_items' },
            pending_amount: { $sum: reportSaleTotal() },
            partial_amount: { $sum: '$partial_balance' },
            due_amount: { $sum: '$payment_pending' },
          },
        },
        { $sort: { pending_amount: -1 } },
        { $skip: skip },
        { $limit: limit },
      ];

      const aggResults = await salesCollection.aggregate(pipeline).toArray();

      const list = (aggResults || []).map((doc) => {
        const id = doc._id || {};
        return {
          category_id: id.category_id ? id.category_id.toString() : '',
          category_name: id.category_name || '',
          sales_payment: round(doc.pending_amount || 0, 2),
          partial_balance: round(doc.partial_amount || 0, 2),
          due_balance: round(doc.due_amount || 0, 2),
          sales_count: doc.number_of_items || 0,
        };
      });

      const countPipeline = [
        { $match: filters },
        {
          $group: {
            _id: {
              category_id: '$category_id',
              category_name: '$category_name',
            },
          },
        },
        { $count: 'total' },
      ];

      const countDocs = await salesCollection.aggregate(countPipeline).toArray();
      const total = (countDocs[0] && countDocs[0].total) || 0;

      return {
        status: true,
        total,
        current_page: page,
        total_pages: limit ? Math.ceil(total / limit) : 0,
        per_page: limit,
        list,
      };
    } catch (error) {
      console.error('Error in pendingCustomerCategoryReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async kioskReportPage(value, options, { SaleModel } = {}) {
    try {
      const baseModel = new BaseModel('sales');

      const FromDate = baseModel.startingDate(
        value.starting_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );
      const ToDate = baseModel.endingDate(
        value.ending_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );

      const branchIds = [];
      if (Array.isArray(value.branchid)) {
        value.branchid.forEach((id) => {
          if (id && mongoose.Types.ObjectId.isValid(String(id))) {
            branchIds.push(new mongoose.Types.ObjectId(String(id)));
          }
        });
      }

      /*
       * Self-service sales: a machine in the shop AND a customer own phone.
       * Both, always - naming this report after either one alone loses the
       * other, which has happened.
       *
       * channelFilter matches the modern `channel` field and, for sales
       * written before it existed, the legacy `sale_method`. Years of
       * trading carry only the old one, and a filter that could not see them
       * would show a shop its history as an empty page with no error.
       */
      let methodFilter = {};
      if (value.kiosk_method) {
        methodFilter = salesChannels.channelFilter(
          salesChannels.channelOf({ sale_method: value.kiosk_method, channel: value.kiosk_method })
        );
      } else {
        methodFilter = salesChannels.channelFilter(salesChannels.SELF_SERVICE_CHANNELS);
      }

      const filters = {
        $and: [
          { branch_id: { $in: branchIds } },
          reportableSales(),
          methodFilter,
          {
            updated_date: { $gte: new Date(FromDate), $lte: new Date(ToDate) },
            license: BaseModel.license,
          },
        ],
      };

      const checkResponse = await baseModel.checkPlan('sales', 'report');
      const limitCheck = { limit: checkResponse };

      const fields = BaseModel.getSelectFields(
        SaleModel?.LegacySaleModel?.fields || SaleModel?.fields || {}
      );

      const pageOptions = {
        limit: parseInt(options.limit, 10) || 5,
        page: parseInt(options.page, 10) || 1,
        sort: { updated_date: -1 },
      };

      const response = await baseModel.page('sales', limitCheck, filters, pageOptions, fields);
      return response;
    } catch (error) {
      console.error('Error in kioskReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message,
      };
    }
  }

  async kiosksSummaryReportsPage(value, { SaleModel } = {}) {
    try {
      const baseModel = new BaseModel('sales');

      const FromDate = baseModel.startingDate(
        value.starting_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );
      const ToDate = baseModel.endingDate(
        value.ending_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );

      const branchIds = [];
      if (Array.isArray(value.branchid)) {
        value.branchid.forEach((id) => {
          if (id && mongoose.Types.ObjectId.isValid(String(id))) {
            branchIds.push(new mongoose.Types.ObjectId(String(id)));
          }
        });
      }

      /*
       * Self-service sales: a machine in the shop AND a customer own phone.
       * Both, always - naming this report after either one alone loses the
       * other, which has happened.
       *
       * channelFilter matches the modern `channel` field and, for sales
       * written before it existed, the legacy `sale_method`. Years of
       * trading carry only the old one, and a filter that could not see them
       * would show a shop its history as an empty page with no error.
       */
      let methodFilter = {};
      if (value.kiosk_method) {
        methodFilter = salesChannels.channelFilter(
          salesChannels.channelOf({ sale_method: value.kiosk_method, channel: value.kiosk_method })
        );
      } else {
        methodFilter = salesChannels.channelFilter(salesChannels.SELF_SERVICE_CHANNELS);
      }

      const condition = {
        branch_id: { $in: branchIds },
        ...reportableSales(['Add', 'Edit', 'PartialReturn', 'FullReturn']),
        ...methodFilter,
        date: { $gte: new Date(FromDate), $lte: new Date(ToDate) },
        license: BaseModel.license,
      };

      const collection = await baseModel.getCollection('sales');

      const salesSummary = await collection
        .aggregate(
          [
            { $match: condition },
            {
              $addFields: {
                sales_total_num: {
                  ...reportSaleTotal(),
                },
                tax_num: { $toDouble: { $ifNull: ['$tax', 0] } },
                items_return_total_num: {
                  $toDouble: {
                    $ifNull: [
                      {
                        $cond: {
                          if: { $isArray: '$items_return_total' },
                          then: { $arrayElemAt: ['$items_return_total', 0] },
                          else: '$items_return_total',
                        },
                      },
                      0,
                    ],
                  },
                },
                discount_num: {
                  $toDouble: { $ifNull: ['$discount', 0] },
                },
                company_price_total_num: {
                  $toDouble: {
                    $ifNull: [
                      {
                        $cond: {
                          if: { $isArray: '$total_companyprice' },
                          then: { $arrayElemAt: ['$total_companyprice', 0] },
                          else: '$total_companyprice',
                        },
                      },
                      0,
                    ],
                  },
                },
              },
            },
            {
              $group: {
                _id: null,
                sales_include_tax: { $sum: '$sales_total_num' },
                sales_exclude_tax: {
                  $sum: {
                    $subtract: ['$sales_total_num', '$tax_num'],
                  },
                },
                net_sales: {
                  $sum: {
                    $subtract: ['$sales_total_num', { $add: ['$tax_num'] }],
                  },
                },
                net_sales_tax: { $sum: '$tax_num' },
                discounts: { $sum: '$discount_num' },
                gross_profit: {
                  $sum: {
                    $subtract: [
                      {
                        $subtract: ['$sales_total_num', { $add: ['$tax_num'] }],
                      },
                      '$company_price_total_num',
                    ],
                  },
                },
                refunds: { $sum: '$items_return_total_num' },
                cogs: { $sum: '$company_price_total_num' },
              },
            },
          ],
          { allowDiskUse: true }
        )
        .toArray();

      const result = salesSummary[0] || {};

      const paymentModeSummary = await collection
        .aggregate([
          { $match: condition },
          {
            $addFields: {
              sales_total_num: {
                ...reportSaleTotal(),
              },
            },
          },
          {
            $group: {
              _id: '$payment_mode',
              amount: { $sum: '$sales_total_num' },
            },
          },
        ])
        .toArray();

      const paymentModeTotals = {};
      paymentModeSummary.forEach((row) => {
        const mode = row._id || 'Unknown';
        paymentModeTotals[mode] = Math.round(row.amount * 100) / 100;
      });

      return {
        status: true,
        data: {
          sales_include_tax: result.sales_include_tax || 0,
          sales_exclude_tax: result.sales_exclude_tax || 0,
          net_sales: result.net_sales || 0,
          net_sales_tax: result.net_sales_tax || 0,
          discounts: result.discounts || 0,
          gross_profit: result.gross_profit || 0,
          refunds: result.refunds || 0,
          cogs: result.cogs || 0,
          payment_mode_totals: paymentModeTotals,
        },
        message: 'Sales summary report retrieved successfully',
      };
    } catch (error) {
      console.error('Error in kiosksSummaryReportsPage:', error);
      return {
        status: false,
        data: null,
        message: 'Error: ' + error.message,
      };
    }
  }

  async kiosksGraphicalReportsPage(value, { SaleModel } = {}) {
    try {
      const baseModel = new BaseModel('sales');

      const FromDate = baseModel.startingDate(
        value.starting_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );
      const ToDate = baseModel.endingDate(
        value.ending_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );

      const branchIds = [];
      if (Array.isArray(value.branchid)) {
        value.branchid.forEach((id) => {
          if (id && mongoose.Types.ObjectId.isValid(String(id))) {
            branchIds.push(new mongoose.Types.ObjectId(String(id)));
          }
        });
      }

      /*
       * Self-service sales: a machine in the shop AND a customer own phone.
       * Both, always - naming this report after either one alone loses the
       * other, which has happened.
       *
       * channelFilter matches the modern `channel` field and, for sales
       * written before it existed, the legacy `sale_method`. Years of
       * trading carry only the old one, and a filter that could not see them
       * would show a shop its history as an empty page with no error.
       */
      let methodFilter = {};
      if (value.kiosk_method) {
        methodFilter = salesChannels.channelFilter(
          salesChannels.channelOf({ sale_method: value.kiosk_method, channel: value.kiosk_method })
        );
      } else {
        methodFilter = salesChannels.channelFilter(salesChannels.SELF_SERVICE_CHANNELS);
      }

      const condition = {
        branch_id: { $in: branchIds },
        ...reportableSales(),
        ...methodFilter,
        date: { $gte: new Date(FromDate), $lte: new Date(ToDate) },
        license: BaseModel.license,
      };

      const collection = await baseModel.getCollection('sales');

      const pipeline = [
        { $match: condition },
        {
          $project: {
            payment_mode: 1,
            amount: reportSaleTotal(),
            datetime: {
              $dateToString: {
                format: '%Y-%m-%d %H:00',
                date: { $toDate: '$updated_date' },
                timezone: BaseModel.currentTimeZone || 'Asia/Kolkata',
              },
            },
          },
        },
        {
          $group: {
            _id: {
              datetime: '$datetime',
              payment_mode: '$payment_mode',
            },
            total: { $sum: '$amount' },
          },
        },
        {
          $group: {
            _id: '$_id.datetime',
            payments: {
              $push: {
                mode: '$_id.payment_mode',
                amount: '$total',
              },
            },
          },
        },
        {
          $sort: { _id: 1 },
        },
      ];

      const results = await collection.aggregate(pipeline, { allowDiskUse: true }).toArray();

      const data = {
        labels: [],
        cash: [],
        upi: [],
      };

      results.forEach((entry) => {
        const hourLabel = entry._id;
        data.labels.push(hourLabel);

        let cashAmount = 0;
        let upiAmount = 0;

        entry.payments.forEach((payment) => {
          if (payment.mode && payment.mode.toLowerCase() === 'cash') {
            cashAmount = Math.round(payment.amount * 100) / 100;
          } else if (payment.mode && payment.mode.toLowerCase() === 'upi') {
            upiAmount = Math.round(payment.amount * 100) / 100;
          }
        });

        data.cash.push(cashAmount);
        data.upi.push(upiAmount);
      });

      return {
        status: true,
        data,
        message: 'Kiosk hourly payment chart data fetched successfully',
      };
    } catch (error) {
      console.error('Error in kiosksGraphicalReportsPage:', error);
      return {
        status: false,
        data: null,
        message: 'Error: ' + error.message,
      };
    }
  }

  async itemExpiryReportPage(data, options, { SaleModel } = {}) {
    try {
      // Mirror legacy Sale.itemExpiryReportPage behaviour but keep logic in
      // the repository layer instead of on the Mongoose model.
      const baseModel = new BaseModel('items');

      const fromDate = baseModel.startingDate(
        data.starting_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );
      const toDate = baseModel.endingDate(
        data.ending_date,
        BaseModel.currentTimeZone || 'Asia/Kolkata'
      );

      let branchId = data.branchid;
      if (Array.isArray(branchId)) {
        branchId = branchId[0];
      }
      if (branchId && typeof branchId === 'string' && mongoose.Types.ObjectId.isValid(branchId)) {
        branchId = new mongoose.Types.ObjectId(branchId);
      }

      const limit = parseInt(options.limit, 10) || 5;
      const page = parseInt(options.page, 10) || 1;
      const skip = Math.max(0, (page - 1) * limit);

      const collection = await baseModel.getCollection('items');

      // items_expiry_date may be stored as a BSON Date (PHP legacy) or as a
      // string "YYYY-MM-DD" (Node.js created items).  Use $or to match both.
      const fromDateObj = new Date(fromDate);
      const toDateObj = new Date(toDate);
      const fromDateStr = fromDateObj.toISOString().split('T')[0];
      const toDateStr = toDateObj.toISOString().split('T')[0];

      const filters = {
        $or: [
          { items_expiry_date: { $gte: fromDateObj, $lte: toDateObj } },
          { items_expiry_date: { $gte: fromDateStr, $lte: toDateStr } },
        ],
        available_quantity: { $gt: 0 },
        'branch_access.branch_id': branchId,
      };

      const total = await collection.countDocuments(filters);

      const expiredItems = await collection
        .find(filters, {
          projection: {
            name: 1,
            available_quantity: 1,
            category_name: 1,
            items_expiry_date: 1,
          },
          skip,
          limit,
        })
        .toArray();

      const itemData = expiredItems.map((item) => {
        const expiryDate =
          item.items_expiry_date instanceof Date
            ? item.items_expiry_date.toISOString().split('T')[0]
            : new Date(item.items_expiry_date).toISOString().split('T')[0];

        return {
          item_name: item.name || '',
          available_quantity: item.available_quantity || 0,
          category_name: item.category_name || '',
          expiry_date: expiryDate,
        };
      });

      return {
        status: true,
        total,
        current_page: page,
        total_pages: Math.ceil(total / limit),
        per_page: limit,
        list: itemData,
      };
    } catch (error) {
      console.error('Error in itemExpiryReportPage:', error);
      return {
        status: false,
        data: null,
        message: error.message || 'Failed to fetch item expiry report',
      };
    }
  }

  async salePage(filters, options, branchId, { SaleModel } = {}) {
    try {
      const Model = this.getModel(SaleModel);

      const limit = parseInt(options?.limit, 10) || 10;
      const page = parseInt(options?.page, 10) || 1;
      const skip = (page - 1) * limit;
      const sort = options?.sort || { _id: -1 };

      const query = { ...(await demoData.filterCurrent('sales')) };

      // Apply branchId filter
      if (branchId) {
        const { ObjectId } = require('mongodb');
        if (ObjectId.isValid(String(branchId))) {
          query.branch_id = new mongoose.Types.ObjectId(String(branchId));
        } else {
          query.branch_id = branchId;
        }
      }

      // Apply filters
      if (filters && typeof filters === 'object') {
        for (const [key, value] of Object.entries(filters)) {
          if (key === 'branch_id') continue; // already handled
          /*
           * TAKEAWAY IS SPELLED TWO WAYS AND ONLY ONE READER KNEW.
           *
           * getTablesWithActiveOrders has always accepted both - the line
           * reads `dType === 'Take away' || dType === 'Takeaway'` - which is
           * the shape of a field that holds both in real data. This path
           * matched whichever single string the caller happened to send.
           *
           * So the handset's floor drew a takeaway card, because the query
           * behind it takes both, and tapping it asked for exactly
           * "Take away" and got nothing. Owner: "one order show as take away,
           * when tap, inside shows no active orders."
           *
           * Widened here rather than in the app, because the app that is
           * asking the wrong question is already installed on handsets and
           * this is the half that can be fixed without reinstalling any of
           * them.
           */
          if (key === 'dine_type' && TAKEAWAY_SAID.includes(value)) {
            query[key] = { $in: TAKEAWAY_SAID };
            continue;
          }
          query[key] = value;
        }
      }

      // Add license filter
      if (BaseModel.license) {
        query.license = BaseModel.license;
      }

      const [docs, total] = await Promise.all([
        Model.find(query).sort(sort).skip(skip).limit(limit).lean(),
        Model.countDocuments(query),
      ]);

      return {
        status: true,
        message: docs.length ? 'Records fetched' : 'No records found',
        data: {
          list: docs.map((sale) => ({
            ...sale,
            assigned_staff: sale.assigned_staff,
            preparation_notes: true,
            kitchen_rounds: require('../helpers/kitchen-rounds').rounds(sale),
            item_transfer: true,
          })),
          total,
          per_page: limit,
          current_page: page,
          total_pages: Math.max(Math.ceil(total / limit), 1),
        },
      };
    } catch (error) {
      console.error('Error in salePage:', error);
      return { status: false, message: error.message, data: null };
    }
  }

  /**
   * The next bill number for a branch: the counter and the format together.
   *
   * THE ONLY DOOR. Both the till and the customer's own ordering page come
   * through here, and they have to: they share one counter, so a year that
   * resets on one path and not the other would have the till issuing numbers
   * the year had already used. sale.service.js used to take the number and
   * build it itself, which is how the two would have drifted.
   *
   * `fallbackPrefix` exists for those callers, which hold the shop's prefix
   * already and would rather not have this read the branch to find the same
   * answer twice.
   */
  async generateSalesIdForBranch(
    branchIdRaw,
    { reseed = false, fallbackPrefix, numberingContext } = {}
  ) {
    if (!branchIdRaw) {
      throw new Error('branchId is required to generate sales_id');
    }

    if (numberingContext && (!numberingContext.db || !numberingContext.license))
      throw new Error('A database and licence are required for scoped bill numbering');
    const db = numberingContext?.db || (await BaseModel.getDb());
    const branches = db.collection('branches');
    const salesCollection = db.collection('sales');

    const branchId =
      branchIdRaw instanceof mongoose.Types.ObjectId
        ? branchIdRaw
        : mongoose.Types.ObjectId.isValid(String(branchIdRaw))
          ? new mongoose.Types.ObjectId(String(branchIdRaw))
          : branchIdRaw;

    const branchDoc = await branches.findOne({
      _id: branchId,
      ...(numberingContext
        ? { license: numberingContext.license }
        : BaseModel.license
          ? { license: BaseModel.license }
          : {}),
    });
    if (numberingContext && !branchDoc)
      throw new Error('Branch not found for scoped bill numbering');
    // The prefix comes from the branch config. An empty prefix is honoured - a
    // shop may want plain numbers - so only a branch that never set the field
    // falls back to the default 'S'.
    const prefixRaw = branchDoc?.sales_prefix ?? branchDoc?.salesPrefix;
    const prefix =
      fallbackPrefix !== undefined
        ? String(fallbackPrefix)
        : prefixRaw != null
          ? prefixRaw.toString().trim()
          : 'S';
    const prefixLength = prefix.length;

    void prefixLength;
    void salesCollection;
    /*
     * WHICH NUMBERING PERIOD THIS BILL BELONGS TO.
     *
     * Empty for every shop that has not asked for one, which is all of them
     * until somebody turns it on - and an empty period produces exactly the
     * number this method produced before it existed. See _billPeriod.
     */
    const period = this._billPeriod(branchDoc);

    /* The branch's own licence first: see nextSalesNumberForBranch. The
       ambient one is a fallback for a branch this process cannot read. */
    const license = branchDoc?.license || numberingContext?.license || BaseModel.license;
    const n = await this.nextSalesNumberForBranch(branchId, license, {
      reseed,
      period,
      numberingContext,
      seriesPrefix: prefix,
    });
    return this.buildDocNumber('S', branchId, n, {
      fallbackPrefix: prefix,
      period: period.label,
      numberingContext,
    });
  }

  /**
   * The numbering period a bill made RIGHT NOW falls in, for this branch.
   *
   * Owner: "we need year pattern required in the sales bill number example
   * attached have 26 in the year... you suggest per day increase or year wise
   * reset better tell me international standards", and on the answer: "i
   * accept recommandation and may configurable if people from EU and
   * international."
   *
   * IN THE SHOP'S OWN CLOCK, not the server's. A bill rung up at half past
   * midnight on the first of April in Chennai belongs to the new financial
   * year; a cloud instance running in UTC would still call it March and put
   * it in the old one - which is a bill numbered into a year that has closed,
   * and the kind of thing an auditor finds rather than a test.
   *
   * Midday local is used rather than the exact instant so that a daylight
   * shift of an hour either way cannot move a bill across a year boundary.
   *
   * Off unless the shop asked, and off is the shape of every number issued in
   * this product so far. See utils/bill-number.js for the rule this obeys.
   */
  _billPeriod(branchDoc, when = new Date()) {
    const reset = String((branchDoc && branchDoc.bill_number_reset) || '').trim();
    if (!billNumber.RESET_MODES.includes(reset) || reset === 'off') {
      return { key: '', label: '', mode: 'off' };
    }
    try {
      const zone = onlineOrdering.normalizeTimeZone(branchDoc && branchDoc.time_zone);
      const local = moment(when).tz(zone);
      const atNoon = new Date(local.year(), local.month(), local.date(), 12, 0, 0);
      return billNumber.periodFor(atNoon, {
        reset,
        financialYearStartMonth: Number(branchDoc && branchDoc.bill_number_fy_start_month) || 4,
      });
    } catch (e) {
      /* A time zone nobody can read must not stop a shop billing. Off is the
         behaviour every shop had before this existed. */
      console.warn('[bill-number] could not read the shop clock:', e && e.message);
      return { key: '', label: '', mode: 'off' };
    }
  }

  /*
   * The next bill number for a branch, atomically.
   *
   * The old way read the LAST INSERTED sale and added one, which minted
   * duplicate bill numbers two different ways: two simultaneous saves both
   * read the same "last" and both got the same next number, and a sync merge
   * can insert an older-numbered sale last, so the next bill reused a number
   * the branch had already issued. Both have happened on live data.
   *
   * A per-branch counter moved with $inc is atomic in MongoDB: every caller
   * gets a distinct number no matter how many save at once. It is seeded once
   * from the highest number the branch ever issued - set-if-absent, so two
   * concurrent seeders cannot regress it - and it lives in a counters
   * collection that does not ride the sync wire, so each side numbers its own
   * writes and never inherits a counter that went backwards.
   */
  async nextSalesNumberForBranch(
    branchIdRaw,
    licenseRaw,
    { reseed = false, period = null, numberingContext, seriesPrefix } = {}
  ) {
    const db = numberingContext?.db || (await BaseModel.getDb());
    const counters = db.collection('counters');

    /*
     * ONE COUNTER PER BRANCH, whichever door the sale came through.
     *
     * The licence used to be whatever the caller happened to hold, and on the
     * customer's own ordering page there is no caller to ask: /online-ordering
     * is public, so BaseModel.license carried whatever the last signed-in
     * request in this process left behind - the real licence, or nothing. A
     * branch ended up with two counters, one keyed by the licence and one by
     * the empty string, each seeded once and each counting on alone. The
     * moment both existed they issued the same numbers and the unique index
     * refused the second: the customer got "E11000 duplicate key ... sales_id"
     * where an order should have been, with a Retry that asked for the same
     * number again.
     *
     * The branch's own licence is the one answer every door agrees on.
     */
    let license = licenseRaw;
    if (!license && branchIdRaw) {
      try {
        const owner = await db.collection('branches').findOne(
          {
            _id: mongoose.Types.ObjectId.isValid(String(branchIdRaw))
              ? new mongoose.Types.ObjectId(String(branchIdRaw))
              : branchIdRaw,
          },
          { projection: { license: 1 } }
        );
        if (owner && owner.license) license = owner.license;
      } catch (e) {
        /* A branch that cannot be read leaves the caller's answer standing;
           the duplicate backstop below still holds. */
      }
    }

    const key = {
      kind: 'sales_id',
      branch_key: String(branchIdRaw || ''),
      license_key: String(license || ''),
    };

    /* Idempotent and cheap; the unique index is what makes the concurrent
       seed below safe, so it is ensured before first use rather than hoped
       for. A failure leaves the flag unset so the next call tries again. */
    if (numberingContext) {
      await ensureIndexOnce(
        counters,
        { kind: 1, branch_key: 1, license_key: 1 },
        { unique: true, name: 'one_counter_per_scope' }
      );
    } else if (!this.constructor._countersIndexEnsured) {
      this.constructor._countersIndexEnsured = true;
      try {
        await counters.createIndex(
          { kind: 1, branch_key: 1, license_key: 1 },
          { unique: true, name: 'one_counter_per_scope' }
        );
      } catch (e) {
        this.constructor._countersIndexEnsured = false;
      }
    }

    // The bill-number uniqueness backstop, ensured alongside the counter.
    await this._ensureSalesIdIndex(db);

    /*
     * WHICH PERIOD THE COUNTER IS COUNTING, stored on the row rather than in
     * the key.
     *
     * Keying on it would mean a second row per branch per year, and the
     * unique index that guards this collection - one_counter_per_scope, on
     * kind + branch + licence - would refuse it. Changing that index means a
     * migration on ninety live shops in the path that numbers every bill, to
     * store a number that fits perfectly well on the row already there.
     *
     * Empty when the shop has not asked for a reset, which is how every
     * existing row already reads once $ifNull has done its work below.
     */
    const wantedPeriod = String((period && period.key) || '');

    const existing = await counters.findOne(key);
    if (!existing) {
      const seed = await this.maxIssuedSalesNumber(branchIdRaw, licenseRaw, {
        periodLabel: (period && period.label) || '',
        numberingContext,
      });
      /* With the unique index, one of two concurrent seeders inserts and the
         other's upsert errors; both then increment the same row. */
      await counters
        .updateOne(key, { $setOnInsert: { seq: seed, period_key: wantedPeriod } }, { upsert: true })
        .catch(() => {});
    }

    /*
     * Asked for after a number came back taken: catch the counter up.
     *
     * A counter can sit behind the sales it is numbering - a restore that
     * brought the sales back without the counters, or numbers issued through
     * the second counter this method no longer creates. Adding one then walks
     * into every taken number in turn, a failed order each time. $max only
     * ever raises, so a number allocated concurrently cannot be undone by it.
     */
    if (reseed) {
      // The unique index covers the shop, even when a sibling branch uses
      // the same till tag. Match the current counter's format: the sequence
      // can outgrow its padding or force a shorter prefix at a digit boundary.
      let seriesFloor = 0;
      if (license && seriesPrefix !== undefined) {
        const sequence =
          (existing?.period_key ?? '') === wantedPeriod &&
          Number.isSafeInteger(existing?.seq) &&
          existing.seq > 0
            ? existing.seq
            : 1;
        const sample = await this.buildDocNumber('S', branchIdRaw, sequence, {
          fallbackPrefix: seriesPrefix,
          period: period?.label || '',
          numberingContext,
        });
        seriesFloor = await this.lastIssuedInSeries(db, license, sample, sequence);
      }
      // A known series needs only the indexed lookup above. Retain the
      // branch recovery path for older or differently formatted numbers.
      const behind =
        seriesFloor ||
        (await this.maxIssuedSalesNumber(branchIdRaw, license, {
          periodLabel: (period && period.label) || '',
          numberingContext,
        }));
      if (behind > 0) {
        /*
         * The period is stamped here too, so catching up cannot leave the row
         * claiming a year it is no longer counting - which would make the
         * very next bill roll over a second time and restart at one.
         */
        await counters
          .updateOne(
            key,
            { $max: { seq: behind }, $set: { period_key: wantedPeriod } },
            { upsert: true }
          )
          .catch(() => {});
      }
    }

    /*
     * THE ROLL-OVER, IN ONE ATOMIC STEP.
     *
     * A read, a compare and a write would be three, and a year turns over at
     * midnight in a restaurant that is still serving: two tills billing in
     * that second would both read the old year, both reset to zero and both
     * issue number one. One pipeline update is a single atomic operation on
     * the document, so the second caller sees whatever the first left.
     *
     * Same period, or no period at all: add one, exactly as this did before.
     * A different period: start again at one and stamp the new period on the
     * row. `$ifNull` is what makes every counter written before this change
     * read as "no period" rather than as a mismatch - otherwise the first
     * bill on every shop in the estate would restart at one.
     *
     * Needs MongoDB 4.2 for pipeline updates; the product ships 7.0.
     */
    const res = await counters.findOneAndUpdate(
      key,
      [
        {
          $set: {
            seq: {
              $cond: [
                { $eq: [{ $ifNull: ['$period_key', ''] }, wantedPeriod] },
                { $add: [{ $ifNull: ['$seq', 0] }, 1] },
                1,
              ],
            },
            period_key: wantedPeriod,
          },
        },
      ],
      { returnDocument: 'after' }
    );
    const doc = res && typeof res.seq === 'number' ? res : res && res.value;
    if (!doc || typeof doc.seq !== 'number') {
      throw new Error('could not allocate a sales number for this branch');
    }
    return doc.seq;
  }

  /*
   * A short, stable code unique to THIS till.
   *
   * The per-branch counter is atomic but LOCAL to each till and never synced,
   * so two tills in one branch each count their own sequence and hand out the
   * same numbers - the cause of duplicate bill numbers across devices. A local
   * counter cannot fix that on its own: independent offline tills cannot agree
   * on "the next number" without colliding. So each till stamps its own code
   * into every bill number, and no two tills ever share a numbering space.
   *
   * Generated once and kept in device_meta - a collection that, like counters,
   * does NOT ride the sync wire - so it survives restarts and never travels to
   * another till. Cached on the class after first read. Four base-36 chars is
   * ~1.68M codes; with 35 tills the chance any two share one is ~0.04%, and the
   * unique index below turns even that into a caught retry, never a silent dup.
   */
  async deviceTag(numberingContext) {
    if (!numberingContext && this.constructor._deviceTag) return this.constructor._deviceTag;
    try {
      const db = numberingContext?.db || (await BaseModel.getDb());
      const meta = db.collection('device_meta');
      let doc = await meta.findOne({ _id: 'device_tag' });
      if (!doc || !doc.tag) {
        const bytes = crypto.randomBytes(6);
        let n = 0;
        for (const b of bytes) n = n * 256 + b; // < 2^48, exact in a double
        const tag = n.toString(36).toUpperCase().slice(-4).padStart(4, '0');
        // Set-if-absent so two first-sales racing on a fresh till settle on one.
        await meta
          .updateOne(
            { _id: 'device_tag' },
            { $setOnInsert: { _id: 'device_tag', tag, createdAt: new Date() } },
            { upsert: true }
          )
          .catch(() => {});
        doc = await meta.findOne({ _id: 'device_tag' });
      }
      if (numberingContext) return (doc && doc.tag) || '';
      this.constructor._deviceTag = (doc && doc.tag) || '';
    } catch (e) {
      if (numberingContext) throw e;
      // No tag rather than a failed sale. An untagged number is the old
      // behaviour, no worse than before; the next sale tries again.
      this.constructor._deviceTag = '';
    }
    return this.constructor._deviceTag;
  }

  /*
   * Build a full bill number: prefix, this till's code, then the running
   * number. Single source of the format, so the normal sale path and the
   * kiosk/QR path can never drift apart. Falls back to the old untagged form
   * only if a till code could not be read, which must never fail a sale.
   */
  async buildSalesId(prefix, n, { period = '', numberingContext } = {}) {
    const tag = await this.deviceTag(numberingContext);
    const p = (prefix || '').toString().trim();
    /*
     * The one shape utils/bill-number.js cannot express: a prefix glued
     * straight onto the number with no separator, which is what a till with
     * no code has always produced. Kept byte for byte while no year is asked
     * for, because changing the shape of every number on those shops is not
     * something to do on the way past.
     */
    if (!tag && !period) return `${p}${String(n).padStart(6, '0')}`;
    // An empty prefix yields just the tag+number (or a bare number) - no leading
    // dash - so a shop that clears its prefix still gets clean bill numbers.
    const head = tag ? (p ? `${p}-${tag}` : tag) : p;
    const built = billNumber.compose({
      typeLetter: head,
      period,
      sequence: n,
      sequenceWidth: 6,
    });
    if (built.warning) console.warn('[bill-number]', built.warning);
    return built.number;
  }

  /*
   * The gateway-assigned code for this till, like "D1" - unique per shop
   * because only the gateway sees every device. The sync agent writes it into
   * device_meta when the till checks in. Empty until then, which is why the
   * readable format keeps the till-tag fallback: numbering must never wait on
   * the gateway. Only a real code is cached, so it is picked up the moment it
   * arrives, without a restart.
   */
  async deviceCode(numberingContext) {
    if (!numberingContext && this.constructor._deviceCode) return this.constructor._deviceCode;
    try {
      const db = numberingContext?.db || (await BaseModel.getDb());
      const doc = await db.collection('device_meta').findOne({ _id: 'device_code' });
      const code = (doc && doc.code) || '';
      if (code && !numberingContext) this.constructor._deviceCode = code;
      return code;
    } catch (e) {
      if (numberingContext) throw e;
      return '';
    }
  }

  /*
   * A short, stable code for a branch, like "B1" - its position among this
   * licence's branches ordered by when they were created. Deterministic, so
   * every till derives the same code without coordinating, and stable, because
   * a newer branch only ever appends. It is a label only: the device code is
   * what makes a number unique, so a rare mid-sync disagreement is cosmetic.
   */
  async branchCode(branchId, numberingContext) {
    if (!branchId) return '';
    const id = String(branchId);
    const cached = numberingContext ? null : this.constructor._branchCodes;
    if (cached && cached[id]) return cached[id];
    try {
      const db = numberingContext?.db || (await BaseModel.getDb());
      const branches = db.collection('branches');
      const filter = {};
      if (numberingContext) filter.license = numberingContext.license;
      else if (BaseModel.license) filter.license = BaseModel.license;
      const rows = await branches
        .find(filter, { projection: { _id: 1, created_date: 1 } })
        .toArray();
      rows.sort((a, b) => {
        const ca = a.created_date ? new Date(a.created_date).getTime() : 0;
        const cb = b.created_date ? new Date(b.created_date).getTime() : 0;
        if (ca !== cb) return ca - cb;
        return String(a._id).localeCompare(String(b._id));
      });
      const map = {};
      rows.forEach((r, i) => {
        map[String(r._id)] = 'B' + (i + 1);
      });
      if (!numberingContext) this.constructor._branchCodes = map;
      return map[id] || '';
    } catch (e) {
      if (numberingContext) throw e;
      return '';
    }
  }

  /*
   * A document number in the readable scheme, when the pieces are there:
   *
   *   <R->? <type> <branch> <device> - <number>
   *   SB1D1-000045   a sale        PB1D1-000008   a purchase
   *   R-SB1D1-000012 a sales return  R-PB1D1-000003 a purchase return
   *
   * Until this till has BOTH a branch code and a gateway-assigned device code
   * it falls back to the till-tagged number (SID-A3F9-000045), which is already
   * collision-free - so the visible format changes exactly once, cleanly, and
   * a sale never waits on the gateway.
   */
  /**
   * The bill number itself, inside the sixteen characters a tax invoice is
   * allowed.
   *
   * CGST Rule 46(b): a consecutive serial number, not exceeding sixteen
   * characters, of letters, digits, "-" and "/", unique for a financial year.
   * The shop's own reference invoice - VR26-27VIR006782 - is exactly sixteen,
   * because whoever built that ran into the same wall.
   *
   * The parts are assembled by utils/bill-number.js, which shortens the
   * RUNNING NUMBER when something has to give and says so: dropping the year
   * would break uniqueness for the year, and dropping the till code would let
   * two tills mint the same number. With no year asked for it produces exactly
   * what the expression here produced before, which is pinned by test.
   */
  async buildDocNumber(
    typeLetter,
    branchId,
    n,
    { isReturn = false, fallbackPrefix = 'S', period = '', numberingContext } = {}
  ) {
    const [branchCode, deviceCode] = await Promise.all([
      this.branchCode(branchId, numberingContext),
      this.deviceCode(numberingContext),
    ]);
    if (branchCode && deviceCode) {
      const built = billNumber.compose({
        typeLetter: `${isReturn ? 'R-' : ''}${typeLetter}`,
        branchCode,
        deviceCode,
        period,
        sequence: n,
        sequenceWidth: 6,
      });
      /* A shop whose codes leave no room is told, once per bill, in words it
         can act on. Never thrown: an ugly legal number beats no sale. */
      if (built.warning) console.warn('[bill-number]', built.warning);
      return built.number;
    }
    return this.buildSalesId(fallbackPrefix, n, { period, numberingContext });
  }

  /*
   * The hard backstop: no two sales in a licence may share a bill number, ever.
   * The till code above makes a collision astronomically unlikely; this makes a
   * silent duplicate impossible - a stray collision fails loud and is retried
   * for the next number instead of quietly becoming a second SID000005.
   *
   * Best-effort and lazy, like the counter index: on a shop that still carries
   * legacy duplicates the build throws and the flag stays unset, so it simply
   * builds later, once those are cleaned. Partial on a string bill number so
   * documents without one are ignored.
   */
  async _ensureSalesIdIndex(db) {
    /* Once per DATABASE. The old latch was a static boolean, which on a
       process serving many shops meant the FIRST shop to make a sale got this
       index and no other shop ever did. For a unique index that guards bill
       numbers, that is not a missing optimisation - it is the guarantee
       quietly not applying to almost everyone. */
    await ensureIndexOnce(
      db.collection('sales'),
      { license: 1, sales_id: 1 },
      {
        unique: true,
        partialFilterExpression: { sales_id: { $type: 'string' } },
        name: 'unique_sales_id_per_license',
      }
    );
  }

  /*
   * The answer for an order that already exists.
   *
   * Built in one place because it is returned from two: the lookup before the
   * insert, and the insert that lost the race to a unique index. If those ever
   * answered differently, a handset would behave differently depending on
   * which microsecond its retry arrived in.
   *
   * `duplicate: true` is on it so the app can tell "your order is in" from "we
   * took your order just now", which matters when a waiter is standing there
   * wondering whether to send again.
   */
  _duplicateOrderAnswer(already) {
    return {
      status: true,
      message: 'Order placed successfully',
      data: {
        tokenId: already.token_id || already.tokenId || '',
        sale_id: already._id.toString(),
        sales_id: already.sales_id,
        branch_name: already.branch_name,
        items: already.items || [],
        subtotal: already.sub_total ?? already.subtotal ?? 0,
        discount: already.discount ?? 0,
        tax: already.tax ?? 0,
        total: already.sales_total ?? already.total ?? 0,
        payment_status: already.payment_status,
        duplicate: true,
      },
    };
  }

  /*
   * One order per key, enforced by the database rather than by a lookup.
   *
   * A read-then-write cannot stop two simultaneous copies of the same order:
   * both read nothing, both write. Only the index can, and it has to be there
   * for EVERY shop, which is why it goes through ensureIndexOnce - a static
   * boolean would give it to whichever shop made the first table order after
   * a restart and to nobody else.
   *
   * Partial, on a string key, so the millions of till sales that carry no key
   * are not all colliding on null.
   */
  async _ensureIdempotencyIndex(db) {
    await ensureIndexOnce(
      db.collection('sales'),
      { license: 1, idempotency_key: 1 },
      {
        unique: true,
        partialFilterExpression: { idempotency_key: { $type: 'string' } },
        name: 'unique_idempotency_key_per_license',
      }
    );
  }

  /* A clash on the key above, told apart from a clash on the bill number so
     the two are handled differently: a bill number is re-taken, a repeated
     order is answered with the order that already exists. */
  isDuplicateIdempotencyError(err) {
    if (!err || (err.code !== 11000 && err.code !== 11001)) return false;
    const where = `${err.message || ''} ${JSON.stringify(err.keyPattern || err.keyValue || {})}`;
    return /idempotency_key/i.test(where);
  }

  isDuplicateSalesIdError(err) {
    if (!err || (err.code !== 11000 && err.code !== 11001)) return false;
    // Values can contain the text "sales_id" even on a different index.
    const keys = err.keyPattern || err.keyValue;
    if (keys && Object.keys(keys).length) return Object.hasOwn(keys, 'sales_id');
    return /sales_id/i.test(err.message || '');
  }

  /*
   * Create a sale, and if the bill number lost a one-in-a-million race, take
   * the next number and try again rather than fail the sale. `nextId` returns a
   * freshly allocated bill number. Only a bill-number clash is retried; every
   * other error is thrown straight through, unchanged.
   */
  async createSaleUnique(
    data,
    nextId,
    { attempts = 6, beforeInsert, reservedSaleId, quotePolicy } = {}
  ) {
    // Cross this boundary once, even if assigning a unique bill number retries.
    if (beforeInsert) {
      const owned = await beforeInsert().catch(() => false);
      if (!owned)
        throw Object.assign(new Error('Credit reservation unavailable'), {
          reservationInterrupted: true,
        });
    }
    for (let i = 0; ; i++) {
      try {
        return reservedSaleId
          ? await this.create(data, { reservedSaleId })
          : await this.create(data);
      } catch (err) {
        if (i >= attempts - 1 || !this.isDuplicateSalesIdError(err)) throw err;
        const sid = await nextId();
        data.sales_id = sid;
        data.invoice_number = sid;
        data.sale_no = sid;
        // The rejected number never became a bill. Only the new insert may
        // rotate the quote. Edits and reprints retain their saved snapshot.
        if (quotePolicy)
          data.receipt_quote = require('../helpers/receipt-quote').select(quotePolicy, sid);
      }
    }
  }

  /*
   * The highest number this branch has ever put on a bill, whatever the
   * prefix was at the time. Runs once per branch, to seed its counter.
   */
  /*
   * Insert an order, taking a fresh bill number if this one has just been taken.
   *
   * The till has had this since bill numbers became unique (createSaleUnique);
   * the customer's own ordering page never did, so a collision reached the
   * phone as "E11000 duplicate key error ... unique_sales_id_per_license",
   * under a Retry button that asked for the very same number again. Each retry
   * catches the counter up to the highest number the branch has actually
   * issued, so a counter that has fallen behind is right on the next attempt
   * rather than after as many attempts as there are taken numbers.
   *
   * Only a duplicate BILL NUMBER is retried. Anything else - a duplicate
   * idempotency key above all, which means this very order is already saved -
   * is raised, because retrying it would be how one order becomes two.
   */
  async insertSaleWithFreshNumber(
    salesCollection,
    document,
    branchId,
    { attempts = 5, session, quotePolicy } = {}
  ) {
    document.origin = require('../utils/sale-origin').stamp(document);
    if (document.license && branchId) {
      const settings = (await BaseModel.getDb()).collection('settings');
      document.wording_snapshot = await require('../services/document-wording-snapshot').capture(
        settings,
        document.license,
        branchId
      );
    }
    for (let attempt = 1; ; attempt++) {
      try {
        if (session) return await salesCollection.insertOne(document, { session });
        return await salesCollection.insertOne(document);
      } catch (error) {
        if (attempt >= attempts || !this.isDuplicateSalesIdError(error)) throw error;
        const fresh = await this.generateSalesIdForBranch(branchId, { reseed: true });
        console.warn(
          `[order] bill number ${document.sales_id} was already issued; taking ${fresh}`
        );
        document.sales_id = fresh;
        if (document.invoice_number) document.invoice_number = fresh;
        if (document.sale_no) document.sale_no = fresh;
        if (quotePolicy)
          document.receipt_quote = require('../helpers/receipt-quote').select(quotePolicy, fresh);
      }
    }
  }

  async lastIssuedInSeries(db, license, sample, sequence) {
    // The formatter pads to six digits, or four for a long head. Untagged
    // legacy prefixes can end in digits, so strip only the known padding.
    const suffix = [6, 4]
      .map((padding) => String(sequence).padStart(padding, '0'))
      .find((digits) => sample.endsWith(digits));
    if (!suffix) return 0;
    const width = suffix.length;
    const head = sample.slice(0, -width);
    // Range bounds are literal strings. Read the licence/number index backwards
    // and ignore malformed legacy numbers between the two endpoints.
    const rows = db.collection('sales').find(
      {
        license: { $eq: license },
        sales_id: { $gte: head + '0'.repeat(width), $lte: head + '9'.repeat(width) },
      },
      { projection: { _id: 0, sales_id: 1 }, sort: { sales_id: -1 }, batchSize: 8 }
    );
    for await (const { sales_id: number } of rows) {
      if (typeof number !== 'string' || !number.startsWith(head)) continue;
      const tail = number.slice(head.length);
      if (tail.length === width && /^[0-9]+$/.test(tail)) return Number(tail);
    }
    return 0;
  }

  async maxIssuedSalesNumber(branchIdRaw, licenseRaw, { periodLabel = '', numberingContext } = {}) {
    const db = numberingContext?.db || (await BaseModel.getDb());
    const asObjectId = (v) =>
      v instanceof mongoose.Types.ObjectId
        ? v
        : mongoose.Types.ObjectId.isValid(String(v))
          ? new mongoose.Types.ObjectId(String(v))
          : v;
    const filter = { branch_id: asObjectId(branchIdRaw) };
    if (licenseRaw) filter.license = asObjectId(licenseRaw);
    const rows = await db
      .collection('sales')
      .find(filter, { projection: { sales_id: 1 } })
      .toArray();
    /*
     * ONLY THIS YEAR'S NUMBERS, when the shop numbers by year.
     *
     * This is what catches a counter up after a number came back taken. On a
     * shop that resets every year, the highest number it ever issued is in
     * some earlier year - and $max-ing the new year's counter to it would
     * jump the series from 4 to 901 on the first collision, which is a gap an
     * auditor asks about. The label sits in its own dash-delimited segment
     * immediately before the running number, so it can be matched exactly
     * rather than searched for.
     *
     * No label means no filter, which is every shop that has not turned the
     * year on and is exactly what this did before.
     */
    const inPeriod = periodLabel
      ? new RegExp(`(^|-)${String(periodLabel).replace(/[^A-Za-z0-9]/g, '')}-\\d+$`)
      : null;

    let max = 0;
    for (const r of rows) {
      const salesId = String((r && r.sales_id) || '');
      if (inPeriod && !inPeriod.test(salesId)) continue;
      const m = /(\d+)\s*$/.exec(salesId);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return max;
  }

  async getLastSaleForBranch(branchId, licenseId, { SaleModel } = {}) {
    const Model = this.getModel(SaleModel);
    return Model.findOne({ branch_id: branchId, license: licenseId }).sort({
      _id: -1,
    });
  }
}

module.exports = new SalesRepository();
