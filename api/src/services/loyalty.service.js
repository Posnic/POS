'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const {
  LEDGER_TYPE,
  ROUNDING,
  DEFAULT_CONFIG,
  MESSAGES,
} = require('../constants/loyalty.constants');

const oid = (v) => (v && ObjectId.isValid(String(v)) ? new ObjectId(String(v)) : v);
// Stored identifiers include legacy string keys and BSON IDs from multiple drivers.
// Never forward a request object or a damaged wallet record as a query condition.
function identity(value) {
  if (typeof value === 'string' && value.length) return value;
  if (value?._bsontype === 'ObjectId' && typeof value.toHexString === 'function') {
    return new ObjectId(value.toHexString());
  }
  throw new TypeError('Invalid loyalty identifier');
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/*
 * The loyalty engine.
 *
 * The maths is static and pure - it takes an amount, a config and a points
 * total and returns points or a discount, with no database and no currency of
 * its own. That is where the correctness lives, so it is unit-tested in
 * isolation. The instance methods wrap it with the ledger and the customer
 * wallet, keeping the ledger the source of truth.
 */
class LoyaltyService {
  constructor() {
    this.config = { ...DEFAULT_CONFIG };
  }

  // ============================ pure maths ============================

  static _round(n, mode) {
    if (mode === ROUNDING.CEIL) return Math.ceil(n);
    if (mode === ROUNDING.ROUND) return Math.round(n);
    return Math.floor(n); // FLOOR is the default: never over-credit.
  }

  /** The tier a lifetime-points total sits in, per the branch's tier ladder. */
  static tierFor(lifetimePoints, config = {}) {
    const cfg = { ...DEFAULT_CONFIG, ...config };
    const tiers = Array.isArray(cfg.tiers) && cfg.tiers.length ? cfg.tiers : DEFAULT_CONFIG.tiers;
    const sorted = [...tiers].sort(
      (a, b) => (Number(a.threshold) || 0) - (Number(b.threshold) || 0)
    );
    let current = sorted[0];
    for (const t of sorted) {
      if ((Number(lifetimePoints) || 0) >= (Number(t.threshold) || 0)) current = t;
      else break;
    }
    return current || DEFAULT_CONFIG.tiers[0];
  }

  /**
   * Points earned by spending `amount` (already in the branch's currency).
   * Honours min-spend, the earn ratio, the current tier multiplier and rounding.
   */
  static computeEarn(amount, config = {}, lifetimePoints = 0) {
    const cfg = { ...DEFAULT_CONFIG, ...config };
    const tier = LoyaltyService.tierFor(lifetimePoints, cfg);
    if (!cfg.enabled) return { points: 0, tier };
    const spend = Number(amount) || 0;
    if (spend < (Number(cfg.min_spend) || 0)) return { points: 0, tier };
    const per = Number(cfg.earn_amount) || 0;
    const pts = Number(cfg.earn_points) || 0;
    if (per <= 0 || pts <= 0) return { points: 0, tier };
    const multiplier = Number(tier && tier.multiplier) || 1;
    const raw = (spend / per) * pts * multiplier;
    return { points: Math.max(0, LoyaltyService._round(raw, cfg.earn_rounding)), tier };
  }

  /**
   * Validate and size a redemption. Returns the points actually spent and the
   * currency discount they buy, capping the discount at max_redeem_percent of
   * the bill and refunding the points that would not have fit.
   */
  static computeRedeem(pointsRequested, billTotal, availablePoints, config = {}) {
    const cfg = { ...DEFAULT_CONFIG, ...config };
    if (!cfg.enabled) return { valid: false, points: 0, value: 0, error: MESSAGES.NOT_ENABLED };

    const want = Math.floor(Number(pointsRequested) || 0);
    const have = Math.floor(Number(availablePoints) || 0);
    if (want <= 0) return { valid: false, points: 0, value: 0, error: MESSAGES.INVALID_POINTS };
    if (want > have)
      return { valid: false, points: 0, value: 0, error: MESSAGES.INSUFFICIENT_POINTS };
    if (want < (Number(cfg.min_redeem) || 0)) {
      return { valid: false, points: 0, value: 0, error: MESSAGES.BELOW_MIN_REDEEM };
    }

    const rPts = Number(cfg.redeem_points) || 1;
    const rVal = Number(cfg.redeem_value) || 0;
    const perPoint = rPts > 0 ? rVal / rPts : 0; // currency each point is worth
    let points = want;
    let value = points * perPoint;

    const bill = Number(billTotal) || 0;
    const maxPct = Number(cfg.max_redeem_percent);
    if (bill > 0 && Number.isFinite(maxPct) && maxPct < 100) {
      const cap = bill * (maxPct / 100);
      if (value > cap) {
        points = perPoint > 0 ? Math.floor(cap / perPoint) : points;
        value = points * perPoint;
        return {
          valid: points > 0,
          points,
          value: round2(value),
          capped: true,
          error: points > 0 ? null : MESSAGES.BELOW_MIN_REDEEM,
        };
      }
    }
    return { valid: true, points, value: round2(value), capped: false, error: null };
  }

  // ============================ config ============================

  async getConfig(branchId, options = {}) {
    const db = await BaseModel.getDb();
    const q = { license: { $eq: identity(BaseModel.license) } };
    if (branchId) q.branch_id = { $eq: oid(identity(branchId)) };
    const row = await db.collection('loyalty_config').findOne(q, options);
    return {
      ...DEFAULT_CONFIG,
      ...(row || {}),
      branch_id: branchId ? oid(branchId) : row && row.branch_id,
    };
  }

  async saveConfig(branchId, data = {}, ctx = {}) {
    const db = await BaseModel.getDb();
    const now = new Date();
    const num = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v));
    const set = {
      enabled: data.enabled === true || data.enabled === 'true',
      earn_points: num(data.earn_points, DEFAULT_CONFIG.earn_points),
      earn_amount: num(data.earn_amount, DEFAULT_CONFIG.earn_amount),
      min_spend: num(data.min_spend, DEFAULT_CONFIG.min_spend),
      earn_rounding: Object.values(ROUNDING).includes(data.earn_rounding)
        ? data.earn_rounding
        : DEFAULT_CONFIG.earn_rounding,
      redeem_points: num(data.redeem_points, DEFAULT_CONFIG.redeem_points),
      redeem_value: num(data.redeem_value, DEFAULT_CONFIG.redeem_value),
      min_redeem: num(data.min_redeem, DEFAULT_CONFIG.min_redeem),
      max_redeem_percent: Math.min(
        100,
        Math.max(0, num(data.max_redeem_percent, DEFAULT_CONFIG.max_redeem_percent))
      ),
      expiry_months: Math.max(0, num(data.expiry_months, DEFAULT_CONFIG.expiry_months)),
      referral_enabled: data.referral_enabled === true || data.referral_enabled === 'true',
      referral_referrer_points: Math.max(
        0,
        num(data.referral_referrer_points, DEFAULT_CONFIG.referral_referrer_points)
      ),
      referral_referee_points: Math.max(
        0,
        num(data.referral_referee_points, DEFAULT_CONFIG.referral_referee_points)
      ),
      referral_min_spend: Math.max(
        0,
        num(data.referral_min_spend, DEFAULT_CONFIG.referral_min_spend)
      ),
      tiers:
        Array.isArray(data.tiers) && data.tiers.length
          ? data.tiers.map((t) => ({
              name: String(t.name || '').trim() || 'Tier',
              threshold: Math.max(0, Number(t.threshold) || 0),
              multiplier: Number(t.multiplier) > 0 ? Number(t.multiplier) : 1,
            }))
          : DEFAULT_CONFIG.tiers,
      currency: data.currency !== undefined ? String(data.currency) : ctx.currency || '',
      updated_date: now,
      updated_by: ctx.userName || '',
      branch_id: oid(branchId),
      branch_name: ctx.branchName || '',
      license: BaseModel.license,
    };
    await db
      .collection('loyalty_config')
      .updateOne(
        { license: BaseModel.license, branch_id: oid(branchId) },
        { $set: set, $setOnInsert: { created_date: now, created_by: ctx.userName || '' } },
        { upsert: true }
      );
    return this.getConfig(branchId);
  }

  // ==================== earn / redeem / reverse ====================

  async _entry(db, e, options = {}) {
    const now = new Date();
    await db.collection('loyalty_ledger').insertOne(
      {
        ...(e.entryId ? { _id: e.entryId } : {}),
        customer_id: oid(e.customerId),
        customer_name: e.customerName || '',
        branch_id: e.branchId ? oid(e.branchId) : null,
        type: e.type,
        points: e.points,
        balance_after: e.balanceAfter,
        value: round2(e.value || 0),
        currency: e.currency || '',
        sale_id: e.saleId ? oid(e.saleId) : null,
        reference: e.reference || '',
        reason: e.reason || '',
        tier_at: e.tierAt || '',
        date: now,
        created_date: now,
        changed_by: (e.ctx && e.ctx.userName) || '',
        changed_by_id: e.ctx && e.ctx.userId ? oid(e.ctx.userId) : null,
        license: BaseModel.license,
        ...(e.sourceEntryId ? { source_entry_id: e.sourceEntryId } : {}),
        ...(e.returnId ? { return_id: e.returnId } : {}),
      },
      options
    );
  }

  /**
   * Award points for a completed sale. Idempotent per sale: a retry, or an Edit
   * that re-runs the earn hook, must never credit the same sale twice, so we
   * refuse if an EARN row already exists for this sale.
   */
  async earn(customerId, { amount, saleId, reference, config, ctx = {} } = {}) {
    const db = await BaseModel.getDb();
    if (saleId) {
      const existing = await db.collection('loyalty_ledger').findOne({
        sale_id: oid(saleId),
        type: LEDGER_TYPE.EARN,
        license: BaseModel.license,
      });
      if (existing) {
        return { status: true, data: { points: 0, duplicate: true }, message: 'Already earned' };
      }
    }
    const custCol = db.collection('customers');
    const cust = await custCol.findOne({ _id: oid(customerId), license: BaseModel.license });
    if (!cust) return { status: false, message: 'Customer not found' };
    const cfg = config || (await this.getConfig(ctx.branchId || cust.branch_id));
    const lifetime = Number(cust.loyalty && cust.loyalty.pointsEarned) || 0;
    const { points } = LoyaltyService.computeEarn(amount, cfg, lifetime);
    if (points <= 0) return { status: true, data: { points: 0 }, message: 'No points earned' };

    const balanceAfter = (Number(cust.loyalty && cust.loyalty.points) || 0) + points;
    const newTier = LoyaltyService.tierFor(lifetime + points, cfg).name;
    await this._entry(db, {
      customerId,
      customerName: cust.name,
      branchId: ctx.branchId || cust.branch_id,
      type: LEDGER_TYPE.EARN,
      points,
      balanceAfter,
      value: amount,
      currency: cfg.currency || ctx.currency || '',
      saleId,
      reference,
      reason: 'Sale',
      tierAt: newTier,
      ctx,
    });
    await custCol.updateOne(
      { _id: oid(customerId) },
      {
        $inc: { 'loyalty.points': points, 'loyalty.pointsEarned': points },
        $set: { 'loyalty.tier': newTier, 'loyalty.lastUpdated': new Date() },
      }
    );
    return {
      status: true,
      data: { points, balance: balanceAfter, tier: newTier },
      message: MESSAGES.POINTS_EARNED,
    };
  }

  /**
   * Book a fixed points grant (a referral bonus) to one customer, moving the
   * ledger and the wallet together, and progressing the tier. Referral points
   * count towards lifetime, so they help a customer climb tiers.
   */
  async _grantAdjust(db, cust, points, reason, cfg, saleId, ctx) {
    const lifetime = Number(cust.loyalty && cust.loyalty.pointsEarned) || 0;
    const balanceAfter = (Number(cust.loyalty && cust.loyalty.points) || 0) + points;
    const newTier = LoyaltyService.tierFor(lifetime + points, cfg).name;
    await this._entry(db, {
      customerId: cust._id,
      customerName: cust.name,
      branchId: ctx.branchId || cust.branch_id,
      type: LEDGER_TYPE.ADJUST,
      points,
      balanceAfter,
      value: 0,
      currency: cfg.currency || ctx.currency || '',
      saleId,
      reason,
      tierAt: newTier,
      ctx,
    });
    await db.collection('customers').updateOne(
      { _id: cust._id },
      {
        $inc: { 'loyalty.points': points, 'loyalty.pointsEarned': points },
        $set: { 'loyalty.tier': newTier, 'loyalty.lastUpdated': new Date() },
      }
    );
  }

  /**
   * When a referred customer makes their first qualifying purchase, reward both
   * them and the customer who referred them. Once-only per referee (guarded by a
   * flag on the referee, set before granting so a concurrent sale cannot
   * double-reward). Referral bonuses are ADJUST rows, so cancelling the sale does
   * not claw them back - onboarding rewards are not returned.
   */
  async grantReferralIfEligible(refereeId, { amount, saleId, config, ctx = {} } = {}) {
    const db = await BaseModel.getDb();
    const custCol = db.collection('customers');
    const referee = await custCol.findOne({ _id: oid(refereeId), license: BaseModel.license });
    if (!referee) return { status: false, message: 'Customer not found' };
    if (!referee.referrer_id) return { status: true, data: { granted: 0 }, message: 'No referrer' };
    if (referee.loyalty && referee.loyalty.referral_rewarded) {
      return { status: true, data: { granted: 0, duplicate: true }, message: 'Already rewarded' };
    }
    const cfg = config || (await this.getConfig(ctx.branchId || referee.branch_id));
    if (!cfg.referral_enabled)
      return { status: true, data: { granted: 0 }, message: 'Referrals off' };
    if ((Number(amount) || 0) < (Number(cfg.referral_min_spend) || 0)) {
      return { status: true, data: { granted: 0 }, message: 'Below referral minimum spend' };
    }
    const refereePts = Math.max(0, parseInt(cfg.referral_referee_points, 10) || 0);
    const referrerPts = Math.max(0, parseInt(cfg.referral_referrer_points, 10) || 0);
    if (refereePts <= 0 && referrerPts <= 0) {
      return { status: true, data: { granted: 0 }, message: 'No referral points configured' };
    }

    // Claim the reward first so a second concurrent sale finds it already taken.
    await custCol.updateOne(
      { _id: oid(refereeId) },
      { $set: { 'loyalty.referral_rewarded': true } }
    );

    if (refereePts > 0) {
      await this._grantAdjust(db, referee, refereePts, 'Referral: welcome bonus', cfg, saleId, ctx);
    }
    if (referrerPts > 0) {
      const referrer = await custCol.findOne({
        _id: oid(referee.referrer_id),
        license: BaseModel.license,
      });
      if (referrer) {
        await this._grantAdjust(
          db,
          referrer,
          referrerPts,
          'Referral: your friend shopped',
          cfg,
          saleId,
          ctx
        );
      }
    }
    return {
      status: true,
      data: { granted: refereePts + referrerPts, refereePts, referrerPts },
      message: 'Referral rewarded',
    };
  }

  /** Spend points as a discount on a sale. Returns the currency value applied. */
  async redeem(customerId, { points, billTotal, saleId, reference, config, ctx = {} } = {}) {
    const db = await BaseModel.getDb();
    const custCol = db.collection('customers');
    const cust = await custCol.findOne({ _id: oid(customerId), license: BaseModel.license });
    if (!cust) return { status: false, message: 'Customer not found' };
    const cfg = config || (await this.getConfig(ctx.branchId || cust.branch_id));
    const available = Number(cust.loyalty && cust.loyalty.points) || 0;
    const r = LoyaltyService.computeRedeem(points, billTotal, available, cfg);
    if (!r.valid) return { status: false, message: r.error };

    const balanceAfter = available - r.points;
    await this._entry(db, {
      customerId,
      customerName: cust.name,
      branchId: ctx.branchId || cust.branch_id,
      type: LEDGER_TYPE.REDEEM,
      points: -r.points,
      balanceAfter,
      value: r.value,
      currency: cfg.currency || ctx.currency || '',
      saleId,
      reference,
      reason: 'Redeemed on sale',
      tierAt: (cust.loyalty && cust.loyalty.tier) || '',
      ctx,
    });
    await custCol.updateOne(
      { _id: oid(customerId) },
      {
        $inc: { 'loyalty.points': -r.points, 'loyalty.pointsRedeemed': r.points },
        $set: { 'loyalty.lastUpdated': new Date() },
      }
    );
    return {
      status: true,
      data: { points: r.points, value: r.value, balance: balanceAfter, capped: r.capped },
      message: MESSAGES.POINTS_REDEEMED,
    };
  }

  /**
   * Record a redemption that was already validated and discounted onto a sale
   * at checkout. Unlike redeem(), this does not re-price anything - the points
   * and value were decided when the bill was built, so re-computing here could
   * disagree with the discount the customer already saw. Idempotent per sale, so
   * a retry cannot spend the points twice.
   */
  async applyRedeemPoints(customerId, { points, value, saleId, reference, ctx = {} } = {}) {
    const pts = Math.max(0, parseInt(points, 10) || 0);
    if (pts <= 0) return { status: true, data: { points: 0 }, message: 'Nothing to redeem' };
    const db = await BaseModel.getDb();
    if (saleId) {
      const existing = await db.collection('loyalty_ledger').findOne({
        sale_id: oid(saleId),
        type: LEDGER_TYPE.REDEEM,
        license: BaseModel.license,
      });
      if (existing) {
        return { status: true, data: { points: 0, duplicate: true }, message: 'Already redeemed' };
      }
    }
    const custCol = db.collection('customers');
    const cust = await custCol.findOne({ _id: oid(customerId), license: BaseModel.license });
    if (!cust) return { status: false, message: 'Customer not found' };
    const cfg = await this.getConfig(ctx.branchId || cust.branch_id);
    const available = Number(cust.loyalty && cust.loyalty.points) || 0;
    const balanceAfter = available - pts;
    await this._entry(db, {
      customerId,
      customerName: cust.name,
      branchId: ctx.branchId || cust.branch_id,
      type: LEDGER_TYPE.REDEEM,
      points: -pts,
      balanceAfter,
      value: Number(value) || 0,
      currency: cfg.currency || ctx.currency || '',
      saleId,
      reference,
      reason: 'Redeemed on sale',
      tierAt: (cust.loyalty && cust.loyalty.tier) || '',
      ctx,
    });
    await custCol.updateOne(
      { _id: oid(customerId) },
      {
        $inc: { 'loyalty.points': -pts, 'loyalty.pointsRedeemed': pts },
        $set: { 'loyalty.lastUpdated': new Date() },
      }
    );
    return {
      status: true,
      data: { points: pts, balance: balanceAfter },
      message: MESSAGES.POINTS_REDEEMED,
    };
  }

  // Cancellation deletes the bill before reversing points. A retry must have
  // local evidence that this outlet started cancelling this specific sale.
  // Keep the marker across both the earn and redemption writes.
  async reverseCancellation(saleId, ctx, { resume = false } = {}) {
    if (!ctx.branchId || !BaseModel.license) return false;
    const db = await BaseModel.getDb();
    const sale = oid(identity(saleId));
    const license = identity(BaseModel.license);
    const branch = oid(identity(ctx.branchId));
    const ledger = db.collection('loyalty_ledger');
    const scope = {
      sale_id: { $eq: sale },
      license: { $eq: license },
      type: { $in: [LEDGER_TYPE.EARN, LEDGER_TYPE.REDEEM] },
    };
    // Some older entries have no branch. Bind their recovery to the sale's
    // outlet when cancellation succeeds, never to the first retrying caller.
    const eligible = { ...scope, branch_id: { $in: [branch, null] } };
    const marker = { ...eligible, cancellation_pending: { $eq: branch } };
    if (resume && !(await ledger.findOne(marker))) return false;
    if (!resume) {
      const result = await ledger.updateOne(eligible, { $set: { cancellation_pending: branch } });
      if (!result.matchedCount) return false;
    }
    if (
      (await db.collection('sales').findOne({ _id: { $eq: sale } })) ||
      (await ledger.findOne({ ...scope, branch_id: { $nin: [branch, null] } }))
    )
      return false;
    await this.reverse(sale, ctx);
    await ledger.updateMany(marker, { $unset: { cancellation_pending: '' } });
    return true;
  }

  /**
   * Undo the loyalty of a returned or voided sale: put spent points back, take
   * earned points away, as fresh reversing rows. The wallet follows the ledger.
   */
  async reverse(saleId, ctx = {}, options = {}) {
    return this._reverseShare(saleId, ctx, options, 3);
  }

  async _reverseShare(saleId, ctx, { returnedShare = 1, returnId, session }, retries) {
    const db = await BaseModel.getDb();
    const options = session ? { session } : {};
    const scope = {
      sale_id: { $eq: oid(identity(saleId)) },
      license: { $eq: identity(BaseModel.license) },
    };
    const ledger = db.collection('loyalty_ledger');
    const customers = db.collection('customers');
    // Resume interrupted standalone writes before calculating the next share.
    const originals = await ledger
      .find({ ...scope, type: { $in: [LEDGER_TYPE.EARN, LEDGER_TYPE.REDEEM] } }, options)
      .toArray();
    if (!originals.length)
      return { status: true, data: { reversed: 0 }, message: 'Nothing to reverse' };
    // A second worker can finish and clear its pending instruction between
    // the ledger read and our wallet write. Keep one durable token per wallet.
    const versions = new Map();
    for (const customerId of new Set(originals.map((row) => String(identity(row.customer_id))))) {
      const filter = { _id: { $eq: oid(customerId) }, license: scope.license };
      const customer = await customers.findOne(filter, options);
      const version = customer?.loyalty?.lastReversalId;
      versions.set(customerId, version == null ? null : identity(version));
      for (const [key, pending] of Object.entries(customer?.loyalty?.pendingReversals || {})) {
        if (String(pending.saleId) === String(saleId))
          await this._flushReversal(db, filter, key, pending, options);
      }
    }
    const reversals = await ledger.find({ ...scope, type: LEDGER_TYPE.REVERSE }, options).toArray();
    let reversed = 0;
    for (const row of originals) {
      // Allocate whole points against the cumulative value returned. The last
      // visit reverses the exact remainder, including earlier rounding.
      const original = Math.abs(row.points);
      const target = Math.floor(original * Math.min(1, Math.max(0, returnedShare)) + 1e-9);
      const prior = reversals.filter((entry) =>
        entry.source_entry_id
          ? String(entry.source_entry_id) === String(row._id)
          : String(entry.customer_id) === String(row.customer_id) &&
            Math.sign(entry.points) === -Math.sign(row.points)
      );
      const alreadyReversed = prior.reduce((sum, entry) => sum + Math.abs(entry.points), 0);
      if (target <= alreadyReversed) continue;
      const delta = -Math.sign(row.points) * (target - alreadyReversed);
      const filter = { _id: { $eq: identity(row.customer_id) }, license: scope.license };
      const counter =
        row.type === LEDGER_TYPE.EARN ? 'loyalty.pointsEarned' : 'loyalty.pointsRedeemed';
      const priorValue = prior.reduce((sum, entry) => sum + Number(entry.value || 0), 0);
      const entry = {
        entryId: new ObjectId(),
        customerId: row.customer_id,
        customerName: row.customer_name,
        branchId: row.branch_id,
        type: LEDGER_TYPE.REVERSE,
        points: delta,
        value: round2((row.value * target) / original) - priorValue,
        currency: row.currency,
        saleId: oid(saleId),
        sourceEntryId: row._id,
        returnId,
        reference: row.reference,
        reason: 'Sale returned/voided',
        ctx,
      };
      // Keep the ledger instruction on the wallet until the ledger acknowledges
      // it. Standalone tills cannot commit both collections in a transaction.
      const key = String(row._id) + '_' + target;
      const pendingPath = 'loyalty.pendingReversals.' + key;
      let tierUpdate = {};
      if (row.type === LEDGER_TYPE.EARN) {
        const config = await this.getConfig(row.branch_id, options);
        const tiers = [...(config.tiers?.length ? config.tiers : DEFAULT_CONFIG.tiers)].sort(
          (a, b) => b.threshold - a.threshold
        );
        tierUpdate = {
          'loyalty.tier': {
            $switch: {
              branches: tiers.map((tier) => ({
                case: { $gte: ['$loyalty.pointsEarned', Number(tier.threshold) || 0] },
                then: { $literal: tier.name },
              })),
              default: { $literal: tiers.at(-1).name },
            },
          },
        };
      }
      const customer = await customers.findOneAndUpdate(
        {
          ...filter,
          [pendingPath]: { $exists: false },
          'loyalty.lastReversalId': { $eq: versions.get(String(row.customer_id)) },
        },
        [
          {
            $set: {
              'loyalty.points': { $add: [{ $ifNull: ['$loyalty.points', 0] }, delta] },
              [counter]: {
                $add: [
                  { $ifNull: ['$' + counter, 0] },
                  row.type === LEDGER_TYPE.EARN ? delta : -delta,
                ],
              },
              'loyalty.lastUpdated': '$$NOW',
              'loyalty.lastReversalId': entry.entryId,
              [pendingPath]: { $literal: entry },
            },
          },
          ...(row.type === LEDGER_TYPE.EARN ? [{ $set: tierUpdate }] : []),
          {
            $set: {
              [pendingPath + '.balanceAfter']: '$loyalty.points',
              [pendingPath + '.tierAt']: { $ifNull: ['$loyalty.tier', ''] },
            },
          },
        ],
        { ...options, returnDocument: 'after', includeResultMetadata: false }
      );
      if (!customer && !session && retries > 0) {
        const refreshed = await this._reverseShare(
          saleId,
          ctx,
          { returnedShare, returnId },
          retries - 1
        );
        refreshed.data.reversed += reversed;
        if (reversed) refreshed.message = 'Loyalty reversed';
        return refreshed;
      }
      if (!customer) throw new Error('Cannot reconcile loyalty for this customer');
      versions.set(String(row.customer_id), entry.entryId);
      const pending = customer.loyalty?.pendingReversals?.[key];
      if (!pending) throw new Error('Cannot reconcile loyalty for this customer');
      await this._flushReversal(db, filter, key, pending, options);
      reversed += 1;
    }
    if (!reversed) return { status: true, data: { reversed }, message: 'Nothing to reverse' };
    return { status: true, data: { reversed }, message: 'Loyalty reversed' };
  }

  async _flushReversal(db, filter, key, pending, options) {
    const ledger = db.collection('loyalty_ledger');
    const entry = { _id: { $eq: identity(pending.entryId) }, license: filter.license };
    if (!(await ledger.findOne(entry, options))) {
      try {
        await this._entry(db, pending, options);
      } catch (error) {
        if (options.session || !(await ledger.findOne(entry, options))) throw error;
      }
    }
    await db
      .collection('customers')
      .updateOne(filter, { $unset: { ['loyalty.pendingReversals.' + key]: '' } }, options);
  }

  /** Balance, tier, progress to next tier, and recent ledger for a customer. */
  async summary(customerId, branchId, { limit = 20 } = {}) {
    const db = await BaseModel.getDb();
    const cust = await db
      .collection('customers')
      .findOne({ _id: oid(customerId), license: BaseModel.license });
    if (!cust) return { status: false, message: 'Customer not found' };
    const cfg = await this.getConfig(branchId || cust.branch_id);
    const lifetime = Number(cust.loyalty && cust.loyalty.pointsEarned) || 0;
    const balance = Number(cust.loyalty && cust.loyalty.points) || 0;
    const tier = LoyaltyService.tierFor(lifetime, cfg);

    const ladder = [...(cfg.tiers || DEFAULT_CONFIG.tiers)].sort(
      (a, b) => (Number(a.threshold) || 0) - (Number(b.threshold) || 0)
    );
    const next = ladder.find((t) => (Number(t.threshold) || 0) > lifetime) || null;

    const ledger = await db
      .collection('loyalty_ledger')
      .find({ customer_id: oid(customerId), license: BaseModel.license })
      .sort({ date: -1 })
      .limit(Math.min(100, Math.max(1, Number(limit) || 20)))
      .toArray();

    return {
      status: true,
      data: {
        enabled: !!cfg.enabled,
        balance,
        lifetime,
        tier: tier.name,
        multiplier: Number(tier.multiplier) || 1,
        nextTier: next
          ? { name: next.name, needs: Math.max(0, (Number(next.threshold) || 0) - lifetime) }
          : null,
        redeemValuePerPoint: (Number(cfg.redeem_value) || 0) / (Number(cfg.redeem_points) || 1),
        currency: cfg.currency || '',
        ledger,
      },
      message: 'Loyalty summary',
    };
  }

  /*
   * Outstanding loyalty liability.
   *
   * Every unspent point is a promise the shop still owes, so at the till it is a
   * discount waiting to happen and on the books it is a liability. We value it
   * at this branch's own redeem rate - points x (redeem_value / redeem_points) -
   * which keeps the figure in the branch's currency without the maths ever
   * assuming one. Points live on the customer (shared across branches), so the
   * outstanding balance is counted license-wide and only valued with this
   * branch's rate.
   */
  async liability(branchId) {
    const db = await BaseModel.getDb();
    const cfg = await this.getConfig(branchId);
    const per = (Number(cfg.redeem_value) || 0) / (Number(cfg.redeem_points) || 1);
    const rows = await db
      .collection('customers')
      .aggregate([
        { $match: { license: BaseModel.license, 'loyalty.points': { $gt: 0 } } },
        {
          $group: {
            _id: { $ifNull: ['$loyalty.tier', 'Member'] },
            members: { $sum: 1 },
            points: { $sum: { $ifNull: ['$loyalty.points', 0] } },
          },
        },
        { $sort: { points: -1 } },
      ])
      .toArray();

    let totalPoints = 0;
    let members = 0;
    const byTier = rows.map((r) => {
      totalPoints += Number(r.points) || 0;
      members += Number(r.members) || 0;
      return {
        tier: r._id || 'Member',
        members: Number(r.members) || 0,
        points: Number(r.points) || 0,
        value: round2((Number(r.points) || 0) * per),
      };
    });

    return {
      status: true,
      data: {
        enabled: !!cfg.enabled,
        currency: cfg.currency || '',
        members,
        totalPoints,
        valuePerPoint: per,
        totalValue: round2(totalPoints * per),
        byTier,
      },
      message: 'Loyalty liability',
    };
  }
}

module.exports = LoyaltyService;
