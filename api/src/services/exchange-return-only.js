'use strict';

const { ObjectId } = require('mongodb');
const { toMinor } = require('../utils/currency');
const { verifyApproval } = require('../utils/approval-token.util');

function reconciled(session, sale, saved, row) {
  if (!session || !Array.isArray(session.register_sales)) return false;
  const rows = session.register_sales;
  if (rows.some(item => String(item.sales_id ?? item.sale_id) === String(saved.replacement))) return false;
  const local = String(sale.cashregister_id) === saved.register;
  const matches = rows.filter(item => local ? String(item.sales_id ?? item.sale_id) === saved.original :
    item.refund_id === saved.returnId && String(item.refund_sale_id) === saved.original);
  if (matches.length !== 1) return false;
  const [entry] = matches;
  const minor = value => toMinor(value, row.exchange);
  const credit = minor(saved.credit);
  const total = local ? sale.items_return.reduce((sum, block) => {
    const other = block.returnArray;
    if (other.cashregister_id && String(other.cashregister_id) !== saved.register) return sum;
    return sum + minor(other.itemsTotalAmount);
  }, 0) : credit;
  const net = local ? minor(sale.sales_total) - total : -credit;
  const tender = entry.multi_payment;
  if (!Number.isFinite(entry.register_amount) || !Number.isFinite(entry.registerItems_return_total) ||
      minor(entry.registerItems_return_total) !== total || minor(entry.register_amount) !== net) return false;
  const method = saved.terminal ? 'Card' : 'Wallet';
  if (!saved.allocation) {
    const singleMethod = saved.terminal ? 'Card' : 'Cash';
    return Number.isFinite(tender?.[singleMethod]) && Object.keys(tender).length === 1 &&
      minor(tender[singleMethod]) === net;
  }
  const limits = require('./return-allocation').remaining(sale, saved.register);
  if (limits?.method !== method || !Number.isFinite(tender?.[method])) return false;
  const single = sale.payment_mode === 'Wallet';
  return Object.keys(tender).length === (single ? 1 : 2) &&
    (single || Number.isFinite(tender.Cash)) &&
    minor(tender.Cash ?? 0) === (local ? limits.cash : -minor(saved.allocation.Cash)) &&
    minor(tender[method]) === (local ? limits.other : -minor(saved.allocation[method]));
}

const rewards = require('./exchange-points');
const fingerprint = require('../utils/order-request-fingerprint');
const claimKey = (branch, saved) => ({ ...branch, _id: new ObjectId(saved.walletTransfer.customer),
  token: saved.walletTransfer.token, sale_id: saved.replacement });

async function walletReady(db, branch, scope, saved, sale) {
  const ledger = await require('./wallet-return').readLedger(db, sale, scope);
  if (!ledger || await db.collection('transaction').findOne({ ...branch, sale_id: saved.replacement })) return false;
  const payment = saved.walletTransfer;
  if (!payment) return true;
  const claim = await db.collection('wallet_checkouts').findOne(claimKey(branch, saved));
  return !!claim && payment.customer === String(sale.customer_id) && claim.amount === payment.amount &&
    claim.total === payment.total && claim.before === ledger.buyer.balance &&
    String(claim.previous ?? '') === String(ledger.buyer.lastWalletSale ?? '');
}

