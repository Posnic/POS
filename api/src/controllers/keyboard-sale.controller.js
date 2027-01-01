'use strict';

const { localRegister } = require('../utils/register-authority');
const { ObjectId } = require('mongodb');
const { isDemoMode } = require('../config/demo-mode');
const BaseModel = require('../models/base.model');
const { canPos } = require('../utils/pos-permission.util');
const sales = require('./sales.controller');
const service = require('../services/sale.service');
const paymentMethods = require('../services/payment-methods');
const { counterPolicy } = require('../utils/currency');
const { activeCatalog } = require('../services/ask-posnic-catalog');
const demoData = require('../services/demo-data');
const { codes } = require('../utils/item-barcodes');
const imageStore = require('../utils/image-store');

// Resolve only bundled demo photos and local uploads. Do not expose a
// stored remote URL, an unrelated upload, or another shop's content key.
function productPhoto(stored, tenant) {
  if (typeof stored !== 'string') return {};
  const demo = stored.match(/^\/?(?:public\/)?static\/images\/demo\/([\w-]+\.webp)$/i);
  if (demo) return { image: '/static/images/demo/' + demo[1] };
  const url = imageStore.resolve(stored);
  if (!url.startsWith('/uploads/')) return {};
  const key = url.slice('/uploads/'.length);
  if (imageStore.isValidKey(key)) {
    if (!key.startsWith(String(tenant) + '/items/')) return {};
  } else if (
    !imageStore.isLegacyFile(key) ||
    (key.includes('/') && !/^item_images\/[^/]+$/.test(key))
  ) {
    return {};
  }
  return { image: url };
}
const { searchPattern } = require('../utils/safe-search');
const {
  conditions,
  exactNumericCodes,
  checkoutCustomerFields,
} = require('../helpers/sales-search-fields');
const SettingsRepository = require('../repositories/settings.repository');
const validId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const amount = (value) => Number.isFinite(value) && value >= 0;
const {
  weighed,
  measured,
  validQuantity,
  validPackLines,
  matchesMeasurement,
  measurementReview,
} = require('../helpers/counter-measurement');

// Read only the identifiers needed to open an existing kitchen ticket.
async function tableOrders(req, res, scope) {
  if (!sales.checkPermission('sales', 'read', req.user)) return res.sendStatus(403);
  const { expectedUser, expectedBranch, term = '', start = '0', ticket } = req.query;
  if (expectedUser !== String(scope.userId) || expectedBranch !== String(scope.branchId))
    return res.sendStatus(409);
  if (req.query.kind === 'available-tables') {
    const floor = require('../services/captain-tables');
    const tables = await floor.availableTables(await BaseModel.getDb(), {
      branchId: new ObjectId(scope.branchId),
      license: new ObjectId(scope.licenseId),
      branch: scope.branchSettings,
    });
    res.set('Cache-Control', 'private, no-store');
    return res.json({
      branch: expectedBranch,
      user: expectedUser,
      guestsRequired: scope.branchSettings?.restaurant_require_guests === true,
      tables,
    });
  }
  if (
    (ticket !== undefined && (typeof ticket !== 'string' || !/^[a-f\d]{24}$/i.test(ticket))) ||
    typeof term !== 'string' ||
    term.length > 80 ||
    typeof start !== 'string' ||
    !/^\d{1,6}$/.test(start)
  )
    return res.sendStatus(400);
  const sessions = require('../utils/session-filter.util');
  const { tableOccupancy } = require('../helpers/floor-eligibility');
  const filter = await sessions.applySessionFilterToSalesFilters(req, {});
  const text = (field) => ({
    $convert: { input: '$' + field, to: 'string', onError: '', onNull: '' },
  });
  const match = (field, regex) => ({ $regexMatch: { input: text(field), regex, options: 'i' } });
  const tests = [match('table_number', '\\S')];
  if (term.trim()) {
    const pattern = searchPattern(term);
    tests.push({ $or: [match('table_number', pattern), match('sales_id', pattern)] });
  }
  const db = await BaseModel.getDb();
  const orders = db.collection('sales');
  const query = {
    ...filter,
    license: new ObjectId(scope.licenseId),
    branch_id: new ObjectId(scope.branchId),
    sale_process: 'KOT',
    payment_status: { $nin: ['Paid', 'Cancelled'] },
    dine_type: { $not: /^take[\s_-]*away$/i },
    $and: [tableOccupancy(), { $expr: { $and: tests } }],
  };
  const { tablePreview } = require('../helpers/kitchen-rounds');
  const projection = {
    table_number: 1,
    sales_id: 1,
    'items.item_name': 1,
    'items.name': 1,
    'items.item_quantity': 1,
    'items.quantity': 1,
    'items.sale_inline_item_qty': 1,
    'items.return': 1,
    'items.cancelled': 1,
    'items.status': 1,
  };
  // A long ticket may have changed since the list was drawn. Recheck the
  // same floor/session scope and send only the current active dish lines.
  if (ticket !== undefined) {
    query.$and.push({ _id: new ObjectId(ticket) });
    const row = await orders.findOne(query, { projection });
    if (!row) return res.sendStatus(404);
    res.set('Cache-Control', 'no-store');
    return res.json({
      branch: expectedBranch,
      user: expectedUser,
      ticket: String(row._id),
      table: String(row.table_number),
      order: String(row.sales_id ?? ''),
      dishes: tablePreview(row, row.items?.length)?.dishes || [],
    });
  }
  // Rank before paging. A newer Table 12 must not displace Table 1.
  const exact = '^' + searchPattern(term) + '$';
  const rows = term.trim()
    ? await orders
        .aggregate([
          { $match: query },
          {
            $project: {
              ...projection,
              exact: { $or: [match('table_number', exact), match('sales_id', exact)] },
            },
          },
          { $sort: { exact: -1, _id: -1 } },
          { $skip: Number(start) },
          { $limit: 7 },
        ])
        .toArray()
    : await orders
        .find(query, { projection })
        .sort({ _id: -1 })
        .skip(Number(start))
        .limit(7)
        .toArray();
  res.set('Cache-Control', 'no-store');
  return res.json({
    branch: expectedBranch,
    user: expectedUser,
    more: rows.length > 6,
    rows: rows.slice(0, 6).map((row) => ({
      id: String(row._id),
      table: String(row.table_number),
      order: String(row.sales_id ?? ''),
      exact: row.exact === true,
      // Bound the on-demand expanded view to this page, with no second lookup.
      preview: tablePreview(row, 12),
    })),
  });
}

function refundAccess(user) {
  return (
    sales.checkPermission('sales', 'read', user) &&
    user.access?.sales?.write === true &&
    canPos(user, 'refund') &&
    !(Number(user.access?.pos?.refund_max_amount) > 0)
  );
}

// A price lookup can outlive the permission or the shift it started with.
// Revalidate against the protected login, never a user supplied by the till.
async function currentRefundAccess(req, context, sale, selection) {
  const { db, license, branchId, register, deviceId } = context;
  if (req.isApiKey || req.isScopedApiToken) return 403;
  let current;
  try {
    current = await require('../middleware/auth').revalidateOperator(req);
  } catch (error) {
    if (error.statusCode === 403) return 403;
    throw error;
  }
  if (
    !require('../services/ai-assist-operator').activeOperator(current) ||
    String(current._id) !== selection.expectedUser ||
    String(current.license) !== String(license) ||
    String(req.tenantContext.branchId) !== String(branchId) ||
    !refundAccess(current) ||
    !sales.checkPermission('sales', 'write', current) ||
    current.access?.sale?.read === false ||
    current.access?.sale?.write === false
  )
    return 403;
  if (
    current.access?.sales?.session_filter === true ||
    req.user.access?.sales?.session_filter === true
  ) {
    const dates = await require('../services/ai-assist-recorded-sales').receiptSessionDates(
      req,
      db
    );
    if (
      !dates ||
      !(sale.date instanceof Date) ||
      !(sale.date >= dates.$gte && sale.date <= dates.$lte)
    )
      return 403;
  }
  const branch = await db.collection('branches').findOne(
    { _id: branchId, license, is_deleted: { $ne: true } },
    {
      projection: {
        cash_register_enable: 1,
        table_options: 1,
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currencyDigits: 1,
        currency_digits: 1,
        currencySymbol: 1,
        currency_symbol: 1,
        currency_type: 1,
        currency_text: 1,
      },
    }
  );
  if (
    !branch ||
    ![undefined, null, false, 'false', 'disable', 0, '0', ''].includes(branch.table_options)
  )
    return 409;
  const money = counterPolicy(branch);
  if (
    money.currencyCode !== selection.currency ||
    money.currencyDigits !== selection.digits ||
    (branch.cash_register_enable !== false) !== !!register
  )
    return 409;
  if (register) {
    if (!deviceId) return 409;
    const shift = await db.collection('cashregister').findOne(
      {
        _id: register._id,
        license,
        branch_id: branchId,
        ...localRegister,
        register_status: 'Opened',
        lock_device_id: deviceId,
        current_user_id: { $in: [new ObjectId(selection.expectedUser), selection.expectedUser] },
      },
      { projection: { currencyCode: 1, currencyDigits: 1, currency_digits: 1 } }
    );
    if (
      !shift ||
      (shift.currencyCode && shift.currencyCode !== selection.currency) ||
      (shift.currencyDigits ?? shift.currency_digits ?? 2) !== selection.digits
    )
      return 409;
  }
  return 200;
}

