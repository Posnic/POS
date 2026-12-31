'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');

const oid = (v) => (v && ObjectId.isValid(String(v)) ? new ObjectId(String(v)) : v);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const CHECK_TIMEOUT_MS = 120000;

const DEFAULTS = {
  default_credit_limit: 0, // 0 = unlimited
  credit_terms_days: 0, // 0 = no due date
  reminder_enabled: false,
  reminder_channel: 'sms',
  reminder_template:
    'Hi {name}, you have {currency}{due} due at {shop}. Please pay at your convenience. Thank you.',
  reminder_min_due: 0,
  currency: '',
};

/*
 * Customer credit ("khata") + payment reminders.
 *
 * Checkout counts unpaid receipts and partial-payment ledger balances.
 * Reminder recipients continue to come from the transaction ledger.
 */
function policyMatches(settings, outlet) {
  return (
    !!outlet?.currencyCode &&
    settings.currencyCode === outlet.currencyCode &&
    settings.currencyDigits === outlet.currencyDigits
  );
}

function reviewedPolicy(current, reviewed) {
  return (
    !!current &&
    current.branch === reviewed?.branch &&
    current.code === reviewed.code &&
    current.digits === reviewed.digits &&
    current.revision === (reviewed.revision ?? null)
  );
}

function policyError() {
  return Object.assign(
    new Error('Review the credit rules in the current outlet currency before continuing.'),
    { code: 'CREDIT_POLICY_REVIEW' }
  );
}

function policyAmount(value, outlet) {
  const { toMinor, fromMinor } = require('../utils/currency');
  if (!['number', 'string'].includes(typeof value) || !/^\d+(?:\.\d+)?$/.test(String(value)))
    throw policyError();
  const amount = Number(value);
  if (
    !Number.isFinite(amount) ||
    !Number.isSafeInteger(Math.ceil(amount * 10 ** outlet.currencyDigits)) ||
    fromMinor(toMinor(value, outlet), outlet) !== amount
  )
    throw policyError();
  return amount;
}

function customerLimitMatches(customer, outlet) {
  const unit = customer.creditLimitUnit;
  return !!unit && policyMatches(unit, outlet) && unit.amount === customer.creditLimit;
}

function customerLimitError() {
  return Object.assign(
    new Error('Ask the owner to review the credit limit on the customer record.'),
    { code: 'CUSTOMER_LIMIT_REVIEW' }
  );
}

class CreditService {
  // Only the owning outlet can replace an existing, unverified override.
  // Keep this separate from ordinary contact updates and sales.
  static canReviewLimit(user) {
    const {
      isShopAdmin,
      canSeeFinancials,
      moduleAccessAllowed,
    } = require('../utils/access-resolver');
    return (
      isShopAdmin(user) &&
      canSeeFinancials(user) &&
      moduleAccessAllowed(user, 'customer', 'read') &&
      moduleAccessAllowed(user, 'customer', 'write') &&
      moduleAccessAllowed(user, 'branch', 'write') &&
      user.access?.customers?.write !== false &&
      user.access?.customers?.read !== false &&
      require('./loyalty-checkout').localCounterPoints()
    );
  }

  async customerLimitReview(customer, branchId, user, { includeSaved = false } = {}) {
    if (
      !(customer?.creditLimit > 0) ||
      !branchId ||
      String(customer.branch_id) !== String(branchId) ||
      !CreditService.canReviewLimit(user)
    )
      return null;
    const db = await BaseModel.getDb();
    const branches = db.collection('branches');
    const branch = await branches.findOne(
      {
        license: BaseModel.license,
        _id: oid(branchId),
        module_credit_enable: true,
        is_deleted: { $ne: true },
      },
      { projection: { branch_name: 1 } }
    );
    if (!branch) return null;
    const outlet = await require('../helpers/customer-wallet').walletCurrency(
      branches,
      branchId,
      BaseModel.license
    );
    if (!outlet?.currencyCode) return null;
    if (customerLimitMatches(customer, outlet)) {
      return includeSaved
        ? {
            saved: true,
            amount: customer.creditLimit,
            code: outlet.currencyCode,
            digits: outlet.currencyDigits,
          }
        : null;
    }
    return {
      customer: String(customer._id),
      branch: String(branchId),
      branchName: branch.branch_name || '',
      code: outlet.currencyCode,
      digits: outlet.currencyDigits,
      revision: customer.creditLimitUnit?.revision ?? null,
      previous: Number(customer.creditLimit),
      previousCode: customer.creditLimitUnit?.currencyCode || '',
    };
  }

