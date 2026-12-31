const { branchTimezone } = require('../utils/date-preference');
const { currencyCode, currencyFractionDigits } = require('../utils/currency-label');
const { reportableSales, postedSales } = require('../helpers/reportable-sales');
const accountAuthority = require('../utils/account-authority');
// src/controllers/sales_controller.js
const BaseController = require('./base.controller');
const { clientIp } = require('../utils/client-ip');
const { currentConnection } = require('../db/tenant-context');
const Sale = require('../models/sale.model');
const BaseModel = require('../models/base.model');
const mongoose = require('mongoose');
const salesService = require('../services/sale.service');

/* The branch doc carries the shop's own SMTP settings; owner rule is
   theirs first, the platform chain otherwise. Absent config, bad ids
   and read errors all fall through to the platform transport. */
async function shopTransportOf(req) {
  const { resolveConfiguredShopTransport } = require('../utils/email');
  let branchDoc = null;
  try {
    const { ObjectId } = require('mongodb');
    const bid = req.user && req.user.branch_id;
    if (bid && req.db && ObjectId.isValid(String(bid))) {
      branchDoc = await req.db.collection('branches').findOne({ _id: new ObjectId(String(bid)) });
    }
  } catch (e) {
    /* platform chain covers it */
  }
  /* The branch rides along: the mail LAYOUT needs the same document the
     transport was resolved from (shop name, address, white-label). */
  return { ...(await resolveConfiguredShopTransport(branchDoc)), branch: branchDoc };
}
const ItemService = require('../services/item.service');
const LoyaltyService = require('../services/loyalty.service');
const loyaltyService = new LoyaltyService();
const CouponService = require('../services/coupon.service');
const couponService = new CouponService();
const CreditService = require('../services/credit.service');
const creditService = new CreditService();
const CashbackService = require('../services/cashback.service');
const cashbackService = new CashbackService();
const { createActivityLog } = require('../utils/activityLogger');
const { AuditService, AUDIT_EVENTS } = require('../services/audit.service');
const transcribeService = require('../services/transcribe.service');
const voiceIntent = require('../services/voice-intent.service');
const { canPos } = require('../utils/pos-permission.util');
const { isApprovedFor } = require('../utils/approval-token.util');
const sessionFilterUtil = require('../utils/session-filter.util');
const { SALE_STATUS } = require('../constants');
const {
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
  GRAPH_ALLOWED_SALE_PROCESSES,
} = require('../constants/sales.constants');
const { safeJsonParse, formatDate } = require('../utils/helpers');
const {
  roundToTwo,
  numberOrZero,
  normalizeToMongooseId,
  resolveBranchId,
  parseSaleDate,
  normalizeRangeDate,
  calculateInstantMetrics,
  normalizeSaleItems,
  parseSalesFilters,
  parseBranchIdsFromRequest,
  formatSaleListEntry,
  formatDateForTimezone,
} = require('../helpers/sales.helper');
const path = require('path');
const fs = require('fs');
const { getRequestDeviceId } = require('../utils/device-id.util');

/*
 * The sale screen sends several of these fields as DISPLAY text, straight out
 * of the totals row - "1,459.00", not 1459. Number.parseFloat stops at the
 * thousands separator and returns 1, which made a 34-rupee discount look like
 * 3400% of the bill and tripped the manager-approval cap on every discounted
 * sale over a thousand rupees. The role's discount cap was therefore broken
 * for exactly the bills big enough to need it.
 *
 * So: strip anything that is not part of a number, then work out which
 * separator is the decimal one. The rightmost of '.' and ',' wins when both
 * appear ("1,459.00" and "1.459,00" both parse); a lone comma is a thousands
 * group only when every group is three digits, otherwise it is a decimal
 * comma. NaN is preserved for genuinely non-numeric text because
 * auditFirstNumber relies on it to fall through to the next candidate field.
 */