function exchangeContext(scope) {
  return {
    ...scope,
    licenseId: String(scope.licenseId),
    branchId: String(scope.branchId),
    userId: String(scope.userId),
    checkMeasurement: true,
    reviewDocumentUnits: true,
  };
}

// The router selects the operation. A preview body must never trigger a write.
async function keyboardSale(req, res, next, operation, confirmation) {
  try {
    if (!isDemoMode()) return res.sendStatus(404);
    const exchange = req.body?.exchangeReturn;
    if (exchange !== undefined && (operation !== 'sale' || req.method !== 'POST'))
      return res.sendStatus(400);
    if (!sales.checkPermission('sales', 'write', req.user)) return res.sendStatus(403);
    await sales.ensureContext(req);
    const scope = await sales.buildSaleContext(req);
    const branch = scope.branchSettings;
    const money = counterPolicy(branch);
    const { currencyCode } = money;
    if (
      !scope.licenseId ||
      !scope.branchId ||
      !scope.userId ||
      String(branch?._id) !== String(scope.branchId) ||
      String(branch.license) !== String(scope.licenseId) ||
      !currencyCode
    )
      return res.status(409).json({ message: 'Use Classic for this branch.' });
    // Older shops can store switches as strings. Unknown states must still
    // keep restaurant pricing, seating and kitchen actions on the full till.
    const lookup =
      operation === 'sale' &&
      req.method === 'GET' &&
      ['table-orders', 'available-tables'].includes(req.query.kind);
    if ([true, 'true', 'enable', 1, '1'].includes(branch.table_options)) {
      if (lookup) return await tableOrders(req, res, scope);
      return res.status(409).json({
        code: 'RESTAURANT_WORKSPACE',
        canReadOrders: sales.checkPermission('sales', 'read', req.user) === true,
        message: 'Use Classic for this branch.',
      });
    }
    if (lookup) return res.sendStatus(409);
    if (![undefined, null, false, 'false', 'disable', 0, '0', ''].includes(branch.table_options))
      return res.status(409).json({ message: 'Use Classic for this branch.' });
    const db = await BaseModel.getDb();
    const license = new ObjectId(scope.licenseId);
    const branchId = new ObjectId(scope.branchId);
    const { register_id, items } = (req.method === 'GET' ? req.query : req.body) || {};
    const reviewShift =
      operation === 'sale' && req.method === 'GET' && req.query.kind === 'register-summary';
    const reviewCash =
      operation === 'sale' && req.method === 'GET' && req.query.kind === 'held-cash-status';
    const canReadSales = sales.checkPermission('sales', 'read', req.user);
    const canReviewShift = canReadSales && req.user.access?.sale?.read !== false;
    if (reviewShift || reviewCash) {
      res.set('Cache-Control', 'no-store');
      if (!canReviewShift) return res.sendStatus(403);
      if (
        req.query.expectedBranch !== String(scope.branchId) ||
        req.query.expectedUser !== String(scope.userId)
      )
        return res.sendStatus(409);
    }
    let register;
    if (branch.cash_register_enable !== false) {
      register =
        validId(register_id) &&
        scope.deviceId &&
        (await db.collection('cashregister').findOne(
          {
            _id: new ObjectId(register_id),
            license,
            branch_id: branchId,
            ...localRegister,
            register_status: 'Opened',
            current_user_id: { $in: [new ObjectId(scope.userId), String(scope.userId)] },
            lock_device_id: scope.deviceId,
          },
          {
            projection: reviewShift
              ? {
                  register_name: 1,
                  currencyCode: 1,
                  currencyDigits: 1,
                  currency_digits: 1,
                  opening_float: 1,
                  register_sales: 1,
                  invoice_collections: 1,
                  cashInOutDetail: 1,
                  cashin_amount: 1,
                  cashout_amount: 1,
                  invoice_payment_locks: 1,
                  refund_locks: 1,
                  refund_postings: 1,
                  captain_payment_locks: 1,
                  checkout_locks: 1,
                  parked_checkout_locks: 1,
                  payment_correction_locks: 1,
                }
              : { register_name: 1 },
          }
        ));
      if (!register)
        return res.status(409).json({
          code: 'REGISTER_REQUIRED',
          message: 'Open your register in Classic first.',
        });
    }
    // Use the same local drawer evidence for payment recovery and the
    // first return on a paid counter hold. Neither operation posts cash.
    async function settledCounterCash(saleId, allowReceipt) {
      const id = new ObjectId(saleId);
      const sessions = require('../utils/session-filter.util');
      const filter = await sessions.applySessionFilterToSalesFilters(req, {});
      const { SALE_STATUS } = require('../constants');
      const sale = await db.collection('sales').findOne(
        {
          $and: [
            filter,
            {
              _id: id,
              license,
              branch_id: branchId,
              updated_by_id: new ObjectId(scope.userId),
              cashregister_id: {
                $in: register ? [register._id, String(register._id)] : [null, ''],
              },
              sale_process: 'Edit',
              payment_status: 'Paid',
              payment_mode: 'Cash',
              payment_pending: { $in: [0, null] },
              currencyCode,
              currencyDigits: money.currencyDigits,
              is_deleted: { $ne: true },
              status: {
                $nin: [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED],
              },
              payment_correction_pending: { $exists: false },
              return_refund_lock: { $exists: false },
              'return_refund_transactions.0': { $exists: false },
              'paid_bill_corrections.0': { $exists: false },
              'payment_corrections.0': { $exists: false },
            },
          ],
        },
        allowReceipt
          ? {}
          : {
              projection: {
                sales_id: 1,
                sales_total: 1,
                cash_received: 1,
                change_due: 1,
                multi_payment: 1,
                payment_mode: 1,
                '_syncMeta.src': 1,
              },
            }
      );
      if (!sale || require('../utils/register-authority').isReplica(sale)) return null;
      const rows = require('../helpers/sale-payment-summary').rows(sale);
      if (rows.length !== 1 || rows[0].method !== 'Cash' || rows[0].amount !== sale.sales_total)
        return null;
      if (register) {
        const ids = [id, saleId];
        const matching = {
          $filter: {
            input: { $ifNull: ['$register_sales', []] },
            as: 'row',
            cond: { $or: [{ $in: ['$$row.sales_id', ids] }, { $in: ['$$row.sale_id', ids] }] },
          },
        };
        const matched = await db.collection('cashregister').findOne(
          {
            _id: register._id,
            license,
            branch_id: branchId,
            ...localRegister,
            register_status: 'Opened',
            lock_device_id: scope.deviceId,
            current_user_id: { $in: [new ObjectId(scope.userId), String(scope.userId)] },
            'parked_checkout_locks.sale': { $nin: ids },
          },
          {
            projection: {
              currencyCode: 1,
              currencyDigits: 1,
              currency_digits: 1,
              rows: { $slice: [matching, 2] },
            },
          }
        );
        if (
          matched?.rows?.length !== 1 ||
          (matched.currencyCode && matched.currencyCode !== currencyCode) ||
          (matched.currencyDigits ?? matched.currency_digits ?? 2) !== money.currencyDigits
        )
          return null;
        const [row] = matched.rows;
        if (
          !(row.sales_id instanceof ObjectId) ||
          !id.equals(row.sales_id) ||
          (row.sale_id != null && !id.equals(row.sale_id)) ||
          (row.sale_no != null && row.sale_no !== sale.sales_id) ||
          row.register_paymentmode !== 'Cash' ||
          row.register_amount !== sale.sales_total
        )
          return null;
        // The close tally uses the split before the tender label. Both must
        // agree before a lost payment acknowledgement can be cleared.
        try {
          const { tally } = require('../helpers/register-tally');
          const { toMinor } = require('../utils/currency');
          const totals = tally({ register_sales: [row] }, money);
          if (totals.size !== 1 || totals.get('cash') !== toMinor(sale.sales_total, money))
            return null;
        } catch {
          return null;
        }
      }
      return sale;
    }
    if (reviewCash) {
      // Confirm only a completed local cash edit by this cashier. Absence,
      // a pending register posting or a correction never proves nonpayment.
      const { saleId } = req.query;
      if (!validId(saleId) || (!register && register_id)) return res.sendStatus(409);
      const allowReceipt = canPos(req.user, 'reprint_receipt');
      const sale = await settledCounterCash(saleId, allowReceipt);
      if (!sale) return res.sendStatus(409);
      // Match the receipt reader's creator restriction. Never replay the settlement
      // or send the full sale, customer fields or internal notes to the client.
      const lines =
        allowReceipt &&
        String(sale.created_by_id) === String(scope.userId) &&
        service.plainCashBasket(sale) &&
        sale.items.every((line) => typeof line.item_name === 'string' && line.item_name)
          ? sale.items.map(({ item_name, item_quantity, item_unit, total_amount }) => ({
              item_name,
              item_quantity,
              item_unit,
              total_amount,
            }))
          : undefined;
      return res.json({
        saleId,
        bill: sale.sales_id,
        total: sale.sales_total,
        lines,
        currency: currencyCode,
        digits: money.currencyDigits,
        paid: true,
        received: sale.cash_received,
        change: sale.change_due,
      });
    }
    const canReturn = refundAccess(req.user);
    const canCashExchange = Boolean(
      process.env.POSNIC_DEMO_CASH_EXCHANGE === '1' &&
      canReturn &&
      register &&
      scope.deviceId &&
      scope.stockManagement &&
      (!process.env.POSNIC_SYNC_PAIRED || process.env.POSNIC_SYNC_PAIRED === '0')
    );
    if (confirmation) {
      if (!canReturn) return res.sendStatus(403);
      if (
        !register ||
        !scope.deviceId ||
        !scope.stockManagement ||
        req.body.expectedBranch !== String(branchId) ||
        req.body.expectedUser !== String(scope.userId) ||
        !require('../utils/currency').matchesCounterMoney(req.body.counter_money, branch) ||
        !validId(exchange.id) ||
        exchange.method !== 'Cash' ||
        (process.env.POSNIC_SYNC_PAIRED && process.env.POSNIC_SYNC_PAIRED !== '0')
      )
        return res.sendStatus(409);
      if (confirmation.action === 'recover') {
        const source = await db.collection('sales').findOne(
          {
            _id: new ObjectId(exchange.id),
            license,
            branch_id: branchId,
            user_id: new ObjectId(scope.userId),
          },
          { projection: { date: 1, sales_id: 1 } }
        );
        if (!source || source.sales_id !== confirmation.number) return res.sendStatus(409);
        const checkAccess = () =>
          currentRefundAccess(
            req,
            { db, license, branchId, register, deviceId: scope.deviceId },
            source,
            {
              expectedUser: String(scope.userId),
              currency: currencyCode,
              digits: money.currencyDigits,
            }
          );
        const access = await checkAccess();
        if (access !== 200) return res.sendStatus(access);
        const result = await require('../services/till-cash-exchange').recoverRequest(db, {
          context: exchangeContext(scope),
          register: String(register._id),
          request: confirmation.request,
          authorize: async () => (await checkAccess()) === 200,
          expected: {
            ...confirmation,
            source: exchange.id,
            currencyCode,
            currencyDigits: money.currencyDigits,
          },
        });
        return res.status(result.state === 'done' ? 200 : 409).json(result);
      }
    }
    if (reviewShift) {
      // Never present an intermediate payment or use the branch's current
      // precision to reinterpret a shift opened with another currency.
      if (
        !register ||
        (register.currencyCode && register.currencyCode !== currencyCode) ||
        (register.currencyDigits ?? register.currency_digits ?? 2) !== money.currencyDigits ||
        Object.entries(register).some(([key, value]) => key.endsWith('_locks') && value?.length)
      )
        return res.sendStatus(409);
      const { pendingWalletReturn } = require('../services/business-return-register');
      const pending =
        register.refund_postings?.length &&
        (await pendingWalletReturn(db.collection('sales'), {
          ...register,
          branch_id: branchId,
          license,
        }));
      if (pending) {
        if (
          !canReturn ||
          !sales.checkPermission('customer', 'read', req.user) ||
          !sales.canReviewCounterWallet(req.user, branch) ||
          String(pending.user_id) !== String(scope.userId)
        )
          return res.sendStatus(409);
        return res.json({
          registerId: register._id,
          registerName: register.register_name,
          branch: String(branchId),
          user: String(scope.userId),
          currency: currencyCode,
          digits: money.currencyDigits,
          walletReturn: { _id: String(pending._id), sale_number: pending.sales_id },
        });
      }
      const summary = require('../helpers/register-tally').reconciliation(register);
      const cash = summary.rows.find((row) => row.method === 'cash');
      if (!cash || !Number.isFinite(cash.expected)) return res.sendStatus(409);
      const { toMinor, fromMinor } = require('../utils/currency');
      const opening = Number(register.opening_float ?? 0);
      const cashNet =
        toMinor(cash.expected, money) -
        toMinor(opening, money) -
        toMinor(summary.cashIn, money) +
        toMinor(summary.cashOut, money);
      return res.json({
        registerId: register._id,
        registerName: register.register_name,
        branch: String(branchId),
        user: String(scope.userId),
        currency: currencyCode,
        digits: summary.digits,
        opening,
        cashNet: fromMinor(cashNet, money),
        expected: cash.expected,
        cashIn: summary.cashIn,
        cashOut: summary.cashOut,
        received: summary.received,
        refunds: summary.refunds,
        net: summary.net,
        collections: summary.collections || 0,
        previouslyBilled: summary.previouslyBilled || 0,
        outstanding: fromMinor(
          toMinor(summary.total, money) -
            toMinor(summary.net, money) +
            toMinor(summary.collections || 0, money) +
            toMinor(summary.previouslyBilled || 0, money),
          money
        ),
        invoiceOnly: !summary.transactions && summary.collections > 0,
        cashOnly: summary.rows.length === 1 && summary.received > 0 && !summary.refunds,
        total: summary.total,
      });
    }
    const canFind = sales.checkPermission('customer', 'read', req.user);
    const canUsePoints = () =>
      canFind &&
      req.user.access?.customer?.read !== false &&
      sales.checkPermission('customers', 'read', req.user) &&
      sales.checkPermission('sales', 'read', req.user) &&
      require('../services/loyalty-checkout').localCounterPoints();
    const canPreview = canReadSales && canPos(req.user, 'reprint_receipt');
    const documentAccess = (enabled) =>
      enabled === true && canReadSales && req.user.access?.sale?.read !== false
        ? require('../helpers/counter-quotes').access(
            branch,
            canFind &&
              req.user.access?.customer?.read !== false &&
              sales.checkPermission('customers', 'read', req.user)
          )
        : undefined;
    const invoiceAccess = () => {
      const access = documentAccess(branch.invoices_enable);
      if (!access) return undefined;
      // A paired till cannot originate a draft on the cloud issuing ledger.
      const write =
        req.user.access?.sale?.write !== false &&
        (!process.env.POSNIC_SYNC_PAIRED || process.env.POSNIC_SYNC_PAIRED === '0');
      return {
        ...access,
        write,
        registerId: register?._id?.toString() || '',
        showSeller: branch.sales_team_enable === true,
        currencyCode,
        digits: money.currencyDigits,
      };
    };
    const quoteAccess = () => {
      const access = documentAccess(branch.quotes_enable);
      return (
        access && {
          ...access,
          convert:
            req.user.access?.sale?.write !== false &&
            (!process.env.POSNIC_SYNC_PAIRED || process.env.POSNIC_SYNC_PAIRED === '0'),
        }
      );
    };
    if (operation === 'sale' && req.method === 'GET' && req.query.kind === 'invoices') {
      return await require('../helpers/counter-quotes').read(
        req.query,
        res,
        scope,
        invoiceAccess(),
        true,
        canPreview
      );
    }
    if (operation === 'sale' && req.method === 'GET' && req.query.kind === 'quotes') {
      return await require('../helpers/counter-quotes').read(
        req.query,
        res,
        scope,
        quoteAccess(),
        false,
        canPreview
      );
    }
    const listPoints = operation === 'pendingPoints';
    const receipt = operation === 'receipt';
    if (receipt || listPoints || operation === 'recoverPoints') {
      res.set('Cache-Control', 'no-store');
      if (receipt ? !canPreview : !canUsePoints()) return res.sendStatus(403);
      const { expectedUser, expectedBranch, saleId } = req.body || {};
      const copy = receipt && req.body?.receiptCopy === true;
      const audit = receipt && req.body?.paymentAudit === true;
      const credit = receipt && req.body?.creditCustomer !== undefined;
      if (credit && (!validId(req.body.creditCustomer) || audit || copy))
        return res.sendStatus(400);
      if (credit && !sales.canReviewCounterCredit(req.user, branch)) return res.sendStatus(403);
      if (audit && copy) return res.sendStatus(400);
      const canAudit = receipt && require('../utils/branch-access').allowed(req.user, 'sales');
      if (audit && !canAudit) return res.sendStatus(403);
      if (expectedUser !== String(scope.userId) || expectedBranch !== String(branchId))
        return res.sendStatus(409);
      if (
        (listPoints ? saleId !== undefined : !validId(saleId)) ||
        Object.keys(req.body).some(
          (key) =>
            !(credit && key === 'creditCustomer') &&
            !(copy && key === 'receiptCopy') &&
            !(audit && key === 'paymentAudit') &&
            !['expectedUser', 'expectedBranch', 'saleId', 'register_id'].includes(key)
        )
      )
        return res.sendStatus(400);
      const sessions = require('../utils/session-filter.util');
      const filter = await sessions.applySessionFilterToSalesFilters(req, {});
      const { SALE_STATUS } = require('../constants');
      const eligible = {
        ...filter,
        license,
        branch_id: branchId,
        created_by_id: new ObjectId(scope.userId),
        cashregister_id: { $in: register ? [register._id, String(register._id)] : [null, ''] },
        is_deleted: { $ne: true },
        status: {
          $nin: [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED],
        },
      };
      if (receipt) {
        // A copy and a tender refresh share the same operator, register and session scope.
        const sale = await db.collection('sales').findOne(
          {
            $and: [
              eligible,
              {
                _id: new ObjectId(saleId),
                ...(credit
                  ? {
                      customer_id: new ObjectId(req.body.creditCustomer),
                      sale_process: 'Add',
                      payment_status: { $in: ['Partialy Paid', 'Unpaid'] },
                      'payment_corrections.0': { $exists: false },
                    }
                  : { payment_status: 'Paid' }),
                payment_correction_pending: { $exists: false },
                return_refund_lock: { $exists: false },
                'return_refund_transactions.0': { $exists: false },
                'paid_bill_corrections.0': { $exists: false },
              },
            ],
          },
          {
            projection: copy
              ? {}
              : {
                  sales_id: 1,
                  sales_total: 1,
                  sale_process: 1,
                  payment_status: 1,
                  payment_pending: 1,
                  partial_balance: 1,
                  captain_edit_until: 1,
                  currencyCode: 1,
                  currencyDigits: 1,
                  captain_transfer_allocation: 1,
                  '_syncMeta.src': 1,
                  payment_corrections: audit ? 1 : { $slice: -1 },
                  multi_payment: 1,
                  payment_mode: 1,
                  paid_amount: 1,
                  cash_received: 1,
                  change_due: 1,
                },
          }
        );
        if (!sale) return res.sendStatus(409);
        const payments = require('../helpers/sale-payment-summary').rows(sale);
        if (credit) {
          // This is the original bill preview only. Never offer payment correction,
          // a history copy or a stale balance after a subsequent collection.
          const { toMinor } = require('../utils/currency');
          const paid = sale.partial_balance;
          const due = sale.payment_pending;
          if (
            sale.currencyCode !== currencyCode ||
            sale.currencyDigits !== money.currencyDigits ||
            sale.captain_transfer_allocation ||
            !Number.isFinite(paid) ||
            paid < 0 ||
            !Number.isFinite(due) ||
            due <= 0 ||
            !Number.isFinite(sale.sales_total) ||
            toMinor(paid, money) + toMinor(due, money) !== toMinor(sale.sales_total, money) ||
            (sale.payment_status === 'Unpaid'
              ? paid !== 0 || payments.length !== 0
              : paid <= 0 ||
                payments.length !== 1 ||
                payments[0].method !== 'Cash' ||
                payments[0].amount !== paid)
          )
            return res.sendStatus(409);
          return res.json({ bill: sale.sales_id, payments, balanceDue: due });
        }
        if (!payments.length && sale.sales_total !== 0) return res.sendStatus(409);
        const copyAvailable =
          ['Add', 'Edit'].includes(sale.sale_process) &&
          !sale.captain_transfer_allocation &&
          sale.currencyCode === currencyCode &&
          sale.currencyDigits === money.currencyDigits;
        if (copy) {
          if (!copyAvailable) return res.sendStatus(409);
          const data = require('../helpers/receipt-picker').copyDocument(sale, branch, payments);
          if (!data) return res.sendStatus(409);
          return res.json({ bill: sale.sales_id, payments, data });
        }
        if (audit) {
          if (!copyAvailable || !sale.payment_corrections?.length) return res.sendStatus(409);
          const history = require('../helpers/receipt-picker').paymentAudit(sale, branch);
          if (!history) return res.sendStatus(409);
          return res.json({ bill: sale.sales_id, payments, audit: history });
        }
        let canCorrect = false;
        if (
          payments.length &&
          [true, 'true'].includes(branch.allow_payment_correction) &&
          !require('../utils/register-authority').isReplica(sale) &&
          require('../utils/branch-access').allowed(req.user, 'sales')
        ) {
          // Only an opened tender needs methods. A cash-only shop can still
          // correct an older split, but cannot reallocate an all-cash payment.
          const methods = await require('../services/payment-correction')
            .correctionMethods(db, { branchId, license, branch }, sale)
            .catch(() => []);
          canCorrect = methods.some(
            (method) =>
              payments.length > 1 || method.toLowerCase() !== payments[0].method.toLowerCase()
          );
        }
        return res.json({
          copyAvailable,
          bill: sale.sales_id,
          corrected: !!sale.payment_corrections?.length,
          ...(canAudit &&
            copyAvailable &&
            sale.payment_corrections?.length && { auditAvailable: true }),
          canCorrect,
          payments,
          received: sale.cash_received,
          change: sale.change_due,
        });
      }
      eligible.loyalty_redeem_points = { $gt: 0 };
      if (listPoints) {
        // Start with outstanding local claims. Never scan the sale history on an item lookup.
        const pending = await db
          .collection('loyalty_checkouts')
          .aggregate([
            {
              $match: {
                license,
                branch_id: branchId,
                sale_id: { $type: 'objectId' },
                posting: { $exists: true },
              },
            },
            {
              $lookup: { from: 'sales', localField: 'sale_id', foreignField: '_id', as: 'receipt' },
            },
            { $unwind: '$receipt' },
            { $match: { $expr: { $eq: ['$receipt.customer_id', '$_id'] } } },
            { $replaceRoot: { newRoot: '$receipt' } },
            { $match: eligible },
            { $sort: { _id: 1 } },
            { $project: { _id: 1, sale_number: '$sales_id' } },
          ])
          .toArray();
        return res.json({ pending });
      }
      const sale = await db
        .collection('sales')
        .findOne({ $and: [eligible, { _id: new ObjectId(saleId) }] });
      if (!sale) return res.sendStatus(404);
      const { recoverPoints } = require('../services/loyalty-checkout');
      try {
        if (await recoverPoints(db, sale, license)) return res.json({ completed: true });
      } catch {
        // No sale submission, printing or other benefits on this path.
        return res.sendStatus(409);
      }
      return res.sendStatus(409);
    }
    const methods = await paymentMethods.read(db, branch);
    if (!methods.includes('Cash'))
      return res.status(409).json({
        code: 'CASH_UNAVAILABLE',
        message: 'Cash is unavailable. Use Classic.',
      });
    res.set('Cache-Control', 'no-store');
    const canReadMinimum = Boolean(
      canReviewShift &&
      req.user.access?.sale?.write !== false &&
      req.user.access?.sales?.write !== false &&
      sales.canReviewCounterCredit(req.user, branch)
    );
    const canCollectCredit = Boolean(register && canReadMinimum);
    if (operation === 'creditMinimum') {
      if (!canReadMinimum) return res.sendStatus(403);
      const { customer, total, currency, digits, expectedBranch, expectedUser } = req.body;
      if (
        !validId(customer) ||
        expectedBranch !== String(branchId) ||
        expectedUser !== String(scope.userId) ||
        currency !== currencyCode ||
        digits !== money.currencyDigits ||
        !Number.isSafeInteger(total) ||
        total <= 0
      )
        return res.sendStatus(409);
      const check = await sales.checkCustomerCreditLimit(req, {
        customer_id: customer,
        sales_total: total / money.factor,
        unpaid: true,
      });
      // Return only the minimum for this sale, never the customer's ledger or limit.
      if (!check.blocked) return res.json({ data: { minimum: 0 } });
      const room = sales.counterCreditRoom(check.data, branch);
      if (room === null) return res.sendStatus(check.statusCode || 409);
      return res.json({ data: { minimum: Math.max(0, total - Math.round(room * money.factor)) } });
    }
    if (operation === 'creditReview' || operation === 'creditCash') {
      if (!canCollectCredit) return res.sendStatus(403);
      const { expectedUser, expectedBranch, number, currency, digits } = req.body;
      if (
        typeof number !== 'string' ||
        !number.trim() ||
        number.length > 128 ||
        expectedUser !== String(scope.userId) ||
        expectedBranch !== String(branchId) ||
        currency !== currencyCode ||
        digits !== money.currencyDigits
      )
        return res.sendStatus(409);
      const sessions = require('../utils/session-filter.util');
      const Credit = require('../services/credit.service');
      const result = await Credit.counterReceipt({
        db,
        license,
        branchId,
        userId: new ObjectId(scope.userId),
        deviceId: scope.deviceId,
        session: await sessions.applySessionFilterToSalesFilters(req, {}),
        registerId: String(register._id),
        number,
        currency,
        digits,
        confirmation: operation === 'creditCash' ? req.body : null,
      });
      if (!result) return res.status(409).json({ submission_outcome: 'not_saved' });
      return res.json({ data: result });
    }
    if (operation === 'heldCash' || operation === 'heldCounts') {
      if (!canReviewShift) return res.sendStatus(403);
      const { expectedUser, expectedBranch, currency, digits, revision, total } = req.body;
      const { id } = req.params;
      if (
        !validId(id) ||
        expectedUser !== String(scope.userId) ||
        expectedBranch !== String(branchId) ||
        currency !== currencyCode ||
        digits !== money.currencyDigits ||
        (register_id && !register)
      )
        return res.sendStatus(409);
      const [held] = await service.getLatestSales(
        { branchId, licenseId: license, holdOnly: true, holdId: id },
        { forCash: true }
      );
      if (
        !held ||
        String(held.branch_id) !== expectedBranch ||
        held.updated_date.toISOString() !== revision ||
        held.currencyCode !== currency ||
        held.currencyDigits !== digits ||
        (held.salesperson_credit && branch.sales_team_enable !== true)
      )
        return res.sendStatus(409);
      const counts = req.body.quantities;
      if (counts !== undefined && held.cashregister_id && !register) return res.sendStatus(409);
      const revised = counts === undefined ? null : service.parkedCounts(held, counts);
      if (operation === 'heldCounts') {
        if (!revised || held.sales_total !== total) return res.sendStatus(409);
        res.set('Cache-Control', 'no-store');
        const index = await require('../services/parked-sale-stock').shortageIndex(
          db,
          { license, branch_id: branchId },
          held.items,
          counts
        );
        if (index >= 0) return res.status(409).json({ data: { issue: 'stock', index } });
        return res.json({ type: 'success', data: { id, revision, ...revised } });
      }
      if (counts !== undefined && (!revised || req.body.received === undefined))
        return res.sendStatus(409);
      if ((revised ? revised.total : held.sales_total) !== total) return res.sendStatus(409);
      if (revised) req.parkedCounts = counts;
      const received = req.body.received;
      if (received !== undefined) {
        if (typeof received !== 'number' || !Number.isFinite(received) || received < total)
          return res.sendStatus(409);
        try {
          const minor = require('../utils/currency').toMinor(received, money);
          if (minor / money.factor !== received) return res.sendStatus(409);
          req.cashReceivedMinor = minor;
          req.cashReceivedDigits = digits;
        } catch {
          return res.sendStatus(409);
        }
      }
      req.exactParkedCash = true;
      req.body = {
        expected_hold_revision: revision,
        sales_total: total,
        payment_mode: 'Cash',
        multi_payment: { Cash: total },
        register_id: register_id || '',
        // Explicitly preserve counter service. A missing value defaults to Dine-in on edit.
        dine_type: held.dine_type || '',
        sales_description: held.sales_description,
        customer_name: held.customer_name,
        salesperson_code: held.salesperson_credit?.code || '',
        items: held.items.map(
          (
            { item_id, item_name, item_quantity, item_unit, sale_inline_item_price, line_id },
            i
          ) => ({
            item_id,
            item_name,
            ...(line_id ? { line_id } : {}),
            item_quantity: revised ? counts[i] : item_quantity,
            item_unit,
            sale_inline_item_price,
          })
        ),
      };
      return next();
    }
    const invoice = operation === 'invoice';
    const cartDocument = invoice || operation === 'quotation';
    let documentId;
    if (cartDocument) {
      const access = invoice ? invoiceAccess() : quoteAccess();
      if (invoice && !access?.write) return res.sendStatus(403);
      if (!access || req.user.access?.sale?.write === false) return res.sendStatus(403);
      const { action, expectedBranch, expectedUser, currency, digits, key, revision } = req.body;
      if (
        expectedBranch !== String(branchId) ||
        expectedUser !== String(scope.userId) ||
        currency !== currencyCode ||
        digits !== money.currencyDigits
      )
        return res.sendStatus(409);
      if (invoice && ['payment', 'check-payment'].includes(action)) {
        if (!access.buyers) return res.sendStatus(403);
        if (!validId(req.body.id)) return res.sendStatus(400);
        return await require('../helpers/counter-invoice-payments').record(
          req.body,
          res,
          access,
          scope,
          methods,
          register?._id?.toString() || ''
        );
      }
      if (invoice && action === 'check-issue') {
        // Never forward a payment, review or caller-controlled booking flag.
        const { id } = req.body;
        if (!validId(id)) return res.sendStatus(400);
        const result = await require('../services/invoice-booking').issueInvoice(id, scope, {
          checkOnly: true,
        });
        if (result.code === 'ISSUE_UNCONFIRMED') return res.json({ pending: true });
        if (!result.status) return res.sendStatus(409);
        return res.json({ pending: result.data.mirrored !== true });
      }
      if (invoice && action === 'issue') {
        if (!access.buyers) return res.sendStatus(403);
        if (!validId(req.body.id) || req.body.confirm !== true) return res.sendStatus(400);
        const filter = await catalogFilter();
        return await require('../helpers/counter-quotes').issue({
          db,
          scope,
          access,
          price,
          filter,
          input: req.body,
          res,
        });
      }
      if (!['review', 'save', 'recover'].includes(action)) return res.sendStatus(400);
      if (req.body.customer_id && !access.buyers) return res.sendStatus(403);
      if (action !== 'review') {
        const quotes = require('../helpers/counter-quotes');
        documentId = quotes.identity(scope, key, invoice);
        if (!documentId || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))
          return res.sendStatus(400);
        const prior = await quotes.existing(db, scope, documentId, invoice);
        if (prior) {
          if (prior.counter_removed) return res.sendStatus(410);
          if (prior.counter_revision !== revision) return res.sendStatus(409);
          return res.json({
            id: String(prior._id),
            number: invoice ? prior.invoice_id : prior.quote_id,
          });
        }
        if (action === 'recover') return res.sendStatus(404);
      }
    } else if (operation !== 'sale') {
      if (!canReturn) return res.sendStatus(403);
      const input = req.body || {};
      if (
        input.expectedBranch !== String(branchId) ||
        input.expectedUser !== String(scope.userId) ||
        input.currency !== currencyCode ||
        input.digits !== money.currencyDigits
      )
        return res.sendStatus(409);
      return await require('../services/till-cash-return')(req, res, {
        branch,
        db,
        license,
        branchId,
        register,
        deviceId: scope.deviceId,
        operation,
        currentRefundAccess,
        settledCounterCash,
        validId,
        canFind,
      });
    }
    if (
      operation === 'sale' &&
      req.method === 'GET' &&
      ['basket-details', 'sale-guides'].includes(req.query.kind)
    ) {
      res.set('Cache-Control', 'no-store');
      if (
        req.query.expectedBranch !== String(branchId) ||
        req.query.expectedUser !== String(scope.userId) ||
        String(req.tenantContext?.branchId) !== String(branchId) ||
        String(req.tenantContext?.licenseId) !== String(license)
      )
        return res.sendStatus(409);
      if (req.query.kind === 'sale-guides') {
        const guides = await require('../services/extension-directory').saleGuidesFor(req);
        return res.json({
          branch: String(branchId),
          user: String(scope.userId),
          ...(req.query.availability === 'true' ? { available: guides.length > 0 } : { guides }),
        });
      }
      const fields = await require('../services/extension-directory').basketFieldsFor(req);
      return res.json({ branch: String(branchId), user: String(scope.userId), fields });
    }
    async function catalogFilter() {
      return {
        license,
        'branch_access.branch_id': branchId,
        ...activeCatalog(),
        ...(await demoData.filter(scope)),
        available_for_sale: { $ne: false },
      };
    }
    const filter = await catalogFilter();
    const couponsEnabled = branch.module_marketing_enable === true;
    const chargesEnabled = branch.custom_charges_enable === true;
    async function price({
      reviewedQuote,
      items,
      customer_id,
      extra_discount,
      extra_discount_type,
      coupon_code,
      charges,
      tip,
      pointsPreview,
    }) {
      const payload = {
        dine_type: '',
        ...tip,
        ...(charges !== undefined ? { charges } : {}),
        customer_id: customer_id || '',
        register_id: register?._id?.toString() || '',
        extra_discount,
        extra_discount_type,
        items: reviewedQuote
          ? items
          : items.map(
              ({
                item_id,
                item_quantity,
                item_unit,
                line_id,
                counter_pack,
                counter_quick,
                sale_inline_discount_value,
                sale_inline_discount_pervalue,
              }) => ({
                ...(item_unit !== undefined ? { item_unit } : {}),
                ...(counter_pack !== undefined ? { counter_pack, line_id } : {}),
                ...(counter_quick !== undefined ? { counter_quick } : {}),
                item_id,
                item_quantity,
                sale_inline_discount_value,
                sale_inline_discount_pervalue,
              })
            ),
      };
      // Preview the same catalogue-relative limits as save, without accepting
      // proofs here. Saving independently enforces approval on the final basket.
      let discountPolicy;
      const context = {
        ...scope,
        checkMeasurement: !reviewedQuote,
        reviewDocumentUnits: cartDocument || exchange !== undefined,
      };
      if (!reviewedQuote && items.some((line) => line.counter_quick !== undefined))
        context.quickSaleAllowed = require('../services/quick-sale').allowed(req.user);
      if (
        customer_id &&
        operation === 'sale' &&
        !reviewedQuote &&
        !tip &&
        !req.body.redeem_points &&
        !req.body.sales_id &&
        sales.canReviewCounterWallet(req.user, branch)
      ) {
        context.counterWalletPreview = req.body.review_wallet === true ? 'review' : 'available';
      }
      if (reviewedQuote) {
        context.allowCounterPriceOverride = sales.canOverrideCounterPrice(req, payload);
        context.reviewQuoteBuyer = true;
      }
      if (coupon_code) context.counterCoupon = { code: coupon_code };
      if (
        Number(extra_discount) > 0 ||
        items.some(
          (item) =>
            item.sale_inline_discount_value != null || item.sale_inline_discount_pervalue != null
        )
      ) {
        const review = sales.reviewDiscounts({ user: req.user }, payload, {});
        context.reviewDiscounts = (lines) => {
          discountPolicy = {
            needsApproval: Boolean(review(lines)),
            cap: Number(req.user.access?.pos?.discount_max_percent) || 0,
          };
        };
      }
      const result = await service.previewSale(payload, context, pointsPreview);
      if (!result.status) return result;
      // A piece and a box share a product ID. Preserve each priced line's unit.
      if (!reviewedQuote && items.some(measured)) {
        for (const [index, line] of result.data.items.entries()) {
          if (items[index]?.item_id !== line.itemId) throw new Error('Check the priced item order');
          if (measured(items[index])) line.unit = items[index].item_unit;
        }
      }
      // Record only manual tenders, never initiate a provider charge.
      const manualMethods =
        branch.enable_multi_payment === true
          ? methods.filter((method) => ['Card', 'Upi'].includes(method))
          : [];
      const { couponCode, couponDiscountValue } = result.data.header;
      const offer = coupon_code
        ? { coupon: { code: couponCode, discount: couponDiscountValue } }
        : {};
      // A branch can switch credit during a shift. Include access on both
      // barcode and basket pricing without a separate request per scan.
      return {
        status: true,
        data: { ...result.data, ...offer, manualMethods, discountPolicy, canCollectCredit },
      };
    }
    if (req.method === 'GET') {
      // Older clients have no pager. Never let them mistake one page for the full shop.
      const paged = req.query.paged === 'true';
      const { offset = '0', query = '', kind = 'tiles' } = req.query;
      if (
        typeof offset !== 'string' ||
        !/^(0|[1-9]\d{0,8})$/.test(offset) ||
        typeof query !== 'string' ||
        query.length > 80 ||
        !['tiles', 'search', 'barcode', 'created'].includes(kind) ||
        (kind !== 'tiles' && (!paged || !query.trim() || offset !== '0'))
      )
        return res.status(422).json({ message: 'Check the product search.' });
      const start = paged ? Number(offset) : 0;
      const size = !paged ? 500 : kind === 'tiles' ? 24 : 48;
      let spelling, displayFields;
      const searchPreferences = async () => {
        const preferences = await new SettingsRepository().resolveGroup('preferences', scope);
        if (!preferences.status) throw new Error('Could not load sales search preferences');
        const values = preferences.data.values;
        if (Array.isArray(values.sales_search_display_fields))
          displayFields = values.sales_search_display_fields;
        return values;
      };
      if (kind === 'created') {
        // Only return a sellable row from this shop and branch after a confirmed creation.
        if (
          !validId(query) ||
          !require('../services/quick-stock').canCreateAtTill(req.user, branch)
        )
          return res.sendStatus(403);
        filter._id = new ObjectId(query);
      } else if (kind === 'barcode') {
        filter.$or = exactNumericCodes(query.trim(), ['sku', 'barcode']);
      } else if (kind === 'search') {
        const { sales_search_fields: fields, sales_exact_numeric_codes: exact } =
          await searchPreferences();
        const term = query.trim();
        const pattern = new RegExp(searchPattern(term), 'i');
        const numeric = exact === true && /^\d+$/.test(term);
        const matches = numeric
          ? exactNumericCodes(term, fields)
          : conditions(fields, term, pattern);
        if (!numeric && (!fields || fields.includes('name'))) matches.push({ item_name: pattern });
        // Only clients that require an explicit choice can request near matches.
        // Keep codes, configured exclusions and the first letter exact. One
        // substitution or missing/extra letter in a bounded name prefix.
        if (
          req.query.suggest === 'true' &&
          (!fields || fields.includes('name')) &&
          /^\p{L}{5,18}$/u.test(term)
        ) {
          const letters = Array.from(term);
          const prefixes = letters.slice(1).flatMap((letter, i) => {
            const left = letters.slice(0, i + 1).join('');
            const right = letters.slice(i + 2).join('');
            return [left + '.?' + right, left + '.' + letter + right];
          });
          spelling = new RegExp('^(?:' + prefixes.join('|') + ')', 'i');
        }
        filter.$or = matches.length ? matches : [{ _id: { $in: [] } }];
      }
      const findItems = (criteria) =>
        db
          .collection('items')
          .find(criteria, {
            projection: {
              item_name: 1,
              name: 1,
              selling_price: 1,
              item_weight_machine_based: 1,
              unit: 1,
              itemid: 1,
              item_code: 1,
              selling_units: 1,
              track_inventory: 1,
              negative_stock: 1,
              available_quantity: 1,
              ...(kind === 'tiles' ||
              (kind === 'search' && (!displayFields || displayFields.includes('image')))
                ? { image: 1 }
                : {}),
              ...(kind === 'search' || kind === 'barcode'
                ? {
                    category_name: 1,
                    supplier_name: 1,
                    stock_locations: 1,
                    item_kind: 1,
                  }
                : {}),
              barcode_id: 1,
              barcodes: 1,
            },
          })
          .sort({ name: 1, _id: 1 });
      let rows = await findItems(filter)
        .skip(start)
        .limit(size + 1)
        .toArray();
      let suggested = false;
      if (!rows.length && spelling) {
        const alternatives = { ...filter, $or: [{ name: spelling }, { item_name: spelling }] };
        rows = await findItems(alternatives)
          .limit(5)
          .maxTimeMS(250)
          .toArray()
          .catch((error) => {
            if (error.code === 50) return [];
            throw error;
          });
        suggested = rows.length > 0;
      }
      if (paged && kind === 'barcode' && rows.length > size)
        return res.status(409).json({ message: 'Too many matching products. Search by name.' });
      if (!paged && rows.length > size)
        return res.status(409).json({ message: 'Use Classic for a large catalogue.' });
      // A unique scan has no chooser. Avoid a settings read on that hot path.
      if (kind === 'barcode' && rows.length > 1) await searchPreferences();
      function packChoices(item) {
        if (weighed(item) || !item.selling_units?.length) return {};
        const baseUnit = String(item.unit || 'qty');
        let units;
        try {
          units = require('../helpers/selling-units').normalize(item.selling_units, baseUnit);
        } catch {
          // Keep the rest of the shelf usable and require an explicit base choice.
          units = [];
        }
        return {
          baseUnit,
          units,
          pickPack: true,
          ...(!displayFields && Array.isArray(branch.sales_search_display_fields)
            ? { fields: branch.sales_search_display_fields }
            : {}),
          ...(branch.stock_management !== false &&
          item.track_inventory === true &&
          !item.negative_stock &&
          Number.isFinite(item.available_quantity)
            ? { available: item.available_quantity }
            : {}),
        };
      }
      function details(item) {
        if (!displayFields) return {};
        const show = (field) => displayFields.includes(field);
        return {
          fields: displayFields,
          ...(show('barcode') ? { barcode: codes(item)[0] } : {}),
          ...(show('category') ? { category: item.category_name } : {}),
          ...(show('supplier') ? { supplier: item.supplier_name } : {}),
          ...(show('location')
            ? { locations: require('../helpers/stock-locations').read(item) }
            : {}),
          // Display only. Never use this search snapshot to approve or deny a sale.
          ...(show('stock') &&
          item.item_kind !== 'service' &&
          item.track_inventory !== false &&
          Number.isFinite(item.available_quantity)
            ? { stockSnapshot: item.available_quantity }
            : {}),
        };
      }
      let canCreate = canFind && sales.checkPermission('customer', 'write', req.user);
      let customerFields;
      // Only the opening catalogue needs the branch's checkout form. An empty
      // selection is intentional (name only). Never return other branch settings.
      if (canCreate && kind === 'tiles' && start === 0) {
        try {
          customerFields = checkoutCustomerFields(branch);
        } catch {
          // A damaged field list must not silently drop requirements or block walk-in sales.
          canCreate = false;
        }
      }
      // The exact lookup has already applied the item, shop and branch filters.
      // Only a unique match can price one ordinary walk-in unit. No writes.
      let firstPricing;
      if (
        kind === 'barcode' &&
        req.query.firstUnit === 'true' &&
        rows.length === 1 &&
        !weighed(rows[0]) &&
        !rows[0].selling_units?.length
      ) {
        const preview = await price({
          items: [{ item_id: String(rows[0]._id), item_quantity: 1 }],
          customer_id: '',
          extra_discount: 0,
          extra_discount_type: 'price',
        });
        if (preview.status) firstPricing = preview.data;
      }
      const quotes = kind === 'tiles' && start === 0 ? quoteAccess() : undefined;
      return res.json({
        ...(suggested ? { suggested } : {}),
        ...(firstPricing ? { firstPricing } : {}),
        ...(kind === 'tiles' &&
        start === 0 &&
        require('../services/extension-directory').supportsSaleGuides(req)
          ? { saleGuidesAvailable: true }
          : {}),
        ...(kind === 'tiles' &&
        start === 0 &&
        require('../services/extension-directory').supportsBasketDetails(req)
          ? { basketDetailsAvailable: true }
          : {}),
        branch: String(branchId),
        user: String(scope.userId),
        shop: branch.branch_name,
        currency: currencyCode,
        currencySymbol: money.currencySymbol,
        askQuantity: branch.sales_ask_quantity === true,
        scaleEnabled: [true, 'true'].includes(branch.hardware_weight_machine_enable),
        // Follow the role's explicit manager workflow. Preview and save still
        // enforce the actual discount limits independently.
        checkoutApproval:
          Array.isArray(req.user.access?.pos_manager_approval) &&
          req.user.access.pos_manager_approval.includes('discount_apply'),
        ...(kind === 'tiles' &&
        start === 0 &&
        require('../services/quick-stock').canCreateAtTill(req.user, branch)
          ? { canAddStockItem: true }
          : {}),
        quickSaleEnabled:
          branch.quick_sale_enable === true && require('../services/quick-sale').allowed(req.user),
        quickEdit:
          branch.sale_quick_edit_enable !== false &&
          canPos(req.user, 'price_override') &&
          canPos(req.user, 'discount_apply'),
        couponsEnabled,
        chargesEnabled,
        tipsEnabled: require('../services/sale-header').staffTipsEnabled(branch),
        salesTeamEnabled: branch.sales_team_enable === true,
        canFind,
        ...(canFind &&
        branch.module_credit_enable === true &&
        sales.canReadCounterWalletReceipt(req.user, branch)
          ? { canReadAccount: true }
          : {}),
        canCreate,
        customerFields,
        canReturn,
        ...(canCashExchange ? { canCashExchange: true } : {}),
        canHold: canReadSales,
        ...(canCollectCredit ? { canCollectCredit } : {}),
        ...(canReadSales && kind === 'tiles' && start === 0
          ? { parkedZone: branch.time_zone || process.env.DEFAULT_TIMEZONE || 'UTC' }
          : {}),
        ...(kind === 'tiles' && start === 0 && branch.invoices_enable === true
          ? { invoiceAccess: invoiceAccess() }
          : {}),
        ...(quotes
          ? { quoteAccess: { ...quotes, write: req.user.access?.sale?.write !== false } }
          : {}),
        canPreview,
        ...(kind === 'tiles' && start === 0 && canUsePoints() ? { pointsReview: true } : {}),
        digits: money.currencyDigits,
        ...(register && canReviewShift ? { canReviewShift: true } : {}),
        registerName: register?.register_name,
        registerId: register?._id,
        ...(paged
          ? {
              offset: start,
              previous: Math.max(0, start - size),
              next: kind === 'tiles' && rows.length > size ? start + size : null,
              truncated: kind === 'search' && rows.length > size,
            }
          : {}),
        catalog: rows.slice(0, size).map((item) => ({
          id: String(item._id),
          name: String(item.item_name || item.name),
          ...(weighed(item)
            ? { weighed: true, baseUnit: String(item.unit || ''), whole: false }
            : { whole: true }),
          price: Number(item.selling_price),
          ...details(item),
          ...packChoices(item),
          ...(item.image
            ? productPhoto(item.image, req.tenant?._id || req.tenant?.id || req.tenantId || 'local')
            : {}),
          sku: String(item.itemid || item.item_code || codes(item)[0] || ''),
          barcodes: codes(item),
        })),
      });
    }
    if (
      operation === 'sale' &&
      req.body.counter_money !== undefined &&
      !require('../utils/currency').matchesCounterMoney(req.body.counter_money, branch)
    ) {
      return res.status(409).json({
        data: {
          code: 'currency_review',
          current: { currency: currencyCode, digits: money.currencyDigits },
        },
        message: 'Outlet currency changed. Payment paused.',
      });
    }
    if (exchange !== undefined) {
      if (!canReturn) return res.sendStatus(403);
      if (
        req.body.expectedBranch !== String(branchId) ||
        req.body.expectedUser !== String(scope.userId) ||
        !req.body.counter_money ||
        req.body.customer_id ||
        !validId(exchange?.id) ||
        !Array.isArray(exchange.lines) ||
        exchange.method !== 'Cash' ||
        Object.keys(exchange).some(
          (key) => !['id', 'revision', 'lines', 'count', 'method'].includes(key)
        ) ||
        Object.keys(req.body).some(
          (key) =>
            ![
              'expectedBranch',
              'expectedUser',
              'register_id',
              'counter_money',
              'customer_id',
              'items',
              'extra_discount',
              'extra_discount_type',
              'exchangeReturn',
            ].includes(key)
        )
      )
        return res.sendStatus(409);
    }
    if (operation === 'sale' && req.body.fromQuotation) {
      const review = require('../services/quote-review');
      const access = quoteAccess();
      if (!access?.convert || !access.buyers) return res.sendStatus(403);
      const source = await review.prepare(scope, access, req.body.fromQuotation);
      if (!source) return res.sendStatus(409);
      const { draft } = source;
      const ids = draft.items.map((line) => new ObjectId(line.item_id));
      if (
        (draft.charges && !chargesEnabled) ||
        (await db.collection('items').countDocuments({ ...filter, _id: { $in: ids } })) !==
          ids.length
      )
        return res.status(409).json({ data: { code: 'quote_amount' } });
      const result = await price({ ...draft, reviewedQuote: true });
      if (
        result.data?.code === 'quote_unit' ||
        (result.status && !review.matchesUnits(source.doc, result.data.items))
      )
        return res.status(409).json({ data: { code: 'quote_unit' } });
      if (!result.status || !review.matches(source, result.data))
        return res.status(409).json({ data: { code: 'quote_amount' } });
      const { quoteBuyerName, ...pricing } = result.data;
      return res.json({
        ...pricing,
        saleDraft: {
          ...draft,
          customer_name: quoteBuyerName,
          ...(result.data.charges && { charges: result.data.charges }),
          quote_decision: review.decision(result.data),
        },
      });
    }
    const { extra_discount, extra_discount_type, customer_id } = req.body;
    if (
      !Array.isArray(items) ||
      !items.length ||
      items.length > 100 ||
      (customer_id && (!canFind || !validId(customer_id))) ||
      !amount(extra_discount) ||
      !['price', 'percent'].includes(extra_discount_type) ||
      items.some(
        (line) =>
          !validId(line?.item_id) ||
          !validQuantity(line) ||
          !amount(line.sale_inline_discount_value ?? 0) ||
          !amount(line.sale_inline_discount_pervalue ?? 0)
      )
    )
      return res.status(422).json({ message: 'Check quantities and discounts.' });
    // previewSale resolves the customer with the same shop, sharing and
    // deletion rules as saving. A second home-branch check here would reject
    // customers explicitly shared with this till after the picker found them.
    // Receipt-only lines are checked against the branch and operator in processSale.
    // Never relax the catalogue filter for an ordinary item or barcode search.
    const catalogue = items.filter((line) => line.counter_quick === undefined);
    if (exchange !== undefined && catalogue.length !== items.length) return res.sendStatus(422);
    const ids = catalogue.map((line) => new ObjectId(line.item_id));
    // One scoped catalogue read. Only an actual weighed item may use a
    // fractional quantity, and only in its current base unit.
    const products = await db
      .collection('items')
      .find(
        { ...filter, _id: { $in: ids } },
        {
          projection: {
            item_weight_machine_based: 1,
            unit: 1,
            selling_units: 1,
            ...(exchange !== undefined && {
              available_quantity: 1,
              track_inventory: 1,
              negative_stock: 1,
            }),
          },
        }
      )
      .toArray();
    const byId = new Map(products.map((item) => [String(item._id), item]));
    const packed = catalogue.some((line) => line.counter_pack);
    if (packed && !validPackLines(items)) return res.sendStatus(422);
    if (
      (!packed && products.length !== ids.length) ||
      catalogue.some((line) => !byId.has(line.item_id))
    )
      return res.status(422).json({ message: 'Check item availability.' });
    const stale = catalogue.find((line) => !matchesMeasurement(line, byId.get(line.item_id)));
    if (stale) return res.status(422).json(measurementReview(stale.item_id, undefined, stale));
    const { coupon_code } = req.body;
    // Only identify an adjustment already submitted by this cashier.
    if (coupon_code && !couponsEnabled)
      return res.status(403).json({ unavailableAdjustment: 'coupon' });
    if (coupon_code && (typeof coupon_code !== 'string' || !coupon_code.trim()))
      return res.sendStatus(422);
    // Only an explicit points review reads the balance. No extra lookup on scans.
    let pointsPreview;
    if (req.body.review_points === true || req.body.redeem_points !== undefined) {
      if (!canUsePoints()) return res.sendStatus(403);
      if (!customer_id) return res.sendStatus(422);
      pointsPreview = { canReadCustomer: true, points: req.body.redeem_points };
    } else if (customer_id && req.body.discover_points === true && canUsePoints()) {
      pointsPreview = { canReadCustomer: true, discover: true };
    }
    const { charges, tip_amount, tip_in_total } = req.body;
    if (charges !== undefined && !chargesEnabled)
      return res.status(403).json({ unavailableAdjustment: 'charges' });
    if (
      charges !== undefined &&
      (!Array.isArray(charges) ||
        charges.length > 20 ||
        charges.some(
          (c) =>
            !c ||
            typeof c.name !== 'string' ||
            typeof c.taxed !== 'boolean' ||
            !Number.isFinite(c.amount) ||
            (c.source !== undefined && c.source !== 'manual')
        ))
    )
      return res.sendStatus(422);
    const hasTip = tip_amount !== undefined || tip_in_total !== undefined;
    if (hasTip && !require('../services/sale-header').staffTipsEnabled(branch))
      return res.status(403).json({ unavailableAdjustment: 'tip' });
    if (hasTip && (!(tip_amount > 0) || typeof tip_in_total !== 'boolean'))
      return res.sendStatus(422);
    const result = await price({
      items,
      customer_id,
      extra_discount,
      extra_discount_type,
      coupon_code,
      charges,
      tip: hasTip ? { tip_amount, tip_in_total } : undefined,
      pointsPreview,
    });
    if (!result.status)
      return res.status(422).json({
        message: result.message,
        ...(result.data?.code === 'measurement_review' && { data: result.data }),
        ...(result.unavailableAdjustment === 'points' && {
          unavailableAdjustment: 'points',
          pointsAvailable: result.pointsAvailable,
        }),
        ...(result.couponIssue === 'expired' ? { couponIssue: 'expired' } : {}),
        ...(canFind && result.couponIssue === 'customer' ? { couponIssue: 'customer' } : {}),
      });
    if (exchange !== undefined) {
      if (!require('../services/till-exchange-review').available(items, byId, branch))
        return res.sendStatus(409);
      return await require('../services/till-cash-return')(req, res, {
        branch,
        db,
        license,
        branchId,
        register,
        deviceId: scope.deviceId,
        operation: 'review',
        settledCounterCash,
        validId,
        canFind,
        currentRefundAccess,
        confirmation,
        canCashExchange,
        checkout: confirmation && exchangeContext(scope),
        selection: {
          ...exchange,
          expectedUser: String(scope.userId),
          currency: currencyCode,
          digits: money.currencyDigits,
        },
        replacement: result.data,
      });
    }
    if (cartDocument) {
      const quotes = require('../helpers/counter-quotes');
      const Customer = require('../repositories/customer.repository');
      const buyer = customer_id ? await new Customer().findById(customer_id) : null;
      if (customer_id && !buyer) return res.sendStatus(409);
      let seller;
      if (invoice && branch.sales_team_enable === true) {
        const team = require('../services/sales-team');
        const roster = await team.read(db, team.scope(scope.licenseId, scope.branchId));
        try {
          const selected = team.resolve(roster, req.body.salesperson_code, scope.userId, false);
          if (selected.id) seller = selected;
        } catch (error) {
          if (error.status !== 400) throw error;
          return res.status(409).json({ issue: 'seller' });
        }
      } else if (invoice && req.body.salesperson_code) return res.sendStatus(409);
      const proposal = quotes.prepare(
        result.data,
        buyer,
        items,
        result.data.discountPolicy,
        req.body,
        seller,
        true
      );
      if (req.body.action === 'review') {
        const { revision, issue, total } = proposal;
        return res.json({
          revision,
          issue,
          ...(seller ? { seller: seller.name } : {}),
          total,
          items: result.data.items,
          header: result.data.header,
        });
      }
      if (!proposal.revision || proposal.revision !== req.body.revision) return res.sendStatus(409);
      return await quotes.save(db, scope, documentId, proposal, res, invoice);
    }
    if (
      customer_id &&
      !hasTip &&
      !req.body.redeem_points &&
      !req.body.sales_id &&
      sales.canReviewCounterCredit(req.user, branch)
    )
      result.data.customerCredit = true;
    return res.json(result.data);
  } catch (err) {
    return next(err);
  }
}

