'use strict';
// Internal cash-only coordinator. Callers supply the authenticated checkout
// context, server-built return command and verified pricing, never a raw body.
const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const links = require('./till-exchange-links');
const uncertain = () => ({ state: 'review' });
const same = (a, b) => String(a) === String(b);
const primary = { readPreference: 'primary', readConcern: { level: 'majority' } };
function movementProof(row) {
  return fingerprint({
    item: String(row.view_item_id),
    reference: String(row.reference),
    actor: String(row.changed_by_userid),
    process: row.process,
    action: row.action,
    quantity: row.item_quantity,
    opening: row.opening_balance,
    closing: row.closing_balance,
  });
}
async function verifyMovements(db, { license, branch_id, movements }) {
  if (!Array.isArray(movements)) return false;
  if (!movements.length) return true;
  const ids = movements.map((row) => row.id);
  const rows = await db
    .collection('stocklogs')
    .find({ license, branch_id, _id: { $in: ids } }, primary)
    .toArray();
  const byId = new Map(rows.map((row) => [String(row._id), movementProof(row)]));
  return (
    rows.length === ids.length && movements.every((row) => byId.get(String(row.id)) === row.proof)
  );
}
async function evidence(db, plan) {
  const { license, branch_id, replacement, register, actor, price, request } = plan;
  const scope = { license, branch_id };
  const bill = await db.collection('sales').findOne({ ...scope, _id: replacement }, primary);
  if (
    !bill?.exchange_origin ||
    bill.assist_posting_pending ||
    bill.sales_total !== price ||
    bill.billing_transaction_id !== 'exchange-' + request ||
    !same(bill.created_by_id, actor) ||
    !same(bill.cashregister_id, register) ||
    bill.payment_mode !== 'Cash' ||
    bill.multi_payment?.Cash !== price ||
    bill.payment_status !== 'Paid' ||
    bill.currencyCode !== plan.currencyCode ||
    bill.currencyDigits !== plan.currencyDigits
  )
    return null;
  const shift = await db
    .collection('cashregister')
    .findOne(
      { ...scope, _id: new ObjectId(register), current_user_id: actor },
      { ...primary, projection: { register_sales: 1, checkout_locks: 1 } }
    );
  const entries = shift?.register_sales?.filter(
    (r) => same(r.sales_id, replacement) || same(r.sale_id, replacement)
  );
  if (entries?.length !== 1 || shift.checkout_locks?.some((r) => same(r.sale, replacement)))
    return null;
  const [entry] = entries;
  if (
    entry.sale_no !== bill.sales_id ||
    entry.register_paymentmode !== 'Cash' ||
    entry.register_amount !== price ||
    entry.multi_payment?.Cash !== price ||
    Object.keys(entry.multi_payment).length !== 1
  )
    return null;
  return bill;
}
// The server-generated return ObjectId belongs to this refund, including
// after restart. Never derive the audit identity from an operator's request.
async function refundAudit(db, plan, returnId, { session, verifyOnly = false } = {}) {
  const { license, branch_id, source, replacement, actor, register, request, credit, count } = plan;
  const scope = { license, branch_id };
  const sourceBill = await db.collection('sales').findOne(
    { ...scope, _id: source },
    {
      ...(session ? { session } : primary),
      projection: { items_return: 1, return_refund_transactions: 1 },
    }
  );
  const row = sourceBill?.items_return?.[count]?.returnArray;
  const postings = sourceBill?.return_refund_transactions?.filter(
    (p) => p?.till_request_id === request
  );
  if (
    !row ||
    postings?.length !== 1 ||
    row.returnId !== returnId ||
    returnId !== 'RFS' + row.returnObjId ||
    !/^[a-f0-9]{24}$/.test(String(row.returnObjId)) ||
    !(row.returnDate instanceof Date) ||
    !Array.isArray(row.returnValue) ||
    !row.returnValue.length ||
    row.itemsTotalAmount !== credit ||
    !same(row.exchange?.replacement_id, replacement) ||
    !same(row.cashregister_id, register) ||
    postings[0].return_id !== returnId ||
    !same(postings[0].created_by, actor) ||
    postings[0].amount !== credit
  )
    return false;
  const event = {
    _id: new ObjectId(row.returnObjId),
    ...scope,
    at: row.returnDate,
    event: require('../constants/audit.constants').AUDIT_EVENTS.SALE_REFUND,
    actor_user_id: actor,
    entity: 'sale',
    entity_id: String(source),
    amount: credit,
    reason: 'Refund processed (' + returnId + ')',
    details: {
      return_id: returnId,
      amount: credit,
      exchange_request: request,
      replacement_id: String(replacement),
      register_id: String(register),
      currencyCode: plan.currencyCode,
      currencyDigits: plan.currencyDigits,
      items: row.returnValue.map((item) => ({
        item_id: String(item.item_id),
        item_name: item.item_name || '',
        quantity: item.item_quantity,
        total_amount: item.total_amount,
      })),
    },
  };
  const log = db.collection('audit_log');
  if (session) return (await log.insertOne(event, { session })).acknowledged;
  const read = () => log.findOne({ _id: event._id, ...scope }, primary);
  const matches = (saved) => require('node:util').isDeepStrictEqual(saved, event);
  const saved = await read();
  if (saved || verifyOnly) return matches(saved);
  try {
    if ((await log.insertOne(event, { writeConcern: { w: 'majority' } })).acknowledged) return true;
  } catch {
    // Concurrent recovery and a lost acknowledgement need the same exact proof.
  }
  return matches(await read());
}
async function reconcile(db, command) {
  const { plan, _id } = command;
  const sales = db.collection('sales');
  const pendingReturn = command.state === 'done' ? null : await links.readCashReturn(db, plan);
  if (pendingReturn && !(await refundAudit(db, plan, pendingReturn.return_id))) return uncertain();
  const bill = await evidence(db, plan);
  if (!bill || !(await verifyMovements(db, command))) return uncertain();
  const scope = { license: plan.license, branch_id: plan.branch_id };
  const already = await links.readCashPair(sales, plan);
  if (
    already &&
    (!(await links.readCashReturn(db, plan, { completed: true })) ||
      !(await refundAudit(db, plan, already.returnId, { verifyOnly: true })))
  )
    return uncertain();
  if (!already) {
    const origin = pendingReturn;
    if (
      !origin ||
      Object.keys(origin).some((k) => k !== 'completed' && origin[k] !== bill.exchange_origin[k])
    )
      return uncertain();
    if (bill.exchange_origin.completed !== true) {
      const saved = await sales.updateOne(
        {
          ...scope,
          _id: plan.replacement,
          exchange_origin: bill.exchange_origin,
          assist_posting_pending: { $exists: false },
          sales_total: plan.price,
          register_review_required: { $exists: false },
        },
        { $set: { 'exchange_origin.completed': true }, $currentDate: { updated_date: true } }
      );
      if (!saved.matchedCount) return uncertain();
    }
    const path = 'items_return.' + plan.count + '.returnArray';
    await sales.updateOne(
      {
        ...scope,
        _id: plan.source,
        [path + '.returnId']: origin.return_id,
        [path + '.exchange.replacement_id']: String(plan.replacement),
        [path + '.exchange.completed']: false,
        refund_reconciliation_pending: { $exists: false },
        return_refund_lock: { $exists: false },
      },
      { $set: { [path + '.exchange.completed']: true }, $currentDate: { updated_date: true } }
    );
  }
  const receipt = already || (await links.readCashPair(sales, plan));
  if (
    !receipt ||
    receipt.credit !== plan.credit ||
    receipt.price !== plan.price ||
    receipt.direction !== plan.direction ||
    receipt.difference !== plan.difference
  )
    return uncertain();
  if (command.state !== 'done')
    await db
      .collection('sale_exchange_commands')
      .updateOne(
        { _id, state: 'started' },
        { $set: { state: 'done' }, $currentDate: { finished_at: true } }
      );
  return {
    state: 'done',
    receipt,
    ...(plan.draftFingerprint
      ? {
          request: plan.request,
          reference: plan.draftFingerprint,
          replacementId: String(plan.replacement),
        }
      : {}),
  };
}
async function settle(
  db,
  { context, request, refund, draft, version, review, pricing, authorize, draftFingerprint }
) {
  const service = require('./sale.service');
  if (
    typeof request !== 'string' ||
    !/^[a-f0-9]{24}$/.test(request) ||
    typeof authorize !== 'function' ||
    (await authorize()) !== true ||
    ![
      context.licenseId,
      context.branchId,
      context.userId,
      refund.return_register_id,
      review?.id,
    ].every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) ||
    !context.deviceId ||
    !version ||
    !review?.revision ||
    !review.id ||
    review.id !== refund.sales_id ||
    !refund.return_register_id ||
    !context.stockManagement ||
    !Array.isArray(draft.items) ||
    !draft.items.length ||
    draft.customer_id ||
    draft.extra_discount ||
    pricing.discountPolicy?.needsApproval ||
    draft.items.some((i) =>
      Object.keys(i).some(
        (k) =>
          ![
            'item_id',
            'item_name',
            'item_quantity',
            'item_unit',
            'counter_pack',
            'line_id',
          ].includes(k)
      )
    ) ||
    review.price !== pricing.header.salesTotalForDoc
  )
    return uncertain();
  const scope = {
    license: new ObjectId(context.licenseId),
    branch_id: new ObjectId(context.branchId),
  };
  const actor = new ObjectId(context.userId),
    source = new ObjectId(review.id);
  const register = refund.return_register_id;
  const _id = fingerprint({
    shop: String(scope.license),
    branch: String(scope.branch_id),
    request,
  });
  const hash = fingerprint({
    actor: String(actor),
    device: context.deviceId,
    register,
    version,
    draftFingerprint,
    review,
    refund,
    draft,
    pricing,
  });
  const journal = db.collection('sale_exchange_commands');
  const replacement = new ObjectId();
  const { credit, price, difference, direction, currencyCode, currencyDigits } = review;
  const plan = {
    ...scope,
    actor,
    source,
    register,
    request,
    replacement,
    credit,
    price,
    difference,
    direction,
    currencyCode,
    currencyDigits,
    version,
    count: refund.expected_return_count,
    reviewRevision: review.revision,
    ...(draftFingerprint && { draftFingerprint }),
  };
  const command = {
    _id,
    ...scope,
    hash,
    plan,
    device: fingerprint({ device: context.deviceId }),
    state: 'started',
    created_at: new Date(),
  };
  const recover = async () => {
    const saved = await journal.findOne({ _id, ...scope, hash }, primary);
    return saved ? reconcile(db, saved) : uncertain();
  };
  // Recover an existing command before any repricing or stock reservation.
  const saved = await journal.findOne({ _id }, primary);
  if (saved) return saved.hash === hash ? reconcile(db, saved) : uncertain();
  const original = await db
    .collection('sales')
    .findOne({ ...scope, _id: source, user_id: actor }, primary);
  if (
    !original ||
    links.pending(original) ||
    original.refund_reconciliation_pending ||
    original.return_refund_lock ||
    original._syncMeta?.src ||
    original.register_review_required ||
    original.customer_id ||
    original.payment_mode !== 'Cash' ||
    original.sales_id !== review.number ||
    require('../utils/refund-version').version(original) !== version
  )
    return uncertain();
  const quote = await service.returnSalesOrder(structuredClone(refund), { preview: true });
  if (
    !quote.status ||
    quote.data.receipt_version !== version ||
    quote.data.expected_return_count !== plan.count
  )
    return uncertain();
  const lines = refund.items_return.map((line) => ({
    key: require('../utils/order-line').key(line),
    quantity: line.item_quantity,
  }));
  const current = require('./till-exchange-review').review(
    {
      branch: context.branchSettings,
      license: scope.license,
      branchId: scope.branch_id,
      register: { _id: register },
      selection: { expectedUser: String(actor), lines },
      replacement: pricing,
    },
    { id: String(source), number: original.sales_id, revision: version },
    quote.data
  );
  if (!current || fingerprint(current) !== fingerprint(review)) return uncertain();
  // The request identity is durable before stock, a receipt or a refund can
  // change. Contending callers can inspect the same receipts, never reissue.
  try {
    await journal.insertOne(command, { writeConcern: { w: 'majority' } });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return recover();
  }
  const expectedPricing = { ...pricing };
  for (const key of ['manualMethods', 'discountPolicy', 'canCollectCredit'])
    delete expectedPricing[key];
  const data = {
    items: structuredClone(draft.items),
    customer_id: '',
    extra_discount: 0,
    extra_discount_type: 'price',
    counter_money: { currency: currencyCode, digits: currencyDigits },
    sales_total: price,
    payment_mode: 'Cash',
    multi_payment: { Cash: price },
    register_id: register,
    billing_transaction_id: 'exchange-' + request,
  };
  const movements = [];
  let returnNumber;
  const exchange = {
    replacement,
    capture(row) {
      movements.push({
        id: new ObjectId(row.operationId || row.checkoutMovementId),
        proof: movementProof(row),
      });
    },
    async seal() {
      if (!(await verifyMovements(db, { ...scope, movements }))) return false;
      const saved = await journal.updateOne(
        { _id, ...scope, hash, state: 'started', movements: { $exists: false } },
        { $set: { movements } },
        { writeConcern: { w: 'majority' } }
      );
      return saved.modifiedCount === 1;
    },
    verify(actual, doc) {
      return (
        fingerprint(actual) === fingerprint(expectedPricing) &&
        doc.sales_total === price &&
        doc.payment_status === 'Paid' &&
        doc.payment_mode === 'Cash' &&
        doc.multi_payment?.Cash === price &&
        !doc.customer_id &&
        same(doc.cashregister_id, register)
      );
    },
    async bind() {
      const returned = await service.returnSalesOrder(structuredClone(refund), {
        deviceId: context.deviceId,
        expectedVersion: version,
        expectedRefund: credit,
        tillReturnRequestId: request,
        cashExchange: {
          ...plan,
          capture(number, row) {
            // A transaction may retry after an aborted write conflict.
            if (number !== returnNumber) movements.length = 0;
            returnNumber = number;
            exchange.capture(row);
          },
        },
        recordRefundAudit: async (data, transaction) => {
          if (!(await refundAudit(db, plan, data.return_id, transaction)))
            throw Error('Exchange refund audit could not be recorded.');
        },
        beforeRefund: async () => {
          if ((await authorize()) !== true)
            throw Object.assign(Error('Refund access changed.'), { statusCode: 403 });
        },
      });
      if (!returned.status) return null;
      const origin = await links.readCashReturn(db, plan);
      // On standalone Mongo the refund is already committed. Finish the
      // replacement even if audit delivery needs another attempt at reconciliation.
      if (origin && !returned.auditCommitted)
        await refundAudit(db, plan, origin.return_id).catch(() => false);
      return origin;
    },
  };
  await service.processSale(data, '', 'Add', context, { exchange });
  return recover();
}
// Only the initiating cashier and till can reconcile a saved request. No price
// lookup, checkout or refund is repeated, even after a process restart.
async function recoverRequest(db, { context, register, request, authorize, expected }) {
  if (
    !context?.deviceId ||
    typeof authorize !== 'function' ||
    (await authorize()) !== true ||
    ![context.licenseId, context.branchId, context.userId, register, request].every(
      (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)
    )
  )
    return uncertain();
  const scope = {
    license: new ObjectId(context.licenseId),
    branch_id: new ObjectId(context.branchId),
  };
  const _id = fingerprint({ shop: context.licenseId, branch: context.branchId, request });
  const saved = await db.collection('sale_exchange_commands').findOne(
    {
      _id,
      ...scope,
      device: fingerprint({ device: context.deviceId }),
      state: { $in: ['started', 'done'] },
      'plan.actor': new ObjectId(context.userId),
      'plan.register': register,
      'plan.request': request,
      'plan.license': scope.license,
      'plan.branch_id': scope.branch_id,
    },
    primary
  );
  // A retry must describe the exact basket shown to the cashier. Matching
  // totals alone cannot distinguish two different products or return lines.
  if (saved?.plan.draftFingerprint !== expected?.draftFingerprint) return uncertain();
  if (
    expected &&
    (!saved ||
      String(saved.plan.source) !== expected.source ||
      saved.plan.reviewRevision !== expected.revision ||
      ['price', 'credit', 'direction', 'difference', 'currencyCode', 'currencyDigits'].some(
        (k) => saved.plan[k] !== expected[k]
      ))
  )
    return uncertain();
  return saved ? reconcile(db, saved) : uncertain();
}
module.exports = { settle, recoverRequest };
