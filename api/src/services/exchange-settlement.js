'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const returns = require('./modern-return');
const points = require('./exchange-points');
const { tenders } = require('./exchange-split');
const service = require('./sale.service');

const refuse = (message, status = 409) => ({
  status, body: { message, data: { submission_outcome: 'not_saved' } },
});
const uncertain = () => ({
  status: 409,
  body: { message: 'Check both receipts, stock and the drawer before continuing. Do not repeat the exchange.',
    data: { submission_outcome: 'review' } },
});

// Never copy the execution journal to a second installation. A repeat
// request reads its original result, even if prices or the receipt changed.
async function open(db, scope, input, operation) {
  const { idempotencyKey, ...request } = input;
  if (operation === 'return-only') delete request.terminalReview;
  delete request.refundApproval;
  delete request.discountApproval;
  if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey) ||
      typeof input.exchangeRevision !== 'string' || !input.exchangeReturn?.id)
    return { response: refuse('Review the exchange again.', 422) };
  const branch = { license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId) };
  const actor = String(scope.userId);
  // The payload helper excludes the transport field idempotencyKey. Include
  // its value explicitly as the request identity, separately from the payload.
  const identity = { _id: fingerprint({ shop: String(branch.license), branch: String(branch.branch_id),
    actor, requestId: idempotencyKey }) };
  const hash = fingerprint({ request, device: scope.deviceId, shift: scope.register?.id });
  const commands = db.collection('sale_exchange_commands');
  const sales = db.collection('sales');
  async function recover() {
    const saved = await commands.findOne(identity);
    if (!saved) return null;
    if (saved.hash !== hash) return uncertain();
    if (saved.state === 'refused') {
      const rejected = refuse('Review the exchange again.');
      rejected.body.type = 'error';
      rejected.body.data.request_id = idempotencyKey;
      return rejected;
    }
    if (saved.state === 'points' || saved.state === 'points_applied') {
      if (!scope.customerAccess || scope.registerUnavailable || !scope.register ||
          String(saved.plan.customer) !== input.customer_id) return uncertain();
      return operation === 'points' ? finishPoints(saved) : pending(saved.result.points);
    }
    if (['cash_review', 'terminal_review', 'account_review', 'retaining', 'releasing', 'returned'].includes(saved.state))
      return require('./exchange-return-only')({ db, branch, identity, scope, saved, input, operation, uncertain });
    if (saved.state === 'linking') return checkLinks(saved);
    if (saved.state === 'started') {
      // The sale may be complete even if the last journal update failed.
      // Confirm both links and the post-register marker. No effect replay.
      const row = await sales.findOne({ ...branch, _id: saved.replacement, is_deleted: { $ne: true },
        'exchange_origin.sale_id': saved.original, 'exchange_origin.completed': true });
      if (!row) {
        // One visible return does not establish that a second writer failed.
        // Report its reference, but never restart payment or release the journal.
        if (!scope.register || scope.registerUnavailable || (input.customer_id && !scope.customerAccess))
          return uncertain();
        const first = await sales.findOne({ ...branch, _id: new ObjectId(saved.original), is_deleted: { $ne: true },
          'items_return.returnArray.exchange.replacement_id': String(saved.replacement) });
        const rows = first?.items_return?.filter(item =>
          item.returnArray?.exchange?.replacement_id === String(saved.replacement));
        if (rows?.length !== 1 || !rows[0].returnArray.returnId) return uncertain();
        const review = uncertain();
        review.body.data.return_id = rows[0].returnArray.returnId;
        return review;
      }
      const link = row.exchange_origin;
      const original = await sales.findOne({ ...branch, _id: new ObjectId(saved.original),
        items_return: { $elemMatch: {
          'returnArray.exchange.replacement_id': String(saved.replacement),
          'returnArray.exchange.completed': true,
          'returnArray.returnId': link.return_id,
          'returnArray.returnObjId': new ObjectId(link.return_object_id),
        } },
      });
      if (!original || !require('./exchange-receipts').verified(original, row)) return uncertain();
      return { status: 200, body: { type: 'success', data: {
        _id: String(row._id), sale_number: row.sales_id, original_id: saved.original,
        return_id: link.return_id, credit: link.credit, price: link.price,
        ...(input.exchangeSplit ? { split: input.exchangeSplit } : {}),
        ...(row.manual_card_amount > 0 || input.exchangeSplit?.refund.Card > 0 ? { manualCard: true } : {}),
        difference: link.difference, direction: link.direction, duplicate: true,
      } } };
    }
    if (saved.state !== 'done') return uncertain();
    return { status: 200, body: { type: 'success', data: { ...saved.result, duplicate: true } } };
  }
  const existing = await recover();
  if (existing) return { response: existing };

  async function settle({ reviewed, pricing, payload, authorize, audit }) {
    const review = reviewed.body;
    if (review.revision !== input.exchangeRevision || !reviewed.returnConfirmation ||
        !scope.register || !scope.deviceId || review.price <= 0)
      return refuse('Review the return, replacement and current register again.');
    if (review.exchangeBuyer && (!scope.customerAccess || !reviewed.customerSnapshot ||
        review.exchangeBuyer.id !== payload.customer_id)) return refuse('Check the original customer.');
    const card = review.manualCard === true;
    const { split } = review;
    const wallet = !!split?.wallet;
    const refundCard = split ? split.refund.Card > 0 : card;
    const paymentCard = split ? split.payment.Card > 0 : card;
    const payment = split ? tenders(split.payment) : { [card ? 'Card' : 'Cash']: review.price };
    const method = Object.keys(payment).join(', ');
    if (fingerprint({ split }) !== fingerprint({ split: input.exchangeSplit }) ||
        ((split || card || input.exchangeCredit !== undefined) && input.exchangeCredit !== review.credit) ||
        ((split || card) && (wallet ? !scope.walletAccess : !scope.manualMethods?.includes('Card'))) ||
        input.cardRefundConfirmed !== (refundCard ? true : undefined) ||
        input.cardPaymentConfirmed !== (paymentCard ? true : undefined))
      return refuse('Verify the original refund and the replacement payment separately.', 422);
    const original = await returns.review(db, scope, {
      id: review.id, forExchange: true, lines: input.exchangeReturn.lines, revision: input.exchangeReturn.revision,
      cash: input.exchangeReturn.cash, confirm: reviewed.returnConfirmation, cardRefundConfirmed: input.cardRefundConfirmed,
    }, true);
    if (!original.command || original.command.refund_preview !== review.credit ||
        (original.command.manual_refund_method === 'Card') !== refundCard)
      return refuse('The original receipt changed.');
    if (!authorize()) return refuse('Manager approval required.', 403);
    const replacement = new ObjectId();
    const plan = reviewed.rewards && points.prepare(reviewed.rewards, payload.customer_id, replacement, scope);
    const link = { ...(plan ? { points: plan.movements } : {}), replacement_id: String(replacement), price: review.price,
      difference: review.difference, direction: review.direction, currencyCode: review.currencyCode,
      currencyDigits: review.currencyDigits };
    try {
      await commands.insertOne({ ...identity, ...branch, actor, hash, original: review.id,
        replacement, register: scope.register.id, state: 'started', created_at: new Date() });
    } catch (error) {
      if (error.code !== 11000) throw error;
      return (await recover()) || uncertain();
    }
    let refund, inserting = false, reserving = false, rejectedInsert = false;
    const walletTransfer = payment.Wallet > 0 ? { customer: payload.customer_id, saleId: replacement, token: new ObjectId(),
      amount: payment.Wallet, total: review.price } : undefined;
    const exchange = {
      walletTransfer,
      check(actual, document) {
        if (fingerprint(actual) !== fingerprint(pricing) || document.sales_total !== review.price ||
            document.payment_status !== 'Paid' || document.cashregister_id !== scope.register.id ||
            fingerprint(document.multi_payment || {}) !== fingerprint(payment) || document.payment_mode !== method ||
            (document.manual_card_amount ?? 0) !== (payment.Card ?? 0) ||
            (review.exchangeBuyer && (String(document.customer_id) !== review.exchangeBuyer.id ||
              document.customer_name !== review.exchangeBuyer.name.trim())) ||
            (wallet && (document.wallet_amount ?? 0) !== (payment.Wallet ?? 0)))
          throw new Error('Replacement pricing changed.');
        reserving = true;
      },
      async bind(document) {
        // Stock was reserved by the normal sale writer. Only now attempt
        // the original return, under its existing revision and receipt lock.
        const result = await service.returnSalesOrder(original.command, { deviceId: scope.deviceId, exchange: link, walletTransfer, exchangePoints: plan });
        if (!result.status || result.data?.review_required?.length) throw new Error('Return not confirmed.');
        refund = result.data;
        await audit(refund, replacement);
        document._id = replacement;
        if (plan?.award) document.loyalty_award = plan.award;
        document.exchange_origin = { sale_id: review.id, number: review.number,
          return_id: refund.return_id, return_object_id: refund.sale_id,
          credit: review.credit, price: review.price, direction: review.direction, difference: review.difference };
        inserting = true;
      },
      async checkInsert(error) {
        if (!inserting) return null;
        // An acknowledgement can be lost after the insert. Never put stock
        // back on an ambiguous error or repeat a refund.
        const row = await sales.findOne({ ...branch, _id: replacement,
          'exchange_origin.return_object_id': refund.sale_id });
        // A server validation rejection identifies the exact failed insert.
        // Only then let the sale writer release the unused stock reservation.
        if (!row && error?.code === 121 && String(error.errInfo?.failingDocumentId) === String(replacement)) {
          rejectedInsert = true;
          return null;
        }
        if (!row) throw error;
        return row;
      },
      async stockReleased() {
        // The existing return is final. Only a positively rejected
        // replacement with all its reservations restored can be abandoned.
        const manual = card || (split && !wallet);
        const method = wallet ? 'Wallet' : split ? 'Cash, Card' : card ? 'Card' : 'Cash';
        if (!rejectedInsert || !refund || refund.review_required?.length ||
            input.exchangeCredit !== refund.return_amount || (input.exchangeReturn.method ?? 'Cash') !== method) return;
        const terminal = manual && {
          refundCard: split ? split.refund.Card : review.credit, refundCash: split?.refund.Cash ?? 0,
          paymentCard: split ? split.payment.Card : review.price, paymentCash: split?.payment.Cash ?? 0,
        };
        await commands.updateOne({ ...identity, state: 'started' }, { $set: {
          state: terminal ? 'terminal_review' : wallet || plan ? 'account_review' : 'cash_review',
          ...(terminal ? { terminal, ...(split ? { allocation: split.refund } : {}) } : {}),
          ...(wallet ? { allocation: split.refund, walletTransfer: walletTransfer ?? null } : {}),
          ...(plan ? { plan } : {}), returnId: refund.sale_id, returnNumber: refund.return_id,
          credit: refund.return_amount, originalNumber: review.number,
        } });
      },
    };
    const answer = await service.processSale({
      ...payload, ...reviewed.customerSnapshot, register_id: scope.register.id, payment_mode: method,
      ...(paymentCard ? { modern_split: true } : {}),
      ...(walletTransfer ? { wallet_check: true, partial_check: true, partial_balance: review.price } : {}),
      multi_payment: payment, sales_total: review.price,
      idempotencyKey: 'exchange-' + replacement,
    }, '', 'Add', scope, { exchange });
    if (!answer?.status && (!reserving || (!inserting && Array.isArray(answer?.data)))) {
      await commands.updateOne(identity, { $set: { state: 'refused' } });
      return refuse('Check the replacement price and available stock.');
    }
    if (!answer?.status && inserting) return (await recover()) || uncertain();
    if (!answer?.status || !refund || String(answer.data._id) !== String(replacement) ||
        refund.review_required?.length || answer.data.register_review_required) return uncertain();
    const data = { _id: String(replacement), sale_number: answer.data.sale_number,
      original_id: review.id, return_id: refund.return_id, credit: review.credit,
      ...(review.points ? { points: review.points } : {}),
      ...(split ? { split } : {}),
      ...(card ? { manualCard: true } : {}),
      price: review.price, difference: review.difference, direction: review.direction };
    if (plan) {
      // Only this checkpoint can resume points. A missing payment, stock
      // projection or drawer write must stay in the manual review path.
      const checkpoint = { state: 'points', plan, result: data, returnId: refund.sale_id, replacement };
      const saved = await commands.updateOne({ ...identity, state: 'started' }, { $set: checkpoint });
      if (!saved.matchedCount) return uncertain();
      return finishPoints(checkpoint);
    }
    // Both writers and the register have acknowledged. Persist that boundary
    // before touching either link so a restart can finish only the metadata.
    const linked = await commands.updateOne({ ...identity, state: 'started' },
      { $set: { state: 'linking', result: data, returnId: refund.sale_id } });
    if (!linked.matchedCount) return uncertain();
    try {
      return await completePair(replacement, refund.sale_id, data, 'linking');
    } catch (error) {
      if (error.code !== 121) throw error;
      return checkLinks({ replacement, returnId: refund.sale_id, result: data });
    }
  }

  async function checkLinks({ replacement, returnId, result: data }) {
    if (!scope.register || scope.registerUnavailable || (input.customer_id && !scope.customerAccess))
      return uncertain();
    const first = await sales.findOne({ ...branch, _id: new ObjectId(data.original_id), is_deleted: { $ne: true } });
    const bill = await sales.findOne({ ...branch, _id: replacement, is_deleted: { $ne: true },
      payment_status: 'Paid', cashregister_id: scope.register.id });
    const origin = bill?.exchange_origin;
    const expected = data.split ? tenders(data.split.payment) : { [data.manualCard ? 'Card' : 'Cash']: data.price };
    if (bill?.payment_mode !== Object.keys(expected).join(', ') ||
        fingerprint(bill.multi_payment || {}) !== fingerprint(expected)) return uncertain();
    if (!first || !origin || bill.register_review_required || String(replacement) !== data._id ||
        bill.sales_id !== data.sale_number || origin.return_object_id !== returnId ||
        origin.return_id !== data.return_id || origin.credit !== data.credit || origin.price !== data.price ||
        origin.direction !== data.direction || origin.difference !== data.difference ||
        String(bill.customer_id || '') !== (input.customer_id || '') ||
        String(first.customer_id || '') !== String(bill.customer_id || '')) return uncertain();
    // Validate all reciprocal references and tenders even if one marker is missing.
    const items = first.items_return?.map(item => {
      const row = item.returnArray;
      if (String(row?.returnObjId) !== returnId) return item;
      return { returnArray: { ...row, exchange: { ...row.exchange, completed: true } } };
    });
    const link = items?.find(item => String(item.returnArray?.returnObjId) === returnId)?.returnArray;
    if (!link || link.exchange.points || link.review_required ||
        fingerprint(link.refund_allocation || {}) !== fingerprint(data.split?.refund || {})) return uncertain();
    if (!require('./exchange-receipts').verified({ ...first, items_return: items },
      { ...bill, exchange_origin: { ...origin, completed: true } })) return uncertain();
    if (require('./exchange-receipts').verified(first, bill))
      return { status: 200, body: { type: 'success', data: { ...data, duplicate: true } } };
    if (operation !== 'links') return { status: 409, body: { message: 'Finish linking both receipts.',
      data: { submission_outcome: 'links_pending', return_id: data.return_id, sale_number: data.sale_number } } };
    return completePair(replacement, returnId, data, 'linking', { first, bill });
  }

  function pending(movements) {
    return { status: 409, body: { message: 'Finish the points update on the issuing till.',
      data: { submission_outcome: 'points_pending', points: movements } } };
  }

  async function finishPoints({ plan, replacement, returnId, result: data, state }) {
    const original = await sales.findOne({ ...branch, _id: new ObjectId(data.original_id), is_deleted: { $ne: true } });
    const row = original?.items_return?.find(item => String(item.returnArray?.returnObjId) === returnId)?.returnArray;
    const bill = await sales.findOne({ ...branch, _id: replacement, is_deleted: { $ne: true },
      sales_total: data.price, payment_status: 'Paid', cashregister_id: scope.register.id,
      'exchange_origin.return_object_id': returnId, 'exchange_origin.sale_id': data.original_id });
    if (!bill || !row || row.exchange?.replacement_id !== String(replacement) ||
        row.returnId !== data.return_id || row.review_required?.length || bill.register_review_required)
      return uncertain();
    try {
      if (state === 'points') {
        if (!await points.post(db, branch, plan, original, bill, row)) return pending(data.points);
        const checkpoint = await commands.updateOne({ ...identity, state },
          { $set: { state: 'points_applied' } });
        if (!checkpoint.matchedCount) return uncertain();
      }
      // A lost reply during release must never strand the customer's
      // reservation or require applying any ledger movement a second time.
      await points.release(db, branch, plan);
      return await completePair(replacement, returnId, data, 'points_applied');
    } catch {
      return pending(data.points);
    }
  }

  async function completePair(replacement, returnId, data, state, checked) {
    // Keep the pair visibly incomplete until both writers and drawer
    // projections have succeeded. A retry never re-executes either writer.
    const linked = await sales.updateOne({ ...branch, _id: new ObjectId(data.original_id), is_deleted: { $ne: true },
      ...(checked ? { updated_date: checked.first.updated_date, sales_id: checked.first.sales_id } : {}),
      items_return: { $elemMatch: {
        'returnArray.exchange.replacement_id': String(replacement),
        'returnArray.returnObjId': new ObjectId(returnId),
        'returnArray.review_required': { $exists: false },
      } },
    }, { $set: { 'items_return.$.returnArray.exchange.completed': true, updated_date: new Date() } });
    if (!linked.matchedCount) return uncertain();
    const complete = await sales.updateOne({ ...branch, _id: replacement,
      ...(checked ? { updated_date: checked.bill.updated_date, exchange_origin: checked.bill.exchange_origin,
        sales_id: data.sale_number, register_review_required: { $ne: true } } : {}),
      'exchange_origin.return_object_id': returnId, is_deleted: { $ne: true },
      sales_total: data.price, payment_status: 'Paid', cashregister_id: scope.register.id,
    }, { $set: { 'exchange_origin.completed': true, updated_date: new Date() } });
    if (!complete.matchedCount) return uncertain();
    await commands.updateOne({ ...identity, state },
      { $set: { state: 'done', result: data, finished_at: new Date() }, $unset: { plan: '' } });
    return { status: 200, body: { type: 'success', data } };
  }
  return { async settle(options) {
    const outcome = await settle(options);
    if (outcome.body?.data?.submission_outcome === 'not_saved') {
      outcome.body.type = 'error';
      outcome.body.data.request_id = idempotencyKey;
    }
    return outcome;
  } };
}

module.exports = { open };