const parseAuditNumber = (value) => {
  if (typeof value === 'number') return value;
  let s = String(value === null || value === undefined ? '' : value).trim();
  if (!s) return NaN;
  s = s.replace(/[^\d.,-]/g, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  return Number.parseFloat(s);
};
const auditNumber = (value) => {
  const parsed = parseAuditNumber(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const auditFirstNumber = (...values) => {
  for (const value of values) {
    if (value === null || value === undefined || value === '' || value === 'undefined') continue;
    const parsed = parseAuditNumber(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
};

const auditItems = (payload) => {
  let items = payload?.items || [];
  if (typeof items === 'string') items = safeJsonParse(items, []);
  return Array.isArray(items) ? items : [];
};

const auditItemId = (item) => String(item?.item_id?._id || item?.item_id || item?._id || '');
const auditItemPrice = (item) =>
  auditFirstNumber(
    item?.sale_inline_item_price,
    item?.item_price_total,
    item?.item_price,
    item?.selling_price
  );
const auditItemDiscount = (item) => ({
  amount: auditFirstNumber(
    item?.sale_inline_discount_value,
    item?.item_discount,
    item?.discount_amount
  ),
  percentage: auditFirstNumber(
    item?.sale_inline_discount_pervalue,
    item?.item_discount_percentage,
    item?.discount_percentage
  ),
});

// Best-effort percent estimate of a sale's manual discount, for the role's
// discount_max_percent cap: the larger of (total discount amount / subtotal)
// and any raw percent entered on a line or the extra discount. Mirrors the
// till's estimate (sales.js _manualDiscountPct).
const estimateManualDiscountPct = (payload) => {
  const subtotal = auditFirstNumber(payload?.sales_sub_total, payload?.sales_total);
  let amount = 0;
  let maxPct = 0;
  auditItems(payload).forEach((item) => {
    const d = auditItemDiscount(item);
    amount += d.amount;
    if (d.percentage > maxPct) maxPct = d.percentage;
  });
  const extra = auditNumber(payload?.extra_discount);
  if (extra > 0) {
    if ((payload?.extra_discount_type || 'price') === 'percent') {
      if (extra > maxPct) maxPct = extra;
    } else {
      amount += extra;
    }
  }
  if (subtotal > 0) {
    const pctOfBill = (amount / subtotal) * 100;
    if (pctOfBill > maxPct) maxPct = pctOfBill;
  }
  return maxPct;
};

const collectSaleAuditChanges = (payload, existingSale = null) => {
  const incoming = auditItems(payload);
  const oldItems = auditItems(existingSale);
  const key = (item) => String(item.line_id || auditItemId(item));
  const oldById = new Map(oldItems.map((item) => [key(item), item]));
  const priceChanges = [];
  const discounts = [];

  incoming.forEach((item) => {
    const id = auditItemId(item);
    const oldItem = oldById.get(key(item));
    const oldPrice = oldItem
      ? auditItemPrice(oldItem)
      : auditFirstNumber(item?.audit_original_price);
    const newPrice = auditItemPrice(item);
    if (oldPrice > 0 && Math.abs(oldPrice - newPrice) > 0.0001) {
      priceChanges.push({
        type: 'price_change',
        item_id: id,
        item_name: item.item_name || oldItem?.item_name || '',
        old_price: oldPrice,
        new_price: newPrice,
      });
    }

    const newDiscount = auditItemDiscount(item);
    const oldDiscount = oldItem ? auditItemDiscount(oldItem) : { amount: 0, percentage: 0 };
    if (
      (newDiscount.amount > 0 || newDiscount.percentage > 0) &&
      (newDiscount.amount !== oldDiscount.amount ||
        newDiscount.percentage !== oldDiscount.percentage)
    ) {
      discounts.push({
        type: 'inline_discount',
        discount_type: newDiscount.percentage > 0 ? 'percent' : 'price',
        item_id: id,
        item_name: item.item_name || oldItem?.item_name || '',
        old_value: newDiscount.percentage > 0 ? oldDiscount.percentage : oldDiscount.amount,
        new_value: newDiscount.percentage > 0 ? newDiscount.percentage : newDiscount.amount,
        old_amount: oldDiscount.amount,
        new_amount: newDiscount.amount,
        old_percentage: oldDiscount.percentage,
        new_percentage: newDiscount.percentage,
      });
    }
  });

  const oldExtra = auditNumber(existingSale?.extra_discount);
  const newExtra = auditNumber(payload?.extra_discount);
  if (
    newExtra > 0 &&
    (newExtra !== oldExtra || payload.extra_discount_type !== existingSale?.extra_discount_type)
  ) {
    discounts.push({
      type: 'extra_discount',
      old_value: oldExtra,
      new_value: newExtra,
      discount_type: payload?.extra_discount_type || existingSale?.extra_discount_type || 'price',
    });
  }
  return { priceChanges, discounts };
};

// Sensitive sale actions also belong in the canonical accountability trail
// (audit_log) that the shift / payout reports read - separate from the activity
// feed written by createActivityLog. Map the activity action -> AUDIT_EVENTS.
const SALE_AUDIT_EVENT = {
  delete: AUDIT_EVENTS.SALE_VOID,
  cancel: AUDIT_EVENTS.SALE_VOID,
  refund: AUDIT_EVENTS.SALE_REFUND,
  discount: AUDIT_EVENTS.DISCOUNT_APPLIED,
  price_change: AUDIT_EVENTS.PRICE_OVERRIDE,
};

const writeSaleAudit = async (
  req,
  action,
  entityId,
  description,
  changes,
  auditCommitted = false
) => {
  const user = req.user || {};
  await createActivityLog({
    user: user._id,
    userName: user.username || user.name || user.email || 'System',
    action,
    entity: 'sale',
    entityId,
    description,
    changes,
    branch: resolveBranchId(user, req.session) || BaseModel.currentBranch,
    license: user.license || user.licenseId || BaseModel.license,
    ipAddress: clientIp(req),
    userAgent: typeof req.get === 'function' ? req.get('user-agent') : req.headers?.['user-agent'],
  });

  // Mirror sensitive actions into the append-only accountability trail. Actor +
  // tenant are passed explicitly (same source as the activity log) so this does
  // not depend on the per-request context being set. Fail-safe: record() never
  // throws, so an audit failure can never break the sale operation.
  if (!auditCommitted) await recordSaleAudit(req, action, entityId, description, changes);
};

const recordSaleAudit = async (req, action, entityId, description, changes, transaction) => {
  const user = req.user || {};
  const event = SALE_AUDIT_EVENT[action];
  if (event) {
    const outcome = await new AuditService().record(
      event,
      {
        entity: 'sale',
        entity_id: entityId,
        actor_user_id: user._id,
        actor_name: user.username || user.name || user.email || null,
        license: user.license || user.licenseId || BaseModel.license,
        branch_id: resolveBranchId(user, req.session) || BaseModel.currentBranch,
        amount: action === 'refund' ? changes?.amount : changes?.total,
        reason: description,
        details: changes && typeof changes === 'object' ? changes : undefined,
      },
      transaction
    );
    if (transaction && !outcome.status) throw new Error('Refund audit could not be saved');
  }
};

const duplicateSaleData = (sale) => ({
  _id: sale._id,
  sales_id: sale._id,
  sale_number: sale.sales_id || '',
  duplicate: true,
  sms: false,
  whatsapp: false,
  print: false,
  mail: false,
  waring: 'success',
  name: sale.customer_name || '',
  phone: sale.customer_phone || '',
  customer_balance: 0,
  country_sort: sale.country_sort || 'in',
});

// Only a verified Assist review can recover an Assist receipt. A conflict
// during native submission must never expose a different outlet's bill.
function canReplayBilling(req, sale) {
  const branch =
    req.tenantContext?.branchId ||
    req.session?.selectedBranchId ||
    req.session?.branch_id ||
    req.user?.branch_id;
  return (
    !req.assistCheckoutKey && branch && sale.branch_id && String(sale.branch_id) === String(branch)
  );
}

async function replaySaleData(sale) {
  const result = duplicateSaleData(sale);
  if (sale.loyalty_redeem_points > 0) {
    try {
      await require('../services/loyalty-checkout').settlePoints(
        await BaseModel.getDb(),
        loyaltyService,
        sale,
        BaseModel.license
      );
    } catch {
      result.loyalty_pending = true;
    }
  }
  return result;
}

const findSaleByBillingTransaction = async (license, transactionId) => {
  const query = Sale.findOne({
    license,
    billing_transaction_id: transactionId,
  });
  return query && typeof query.lean === 'function' ? query.lean() : query;
};

// Match the settled receipts shown in chat. Prefer branch_id when both
// names exist, and preserve the older branch alias for historical bills.
function dailySalesMatch(req, branchDoc, branchId, dates) {
  const license =
    req.tenantContext?.licenseId || req.user.license || req.user.license_id || branchDoc.license;
  return {
    ...(license && { license: new mongoose.Types.ObjectId(String(license)) }),
    $and: [
      postedSales(),
      dates,
      { $or: [{ branch_id: branchId }, { branch_id: null, branch: branchId }] },
    ],
    status: { $ne: SALE_STATUS.CANCELLED },
  };
}

const windowsFontDir =
  process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts') : '';
const reportUnicodeFontPath = windowsFontDir ? path.join(windowsFontDir, 'segoeui.ttf') : '';
const reportUnicodeBoldFontPath = windowsFontDir ? path.join(windowsFontDir, 'segoeuib.ttf') : '';

// Session-limited cashiers have the same receipt window in history,
// downloads and AI Assist, even when following an older chat link.
async function receiptWindow(req) {
  if (req.user?.access?.sales?.session_filter !== true) return undefined;
  if (!req.tenantContext?.licenseId || !req.tenantContext?.branchId) return null;
  return require('../services/ai-assist-recorded-sales').receiptSessionDates(
    req,
    await BaseModel.getDb()
  );
}

// A view and a PDF can take several reads to prepare. Recheck the signed-in
// operator before releasing either, including a shift closed during the read.
async function receiptStillAllowed(req, initialWindow, controller, requireReprint = false) {
  const auth = require('../middleware/auth');
  // API principals are authenticated separately and have no interactive login.
  if (req.isApiKey || req.isScopedApiToken) return true;
  let current;
  try {
    current = await auth.revalidateOperator(req);
  } catch (error) {
    if (error.statusCode === 403) return false;
    throw error;
  }
  if (
    !require('../services/ai-assist-operator').activeOperator(current) ||
    !controller.checkPermission('sales', 'read', current) ||
    (requireReprint && !canPos(current, 'reprint_receipt'))
  )
    return false;
  if (current.access?.sales?.session_filter !== true) return true;
  if (!initialWindow) return false;
  const latest = await receiptWindow(req);
  return !!latest && +latest.$gte === +initialWindow.$gte;
}

class SalesController extends BaseController {
  constructor() {
    super(Sale);
    this.model = Sale;
    this.itemService = new ItemService();
    this.create = this.create.bind(this);
    this.update = this.update.bind(this);
    this.getAll = this.getAll.bind(this);
    this.dailySalesReports = this.dailySalesReports.bind(this);
    this.salesGraphicalReports = this.salesGraphicalReports.bind(this);
    this.salesReports = this.salesReports.bind(this);
    this.salesSummaryReports = this.salesSummaryReports.bind(this);
    this.instantSalesReports = this.instantSalesReports.bind(this);
    this.instantSaleDetails = this.instantSaleDetails.bind(this);
    this.categorySalesReportTable = this.categorySalesReportTable.bind(this);
    this.getLatestSales = this.getLatestSales.bind(this);
    this.holdSale = this.holdSale.bind(this);
    this.delete = this.delete.bind(this);
    this.resolveBranchContext = this.resolveBranchContext.bind(this);
  }

  /**
   * Set branch / license / user context on BaseModel so that legacy-
   * style static model methods (sales_model.php parity) can read the same
   * globals as the PHP code did.
   */
  setRequestContext(req) {
    const user = req.user || {};
    const sessionBranch =
      req.tenantContext?.branchId || req.session?.selectedBranchId || req.session?.branch_id;
    const branchAccessEntry = Array.isArray(user.branch_access) ? user.branch_access[0] : null;

    const branchParam =
      sessionBranch ||
      req.query?.branch_id ||
      req.query?.branch ||
      req.body?.branch_id ||
      req.body?.branch ||
      user.branch_id ||
      (user.branch && (user.branch._id || user.branch.id)) ||
      user.default_branch_id ||
      (branchAccessEntry && (branchAccessEntry.branch_id || branchAccessEntry._id)) ||
      null;

    if (branchParam) {
      const raw = Array.isArray(branchParam) ? branchParam[0] : branchParam;
      if (raw instanceof mongoose.Types.ObjectId) {
        BaseModel.currentBranch = raw;
      } else if (mongoose.Types.ObjectId.isValid(String(raw))) {
        BaseModel.currentBranch = new mongoose.Types.ObjectId(String(raw));
      } else {
        BaseModel.currentBranch = raw;
      }
    }

    const licenseParam =
      req.tenantContext?.licenseId ||
      user.license ||
      user.license_id ||
      req.query?.license_id ||
      req.body?.license_id ||
      null;

    if (licenseParam) {
      if (licenseParam instanceof mongoose.Types.ObjectId) {
        BaseModel.license = licenseParam;
      } else if (mongoose.Types.ObjectId.isValid(String(licenseParam))) {
        BaseModel.license = new mongoose.Types.ObjectId(String(licenseParam));
      } else {
        BaseModel.license = licenseParam;
      }
    }

    if (user._id) {
      if (user._id instanceof mongoose.Types.ObjectId) {
        BaseModel.loggedUser = user._id;
      } else if (mongoose.Types.ObjectId.isValid(String(user._id))) {
        BaseModel.loggedUser = new mongoose.Types.ObjectId(String(user._id));
      } else {
        BaseModel.loggedUser = user._id;
      }
    }

    // Prefer login identifier (username/email) for audit trails like stock logs
    const userName = user.username || user.email || user.name;
    if (userName) {
      BaseModel.loggedUserName = userName;
    }

    BaseModel.loggedUserDetails = user;
  }

  async ensureContext(req) {
    this.setRequestContext(req);
  }

  resolveBranchContext(req) {
    const branchId = resolveBranchId(req.user, req.session) || BaseModel.currentBranch;

    let branchName = req.session?.selectedBranchName || null;
    if (!branchName) {
      const branchCandidate = req.user?.branch;
      if (branchCandidate && typeof branchCandidate === 'object') {
        branchName =
          branchCandidate.branch_name || branchCandidate.name || branchCandidate.store_name || null;
      }
    }

    const normalizedBranchId =
      branchId instanceof mongoose.Types.ObjectId
        ? branchId
        : branchId && mongoose.Types.ObjectId.isValid(String(branchId))
          ? new mongoose.Types.ObjectId(String(branchId))
          : null;

    return {
      branch_id: normalizedBranchId,
      branch_name: branchName,
    };
  }

  // Per-request context the loyalty engine needs: which branch, who, and the
  // branch's currency (display-only - the maths is a pure ratio and never looks
  // at the currency). license is already on BaseModel via the tenant middleware.
  buildLoyaltyCtx(req) {
    const u = req.user || {};
    const { branch_id, branch_name } = this.resolveBranchContext(req);
    return {
      branchId: branch_id,
      branchName: branch_name,
      userName: u.username || u.name || u.email || 'System',
      userId: u._id || u.id || null,
      currency: (req.tenantContext && req.tenantContext.currency) || u.currency_type || '',
    };
  }

  /*
   * Turn a redemption request into a validated discount before the sale is
   * priced. The client only says how many points the customer wants to spend;
   * the server decides what that is worth, against this branch's loyalty rules
   * and the customer's real balance, and caps it at the configured share of the
   * bill. An invalid redemption must never silently become a full-price sale.
   */
  async prepareLoyaltyRedemption(req, payload, pointsClaim) {
    const raw = payload.redeem_points ?? payload.loyalty_redeem_points;
    payload.loyalty_redeem_points = 0;
    delete payload.loyalty_redeem_value;
    delete payload.loyalty_point_rate;
    if (raw == null || raw === '' || raw === 0 || raw === '0') return true;
    const requested = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    if (
      !Number.isSafeInteger(requested) ||
      requested < 1 ||
      !mongoose.Types.ObjectId.isValid(String(payload.customer_id))
    )
      return false;
    try {
      const ctx = this.buildLoyaltyCtx(req);
      const cfg = await loyaltyService.getConfig(ctx.branchId);
      if (!cfg || !cfg.enabled) return false;

      const CustomerRepository = require('../repositories/customer.repository');
      const cust = await new CustomerRepository().findById(payload.customer_id);
      const available = cust && cust.loyalty ? Number(cust.loyalty.points) || 0 : 0;
      const billBasis = Number(payload.loyalty_bill_total || payload.sales_total || 0);
      const r = LoyaltyService.computeRedeem(requested, billBasis, available, cfg);
      if (!r.valid || !(r.value > 0)) return false;
      pointsClaim?.terms(cust, cfg);
      payload.loyalty_redeem_points = r.points;
      payload.loyalty_redeem_value = r.value;
      payload.loyalty_point_rate = Number(cfg.redeem_value) / Number(cfg.redeem_points);
      return true;
    } catch {
      return false;
    }
  }

  /*
   * Turn a coupon code into a validated discount before the sale is priced. The
   * client sends a code; the server decides what it is worth against this
   * branch's coupons and the customer, and caps it. The validated code and its
   * value ride into processSale as a fixed discount; an invalid or stale code is
   * dropped (the sale proceeds at full price) rather than allowed to fail it.
   */
  async prepareCouponRedemption(req, payload) {
    try {
      const code = String(payload.coupon_code || '').trim();
      // The server owns the applied value; never trust a client-sent amount.
      payload.coupon_discount_value = 0;
      if (!code) {
        payload.coupon_code = '';
        return;
      }
      const ctx = this.buildLoyaltyCtx(req);
      const billBasis = Number(payload.loyalty_bill_total || payload.sales_total || 0);
      // A quantity offer is valued after the authoritative cart lines are priced.
      const r = await couponService.validate(code, {
        billTotal: billBasis,
        deferQuantity: true,
        customerId: payload.customer_id || null,
        branchId: ctx.branchId,
      });
      const coupon = r.deferred;
      if (coupon?.quantity_rule) {
        const expected = Number(payload.coupon_quote);
        if (!Number.isFinite(expected) || expected <= 0)
          return { error: 'Apply the quantity coupon to the current cart before checkout.' };
        payload.coupon_code = coupon.code;
        return { quantityCoupon: { code: coupon.code, id: String(coupon._id), expected } };
      }
      if (!r.valid || !r.data) {
        return { error: r.message || 'Review the coupon before completing the sale.' };
      }
      payload.coupon_code = r.data.code;
      payload.coupon_discount_value = r.data.discount;
      return { singleUseCoupon: r.data.singleUseCoupon };
    } catch (e) {
      return { error: 'The coupon could not be verified. Review the sale and retry.' };
    }
  }

  /*
   * Enforce the customer's credit limit before an on-credit sale is priced. Only
   * an explicit credit sale (partial, or the unpaid toggle) counts; a normal paid
   * sale is never touched. Returns { blocked, error } - blocked only when a credit
   * limit is exceeded or the credit balance cannot be verified.
   */
  async checkCustomerCreditLimit(req, payload) {
    try {
      const customerId = payload.customer_id;
      const total = Number(payload.sales_total) || 0;
      let creditAmount = 0;
      if (String(payload.partial_check) === 'true') {
        creditAmount = total - (Number(payload.partial_balance) || 0);
      } else if (String(payload.unpaid) === 'true') {
        creditAmount = total;
      }
      if (creditAmount <= 0) return { blocked: false };
      const CustomerRepository = require('../repositories/customer.repository');
      if (!customerId || !(await new CustomerRepository().findById(customerId)))
        return { blocked: true, error: 'Choose a customer available in this outlet.' };
      const ctx = this.buildLoyaltyCtx(req);
      const r = await creditService.checkCreditLimit(customerId, creditAmount, ctx.branchId);
      if (
        ['CUSTOMER_LIMIT_REVIEW', 'CREDIT_POLICY_REVIEW', 'CREDIT_CURRENCY_REVIEW'].includes(
          r?.code
        )
      ) {
        return { blocked: true, statusCode: 409, error: r.error, data: { code: r.code } };
      }
      if (r && !r.allowed) {
        return {
          blocked: true,
          error: `Credit limit exceeded. Limit ${r.limit}, already outstanding ${r.outstanding}, this sale would make it ${r.wouldBe}.`,
          data: r,
        };
      }
      return { blocked: false };
    } catch (e) {
      console.error('[credit] limit check unavailable:', e && e.message);
      return {
        blocked: true,
        statusCode: 503,
        error: 'The customer credit balance could not be verified. Retry the credit sale.',
      };
    }
  }

  // Reuse the same minor-unit calculation for a read-only hint and
  // the authoritative refusal if the balance changes during checkout.
  counterCreditRoom(data, branch) {
    const { limit, outstanding } = data || {};
    if (!Number.isFinite(limit) || !Number.isFinite(outstanding)) return null;
    const factor = require('../utils/currency').policy(branch).factor;
    const room = Math.max(0, Math.round(limit * factor) - Math.round(outstanding * factor));
    return Number.isSafeInteger(room) ? room / factor : null;
  }

  // Receipt access alone cannot authorize a wallet debit or refund.
  canReadCounterWalletReceipt(user, branch) {
    const { canSeeFinancials, moduleAccessAllowed } = require('../utils/access-resolver');
    return (
      branch?.module_credit_enable === true &&
      canSeeFinancials(user) &&
      moduleAccessAllowed(user, 'customer', 'read') &&
      moduleAccessAllowed(user, 'sales', 'read') &&
      moduleAccessAllowed(user, 'sales', 'write') &&
      user.access?.customers?.read !== false
    );
  }

  canReviewCounterWallet(user, branch) {
    return (
      this.canReadCounterWalletReceipt(user, branch) &&
      require('../services/loyalty-checkout').localCounterPoints()
    );
  }

  canReviewCounterCredit(user, branch) {
    return (
      branch?.module_credit_enable === true &&
      // The existing credit ledger rounds balances to two decimal places.
      require('../utils/currency').policy(branch).currencyDigits <= 2 &&
      user.access?.customer?.read !== false &&
      user.access?.sale?.read !== false &&
      this.checkPermission('customer', 'read', user) &&
      this.checkPermission('customers', 'read', user) &&
      this.checkPermission('sales', 'read', user) &&
      require('../services/loyalty-checkout').localCounterPoints()
    );
  }

  async applySaleBenefits(req, saleData, pointsClaim) {
    const saleId = saleData && (saleData._id || saleData.sales_id);
    if (!saleId) return;
    const SaleModel = this.model || Sale;
    // Only a walk-in without a coupon skips both earlier writes. Reuse that
    // persisted record within this call, never across requests or edits.
    let walkIn;
    const readSale = async (initial = false) => {
      if (walkIn) return walkIn;
      const sale = await salesService.getSaleById(saleId, { SaleModel });
      if (
        initial &&
        sale &&
        !sale.customer_id &&
        !sale.coupon_code &&
        sale.status !== SALE_STATUS.CANCELLED
      ) {
        walkIn = sale;
      }
      return sale;
    };
    await this.applyLoyaltyEarn(req, saleData, readSale, pointsClaim);
    await this.applyCoupon(req, saleId, readSale);
    await this.applyCashback(req, readSale);
  }

  /*
   * Loyalty is a side effect of a completed sale, not part of saving one. It
   * runs after the sale is safely committed and is wrapped so that a loyalty
   * failure can never fail a sale. Walk-in sales (no customer) do nothing. Both
   * the spend and the earn are idempotent per sale, so a retry or an Edit will
   * not double-spend points or double-credit them.
   */
  async applyLoyaltyEarn(req, saleData, readSale, pointsClaim) {
    try {
      const sale = await readSale(true);
      if (!sale || !sale.customer_id) return; // walk-in => no loyalty
      const saleId = saleData._id || saleData.sales_id;
      if (sale.status === SALE_STATUS.CANCELLED) return;
      const ctx = this.buildLoyaltyCtx(req);

      // Spend first: the points the customer chose to redeem on this bill.
      const redeemPts = Math.max(0, parseInt(sale.loyalty_redeem_points, 10) || 0);
      if (redeemPts > 0 && pointsClaim) {
        const posted = await require('../services/loyalty-checkout').settlePoints(
          await BaseModel.getDb(),
          loyaltyService,
          sale,
          BaseModel.license
        );
        if (!posted) return;
        pointsClaim.confirm(sale._id, { status: true, data: { points: posted.redeemed } });
        saleData.loyalty_result = posted;
        if (posted.earned > 0)
          saleData.loyalty_earned = {
            points: posted.earned,
            balance: posted.balance,
            tier: posted.tier,
          };
      } else if (redeemPts > 0) {
        const debit = await loyaltyService.applyRedeemPoints(sale.customer_id, {
          points: redeemPts,
          value: Number(sale.loyalty_redeem_value) || 0,
          saleId: sale._id || saleId,
          reference: sale.sales_id || '',
          ctx,
        });
        if (!debit.status) return;
      }

      // Then earn on what they actually paid (already net of the redemption).
      const amount = Number(sale.sales_total || sale.total || 0);
      if (amount > 0) {
        const earned = saleData.loyalty_result
          ? null
          : await loyaltyService.earn(sale.customer_id, {
              amount,
              saleId: sale._id || saleId,
              reference: sale.sales_id || '',
              ctx,
            });
        /* Hand the points back to the till. This runs before the response is
           written, so attaching them here puts them in it - and the cashier
           can tell the customer what they just earned while they are still
           standing there, which is the only moment it is worth anything.
           Absent or zero simply means the strip says nothing about loyalty. */
        const pts = Number(earned?.data?.points) || 0;
        if (pts > 0) {
          saleData.loyalty_earned = {
            points: pts,
            balance: Number(earned?.data?.balance) || 0,
            tier: earned?.data?.tier || '',
          };
        }
        // If this is the referred customer's first qualifying purchase, reward
        // both them and whoever referred them.
        await loyaltyService.grantReferralIfEligible(sale.customer_id, {
          amount,
          saleId: sale._id || saleId,
          ctx,
        });
      }
    } catch (e) {
      console.error('[loyalty] sale hook skipped:', e && e.message);
    }
  }

  /*
   * Record a coupon redemption once the sale is committed - separate from
   * loyalty because a coupon needs no customer (walk-in sales can use one). The
   * discount was already applied to the bill in processSale; this just books the
   * usage. Idempotent per sale and wrapped so it can never fail a sale.
   */
  async applyCoupon(req, saleId, readSale) {
    try {
      const sale = await readSale();
      if (!sale || sale.status === SALE_STATUS.CANCELLED) return;
      const code = (sale.coupon_code || '').toString().trim();
      const discount = Number(sale.coupon_discount_value) || 0;
      if (!code || !(discount > 0)) return;
      await couponService.apply(code, {
        saleId: sale._id || saleId,
        customerId: sale.customer_id || null,
        customerName: sale.customer_name || '',
        billTotal: Number(sale.sales_total || sale.total || 0),
        discount,
        reference: sale.sales_id || '',
        ctx: this.buildLoyaltyCtx(req),
      });
    } catch (e) {
      console.error('[coupon] apply skipped:', e && e.message);
    }
  }

  /*
   * Mint a cashback coupon for a completed sale - a discount the customer can
   * spend on their next visit. Idempotent per sale, and wrapped so it can never
   * fail a sale. Works for walk-in sales too; delivery just needs a phone.
   */
  async applyCashback(req, readSale) {
    try {
      const sale = await readSale();
      if (!sale || sale.status === SALE_STATUS.CANCELLED) return;
      await cashbackService.issueForSale(sale, { ctx: this.buildLoyaltyCtx(req) });
    } catch (e) {
      console.error('[cashback] issue skipped:', e && e.message);
    }
  }

  // Shared internal implementation for creating or holding a sale (PHP salesInsertUpdate parity)
  // A manual discount (line or extra) detected on this sale is a restricted
  // till action. If this user can't apply discounts on their own, a valid
  // manager-approval token is required - the same server-side gate as
  // void/refund. Coupon and loyalty discounts are validated by their own rules
  // (prepareCouponRedemption / prepareLoyaltyRedemption) and are never counted
  // by collectSaleAuditChanges, so they never trip this. Fails open for
  // unconfigured users so existing tills are never blocked.
  discountNeedsApproval(req, payload, auditChanges) {
    if (!auditChanges || !Array.isArray(auditChanges.discounts) || !auditChanges.discounts.length) {
      return false;
    }
    if (canPos(req.user, 'discount_apply')) {
      // Allowed to discount - but the role may cap how deep (0 = no cap).
      const pos = (req.user && req.user.access && req.user.access.pos) || {};
      const cap = Number(pos.discount_max_percent) || 0;
      if (
        cap <= 0 ||
        (auditChanges.manualPercent ?? estimateManualDiscountPct(payload)) <= cap + 1e-9
      )
        return false;
    }
    const token =
      (payload && payload.approval_token) || (req.body && req.body.approval_token) || null;
    if (!isApprovedFor(token, 'discount_apply', req.user && req.user._id)) return true;
    const proof = require('../utils/approval-token.util').verifyApproval(token);
    return !proof?.discount_scope || proof.discount_scope !== auditChanges.approvalScope;
  }

  reviewDiscounts(req, payload, auditChanges, previous) {
    // Snapshot the submitted basket before the coupon and loyalty handlers
    // normalize the mutable payload. A token never authorizes another branch.
    if (payload.approval_token || req.body?.approval_token) {
      auditChanges.approvalScope = require('../services/checkout-discounts').scope(
        this.resolveBranchContext(req).branch_id,
        payload
      );
    }
    return (lines) => {
      const review = require('../services/checkout-discounts').review(lines, payload, previous);
      auditChanges.discounts = review.changes;
      auditChanges.manualPercent = review.percent;
      if (this.discountNeedsApproval(req, payload, auditChanges)) {
        return {
          status: false,
          accessRejected: true,
          discountApprovalRejected: true,
          message: ERROR_MESSAGES.DISCOUNT_NEEDS_APPROVAL,
        };
      }
      return null;
    };
  }

  canOverrideCounterPrice(req, payload = {}) {
    if (!req.user?._id) return false;
    const token = payload.price_override_approval_token || payload.approval_token;
    return (
      canPos(req.user, 'price_override') || isApprovedFor(token, 'price_override', req.user._id)
    );
  }

  async buildSaleContext(req) {
    const { branch_id, branch_name } = this.resolveBranchContext(req);
    const user = req.user || {};
    return salesService.enrichSaleContext({
      branchId: branch_id,
      branchName: branch_name,
      licenseId: BaseModel.license || user.license || user.license_id,
      userId: user._id,
      userName: user.username || user.name || 'System',
      deviceId: getRequestDeviceId(req),
      salesPrefix: 'INV',
      stockManagement: true,
      stockLogStatus: true,
      roundOff: true,
      branchSettings: {},
      branchState: '',
      salesTeamCounter: true,
      seatingProtocol: true,
      counterCheckout: true,
    });
  }

  async businessDiscountDecision(req, res, next) {
    try {
      await this.ensureContext(req);
      if (
        req.params.requestId === 'capabilities' &&
        req.method === 'GET' &&
        !require('../services/business-checkout-transport').checkoutMode()
      )
        return res.json({
          data: {
            enabled: false,
            branchId: String(this.resolveBranchContext(req).branch_id || ''),
            requesterId: String(req.user?._id || ''),
          },
        });
      const context = await this.buildSaleContext(req);
      const decisions = require('../services/business-checkout-decisions').createCheckoutDecisions(
        await BaseModel.getDb()
      );
      let record;
      if (req.params.operationId && req.method === 'GET') {
        record = await decisions.lookup(context, req.user, req.params.operationId);
      } else if (req.params.requestId === 'capabilities' && req.method === 'GET') {
        record = await decisions.capabilities(context, req.user);
      } else if (req.params.requestId === 'recoveries' && req.method === 'GET') {
        record = await decisions.recoveries(
          context,
          req.user,
          req.query?.cursor,
          req.query?.requests === '1'
        );
      } else if (req.method === 'GET') {
        record = await decisions.read(context, req.user, req.params.requestId);
      } else if (req.params.requestId) {
        record = await decisions.cancel(context, req.user, req.params.requestId);
      } else {
        record = await decisions.request(context, req.user, req.body?.sale, req.body?.reason);
      }
      return res.json({ data: record });
    } catch (error) {
      if (error.status && error.code)
        return res.status(error.status).json({ error: { code: error.code } });
      next(error);
    }
  }

  async createOrHoldInternal(
    req,
    res,
    next,
    { processOverride = null, successMessage = SUCCESS_MESSAGES.SALE_ADDED } = {}
  ) {
    let creditClaim;
    let pointsClaim;
    const finishCredit = async () => {
      if (!creditClaim) return;
      try {
        await creditClaim.release();
      } catch (error) {
        console.error('[credit] verify checkout claim before retrying', error.message);
      }
      creditClaim = null;
    };
    try {
      let payload = req.createSalePayload || req.body;
      if (typeof payload === 'string') {
        payload = safeJsonParse(payload, req.body);
      } else if (payload && typeof payload.data === 'string') {
        // Handle "data" wrapper (legacy PHP structure)
        payload = safeJsonParse(payload.data, payload);
      }

      await this.ensureContext(req); // Ensure BaseModel globals are set
      const user = req.user || {};
      const billingTransactionId = String(payload.billing_transaction_id || '').trim();
      if (billingTransactionId) {
        payload.billing_transaction_id = billingTransactionId.slice(0, 128);
        if (
          /^assist-(?:cash|hold)-/i.test(billingTransactionId) &&
          req.assistCheckoutKey !== billingTransactionId
        )
          return this.error(res, 'Use the reviewed checkout to submit this sale.', 409);
        const existingSale = await findSaleByBillingTransaction(
          BaseModel.license || user.license || user.license_id,
          payload.billing_transaction_id
        );
        if (existingSale) {
          if (!canReplayBilling(req, existingSale))
            return this.error(res, 'Check Sales History before retrying checkout.', 409);
          return this.success(
            res,
            await replaySaleData(existingSale),
            'Sale already saved. Duplicate billing prevented.',
            200
          );
        }
      }

      // Build Context for Service
      const context = await this.buildSaleContext(req);
      if (req.cashReceivedMinor !== undefined) {
        if (
          req.cashReceivedDigits !==
          require('../utils/currency').policy(context.branchSettings).currencyDigits
        )
          return res
            .status(409)
            .json({ type: 'error', message: 'Outlet currency changed. Review the sale again.' });
        context.cashReceivedMinor = req.cashReceivedMinor;
      }
      if (
        payload.quick_sale ||
        (Array.isArray(payload.items) &&
          payload.items.some((line) => line?.counter_quick !== undefined))
      )
        context.quickSaleAllowed = require('../services/quick-sale').allowed(user);
      context.allowCounterPriceOverride = this.canOverrideCounterPrice(req, payload);

      if (payload.source_quote_revision !== undefined) {
        const branch = context.branchSettings;
        const allowed =
          branch.quotes_enable === true &&
          user.access?.sale?.read !== false &&
          user.access?.sale?.write !== false &&
          user.access?.customer?.read !== false &&
          this.checkPermission('sales', 'read', user) &&
          this.checkPermission('customer', 'read', user) &&
          this.checkPermission('customers', 'read', user) &&
          (!process.env.POSNIC_SYNC_PAIRED || process.env.POSNIC_SYNC_PAIRED === '0');
        if (allowed)
          context.quoteAccess = {
            ...require('../helpers/counter-quotes').access(branch, true),
            convert: true,
          };
      }

      // Delegate core Add / Hold business logic to salesService.processSale,
      // which is a line-by-line port of PHP sales_model::salesInsertUpdate.
      const processValue =
        processOverride != null && processOverride !== undefined ? processOverride : 'Add';
      const counterCredit = payload.counter_credit !== undefined;
      const creditRefusal = (status, message, details = {}) => {
        const key = req.headers?.['idempotency-key'];
        const identified =
          typeof key === 'string' &&
          key === req.body?.idempotencyKey &&
          /^[a-f0-9-]{36}$/i.test(key);
        return this.error(
          res,
          message,
          status,
          identified
            ? {
                code: 'credit_review',
                submission_outcome: 'not_saved',
                request_id: key,
                ...details,
              }
            : undefined
        );
      };
      if (payload.counter_wallet !== undefined) {
        const key = req.headers?.['idempotency-key'];
        if (
          processValue !== 'Add' ||
          counterCredit ||
          !this.canReviewCounterWallet(user, context.branchSettings) ||
          !payload.customer_id ||
          payload.sales_id ||
          payload.source_quote_revision ||
          payload.redeem_points ||
          payload.tip_amount ||
          payload.business_decision_id ||
          payload.wallet_check !== true ||
          payload.partial_check !== true ||
          payload.unpaid ||
          typeof key !== 'string' ||
          key !== payload.idempotencyKey ||
          !/^[a-f0-9-]{36}$/i.test(key)
        ) {
          return creditRefusal(403, 'Review the customer and payment again.');
        }
        context.reviewCounterWallet = true;
      }
      if (counterCredit) {
        const paid = payload.partial_balance;
        const factor = require('../utils/currency').policy(context.branchSettings).factor;
        if (
          payload.counter_credit !== true ||
          processValue !== 'Add' ||
          !this.canReviewCounterCredit(user, context.branchSettings) ||
          !payload.customer_id ||
          payload.sales_id ||
          payload.source_quote_revision ||
          payload.wallet_check ||
          payload.redeem_points ||
          payload.tip_amount ||
          payload.cash_received !== undefined ||
          payload.business_decision_id ||
          !Number.isSafeInteger(Math.round(payload.sales_total * factor)) ||
          Math.round(payload.sales_total * factor) / factor !== payload.sales_total ||
          !Number.isFinite(paid) ||
          paid < 0 ||
          paid >= payload.sales_total ||
          Math.round(paid * factor) / factor !== paid ||
          payload.partial_check !== paid > 0 ||
          payload.unpaid !== (paid === 0) ||
          !payload.multi_payment ||
          Object.keys(payload.multi_payment).length !== (paid ? 1 : 0) ||
          (paid
            ? payload.multi_payment.Cash !== paid || payload.payment_mode !== 'Cash'
            : payload.payment_mode !== '')
        )
          return creditRefusal(403, 'Review the customer and payment again.');
        context.reviewedCreditTotal = payload.sales_total;
      }
      const auditChanges =
        processValue === 'Hold'
          ? { priceChanges: [], discounts: [] }
          : await collectSaleAuditChanges(payload);

      if (payload.business_decision_id && processValue !== 'Add') {
        return res.status(422).json({ error: { code: 'unsupported_discount_combination' } });
      }
      if (processValue !== 'Hold' && !payload.business_decision_id) {
        context.reviewDiscounts = this.reviewDiscounts(req, payload, auditChanges);
      }

      // Validate any loyalty redemption and coupon BEFORE the sale is priced, so
      // the discounts that reach processSale are ones the branch's rules, the
      // customer's balance and the coupon's limits actually allow. A held bill
      // earns and spends nothing.
      const pointsRefused = () =>
        res.status(422).json({
          type: 'error',
          unavailableAdjustment: 'points',
          message: 'Check the customer balance and points before continuing.',
        });
      if (payload.loyalty_expected_value !== undefined) {
        if (!require('../services/loyalty-checkout').localCounterPoints()) return pointsRefused();
        if (
          processValue !== 'Add' ||
          payload.business_decision_id ||
          !payload.customer_id ||
          !Number.isSafeInteger(payload.redeem_points) ||
          payload.redeem_points < 1 ||
          !Number.isFinite(payload.loyalty_expected_value) ||
          payload.loyalty_expected_value <= 0 ||
          !Number.isFinite(payload.sales_total) ||
          payload.sales_total < 0
        )
          return pointsRefused();
        if (
          !this.checkPermission('customer', 'read', user) ||
          user.access?.customer?.read === false ||
          !this.checkPermission('customers', 'read', user)
        )
          return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
        // Reviewed tills price only after item, manual and coupon reductions.
        context.counterPoints = { points: payload.redeem_points, total: payload.sales_total };
        payload.loyalty_redeem_points = 0;
        delete payload.loyalty_redeem_value;
        delete payload.loyalty_point_rate;
      }
      if (processValue !== 'Hold') {
        const requested = payload.redeem_points ?? payload.loyalty_redeem_points;
        if (Number(requested) > 0) {
          if (!/^[a-f0-9]{24}$/i.test(String(payload.customer_id))) return pointsRefused();
          pointsClaim = await require('../services/loyalty-checkout').claimPoints(
            await BaseModel.getDb(),
            context,
            payload.customer_id
          );
          if (!pointsClaim) {
            if (!context.counterPoints || !payload.idempotencyKey)
              return this.error(res, 'Check the previous points checkout before retrying.', 409);
            // Only the original verified submission may finish a pending debit.
            context.pointsReplayOnly = true;
          }
          context.pointsClaim = pointsClaim;
        }
        if (
          !context.counterPoints &&
          !(await this.prepareLoyaltyRedemption(req, payload, pointsClaim))
        )
          return pointsRefused();
        // The reviewed till quotes against server-priced lines. The amount
        // submitted by the cashier is a comparison only, never a discount.
        const reviewed = payload.coupon_expected_discount !== undefined;
        if (reviewed) {
          if (context.branchSettings?.module_marketing_enable !== true)
            return this.error(res, 'Coupons are unavailable for this branch.', 403);
          if (
            typeof payload.coupon_code !== 'string' ||
            !payload.coupon_code.trim() ||
            !Number.isFinite(payload.coupon_expected_discount) ||
            payload.coupon_expected_discount <= 0
          )
            return this.error(res, 'Review the coupon before completing the sale.', 422);
          context.counterCoupon = {
            code: payload.coupon_code,
            expected: payload.coupon_expected_discount,
            total: Number(payload.sales_total),
          };
          payload.coupon_discount_value = 0;
        }
        const coupon = reviewed ? null : await this.prepareCouponRedemption(req, payload);
        if (coupon?.error) return this.error(res, coupon.error, 409);
        if (coupon?.quantityCoupon) context.quantityCoupon = coupon.quantityCoupon;
        if (coupon?.singleUseCoupon) context.singleUseCoupon = coupon.singleUseCoupon;
        let creditCheck;
        if (
          payload.customer_id &&
          (String(payload.unpaid) === 'true' || String(payload.partial_check) === 'true')
        ) {
          try {
            creditClaim = await creditService.claimCheckout(
              payload.customer_id,
              context.branchId,
              req.assistCheckoutKey,
              req.assistCreditStarted
            );
            if (!creditClaim)
              creditCheck = {
                blocked: true,
                statusCode: 409,
                error:
                  'Another credit checkout is pending for this customer. Check Sales History before retrying.',
              };
          } catch {
            creditCheck = {
              blocked: true,
              statusCode: 503,
              error: 'Customer credit is unavailable. Retry the sale.',
            };
          }
        }
        creditCheck ??= await this.checkCustomerCreditLimit(req, payload);
        if (creditClaim && !creditCheck.blocked) {
          try {
            if (!(await creditClaim.beginPosting()))
              creditCheck = {
                blocked: true,
                statusCode: 409,
                error:
                  'Customer credit changed during checkout. Review the balance before retrying.',
              };
          } catch {
            creditCheck = {
              blocked: true,
              statusCode: 503,
              error: 'Customer credit could not be verified. Retry the sale.',
            };
          }
        }
        if (creditCheck.blocked) {
          if (creditClaim) await finishCredit();
          // No stock or sale was attempted. Allow a fresh check on the same review.
          if (
            req.assistCheckoutKey &&
            req.releaseRejectedStock &&
            !(await req.releaseRejectedStock())
          )
            return this.error(res, 'Check Sales History before retrying this checkout.', 503);
          if (counterCredit) {
            const room = this.counterCreditRoom(creditCheck.data, context.branchSettings);
            return creditRefusal(
              creditCheck.statusCode || 400,
              creditCheck.error,
              creditCheck.data?.code === 'CUSTOMER_LIMIT_REVIEW'
                ? { customer_limit_review: true }
                : creditCheck.data?.code === 'CREDIT_POLICY_REVIEW'
                  ? { credit_policy_review: true }
                  : creditCheck.data?.code === 'CREDIT_CURRENCY_REVIEW'
                    ? { credit_currency_review: true }
                    : room !== null
                      ? { maximum_credit_due: room }
                      : {}
            );
          }
          return this.error(
            res,
            creditCheck.error,
            creditCheck.statusCode || 400,
            creditCheck.data
          );
        }
      }

      let decisionOptions;
      if (payload.business_decision_id) {
        const decisions =
          require('../services/business-checkout-decisions').createCheckoutDecisions(
            await BaseModel.getDb()
          );
        decisionOptions = { beforeCommit: await decisions.gate(context, user, payload) };
      }
      if (req.assistCheckoutKey && req.verifyAssistCheckout) {
        // Keep the approved tender even if sale processing normalizes the payload.
        const { customer_id, sales_total, unpaid, partial_check, partial_balance } = payload;
        const tender = { customer_id, sales_total, unpaid, partial_check, partial_balance };
        decisionOptions = {
          ...decisionOptions,
          creditReservation: creditClaim,
          verifyAssistCheckout: async () => {
            const credit = await this.checkCustomerCreditLimit(req, tender);
            await req.verifyAssistCheckout();
            return credit;
          },
        };
      }
      const result = decisionOptions
        ? await salesService.processSale(payload, '', processValue, context, decisionOptions)
        : await salesService.processSale(payload, '', processValue, context);
      if (creditClaim) await finishCredit();

      if (!result || typeof result !== 'object') {
        return this.error(res, ERROR_MESSAGES.FAILED_TO_SAVE_SALE_UNEXPECTED, 500);
      }

      if (result.status !== true) {
        if (result.pointsBusy)
          return this.error(res, 'Check the previous points checkout before retrying.', 409);
        if (result.unavailableAdjustment === 'points') return pointsRefused();
        if (result.reservationInterrupted)
          return this.error(res, 'Check the receipt before retrying this credit checkout.', 409);
        if (result.stockUncertain) {
          if (req.assistCheckoutKey && req.markStockUncertain) {
            await req.markStockUncertain(result.savedNumber, result.repair);
            return res.status(503).json({
              type: 'error',
              code: 'CHECKOUT_VERIFY_STOCK',
              message: result.message,
              review_number: result.savedNumber,
              can_repair_stock: !!result.repair,
            });
          }
          return this.error(res, result.message, 503);
        }
        if (
          (result.stockRejected ||
            result.billRejected ||
            result.accessRejected ||
            result.creditRejected) &&
          req.assistCheckoutKey &&
          req.releaseRejectedStock
        ) {
          if (!(await req.releaseRejectedStock()))
            return this.error(res, 'Check Sales History before retrying this checkout.', 503);
          if (result.creditRejected) {
            const credit = result.creditRejected;
            return this.error(res, credit.error, credit.statusCode || 400, credit.data);
          }
          if (result.accessRejected) return this.error(res, result.message, 403);
          if (result.billRejected)
            return res
              .status(400)
              .json({ type: 'error', code: 'CHECKOUT_NOT_SAVED', message: result.message });
          const affected = payload.items?.find(
            (line) => String(line.item_id) === result.data?.[0]?.item_id
          );
          return res.status(400).json({
            type: 'error',
            code: 'CHECKOUT_CATALOG_BLOCKED',
            message: affected?.item_name
              ? 'Stock changed for ' + affected.item_name + '.'
              : 'Stock changed during checkout.',
          });
        }
        // A discount refusal is returned before inventory or payment writes.
        // Identify only this exact submission, never a previous uncertain sale.
        if (result.accessRejected && result.discountApprovalRejected && processValue === 'Add') {
          const key = req.headers?.['idempotency-key'];
          if (
            req.body?.approval_token &&
            typeof key === 'string' &&
            key === req.body.idempotencyKey &&
            /^[a-f0-9-]{36}$/i.test(key)
          ) {
            return this.error(res, result.message, 403, {
              code: 'discount_review',
              submission_outcome: 'not_saved',
              request_id: key,
            });
          }
        }
        if (result.accessRejected) return this.error(res, result.message, 403);
        if (decisionOptions && result.decisionError) {
          return res
            .status(result.decisionError.status)
            .json({ error: { code: result.decisionError.code } });
        }
        if (billingTransactionId && /duplicate key|E11000/i.test(result.message || '')) {
          const existingSale = await findSaleByBillingTransaction(
            BaseModel.license || user.license || user.license_id,
            payload.billing_transaction_id
          );
          if (existingSale) {
            if (!canReplayBilling(req, existingSale))
              return this.error(res, 'Check Sales History before retrying checkout.', 409);
            return this.success(
              res,
              await replaySaleData(existingSale),
              'Sale already saved. Duplicate billing prevented.',
              200
            );
          }
        }
        // Preserve the Classic shortage array. This identifies only the refused
        // attempt and cannot settle a previous submission with an unknown outcome.
        const attempt = req.headers?.['idempotency-key'];
        if (
          result.stockRejected === true &&
          Array.isArray(result.data) &&
          typeof attempt === 'string' &&
          attempt === req.body?.idempotencyKey &&
          /^[a-f0-9-]{36}$/i.test(attempt)
        ) {
          res.set('X-Posnic-Stock-Rejected', attempt);
        }
        // Mirror PHP controller behaviour: bubble up model message and data
        // when salesInsertUpdate fails.
        return this.error(res, result.message || ERROR_MESSAGES.SALES_NOT_ADDED, 400, result.data);
      }

      const message = processValue === 'Hold' ? successMessage : result.message || successMessage;

      const auditSaleId =
        result.data?.sale_number ||
        result.data?.sales_id ||
        result.data?.sale_id ||
        result.data?._id ||
        result.data?.id ||
        'new-sale';
      if (auditChanges.priceChanges.length) {
        await writeSaleAudit(
          req,
          'price_change',
          auditSaleId,
          'Item price changed during sale',
          auditChanges.priceChanges
        );
      }
      if (auditChanges.discounts.length) {
        await writeSaleAudit(
          req,
          'discount',
          auditSaleId,
          'Discount applied during sale',
          auditChanges.discounts
        );
      }

      // A held bill is not a completed sale, so it earns/redeems nothing yet.
      if (processValue !== 'Hold') {
        if (result.data.duplicate && context.counterPoints) {
          const sale = await salesService.getSaleById(result.data._id, {
            SaleModel: this.model || Sale,
          });
          if (!sale || !canReplayBilling(req, sale))
            return this.error(res, 'Check Sales History before retrying checkout.', 409);
          return this.success(res, await replaySaleData(sale), message, 200);
        }
        await this.applySaleBenefits(req, result.data, pointsClaim);
        if (pointsClaim?.pending) result.data.loyalty_pending = true;
      }

      return this.success(res, result.data, message, 200);
    } catch (error) {
      if (Number.isInteger(error.status) && typeof error.code === 'string')
        return res.status(error.status).json({ error: { code: error.code } });
      next(error);
    } finally {
      if (creditClaim) await finishCredit();
      if (pointsClaim) {
        try {
          await pointsClaim.release();
        } catch {
          // Never turn an already saved sale into a retryable payment error.
          console.error('[loyalty] check pending checkout before reusing points');
        }
      }
    }
  }

  // Create a new sale
  async create(req, res, next) {
    // The discount grant only governs reductions. It cannot authorize a sale.
    if (!this.checkPermission('sales', 'write', req.user)) {
      return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
    }
    return this.createOrHoldInternal(req, res, next, {
      processOverride: null,
      successMessage: SUCCESS_MESSAGES.SALE_ADDED,
    });
  }

  async update(req, res, next) {
    try {
      if (!this.checkPermission('sales', 'write', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_UPDATE_SALES, 403);
      }

      const { id } = req.params;
      let payload = req.updateSalePayload;
      let normalizedItems = req.updateSaleItems;

      if (!payload) {
        payload = req.body;
        if (typeof payload === 'string') {
          payload = safeJsonParse(payload, null);
        }

        if (!payload || typeof payload !== 'object') {
          return this.error(res, ERROR_MESSAGES.INVALID_SALE_PAYLOAD, 400);
        }

        let rawItems = payload.items;
        if (typeof rawItems === 'string') {
          rawItems = safeJsonParse(rawItems, []);
        }

        normalizedItems = normalizeSaleItems(rawItems);

        if (!normalizedItems.length) {
          return this.error(res, ERROR_MESSAGES.AT_LEAST_ONE_VALID_SALE_ITEM_REQUIRED, 400);
        }
      }

      await this.ensureContext(req);
      const { branch_id, branch_name } = this.resolveBranchContext(req);
      const user = req.user || {};

      let context = {
        branchId: branch_id,
        branchName: branch_name,
        licenseId: BaseModel.license || user.license || user.license_id,
        userId: user._id,
        userName: user.username || user.name || 'System',
        deviceId: getRequestDeviceId(req),
        salesPrefix: 'INV',
        stockManagement: true,
        stockLogStatus: true,
        roundOff: true,
        branchSettings: {},
        branchState: '',
      };

      if (!branch_id) {
        return this.error(res, ERROR_MESSAGES.BRANCH_CONTEXT_REQUIRED_UPDATE, 400);
      }

      const SaleModel = this.model || Sale;
      // Verify the sale exists via the service helper to keep DB access
      // out of the controller layer while preserving the 404 behaviour.
      const existingSale = await salesService.getSaleById(id, { SaleModel });

      if (!existingSale) {
        return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
      }

      if (
        existingSale.single_use_coupon?.includes(':') ||
        (payload.coupon_code &&
          (await couponService.getByCode(payload.coupon_code))?.discount_budget)
      )
        return this.error(
          res,
          'Budgeted promotions require a new checkout. Use a return for an existing campaign sale.',
          409
        );
      const auditChanges = await collectSaleAuditChanges(payload, existingSale);

      context.reviewDiscounts = this.reviewDiscounts(req, payload, auditChanges, existingSale);

      // Delegate Edit business logic to salesService.processSale (PHP
      // salesInsertUpdate parity for $process = 'Edit').
      // Enrich the context with branch-specific settings via the service
      context = await salesService.enrichSaleContext(context);
      context.counterCheckout = true;
      context.salesTeamCounter = true;
      context.allowCounterPriceOverride = this.canOverrideCounterPrice(req, payload);

      context.exactParkedCash = req.exactParkedCash === true;
      if (context.exactParkedCash && req.parkedCounts) context.parkedCounts = req.parkedCounts;
      if (context.exactParkedCash && req.cashReceivedMinor !== undefined) {
        const money = require('../utils/currency').counterPolicy(context.branchSettings);
        if (money.currencyDigits !== req.cashReceivedDigits) return res.sendStatus(409);
        context.cashReceivedMinor = req.cashReceivedMinor;
      }
      const result = payload.paid_bill_correction
        ? await require('../services/paid-bill-edit').amend(req, payload, context)
        : await salesService.processSale(payload, id, 'Edit', context);

      if (!result || typeof result !== 'object') {
        return this.error(res, ERROR_MESSAGES.FAILED_TO_UPDATE_SALE_UNEXPECTED, 500);
      }

      if (result.status !== true) {
        return this.error(
          res,
          result.message || ERROR_MESSAGES.SALES_NOT_UPDATED,
          result.accessRejected ? 403 : result.data?.code === 'hold_changed' ? 409 : 400,
          result.data
        );
      }

      if (auditChanges.priceChanges.length) {
        await writeSaleAudit(
          req,
          'price_change',
          existingSale.sales_id || id,
          'Item price changed while editing sale',
          auditChanges.priceChanges
        );
      }
      if (auditChanges.discounts.length) {
        await writeSaleAudit(
          req,
          'discount',
          existingSale.sales_id || id,
          'Discount changed while editing sale',
          auditChanges.discounts
        );
      }

      // PHP sales.php::edit() forwards the model message directly.
      return this.success(res, result.data, result.message || SUCCESS_MESSAGES.SALE_UPDATED, 200);
    } catch (error) {
      // Paid-bill correction uses branch-access errors with a numeric status.
      // Return expected refusals to the till instead of masking them as a 500.
      const status = error.statusCode || error.status;
      if (Number.isInteger(status) && status >= 400 && status < 500) {
        return this.error(res, error.message, status);
      }
      next(error);
    }
  }

  // Get all sales with filtering and pagination (legacy frontend-compatible)
  async getAll(req, res, next) {
    try {
      if (!this.checkPermission('sales', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
      }

      await this.ensureContext(req);

      const { page = 1, limit = 10, filters: rawFilters } = req.query;

      const numericLimit = Math.max(1, parseInt(limit, 10) || 10);
      const numericPage = Math.max(1, parseInt(page, 10) || 1);

      const SaleModel = this.model || Sale;

      // Parse legacy filters coming from the frontend (date range, sale_process, etc.)
      const parsedFilters = parseSalesFilters(rawFilters || {});

      // Apply session filtering to sales filters if user has permission
      const filteredSalesFilters = await sessionFilterUtil.applySessionFilterToSalesFilters(
        req,
        parsedFilters
      );

      // Apply branch scoping similar to PHP behaviour
      const { validBranchIds } = parseBranchIdsFromRequest(req);
      const filter = { ...filteredSalesFilters };
      if (validBranchIds.length) {
        // PHP sales list historically filters on branch_id; mirror that
        // here so we correctly match both legacy PHP documents (which
        // only had branch_id) and new Node sales (where branch_id is
        // synced from branch in the pre-save hook).
        filter.branch_id = { $in: validBranchIds };
      }

      // License scoping: in the PHP code, almost all sales queries
      // include the current license as part of the match filter. The
      // BaseModel.license value is set in ensureContext, so
      // enforce the same constraint here to avoid cross-license or
      // cross-branch bleed-through.
      if (BaseModel.license) {
        filter.license = BaseModel.license;
      }

      // By default, hide cancelled sales in history unless explicitly requested
      if (!Object.prototype.hasOwnProperty.call(filter, 'status')) {
        filter.status = { $ne: SALE_STATUS.CANCELLED };
      }

      // Sort the same sale timestamp shown in Sales History, including time of day.
      const options = {
        page: numericPage,
        limit: numericLimit,
        sortBy: 'date:desc,_id:desc',
      };

      /*
       * Sort, whitelisted (owner: highest bill, most items, date). Only
       * these names reach the query - a raw client-supplied field would
       * sort by anything on the document.
       */
      const SALE_SORTS = {
        recent: 'created_date:desc,_id:desc',
        date_desc: 'date:desc,_id:desc',
        date_asc: 'date:asc,_id:asc',
        updated_desc: 'updated_date:desc,_id:desc',
        total_desc: 'sales_total:desc,_id:desc',
        total_asc: 'sales_total:asc,_id:desc',
        items_desc: 'number_of_items:desc,_id:desc',
      };
      if (SALE_SORTS[req.query.sort]) {
        options.sortBy = SALE_SORTS[req.query.sort];
      }

      const kitchenHistory = req.query.kot_tables === 'true';
      if (kitchenHistory) {
        if (
          filter.sale_process !== 'KOT' ||
          req.query.receipt_picker === 'true' ||
          !BaseModel.license ||
          !BaseModel.currentBranch ||
          req.query.branch !== String(BaseModel.currentBranch)
        )
          return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
        // Keep the picker and its rows inside the active outlet, even if a
        // wider branch filter arrived with the dashboard request.
        filter.$and = [...(filter.$and || []), { branch_id: BaseModel.currentBranch }];
      }
      let selectedTable;
      if (
        kitchenHistory ||
        req.query.table_number ||
        req.query.tables_only ||
        req.query.serving_period
      ) {
        const branchDoc = await salesService.getBranchById(BaseModel.currentBranch);
        if (!branchDoc || ![true, 'true', 'enable', 1, '1'].includes(branchDoc.table_options)) {
          return this.error(res, 'Restaurant filters require Restaurant to be enabled.', 400);
        }
        const periods = req.query.serving_period
          ? await salesService.getReportServingPeriods()
          : [];
        const clauses = require('../helpers/restaurant-history-filter').restaurantHistoryFilter(
          req.query,
          periods,
          branchDoc.time_zone || process.env.DEFAULT_TIMEZONE || 'UTC'
        );
        // The choices include other tables in the same authorized history.
        // Defer only this exact table condition until the choices are read.
        if (kitchenHistory) selectedTable = clauses.find((clause) => clause.table_number?.$in);
        filter.$and = [
          ...(filter.$and || []),
          ...clauses.filter((clause) => clause !== selectedTable),
        ];
      }
      filter.$and = [
        ...(filter.$and || []),
        ...require('../helpers/sales-list-criteria')(req.query, req.user),
      ];
      if (!filter.$and.length) delete filter.$and;
      const picker = req.query.receipt_picker === 'true';
      let receiptZone, pickerWindow;
      if (picker) {
        res.set?.('Cache-Control', 'private, no-store');
        if (
          !canPos(req.user, 'reprint_receipt') ||
          !BaseModel.license ||
          !BaseModel.currentBranch ||
          String(BaseModel.currentBranch) !== req.query.branch
        )
          return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
        const branch = await salesService.getBranchById(BaseModel.currentBranch);
        if (!branch) return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
        const zone = branch.time_zone || process.env.DEFAULT_TIMEZONE;
        receiptZone = zone && require('moment-timezone').tz.zone(zone) ? zone : 'UTC';
        const clauses = require('../helpers/receipt-picker').criteria(
          req.query,
          BaseModel.currentBranch,
          receiptZone
        );
        if (!clauses || numericLimit > 50)
          return this.error(res, 'Check the receipt filters.', 400);
        pickerWindow = await receiptWindow(req);
        if (pickerWindow === null)
          return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
        if (pickerWindow) clauses.push({ date: pickerWindow });
        clauses.push({ status: { $ne: SALE_STATUS.CANCELLED } });
        filter.$and = [...(filter.$and || []), ...clauses];
      }
      const provenance = require('../helpers/sales-history-provenance')(req.query);
      if (provenance.length) filter.$and = [...(filter.$and || []), ...provenance];
      let kitchenTables;
      if (kitchenHistory) {
        res.set?.('Cache-Control', 'private, no-store');
        const values = await SaleModel.distinct('table_number', filter);
        kitchenTables = [
          ...new Set(
            values
              .filter((value) => typeof value === 'string' || typeof value === 'number')
              .map(String)
              .filter((value) => value.trim() && value.length <= 80)
          ),
        ];
        if (selectedTable) filter.$and.push(selectedTable);
      }
      const result = await salesService.listSales(filter, options, { SaleModel });

      const docs = Array.isArray(result?.results) ? result.results : [];
      const list = docs
        .map((doc) =>
          picker ? formatSaleListEntry(doc, { receipt: true }) : formatSaleListEntry(doc)
        )
        .filter(Boolean);

      const total = typeof result?.totalResults === 'number' ? result.totalResults : list.length;
      const totalPages =
        typeof result?.totalPages === 'number' && result.totalPages > 0
          ? result.totalPages
          : Math.max(1, Math.ceil(total / numericLimit));

      const payload = {
        list,
        ...(kitchenHistory ? { kitchenTables } : {}),
        current_page: result?.page || numericPage,
        per_page: result?.limit || numericLimit,
        total_pages: totalPages,
        total,
      };

      if (picker) {
        const { row, lines, returnedMatches } = require('../helpers/receipt-picker');
        payload.list = list.map(row);
        if (req.query.counter_copy === 'true') {
          const { counterCopyCandidate } = require('../helpers/receipt-picker');
          const byId = new Map(docs.filter(Boolean).map((doc) => [String(doc._id), doc]));
          for (const entry of payload.list) {
            entry.counterCopy = counterCopyCandidate(
              byId.get(String(entry._id)),
              req.user?._id,
              req.query.receipt_register
            );
          }
        }
        if (
          req.query.receipt_id &&
          payload.list.length === 1 &&
          payload.list[0]._id === req.query.receipt_id
        ) {
          payload.list[0].lines = lines(docs[0]);
          const matches = returnedMatches(
            docs[0],
            req.query.receipt_item,
            req.query.receipt_history === 'true'
          );
          if (matches.length) {
            const key = req.query.receipt_item ? 'returned_matches' : 'return_history';
            payload.list[0][key] = matches;
          }
        }
        payload.receiptZone = receiptZone;
        if (req.query.receipt_item !== undefined) payload.receiptItemFiltered = true;
      }
      if (req.query.include_summary === 'true') {
        // Reuse the fully scoped and filtered history query, including session restrictions.
        const summary = require('../services/sales-history-summary');
        payload.summary = await (
          picker ? summary(SaleModel, filter, { receipt: true }) : summary(SaleModel, filter)
        ).catch(() => null);
      }
      if (picker && !(await receiptStillAllowed(req, pickerWindow, this, true)))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);

      return this.success(res, payload, SUCCESS_MESSAGES.SALES_RETRIEVED, 200);
    } catch (error) {
      next(error);
    }
  }

  async counterKotPrint(req, res, next) {
    try {
      if (!this.checkPermission('sales', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
      }
      await this.ensureContext(req);
      const printing = require('../repositories/counter-kot-print.repository');
      const data = await printing.handle(req.params.id, req.body);
      return this.success(res, data);
    } catch (error) {
      if (error.status) return this.error(res, error.message, error.status);
      next(error);
    }
  }

  async getOne(req, res, next) {
    try {
      if (!this.checkPermission('sales', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
      }

      const { id } = req.params;

      await this.ensureContext(req);

      const SaleModel = this.model || Sale;
      const sessionDates = await receiptWindow(req);
      if (sessionDates === null)
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
      const result = await salesService.getLegacySaleDetails(id, { SaleModel, sessionDates });
      if (!(await receiptStillAllowed(req, sessionDates, this)))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);

      if (
        result &&
        typeof result === 'object' &&
        Object.prototype.hasOwnProperty.call(result, 'status')
      ) {
        if (result.status === true && result.data != null) {
          return this.success(res, result.data, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
        }
        return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404, result);
      }

      if (!result) {
        return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
      }

      return this.success(res, result, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
    } catch (error) {
      next(error);
    }
  }

  async delete(req, res, next) {
    try {
      if (!require('../utils/account-authority').installationOwner(req.user)) {
        return this.error(res, 'Only super admins can hard delete sales', 403);
      }
      if (!this.checkPermission('sales', 'delete', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_DELETE_SALES, 403);
      }

      // A sale delete is a void. If this user can't void on their own, require a
      // valid manager-approval token (minted by /authorizations/verify-pin|card).
      // Fails open for unconfigured users so existing tills are never blocked.
      if (!canPos(req.user, 'void_sale')) {
        const approved = isApprovedFor(
          req.body && req.body.approval_token,
          'void_sale',
          req.user && req.user._id
        );
        if (!approved) {
          return this.error(res, 'Voiding a sale needs manager approval', 403);
        }
      }

      // Ensure BaseModel branch / license / user context is set for
      // deleteSaleCollectionData side-effects (stock, wallet, logs, etc.).
      await this.ensureContext(req);

      const rawBody = req.body || {};

      const deleteSettings = await salesService.getBranchById(BaseModel.currentBranch);
      if (!deleteSettings || ![true, 'true'].includes(deleteSettings.allow_sale_hard_delete)) {
        return this.error(res, 'Hard delete of sales is disabled in Sales settings', 403);
      }
      if (![true, 'true'].includes(deleteSettings.module_recyclebin_enable)) {
        return this.error(res, 'Enable Recycle Bin before deleting sales', 403);
      }

      const extractIds = (body) => {
        if (!body) return [];

        // Most common case (current frontend): { data: ["<_id>", ...] }
        if (Array.isArray(body.data)) {
          return body.data;
        }

        // data might be a JSON stringified array
        if (typeof body.data === 'string') {
          const trimmed = body.data.trim();
          if (trimmed) {
            try {
              const parsed = JSON.parse(trimmed);
              if (Array.isArray(parsed)) return parsed;
            } catch {
              // fall through to legacy handling
            }
          }
        }

        // Legacy shapes: ids / sales_ids / sale_ids / selected_ids / selected
        const { ids, sales_ids, sale_ids, selected_ids, selected } = body;
        let rawIds = ids || sales_ids || sale_ids || selected_ids || selected;

        if (typeof rawIds === 'string') {
          const parsed = safeJsonParse(rawIds, null);
          if (Array.isArray(parsed)) {
            rawIds = parsed;
          } else {
            rawIds = rawIds
              .split(',')
              .map((value) => value.trim())
              .filter(Boolean);
          }
        } else if (rawIds && typeof rawIds === 'object' && !Array.isArray(rawIds)) {
          rawIds = Object.values(rawIds);
        }

        if (Array.isArray(rawIds)) {
          return rawIds;
        }

        // Fallback: body itself may be an array or an object like
        // { "0": "id1", "1": "id2" } - treat all string values as IDs.
        if (Array.isArray(body)) {
          return body;
        }

        const values = Object.values(body);
        if (values.length && values.every((v) => typeof v === 'string')) {
          return values;
        }

        return [];
      };

      const rawIds = extractIds(rawBody);

      const validIds = rawIds
        .map((value) => (value && value._id ? value._id : value))
        .map((value) => (value != null ? String(value).trim() : ''))
        .filter((value) => !!value && mongoose.Types.ObjectId.isValid(value));

      if (!validIds.length) {
        return this.error(res, ERROR_MESSAGES.NO_VALID_SALE_IDS_FOR_DELETE, 400);
      }

      const SaleModel = this.model || Sale;
      const deletedSales = await Promise.all(
        validIds.map((id) => salesService.getSaleById(id, { SaleModel }))
      );
      const result = await salesService.deleteSales(validIds, {
        SaleModel,
        requireRecycleBackup: true,
      });

      // Mirror PHP sales.php::delete behaviour, which calls
      // SalesModel::deleteSaleCollectionData and forwards its
      // status + data into response('success', 'Sales deleted successfully', $data, 200)
      // or response('error', 'Sales Not deleted', $data, 404).
      if (!result || typeof result !== 'object') {
        return this.error(res, ERROR_MESSAGES.SALES_NOT_DELETED, 500);
      }

      if (result.status === true) {
        await Promise.all(
          validIds.map((id, index) =>
            writeSaleAudit(req, 'delete', deletedSales[index]?.sales_id || id, 'Sale deleted', {
              sales_id: deletedSales[index]?.sales_id || '',
              total: deletedSales[index]?.sales_total || deletedSales[index]?.total || 0,
            })
          )
        );
        return this.success(res, result.data, SUCCESS_MESSAGES.SALES_DELETED, 200);
      }

      // Known domain conflicts explain the required next action. Unexpected
      // database failures keep the generic message rather than exposing internals.
      const statusCode = Number(result.statusCode);
      const domainError = [400, 403, 404, 409, 422].includes(statusCode);
      return this.error(
        res,
        domainError && result.message ? result.message : ERROR_MESSAGES.SALES_NOT_DELETED,
        domainError ? statusCode : statusCode >= 500 ? 500 : 404,
        result.data
      );
    } catch (error) {
      next(error);
    }
  }

  /**
   * Legacy endpoint: GET /sales/getLatestSales
   * Returns the latest 6 sales for the current branch.
   */
  async clearParkedSales(req, res, next) {
    try {
      if (!this.checkPermission('sales', 'write', req.user))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      if (req.body?.confirmed !== true)
        return this.error(res, 'Confirm clearing parked sales first.', 400);
      await this.ensureContext(req);
      const result = await require('../services/parked-sales').clearAll(await BaseModel.getDb(), {
        branchId: resolveBranchId(req.user, req.session) || BaseModel.currentBranch,
        licenseId: BaseModel.license,
        userId: req.user?._id,
      });
      return this.success(res, result, 'Parked sales cleared');
    } catch (error) {
      next(error);
    }
  }

  async getLatestSales(req, res) {
    try {
      // PHP controller uses sales write access for this endpoint
      // (Sales::getLatestSales) and returns
      //   response('success', 'Recent Sales Retrived', $data, 200)
      // or
      //   response('error', 'Recent Sales Not Retrived ', $data, 404).
      if (!this.checkPermission('sales', 'write', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Ensure BaseModel context (license, branch) is initialised
      await this.ensureContext(req);

      const SaleModel = this.model || Sale;

      // Resolve branch similar to PHP: use current branch / branch_id
      const branchId = resolveBranchId(req.user, req.session) || BaseModel.currentBranch;

      const preview = req.query?.type === 'hold' && req.query.holdId !== undefined;
      const paged = req.query?.type === 'hold' && !preview && req.query.before !== undefined;
      if (
        req.query?.type === 'hold' &&
        (preview ||
          paged ||
          req.query.expectedBranch !== undefined ||
          req.query.search !== undefined) &&
        (!branchId ||
          !BaseModel.license ||
          !this.checkPermission('sales', 'read', req.user) ||
          ((preview || paged) && !req.query.expectedBranch) ||
          (req.query.expectedBranch !== undefined && req.query.expectedBranch !== String(branchId)))
      ) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // A parked seller is a display snapshot, never a roster lookup. Apply
      // the same branch restrictions as Sales Team in addition to sales ACLs.
      const sellerLicense = req.user.license || req.user.license_id || req.tenantContext?.licenseId;
      const sellerBranch =
        req.tenantContext?.branchId ||
        req.session?.selectedBranchId ||
        req.session?.branch_id ||
        req.user.branch_id;
      const showSeller =
        preview &&
        req.query.seller === '1' &&
        !req.isApiKey &&
        sellerBranch &&
        String(sellerBranch) === String(branchId) &&
        sellerLicense &&
        String(sellerLicense) === String(BaseModel.license) &&
        (!req.user.branch_access?.length ||
          req.user.branch_access.some(
            (entry) => String(entry.branch_id || entry) === String(branchId)
          ));
      if (showSeller) res.set('Cache-Control', 'no-store');

      const latestSales = await salesService.getLatestSales(
        {
          branchId,
          licenseId: BaseModel.license,
          // type=hold: the sale screen's Parked tab - holds only, more rows.
          holdOnly: req.query?.type === 'hold',
          holdSearch: req.query?.type === 'hold' ? req.query.search : undefined,
          ...(preview ? { holdId: req.query.holdId } : {}),
          ...(showSeller ? { showSeller: true } : {}),
          ...(paged ? { holdBefore: req.query.before } : {}),
        },
        { SaleModel }
      );

      // PHP model encodes the array as JSON string or returns 0
      const page = paged ? latestSales.slice(0, 20) : latestSales;
      const latestSaleJson = page.length > 0 ? JSON.stringify(page) : 0;

      return res.status(200).json({
        type: 'success',
        message: SUCCESS_MESSAGES.RECENT_SALES_RETRIEVED,
        data: latestSaleJson,
        ...(paged && latestSales.length > 20 ? { nextBefore: page[19].sales_document_id } : {}),
      });
    } catch (error) {
      console.error('Error in getLatestSales:', error);
      return res.status(500).json({
        type: 'error',
        message: ERROR_MESSAGES.RECENT_SALES_NOT_RETRIEVED,
        data: null,
      });
    }
  }

  async historyFilterOptions(req, res) {
    try {
      if (!this.checkPermission('sales', 'read', req.user))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      const branchId = req.query.branch || resolveBranchId(req.user, req.session);
      await this.readServingPeriods(req, branchId); // validates branch access and tenant ownership
      const licenseId =
        req.tenantContext?.licenseId ||
        req.user?.license ||
        req.user?.license_id ||
        req.user?.licenseId;
      const pipeline = require('../helpers/sales-history-options')({
        branchId,
        licenseId,
        field: req.query.field,
        query: req.query.query || '',
      });
      const db = currentConnection(mongoose.connection).db;
      const recorded = await db
        .collection('sales')
        .aggregate(pipeline, { maxTimeMS: 5000 })
        .toArray();
      let options = recorded;
      if (['staff', 'seller'].includes(req.query.field)) {
        const branch = new mongoose.Types.ObjectId(String(branchId));
        const match = {
          license: new mongoose.Types.ObjectId(String(licenseId)),
          $or: [{ branch_id: branch }, { 'branch_access.branch_id': branch }],
        };
        const term = (req.query.query || '').trim();
        if (term) {
          const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
          match.$and = [
            {
              $or: ['username', 'email', 'name', 'firstname', 'lastname'].map((key) => ({
                [key]: pattern,
              })),
            },
          ];
        }
        const employees = await db
          .collection('users')
          .find(match, {
            projection: { username: 1, email: 1, name: 1, firstname: 1, lastname: 1 },
          })
          .sort({ username: 1, _id: 1 })
          .limit(25)
          .toArray();
        const roster = employees.map((user) => {
          const name =
            user.name ||
            [user.firstname, user.lastname].filter(Boolean).join(' ') ||
            user.username ||
            user.email;
          return {
            value: (req.query.field === 'staff' ? 'employee:' : '') + String(user._id),
            label: user.email && user.email !== name ? name + ' · ' + user.email : name,
          };
        });
        options = roster.concat(
          recorded.filter((option) => !roster.some((user) => user.value === option.value))
        );
      }
      return this.success(res, options, 'Filter options loaded');
    } catch (error) {
      return this.error(res, error.message, error.statusCode || 500);
    }
  }

  async servingPeriodOptions(req, res) {
    try {
      if (
        !this.checkPermission('report', 'read', req.user) &&
        !this.checkPermission('sales', 'read', req.user)
      )
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      const branchId = req.query.branch || resolveBranchId(req.user, req.session);
      const data = await this.readServingPeriods(req, branchId);
      return this.success(res, data, 'Serving periods loaded');
    } catch (error) {
      return this.error(res, error.message, error.statusCode || 500);
    }
  }

  async readServingPeriods(req, branchId) {
    const fail = (message, statusCode = 400) => {
      throw Object.assign(new Error(message), { statusCode });
    };
    if (!mongoose.Types.ObjectId.isValid(String(branchId || '')))
      fail('Choose one branch to filter by serving period.');
    const licenseId =
      req.tenantContext?.licenseId ||
      req.user?.license ||
      req.user?.license_id ||
      req.user?.licenseId;
    const allowed = req.user?.branch_access;
    if (
      Array.isArray(allowed) &&
      allowed.length &&
      !allowed.some((b) => String(b.branch_id || b) === String(branchId))
    )
      fail('You do not have access to this branch.', 403);
    const branch = await salesService.getBranchById(branchId);
    if (!branch || !licenseId || String(branch.license) !== String(licenseId))
      fail('Branch not found.', 404);
    const restaurant_enabled = [true, 'true', 'enable', 1, '1'].includes(branch.table_options);
    const serving_periods = restaurant_enabled
      ? await salesService.getReportServingPeriods({ branchId, licenseId })
      : [];
    return {
      restaurant_enabled,
      serving_periods,
      timezone: branch.time_zone || process.env.DEFAULT_TIMEZONE || 'UTC',
    };
  }

  async reportDateSettings(branchId) {
    try {
      return await currentConnection(mongoose.connection)
        .db.collection('branches')
        .findOne({ _id: branchId }, { projection: { client_dateformat: 1, time_zone: 1 } });
    } catch (err) {
      console.warn('Sales report: could not read branch date settings:', err.message);
      return null;
    }
  }

  async reportServingMatch(req, branchIds) {
    if (!req.query.serving_period) return [];
    if (branchIds.length !== 1)
      throw Object.assign(new Error('Choose one branch to filter by serving period.'), {
        statusCode: 400,
      });
    const options = await this.readServingPeriods(req, branchIds[0]);
    if (!options.restaurant_enabled)
      throw Object.assign(new Error('Restaurant is not enabled for this branch.'), {
        statusCode: 400,
      });
    return require('../helpers/restaurant-history-filter').restaurantHistoryFilter(
      { serving_period: req.query.serving_period },
      options.serving_periods,
      options.timezone
    );
  }

  async dailySalesReports(req, res) {
    try {
      // ---- Access check (null-safe) ----
      const hasReportAccess = this.checkPermission('report', 'read', req.user);

      if (!hasReportAccess) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // ---- Read & sanitize inputs ----
      const { branch, type } = req.query;

      // Normalize type to allowlist
      const allowedTypes = ['VIEW', 'CSV', 'PDF'];
      let normalizedType = type ? type.toUpperCase().trim() : 'VIEW';
      if (!allowedTypes.includes(normalizedType)) {
        normalizedType = 'VIEW';
      }

      // ---- Verify branch exists ----
      const branchDoc = await salesService.getBranchById(branch);
      if (!branchDoc) {
        return this.error(res, ERROR_MESSAGES.BRANCH_NOT_FOUND, 404);
      }

      const restaurantEnabled = [true, 'true', 'enable', 1, '1'].includes(branchDoc.table_options);
      if (
        !restaurantEnabled &&
        (req.query.serving_period || req.query.start_time || req.query.end_time)
      )
        return this.error(res, 'Serving-period filters require Restaurant to be enabled.', 400);
      const servingPeriods = restaurantEnabled
        ? await salesService.getReportServingPeriods({
            branchId: branch,
            licenseId: BaseModel.license || req.user.license || req.user.license_id,
          })
        : [];
      const period = require('../helpers/daily-report-period').dailyReportPeriod(
        req.query,
        branchTimezone(branchDoc),
        servingPeriods || []
      );
      const start = period.start,
        end = period.end;
      const filteredDateRange = await sessionFilterUtil.applySessionFilter(req, {
        start_date: start,
        end_date: end,
      });

      const SaleModel = this.model || Sale;
      const branchObjectId = new mongoose.Types.ObjectId(branch);

      // Use the same posted-sale rule as the dashboard and report exports.
      const match = dailySalesMatch(
        req,
        branchDoc,
        branchObjectId,
        period.match('date', filteredDateRange.start_date)
      );

      // Separate filters without sale_process restriction to catch ALL cancelled items
      const cancellationMatch = {
        $and: [period.match('date', filteredDateRange.start_date), { branch_id: branchObjectId }],
      };

      const { productAgg, paymentAgg, salesPayments, taxAgg, cancellationAgg } =
        await salesService.getDailySalesReportAggregates(
          { match, cancellationMatch },
          { SaleModel }
        );

      const closingBalances = await require('../services/report-closing-stock').closingStock(
        await BaseModel.getDb(),
        {
          branch,
          license: BaseModel.license || req.user.license || req.user.license_id,
          end,
          itemIds: productAgg.map((item) => item._id?.item_id).filter(Boolean),
        }
      );
      const productDetails = productAgg.map((item) => {
        const subtotal = item.subtotal ?? 0;
        const totalAmount = item.totalAmount ?? 0;
        const totalQty = item.totalQty ?? 0;
        const totalCompanyPrice = item.totalCompanyPrice ?? 0;
        const taxRate = item._id?.tax_rate ?? 0;
        return {
          product_name: item._id?.name || item._id?.item_name || 'Unknown',
          product_sku: item._id?.sku || '',
          product_qty: totalQty,
          closing_stock: closingBalances.get(String(item._id?.item_id)) ?? null,
          product_total: roundToTwo(totalAmount),
          product_subtotal: roundToTwo(subtotal),
          product_profit: roundToTwo(subtotal - totalCompanyPrice),
          product_discount: roundToTwo(item.totalDiscount ?? 0),
          product_tax: roundToTwo(item.totalTax ?? 0),
          product_avg: roundToTwo(totalQty ? subtotal / totalQty : 0),
          tax_type: 'inclusive',
          tax_rate: taxRate,
        };
      });

      const paymentDetails = paymentAgg.map((item) => ({
        payment_mode: item._id || 'Cash',
        sale_payment: roundToTwo(item.total ?? 0),
      }));

      // Payment aggregation, dine/table and tax aggregations are provided
      // via salesService.getDailySalesReportAggregates above.

      const taxDetails = taxAgg.map((taxDoc) => {
        const taxRate = taxDoc._id?.tax_rate ?? 0;
        const taxName = taxDoc._id?.tax_name || `Tax${taxRate}%`;
        const taxType = taxDoc._id?.tax_type || 'inclusive';
        return {
          tax_name: taxName,
          tax_rate: taxRate,
          tax_type: taxType,
          total_tax: roundToTwo(taxDoc.tax_amount ?? 0),
        };
      });

      // Build dine_details
      const dineMap = new Map();
      salesPayments.forEach((saleDoc) => {
        const dineType = saleDoc.dine_type || null;
        if (dineType) {
          const existing = dineMap.get(dineType) || { count: 0, pax: 0, amount: 0 };
          existing.count += 1;
          existing.pax += Number(saleDoc.person_count) || 0;
          existing.amount += Number(saleDoc.sales_total || saleDoc.total) || 0;
          dineMap.set(dineType, existing);
        }
      });

      const dineDetails = Array.from(dineMap.entries()).map(([type, data]) => ({
        dine_type: type,
        dine_count: data.count,
        dine_pax: data.pax,
        dine_amount: roundToTwo(data.amount),
      }));

      // Build table_summary
      const tableMap = new Map();
      salesPayments.forEach((saleDoc) => {
        const tableNumber = saleDoc.table_number || '';
        if (tableNumber) {
          const existing = tableMap.get(tableNumber) || {
            table_id: '',
            table_number: tableNumber,
            name: tableNumber,
            total_amount: 0,
            total_qty: 0,
            table_pax: 0,
            payment_modes: new Set(),
            tax_amount: 0,
            amount_without_tax: 0,
            round_off_total: 0,
            payment_modes_with_amounts: [],
          };

          const saleTotal = Number(saleDoc.sales_total || saleDoc.total) || 0;
          existing.total_amount += saleTotal;
          existing.table_pax += Number(saleDoc.person_count) || 0;

          // Calculate quantities and tax
          if (Array.isArray(saleDoc.items)) {
            saleDoc.items.forEach((item) => {
              const qty = Number(item.quantity || item.item_quantity) || 0;
              const unitPrice = Number(item.unit_price || item.item_price) || 0;
              const taxAmount = Number(item.tax_amount) || 0;

              existing.total_qty += qty;
              existing.tax_amount += taxAmount;
              existing.amount_without_tax += qty * unitPrice;
            });
          }

          // Track payment modes
          if (saleDoc.multi_payment && typeof saleDoc.multi_payment === 'object') {
            for (const method of Object.keys(saleDoc.multi_payment)) {
              existing.payment_modes.add(method);
            }
          } else if (Array.isArray(saleDoc.payments) && saleDoc.payments.length) {
            saleDoc.payments.forEach((payment) => {
              const method = payment?.method || 'other';
              const displayMode =
                method === 'cash'
                  ? 'Cash'
                  : method === 'card'
                    ? 'Card'
                    : method === 'bank_transfer'
                      ? 'Bank Transfer'
                      : method === 'credit'
                        ? 'Credit'
                        : 'Other';
              existing.payment_modes.add(displayMode);
            });
          } else if (saleDoc.payment_mode) {
            existing.payment_modes.add(saleDoc.payment_mode);
          }

          tableMap.set(tableNumber, existing);
        }
      });

      const tableSummary = Array.from(tableMap.entries()).map(([tableNum, data]) => ({
        table_id: data.table_id,
        table_number: data.table_number,
        name: data.name,
        total_amount: roundToTwo(data.total_amount),
        total_qty: data.total_qty,
        table_pax: data.table_pax,
        payment_modes: Array.from(data.payment_modes),
        tax_amount: roundToTwo(data.tax_amount),
        amount_without_tax: roundToTwo(data.amount_without_tax),
        round_off_total: 0,
        payment_modes_with_amounts: Array.from(data.payment_modes).map(
          (mode) => `${mode} ₹ ${roundToTwo(data.total_amount).toFixed(2)}`
        ),
      }));

      // Build extra_discount
      let totalExtraDiscount = 0;
      let totalSaleExtraDiscount = 0;
      const discountByType = new Map();

      salesPayments.forEach((saleDoc) => {
        const extraDiscount = Number(saleDoc.extra_discount) || 0;
        const saleExtraDiscount = Number(saleDoc.sale_extra_discount) || 0;
        const discountType = saleDoc.extra_discount_type || 'price';

        if (extraDiscount > 0 || saleExtraDiscount > 0) {
          totalExtraDiscount += extraDiscount;
          totalSaleExtraDiscount += saleExtraDiscount;

          const existing = discountByType.get(discountType) || {
            type: discountType,
            extra_discount_total: 0,
            sale_extra_discount_total: 0,
            count_sales: 0,
          };

          existing.extra_discount_total += extraDiscount;
          existing.sale_extra_discount_total += saleExtraDiscount;
          existing.count_sales += 1;

          discountByType.set(discountType, existing);
        }
      });

      const extraDiscountByType = Array.from(discountByType.values()).map((data) => ({
        type: data.type,
        extra_discount_total: roundToTwo(data.extra_discount_total),
        sale_extra_discount_total: roundToTwo(data.sale_extra_discount_total),
        count_sales: data.count_sales,
      }));

      const timeZone = branchTimezone(branchDoc);

      const branchDetails = {
        date: formatDateForTimezone(new Date(), timeZone),
        from_date: formatDateForTimezone(start, timeZone),
        to_date: formatDateForTimezone(new Date(end.getTime() - 1), timeZone),
        branch_name: branchDoc.branch_name,
        branch_address: branchDoc.store_address || '',
        branch_phone: branchDoc.store_telephone || '',
        branch_email: branchDoc.store_email || '',
        sales_type: normalizedType,
        period_label: period.label,
        restaurant_enabled: restaurantEnabled,
        serving_periods: servingPeriods || [],
      };

      // ---- Build response data ----
      const spoilageService = require('../services/spoilage');
      const spoilageDetails = await spoilageService.daily(await BaseModel.getDb(), {
        branch,
        license: BaseModel.license || req.user.license || req.user.license_id,
        from: spoilageService.dateAt(start, branchTimezone(branchDoc)),
        to: spoilageService.dateAt(new Date(+new Date(end) - 1), branchTimezone(branchDoc)),
      });
      const spoilageBalances = await require('../services/report-closing-stock').reconciliation(
        await BaseModel.getDb(),
        {
          branch,
          license: BaseModel.license || req.user.license || req.user.license_id,
          start: new Date(start),
          end: new Date(end),
          itemIds: spoilageDetails.flatMap((entry) => entry.lines.map((line) => line.itemId)),
        }
      );
      for (const entry of spoilageDetails)
        for (const line of entry.lines)
          line.stockSummary = spoilageBalances.get(String(line.itemId)) || null;
      const responseData = {
        spoilage_details: spoilageDetails,
        branch_details: branchDetails,
        product_details: productDetails,
        payment_details: paymentDetails,
        dine_details: dineDetails,
        tax_details: taxDetails,
        extra_discount: {
          total_extra_discount: roundToTwo(totalExtraDiscount),
          total_sale_extra_discount: roundToTwo(totalSaleExtraDiscount),
          by_type: extraDiscountByType,
        },
        table_summary: tableSummary,
        cancellation_summary: [],
      };

      const cancellationSummary = cancellationAgg.map((row) => ({
        table_number: row._id?.table_number || '',
        item_name: row._id?.item_name || '',
        cancel_count: roundToTwo(row.cancel_count ?? 0),
        cancel_amount: roundToTwo(row.cancel_amount ?? 0),
      }));

      responseData.cancellation_summary = cancellationSummary;

      // ---- Return success response ----
      return this.success(res, responseData, SUCCESS_MESSAGES.GET_SUCCESSFULLY_LOWER, 200);
    } catch (error) {
      // Last-resort safety net
      console.error('Error generating daily sales report:', error);
      return this.error(
        res,
        error.statusCode === 400 ? error.message : ERROR_MESSAGES.SERVER_ERROR,
        error.statusCode || 500,
        error.message
      );
    }
  }

  /**
   * PHP: returnProductDetails()
   * Get return product details for a single sale (used by return report sidebar)
   */
  async returnProductDetails(req, res) {
    try {
      const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
      const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
      const options = { limit, page };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        sales_id: req.query.sales_id,
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.returnProductReportPage(data, options, {
        SaleModel,
      });

      if (result.status === true) {
        const { status: _ignoredStatus, ...payload } = result;
        return this.success(res, payload, SUCCESS_MESSAGES.GET_SUCCESSFULLY, 200);
      }

      return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
    } catch (error) {
      console.error('Error in SalesController.returnProductDetails:', error);
      return this.error(res, error.message || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 500);
    }
  }

  /**
   * PHP: returnProductViewPage()
   * Get detailed view data for a specific return (used by Return Reports modal)
   */
  async returnProductView(req, res) {
    try {
      // Permissions: same as other report endpoints
      const hasReportAccess = this.checkPermission('report', 'read', req.user);
      if (!hasReportAccess) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      await this.ensureContext(req);

      const id = req.query.id || req.body?.id || null;
      if (!id) {
        return this.error(res, 'Return id is required', 400);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.returnProductViewPage(id, { SaleModel });

      if (result && result.status === true) {
        // Frontend expects data to be the raw productValues array
        return this.success(res, result.data, result.message || SUCCESS_MESSAGES.GET_SUCCESSFULLY);
      }

      return this.error(
        res,
        (result && result.message) || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND,
        404,
        result && result.data
      );
    } catch (error) {
      console.error('Error in SalesController.returnProductView:', error);
      return this.error(res, error.message || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 500);
    }
  }

  /**
   * Daily Sales Report PDF Generation
   * GET /sales/dailyReportPdf
   */
  async dailyReportPdf(req, res) {
    try {
      // ---- Access check (null-safe) ----
      const hasReportAccess = this.checkPermission('report', 'read', req.user);

      if (!hasReportAccess) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // ---- Read & sanitize inputs ----
      const { branch, type } = req.query;

      // Validate before database access; resolve actual windows in the shop timezone below.
      require('../helpers/daily-report-period').dailyReportPeriod(
        { ...req.query, serving_period: undefined },
        'UTC'
      );
      const branchDoc = await salesService.getBranchById(branch);
      if (!branchDoc) return this.error(res, ERROR_MESSAGES.BRANCH_NOT_FOUND, 404);
      const restaurantEnabled = [true, 'true', 'enable', 1, '1'].includes(branchDoc.table_options);
      if (
        !restaurantEnabled &&
        (req.query.serving_period || req.query.start_time || req.query.end_time)
      )
        return this.error(res, 'Serving-period filters require Restaurant to be enabled.', 400);
      const servingPeriods = restaurantEnabled
        ? await salesService.getReportServingPeriods({
            branchId: branch,
            licenseId: BaseModel.license || req.user.license || req.user.license_id,
          })
        : [];
      const period = require('../helpers/daily-report-period').dailyReportPeriod(
        req.query,
        branchTimezone(branchDoc),
        servingPeriods || []
      );
      const start = period.start,
        end = period.end;
      const filteredDateRange = await sessionFilterUtil.applySessionFilter(req, {
        start_date: start,
        end_date: end,
      });

      const SaleModel = this.model || Sale;
      const branchObjectId = new mongoose.Types.ObjectId(branch);
      const match = dailySalesMatch(
        req,
        branchDoc,
        branchObjectId,
        period.match('date', filteredDateRange.start_date)
      );

      const {
        productAgg,
        paymentAgg,
        taxAgg,
        extraDiscountSummary,
        denomination,
        mixedCurrencies,
      } = await salesService.getDailyReportPdfAggregates(
        { match, currency: branchDoc.currency },
        { SaleModel }
      );
      if (mixedCurrencies) {
        return this.error(
          res,
          'This period contains different currencies or precisions. Download the sales CSV to review each receipt.',
          409
        );
      }
      const closingBalances = await require('../services/report-closing-stock').closingStock(
        await BaseModel.getDb(),
        {
          branch,
          license: BaseModel.license || req.user.license || req.user.license_id,
          end,
          itemIds: productAgg.map((item) => item._id?.item_id).filter(Boolean),
        }
      );

      const timeZone = branchTimezone(branchDoc);

      const code = denomination?.code || currencyCode(branchDoc.currency);
      const digits = denomination?.digits ?? currencyFractionDigits(branchDoc.currency);
      const symbol = String(branchDoc.currency_symbol || branchDoc.currency_type || '').trim();

      // Generate PDF using pdfkit
      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({
        margin: 40,
        size: 'A4',
      });

      let currencyFont = 'Helvetica';
      let currencyBoldFont = 'Helvetica-Bold';
      if (reportUnicodeFontPath && fs.existsSync(reportUnicodeFontPath)) {
        try {
          doc.registerFont('ReportCurrency', reportUnicodeFontPath);
          currencyFont = 'ReportCurrency';
        } catch (e) {
          console.log('Report currency font load failed:', e.message);
        }
      }
      if (reportUnicodeBoldFontPath && fs.existsSync(reportUnicodeBoldFontPath)) {
        try {
          doc.registerFont('ReportCurrencyBold', reportUnicodeBoldFontPath);
          currencyBoldFont = 'ReportCurrencyBold';
        } catch (e) {
          console.log('Report currency bold font load failed:', e.message);
        }
      }

      const currency = code || (/^[A-Za-z$]{1,5}$/.test(symbol) ? symbol : '');
      const formatMoney = (value) =>
        [currency, (Number(value) || 0).toFixed(digits)].filter(Boolean).join(' ');
      const writeMoney = (value, x, y, options = {}, isBold = false) => {
        // The items table labels the currency once. PDFKit can still wrap
        // a value when given a width, even when lineBreak is disabled.
        const compact = options.width < 100;
        const text = compact ? (Number(value) || 0).toFixed(digits) : formatMoney(value);
        const size = compact ? 8 : 9;
        doc.font(isBold ? currencyBoldFont : currencyFont).fontSize(size);
        const measured = doc.widthOfString?.(text) || options.width;
        const scale = Math.min(1, options.width / measured);
        doc
          .fontSize(size * scale)
          .text(text, x + options.width - measured * scale, y, { lineBreak: false });
        doc.fontSize(size);
      };

      // Set response headers for PDF
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=daily-sales-report-${Date.now()}.pdf`
      );

      // Pipe PDF to response
      doc.pipe(res);

      // Pre-resolve logo paths used in header/footer
      const defaultStoreLogo = path.join(__dirname, '../img/store.png');
      const defaultPosnicLogo = path.join(__dirname, '../img/posnicicon.png');
      // Footer branding: the white-label brand logo when this install has one,
      // so a shop's daily report never carries our mark; posnic only as a last
      // resort for an unbranded install.
      const footerBrandLogo = require('../helpers/brand').brandLogoPath() || defaultPosnicLogo;

      // Match the logo resolution behaviour used by the shared
      // pdfGenerator utilities so branch logos load reliably for
      // values such as "uploads/branches/logo.png", full URLs, or
      // absolute filesystem paths. When anything goes wrong we fall
      // back to the bundled store.png.
      const resolveBranchLogoPath = () => {
        let branchImagePath = defaultStoreLogo;

        if (branchDoc && typeof branchDoc.logo === 'string') {
          const rawLogo = branchDoc.logo.trim();

          if (rawLogo && rawLogo !== 'store.png') {
            if (rawLogo.startsWith('http://') || rawLogo.startsWith('https://')) {
              branchImagePath = rawLogo;
            } else if (path.isAbsolute(rawLogo)) {
              branchImagePath = rawLogo;
            } else {
              // Relative path such as "uploads/branches/logo.png" -
              // resolve from ApiV2/src to keep parity with other PDFs.
              branchImagePath = path.join(__dirname, '..', rawLogo);
            }
          }
        }

        return branchImagePath;
      };

      let currentPageNumber = 1;

      const drawHeader = () => {
        // Layout similar to PHP header: 3 columns inside [50, 50 + 515]
        const contentLeft = 50;
        const contentWidth = 515;

        const leftWidth = 180; // ~30%
        const middleWidth = 200; // ~40%
        const rightWidth = contentWidth - leftWidth - middleWidth; // rest

        const leftX = contentLeft;
        const middleX = leftX + leftWidth;
        const rightX = middleX + middleWidth;

        // Only print contact details supplied by this outlet.
        doc
          .fontSize(14)
          .font(currencyBoldFont)
          .text(branchDoc.branch_name, leftX, 50, {
            width: leftWidth - 8,
            height: 20,
            ellipsis: true,
          });
        const contacts = [
          branchDoc.store_address,
          branchDoc.store_telephone,
          branchDoc.store_email,
        ].filter(Boolean);
        contacts.forEach((value, index) => {
          doc
            .fontSize(9)
            .font(currencyFont)
            .text(String(value).replace(/\s+/g, ' '), leftX, 72 + index * 13, {
              width: leftWidth - 8,
              height: 13,
              ellipsis: true,
            });
        });

        // Date range in the middle column (center-aligned)
        doc
          .fontSize(9)
          .font('Helvetica')
          .text(`From date : ${formatDateForTimezone(start, timeZone)}`, middleX, 50, {
            width: middleWidth,
            align: 'center',
          });
        doc.text(
          `To date : ${formatDateForTimezone(new Date(end.getTime() - 1), timeZone)}`,
          middleX,
          65,
          {
            width: middleWidth,
            align: 'center',
          }
        );

        doc
          .font(currencyFont)
          .fontSize(8)
          .text(period.label, middleX, 80, { width: middleWidth, align: 'center' });

        // Branch shop icon/logo on the right column (top-right). Use a
        // slightly smaller icon and drop it a little below the top margin so
        // it matches the clean spacing of the legacy PHP PDF and never looks
        // cropped against the page edge.
        const branchImagePath = resolveBranchLogoPath();
        try {
          const logoSize = 40;
          const logoX = contentLeft + contentWidth - logoSize; // right edge
          const logoY = 45;
          doc.image(branchImagePath, logoX, logoY, {
            width: logoSize,
            height: logoSize,
          });
        } catch (err) {
          // Fallback to default store logo if the branch-specific logo fails
          try {
            const logoSize = 40;
            const logoX = contentLeft + contentWidth - logoSize;
            const logoY = 45;
            doc.image(defaultStoreLogo, logoX, logoY, {
              width: logoSize,
              height: logoSize,
            });
          } catch (fallbackErr) {
            // Suppress logo errors entirely to avoid breaking the PDF
          }
        }

        // Title and report date in the right half (middle + right columns),
        // aligned to the right so the text does not wrap awkwardly.
        const titleAreaX = middleX;
        const titleAreaWidth = middleWidth + rightWidth;
        const titleY = 90;

        doc
          .fontSize(14)
          .font('Helvetica-Bold')
          .text(`${type || 'Daily'} Sales Report`, titleAreaX, titleY, {
            width: titleAreaWidth,
            align: 'right',
          });

        doc
          .fontSize(9)
          .font('Helvetica')
          .text(
            `Date: ${new Date().toLocaleString('en-US', {
              timeZone,
              month: '2-digit',
              day: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: true,
            })}`,
            titleAreaX,
            titleY + 18,
            {
              width: titleAreaWidth,
              align: 'right',
            }
          );
      };

      const drawFooter = () => {
        const page = doc.page || {};
        const pageWidth = page.width || 595.28; // A4 default width
        const pageHeight = page.height || 841.89;
        const margins = page.margins || { left: 40, right: 40, bottom: 40 };

        const contentBottomY = pageHeight - margins.bottom;
        const footerHeight = 24; // total vertical space reserved for footer
        const footerTopY = contentBottomY - footerHeight;
        const footerLineY = footerTopY;
        const footerContentY = footerTopY + 6;

        // Horizontal line above footer
        doc
          .moveTo(margins.left, footerLineY)
          .lineTo(pageWidth - margins.right, footerLineY)
          .stroke();

        try {
          doc.image(footerBrandLogo, margins.left, footerContentY, {
            width: 35,
            height: 15,
          });
        } catch (err) {
          // Fallback to text when logo image is not available
          doc
            .fontSize(10)
            .font('Helvetica')
            .fillColor('#0066CC')
            /*
             * The brand this installation goes by, never the product name.
             *
             * This is a receipt the shop hands to its own customers, so a
             * white-labelled install printing "Posnic" here is the most visible
             * leak there is - worse than an error message, because it leaves
             * the building. Blank when there is no brand: an empty space is
             * right for every brand, and a wrong name is right for none.
             */
            .text(require('../helpers/brand').brandName(), margins.left, footerContentY + 2, {
              lineBreak: false,
            });
        }

        // Page number on the right side, same line as logo
        doc
          .fontSize(9)
          .font('Helvetica')
          .fillColor('#000000')
          .text(`Page ${currentPageNumber}`, pageWidth - margins.right - 80, footerContentY + 2, {
            width: 80,
            align: 'right',
            lineBreak: false,
          });
      };

      // Draw the initial header on the first page
      drawHeader();

      // -------------------------------------------------------------------
      // Items table
      // -------------------------------------------------------------------
      const tableLeft = 40;
      const tableWidth = 515;
      const tableTop = 172;
      const headerHeight = 24;
      const rowHeight = 24;
      const colWidths = [25, 100, 48, 38, 58, 60, 48, 65, 73];
      const cellPad = 5;
      let xPos = tableLeft;

      const getContentMaxY = () => {
        const page = doc.page || {};
        const pageHeight = page.height || 841.89;
        const margins = page.margins || { bottom: 40 };
        return pageHeight - margins.bottom - 48;
      };

      const cleanCellText = (value, maxChars) => {
        const text = (value || '')
          .toString()
          .replace(/[\r\n\t]+/g, ' ')
          .trim();
        return text.length > maxChars ? `${text.slice(0, maxChars - 3)}...` : text;
      };

      const drawItemsHeader = () => {
        doc
          .fontSize(12)
          .font('Helvetica-Bold')
          .fillColor('#1f2937')
          .text(['Items sold', currency].filter(Boolean).join(' · '), tableLeft, tableTop - 24, {
            width: tableWidth,
          });

        const columns = [
          ['#', 'center'],
          ['Item', 'left'],
          ['SKU', 'left'],
          ['Qty', 'center'],
          ['Price', 'right'],
          ['Discount', 'right'],
          ['Tax', 'right'],
          ['Amount', 'right'],
          ['Closing stock', 'right'],
        ];

        let headerX = tableLeft;
        doc.rect(tableLeft, tableTop, tableWidth, headerHeight).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fontSize(8).font('Helvetica-Bold').fillColor('#111827');
        columns.forEach(([label, align], idx) => {
          doc.text(label, headerX + cellPad, tableTop + 8, {
            width: colWidths[idx] - cellPad * 2,
            align,
            lineBreak: false,
          });
          headerX += colWidths[idx];
        });
      };

      drawItemsHeader();

      // Helper to format quantity
      const formatQty = (value) => {
        const num = Number(value) || 0;
        return Number.isInteger(num) ? num.toString() : num.toFixed(3);
      };

      // Item rows
      let yPos = tableTop + headerHeight;
      let totalQty = 0;
      let totalDiscount = 0;
      let totalTax = 0;
      let totalAmount = 0;

      productAgg.forEach((item, index) => {
        if (yPos + rowHeight > getContentMaxY()) {
          drawFooter();
          doc.addPage();
          currentPageNumber += 1;
          drawHeader();
          drawItemsHeader();
          yPos = tableTop + headerHeight;
        }

        xPos = tableLeft;
        const qty = item.totalQty || 0;
        const unitPrice = item.unitPrice || 0;
        const discount = item.totalDiscount || 0;
        const tax = item.totalTax || 0;
        const amount = item.totalAmount || 0;

        totalQty += qty;
        totalDiscount += discount;
        totalTax += tax;
        totalAmount += amount;

        const rowFill = index % 2 === 0 ? '#ffffff' : '#f8fafc';
        doc.rect(tableLeft, yPos, tableWidth, rowHeight).fillAndStroke(rowFill, '#d8dee8');
        doc.fontSize(8).font('Helvetica').fillColor('#111827');
        doc.text(String(index + 1), xPos + cellPad, yPos + 8, {
          width: colWidths[0] - cellPad * 2,
          align: 'center',
          lineBreak: false,
        });
        xPos += colWidths[0];

        // Description: single line, truncated
        const rawName = (item._id.name || 'Unknown').toString();
        const maxNameChars = 30;
        const displayName =
          rawName.length > maxNameChars ? `${rawName.slice(0, maxNameChars - 1)}…` : rawName;
        doc.text(cleanCellText(rawName, 21), xPos + cellPad, yPos + 8, {
          width: colWidths[1] - cellPad * 2,
          lineBreak: false,
        });
        xPos += colWidths[1];

        // SKU: sanitized single line, truncated
        const rawSku = (item._id.sku || '').toString();
        const sanitizedSku = rawSku.replace(/[\r\n\t]+/g, ' ').trim();
        const maxSkuChars = 12;
        const displaySku =
          sanitizedSku.length > maxSkuChars
            ? `${sanitizedSku.slice(0, maxSkuChars - 1)}…`
            : sanitizedSku;
        doc.text(cleanCellText(rawSku, 12), xPos + cellPad, yPos + 8, {
          width: colWidths[2] - cellPad * 2,
          lineBreak: false,
        });
        xPos += colWidths[2];

        // QTY, PRICE, DISCOUNT, TAX, AMOUNT
        doc.text(formatQty(qty), xPos + cellPad, yPos + 8, {
          width: colWidths[3] - cellPad * 2,
          align: 'center',
          lineBreak: false,
        });
        xPos += colWidths[3];

        writeMoney(unitPrice, xPos + cellPad, yPos + 8, { width: colWidths[4] - cellPad * 2 });
        xPos += colWidths[4];

        writeMoney(discount, xPos + cellPad, yPos + 8, { width: colWidths[5] - cellPad * 2 });
        xPos += colWidths[5];

        writeMoney(tax, xPos + cellPad, yPos + 8, { width: colWidths[6] - cellPad * 2 });
        xPos += colWidths[6];

        writeMoney(amount, xPos + cellPad, yPos + 8, { width: colWidths[7] - cellPad * 2 });

        xPos += colWidths[7];
        const closing = closingBalances.get(String(item._id?.item_id));
        doc.text(
          closing === undefined ? 'Unavailable' : formatQty(closing),
          xPos + cellPad,
          yPos + 8,
          { width: colWidths[8] - cellPad * 2, align: 'right', lineBreak: false }
        );
        yPos += rowHeight;
      });

      // Totals row
      if (yPos + rowHeight > getContentMaxY()) {
        drawFooter();
        doc.addPage();
        currentPageNumber += 1;
        drawHeader();
        drawItemsHeader();
        yPos = tableTop + headerHeight;
      }

      xPos = tableLeft;
      doc.fontSize(8).font('Helvetica-Bold');
      doc.rect(tableLeft, yPos, tableWidth, rowHeight).fillAndStroke('#e8eef7', '#7f8ea3');
      doc.fillColor('#111827').text('Total', xPos + cellPad, yPos + 8, {
        width: colWidths[0] + colWidths[1] + colWidths[2],
        align: 'center',
        lineBreak: false,
      });
      xPos += colWidths[0] + colWidths[1] + colWidths[2];
      doc.text(formatQty(totalQty), xPos + cellPad, yPos + 8, {
        width: colWidths[3] - cellPad * 2,
        align: 'center',
        lineBreak: false,
      });
      xPos += colWidths[3];
      // Adding unit prices across unrelated lines has no monetary meaning.
      xPos += colWidths[4];
      writeMoney(
        totalDiscount,
        xPos + cellPad,
        yPos + 8,
        { width: colWidths[5] - cellPad * 2 },
        true
      );
      xPos += colWidths[5];
      writeMoney(totalTax, xPos + cellPad, yPos + 8, { width: colWidths[6] - cellPad * 2 }, true);
      xPos += colWidths[6];
      writeMoney(
        totalAmount,
        xPos + cellPad,
        yPos + 8,
        { width: colWidths[7] - cellPad * 2 },
        true
      );

      // Determine if we actually have any summary content to show. If there
      // is no Extra Discount, Tender Type, or Tax Type data, we keep the
      // report to the items pages only and avoid adding an extra blank page.
      const totalSaleExtraDiscount =
        extraDiscountSummary && typeof extraDiscountSummary.total_sale_extra_discount === 'number'
          ? extraDiscountSummary.total_sale_extra_discount
          : 0;

      const hasTenderRows = Array.isArray(paymentAgg) && paymentAgg.length > 0;
      const hasTaxRows = Array.isArray(taxAgg) && taxAgg.length > 0;
      const hasSummarySections = totalSaleExtraDiscount > 0 || hasTenderRows || hasTaxRows;

      if (!hasSummarySections) {
        drawFooter();
        doc.end();
        return;
      }

      // Keep the payments on the same sheet for short reports.
      const summaryHeight =
        (totalSaleExtraDiscount > 0 ? 120 : 0) +
        (hasTenderRows ? 60 + 20 * paymentAgg.length : 0) +
        (hasTaxRows ? 90 + 20 * taxAgg.length : 0);
      yPos += rowHeight + 28;
      if (yPos + summaryHeight > getContentMaxY()) {
        drawFooter();
        doc.addPage();
        currentPageNumber += 1;
        drawHeader();
        yPos = 180;
      }

      // -------------------------------------------------------------------
      // Extra Discount (only when there is a non-zero total)
      // -------------------------------------------------------------------

      if (totalSaleExtraDiscount > 0) {
        yPos += 20;
        doc.fontSize(11).font('Helvetica-Bold').text('Extra Discount', tableLeft, yPos);

        yPos += 20;
        const extraTableTop = yPos;

        doc.fontSize(9);
        doc.rect(tableLeft, extraTableTop, tableWidth, 20).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fillColor('#111827').text('Extra Discount', tableLeft + 5, extraTableTop + 5, {
          width: 360,
          lineBreak: false,
        });
        doc.text('Amount', tableLeft + tableWidth - 140, extraTableTop + 5, {
          width: 130,
          align: 'right',
          lineBreak: false,
        });

        yPos = extraTableTop + 20;
        doc.font('Helvetica');

        // For now mirror the legacy PDF: single row with total extra discount
        doc.rect(tableLeft, yPos, tableWidth, 20).stroke('#d1d9e7');
        doc.text('Amount Discount', tableLeft + 5, yPos + 5, {
          width: 360,
          lineBreak: false,
        });
        writeMoney(totalSaleExtraDiscount, tableLeft + tableWidth - 140, yPos + 5, { width: 130 });

        yPos += 20;
        doc.font('Helvetica-Bold');
        doc.rect(tableLeft, yPos, tableWidth, 20).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fillColor('#111827').text('Total', tableLeft + 5, yPos + 5, {
          width: 360,
          lineBreak: false,
        });
        writeMoney(
          totalSaleExtraDiscount,
          tableLeft + tableWidth - 140,
          yPos + 5,
          { width: 130 },
          true
        );

        yPos += 40; // space before Tender Type section
      }

      const summaryRowHeight = 20;

      const getSummaryContentMaxY = () => {
        const page = doc.page || {};
        const pageHeight = page.height || 841.89;
        const margins = page.margins || {
          top: 40,
          bottom: 40,
          left: 40,
          right: 40,
        };

        // Reserve vertical space for the footer plus a little breathing room
        // so that summary rows never push the implicit text cursor beyond the
        // bottom margin (which would cause pdfkit to auto-start new pages).
        const footerReserve = 40;
        return pageHeight - margins.bottom - footerReserve;
      };

      const renderTenderHeader = () => {
        doc.fontSize(11).font('Helvetica-Bold').text('Payments', tableLeft, yPos);
        yPos += 20;
        const tenderTableTop = yPos;

        doc.fontSize(9);
        doc.rect(tableLeft, tenderTableTop, tableWidth, 20).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fillColor('#111827').text('#', tableLeft + 5, tenderTableTop + 5, {
          width: 60,
          align: 'center',
          lineBreak: false,
        });
        doc.text('Payment method', tableLeft + 70, tenderTableTop + 5, {
          width: 300,
          lineBreak: false,
        });
        doc.text('Amount', tableLeft + tableWidth - 140, tenderTableTop + 5, {
          width: 130,
          align: 'right',
          lineBreak: false,
        });

        yPos = tenderTableTop + 20;
        doc.font('Helvetica');
      };

      // -------------------------------------------------------------------
      // Tender Type
      // -------------------------------------------------------------------
      if (hasTenderRows) {
        renderTenderHeader();

        let tenderTotal = 0;
        paymentAgg.forEach((payment, index) => {
          // When the next row would collide with the reserved footer space,
          // finish the current page and continue the Tender table on a fresh
          // page with a repeated header.
          if (yPos + 2 * summaryRowHeight > getSummaryContentMaxY()) {
            drawFooter();
            doc.addPage();
            currentPageNumber += 1;
            drawHeader();
            yPos = 200;
            renderTenderHeader();
          }

          const amount = payment.total || 0;
          tenderTotal += amount;

          doc.rect(tableLeft, yPos, tableWidth, 20).stroke('#d1d9e7');
          doc.text(String(index + 1), tableLeft + 5, yPos + 5, {
            width: 60,
            align: 'center',
            lineBreak: false,
          });

          const tenderRaw = (payment._id || 'Cash').toString();
          const maxTenderChars = 25;
          const tenderName =
            tenderRaw.length > maxTenderChars
              ? `${tenderRaw.slice(0, maxTenderChars - 1)}…`
              : tenderRaw;
          doc.text(tenderName, tableLeft + 70, yPos + 5, {
            width: 300,
            lineBreak: false,
          });

          writeMoney(amount, tableLeft + tableWidth - 140, yPos + 5, { width: 130 });

          yPos += summaryRowHeight;
        });

        doc.font('Helvetica-Bold');
        doc.rect(tableLeft, yPos, tableWidth, 20).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fillColor('#111827').text('Total', tableLeft + 70, yPos + 5, {
          width: 300,
          align: 'center',
          lineBreak: false,
        });
        writeMoney(tenderTotal, tableLeft + tableWidth - 140, yPos + 5, { width: 130 }, true);
      }

      const renderTaxHeader = () => {
        yPos += 50;
        doc.fontSize(11).font('Helvetica-Bold').text('Taxes', tableLeft, yPos);

        yPos += 20;
        const taxTableTop = yPos;

        doc.fontSize(9);
        doc.rect(tableLeft, taxTableTop, tableWidth, 20).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fillColor('#111827').text('#', tableLeft + 5, taxTableTop + 5, {
          width: 60,
          align: 'center',
          lineBreak: false,
        });
        doc.text('Tax type', tableLeft + 70, taxTableTop + 5, {
          width: 300,
          lineBreak: false,
        });
        doc.text('Amount', tableLeft + tableWidth - 140, taxTableTop + 5, {
          width: 130,
          align: 'right',
          lineBreak: false,
        });

        yPos = taxTableTop + 20;
        doc.font('Helvetica');
      };

      // -------------------------------------------------------------------
      // Tax Type
      // -------------------------------------------------------------------
      if (hasTaxRows) {
        if (yPos + 80 > getSummaryContentMaxY()) {
          drawFooter();
          doc.addPage();
          currentPageNumber += 1;
          drawHeader();
          yPos = 180;
        }
        renderTaxHeader();

        let taxTotal = 0;
        taxAgg.forEach((tax, index) => {
          // Similar to Tender Type, ensure that each Tax row fits comfortably
          // above the footer. If not, move to a new page and redraw the
          // section header so the table looks continuous.
          if (yPos + 2 * summaryRowHeight > getSummaryContentMaxY()) {
            drawFooter();
            doc.addPage();
            currentPageNumber += 1;
            drawHeader();
            yPos = 200;
            renderTaxHeader();
          }

          const amount = tax.tax_amount || 0;
          taxTotal += amount;
          const taxName = tax._id?.tax_name || `Tax${tax._id?.tax_rate || 0}%`;

          doc.rect(tableLeft, yPos, tableWidth, 20).stroke('#d1d9e7');
          doc.text(String(index + 1), tableLeft + 5, yPos + 5, {
            width: 60,
            align: 'center',
            lineBreak: false,
          });

          const rawTaxName = taxName.toString();
          const maxTaxChars = 25;
          const displayTaxName =
            rawTaxName.length > maxTaxChars
              ? `${rawTaxName.slice(0, maxTaxChars - 1)}…`
              : rawTaxName;
          doc.text(displayTaxName, tableLeft + 70, yPos + 5, {
            width: 300,
            lineBreak: false,
          });

          writeMoney(amount, tableLeft + tableWidth - 140, yPos + 5, { width: 130 });

          yPos += summaryRowHeight;
        });

        doc.font('Helvetica-Bold');
        doc.rect(tableLeft, yPos, tableWidth, 20).fillAndStroke('#e8eef7', '#7f8ea3');
        doc.fillColor('#111827').text('Total', tableLeft + 70, yPos + 5, {
          width: 300,
          align: 'center',
          lineBreak: false,
        });
        writeMoney(taxTotal, tableLeft + tableWidth - 140, yPos + 5, { width: 130 }, true);
      }

      // Finalize PDF with footer on the last page
      drawFooter();
      doc.end();
    } catch (error) {
      console.error('Error generating daily sales PDF:', error);

      if (!res.headersSent) {
        return this.error(
          res,
          error.statusCode === 400 ? error.message : ERROR_MESSAGES.SERVER_ERROR,
          error.statusCode || 500,
          error.message
        );
      }
    }
  }

  /**
   * Legacy endpoint: GET /sales/salesReports
   * Returns paginated sales summary filtered by branch and date range.
   */
  async salesGraphicalReports(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const parseBranchValue = (value) => {
        if (!value && value !== 0) {
          return [];
        }
        if (Array.isArray(value)) {
          return value.flatMap((entry) => parseBranchValue(entry));
        }
        if (typeof value === 'object') {
          const candidates = [value.branch_id, value.branchId, value._id, value.id, value.$oid];
          return candidates.filter(Boolean).map((entry) => String(entry));
        }
        if (typeof value === 'string') {
          const trimmed = value.trim();
          if (!trimmed) {
            return [];
          }
          if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || trimmed.includes(',')) {
            try {
              const parsed = JSON.parse(trimmed);
              if (Array.isArray(parsed)) {
                return parsed.flatMap((entry) => parseBranchValue(entry));
              }
            } catch {
              return trimmed
                .split(',')
                .map((entry) => entry.trim())
                .filter(Boolean);
            }
          }
          return [trimmed];
        }
        return [String(value)];
      };

      const branchInputs = [
        req.query.branch,
        req.query['branch[]'],
        req.query.branch_id,
        req.query.branchId,
      ];

      let branchIds = branchInputs
        .flatMap((value) => parseBranchValue(value))
        .filter((value) => typeof value === 'string' && value.trim());

      if (!branchIds.length) {
        const fallbackBranch = resolveBranchId(req.user, req.session);
        if (fallbackBranch) {
          branchIds = [String(fallbackBranch)];
        }
      }

      const uniqueBranchIds = [...new Set(branchIds.map((id) => id.trim()).filter(Boolean))];

      if (!uniqueBranchIds.length) {
        return this.error(res, ERROR_MESSAGES.AT_LEAST_ONE_BRANCH_ID_REQUIRED, 400);
      }

      const validBranchIds = uniqueBranchIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      if (!validBranchIds.length) {
        return this.error(res, ERROR_MESSAGES.NO_VALID_BRANCH_IDS_PROVIDED, 400);
      }

      const startDate = normalizeRangeDate(req.query.starting_date);
      const endDate = normalizeRangeDate(req.query.ending_date, {
        endOfDay: true,
      });

      // Initialize match variable outside the if block
      const match = {
        branch_id: { $in: validBranchIds },
        ...reportableSales(),
        status: { $ne: SALE_STATUS.CANCELLED },
      };

      // Apply session filtering if user has permission (same as salesSummaryReports)
      if (startDate || endDate) {
        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Use filtered dates
        const filteredStartDate = filteredDateRange.start_date;
        const filteredEndDate = filteredDateRange.end_date;

        if (filteredStartDate || filteredEndDate) {
          match.date = {};
          if (filteredStartDate) {
            match.date.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            match.date.$lte = filteredEndDate;
          }
          if (!match.date.$gte && !match.date.$lte) {
            delete match.date;
          }
        }
      }

      const SaleModel = this.model || Sale;

      const chartData = await salesService.getSalesGraphicalReportData(
        { match, validBranchIds },
        { SaleModel }
      );

      return this.success(
        res,
        chartData,
        chartData.length
          ? 'Graphical report generated successfully'
          : 'No sales data found for the selected range'
      );
    } catch (error) {
      console.error('Error generating sales graphical report:', error);
      return this.error(res, 'Failed to generate sales graphical report', 500, error.message);
    }
  }

  /**
   * Legacy endpoint: GET /sales/salesSummaryReports
   * Returns aggregate totals for the selected branches/date range.
   */
  async salesSummaryReports(req, res) {
    try {
      const role = (req.user?.usertype || req.user?.role || '').toLowerCase();
      const hasPermission =
        req.user?.access?.report?.read === true || accountAuthority.salesOperatorType(role);

      if (!hasPermission) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const startingDate = req.query.starting_date ? parseSaleDate(req.query.starting_date) : null;
      const endingDate = req.query.ending_date ? parseSaleDate(req.query.ending_date) : null;

      let uniqueBranchIds;
      let validBranchIds;

      if (
        req.salesSummaryBranchContext &&
        Array.isArray(req.salesSummaryBranchContext.uniqueBranchIds) &&
        Array.isArray(req.salesSummaryBranchContext.validBranchIds)
      ) {
        ({ uniqueBranchIds, validBranchIds } = req.salesSummaryBranchContext);
      } else {
        ({ uniqueBranchIds, validBranchIds } = parseBranchIdsFromRequest(req));

        if (!uniqueBranchIds.length) {
          return this.error(res, ERROR_MESSAGES.AT_LEAST_ONE_BRANCH_ID_REQUIRED, 400);
        }

        if (!validBranchIds.length) {
          return this.error(res, ERROR_MESSAGES.NO_VALID_BRANCH_IDS_PROVIDED, 400);
        }
      }

      // Convert branch IDs to ObjectId for MongoDB matching
      const { ObjectId } = require('mongodb');
      const branchObjectIds = validBranchIds.map((id) =>
        typeof id === 'string' ? new ObjectId(id) : id
      );

      const match = {
        branch_id: { $in: branchObjectIds },
        ...reportableSales([...GRAPH_ALLOWED_SALE_PROCESSES, 'FullReturn']),
      };

      // Apply session filtering if user has permission and dates are provided
      if (startingDate || endingDate) {
        const originalDateRange = {
          start_date: startingDate || new Date(0),
          end_date: endingDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        match.date = {};

        if (filteredDateRange.start_date && !Number.isNaN(filteredDateRange.start_date.valueOf())) {
          match.date.$gte = filteredDateRange.start_date;
        }
        if (filteredDateRange.end_date && !Number.isNaN(filteredDateRange.end_date.valueOf())) {
          const end = new Date(filteredDateRange.end_date);
          end.setHours(23, 59, 59, 999);
          match.date.$lte = end;
        }
        if (!Object.keys(match.date).length) {
          delete match.date;
        }
      }

      match.$and = [
        ...(match.$and || []),
        ...(await this.reportServingMatch(req, branchObjectIds)),
      ];

      const SaleModel = this.model || Sale;

      const result = await salesService.getSalesSummaryReportsData(
        { match, branchObjectIds },
        { SaleModel }
      );

      return this.success(res, result, 'Sales summary report retrieved successfully');
    } catch (error) {
      if (error.statusCode) return this.error(res, error.message, error.statusCode);
      console.error('Error in salesSummaryReports:', error);
      return this.error(res, 'Failed to load sales summary report. Please try again later.', 500);
    }
  }

  async salesReports(req, res) {
    try {
      // Permission check matching PHP controller line 445
      const role = (req.user?.usertype || req.user?.role || '').toLowerCase();

      const hasPermission =
        req.user?.access?.report?.read === true || accountAuthority.salesOperatorType(role);

      if (!hasPermission) {
        return res.status(403).json({
          type: 'error',
          message: ERROR_MESSAGES.UNAUTHORIZED,
          data: null,
        });
      }

      const { ObjectId } = require('mongodb');

      // Parse query params matching PHP controller lines 439-444
      const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
      const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;

      let branchObjectIds;
      let startDate;
      let endDate;

      if (req.salesReportsFilters && Array.isArray(req.salesReportsFilters.branchObjectIds)) {
        branchObjectIds = req.salesReportsFilters.branchObjectIds;
        startDate = req.salesReportsFilters.startDate;
        endDate = req.salesReportsFilters.endDate;

        // Apply session filtering if user has permission (same as salesSummaryReports)
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate,
            end_date: endDate,
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          startDate = filteredDateRange.start_date;
          endDate = filteredDateRange.end_date;
        }
      } else {
        // Parse branch IDs (can be single string or array)
        let branchIds = req.query.branch || req.query.branchid;

        if (!branchIds) {
          return res.status(400).json({
            type: 'error',
            message: 'Branch ID is required',
            data: null,
          });
        }

        // Convert to array if single string
        if (!Array.isArray(branchIds)) {
          branchIds = [branchIds];
        }

        // Convert to ObjectIds
        branchObjectIds = branchIds
          .filter((id) => id && ObjectId.isValid(id))
          .map((id) => new ObjectId(id));

        if (!branchObjectIds.length) {
          return res.status(400).json({
            type: 'error',
            message: ERROR_MESSAGES.NO_VALID_BRANCH_IDS_PROVIDED,
            data: null,
          });
        }

        // Parse dates matching PHP model lines 1054-1055
        const startingDate = req.query.starting_date;
        const endingDate = req.query.ending_date;

        if (!startingDate || !endingDate) {
          return res.status(400).json({
            type: 'error',
            message: 'Date range is required',
            data: null,
          });
        }

        // Create date range (assuming dates come as 'YYYY-MM-DD' from frontend)
        startDate = new Date(startingDate);
        startDate.setHours(0, 0, 0, 0);

        endDate = new Date(endingDate);
        endDate.setHours(23, 59, 59, 999);

        // Apply session filtering if user has permission (same as salesSummaryReports)

        const originalDateRange = {
          start_date: startDate,
          end_date: endDate,
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Use filtered dates
        const oldStartDate = startDate;
        const oldEndDate = endDate;
        startDate = filteredDateRange.start_date;
        endDate = filteredDateRange.end_date;
      }

      // Build filter matching PHP model lines 1062-1068
      const match = {
        $and: [
          { branch_id: { $in: branchObjectIds } },
          reportableSales(),
          {
            date: { $gte: startDate, $lte: endDate },
            license: new ObjectId(req.user.license || req.user.licenseId),
          },
        ],
      };

      /*
       * The branch whose report this is, for its date order and its clock.
       *
       * Read once here rather than per row. A failure to find it is not worth
       * failing the report over - the defaults are the ones nearly every shop
       * would have chosen anyway.
       */
      match.$and.push(...require('../helpers/sales-list-criteria')(req.query, req.user));
      if (typeof req.query.receipt === 'string' && req.query.receipt.trim()) {
        const literal = new RegExp(
          req.query.receipt
            .trim()
            .slice(0, 120)
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          'i'
        );
        match.$and.push({
          $or: [{ sales_id: literal }, { invoice_number: literal }, { customer_name: literal }],
        });
      }
      const branch = await this.reportDateSettings(branchObjectIds[0]);

      match.$and = [
        ...(match.$and || []),
        ...(await this.reportServingMatch(req, branchObjectIds)),
      ];

      const SaleModel = this.model || Sale;
      const responseData = await salesService.getSalesReportsData(
        { match, page, limit, branch },
        { SaleModel }
      );

      // Return PHP-compatible response structure
      return res.status(200).json({
        type: 'success',
        message: SUCCESS_MESSAGES.GENERIC_SUCCESS_LOWER,
        data: responseData,
      });
    } catch (error) {
      if (error.statusCode) return this.error(res, error.message, error.statusCode);
      console.error('Error in salesReports:', error);
      return res.status(500).json({
        type: 'error',
        message: error.message || 'Failed to generate sales report',
        data: null,
      });
    }
  }

  async instantSalesReports(req, res) {
    try {
      const role = (req.user?.usertype || req.user?.role || '').toLowerCase();
      const hasPermission =
        req.user?.access?.report?.read === true || accountAuthority.salesOperatorType(role);

      if (!hasPermission) {
        return this.error(res, 'Unauthorized', 403);
      }

      let limit;
      let page;

      if (req.reportParams && typeof req.reportParams.limit === 'number') {
        ({ limit, page } = req.reportParams);
      } else {
        const limitCandidate = parseInt(req.query.limit, 10);
        const pageCandidate = parseInt(req.query.page, 10);

        limit = limitCandidate > 0 ? limitCandidate : 5;
        page = pageCandidate > 0 ? pageCandidate : 1;
      }

      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) {
        return this.error(res, branchError, 400);
      }

      const dateFilter = {};

      if (req.reportParams && (req.reportParams.startDate || req.reportParams.endDate)) {
        // Apply session filtering if user has permission and dates are provided
        if (req.reportParams.startDate || req.reportParams.endDate) {
          const originalDateRange = {
            start_date: req.reportParams.startDate || new Date(0),
            end_date: req.reportParams.endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          if (filteredDateRange.start_date) {
            dateFilter.$gte = filteredDateRange.start_date;
          }
          if (filteredDateRange.end_date) {
            dateFilter.$lte = filteredDateRange.end_date;
          }
        } else {
          if (req.reportParams.startDate) {
            dateFilter.$gte = req.reportParams.startDate;
          }
          if (req.reportParams.endDate) {
            dateFilter.$lte = req.reportParams.endDate;
          }
        }
      } else {
        const startDate = parseSaleDate(req.query.starting_date);
        const endDate = parseSaleDate(req.query.ending_date);

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          if (filteredDateRange.start_date) {
            const start = new Date(filteredDateRange.start_date);
            start.setHours(0, 0, 0, 0);
            dateFilter.$gte = start;
          }
          if (filteredDateRange.end_date) {
            const end = new Date(filteredDateRange.end_date);
            end.setHours(23, 59, 59, 999);
            dateFilter.$lte = end;
          }
        } else {
          if (startDate && !Number.isNaN(startDate.valueOf())) {
            const start = new Date(startDate);
            start.setHours(0, 0, 0, 0);
            dateFilter.$gte = start;
          }
          if (endDate && !Number.isNaN(endDate.valueOf())) {
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);
            dateFilter.$lte = end;
          }
        }
      }

      // PHP uses ONLY 'date' field - NOT createdAt or other fields
      // Match PHP sales_model.php:2312-2322
      const matchConditions = [
        { branch_id: { $in: branchIds } },
        { 'items.item_status': 'instant' }, // Exact match, not regex
        { ...reportableSales(['Add', 'Edit', 'PartialReturn', 'Partial']) },
      ];

      if (Object.keys(dateFilter).length) {
        matchConditions.push({ date: dateFilter }); // ONLY date field
      }

      const match = { $and: matchConditions };

      match.$and = [...(match.$and || []), ...(await this.reportServingMatch(req, branchIds))];

      const SaleModel = this.model || Sale;
      const branch = await this.reportDateSettings(branchIds[0]);
      const { itemsList, total } = await salesService.getInstantSalesReportsData(
        { match, page, limit, branch },
        { SaleModel }
      );

      const list = itemsList.map((doc) => {
        const formattedDate = doc.string_date || formatDate(doc.date);

        return {
          _id: doc._id ? String(doc._id) : '',
          sales_id: doc.sales_id || '',
          date: formattedDate,
          item_name: doc.item_name || '',
          customer_name: doc.customer_name || '',
          user_name: doc.user_name || '',
          currencyCode: doc.currencyCode || doc.currency_code,
          currencyDigits: doc.currencyDigits,
          item_quantity: doc.item_quantity || 0,
          total_qty: doc.item_quantity || 0, // PHP maps item_quantity to total_qty
          total_amount: doc.total_amount || 0,
        };
      });

      return this.success(
        res,
        {
          total,
          total_pages: Math.ceil(total / limit) || 0,
          current_page: page,
          per_page: limit,
          list,
        },
        'Instant sales report retrieved successfully'
      );
    } catch (error) {
      if (error.statusCode) return this.error(res, error.message, error.statusCode);
      console.error('Error in instantSalesReports:', error);
      return this.error(res, 'Unable to load instant sales report. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  async instantSaleDetails(req, res) {
    try {
      const role = (req.user?.usertype || req.user?.role || '').toLowerCase();
      const hasPermission =
        req.user?.access?.report?.read === true || accountAuthority.salesOperatorType(role);

      if (!hasPermission) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const limitCandidate = parseInt(req.query.limit, 10);
      const pageCandidate = parseInt(req.query.page, 10);

      const limit = limitCandidate > 0 ? limitCandidate : 5;
      const page = pageCandidate > 0 ? pageCandidate : 1;

      const instantId = req.query.instant_id || req.query.sale_id || req.query.id;

      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) {
        return this.error(res, branchError, 400);
      }

      const SaleModel = this.model || Sale;
      const sale = await salesService.getSaleById(instantId, { SaleModel });

      if (!sale) {
        return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND, 404);
      }

      const saleBranchCandidate =
        (sale.branch && (sale.branch._id || sale.branch.id)) || sale.branch;
      const saleBranchId =
        saleBranchCandidate && saleBranchCandidate.toString
          ? saleBranchCandidate.toString()
          : saleBranchCandidate
            ? String(saleBranchCandidate)
            : null;

      if (
        saleBranchId &&
        branchIds.length &&
        !branchIds.some((branchId) => branchId.toString() === saleBranchId)
      ) {
        return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND_FOR_SELECTED_BRANCH, 404);
      }

      const { instantItems } = calculateInstantMetrics(sale.items || []);
      const sortedItems = [...instantItems].sort((a, b) => {
        const amountA = numberOrZero(
          a?.total ?? a?.total_amount ?? a?.line_total ?? a?.items_total ?? 0,
          0
        );
        const amountB = numberOrZero(
          b?.total ?? b?.total_amount ?? b?.line_total ?? b?.items_total ?? 0,
          0
        );
        return amountB - amountA;
      });

      const total = sortedItems.length;
      const perPage = limit;
      const totalPages = perPage ? Math.ceil(total / perPage) : 0;
      const startIndex = (page - 1) * perPage;
      const pagedItems =
        perPage > 0 ? sortedItems.slice(startIndex, startIndex + perPage) : sortedItems;

      const saleIdentifier =
        sale.sales_id ||
        sale.invoice_number ||
        sale.alternative_id ||
        (sale._id && sale._id.toString ? sale._id.toString() : '');

      const digits = sale.currencyDigits;
      const currencyDigits = Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 2;
      const amountOf = (item) =>
        numberOrZero(item?.total ?? item?.total_amount ?? item?.line_total ?? item?.items_total, 0);
      const quantityOf = (item) =>
        numberOrZero(item?.quantity ?? item?.item_quantity ?? item?.qty ?? item?.count, 0);
      const scale = 10 ** currencyDigits;
      const totalMinor = sortedItems.reduce(
        (sum, item) => sum + Math.round(amountOf(item) * scale),
        0
      );
      const list = pagedItems.map((item) => {
        const amount = Math.round(amountOf(item) * scale) / scale;
        const quantity = quantityOf(item);
        const itemIdCandidate =
          (item.item && (item.item._id || item.item.id)) ||
          item.item ||
          item.item_id ||
          item._id ||
          null;
        const itemId =
          itemIdCandidate && itemIdCandidate.toString
            ? itemIdCandidate.toString()
            : itemIdCandidate;

        return {
          _id: itemId,
          name: item.name || item.item_name || item.description || '',
          sales_id: saleIdentifier,
          total_amount: amount,
          item_quantity: quantity,
        };
      });

      return this.success(
        res,
        {
          currencyCode: sale.currencyCode || sale.currency_code,
          currencyDigits,
          totalAmount: totalMinor / scale,
          totalQuantity: sortedItems.reduce((sum, item) => sum + quantityOf(item), 0),
          total,
          current_page: page,
          total_pages: totalPages,
          per_page: perPage,
          list,
        },
        'Instant sale details retrieved successfully'
      );
    } catch (error) {
      console.error('Error in instantSaleDetails:', error);
      return this.error(res, 'Unable to load instant sale details. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  /*
   * Tax summary by rate (T3): the generic filing report - totals per rate
   * class over a period. Same date/branch discipline as the item report;
   * sums stored per-line values, never recomputes.
   */
  async taxSummaryReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const dateFilter = {};
      const startDate = normalizeRangeDate(req.query.starting_date);
      const endDate = normalizeRangeDate(req.query.ending_date, { endOfDay: true });
      if (startDate || endDate) {
        const filtered = await sessionFilterUtil.applySessionFilter(req, {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        });
        if (filtered.start_date) dateFilter.$gte = filtered.start_date;
        if (filtered.end_date) dateFilter.$lte = filtered.end_date;
      }
      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) return this.error(res, branchError, 400);
      const matchConditions = [{ branch_id: { $in: branchIds } }, reportableSales()];
      if (Object.keys(dateFilter).length) matchConditions.push({ updated_date: dateFilter });

      const { rows } = await salesService.getTaxSummaryReportData(
        { match: { $and: matchConditions } },
        { SaleModel: this.model || Sale }
      );
      const list = rows.map((r) => ({
        rate: roundToTwo(r.rate || 0),
        tax_name: r.tax_name || '',
        net: roundToTwo(r.net || 0),
        tax: roundToTwo(r.tax || 0),
        gross: roundToTwo(r.gross || 0),
        lines: r.lines || 0,
      }));
      const totals = list.reduce(
        (acc, r) => ({
          net: roundToTwo(acc.net + r.net),
          tax: roundToTwo(acc.tax + r.tax),
          gross: roundToTwo(acc.gross + r.gross),
        }),
        { net: 0, tax: 0, gross: 0 }
      );

      /*
       * THE INPUT SIDE. Owner: "for GST we need to know how we already paid
       * tax while purchase. so that we know exactly how much need to pay."
       * That is the standard GST position (GSTR-3B shape): tax COLLECTED on
       * outward supplies, minus the INPUT TAX CREDIT already paid to
       * suppliers on inward supplies, is what the period actually owes.
       * Purchases have carried per-line tax and tax_percentage since the
       * receiving form gained exclusive tax - it was recorded and never
       * accounted. Failure here degrades to an absent block, never a dead
       * sales summary.
       */
      const purchases = { list: [], totals: { net: 0, tax: 0, gross: 0 } };
      try {
        const num = (expr) => ({
          $convert: { input: expr, to: 'double', onError: 0, onNull: 0 },
        });
        const rMatch = {
          branch_id: { $in: branchIds },
          del_status: { $nin: [1, '1', true] },
        };
        if (Object.keys(dateFilter).length) rMatch.date = dateFilter;
        const rrows = await req.db
          .collection('receivings')
          .aggregate([
            { $match: rMatch },
            { $unwind: '$items' },
            {
              $group: {
                _id: num('$items.tax_percentage'),
                tax: { $sum: num('$items.tax') },
                net: {
                  $sum: {
                    $multiply: [num('$items.item_price'), num('$items.item_quantity')],
                  },
                },
                lines: { $sum: 1 },
              },
            },
            { $sort: { _id: 1 } },
          ])
          .toArray();
        purchases.list = rrows.map((r) => ({
          rate: roundToTwo(r._id || 0),
          net: roundToTwo(r.net || 0),
          tax: roundToTwo(r.tax || 0),
          gross: roundToTwo((r.net || 0) + (r.tax || 0)),
          lines: r.lines || 0,
        }));
        purchases.totals = purchases.list.reduce(
          (acc, r) => ({
            net: roundToTwo(acc.net + r.net),
            tax: roundToTwo(acc.tax + r.tax),
            gross: roundToTwo(acc.gross + r.gross),
          }),
          { net: 0, tax: 0, gross: 0 }
        );
      } catch (purchErr) {
        console.error('taxSummary: purchase side skipped:', purchErr.message);
      }

      /* The position, stated the way it is owed. A period where credit
         exceeds output does not go negative - the excess carries forward,
         which is how GST actually works. */
      const gst = {
        output_tax: totals.tax,
        input_tax_credit: purchases.totals.tax,
        net_payable: roundToTwo(Math.max(0, totals.tax - purchases.totals.tax)),
        credit_carry_forward: roundToTwo(Math.max(0, purchases.totals.tax - totals.tax)),
      };

      return this.success(
        res,
        { list, totals, purchases, gst },
        'Tax summary retrieved successfully'
      );
    } catch (error) {
      console.error('Error in taxSummaryReportTable:', error);
      return this.error(res, 'Unable to load the tax summary. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  async itemSalesReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let limit;
      let page;
      let skip;
      const dateFilter = {};

      if (req.reportParams && typeof req.reportParams.limit === 'number') {
        ({ limit, page, skip } = req.reportParams);
        const { startDate, endDate } = req.reportParams;

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      } else {
        const limitCandidate = parseInt(req.query.limit, 10);
        const pageCandidate = parseInt(req.query.page, 10);
        limit = limitCandidate > 0 ? limitCandidate : 5;
        page = pageCandidate > 0 ? pageCandidate : 1;
        skip = (page - 1) * limit;

        const startDate = normalizeRangeDate(req.query.starting_date);
        const endDate = normalizeRangeDate(req.query.ending_date, {
          endOfDay: true,
        });

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      }

      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) {
        return this.error(res, branchError, 400);
      }

      // Use the business sale date, matching dashboard profit periods.
      const matchConditions = [{ branch_id: { $in: branchIds } }, reportableSales()];

      // Editing a historic sale must not move it into today's report.
      if (Object.keys(dateFilter).length) {
        matchConditions.push({ date: dateFilter });
      }

      const match = { $and: matchConditions };

      const SaleModel = this.model || Sale;

      // Family view (V1 tail): optional and off by default; the export
      // path never sends it, so exports stay per-item per the invariant.
      const groupByFamily = req.query.group_by_family === 'true';

      const itemId = req.query.item_id;
      if (itemId !== undefined && (typeof itemId !== 'string' || !/^[a-f0-9]{24}$/i.test(itemId))) {
        return this.error(res, 'Invalid item ID', 400);
      }
      const { total, list: rawList } = await salesService.getItemSalesReportTableData(
        { match, skip, limit, groupByFamily, itemId },
        { SaleModel }
      );

      const formatId = (value) => {
        if (!value && value !== 0) {
          return null;
        }
        if (typeof value === 'string') {
          return value;
        }
        if (value && typeof value === 'object' && value.toString) {
          return value.toString();
        }
        return String(value);
      };

      const list = rawList.map((entry) => ({
        _id: formatId(entry.item_id || entry._id || null),
        name: entry.name || '',
        total_amount: roundToTwo(entry.total_amount || 0),
        sales_avg: roundToTwo(entry.sales_avg || 0),
        sales_count: entry.sales_count || 0,
        item_quantity: roundToTwo(entry.item_quantity || 0),
        sales_profit: roundToTwo(entry.sales_profit || 0),
        ...(groupByFamily ? { family_members: entry.family_members || 1 } : {}),
      }));

      return this.success(
        res,
        {
          total,
          total_pages: Math.ceil(total / limit) || 0,
          current_page: page,
          per_page: limit,
          list,
        },
        'Item sales report retrieved successfully'
      );
    } catch (error) {
      console.error('Error in itemSalesReportTable:', error);
      return this.error(res, 'Unable to load item sales report. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  async categorySalesReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let limit;
      let page;
      let skip;
      const dateFilter = {};

      if (req.reportParams && typeof req.reportParams.limit === 'number') {
        ({ limit, page, skip } = req.reportParams);
        const { startDate, endDate } = req.reportParams;

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      } else {
        const limitCandidate = parseInt(req.query.limit, 10);
        const pageCandidate = parseInt(req.query.page, 10);
        limit = limitCandidate > 0 ? limitCandidate : 5;
        page = pageCandidate > 0 ? pageCandidate : 1;
        skip = (page - 1) * limit;

        const startDate = normalizeRangeDate(req.query.starting_date);
        const endDate = normalizeRangeDate(req.query.ending_date, {
          endOfDay: true,
        });

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      }

      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) {
        return this.error(res, branchError, 400);
      }

      const matchConditions = [
        {
          $or: [
            { branch: { $in: branchIds } },
            { branch_id: { $in: branchIds } },
            { branchId: { $in: branchIds } },
            { 'branch._id': { $in: branchIds } },
          ],
        },
        reportableSales(),
        { status: { $ne: SALE_STATUS.CANCELLED } },
      ];

      if (Object.keys(dateFilter).length) {
        matchConditions.push({
          $or: [
            { updatedAt: dateFilter },
            { createdAt: dateFilter },
            { updated_date: dateFilter },
            { date: dateFilter },
          ],
        });
      }

      const requestedCategoryIdInput = normalizeToMongooseId(
        req.query.field_input || req.query.category_id || req.query.categoryId
      );
      const requestedCategoryId =
        requestedCategoryIdInput && requestedCategoryIdInput.toString
          ? requestedCategoryIdInput.toString()
          : null;

      const SaleModel = this.model || Sale;

      const match = { $and: matchConditions };

      const { total, list: rawList } = await salesService.getCategorySalesReportTableData(
        { match, skip, limit, requestedCategoryId },
        { SaleModel }
      );

      const list = rawList.map((entry) => ({
        category_id: entry.category_id || null,
        name: entry.category_name || '',
        total_amount: roundToTwo(entry.total_amount || 0),
        sales_avg: roundToTwo(entry.sales_avg || 0),
        sales_count: entry.sales_count || 0,
        item_quantity: roundToTwo(entry.item_quantity || 0),
        sales_profit: roundToTwo(entry.sales_profit || 0),
      }));

      return this.success(
        res,
        {
          total,
          total_pages: Math.ceil(total / limit) || 0,
          current_page: page,
          per_page: limit,
          list,
        },
        'Category sales report retrieved successfully'
      );
    } catch (error) {
      console.error('Error in categorySalesReportTable:', error);
      return this.error(res, 'Unable to load category sales report. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  async supplierSalesReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let limit;
      let page;
      let skip;
      const dateFilter = {};

      if (req.reportParams && typeof req.reportParams.limit === 'number') {
        ({ limit, page, skip } = req.reportParams);
        const { startDate, endDate } = req.reportParams;

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      } else {
        const limitCandidate = parseInt(req.query.limit, 10);
        const pageCandidate = parseInt(req.query.page, 10);
        limit = limitCandidate > 0 ? limitCandidate : 5;
        page = pageCandidate > 0 ? pageCandidate : 1;
        skip = (page - 1) * limit;

        const normalizeRangeDate = (value, { endOfDay = false } = {}) => {
          if (!value) return null;
          const parsed = parseSaleDate(value);
          if (!parsed) return null;
          const normalized = new Date(parsed);
          normalized.setHours(0, 0, 0, 0);
          if (endOfDay) {
            normalized.setHours(23, 59, 59, 999);
          }
          return normalized;
        };

        const startDate = normalizeRangeDate(req.query.starting_date);
        const endDate = normalizeRangeDate(req.query.ending_date, {
          endOfDay: true,
        });

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      }

      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) {
        return this.error(res, branchError, 400);
      }

      const matchConditions = [{ branch_id: { $in: branchIds } }, reportableSales()];

      if (Object.keys(dateFilter).length) {
        matchConditions.push({ updated_date: dateFilter });
      }

      const licenseId = req.user?.license || req.user?.licenseId;
      if (licenseId) {
        matchConditions.push({
          license: mongoose.Types.ObjectId.isValid(String(licenseId))
            ? new mongoose.Types.ObjectId(String(licenseId))
            : licenseId,
        });
      }

      const requestedSupplierIdInput = normalizeToMongooseId(
        req.query.field_input || req.query.supplier_id || req.query.supplierId
      );
      const requestedSupplierId =
        requestedSupplierIdInput && requestedSupplierIdInput.toString
          ? requestedSupplierIdInput.toString()
          : null;

      const match = matchConditions.length > 1 ? { $and: matchConditions } : matchConditions[0];

      const SaleModel = this.model || Sale;

      const { total, list: rawList } = await salesService.getSupplierSalesReportTableData(
        { match, skip, limit, requestedSupplierId },
        { SaleModel }
      );

      const list = rawList.map((entry) => ({
        supplier_id: entry.supplier_id || null,
        name: entry.supplier_name || '',
        total_amount: roundToTwo(entry.total_amount || 0),
        sales_avg: roundToTwo(entry.sales_avg || 0),
        sales_count: entry.sales_count || 0,
        item_quantity: roundToTwo(entry.item_quantity || 0),
        sales_profit: roundToTwo(entry.sales_profit || 0),
      }));

      return this.success(
        res,
        {
          total,
          total_pages: Math.ceil(total / limit) || 0,
          current_page: page,
          per_page: limit,
          list,
        },
        'Supplier sales report retrieved successfully'
      );
    } catch (error) {
      console.error('Error in supplierSalesReportTable:', error);
      return this.error(res, 'Unable to load supplier sales report. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  async customerSalesReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let limit;
      let page;
      let skip;
      const dateFilter = {};

      if (req.reportParams && typeof req.reportParams.limit === 'number') {
        ({ limit, page, skip } = req.reportParams);
        const { startDate, endDate } = req.reportParams;

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      } else {
        const limitCandidate = parseInt(req.query.limit, 10);
        const pageCandidate = parseInt(req.query.page, 10);
        limit = limitCandidate > 0 ? limitCandidate : 5;
        page = pageCandidate > 0 ? pageCandidate : 1;
        skip = (page - 1) * limit;

        const normalizeRangeDate = (value, { endOfDay = false } = {}) => {
          if (!value) return null;
          const parsed = parseSaleDate(value);
          if (!parsed) return null;
          const normalized = new Date(parsed);
          normalized.setHours(0, 0, 0, 0);
          if (endOfDay) {
            normalized.setHours(23, 59, 59, 999);
          }
          return normalized;
        };

        const startDate = normalizeRangeDate(req.query.starting_date);
        const endDate = normalizeRangeDate(req.query.ending_date, {
          endOfDay: true,
        });

        // Apply session filtering if user has permission and dates are provided
        if (startDate || endDate) {
          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Use filtered dates
          const filteredStartDate = filteredDateRange.start_date;
          const filteredEndDate = filteredDateRange.end_date;

          if (filteredStartDate) {
            dateFilter.$gte = filteredStartDate;
          }
          if (filteredEndDate) {
            dateFilter.$lte = filteredEndDate;
          }
        } else {
          if (startDate) {
            dateFilter.$gte = startDate;
          }
          if (endDate) {
            dateFilter.$lte = endDate;
          }
        }
      }

      const { ObjectId } = require('mongodb');
      const { selectedOutlets, reportUnit } = require('../helpers/customer-report-outlets');
      const { license, branch_id } = require('../utils/record-scope').requestScope(req);
      const selected = selectedOutlets(req, req.query.outlets ?? String(branch_id));
      if (
        !selected?.length ||
        !require('../utils/access-resolver').canViewOutstandingReport(req.user)
      ) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const db = await BaseModel.getDb();
      const resolved = await reportUnit(db.collection('branches'), selected, license);
      if (!resolved.status) {
        if (resolved.unitConflict)
          return this.error(
            res,
            'Choose outlets with the same verified currency and decimal places.',
            409
          );
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const branchIds = selected.flatMap((id) => [id, new ObjectId(id)]);
      const { unit } = resolved;
      const rounded = (value) => Number(Number(value || 0).toFixed(unit.currencyDigits));

      const matchConditions = [
        {
          $or: [
            { branch_id: { $in: branchIds } },
            { branch_id: null, branchId: { $in: branchIds } },
            { branch_id: null, branchId: null, branch: { $in: branchIds } },
            { branch_id: null, branchId: null, 'branch._id': { $in: branchIds } },
          ],
        },
        { license: { $in: [license, String(license)] } },
        postedSales(),
        { status: { $ne: SALE_STATUS.CANCELLED } },
      ];

      if (Object.keys(dateFilter).length) {
        matchConditions.push({
          $or: [
            { updatedAt: dateFilter },
            { createdAt: dateFilter },
            { updated_date: dateFilter },
            { date: dateFilter },
          ],
        });
      }

      const requestedCustomerId = normalizeToMongooseId(
        req.query.field_input || req.query.customer_id
      );
      if (requestedCustomerId) {
        matchConditions.push({
          $or: [
            { customer: requestedCustomerId },
            { customer_id: requestedCustomerId },
            { customerId: requestedCustomerId },
            { 'customer._id': requestedCustomerId },
          ],
        });
      }

      const match = matchConditions.length > 1 ? { $and: matchConditions } : matchConditions[0];

      const SaleModel = this.model || Sale;

      const {
        total,
        list: rawList,
        unitConflict,
      } = await salesService.getCustomerSalesReportTableData(
        { match, skip, limit, unit },
        { SaleModel }
      );

      if (unitConflict)
        return this.error(
          res,
          'Saved sale currencies or decimal places differ. Review the outlet and date range.',
          409
        );
      const formatId = (value) => {
        if (!value && value !== 0) {
          return null;
        }
        if (typeof value === 'string') {
          return value;
        }
        if (value && typeof value === 'object' && value.toString) {
          return value.toString();
        }
        return String(value);
      };

      const list = rawList.map((entry) => ({
        customer_id: formatId(entry._id?.customer_id || null),
        customer_name: entry._id?.customer_name || '',
        customer_phone: entry._id?.customer_phone || '',
        sales_payment: rounded(entry.sales_payment || 0),
        refund_payment: rounded(entry.refund_payment || 0),
        sales_count: entry.sales_count || 0,
        sales_avg: rounded(entry.sales_avg || 0),
      }));

      return this.success(
        res,
        {
          total,
          unit,
          total_pages: Math.ceil(total / limit) || 0,
          current_page: page,
          per_page: limit,
          list,
        },
        'Customer sales report retrieved successfully'
      );
    } catch (error) {
      console.error('Error in customerSalesReportTable:', error);
      return this.error(res, 'Unable to load customer sales report. Please try again later.', 500, {
        error: error.message,
      });
    }
  }

  /**
   * Legacy endpoint: GET /sales/itemGraphicalReports
   * Returns top 5 selling items (quantity + amount string) for the date range.
   */
  async itemGraphicalReports(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const statuses = [...GRAPH_ALLOWED_SALE_PROCESSES, 'FullReturn'];

      const { branchIds, error: branchError } = this.extractBranchObjectIds(req);
      if (branchError) {
        return this.error(res, branchError, 400);
      }

      let startDate;
      let endDate;

      if (req.reportParams && (req.reportParams.startDate || req.reportParams.endDate)) {
        startDate = req.reportParams.startDate || null;
        endDate = req.reportParams.endDate || null;
      } else {
        startDate = normalizeRangeDate(req.query.starting_date);
        endDate = normalizeRangeDate(req.query.ending_date, {
          endOfDay: true,
        });
      }

      // Apply session filtering if user has permission and dates are provided
      if (startDate || endDate) {
        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Use filtered dates
        startDate = filteredDateRange.start_date;
        endDate = filteredDateRange.end_date;
      }

      const dateFilter = {};
      if (startDate) {
        dateFilter.$gte = startDate;
      }
      if (endDate) {
        dateFilter.$lte = endDate;
      }

      const matchConditions = [
        {
          $or: [
            { branch: { $in: branchIds } },
            { branch_id: { $in: branchIds } },
            { branchId: { $in: branchIds } },
            { 'branch._id': { $in: branchIds } },
          ],
        },
        { ...reportableSales(statuses) },
        { status: { $ne: SALE_STATUS.CANCELLED } },
      ];

      if (Object.keys(dateFilter).length) {
        matchConditions.push({
          $or: [
            { updatedAt: dateFilter },
            { createdAt: dateFilter },
            { updated_date: dateFilter },
            { date: dateFilter },
          ],
        });
      }

      const match = matchConditions.length > 1 ? { $and: matchConditions } : matchConditions[0];

      const SaleModel = this.model || Sale;

      const results = await salesService.getItemGraphicalReportsData({ match }, { SaleModel });

      const currencySymbol =
        req.user?.settings?.currency_symbol ||
        req.user?.settings?.currency ||
        req.user?.branch?.currency ||
        req.user?.branch?.currency_type ||
        '₹';

      const formatted = results.map((entry) => {
        const total = roundToTwo(entry.total_amount || 0);
        const qty = roundToTwo(entry.total_qty || 0);
        return {
          name: entry._id || 'Unnamed Item',
          amount: `${currencySymbol} ${total.toFixed(2)} (Qty : ${qty})`,
        };
      });

      return this.success(res, formatted, 'Item graphical report retrieved successfully');
    } catch (error) {
      console.error('Error in itemGraphicalReports:', error);
      return this.error(res, 'Failed to load item graphical report. Please try again later.', 500);
    }
  }

  extractBranchObjectIds(req) {
    const parseBranchValue = (value) => {
      if (value === undefined || value === null || value === '') {
        return [];
      }
      if (Array.isArray(value)) {
        return value.flatMap((entry) => parseBranchValue(entry));
      }
      if (typeof value === 'object') {
        const candidates = [
          value.branch_id,
          value.branchId,
          value._id,
          value.id,
          value.$oid,
        ].filter(Boolean);
        return candidates.map((entry) => String(entry));
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
          return [];
        }
        if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || trimmed.includes(',')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
              return parsed.flatMap((entry) => parseBranchValue(entry));
            }
          } catch {
            return trimmed
              .split(',')
              .map((entry) => entry.trim())
              .filter(Boolean);
          }
        }
        return [trimmed];
      }
      return [String(value)];
    };

    const branchInputs = [
      req?.query?.branch,
      req?.query?.['branch[]'],
      req?.query?.branch_id,
      req?.query?.branchId,
    ];

    let branchIds = branchInputs
      .flatMap((value) => parseBranchValue(value))
      .filter((value) => typeof value === 'string' && value.trim());

    if (!branchIds.length) {
      const fallbackBranch = resolveBranchId(req.user, req.session);
      if (fallbackBranch) {
        branchIds = [String(fallbackBranch)];
      }
    }

    const normalized = [...new Set(branchIds.map((id) => id.trim()).filter(Boolean))];

    if (!normalized.length) {
      return { branchIds: [], error: 'At least one branch id is required' };
    }

    const validBranchIds = normalized
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    if (!validBranchIds.length) {
      return { branchIds: [], error: 'No valid branch ids provided' };
    }

    return { branchIds: validBranchIds };
  }

  async holdSale(req, res, next) {
    try {
      if (!this.checkPermission('sales', 'write', req.user)) {
        return this.error(res, 'You do not have permission to hold sales', 403);
      }

      const { customer_name: customerName, items } = req.body || {};

      if (!customerName || !customerName.trim()) {
        return this.error(res, ERROR_MESSAGES.CUSTOMER_NAME_REQUIRED, 400);
      }

      if (!Array.isArray(items) || items.length === 0) {
        return this.error(res, 'At least one item is required to put a sale on hold', 400);
      }

      return this.createOrHoldInternal(req, res, next, {
        processOverride: 'Hold',
        successMessage: SUCCESS_MESSAGES.SALE_HOLD_SUCCESS,
      });
    } catch (error) {
      return next(error);
    }
  }

  /**
   * Get user sales report table data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async userReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let options;
      let data;

      if (req.userReportParams && req.userReportParams.options && req.userReportParams.data) {
        options = req.userReportParams.options;
        data = req.userReportParams.data;

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } else {
        }
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
          user_id: req.query.field_input || '',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } else {
        }
      }

      const SaleModel = this.model || Sale;

      // Delegate to service wrapper so controller does not talk to model directly
      const result = await salesService.userReportPage(data, options, {
        SaleModel,
      });

      if (result.status === true) {
        // Model already returns properly formatted data, no need for mongoIDFilter
        const list = result.list || [];

        // Ensure pagination has proper values (no NaN)
        const pagination = result.pagination || {};
        const total = pagination.total || 0;
        // limit and page are const-declared inside an else block further up, so
        // they are not in scope here - this fell back to a ReferenceError
        // rather than to a default. options carries the same two values and
        // is declared in the enclosing scope.
        const currentLimit = pagination.limit || options?.limit || 5;
        const safePages = Math.max(Math.ceil(total / currentLimit), 1);

        // PHP format: flatten pagination to top level
        return this.success(
          res,
          {
            total,
            summary: result.summary,
            current_page: pagination.page || options?.page || 1,
            total_pages: safePages,
            per_page: currentLimit,
            list,
          },
          list.length > 0 ? SUCCESS_MESSAGES.GET_SUCCESSFULLY : SUCCESS_MESSAGES.NO_RECORDS_FOUND
        );
      } else {
        // Even on error, return empty list with PHP format
        return this.success(
          res,
          {
            total: 0,
            current_page: options.page,
            total_pages: 0,
            per_page: options.limit,
            list: [],
          },
          SUCCESS_MESSAGES.NO_RECORDS_FOUND
        );
      }
    } catch (error) {
      console.error('Error in SalesController.userReportTable:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_USER_SALES_REPORT_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get user graphical reports data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async userGraphicalReports(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date || '',
        ending_date: req.query.ending_date || '',
        user_id: req.query.field_input || '',
      };

      // Apply session filtering if user has permission and dates are provided
      if (data.starting_date || data.ending_date) {
        const startDate = data.starting_date ? new Date(data.starting_date) : null;
        const endDate = data.ending_date ? new Date(data.ending_date) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Update data with filtered dates
        data.starting_date = filteredDateRange.start_date;
        data.ending_date = filteredDateRange.end_date;
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.getUserGraphicalReports(data, {
        SaleModel,
      });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404, result.data);
      }
    } catch (error) {
      console.error('Error in SalesController.userGraphicalReports:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_USER_GRAPHICAL_REPORTS_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get return sales report table data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async returnSalesReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let options;
      let data;

      if (
        req.branchPaginatedReportParams &&
        req.branchPaginatedReportParams.options &&
        req.branchPaginatedReportParams.data
      ) {
        ({ options, data } = req.branchPaginatedReportParams);
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        }
      }

      const SaleModel = this.model || Sale;

      data.license = req.user.license || req.user.licenseId;
      data.search =
        typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
      data.customer = req.query.customerLookup;
      options.sort = req.query.sort;
      const result = await salesService.returnSalesReportPage(data, options, {
        SaleModel,
      });
      return this.formatReportResponse(res, result, options);
    } catch (error) {
      console.error('Error in SalesController.returnSalesReportTable:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_RETURN_SALES_REPORT_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get product based return details data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async productBasedReturnDetails(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };

      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date || '',
        ending_date: req.query.ending_date || '',
      };

      const SaleModel = this.model || Sale;
      const result = await salesService.productBasedReportPage(data, options, {
        SaleModel,
      });

      if (result.status === true) {
        const pagination = result.pagination || {};
        const list = this.mongoIDFilter(result.list || []);
        const payload = {
          status: true,
          total: pagination.total || 0,
          current_page: pagination.page || page,
          total_pages:
            pagination.pages ||
            Math.max(Math.ceil((pagination.total || 0) / (pagination.limit || limit || 1)), 1),
          per_page: pagination.limit || limit,
          list,
        };

        return this.success(
          res,
          payload,
          list.length ? SUCCESS_MESSAGES.GET_SUCCESSFULLY : SUCCESS_MESSAGES.NO_RECORDS_FOUND
        );
      } else {
        return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404, result);
      }
    } catch (error) {
      console.error('Error in SalesController.productBasedReturnDetails:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_PRODUCT_BASED_RETURN_DETAILS_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Filter MongoDB ObjectIDs to strings (similar to PHP MongoIDFilter)
   * @param {Array} data - Array of documents to filter
   * @returns {Array} - Filtered array with ObjectIDs converted to strings
   */
  mongoIDFilter(data) {
    if (!Array.isArray(data)) return data;

    const serializeValue = (value) => {
      if (value === null || value === undefined) {
        return value;
      }

      // Dates -> Mongo extended JSON
      if (value instanceof Date) {
        return {
          $date: {
            $numberLong: value.getTime().toString(),
          },
        };
      }

      // ObjectId-like instances
      if (
        value &&
        typeof value === 'object' &&
        value.constructor &&
        value.constructor.name === 'ObjectId' &&
        typeof value.toString === 'function'
      ) {
        return value.toString();
      }

      if (Array.isArray(value)) {
        return value.map((entry) => serializeValue(entry));
      }

      if (typeof value === 'object') {
        const output = {};
        Object.keys(value).forEach((key) => {
          if (key === '_id' && value[key] && typeof value[key].toString === 'function') {
            output[key] = value[key].toString();
          } else {
            output[key] = serializeValue(value[key]);
          }
        });
        return output;
      }

      return value;
    };

    return data.map((item) => serializeValue({ ...item }));
  }

  /**
   * Get pending sales report table data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async pendingSalesReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let options;
      let data;

      if (
        req.branchPaginatedReportParams &&
        req.branchPaginatedReportParams.options &&
        req.branchPaginatedReportParams.data
      ) {
        ({ options, data } = req.branchPaginatedReportParams);
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        }
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.pendingSalesReportPage(data, options, {
        SaleModel,
      });
      return this.formatReportResponse(res, result, options);
    } catch (error) {
      console.error('Error in SalesController.pendingSalesReportTable:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_PENDING_SALES_REPORT_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get pending customer report table data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async pendingCustomerReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let options;
      let data;

      if (
        req.branchPaginatedReportParams &&
        req.branchPaginatedReportParams.options &&
        req.branchPaginatedReportParams.data
      ) {
        ({ options, data } = req.branchPaginatedReportParams);
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        }
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.pendingCustomerReportPage(data, options, { SaleModel });
      return this.formatReportResponse(res, result, options);
    } catch (error) {
      console.error('Error in SalesController.pendingCustomerReportTable:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_PENDING_CUSTOMER_REPORT_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get tax sales report data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async taxSalesReports(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let data;

      if (req.branchReportParams && req.branchReportParams.data) {
        ({ data } = req.branchReportParams);
      } else {
        // Handle both 'branch' and 'branch[]' query params
        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        }
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.taxSalesReportPage(data, { SaleModel });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404, result.data);
      }
    } catch (error) {
      console.error('Error in SalesController.taxSalesReports:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_TAX_SALES_REPORT_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get payment sales transaction report table data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async paymentSalesTranscationReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let options;
      let data;

      if (
        req.paymentReportParams &&
        req.paymentReportParams.options &&
        req.paymentReportParams.data
      ) {
        ({ options, data } = req.paymentReportParams);

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } else {
        }
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        // Handle both 'branch' and 'branch[]' query params
        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
          payment_mode: req.query.payment_mode || 'All',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } else {
        }
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.paymentSalesTransactionReportPage(data, options, {
        SaleModel,
      });
      return this.formatReportResponse(res, result, options);
    } catch (error) {
      console.error('Error in SalesController.paymentSalesTranscationReportTable:', error);
      return this.error(
        res,
        'Failed to retrieve payment sales transaction report: ' + error.message,
        500
      );
    }
  }

  /**
   * Get payment sale type report data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async paymentSaleTypeReport(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let data;

      if (req.branchReportParams && req.branchReportParams.data) {
        ({ data } = req.branchReportParams);

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } else {
        }
      } else {
        // Handle both 'branch' and 'branch[]' query params
        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } else {
        }
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.getPaymentSaleTypeReport(data, {
        SaleModel,
      });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404, result.data);
      }
    } catch (error) {
      console.error('Error in SalesController.paymentSaleTypeReport:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_PAYMENT_SALE_TYPE_REPORT_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * Get payment return sales transaction report table data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async paymentReturnSalesTranscationReportTable(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      let options;
      let data;

      if (
        req.paymentReportParams &&
        req.paymentReportParams.options &&
        req.paymentReportParams.data
      ) {
        ({ options, data } = req.paymentReportParams);
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        // Handle both 'branch' and 'branch[]' query params
        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date || '',
          ending_date: req.query.ending_date || '',
          payment_mode: req.query.payment_mode || 'All',
        };

        // Apply session filtering if user has permission and dates are provided
        if (data.starting_date || data.ending_date) {
          const startDate = data.starting_date ? new Date(data.starting_date) : null;
          const endDate = data.ending_date ? new Date(data.ending_date) : null;

          const originalDateRange = {
            start_date: startDate || new Date(0),
            end_date: endDate || new Date(),
          };

          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        }
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.paymentReturnSalesTranscationReportTable(data, options, {
        SaleModel,
      });
      return this.formatReportResponse(res, result, options);
    } catch (error) {
      console.error('Error in SalesController.paymentReturnSalesTranscationReportTable:', error);
      return this.error(
        res,
        'Failed to retrieve payment return sales transaction report: ' + error.message,
        500
      );
    }
  }

  /**
   * Get payment graphical reports data
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async paymentGraphicalReports(req, res) {
    try {
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date || '',
        ending_date: req.query.ending_date || '',
      };

      // Apply session filtering if user has permission and dates are provided
      if (data.starting_date || data.ending_date) {
        const startDate = data.starting_date ? new Date(data.starting_date) : null;
        const endDate = data.ending_date ? new Date(data.ending_date) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        const filteredDateRange = await sessionFilterUtil.applySessionFilter(
          req,
          originalDateRange
        );

        // Update data with filtered dates
        data.starting_date = filteredDateRange.start_date;
        data.ending_date = filteredDateRange.end_date;
      }

      const SaleModel = this.model || Sale;

      const result = await salesService.getPaymentGraphicalReports(data, {
        SaleModel,
      });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404, result.data);
      }
    } catch (error) {
      console.error('Error in SalesController.paymentGraphicalReports:', error);
      return this.error(
        res,
        ERROR_MESSAGES.FAILED_TO_RETRIEVE_PAYMENT_GRAPHICAL_REPORTS_PREFIX + error.message,
        500
      );
    }
  }

  /**
   * PHP: salesReceipt()
   * Send sales receipt via email
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async salesReceipt(req, res) {
    try {
      // Validate email
      const email = req.body.email || req.query.email;
      if (!email || !(typeof email === 'string' && require('validator').isEmail(email))) {
        return this.error(res, ERROR_MESSAGES.VALID_EMAIL_REQUIRED, 400);
      }

      const saleId = req.body.sale_id || req.body.id || req.query.id;
      if (!saleId) {
        return this.error(res, ERROR_MESSAGES.SALE_ID_REQUIRED, 400);
      }

      const SaleModel = this.model || Sale;

      // Get sale details via service helper to keep DB access out of controller
      const sale = await salesService.getSaleForReceipt(saleId, { SaleModel });

      if (!sale) {
        return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND, 404);
      }

      // Shop SMTP first, platform chain otherwise (owner rule).
      const resolved = await shopTransportOf(req);
      const transporter = resolved.transporter;

      // Email content - the shared layout, not a bare <h2> (owner: "not
      // just unprofessional few text").
      const {
        brandFor,
        renderEmail,
        kvBlock,
        itemsTable,
        totalRow,
      } = require('../utils/email-layout');
      const brand = brandFor(resolved.branch || { branch_name: req.user?.branch_name });
      const currency = (resolved.branch && resolved.branch.currency) || '';
      const lines = (Array.isArray(sale.items) ? sale.items : []).map((it) => ({
        name: it.item_name || it.name || '',
        qty: it.item_quantity || it.quantity || '',
        price: Number(it.item_price ?? it.price ?? it.unit_price) || 0,
        total: Number(it.total_amount ?? it.total) || 0,
      }));
      const emailContent = {
        from: `${brand.shopName || brand.name} <${resolved.from}>`,
        to: email,
        subject: `Receipt ${sale.sales_id} from ${brand.shopName || brand.name}`,
        html: renderEmail({
          brand,
          title: 'Your receipt',
          preheader: `Receipt ${sale.sales_id} - thank you for your purchase`,
          greeting: sale.customer_name ? `Dear ${sale.customer_name},` : undefined,
          bodyHtml:
            kvBlock([
              ['Receipt #', sale.sales_id],
              ['Date', new Date(sale.date).toLocaleDateString()],
              ['Payment', sale.payment_mode],
            ]) +
            (lines.length ? itemsTable(lines, currency) : '') +
            totalRow('Total', Number(sale.items_total) || sale.items_total, currency),
          footerNote: 'Thank you for your business - we hope to see you again.',
        }),
      };

      const receiptDocument = await require('../services/receipt-document.service').prepare(
        saleId,
        req.tenantContext?.branchId || req.user?.branch_id || sale.branch_id || sale.branch
      );
      emailContent.attachments = [
        {
          filename: receiptDocument.filename,
          content: receiptDocument.buffer,
          contentType: 'application/pdf',
        },
      ];

      try {
        await transporter.sendMail(emailContent);
        /* The dev fallback transport prints to console instead of
           delivering - say so rather than claiming a send. */
        if (!resolved.shopOwned && transporter.options && transporter.options.jsonTransport) {
          return this.error(res, 'Email is not configured on this server - nothing was sent', 503);
        }
        return this.success(res, { sent: true }, 'Receipt sent successfully');
      } catch (emailError) {
        console.error('Email error:', emailError);
        return this.error(
          res,
          ERROR_MESSAGES.FAILED_TO_SEND_EMAIL_PREFIX + emailError.message,
          500
        );
      }
    } catch (error) {
      console.error('Error in salesReceipt:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getCustomerPrint()
   * Get customer print details for receipt/invoice
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async getCustomerPrint(req, res) {
    try {
      let salesId = req.query.customer_id || req.query.id || req.params.id;

      if (!salesId) {
        return this.error(res, ERROR_MESSAGES.SALES_ID_REQUIRED, 400);
      }

      // The customer receipt link (customersMailPrint.html?id=...) carries an
      // AES-encrypted id (matching PHP getCustomerPrintDetails). Decrypt it back
      // to the real Mongo ObjectId before lookup. A plain ObjectId is passed
      // through unchanged so direct calls still work.
      if (!mongoose.Types.ObjectId.isValid(salesId)) {
        try {
          const Encryption = require('../utils/encryption');
          const decrypted = Encryption.decryptId(salesId);
          if (decrypted) salesId = decrypted;
        } catch (e) {
          console.error('getCustomerPrint: failed to decrypt id:', e.message);
        }
      }

      const SaleModel = this.model || Sale;

      // Get sale with full details via service helper
      const sale = await salesService.getSaleForCustomerPrint(salesId, {
        SaleModel,
      });

      if (!sale) {
        return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND, 404);
      }

      // Format print details - must match PHP getCustomerPrintDetails() exactly,
      // because the frontend (customer_mail.js) reads these precise field names
      // and calls .toFixed()/loops on them. A missing field (e.g. sales_sub_total)
      // throws in the browser and blanks the whole receipt below the header.
      const moment = require('moment-timezone');
      const branch = sale.branch_id || {};
      const tz = branch.time_zone || 'Asia/Kolkata';
      const saleMoment = sale.date ? moment(sale.date).tz(tz) : null;
      const num = (v) => (v === undefined || v === null || v === '' ? 0 : parseFloat(v) || 0);

      // Reuse the reprint policy so an outlet change cannot relabel a saved sale.
      const receiptBranch = require('../helpers/bill-payload').receiptBranch(sale, branch);
      const money = require('../utils/currency').policy(receiptBranch);
      const branchDetails = {
        branch_image: branch.logo,
        branch_name: branch.branch_name,
        branch_address: branch.store_address,
        branch_phone: branch.store_telephone,
        branch_email: branch.store_email,
        branch_currency:
          receiptBranch.currencySymbol || branch.currency_type || money.currencySymbol,
        currencyDigits: money.currencyDigits,
      };

      const salesDetails = {
        sales_id: sale.sales_id,
        customer_name: sale.customer_name,
        customer_address: sale.customer_address,
        customer_phone: sale.customer_phone,
        customer_email: sale.customer_email,
        date: saleMoment ? saleMoment.format('DD-MMM-YYYY') : '',
        time: saleMoment ? saleMoment.format('hh:mm a') : '',
        payment_mode: sale.payment_mode,
        total_amount: num(sale.sales_total),
        sales_sub_total: num(sale.sales_sub_total),
        total_items: parseInt(sale.number_of_items, 10) || (sale.items || []).length,
        tax: num(sale.tax),
        discount: num(sale.discount),
        items: sale.items || [], // raw items, exactly as PHP returns $sale['items']
        payment_status: sale.payment_status,
        partial_balance: num(sale.partial_balance),
        payment_pending: num(sale.payment_pending),
        partial_check: sale.partial_check,
        gst: sale.gst,
        round_off: num(sale.round_off),
      };

      const printDetails = { ...branchDetails, ...salesDetails };

      return this.success(res, printDetails, 'success');
    } catch (error) {
      console.error('Error in getCustomerPrint:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: salesPdf()
   * Generate PDF invoice for viewing/downloading
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async salesPdf(req, res) {
    try {
      if (!this.checkPermission('sales', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const id = req.query?.id;
      if (!id) {
        return this.error(res, ERROR_MESSAGES.SALE_ID_IS_REQUIRED, 400);
      }

      if (typeof id !== 'string') return this.error(res, ERROR_MESSAGES.SALE_ID_IS_REQUIRED, 400);
      await this.ensureContext(req);
      const sessionDates = await receiptWindow(req);
      if (sessionDates === null)
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
      const { generateInvoicePDF } = require('../utils/pdfGenerator');

      const SaleModel = this.model || Sale;

      // Get sale details via service helper
      const sale = await salesService.getSaleForPdf(id, { SaleModel });

      if (
        !sale ||
        (sessionDates &&
          !(
            sale.date instanceof Date &&
            sale.date >= sessionDates.$gte &&
            sale.date <= sessionDates.$lte
          ))
      ) {
        return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND, 404);
      }

      // Get branch/store details via existing service helper
      const branchId = sale.branch || sale.branch_id || sale.branchId;
      const branch = branchId ? await salesService.getBranchById(branchId) : null;

      const wording = await require('../services/document-wording').loadDocumentWording({
        document: sale,
        branchId,
        licenseId: sale.license,
        locale: 'en',
      });
      if (!(await receiptStillAllowed(req, sessionDates, this)))
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED_VIEW_SALES, 403);
      generateInvoicePDF({
        data: sale,
        branch: branch,
        res: res,
        wording,
        config: {
          title: 'Sales Invoice.',
          idField: 'sales_id',
          itemsField: 'items',
          customerField: 'customer',
          dateField: 'date',
        },
      });
    } catch (error) {
      console.error('Error in salesPdf:', error);
      return this.error(res, ERROR_MESSAGES.UNABLE_TO_GENERATE_PDF, 500, { error: error.message });
    }
  }

  /**
   * Permanent customer invoice link (Square study Q2, cloud edition): the
   * same invoice PDF, uploaded once to S3 under a 128-bit random key - the
   * key IS the secret, so the link is unguessable and never expires (the
   * owner's "anytime he can access" rules out presigned URLs). Idempotent:
   * a sale keeps ONE link for life; re-calling answers the stored key.
   * Degrades honestly when the server has no bucket configured.
   */
  async createInvoiceLink(req, res) {
    try {
      if (!this.checkPermission('sales', 'read', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const { s3Config, getS3Client, publicUrlFor } = require('../utils/s3');
      if (!s3Config().bucket) {
        return this.error(res, 'Invoice links are not configured on this server', 503);
      }
      const id = req.params.id;
      if (!id) return this.error(res, ERROR_MESSAGES.SALE_ID_IS_REQUIRED, 400);

      const SaleModel = this.model || Sale;
      const sale = await salesService.getSaleForPdf(id, { SaleModel });
      if (!sale) return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND, 404);

      if (sale.invoice_key) {
        return this.success(res, { url: publicUrlFor(sale.invoice_key) }, 'Invoice link');
      }

      const branchId = sale.branch || sale.branch_id || sale.branchId;
      const branch = branchId ? await salesService.getBranchById(branchId) : null;

      /* Collect the PDF into a buffer - the generator writes to a response,
         so hand it a stream wearing a response's hat. */
      const { PassThrough } = require('stream');
      const { generateInvoicePDF } = require('../utils/pdfGenerator');
      const sink = new PassThrough();
      sink.setHeader = () => {};
      const chunks = [];
      sink.on('data', (c) => chunks.push(c));
      const done = new Promise((resolve, reject) => {
        sink.on('end', resolve);
        sink.on('error', reject);
      });
      generateInvoicePDF({
        data: sale,
        branch: branch,
        res: sink,
        wording: await require('../services/document-wording').loadDocumentWording({
          document: sale,
          branchId,
          licenseId: sale.license,
          locale: 'en',
        }),
        config: {
          title: 'Sales Invoice.',
          idField: 'sales_id',
          itemsField: 'items',
          customerField: 'customer',
          dateField: 'date',
        },
      });
      await done;
      const pdfBuffer = Buffer.concat(chunks);

      const crypto = require('crypto');
      /*
       * i/<code>, nothing else (owner: "link can make short"). The key IS
       * the secret and the whole path a customer sees - 12 url-safe chars
       * carry 72 random bits, and behind the short domain the link reads
       * https://xbill.in/i/AbC9xYz12Qw3. No folders: the DB holds the key
       * per sale, and a path that organises nothing for anyone reading it
       * only makes the message longer. No .pdf either - the object's
       * content type renders it. Old invoices/... keys stay served.
       */
      /* One short domain for EVERY instance (owner): each non-production
       * instance namespaces its keys with SHARE_LINK_PREFIX (demo: 'd/'),
       * and CloudFront routes each prefix to that instance's bucket. */
      const key = `${process.env.SHARE_LINK_PREFIX || ''}i/${crypto.randomBytes(9).toString('base64url')}`;

      const { PutObjectCommand } = require('@aws-sdk/client-s3');
      await getS3Client().send(
        new PutObjectCommand({
          Bucket: s3Config().bucket,
          Key: key,
          Body: pdfBuffer,
          ContentType: 'application/pdf',
          // The short key has no extension, so the object names its own
          // download - the browser renders inline and saves a real .pdf.
          ContentDisposition: `inline; filename="invoice-${String(sale.sales_id || 'invoice').replace(/[^\w.-]/g, '_')}.pdf"`,
        })
      );

      await SaleModel.updateOne({ _id: sale._id }, { $set: { invoice_key: key } });
      return this.success(res, { url: publicUrlFor(key) }, 'Invoice link created');
    } catch (error) {
      console.error('Error in createInvoiceLink:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: salesMailPdf()
   * Generate PDF invoice and email to customer
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async salesMailPdf(req, res) {
    try {
      const salesId = req.query.customer_id || req.query.id;
      const email = req.query.email || req.body.email;

      if (!salesId) {
        return this.error(res, ERROR_MESSAGES.SALES_ID_REQUIRED, 400);
      }

      if (!email || !(typeof email === 'string' && require('validator').isEmail(email))) {
        return this.error(res, ERROR_MESSAGES.VALID_EMAIL_REQUIRED, 400);
      }

      const SaleModel = this.model || Sale;

      // Get sale details (same shape as getCustomerPrint) via service helper
      const sale = await salesService.getSaleForCustomerPrint(salesId, {
        SaleModel,
      });

      if (!sale) {
        return this.error(res, ERROR_MESSAGES.SALE_NOT_FOUND, 404);
      }

      // Generate PDF
      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({ size: 'A4', margin: 50 });

      // Create PDF buffer
      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));

      doc.on('end', async () => {
        const pdfBuffer = Buffer.concat(chunks);

        // Shop SMTP first, platform chain otherwise (owner rule).
        const resolved = await shopTransportOf(req);
        const transporter = resolved.transporter;

        try {
          const { brandFor, renderEmail, kvBlock } = require('../utils/email-layout');
          const brand = brandFor(resolved.branch || { branch_name: req.user?.branch_name });
          await transporter.sendMail({
            from: `${brand.shopName || brand.name} <${resolved.from}>`,
            to: email,
            subject: `Invoice ${sale.sales_id} from ${brand.shopName || brand.name}`,
            html: renderEmail({
              brand,
              title: 'Your invoice',
              preheader: `Invoice ${sale.sales_id} attached as PDF`,
              greeting: sale.customer_name ? `Dear ${sale.customer_name},` : undefined,
              bodyHtml:
                '<p style="margin:0 0 12px;font-size:13.5px;color:#3a4459;">' +
                'Please find your invoice attached as a PDF.</p>' +
                kvBlock([
                  ['Invoice #', sale.sales_id],
                  ['Amount', sale.items_total],
                ]),
              footerNote: 'Thank you for your business!',
            }),
            attachments: [
              {
                filename: `invoice-${sale.sales_id}.pdf`,
                content: pdfBuffer,
                contentType: 'application/pdf',
              },
            ],
          });

          if (!resolved.shopOwned && transporter.options && transporter.options.jsonTransport) {
            return this.error(
              res,
              'Email is not configured on this server - nothing was sent',
              503
            );
          }
          return this.success(res, { sent: true, email }, 'PDF invoice emailed successfully');
        } catch (emailError) {
          console.error('Email error:', emailError);
          return this.error(
            res,
            ERROR_MESSAGES.FAILED_TO_SEND_EMAIL_PREFIX + emailError.message,
            500
          );
        }
      });

      // Generate PDF content
      doc.fontSize(20).text('INVOICE', { align: 'center' });
      doc.moveDown();

      // Branch details
      if (sale.branch_id) {
        doc.fontSize(10);
        doc.text(sale.branch_id.branch_name || 'Store Name');
        doc.text(sale.branch_id.store_address || '');
        doc.text(sale.branch_id.store_telephone || '');
      }
      doc.moveDown();

      // Invoice details
      doc.fontSize(12);
      doc.text(`Invoice #: ${sale.sales_id}`);
      doc.text(`Date: ${new Date(sale.date).toLocaleDateString()}`);
      doc.text(`Customer: ${sale.customer_name}`);
      doc.moveDown();

      // Items table header
      doc.fontSize(10);
      let y = doc.y;
      doc.text('Item', 50, y);
      doc.text('Qty', 250, y);
      doc.text('Price', 350, y);
      doc.text('Total', 450, y);
      doc.moveDown();

      // Items
      sale.items.forEach((item) => {
        y = doc.y;
        doc.text(item.item_name || 'Item', 50, y);
        doc.text(item.quantity.toString(), 250, y);
        doc.text(item.price.toFixed(2), 350, y);
        doc.text((item.quantity * item.price).toFixed(2), 450, y);
        doc.moveDown();
      });

      // Totals
      doc.moveDown();
      doc.fontSize(12);
      if (sale.subtotal) {
        doc.text(`Subtotal: ${sale.subtotal.toFixed(2)}`, { align: 'right' });
      }
      if (sale.discount) {
        doc.text(`Discount: ${sale.discount.toFixed(2)}`, { align: 'right' });
      }
      if (sale.tax) {
        doc.text(`Tax: ${sale.tax.toFixed(2)}`, { align: 'right' });
      }
      doc.text(`Total: ${sale.items_total.toFixed(2)}`, { align: 'right' });

      // Footer
      doc.moveDown(2);
      doc.fontSize(10);
      doc.text('Thank you for your business!', { align: 'center' });

      // Finalize PDF
      doc.end();
    } catch (error) {
      console.error('Error in salesMailPdf:', error);
      return this.error(res, error.message, 500);
    }
  }

  async auditRecoveredWalletReturn(req, id, refund) {
    await writeSaleAudit(req, 'refund', id, 'Wallet refund recovered', {
      return_id: refund.return_id,
      amount: refund.return_amount,
      refund_allocation: refund.refund_allocation,
      recovered: true,
      ...(refund.earlierShift && { earlier_shift: true }),
    });
  }

  /**
   * PHP: returnSales()
   * Process sales return
   */
  async returnSales(req, res) {
    try {
      const userAccess = req.user?.access?.sales?.write;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Refund enforcement (mirrors the void gate). Require a valid manager
      // approval token when this user can't refund on their own; fails open for
      // unconfigured users so existing tills keep working.
      if (!canPos(req.user, 'refund')) {
        const approved = isApprovedFor(
          req.body && req.body.approval_token,
          'refund',
          req.user && req.user._id
        );
        if (!approved) {
          return this.error(res, 'A refund needs manager approval', 403);
        }
      }

      await this.ensureContext(req);

      const data = req.body;
      const SaleModel = this.model || Sale;
      const refundAuditArgs = (refund) => {
        const returnedItems = Array.isArray(refund?.returned_items) ? refund.returned_items : [];
        const refundAmount = auditNumber(refund?.return_amount);
        const refundReason =
          refund?.refund_reason ||
          data.reason ||
          data.sales_description ||
          data.payment_description ||
          '';
        const auditSaleId =
          data.sales_id ||
          data.id ||
          data.sale_id ||
          data.sales_document_id ||
          refund?.sale_id ||
          '';

        return [
          req,
          'refund',
          auditSaleId,
          `Refund processed${refund?.return_id ? ` (${refund.return_id})` : ''}`,
          {
            return_id: refund?.return_id || '',
            ...(req.assistRefundReviewId
              ? {
                  assist_review_id: String(req.assistRefundReviewId),
                  refund_print_id: refund.sale_id,
                }
              : {}),
            amount: refundAmount,
            ...(refund.refund_allocation && { refund_allocation: refund.refund_allocation }),
            reason: refundReason,
            items: returnedItems,
          },
        ];
      };
      const result = await salesService.returnSalesOrder(data, {
        mobileReviewId: req.mobileReviewId,
        tillReturnRequestId: req.tillReturnRequestId,
        walletReview: req.tillWalletReview,
        expectedRefund: req.assistExpectedRefund,
        expectedVersion: req.assistRefundVersion,
        beforeRefund: req.verifyAssistRefund,
        reviewExpires: req.assistRefundExpires,
        SaleModel,
        deviceId: getRequestDeviceId(req),
        recordRefundAudit: (refund, transaction) =>
          recordSaleAudit(...refundAuditArgs(refund), transaction),
      });

      if (result.status === true) {
        await writeSaleAudit(...refundAuditArgs(result.data), result.auditCommitted);

        if (req.assistRefundReviewId) {
          // Keep the native outcome available if the till loses this HTTP response.
          // Both first submission and replay resolve to the same printable refund.
          const db = await BaseModel.getDb();
          await db.collection('assist_refund_reviews').updateOne(
            { _id: req.assistRefundReviewId },
            {
              $set: {
                result: {
                  sale_id: result.data.sale_id,
                  return_id: result.data.return_id,
                  return_amount: result.data.return_amount,
                },
              },
            }
          );
        }
        return this.success(res, result.data, SUCCESS_MESSAGES.RETURN_SALES_UPDATED_SUCCESSFULLY);
      } else {
        return this.error(res, result.message, result.statusCode || 404);
      }
    } catch (error) {
      console.error('Error in returnSales:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: exportSales()
   * Export sales data
   */
  async exportSales(req, res) {
    try {
      const userAccess = req.user?.access?.sales?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      await this.ensureContext(req);

      // Frontend sends JSON.stringify(selectedTableRow) which is an array: ["id1", "id2", "id3"]
      // Express body-parser with application/json parses this into req.body as an array
      let ids;

      if (req.method === 'POST') {
        // Check if body is array FIRST (most common case from frontend)
        if (Array.isArray(req.body)) {
          ids = req.body;
        } else if (req.body?.data) {
          ids = Array.isArray(req.body.data) ? req.body.data : [req.body.data];
        } else if (typeof req.body === 'string') {
          // In case body-parser didn't parse it
          try {
            ids = JSON.parse(req.body);
          } catch (e) {
            ids = req.body;
          }
        } else if (req.body && typeof req.body === 'object') {
          // Body is an object but not array - might be single ID or wrapped format
          const keys = Object.keys(req.body);
          if (keys.length > 0) {
            // Try to extract IDs from object values
            ids = Object.values(req.body);
          } else {
            ids = [];
          }
        } else {
          ids = [];
        }
      } else if (req.method === 'GET' && req.query) {
        // GET: parse from query params
        if (req.query.data) {
          try {
            ids = typeof req.query.data === 'string' ? JSON.parse(req.query.data) : req.query.data;
          } catch (e) {
            ids = req.query.data;
          }
        } else if (req.query.ids) {
          try {
            ids = typeof req.query.ids === 'string' ? JSON.parse(req.query.ids) : req.query.ids;
          } catch (e) {
            ids = req.query.ids;
          }
        }
      }

      if (!ids || (Array.isArray(ids) && ids.length === 0)) {
        return this.error(res, ERROR_MESSAGES.NO_SALES_IDS_FOR_EXPORT, 400);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.exportSalesOrder(ids, { SaleModel });

      if (result.status === true) {
        // Frontend expects an array of objects and generates CSV client-side.
        return this.success(res, result.data, SUCCESS_MESSAGES.SALES_EXPORTED);
      }

      return this.error(res, ERROR_MESSAGES.SALES_EXPORTED_UNSUCCESSFULLY, 404);
    } catch (error) {
      console.error('Error in exportSales:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getDataChanges()
   * Get data changes for synchronization
   */
  async getDataChanges(req, res) {
    try {
      const from = req.query.from || '';
      const SaleModel = this.model || Sale;
      const result = await salesService.getSalesDataChanges(from, { SaleModel });

      if (result.status === true) {
        return this.success(res, result.data, SUCCESS_MESSAGES.CHANGES_RETRIEVED);
      } else {
        return res.status(200).json({
          type: 'error',
          message: ERROR_MESSAGES.NOT_VALID_INPUT,
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in getDataChanges:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getReturnSalesDetails()
   * Get return sales details
   */
  async getReturnSalesDetails(req, res) {
    try {
      const userAccess = req.user?.access?.sales?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      await this.ensureContext(req);

      const salesId = req.query.id;
      const SaleModel = this.model || Sale;
      const result = await salesService.getReturnSalesDetails(salesId, {
        SaleModel,
      });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404);
      }
    } catch (error) {
      console.error('Error in getReturnSalesDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: returnPrintDetails()
   * Get return print details
   */
  async returnPrintDetails(req, res) {
    try {
      if (req.user?.access?.sales?.read !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      await this.ensureContext(req);

      const id = req.query.id;
      const SaleModel = this.model || Sale;
      const result = await salesService.getReturnPrintDetails(id, { SaleModel });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404);
      }
    } catch (error) {
      console.error('Error in returnPrintDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getSalesAjaxList()
   * Get sales list for autocomplete
   */
  async getSalesAjaxList(req, res) {
    try {
      const query = req.query.query || '';
      const SaleModel = this.model || Sale;
      const result = await salesService.getSalesAjaxList(query, { SaleModel });

      if (result.status === true) {
        return res.status(200).json({
          query: query,
          suggestions: result.data,
        });
      } else {
        return this.error(res, ERROR_MESSAGES.SALES_NOT_FOUND_ALT, 404);
      }
    } catch (error) {
      console.error('Error in getSalesAjaxList:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getSaleQtyDetail()
   * Get sale quantity detail
   */
  async getSaleQtyDetail(req, res) {
    try {
      const id = req.query.sale_id;
      if (!id) {
        return this.error(res, ERROR_MESSAGES.SALE_ID_REQUIRED_CAP, 400);
      }

      const userAccess = req.user?.access?.sales?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.getSaleQtyDetail(id, { SaleModel });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, result.message, 404);
      }
    } catch (error) {
      console.error('Error in getSaleQtyDetail:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: ServerStatus()
   * Server status check
   */
  async ServerStatus(req, res) {
    return res.status(200).json({
      type: 'success',
      message: SUCCESS_MESSAGES.SERVER_IS_RUNNING,
      data: true,
    });
  }

  /**
   * PHP: customerSaleDetails()
   * Get customer sale details
   */
  async customerSaleDetails(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page, sort: { _id: 1 } };

      // Legacy frontend sends branch as `branch[]=`; newer code may send `branch` or `branch_id`
      const branchParam =
        req.query.branch ||
        req.query['branch[]'] ||
        req.query.branch_id ||
        req.query['branch_id[]'] ||
        null;

      const branchIds = Array.isArray(branchParam) ? branchParam : branchParam ? [branchParam] : [];

      const data = {
        customer_id: req.query.customer_id,
        branchid: branchIds,
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.customerSaleDetailsPage(data, options, { SaleModel });

      if (result.status === true) {
        // PHP line 2767-2768: Apply MongoIDFilter + MongoDateFilter
        if (result.data?.table?.data?.list) {
          result.data.table.data.list = this.mongoDateFilter(result.data.table.data.list);
        }
        return this.success(res, result.data, result.message);
      } else {
        // Preserve model message when available for easier debugging
        const message = result.message || ERROR_MESSAGES.DETAILS_NOT_FOUND;
        return this.error(res, message, 404);
      }
    } catch (error) {
      console.error('Error in customerSaleDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: customerCategorySaleDetails()
   * Get customer category sale details
   */
  async customerCategorySaleDetails(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page, sort: { _id: 1 } };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        category_id: req.query.category_id,
        branchid: Array.isArray(branches) ? branches : [branches],
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.customerCategorySaleDetailsPage(data, options, {
        SaleModel,
      });

      if (result.status === true) {
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, ERROR_MESSAGES.DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in customerCategorySaleDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: itemSaleDetails()
   * Get item sale details
   */
  async itemSaleDetails(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page, sort: { _id: 1 } };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        item_id: req.query.item_id,
        branchid: Array.isArray(branches) ? branches : [branches],
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.itemSaleDetailsPage(data, options, {
        SaleModel,
      });

      if (result.status === true) {
        // Normalize string_date for frontend Item Details Activities table,
        // similar to categorySaleDetails. Use the stored sale date when
        // available instead of any fallback/current time.
        if (result.data?.table?.data?.list) {
          result.data.table.data.list = result.data.table.data.list.map((sale) => {
            const saleDate = sale.date || sale.updated_date || new Date();
            const dateObj = saleDate instanceof Date ? saleDate : new Date(saleDate);

            const month = String(dateObj.getMonth() + 1).padStart(2, '0');
            const day = String(dateObj.getDate()).padStart(2, '0');
            const year = dateObj.getFullYear();
            let hours = dateObj.getHours();
            const minutes = String(dateObj.getMinutes()).padStart(2, '0');
            const ampm = hours >= 12 ? 'pm' : 'am';
            hours = hours % 12 || 12;

            return {
              ...sale,
              string_date: `${month}/${day}/${year} ${String(hours).padStart(2, '0')}:${minutes} ${ampm}`,
            };
          });
        }
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, ERROR_MESSAGES.DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in itemSaleDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: categorySaleDetails()
   * Get category sale details
   */
  async categorySaleDetails(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page, sort: { _id: 1 } };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        category_id: req.query.category_id,
        branchid: Array.isArray(branches) ? branches : [branches],
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const result = await salesService.categorySaleDetailsPage(data, options, { SaleModel });

      if (result.status === true) {
        // Format the list dates to use stored date instead of current time
        if (result.data?.table?.data?.list) {
          result.data.table.data.list = result.data.table.data.list.map((sale) => {
            const saleDate = sale.date || sale.updated_date || new Date();
            const dateObj = saleDate instanceof Date ? saleDate : new Date(saleDate);

            // Format as MM/DD/YYYY HH:mm am/pm
            const month = String(dateObj.getMonth() + 1).padStart(2, '0');
            const day = String(dateObj.getDate()).padStart(2, '0');
            const year = dateObj.getFullYear();
            let hours = dateObj.getHours();
            const minutes = String(dateObj.getMinutes()).padStart(2, '0');
            const ampm = hours >= 12 ? 'pm' : 'am';
            hours = hours % 12 || 12;

            return {
              ...sale,
              string_date: `${month}/${day}/${year} ${String(hours).padStart(2, '0')}:${minutes} ${ampm}`,
            };
          });
        }

        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, ERROR_MESSAGES.DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in categorySaleDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: userSalesDetails()
   * Get user sales details
   */
  async userSalesDetails(req, res) {
    try {
      // PHP lines 2839-2843: Parse limit, page, and data
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = {
        limit,
        page,
        license: req.user.license,
      };

      // Ensure branch is an array - handle both branch[] and branch formats
      let branchArray = [];

      // Check for branch[] format (e.g., branch[]=id1&branch[]=id2)
      if (req.query['branch[]']) {
        branchArray = Array.isArray(req.query['branch[]'])
          ? req.query['branch[]']
          : [req.query['branch[]']];
      }
      // Check for branch format (e.g., branch=id1 or branch=id1,id2)
      else if (req.query.branch) {
        branchArray = Array.isArray(req.query.branch) ? req.query.branch : [req.query.branch];
      }

      const data = {
        user_id: req.query.user_id,
        branchid: branchArray,
      };

      // PHP line 2844-2845: Check permission
      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // PHP line 2846: Call model method
      const SaleModel = this.model || Sale;
      const result = await salesService.userSalesDetailsPage(data, options, { SaleModel });

      // PHP lines 2847-2850: Apply filters and return success
      if (result.status === true) {
        // PHP line 2848: Apply MongoIDFilter
        if (result.data?.table?.data?.list) {
          result.data.table.data.list = this.mongoIDFilter(result.data.table.data.list);
          // PHP line 2849: Apply MongoDateFilter
          result.data.table.data.list = this.mongoDateFilter(result.data.table.data.list);
        }
        return this.success(res, result.data, result.message, 200);
      } else {
        // PHP line 2852: Return error
        return this.error(res, ERROR_MESSAGES.DETAILS_NOT_FOUND, 404, result.data);
      }
    } catch (error) {
      console.error('Error in userSalesDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: pendingProductDetails()
   * Get pending product details
   */
  async pendingProductDetails(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        sales_id: req.query.sales_id,
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.pendingProductReportPage(data, options, { SaleModel });

      if (response.status === true) {
        const { status: _ignoredStatus, ...payload } = response;
        return this.success(res, payload, SUCCESS_MESSAGES.GET_SUCCESSFULLY, 200);
      } else {
        return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in pendingProductDetails:', error);
      return this.error(res, error.message, 500);
    }
  }
  async gstOneReportTable(req, res) {
    try {
      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Prefer context prepared by middleware; fall back to legacy inline logic
      let data = req.gstOneReportParams?.data;

      if (!data) {
        // Get branch_id from session (selectedBranchId or branch_id)
        let branchId = req.session?.selectedBranchId || req.session?.branch_id;
        if (!branchId && req.user?.branch_access && req.user.branch_access.length > 0) {
          branchId = req.user.branch_access[0].branch_id;
        }

        // Get branch details for branch_state via service helper
        let branchState = '';
        if (branchId) {
          const branch = await salesService.getBranchById(branchId);
          if (branch) {
            branchState = branch.store_state || branch.state || '';
          }
        }

        data = {
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
          branch_id: branchId,
          license: req.user?.license,
          branch_state: branchState,
        };
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.gstOneReportPage(data, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
      } else {
        return this.error(res, response.message || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in gstOneReportTable:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: gstThreeReportTable()
   * Get GST-3 report
   */
  async gstThreeReportTable(req, res) {
    try {
      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Prefer context prepared by middleware; fall back to session-based logic
      let data = req.gstThreeReportParams?.data;

      if (!data) {
        data = {
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
          branch_id: req.session?.branch_id,
          license: req.user?.license,
          branch_state: req.session?.branch_state,
        };
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.gstThreeReportPage(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
      } else {
        return this.error(res, ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in gstThreeReportTable:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * The Tax Payable view (PURCHASE_TAX_PLAN P4): months of output vs input
   * tax and the net owed per head, credits applied in the statutory order.
   */
  async taxPayable(req, res) {
    try {
      if (req.user?.access?.report?.read !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const data = {
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
        branch_id: req.session?.branch_id,
        license: req.user?.license,
      };
      const response = await salesService.taxPayablePage(data);
      if (response.status === true) {
        return this.success(res, response.data, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
      }
      return this.error(res, response.message || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
    } catch (error) {
      console.error('Error in taxPayable:', error);
      return this.error(res, error.message, 500);
    }
  }

  /* The purchase register beneath it - the accountant's working paper. */
  async taxPayableRegister(req, res) {
    try {
      if (req.user?.access?.report?.read !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }
      const data = {
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
        branch_id: req.session?.branch_id,
        license: req.user?.license,
      };
      const response = await salesService.taxPayableRegisterPage(data);
      if (response.status === true) {
        return this.success(res, response.data, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
      }
      return this.error(res, response.message || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
    } catch (error) {
      console.error('Error in taxPayableRegister:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: gstOneReportTableJson()
   * Get GST-1 report as JSON
   */
  async gstOneReportTableJson(req, res) {
    try {
      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Prefer context prepared by middleware; fall back to legacy inline logic
      let data = req.gstOneReportParams?.data;

      if (!data) {
        // Get branch_id from session (selectedBranchId or branch_id)
        let branchId = req.session?.selectedBranchId || req.session?.branch_id;
        if (!branchId && req.user?.branch_access && req.user.branch_access.length > 0) {
          branchId = req.user.branch_access[0].branch_id;
        }

        data = {
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
          branch_id: branchId,
          license: req.user?.license,
        };
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.gstOneReportPageJson(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, SUCCESS_MESSAGES.GET_SUCCESSFULLY);
      } else {
        return this.error(res, response.message || ERROR_MESSAGES.SALES_DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in gstOneReportTableJson:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: dailySalesMail()
   * Send daily sales report email
   */
  async dailySalesMail(req, res) {
    try {
      const input = req.body;

      // Validate email
      if (
        !input.email ||
        !(typeof input.email === 'string' && require('validator').isEmail(input.email))
      ) {
        return this.error(res, ERROR_MESSAGES.VALID_EMAIL_REQUIRED, 400);
      }

      // Standard check - the raw read lacked the owner-class bypass.
      if (!this.checkPermission('report', 'read', req.user)) {
        return this.error(res, 'Unauthorized', 403);
      }

      if (!input.data || typeof input.data !== 'object') {
        return this.error(res, ERROR_MESSAGES.MISSING_REPORT_PAYLOAD_DATA, 400);
      }

      const SaleModel = this.model || Sale;
      const resolvedBranch = await shopTransportOf(req);
      const response = await salesService.sendDailySalesMail(input, {
        SaleModel,
        shopTransport: resolvedBranch,
      });

      if (response.status) {
        return this.success(res, response.data, response.message || 'Mail sent');
      } else {
        // 503 with the real reason - a mail-config gap is not a gateway fault.
        return this.error(res, response.message || 'Email is not configured on this server', 503);
      }
    } catch (error) {
      console.error('Error in dailySalesMail:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: salesPaymentClose()
   * Close sales payment
   */
  async salesPaymentClose(req, res) {
    try {
      const userAccess = req.user?.access?.customer?.write;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Add context to request body
      const dataWithContext = {
        ...req.body,
        license: req.tenantContext?.licenseId || req.user?.license,
        branch_id: req.tenantContext?.branchId || req.user?.branch_id,
        loggedUserName: req.user?.name,
        loggedUserId: req.user?._id,
      };

      const SaleModel = this.model || Sale;
      const response = await salesService.salesPaymentCloseModel(dataWithContext, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }

      /*
       * A CONFLICT IS NOT A MISSING ORDER.
       *
       * Somebody else saved this order while the caller was looking at it.
       * The order is there, the caller is welcome, and the request is simply
       * out of date - which is 409, not 404. The client keys on the status
       * rather than on the spelling of a message, so this stays true when
       * somebody rewords it.
       */
      if (response.message === 'WALLET_UNIT_CONFLICT') {
        return res.status(409).json({
          type: 'error',
          code: response.message,
          message: 'Check the currency of the wallet and the outlet before continuing.',
          data: null,
        });
      }
      if (response.message === 'WALLET_CURRENCY_CHANGED') {
        return res.status(409).json({
          type: 'error',
          code: response.message,
          message: 'Check the receipt currency and decimal places in Sales history.',
          data: null,
        });
      }
      if (response.message === 'WALLET_FUNDS_CHANGED') {
        return res.status(409).json({
          type: 'error',
          code: response.message,
          message: 'Not enough wallet balance.',
          data: null,
        });
      }
      if (response.message === 'WALLET_HISTORY_MISMATCH') {
        return res.status(409).json({
          type: 'error',
          code: response.message,
          message:
            'Wallet history differs between tills. Check the original till before trying again.',
          data: null,
        });
      }
      if (response.message === 'order_changed') {
        return this.error(res, response.message, 409);
      }

      return this.error(res, response.message, 404);
    } catch (error) {
      console.error('Error in salesPaymentClose:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: qrCodeClose()
   * Close QR code payment
   */
  async qrCodeClose(req, res) {
    try {
      const id = req.query.id;
      const userAccess = req.user?.access?.sales?.write;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Set BaseModel context for branch and license
      const branchId = resolveBranchId(req.user, req.session) || BaseModel.currentBranch;
      const license = req.user?.license || req.user?.licenseId;

      if (branchId) {
        BaseModel.currentBranch =
          branchId instanceof mongoose.Types.ObjectId
            ? branchId
            : new mongoose.Types.ObjectId(branchId);
      }
      if (license) {
        BaseModel.license =
          license instanceof mongoose.Types.ObjectId
            ? license
            : new mongoose.Types.ObjectId(license);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.qrCodeCloseModel(id, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in qrCodeClose:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: qrSalePayementUpdate()
   * Update QR sale payment
   */
  async qrSalePayementUpdate(req, res) {
    try {
      const id = req.query.paymentid;
      const saleid = req.query.salesid;
      const userAccess = req.user?.access?.sales?.write;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.qrSalePayementUpdateModel(id, saleid, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in qrSalePayementUpdate:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: generateQrCode()
   * Generate QR code for payment
   */
  async generateQrCode(req, res) {
    try {
      const amount = req.query.amount;
      const userAccess = req.user?.access?.sales?.write;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      // Set BaseModel context for branch and license
      const branchId = resolveBranchId(req.user, req.session) || BaseModel.currentBranch;
      const license = req.user?.license || req.user?.licenseId;

      console.log('Controller - Resolved branchId:', branchId);
      console.log('Controller - req.user.branch_id:', req.user?.branch_id);
      console.log('Controller - req.session.selectedBranchId:', req.session?.selectedBranchId);

      if (branchId) {
        BaseModel.currentBranch =
          branchId instanceof mongoose.Types.ObjectId
            ? branchId
            : new mongoose.Types.ObjectId(branchId);
      }
      if (license) {
        BaseModel.license =
          license instanceof mongoose.Types.ObjectId
            ? license
            : new mongoose.Types.ObjectId(license);
      }

      console.log('Controller - Set BaseModel.currentBranch to:', BaseModel.currentBranch);

      const SaleModel = this.model || Sale;
      const response = await salesService.generateQrCodeModel(amount, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in generateQrCode:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getQrStatus()
   * Get QR code status
   */
  async getQrStatus(req, res) {
    try {
      const id = req.query.id;
      const userAccess = req.user?.access?.sales?.write;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.getQrStatusModel(id, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in getQrStatus:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kioskOrder()
   * Process kiosk order
   */
  /**
   * What this shop owes its venues and its aggregators.
   *
   * One report for both, because a shop can owe both on the same day and the
   * question it is answering - "what is going out of this month's takings" -
   * has one answer, not two.
   */
  async commissionReport(req, res) {
    try {
      /* The prepared params, not the raw query: the middleware turns
         "branch[]" into a real array and normalises the dates, and every
         other report on this controller reads it the same way. */
      const params =
        (req.branchPaginatedReportParams && req.branchPaginatedReportParams.data) || {};
      const response = await salesService.commissionReport(params);
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }
      return this.error(res, response.message, 400);
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  /**
   * The orders waiting for somebody to say yes.
   *
   * A shop in manual mode holds every incoming online order until a person
   * accepts it. The kitchen has not been told, so no ticket printed and the
   * sales list is not where anybody would think to look - this queue is the
   * only place those orders exist on a screen.
   */
  /*
   * Somebody is on their way to that table.
   *
   * There is nothing to refuse - a table wants a person, and the only answer
   * is that one is coming - so this marks the call seen rather than asking for
   * a decision. Same shape as acknowledging an order the customer already
   * cancelled: one button, and it says what it does.
   */
  async seeWaiterCall(req, res) {
    try {
      await this.ensureContext(req);
      const result = await salesService.seeWaiterCall({
        branchId: this.model.branchId,
        callId: req.params.id,
      });
      if (result && result.status) return this.success(res, result.data, result.message);
      return this.error(res, result?.message || 'Could not answer the call', 404);
    } catch (error) {
      console.error('Error in seeWaiterCall:', error);
      return this.error(res, error.message, 500);
    }
  }

  async pendingOnlineOrders(req, res) {
    try {
      const response = await salesService.pendingOnlineOrders({
        branchId: req.query.branch_id || req.query.branchid,
      });
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }
      return this.error(res, response.message, 400);
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  /**
   * The calls still wanting somebody, for the till asking on its own behalf.
   *
   * A call that arrived by sync never took the insert path that raises the
   * alarm, and the agent's pull line carries a count, not ids. The till reads
   * this after a pull and rings each call_id until "seen" resolves it. No
   * branch in the query means every branch this installation serves.
   */
  async openWaiterCalls(req, res) {
    try {
      const calls = await salesService.openWaiterCalls({
        branchId: req.query.branch_id || req.query.branchid,
      });
      return this.success(res, calls, 'ok');
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  /** Accepting or turning away one of them. */
  async decideOnOrder(req, res) {
    try {
      const response = await salesService.decideOnOrder({
        saleId: req.params.id,
        decision: req.body && req.body.decision,
        reason: req.body && req.body.reason,
      });
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }
      /*
       * 409, not 404. An order that is already accepted still exists; somebody
       * else got there first, which the screen needs to say out loud rather
       * than showing "not found" for an order plainly on the list.
       */
      return this.error(res, response.message, response.data ? 409 : 404);
    } catch (error) {
      return this.error(res, error.message, 500);
    }
  }

  /**
   * An order from a waiter's phone - the captain app.
   *
   * The branch comes from the body, as it always has, and is honoured only
   * because the route in front of this has already established that the caller
   * works for the shop. `POST /online-ordering/:storeId/orders` takes the same
   * order from a customer and puts the store address in the path instead;
   * underneath, both are this one function, so the idempotency key a queued
   * handset replays is honoured either way.
   */
  async qrOrder(req, res) {
    try {
      if (req.user && req.body?.customer_id) {
        const { canChooseOrderCustomer } = require('../utils/access-resolver');
        if (!canChooseOrderCustomer(req.user))
          return this.error(res, 'Customer read permission is required.', 403);
        if (
          !req.tenantContext?.branchId ||
          String(req.body.branch) !== String(req.tenantContext.branchId)
        )
          return this.error(res, 'Choose your current branch.', 403);
      }
      const SaleModel = this.model || Sale;
      /*
       * A SIGNED-IN USER HERE IS A CAPTAIN HANDSET, not a customer.
       *
       * This route sits behind protectOrKioskKey: either a signed-in member of
       * staff, or the shop's own equipment presenting a key. The customer's
       * storefront posts to /online-ordering/:storeId/orders and is anonymous.
       *
       * Without this every order placed by a waiter was recorded - and, once
       * the source began printing, announced on the kitchen ticket - as having
       * come from the customer's own phone.
       *
       * From the request. A body cannot claim to be staff.
       */
      /*
       * WHERE THE ORDER CAME FROM, kept with the order.
       *
       * Owner: "every order should have some details. example what mobile,
       * user agent, ip address, mobile type or user account whatever
       * infromation app can know do it."
       *
       * An order that goes wrong - a duplicate, a wrong table, a price nobody
       * recognises - is a question about WHICH phone and WHOSE hands, and
       * until now a table order answered neither. The customer storefront has
       * collected this since it was built; this door, the one every handset
       * uses, collected nothing.
       *
       * The address and the user agent are read from the REQUEST, never from
       * the body: a phone describes its own hardware, but it does not get to
       * name its own address. Anything the body claims about those two is
       * overruled here, and everything else is whitelisted and cut to length
       * further down in _clientFacts.
       *
       * WHO, as well as what. A handset signs in, so the sale can carry the
       * name the shop knows them by rather than a device id nobody can look
       * up. Taken from the session, not from the body, for the same reason.
       */
      const client = {
        ...(req.body && typeof req.body.client === 'object' ? req.body.client : {}),
        ip: clientIp(req),
        user_agent: req.get('User-Agent') || '',
        referrer: req.get('Referer') || '',
        ...(req.user
          ? {
              staff_id: String(req.user._id || req.user.id || ''),
              staff_name: String(req.user.name || req.user.username || ''),
            }
          : {}),
      };

      let paperOrder = null;
      if (req.body?.paper_order_id) {
        const { context, fail, allowed } = require('../utils/branch-access');
        if (!req.user || !allowed(req.user, 'sales')) fail('Order access is required.', 403);
        const c = await context(req);
        if (String(req.body.branch) !== String(c.branchId))
          fail('Choose your current branch.', 403);
        paperOrder = await require('../services/paper-order').reference(
          req.db,
          c,
          req.body.paper_order_id,
          req.body.idempotencyKey,
          req.user?._id
        );
      }
      const response = await salesService.createOnlineOrder(
        { ...req.body, client },
        {
          SaleModel,
          staffOrder: Boolean(req.user),
          paperOrder,
          // qrOrder is guarded by optionalProtect + protectOrKioskKey.
          // Never derive payment/discount authority from request-body fields.
          trustedCheckout: true,
        }
      );

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }
      return this.error(
        res,
        response.message,
        response.data?.state ? 422 : 404,
        response.data || null
      );
    } catch (error) {
      console.error('Error in qrOrder:', error);
      return this.error(res, error.message, 500);
    }
  }

  async kioskOrder(req, res) {
    try {
      const SaleModel = this.model || Sale;
      const response = await salesService.kioskOrderModel(req.body, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in kioskOrder:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: generateRazorPayQrCodekiosk()
   * Generate RazorPay QR for kiosk
   */
  async generateRazorPayQrCodekiosk(req, res) {
    try {
      const data = {
        branchId: req.body.branchId,
        amount: req.body.amount,
        number: req.body.number,
      };

      const SaleModel = this.model || Sale;
      const response = await salesService.generateRazorPayQrCodekioskModel(data, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in generateRazorPayQrCodekiosk:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getRazorPayQrStatus()
   * Get RazorPay QR status
   */
  async getRazorPayQrStatus(req, res) {
    try {
      const data = {
        branchId: req.body.branchId,
        qr_code_id: req.body.qr_code_id,
      };

      const SaleModel = this.model || Sale;
      const response = await salesService.getRazorPayQrStatusModel(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in getRazorPayQrStatus:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: razorPayQrCodeClose()
   * Close RazorPay QR code
   */
  async razorPayQrCodeClose(req, res) {
    try {
      const data = {
        branchId: req.body.branchId,
        qr_code_id: req.body.qr_code_id,
      };

      const SaleModel = this.model || Sale;
      const response = await salesService.razorPayQrCodeCloseModel(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in razorPayQrCodeClose:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: phonepeQr()
   * Generate PhonePe QR
   */
  async phonepeQr(req, res) {
    try {
      const SaleModel = this.model || Sale;
      const response = await salesService.phonepeQrModel({ SaleModel });

      if (response.status === 'success') {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in phonepeQr:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: phonepeQrStatus()
   * Get PhonePe QR status
   */
  async phonepeQrStatus(req, res) {
    try {
      const SaleModel = this.model || Sale;
      const response = await salesService.phonepeQrStatusModel({ SaleModel });

      if (response.status === 'success') {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 400);
      }
    } catch (error) {
      console.error('Error in phonepeQrStatus:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: createRazorPayMobile()
   * Create RazorPay for mobile
   */
  async createRazorPayMobile(req, res) {
    try {
      const data = {
        branchId: req.body.branchId,
        amount: req.body.amount,
        number: req.body.number,
      };

      const SaleModel = this.model || Sale;
      const response = await salesService.createRazorPayMobileModel(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in createRazorPayMobile:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: fetchRazorPayQrStatusMobile()
   * Fetch RazorPay QR status for mobile
   */
  async fetchRazorPayQrStatusMobile(req, res) {
    try {
      const data = {
        branchId: req.body.branchId,
        qr_code_id: req.body.qr_code_id,
      };

      const SaleModel = this.model || Sale;
      const response = await salesService.fetchRazorPayQrStatusMobileModel(data, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in fetchRazorPayQrStatusMobile:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: fetchLastSale()
   * Fetch last sale for kiosk
   */
  async fetchLastSale(req, res) {
    try {
      const SaleModel = this.model || Sale;
      const response = await salesService.fetchLastSaleModel(req.body.branchId, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in fetchLastSale:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kitchenPrint()
   * Kitchen print for kiosk
   */
  async kitchenPrint(req, res) {
    try {
      const SaleModel = this.model || Sale;
      const response = await salesService.kitchenPrintModel(req.body.branchId, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in kitchenPrint:', error);
      return this.error(res, error.message, 500);
    }
  }

  /*
   * WHAT THE KITCHEN IS COOKING, for the screen on the wall.
   *
   * `setTickets` in src/kitchen-screen.js is the only way anything reaches
   * those screens, and it was called from nowhere - so a screen opened on a
   * wall showed an empty list for ever, while setup mode filled itself with
   * samples and looked perfect. This is what feeds it.
   */
  async kitchenDeliveryReport(req, res) {
    try {
      return this.success(
        res,
        await require('../services/kitchen-delivery').report(req),
        'Received'
      );
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }
  async kitchenDisplayReport(req, res) {
    try {
      return this.success(
        res,
        await require('../services/kitchen-delivery').displayReport(req),
        'Received'
      );
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }
  async kitchenDeliveryStatus(req, res) {
    try {
      return this.success(
        res,
        await require('../services/kitchen-delivery').status(req),
        'Delivery status'
      );
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }
  async handoverStaff(req, res) {
    try {
      return this.success(res, await require('../services/captain-service').staff(req), 'Staff');
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }
  async orderCustomer(req, res) {
    try {
      return this.success(
        res,
        await require('../services/captain-service').customer(req),
        'Customer saved'
      );
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }
  async handoverOrder(req, res) {
    try {
      return this.success(
        res,
        await require('../services/captain-service').handover(req),
        'Order handed over'
      );
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }
  async fireKitchenItems(req, res) {
    try {
      return this.success(
        res,
        await require('../services/captain-service').fire(req),
        'Course sent to kitchen'
      );
    } catch (error) {
      return this.error(res, error.message, error.status || 500);
    }
  }

  async serveKitchenItems(req, res) {
    try {
      const out = await require('../repositories/sale.repository').serveKitchenItems({
        saleId: req.body.saleId,
        branchId: req.body.branchId,
        items: req.body.items,
        all: req.body.all === true,
        actor: req.user?.id || req.user?._id || 'Captain',
      });
      return out.status
        ? this.success(res, out.data, out.message)
        : this.error(res, out.message, 409);
    } catch (error) {
      console.error('Error marking items served:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  async kitchenScreenWording(req, res) {
    try {
      const data = await require('../repositories/sale.repository').kitchenScreenWording(
        req.body.branchId
      );
      res.set('Cache-Control', 'no-store');
      return this.success(res, data, 'success');
    } catch (error) {
      return this.error(
        res,
        error.status ? error.message : 'Kitchen wording unavailable.',
        error.status || 500
      );
    }
  }

  async kitchenScreenTickets(req, res) {
    try {
      const salesRepository = require('../repositories/sale.repository');
      const out = await salesRepository.kitchenScreenTickets(req.body.branchId, {
        limit: Number(req.body.limit) || 40,
      });
      if (out.status !== true) {
        return this.error(res, out.message || ERROR_MESSAGES.SOMETHING_WENT_WRONG, 400);
      }
      return this.success(res, out.data, 'success');
    } catch (error) {
      console.error('Error in kitchenScreenTickets:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /**
   * PHP: multiKitchenPrint()
   * Multi-printer KOT polling - returns pending print_jobs per sale
   */
  /*
   * A WAITER ASKS FOR THE BILL.
   *
   * This is the only half of billing a handset is trusted with. It says "the
   * guest on table four would like the bill", and the counter prints it. It
   * cannot say the bill was paid - the person taking the order must not be the
   * person declaring the money received.
   */
  async requestBillPrint(req, res) {
    try {
      const table = req.body.table_number || req.body.tableNumber || '';
      const askedBy = req.body.asked_by || req.body.askedBy || '';
      /*
       * How many copies the handset is asking for. A shop that keeps a copy of
       * every bill sets it on the phone the floor manager carries, rather than
       * on a settings page they may not have access to. Clamped underneath,
       * and the shop's own setting answers when a request says nothing.
       */
      const copies = req.body.copies || req.body.bill_copies;
      const response = await salesService.requestBillPrint(req.body.branchId, table, askedBy, {
        copies,
        saleId: req.body.saleId,
      });

      if (response.status !== true) {
        /* Not an error the app should shout about: most often the table has
           already been billed or was never open. */
        return this.success(res, response.data || null, response.message);
      }
      return this.success(res, response.data, response.message);
    } catch (error) {
      console.error('Error in requestBillPrint:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /*
   * THE PRINT QUEUE, as a till sees it.
   *
   * Two calls: take whatever is waiting for me, and say what happened to it.
   * Identical whether the till is asking its own localhost API or the shop's
   * cloud one - which is the entire point of the queue existing.
   */
  /**
   * A till asking "anything for me?".
   *
   * Two things beyond the claim itself, both of them about the cloud case:
   *
   * THE ANSWER CARRIES THE PACE. Owner: "should not give so much load to cloud
   * also... polling should happen only when app connected and logged in
   * corrently acitve." The till cannot know whether a waiter has the app open;
   * this side can. So the server tells it when to come back - five seconds
   * while somebody is working the floor, a minute when nobody is - and the
   * whole estate can be re-paced by editing helpers/print-pace.js, with no new
   * desktop build for anybody.
   *
   * AND A CLAIM MAY BE HELD OPEN. When the floor IS active and there is
   * nothing to hand over yet, the request waits up to twenty seconds for one
   * rather than answering empty. That is FEWER requests than a five second
   * poll and the bill comes out the moment it is asked for instead of on the
   * next tick. A shop with nobody working is answered at once and told to come
   * back in a minute, so an empty restaurant costs one request a minute.
   */
  async claimPrintJobs(req, res) {
    try {
      const { claimPrintJobs } = require('../repositories/print-job.repository');
      const { pacingFor, waitForJob, worthHolding } = require('../helpers/print-pace');

      const ask = {
        branchId: req.body.branchId,
        tillId: req.body.tillId || req.body.till_id || '',
        kind: req.body.kind || 'bill',
        limit: req.body.limit,
      };

      let out = await claimPrintJobs(ask);
      if (out.status !== true) {
        return this.error(res, out.message || ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
      }

      /*
       * HOLD, BUT ONLY WHEN SOMEBODY IS WORKING.
       *
       * An idle shop is answered immediately and told to come back in a
       * minute: holding a socket open for a restaurant that is closed is the
       * waste the owner is objecting to. A shop with a waiter on the floor is
       * held, because that is the one case where a bill might arrive in the
       * next few seconds and waiting for it beats asking again for it.
       */
      const waitAsked = req.body.wait === true || req.body.wait === 'true';
      if (waitAsked && !(out.data || []).length && worthHolding(ask.branchId)) {
        const arrived = await waitForJob(ask.branchId);
        if (arrived) out = await claimPrintJobs(ask);
      }

      const jobs = this.mongoDateFilter(this.mongoIDFilter(out.data || []));
      return this.success(res, { jobs, poll: pacingFor(ask.branchId, jobs.length) }, 'success');
    } catch (error) {
      console.error('Error in claimPrintJobs:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  async finishPrintJob(req, res) {
    try {
      const { finishPrintJob } = require('../repositories/print-job.repository');
      const out = await finishPrintJob(req.body.id || req.body.jobId, {
        ok: req.body.ok !== false,
        error: req.body.error || '',
      });
      if (out.status !== true) {
        return this.error(res, out.message || ERROR_MESSAGES.SOMETHING_WENT_WRONG, 400);
      }
      return this.success(res, out.data, 'success');
    } catch (error) {
      console.error('Error in finishPrintJob:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /*
   * THE BILLS THAT NEVER CAME OUT, and the only screen that can say so.
   *
   * A job whose till took it and never reported back, or that failed its
   * attempts, is moved to `needs_attention` - "where a person decides", as the
   * queue's own comment puts it. There was no way for a person to decide:
   * `jobsNeedingAttention` and `resolveAttention` were written, exported, and
   * reachable from nowhere at all. So a bill a guest was waiting for sat in a
   * status nobody could read, and the counter's only clue was paper that never
   * arrived.
   *
   * Behind the same door the till already uses, because it is the till's own
   * Hardware Manager that shows it and the till already holds that key.
   */
  async printJobsNeedingAttention(req, res) {
    try {
      const { jobsNeedingAttention } = require('../repositories/print-job.repository');
      const out = await jobsNeedingAttention({
        branchId: req.body.branchId || req.query.branchId,
        limit: Number(req.body.limit) || 20,
      });
      if (out.status !== true) {
        return this.error(res, out.message || ERROR_MESSAGES.SOMETHING_WENT_WRONG, 400);
      }
      /* Only what a person needs to decide: what it was, when, and why it is
         here. Never the payload - that is a whole bill, and this is a list. */
      const rows = (out.data || []).map((job) => ({
        id: String(job._id),
        label: String(job.label || ''),
        kind: String(job.kind || ''),
        at: job.created_at || null,
        attempts: Number(job.attempts) || 0,
        why: String(job.last_error || ''),
      }));
      return this.success(res, rows, 'success');
    } catch (error) {
      console.error('Error in printJobsNeedingAttention:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /**
   * A person answering "did this print?".
   *
   * `printed: true` closes it. Anything else puts it back on the queue, which
   * is the only kind of retry this design allows: a deliberate one, by
   * somebody who has looked at the printer and knows what came out of it.
   */
  async resolvePrintJob(req, res) {
    try {
      const { resolveAttention } = require('../repositories/print-job.repository');
      const out = await resolveAttention(req.body.id || req.body.jobId, {
        printed: req.body.printed === true || req.body.printed === 'true',
        by: req.body.by || '',
      });
      if (out.status !== true) {
        return this.error(res, out.message || ERROR_MESSAGES.SOMETHING_WENT_WRONG, 400);
      }
      return this.success(res, out.data, out.message || 'success');
    } catch (error) {
      console.error('Error in resolvePrintJob:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /*
   * WHAT THE SHADOW QUEUE HAS BEEN SEEING.
   *
   * The kitchen still prints through the old path. Beside it, the queue
   * records what IT believes should print and prints nothing, so the two can
   * be compared before anything is cut over - the first step of the rollout
   * rule for this area: "shadow, one shop, widen, remove the old path".
   *
   * `disagreements()` could answer that from the day it was written and
   * NOTHING EVER CALLED IT. The shadow ran, recorded faithfully, and its
   * answer went into a collection with no door on it, so the cutover it exists
   * to justify could never be justified. This is the door.
   *
   * Read-only, and it prints nothing: every row it counts has a status no till
   * will ever claim.
   */
  async kitchenQueueShadow(req, res) {
    try {
      const shadow = require('../repositories/kot-shadow.repository');
      const days = Math.max(1, Math.min(30, Number(req.body.days) || 7));
      const out = await shadow.summary({
        branchId: req.body.branchId,
        sinceMs: days * 24 * 60 * 60 * 1000,
      });
      return this.success(res, { ...out.data, days }, 'success');
    } catch (error) {
      console.error('Error in kitchenQueueShadow:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /** What the till still owes the counter, read by the till itself. */
  async pendingBillPrints(req, res) {
    try {
      const response = await salesService.pendingBillPrints(req.body.branchId);
      if (response.status !== true) {
        return this.error(res, response.message || ERROR_MESSAGES.DETAILS_NOT_FOUND, 404);
      }
      const list = this.mongoDateFilter(this.mongoIDFilter(response.data || []));
      return this.success(res, list, response.message);
    } catch (error) {
      console.error('Error in pendingBillPrints:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  /** The till reporting that the paper came out. */
  async markBillPrinted(req, res) {
    try {
      const response = await salesService.markBillPrinted(req.body.saleIds || req.body.sale_ids);
      if (response.status !== true) {
        return this.error(res, response.message || ERROR_MESSAGES.SOMETHING_WENT_WRONG, 400);
      }
      return this.success(res, response.data, response.message);
    } catch (error) {
      console.error('Error in markBillPrinted:', error);
      return this.error(res, ERROR_MESSAGES.SOMETHING_WENT_WRONG, 500);
    }
  }

  async multiKitchenPrint(req, res) {
    try {
      /* Which till is asking, so two of them in one shop are never handed the
         same ticket. Absent on older builds, and absent means exactly the
         behaviour those builds have always had. */
      const response = await salesService.multiKitchenPrintModel(req.body.branchId, {
        tillId: req.body.tillId || '',
      });
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in multiKitchenPrint:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Mark KOT orders as printed and update last_printed_change_index
   */
  async markKitchenPrinted(req, res) {
    try {
      const { saleIds = [], printedIndexes = {} } = req.body;
      /* The names the till used for what it printed. Absent from older builds,
         which is handled rather than assumed - see kot-shadow.repository. */
      const printedKeys = Array.isArray(req.body.printedKeys) ? req.body.printedKeys : [];
      const response = await salesService.markKitchenPrintedModel(
        saleIds,
        printedIndexes,
        printedKeys
      );
      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 400);
      }
    } catch (error) {
      console.error('Error in markKitchenPrinted:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getNewSale()
   * Get new sale
   */
  async getNewSale(req, res) {
    try {
      // The standard check carries the owner-class bypass the raw access
      // read lacked - super admins 403d here on the unpaid path.
      if (!this.checkPermission('sales', 'write', req.user)) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.getNewSaleModel({ SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, SUCCESS_MESSAGES.RECENT_SALE_RETRIEVED);
      } else {
        return this.error(res, ERROR_MESSAGES.RECENT_SALE_NOT_RETRIEVED, 404);
      }
    } catch (error) {
      console.error('Error in getNewSale:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getOrderHistory()
   * Get order history for table orders
   */
  /**
   * WHAT THIS WAITER HAS SOLD TODAY.
   *
   * Owner: "total sales today current user done or some dashboard you can
   * give. but no on the first page. seperate page."
   *
   * WHOSE FIGURES THESE ARE IS NOT A FIELD IN THE BODY. It is read off the
   * token, so a handset cannot ask for the manager's day by typing a
   * different id, and nothing has to trust a phone about it. The only things
   * the caller chooses are which branch and which day.
   *
   * A day is the phone's day, not the server's: a waiter finishing at one in
   * the morning is still working Tuesday, and the phone is the thing standing
   * in the shop. It is bounded to a date string so a bad one reads as today
   * rather than as an error in the middle of service.
   */
  async myDay(req, res) {
    try {
      const who = req.user && (req.user._id || req.user.id);
      if (!who) {
        return this.error(res, 'Sign in to see your own sales', 401);
      }

      const branchId = req.body.branch_id || '';
      /*
       * SHAPED RIGHT IS NOT THE SAME AS REAL. "2026-13-45" passes the pattern
       * and makes an Invalid Date, which then formats as NaN-NaN-NaN and puts
       * that on a waiter's screen. Both are checked.
       */
      const asked = String(req.body.day || '').slice(0, 10);
      let day = new Date();
      if (/^\d{4}-\d{2}-\d{2}$/.test(asked)) {
        const tried = new Date(asked + 'T00:00:00');
        if (!Number.isNaN(tried.getTime())) day = tried;
      }

      const SaleModel = this.model || Sale;
      const said = await salesService.myDayModel(branchId, String(who), day, { SaleModel });

      /*
       * THE DAY IS SAID BACK IN LOCAL PARTS, not through toISOString.
       *
       * toISOString converts to UTC, so midnight on the 17th in a shop running
       * at +05:30 comes back as the 16th, and every waiter's day would read as
       * yesterday's. A test caught this before it was ever seen; the shops
       * this runs in are all east of UTC.
       */
      const stamp = [
        day.getFullYear(),
        String(day.getMonth() + 1).padStart(2, '0'),
        String(day.getDate()).padStart(2, '0'),
      ].join('-');

      return this.success(
        res,
        {
          ...said,
          user_name: req.user.username || req.user.email || req.user.name || '',
          day: stamp,
        },
        said.orders ? 'Your day' : 'Nothing sold yet today',
        200
      );
    } catch (error) {
      console.error('Error in SalesController.myDay:', error);
      return this.error(res, 'Could not read your sales', 500);
    }
  }

  async getOrderHistory(req, res) {
    try {
      const branchId = req.body.branch_id;
      const userId = req.body.user_id;
      const limit = req.body.limit || 50;
      const page = req.body.page || 1;
      const status = req.body.status;

      if (!branchId) {
        return this.error(res, ERROR_MESSAGES.BRANCH_ID_REQUIRED, 400);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.getOrderHistoryModel(
        branchId,
        limit,
        page,
        status,
        userId,
        { SaleModel }
      );

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in getOrderHistory:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: updateOrder()
   * Update order items
   */
  async updateOrder(req, res) {
    try {
      const editPolicy = await require('../services/captain-edit-policy').authorize(req);
      const orderId = req.body.order_id;
      const items = req.body.items || [];
      const totalAmount = req.body.total_amount || 0;
      const status = req.body.status;

      if (!orderId || items.length === 0) {
        return this.error(res, ERROR_MESSAGES.ORDER_ID_AND_ITEMS_REQUIRED, 400);
      }

      const extraDiscountType = req.body.extra_discount_type;
      const extraDiscount = req.body.extra_discount;
      const discountDescription = req.body.discount_description;
      const newTableNo = req.body.table_number;
      /* The handset sends this whenever a waiter moves an order to another
         table. It rides in the options object rather than as an eleventh
         positional argument, because ten is already too many to count. */
      const newTableId = req.body.table_id;
      /* Which version of the order the caller was looking at. Absent from an
         older handset, which is why nothing here requires it. */
      const seenAt = req.body.seen_at;
      const dineType = req.body.dine_type;
      const personCount = req.body.person_count;

      const SaleModel = this.model || Sale;
      const response = await salesService.updateOrderModel(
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
          preparationNote: req.body.preparation_note,
          charges: req.body.charges,
        }
      );

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(
          res,
          response.message,
          response.data?.state ? 422 : 404,
          response.data?.state ? response.data : null
        );
      }
    } catch (error) {
      console.error('Error in updateOrder:', error);
      return this.error(res, error.message, error.status || 500);
    }
  }

  /**
   * PHP: searchProducts()
   * Search products for adding to orders
   */
  async searchProducts(req, res) {
    try {
      await this.ensureContext(req);

      const branchId = req.body.branch_id;
      const query = req.body.query || '';
      const rawLimit = req.body.limit;
      const limit =
        Number.isFinite(Number(rawLimit)) && Number(rawLimit) > 0 ? Number(rawLimit) : 10;

      if (!branchId || !query) {
        return this.error(res, ERROR_MESSAGES.BRANCH_ID_AND_SEARCH_QUERY_REQUIRED, 400);
      }

      const user = req.user || {};
      const licenseId = BaseModel.license || user.license || user.license_id || null;

      const response = await this.itemService.getCustomerSearchItems(query, {
        branchId,
        licenseId,
        limit,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }

      return this.error(res, response.message, 404);
    } catch (error) {
      console.error('Error in searchProducts:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: getFrequentItems()
   * Get frequent items for branch
   */
  async getFrequentItems(req, res) {
    try {
      const branchId = req.body.branch_id;
      const limit = req.body.limit || 10;

      if (!branchId) {
        return this.error(res, ERROR_MESSAGES.BRANCH_ID_REQUIRED, 400);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.getFrequentItemsForBranch(branchId, limit, { SaleModel });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      }

      return this.error(res, response.message, 404);
    } catch (error) {
      console.error('Error in getFrequentItems:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kotDiscountReports()
   * Get KOT discount reports
   */
  async kotDiscountReports(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };

      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.getKotDiscountReports(data, options, { SaleModel });

      if (response.status === true) {
        return this.success(res, response, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in kotDiscountReports:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kotTablewiseDetails()
   * Get KOT table-wise detailed item report
   */
  async kotTablewiseDetails(req, res) {
    try {
      if (req.user?.license) {
        BaseModel.license = req.user.license;
      }

      // Handle both 'branch' and 'branch[]' query params
      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
        tables: req.query.tables || [],
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.kotTablewiseDetailsPage(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, ERROR_MESSAGES.KOT_TABLEWISE_DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in kotTablewiseDetails:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Turn a clip of a waiter's voice into text.
   *
   * The shop's provider and key are read on this side and never travel; the
   * handset sends audio and gets words back. See
   * services/transcribe.service.js for why that is not negotiable.
   */
  async transcribe(req, res) {
    try {
      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.body?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.error(res, 'Branch context is required', 400);

      const result = await transcribeService.transcribe(req.body || {}, context);
      if (!result.status) return this.error(res, result.message, 400);
      return this.success(res, result.data, 'Transcribed');
    } catch (error) {
      console.error('Error in transcribe:', error);
      return this.error(res, 'Could not transcribe', 500);
    }
  }

  /**
   * What a waiter meant, read by the shop's model when it has one.
   *
   * Same door as transcribe and for the same reason: the handset never holds
   * a key, so the model is asked from here. A shop with no AI configured gets
   * status false and the app uses its own parser - that is not an error and
   * is answered as 200 so a handset offline from the model is not offline
   * from the feature.
   */
  async voiceIntent(req, res) {
    try {
      await this.ensureContext(req);
      const context = {
        branchId: this.model?.branchId || req.body?.branch_id || null,
        licenseId: this.model?.licenseId || null,
      };
      if (!context.branchId) return this.error(res, 'Branch context is required', 400);

      const result = await voiceIntent.resolve(req.body || {}, context);
      if (!result.status) {
        /* "no_ai" is the normal case for most shops, not a failure. The app
           reads status:false and falls back; a 4xx here would show as a red
           toast on a phone at a table for a shop that configured nothing. */
        return this.success(res, { commands: null, reason: result.message }, 'Read locally');
      }
      return this.success(res, result.data, 'Understood');
    } catch (error) {
      console.error('Error in voiceIntent:', error);
      return this.success(res, { commands: null, reason: 'error' }, 'Read locally');
    }
  }

  /**
   * PHP: getListKot()
   * Get list of KOT sales with pagination and filters
   */
  async getListKot(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;

      let filters = {};
      if (req.query.filters) {
        try {
          filters =
            typeof req.query.filters === 'string'
              ? JSON.parse(req.query.filters)
              : req.query.filters;
        } catch (e) {
          return this.error(res, ERROR_MESSAGES.INCORRECT_FILTER_FORMAT, 400);
        }
      }

      const branchId = req.query.branchId || null;
      const options = { limit, page, sort: { _id: -1 } };

      const SaleModel = this.model || Sale;
      const result = await salesService.salePage(filters, options, branchId, {
        SaleModel,
      });

      if (result.status === true) {
        result.data.list = this.mongoIDFilter(result.data.list);
        result.data.list = this.mongoDateFilter(result.data.list);
        return this.success(res, result.data, result.message);
      } else {
        return this.error(res, ERROR_MESSAGES.DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in getListKot:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: pendingCustomerCategoryReportTable()
   * Get pending customer category report
   */
  async pendingCustomerCategoryReportTable(req, res) {
    try {
      const limit = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 5;
      const page = parseInt(req.query.page) > 0 ? parseInt(req.query.page) : 1;
      const options = { limit, page };

      const branches = req.query['branch[]'] || req.query.branch || [];
      const data = {
        branchid: Array.isArray(branches) ? branches : [branches],
        starting_date: req.query.starting_date,
        ending_date: req.query.ending_date,
        category_id: req.query.field_input || '',
      };

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.pendingCustomerCategoryReportPage(data, options, {
        SaleModel,
      });

      if (response.status === true) {
        const list = this.mongoIDFilter(response.list || []);
        return this.success(
          res,
          {
            total: response.total || 0,
            current_page: response.current_page || page,
            total_pages:
              response.total_pages ||
              Math.max(Math.ceil((response.total || 0) / (response.per_page || limit)), 1),
            per_page: response.per_page || limit,
            list,
          },
          list.length ? SUCCESS_MESSAGES.GET_SUCCESSFULLY : SUCCESS_MESSAGES.NO_RECORDS_FOUND
        );
      } else {
        return this.error(res, ERROR_MESSAGES.DETAILS_NOT_FOUND, 404);
      }
    } catch (error) {
      console.error('Error in pendingCustomerCategoryReportTable:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kioskReports()
   * Get kiosk reports
   */
  async kioskReports(req, res) {
    try {
      this.setRequestContext(req);
      let options;
      let data;

      if (req.kioskReportParams && req.kioskReportParams.options && req.kioskReportParams.data) {
        ({ options, data } = req.kioskReportParams);
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
          kiosk_method: req.query.kiosk_method || '',
        };
      }

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.kioskReportPage(data, options, {
        SaleModel,
      });

      if (response.status === true) {
        if (response.data && Array.isArray(response.data.list)) {
          response.data.list = response.data.list.map((item) => ({
            string_date: item.updated_date || item.date || '',
            kiosks_id: item.sales_id || '',
            ...item,
          }));
        }
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in kioskReports:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kiosksSummaryReports()
   * Get kiosk summary reports
   */
  async kiosksSummaryReports(req, res) {
    try {
      this.setRequestContext(req);
      let data;

      if (req.kioskBranchReportParams && req.kioskBranchReportParams.data) {
        ({ data } = req.kioskBranchReportParams);
      } else {
        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
          kiosk_method: req.query.kiosk_method || '',
        };
      }

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.kiosksSummaryReportsPage(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in kiosksSummaryReports:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: kiosksGraphicalReports()
   * Get kiosk graphical reports
   */
  async kiosksGraphicalReports(req, res) {
    try {
      this.setRequestContext(req);
      let data;

      if (req.kioskBranchReportParams && req.kioskBranchReportParams.data) {
        ({ data } = req.kioskBranchReportParams);
      } else {
        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
          kiosk_method: req.query.kiosk_method || '',
        };
      }

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.kiosksGraphicalReportsPage(data, {
        SaleModel,
      });

      if (response.status === true) {
        return this.success(res, response.data, response.message);
      } else {
        return this.error(res, response.message, 404);
      }
    } catch (error) {
      console.error('Error in kiosksGraphicalReports:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * PHP: itemExpiryReportTable()
   * Get item expiry report
   */
  async itemExpiryReportTable(req, res) {
    try {
      // Build data/options from pre-normalised middleware output when present,
      // otherwise fall back to the legacy inline construction to avoid any
      // behaviour changes for direct/internal callers.
      let data;
      let options;

      if (
        req.itemExpiryReportParams &&
        req.itemExpiryReportParams.data &&
        req.itemExpiryReportParams.options
      ) {
        ({ data, options } = req.itemExpiryReportParams);
      } else {
        const limit = parseInt(req.query.limit, 10) > 0 ? parseInt(req.query.limit, 10) : 5;
        const page = parseInt(req.query.page, 10) > 0 ? parseInt(req.query.page, 10) : 1;
        options = { limit, page };

        const branches = req.query['branch[]'] || req.query.branch || [];
        data = {
          branchid: Array.isArray(branches) ? branches : [branches],
          starting_date: req.query.starting_date,
          ending_date: req.query.ending_date,
        };
      }

      // Apply session filtering if user has permission and dates are provided
      if (data.starting_date || data.ending_date) {
        // Debug user permissions

        const startDate = data.starting_date ? new Date(data.starting_date) : null;
        const endDate = data.ending_date ? new Date(data.ending_date) : null;

        const originalDateRange = {
          start_date: startDate || new Date(0),
          end_date: endDate || new Date(),
        };

        try {
          const filteredDateRange = await sessionFilterUtil.applySessionFilter(
            req,
            originalDateRange
          );

          // Debug date comparison

          // Update data with filtered dates
          data.starting_date = filteredDateRange.start_date;
          data.ending_date = filteredDateRange.end_date;
        } catch (error) {
          throw error;
        }
      } else {
      }

      const userAccess = req.user?.access?.report?.read;
      if (userAccess !== true) {
        return this.error(res, ERROR_MESSAGES.UNAUTHORIZED, 403);
      }

      const SaleModel = this.model || Sale;
      const response = await salesService.itemExpiryReportPage(data, options, { SaleModel });

      if (response.status === true) {
        return res.status(200).json({
          type: 'success',
          message: SUCCESS_MESSAGES.GET_SUCCESSFULLY,
          data: {
            total: response.total,
            current_page: response.current_page,
            total_pages: response.total_pages,
            per_page: response.per_page,
            list: response.list,
          },
        });
      }
    } catch (error) {
      console.error('Error in itemExpiryReportTable:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Cancel a KOT sale
   * Frontend: PosnicPro.get('sales/cancel/' + saleId)
   * Sets the sale status to 'Cancelled' and reverses stock/wallet changes
   *
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async cancel(req, res) {
    try {
      const saleId = req.params.id;

      if (!this.checkPermission('sales', 'delete', req.user)) {
        return this.error(res, 'You do not have permission to cancel sales', 403);
      }

      await this.ensureContext(req);

      const SaleModel = this.model || Sale;
      const sale = await salesService.getSaleById(saleId, { SaleModel });

      if (!sale) {
        return this.error(res, 'Sale not found', 404);
      }

      if (sale.status === SALE_STATUS.CANCELLED) {
        return this.error(res, 'Sale is already cancelled', 400);
      }

      // Use the delete service which handles stock reversal and wallet updates
      const result = await salesService.deleteSales([saleId], { SaleModel });

      if (result && result.status === true) {
        await writeSaleAudit(req, 'cancel', sale.sales_id || saleId, 'Sale cancelled', {
          sales_id: sale.sales_id || '',
          total: sale.sales_total || sale.total || 0,
          sale_process: sale.sale_process || '',
        });
        // Undo any loyalty this sale earned or redeemed, and free any coupon it
        // used, back up (neither ever blocks the cancel).
        try {
          await loyaltyService.reverse(sale._id || saleId, this.buildLoyaltyCtx(req));
        } catch (e) {
          console.error('[loyalty] reverse skipped:', e && e.message);
        }
        try {
          await couponService.reverse(sale._id || saleId);
        } catch (e) {
          console.error('[coupon] reverse skipped:', e && e.message);
        }
        try {
          await cashbackService.reverseForSale(sale._id || saleId);
        } catch (e) {
          console.error('[cashback] reverse skipped:', e && e.message);
        }
        return this.success(res, result.data, 'Sale cancelled');
      } else {
        return this.error(res, result?.message || 'Failed to cancel sale', 500);
      }
    } catch (error) {
      console.error('Error in cancel:', error);
      return this.error(res, error.message, 500);
    }
  }

  /**
   * Get tables with active KOT orders
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  async getTablesWithActiveOrders(req, res) {
    try {
      // Skip permission check for unauthenticated kiosk/mobile requests
      if (req.user && !this.checkPermission('sales', 'read', req.user)) {
        return res.status(403).json({
          status: false,
          message: 'You do not have permission to view active orders',
          data: [],
        });
      }

      if (req.user) await this.ensureContext(req);

      // Resolve branch from request or context; fall back to body for kiosk
      const branchContext = req.user ? this.resolveBranchContext(req) : null;
      const branchId = branchContext?.branch_id || req.body?.branch_id || req.query?.branch_id;

      if (!branchId) {
        return res.status(400).json({
          status: false,
          message: 'Branch context required',
          data: [],
        });
      }

      /*
       * SOMEBODY IS WORKING THIS FLOOR.
       *
       * Owner: "polling should happen only when app connected and logged in
       * corrently acitve. otherwise there is no app and no one going to give
       * anything then its waste of time polling stuff."
       *
       * This is the signal that makes that possible. A handset asks for this
       * list every few seconds for as long as a waiter has the app open, so
       * noting the time here tells the till - which cannot know - whether the
       * cloud is worth asking quickly or slowly. It costs a Map write.
       *
       * helpers/print-pace.js turns it into the pace, and claimPrintJobs sends
       * that pace back with every answer.
       */
      require('../helpers/print-pace').seenOnTheFloor(branchId);

      // getTablesWithActiveOrders is in sales.service.js which is required as salesService
      const result = await salesService.getTablesWithActiveOrders(branchId);

      if (result.status) {
        return res.status(200).json({
          type: 'success',
          status: true,
          message: result.message,
          data: result.data,
        });
      } else {
        return res.status(404).json({
          type: 'error',
          status: false,
          message: result.message,
          data: result.data,
        });
      }
    } catch (error) {
      console.error('Error in getTablesWithActiveOrders:', error);
      return res.status(500).json({
        type: 'error',
        status: false,
        message: 'An error occurred while fetching active orders',
        data: [],
      });
    }
  }
}

module.exports = new SalesController();
/*
 * Exposed for tests: the discount-cap estimate decides whether a sale is
 * refused for want of manager approval, and it is worth pinning directly
 * rather than only through a full request.
 */
module.exports.estimateManualDiscountPct = estimateManualDiscountPct;
module.exports.auditNumber = auditNumber;
