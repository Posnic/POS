'use strict';

/*
 * The seam between an invoice and its sale (INVOICING_MODULE_DESIGN).
 *
 * An invoice never holds money; the sale does. This service is the ONE place
 * that reads a sale's payment state and repeats it onto the invoice, so the
 * two can never be reconciled in two different ways:
 *
 *   - after a sale is saved (created or edited) with source_invoice_id -
 *     including the one services/invoice-booking creates when an invoice
 *     is issued
 *   - after a pending sale is settled from the customer page
 *   - when a payment is recorded on the invoice itself, which pays down the
 *     SALE and its ledger rows, and then mirrors
 *
 * Every entry point is fire-safe: a mirror that fails must never fail the
 * sale it is mirroring. The sale is the truth; a stale invoice heals on the
 * next sync, a lost sale does not.
 *
 * Requires are lazy where they would be circular: sale.repository calls in
 * here after a settlement, and settling calls back into sale.repository.
 */

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const firstNumber = (...vals) => {
  for (const v of vals) {
    if (v == null || (typeof v === 'string' && !v.trim())) continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
};

/*
 * What a sale says about money, in the invoice's terms.
 *
 * The sale's own vocabulary is PHP-era: payment_status is 'Paid', 'Unpaid'
 * or 'Partialy Paid' (sic), payment_pending is what is still owed and
 * partial_balance what was paid. A parked cart (sale_process 'Hold') is not
 * a sale at all and yields nothing - an invoice must not read "unpaid" off
 * a cart somebody parked to answer the phone.
 */
function snapshotFromSale(sale) {
  if (!sale || !sale._id) return null;
  if (String(sale.sale_process || '') === 'Hold') return null;
  const total = round2(firstNumber(sale.sales_total, sale.total, sale.items_total));
  const status = String(sale.payment_status || 'Paid').trim();
  let paid;
  if (/^paid$/i.test(status)) {
    paid = total;
  } else if (/^unpaid$/i.test(status)) {
    paid = 0;
  } else {
    const pending = firstNumber(sale.payment_pending, total - firstNumber(sale.partial_balance));
    paid = total - pending;
  }
  paid = round2(Math.max(0, Math.min(total, paid)));
  return {
    sale_id: String(sale._id),
    sale_number: String(sale.sales_id || ''),
    payment_revision: sale.invoice_payment_receipts?.length || 0,
    total,
    paid_amount: paid,
    balance: round2(total - paid),
    payment_status: status,
  };
}

async function loadSale(saleId, filter = {}) {
  if (!saleId || !ObjectId.isValid(String(saleId))) return null;
  const db = await BaseModel.getDb();
  return db.collection('sales').findOne({ _id: new ObjectId(String(saleId)), ...filter });
}

function loadInvoiceSale(saleId, invoiceId, context = {}) {
  if (
    ![context.branchId, context.licenseId, invoiceId].every((value) =>
      ObjectId.isValid(String(value))
    )
  )
    return null;
  return loadSale(saleId, {
    branch_id: new ObjectId(String(context.branchId)),
    license: new ObjectId(String(context.licenseId)),
    source_invoice_id: { $in: [null, new ObjectId(String(invoiceId)), String(invoiceId)] },
  });
}

const contextOfSale = (sale) => ({
  branchId: sale.branch_id ? String(sale.branch_id) : null,
  licenseId: sale.license ? String(sale.license) : null,
  userName: String(sale.updated_by || sale.created_by || ''),
});

/*
 * Mirror one sale onto its invoice. `invoiceId` may be given (the invoice
 * page asking for a refresh) or read off the sale (the sale-side hooks).
 * Closes the quote chain too: an invoice born from a quote stamps that quote
 * converted with the same sale, so quote -> invoice -> sale reads end to end.
 */
async function syncSale(saleId, { invoiceId, context } = {}) {
  const sale = invoiceId
    ? await loadInvoiceSale(saleId, invoiceId, context)
    : await loadSale(saleId);
  if (!sale)
    return { synced: false, unavailable: true, message: 'Sale not found for this invoice' };
  const invId = invoiceId || sale.source_invoice_id;
  if (!invId || !ObjectId.isValid(String(invId))) {
    return { synced: false, message: 'No invoice on this sale' };
  }
  const snapshot = snapshotFromSale(sale);
  if (!snapshot) return { synced: false, message: 'A parked cart is not a sale' };

  const InvoiceRepository = require('../repositories/invoice.repository');
  const repo = new InvoiceRepository();
  const ctx = contextOfSale(sale);
  const r = await repo.applySaleSnapshot(String(invId), snapshot, ctx);
  if (!r.status) return { synced: false, message: r.message };

  try {
    const inv = await repo.getInvoice(String(invId), ctx);
    if (inv.status && inv.data && inv.data.source_quote_id) {
      const QuoteRepository = require('../repositories/quote.repository');
      await new QuoteRepository().transition(
        String(inv.data.source_quote_id),
        'convert',
        { sale_id: snapshot.sale_id },
        ctx
      );
    }
  } catch (e) {
    /* the quote's stamp is a courtesy; the invoice is already right */
    console.error('invoice-sync: quote chain skipped:', e.message);
  }
  return { synced: true, message: r.message, data: r.data };
}

/* Fire-safe: called from inside the sale save. */
async function afterSaleSaved(saleId) {
  try {
    return await syncSale(saleId);
  } catch (e) {
    console.error('invoice-sync.afterSaleSaved:', e.message);
    return { synced: false, message: e.message };
  }
}

/* Fire-safe: called after the customer page settles pending sales. */
async function afterSaleSettled(saleId) {
  try {
    return await syncSale(saleId);
  } catch (e) {
    console.error('invoice-sync.afterSaleSettled:', e.message);
    return { synced: false, message: e.message };
  }
}

function paymentAmount(value, balance) {
  const omitted = value === undefined || value === null || value === '';
  const numeric = typeof value === 'number' || typeof value === 'string';
  const amount = omitted ? balance : numeric ? round2(value) : 0;
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Enter the amount received' };
  if (amount > balance) {
    return { error: 'That is more than the ' + balance.toFixed(2) + ' still owed on this invoice' };
  }
  return { amount };
}

/*
 * Record a payment against an invoice = pay down its SALE.
 *
 * Full or partial: the amount defaults to the balance and may be less. The
 * sale's PHP-era fields move exactly as the customer page's settlement moves
 * them - partial_balance is what has been paid, payment_pending what is
 * still owed, payment_status the word - and with a customer on the sale the
 * ledger gets the two rows that page would have written by hand: a payment
 * received ('in'), and the sale's own row carrying the money consumed and
 * the pending that remains. The customer's balance is then recomputed from
 * the ledger, so their outstanding drops by exactly what was paid. Without
 * a customer (a walk-in invoice) there is no ledger to keep, and the sale
 * alone is written.
 *
 * The invoice keeps a NOTE of the payment (who, when, how, reference); the
 * money lives on the sale, and the mirror repeats it.
 */
// Only stable identifiers and denomination belong in this check. A successful
// collection changes the outstanding balance and must still allow safe replay.
const paymentFields = [
  'customer_id',
  'source_invoice_id',
  'currencyCode',
  'currency_code',
  'currency',
  'currencyDigits',
  'currency_digits',
  'sales_total',
  'total',
  'items_total',
];
function paymentIdentity(sale, invoice) {
  return require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        ...paymentFields.map((key) => sale[key] ?? null),
        invoice.invoice_id,
        invoice.customer_id,
        invoice.currencyCode,
        invoice.currency_code,
        invoice.currency,
        invoice.currencyDigits,
        invoice.currency_digits,
      ])
    )
    .digest('hex');
}
function validPaymentRequestId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value);
}