// The origin journal proves a rejected replacement and completed compensation.
// Never infer that outcome from a missing or not-yet-replicated sale.
module.exports = async function retain({ db, branch, identity, scope, saved, input, operation, uncertain }) {
  const { original, originalNumber, returnId, returnNumber, credit, replacement, register, actor } = saved;
  const { allocation, plan, terminal } = saved;
  const wallet = allocation && !terminal;
  const expected = terminal ? (allocation ? 'Cash, Card' : 'Card') : wallet ? 'Wallet' : 'Cash';
  if (terminal) {
    const refund = input.exchangeSplit?.refund, payment = input.exchangeSplit?.payment;
    if (!scope.manualMethods?.includes('Card') || !!allocation !== !!input.exchangeSplit ||
        (allocation && (!input.exchangeSplit.card || fingerprint(refund) !== fingerprint(allocation))) ||
        terminal.refundCard !== (refund?.Card ?? credit) || terminal.refundCash !== (refund?.Cash ?? 0) ||
        terminal.paymentCard !== (payment?.Card ?? input.sales_total) || terminal.paymentCash !== (payment?.Cash ?? 0) ||
        (terminal.refundCard > 0 && input.cardRefundConfirmed !== true) ||
        (terminal.paymentCard > 0 && input.cardPaymentConfirmed !== true)) return uncertain();
  }
  const details = { ...(terminal ? { terminal } : {}), ...(allocation ? { allocation } : {}),
    ...(plan ? { points: { removed: plan.movements.removed, restored: plan.movements.restored } } : {}) };
  if (!scope.register || scope.registerUnavailable || scope.register.id !== register ||
      String(scope.userId) !== actor || (input.customer_id && !scope.customerAccess) ||
      original !== input.exchangeReturn.id || originalNumber !== input.originalNumber ||
      (input.exchangeReturn.method ?? 'Cash') !== expected ||
      (wallet ? !scope.walletAccess || !input.exchangeSplit?.wallet ||
        fingerprint(input.exchangeSplit.refund) !== fingerprint(allocation) ||
        (saved.walletTransfer?.amount ?? 0) !== input.exchangeSplit.payment.Wallet : !terminal && !!input.exchangeSplit) ||
      (plan && (String(plan.customer) !== input.customer_id || String(plan.replacement) !== String(replacement))) ||
      !Number.isFinite(credit) || credit <= 0 || input.exchangeCredit !== credit) return uncertain();
  const success = () => ({ status: 200, body: { type: 'success', message: 'Return kept. No replacement sale.',
    data: { return_only: true, _id: original, original_id: original, sale_number: originalNumber,
      credit, ...details, return_id: returnNumber, request_id: input.idempotencyKey } } });
  if (saved.state === 'returned') return success();
  const sales = db.collection('sales');
  const filter = { ...branch, _id: new ObjectId(original), sales_id: originalNumber, is_deleted: { $ne: true } };
  const sale = await sales.findOne(filter);
  const rows = sale?.items_return?.filter(block => String(block.returnArray?.returnObjId) === returnId);
  if (rows?.length !== 1 || sale.register_review_required || sale.payment_correction_pending ||
      String(sale.customer_id || '') !== (input.customer_id || '') ||
      (terminal ? sale.wallet_amount || !sale.manual_card_amount ||
        sale.payment_corrections?.length || sale.paid_bill_corrections?.length ||
        (!allocation && (sale.payment_mode !== 'Card' || sale.manual_card_amount !== sale.sales_total ||
          Object.keys(sale.multi_payment || {}).length !== 1 || sale.multi_payment.Card !== sale.sales_total)) :
        sale.manual_card_amount || (wallet ? !sale.wallet_amount : sale.wallet_amount ||
          Object.keys(sale.multi_payment || {}).length !== 1 || sale.multi_payment.Cash !== sale.sales_total)))
    return uncertain();
  const row = rows[0].returnArray;
  if (row.returnId !== returnNumber || String(row.cashregister_id) !== register || row.itemsTotalAmount !== credit ||
      row.review_required || row.manual_refund_method !== (terminal?.refundCard > 0 ? 'Card' : undefined) || fingerprint(row.refund_allocation) !== fingerprint(allocation) ||
      (row.points_reversed ?? 0) !== (plan?.movements.removed ?? 0) ||
      (row.points_restored ?? 0) !== (plan?.movements.restored ?? 0) ||
      await sales.findOne({ ...branch, _id: replacement }, { projection: { _id: 1 } })) return uncertain();
  // A lost acknowledgement after the atomic receipt change can be recovered
  // from the matching audit fact. Status checks do not write the journal.
  if (row.exchange_resolution) {
    const fact = row.exchange_resolution;
    return !row.exchange && fact.outcome === 'return_only' && fact.replacement_id === String(replacement) &&
      fact.cashier_id === actor && fact.approved_by ? success() : uncertain();
  }
  if (row.exchange?.replacement_id !== String(replacement) || row.exchange.completed ||
      fingerprint(row.exchange.points) !== fingerprint(plan?.movements) || row.exchange.price !== input.sales_total) return uncertain();
  const session = await db.collection('cashregister').findOne({ ...branch, _id: new ObjectId(register),
    register_status: 'Opened', lock_device_id: scope.deviceId, current_user_id: { $in: [new ObjectId(actor), actor] },
    'payment_correction_locks.0': { $exists: false } }, { projection: { register_sales: 1 } });
  if (!reconciled(session, sale, saved, row)) return uncertain();
  const commands = db.collection('sale_exchange_commands');
  const resume = ['retaining', 'releasing'].includes(saved.state);
  const review = outcome => ({ status: 409, body: { message: 'Review the original return.', data: {
    submission_outcome: outcome, return_id: returnNumber, return_object_id: returnId, credit, ...details,
  } } });
  if (wallet && saved.state !== 'releasing' && !await walletReady(db, branch, scope, saved, sale)) return uncertain();
  if (plan && !resume && !await rewards.returnReady(db, branch, plan)) return uncertain();
  if (operation !== 'return-only') return review(resume ? 'return_pending' : saved.state);
  let state = saved.state;
  let approvedBy = saved.approvedBy;
  if (!resume) {
    // These amounts are a manager attestation about external records.
    // No authorization, void or refund is sent to a terminal here.
    if (terminal && fingerprint(input.terminalReview) !== fingerprint(terminal)) return review(state);
    const approval = verifyApproval(input.refundApproval);
    if (!approval || approval.action !== 'refund' || approval.cashier_user_id !== actor ||
        approval.entity_id !== returnId || !approval.approved_by_user_id) return review(state);
    approvedBy = approval.approved_by_user_id;
    if (wallet || plan) {
      const started = await commands.updateOne({ ...identity, state }, { $set: { state: 'retaining', approvedBy } });
      if (!started.matchedCount) return uncertain();
      state = 'retaining';
    }
  }
  if (!approvedBy) return uncertain();
  // Keep the original approval and movement IDs across a lost acknowledgement.
  // A status read never posts points or releases either reservation.
  try {
    if (state === 'retaining') {
      if (plan && !await rewards.postReturn(db, branch, plan, sale, row)) return uncertain();
      const posted = await commands.updateOne({ ...identity, state }, { $set: { state: 'releasing' } });
      if (!posted.matchedCount) return uncertain();
      state = 'releasing';
    }
    if (state === 'releasing') {
      if (saved.walletTransfer) await db.collection('wallet_checkouts').deleteOne(claimKey(branch, saved));
      if (plan) await rewards.release(db, branch, plan);
    }
  } catch {
    return review('return_pending');
  }
  const at = new Date();
  const fact = { outcome: 'return_only', replacement_id: String(replacement), cashier_id: actor,
    approved_by: approvedBy, at, ...(terminal ? { terminal_review: terminal } : {}), proposed: row.exchange };
  const updated = await sales.updateOne({ ...filter, updated_date: sale.updated_date,
    items_return: { $elemMatch: { returnArray: row } } },
  { $unset: { 'items_return.$.returnArray.exchange': '' },
    $set: { 'items_return.$.returnArray.exchange_resolution': fact, updated_date: at } });
  if (!updated.matchedCount) return uncertain();
  await commands.updateOne({ ...identity, state },
    { $set: { state: 'returned', finished_at: at } });
  return success();
};
