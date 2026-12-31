'use strict';
const { localRegister } = require('../utils/register-authority');
const crypto = require('node:crypto');
const Money = require('../utils/currency');
const { ObjectId } = require('mongodb');
const { context, allowed, fail } = require('../utils/branch-access');
const { snapshotFrom, billForGuest } = require('./guest-bill.service');
const { buildBillPayload, receiptDocument } = require('../helpers/bill-payload');
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const oid = (value) => new ObjectId(String(value));
const branchUpi = require('../utils/branch-upi');
const METHODS = ['Cash', 'Card', 'Upi'];
function settings(branch) {
  const saved = branch.captain_payments || {};
  return {
    enabled: require('../utils/captain-payment-enabled')(branch),
    methods: METHODS.filter((method) => (saved.methods || METHODS).includes(method)),
    printReceipt: branch.printall === true,
    upiPayee: branchUpi.payee(branch),
    takeawayPayments: true,
  };
}
function validateSettings(value) {
  if (
    typeof value.enabled !== 'boolean' ||
    typeof value.printReceipt !== 'boolean' ||
    !Array.isArray(value.methods) ||
    value.methods.some((method) => !METHODS.includes(method)) ||
    (value.enabled && !value.methods.length)
  )
    fail('Choose at least one payment method.');
  return {
    enabled: value.enabled,
    methods: [...new Set(value.methods)],
    printReceipt: value.printReceipt,
  };
}
async function scope(req, requireEnabled = true) {
  if (!req.user || !allowed(req.user, 'sales')) fail('Sales permission is required.', 403);
  const c = await context(req);
  const input = { ...req.query, ...req.body };
  if (input.branchId && String(input.branchId) !== String(c.branchId))
    fail('Choose the authorized branch.', 403);
  c.options = settings(c.branch);
  const enabledMethods = await require('./payment-methods').read(
    req.db,
    c.branch,
    req.captainPaymentDesktop === true
  );
  c.options.methods = enabledMethods.filter(
    (method) => req.captainPaymentDesktop || c.options.methods.includes(method)
  );
  if (req.captainPaymentDesktop) c.options.enabled = true;
  if (requireEnabled && !c.options.enabled) fail('Captain payment collection is disabled.', 403);
  return c;
}
// This prefix cannot collide with a table label (control characters are rejected).
// History targets one bill, even if another open bill shares its table.
const ticketPrefix = '\u001fticket:';
function tableOf(req) {
  if (Object.hasOwn(req.query || {}, 'ticketId')) fail('Open order not found.', 404);
  if (Object.hasOwn(req.body || {}, 'ticketId')) {
    const { ticketId, saleId, table_number, plan } = req.body;
    if (!req.captainPaymentDesktop) fail('Sales permission is required.', 403);
    if (
      typeof ticketId !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(ticketId) ||
      saleId ||
      table_number ||
      plan ||
      req.query?.saleId ||
      req.query?.table_number
    )
      fail('Open order not found.', 404);
    return ticketPrefix + ticketId.toLowerCase();
  }
  const saleId = req.body?.saleId || req.query?.saleId;
  if (saleId) {
    if (!/^[a-f0-9]{24}$/i.test(String(saleId))) fail('Open order not found.', 404);
    return 'takeaway:' + String(saleId).toLowerCase();
  }
  const table = String(req.body?.table_number || req.query?.table_number || '').trim();
  if (
    !table ||
    table.startsWith('takeaway:') ||
    table.length > 200 ||
    Array.from(table).some((c) => c.charCodeAt(0) < 32)
  )
    fail('Choose a table.');
  return table;
}
const baseFilter = (c) => ({ license: c.license, branch_id: c.branchId });
function wholeGuest(snapshot) {
  const components = {};
  for (const line of snapshot.lines)
    for (const part of line.components)
      components[part.key] = (components[part.key] || 0) + part.minor;
  return {
    index: 0,
    name: 'Table ' + snapshot.table,
    totalMinor: snapshot.totalMinor,
    components,
    lines: snapshot.lines.map((line) => ({
      ...line,
      weight: 1,
      weightTotal: 1,
      components: Object.fromEntries(line.components.map((part) => [part.key, part.minor])),
    })),
  };
}
// Check again in the atomic reservation in case the kitchen closed or
// reassigned the ticket between its lookup and payment preparation.
function ticketFilter(ticketId) {
  return {
    _id: oid(ticketId),
    order_state: { $nin: ['rejected', 'cancelled'] },
    external_sale: { $in: [null, false] },
    payment_correction_pending: { $in: [null, false] },
  };
}
async function fresh(db, c, table, input) {
  const ticketId = table.startsWith(ticketPrefix) ? table.slice(ticketPrefix.length) : null;
  const takeawayId = table.startsWith('takeaway:') ? table.slice(9) : null;
  let target = { table_number: table };
  if (ticketId) target = ticketFilter(ticketId);
  if (takeawayId) target = { _id: oid(takeawayId), dine_type: /^take[\s_-]*away$/i };
  const sales = await db
    .collection('sales')
    .find({
      ...baseFilter(c),
      ...target,
      sale_process: 'KOT',
      payment_status: 'Unpaid',
      floor_closed_at: { $exists: false },
    })
    .sort({ _id: 1 })
    .limit(201)
    .toArray();
  if (!sales.length || sales.length > 200) fail('No payable table bill was found.', 409);
  if (
    sales.some(
      (sale) => sale.captain_payment_plan || require('./captain-sale-payment').paidAmount(sale) > 0
    )
  )
    fail('Refresh the table payment details.', 409);
  const ref = sales[0].sales_id || sales[0].token_id;
  let displayTable = table;
  if (ticketId) displayTable = [sales[0].table_number, ref || ticketId].filter(Boolean).join(' · ');
  if (takeawayId) displayTable = 'Take Away ' + (ref || takeawayId);
  const snapshot = snapshotFrom(sales, c.branch, displayTable);
  const batch = await db.collection('printjobs').findOne(
    {
      branch_id: c.branchId,
      kind: 'bill',
      status: 'shadow',
      'payload.table': table,
      'payload.queued': true,
      'payload.revision': snapshot.revision,
    },
    { sort: { created_at: -1 } }
  );
  if (input.plan && input.revision !== snapshot.revision)
    fail('The table changed. Refresh before collecting payment.', 409);
  const guests = input.plan
    ? require('../utils/guest-bill-split').split(snapshot, input.plan)
    : batch?.payload?.guests || [wholeGuest(snapshot)];
  if (
    snapshot.totalMinor <= 0 ||
    sales.some((sale) => !snapshot.lines.some((line) => line.id.startsWith(String(sale._id) + ':')))
  )
    fail('Ask the cashier to settle this bill.', 422);
  if ((ticketId || takeawayId) && !input.plan && !batch) guests[0].name = displayTable;
  return { sales, snapshot, guests, displayTable };
}
function view(plan, options) {
  const paidGuests = new Set((plan.payments || []).flatMap((p) => p.guests));
  const paidMinor = (plan.payments || []).reduce((sum, p) => sum + p.amountMinor, 0);
  return {
    id: plan._id,
    table: plan.displayTable || plan.table,
    ...Money.snapshot(plan.snapshot),
    totalMinor: plan.snapshot.totalMinor,
    paidMinor,
    dueMinor: plan.snapshot.totalMinor - paidMinor,
    version: plan.version || 0,
    guests: plan.guests.map((guest, index) => ({
      name: guest.name,
      totalMinor: guest.totalMinor,
      paid: guest.totalMinor === 0 || paidGuests.has(index),
    })),
    payments: (plan.payments || []).map((p) => ({
      id: p.id,
      method: p.method,
      amountMinor: p.amountMinor,
      receivedMinor: p.receivedMinor,
      changeMinor: p.changeMinor,
      staff: p.staffName,
      at: p.at,
      reference: p.reference,
      printReference: p.printReference === true,
      ...(p.upi ? { upi: p.upi } : {}),
      ...(p.tenders ? { tenders: p.tenders.map(({ allocations, ...tender }) => tender) } : {}),
    })),
    ...options,
    mixedPayment: true,
  };
}
// Every effect is derived from the durable payment journal. Replaying repairs
// an interrupted write without incrementing money, touching stock or reprinting.
function paymentReceipt(plan, c, payment) {
  const monetary = Money.snapshot(plan.snapshot);
  const factor = monetary.factor;
  const selected = payment.guests.map((index) => plan.guests[index]);
  const guest = {
    index: 0,
    name: selected.map((g) => g.name).join(', '),
    totalMinor: payment.amountMinor,
    components: {},
    lines: selected.flatMap((g) => g.lines),
  };
  for (const g of selected)
    for (const [key, amount] of Object.entries(g.components))
      guest.components[key] = (guest.components[key] || 0) + amount;
  // A collection receipt reflects this payment, even for a partial bill.
  const receiptSale = { ...plan.sales[0], date: payment.at };
  const payload = billForGuest(plan.snapshot, guest, c.branch, receiptSale, hash(payment.id), {
    combineItems: false,
  });
  // The shared designer expects numeric quantities/rates, even for an equal
  // guest share. Keep the allocated money, never reuse the full sale rows.
  payload.items = payload.items.map((item, index) => {
    const line = guest.lines[index];
    const qty = (Number(line.quantity) * line.weight) / line.weightTotal;
    return { ...item, qty, rate: qty ? item.amount / qty : 0 };
  });
  payload.items = require('../helpers/combine-bill-lines')(
    guest.lines.map((line) => line.bill_source || {}),
    payload.items,
    monetary
  );
  const bill = buildBillPayload(receiptSale, c.branch);
  payload.title = bill.title;
  payload.billNo = bill.billNo;
  payload.footer = bill.footer;
  payload.footerImage = bill.footerImage;
  payload.footerImageCaption = bill.footerImageCaption;
  payload.receiptDocument = receiptDocument(receiptSale, c.branch, payload);
  Object.assign(payload.receiptDocument, {
    receipt_settled: true,
    // Discounts, taxes and adjustments are already allocated in this bill.
    sale_extra_discount: 0,
    charges: payload.charges || [],
    tax: payload.taxes.reduce((sum, row) => sum + row.amount, 0),
    items: [],
    payment_mode: payment.method,
    // This receipt covers this collection, not earlier payments on the sale.
    multi_payment: {},
    captain_payments: [
      {
        method: payment.method,
        amount: payment.amountMinor / factor,
        reference: payment.reference,
        printReference: payment.printReference === true,
        ...(payment.tenders
          ? {
              tenders: payment.tenders.map((tender) => ({
                method: tender.method,
                amount: tender.amountMinor / factor,
                reference: tender.reference,
                printReference: tender.printReference === true,
              })),
            }
          : {}),
      },
    ],
    partial_check: false,
    partial_balance: 0,
    payment_pending: 0,
    ...(payment.tenders
      ? {
          multi_payment: Object.fromEntries(
            payment.tenders.map((tender) => [tender.method, tender.amountMinor / factor])
          ),
        }
      : {}),
    paid_amount: payment.amountMinor / factor,
    received_amount: payment.receivedMinor / factor,
    change_amount: payment.changeMinor / factor,
  });
  payload.extras = [
    {
      label: 'Payment',
      value:
        require('../helpers/sale-payment-summary')
          .receiptRows(payload.receiptDocument)
          .map((row) => row.method)
          .join(', ') || payment.method,
    },
    {
      label: 'Received',
      value: (payment.receivedMinor / factor).toFixed(monetary.currencyDigits),
    },
    { label: 'Change', value: (payment.changeMinor / factor).toFixed(monetary.currencyDigits) },
    { label: 'Staff', value: payment.staffName },
  ];
  return payload;
}
function recordView(plan, c, input) {
  const payment = plan.payments.find((p) => p.id === input.request_id);
  return {
    ...view(plan, c.options),
    confirmed: input.request_id,
    ...(payment?.printReceipt && payment.receiptDelivery === 'browser'
      ? { browserReceipt: paymentReceipt(plan, c, payment).receiptDocument }
      : {}),
  };
}
// Only counter-linked orders affect a register. A floor-only collection
// remains attributed to the collecting staff member. Never infer a till.
const writableDrawer = {
  ...localRegister,
  register_status: { $in: ['Opened', null] },
  register_closedate: { $in: [null, ''] },
  closing_tenders: { $exists: false },
  closing_expected: { $exists: false },
};
// Older counter and parked receipts used sale_id. Both spellings can
// contain an ObjectId or its string representation.
function drawerLink(sales, prefix = 'register_sales') {
  const ids = sales.flatMap((sale) => [sale._id, String(sale._id)]);
  const path = prefix ? prefix + '.' : '';
  return {
    $or: [{ [path + 'sales_id']: { $in: ids } }, { [path + 'sale_id']: { $in: ids } }],
  };
}
async function reserveDrawer(db, c, plan) {
  const rows = db.collection('cashregister');
  const scope = {
    ...baseFilter(c),
    ...drawerLink(plan.sales),
  };
  const linked = await rows
    .find(scope, { projection: { _id: 1 } })
    .limit(2)
    .toArray();
  if (!linked.length) return;
  if (linked.length !== 1) fail('Ask the cashier to settle this bill.', 409);
  const result = await rows.updateOne(
    { ...scope, ...writableDrawer, _id: linked[0]._id },
    { $currentDate: { updated_date: true }, $addToSet: { captain_payment_locks: plan._id } }
  );
  if (!result.matchedCount) fail('Ask the cashier to settle this bill.', 409);
}
async function releaseDrawer(db, c, id) {
  await db
    .collection('cashregister')
    .updateMany(
      { ...baseFilter(c), ...writableDrawer, captain_payment_locks: id },
      { $currentDate: { updated_date: true }, $pull: { captain_payment_locks: id } }
    );
}
async function reconcile(db, c, plan) {
  const latest = await db
    .collection('captain_payment_plans')
    .findOne({ ...baseFilter(c), _id: plan._id });
  if (['deleting', 'deleted'].includes(latest?.state))
    fail(
      'This sale is being deleted or has been deleted. Its recorded payment cannot be replayed.',
      409
    );
  const monetary = Money.snapshot(plan.snapshot),
    factor = monetary.factor;
  const payments = plan.payments || [];
  if (!payments.length) return;
  for (const sale of plan.sales) {
    const corrected = await db.collection('sales').findOne(
      { ...baseFilter(c), _id: sale._id },
      {
        projection: {
          ...(c.branch?.sales_save_quick_items === true ? { items: 1, payment_status: 1 } : {}),
          payment_corrections: 1,
          paid_bill_corrections: 1,
          payment_correction_pending: 1,
        },
      }
    );
    if (
      corrected?.paid_bill_corrections?.length ||
      corrected?.payment_correction_pending?.kind === 'paid-bill-edit'
    )
      return;
    if (
      corrected?.payment_corrections?.length ||
      corrected?.paid_bill_corrections?.length ||
      corrected?.payment_correction_pending
    )
      continue;
    const multi = {};
    let paid = 0;
    for (const payment of payments) {
      const amount = payment.allocations[String(sale._id)] || 0;
      if (!amount) continue;
      paid += amount;
      for (const tender of payment.tenders || [payment]) {
        const tenderAmount = tender.allocations[String(sale._id)] || 0;
        if (!tenderAmount) continue;
        multi[tender.method] =
          Math.round(((multi[tender.method] || 0) + tenderAmount / factor) * factor) / factor;
      }
    }
    const total = plan.saleTotals[String(sale._id)];
    const due = total - paid;
    if (!Number.isSafeInteger(due) || due < 0)
      throw new Error('Payment journal exceeds the order total.');
    const salePayments = payments.filter((payment) => payment.allocations[String(sale._id)] > 0);
    const saleTime = require('../helpers/restaurant-sale-time')(
      sale,
      due ? 'Unpaid' : 'Paid',
      salePayments[salePayments.length - 1]?.at
    );
    const update = await db.collection('sales').updateOne(
      {
        ...baseFilter(c),
        _id: sale._id,
        captain_payment_plan: plan._id,
        captain_edit_token: { $exists: false },
        payment_correction_pending: { $exists: false },
        'payment_corrections.0': { $exists: false },
        'paid_bill_corrections.0': { $exists: false },
        $or: [
          { captain_payment_version: { $exists: false } },
          { captain_payment_version: { $lte: plan.version } },
        ],
      },
      {
        $set: {
          captain_payment_version: plan.version,
          ...saleTime,
          paid_amount: paid / factor,
          partial_balance: paid / factor,
          payment_pending: due / factor,
          balance: due / factor,
          payment_status: due ? 'Unpaid' : 'Paid',
          kitchen_required: true,
          floor_lifecycle: true,
          partial_check: due > 0 && paid > 0,
          payment_mode: Object.keys(multi).join(','),
          multi_payment: multi,
          payment_description: 'Payment recorded',
          updated_date: new Date(),
          updated_by: payments[payments.length - 1].staffName,
          updated_by_id: oid(payments[payments.length - 1].staffId),
          captain_payments: payments
            .filter((p) => p.allocations[String(sale._id)] > 0)
            .map((p) => ({
              id: p.id,
              method: p.method,
              amount: p.allocations[String(sale._id)] / factor,
              reference: p.reference,
              printReference: p.printReference === true,
              ...(p.tenders
                ? {
                    tenders: p.tenders
                      .filter((t) => t.allocations[String(sale._id)] > 0)
                      .map((t) => ({
                        method: t.method,
                        amount: t.allocations[String(sale._id)] / factor,
                        reference: t.reference,
                        printReference: t.printReference === true,
                      })),
                  }
                : {}),
              ...(p.upi ? { upi: p.upi } : {}),
              staffId: p.staffId,
              staffName: p.staffName,
              at: p.at,
            })),
        },
      }
    );
    if (!update.matchedCount) {
      const current = await db.collection('sales').findOne({ ...baseFilter(c), _id: sale._id });
      if (
        current?.paid_bill_corrections?.length ||
        current?.payment_correction_pending?.kind === 'paid-bill-edit'
      )
        return;
      if (
        current?.captain_edit_token ||
        current?.captain_payment_plan !== plan._id ||
        current.captain_payment_version < plan.version
      )
        throw new Error('Payment projection needs recovery.');
    }
    if (!due && update.matchedCount && corrected?.payment_status !== 'Paid' && corrected?.items) {
      await require('./paid-quick-items').afterPayment(db, c, corrected.items);
    }
    // Existing drawer links keep their tender totals. Floor payments without a
    // drawer remain attributed to the collecting staff member on the sale.
    // Match the document and its lines with the same predicate. Otherwise
    // an ignored replay still advances the register's sync timestamp.
    const eligible = (alias) => {
      const path = alias ? alias + '.' : '';
      return {
        $and: [drawerLink([sale], alias)],
        [path + 'payment_correction_id']: { $exists: false },
        // A later refund shares the sale ID. Replaying the gross tender
        // must not replace a separate debit or the original row's net split.
        [path + 'refund_id']: { $exists: false },
        [path + 'sale_process']: { $nin: ['Refund', 'PartialReturn', 'FullReturn'] },
        [path + 'registerItems_return_total']: { $in: [null, 0, '', /^0+(?:\.0+)?$/] },
        $or: [
          { [path + 'captain_payment_version']: { $exists: false } },
          { [path + 'captain_payment_version']: { $lt: plan.version } },
        ],
      };
    };
    await db.collection('cashregister').updateMany(
      {
        ...baseFilter(c),
        ...writableDrawer,
        register_sales: { $elemMatch: eligible('') },
      },
      {
        $currentDate: { updated_date: true },
        $set: {
          'register_sales.$[entry].register_paymentmode': Object.keys(multi).join(','),
          'register_sales.$[entry].multi_payment': due
            ? { ...multi, Pending: due / factor }
            : multi,
          'register_sales.$[entry].captain_payment_version': plan.version,
        },
      },
      {
        arrayFilters: [eligible('entry')],
      }
    );
    try {
      require('../sync/outbox').enqueue({
        collection: 'sales',
        documentId: sale._id,
        reason: 'sale',
      });
      require('../sync/nudge').nudgeSyncAgent();
    } catch {
      /* Periodic sync also discovers changed sales. */
    }
  }
  // A printer fault cannot keep a fully projected till locked. Partial
  // collections stay reserved until the remaining guests have settled.
  const paid = payments.reduce((sum, p) => sum + p.amountMinor, 0);
  if (paid === plan.snapshot.totalMinor) await releaseDrawer(db, c, plan._id);
  let receiptPending = false;
  if (payments.some((p) => p.printReceipt && p.receiptDelivery !== 'browser')) {
    const queue = require('../repositories/print-job.repository').queuePrintJob;
    for (const payment of payments) {
      if (!payment.printReceipt) continue;
      if (payment.receiptDelivery === 'browser') continue;
      const payload = paymentReceipt(plan, c, payment);
      const copies = Math.max(1, Math.min(3, Number(c.branch.bill_print_copies) || 1));
      for (let copy = 1; copy <= copies; copy++) {
        const result = await queue({
          branchId: c.branchId,
          kind: 'bill',
          ticketKey: 'captain-payment:' + payment.id + ':' + copy,
          payload,
          label: 'Payment · ' + (plan.displayTable || plan.table),
        }).catch(() => ({ status: false }));
        if (!result.status) receiptPending = true;
      }
    }
    require('../helpers/bill-notify').notifyBillRequested({
      branchId: c.branchId,
      table: plan.table.startsWith(ticketPrefix) ? plan.sales[0].table_number : plan.table,
    });
  }
  if (receiptPending) throw new Error('Payment saved; receipt is pending.');
  await db.collection('captain_payment_plans').updateOne(
    { _id: plan._id, version: plan.version, state: { $nin: ['deleting', 'deleted'] } },
    {
      $set: {
        projectedVersion: plan.version,
        receiptPending,
        state: paid === plan.snapshot.totalMinor ? 'paid' : 'open',
      },
    }
  );
  for (const sale of plan.sales) {
    await require('./takeaway-completion').recover(db, c, sale._id);
  }
}
async function prepare(req) {
  const c = await scope(req),
    db = req.db,
    table = tableOf(req);
  const plans = db.collection('captain_payment_plans');
  let plan = await plans.findOne(
    { ...baseFilter(c), table, state: { $in: ['preparing', 'open', 'releasing'] } },
    { sort: { createdAt: -1 } }
  );
  if (plan) {
    if (plan.state === 'preparing' || plan.state === 'releasing') {
      if (plan.state === 'preparing' && Date.now() - new Date(plan.createdAt).getTime() < 60000)
        fail('The bill is being prepared. Please retry.', 409);
      await require('./captain-payment-guard').mutable(db, {
        captain_payment_plan: plan._id,
        ...baseFilter(c),
      });
      return prepare(req);
    }
    await reconcile(db, c, plan);
    return view(plan, c.options);
  }
  if (!c.options.enabled) fail('Captain payment collection is disabled.', 403);
  const data = await fresh(db, c, table, req.body);
  const planId = crypto.randomUUID();
  plan = {
    _id: planId,
    ...baseFilter(c),
    table,
    displayTable: data.displayTable,
    sales: data.sales,
    snapshot: data.snapshot,
    guests: data.guests,
    saleTotals: {},
    printReceipt: c.options.printReceipt,
    payments: [],
    version: 0,
    state: 'preparing',
    createdAt: new Date(),
  };
  for (const line of data.snapshot.lines) {
    const id = line.id.split(':')[0];
    plan.saleTotals[id] = (plan.saleTotals[id] || 0) + line.amountMinor;
  }
  try {
    await plans.insertOne(plan);
  } catch (e) {
    if (e.code !== 11000) throw e;
    const current = await plans.findOne({ _id: planId });
    if (current.state === 'open' || current.state === 'paid') return view(current, c.options);
    fail('The bill is being prepared. Please retry.', 409);
  }
  try {
    for (const sale of data.sales) {
      const match = {
        ...baseFilter(c),
        ...(table.startsWith(ticketPrefix)
          ? {
              ...ticketFilter(table.slice(ticketPrefix.length)),
              table_number: sale.table_number ?? null,
            }
          : { _id: sale._id }),
        payment_status: 'Unpaid',
        sale_process: 'KOT',
        floor_closed_at: { $exists: false },
        captain_payment_plan: { $exists: false },
        $or: [
          { captain_edit_until: { $exists: false } },
          { captain_edit_until: { $lt: new Date() } },
        ],
        items: sale.items,
        sales_total: sale.sales_total,
        updated_date: sale.updated_date || { $exists: false },
      };
      const result = await db
        .collection('sales')
        .updateOne(match, { $set: { captain_payment_plan: planId } });
      if (!result.matchedCount) fail('The table changed. Refresh before collecting payment.', 409);
    }
    const opened = await plans.updateOne(
      { _id: planId, state: 'preparing' },
      { $set: { state: 'open' } }
    );
    if (!opened.modifiedCount) fail('The table changed. Refresh before collecting payment.', 409);
    plan.state = 'open';
    return view(plan, c.options);
  } catch (error) {
    await require('./captain-payment-guard')
      .mutable(db, { captain_payment_plan: planId, ...baseFilter(c) })
      .catch(() => {});
    throw error;
  }
}
async function release(req) {
  const c = await scope(req, false),
    db = req.db;
  const planId = String(req.body.planId || '');
  const result = await db
    .collection('captain_payment_plans')
    .findOneAndUpdate(
      { ...baseFilter(c), _id: planId, state: 'open', payments: { $size: 0 } },
      { $set: { state: 'releasing' } },
      { returnDocument: 'after' }
    );
  const plan = result?.value || result;
  if (plan?._id) {
    await db
      .collection('sales')
      .updateMany(
        { ...baseFilter(c), captain_payment_plan: planId },
        { $unset: { captain_payment_plan: '' } }
      );
    await releaseDrawer(db, c, planId);
    await db.collection('captain_payment_plans').deleteOne({ _id: planId, state: 'releasing' });
  }
  return { released: Boolean(plan?._id) };
}
// A retry can return a receipt. Bind it to the authenticated collector even
// when two tills submit the same attempt concurrently. Keep the journal
// recoverable (423) rather than treating this as a rejected new tender.
function checkCollector(payment, user) {
  const actor = user._id || user.id;
  if (!actor || !payment.staffId || String(payment.staffId) !== String(actor))
    fail(
      'Ask the original cashier to confirm this payment at the original branch. Do not collect the money again.',
      423
    );
}
async function record(req) {
  const c = await scope(req, false),
    db = req.db,
    input = req.body;
  if (typeof input.request_id !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(input.request_id))
    fail('Invalid payment request.');
  const plans = db.collection('captain_payment_plans');
  await plans.createIndex(
    { branch_id: 1, 'payments.id': 1 },
    { unique: true, partialFilterExpression: { 'payments.id': { $exists: true } } }
  );
  const used = await plans.findOne({ ...baseFilter(c), 'payments.id': input.request_id });
  if (used && used._id !== input.planId) fail('This payment request was already used.', 409);
  let plan = await plans.findOne({ ...baseFilter(c), _id: String(input.planId || '') });
  if (!plan) fail('Refresh the table payment details.', 409);
  if (plan.purpose === 'order-restructure') fail('This order is being updated. Please retry.', 409);
  const signature = hash({
    planId: input.planId,
    guest: input.guest ?? null,
    amountMinor: input.amountMinor,
    method: input.method,
    receivedMinor: input.receivedMinor,
    reference: input.reference || '',
    ...(input.printReference === true ? { printReference: true } : {}),
    ...(input.upi ? { upi: input.upi } : {}),
    ...(input.tenders ? { tenders: input.tenders } : {}),
  });
  const previous = (plan.payments || []).find((p) => p.id === input.request_id);
  if (previous) {
    checkCollector(previous, req.user);
    if (previous.signature !== signature) fail('This payment request was already used.', 409);
    await reconcile(db, c, plan);
    return recordView(plan, c, input);
  }
  if (!Number.isSafeInteger(input.version) || input.version !== plan.version)
    fail('Another payment changed this bill. Refresh before collecting more.', 409);
  if (!c.options.enabled || (input.method !== 'Mixed' && !c.options.methods.includes(input.method)))
    fail('This payment method is not enabled in Captain.', 403);
  const paidGuests = new Set(plan.payments.flatMap((p) => p.guests));
  const indexes =
    input.guest === null || input.guest === undefined
      ? plan.guests.map((_, i) => i).filter((i) => !paidGuests.has(i))
      : [input.guest];
  if (
    !indexes.length ||
    indexes.some((i) => !Number.isInteger(i) || !plan.guests[i] || paidGuests.has(i))
  )
    fail('This guest bill has already been paid. Refresh the bill.', 409);
  const amount = indexes.reduce((sum, i) => sum + plan.guests[i].totalMinor, 0);
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor !== amount || amount <= 0)
    fail('The amount changed. Review the bill again.', 409);
  const tenders =
    input.method === 'Mixed'
      ? require('./captain-tenders').validate(input.tenders, amount, c.options.methods)
      : null;
  if (input.tenders && !tenders) fail('Invalid payment methods.');
  if (
    !Number.isSafeInteger(input.receivedMinor) ||
    input.receivedMinor < amount ||
    input.receivedMinor > 1e12 ||
    (!['Cash', 'Mixed'].includes(input.method) && input.receivedMinor !== amount)
  )
    fail('Enter the amount received.');
  if (
    tenders &&
    input.receivedMinor !== tenders.reduce((sum, tender) => sum + tender.receivedMinor, 0)
  )
    fail('Enter the amount received.');
  if (typeof (input.reference || '') !== 'string' || (input.reference || '').length > 100)
    fail('Invalid payment reference.');
  if (input.upi) {
    const currency = Money.snapshot(plan.snapshot);
    const inr =
      currency.currencyCode === 'INR' ||
      (!currency.currencyCode && currency.currencySymbol === '₹');
    if (
      input.method !== 'Upi' ||
      input.upi.verified !== true ||
      !inr ||
      currency.currencyDigits !== 2
    )
      fail('Verify the received UPI payment in the bank app.');
    if (
      !c.options.upiPayee ||
      input.upi.id !== c.options.upiPayee.id ||
      input.upi.name !== c.options.upiPayee.name
    )
      fail('The branch UPI details changed. Ask the cashier to verify this payment.', 409);
  }
  const allocations = {};
  for (const index of indexes)
    for (const line of plan.guests[index].lines) {
      const id = line.id.split(':')[0];
      allocations[id] = (allocations[id] || 0) + line.amountMinor;
    }
  if (
    Object.values(allocations).some((value) => !Number.isSafeInteger(value) || value < 0) ||
    Object.values(allocations).reduce((a, b) => a + b, 0) !== amount
  )
    fail('Ask the cashier to settle this bill.', 422);
  const payment = {
    id: input.request_id,
    signature,
    guests: indexes,
    amountMinor: amount,
    printReceipt: c.options.printReceipt,
    // Only authenticated POS collection can opt into a browser dialog. Phones keep the counter queue.
    receiptDelivery:
      req.captainPaymentDesktop && input.receiptDelivery === 'browser' ? 'browser' : 'queue',
    receivedMinor: input.receivedMinor,
    changeMinor: input.receivedMinor - amount,
    method: input.method,
    reference: (input.reference || '').trim(),
    printReference: input.printReference === true,
    ...(input.upi ? { upi: { ...c.options.upiPayee, verified: true } } : {}),
    allocations,
    ...(tenders ? { tenders: require('./captain-tenders').allocate(tenders, allocations) } : {}),
    at: new Date(),
    staffId: String(req.user._id || req.user.id),
    staffName: String(req.user.name || req.user.username || req.user.email || ''),
  };
  await reserveDrawer(db, c, plan);
  const result = await plans
    .updateOne(
      {
        _id: plan._id,
        ...baseFilter(c),
        state: 'open',
        version: plan.version,
        'payments.id': { $ne: input.request_id },
      },
      { $push: { payments: payment }, $inc: { version: 1 } }
    )
    .catch((error) => {
      if (error.code === 11000) fail('This payment request was already used.', 409);
      throw error;
    });
  if (!result.modifiedCount) {
    plan = await plans.findOne({ _id: plan._id, ...baseFilter(c) });
    if (!plan || plan.state === 'releasing' || plan.state === 'paid') {
      await releaseDrawer(db, c, String(input.planId));
      if (!plan || plan.state === 'releasing') fail('Refresh the table payment details.', 409);
    }
    const same = plan.payments.find((p) => p.id === input.request_id);
    if (same) checkCollector(same, req.user);
    if (!same || same.signature !== signature) {
      // A competing final payment may already have projected the drawer
      // before our reservation, but still be waiting for its receipt.
      if (plan.state === 'open' && plan.payments.length) await reconcile(db, c, plan);
      fail('Another payment changed this bill. Refresh before collecting more.', 409);
    }
  } else plan = await plans.findOne({ _id: plan._id, ...baseFilter(c) });
  await reconcile(db, c, plan);
  return recordView(plan, c, input);
}
module.exports = { settings, validateSettings, scope, prepare, release, record, reconcile, view };