function ledgerConflict() {
  throw Object.assign(
    new Error(
      'The sale ledger needs reconciliation. Check the customer and debit before retrying.'
    ),
    { statusCode: 409, code: 'INVOICE_LEDGER_CONFLICT' }
  );
}

function paymentCustomer(sale) {
  return sale.customer_id && ObjectId.isValid(String(sale.customer_id))
    ? new ObjectId(String(sale.customer_id))
    : null;
}

async function saleDebit(transactions, saleKey, customerId) {
  const rows = await transactions
    .find(saleKey, {
      projection: { customer_id: 1, type: 1, pending: 1, amount: 1, sale_total: 1 },
    })
    .limit(2)
    .toArray();
  if (
    rows.length > 1 ||
    (rows.length &&
      (!(rows[0]._id instanceof ObjectId) ||
        rows[0].type !== 'out' ||
        !(rows[0].customer_id instanceof ObjectId) ||
        !customerId.equals(rows[0].customer_id)))
  )
    ledgerConflict();
  return rows[0];
}

// Read-only guidance for a new proposal. Confirmation must still check the
// ledger again, and an existing request can resume its own pending payment.
async function paymentReviewIssue(sale) {
  if (sale.invoice_payment_pending) return 'pending';
  const customerId = paymentCustomer(sale);
  if (!customerId) return null;
  const db = await BaseModel.getDb();
  const saleKey = { sale_id: sale._id, branch_id: sale.branch_id, license: sale.license };
  try {
    await saleDebit(db.collection('transaction'), saleKey, customerId);
  } catch (error) {
    if (error.code === 'INVOICE_LEDGER_CONFLICT') return 'ledger';
    throw error;
  }
  return null;
}

