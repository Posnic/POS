'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { COUPON_TYPE, DEFAULT_COUPON, MESSAGES } = require('../constants/coupon.constants');

const oid = (v) => (v && ObjectId.isValid(String(v)) ? new ObjectId(String(v)) : v);
// Preserve stored BSON types for old string IDs and current ObjectIds.
function couponKey(value) {
  if (value instanceof ObjectId) return new ObjectId(value.toHexString());
  if (typeof value === 'string' && value.trim()) return String(value);
  throw new TypeError('A coupon record identifier is required');
}
const inBranch = (coupon, branchId) =>
  !coupon.branch_id || String(coupon.branch_id) === String(branchId || '');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const norm = (code) =>
  String(code || '')
    .trim()
    .toUpperCase();

/*
 * The coupon engine.
 *
 * As with loyalty, the decision - is this code usable on this bill, and what is
 * it worth - is a static, pure function that takes the coupon, the bill and the
 * usage counts and returns a discount. No database, no currency of its own, so
 * it is unit-tested in isolation. The instance methods wrap it with the usage
 * counts, the redemption ledger and the coupon's running counter.
 */
class CouponService {
  // ============================ pure maths ============================

  /**
   * Decide whether `coupon` applies to `billTotal` and, if so, the discount it
   * gives. Everything time- and usage-related is passed in so this stays pure.
   * `billTotal` is already in the branch's currency; a percent coupon ignores it
   * for currency and a fixed coupon simply subtracts an amount of it.
   */
  static expired(coupon, now = Date.now()) {
    if (!coupon.end_date) return false;
    const end = new Date(coupon.end_date);
    if (!Number.isFinite(+end)) return false;
    if (coupon.calendar_zone) {
      const moment = require('moment-timezone');
      if (!moment.tz.zone(coupon.calendar_zone)) return false;
      return (
        now > moment.tz(end.toISOString().slice(0, 10), coupon.calendar_zone).endOf('day').valueOf()
      );
    }
    end.setHours(23, 59, 59, 999);
    return now > end.getTime();
  }

  static computeDiscount(coupon, billTotal, opts = {}) {
    const c = { ...DEFAULT_COUPON, ...(coupon || {}) };
    const bill = Number(billTotal) || 0;
    const { timesUsed = 0, customerUses = 0, customerId = null } = opts;
    const nowMs = opts.now != null ? new Date(opts.now).getTime() : Date.now();

    if (!c.active) return { valid: false, discount: 0, error: MESSAGES.INACTIVE };

    if (c.calendar_zone && !require('moment-timezone').tz.zone(c.calendar_zone))
      return { valid: false, discount: 0, error: MESSAGES.INVALID_CODE };
    if (c.start_date) {
      const date = new Date(c.start_date);
      const start =
        c.calendar_zone && Number.isFinite(+date)
          ? require('moment-timezone')
              .tz(date.toISOString().slice(0, 10), c.calendar_zone)
              .valueOf()
          : date.getTime();
      if (Number.isFinite(start) && nowMs < start)
        return { valid: false, discount: 0, error: MESSAGES.NOT_STARTED };
    }
    if (CouponService.expired(c, nowMs))
      return { valid: false, discount: 0, error: MESSAGES.EXPIRED };

    // A code bound to a customer, or one that limits uses per customer, needs to
    // know who is buying.
    const boundTo = c.customer_id ? String(c.customer_id) : null;
    if (boundTo || Number(c.per_customer_limit) > 0) {
      if (!customerId) return { valid: false, discount: 0, error: MESSAGES.NO_CUSTOMER };
      if (boundTo && String(customerId) !== boundTo) {
        return { valid: false, discount: 0, error: MESSAGES.WRONG_CUSTOMER };
      }
    }

    if (Number(c.usage_limit) > 0 && timesUsed >= Number(c.usage_limit)) {
      return { valid: false, discount: 0, error: MESSAGES.USAGE_LIMIT };
    }
    if (Number(c.per_customer_limit) > 0 && customerUses >= Number(c.per_customer_limit)) {
      return { valid: false, discount: 0, error: MESSAGES.PER_CUSTOMER_LIMIT };
    }

    if (bill < (Number(c.min_spend) || 0)) {
      return { valid: false, discount: 0, error: MESSAGES.MIN_SPEND };
    }

    if (c.quantity_rule) {
      const quote = require('./coupon-quantity').quote(c.quantity_rule, opts.lines);
      if (quote.valid && quote.discount > round2(bill))
        return { valid: false, discount: 0, error: 'Review the coupon against the current bill.' };
      return quote;
    }

    let discount;
    let capped = false;
    if (c.type === COUPON_TYPE.FIXED) {
      discount = Math.min(Math.abs(Number(c.value) || 0), bill); // never exceed the bill
    } else {
      discount = bill * ((Number(c.value) || 0) / 100);
      const cap = Number(c.max_discount) || 0;
      if (cap > 0 && discount > cap) {
        discount = cap;
        capped = true;
      }
    }
    discount = round2(discount);
    if (discount <= 0) return { valid: false, discount: 0, error: MESSAGES.ZERO_DISCOUNT };
    return { valid: true, discount, capped };
  }