  async replaceCustomerLimit(customerId, branchId, user, data) {
    if (
      !CreditService.canReviewLimit(user) ||
      !ObjectId.isValid(customerId) ||
      !ObjectId.isValid(String(user._id)) ||
      !branchId
    )
      throw customerLimitError();
    const db = await BaseModel.getDb();
    const customers = db.collection('customers');
    const key = {
      _id: oid(customerId),
      branch_id: oid(branchId),
      license: BaseModel.license,
      is_deleted: { $ne: true },
    };
    const customer = await customers.findOne(key);
    const current = await this.customerLimitReview(customer, branchId, user);
    const reviewed = data?.reviewed;
    if (
      !reviewedPolicy(current, reviewed) ||
      reviewed.customer !== current.customer ||
      reviewed.previous !== current.previous ||
      reviewed.previousCode !== current.previousCode
    )
      throw customerLimitError();
    const unit = { currencyCode: current.code, currencyDigits: current.digits };
    const amount = policyAmount(data.amount, unit);
    if (amount <= 0) throw customerLimitError();
    const now = new Date();
    const result = await customers.updateOne(
      {
        ...key,
        creditLimit: customer.creditLimit,
        creditLimitUnit: customer.creditLimitUnit ?? null,
      },
      {
        $set: {
          creditLimit: amount,
          creditLimitUnit: {
            ...unit,
            amount,
            revision: String(new ObjectId()),
            reviewedBy: oid(user._id),
            reviewedAt: now,
            previous: current.previous,
            previousCode: current.previousCode,
          },
          updated_date: now,
          updated_by_id: oid(user._id),
        },
      }
    );
    if (result.matchedCount !== 1) throw customerLimitError();
    return { ...unit, amount };
  }

  // Fully unpaid till receipts have no partial-payment ledger to post to.
  // Freeze the original basket, prices, stock and business date during collection.
  static async counterReceipt({
    db,
    license,
    branchId,
    userId,
    deviceId,
    session,
    registerId,
    number,
    currency,
    digits,
    confirmation,
  }) {
    const { localRegister } = require('../utils/register-authority');
    const sales = db.collection('sales');
    const identity = { license, branch_id: branchId, sales_id: number, created_by_id: userId };
    const records = await sales
      .find({ $and: [session, identity] })
      .limit(2)
      .toArray();
    if (records.length !== 1) return null;
    const [bill] = records;
    const { SALE_STATUS } = require('../constants');
    const total = bill.sales_total;
    const id = String(bill._id);
    const factor = 10 ** digits;
    const { matchesReceiptUnit } = require('../helpers/register-tally');
    const unit = { currencyCode: currency, currencyDigits: digits };
    if (!matchesReceiptUnit(bill, unit)) return null;
    const partial = bill.payment_status === 'Partialy Paid';
    const payments = require('../helpers/sale-payment-summary').rows(bill);
    const paid = partial ? bill.partial_balance : 0;
    const due = partial ? bill.payment_pending : total;
    if (partial) {
      // The original cash receipt and customer ledger are two separate records.
      // Never settle either through the fully unpaid cash path.
      if (
        confirmation ||
        !Number.isFinite(paid) ||
        paid <= 0 ||
        !Number.isFinite(due) ||
        due <= 0 ||
        Math.round(paid * factor) / factor !== paid ||
        Math.round(due * factor) / factor !== due ||
        Math.round(paid * factor) + Math.round(due * factor) !== Math.round(total * factor) ||
        payments.length !== 1 ||
        payments[0].method !== 'Cash' ||
        payments[0].amount !== paid
      )
        return null;
    } else if (payments.length) return null;
    if (
      !Number.isSafeInteger(Math.round(total * factor)) ||
      total <= 0 ||
      Math.round(total * factor) / factor !== total ||
      !bill.cashregister_id ||
      !bill.customer_name ||
      !ObjectId.isValid(bill.customer_id) ||
      !bill.items?.length ||
      bill.items.some((row) => row.return || !row.item_name || !(row.item_quantity > 0))
    )
      return null;
    const filter = {
      ...identity,
      ...localRegister,
      _id: bill._id,
      customer_id: bill.customer_id,
      currencyCode: currency,
      currencyDigits: digits,
      updated_date: bill.updated_date,
      cashregister_id: bill.cashregister_id,
      payment_pending: due,
      sales_total: total,
      payment_status: partial ? 'Partialy Paid' : 'Unpaid',
      partial_balance: paid,
      partial_check: partial ? { $in: [true, 'true'] } : false,
      payment_mode: partial ? 'Cash' : '',
      sale_process: 'Add',
      sale_method: 'Live-Order',
      channel: 'pos',
      wallet_amount: 0,
      kitchen_required: false,
      was_kot_proceeded: false,
      table_id: { $in: ['', null] },
      items_return_total: 0,
      is_deleted: { $ne: true },
      external_sale: null,
      status: {
        $nin: [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED],
      },
      idempotency_key: /^desktop-sale-/,
      captain_payment_plan: null,
      captain_edit_token: null,
      parked_checkout_attempt: bill.parked_checkout_attempt || null,
      payment_correction_pending: null,
      return_refund_lock: null,
      'return_refund_transactions.0': { $exists: false },
      'payment_corrections.0': { $exists: false },
      'paid_bill_corrections.0': { $exists: false },
      'captain_payments.0': { $exists: false },
    };
    const eligible = { $and: [session, filter] };
    const Customer = require('../repositories/customer.repository');
    if (
      !(await sales.findOne(eligible, { projection: { _id: 1 } })) ||
      !(await new Customer().findById(bill.customer_id))
    )
      return null;
    const Register = require('../repositories/register.repository');
    const postingGuard = await Register.creditPosting(db, bill, registerId, paid, due);
    if (!postingGuard) return null;
    const ledger = db.collection('transaction');
    const ref = { license, sale_id: { $in: [bill._id, id] } };
    if (partial) {
      const entries = await ledger.find(ref).limit(2).toArray();
      const [entry] = entries;
      if (
        entries.length !== 1 ||
        String(entry.branch_id) !== String(branchId) ||
        String(entry.customer_id) !== String(bill.customer_id) ||
        entry.type !== 'out' ||
        entry.amount !== 0 ||
        entry.sale_total !== total ||
        entry.is_deleted ||
        !matchesReceiptUnit(entry, unit) ||
        entry.pending !== due
      )
        return null;
      return {
        id,
        number,
        total,
        paid,
        due,
        readOnly: true,
        customer: bill.customer_name,
        items: bill.items.map((row) => ({
          name: row.item_name,
          quantity: row.item_quantity,
          unit: row.item_unit,
        })),
      };
    }
    if (await ledger.findOne(ref)) return null;
    const revision = require('crypto')
      .createHash('sha256')
      .update(JSON.stringify(bill))
      .digest('hex');
    if (!confirmation)
      return {
        id,
        number,
        revision,
        total,
        paid: 0,
        due: total,
        cashTender: true,
        customer: bill.customer_name,
        items: bill.items.map((row) => ({
          name: row.item_name,
          quantity: row.item_quantity,
          unit: row.item_unit,
        })),
      };
    if (
      confirmation.id !== id ||
      confirmation.revision !== revision ||
      confirmation.total !== total
    )
      return null;
    // Only the billed amount enters the drawer. Retain the gross tender
    // and change on the same receipt for reprint and lost-reply recovery.
    const received = confirmation.received === undefined ? total : confirmation.received;
    if (typeof received !== 'number' || !Number.isFinite(received) || received < total) return null;
    const gross = Math.round(received * factor);
    if (!Number.isSafeInteger(gross) || gross / factor !== received) return null;
    const change = (gross - Math.round(total * factor)) / factor;
    const now = new Date();
    const claim = await new Register().beginParkedCheckout({
      postingGuard,
      registerId,
      branchId,
      licenseId: license,
      userId,
      deviceId,
      saleId: id,
      sourceProcess: 'Add',
      sourceRegisterId: bill.cashregister_id,
      previous: bill.parked_checkout_attempt,
      entry: {
        sales_id: bill._id,
        sale_no: number,
        date: now,
        register_amount: total,
        register_discount: bill.discount,
        register_tax: bill.tax,
        registerItems_return_total: 0,
        register_paymentmode: 'Cash',
        multi_payment: { Cash: total },
      },
    });
    // A thrown write may have committed. Leave its lock for register recovery.
    const result = await sales.updateOne(eligible, {
      $set: {
        payment_status: 'Paid',
        payment_pending: 0,
        payment_mode: 'Cash',
        multi_payment: { Cash: total },
        cash_received: received,
        change_due: change,
        updated_date: now,
        updated_by_id: userId,
        sale_process: 'Edit',
        cashregister_id: registerId,
        parked_checkout_attempt: claim.attempt,
      },
    });
    if (result.matchedCount === 0) {
      await claim.cancel();
      return null;
    }
    await claim.finish();
    return { id, number, total, received, change };
  }