async function recordPayment(invoice, payment = {}, context = {}) {
  return collect(invoice, payment, context, false);
}

// Imported credit sales have an original debit but may have no invoice.
// Reuse the payment journal, drawer and recovery path without issuing an invoice.
async function recordCreditPayment(saleId, payment, context) {
  if (
    !payment ||
    !validPaymentRequestId(payment.request_id) ||
    ![saleId, context.branchId, context.licenseId, context.userId, payment.customer_id].every(
      (id) => ObjectId.isValid(String(id))
    )
  )
    return { status: false, message: 'Check the credit sale and customer.' };
  const filter = {
    branch_id: new ObjectId(String(context.branchId)),
    license: new ObjectId(String(context.licenseId)),
    customer_id: new ObjectId(String(payment.customer_id)),
    source_invoice_id: null,
    'external_sale.paymentBasis': 'customer-credit',
    'external_sale.creditCustomerId': String(payment.customer_id),
    payment_mode: 'Credit',
    sale_process: 'Add',
    del_status: 0,
    items_return_total: 0,
    wallet_settlement: null,
    is_deleted: { $ne: true },
  };
  if (payment.resume === true) {
    // Resume only a committed claim. Never take a second payment on recovery.
    const sale = await loadSale(saleId, filter);
    const pending = sale?.invoice_payment_receipts?.find(
      (entry) => entry.requestId === payment.request_id
    );
    if (!pending?.directCredit || sale.invoice_payment_pending !== pending.requestId)
      return { status: false, message: 'Refresh the receipt to check the payment.' };
    return collect(
      { sale_id: saleId },
      { ...pending.input, request_id: pending.requestId },
      { ...context, counterPayment: true, paymentClaimFilter: filter, resumeOnly: true },
      true
    );
  }
  if (
    !Number.isFinite(payment.amount) ||
    payment.amount <= 0 ||
    round2(payment.amount) !== payment.amount ||
    !Number.isFinite(payment.expected_balance) ||
    payment.expected_balance <= 0 ||
    !Number.isSafeInteger(payment.payment_revision) ||
    payment.payment_revision < 0 ||
    !['Bank transfer', 'Cash', 'Card', 'Cheque', 'UPI', 'Other'].includes(payment.method) ||
    (payment.reference !== undefined &&
      (typeof payment.reference !== 'string' || payment.reference.length > 80))
  )
    return { status: false, message: 'Review the customer, balance and amount received.' };
  return collect(
    { sale_id: saleId },
    { ...payment, register_id: payment.register_id ?? null },
    {
      ...context,
      counterPayment: true,
      reviewedBalance: payment.expected_balance,
      paymentClaimFilter: filter,
    },
    true
  );
}