  // ============================ reads / CRUD ============================

  async getByCode(code, license = BaseModel.license) {
    if (!license) return null;
    const db = await BaseModel.getDb();
    return db
      .collection('coupons')
      .findOne({ license: { $eq: couponKey(license) }, code: norm(code) });
  }

  async list(branchId, { activeOnly = false } = {}) {
    const db = await BaseModel.getDb();
    const q = { license: BaseModel.license };
    if (activeOnly) q.active = true;
    // Coupons with no branch are license-wide; branch-scoped ones show for their branch.
    if (branchId)
      q.$or = [
        { branch_id: oid(branchId) },
        { branch_id: null },
        { branch_id: { $exists: false } },
      ];
    const rows = await db.collection('coupons').find(q).sort({ created_date: -1 }).toArray();
    return { status: true, data: rows, message: 'Coupons' };
  }

  async save(id, data = {}, ctx = {}, scope = null) {
    // Business sessions carry their own verified tenant. Never change the till's process context.
    const db = scope ? scope.db : await BaseModel.getDb();
    const license = scope ? scope.license : BaseModel.license;
    const col = db.collection('coupons');
    const now = new Date();
    const num = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v));
    const code = norm(data.code);
    if (!code) return { status: false, message: MESSAGES.CODE_REQUIRED };

    // Code is unique per license (case-insensitive, since we store upper-case).
    const clash = await col.findOne({ license: { $eq: license }, code: { $eq: code } });
    if (clash && String(clash._id) !== String(id || '')) {
      return { status: false, message: MESSAGES.DUPLICATE_CODE };
    }

    const set = {
      code,
      description: String(data.description || '').trim(),
      type: data.type === COUPON_TYPE.FIXED ? COUPON_TYPE.FIXED : COUPON_TYPE.PERCENT,
      value: Math.max(0, num(data.value, 0)),
      min_spend: Math.max(0, num(data.min_spend, 0)),
      max_discount: Math.max(0, num(data.max_discount, 0)),
      start_date: data.start_date ? new Date(data.start_date) : null,
      end_date: data.end_date ? new Date(data.end_date) : null,
      usage_limit: Math.max(0, parseInt(num(data.usage_limit, 0), 10) || 0),
      per_customer_limit: Math.max(0, parseInt(num(data.per_customer_limit, 0), 10) || 0),
      customer_id: data.customer_id ? oid(data.customer_id) : null,
      active: data.active === undefined ? true : data.active === true || data.active === 'true',
      currency: data.currency !== undefined ? String(data.currency) : ctx.currency || '',
      branch_id: data.branch_id ? oid(data.branch_id) : ctx.branchId ? oid(ctx.branchId) : null,
      branch_name: ctx.branchName || data.branch_name || '',
      updated_date: now,
      updated_by: ctx.userName || '',
      license,
    };
    // A percentage cannot exceed 100.
    if (set.type === COUPON_TYPE.PERCENT) set.value = Math.min(100, set.value);

    if (id) {
      const original = await col.findOne({ _id: { $eq: oid(id) }, license: { $eq: license } });
      if (
        original?.discount_budget &&
        (set.type !== original.type ||
          set.value !== original.value ||
          set.usage_limit !== original.usage_limit ||
          set.code !== original.code ||
          set.min_spend !== original.min_spend ||
          String(set.branch_id) !== String(original.branch_id) ||
          set.currency !== original.currency)
      )
        return {
          status: false,
          message:
            'The campaign budget and redemption rules are fixed. Create a new code to change them.',
        };
      if (
        original?.quantity_rule &&
        (set.type !== original.type ||
          set.value !== original.value ||
          set.max_discount !== original.max_discount)
      )
        return {
          status: false,
          message: 'The quantity offer has fixed pricing rules. Create a new code to change them.',
        };
      if (scope) {
        const row = await col.findOneAndUpdate(
          { ...scope.expected, _id: { $eq: oid(id) }, license: { $eq: license } },
          { $set: set },
          { returnDocument: 'after' }
        );
        return row
          ? { status: true, data: row, message: MESSAGES.SAVED }
          : { status: false, message: MESSAGES.NOT_FOUND };
      }
      await col.updateOne({ _id: { $eq: oid(id) }, license: { $eq: license } }, { $set: set });
      const row = await col.findOne({ _id: { $eq: oid(id) }, license: { $eq: license } });
      return { status: true, data: row, message: MESSAGES.SAVED };
    }
    if (ctx.reviewed) {
      if (
        !set.branch_id ||
        !ctx.license ||
        String(ctx.license) !== String(set.license) ||
        String(ctx.branchId) !== String(set.branch_id)
      )
        return { status: false };
      if (ctx.budget) {
        if (!validBudget(set, ctx.budget)) return { status: false };
        set.discount_budget = ctx.budget;
      }
      if (ctx.quantityRule) {
        if (!require('./coupon-quantity').describe(ctx.quantityRule)) return { status: false };
        set.quantity_rule = ctx.quantityRule;
      }
      if (ctx.calendarZone) set.calendar_zone = ctx.calendarZone;
      await col.createIndex(
        { license: 1, code: 1 },
        { unique: true, partialFilterExpression: { code: { $type: 'string' } } }
      );
    }
    const doc = {
      ...set,
      times_used: 0,
      created_date: now,
      created_by: ctx.userName || '',
    };
    const r = await col.insertOne(doc);
    return { status: true, data: { ...doc, _id: r.insertedId }, message: MESSAGES.SAVED };
  }

  // Compare reviewed fields atomically so an extension or edit wins over cleanup.
  async disableExpired(snapshot, ctx) {
    if (!ctx.branchId || !ctx.license || String(ctx.license) !== String(BaseModel.license))
      return false;
    const db = await BaseModel.getDb();
    const filter = {
      _id: oid(snapshot.id),
      license: BaseModel.license,
      branch_id: oid(ctx.branchId),
      active: true,
      code: snapshot.code,
      end_date: snapshot.end_date,
      calendar_zone: snapshot.calendar_zone,
      updated_date: snapshot.updated_date,
    };
    if (!CouponService.expired(filter)) return false;
    const saved = await db.collection('coupons').updateOne(filter, {
      $set: {
        active: false,
        updated_by: ctx.userName,
        updated_date: new Date(),
        disabled_by_review: ctx.review,
      },
    });
    return saved.modifiedCount === 1;
  }

  async remove(id) {
    const db = await BaseModel.getDb();
    const r = await db
      .collection('coupons')
      .deleteOne({ _id: oid(id), license: BaseModel.license });
    if (!r.deletedCount) return { status: false, message: MESSAGES.NOT_FOUND };
    return { status: true, data: { deleted: 1 }, message: MESSAGES.DELETED };
  }

  // ====================== validate / apply / reverse ======================

  /**
   * Validate a code against a live bill and customer, returning the coupon and
   * the discount it would give without writing anything. The till calls this.
   */
  async validate(
    code,
    { billTotal, customerId, branchId, lines, deferQuantity } = {},
    license = BaseModel.license
  ) {
    const coupon = await this.getByCode(code, license);
    if (!coupon || (coupon.branch_id && String(coupon.branch_id) !== String(branchId || ''))) {
      return { status: false, valid: false, message: MESSAGES.INVALID_CODE };
    }
    const db = await BaseModel.getDb();
    if (deferQuantity && coupon.quantity_rule) return { valid: false, deferred: coupon };
    const redemptions = db.collection('coupon_redemptions');
    const timesUsed = await redemptions.countDocuments({
      coupon_id: coupon._id,
      license: { $eq: couponKey(license) },
      voided: { $ne: true },
    });
    let customerUses = 0;
    if (customerId && Number(coupon.per_customer_limit) > 0) {
      customerUses = await redemptions.countDocuments({
        coupon_id: coupon._id,
        customer_id: oid(customerId),
        license: { $eq: couponKey(license) },
        voided: { $ne: true },
      });
    }
    // Enforce one-use codes at the sale insert, where two tills can otherwise
    // both pass validation before either redemption reaches the ledger.
    const budget = coupon.discount_budget;
    let claim = Number(coupon.usage_limit) === 1 ? String(coupon._id) : null;
    if (claim || budget) {
      const sales = db.collection('sales');
      await sales.createIndex(
        { license: 1, single_use_coupon: 1 },
        {
          name: 'single_use_coupon_sale',
          unique: true,
          partialFilterExpression: { single_use_coupon: { $type: 'string' } },
        }
      );
      if (budget) {
        if (!validBudget(coupon, budget))
          return { status: false, valid: false, message: MESSAGES.INVALID_CODE };
        // Claim one numbered place at the same atomic insert as the receipt.
        // Concurrent checkouts can propose the same place but only one can commit.
        const prefix = String(coupon._id) + ':';
        const latest = await sales.findOne(
          {
            license: { $eq: couponKey(license) },
            single_use_coupon: { $gte: prefix, $lt: prefix + ';' },
          },
          { projection: { single_use_coupon: 1 }, sort: { single_use_coupon: -1 } }
        );
        const used = await redemptions.countDocuments({
          license: { $eq: couponKey(license) },
          coupon_id: coupon._id,
        });
        const next =
          1 + Math.max(used, latest ? Number(latest.single_use_coupon.slice(prefix.length)) : 0);
        if (!Number.isSafeInteger(next) || next > budget.limit)
          return { status: false, valid: false, message: MESSAGES.USAGE_LIMIT };
        claim = prefix + String(next).padStart(7, '0');
      } else if (
        await sales.findOne(
          { license: { $eq: couponKey(license) }, single_use_coupon: String(coupon._id) },
          { projection: { _id: 1 } }
        )
      )
        return { status: false, valid: false, message: MESSAGES.USAGE_LIMIT };
    }
    const r = CouponService.computeDiscount(coupon, billTotal, {
      lines,
      timesUsed,
      customerUses,
      customerId,
    });
    return {
      status: r.valid,
      valid: r.valid,
      data: r.valid
        ? {
            code: coupon.code,
            ...(coupon.quantity_rule
              ? { quantityRule: coupon.quantity_rule, freeUnits: r.freeUnits }
              : {}),
            couponId: coupon._id,
            ...(claim ? { singleUseCoupon: claim } : {}),
            type: coupon.type,
            discount: r.discount,
            capped: !!r.capped,
            currency: coupon.currency || '',
          }
        : null,
      message: r.valid ? MESSAGES.APPLIED : r.error,
    };
  }

  // Serialize final decisions for a campaign by writing its document first.
  // A transaction retry gets a fresh snapshot of the active redemption ledger.
  async commitOrder(db, order, quote, billTotal, insert) {
    if (!order.license || !order.branch_id || !quote.couponId || !db.client?.startSession)
      throw new Error('Coupon checkout unavailable');
    const license = new ObjectId(String(order.license));
    const branchId = new ObjectId(String(order.branch_id));
    const couponId = new ObjectId(String(quote.couponId));
    const code = norm(quote.code);
    const session = db.client.startSession();
    try {
      return await session.withTransaction(
        async () => {
          const filter = {
            _id: couponId,
            license,
            code,
            $or: [{ branch_id: null }, { branch_id: branchId }],
          };
          const now = new Date();
          const coupon = await db
            .collection('coupons')
            .findOneAndUpdate(
              filter,
              { $inc: { times_used: 1 }, $set: { updated_date: now } },
              { session, returnDocument: 'before', includeResultMetadata: false }
            );
          if (!coupon) throw new Error('Coupon unavailable');
          const ledger = db.collection('coupon_redemptions');
          const active = { license, coupon_id: couponId, voided: { $ne: true } };
          const timesUsed = await ledger.countDocuments(active, { session });
          if (coupon.discount_budget) {
            const budget = coupon.discount_budget;
            const prefix = String(coupon._id) + ':';
            const claim = order.single_use_coupon || '';
            if (
              !validBudget(coupon, budget) ||
              !claim.startsWith(prefix) ||
              !/^[0-9]{7}$/.test(claim.slice(prefix.length)) ||
              Number(claim.slice(prefix.length)) > budget.limit ||
              (await ledger.countDocuments({ license, coupon_id: couponId }, { session })) >=
                budget.limit
            )
              throw new Error('Coupon budget unavailable');
          } else if (Number(coupon.usage_limit) === 1) {
            if (order.single_use_coupon !== String(coupon._id)) throw new Error('Coupon changed');
          } else if (order.single_use_coupon) throw new Error('Coupon changed');
          // Public online orders do not supply a verified customer identity.
          const price = CouponService.computeDiscount(coupon, billTotal, { timesUsed, now });
          if (
            !price.valid ||
            price.discount !== round2(order.coupon_discount) ||
            price.discount !== round2(quote.discount) ||
            price.discount > round2(billTotal) ||
            (coupon.currency || '') !== (quote.currency || '')
          )
            throw new Error('Coupon must be reviewed');
          const saved = await insert(session);
          if (!saved?.insertedId) throw new Error('Order was not saved');
          await ledger.insertOne(
            {
              license,
              branch_id: branchId,
              sale_id: saved.insertedId,
              coupon_id: couponId,
              code: coupon.code,
              customer_id: null,
              customer_name: '',
              reference: order.sales_id,
              discount: price.discount,
              bill_total: round2(billTotal),
              currency: coupon.currency || '',
              voided: false,
              date: now,
              created_date: now,
              changed_by: '',
              changed_by_id: null,
            },
            { session }
          );
          return saved;
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      );
    } finally {
      await session.endSession();
    }
  }

  // Keep the original currency precision and distribute the discount in minor units.
  // Cumulative rounding makes every line add back to the recorded discount.
  static allocation(lines, discount, money, paid, weights) {
    const Money = require('../utils/currency');
    const amounts = lines.map((line) =>
      Money.toMinor(line.total ?? line.item_total ?? line.total_amount, money)
    );
    const gross = amounts.reduce((sum, value) => sum + value, 0);
    const off = Money.toMinor(discount, money);
    if (!Number.isSafeInteger(gross) || amounts.some((n) => n < 0) || off < 1 || off > gross)
      throw new Error('Coupon must be reviewed');
    // Proportion the recorded discount only over eligible values. Carry
    // sub-cent free-unit values until the final receipt currency rounding.
    const basis = weights
      ? weights.map((value) => Money.toMinor(value, { currencyDigits: 4 }))
      : amounts;
    const totalWeight = basis.reduce((sum, n) => sum + BigInt(n), 0n);
    let capacity = amounts.reduce((sum, n, i) => sum + (basis[i] > 0 ? n : 0), 0);
    if (basis.length !== amounts.length || totalWeight <= 0n || capacity < off)
      throw new Error('Coupon must be reviewed');
    let through = 0n,
      allocated = 0;
    const shares = amounts.map((amount, i) => {
      if (!basis[i]) return 0;
      capacity -= amount;
      through += BigInt(basis[i]);
      const cumulative = Number((through * BigInt(off) + totalWeight / 2n) / totalWeight);
      const share = Math.min(
        amount,
        Math.max(0, off - capacity - allocated, cumulative - allocated)
      );
      allocated += share;
      return share;
    });
    // Exclude delivery and other non-merchandise fees from the refundable amount.
    const paidMinor = paid == null ? gross - off : Money.toMinor(paid, money);
    if (!Number.isSafeInteger(paidMinor) || paidMinor < 0)
      throw new Error('Coupon must be reviewed');
    const net = gross - off;
    let assigned = 0;
    let netThrough = 0n;
    const receipt = lines.map((line, i) => {
      netThrough += BigInt(amounts[i] - shares[i]);
      const cumulative = net
        ? Number((netThrough * BigInt(paidMinor) + BigInt(net) / 2n) / BigInt(net))
        : 0;
      const value = cumulative - assigned;
      assigned = cumulative;
      return {
        key: String(line.line_id || line.item_id || line.item || line.id || line._id || ''),
        units: Math.round(Number(line.item_quantity ?? line.quantity ?? 1) * 1000),
        paid: value,
      };
    });
    if (assigned !== paidMinor) throw new Error('Coupon must be reviewed');
    return {
      receipt,
      paidMinor,
      version: 1,
      currencyDigits: money.currencyDigits,
      discountMinor: off,
      lineDiscountMinor: shares,
    };
  }

  // Allocate by original quantities. Cumulative rounding pays the final cent exactly once.
  static refund(order, previous, incoming) {
    let pricing = order.coupon_pricing;
    if (!pricing) return null;
    const Money = require('../utils/currency');
    const invalid = () => {
      throw new Error('Coupon must be reviewed');
    };
    // A prior snapshot can be completed only while every original line is present.
    if (pricing.version === 1 && pricing.receipt == null && !order.items_return?.length) {
      if (order.charges?.length || order.delivery_fee || order.loyalty_redeem_value) invalid();
      const original = CouponService.allocation(
        order.items,
        order.coupon_discount,
        pricing,
        order.sales_total
      );
      if (
        original.discountMinor !== pricing.discountMinor ||
        JSON.stringify(original.lineDiscountMinor) !== JSON.stringify(pricing.lineDiscountMinor)
      )
        invalid();
      pricing = original;
    }
    if (
      pricing.version !== 1 ||
      !Array.isArray(pricing.receipt) ||
      !Number.isSafeInteger(pricing.paidMinor) ||
      pricing.paidMinor < 0 ||
      pricing.paidMinor > Money.toMinor(order.sales_total, pricing)
    )
      invalid();
    const lines = new Map();
    for (const line of pricing.receipt) {
      if (
        !line.key ||
        !Number.isSafeInteger(line.units) ||
        line.units <= 0 ||
        !Number.isSafeInteger(line.paid) ||
        line.paid < 0
      )
        invalid();
      const row = lines.get(line.key) || { units: 0, paid: 0 };
      row.units += line.units;
      row.paid += line.paid;
      lines.set(line.key, row);
    }
    for (const key of [...previous.keys(), ...incoming.keys()]) if (!lines.has(key)) invalid();
    let before = 0,
      after = 0,
      total = 0;
    for (const [key, line] of lines) {
      const share = (units) => {
        if (!Number.isSafeInteger(units) || units < 0 || units > line.units) invalid();
        return Number(
          (BigInt(units) * BigInt(line.paid) + BigInt(line.units) / 2n) / BigInt(line.units)
        );
      };
      const prior = Math.round((previous.get(key) || 0) * 1000);
      before += share(prior);
      after += share(prior + Math.round((incoming.get(key) || 0) * 1000));
      total += line.paid;
    }
    const recorded = (order.items_return || []).reduce(
      (sum, entry) => sum + Money.toMinor(entry.returnArray.itemsTotalAmount, pricing),
      0
    );
    if (total !== pricing.paidMinor || before !== recorded || after < before) invalid();
    return {
      pricing,
      amount: Money.fromMinor(after - before, pricing),
      remaining: Money.fromMinor(total - after, pricing),
      digits: pricing.currencyDigits,
    };
  }

  // The original use is already counted. Change its amount and the unpaid bill together.
  async amendOrder(db, order, values, food, money, roundOff) {
    const license = new ObjectId(String(order.license));
    const branch_id = new ObjectId(String(order.branch_id));
    const coupon_id = new ObjectId(String(order.coupon_id));
    const sale_id = new ObjectId(String(order._id));
    const session = db.client.startSession();
    try {
      return await session.withTransaction(
        async () => {
          const now = new Date();
          const coupon = await db.collection('coupons').findOneAndUpdate(
            {
              _id: coupon_id,
              license,
              code: norm(order.coupon_code),
              $or: [{ branch_id: null }, { branch_id }],
            },
            { $set: { updated_date: now } },
            { session, returnDocument: 'before', includeResultMetadata: false }
          );
          if (!coupon) return null;
          const claim = order.single_use_coupon || '';
          if (coupon.discount_budget) {
            const prefix = String(coupon_id) + ':';
            const slot = claim.slice(prefix.length);
            if (
              !validBudget(coupon, coupon.discount_budget) ||
              !claim.startsWith(prefix) ||
              !/^[0-9]{7}$/.test(slot) ||
              Number(slot) < 1 ||
              Number(slot) > coupon.discount_budget.limit
            )
              return null;
          } else if (claim !== (Number(coupon.usage_limit) === 1 ? String(coupon_id) : ''))
            return null;
          const ledger = db.collection('coupon_redemptions');
          const active = { coupon_id, license, voided: false };
          const record = await ledger.findOne({ ...active, sale_id, branch_id }, { session });
          if (
            !record ||
            record.discount !== order.coupon_discount ||
            record.currency !== (coupon.currency || '')
          )
            return null;
          const timesUsed = await ledger.countDocuments(
            { license, coupon_id, voided: { $ne: true }, sale_id: { $ne: sale_id } },
            { session }
          );
          const price = CouponService.computeDiscount(coupon, food, { timesUsed, now });
          if (!price.valid || price.discount > food) return null;
          const Money = require('../utils/currency');
          const round = (n) => Money.fromMinor(Money.toMinor(n, money), money);
          if (round(price.discount) !== price.discount) return null;
          const rounded = require('./sale-header').roundSaleTotal(
            round(values.total - price.discount),
            roundOff,
            money.currencyDigits
          );
          const total = rounded.total;
          const patch = {
            ...values,
            total,
            sales_total: total,
            items_total: total,
            discount: round(values.discount + price.discount),
            coupon_discount: price.discount,
            coupon_discount_value: price.discount,
            coupon_pricing: CouponService.allocation(
              values.items,
              price.discount,
              money,
              Math.min(total, Math.max(0, food - price.discount + rounded.roundOff))
            ),
            sales_round_off: rounded.roundOff,
            round_off: rounded.roundOff,
            ...(order.payment_pending != null ? { payment_pending: total } : {}),
          };
          const updated = await db.collection('sales').updateOne(
            {
              _id: sale_id,
              license,
              branch_id,
              coupon_id,
              updated_date: order.updated_date ?? null,
              payment_status: 'Unpaid',
              transaction_id: '',
              paid_amount: { $in: [0, null] },
              payment_pending: { $in: [0, null, Number(order.sales_total)] },
              captain_payment_plan: { $exists: false },
              payment_correction_pending: { $exists: false },
              order_state: { $ne: 'rejected' },
              cancel_requested: { $ne: true },
              sales_total: Number(order.sales_total),
              coupon_discount: Number(order.coupon_discount),
            },
            { $set: patch },
            { session }
          );
          if (updated.modifiedCount !== 1) return null;
          const changed = await ledger.updateOne(
            { ...active, branch_id, sale_id, _id: record._id },
            { $set: { discount: price.discount, bill_total: food, updated_date: now } },
            { session }
          );
          if (changed.matchedCount !== 1) throw new Error('Coupon must be reviewed');
          return total;
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      );
    } finally {
      await session.endSession();
    }
  }

  // Only a confirmed unpaid cancellation can release an online allocation.
  // The sale, usage counter and ledger must move together, including on retry.
  async cancelUnpaidOrder(db, order, change) {
    const license = new ObjectId(String(order.license));
    const branch_id = new ObjectId(String(order.branch_id));
    const coupon_id = new ObjectId(String(order.coupon_id));
    const sale_id = new ObjectId(String(order._id));
    const session = db.client.startSession();
    try {
      return await session.withTransaction(
        async () => {
          const cancelled = await db.collection('sales').updateOne(
            {
              _id: sale_id,
              license,
              branch_id,
              coupon_id,
              payment_status: 'Unpaid',
              transaction_id: '',
              captain_payment_plan: { $exists: false },
              payment_correction_pending: { $exists: false },
              // This field is the remaining balance. A partial balance needs review.
              payment_pending: { $in: [null, 0, Number(order.sales_total)] },
              paid_amount: { $in: [null, 0] },
              updated_date: order.updated_date ?? null,
            },
            { ...change, $unset: { single_use_coupon: '' } },
            { session }
          );
          if (!cancelled.modifiedCount) return cancelled;
          const record = await db
            .collection('coupon_redemptions')
            .updateOne(
              { license, branch_id, coupon_id, sale_id, voided: false },
              { $set: { voided: true, voided_date: new Date() } },
              { session }
            );
          if (record.modifiedCount !== 1) throw new Error('Coupon unavailable');
          const usage = await db
            .collection('coupons')
            .updateOne(
              { _id: coupon_id, license, times_used: { $gt: 0 } },
              { $inc: { times_used: -1 }, $set: { updated_date: new Date() } },
              { session }
            );
          if (usage.modifiedCount !== 1) throw new Error('Coupon unavailable');
          return cancelled;
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      );
    } finally {
      await session.endSession();
    }
  }

  /**
   * Record a coupon redemption against a committed sale and bump the coupon's
   * usage counter. Idempotent per sale, so a retry cannot count a coupon twice.
   */
  async apply(
    code,
    { saleId, customerId, customerName, billTotal, discount, reference, ctx = {} } = {}
  ) {
    const disc = round2(discount);
    if (!(disc > 0)) return { status: true, data: { discount: 0 }, message: 'Nothing to apply' };
    const db = await BaseModel.getDb();
    const redemptions = db.collection('coupon_redemptions');
    const coupon = await this.getByCode(code);
    if (!coupon || !inBranch(coupon, ctx.branchId))
      return { status: false, message: MESSAGES.INVALID_CODE };
    const now = new Date();
    const active = {
      sale_id: { $eq: oid(saleId) },
      license: { $eq: BaseModel.license },
      voided: { $ne: true },
    };
    const duplicate = {
      status: true,
      data: { discount: 0, duplicate: true },
      message: 'Already applied',
    };
    if (saleId) {
      if (await redemptions.findOne(active)) return duplicate;
      // Constrain only new rows. Historical voids and legacy duplicates stay intact.
      await redemptions.createIndex(
        { license: 1, sale_id: 1 },
        {
          unique: true,
          name: 'one_active_redemption',
          partialFilterExpression: { saleBound: true, voided: false },
        }
      );
    }
    try {
      await redemptions.insertOne({
        ...(saleId ? { saleBound: true } : {}),
        coupon_id: coupon._id,
        code: coupon.code,
        customer_id: customerId ? oid(customerId) : null,
        customer_name: customerName || '',
        sale_id: saleId ? oid(saleId) : null,
        reference: reference || '',
        discount: disc,
        bill_total: round2(billTotal || 0),
        currency: coupon.currency || ctx.currency || '',
        voided: false,
        branch_id: ctx.branchId ? oid(ctx.branchId) : coupon.branch_id || null,
        date: now,
        created_date: now,
        changed_by: ctx.userName || '',
        changed_by_id: ctx.userId ? oid(ctx.userId) : null,
        license: BaseModel.license,
      });
    } catch (error) {
      if (saleId && error.code === 11000 && (await redemptions.findOne(active))) return duplicate;
      throw error;
    }
    await db
      .collection('coupons')
      .updateOne(
        { _id: { $eq: coupon._id }, license: { $eq: BaseModel.license } },
        { $inc: { times_used: 1 }, $set: { updated_date: now } }
      );
    return { status: true, data: { discount: disc, code: coupon.code }, message: MESSAGES.APPLIED };
  }

  /** Void a sale's coupon redemptions and free the uses back up (on cancel/return). */
  async reverse(saleId) {
    const license = couponKey(BaseModel.license);
    const saleKey = oid(couponKey(saleId));
    const db = await BaseModel.getDb();
    const redemptions = db.collection('coupon_redemptions');
    const rows = await redemptions
      .find({ sale_id: saleKey, license, voided: { $ne: true } })
      .toArray();
    if (!rows.length) return { status: true, data: { reversed: 0 }, message: 'Nothing to reverse' };
    const now = new Date();
    let reversed = 0;
    for (const row of rows) {
      const redemptionId = couponKey(row._id);
      const couponId = row.coupon_id == null ? null : couponKey(row.coupon_id);
      const changed = await redemptions.updateOne(
        { _id: { $eq: redemptionId }, sale_id: saleKey, license, voided: { $ne: true } },
        { $set: { voided: true, voided_date: now } }
      );
      if (!changed.modifiedCount) continue;
      if (couponId) {
        await db
          .collection('coupons')
          .updateOne({ _id: { $eq: couponId }, license }, { $inc: { times_used: -1 } });
        await db.collection('sales').updateOne(
          {
            _id: saleKey,
            license,
            single_use_coupon: String(couponId),
          },
          { $unset: { single_use_coupon: '' } }
        );
      }
      reversed += 1;
    }
    return { status: true, data: { reversed }, message: 'Coupon redemptions reversed' };
  }
}

function validBudget(coupon, budget) {
  return (
    [budget.total, budget.each, budget.limit].every((n) => Number.isSafeInteger(n) && n > 0) &&
    budget.limit <= 1000000 &&
    Math.floor(budget.total / budget.each) === budget.limit &&
    coupon.usage_limit === budget.limit &&
    coupon.type === COUPON_TYPE.FIXED &&
    coupon.value === budget.each / 100 &&
    coupon.min_spend === coupon.value &&
    !!coupon.branch_id
  );
}

module.exports = CouponService;