  // ============================ pure ============================

  /** Fill {name} {due} {currency} {shop} in a reminder template. */
  static renderReminder(template, data = {}) {
    const map = {
      name: data.name || 'Customer',
      due: data.dueText ?? (data.due != null ? round2(data.due) : 0),
      currency: data.currency || '',
      shop: data.shop || '',
    };
    return String(template || DEFAULTS.reminder_template).replace(/\{(\w+)\}/g, (m, k) => {
      const key = String(k).toLowerCase();
      return Object.prototype.hasOwnProperty.call(map, key) ? String(map[key]) : m;
    });
  }

  /**
   * Decide whether a new credit amount fits within a customer's limit.
   * limit 0 = unlimited. `outstanding` and `addAmount` are branch-currency
   * numbers. Pure so it is easy to test; the DB read is in checkCreditLimit.
   */
  static withinLimit(limit, outstanding, addAmount) {
    const lim = Number(limit) || 0;
    const out = Number(outstanding) || 0;
    const add = Number(addAmount) || 0;
    if (lim <= 0) return { allowed: true, limit: 0, outstanding: out, wouldBe: out + add };
    const wouldBe = out + add;
    return { allowed: wouldBe <= lim, limit: lim, outstanding: out, wouldBe };
  }

  // ============================ settings ============================

  async getSettings(branchId, { review = false } = {}) {
    const db = await BaseModel.getDb();
    const q = { license: BaseModel.license };
    if (branchId) q.branch_id = oid(branchId);
    const row = await db.collection('credit_settings').findOne(q);
    const current =
      review &&
      branchId &&
      (await require('../helpers/customer-wallet').walletCurrency(
        db.collection('branches'),
        branchId,
        BaseModel.license
      ));
    return {
      ...DEFAULTS,
      ...(row || {}),
      branch_id: branchId ? oid(branchId) : row && row.branch_id,
      ...(review && {
        current_outlet: current?.currencyCode
          ? {
              branch: String(branchId),
              code: current.currencyCode,
              digits: current.currencyDigits,
              revision:
                row?.updated_date instanceof Date
                  ? row.updated_date.toISOString()
                  : (row?.updated_date ?? null),
            }
          : null,
        policy_review:
          !!(row?.default_credit_limit || row?.reminder_min_due) && !policyMatches(row, current),
      }),
    };
  }