async function collect(invoice, payment, context, direct) {
  if (!invoice || !invoice.sale_id) {
    return { status: false, data: null, message: 'Issue the invoice first' };
  }
  if (payment.request_id !== undefined && !validPaymentRequestId(payment.request_id))
    return { status: false, message: 'Invalid payment request ID' };
  const drawer = require('./invoice-register');
  const normalized = {
    amount: payment.amount == null || payment.amount === '' ? null : Number(payment.amount),
    method: String(payment.method || '')
      .trim()
      .slice(0, 40),
    reference: String(payment.reference || '')
      .trim()
      .slice(0, 80),
    note: String(payment.note || '')
      .trim()
      .slice(0, 200),
  };
  if (normalized.amount !== null && !['number', 'string'].includes(typeof payment.amount)) {
    return { status: false, message: 'Enter the amount received' };
  }
  const db = await BaseModel.getDb();
  const sales = db.collection('sales');
  const sale = direct
    ? await loadSale(invoice.sale_id, context.paymentClaimFilter)
    : await loadInvoiceSale(invoice.sale_id, invoice._id, context);
  if (direct && !sale)
    return { status: false, message: 'This credit sale is unavailable. Refresh Sales History.' };
  if (!sale) return { status: false, message: 'The sale behind this invoice was not found' };
  if (context.reviewedIdentity && paymentIdentity(sale, invoice) !== context.reviewedIdentity)
    throw Object.assign(new Error('The invoice or customer changed. Review the payment again.'), {
      statusCode: 409,
    });
  const requestId =
    payment.request_id ?? sale.invoice_payment_pending ?? new ObjectId().toHexString();
  const scope = { branch_id: sale.branch_id, license: sale.license };
  const identity = { _id: sale._id, ...scope };
  const customerId = paymentCustomer(sale);
  const transactions = db.collection('transaction');
  const saleKey = { sale_id: sale._id, ...scope };
  let entry = sale.invoice_payment_receipts?.find((row) => row.requestId === requestId);
  if (entry) {
    if (context.beforePayment) await context.beforePayment();
    if (
      entry.register_id &&
      context.counterPayment &&
      payment.register_id !== undefined &&
      String(entry.register_id) !== payment.register_id
    ) {
      return {
        status: false,
        message: 'Check the payment on its original register before continuing.',
      };
    }
    if (Object.keys(normalized).some((key) => normalized[key] !== entry.input[key])) {
      return {
        status: false,
        message: 'This payment request was already used with different details',
      };
    }
    if (sale.invoice_payment_pending !== requestId) {
      return {
        status: true,
        data: { already: true, amount: entry.amount, balance: entry.balance },
        message: 'Payment already recorded',
      };
    }
  } else {
    if (direct && context.resumeOnly)
      return { status: false, message: 'Refresh the receipt to check the payment.' };
    if (sale.invoice_payment_pending) {
      const pending = sale.invoice_payment_receipts?.find(
        (row) => row.requestId === sale.invoice_payment_pending
      );
      if (!pending) return { status: false, message: 'The pending payment needs reconciliation' };
      const recovered = await collect(
        invoice,
        { ...pending.input, request_id: pending.requestId },
        context,
        direct
      );
      if (!recovered.status) return recovered;
      return {
        status: false,
        message:
          'An earlier payment was submitted. Refresh the invoice and review the remaining balance.',
      };
    }
    const before = snapshotFromSale(sale);
    if (!before) return { status: false, message: 'A parked cart cannot be paid' };
    if (before.balance <= 0) {
      if (context.beforePayment) await context.beforePayment();
      if (payment.request_id) return { status: false, message: 'This invoice is already paid' };
      await syncSale(sale._id, { invoiceId: String(invoice._id), context });
      return { status: true, data: { already: true }, message: 'This invoice is already paid' };
    }
    if (context.reviewedBalance !== undefined && context.reviewedBalance !== before.balance) {
      return {
        status: false,
        message: 'The outstanding balance changed. Review the payment again.',
      };
    }
    if (
      context.counterPayment &&
      payment.payment_revision !== undefined &&
      payment.payment_revision !== before.payment_revision
    ) {
      return {
        status: false,
        message: 'The invoice balance changed. Refresh and review the payment.',
      };
    }
    const { amount, error } = paymentAmount(payment.amount, before.balance);
    if (error) return { status: false, message: error };
    const balance = round2(before.balance - amount);
    const debit = customerId ? await saleDebit(transactions, saleKey, customerId) : null;
    if (direct) {
      if (
        !debit ||
        debit.pending !== before.balance ||
        debit.amount !== before.paid_amount ||
        debit.sale_total !== before.total
      )
        ledgerConflict();
      if (
        await db
          .collection('invoices')
          .findOne(
            { ...scope, sale_id: { $in: [sale._id, String(sale._id)] } },
            { projection: { _id: 1 } }
          )
      )
        return { status: false, message: 'Record this payment on the linked invoice.' };
      const customer = await db.collection('customers').findOne(
        {
          _id: customerId,
          license: sale.license,
          $or: [{ branch_id: sale.branch_id }, { 'branch_access.branch_id': sale.branch_id }],
          is_deleted: { $ne: true },
          del_status: { $nin: [1, '1', true] },
        },
        { projection: { _id: 1 } }
      );
      if (!customer) return { status: false, message: 'Check the customer assigned to this sale.' };
    }
    entry = {
      customerId,
      ...(direct ? { directCredit: true } : {}),
      existingDebit: !!debit,
      requestId,
      input: normalized,
      amount,
      balance,
      previous: before.balance,
      total: before.total,
      date: new Date(),
      by: String(context.userName || ''),
      ledgerId: new ObjectId(),
      debitId: debit?._id ?? new ObjectId(),
    };
    // Authorization must follow every asynchronous lookup for a new claim.
    // Once claimed, finish the same payment without splitting its writes.
    if (context.beforePayment) await context.beforePayment({ newClaim: true });
    const lock = await drawer.reserve(db, context, payment, sale, invoice, entry);
    if (lock) entry.register_lock = lock;
    const claim = await sales.updateOne(
      {
        // The database may receive the claim after the signed review expires.
        ...context.paymentClaimFilter,
        ...identity,
        customer_id: { $eq: sale.customer_id ?? null },
        ...(context.reviewedIdentity
          ? Object.fromEntries(paymentFields.map((key) => [key, { $eq: sale[key] ?? null }]))
          : {}),
        invoice_payment_pending: null,
        'invoice_payment_receipts.requestId': { $ne: requestId },
        ...(lock ? { cancelled_invoice_attempts: { $ne: lock.attempt } } : {}),
        payment_pending: sale.payment_pending ?? null,
        payment_status: sale.payment_status ?? null,
        partial_balance: sale.partial_balance ?? null,
        sales_total: sale.sales_total ?? null,
      },
      {
        $set: {
          partial_balance: round2(before.paid_amount + amount),
          ...(sale.external_sale?.paymentBasis === 'customer-credit'
            ? { paid_amount: round2(before.paid_amount + amount) }
            : {}),
          payment_pending: balance,
          payment_status: balance > 0 ? 'Partialy Paid' : 'Paid',
          updated_date: entry.date,
          updated_by: entry.by,
          invoice_payment_pending: requestId,
        },
        $push: { invoice_payment_receipts: entry },
        ...(customerId ? { $inc: { wallet_amount: amount } } : {}),
      }
    );
    if (claim.matchedCount === 0) {
      if (lock)
        await drawer.finish(
          db.collection('cashregister'),
          { _id: entry.register_id, ...scope },
          lock.attempt,
          null
        );
      if (context.beforePayment) await context.beforePayment();
      const current = await sales.findOne(identity, {
        projection: { 'invoice_payment_receipts.requestId': 1 },
      });
      if (current?.invoice_payment_receipts?.some((row) => row.requestId === requestId)) {
        return collect(invoice, { ...payment, request_id: requestId }, context, direct);
      }
      return {
        status: false,
        message: 'The invoice balance changed. Refresh and review the payment.',
      };
    }
  }

  if (entry.register_id) await drawer.publish(db.collection('cashregister'), sale, entry);
  const { amount, balance: pendingAfter, date: now, by: userName } = entry;
  const { method, reference, note } = entry.input;
  if (Object.hasOwn(entry, 'customerId') && String(entry.customerId) !== String(customerId))
    ledgerConflict();
  if (customerId) {
    const own = await saleDebit(transactions, saleKey, customerId);
    // Older pending requests generated an unused debitId even for existing rows.
    const debitId = !Object.hasOwn(entry, 'existingDebit') && own ? own._id : entry.debitId;
    if (own ? !(own._id instanceof ObjectId && own._id.equals(debitId)) : entry.existingDebit)
      ledgerConflict();
    const debitKey = { _id: debitId, ...saleKey, customer_id: customerId, type: 'out' };
    /* The sale's own row exists only for sales tendered as partial; an
       unpaid sale never wrote one. It must exist to carry the money
       consumed and the pending that remains. */
    if (!own) {
      await transactions.updateOne(
        debitKey,
        {
          $setOnInsert: {
            sale_id: sale._id,
            customer_id: customerId,
            customer_name: String(sale.customer_name || ''),
            transaction_image: 'category.svg',
            branch_id: sale.branch_id || null,
            license: sale.license,
            amount: 0,
            type: 'out',
            pending: entry.previous,
            sale_total: entry.total,
            description: 'Add sale',
            date: now,
            created_date: now,
            updated_date: now,
          },
        },
        { upsert: true }
      );
    }
    const applied = await transactions.updateOne(
      { ...debitKey, invoice_payment_ids: { $ne: requestId } },
      {
        $push: { invoice_payment_ids: requestId },
        $inc: { amount },
        $set: { pending: pendingAfter, updated_date: now },
      }
    );
    if (
      !applied.matchedCount &&
      !(await transactions.findOne(
        { ...debitKey, invoice_payment_ids: requestId },
        { projection: { _id: 1 } }
      ))
    )
      ledgerConflict();
    const description =
      (direct
        ? 'Order ' + (sale.external_sale.sourceOrder?.reference || sale.sales_id)
        : 'Invoice ' + (invoice.invoice_id || '')) +
      (pendingAfter > 0 ? ' part payment' : ' paid') +
      (method ? ' - ' + method : '') +
      (reference ? ' (' + reference + ')' : '');
    /* Payment received: the row the customer page's "add transaction" writes. */
    await transactions.updateOne(
      { _id: entry.ledgerId },
      {
        $setOnInsert: {
          sale_id: '',
          customer_id: customerId,
          customer_name: String(sale.customer_name || ''),
          customer_phone: String(sale.customer_phone || ''),
          branch_id: sale.branch_id || null,
          branch_name: String(sale.branch_name || ''),
          amount,
          type: 'in',
          pending: 0,
          description,
          transaction_image: '',
          date: now,
          created_date: now,
          updated_date: now,
          license: sale.license,
          ...(direct ? { credit_sale_id: sale._id } : { invoice_id: invoice._id }),
        },
      },
      { upsert: true }
    );
    /* customer balance = money in - money out, the same sum the customer
       page and the transaction endpoint compute */
    const filter = { customer_id: customerId, license: sale.license };
    if (sale.branch_id) filter.branch_id = sale.branch_id;
    const agg = await transactions
      .aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            totalIn: { $sum: { $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0] } },
            totalOut: { $sum: { $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0] } },
          },
        },
      ])
      .toArray();
    const balance = agg.length ? round2((agg[0].totalIn || 0) - (agg[0].totalOut || 0)) : 0;
    await db
      .collection('customers')
      .updateOne(
        { _id: customerId, license: scope.license },
        { $set: { balance, updated_date: now } }
      );
  }

  let synced;
  if (!direct) {
    const InvoiceRepository = require('../repositories/invoice.repository');
    const repo = new InvoiceRepository();
    const recorded = await repo.recordPayment(
      String(invoice._id),
      { request_id: requestId, amount, method, reference, note, date: now, by: userName },
      context
    );
    if (!recorded.status) throw new Error(recorded.message);
    synced = await syncSale(sale._id, { invoiceId: String(invoice._id), context });
    if (!synced.synced) throw new Error(synced.message);
  }
  await sales.updateOne(
    { ...identity, invoice_payment_pending: requestId },
    { $unset: { invoice_payment_pending: '' } }
  );
  /* the word comes from what was just written, not from the mirror's reply -
     the reply is the same truth a moment later, but the message must not
     depend on a round trip */
  const word = pendingAfter > 0 ? 'partial' : 'paid';
  return {
    status: true,
    data: { amount, balance: pendingAfter, ...(synced?.data || {}) },
    message:
      'Payment of ' +
      amount.toFixed(2) +
      (direct ? ' recorded - sale ' : ' recorded - invoice ') +
      (word === 'partial' ? 'partially paid, ' + pendingAfter.toFixed(2) + ' still due' : word),
  };
}

module.exports = {
  paymentIdentity,
  paymentReviewIssue,
  loadInvoiceSale,
  snapshotFromSale,
  paymentAmount,
  validPaymentRequestId,
  syncSale,
  afterSaleSaved,
  afterSaleSettled,
  recordPayment,
  recordCreditPayment,
  _round2: round2,
};