module.exports = (req, res, next) => keyboardSale(req, res, next, 'sale');
// Only this protected POST can request settlement. Keep the pricing route
// read-only even if a client sends extra fields or retries a lost response.
module.exports.exchange = (req, res, next) => {
  if (!isDemoMode() || process.env.POSNIC_DEMO_CASH_EXCHANGE !== '1') return res.sendStatus(404);
  const { draft, confirmation, reference } = req.body || {};
  // Recovery from a reload has only the review reference. It cannot
  // contain a basket, or be routed to a financial write.
  const lookup = reference !== undefined;
  if (
    lookup &&
    (confirmation?.action !== 'recover' ||
      typeof reference !== 'string' ||
      !/^[a-f0-9]{64}$/.test(reference) ||
      !draft?.exchangeReturn ||
      Object.keys(draft.exchangeReturn).some((k) => !['id', 'method'].includes(k)) ||
      Object.keys(draft).some(
        (k) =>
          ![
            'expectedBranch',
            'expectedUser',
            'counter_money',
            'register_id',
            'exchangeReturn',
          ].includes(k)
      ))
  )
    return res.sendStatus(400);
  if (
    req.method !== 'POST' ||
    !draft?.exchangeReturn ||
    !confirmation ||
    Object.keys(req.body).some((k) => !['draft', 'confirmation', 'reference'].includes(k)) ||
    !['confirm', 'recover'].includes(confirmation.action) ||
    typeof confirmation.request !== 'string' ||
    !/^[a-f0-9]{24}$/.test(confirmation.request) ||
    typeof confirmation.revision !== 'string' ||
    !confirmation.revision ||
    !['credit', 'price', 'difference'].every((k) => Number.isFinite(confirmation[k])) ||
    !['collect', 'refund', 'even'].includes(confirmation.direction) ||
    Object.keys(confirmation).some(
      (k) =>
        ![
          'action',
          'request',
          'revision',
          'number',
          'credit',
          'price',
          'direction',
          'difference',
        ].includes(k)
    ) ||
    Object.keys(draft).some(
      (k) =>
        ![
          'expectedBranch',
          'expectedUser',
          'register_id',
          'counter_money',
          'customer_id',
          'items',
          'extra_discount',
          'extra_discount_type',
          'exchangeReturn',
        ].includes(k)
    ) ||
    (!lookup &&
      (draft.extra_discount !== 0 ||
        draft.extra_discount_type !== 'price' ||
        draft.customer_id !== '' ||
        !Array.isArray(draft.items) ||
        !draft.items.length ||
        draft.items.some(
          (i) =>
            !i ||
            Object.keys(i).some(
              (k) =>
                !['item_id', 'item_quantity', 'item_unit', 'counter_pack', 'line_id'].includes(k)
            )
        ))) ||
    !draft.register_id
  )
    return res.sendStatus(400);
  req.body = draft;
  return keyboardSale(req, res, next, 'sale', {
    ...confirmation,
    draftFingerprint: reference ?? require('../utils/order-request-fingerprint')(draft),
  });
};
module.exports.creditMinimum = (req, res, next) => keyboardSale(req, res, next, 'creditMinimum');
module.exports.creditReview = (req, res, next) => keyboardSale(req, res, next, 'creditReview');
module.exports.creditCash = (req, res, next) => keyboardSale(req, res, next, 'creditCash');
module.exports.heldCounts = (req, res, next) => keyboardSale(req, res, next, 'heldCounts');
module.exports.heldCash = (req, res, next) => keyboardSale(req, res, next, 'heldCash');
module.exports.invoice = (req, res, next) => keyboardSale(req, res, next, 'invoice');
module.exports.quotation = (req, res, next) => keyboardSale(req, res, next, 'quotation');
module.exports.pendingPoints = (req, res, next) => keyboardSale(req, res, next, 'pendingPoints');
module.exports.recoverPoints = (req, res, next) => keyboardSale(req, res, next, 'recoverPoints');
module.exports.receipt = (req, res, next) => keyboardSale(req, res, next, 'receipt');
module.exports.review = (req, res, next) => keyboardSale(req, res, next, 'review');
module.exports.record = (req, res, next) => keyboardSale(req, res, next, 'record');