  async saveSettings(branchId, data = {}, ctx = {}) {
    const db = await BaseModel.getDb();
    const now = new Date();
    const num = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v));
    const previous = await this.getSettings(branchId, { review: true });
    const current = previous.current_outlet;
    const reviewed = data.reviewed_outlet;
    if (
      !reviewedPolicy(current, reviewed) ||
      (previous.policy_review && data.replace_policy !== true)
    )
      throw policyError();
    const outlet = { currencyCode: current.code, currencyDigits: current.digits };
    const set = {
      ...outlet,
      default_credit_limit: policyAmount(data.default_credit_limit, outlet),
      credit_terms_days: Math.max(0, parseInt(num(data.credit_terms_days, 0), 10) || 0),
      reminder_enabled: data.reminder_enabled === true || data.reminder_enabled === 'true',
      reminder_channel: data.reminder_channel === 'whatsapp' ? 'whatsapp' : 'sms',
      reminder_template:
        data.reminder_template !== undefined
          ? String(data.reminder_template)
          : DEFAULTS.reminder_template,
      reminder_min_due: policyAmount(data.reminder_min_due, outlet),
      currency: current.code,
      branch_id: oid(branchId),
      branch_name: ctx.branchName || '',
      updated_date: now,
      updated_by: ctx.userName || '',
      license: BaseModel.license,
    };
    const result = await db.collection('credit_settings').updateOne(
      {
        license: BaseModel.license,
        branch_id: oid(branchId),
        ...(previous._id && { _id: previous._id, updated_date: previous.updated_date ?? null }),
      },
      { $set: set, $setOnInsert: { created_date: now, created_by: ctx.userName || '' } },
      { upsert: !previous._id }
    );
    if (!result.matchedCount && !result.upsertedCount) throw policyError();
    return this.getSettings(branchId, { review: true });
  }

  // ============================ outstanding ============================

  static expiredCheck({ license, branchId, customerId, checkout, reviewStarted }) {
    if (!(reviewStarted instanceof Date) || !/^assist-cash-[a-f0-9]{24}$/.test(checkout))
      return null;
    return {
      _id: { license: String(license), customer: String(oid(customerId)) },
      license,
      branch_id: oid(branchId),
      checkout,
      reviewStarted,
      phase: { $in: ['checking', 'retired'] },
      started: { $type: 'date', $lte: new Date(Date.now() - CHECK_TIMEOUT_MS) },
    };
  }

  static async recoverReservations(db, attempt, apply = false) {
    const filter = this.expiredCheck(attempt);
    if (!filter) return false;
    filter.phase = { $in: ['posting', 'restoring'] };
    filter['reservations.0'] = { $exists: true };
    const claims = db.collection('credit_checkout_claims');
    const prior = await claims.findOne(filter, { readPreference: 'primary' });
    if (!prior) return false;
    const scope = { license: filter.license, branch_id: filter.branch_id };
    const Item = require('../repositories/item.repository');
    if (!(await Item.recoverCreditStock(db, scope, prior.owner, prior.reservations))) return false;
    if (!apply) return true;
    const owned = { ...filter, owner: prior.owner, reservations: prior.reservations };
    // beginInsert removes the plan atomically. Never restore after that point.
    const locked = await claims.updateOne(owned, { $set: { phase: 'restoring' } });
    if (!locked.matchedCount) return false;
    // Keep only unfinished debits. A busy item can rotate its last eight
    // deduction proofs after it has been restored. Never require it again.
    let remaining = prior.reservations;
    const checkpoint = async () => {
      const last = remaining.length === 1;
      const updated = await claims.updateOne(
        { ...owned, phase: 'restoring', reservations: remaining },
        last
          ? { $set: { phase: 'retired' }, $unset: { reservations: '' } }
          : { $pop: { reservations: -1 } }
      );
      // A concurrent retry may have already advanced this exact plan.
      if (!updated.modifiedCount) return false;
      remaining = remaining.slice(1);
      return true;
    };
    return Item.recoverCreditStock(db, scope, prior.owner, prior.reservations, checkpoint);
  }

  static async canRetryCheck(db, attempt) {
    const filter = this.expiredCheck(attempt);
    return Boolean(
      filter &&
      (await db.collection('credit_checkout_claims').findOne(filter, {
        projection: { _id: 1 },
        readPreference: 'primary',
      }))
    );
  }

  // Fence the old writer before allowing the same reviewed sale to be
  // submitted again. Only one of this transition and beginPosting can win.
  static async retireCheck(db, attempt) {
    const filter = this.expiredCheck(attempt);
    if (!filter) return false;
    const retired = await db
      .collection('credit_checkout_claims')
      .updateOne(filter, { $set: { phase: 'retired' } });
    return retired.matchedCount === 1;
  }

  // The balance is company-wide, so simultaneous outlets must share this key.
  async claimCheckout(customerId, branchId, assistKey, reviewStarted) {
    const db = await BaseModel.getDb();
    const claims = db.collection('credit_checkout_claims');
    const license = BaseModel.license;
    const customer = oid(customerId);
    const _id = { license: String(license), customer: String(customer) };
    const key = { _id, license, owner: new ObjectId() };
    const claim = { ...key, branch_id: oid(branchId), started: new Date(), phase: 'checking' };
    if (/^assist-cash-[a-f0-9]{24}$/.test(assistKey || '')) {
      claim.checkout = assistKey;
      if (reviewStarted instanceof Date) claim.reviewStarted = reviewStarted;
    }

    // A lost acknowledgement may mean the write already succeeded. Retrying
    // with this exact owner cannot release a replacement checkout.
    const release = async () => {
      const releasable = { ...key, phase: { $ne: 'retired' }, reservations: { $exists: false } };
      try {
        await claims.deleteOne(releasable);
      } catch {
        await claims.deleteOne(releasable);
      }
    };
    try {
      try {
        await claims.insertOne(claim);
      } catch (error) {
        if (error.code !== 11000) throw error;
        const prior = await claims.findOne({ _id, license }, { readPreference: 'primary' });
        if (!prior || !prior.owner || !(prior.started instanceof Date)) return null;
        // Only an uncommitted check can be displaced by age. The owner must
        // still win the conditional transition below before touching stock.
        const abandoned =
          prior.phase === 'retired' ||
          (prior.phase === 'checking' && Date.now() - prior.started.getTime() >= CHECK_TIMEOUT_MS);
        if (!abandoned) {
          if (
            prior.phase !== 'posting' ||
            !prior.branch_id ||
            !/^assist-cash-[a-f0-9]{24}$/.test(prior.checkout || '')
          )
            return null;
          // The server-issued review key is unique within this company. A
          // receipt still waiting for stock or audit posting is insufficient.
          const posted = await db.collection('sales').findOne(
            {
              license,
              branch_id: prior.branch_id,
              customer_id: customer,
              billing_transaction_id: prior.checkout,
              sale_process: 'Add',
              assist_posting_pending: { $exists: false },
            },
            {
              projection: { _id: 1 },
              readPreference: 'primary',
              readConcern: { level: 'majority' },
            }
          );
          if (!posted) return null;
        }
        const replaced = await claims.replaceOne(
          {
            _id,
            license,
            owner: prior.owner,
            phase: prior.phase,
            started: prior.started,
          },
          claim
        );
        if (replaced.modifiedCount !== 1) return null;
      }
    } catch (error) {
      await release();
      throw error;
    }
    return {
      release,
      owner: key.owner,
      record: async (reservations) => {
        const result = await claims.updateOne(
          { ...key, phase: 'posting', reservations: { $exists: false } },
          { $set: { reservations, started: new Date() } }
        );
        return result.modifiedCount === 1;
      },
      beginInsert: async () => {
        const result = await claims.updateOne(
          { ...key, phase: 'posting', 'reservations.0': { $exists: true } },
          { $unset: { reservations: '' } }
        );
        return result.modifiedCount === 1;
      },
      beginPosting: async () => {
        const changed = await claims.updateOne(
          { ...key, phase: 'checking' },
          { $set: { phase: 'posting' } }
        );
        return changed.modifiedCount === 1;
      },
    };
  }

  // Limits span the company. A reminder can only cover this branch and
  // must be backed by its own ledger, never just by a replicated receipt.
  async balanceRows({ customerId, customerIds, branchId, byCurrency = false } = {}) {
    const db = await BaseModel.getDb();
    const scope = {
      license: BaseModel.license,
      customer_id: customerId
        ? oid(customerId)
        : customerIds
          ? { $in: customerIds.map(oid) }
          : { $ne: null },
      ...(branchId ? { branch_id: oid(branchId) } : {}),
    };
    const local = { $eq: [{ $type: '$_syncMeta.src' }, 'missing'] };
    // Use the original receipt for a linked debt, even when the ledger
    // reached this installation first. Never infer a missing unit from the
    // customer's current branch or merge unrelated units into a limit.
    // Check both spellings before selecting either one. A conflicting
    // ledger is not an untagged legacy entry eligible for a reminder.
    const aliasesAgree = (first, second) => ({
      $eq: [{ $ifNull: [first, second, null] }, { $ifNull: [second, first, null] }],
    });
    const digits = { $ifNull: ['$currencyDigits', '$currency_digits', null] };
    // Validate each stored value before aggregation. Rounding the final sum
    // can hide an impossible receipt or a pair of offsetting fractions.
    const unit = (amount) => ({
      $cond: [
        {
          $and: [
            aliasesAgree('$currencyCode', '$currency_code'),
            aliasesAgree('$currencyDigits', '$currency_digits'),
            {
              $cond: [
                { $and: [{ $isNumber: amount }, { $in: [digits, [0, 1, 2, 3, 4]] }] },
                { $eq: [amount, { $round: [amount, digits] }] },
                { $eq: [digits, null] },
              ],
            },
          ],
        },
        { code: { $ifNull: ['$currencyCode', '$currency_code', null] }, digits },
        { conflict: true },
      ],
    });
    // Company-wide limits combine balances only after matching each
    // ledger to a real receipt in its own outlet.
    const posted = {
      ...scope,
      sale_process: { $in: ['Add', 'Edit', 'PartialReturn'] },
      status: { $nin: ['cancelled', 'Cancelled', 'void', 'voided'] },
      deleted: { $ne: true },
      is_deleted: { $ne: true },
      training: { $ne: true },
      is_training: { $ne: true },
    };
    const rows = await db
      .collection('transaction')
      .aggregate([
        { $match: { ...scope, pending: { $ne: 0 } } },
        {
          $project: {
            customer_id: 1,
            branch_id: 1,
            name: '$customer_name',
            pending: 1,
            local,
            ledgerUnit: unit('$pending'),
            linked: { $ne: [{ $ifNull: ['$sale_id', null] }, null] },
            receipt: {
              $convert: { input: '$sale_id', to: 'objectId', onError: '$sale_id', onNull: '$_id' },
            },
          },
        },
        // A settlement can reach this till before the ledger catches up.
        // Older ledger rows may have no unit. A conflicting unit or an
        // ambiguous settlement cannot erase outstanding debt.
        {
          $lookup: {
            from: 'sales',
            localField: 'receipt',
            foreignField: '_id',
            as: 'settled',
            let: { customer: '$customer_id', outlet: '$branch_id', original: '$ledgerUnit' },
            pipeline: [
              {
                $match: {
                  ...posted,
                  payment_status: 'Paid',
                  payment_pending: 0,
                  $expr: {
                    $and: [
                      { $eq: ['$customer_id', '$$customer'] },
                      { $eq: ['$branch_id', '$$outlet'] },
                    ],
                  },
                },
              },
              { $project: { paidUnit: unit('$payment_pending') } },
              {
                $match: {
                  'paidUnit.code': { $type: 'string', $ne: '' },
                  'paidUnit.digits': { $in: [0, 1, 2, 3, 4] },
                  $expr: { $in: ['$$original', ['$paidUnit', { code: null, digits: null }]] },
                },
              },
            ],
          },
        },
        { $match: { $or: [{ linked: false }, { 'settled.0': { $exists: false } }] } },
        {
          $unionWith: {
            coll: 'sales',
            pipeline: [
              {
                $match: {
                  ...posted,
                  payment_status: /^(unpaid|pending|partial|partial[l]?y paid)$/i,
                  payment_pending: { $gt: 0 },
                },
              },
              {
                $project: {
                  customer_id: 1,
                  branch_id: 1,
                  name: '$customer_name',
                  receipt: '$_id',
                  unpaid: '$payment_pending',
                  local,
                  receiptUnit: unit('$payment_pending'),
                },
              },
            ],
          },
        },
        {
          $group: {
            // Standalone ledger IDs are not receipt IDs, even if their values coincide.
            _id: {
              customer: '$customer_id',
              outlet: '$branch_id',
              receipt: '$receipt',
              standalone: { $eq: [{ $ifNull: ['$linked', true] }, false] },
            },
            name: { $first: '$name' },
            ledger: { $sum: '$pending' },
            unpaid: { $max: '$unpaid' },
            receiptUnit: { $max: '$receiptUnit' },
            ledgerUnits: { $addToSet: '$ledgerUnit' },
            local: { $min: '$local' },
            linked: { $max: '$linked' },
          },
        },
        {
          $group: {
            _id: {
              customer: '$_id.customer',
              unit: {
                $ifNull: [
                  '$receiptUnit',
                  {
                    $cond: [
                      { $eq: [{ $size: '$ledgerUnits' }, 1] },
                      { $first: '$ledgerUnits' },
                      null,
                    ],
                  },
                ],
              },
            },
            name: { $first: '$name' },
            due: { $sum: { $ifNull: ['$unpaid', '$ledger'] } },
            canRemind: {
              $min: {
                $and: [
                  '$local',
                  {
                    $cond: [
                      { $gt: ['$unpaid', 0] },
                      {
                        $and: [
                          { $eq: ['$unpaid', '$ledger'] },
                          // Older linked rows have no unit. An explicit disagreement
                          // with the receipt must never authorize a reminder.
                          {
                            $setIsSubset: [
                              '$ledgerUnits',
                              ['$receiptUnit', { code: null, digits: null }],
                            ],
                          },
                        ],
                      },
                      { $not: ['$linked'] },
                    ],
                  },
                ],
              },
            },
          },
        },
        { $sort: { due: -1, _id: 1 } },
      ])
      .toArray();
    if (byCurrency || !rows.length) return rows;
    const outlet =
      branchId &&
      (await require('../helpers/customer-wallet').walletCurrency(
        db.collection('branches'),
        branchId,
        BaseModel.license
      ));
    const { toMinor, fromMinor } = require('../utils/currency');
    const balances = new Map();
    for (const row of rows) {
      if (row.due === 0) continue;
      const { customer, unit } = row._id;
      const key = typeof customer + ':' + String(customer);
      const entry = {
        _id: customer,
        name: row.name,
        canRemind: false,
        due: null,
        currencyReview: true,
      };
      // Never substitute zero or a partial sum for an unresolved customer.
      if (
        balances.has(key) ||
        !unit?.code ||
        !Number.isInteger(unit.digits) ||
        unit.digits < 0 ||
        unit.digits > 4 ||
        !Number.isFinite(row.due) ||
        (branchId && (outlet?.currencyCode !== unit.code || outlet.currencyDigits !== unit.digits))
      ) {
        balances.set(key, entry);
        continue;
      }
      const money = { currencyCode: unit.code, currencyDigits: unit.digits };
      const due = fromMinor(toMinor(row.due, money), money);
      balances.set(key, {
        _id: customer,
        name: row.name,
        due,
        ...money,
        canRemind: !!branchId && row.canRemind === true,
      });
    }
    return [...balances.values()];
  }

  async dueFor(customerId, branchId) {
    if (!customerId) return 0;
    const [balance] = await this.balanceRows({ customerId, branchId });
    return balance ? balance.due : 0;
  }

  async checkoutDue(customerId) {
    return this.dueFor(customerId);
  }

  async outstanding(branchId, { minDue = 0 } = {}) {
    const db = await BaseModel.getDb();
    const grouped = await this.balanceRows({ branchId });
    const minimum = Math.max(0, Number(minDue) || 0);

    const custCol = db.collection('customers');
    // The balance query determines membership and order. Only fetch contact
    // fields for the customers above the threshold, in bounded batches.
    const eligible = grouped.filter((row) => row.currencyReview || row.due > minimum);
    const list = [];
    const batchSize = 500;
    const key = (id) => typeof id + ':' + String(id);
    for (let offset = 0; offset < eligible.length; offset += batchSize) {
      const batch = eligible.slice(offset, offset + batchSize);
      const contacts = await custCol
        .find(
          { license: BaseModel.license, _id: { $in: batch.map((row) => row._id) } },
          { projection: { name: 1, phone: 1, creditLimit: 1, creditLimitUnit: 1 } }
        )
        .toArray();
      const byId = new Map(contacts.map((cust) => [key(cust._id), cust]));
      for (const row of batch) {
        const cust = byId.get(key(row._id));
        list.push({
          customer_id: row._id,
          name: cust?.name || row.name || '',
          phone: cust?.phone || '',
          due: row.due,
          ...(row.currencyReview
            ? { currencyReview: true }
            : { currencyCode: row.currencyCode, currencyDigits: row.currencyDigits }),
          canRemind: !!cust && row.canRemind === true,
          credit_limit:
            cust?.creditLimit > 0 && !customerLimitMatches(cust, row)
              ? null
              : Number(cust?.creditLimit) || 0,
        });
      }
    }
    return { status: true, data: list, message: 'Outstanding customers' };
  }

  /**
   * Enforce an optional credit limit before a credit sale. The effective limit
   * is the customer's own if set, else the branch default. 0 = unlimited.
   */
  async checkCreditLimit(customerId, addAmount, branchId) {
    if (!customerId) return { allowed: true, limit: 0, outstanding: 0 };
    const db = await BaseModel.getDb();
    const cust = await db
      .collection('customers')
      .findOne({ _id: oid(customerId), license: BaseModel.license });
    const settings = await this.getSettings(branchId);
    const custLimit = cust && Number(cust.creditLimit) > 0 ? Number(cust.creditLimit) : 0;
    const limit = custLimit > 0 ? custLimit : Number(settings.default_credit_limit) || 0;
    const rows = await this.balanceRows({ customerId, byCurrency: true });
    const open = rows.filter((row) => row.due !== 0);
    if (open.length || limit > 0) {
      const outlet =
        branchId &&
        (await require('../helpers/customer-wallet').walletCurrency(
          db.collection('branches'),
          branchId,
          BaseModel.license
        ));
      if (!custLimit && limit > 0 && !policyMatches(settings, outlet)) {
        const error = policyError();
        return { allowed: false, code: error.code, error: error.message };
      }
      const unit = open[0]?._id?.unit;
      if (
        open.length &&
        (open.length !== 1 ||
          !outlet?.currencyCode ||
          unit?.code !== outlet.currencyCode ||
          unit.digits !== outlet.currencyDigits ||
          !Number.isFinite(open[0].due))
      ) {
        return {
          allowed: false,
          code: 'CREDIT_CURRENCY_REVIEW',
          error: 'Check the currency of outstanding bills before adding credit.',
        };
      }
      if (custLimit && !customerLimitMatches(cust, outlet)) {
        const error = customerLimitError();
        return { allowed: false, code: error.code, error: error.message };
      }
      // Compare minor units so a three-decimal debt survives and a payment
      // exactly at the limit is not rejected by floating-point addition.
      const { toMinor, fromMinor } = require('../utils/currency');
      const due = toMinor(open[0]?.due ?? 0, outlet);
      const next = due + toMinor(addAmount, outlet);
      if (!Number.isSafeInteger(next)) throw new Error('Invalid credit total');
      const allowed = limit <= 0 || next <= toMinor(limit, outlet);
      return {
        allowed,
        limit,
        outstanding: fromMinor(due, outlet),
        wouldBe: fromMinor(next, outlet),
        error: allowed ? null : 'Credit limit exceeded',
      };
    }
    const r = CreditService.withinLimit(limit, 0, addAmount);
    return { ...r, error: r.allowed ? null : 'Credit limit exceeded' };
  }

  // ============================ reminders ============================

  async _send(branchId, channel, phone, message) {
    const MessagingService = require('./messaging.service');
    const messagingService = new MessagingService();
    return channel === 'whatsapp'
      ? messagingService.sendWhatsapp(branchId, phone, message, { purpose: 'Credit reminder' })
      : messagingService.sendSms(branchId, phone, message, { purpose: 'Credit reminder' });
  }

  async _logReminder(db, e) {
    await db.collection('reminder_sends').insertOne({
      customer_id: oid(e.customerId),
      customer_name: e.customerName || '',
      phone: e.phone || '',
      channel: e.channel,
      due: e.due || 0,
      status: e.status,
      error: e.error || null,
      message: e.message || '',
      day_key: e.dayKey,
      branch_id: e.branchId ? oid(e.branchId) : null,
      date: new Date(),
      license: BaseModel.license,
    });
  }

  /** Send one customer their outstanding reminder now (used by the button). */
  async sendReminder(customerId, { branchId, ctx = {}, dryRun = false, now = null } = {}) {
    const db = await BaseModel.getDb();
    const cust = await db
      .collection('customers')
      .findOne({ _id: oid(customerId), license: BaseModel.license });
    if (!cust) return { status: false, message: 'Customer not found' };
    const [balance] = await this.balanceRows({ customerId, branchId });
    if (balance?.currencyReview)
      return {
        status: false,
        data: { status: 'skipped_currency' },
        message: 'Check the currency of outstanding bills before sending a reminder.',
      };
    const due = balance ? balance.due : 0;
    if (due <= 0) return { status: true, data: { sent: 0 }, message: 'Nothing outstanding' };

    if (balance.canRemind !== true)
      return {
        status: false,
        data: { status: 'skipped_unverified', due },
        message: 'Check the original credit ledger before sending a reminder.',
      };

    const settings = await this.getSettings(branchId);
    const channel = settings.reminder_channel || 'sms';
    const phone = (cust.phone || '').toString().trim();
    const message = CreditService.renderReminder(settings.reminder_template, {
      name: cust.name,
      due,
      dueText: due.toFixed(balance.currencyDigits),
      currency: balance.currencyCode + ' ',
      shop: ctx.branchName || settings.branch_name || '',
    });
    const dayKey = (now ? new Date(now) : new Date()).toISOString().slice(0, 10);

    let status = 'skipped_nophone';
    let error = null;
    if (phone) {
      if (dryRun) status = 'dry_run';
      else {
        const r = await this._send(branchId, channel, phone, message);
        status = r && r.ok ? 'sent' : 'failed';
        error = r && r.ok ? null : (r && r.error) || 'send failed';
      }
    }
    await this._logReminder(db, {
      customerId,
      customerName: cust.name,
      phone,
      channel,
      due,
      status,
      error,
      message,
      dayKey,
      branchId,
    });
    return {
      status: status === 'sent' || status === 'dry_run',
      data: { status, due, channel },
      message:
        status === 'sent'
          ? 'Reminder sent'
          : status === 'dry_run'
            ? 'Dry run'
            : 'Reminder ' + status,
    };
  }

  /**
   * Remind every outstanding customer over the minimum due. Idempotent per day
   * (a customer is not reminded twice in one day) and wrapped per recipient so
   * one bad number cannot stop the run. A cron tick calls this per tenant.
   */
  async runReminders(branchId, { ctx = {}, dryRun = false, now = null, reviewed } = {}) {
    const settings = await this.getSettings(branchId, { review: reviewed !== undefined });
    if (reviewed !== undefined && !reviewedPolicy(settings.current_outlet, reviewed))
      return {
        status: false,
        message: policyError().message,
        data: { status: 'skipped_currency', sent: 0 },
      };
    if (!settings.reminder_enabled) {
      return { status: true, data: { sent: 0, skipped: 0 }, message: 'Reminders are off' };
    }
    const db = await BaseModel.getDb();
    if (settings.reminder_min_due > 0) {
      const outlet =
        branchId &&
        (await require('../helpers/customer-wallet').walletCurrency(
          db.collection('branches'),
          branchId,
          BaseModel.license
        ));
      if (!policyMatches(settings, outlet))
        return {
          status: false,
          message: policyError().message,
          data: { status: 'skipped_currency', sent: 0 },
        };
    }
    const remCol = db.collection('reminder_sends');
    const dayKey = (now ? new Date(now) : new Date()).toISOString().slice(0, 10);
    const { data: customers } = await this.outstanding(branchId, {
      minDue: settings.reminder_min_due,
    });

    let sent = 0;
    let failed = 0;
    let skipped = 0;
    for (const c of customers) {
      if (!c.canRemind) {
        skipped += 1;
        continue;
      }
      // once per customer per day
      const already = await remCol.findOne({
        customer_id: oid(c.customer_id),
        day_key: dayKey,
        license: BaseModel.license,
        status: { $in: ['sent', 'dry_run'] },
      });
      if (already) {
        skipped += 1;
        continue;
      }
      const r = await this.sendReminder(c.customer_id, { branchId, ctx, dryRun, now });
      const st = r.data && r.data.status;
      if (st === 'sent' || st === 'dry_run') sent += 1;
      else if (st === 'failed') failed += 1;
      else skipped += 1;
    }
    return {
      status: true,
      data: { total: customers.length, sent, failed, skipped, dryRun: !!dryRun },
      message: dryRun ? 'Reminder dry run complete' : 'Reminders sent',
    };
  }
}

module.exports = CreditService;
