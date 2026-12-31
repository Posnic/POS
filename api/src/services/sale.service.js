const {
  validParkedLines,
  matchesParkedMeasurement,
  weighed,
  matchesMeasurement,
  measurementReview,
} = require('../helpers/counter-measurement');
const { stockBalance } = require('../helpers/selling-units');
const { parkedDenomination, parkedCurrencyConflict } = require('../helpers/parked-currency');
const { saleFinancialStages, lineFinancialExpressions } = require('../helpers/report-profit');
const pricingAuthority = require('./pricing-authority');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const Sale = require('../models/sale.model');
const BaseModel = require('../models/base.model');
const StockLogsRepository = require('../repositories/stock-log.repository');
const ItemRepository = require('../repositories/item.repository');
const CustomerRepository = require('../repositories/customer.repository');
const RegisterRepository = require('../repositories/register.repository');
const branchesRepository = require('../repositories/branch.repository');
const salesRepository = require('../repositories/sale.repository');
const { ERROR_MESSAGES } = require('../constants/sales.constants');
const { PAYMENT_STATUS, SALE_STATUS } = require('../constants');
const salesChannels = require('../utils/sales-channels');
const { NotFoundError, BadRequestError } = require('../utils/appError');
const { toNumberExpression } = require('../helpers/sales.helper');
const { notifyKotReady } = require('../helpers/kot-notify');
const { reportSaleTotal } = require('../helpers/reportable-sales');

// Helper to get model instance or class
const getModel = (SaleModel) => SaleModel || Sale;

const { computeLineTax } = require('./tax-engine');
const {
  calculateSaleHeader,
  round2,
  sumSaleLines,
  staffTipsEnabled,
  tipTender,
} = require('./sale-header');
const { normalizeSaleCharges } = require('./sale-charges');

// Shared aggregation pipeline for daily payment/tender breakdown.
//
// This mirrors the logic used in DashboardModel.getPaymentModes so that
// split payments recorded in multi_payment (e.g. { Upi: 200, Gpay: 300 })
// are counted against each individual tender type instead of a combined
// label like "Upi,Gpay" on the root payment_mode field.
//
// - For documents with a non-empty multi_payment object, we:
//     * $objectToArray it into [ {k, v}, ... ]
//     * group by k and sum v as the tender amount.
// - For documents without multi_payment, we fall back to payment_mode and
//   sum the full sales_total/total as before.
// - Finally we merge both paths and group again by tender name to produce
//   a single { _id: <tender>, total: <amount> } list.
const buildDailyPaymentAggregationPipeline = (match) => [
  { $match: match },
  {
    $project: {
      sales_total: reportSaleTotal(),
      items_total: {
        $toDouble: { $ifNull: ['$items_total', 0] },
      },
      multi_payment: 1,
      payment_mode: 1,
      payment_entries: {
        $cond: [
          { $eq: [{ $type: '$multi_payment' }, 'object'] },
          { $objectToArray: '$multi_payment' },
          [],
        ],
      },
    },
  },
  {
    $addFields: {
      has_split: { $gt: [{ $size: '$payment_entries' }, 0] },
    },
  },
  {
    $facet: {
      // Sales with split/multi payment methods
      split_payments: [
        { $match: { has_split: true } },
        { $unwind: '$payment_entries' },
        {
          $group: {
            _id: '$payment_entries.k',
            total: {
              $sum: {
                $toDouble: { $ifNull: ['$payment_entries.v', 0] },
              },
            },
          },
        },
      ],
      // Sales without multi_payment: fall back to single payment_mode
      single_payments: [
        { $match: { has_split: false } },
        {
          $group: {
            _id: { $ifNull: ['$payment_mode', 'Cash'] },
            total: {
              $sum: {
                $toDouble: {
                  $ifNull: ['$sales_total', '$items_total'],
                },
              },
            },
          },
        },
      ],
    },
  },
  {
    $project: {
      combined: { $concatArrays: ['$split_payments', '$single_payments'] },
    },
  },
  { $unwind: '$combined' },
  { $replaceRoot: { newRoot: '$combined' } },
  {
    $group: {
      _id: '$_id',
      total: { $sum: '$total' },
    },
  },
  { $sort: { total: -1 } },
];

const getReportServingPeriods = async (context) => new ItemRepository().shopDayparts(context);

// Lightweight helpers for controllers that still need branch metadata
// Delegates to the BranchesRepository so that all branch DB access stays
// inside the repository layer.
const getBranchById = async (id) => {
  if (!id) return null;
  try {
    return await branchesRepository.findById(id, { lean: true });
  } catch (error) {
    console.warn('getBranchById: Branch lookup failed', error);
    return null;
  }
};

/**
 * Enrich a basic sale context with branch-specific settings.
 *
 * This helper centralises the logic for loading a Branch document and
 * populating the derived context fields (roundOff, branchSettings,
 * stockManagement, salesPrefix, branchName, branchState, printingAddress).
 *
 * It is deliberately tolerant: if the branch lookup fails for any reason,
 * the original context is returned unchanged so that callers can fall back
 * to sensible defaults without breaking existing behaviour.
 *
 * @param {Object} context
 * @returns {Promise<Object>} updated context
 */
const enrichSaleContext = async (context = {}) => {
  const updated = { ...context };
  const rawBranchId = updated.branchId;
  // A missing outlet is different from an outlet with registers switched off.
  // Keep the failed read visible through pricing, including on stale tabs.
  if (updated.counterCheckout) updated.outletUnavailable = true;

  if (!rawBranchId) {
    return updated;
  }

  try {
    const branchDoc = await branchesRepository.findById(rawBranchId, {
      lean: true,
    });
    if (!branchDoc) {
      return updated;
    }

    updated.roundOff = branchDoc.roundOff === true;
    updated.branchSettings = branchDoc;
    console.log(branchDoc.stock_management);
    // Use database stock_management setting
    updated.stockManagement = branchDoc.stock_management !== false;
    // The branch's prefix wins, even if it is blank (a shop may want plain
    // numbers); only when it was never set do we keep the prior value or 'S'.
    updated.salesPrefix =
      branchDoc.sales_prefix != null
        ? branchDoc.sales_prefix
        : updated.salesPrefix != null
          ? updated.salesPrefix
          : 'S';
    updated.branchName = branchDoc.branch_name || updated.branchName;
    updated.branchState = (branchDoc.store_state || branchDoc.state || branchDoc.branch_state || '')
      .toString()
      .trim();
    updated.printingAddress = branchDoc.printing_address;
    if (updated.counterCheckout) updated.outletUnavailable = false;

    return updated;
  } catch (error) {
    console.warn('enrichSaleContext: Branch fetch failed', error);
    return updated;
  }
};

/**
 * processSale - Main logic for Add/Edit sale (Equivalent to PHP salesInsertUpdate)
 * @param {Object} data - The payload (items, customer_id, totals, etc.)
 * @param {String} id - Sale ID (empty for Add, present for Edit)
 * @param {String} process - 'Add' | 'Edit' | 'Hold' | 'KOT'
 * @param {Object} context - { branchId, licenseId, userId, userName, ... }
 */
const processSale = (data, id, process, context, options) => {
  const submit = () => processSaleWithWalletAccess(data, id, process, context, options);
  if (options?.preview || (!id && String(data?.wallet_check) !== 'true')) return submit();
  return require('../helpers/customer-wallet').withWalletWrite(
    context?.licenseId,
    data.customer_id,
    submit
  );
};

const processSaleWithWalletAccess = async (
  data,
  id = '',
  process = 'Add',
  context = {},
  {
    preview = false,
    pointsPreview,
    beforeCommit,
    stockGrant,
    beforeStockCommit,
    verifyAssistCheckout,
    creditReservation,
    exchange,
    prepareAllocated = false,
    preparePaidEdit = false,
  } = {}
) => {
  // Retry identity describes the submitted request, not derived charge/tax fields.
  const submittedPayload = structuredClone(data);
  // The decision gate closes over the caller's trusted context. Pricing adds
  // a local copy below; retain the gate's later verified device identity.
  const decisionContext = context;
  let finishCaptainEdit;
  let finishCapacityEdit;
  let savedRegisterBill;
  let heldLines;
  let quoteClaim;
  let preserveQuote = false;
  try {
    let extensionStock = null;
    let extensionSubmission = null;
    if (
      prepareAllocated &&
      (stockGrant === undefined || preview || beforeCommit || beforeStockCommit)
    )
      return { status: false, message: 'Unsupported allocated sale preparation' };
    if (
      beforeStockCommit !== undefined &&
      (typeof beforeStockCommit !== 'function' || stockGrant === undefined)
    )
      return { status: false, message: 'Unsupported allocated sale commit' };
    if (stockGrant !== undefined) {
      if (preview || id !== '' || process !== 'Add')
        return { status: false, message: 'Unsupported stock allocation sale' };
      extensionStock = await require('./extension-stock-allocations').validateSaleGrant(
        stockGrant,
        context,
        data.items || []
      );
      // The key is chosen by the host allocation, never by the extension UI.
      data = {
        ...data,
        idempotencyKey: `extension-sale:${extensionStock.saleId}`,
        extension_stock_operation: extensionStock.stockOperationId,
      };
      extensionSubmission = structuredClone(data);
    }
    if (
      beforeCommit !== undefined &&
      (typeof beforeCommit !== 'function' || id !== '' || process !== 'Add')
    )
      return { status: false, message: 'Unsupported decision commit' };
    if (
      preview &&
      (id !== '' ||
        process !== 'Add' ||
        !Array.isArray(data?.items) ||
        data.items.length < 1 ||
        data.items.length > 100)
    )
      return { status: false, message: 'Unsupported decision preview' };
    // Name-only checkout keeps a bill snapshot without inventing a customer account.
    if (!data.customer_id && [true, 'true'].includes(data.partial_check))
      return { status: false, message: 'Choose a saved customer for customer credit.' };
    // 1. Basic Validation
    if ((parseFloat(data.sales_total) || 0) < 0) {
      // PHP checks < 1, but let's say 0 for safety, PHP said < 1
      // PHP: if ((int) $data['sales_total'] < 1) ... 'Pay Total cannot be zero or less than zero.'
      // However, some businesses allow 0 cost sales. I'll stick to PHP parity strictly.
      if (parseInt(data.sales_total) < 1) {
        return {
          status: false,
          data: null,
          message: ERROR_MESSAGES.PAY_TOTAL_INVALID,
        };
      }
    }

    const branchId = context.branchId ? new ObjectId(context.branchId) : null;
    const licenseId = context.licenseId ? new ObjectId(context.licenseId) : null;
    const userId = context.userId ? new ObjectId(context.userId) : null;
    const userName = context.userName || 'System';

    if (!branchId || !licenseId) {
      return { status: false, message: ERROR_MESSAGES.BRANCH_LICENSE_REQUIRED };
    }

    const savedAnswer = async (saleId, saleNumber, duplicate = false, tender = {}) => {
      if (duplicate && data.source_quote_id && ObjectId.isValid(String(data.source_quote_id))) {
        try {
          await require('./quote-checkout').recover(
            await BaseModel.getDb(),
            { branch_id: branchId, license: licenseId },
            new ObjectId(String(data.source_quote_id)),
            new ObjectId(String(saleId))
          );
        } catch {
          console.warn('Quotation conversion pending reconciliation.');
        }
      }
      if (data.create_customer_on_save === true)
        await require('./sale-customer').finish(
          await BaseModel.getDb(),
          { branchId, license: licenseId },
          saleId
        );
      return {
        status: true,
        data: {
          _id: saleId,
          sales_id: saleId,
          sale_number: saleNumber,
          ...tender,
          sms: context.branchSettings?.sales_sms || false,
          whatsapp: context.branchSettings?.whatsapp_receipt || false,
          print: context.branchSettings?.printall || false,
          mail: context.branchSettings?.sales_mail || false,
          waring: 'success',
          name: (data.customer_name || '').trim(),
          phone: (data.customer_phone || '').trim(),
          customer_balance: duplicate ? 0 : customer ? customer.balance || 0 : 0,
          country_sort: context.branchSettings?.sortname || 'in',
          ...(duplicate ? { duplicate: true } : {}),
        },
        message: 'Sale saved successfully',
      };
    };

    // A retry returns its committed result before current catalogue changes
    // can invalidate the original, already accepted request.
    if (!preview && id === '' && data.idempotencyKey) {
      const existing = await require('./desktop-submission').lookup(
        await BaseModel.getDb(),
        { branchId, license: licenseId },
        String(userId || ''),
        extensionSubmission || submittedPayload
      );
      if (existing) return await savedAnswer(existing._id, existing.sales_id, true);
    }

    if (context.pointsReplayOnly) return { status: false, pointsBusy: true };

    // Replay was checked above. Both missing-item checks precede stock and sale writes.
    // Only a new, identified submission can be released from local recovery.
    const missingItemOutcome =
      !preview && id === '' && typeof data.idempotencyKey === 'string' && data.idempotencyKey
        ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
        : null;

    // 2. Check Plan / Max Sales (Skipped for now, assuming valid plan)
    // In strict PHP parity, we would check collection count.

    // Repositories for dependent modules to keep DB access out of services
    const itemRepository = new ItemRepository();
    const customerRepository = new CustomerRepository();
    const registerRepository = new RegisterRepository();

    // Apply the outlet policy only to counter sales, after idempotent replay.
    // Invoice booking and extension orders have their own payment authorities.
    const counter = context.counterCheckout && id === '' && process === 'Add';
    // Keep an already accepted submission replayable. Never reinterpret a
    // new till payment or hold in the currency of a later outlet setup.
    if (
      context.counterCheckout &&
      id === '' &&
      (data.counter_money !== undefined || data.counter_credit !== undefined) &&
      !require('../utils/currency').matchesCounterMoney(data.counter_money, context.branchSettings)
    ) {
      return {
        status: false,
        message: 'Outlet currency changed. Payment paused.',
        data: missingItemOutcome && { ...missingItemOutcome, code: 'currency_review' },
      };
    }
    const reviewedQuote = data.source_quote_revision !== undefined;
    let sourceReview;
    if (reviewedQuote) {
      if (!counter || !context.quoteAccess || preview || extensionStock || context.invoiceBookingId)
        return { status: false, message: 'The quotation changed. Review it before continuing.' };
      sourceReview = await require('./quote-review').prepare(context, context.quoteAccess, {
        id: data.source_quote_id,
        revision: data.source_quote_revision,
      });
      if (
        !sourceReview ||
        sourceReview.draft.quote_price_honoured !== data.quote_price_honoured ||
        sourceReview.draft.customer_id !== (data.customer_id || '') ||
        sourceReview.draft.discount_description !== data.discount_description ||
        data.create_customer_on_save ||
        data.coupon_code ||
        data.redeem_points ||
        data.tip_amount
      )
        return {
          status: false,
          billRejected: true,
          data: missingItemOutcome,
          message: 'The quotation changed. Review it before continuing.',
        };
    }
    const quoteCheckout = !!sourceReview || (preview && context.reviewQuoteBuyer);
    const classicQuoteUnits =
      !preview && !sourceReview && id === '' && data.source_quote_id ? [] : null;
    // Only a definite pre-write refusal of this identified till submission
    // may leave recovery and request a fresh review of the amount due.
    const amountReview =
      counter && missingItemOutcome ? { ...missingItemOutcome, code: 'amount_review' } : null;
    const counterBranch = context.branchSettings;
    const outletUnavailable = {
      status: false,
      billRejected: true,
      message: 'Could not verify outlet settings. Check the connection and retry.',
      data: missingItemOutcome,
    };
    if (counter && context.outletUnavailable) return outletUnavailable;
    // Classic form posts may serialize a blank tip as zero. A collected
    // tip must always have a positive amount and a current branch grant.
    const hasTip = Number(data.tip_amount ?? 0) !== 0 || String(data.tip_in_total) === 'true';
    if (counter && hasTip) {
      const amount = Number(data.tip_amount);
      const digits = require('../utils/currency').counterPolicy(counterBranch).currencyDigits;
      const scale = 10 ** Math.min(2, digits);
      const minor = Math.round(amount * scale);
      if (
        !staffTipsEnabled(counterBranch) ||
        !['number', 'string'].includes(typeof data.tip_amount) ||
        !Number.isSafeInteger(minor) ||
        minor <= 0 ||
        minor / scale !== amount ||
        parseFloat(data.tip_amount) !== amount ||
        ![true, false, 'true', 'false'].includes(data.tip_in_total)
      )
        return { status: false, message: 'Check the staff tip or remove it to continue.' };
    }
    let quickDocument;
    if (data.quick_sale) {
      const refuse = (message) => ({ status: false, data: missingItemOutcome, message });
      if (
        !counter ||
        !context.quickSaleAllowed ||
        !counterBranch?._id ||
        String(counterBranch._id) !== String(branchId) ||
        String(counterBranch.license) !== String(licenseId)
      )
        return refuse('Quick sale is not permitted.');
      const quick = require('./quick-sale');
      const config = await quick.configuration(await BaseModel.getDb(), counterBranch);
      const error = quick.validate(config, data);
      if (error) return refuse(error);
      quickDocument = quick.documentFor(counterBranch, data.items[0], config.tax);
      if (
        counterBranch.cash_register_enable !== false &&
        counterBranch.register?.length &&
        !data.register_id
      )
        return refuse('Open or resume a register at this outlet before taking payment.');
    }
    // A stale tab can still send a shift after registers were disabled.
    // Resolve the stored order and its outlet before acquiring a session.
    // Never drop the session from an edit of a paid or partially paid bill.
    const existingSale = id !== '' ? await salesRepository.getById(id) : null;
    if (
      data.source_quote_id &&
      (!ObjectId.isValid(String(data.source_quote_id)) ||
        (id !== '' && String(existingSale?.source_quote_id) !== String(data.source_quote_id)) ||
        (id === '' && (extensionStock || context.invoiceBookingId || data.source_invoice_id)))
    )
      return { status: false, message: 'The quotation changed. Review it before continuing.' };
    // A parked order may change without changing the amount due. Compare the
    // exact revision supplied by the edit screen before claiming a register.
    if (id && submittedPayload.expected_hold_revision !== undefined) {
      const revision = new Date(existingSale?.updated_date || existingSale?.created_date || 0);
      if (
        existingSale?.sale_process !== 'Hold' ||
        existingSale.payment_status !== 'Unpaid' ||
        !Number.isFinite(revision.getTime()) ||
        submittedPayload.expected_hold_revision !== revision.toISOString()
      ) {
        return {
          status: false,
          data: {
            code: 'hold_changed',
            stillParked:
              existingSale?.sale_process === 'Hold' && existingSale.payment_status === 'Unpaid',
          },
          message: 'This parked sale changed. Reopen it and check any payment before continuing.',
        };
      }
    }
    const conflict = parkedCurrencyConflict(existingSale, counterBranch);
    if (conflict) {
      return {
        status: false,
        data: { code: 'hold_changed', stillParked: true, ...conflict },
        message:
          'The parked currency differs from this outlet. Check the currency settings before editing.',
      };
    }
    const paymentBranch = existingSale
      ? await getBranchById(existingSale.branch_id || context.branchId)
      : null;
    const counterHold = context.counterCheckout && id === '' && process === 'Hold';
    // The general checkout endpoint records an unpaid counter order as
    // Add, then Edit. It may have no shift if registers were off at
    // creation. The counter must check outlet policy again at payment.
    const pendingCounterOrder =
      existingSale?.payment_status === 'Unpaid' &&
      (['Hold', 'KOT'].includes(existingSale.sale_process) ||
        ((context.counterCheckout || existingSale.cashregister_id) &&
          ['Add', 'Edit'].includes(existingSale.sale_process)));
    if (
      ((counter || counterHold) && counterBranch?.cash_register_enable === false) ||
      (context.counterCheckout &&
        pendingCounterOrder &&
        paymentBranch?.cash_register_enable === false)
    ) {
      data = { ...data, register_id: '' };
    }
    if (data.register_id) {
      const registerSession = await registerRepository.validateSessionOwner(
        data.register_id,
        context.userId,
        context.deviceId,
        { acquire: !(preview || preparePaidEdit), branchId, licenseId }
      );
      if (!registerSession.status) {
        return {
          status: false,
          data: quickDocument ? missingItemOutcome : null,
          message:
            registerSession.message ||
            'This cash register session is locked by another user or device.',
        };
      }
    }

    // 3. Process Items & Calculations
    let items = data.items || [];
    let quickLines;
    if (Array.isArray(items) && items.some((line) => line?.counter_quick !== undefined)) {
      if (
        (counter || counterHold) &&
        context.quickSaleAllowed === true &&
        !quickDocument &&
        !extensionStock &&
        !reviewedQuote &&
        !context.invoiceBookingId &&
        (preview || (missingItemOutcome && data.counter_money)) &&
        String(counterBranch?._id) === String(branchId) &&
        String(counterBranch.license) === String(licenseId)
      ) {
        quickLines = await require('./counter-quick-lines').prepare(
          await BaseModel.getDb(),
          counterBranch,
          userId,
          items
        );
      }
      if (!quickLines)
        return {
          status: false,
          data: missingItemOutcome,
          message: 'Check Quick sale permissions and settings before recording this sale.',
        };
    }
    // Product stock is shared, but edits and conversion snapshots belong to a line.
    const orderLine = require('../utils/order-line');
    if (
      (context.checkMeasurement ||
        ((counter || counterHold) && data.counter_money !== undefined)) &&
      items.some((line) => line.counter_pack !== undefined) &&
      !require('../helpers/counter-measurement').validPackLines(items)
    )
      return { status: false, data: missingItemOutcome, message: 'Check selling units.' };
    const unitsByProduct = new Map();
    for (const line of items) {
      const key = String(line.item_id || '');
      const units = unitsByProduct.get(key) || new Set();
      units.add(String(line.item_unit || ''));
      unitsByProduct.set(key, units);
    }
    if ([...unitsByProduct.values()].some((units) => units.size > 1)) orderLine.validate(items);

    // Robust numeric parser for legacy string values that may contain
    // commas or currency/percent symbols.
    const parseLegacyNumber = (value) => {
      if (value === undefined || value === null) return null;
      const sanitized = String(value)
        .replace(/,/g, '')
        .replace(/[^0-9+\-.]/g, '')
        .trim();
      if (!sanitized) return null;
      const num = parseFloat(sanitized);
      return Number.isFinite(num) ? num : null;
    };

    const total_data = [];
    const total_company_data = [];
    const discount_data = [];
    const tax_data = [];
    const subtotal_data = [];

    // Inventory Change Tracking
    const changes_items = [];
    const existing_changes = [];
    const oldItemsData = {};

    // Check for an interrupted settlement before editing.
    let resumingParked = false;
    let settlement;
    if (id !== '') {
      if (existingSale) {
        resumingParked =
          existingSale.sale_process === 'Hold' &&
          existingSale.billing_transaction_id?.startsWith('assist-hold-');
        if (resumingParked || pendingCounterOrder) {
          const message = await registerRepository.checkParkedAttempt({
            saleId: id,
            registerId: existingSale.get?.('parked_checkout_locks')?.length
              ? null
              : data.register_id,
            branchId,
            licenseId,
            userId,
            deviceId: context.deviceId,
            readOnly: preview || preparePaidEdit,
          });
          if (message) return { status: false, message };
        }
        if (
          existingSale.parked_checkout_attempt &&
          existingSale.payment_status !== 'Unpaid' &&
          !preparePaidEdit
        ) {
          if (
            !preview &&
            ['Paid', 'Partialy Paid'].includes(existingSale.payment_status) &&
            String(existingSale.cashregister_id || '') === String(data.register_id || '')
          ) {
            try {
              await registerRepository.reconcileParkedPayment({
                saleId: id,
                attempt: existingSale.parked_checkout_attempt,
                registerId: data.register_id,
                branchId,
                licenseId,
                userId,
                deviceId: context.deviceId,
              });
            } catch {
              return {
                status: false,
                message:
                  'Payment was saved. Do not collect again. Check the register and stock before closing.',
              };
            }
          }
          return {
            status: false,
            message:
              'Payment was saved. Review the receipt and use payment correction for changes.',
          };
        }
        if (existingSale.payment_correction_pending)
          return { status: false, message: 'Finish the pending payment correction first.' };
        if (existingSale.extension_stock_operation)
          return { status: false, message: 'Use the normal return process for an allocated sale.' };
        if (existingSale.paid_bill_corrections?.length && !preparePaidEdit)
          return { status: false, message: 'Review the paid bill correction before saving.' };
        if (existingSale.captain_payment_plan && !preparePaidEdit)
          await require('./captain-payment-guard').mutable(await BaseModel.getDb(), existingSale);
        if (
          resumingParked &&
          !data.register_id &&
          (existingSale.cashregister_id ||
            (paymentBranch?.cash_register_enable !== false && paymentBranch?.register?.length))
        )
          return {
            status: false,
            message: 'Open a register before taking payment for this parked sale.',
          };
        if (
          !preparePaidEdit &&
          (require('../utils/captain-payment-enabled')(paymentBranch) ||
            [true, 'true'].includes(paymentBranch?.allow_payment_correction))
        )
          finishCaptainEdit = await require('./captain-payment-guard').beginEdit(
            await BaseModel.getDb(),
            existingSale
          );
        if (existingSale.items) {
          existingSale.items.forEach((oldItem) => {
            if (oldItem.item_id) {
              oldItemsData[orderLine.key(oldItem)] = {
                item_id: String(oldItem.item_id),
                quantity: parseFloat(oldItem.item_quantity),
                unit_conversion: oldItem.unit_conversion,
                name: oldItem.item_name || '',
                item_code: oldItem.item_sku || '', // PHP uses item_code/item_id inconsistent naming sometimes
                price: parseFloat(oldItem.item_price || 0),
                unit: oldItem.item_unit || 'qty',
                status: oldItem.item_status || '',
              };
            }
          });
        }
        if (existingSale.changes) {
          existing_changes.push(...existingSale.changes);
        }
      }
    }

    if (existingSale) {
      items = require('../utils/order-line').reconcile(items, existingSale.items || []);
    }
    const billingOutlets = require('./billing-outlets');
    const outlet = await billingOutlets.resolve(
      context,
      data.outlet_id,
      existingSale,
      data.outlet_revision
    );
    const customerPlan =
      data.create_customer_on_save === true
        ? await require('./sale-customer').plan(
            await BaseModel.getDb(),
            { branchId, license: licenseId },
            data
          )
        : null;
    if (customerPlan?.pending && Array.isArray(context.branchSettings?.sales_customer_fields)) {
      for (const field of context.branchSettings.sales_customer_fields) {
        if (!field.endsWith(':required')) continue;
        const name = field.split(':')[0];
        // Birth dates and city belong to the customer record only.
        if (
          ['date_of_birth', 'city'].includes(name) ||
          !String(data['customer_' + name] || '').trim()
        )
          return {
            status: false,
            data: null,
            message: 'Complete Add customer before taking payment.',
          };
      }
    }
    if (customerPlan) data.customer_id = String(customerPlan.id);
    const pricingBranch = context.branchSettings || {};
    const pricingCustomer = data.customer_id
      ? await customerRepository.findById(data.customer_id)
      : null;
    if (data.customer_id && !pricingCustomer && !customerPlan?.pending) {
      return { status: false, message: 'Choose a customer available in this outlet.' };
    }
    // Resolve the name using the same outlet and sharing rules as pricing.
    // Preserve the original quote. Never trust a stale receipt name on submit.
    if (quoteCheckout) {
      const name = String(pricingCustomer?.name || '').trim();
      if ((data.customer_id && !name) || (sourceReview && data.customer_name !== name))
        return {
          status: false,
          data: missingItemOutcome,
          message: 'The quotation changed. Review it before continuing.',
        };
      if (preview) data.customer_name = name;
    }
    const gstPlace = require('../helpers/gst-place');
    const supplierState = context.branchState || pricingBranch.state || '';
    if (pricingBranch.indian_gst === 'gst_on') gstPlace.validate(data);
    const salePlaceOfSupply = gstPlace.placeOfSupply(
      data,
      { ...pricingBranch, state: supplierState },
      pricingCustomer
    );
    const saleCustomerState = gstPlace.customerState(
      data,
      { ...pricingBranch, state: supplierState },
      pricingCustomer
    );
    const priceList =
      pricingCustomer?._id || pricingCustomer?.category_id
        ? await pricingAuthority.customerPriceList(
            await BaseModel.getDb(),
            { branch_id: branchId, license: licenseId },
            pricingCustomer
          )
        : null;
    const itemsale = [];
    const discountLines = [];
    const total_available_qty_map = {}; // To track simulated deductions within this batch

    // Iterate Items (Validation + Calc)
    const couponLines = [];
    for (const item of items) {
      const itemQuantity = parseFloat(item.item_quantity);
      const itemId = item.item_id;

      // Fetch Item from DB via repository
      // The saved receipt (never a submitted status flag) authorizes edits
      // to a non-catalogue amount. Keep its original label, tax and price.
      const savedQuick = existingSale?.items?.find(
        (line) =>
          String(line.item_id) === itemId &&
          line.item_status === 'instant' &&
          itemId === require('./quick-sale').identity(licenseId)
      );
      const document =
        quickDocument ||
        quickLines?.get(itemId)?.doc ||
        (savedQuick
          ? require('./quick-sale').documentFor(pricingBranch, savedQuick, {
              name: savedQuick.tax_name,
              value: savedQuick.tax,
              fields: savedQuick.tax_fields,
            })
          : await itemRepository.findItemById(itemId));

      if (!document) {
        return {
          status: false,
          data: missingItemOutcome,
          message: ERROR_MESSAGES.ITEM_REMOVED,
        };
      }

      // Validate ID match (PHP does this)
      if (document._id.toString() !== itemId) {
        return {
          status: false,
          data: null,
          message: ERROR_MESSAGES.INVALID_ITEM_ID,
        };
      }

      // Compare the actual product used to book stock, including a change
      // after invoice review. Custom fees do not represent catalogue stock.
      const invoiceUnit = context.invoiceUnits?.get(String(itemId));
      if (
        invoiceUnit !== undefined &&
        (weighed(document) || invoiceUnit !== String(document.unit || 'qty'))
      ) {
        return { status: false, code: 'INVOICE_UNIT', message: 'Review the invoice selling unit.' };
      }
      // Reviewed quotations carry counted quantities without a weight snapshot.
      // Do not reinterpret a count as a weight, even if the price is unchanged.
      if (quoteCheckout && weighed(document)) {
        if (preview) return { status: false, data: { code: 'quote_unit' } };
        return {
          status: false,
          billRejected: true,
          data: amountReview,
          message: 'The quotation changed. Review it before continuing.',
        };
      }
      // Use the exact catalogue document that prices this line. Confirmed
      // idempotent replays already returned above. Classic, quoted prices
      // and historical edits have their own unit and conversion contracts.
      if (
        (context.checkMeasurement ||
          ((counter || counterHold) && data.counter_money !== undefined && !reviewedQuote)) &&
        !matchesMeasurement(item, document)
      )
        return measurementReview(itemId, missingItemOutcome, item);

      // Determine Values (Logic from PHP)
      // Prefer numeric overrides from payload, then per-item discount fields,
      // then legacy item master. All values may arrive as formatted strings.
      let discountAmount =
        parseLegacyNumber(item.sale_inline_discount_value) ??
        parseLegacyNumber(item.item_discount) ??
        parseLegacyNumber(document.discount_amount) ??
        0;

      const discountPercentage =
        parseLegacyNumber(item.sale_inline_discount_pervalue) ??
        parseLegacyNumber(item.item_discount_percentage) ??
        parseLegacyNumber(document.discount_percentage) ??
        0;

      const previousLine = existingSale?.items?.find(
        (line) => String(line.line_id || line.item_id) === String(item.line_id || itemId)
      );
      if (
        context.exactParkedCash &&
        (!previousLine || !matchesParkedMeasurement(previousLine, document))
      )
        return {
          status: false,
          message: 'Review the parked sale in Classic.',
          data: { code: 'hold_changed', stillParked: true, measurementChanged: true },
        };
      let unitConversion;
      try {
        unitConversion = require('../helpers/selling-units').resolve(
          document,
          item.item_unit,
          previousLine
        );
      } catch (error) {
        return { status: false, message: error.message };
      }
      // Classic has no counter review token. Check the resolved catalogue units
      // against the quote on the same read that reserves its conversion.
      if (classicQuoteUnits)
        classicQuoteUnits.push({
          id: String(itemId),
          unit:
            weighed(document) ||
            unitConversion.factor !== 1 ||
            unitConversion.unit !== unitConversion.base_unit
              ? null
              : unitConversion.unit,
        });
      // Preserve the validated counter rule for later returns. An integer
      // weight is still measured, and the current catalogue can change.
      if ((counter || counterHold) && data.counter_money !== undefined && !reviewedQuote) {
        if (!weighed(document)) unitConversion.whole_units = true;
        else if (counterHold) unitConversion.measured = true;
      }
      if (unitConversion.factor !== 1 && (outlet || priceList || extensionStock))
        return {
          status: false,
          message:
            'Alternate units are supported for ordinary counter sales. Use the base unit for this selling channel.',
        };
      const stockQuantity = require('../helpers/selling-units').stockQuantity(
        { unit_conversion: unitConversion },
        itemQuantity
      );
      if (
        parseLegacyNumber(item.sale_inline_discount_value) === null &&
        parseLegacyNumber(item.item_discount) === null
      )
        discountAmount *= unitConversion.factor;
      if (
        previousLine?.pricing &&
        item.modifiers !== undefined &&
        JSON.stringify(item.modifiers) !== JSON.stringify(previousLine.modifiers || [])
      )
        return {
          status: false,
          message: 'Add a separate line to change priced modifiers.',
          data: { state: 'item_modifiers_changed' },
        };
      const extras = previousLine?.pricing
        ? { delta: previousLine.pricing.modifier_delta || 0, lines: previousLine.modifiers || [] }
        : item.modifiers?.length
          ? await salesRepository._priceModifiers(item.modifiers, document, {
              ...pricingBranch,
              license: licenseId,
            })
          : { delta: 0, lines: [] };
      if (extras.status === false) return extras;
      let pricing;
      try {
        pricing = pricingAuthority.resolve({
          product: {
            ...document,
            selling_price:
              unitConversion.price ??
              Number(document.selling_price ?? document.item_price ?? 0) * unitConversion.factor,
          },
          branch: pricingBranch,
          allowCounterPriceOverride: context.allowCounterPriceOverride === true,
          allowParkedPriceOverride:
            existingSale?.sale_process === 'Hold' &&
            existingSale?.payment_status !== 'Paid' &&
            !existingSale?.captain_payment_plan,
          roundGrossUnit: context.roundGrossUnit === true,
          previous: previousLine,
          submitted:
            existingSale?.channel === 'tableside' && previousLine?.pricing
              ? undefined
              : require('./captain-price-contract').submittedPrice({
                  item: { unit_price: pricingAuthority.desktopSubmittedPrice(item) },
                  product: document,
                  branch: pricingBranch,
                  staffOrder: existingSale?.channel === 'tableside',
                }),
          extras: extras.delta,
          outlet,
          priceList,
          channel: existingSale?.channel || data.channel || 'counter',
        });
        if (item.tax != null && Number(item.tax) !== pricing.tax)
          throw new pricingAuthority.PricingError(
            'item_tax_mismatch',
            'Tax changed. Refresh the item before saving.'
          );
        if (item.tax_type && item.tax_type !== pricing.tax_type)
          throw new pricingAuthority.PricingError(
            'item_tax_mismatch',
            'Tax type changed. Refresh the item before saving.'
          );
      } catch (error) {
        return pricingAuthority.failure(error);
      }
      const sellingPrice = pricing.selling_price;
      const itemAmount = sellingPrice * itemQuantity;

      // New Sale sends the unit cost in a field named company_price_total.
      // Snapshot the cost of the stock actually sold. On edits, retain the saved cost basis.
      const savedLineCost = parseLegacyNumber(previousLine?.company_price_total);
      const savedQuantity = parseLegacyNumber(
        previousLine?.item_quantity ?? previousLine?.quantity
      );
      let companyPrice;
      if (savedLineCost !== null && savedQuantity > 0) {
        companyPrice = savedLineCost * (itemQuantity / savedQuantity);
      } else {
        const unitCost = parseLegacyNumber(document.company_price);
        companyPrice =
          unitCost !== null
            ? stockQuantity * unitCost
            : ((unitConversion.factor === 1 ? parseLegacyNumber(item.company_price_total) : null) ??
              0);
      }

      total_company_data.push({ company_amount: companyPrice });

      // The validated catalogue/snapshot is the only tax-rate authority.
      const itemTax = pricing.tax;

      let itemDiscountAmountMultiple = 0;
      let itemDiscountPercentageMultiple = 0;
      let itemDiscountAmountTotalCalculation = 0;
      let itemSubTaxTotalCalculation = 0;
      let itemTaxAmountForItem = 0;
      let effectiveItemTax = itemTax;
      let effectiveTaxType = pricing.tax_type;

      /*
       * T1: the ONE tax engine computes this line. tax-engine.js carries
       * the six branches verbatim from the block that used to live here,
       * contract-locked by its vector suite - and the PHP-quirk locals the
       * code below reads are reproduced exactly: the per-line discount
       * field stays 0 for percentage branches (PHP reset it), the stored
       * per-line tax rounds to receipt precision while the header sums keep the raw
       * value, and only the legacy GST-amount fallback may override the
       * item's declared tax rate and type.
       */
      const gstAmountForFallback = 0;
      const taxInputs = {
        itemAmount,
        sellingPrice,
        itemQuantity,
        itemTax,
        taxType: pricing.tax_type,
        roundGrossUnit: pricing.roundGrossUnit === true,
        currencyFactor: pricing.currency.factor,
        discountAmount,
        discountPercentage,
        gstAmount: gstAmountForFallback,
      };
      const engineLine = computeLineTax(taxInputs);
      if (
        discountAmount < 0 ||
        discountPercentage < 0 ||
        discountPercentage > 100 ||
        !Number.isFinite(engineLine.total) ||
        engineLine.total < 0
      )
        throw new BadRequestError('Item discount must not exceed the item amount or 100%.');
      if (context.reviewDiscounts) {
        const access = document.branch_access;
        const local =
          Array.isArray(access) && access.length
            ? access.some((entry) => String(entry.branch_id) === String(branchId))
            : String(document.branch_id) === String(branchId);
        const catalogueAmount = local
          ? Number(document.discount_amount || 0) * unitConversion.factor
          : 0;
        const cataloguePercentage = local ? Number(document.discount_percentage || 0) : 0;
        const expected = item.expected_catalogue_discount;
        if (
          expected &&
          local &&
          unitConversion.factor === 1 &&
          !existingSale &&
          (Number(expected.amount) !== catalogueAmount ||
            (!catalogueAmount && Number(expected.percentage) !== cataloguePercentage))
        ) {
          return {
            status: false,
            message: 'The catalogue discount changed. Refresh the item before saving.',
            data: { state: 'catalogue_discount_changed' },
          };
        }
        const baseline = computeLineTax({
          ...taxInputs,
          discountAmount: catalogueAmount,
          discountPercentage: cataloguePercentage,
        });
        discountLines.push({
          item,
          discountAmount,
          discountPercentage,
          catalogueAmount,
          cataloguePercentage,
          baseline: baseline.total,
          total: engineLine.total,
        });
      }
      itemDiscountAmountTotalCalculation = engineLine.total;
      itemSubTaxTotalCalculation = engineLine.tax;
      itemTaxAmountForItem = engineLine.taxForItem;
      effectiveItemTax = engineLine.effectiveTax;
      const legacyGstFallbackFired =
        itemTax <= 0 && gstAmountForFallback > 0 && discountPercentage > 0 && !(discountAmount > 0);
      if (legacyGstFallbackFired) {
        effectiveTaxType = 'inclusive';
      }
      itemDiscountAmountMultiple = discountAmount > 0 ? discountAmount * itemQuantity : 0;
      itemDiscountPercentageMultiple =
        !(discountAmount > 0) && discountPercentage > 0 ? discountPercentage : 0;
      if (context.quantityCoupon || context.counterCoupon)
        couponLines.push({
          id: String(document._id),
          qty: itemQuantity,
          unit: unitConversion.unit,
          total: engineLine.total,
        });
      total_data.push({ totalsales_Amount: engineLine.total });
      tax_data.push({ tax_amount: engineLine.tax });
      discount_data.push({ discount_amount: engineLine.discount });
      subtotal_data.push({ subtotal_amount: engineLine.subtotal });

      // Inventory check
      const availablequatity = parseFloat(document.available_quantity || 0);
      const total_available_qty = availablequatity - stockQuantity;

      // Calculate Changes (Old Item logic)
      let changeQty = 0;
      let oldQty = 0;
      let changeProcess = '';
      let finalStatus = quickLines?.has(itemId) ? 'instant' : item.item_status || '';

      if (id === '') {
        // Add Mode
        changeProcess = 'add';
        changeQty = itemQuantity;
      } else {
        // Edit Mode
        const itemIdStr = orderLine.key(item);
        let oldStatus = '';

        if (oldItemsData[itemIdStr]) {
          oldQty = oldItemsData[itemIdStr].quantity;
          oldStatus = oldItemsData[itemIdStr].status;
          delete oldItemsData[itemIdStr]; // Mark as processed
        }

        if (String(oldStatus).toLowerCase() === 'instant') {
          finalStatus = 'instant';
        }

        if (itemQuantity > oldQty) {
          changeProcess = 'add';
          changeQty = itemQuantity - oldQty;
        } else if (itemQuantity < oldQty) {
          changeProcess = 'cancel';
          changeQty = oldQty - itemQuantity;
        }
      }

      if (changeQty > 0) {
        changes_items.push({
          item_id: itemId,
          item_name: document.name,
          ...require('../utils/item-localization').snapshot(document),
          item_quantity: changeQty,
          stock_quantity:
            id === ''
              ? stockQuantity
              : require('../helpers/selling-units').stockChange(
                  { unit_conversion: unitConversion },
                  oldQty,
                  itemQuantity
                ),
          process: changeProcess,
          item_code: document.itemid,
          unit: item.item_unit || 'qty',
          ...require('../utils/kitchen-amount').forSaleItem(document, item, sellingPrice),
          price: sellingPrice,
          total: sellingPrice * changeQty,
        });
      }

      // GST/IGST (Indian GST Logic)
      let igst_value = 0;
      let csgst_value = 0;

      // Tax components follow the server calculation, never submitted GST amounts.
      const fallbackGst = typeof itemTaxAmountForItem === 'number' ? itemTaxAmountForItem : 0;

      // Populate GST components from the accepted line calculation.
      const gstValue = fallbackGst;

      const indianGstSetting = context.branchSettings?.indian_gst || 'gst_off';

      const interPlace = gstPlace.isInterState(supplierState, salePlaceOfSupply);
      if (indianGstSetting === 'gst_on' && gstValue > 0) {
        if (interPlace) {
          igst_value = gstValue;
        } else {
          csgst_value = gstValue / 2;
        }
      }

      /*
       * T2 dual-write: the generalised component list beside the legacy
       * igst/cgst/sgst fields. For an IN profile with GST on this stores
       * exactly what those fields say, under their names; for everyone
       * else, one component under the profile's label - the receipt and
       * report phases read THIS, and the legacy fields retire later via
       * a straggler audit, never by surprise.
       */
      let tax_components;
      if (gstValue > 0) {
        const taxProfiles = require('./tax-profiles');
        const { profile } = taxProfiles.profileForBranch(context.branchSettings || {});
        const splitApplies = indianGstSetting === 'gst_on';
        tax_components = taxProfiles.buildTaxComponents(
          splitApplies ? profile : { label: profile.label, components: { mode: 'single' } },
          gstValue,
          interPlace
        );
      }

      // Determine available quantity mirror (PHP: item_available_quantity)
      const itemAvailableQty =
        item.item_status !== 'instant' ? total_available_qty : availablequatity;

      // Resolve a per-line tax_name for this sale item.
      // Priority:
      //  1) Explicit item.tax_name stored on the product
      //  2) Name/code from the first entry in item.tax_fields (when present)
      //  3) HSN code from the item master (hsncode / hsn_code)
      // This ensures that the sales view Tax Details block always has a
      // meaningful label even for legacy items that never persisted
      // tax_name directly.
      let lineTaxName = '';
      if (typeof document.tax_name === 'string' && document.tax_name.trim()) {
        lineTaxName = document.tax_name.trim();
      } else if (Array.isArray(document.tax_fields) && document.tax_fields.length) {
        const primaryField = document.tax_fields[0] || {};
        const candidate = (
          primaryField.tax_name ||
          primaryField.name ||
          primaryField.code ||
          primaryField.hsncode ||
          primaryField.hsn_code ||
          ''
        )
          .toString()
          .trim();
        if (candidate) {
          lineTaxName = candidate;
        }
      }

      if (!lineTaxName) {
        const hsnFromDoc = (document.hsncode || document.hsn_code || '').toString().trim();
        if (hsnFromDoc) {
          lineTaxName = hsnFromDoc;
        }
      }

      // Add to itemsale (Mongoose core fields + full PHP $itemsale mirror)
      // Also propagate HSN metadata so the frontend sales_view.js can
      // distinguish HSN-based tax rows from simple one-rate taxes when
      // Indian GST is disabled.
      itemsale.push({
        pricing,
        ...(previousLine ? require('../utils/service-line').metadata(previousLine) : {}),
        ...require('../utils/order-line').identity(item),
        ...(extras.lines.length ? { modifiers: extras.lines } : {}),
        // Mongoose Schema Required Fields (Node-native)
        item: new ObjectId(itemId),
        name: document.name,
        parcel_charge: previousLine
          ? Number(previousLine.parcel_charge) || 0
          : Number(document.parcel_charge) || 0,
        quantity: itemQuantity,
        ...require('../utils/kitchen-amount').forSaleItem(document, item, sellingPrice),
        unit_price:
          pricing.tax_type === 'inclusive' ? sellingPrice / (1 + pricing.tax / 100) : sellingPrice,
        item_base_price:
          pricing.tax_type === 'inclusive' ? sellingPrice / (1 + pricing.tax / 100) : sellingPrice,
        tax_rate: effectiveItemTax,
        // tax_amount is defined below in the PHP-legacy block to avoid
        // duplicate keys and to mirror PHP's stored per-line tax amount.
        discount: itemDiscountAmountMultiple,
        total: itemDiscountAmountTotalCalculation,

        // Legacy Fields (strict PHP parity with $itemsale structure)
        // Snapshot the catalogue value in the sold unit. Never accept receipt MRP from checkout.
        ...(previousLine
          ? previousLine.receipt_mrp > 0 && { receipt_mrp: previousLine.receipt_mrp }
          : Number(document.mrp_price) > 0 && {
              receipt_mrp: Number(document.mrp_price) * unitConversion.factor,
            }),
        sale_inline_item_price: sellingPrice,
        sale_inline_discount_value: discountAmount,
        sale_inline_discount_pervalue: discountPercentage,
        item_status: finalStatus,
        return: false,
        item_name: document.name,
        ...require('../utils/item-localization').snapshot(document),
        ...require('../helpers/receipt-picker').snapshotCodes(document, previousLine),
        item_price: sellingPrice,
        item_discount: discountAmount,
        item_discount_percentage: discountPercentage,
        item_quantity: itemQuantity,
        unit_conversion: unitConversion,
        item_available_quantity: itemAvailableQty,
        item_id: itemId || '',
        item_unit: unitConversion.unit,
        total_amount: itemDiscountAmountTotalCalculation,
        company_price_total: companyPrice,
        category_id: document.category_id || undefined,
        category_name: document.category_name || '',
        supplier_id: document.supplier_id || undefined,
        supplier_name: document.supplier_name || '',
        item_description: typeof item.item_description === 'string' ? item.item_description : '',
        // HSN metadata (optional, mirrors Item document fields). These are
        // used only for display in the sales view; they do not affect the
        // core tax calculation, which continues to rely on tax/tax_fields.
        hsncode: (document.hsncode || document.hsn_code || '')?.toString().trim() || '',
        hsndescription:
          (document.hsndescription || document.hsn_description || '')?.toString().trim() || '',
        tax: effectiveItemTax,
        tax_type: effectiveTaxType,
        igst_tax: igst_value,
        cgst_tax: csgst_value,
        sgst_tax: csgst_value,
        ...(tax_components && tax_components.length ? { tax_components } : {}),
        tax_name: lineTaxName,
        tax_amount: itemTaxAmountForItem,
        tax_fields: Array.isArray(document.tax_fields)
          ? document.tax_fields
          : document.tax_fields || [],
        track_inventory: Boolean(document.track_inventory),
        negative_stock:
          typeof document.negative_stock === 'boolean' ? document.negative_stock : false,
      });
    } // End Item Loop

    // Only the trusted checkout context can provide this callback. Run before
    // committing inventory, payments or the receipt, including resumed carts.
    if (context.reviewDiscounts) {
      const rejection = context.reviewDiscounts(discountLines);
      if (rejection) return rejection;
    }

    // Summing Totals (base on PHP-style item calculations)
    let sale_tot_amount = sumSaleLines(total_data, 'totalsales_Amount');
    if (context.counterCoupon) {
      const { code, expected } = context.counterCoupon;
      const CouponService = require('./coupon.service');
      const result = await new CouponService().validate(
        code,
        {
          branchId,
          customerId: data.customer_id,
          billTotal: sale_tot_amount,
          lines: couponLines,
        },
        licenseId
      );
      if (!result.valid || !(result.data?.discount > 0)) {
        const { MESSAGES } = require('../constants/coupon.constants');
        return {
          status: false,
          message: result.message || 'Review the coupon before completing the sale.',
          ...(result.message === MESSAGES.EXPIRED ? { couponIssue: 'expired' } : {}),
          ...([MESSAGES.NO_CUSTOMER, MESSAGES.WRONG_CUSTOMER].includes(result.message)
            ? { couponIssue: 'customer' }
            : {}),
        };
      }
      data.coupon_code = result.data.code;
      data.coupon_discount_value = result.data.discount;
      if (result.data.singleUseCoupon) context.singleUseCoupon = result.data.singleUseCoupon;
      if (!preview && result.data.discount !== expected)
        return {
          status: false,
          message: 'The cart or offer changed. Apply the coupon again before payment.',
        };
    } else if (context.quantityCoupon) {
      const { code, id: couponId, expected } = context.quantityCoupon;
      const CouponService = require('./coupon.service');
      const result = await new CouponService().validate(code, {
        branchId,
        customerId: data.customer_id,
        billTotal: sale_tot_amount,
        lines: couponLines,
      });
      if (
        !result.valid ||
        !result.data?.quantityRule ||
        String(result.data.couponId) !== couponId ||
        result.data.discount !== expected
      )
        return {
          status: false,
          message: 'The cart or offer changed. Apply the coupon again before payment.',
        };
      data.coupon_discount_value = result.data.discount;
      if (result.data.singleUseCoupon) context.singleUseCoupon = result.data.singleUseCoupon;
    }
    let sale_subtotal_amount = subtotal_data.reduce((acc, i) => acc + i.subtotal_amount, 0);
    let sale_discount_amount = discount_data.reduce((acc, i) => acc + i.discount_amount, 0);
    let sale_tax_amount = sumSaleLines(tax_data, 'tax_amount');
    let sale_company_amount = total_company_data.reduce((acc, i) => acc + i.company_amount, 0);

    // The legacy frontend also sends aggregate totals
    // (sales_total, sales_sub_total, tax, discount, sales_total_company_price).
    // To fully mirror PHP's behaviour and preserve precision, we treat those
    // payload values only as a **fallback** when our server-side sums are
    // missing/invalid, not as the primary source of truth.
    const parsePayloadNumber = (value) => {
      if (value === undefined || value === null) return null;
      const str = String(value).replace(/,/g, '').trim();
      if (!str) return null;
      const num = parseFloat(str);
      return Number.isFinite(num) ? num : null;
    };

    const preferServerValue = (serverValue, payloadRaw) => {
      const payloadNum = parsePayloadNumber(payloadRaw);
      if ((serverValue === null || !Number.isFinite(serverValue)) && payloadNum !== null) {
        return payloadNum;
      }
      return serverValue;
    };

    sale_tot_amount = preferServerValue(sale_tot_amount, data.sales_total);
    sale_subtotal_amount = preferServerValue(sale_subtotal_amount, data.sales_sub_total);
    sale_tax_amount = preferServerValue(sale_tax_amount, data.tax);
    sale_discount_amount = preferServerValue(
      sale_discount_amount,
      data.payment_descriptiondiscount ?? data.discount ?? data.discount_amount
    );
    sale_company_amount = preferServerValue(
      sale_company_amount,
      data.sales_total_company_price ?? data.sales_total_companyprice
    );

    // Date
    const dateInput = data.date || new Date();
    let mongo_date = new Date(dateInput);

    // Cancelled Items (Remaining in oldItemsData)
    if (id !== '' && Object.keys(oldItemsData).length > 0) {
      Object.keys(oldItemsData).forEach((remItemId) => {
        const remItem = oldItemsData[remItemId];
        changes_items.push({
          item_id: remItem.item_id,
          item_name: remItem.name,
          item_quantity: remItem.quantity,
          stock_quantity: require('../helpers/selling-units').stockQuantity(
            { unit_conversion: remItem.unit_conversion },
            remItem.quantity
          ),
          process: 'cancel',
          item_code: remItem.item_code,
          unit: remItem.unit,
          price: remItem.price,
          total: remItem.price * remItem.quantity,
        });
      });
    }

    if (changes_items.length > 0) {
      existing_changes.push({
        timestamp: mongo_date, // Node Date object
        items: changes_items,
      });
    }

    // Stop before numbering, stock, payment or sale writes. This internal
    // preview uses the exact checkout tax and header calculations above/below.
    // Price a new counter charge only on request. The save path independently
    // validates the quoted tax and never accepts preview permissions from input.
    const pricingCharges = preview && counter && data.charges !== undefined;
    if (
      counter &&
      Array.isArray(data.charges) &&
      data.charges.length &&
      counterBranch?.custom_charges_enable !== true &&
      data.charges.some((c) => c?.source !== 'parcel' && (!outlet || c?.source !== 'outlet'))
    ) {
      return { status: false, message: 'Additional charges are disabled for this branch.' };
    }
    const previewChargeTax = pricingCharges
      ? await require('./sale-charges').loadChargeTax(context)
      : undefined;
    const manualCharges = await normalizeSaleCharges(
      Array.isArray(data.charges)
        ? data.charges.filter((c) => c?.source !== 'parcel' && (!outlet || c?.source !== 'outlet'))
        : data.charges,
      (existingSale?.charges || []).filter((c) => c.source !== 'outlet'),
      context,
      previewChargeTax
    );
    data = {
      ...data,
      charges: require('./parcel-charge').withParcelCharge(
        manualCharges,
        data.dine_type ?? existingSale?.dine_type,
        itemsale
      ),
    };
    let loyalty;
    const reviewedPoints = !preview && context.counterPoints;
    let pointsOffer;
    if (preview && pointsPreview?.discover && counter && pointsPreview.canReadCustomer === true) {
      // Optional discovery must never reject a normal sale. It does not
      // change pricing, enable redemption or travel with the saved draft.
      if (pricingCustomer?.loyalty?.points > 0) {
        try {
          pointsOffer = await require('./loyalty-checkout').quotePoints(
            data,
            context,
            pricingCustomer,
            sale_tot_amount
          );
        } catch {
          // The loyalty programme is unavailable. Keep the sale usable.
        }
      }
    } else if ((preview && pointsPreview) || reviewedPoints) {
      if (counter && (reviewedPoints || pointsPreview.canReadCustomer === true)) {
        loyalty = await require('./loyalty-checkout').quotePoints(
          data,
          context,
          pricingCustomer,
          sale_tot_amount,
          reviewedPoints ? reviewedPoints.points : pointsPreview.points
        );
      }
      if (!loyalty || loyalty.insufficient)
        return {
          status: false,
          unavailableAdjustment: 'points',
          ...(loyalty?.insufficient ? { pointsAvailable: loyalty.balance } : {}),
          message: 'Check the customer balance and points before continuing.',
        };
      data.loyalty_redeem_points = loyalty.used ?? 0;
      data.loyalty_redeem_value = loyalty.discount ?? 0;
    }
    if (outlet) {
      const base = calculateSaleHeader(data, sale_tot_amount, {
        ...context,
        roundOff: false,
      }).finalSaleTotAmount;
      const automatic = billingOutlets.charge(
        outlet,
        sale_tot_amount > 0 ? Math.max(0, base * (1 - sale_tax_amount / sale_tot_amount)) : 0
      );
      data = {
        ...data,
        charges: [
          ...(Array.isArray(data.charges) ? data.charges : []).filter((c) => c.source !== 'outlet'),
          ...(automatic ? [automatic] : []),
        ],
      };
    }
    // All sales include charges, whether or not they use a billing outlet.
    const chargeTax = data.charges.reduce((sum, c) => sum + c.tax_amount, 0);
    context = {
      ...context,
      outletCharge: data.charges.reduce((sum, c) => sum + c.amount + c.tax_amount, 0),
    };
    sale_tax_amount += chargeTax;
    if (outlet) {
      if (data.outlet_expected_total !== undefined) {
        const expected = Number(data.outlet_expected_total);
        const payable = calculateSaleHeader(data, sale_tot_amount, context).salesTotalForDoc;
        if (!Number.isFinite(expected) || Math.abs(expected - payable) > 0.005)
          return {
            status: false,
            message:
              'The outlet total differs from the displayed bill. Review prices and charges before saving.',
          };
      }
    }
    if (reviewedPoints) {
      const header = calculateSaleHeader(data, sale_tot_amount, context);
      if (
        header.loyaltyRedeemPoints !== reviewedPoints.points ||
        header.loyaltyRedeemValue !== data.loyalty_expected_value ||
        header.salesTotalForDoc !== reviewedPoints.total
      )
        return {
          status: false,
          unavailableAdjustment: 'points',
          message: 'Check the customer balance and points before continuing.',
        };
    }
    if (context.counterCoupon) {
      const header = calculateSaleHeader(data, sale_tot_amount, context);
      if (
        header.couponDiscountValue !== data.coupon_discount_value ||
        (!preview && header.salesTotalForDoc !== context.counterCoupon.total)
      )
        return {
          status: false,
          message: 'The cart or offer changed. Apply the coupon again before payment.',
        };
    }
    const reviewedZero = counter && submittedPayload.zero_due_review !== undefined;
    const decisionPricing =
      preview ||
      reviewedQuote ||
      reviewedZero ||
      beforeCommit ||
      beforeStockCommit ||
      exchange ||
      prepareAllocated
        ? {
            header: calculateSaleHeader(data, sale_tot_amount, context),
            roundOff: context.roundOff === true,
            subtotal: sale_subtotal_amount,
            tax: sale_tax_amount,
            lineDiscount: sale_discount_amount,
            items: itemsale.map((item) => ({
              itemId: String(item.item_id),
              name: item.item_name,
              // Bind a counted unit change between review and settlement to the decision.
              ...(quoteCheckout || ((preview || exchange) && context.reviewDocumentUnits)
                ? { unit: item.item_unit }
                : {}),
              quantity: item.item_quantity,
              unitPrice: item.item_price,
              discountAmount: item.item_discount,
              discountPercent: item.item_discount_percentage,
              taxRate: item.tax,
              taxType: item.tax_type,
              taxAmount: item.tax_amount,
              total: item.total_amount,
            })),
          }
        : null;
    if (sourceReview) {
      const review = require('./quote-review');
      decisionPricing.charges = data.charges;
      if (
        !review.matches(sourceReview, decisionPricing) ||
        review.decision(decisionPricing) !== data.quote_decision ||
        itemsale.some(
          (line) =>
            line.unit_conversion?.factor !== 1 ||
            line.unit_conversion.unit !== line.unit_conversion.base_unit
        )
      )
        return {
          status: false,
          billRejected: true,
          data: amountReview,
          message: 'The quotation changed. Review it before continuing.',
        };
    }
    // A zero bill needs an explicit review even though there is no tender.
    // This is a price revision, never authorization for a discount. Recompute
    // it on submission before allocating a receipt number or reserving stock.
    if ((preview && counter && decisionPricing.header.salesTotalForDoc === 0) || reviewedZero) {
      const revision = require('node:crypto')
        .createHash('sha256')
        .update(
          JSON.stringify([
            licenseId,
            branchId,
            data.customer_id || '',
            decisionPricing,
            manualCharges,
          ])
        )
        .digest('hex');
      if (preview) decisionPricing.zeroDueReview = revision;
      else if (
        submittedPayload.zero_due_review !== revision ||
        submittedPayload.sales_total !== 0 ||
        decisionPricing.header.salesTotalForDoc !== 0
      ) {
        return { status: false, data: amountReview, message: 'Review the sale total again.' };
      }
    }
    if (pricingCharges) {
      decisionPricing.charges = manualCharges;
      if (Number(previewChargeTax?.rate) > 0 && Number.isFinite(Number(previewChargeTax.rate))) {
        decisionPricing.chargeOptions = {
          taxName: String(previewChargeTax.name || '').slice(0, 40),
          rate: Number(previewChargeTax.rate),
        };
      }
    }
    if (preview && counter && hasTip) {
      decisionPricing.tip = tipTender(
        data,
        decisionPricing.header.salesTotalForDoc,
        require('../utils/currency').counterPolicy(counterBranch).currencyDigits
      );
    }
    if (preview && context.reviewQuoteBuyer) decisionPricing.quoteBuyerName = data.customer_name;
    if (preview && pointsOffer) decisionPricing.pointsOffer = pointsOffer;
    if (preview && loyalty) decisionPricing.loyalty = loyalty;
    if (
      preview &&
      counter &&
      context.counterWalletPreview &&
      pricingCustomer?.balance > 0 &&
      decisionPricing.header.salesTotalForDoc > 0
    ) {
      // A product scan never queries the wallet ledger.
      decisionPricing.walletReview = true;
      if (context.counterWalletPreview === 'review') {
        decisionPricing.wallet = await require('../helpers/customer-wallet').counterWalletOffer(
          await BaseModel.getDb(),
          {
            license: licenseId,
            branchId,
            customer: pricingCustomer,
            currency: require('../utils/currency').counterPolicy(counterBranch),
            total: decisionPricing.header.salesTotalForDoc,
            onHold: (reason) => {
              decisionPricing.walletIssue = reason;
            },
          }
        );
      }
    }
    if (preview) return { status: true, data: decisionPricing };

    // Do not post a different debt than the one authorized under the customer claim.
    const invoiceHeader =
      context.invoiceBookingId &&
      (context.invoiceCreditTotal !== undefined || context.invoiceRounding)
        ? calculateSaleHeader(data, sale_tot_amount, context)
        : null;
    if (
      invoiceHeader &&
      ((context.invoiceCreditTotal !== undefined &&
        invoiceHeader.salesTotalForDoc !== context.invoiceCreditTotal) ||
        (context.invoiceRounding && invoiceHeader.roundOffForDoc !== context.invoiceRounding))
    )
      return { status: false, code: 'INVOICE_TOTAL', message: 'Review the invoice total.' };

    // Generate Sales ID if New.
    //
    // Allocated from the atomic per-branch counter rather than by reading the
    // last sale and adding one: two simultaneous saves used to both read the
    // same "last" and mint the same bill number, and the old parse also
    // assumed every prefix was three characters, which corrupted the sequence
    // for any shop with a custom prefix of another length.
    let prefixId = '';
    if (id === '') {
      const prefixValue = context.salesPrefix != null ? context.salesPrefix : 'S';
      // Readable scheme (SB1D1-000045) once this till has its branch and its
      // gateway-assigned device code; until then a till-tagged number that is
      // already collision-free. Either way, two tills can never clash.
      //
      // THE COUNTER AND THE FORMAT TOGETHER, through the one method the
      // customer's ordering page also uses. Taking the number here and
      // building it separately is how the two came to disagree about the
      // year: a shop that numbers by financial year would have had the year
      // on its online orders and not on its counter bills, sharing one
      // counter, and the till would have reissued numbers the new year had
      // already given out. See repositories/sale.repository generateSalesIdForBranch.
      prefixId = await salesRepository.generateSalesIdForBranch(branchId, {
        fallbackPrefix: prefixValue,
      });
    }

    const {
      extraDiscount,
      salesExtraDiscount,
      couponCode,
      couponDiscountValue,
      loyaltyRedeemPoints,
      loyaltyRedeemValue,
      finalSaleTotAmount,
      salesTotalForDoc,
      roundOffForDoc,
      itemsTotalForDoc,
    } = invoiceHeader || calculateSaleHeader(data, sale_tot_amount, context);
    if (
      context.singleUseCoupon?.includes(':') &&
      (couponDiscountValue !== data.coupon_discount_value || !couponCode)
    )
      return {
        status: false,
        message: 'Review the campaign minimum and other discounts before checkout.',
      };
    if (context.invoiceBookingId && context.invoicePayment) {
      const validation = require('./invoice-sync').paymentAmount(
        context.invoicePayment.amount,
        salesTotalForDoc
      );
      if (validation.error) return { status: false, message: validation.error };
    }

    if (quickDocument && salesTotalForDoc !== submittedPayload.sales_total)
      return {
        status: false,
        data: missingItemOutcome,
        message: 'Review the rounded bill total in checkout.',
      };

    const currency = require('../utils/currency');
    const currencyPolicy =
      counter || counterHold || context.exactParkedCash
        ? currency.counterPolicy(context.branchSettings)
        : currency.policy(context.branchSettings);
    // Use the same amount for cash change, shortfall and tender validation.
    // A tip paid separately leaves the payable and merchandise total unchanged.
    // An edit may omit either field. Resolve both once for the saved bill and tender.
    const tip = {
      tip_amount: data.tip_amount ?? existingSale?.tip_amount ?? 0,
      tip_in_total:
        data.tip_in_total === undefined ? existingSale?.tip_in_total : data.tip_in_total,
    };
    const {
      amount: tipAmount,
      collect: tipInTotal,
      due: effectiveDue,
    } = tipTender(tip, finalSaleTotAmount, currencyPolicy.currencyDigits);

    const cashTender = {};
    // Partial tender only proves the cash collected. Verify the whole bill
    // against the amount used for the credit claim before posting anything.
    if (context.reviewedCreditTotal !== undefined && context.reviewedCreditTotal !== effectiveDue)
      return { status: false, data: amountReview, message: 'Review the sale total again.' };
    let receivedMinor = context.cashReceivedMinor;
    if (
      receivedMinor === undefined &&
      context.counterCheckout &&
      process === 'Add' &&
      id === '' &&
      data.cash_received != null &&
      String(data.payment_mode).toLowerCase() === 'cash' &&
      Object.keys(data.multi_payment || {}).every((mode) => mode.toLowerCase() === 'cash') &&
      String(data.wallet_check) !== 'true' &&
      String(data.partial_check) !== 'true' &&
      String(data.unpaid) !== 'true' &&
      data.sale_method !== 'Table-Order'
    ) {
      try {
        receivedMinor = require('../utils/currency').toMinor(data.cash_received, currencyPolicy);
      } catch {
        return { status: false, message: 'Check the cash received amount.' };
      }
    }
    if (receivedMinor !== undefined) {
      const change = receivedMinor - Math.round(effectiveDue * currencyPolicy.factor);
      if (change < 0)
        return {
          status: false,
          message: 'Cash received is below the current sale total.',
          ...(amountReview && { data: amountReview }),
        };
      cashTender.cash_received = receivedMinor / currencyPolicy.factor;
      cashTender.change_due = change / currencyPolicy.factor;
    }

    // PHP-like helper functions for exact logic parity
    const isset = (value) => value !== undefined && value !== null;
    const empty = (value) => !value || (typeof value === 'string' && value.trim() === '');

    // Partial / payment status (PHP parity - exact match to salesInsertUpdate lines 544-579)
    let partialCheck = false;
    // A parked cart reserves inventory but has not taken a payment.
    let partialBalance = process === 'Hold' ? 0 : finalSaleTotAmount;
    let paymentStatus = 'Paid';
    let paymentPending = 0.0;

    // PHP line 547-552: Check if partial_check is 'true'
    if (isset(data.partial_check) && String(data.partial_check) === 'true') {
      // PHP line 548: $partialCheck = $data['partial_check']; (stores string 'true', not boolean)
      partialCheck = data.partial_check;
      // PHP line 549: $partialBalance = ($data['partial_check'] === 'true') ? (float) $data['partial_balance'] : 0.00;
      partialBalance =
        String(data.partial_check) === 'true' ? parseFloat(data.partial_balance || 0) : 0.0;
      // PHP line 550: $paymentStatus = ($process === 'Hold') ? 'Unpaid' : ($sale_tot_amount <= $data['partial_balance'] ? 'Paid' : 'Partialy Paid');
      paymentStatus =
        process === 'Hold'
          ? 'Unpaid'
          : effectiveDue <= parseFloat(data.partial_balance)
            ? 'Paid'
            : 'Partialy Paid';
      // PHP line 551: $paymentPending = ($process === 'Hold') ? 0.00 : ($sale_tot_amount <= $data['partial_balance'] ? 0.00 : $sale_tot_amount - (float) $data['partial_balance']);
      paymentPending =
        process === 'Hold'
          ? 0.0
          : effectiveDue <= parseFloat(data.partial_balance)
            ? 0.0
            : effectiveDue - parseFloat(data.partial_balance);
    }

    // PHP line 571-579: If unpaid toggle is set or payment_mode is empty, force Unpaid status
    if (!empty(data.unpaid) && String(data.unpaid) === 'true') {
      paymentStatus = 'Unpaid';
      paymentPending = effectiveDue;
    } else if (empty(data.payment_mode) || String(data.payment_mode).trim() === '') {
      paymentStatus = 'Unpaid';
      paymentPending = effectiveDue;
    }

    const revised =
      context.exactParkedCash && context.parkedCounts
        ? parkedCounts(existingSale, context.parkedCounts)
        : null;
    if (
      context.exactParkedCash &&
      ((context.parkedCounts && (!revised || revised.total !== salesTotalForDoc)) ||
        !plainCashHold(existingSale) ||
        paymentStatus !== 'Paid' ||
        currencyPolicy.currencyCode !== existingSale.currencyCode ||
        currencyPolicy.currencyDigits !== existingSale.currencyDigits ||
        itemsale.length !== existingSale.items.length ||
        itemsale.some((line, index) => {
          const saved = existingSale.items[index];
          const expected = revised?.lines[index];
          return (
            [
              'item_id',
              'item_name',
              'item_unit',
              'item_quantity',
              'unit_price',
              'total_amount',
              'tax',
              'track_inventory',
            ].some((field) => line[field] !== (expected?.[field] ?? saved[field])) ||
            line.line_id !== saved.line_id ||
            line.unit_conversion?.factor !== saved.unit_conversion.factor ||
            line.unit_conversion.base_unit !== saved.unit_conversion.base_unit
          );
        }))
    )
      return {
        status: false,
        message: 'Review the parked sale in Classic.',
        data: { code: 'hold_changed', stillParked: true },
      };

    // A hold revision protects the stored order, not the amount displayed
    // at the till. Single-method checkouts may have no split to validate.
    // Bind the displayed bill to the same recalculated total we will persist.
    if (id && submittedPayload.expected_hold_revision !== undefined && paymentStatus !== 'Unpaid') {
      const displayed = submittedPayload.sales_total;
      let previousMinor, currentMinor;
      try {
        currentMinor = currency.toMinor(salesTotalForDoc, currencyPolicy);
        if (typeof displayed === 'number' || typeof displayed === 'string') {
          previousMinor = currency.toMinor(displayed, currencyPolicy);
        }
      } catch {
        // An unreadable or out-of-range amount must be reviewed too.
      }
      if (previousMinor === undefined || previousMinor !== currentMinor) {
        return {
          status: false,
          message: 'Review the parked sale total before collecting payment.',
          data: {
            code: 'hold_changed',
            stillParked: true,
            amountChanged: true,
            previousMinor,
            currentMinor,
            digits: currencyPolicy.currencyDigits,
          },
        };
      }
    }

    // Derive paid_amount and balance so Mongoose pre-save hook preserves PHP semantics
    let paidAmount = 0;
    let balance = 0;

    if (partialCheck) {
      // In PHP partial sale, customer has paid partialBalance and pending = paymentPending
      paidAmount = partialBalance;
      balance = paymentPending;
    } else {
      if (paymentStatus === 'Paid') {
        paidAmount = finalSaleTotAmount;
        balance = 0;
      } else if (paymentStatus === 'Unpaid') {
        // The wallet settlement and invoice services read partial_balance as
        // money already collected. A fully unpaid sale has collected nothing.
        partialBalance = 0;
        paidAmount = 0;
        balance = finalSaleTotAmount;
      } else if (paymentStatus === 'Partialy Paid') {
        paidAmount = finalSaleTotAmount - paymentPending;
        balance = paymentPending;
      }
    }

    // KOT Logic
    // Preserve existing KOT status when editing
    let wasKotProceeded = data.was_kot_proceeded === true || data.was_kot_proceeded === 'true';
    if (!wasKotProceeded && existingSale && existingSale.was_kot_proceeded) {
      wasKotProceeded = existingSale.was_kot_proceeded;
    }

    let saleProcess = process;
    const saleMethod = data.sale_method || existingSale?.sale_method || 'Live-Order';

    /*
     * A TABLE ORDER IS UNPAID UNTIL SOMEBODY SETTLES IT - AND THEN IT IS PAID.
     *
     * A table order must read Unpaid however it arrives: the captain app sends
     * `payment_status: "cash"` and the QR page sends "Upi", both of which are
     * METHODS, and taking them for a status meant a bill could be closed
     * before anybody handed over money. That is why this override exists and
     * it stays.
     *
     * But it ran on EVERY write, including the one that takes the payment. The
     * till settles the bill with a PUT to the sale, processSale derives
     * 'Paid' from it a few lines above, and then this put the sale straight
     * back to Unpaid with paid_amount 0 and the whole total outstanding. Two
     * things followed, and the owner reported both:
     *
     *   "after payment table not cleared from active order ( KOT page )" -
     *   getTablesWithActiveOrders looks for sale_process KOT AND
     *   payment_status Unpaid, so a settled table stayed on the floor for
     *   ever. No amount of refreshing would clear it, because the money had
     *   been erased on the way in.
     *
     *   And the payment itself was discarded, which is the worse half.
     *
     * So the override no longer touches a write that is SETTLING the bill. A
     * status of Paid or Partialy Paid here is one this service derived from a
     * real payment on the payload, never a method name a handset sent.
     * sale_process stays KOT either way: it is still a table order, and
     * history and the reports that read it are unaffected.
     */
    /*
     * An EXISTING order only. A table order being taken for the first time
     * carries payment_mode 'Cash' from the till's own defaults long before
     * anybody has paid, so a create is always Unpaid - which is what the
     * override was written for and what its test pins.
     */
    const settlingTheBill =
      Boolean(existingSale) && (paymentStatus === 'Paid' || paymentStatus === 'Partialy Paid');
    if (settlingTheBill && (pendingCounterOrder || resumingParked) && !paymentBranch)
      return outletUnavailable;
    const deferredPayment = settlingTheBill && pendingCounterOrder && !resumingParked;
    if (
      deferredPayment &&
      !data.register_id &&
      paymentBranch?.cash_register_enable !== false &&
      (existingSale.cashregister_id || paymentBranch?.register?.length)
    ) {
      return {
        status: false,
        message: 'Open or resume a register at this outlet before taking payment.',
      };
    }
    if (saleMethod === 'Table-Order') {
      saleProcess = 'KOT';
      wasKotProceeded = true;
      if (!settlingTheBill) {
        paymentStatus = 'Unpaid';
        paymentPending = finalSaleTotAmount;
        paidAmount = 0;
        balance = finalSaleTotAmount;
      }
    } else if (data.sale_process === 'KOT') {
      saleProcess = 'KOT';
    } else if (existingSale && existingSale.sale_process === 'KOT' && !data.sale_process) {
      // Preserve existing KOT status if not explicitly changed
      saleProcess = 'KOT';
    }

    let walletPlan;
    const preservingWallet = existingSale?.wallet_amount > 0;
    if (preservingWallet || (String(data.wallet_check) === 'true' && process !== 'Hold')) {
      if (
        (preservingWallet || partialCheck) &&
        process !== 'Hold' &&
        paymentStatus !== 'Unpaid' &&
        (!id || existingSale)
      ) {
        walletPlan = await require('../helpers/customer-wallet').checkoutWallet(
          await BaseModel.getDb(),
          {
            license: licenseId,
            branchId,
            customerId: data.customer_id,
            displayed: data.customer_current_balance,
            currency: currencyPolicy,
            sale: existingSale,
            total: finalSaleTotAmount,
            paid: partialBalance,
          }
        );
      }
      if (!walletPlan)
        return {
          status: false,
          data: missingItemOutcome,
          code: 'WALLET_REVIEW_REQUIRED',
          message: 'Check the wallet balance and currency before continuing.',
        };
    }

    const reviewedWallet = data.counter_wallet !== undefined;
    if (reviewedWallet) {
      const reviewed = data.counter_wallet;
      const tender = data.multi_payment;
      const remaining =
        walletPlan &&
        currency.fromMinor(
          currency.toMinor(effectiveDue, currencyPolicy) -
            currency.toMinor(walletPlan.amount, currencyPolicy),
          currencyPolicy
        );
      if (
        !counter ||
        !context.reviewCounterWallet ||
        !walletPlan ||
        !reviewed ||
        effectiveDue !== data.sales_total ||
        effectiveDue !== data.partial_balance ||
        paymentStatus !== 'Paid' ||
        reviewed.currency !== currencyPolicy.currencyCode ||
        reviewed.digits !== currencyPolicy.currencyDigits ||
        reviewed.amount !== walletPlan.amount ||
        reviewed.remaining !== remaining ||
        reviewed.available !== data.customer_current_balance ||
        (data.cash_received !== undefined &&
          (!remaining ||
            !Number.isFinite(data.cash_received) ||
            receivedMinor !== undefined ||
            data.sale_method === 'Table-Order')) ||
        !tender ||
        tender.Wallet !== walletPlan.amount ||
        Object.keys(tender).length !== (remaining ? 2 : 1) ||
        (remaining && tender.Cash !== remaining) ||
        data.payment_mode !== (remaining ? 'Wallet, Cash' : 'Wallet')
      ) {
        return {
          status: false,
          data: amountReview,
          message: 'Review the wallet and cash amounts again.',
        };
      }
    }

    if (quickDocument && (paymentStatus !== 'Paid' || paidAmount !== submittedPayload.sales_total))
      return { status: false, data: missingItemOutcome, message: 'Review payment in checkout.' };

    if (
      counter &&
      !preview &&
      counterBranch?.cash_register_enable !== false &&
      counterBranch?.register?.length &&
      !data.register_id &&
      (paymentStatus === 'Paid' || paymentStatus === 'Partialy Paid')
    ) {
      return {
        status: false,
        accessRejected: true,
        data: { code: 'register_unavailable' },
        message: 'Open or resume a register at this outlet before taking payment.',
      };
    }

    // A full payment must cover the server-calculated bill, including tax;
    // an explicit partial tender must cover the amount being recorded as paid.
    // Wallet flows have separate ledger semantics. Never silently
    // increase a submitted tender or rewrite an already collected payment.
    if (
      (paymentStatus === 'Paid' || paymentStatus === 'Partialy Paid') &&
      (reviewedWallet || (data.wallet_check !== true && data.wallet_check !== 'true')) &&
      data.multi_payment &&
      typeof data.multi_payment === 'object' &&
      Object.keys(data.multi_payment).length > 0
    ) {
      const amounts = Array.isArray(data.multi_payment)
        ? data.multi_payment.map((payment) => payment?.amount)
        : Object.values(data.multi_payment);
      const invalid = amounts.some(
        (amount) =>
          (typeof amount !== 'number' && typeof amount !== 'string') ||
          String(amount).trim() === '' ||
          !Number.isFinite(Number(amount)) ||
          Number(amount) < 0
      );
      const tenderMinor = amounts.reduce(
        (sum, amount) => sum + Math.round(Number(amount) * currencyPolicy.factor),
        0
      );
      const expectedTender = partialCheck ? partialBalance : effectiveDue;
      const dueMinor = Math.round(expectedTender * currencyPolicy.factor);
      if (invalid || !Number.isSafeInteger(tenderMinor) || tenderMinor !== dueMinor) {
        return {
          status: false,
          // This validation precedes every sale, stock and payment write. The
          // desktop may release this request from uncertain-submit recovery.
          data:
            amountReview ||
            (id === '' && typeof data.idempotencyKey === 'string'
              ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
              : null),
          message: `Payment total does not match the ${partialCheck ? 'payment amount' : 'bill total'} (${expectedTender.toFixed(currencyPolicy.currencyDigits)}). Review the payment amount before saving.`,
        };
      }

      // A counter split posts net amounts. After validating the entire
      // allocation, calculate change against its cash part alone. Never
      // substitute the gross notes received into a register or stock entry.
      if (
        counter &&
        paymentStatus === 'Paid' &&
        (!partialCheck || reviewedWallet) &&
        receivedMinor === undefined &&
        data.cash_received != null &&
        data.sale_method !== 'Table-Order' &&
        !Array.isArray(data.multi_payment) &&
        amounts.length > 1 &&
        Object.hasOwn(data.multi_payment, 'Cash')
      ) {
        const cash = Number(data.multi_payment.Cash);
        const cashMinor = Math.round(cash * currencyPolicy.factor);
        const cashKeys = Object.keys(data.multi_payment).filter(
          (method) => method.trim().toLowerCase() === 'cash'
        );
        const received = data.cash_received;
        let grossMinor;
        try {
          grossMinor = currency.toMinor(received, currencyPolicy);
        } catch {
          grossMinor = null;
        }
        if (
          cashKeys.length !== 1 ||
          cashMinor <= 0 ||
          cashMinor / currencyPolicy.factor !== cash ||
          !['number', 'string'].includes(typeof received) ||
          grossMinor === null ||
          grossMinor / currencyPolicy.factor !== Number(received) ||
          grossMinor < cashMinor
        )
          return {
            status: false,
            message: 'Check the cash received for this split payment.',
            ...(amountReview && { data: amountReview }),
          };
        cashTender.cash_received = grossMinor / currencyPolicy.factor;
        cashTender.change_due = (grossMinor - cashMinor) / currencyPolicy.factor;
      }
    }

    // Customer
    // In Node we don't fetch and store full customer object redundantly usually, but PHP does.
    // We will stick to schema which has separate fields for customer_*
    const customer = pricingCustomer;

    const restaurantTime = require('../helpers/restaurant-sale-time')(
      existingSale,
      paymentStatus,
      new Date()
    );
    if (restaurantTime.date) mongo_date = new Date(restaurantTime.date);

    // Insert block: mirror PHP $insertData field order as closely as possible.
    const insertData = {
      // PHP: branch_id, branch_name, printing_address, sales_id, wallet_amount,
      // created_date, created_by, created_by_id, license
      branch_id: branchId,
      branch_name: context.branchName || '',
      printing_address: context.printingAddress || '',
      sales_id: prefixId,
      billing_transaction_id: data.billing_transaction_id || undefined,
      wallet_amount: walletPlan?.amount ?? 0,
      created_date: mongo_date,
      // PHP stores username/email in created_by; mirror that while
      // keeping the ObjectId in created_by_id for internal usage.
      created_by: userName,
      created_by_id: userId,
      license: licenseId,

      // Node-only field (not present in PHP) appended after core PHP keys
      // branch field intentionally omitted to keep collection shape PHP-identical
    };

    // Top-level GST flag mirrors PHP: 'enable' when branch GST is on
    const gstFlag = context.branchSettings?.indian_gst === 'gst_on' ? 'enable' : 'disable';

    // Country sort: prefer incoming payload; otherwise, derive from branch
    // settings (sortname or country name) to mirror PHP behaviour.
    const normalizeCountrySort = (sortRaw, countryRaw) => {
      const direct = (sortRaw ?? '').toString().trim();
      if (direct) {
        return direct.toUpperCase();
      }

      const country = (countryRaw ?? '').toString().trim();
      if (!country) return '';

      const key = country.toLowerCase();
      const map = {
        india: 'IN',
        'united states': 'US',
        'united states of america': 'US',
        'united kingdom': 'GB',
        uae: 'AE',
        'united arab emirates': 'AE',
      };

      if (map[key]) {
        return map[key];
      }

      // Generic fallback: first two letters uppercased (e.g. "India" -> "IN").
      // Generic fallback: first two letters uppercased (e.g. "India" -> "IN").
      return key.length >= 2 ? key.substring(0, 2).toUpperCase() : key.toUpperCase();
    };

    const incomingCountrySort = (data.country_sort ?? '').toString().trim();
    const finalCountrySort = incomingCountrySort
      ? incomingCountrySort.toUpperCase()
      : normalizeCountrySort(
          context.branchSettings?.sortname,
          context.branchSettings?.country || data.customer_country
        );

    // Update block: mirror PHP $updateData field order and contents as much as possible.
    const updateData = {
      // Core PHP ordering
      ...(id && walletPlan ? { wallet_amount: walletPlan.amount } : {}),
      date: mongo_date,
      sale_process: saleProcess,
      ...restaurantTime,
      // Only the server's KOT path enrolls kitchen work; caller flags are ignored.
      floor_lifecycle:
        existingSale?.floor_lifecycle === true ||
        (!existingSale && saleProcess === 'KOT') ||
        (existingSale?.sale_process === 'KOT' && existingSale.payment_status !== 'Paid'),
      kitchen_required:
        existingSale?.kitchen_required === true ||
        (!existingSale && saleProcess === 'KOT') ||
        (existingSale?.sale_process === 'KOT' && existingSale.payment_status !== 'Paid'),
      user_id: String(userId),
      user_name: userName,
      category_id: customer ? customer.category_id : '',
      category_name: customer ? customer.category_name : '',
      referrer_id: customer ? customer.referrer_id : '',
      referrer_name: customer ? customer.referrer_name : '',
      customer_id: data.customer_id ? new ObjectId(data.customer_id) : null,
      customer_name: (data.customer_name || '').trim(),
      customer_creation_pending:
        customerPlan?.pending === true ||
        (existingSale?.customer_creation_pending === true &&
          String(existingSale.customer_id) === String(data.customer_id)),
      customer_address: (data.customer_address || '').trim(),
      customer_phone: (data.customer_phone || '').trim(),
      ...(outlet
        ? {
            outlet_id: outlet.id,
            outlet_snapshot: {
              id: outlet.id,
              name: outlet.name,
              markup_percent: outlet.markup_percent,
              service_percent: outlet.service_percent,
              service_tax_percent: outlet.service_tax_percent,
              prices: outlet.prices,
            },
            room_reference: String(data.room_reference ?? existingSale?.room_reference ?? '')
              .trim()
              .slice(0, 80),
          }
        : {}),
      customer_email: (data.customer_email || '').trim(),
      customer_state: saleCustomerState,
      place_of_supply: salePlaceOfSupply,
      customer_country: (data.customer_country || '').trim(),
      country_sort: finalCountrySort,
      customer_gst_type: (data.customer_gst_type || '').trim(),
      customer_gst_number: (data.customer_gst_number || '').trim(),
      partial_check: partialCheck,
      partial_balance: partialBalance,
      payment_status: paymentStatus,
      payment_pending: paymentPending,
      ...cashTender,
      payment_mode: (data.payment_mode || '').trim(),
      sales_description: (data.sales_description || '').trim(),
      payment_description: (data.payment_description || '').trim(),
      discount_description: (data.discount_description || '').trim(),
      // Use full precision values to mirror PHP's stored doubles
      total: salesTotalForDoc,
      sales_total: salesTotalForDoc,
      sales_round_off: roundOffForDoc,
      round_off: roundOffForDoc,
      subtotal: sale_subtotal_amount,
      sales_sub_total: sale_subtotal_amount,
      items_total: itemsTotalForDoc, // Mirrors PHP items_total
      items_return_total: 0.0,
      return_round_off: 0.0,
      items_subtotal: sale_subtotal_amount,
      items_return_subtotal: 0.0,
      total_companyprice: sale_company_amount,
      tax: sale_tax_amount,
      gst: gstFlag,
      return_tax: 0.0,
      discount: sale_discount_amount,
      return_discount: 0.0,
      updated_date: mongo_date,
      // PHP stores username/email in updated_by; mirror that while
      // keeping the ObjectId in updated_by_id.
      updated_by: userName,
      updated_by_id: userId,
      number_of_items: itemsale.length,
      items: itemsale,
      changes: existing_changes,
      items_return: [],
      cashregister_id: data.register_id || '',
      license: licenseId,
      currencyCode: currencyPolicy.currencyCode,
      currencyDigits: currencyPolicy.currencyDigits,
      sale_extra_discount: round2(salesExtraDiscount, currencyPolicy.currencyDigits),
      extra_discount_type: data.extra_discount_type,
      extra_discount: extraDiscount,
      loyalty_redeem_points: loyaltyRedeemPoints,
      loyalty_redeem_value: loyaltyRedeemValue,
      coupon_code: couponCode,
      coupon_discount_value: couponDiscountValue,
      // Only collected tips enter the drawer. Both modes stay outside sales and tax.
      tip_amount: tipAmount,
      tip_in_total: tipInTotal,
      // A sale born from a quote remembers its origin and whether the
      // quoted prices were honoured (QUOTED_PRICE_ON_CONVERT_DESIGN).
      // Presence-gated on create; an edit that does not resend them keeps
      // the recorded lineage, same rule as the tip fields above.
      ...(data.source_quote_id && ObjectId.isValid(String(data.source_quote_id))
        ? { source_quote_id: new ObjectId(String(data.source_quote_id)) }
        : existingSale?.source_quote_id
          ? { source_quote_id: existingSale.source_quote_id }
          : {}),
      ...(id === '' && data.source_quote_id && data.quote_price_honoured !== undefined
        ? { quote_price_honoured: String(data.quote_price_honoured) === 'true' }
        : existingSale?.quote_price_honoured !== undefined
          ? { quote_price_honoured: existingSale.quote_price_honoured }
          : {}),
      // A sale recorded from an INVOICE (INVOICING_MODULE_DESIGN) remembers
      // it the same way; services/invoice-sync mirrors this sale's payment
      // state onto that invoice after every save. Same presence rule.
      ...(data.source_invoice_id && ObjectId.isValid(String(data.source_invoice_id))
        ? { source_invoice_id: new ObjectId(String(data.source_invoice_id)) }
        : existingSale?.source_invoice_id
          ? { source_invoice_id: existingSale.source_invoice_id }
          : {}),
      // The same normalized charges used in checkout and payment validation.
      charges: data.charges,

      /*
       * The channel this sale came through.
       *
       * `saleMethod` above is the legacy word, and for most callers it is
       * still the only thing sent: a captain's app sends `Table-Order`, the
       * till sends nothing and defaults to `Live-Order`. describeSale reads
       * that language, records the three modern fields, and writes
       * `sale_method` back in step so the two readers cannot disagree.
       *
       * A caller that knows better - an aggregator integration - sends
       * `channel` and `channel_partner`, and those win.
       */
      ...salesChannels.describeSale({
        channel: data.channel,
        partner: data.channel_partner,
        fulfilment: data.fulfilment || data.dine_type,
        sale_method: saleMethod,
      }),
      was_kot_proceeded: wasKotProceeded,
      // Cash register / multi-payment mirrors.
      // cashregister_id is set above; it was written twice in this one object
      // literal, with the same value both times, so the duplicate changed
      // nothing and has been removed rather than reconciled.
      multi_payment:
        Array.isArray(data.multi_payment) ||
        (data.multi_payment && typeof data.multi_payment === 'object')
          ? data.multi_payment
          : [],
      // Dine/table metadata mirrors - preserve existing values for Edit
      table_id:
        data.table_id !== undefined && data.table_id !== null
          ? data.table_id
          : existingSale?.table_id || '',
      table_number:
        data.table_number !== undefined && data.table_number !== null
          ? String(data.table_number).trim()
          : existingSale?.table_number || '',
      dine_type:
        data.dine_type !== undefined && data.dine_type !== null
          ? String(data.dine_type).trim()
          : existingSale?.dine_type || 'Dine-in',
      person_count:
        data.person_count !== undefined && data.person_count !== null
          ? data.person_count
          : (existingSale?.person_count ?? ''),
      denomination_values: data.denomination_values ?? (existingSale?.denomination_values || []),
    };

    updateData.receipt_quote = require('../helpers/receipt-quote').select(
      context.branchSettings?.receipt_designs?.quoteFooter,
      existingSale?.sales_id || prefixId,
      existingSale ? (existingSale.receipt_quote ?? null) : undefined
    );

    if (preparePaidEdit) return { status: true, data: updateData };
    // Only the authenticated retail counter owns this attribution. Keep retries,
    // ordinary bill edits and restaurant orders independent of today's roster.
    if (
      context.salesTeamCounter &&
      saleProcess !== 'KOT' &&
      (!existingSale || existingSale.sale_process === 'Hold')
    ) {
      if (context.branchSettings?.sales_team_enable === true) {
        try {
          updateData.salesperson_credit = await require('./sales-team').credit(
            await BaseModel.getDb(),
            context,
            data.salesperson_code,
            existingSale,
            saleProcess === 'Hold'
          );
        } catch (error) {
          // Roster validation precedes the sale write. Only an explicit selection
          // refusal can release the parked cash journal, never a failed read.
          if (context.exactParkedCash && error.status === 400) {
            return {
              status: false,
              message: error.message,
              data: {
                code: 'hold_changed',
                issue: 'seller',
                stillParked: true,
                submission_outcome: 'not_saved',
              },
            };
          }
          return {
            status: false,
            message: error.status ? error.message : 'Could not verify the salesperson.',
            data: { submission_outcome: 'not_saved', request_id: data.idempotencyKey },
          };
        }
      } else if (existingSale?.salesperson_credit) updateData.salesperson_credit = null;
    }
    if (
      context.exactParkedCash &&
      updateData.salesperson_credit?.id !== existingSale.salesperson_credit?.id
    )
      return {
        status: false,
        message: 'Review the salesperson in Classic.',
        data: {
          code: 'hold_changed',
          issue: 'seller',
          stillParked: true,
          submission_outcome: 'not_saved',
        },
      };
    let finalSaleData = id === '' ? { ...insertData, ...updateData } : updateData;
    if (
      id === '' &&
      process !== 'Hold' &&
      context.singleUseCoupon &&
      couponCode &&
      couponDiscountValue > 0
    )
      finalSaleData.single_use_coupon = context.singleUseCoupon;
    // Server-issued invoices have one sale identity across operators and retries.
    if (id === '' && context.invoiceBookingId) {
      finalSaleData._id = new ObjectId(String(context.invoiceBookingId));
      if (context.invoiceSeller) {
        finalSaleData.salesperson_credit = {
          ...context.invoiceSeller,
          at: new Date(),
          cashier: context.userName,
        };
      }
    }
    if (extensionStock) {
      if (paymentStatus !== 'Paid')
        return { status: false, message: 'Allocated quantities require a completed payment.' };
      await require('./extension-stock-allocations').validateSaleGrant(stockGrant, context, items);
      finalSaleData._id = extensionStock.saleId;
      finalSaleData.extension_stock_operation = extensionStock.stockOperationId;
      finalSaleData.extension_id = extensionStock.extensionId;
    }
    if (finalSaleData.kitchen_required) {
      finalSaleData.kitchen_closed = !require('../helpers/kitchen-rounds')
        .rounds({
          ...(existingSale?.toObject ? existingSale.toObject() : existingSale),
          ...finalSaleData,
        })
        .some((round) => round.items.some((item) => item.remaining > 0));
    }

    let submissionDb = null;
    if (id === '' && data.idempotencyKey) {
      submissionDb = await BaseModel.getDb();
      const existing = await require('./desktop-submission').prepare(
        submissionDb,
        { branchId, license: licenseId },
        String(userId || ''),
        extensionSubmission || submittedPayload,
        finalSaleData
      );
      if (existing) return await savedAnswer(existing._id, existing.sales_id, true);
    }

    let seatingAttempt = null;
    let seatingDb = null;
    const useSeating =
      context.seatingProtocol === true &&
      id === '' &&
      process !== 'Hold' &&
      context.branchSettings?.table_options === true &&
      finalSaleData.table_number;
    if (useSeating) {
      seatingDb = await BaseModel.getDb();
      const existing = await require('./desktop-seating').lookup(
        seatingDb,
        { branchId, license: licenseId },
        { actor: String(userId || ''), request_id: data.idempotencyKey, payload: data }
      );
      if (existing) return await savedAnswer(existing._id, existing.sales_id, true);
    }

    // Re-read after pricing, then check and group the same stock snapshot.
    // The conditional deduction below remains the authority for concurrent tills.
    const stockRequests = new Map();
    if (id === '' && !extensionStock && !quickDocument) {
      const insufficientItems = [];
      const catalogItems = quickLines
        ? items.filter((item) => !quickLines.has(item.item_id))
        : items;
      const stock =
        catalogItems.length > 1
          ? await itemRepository.findStockForSale(catalogItems.map((item) => item.item_id))
          : null;
      for (const item of catalogItems) {
        const doc = stock
          ? stock.get(item.item_id)
          : await itemRepository.findItemById(item.item_id, { stockOnly: true });
        if (!doc)
          return {
            status: false,
            stockRejected: true,
            data: missingItemOutcome,
            message: ERROR_MESSAGES.ITEM_REMOVED,
          };
        const qty = require('../helpers/selling-units').stockQuantity(
          itemsale.find((line) => orderLine.key(line) === orderLine.key(item)),
          item.item_quantity
        );
        if (doc.track_inventory && !doc.negative_stock && doc.available_quantity < qty) {
          insufficientItems.push({
            item_id: String(doc._id),
            item_quantity: doc.available_quantity,
          });
        }
        const isTracked = doc.track_inventory === true || doc.track_inventory === 'true';
        if (!isTracked || doc.negative_stock === true) continue;
        const key = String(doc._id);
        const request = stockRequests.get(key) || { itemId: doc._id, quantity: 0, itemName: '' };
        request.quantity = stockBalance(request.quantity, qty);
        request.itemName = request.itemName || item.item_name || doc.name || '';
        stockRequests.set(key, request);
      }

      if (insufficientItems.length > 0) {
        return {
          status: false,
          stockRejected: true,
          data: insufficientItems,
          message: 'Your sales item quantity is mismatched.',
        };
      }
    }

    if (
      quickLines &&
      !(await require('./counter-quick-lines').persist(
        itemRepository,
        { branchId, licenseId, userId, userName: context.userName },
        quickLines
      ))
    )
      return { status: false, data: missingItemOutcome, message: 'Check Quick sale items.' };

    // Reserve tracked stock atomically before creating the sale. A normal
    // read-then-update allows two counters to sell the same final quantity.
    const assistPosting =
      id === '' &&
      (!!exchange || /^assist-(cash|hold)-[a-f0-9]{24}$/.test(data.billing_transaction_id || ''));
    if (assistPosting) finalSaleData.assist_posting_pending = true;
    let postingIncomplete = false;
    const missingMovements = [];
    const stockReservations = new Map();
    const releaseReservations = async () => {
      let complete = true;
      // A failure on one item must never strand the remaining reservations.
      for (const reservation of stockReservations.values()) {
        try {
          const restored = await itemRepository.restoreReservation(
            reservation.itemId,
            reservation.quantity
          );
          if (!restored) complete = false;
        } catch (error) {
          complete = false;
          console.error('Stock release failed', reservation.itemId, error);
        }
      }
      return complete;
    };
    if (id === '' && finalSaleData.source_quote_id) {
      quoteClaim = await require('./quote-checkout').reserve(
        await BaseModel.getDb(),
        { branch_id: branchId, license: licenseId },
        finalSaleData.source_quote_id,
        sourceReview && { revision: data.source_quote_revision, zone: context.quoteAccess.zone },
        classicQuoteUnits,
        currencyPolicy
      );
      if (!quoteClaim)
        return {
          status: false,
          ...(sourceReview && { data: missingItemOutcome }),
          message: 'The quotation changed. Review it before continuing.',
        };
    }
    if (id === '' && !extensionStock) {
      for (const request of stockRequests.values()) {
        let reserved;
        let uncertain = false;
        try {
          reserved = await itemRepository.deductStockIfAvailable(
            request.itemId,
            request.quantity,
            ...(assistPosting
              ? [
                  {
                    license: licenseId,
                    branch_id: branchId,
                    reservationId: creditReservation?.owner,
                  },
                ]
              : [])
          );
        } catch (error) {
          // Only earlier deductions are known to have succeeded.
          uncertain = true;
          console.error('Stock reservation failed', request.itemId, error);
        }
        if (!reserved) {
          if (!(await releaseReservations())) uncertain = true;
          if (uncertain)
            return {
              status: false,
              stockUncertain: true,
              message:
                'Stock reservation could not be verified. Check inventory and Sales History before retrying.',
            };
          const latest = await itemRepository.findItemById(request.itemId);
          return {
            status: false,
            stockRejected: true,
            data: [
              {
                item_id: String(request.itemId),
                item_name: request.itemName,
                requested_quantity: request.quantity,
                item_quantity: Number(latest?.available_quantity || 0),
              },
            ],
            message:
              'Stock changed at another billing counter. Please refresh the item and try again.',
          };
        }
        stockReservations.set(String(request.itemId), {
          itemId: request.itemId,
          quantity: request.quantity,
          // Log the identity at deduction time. A later edit or deletion must
          // not change the movement. Lost-reply proofs only provide a balance.
          movementItem:
            String(reserved._id) === String(request.itemId) &&
            (reserved.track_inventory === true || reserved.track_inventory === 'true')
              ? { _id: reserved._id, track_inventory: true, barcode_id: reserved.barcode_id }
              : null,
          opening: stockBalance(reserved.available_quantity, request.quantity),
          closing: Number(reserved.available_quantity),
        });
      }
    }

    // --- DB OPERATIONS ---
    // Internal provider preparation: pricing, allocation and submission identity
    // have been validated. Return the exact core document before any sale write.
    // The payment coordinator persists it before asking a terminal to charge.
    if (prepareAllocated) return { status: true, data: decisionPricing, document: finalSaleData };
    const parking = process === 'Hold' && data.billing_transaction_id?.startsWith('assist-hold-');
    const registerEntry = {
      date: mongo_date,
      // Drawer reconciliation compares the actual tender with the register
      // posting. Merchandise revenue excludes tips, even when collected here.
      register_amount:
        paymentStatus === 'Partialy Paid'
          ? paidAmount
          : paymentStatus === 'Paid' && tipInTotal
            ? round2(effectiveDue, currencyPolicy.currencyDigits)
            : salesTotalForDoc,
      // Preserve the cash posting for drawer reconciliation. The unpaid
      // remainder of a partial sale belongs in sales, never in cash.
      ...(paymentStatus === 'Partialy Paid' && paymentPending > 0
        ? { register_pending: round2(paymentPending, currencyPolicy.currencyDigits) }
        : {}),
      register_discount: parseFloat(sale_discount_amount),
      register_tax: parseFloat(sale_tax_amount),
      registerItems_return_total: 0,
      register_paymentmode:
        paymentStatus === 'Unpaid' || process === 'Hold' ? 'Pending' : data.payment_mode,
      multi_payment:
        paymentStatus === 'Unpaid' || process === 'Hold' ? [] : data.multi_payment || [],
    };
    let checkout;
    let result;
    if (id === '') {
      if (assistPosting && verifyAssistCheckout) {
        let credit;
        try {
          credit = await verifyAssistCheckout();
        } catch {
          // A failed authorization check must also release verified reservations.
        }
        if (credit?.blocked !== false) {
          if (!(await releaseReservations()))
            return {
              status: false,
              stockUncertain: true,
              message:
                'Stock release could not be verified. Check inventory and Sales History before retrying.',
            };
          if (credit?.blocked) return { status: false, creditRejected: credit };
          return {
            status: false,
            accessRejected: true,
            message:
              'Checkout access could not be verified. Review customer credit access before retrying.',
          };
        }
      }
      // ADD: create a new Sale document so that the pre-save hook can
      // normalize the payload into a PHP-style 1:1 document.
      try {
        // A core payment coordinator may fence the final write against a
        // concurrently rejected/cancelled submission. This internal callback
        // is unavailable to request JSON and requires a validated stock grant.
        if (beforeStockCommit)
          finalSaleData = await beforeStockCommit(decisionPricing, finalSaleData);
        if (beforeCommit) {
          const proof = await beforeCommit(decisionPricing);
          finalSaleData.business_decision_receipt =
            require('./business-decision-receipt').decisionReceipt(
              proof,
              { ...context, businessDecisionDeviceId: decisionContext.businessDecisionDeviceId },
              data.billing_transaction_id,
              decisionPricing
            );
        }
        // Bind seating only after stock and approval checks pass. A rejected
        // pre-commit request must not leave a bound table with no order.
        if (useSeating) {
          seatingAttempt = await require('./desktop-seating').prepare(
            seatingDb,
            { branchId, license: licenseId },
            { actor: String(userId || ''), request_id: data.idempotencyKey, payload: data },
            finalSaleData
          );
          if (seatingAttempt?.existing) {
            for (const reservation of stockReservations.values())
              await itemRepository.updateStock(reservation.itemId, reservation.quantity);
            return await savedAnswer(
              seatingAttempt.existing._id,
              seatingAttempt.existing.sales_id,
              true
            );
          }
        }
        // If the unique bill-number index catches a one-in-a-million clash,
        // take the next number and retry rather than fail the sale.
        // Save the exact debits before handing the bill to the repository.
        // A recovered attempt and the original insert must never both proceed.
        let beforeInsert;
        if (assistPosting && creditReservation && stockReservations.size) {
          const plan = Array.from(stockReservations.values(), ({ itemId, quantity }) => ({
            itemId,
            quantity,
          }));
          try {
            if (!(await creditReservation.record(plan)))
              return { status: false, reservationInterrupted: true };
          } catch {
            return { status: false, reservationInterrupted: true };
          }
          beforeInsert = creditReservation.beginInsert;
        }
        if (
          exchange &&
          (quoteClaim ||
            parking ||
            !data.register_id ||
            !exchange.verify(decisionPricing, finalSaleData))
        )
          throw Object.assign(Error('Exchange changed before payment.'), { registerChanged: true });
        let reservedSaleId = exchange?.replacement ?? quoteClaim?.saleId;
        if (data.register_id && !parking) {
          reservedSaleId ??= finalSaleData._id || new ObjectId();
          checkout = await registerRepository.reserveCheckout({
            registerId: data.register_id,
            branchId,
            licenseId,
            userId,
            deviceId: context.deviceId,
            sale: reservedSaleId,
            entry: registerEntry,
          });
          if (!checkout)
            throw Object.assign(new Error('Register changed before payment.'), {
              registerChanged: true,
            });
        }
        if (context.pointsClaim && finalSaleData.loyalty_redeem_points > 0) {
          reservedSaleId ??= finalSaleData._id || new ObjectId();
          const owned = await context.pointsClaim
            .bind(reservedSaleId, finalSaleData)
            .catch(() => false);
          if (!owned)
            throw Object.assign(new Error('Review customer points before payment.'), {
              pointsRejected: true,
            });
        }
        const exchangeOrigin = exchange && (await exchange.bind());
        if (exchange && !exchangeOrigin)
          throw Object.assign(Error('Review both receipts before continuing.'), {
            reservationInterrupted: true,
          });
        if (quoteClaim) preserveQuote = true;
        result = await salesRepository.createSaleUnique(
          finalSaleData,
          async () => {
            return salesRepository.generateSalesIdForBranch(branchId, {
              fallbackPrefix: context.salesPrefix ?? 'S',
              reseed: true,
            });
          },
          { beforeInsert, reservedSaleId, ...(exchangeOrigin ? { exchangeOrigin } : {}) }
        );
        if (quoteClaim) {
          // A failed stamp after a successful insert cannot undo a sale.
          await quoteClaim.finish().catch(() => {
            console.warn('Quotation conversion pending reconciliation.');
          });
        }
      } catch (error) {
        const insertRefused =
          error.code === 11000 ||
          error.code === 121 ||
          error.name === 'ValidationError' ||
          error.pointsRejected ||
          error.reservationInterrupted;
        if (quoteClaim && insertRefused) preserveQuote = false;
        if (quoteClaim && preserveQuote && !checkout) {
          return {
            status: false,
            stockUncertain: true,
            message: 'Check Sales History and the register before retrying this payment.',
          };
        }
        if (insertRefused) context.pointsClaim?.rejectInsert();
        if (checkout) {
          if (insertRefused) {
            await checkout.cancel();
          } else {
            // A lost response can follow a successful insert. Preserve both reservations.
            return {
              status: false,
              stockUncertain: true,
              message: 'Check Sales History and the register before retrying this payment.',
            };
          }
        }
        if (error.reservationInterrupted && !exchange)
          return { status: false, reservationInterrupted: true };
        if (error.checkoutUncertain)
          return {
            status: false,
            stockUncertain: true,
            message:
              'Checkout could not be verified. Check inventory and Sales History before retrying.',
          };
        if (assistPosting) {
          if (!(await releaseReservations()))
            return {
              status: false,
              stockUncertain: true,
              message:
                'Stock release could not be verified. Check inventory and Sales History before retrying.',
            };
          if (exchange && error.reservationInterrupted)
            return { status: false, reservationInterrupted: true };
          if (error.name === 'MongoServerError' && error.code === 121)
            return {
              status: false,
              billRejected: true,
              message:
                'The bill failed validation. No sale was saved. Review the items and payment before trying again.',
            };
        } else {
          for (const reservation of stockReservations.values()) {
            await itemRepository.updateStock(reservation.itemId, reservation.quantity);
          }
        }
        if (error.pointsRejected)
          return { status: false, unavailableAdjustment: 'points', message: error.message };
        if (error.registerChanged) return { status: false, message: error.message };
        if (error.code === 11000 && error.keyPattern?.single_use_coupon) {
          return {
            status: false,
            message: 'Coupon already redeemed. Review payment before retrying.',
          };
        }
        if (context.invoiceBookingId && error.code === 11000) {
          const existing = await (await BaseModel.getDb()).collection('sales').findOne(
            {
              _id: finalSaleData._id,
              license: licenseId,
              branch_id: branchId,
              source_invoice_id: finalSaleData.source_invoice_id,
            },
            { projection: { sales_id: 1 } }
          );
          if (existing) return await savedAnswer(existing._id, existing.sales_id, true);
        }
        if (submissionDb && error.code === 11000) {
          const existing = await require('./desktop-submission').lookup(
            submissionDb,
            { branchId, license: licenseId },
            String(userId || ''),
            extensionSubmission || submittedPayload
          );
          if (existing) return await savedAnswer(existing._id, existing.sales_id, true);
        }
        if (seatingAttempt && error.code === 11000) {
          const existing = await seatingDb.collection('sales').findOne({
            _id: finalSaleData._id,
            branch_id: branchId,
            license: licenseId,
            seating_request_id: seatingAttempt.claim.id,
          });
          if (existing) return await savedAnswer(existing._id, existing.sales_id, true);
        }
        throw error;
      }
    } else {
      // EDIT: load the existing document and apply the PHP-compatible
      // updateData via .save() so that the same pre-save hook used for
      // Add (including Live-Order item rewriting) also runs here.
      const doc = await salesRepository.getById(id);
      if (!doc) {
        return {
          status: false,
          data: null,
          message: 'Sale not found for update',
        };
      }
      if (doc.seating_request_id || context.branchSettings?.table_options === true) {
        await require('./desktop-seating').guardEdit(
          await BaseModel.getDb(),
          { branchId, license: licenseId },
          doc,
          updateData,
          { settling: settlingTheBill }
        );
      }
      // Repricing used the first read. Reloading the Mongoose document must
      // not silently authorize writing over a payment/closure that happened
      // in between. Mongoose applies these conditions at the actual save too.
      // A hydration default was not stored on a legacy document: compare
      // absence rather than requiring that synthesized default in MongoDB.
      doc.$where = { ...(doc.$where || {}) };
      for (const field of [
        // Bind the write to the first read, even if a later edit keeps the same total.
        ...(existingSale?.sale_process === 'Hold' ? ['updated_date', 'sales_description'] : []),
        'payment_correction_pending',
        'wallet_amount',
        ...(preservingWallet ? ['customer_id', 'currencyCode', 'currencyDigits'] : []),
        'cashregister_id',
        'payment_corrections',
        'payment_status',
        'paid_amount',
        'partial_balance',
        'partial_amounts',
        'payment_pending',
        'sale_process',
        'floor_closed_at',
        'order_state',
        'person_count',
        'table_number',
        'table_id',
        'dine_type',
        'seating_request_id',
        'seating_primary_id',
        'seating_table_ids',
        'seating_capacity_revision',
      ]) {
        // Captain writes lifecycle fields through the native driver. A field
        // outside the Mongoose schema is available through get(), but not a
        // direct property. Requiring its absence rejects every accepted order.
        const storedValue =
          typeof existingSale?.get === 'function' ? existingSale.get(field) : existingSale?.[field];
        doc.$where[field] =
          storedValue === undefined || existingSale?.$isDefault?.(field)
            ? { $exists: false }
            : storedValue;
      }
      if (
        !settlingTheBill &&
        (doc.seating_request_id || context.branchSettings?.table_options === true)
      ) {
        const db = await BaseModel.getDb();
        const scope = { branchId, license: licenseId };
        const seating = require('./seating-claims');
        const permit = await seating.reserveEditCapacity(db, scope, existingSale, {
          table: updateData.table_number,
          guests: updateData.person_count,
          dine_type: updateData.dine_type,
          sale_process: updateData.sale_process,
        });
        if (permit) {
          updateData.seating_capacity_revision = permit.id;
          finishCapacityEdit = () => seating.reconcileEditCapacity(db, scope, permit.id);
        }
      }
      doc.set(updateData);
      if (context.exactParkedCash) doc.set('counter_hold_paid_at', mongo_date);
      // A counter hold can also add a tracked SKU while taking payment.
      // Also reserve the receiving shift for an unpaid hold or kitchen ticket.
      // An edit cannot update a journal row that belongs to an earlier close.
      if (
        existingSale.sale_process === 'Hold' &&
        existingSale.payment_status === 'Unpaid' &&
        paymentStatus === 'Paid' &&
        saleProcess !== 'KOT' &&
        changes_items.length &&
        !existingSale.cashregister_id
      )
        resumingParked = true;
      if (deferredPayment && data.register_id) resumingParked = true;
      if (resumingParked && (data.register_id || changes_items.length)) {
        if ((!deferredPayment && paymentStatus !== 'Paid') || !updateData.payment_mode)
          return { status: false, message: 'Collect full payment to complete this parked sale.' };
        if (context.exactParkedCash && context.parkedCounts) heldLines = existingSale.items;
        settlement = await registerRepository.beginParkedCheckout({
          registerId: data.register_id,
          branchId,
          licenseId,
          userId,
          deviceId: context.deviceId,
          saleId: id,
          previous: existingSale.parked_checkout_attempt,
          sourceProcess: deferredPayment ? existingSale.sale_process : undefined,
          sourceRegisterId: deferredPayment ? existingSale.cashregister_id : undefined,
          partial: paymentStatus === 'Partialy Paid',
          editToken: finishCaptainEdit?.token,
          stock: await require('./parked-sale-stock').plan(
            await BaseModel.getDb(),
            { branch_id: branchId, license: licenseId },
            changes_items,
            {
              enabled: Boolean(context.stockManagement),
              reference: existingSale.sales_id,
              userId,
              userName,
            }
          ),
          entry: {
            sales_id: new ObjectId(id),
            sale_no: existingSale.sales_id,
            date: mongo_date,
            register_amount: registerEntry.register_amount,
            ...(registerEntry.register_pending && {
              register_pending: registerEntry.register_pending,
            }),
            register_discount: sale_discount_amount,
            register_tax: sale_tax_amount,
            registerItems_return_total: 0,
            register_paymentmode: updateData.payment_mode,
            multi_payment: data.multi_payment || [],
          },
        });
        doc.$where.parked_checkout_attempt = existingSale.parked_checkout_attempt || null;
        doc.set('parked_checkout_attempt', settlement.attempt);
        result = await salesRepository.save(doc);
      } else {
        result = await salesRepository.save(doc);
      }
    }

    const saleId = id === '' ? result._id : new ObjectId(id);
    // For new sales use generated prefixId; for edits, keep the existing sales_id if available
    const salePrefixedId =
      id === ''
        ? result.sales_id || prefixId
        : existingSale && existingSale.sales_id
          ? existingSale.sales_id
          : '';

    // Only a confirmed insert may publish the reserved register entry.
    // Later failures must never tell the cashier that this bill was rejected.
    if (checkout) savedRegisterBill = { number: salePrefixedId, pending: checkout };

    // The till saves through this service; handset orders notify from the
    // repository. Wake the same kitchen queue as soon as this write commits,
    // otherwise desktop orders wait for its 30-second fallback poll.
    if (saleProcess === 'KOT' && process !== 'Hold' && !settlingTheBill) {
      notifyKotReady({ branchId, saleId, reason: id === '' ? 'created' : 'updated' });
    }

    /*
     * The sale is committed - tell the sync agent NOW, not on the 15s scan.
     * The marker is an event row (never deduplicated) and the agent's
     * critical lane pushes sales before the stock they changed, so the shop's
     * record that money was taken reaches the cloud in ~2s. Fire-safe both
     * halves: the sale is done whatever happens here, and in the cloud both
     * are no-ops (see sync/outbox.js isEnabled).
     */
    try {
      const { enqueue, REASONS } = require('../sync/outbox');
      enqueue({ collection: 'sales', documentId: saleId, reason: REASONS.SALE });
      require('../sync/nudge').nudgeSyncAgent();
    } catch (e) {
      /* accelerator only - the periodic scan still delivers */
    }

    // Update Stock & Logs (PHP lines 696-710 for Add, 753-778 for Edit)
    const stockLogsRepository = new StockLogsRepository();
    const stockLogStatus = context.stockLogStatus || true; // Default true

    if (id === '') {
      // ADD

      for (const item of items) {
        if (quickDocument || quickLines?.has(item.item_id)) continue;
        const doc =
          stockReservations.get(String(item.item_id))?.movementItem ||
          (await itemRepository.findItemById(item.item_id));
        if (!doc) {
          if (assistPosting) postingIncomplete = true;
          continue;
        }

        const qty = require('../helpers/selling-units').stockQuantity(
          itemsale.find((line) => orderLine.key(line) === orderLine.key(item)),
          item.item_quantity
        );
        // This quantity already left stock in a durable host operation. The
        // sale retains that reference; there is no second movement or stock log.
        if (extensionStock?.itemIds.has(String(doc._id))) continue;
        const reservation = stockReservations.get(String(doc._id));
        // One reservation covers every unit of this product. Each receipt line
        // still needs its own consecutive stock-log balances.
        const opening = reservation
          ? stockBalance(reservation.opening, -(reservation.loggedQuantity || 0))
          : doc.available_quantity;
        const newAvailable = stockBalance(opening, -qty);
        if (reservation)
          reservation.loggedQuantity = stockBalance(reservation.loggedQuantity || 0, qty);
        const count = `-${qty}`;
        const isTracked = doc.track_inventory === true || doc.track_inventory === 'true';

        // Always update item stock for tracked items, even if branch
        // stock_management is disabled. The branch setting only controls
        // whether detailed stock logs are written.
        if (isTracked) {
          // Non-negative tracked stock was already reserved atomically above.
          // Negative-stock items retain the legacy unrestricted decrement.
          if (!reservation) await itemRepository.updateStock(doc._id, -qty);

          if (context.stockManagement) {
            const movement = {
              ...(assistPosting
                ? { verifyCheckout: true, checkoutMovementId: new ObjectId() }
                : {}),
              stocklog: stockLogStatus,
              branch_id: branchId,
              view_item_id: doc._id,
              item_barcode_id: doc.barcode_id || '',
              item_quantity: qty,
              item_name: item.item_name || '',
              process: 'Add Sale',
              date: mongo_date,
              action: 'subtract',
              changed_by_userid: userId,
              opening_balance: opening,
              closing_balance: newAvailable,
              count: count,
              reference: salePrefixedId || prefixId,
              changed_by: userName || 'System',
            };
            exchange?.capture(movement);
            const stockLogResult = await stockLogsRepository.createStockLog(movement);

            if (!stockLogResult.status) {
              if (assistPosting) missingMovements.push(movement);
              console.error('[SALES] Stock log creation failed:', stockLogResult.message);
            }
          }
        }
      }
    } else if (!settlement) {
      // EDIT
      // PHP Logic: loop through new items, calculate diff against old items carried in logic?
      // Actually PHP loop says `foreach (($data['items']) as $items_update)`
      // And compares with `old_item_quantity`.
      // In Node we are reprocessing. Logic is complex.
      // Simplified approach for Edit:
      // Since we already calculated 'changes_items' which has the delta (add/cancel), we can use that?
      // PHP Lines 753: iterates input items again.
      // It calculates `quantity = oldQuantity - item_quantity`.
      // `available_quantity = quantity + opening_balance`.
      // Wait, `quantity` here diff.

      // Let's rely on `changes_items` we built.
      // If `process` is 'add' (qty increased), we subtract from stock.
      // If `process` is 'cancel' (qty decreased), we add to stock.

      for (const change of changes_items) {
        const doc = await itemRepository.findItemById(change.item_id);
        const isTracked = doc && (doc.track_inventory === true || doc.track_inventory === 'true');
        if (!isTracked) continue;

        const qtyChange = change.stock_quantity ?? change.item_quantity;
        const opening = doc.available_quantity;
        let newAvailable = opening;
        let action = '';
        let count = '';

        if (change.process === 'add') {
          // Added more items -> Reduce Stock
          newAvailable = stockBalance(opening, -qtyChange);
          action = 'Subtract';
          count = `-${qtyChange}`;
          // Apply the same numeric delta via repository
          await itemRepository.updateStock(doc._id, -qtyChange);
        } else {
          // Cancelled/Reduced items -> Increase Stock
          newAvailable = stockBalance(opening, qtyChange);
          action = 'Add';
          count = `+${qtyChange}`;
          await itemRepository.updateStock(doc._id, qtyChange);
        }

        if (context.stockManagement) {
          const stockLogResult = await stockLogsRepository.createStockLog({
            stocklog: stockLogStatus,
            branch_id: branchId,
            view_item_id: doc._id,
            item_barcode_id: doc.barcode_id || '',
            item_quantity: qtyChange,
            item_name: change.item_name || '',
            process: 'Edit Sale',
            date: mongo_date,
            action: action,
            changed_by_userid: userId,
            opening_balance: opening,
            closing_balance: newAvailable,
            count: count,
            reference: data.alternative_id || existingSale.sales_id || id,
            changed_by: userName || 'System',
          });

          if (!stockLogResult.status) {
            console.error('[SALES] Edit Sale stock log creation failed:', stockLogResult.message);
          }
        }
      }
    }
    // Update Register (PHP lines 713 (Add), 781 (Edit))
    // On an ambiguous save, the register keeps its reservation until the
    // close workflow has checked the actual persisted sale.
    if (settlement) {
      try {
        await settlement.finish();
      } catch {
        return {
          status: false,
          stockUncertain: true,
          savedNumber: salePrefixedId,
          message:
            'Payment saved. Do not collect again. Refresh the register and verify the receipt before closing.',
        };
      }
    }
    if (checkout) {
      // A committed bill must not be charged again on a posting timeout.
      // The durable reservation also allows close to replay this publication.
      try {
        await checkout.finish(salePrefixedId);
        savedRegisterBill.pending = null;
      } catch {
        console.warn('Register publication pending reconciliation.');
      }
    } else if (data.register_id && !parking && !resumingParked && id !== '') {
      const registerData = { ...registerEntry, sales_id: saleId, sale_no: salePrefixedId };
      await registerRepository.updateSaleRegisterEntry({
        saleId: id,
        registerId: data.register_id,
        branchId,
        licenseId,
        registerData,
      });
    }

    // A parked order has no tender. For a committed partial payment use
    // only the debit verified before posting, including on bill edits.
    if (walletPlan?.preserved) {
      // Only the unpaid portion can change here. Preserve the original
      // amount, tender description and payment timestamp on note edits.
      if (paymentPending !== walletPlan.pending || finalSaleTotAmount !== walletPlan.saleTotal) {
        const review = {
          status: false,
          stockUncertain: true,
          savedNumber: salePrefixedId,
          message: 'Sale saved. Check wallet history before continuing. Do not take payment again.',
        };
        try {
          const db = await BaseModel.getDb();
          const changed = await db.collection('transaction').updateOne(
            {
              _id: walletPlan.entryId,
              sale_id: saleId,
              branch_id: branchId,
              license: licenseId,
              customer_id: new ObjectId(data.customer_id),
              type: 'out',
              amount: walletPlan.amount,
              pending: walletPlan.pending ?? null,
              sale_total: walletPlan.saleTotal ?? null,
            },
            {
              $set: {
                pending: paymentPending,
                sale_total: finalSaleTotAmount,
                updated_date: new Date(),
              },
            }
          );
          if (changed.matchedCount !== 1) return review;
        } catch {
          return review;
        }
      }
    } else if (process !== 'Hold' && String(partialCheck) === 'true') {
      const db = await BaseModel.getDb();
      const transactions = db.collection('transaction');
      const key = {
        sale_id: saleId,
        customer_id: new ObjectId(data.customer_id),
        license: licenseId,
        branch_id: branchId,
      };
      const debit = {
        ...(walletPlan ? { ...walletPlan.outlet, wallet_unit_v1: true } : {}),
        amount: walletPlan?.amount ?? 0,
        type: 'out',
        updated_date: mongo_date,
        pending: finalSaleTotAmount - partialBalance,
        sale_total: finalSaleTotAmount,
        description: id
          ? 'Edit sale'
          : walletPlan?.amount === finalSaleTotAmount
            ? 'Add sale wallet'
            : 'Add sale',
      };
      const review = {
        status: false,
        stockUncertain: true,
        savedNumber: salePrefixedId,
        message: 'Sale saved. Check wallet history before continuing. Do not take payment again.',
      };
      try {
        if (!id) {
          await transactions.insertOne({
            ...key,
            ...debit,
            customer_name: (data.customer_name || '').trim(),
            transaction_image: 'category.svg',
          });
        } else {
          const updated = await transactions.updateOne(
            walletPlan ? { ...key, _id: walletPlan.entryId, amount: walletPlan.previous } : key,
            { $set: debit }
          );
          if (walletPlan && updated.matchedCount !== 1) return review;
        }
        if (walletPlan) {
          const posted = await db.collection('customers').updateOne(walletPlan.filter, {
            $set: { balance: walletPlan.remaining, updated_date: new Date() },
          });
          if (posted.matchedCount !== 1) return review;
          customer.balance = walletPlan.remaining;
        }
      } catch (error) {
        if (walletPlan) return review;
        throw error;
      }
    }

    /*
     * The invoice this sale was recorded from learns what just happened -
     * unpaid, partial or paid - and the quote behind THAT invoice is stamped
     * converted. Awaited so the till's next read of the invoice is current;
     * fire-safe so a mirror that fails can never fail a sale that succeeded.
     */
    const linkedInvoiceId =
      data.source_invoice_id && ObjectId.isValid(String(data.source_invoice_id))
        ? String(data.source_invoice_id)
        : existingSale?.source_invoice_id
          ? String(existingSale.source_invoice_id)
          : null;
    if (linkedInvoiceId) {
      try {
        await require('./invoice-sync').afterSaleSaved(saleId);
      } catch (e) {
        console.error('[SALES] invoice mirror skipped:', e.message);
      }
    }

    if (/^take[\s_-]*away$/i.test(finalSaleData.dine_type || '')) {
      try {
        await require('./takeaway-completion').recover(
          await BaseModel.getDb(),
          { branchId, license: licenseId },
          saleId
        );
      } catch (error) {
        console.warn('[takeaway] Completion reconciliation pending:', error.message);
      }
    }
    if (assistPosting) {
      // Finish the remaining lines and payment postings even if one movement
      // failed. Never publish a receipt for a partially posted checkout.
      if (!postingIncomplete && missingMovements.length)
        return {
          status: false,
          stockUncertain: true,
          savedNumber: salePrefixedId,
          repair: { saleId, movements: missingMovements },
          message: 'Bill saved. Restore the missing stock history without taking payment again.',
        };
      if (exchange && !postingIncomplete) postingIncomplete = !(await exchange.seal());
      if (!postingIncomplete) {
        const checkoutDb = await BaseModel.getDb();
        const sales = checkoutDb.collection('sales');
        const audit = require('./checkout-audit');
        const key = {
          _id: saleId,
          license: licenseId,
          branch_id: branchId,
          billing_transaction_id: data.billing_transaction_id,
        };
        try {
          const posted = await sales.updateOne(
            { ...key, assist_posting_pending: true },
            audit.finishPosting(key, { ...finalSaleData, sales_id: salePrefixedId })
          );
          postingIncomplete = posted.modifiedCount !== 1;
        } catch {
          postingIncomplete = !(await sales
            .findOne(
              { ...key, assist_posting_pending: { $exists: false } },
              { projection: { _id: 1 }, readPreference: 'primary' }
            )
            .catch(() => null));
        }
        if (!postingIncomplete && process !== 'Hold') await audit.flush(checkoutDb, key, true);
      }
      if (postingIncomplete)
        return {
          status: false,
          stockUncertain: true,
          savedNumber: salePrefixedId,
          message:
            'Sale saved. Check inventory and Sales History before continuing. Do not take payment again.',
        };
    }
    const answer = await savedAnswer(saleId, salePrefixedId, false, cashTender);
    // Duplicate submissions return earlier via savedAnswer. Receipts, reprints,
    // holds and edits to a previously paid invoice never authorize a pulse.
    if (
      !extensionStock &&
      process !== 'Hold' &&
      paymentStatus !== 'Unpaid' &&
      paidAmount > 0 &&
      (id === '' || resumingParked || existingSale?.payment_status === 'Unpaid')
    )
      answer.data.drawerSale = String(saleId);
    if (
      !quickDocument &&
      pricingBranch.sales_save_quick_items === true &&
      paymentStatus === 'Paid' &&
      process !== 'Hold' &&
      existingSale?.payment_status !== 'Paid' &&
      !context.invoiceBookingId &&
      !extensionStock &&
      itemsale.some(
        (line) =>
          line.pricing?.source === 'quick_item' ||
          line.item_status === 'instant' ||
          line.priced_at_table != null
      )
    ) {
      await require('./paid-quick-items').afterPayment(
        itemRepository,
        { branchId, license: licenseId, branch: pricingBranch, userId },
        itemsale
      );
    }
    if (id === '' && pricingBranch.whatsapp_auto_receipt === true) {
      const receipts = require('./automatic-receipt');
      const phone = receipts.recipient(pricingBranch, finalSaleData, customer);
      // The sale is committed. Transport errors must never cause a till retry.
      if (phone) {
        receipts.deliver(branchId, saleId, salePrefixedId, phone).catch(() => {
          console.warn('[sales] Could not prepare or send automatic WhatsApp receipt');
        });
      }
    }
    return answer;
  } catch (error) {
    if (!savedRegisterBill && heldLines && error.parkedShortItem) {
      const index = heldLines.findIndex(
        (line, i) =>
          String(line.item_id) === error.parkedShortItem &&
          context.parkedCounts[i] > line.item_quantity
      );
      return {
        status: false,
        message: error.message,
        data: {
          code: 'hold_changed',
          issue: 'stock',
          index,
          refresh: !data.register_id,
          stillParked: true,
          submission_outcome: 'not_saved',
        },
      };
    }
    console.error('processSale Error:', error);
    if (savedRegisterBill) {
      const { pending, number } = savedRegisterBill;
      if (pending) {
        try {
          // The attempt is consumed atomically, including when close raced us.
          await pending.finish(number);
        } catch {
          console.warn('Register publication pending reconciliation.');
        }
      }
      return {
        status: false,
        stockUncertain: true,
        savedNumber: number,
        message:
          'Bill saved. Do not collect again or submit another bill. Check Sales History, stock and the register.',
      };
    }
    if (error.name === 'DocumentNotFoundError') {
      return {
        status: false,
        data: null,
        message:
          'This order changed while payment was being saved. Reopen the order and check its payment status before retrying.',
      };
    }
    return {
      status: false,
      message: error.message,
      data: null,
      ...(beforeCommit && typeof error.code === 'string' && Number.isInteger(error.status)
        ? { decisionError: { code: error.code, status: error.status } }
        : {}),
    };
  } finally {
    if (quoteClaim && !preserveQuote) {
      await quoteClaim.release().catch(() => {
        console.warn('Quotation release pending reconciliation.');
      });
    }
    if (finishCapacityEdit) {
      try {
        await finishCapacityEdit();
      } catch (error) {
        console.error('Order capacity reconciliation pending:', error);
      }
    }
    if (finishCaptainEdit) await finishCaptainEdit();
  }
};

const getTablesWithActiveOrders = async (branchId, { licenseId, unpaidOnly = false } = {}) => {
  try {
    if (!branchId) {
      return { status: false, message: 'Branch ID is required', data: [] };
    }

    const todayDate = new Date();
    todayDate.setHours(0, 0, 0, 0);

    // Matches PHP getTablesWithActiveOrdersModel logic
    // PHP: branch_id, sale_process='KOT', payment_status='Unpaid'
    // It uses aggregate to group by table_number and dine_type.

    let branchObjectId;
    try {
      if (branchId instanceof mongoose.Types.ObjectId) {
        branchObjectId = branchId;
      } else {
        branchObjectId = new ObjectId(String(branchId));
      }
    } catch (e) {
      console.error('Invalid branchId for ObjectId:', branchId);
      return { status: false, message: 'Invalid Branch ID format', data: [] };
    }

    if (unpaidOnly && !ObjectId.isValid(licenseId))
      return { status: false, message: 'An authenticated shop is required.', data: [] };
    if (!unpaidOnly) {
      await require('./takeaway-completion').recover(await BaseModel.getDb(), {
        branchId: branchObjectId,
        license: BaseModel.license,
      });
    }

    const pipeline = [
      {
        $match: {
          branch_id: branchObjectId,
          ...(licenseId ? { license: new ObjectId(String(licenseId)) } : {}),
          ...(unpaidOnly ? { sale_process: 'KOT', payment_status: 'Unpaid' } : {}),
          ...require('../helpers/floor-eligibility').tableOccupancy(),
        },
      },
      {
        $group: {
          _id: {
            table_number: '$table_number',
            dine_type: '$dine_type',
          },
          /*
           * WHAT THE WAITER ACTUALLY NEEDS TO KNOW, at no extra cost.
           *
           * This grouped the open KOTs by table and then threw everything
           * except the table's name away, so the handset's home screen could
           * draw a grid of identical boxes and nothing else. A waiter walking
           * back onto the floor is asking which table has been waiting
           * longest and which is nearly done, and the screen could not say.
           *
           * The documents are already grouped here. Counting them, taking the
           * earliest and summing the totals is three accumulators on a pass
           * that was happening anyway - no second query and no extra index.
           */
          venue: { $first: '$venue' },
          orders: { $sum: 1 },
          paidOrders: { $sum: { $cond: [{ $eq: ['$payment_status', 'Paid'] }, 1, 0] } },
          sales: {
            $push: {
              id: '$_id',
              number: { $ifNull: ['$takeaway_number', { $ifNull: ['$token_id', '$sales_id'] }] },
              since: '$created_date',
              amount: '$sales_total',
              payment_status: '$payment_status',
            },
          },
          since: { $min: { $ifNull: ['$created_date', '$date'] } },
          amount: { $sum: { $ifNull: ['$sales_total', 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          table_number: '$_id.table_number',
          dine_type: '$_id.dine_type',
          venue: 1,
          orders: 1,
          paidOrders: 1,
          sales: 1,
          since: 1,
          amount: 1,
        },
      },
    ];

    const results = await salesRepository.aggregate(pipeline);

    /*
     * Read once for the whole floor rather than per table. Absent on a branch
     * written before the setting existed, and one is the default there.
     *
     * Through the tenant-aware Branch model, not a raw collection query. Each
     * shop has its own database and one process serves many of them, so a
     * process-wide connection could read another restaurant's table limit and
     * apply it to this floor.
     */
    let tableOrderLimit = 1;
    try {
      /*
       * REQUIRED HERE, NOT AT THE TOP OF THE FILE.
       *
       * branch.model pulls in customer.model and supplier-legacy.model, both of
       * which `extend BaseModel`. Required from this file's top level that
       * closes a cycle: base.model is still half-built when customer.model
       * reads it, so `class CustomerModel extends BaseModel` sees `{}` and
       * throws "Class extends value is not a constructor" - which surfaces as
       * an entire suite failing to run, nowhere near the line that caused it.
       *
       * The same lazy-require note is on print-job.repository.js for the same
       * reason. One cached require per call costs nothing.
       */
      const Branch = require('../models/branch.model');
      const branch = await Branch.findById(branchObjectId).select('table_order_limit').lean();
      const raw = branch && branch.table_order_limit;
      tableOrderLimit = Number.isFinite(Number(raw)) ? Number(raw) : 1;
    } catch (e) {
      /* A floor that cannot read the setting still draws. The server refuses
         an over-limit order either way. */
      console.warn('[tables] could not read the table order limit:', e.message);
    }

    const tables = [];
    const detail = new Map();
    let hasTakeaway = false;
    let takeaway = null;
    const takeawayOrders = [];
    const unassignedOrders = [];

    const remember = (key, res) => {
      const was = detail.get(key);
      const orders = (was ? was.orders : 0) + (Number(res.orders) || 0);
      const amount = (was ? was.amount : 0) + (Number(res.amount) || 0);
      /* The EARLIEST, across however many dine types share one table name.
         The table has been waiting since its first open ticket, not its
         most recent one. */
      const since =
        was && was.since && (!res.since || was.since <= res.since) ? was.since : res.since || null;
      detail.set(key, {
        dine_type: was && was.dine_type !== res.dine_type ? 'Dine-in' : res.dine_type,
        venue: res.venue,
        orders,
        amount,
        since,
        paidOrders: (was?.paidOrders || 0) + (Number(res.paidOrders) || 0),
      });
    };

    results.forEach((res) => {
      const dType = res.dine_type || '';
      const tNum = String(res.table_number ?? '');

      if (dType === 'Take away' || dType === 'Takeaway') {
        hasTakeaway = true;
        remember('__takeaway__', res);
        for (const sale of res.sales || []) {
          takeawayOrders.push({
            sale_id: String(sale.id),
            number: String(sale.number || sale.id),
            orders: 1,
            since: sale.since ? new Date(sale.since).toISOString() : null,
            amount: Number(sale.amount) || 0,
            payment_status: sale.payment_status,
          });
        }
      } else if (tNum !== '') {
        tables.push(tNum);
        remember(tNum, res);
      } else {
        for (const sale of res.sales || [])
          unassignedOrders.push({
            sale_id: String(sale.id),
            number: String(sale.number || sale.id),
            since: sale.since ? new Date(sale.since).toISOString() : null,
            amount: Number(sale.amount) || 0,
            payment_status: sale.payment_status,
          });
      }
    });
    takeaway = detail.get('__takeaway__') || null;

    // Unique & Sort (Natural sort like PHP natsort)
    const uniqueTables = [...new Set(tables)];
    uniqueTables.sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );

    /*
     * `tables` STAYS A LIST OF NAMES, and the detail rides alongside it.
     *
     * Handsets in the field are on whatever version they were last updated
     * to, and the app they run does `tables.forEach(name => ...)` on strings.
     * Turning those into objects would empty the home screen of every phone
     * that had not been updated yet - on the screen a waiter opens first.
     */
    const table_details = uniqueTables.map((name) => {
      const row = detail.get(name) || {};
      return {
        table_number: name,
        dine_type: row.dine_type,
        venue_name: row.dine_type === 'Room' ? String(row.venue?.venue_name || '') : '',
        room_number: row.dine_type === 'Room' ? String(row.venue?.unit || name) : '',
        orders: row.orders || 0,
        awaiting_close: row.orders > 0 && row.paidOrders === row.orders,
        /* ISO, so a phone in a different timezone reads the same instant. */
        since: row.since ? new Date(row.since).toISOString() : null,
        amount: Number(row.amount) || 0,
      };
    });

    return {
      status: true,
      data: {
        tables: uniqueTables,
        has_takeaway: hasTakeaway,
        unassigned_orders: unassignedOrders,
        takeaway_orders: takeawayOrders.sort(
          (a, b) =>
            String(a.since || '').localeCompare(String(b.since || '')) ||
            a.sale_id.localeCompare(b.sale_id)
        ),
        /*
         * How many open orders a table may have, so a handset can grey out a
         * full table instead of letting a waiter walk to it, type an order and
         * be refused at the end. The rule itself is enforced on the server; a
         * client that ignores this simply gets the refusal it would have got
         * anyway, which is why it is safe to add to a response old apps
         * already read.
         *
         * 0 means no limit.
         */
        table_order_limit: tableOrderLimit,
        table_details,
        takeaway_detail: takeaway
          ? {
              orders: takeaway.orders || 0,
              since: takeaway.since ? new Date(takeaway.since).toISOString() : null,
              amount: Number(takeaway.amount) || 0,
            }
          : null,
      },
      message: 'Tables with active orders loaded',
    };
  } catch (error) {
    console.error('getTablesWithActiveOrders Error:', error);
    return { status: false, message: error.message, data: [] };
  }
};

/**
 * Fetch a single sale document by id using the provided model or the
 * default Sale model. This keeps controllers from calling the model
 * layer directly while preserving existing behaviour.
 *
 * @param {string|ObjectId} id
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<mongoose.Document|null>}
 */
const getSaleById = async (id, { SaleModel } = {}) => {
  if (!id) return null;
  // Delegate to repository so that all DB access for Sale documents
  // goes through a single abstraction layer.
  return salesRepository.getById(id, { SaleModel: getModel(SaleModel) });
};

/**
 * Update the status field for a sale document.
 * Throws NotFoundError / BadRequestError for invalid state transitions.
 *
 * @param {{ id: string|ObjectId, status: string }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<mongoose.Document>}
 */
const updateSaleStatus = async ({ id, status }, { SaleModel } = {}) => {
  const sale = await salesRepository.getById(id, {
    SaleModel: getModel(SaleModel),
  });
  if (!sale) {
    throw new NotFoundError('Sale not found');
  }

  if (sale.status === SALE_STATUS.CANCELLED) {
    throw new BadRequestError('Cannot update a cancelled sale');
  }

  sale.status = status;
  await salesRepository.save(sale);

  return sale;
};

/**
 * Append a payment to a sale and update payment-related fields.
 * Throws NotFoundError / BadRequestError if the sale is missing or
 * already fully paid.
 *
 * @param {{ id: string|ObjectId, amount: number|string, method: string, reference?: string, notes?: string }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<mongoose.Document>}
 */
const processSalePayment = async ({ id, amount, method, reference, notes }, { SaleModel } = {}) => {
  const sale = await salesRepository.getById(id, {
    SaleModel: getModel(SaleModel),
  });
  if (!sale) {
    throw new NotFoundError('Sale not found');
  }

  if (sale.payment_status === PAYMENT_STATUS.PAID) {
    throw new BadRequestError('Sale is already paid in full');
  }

  const payment = {
    amount: parseFloat(amount),
    method,
    reference,
    notes,
  };

  sale.payments.push(payment);
  sale.paid_amount = (sale.paid_amount || 0) + payment.amount;
  sale.balance = sale.total - sale.paid_amount;
  sale.payment_status = sale.balance <= 0 ? PAYMENT_STATUS.PAID : PAYMENT_STATUS.PARTIAL;

  await salesRepository.save(sale);

  return sale;
};

/**
 * Aggregate a high-level sales summary for a single branch over an
 * optional date range. Mirrors the logic previously in
 * sales.controller#getSummary to preserve behaviour.
 *
 * @param {{ branchId: any, startDate?: string, endDate?: string }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<Object>} summary document
 */
const getSalesSummary = async ({ branchId, startDate, endDate }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);

  const match = {
    status: SALE_STATUS.COMPLETED,
    branch: branchId,
  };

  if (startDate || endDate) {
    match.createdAt = {};
    if (startDate) match.createdAt.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      match.createdAt.$lte = end;
    }
  }

  const summary = await salesRepository.aggregate(
    [
      { $match: match },
      {
        $group: {
          _id: null,
          totalSales: { $sum: 1 },
          totalAmount: { $sum: '$total' },
          totalPaid: { $sum: '$paid_amount' },
          totalBalance: { $sum: '$balance' },
          byPaymentMethod: { $push: '$payments.method' },
        },
      },
      {
        $project: {
          _id: 0,
          totalSales: 1,
          totalAmount: 1,
          totalPaid: 1,
          totalBalance: 1,
          // Flatten nested payment method arrays into a single array
          paymentMethods: {
            $reduce: {
              input: '$byPaymentMethod',
              initialValue: [],
              in: { $concatArrays: ['$$value', '$$this'] },
            },
          },
        },
      },
    ],
    { SaleModel: Model }
  );

  const defaultSummary = {
    totalSales: 0,
    totalAmount: 0,
    totalPaid: 0,
    totalBalance: 0,
    paymentMethods: { count: 0, methods: {} },
  };

  if (!Array.isArray(summary) || summary.length === 0) {
    return defaultSummary;
  }

  return summary[0] || defaultSummary;
};

/**
 * Aggregate sales by product for a single branch over an optional
 * date range. Mirrors the logic previously in
 * sales.controller#getSalesByProduct.
 *
 * @param {{ branchId: any, startDate?: string, endDate?: string }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<Array>} list of product-level aggregates
 */
const getSalesByProduct = async ({ branchId, startDate, endDate }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);

  const match = {
    status: SALE_STATUS.COMPLETED,
    branch: branchId,
  };

  if (startDate || endDate) {
    match.createdAt = {};
    if (startDate) match.createdAt.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      match.createdAt.$lte = end;
    }
  }

  const salesByProduct = await salesRepository.aggregate(
    [
      { $match: match },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.item',
          name: { $first: '$items.name' },
          sku: { $first: '$items.sku' },
          quantitySold: { $sum: '$items.quantity' },
          totalRevenue: { $sum: '$items.total' },
        },
      },
      { $sort: { quantitySold: -1 } },
    ],
    { SaleModel: Model }
  );

  return salesByProduct;
};

// Reprice only whole units of the same saved catalogue lines. The normal
// edit path still checks live measurements, pricing, stock and sale revision.
function parkedCounts(sale, quantities) {
  if (
    !plainCashHold(sale) ||
    sale.sale_extra_discount ||
    !Array.isArray(quantities) ||
    quantities.length !== sale.items.length ||
    quantities.length > 100 ||
    !Number.isInteger(sale.currencyDigits) ||
    sale.currencyDigits < 0 ||
    sale.currencyDigits > 3
  )
    return null;
  const factor = 10 ** sale.currencyDigits;
  let total = 0,
    original = 0;
  const lines = [];
  for (const [i, line] of sale.items.entries()) {
    const qty = quantities[i];
    const unit = Math.round(line.unit_price * factor);
    if (
      line.unit_conversion.measured ||
      !Number.isSafeInteger(qty) ||
      qty < 1 ||
      qty > 100000 ||
      !Number.isSafeInteger(unit) ||
      unit / factor !== line.unit_price ||
      (unit * line.item_quantity) / factor !== line.total_amount
    )
      return null;
    original += unit * line.item_quantity;
    total += unit * qty;
    lines.push({ item_quantity: qty, total_amount: (unit * qty) / factor });
  }
  if (
    !Number.isSafeInteger(original) ||
    original / factor !== sale.sales_total ||
    !Number.isSafeInteger(total)
  )
    return null;
  return { total: total / factor, lines };
}

function plainCashHold(sale) {
  return (
    sale.sale_process === 'Hold' &&
    sale.payment_status === 'Unpaid' &&
    sale.payment_pending === sale.sales_total &&
    !sale.payment_mode &&
    !sale.multi_payment?.length &&
    sale.idempotency_key &&
    plainCashBasket(sale)
  );
}

function plainCashBasket(sale) {
  return (
    sale.channel === 'pos' &&
    sale.sale_method === 'Live-Order' &&
    sale.updated_date instanceof Date &&
    Number.isFinite(+sale.updated_date) &&
    sale.currencyCode &&
    Number.isFinite(sale.sales_total) &&
    sale.sales_total > 0 &&
    !sale.customer_id &&
    sale.customer_name === 'Walk-In-Customer' &&
    !sale.customer_phone &&
    !sale.customer_creation_pending &&
    !sale.customer_email &&
    !sale.customer_address &&
    !sale.partial_check &&
    !sale.wallet_amount &&
    !sale.tip_amount &&
    !sale.charges?.length &&
    !sale.table_id &&
    !sale.dine_type &&
    !sale.kitchen_required &&
    !sale.was_kot_proceeded &&
    !sale.fulfilment &&
    !sale.channel_partner &&
    !sale.venue &&
    !sale.delivery_fee &&
    !sale.coupon_code &&
    !sale.loyalty_redeem_points &&
    !sale.discount &&
    !sale.extra_discount &&
    !sale.tax &&
    !sale.sales_round_off &&
    !sale.items_return?.length &&
    Array.isArray(sale.items) &&
    sale.items.length > 0 &&
    validParkedLines(sale.items) &&
    sale.items.every(
      (line) =>
        line?.pricing?.source === 'catalogue' &&
        !line.pricing.modifier_delta &&
        !line.item_description &&
        !line.item_status &&
        !line.return &&
        !line.tax &&
        !line.sale_inline_discount_value &&
        !line.item_discount &&
        line.unit_price > 0 &&
        line.item_price === line.unit_price &&
        line.sale_inline_item_price === line.unit_price &&
        Number.isFinite(line.total_amount)
    )
  );
}

/**
 * Fetch the latest 6 sales for a branch, mirroring the legacy
 * getLatestSales controller behaviour but keeping DB access in
 * the service/repository layers.
 *
 * @param {{ branchId: any, licenseId?: any }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<Array>} list of simplified latest sale rows
 */
const getLatestSales = async (
  { branchId, licenseId, holdOnly, holdSearch, holdBefore, holdId, showSeller },
  { SaleModel, forCash = false } = {}
) => {
  const Model = getModel(SaleModel);

  const branchMatch = [];
  if (branchId) {
    let normalized = null;
    if (branchId instanceof mongoose.Types.ObjectId) {
      normalized = branchId;
    } else if (mongoose.Types.ObjectId.isValid(String(branchId))) {
      normalized = new mongoose.Types.ObjectId(String(branchId));
    }

    if (normalized) {
      branchMatch.push({ branch_id: normalized });
      branchMatch.push({ branch: normalized });
    }
  }

  const baseFilter = {
    // Include 'Hold' so parked sales surface in the New Sale "Recent Sales" tab
    // for one-click retrieval, without leaving the billing screen.
    // The Parked tab asks for holds alone and gets a longer list.
    sale_process: holdOnly ? { $in: ['Hold'] } : { $in: ['Add', 'Edit', 'Hold'] },
  };

  if (branchMatch.length) {
    baseFilter.$or = branchMatch;
  }

  if (licenseId) {
    baseFilter.license = licenseId;
  }

  // Opt-in keyset pagination. One extra visible row tells the caller whether
  // to offer another page without counting every hold or skipping new arrivals.
  const preview = holdOnly && holdId !== undefined;
  if (preview) {
    if (
      !branchMatch.length ||
      !licenseId ||
      typeof holdId !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(holdId)
    ) {
      return [];
    }
    baseFilter._id = new mongoose.Types.ObjectId(holdId);
  }
  const paged = holdOnly && !preview && holdBefore !== undefined;
  if (paged) {
    if (!branchMatch.length || !licenseId) return [];
    if (holdBefore !== '') {
      if (typeof holdBefore !== 'string' || !/^[a-f0-9]{24}$/i.test(holdBefore)) return [];
      baseFilter._id = { $lt: new mongoose.Types.ObjectId(holdBefore) };
    }
  }

  let itemSearch;
  // Match before limiting the latest holds. Keep the branch alternatives intact.
  if (holdOnly && typeof holdSearch === 'string' && holdSearch.trim()) {
    if (!branchMatch.length || !licenseId) return [];
    const literal = holdSearch
      .trim()
      .slice(0, 120)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fields = ['customer_name', 'sales_id', 'invoice_number'];
    if (paged) {
      const { codeFields } = require('../helpers/receipt-picker');
      fields.push('items.item_name', ...codeFields.map((field) => 'items.' + field));
      itemSearch = new RegExp(literal, 'iu');
    }
    baseFilter.$and = [
      {
        $or: fields.map((field) => ({
          [field]: { $regex: literal, $options: 'i' },
        })),
      },
    ];
  }

  const pipeline = [
    { $match: baseFilter },
    { $sort: { _id: -1 } },
    ...require('./parked-sales').visibilityStages(),
    { $limit: paged ? 21 : holdOnly ? 20 : 6 },
  ];
  const sellerPreview = preview && !forCash && showSeller === true;
  if (sellerPreview) {
    // Only the one requested hold reaches this branch flag check. Never
    // join staff data or change the product, list or settlement queries.
    pipeline.push({
      $lookup: {
        from: 'branches',
        pipeline: [
          {
            $match: { _id: branchMatch[0].branch_id, license: licenseId, sales_team_enable: true },
          },
          { $project: { _id: 1 } },
        ],
        as: 'sellerBranch',
      },
    });
  }

  const sales = await salesRepository.aggregate(pipeline, { SaleModel: Model });

  if (forCash) return preview ? sales.filter(plainCashHold) : [];

  const { savedCodes, lineDiscount } = require('../helpers/receipt-picker');
  function itemHint(sale) {
    if (!itemSearch || !Array.isArray(sale.items)) return {};
    const matches = (value) => typeof value === 'string' && itemSearch.test(value);
    if ([sale.customer_name, sale.sales_id || sale.invoice_number].some(matches)) return {};
    const exact = holdSearch.trim().slice(0, 120).toLowerCase();
    let first;
    for (const line of sale.items) {
      if (typeof line?.item_name !== 'string' || !line.item_name.trim()) continue;
      const codes = savedCodes(line).codes || [];
      const code = codes.find((value) => value.toLowerCase() === exact);
      if (code) return { matched_item: line.item_name, matched_code: code };
      if (first) continue;
      const partial = codes.find(matches);
      if (partial || matches(line.item_name))
        first = { matched_item: line.item_name, ...(partial && { matched_code: partial }) };
    }
    return first || {};
  }

  const latestSales = sales.map((sale) => {
    const numberOfItems =
      typeof sale.number_of_items === 'number'
        ? sale.number_of_items
        : Array.isArray(sale.items)
          ? sale.items.length
          : 0;

    // Parked list and detail must agree even after the branch changes currency.
    // Keep older recent-sales responses unchanged and never convert the amount.
    return {
      ...itemHint(sale),
      ...(paged || preview ? parkedDenomination(sale) : {}),
      ...(paged || preview ? require('../helpers/receipt-picker').customerLink(sale) : {}),
      ...(preview
        ? {
            // Saved absolute reduction, including percent discounts. Never infer it from
            // the line sum because rounding and tax can also change the total.
            ...(Number.isFinite(sale.sale_extra_discount) && sale.sale_extra_discount > 0
              ? { order_discount: sale.sale_extra_discount }
              : {}),
            ...(plainCashHold(sale)
              ? {
                  cashReview: {
                    ...(parkedCounts(
                      sale,
                      sale.items.map((line) => line.item_quantity)
                    )
                      ? { editCounts: true }
                      : {}),
                    revision: sale.updated_date.toISOString(),
                    currency: sale.currencyCode,
                    digits: sale.currencyDigits,
                  },
                }
              : {}),
            ...(sellerPreview &&
            sale.sellerBranch?.length &&
            sale.salesperson_credit?.id &&
            typeof sale.salesperson_credit.name === 'string' &&
            sale.salesperson_credit.name.trim()
              ? { seller_name: sale.salesperson_credit.name.trim() }
              : {}),
            // Only the scoped item preview needs the cashier's sale note.
            // Keep payment references and free text out of the list response.
            sale_note:
              typeof sale.sales_description === 'string' ? sale.sales_description.trim() : '',
            items: (Array.isArray(sale.items) ? sale.items : []).map((line) => ({
              item_name: typeof line?.item_name === 'string' ? line.item_name : '',
              ...savedCodes(line),
              ...lineDiscount(line),
              item_unit: typeof line?.item_unit === 'string' ? line.item_unit : '',
              item_quantity: Number(line?.item_quantity),
              total_amount: line?.total_amount == null ? null : Number(line.total_amount),
            })),
          }
        : {}),
      sales_document_id: sale._id?.toString?.() || '',
      sales_id: sale.sales_id || sale.invoice_number || '',
      customer_name: sale.customer_name || '',
      sale_process: sale.sale_process || 'Add',
      number_of_items: numberOfItems,
      total_amount:
        typeof sale.sales_total === 'number'
          ? sale.sales_total
          : Number(sale.sales_total || sale.total || 0) || 0,
      payment_status: sale.payment_status || 'Paid',
      /* When this was parked, so the Parked tab can say how long it has been
         waiting. updated first: re-holding a sale touches it, and "waiting
         since the last time anyone looked at it" is the useful figure. */
      parked_at: sale.updated_date || sale.updatedAt || sale.date || sale.created_date || null,
    };
  });

  return latestSales;
};

/**
 * Core data fetch for daily sales reports. This helper runs the same
 * MongoDB queries that dailySalesReports used previously in the
 * controller, so that controllers no longer talk to the Sale model
 * directly.
 *
 * @param {{ match: Object, cancellationMatch: Object }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<{productAgg: Array, paymentAgg: Array, salesPayments: Array, taxAgg: Array, cancellationAgg: Array}>}
 */
const getDailySalesReportAggregates = async ({ match, cancellationMatch }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);

  // Older imports stored a unit cost. Checkout stores the extended line cost.
  const legacyLineCost = {
    $multiply: [toNumberExpression('$items.quantity'), toNumberExpression('$items.company_price')],
  };

  const productPipeline = [
    { $match: match },
    { $unwind: '$items' },
    {
      $addFields: {
        // Support both field name formats
        'items.name': { $ifNull: ['$items.name', '$items.item_name'] },
        'items.sku': { $ifNull: ['$items.sku', '$items.item_sku'] },
        'items.quantity': { $ifNull: ['$items.quantity', '$items.item_quantity'] },
        'items.unit_price': { $ifNull: ['$items.unit_price', '$items.item_price'] },
        'items.total': { $ifNull: ['$items.total', '$items.total_amount'] },
        'items.tax_rate': { $ifNull: ['$items.tax_rate', '$items.tax'] },
        'items.discount': { $ifNull: ['$items.discount', '$items.item_discount'] },
        'items.company_price': { $ifNull: ['$items.company_price', 0] },
        'items.tax_amount': { $ifNull: ['$items.tax_amount', 0] },
      },
    },
    {
      $group: {
        _id: {
          item_id: { $ifNull: ['$items.item_id', '$items.id'] },
          name: '$items.name',
          sku: '$items.sku',
          tax_rate: '$items.tax_rate',
        },
        totalQty: {
          $sum: {
            $toDouble: { $ifNull: ['$items.quantity', 0] },
          },
        },
        totalAmount: {
          $sum: {
            $toDouble: { $ifNull: ['$items.total', 0] },
          },
        },
        subtotal: {
          $sum: {
            $subtract: [
              { $toDouble: { $ifNull: ['$items.total', 0] } },
              { $toDouble: { $ifNull: ['$items.tax_amount', 0] } },
            ],
          },
        },
        totalCompanyPrice: {
          $sum: {
            $convert: {
              input: '$items.company_price_total',
              to: 'double',
              onNull: legacyLineCost,
              onError: legacyLineCost,
            },
          },
        },
        totalTax: {
          $sum: {
            $toDouble: { $ifNull: ['$items.tax_amount', 0] },
          },
        },
        totalDiscount: {
          $sum: {
            $toDouble: { $ifNull: ['$items.discount', 0] },
          },
        },
      },
    },
    { $sort: { totalQty: -1, totalAmount: -1 } },
  ];

  const paymentPipeline = buildDailyPaymentAggregationPipeline(match);

  const taxPipeline = [
    { $match: match },
    { $unwind: '$items' },
    {
      $addFields: {
        'items.tax_amount': { $ifNull: ['$items.tax_amount', 0] },
        'items.tax_rate': { $ifNull: ['$items.tax_rate', '$items.tax'] },
        'items.tax_name': { $ifNull: ['$items.tax_name', ''] },
        'items.tax_type': { $ifNull: ['$items.tax_type', 'inclusive'] },
      },
    },
    {
      $match: {
        'items.tax_amount': { $gt: 0 },
      },
    },
    {
      $group: {
        _id: {
          tax_rate: '$items.tax_rate',
          tax_name: '$items.tax_name',
          tax_type: '$items.tax_type',
        },
        tax_amount: {
          $sum: {
            $toDouble: { $ifNull: ['$items.tax_amount', 0] },
          },
        },
      },
    },
    { $sort: { tax_amount: -1 } },
  ];

  const cancellationPipeline = [
    { $match: cancellationMatch },
    { $unwind: '$changes' },
    { $unwind: '$changes.items' },
    {
      $match: {
        'changes.items.process': 'cancel',
      },
    },
    {
      $group: {
        _id: {
          table_number: { $ifNull: ['$table_number', ''] },
          item_name: { $ifNull: ['$changes.items.item_name', ''] },
        },
        cancel_count: {
          $sum: {
            $toDouble: { $ifNull: ['$changes.items.item_quantity', 0] },
          },
        },
        cancel_amount: {
          $sum: {
            $toDouble: { $ifNull: ['$changes.items.total', 0] },
          },
        },
      },
    },
    {
      $match: {
        '_id.table_number': { $ne: '' },
      },
    },
    { $sort: { cancel_amount: -1 } },
  ];

  const [productAgg, paymentAgg, salesPayments, taxAgg, cancellationAgg] = await Promise.all([
    salesRepository.aggregate(productPipeline, { SaleModel: Model }),
    salesRepository.aggregate(paymentPipeline, { SaleModel: Model }),
    salesRepository.find(
      match,
      'dine_type table_id table_number person_count extra_discount sale_extra_discount extra_discount_type items total sales_total multi_payment payment_mode payments',
      { SaleModel: Model }
    ),
    salesRepository.aggregate(taxPipeline, { SaleModel: Model }),
    salesRepository.aggregate(cancellationPipeline, { SaleModel: Model }),
  ]);

  return { productAgg, paymentAgg, salesPayments, taxAgg, cancellationAgg };
};

/**
 * Aggregation helper for the PDF variant of the daily sales report.
 * Mirrors the pipelines previously in sales.controller#dailyReportPdf
 * while keeping controllers free of direct model access.
 *
 * @param {{ match: Object }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<{ productAgg: Array, paymentAgg: Array, taxAgg: Array }>}
 */
const getDailyReportPdfAggregates = async ({ match, currency }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);

  const productAgg = await salesRepository.aggregate(
    [
      { $match: match },
      { $unwind: '$items' },
      {
        $addFields: {
          'items.name': { $ifNull: ['$items.name', '$items.item_name'] },
          'items.sku': { $ifNull: ['$items.sku', '$items.item_sku'] },
          'items.quantity': { $ifNull: ['$items.quantity', '$items.item_quantity'] },
          'items.unit_price': { $ifNull: ['$items.unit_price', '$items.item_price'] },
          'items.total': { $ifNull: ['$items.total', '$items.total_amount'] },
          'items.discount': { $ifNull: ['$items.discount', '$items.item_discount'] },
        },
      },
      {
        $group: {
          _id: {
            item_id: { $ifNull: ['$items.item_id', '$items.id'] },
            name: '$items.name',
            // A price revision or line override must not change the unit
            // price displayed for other receipts of the same product.
            price: { $toDouble: { $ifNull: ['$items.unit_price', 0] } },
            sku: '$items.sku',
          },
          totalQty: {
            $sum: { $toDouble: { $ifNull: ['$items.quantity', 0] } },
          },
          totalAmount: {
            $sum: { $toDouble: { $ifNull: ['$items.total', 0] } },
          },
          unitPrice: {
            $first: { $toDouble: { $ifNull: ['$items.unit_price', 0] } },
          },
          totalDiscount: {
            $sum: { $toDouble: { $ifNull: ['$items.discount', 0] } },
          },
          totalTax: {
            $sum: { $toDouble: { $ifNull: ['$items.tax_amount', 0] } },
          },
        },
      },
      { $sort: { totalQty: -1, '_id.name': 1, '_id.sku': 1, '_id.price': 1 } },
    ],
    { SaleModel: Model }
  );

  const paymentAgg = await salesRepository.aggregate(buildDailyPaymentAggregationPipeline(match), {
    SaleModel: Model,
  });

  const taxAgg = await salesRepository.aggregate(
    [
      { $match: match },
      { $unwind: '$items' },
      {
        $addFields: {
          'items.tax_amount': { $ifNull: ['$items.tax_amount', 0] },
          'items.tax_rate': { $ifNull: ['$items.tax_rate', '$items.tax'] },
          'items.tax_name': { $ifNull: ['$items.tax_name', ''] },
        },
      },
      {
        $match: {
          'items.tax_amount': { $gt: 0 },
        },
      },
      {
        $group: {
          _id: {
            tax_rate: '$items.tax_rate',
            tax_name: '$items.tax_name',
          },
          tax_amount: {
            $sum: {
              $toDouble: { $ifNull: ['$items.tax_amount', 0] },
            },
          },
        },
      },
      { $sort: { tax_amount: -1 } },
    ],
    { SaleModel: Model }
  );

  // Aggregate extra discount for PDF (mirrors dailySalesReports logic)
  const salesPayments = await salesRepository.find(
    match,
    'extra_discount sale_extra_discount extra_discount_type currencyCode currencyDigits',
    { SaleModel: Model }
  );

  // A single-currency PDF must never add unlike amounts or silently
  // relabel historical receipts using today's branch settings.
  const { currencyCode, currencyFractionDigits } = require('../utils/currency-label');
  const denominations = new Map();
  for (const receipt of salesPayments) {
    const code = currencyCode(receipt.currencyCode || currency);
    const digits =
      Number.isInteger(receipt.currencyDigits) &&
      receipt.currencyDigits >= 0 &&
      receipt.currencyDigits <= 4
        ? receipt.currencyDigits
        : currencyFractionDigits(code);
    denominations.set(code + '/' + digits, { code, digits });
  }
  const denomination = denominations.values().next().value;
  const digits = denomination?.digits ?? currencyFractionDigits(currency);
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
    extra_discount_total: round2(data.extra_discount_total, digits),
    sale_extra_discount_total: round2(data.sale_extra_discount_total, digits),
    count_sales: data.count_sales,
  }));

  const extraDiscountSummary = {
    total_extra_discount: round2(totalExtraDiscount, digits),
    total_sale_extra_discount: round2(totalSaleExtraDiscount, digits),
    by_type: extraDiscountByType,
  };

  return {
    productAgg,
    paymentAgg,
    taxAgg,
    extraDiscountSummary,
    denomination,
    mixedCurrencies: denominations.size > 1,
  };
};

/**
 * Aggregation helper for the graphical sales report.
 * Mirrors the pipelines and debug queries previously in
 * sales.controller#salesGraphicalReports while keeping controllers
 * free of direct model access.
 *
 * @param {{ match: Object, validBranchIds: Array }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<Array>} chart data for the graphical report
 */
const getSalesGraphicalReportData = async ({ match, validBranchIds }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);
  let timezone = process.env.DEFAULT_TIMEZONE || 'UTC';
  if (Array.isArray(validBranchIds) && validBranchIds.length === 1) {
    try {
      const branchDoc = await branchesRepository.findById(validBranchIds[0], {
        select: 'time_zone',
        lean: true,
      });
      if (branchDoc?.time_zone) {
        timezone = branchDoc.time_zone;
      }
    } catch (error) {
      console.warn('getSalesGraphicalReportData: Branch lookup failed', error);
    }
  }

  const normalizedItemTotalExpr = toNumberExpression({
    $ifNull: ['$items.total', { $ifNull: ['$items.total_amount', 0] }],
  });
  const normalizedQuantityExpr = toNumberExpression({
    $ifNull: ['$items.quantity', { $ifNull: ['$items.item_quantity', 0] }],
  });
  const normalizedUnitCompanyPriceExpr = toNumberExpression({
    $ifNull: ['$items.company_price', { $ifNull: ['$item_info.company_price', 0] }],
  });
  const normalizedCompanyPriceExpr = {
    $cond: [
      {
        $and: [
          { $ne: ['$items.company_price_total', null] },
          { $ne: ['$items.company_price_total', ''] },
        ],
      },
      toNumberExpression('$items.company_price_total'),
      {
        $multiply: [normalizedQuantityExpr, normalizedUnitCompanyPriceExpr],
      },
    ],
  };

  const pipeline = [
    { $match: match },
    { $unwind: '$items' },
    {
      $lookup: {
        from: 'items',
        localField: 'items.item',
        foreignField: '_id',
        as: 'item_info',
      },
    },
    {
      $unwind: {
        path: '$item_info',
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $set: {
        normalizedDate: {
          $ifNull: ['$date', { $ifNull: ['$updatedAt', '$createdAt'] }],
        },
        normalizedItemTotal: normalizedItemTotalExpr,
        normalizedCompanyPrice: normalizedCompanyPriceExpr,
      },
    },
    {
      $match: { normalizedDate: { $ne: null } },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$normalizedDate',
            timezone,
          },
        },
        totalSales: { $sum: '$normalizedItemTotal' },
        averageSale: { $avg: '$normalizedItemTotal' },
        totalTax: { $sum: { $ifNull: ['$items.tax', 0] } },
        totalCompanyPrice: { $sum: '$normalizedCompanyPrice' },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        _id: 0,
        date: '$_id',
        sales: { $round: ['$totalSales', 2] },
        avg: { $round: ['$averageSale', 2] },
        profit: {
          $round: [
            {
              $subtract: [
                { $subtract: ['$totalSales', '$totalTax'] }, // Net sales (sales - tax)
                '$totalCompanyPrice', // Subtract COGS
              ],
            },
            2,
          ],
        },
      },
    },
  ];

  const chartData = await salesRepository.aggregate(pipeline, {
    SaleModel: Model,
  });
  return chartData;
};

/**
 * Aggregation helper for legacy /sales/salesSummaryReports.
 * Runs the same diagnostics and aggregation pipelines that
 * sales.controller#salesSummaryReports previously executed,
 * and returns the final shaped summary object.
 *
 * @param {{ match: Object, branchObjectIds: Array }} params
 * @param {Object} options
 * @param {mongoose.Model} [options.SaleModel]
 * @returns {Promise<Object>} summary result
 */
const getSalesSummaryReportsData = async ({ match, branchObjectIds }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);
  const salesAgg = await salesRepository.aggregate(
    [
      { $match: match },
      {
        $group: {
          _id: {
            currency: { $ifNull: ['$currencyCode', '$currency_code'] },
            dineType: '$dine_type',
          },
          precision: { $max: '$currencyDigits' },
          sales_include_tax: {
            $sum: {
              $toDouble: {
                $ifNull: ['$sales_total', { $ifNull: ['$total', 0] }],
              },
            },
          },
          total_tax: {
            $sum: {
              $toDouble: {
                $ifNull: ['$tax', { $ifNull: ['$sales_tax', 0] }],
              },
            },
          },
          total_discount: {
            $sum: {
              $toDouble: {
                $ifNull: ['$discount', { $ifNull: ['$sales_discount', 0] }],
              },
            },
          },
          total_cogs: {
            $sum: {
              $toDouble: {
                $ifNull: ['$total_companyprice', { $ifNull: ['$sales_total_company_price', 0] }],
              },
            },
          },
          refunds: {
            $sum: {
              $toDouble: {
                $ifNull: ['$items_return_total', { $ifNull: ['$return_total', 0] }],
              },
            },
          },
          sale_count: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: '$_id.currency',
          precision: { $max: '$precision' },
          sales_include_tax: { $sum: '$sales_include_tax' },
          total_tax: { $sum: '$total_tax' },
          total_discount: { $sum: '$total_discount' },
          total_cogs: { $sum: '$total_cogs' },
          refunds: { $sum: '$refunds' },
          orders: {
            $push: {
              _id: '$_id.dineType',
              total_sales: '$sales_include_tax',
              sale_count: '$sale_count',
            },
          },
        },
      },
      { $sort: { _id: 1 } },
    ],
    { SaleModel: Model }
  );

  // A till can change currency. Keep unlabelled legacy sales separate and
  // derive all totals and order counts from the same filtered snapshot.
  const groups = salesAgg.map(formatSummary);
  if (groups.length < 2) return groups[0] || formatSummary({});
  return { currencyGroups: groups };
};

function formatSummary(summary) {
  const digits =
    Number.isInteger(summary.precision) && summary.precision >= 0 && summary.precision <= 4
      ? summary.precision
      : 2;
  const money = (amount) => round2(amount, digits);
  const orderTypeAgg = (summary.orders || []).sort((a, b) => b.total_sales - a.total_sales);
  const sales_include_tax = summary.sales_include_tax || 0;
  const total_tax = summary.total_tax || 0;
  const sales_exclude_tax = sales_include_tax - total_tax;
  const discounts = summary.total_discount || 0;
  const refunds = summary.refunds || 0;

  // The saved invoice total already includes the checkout discount.
  // Show that discount separately without subtracting it from revenue again.
  const net_sales = sales_exclude_tax - refunds;

  // COGS is already aggregated as Σ(Qty Sold × Cost Price) into total_companyprice
  const cogs = summary.total_cogs || 0;

  // Profit (Gross Profit) = Net Sales − COGS
  const gross_profit = net_sales - cogs;

  const order_type_summary = orderTypeAgg.map((item) => ({
    dine_type: item._id || 'Unknown',
    total_sales: money(item.total_sales || 0),
    sale_count: item.sale_count || 0,
  }));

  return {
    currencyCode: summary._id || '',
    currencyDigits: digits,
    sales_include_tax: money(sales_include_tax),
    sales_exclude_tax: money(sales_exclude_tax),
    net_sales: money(net_sales),
    net_sales_tax: money(total_tax),
    discounts: money(discounts),
    gross_profit: money(gross_profit),
    refunds: money(refunds),
    cogs: money(cogs),
    order_type_summary,
  };
}

module.exports = {
  parkedCounts,
  plainCashBasket,
  processSale,
  previewSale: (data, context, pointsPreview) =>
    processSale(data, '', 'Add', context, { preview: true, pointsPreview }),
  getTablesWithActiveOrders,
  enrichSaleContext,
  getSaleById,
  updateSaleStatus,
  processSalePayment,
  getSalesSummary,
  getSalesByProduct,
  getLatestSales,
  getBranchById,
  getReportServingPeriods,
  getDailySalesReportAggregates,
  getDailyReportPdfAggregates,
  getSalesGraphicalReportData,
  getSalesSummaryReportsData,
  getSalesReportsData: async ({ match, page, limit, branch }, { SaleModel } = {}) => {
    const Model = getModel(SaleModel);

    /*
     * How this shop reads dates, and what clock its day runs on.
     *
     * Passed in rather than looked up here, because the caller already has the
     * branch and a service that fetches its own settings is a service that does
     * it once per row. With no branch given this falls back to the documented
     * defaults rather than to whatever the server happens to be set to.
     */
    const display = require('../utils/date-preference').dateDisplay(branch);

    const pipeline = [
      { $match: match },
      {
        $facet: {
          metadata: [
            { $count: 'total' },
            {
              $addFields: {
                current_page: page,
                per_page: limit,
                total_pages: {
                  $ceil: {
                    $divide: ['$total', limit],
                  },
                },
              },
            },
          ],
          data: [
            { $sort: { updated_date: -1 } },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            {
              $addFields: {
                dateValue: { $ifNull: ['$date', '$updated_date'] },
              },
            },
            {
              /*
               * The date as this shop asked to see it.
               *
               * This printed month-first whatever the setting said, so a report
               * dated 08/03/2026 in a Goa shop read as 8 March and meant 3
               * August - five months out, on a document used for accounting and
               * for settling arguments with customers. The timezone was fixed
               * too, which is worse: it decides which day a 9:30pm sale lands
               * on, and getting it wrong moves the last hours of trade onto
               * tomorrow's sheet.
               */
              $addFields: {
                string_date: {
                  $dateToString: {
                    format: display.format,
                    date: '$dateValue',
                    timezone: display.timezone,
                  },
                },
              },
            },
            {
              $project: {
                _id: 1,
                sales_id: 1,
                currencyCode: 1,
                currency_code: 1,
                currencyDigits: 1,
                customer_name: 1,
                customer_phone: 1,
                items_total: 1,
                extra_discount: 1,
                number_of_items: 1,
                updated_date: 1,
                string_date: 1,
                items: 1,
                tax: 1,
                discount: 1,
              },
            },
          ],
        },
      },
      {
        $project: {
          total: { $ifNull: [{ $arrayElemAt: ['$metadata.total', 0] }, 0] },
          current_page: {
            $ifNull: [{ $arrayElemAt: ['$metadata.current_page', 0] }, page],
          },
          per_page: {
            $ifNull: [{ $arrayElemAt: ['$metadata.per_page', 0] }, limit],
          },
          total_pages: {
            $ifNull: [{ $arrayElemAt: ['$metadata.total_pages', 0] }, 0],
          },
          list: '$data',
        },
      },
    ];

    const [result] = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });

    return (
      result || {
        list: [],
        total: 0,
        current_page: page,
        per_page: limit,
        total_pages: 0,
      }
    );
  },
  getInstantSalesReportsData: async ({ match, page, limit, branch }, { SaleModel } = {}) => {
    const Model = getModel(SaleModel);
    const skip = (page - 1) * limit;

    const display = require('../utils/date-preference').dateDisplay(branch);
    const itemsPipeline = [
      { $match: match },
      { $unwind: '$items' },
      { $match: { 'items.item_status': 'instant' } },
      { $sort: { date: -1 } },
      { $skip: skip },
      { $limit: limit },
      {
        $project: {
          _id: 1,
          sales_id: 1,
          currencyCode: 1,
          currency_code: 1,
          currencyDigits: 1,
          date: 1,
          string_date: {
            $dateToString: {
              format: display.format,
              date: { $ifNull: ['$date', '$updated_date'] },
              timezone: display.timezone,
            },
          },
          customer_name: 1,
          user_name: 1,
          item_name: '$items.item_name',
          item_quantity: '$items.item_quantity',
          total_amount: '$items.total_amount',
          item_status: '$items.item_status',
        },
      },
    ];

    const countPipeline = [
      { $match: match },
      { $unwind: '$items' },
      { $match: { 'items.item_status': 'instant' } },
      { $count: 'total' },
    ];

    const [itemsList, countResult] = await Promise.all([
      salesRepository.aggregate(itemsPipeline, { SaleModel: Model }),
      salesRepository.aggregate(countPipeline, { SaleModel: Model }),
    ]);

    const total =
      Array.isArray(countResult) && countResult.length > 0 ? countResult[0].total || 0 : 0;

    return { itemsList, total };
  },
  /*
   * groupByFamily (V1 tail): an optional READING view - the same per-line
   * numbers, rolled up by variant_group_id where one exists. Per the
   * reporting invariant, this changes no stored number and no default:
   * off, every variant is its own row exactly as always; exports never
   * pass the flag.
   */
  /*
   * Tax summary by rate (T3): the filing shape for the whole single-VAT
   * family - period totals per rate class, net/tax/gross, with untaxed
   * lines in their own zero bucket. Reads the SAME stored per-line values
   * every other report reads; per the reporting rules nothing here
   * recomputes tax, it only sums what the sale wrote.
   */
  getTaxSummaryReportData: async ({ match }, { SaleModel } = {}) => {
    const Model = getModel(SaleModel);
    const pipeline = [
      { $match: match },
      { $unwind: '$items' },
      {
        $set: {
          _tax_amount: { $toDouble: { $ifNull: ['$items.tax_amount', 0] } },
          _gross: { $toDouble: { $ifNull: ['$items.total_amount', 0] } },
          _rate: { $toDouble: { $ifNull: ['$items.tax_rate', { $ifNull: ['$items.tax', 0] }] } },
          _name: { $ifNull: ['$items.tax_name', ''] },
        },
      },
      {
        $group: {
          _id: { rate: '$_rate', name: '$_name' },
          tax: { $sum: '$_tax_amount' },
          gross: { $sum: '$_gross' },
          lines: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          rate: '$_id.rate',
          tax_name: '$_id.name',
          tax: 1,
          gross: 1,
          net: { $subtract: ['$gross', '$tax'] },
          lines: 1,
        },
      },
      { $sort: { rate: -1, tax_name: 1 } },
    ];
    const rows = await salesRepository.aggregate(pipeline, { SaleModel: Model });
    return { rows: Array.isArray(rows) ? rows : [] };
  },

  getItemSalesReportTableData: async (
    { match, skip, limit, groupByFamily, itemId },
    { SaleModel } = {}
  ) => {
    const Model = getModel(SaleModel);

    const financial = lineFinancialExpressions();
    const normalizedItemTotalExpr = financial.gross;

    const normalizedQuantityExpr = toNumberExpression({
      $ifNull: [
        '$items.quantity',
        {
          $ifNull: [
            '$items.item_quantity',
            {
              $ifNull: ['$items.qty', { $ifNull: ['$items.number_of_items', 0] }],
            },
          ],
        },
      ],
    });

    const normalizedCompanyPriceExpr = financial.cost;

    const normalizedNameExpr = {
      $ifNull: [
        '$items.name',
        {
          $ifNull: [
            '$items.item_name',
            {
              $ifNull: [
                '$item_info.name',
                {
                  $ifNull: ['$item_info.item_name', '$item_info.label'],
                },
              ],
            },
          ],
        },
      ],
    };

    const normalizedItemIdExpr = {
      $ifNull: ['$items.item', { $ifNull: ['$items.item_id', '$item_info._id'] }],
    };

    // Normalised per-line tax amount so we can derive a tax-exclusive
    // base from the stored line total:
    //   net_line = line_total - tax_amount
    // This works for both inclusive and exclusive tax types because the
    // underlying sale calculation always stores `total_amount` including
    // tax and `tax_amount` as the corresponding tax component.
    const normalizedTaxAmountExpr = financial.tax;

    const pipeline = [
      { $match: match },
      ...saleFinancialStages(),
      { $unwind: '$items' },
      ...(itemId
        ? [
            {
              $match: {
                $expr: {
                  $eq: [
                    {
                      $convert: {
                        input: { $ifNull: ['$items.item', '$items.item_id'] },
                        to: 'string',
                        onError: '',
                        onNull: '',
                      },
                    },
                    itemId,
                  ],
                },
              },
            },
          ]
        : []),
      {
        $lookup: {
          from: 'items',
          localField: 'items.item',
          foreignField: '_id',
          as: 'item_info',
        },
      },
      {
        $unwind: {
          path: '$item_info',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $set: {
          normalizedItemTotal: normalizedItemTotalExpr,
          normalizedQuantity: normalizedQuantityExpr,
          normalizedCompanyPrice: normalizedCompanyPriceExpr,
          normalizedItemName: normalizedNameExpr,
          normalizedItemId: normalizedItemIdExpr,
          tax_amount: normalizedTaxAmountExpr,
        },
      },
      {
        $group: groupByFamily
          ? {
              // Family members share their group id as the key; everything
              // else keys exactly as before. The summed inputs are the SAME
              // per-line values the default view sums.
              _id: {
                $ifNull: [
                  '$item_info.variant_group_id',
                  { $ifNull: ['$normalizedItemId', '$normalizedItemName'] },
                ],
              },
              name: {
                $first: { $ifNull: ['$item_info.variant_parent_name', '$normalizedItemName'] },
              },
              family_members: {
                $addToSet: { $ifNull: ['$normalizedItemId', '$normalizedItemName'] },
              },
              total_amount: { $sum: '$normalizedItemTotal' },
              item_quantity: { $sum: '$normalizedQuantity' },
              total_company_price: { $sum: '$normalizedCompanyPrice' },
              total_tax_amount: { $sum: '$tax_amount' },
              sales_avg: { $avg: '$normalizedItemTotal' },
              sales_count: { $sum: 1 },
            }
          : {
              _id: { $ifNull: ['$normalizedItemId', '$normalizedItemName'] },
              name: { $first: '$normalizedItemName' },
              total_amount: { $sum: '$normalizedItemTotal' },
              item_quantity: { $sum: '$normalizedQuantity' },
              total_company_price: { $sum: '$normalizedCompanyPrice' },
              total_tax_amount: { $sum: '$tax_amount' },
              sales_avg: { $avg: '$normalizedItemTotal' },
              sales_count: { $sum: 1 },
            },
      },
      ...(groupByFamily ? [{ $set: { family_members: { $size: '$family_members' } } }] : []),
      {
        $set: {
          sales_profit: {
            $subtract: [
              { $subtract: ['$total_amount', '$total_tax_amount'] },
              '$total_company_price',
            ],
          },
          item_id: {
            $cond: [
              {
                $and: [{ $ne: ['$_id', null] }, { $ne: ['$_id', ''] }],
              },
              {
                $cond: [{ $eq: [{ $type: '$_id' }, 'objectId'] }, { $toString: '$_id' }, '$_id'],
              },
              null,
            ],
          },
        },
      },
      { $sort: { item_quantity: -1, total_amount: -1, name: 1 } },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [{ $skip: skip }, { $limit: limit }],
        },
      },
      {
        $project: {
          total: { $ifNull: [{ $arrayElemAt: ['$metadata.total', 0] }, 0] },
          list: '$data',
        },
      },
    ];

    const [result] = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });
    const total = result?.total || 0;
    const list = Array.isArray(result?.list) ? result.list : [];

    return { total, list };
  },
  getCategorySalesReportTableData: async (
    { match, skip, limit, requestedCategoryId },
    { SaleModel } = {}
  ) => {
    const Model = getModel(SaleModel);

    const normalizedItemTotalExpr = toNumberExpression({
      $ifNull: [
        '$items.total',
        {
          $ifNull: ['$items.total_amount', { $ifNull: ['$items.items_total', 0] }],
        },
      ],
    });

    const normalizedQuantityExpr = toNumberExpression({
      $ifNull: [
        '$items.quantity',
        {
          $ifNull: [
            '$items.item_quantity',
            {
              $ifNull: ['$items.qty', { $ifNull: ['$items.number_of_items', 0] }],
            },
          ],
        },
      ],
    });

    const normalizedUnitCompanyPriceExpr = toNumberExpression({
      $ifNull: [
        '$items.company_price_total',
        {
          $ifNull: ['$items.company_price', { $ifNull: ['$items.item_company_price', 0] }],
        },
      ],
    });

    const normalizedCompanyPriceExpr = {
      $cond: [
        {
          $and: [
            { $ne: ['$items.company_price_total', null] },
            { $ne: ['$items.company_price_total', ''] },
            { $eq: ['$items.quantity', null] },
          ],
        },
        toNumberExpression('$items.company_price_total'),
        {
          $multiply: ['$normalizedQuantity', '$normalizedUnitCompanyPrice'],
        },
      ],
    };

    // Normalised per-line tax amount so that we can
    // compute profit using totals **excluding** tax
    // at the category level. This mirrors the logic
    // used in getItemSalesReportTableData.
    const normalizedTaxAmountExpr = toNumberExpression({
      $ifNull: ['$items.tax_amount', 0],
    });

    const normalizedCategoryIdExpr = {
      $let: {
        vars: {
          candidate: {
            $ifNull: [
              '$items.category_id',
              {
                $ifNull: [
                  '$items.categoryId',
                  {
                    $ifNull: ['$items.category._id', { $ifNull: ['$items.category.id', null] }],
                  },
                ],
              },
            ],
          },
        },
        in: {
          $cond: [
            {
              $and: [{ $ne: ['$$candidate', null] }, { $ne: ['$$candidate', ''] }],
            },
            {
              $cond: [
                { $eq: [{ $type: '$$candidate' }, 'objectId'] },
                { $toString: '$$candidate' },
                '$$candidate',
              ],
            },
            null,
          ],
        },
      },
    };

    const normalizedCategoryNameExpr = {
      $ifNull: [
        '$items.category_name',
        {
          $ifNull: [
            '$items.categoryName',
            {
              $ifNull: ['$items.category.name', { $ifNull: ['$items.category', ''] }],
            },
          ],
        },
      ],
    };

    const pipeline = [
      { $match: match },
      { $unwind: '$items' },
      {
        $addFields: {
          normalizedCategoryId: normalizedCategoryIdExpr,
          normalizedCategoryName: normalizedCategoryNameExpr,
          normalizedItemTotal: normalizedItemTotalExpr,
          normalizedQuantity: normalizedQuantityExpr,
          normalizedUnitCompanyPrice: normalizedUnitCompanyPriceExpr,
          tax_amount: normalizedTaxAmountExpr,
        },
      },
      {
        $addFields: {
          normalizedCompanyPrice: normalizedCompanyPriceExpr,
        },
      },
    ];

    if (requestedCategoryId) {
      pipeline.push({
        $match: { normalizedCategoryId: requestedCategoryId },
      });
    }

    pipeline.push(
      {
        $group: {
          _id: {
            category_id: '$normalizedCategoryId',
            category_name: '$normalizedCategoryName',
          },
          total_amount: { $sum: '$normalizedItemTotal' },
          item_quantity: { $sum: '$normalizedQuantity' },
          total_company_price: { $sum: '$normalizedCompanyPrice' },
          total_tax_amount: { $sum: '$tax_amount' },
          sales_count: { $sum: 1 },
        },
      },
      {
        $set: {
          // Profit should **exclude** tax. We derive a
          // tax-exclusive category total as
          //   total_amount_without_tax = total_amount - total_tax_amount
          // and subtract the aggregated company cost.
          sales_profit: {
            $subtract: [
              { $subtract: ['$total_amount', '$total_tax_amount'] },
              '$total_company_price',
            ],
          },
          // Option A: Avg.Sale = Total Sale / Total No. Of Item Sold
          sales_avg: {
            $cond: [
              { $gt: ['$item_quantity', 0] },
              { $divide: ['$total_amount', '$item_quantity'] },
              0,
            ],
          },
          category_id: '$_id.category_id',
          category_name: '$_id.category_name',
        },
      },
      {
        $sort: {
          total_amount: -1,
          item_quantity: -1,
          category_name: 1,
        },
      },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [{ $skip: skip }, { $limit: limit }],
        },
      },
      {
        $project: {
          total: { $ifNull: [{ $arrayElemAt: ['$metadata.total', 0] }, 0] },
          list: '$data',
        },
      }
    );

    const [result] = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });
    const total = result?.total || 0;
    const list = Array.isArray(result?.list) ? result.list : [];

    return { total, list };
  },
  getSupplierSalesReportTableData: async (
    { match, skip, limit, requestedSupplierId },
    { SaleModel } = {}
  ) => {
    const Model = getModel(SaleModel);

    const normalizedItemTotalExpr = toNumberExpression({
      $ifNull: [
        '$items.total',
        {
          $ifNull: ['$items.total_amount', { $ifNull: ['$items.items_total', 0] }],
        },
      ],
    });

    const normalizedQuantityExpr = toNumberExpression({
      $ifNull: [
        '$items.quantity',
        {
          $ifNull: [
            '$items.item_quantity',
            {
              $ifNull: ['$items.qty', { $ifNull: ['$items.number_of_items', 0] }],
            },
          ],
        },
      ],
    });

    const normalizedUnitCompanyPriceExpr = toNumberExpression({
      $ifNull: ['$items.company_price', { $ifNull: ['$items.item_company_price', 0] }],
    });

    const normalizedCompanyPriceExpr = {
      $cond: [
        {
          $and: [
            { $ne: ['$items.company_price_total', null] },
            { $ne: ['$items.company_price_total', ''] },
          ],
        },
        toNumberExpression('$items.company_price_total'),
        {
          $multiply: ['$normalizedQuantity', '$normalizedUnitCompanyPrice'],
        },
      ],
    };

    const normalizedSupplierIdExpr = {
      $let: {
        vars: {
          candidate: {
            $ifNull: [
              '$items.supplier_id',
              {
                $ifNull: [
                  '$items.supplierId',
                  {
                    $ifNull: ['$items.supplier._id', { $ifNull: ['$items.supplier.id', null] }],
                  },
                ],
              },
            ],
          },
        },
        in: {
          $cond: [
            {
              $and: [{ $ne: ['$$candidate', null] }, { $ne: ['$$candidate', ''] }],
            },
            {
              $cond: [
                { $eq: [{ $type: '$$candidate' }, 'objectId'] },
                { $toString: '$$candidate' },
                '$$candidate',
              ],
            },
            null,
          ],
        },
      },
    };

    const normalizedSupplierNameExpr = {
      $ifNull: [
        '$items.supplier_name',
        {
          $ifNull: [
            '$items.supplierName',
            {
              $ifNull: ['$items.supplier.name', { $ifNull: ['$items.supplier', ''] }],
            },
          ],
        },
      ],
    };

    const pipeline = [
      { $match: match },
      { $unwind: '$items' },
      {
        $addFields: {
          normalizedSupplierId: normalizedSupplierIdExpr,
          normalizedSupplierName: normalizedSupplierNameExpr,
          normalizedItemTotal: normalizedItemTotalExpr,
          normalizedQuantity: normalizedQuantityExpr,
          normalizedUnitCompanyPrice: normalizedUnitCompanyPriceExpr,
          // Sale-level fields for profit calculation (matches PHP)
          salesTotalNum: toNumberExpression({ $ifNull: ['$items_total', 0] }),
          taxNum: toNumberExpression({ $ifNull: ['$tax', 0] }),
          companyPriceTotalNum: toNumberExpression({ $ifNull: ['$items.company_price_total', 0] }),
        },
      },
      {
        $addFields: {
          normalizedCompanyPrice: normalizedCompanyPriceExpr,
        },
      },
    ];

    if (requestedSupplierId) {
      pipeline.push({
        $match: { normalizedSupplierId: requestedSupplierId },
      });
    }

    pipeline.push(
      {
        $group: {
          _id: {
            supplier_id: '$normalizedSupplierId',
            supplier_name: '$normalizedSupplierName',
          },
          total_amount: { $sum: '$normalizedItemTotal' },
          item_quantity: { $sum: '$normalizedQuantity' },
          total_company_price: { $sum: '$normalizedCompanyPrice' },
          // Gross profit matching PHP: (sales_total - tax) - company_price per item
          profit: {
            $sum: {
              $subtract: [
                { $subtract: ['$salesTotalNum', { $add: ['$taxNum'] }] },
                '$companyPriceTotalNum',
              ],
            },
          },
          sales_avg: { $avg: '$normalizedItemTotal' },
          sales_count: { $sum: 1 },
        },
      },
      {
        $set: {
          sales_profit: '$profit',
          supplier_id: '$_id.supplier_id',
          supplier_name: '$_id.supplier_name',
        },
      },
      {
        $sort: {
          total_amount: -1,
          item_quantity: -1,
          supplier_name: 1,
        },
      },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [{ $skip: skip }, { $limit: limit }],
        },
      },
      {
        $project: {
          total: { $ifNull: [{ $arrayElemAt: ['$metadata.total', 0] }, 0] },
          list: '$data',
        },
      }
    );

    const [result] = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });
    const total = result?.total || 0;
    const list = Array.isArray(result?.list) ? result.list : [];

    return { total, list };
  },
  getCustomerSalesReportTableData: async ({ match, skip, limit, unit }, { SaleModel } = {}) => {
    const Model = getModel(SaleModel);

    const normalizedSaleTotalExpr = toNumberExpression({
      $ifNull: ['$sales_total', { $ifNull: ['$total', { $ifNull: ['$items_total', 0] }] }],
    });

    const normalizedRefundExpr = toNumberExpression({
      $ifNull: ['$items_return_total', { $ifNull: ['$return_total', 0] }],
    });

    const normalizedCustomerIdExpr = {
      $let: {
        vars: {
          candidate: {
            $ifNull: [
              '$customer',
              { $ifNull: ['$customer_id', { $ifNull: ['$customerId', null] }] },
            ],
          },
        },
        in: {
          $cond: [
            {
              $and: [{ $ne: ['$$candidate', null] }, { $ne: ['$$candidate', ''] }],
            },
            {
              $cond: [
                { $eq: [{ $type: '$$candidate' }, 'objectId'] },
                { $toString: '$$candidate' },
                '$$candidate',
              ],
            },
            null,
          ],
        },
      },
    };

    const pipeline = [
      { $match: match },
      {
        $addFields: {
          normalizedSaleTotal: normalizedSaleTotalExpr,
          normalizedRefundTotal: normalizedRefundExpr,
          normalizedCustomerId: normalizedCustomerIdExpr,
          normalizedCustomerName: {
            $ifNull: ['$customer_name', ''],
          },
          normalizedCustomerPhone: {
            $ifNull: ['$customer_phone', ''],
          },
        },
      },
      {
        $group: {
          _id: {
            customer_id: '$normalizedCustomerId',
            customer_name: '$normalizedCustomerName',
            customer_phone: '$normalizedCustomerPhone',
          },
          sales_payment: { $sum: '$normalizedSaleTotal' },
          refund_payment: { $sum: '$normalizedRefundTotal' },
          // Check stored invoice units across the entire result, including other pages.
          unitConflict: {
            $max: {
              $or: [
                { $ne: [{ $ifNull: ['$currencyCode', unit.currencyCode] }, unit.currencyCode] },
                {
                  $ne: [{ $ifNull: ['$currencyDigits', unit.currencyDigits] }, unit.currencyDigits],
                },
              ],
            },
          },
          sales_count: { $sum: 1 },
          sales_avg: { $avg: '$normalizedSaleTotal' },
        },
      },
      {
        $sort: {
          sales_payment: -1,
          sales_count: -1,
          '_id.customer_name': 1,
          '_id.customer_id': 1,
          '_id.customer_phone': 1,
        },
      },
      {
        $facet: {
          metadata: [
            { $group: { _id: null, total: { $sum: 1 }, unitConflict: { $max: '$unitConflict' } } },
          ],
          data: [{ $skip: skip }, { $limit: limit }],
        },
      },
      {
        $project: {
          total: { $ifNull: [{ $arrayElemAt: ['$metadata.total', 0] }, 0] },
          list: '$data',
          unitConflict: { $arrayElemAt: ['$metadata.unitConflict', 0] },
        },
      },
    ];

    const [result] = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });
    const total = result?.total || 0;
    const list = Array.isArray(result?.list) ? result.list : [];

    return { total, list, unitConflict: result?.unitConflict === true };
  },
  getItemGraphicalReportsData: async ({ match }, { SaleModel } = {}) => {
    const Model = getModel(SaleModel);

    const normalizedItemTotalExpr = toNumberExpression({
      $ifNull: [
        '$items.total',
        {
          $ifNull: ['$items.total_amount', { $ifNull: ['$items.items_total', 0] }],
        },
      ],
    });

    const normalizedQuantityExpr = toNumberExpression({
      $ifNull: [
        '$items.quantity',
        {
          $ifNull: [
            '$items.item_quantity',
            {
              $ifNull: ['$items.qty', { $ifNull: ['$items.number_of_items', 0] }],
            },
          ],
        },
      ],
    });

    const normalizedNameExpr = {
      $let: {
        vars: {
          base: {
            $ifNull: [
              '$items.name',
              {
                $ifNull: [
                  '$items.item_name',
                  {
                    $ifNull: [
                      '$items.title',
                      {
                        $cond: [
                          { $isArray: '$items.item' },
                          { $arrayElemAt: ['$items.item', 0] },
                          '$items.item',
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
        in: {
          $cond: [
            {
              $and: [{ $ne: ['$$base', null] }, { $ne: ['$$base', ''] }],
            },
            {
              $cond: [
                { $eq: [{ $type: '$$base' }, 'object'] },
                {
                  $ifNull: ['$$base.name', { $ifNull: ['$$base.title', 'Unnamed Item'] }],
                },
                '$$base',
              ],
            },
            'Unnamed Item',
          ],
        },
      },
    };

    const pipeline = [
      { $match: match },
      { $unwind: '$items' },
      {
        $set: {
          normalizedItemTotal: normalizedItemTotalExpr,
          normalizedQuantity: normalizedQuantityExpr,
          normalizedItemName: normalizedNameExpr,
        },
      },
      {
        $group: {
          _id: '$normalizedItemName',
          total_amount: { $sum: '$normalizedItemTotal' },
          total_qty: { $sum: '$normalizedQuantity' },
        },
      },
      { $sort: { total_qty: -1, total_amount: -1, _id: 1 } },
      { $limit: 5 },
    ];

    const results = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });
    return results;
  },
  // Thin wrappers around legacy Sale model static report methods so that
  // controllers do not talk to the model layer directly. These preserve
  // the existing return shapes entirely and simply delegate the work to
  // the underlying model implementation.
  userReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.userReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  getUserGraphicalReports: async (data, { SaleModel } = {}) =>
    salesRepository.getUserGraphicalReports(data, {
      SaleModel: getModel(SaleModel),
    }),
  returnSalesReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.returnSalesReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  returnProductReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.returnProductReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  pendingProductReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.pendingProductReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  productBasedReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.productBasedReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  pendingSalesReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.pendingSalesReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  pendingCustomerReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.pendingCustomerReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  taxSalesReportPage: async (data, { SaleModel } = {}) =>
    salesRepository.taxSalesReportPage(data, {
      SaleModel: getModel(SaleModel),
    }),
  customerSaleDetailsPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.customerSaleDetailsPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  customerCategorySaleDetailsPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.customerCategorySaleDetailsPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  itemSaleDetailsPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.itemSaleDetailsPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  categorySaleDetailsPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.categorySaleDetailsPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  userSalesDetailsPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.userSalesDetailsPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  paymentSalesTransactionReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.paymentSalesTransactionReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  getPaymentSaleTypeReport: async (data, { SaleModel } = {}) =>
    salesRepository.getPaymentSaleTypeReport(data, {
      SaleModel: getModel(SaleModel),
    }),
  paymentReturnSalesTranscationReportTable: async (data, options, { SaleModel } = {}) =>
    salesRepository.paymentReturnSalesTranscationReportTable(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  getPaymentGraphicalReports: async (data, { SaleModel } = {}) =>
    salesRepository.getPaymentGraphicalReports(data, {
      SaleModel: getModel(SaleModel),
    }),
  // Generic helpers to fetch a sale by either Mongo _id or legacy sales_id,
  // used by email/print endpoints to keep DB access in the service layer.
  getSaleForReceipt: async (id, { SaleModel } = {}) => {
    if (!id) return null;
    return salesRepository.getSaleForReceipt(id, {
      SaleModel: getModel(SaleModel),
    });
  },
  getSaleForCustomerPrint: async (id, { SaleModel } = {}) => {
    if (!id) return null;
    return salesRepository.getSaleForCustomerPrint(id, {
      SaleModel: getModel(SaleModel),
    });
  },
  getSaleForPdf: async (id, { SaleModel } = {}) => {
    if (!id) return null;

    const Model = getModel(SaleModel);

    // Primary path: look up by MongoDB _id using the generic findById helper.
    let sale = await salesRepository.findById(id, {
      SaleModel: Model,
    });

    if (sale) {
      return sale;
    }

    // Backward-compatible fallback: allow legacy string-based sales_id
    // values that may be passed from older frontends.
    sale = await salesRepository.findOne({ sales_id: id }, null, { SaleModel: Model });

    return sale;
  },
  // Thin wrappers around additional legacy static helpers used by
  // the controller outside of the main reporting endpoints.
  returnSalesOrder: async (
    data,
    {
      SaleModel,
      deviceId,
      preview,
      expectedRefund,
      expectedVersion,
      mobileReviewId,
      tillReturnRequestId,
      cashExchange,
      walletReview,
      recordRefundAudit,
      beforeRefund,
      reviewExpires,
    } = {}
  ) =>
    salesRepository.returnSalesOrder(data, {
      SaleModel: getModel(SaleModel),
      deviceId,
      preview,
      expectedRefund,
      expectedVersion,
      mobileReviewId,
      tillReturnRequestId,
      cashExchange,
      walletReview,
      recordRefundAudit,
      beforeRefund,
      reviewExpires,
    }),
  exportSalesOrder: async (ids, { SaleModel } = {}) =>
    salesRepository.exportSalesOrder(ids, {
      SaleModel: getModel(SaleModel),
    }),
  getSalesDataChanges: async (from, { SaleModel } = {}) =>
    salesRepository.getSalesDataChanges(from, {
      SaleModel: getModel(SaleModel),
    }),
  getReturnSalesDetails: async (salesId, { SaleModel } = {}) =>
    salesRepository.getReturnSalesDetails(salesId, {
      SaleModel: getModel(SaleModel),
    }),
  getReturnPrintDetails: async (id, { SaleModel } = {}) =>
    salesRepository.getReturnPrintDetails(id, {
      SaleModel: getModel(SaleModel),
    }),
  returnProductViewPage: async (id, { SaleModel } = {}) =>
    salesRepository.returnProductViewPage(id, {
      SaleModel: getModel(SaleModel),
    }),
  getSalesAjaxList: async (query, { SaleModel } = {}) =>
    salesRepository.getSalesAjaxList(query, {
      SaleModel: getModel(SaleModel),
    }),
  getSaleQtyDetail: async (id, { SaleModel } = {}) =>
    salesRepository.getSaleQtyDetail(id, {
      SaleModel: getModel(SaleModel),
    }),
  gstOneReportPage: async (data, { SaleModel } = {}) =>
    salesRepository.gstOneReportPage(data, {
      SaleModel: getModel(SaleModel),
    }),
  gstThreeReportPage: async (data, { SaleModel } = {}) =>
    salesRepository.gstThreeReportPage(data, {
      SaleModel: getModel(SaleModel),
    }),
  taxPayablePage: async (data) => salesRepository.taxPayablePage(data),
  taxPayableRegisterPage: async (data) => salesRepository.taxPayableRegisterPage(data),
  gstOneReportPageJson: async (data, { SaleModel } = {}) =>
    salesRepository.gstOneReportPageJson(data, {
      SaleModel: getModel(SaleModel),
    }),
  sendDailySalesMail: async (input, { SaleModel, shopTransport } = {}) =>
    salesRepository.sendDailySalesMail(input, {
      SaleModel: getModel(SaleModel),
      shopTransport,
    }),
  salesPaymentCloseModel: async (data, { SaleModel } = {}) =>
    salesRepository.salesPaymentCloseModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  generateQrCodeModel: async (amount, { SaleModel } = {}) =>
    salesRepository.generateQrCodeModel(amount, {
      SaleModel: getModel(SaleModel),
    }),
  getQrStatusModel: async (id, { SaleModel } = {}) =>
    salesRepository.getQrStatusModel(id, {
      SaleModel: getModel(SaleModel),
    }),
  qrCodeCloseModel: async (id, { SaleModel } = {}) =>
    salesRepository.qrCodeCloseModel(id, {
      SaleModel: getModel(SaleModel),
    }),
  kioskOrderModel: async (data, { SaleModel } = {}) =>
    salesRepository.kioskOrderModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  generateRazorPayQrCodekioskModel: async (data, { SaleModel } = {}) =>
    salesRepository.generateRazorPayQrCodekioskModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  getRazorPayQrStatusModel: async (data, { SaleModel } = {}) =>
    salesRepository.getRazorPayQrStatusModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  razorPayQrCodeCloseModel: async (data, { SaleModel } = {}) =>
    salesRepository.razorPayQrCodeCloseModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  phonepeQrModel: async ({ SaleModel } = {}) =>
    salesRepository.phonepeQrModel({
      SaleModel: getModel(SaleModel),
    }),
  phonepeQrStatusModel: async ({ SaleModel } = {}) =>
    salesRepository.phonepeQrStatusModel({
      SaleModel: getModel(SaleModel),
    }),
  createRazorPayMobileModel: async (data, { SaleModel } = {}) =>
    salesRepository.createRazorPayMobileModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  fetchRazorPayQrStatusMobileModel: async (data, { SaleModel } = {}) =>
    salesRepository.fetchRazorPayQrStatusMobileModel(data, {
      SaleModel: getModel(SaleModel),
    }),
  fetchLastSaleModel: async (branchId, { SaleModel } = {}) =>
    salesRepository.fetchLastSaleModel(branchId, {
      SaleModel: getModel(SaleModel),
    }),
  kitchenPrintModel: async (branchId, { SaleModel } = {}) =>
    salesRepository.kitchenPrintModel(branchId, {
      SaleModel: getModel(SaleModel),
    }),
  /* The till's own name travels with the ask, so the repository can hand one
     ticket to one till. See multiKitchenPrintModel. */
  multiKitchenPrintModel: async (branchId, options) =>
    salesRepository.multiKitchenPrintModel(branchId, options),
  markKitchenPrintedModel: async (saleIds, printedIndexes, printedKeys) =>
    salesRepository.markKitchenPrintedModel(saleIds, printedIndexes, printedKeys),
  createOnlineOrder: async (
    data,
    {
      SaleModel,
      staffOrder = false,
      paperOrder = null,
      trustedCheckout = false,
      reviewCoupon = false,
    } = {}
  ) =>
    salesRepository.createOnlineOrder(data, {
      SaleModel: getModel(SaleModel),
      /* Carried through untouched: the route decides it, nothing else may. */
      staffOrder,
      paperOrder,
      trustedCheckout,
      reviewCoupon,
      // All configured-table submissions participate, including older clients.
      seatingProtocol: true,
    }),
  /* What the shop owes its hotels and its aggregators over a date range. */
  commissionReport: async (params = {}) => salesRepository.commissionReport(params),
  /* A table asking for somebody to come over. See utils/waiter-call.js for
     why a call must carry a table and why three taps are one call. */
  callTheWaiter: async (params = {}) => salesRepository.callTheWaiter(params),
  seeWaiterCall: async (params = {}) => salesRepository.seeWaiterCall(params),
  openWaiterCalls: async (params = {}) => salesRepository.openWaiterCalls(params),
  /* The approval queue: orders held back from the kitchen, and the decision
     that releases or turns away one of them. */
  pendingOnlineOrders: async (params = {}) => salesRepository.pendingOnlineOrders(params),
  decideOnOrder: async (params = {}) => salesRepository.decideOnOrder(params),
  getNewSaleModel: async ({ SaleModel } = {}) =>
    salesRepository.getNewSaleModel({
      SaleModel: getModel(SaleModel),
    }),
  getOrderHistoryModel: async (branchId, limit, page, status, userId, { SaleModel } = {}) =>
    salesRepository.getOrderHistoryModel(branchId, limit, page, status, userId, {
      SaleModel: getModel(SaleModel),
    }),
  myDayModel: async (branchId, userId, day, { SaleModel } = {}) =>
    salesRepository.myDayModel(branchId, userId, day, {
      SaleModel: getModel(SaleModel),
    }),
  updateOrderModel: async (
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
    { SaleModel, newTableId, seenAt, editPolicy, preparationNote, charges } = {}
  ) =>
    salesRepository.updateOrderModel(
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
        SaleModel: getModel(SaleModel),
        newTableId,
        seenAt,
        editPolicy,
        preparationNote,
        charges,
      }
    ),
  getFrequentItemsForBranch: async (branchId, limit, { SaleModel } = {}) =>
    salesRepository.getFrequentItemsForBranch(branchId, limit, {
      SaleModel: getModel(SaleModel),
    }),
  getKotDiscountReports: async (data, options, { SaleModel } = {}) =>
    salesRepository.getKotDiscountReports(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  kotTablewiseDetailsPage: async (data, { SaleModel } = {}) =>
    salesRepository.kotTablewiseDetailsPage(data, {
      SaleModel: getModel(SaleModel),
    }),
  pendingCustomerCategoryReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.pendingCustomerCategoryReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  kioskReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.kioskReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  kiosksSummaryReportsPage: async (data, { SaleModel } = {}) =>
    salesRepository.kiosksSummaryReportsPage(data, {
      SaleModel: getModel(SaleModel),
    }),
  kiosksGraphicalReportsPage: async (data, { SaleModel } = {}) =>
    salesRepository.kiosksGraphicalReportsPage(data, {
      SaleModel: getModel(SaleModel),
    }),
  itemExpiryReportPage: async (data, options, { SaleModel } = {}) =>
    salesRepository.itemExpiryReportPage(data, options, {
      SaleModel: getModel(SaleModel),
    }),
  /*
   * The bill a waiter asked for from the floor.
   *
   * Three calls because there are three moments: somebody asks, the till finds
   * out, the paper comes out. See the block above requestBillPrintModel for
   * why none of them touches payment_status.
   */
  requestBillPrint: async (branchId, tableNumber, askedBy, { SaleModel, copies, saleId } = {}) =>
    salesRepository.requestBillPrintModel(branchId, tableNumber, askedBy, {
      SaleModel: getModel(SaleModel),
      copies,
      saleId,
    }),
  pendingBillPrints: async (branchId, { SaleModel } = {}) =>
    salesRepository.pendingBillPrintsModel(branchId, { SaleModel: getModel(SaleModel) }),
  markBillPrinted: async (saleIds, { SaleModel } = {}) =>
    salesRepository.markBillPrintedModel(saleIds, { SaleModel: getModel(SaleModel) }),

  salePage: async (filters, options, branchId, { SaleModel } = {}) =>
    salesRepository.salePage(filters, options, branchId, {
      SaleModel: getModel(SaleModel),
    }),
  // Keep existing methods to avoid breaking other routes (though createSale is superceded)
  createSale: async (data, { SaleModel } = {}) =>
    salesRepository.create(data, { SaleModel: getModel(SaleModel) }),
  listSales: async (filter, options, { SaleModel } = {}) =>
    salesRepository.paginate(filter, options, { SaleModel: getModel(SaleModel) }),
  getLegacySaleDetails: async (id, { SaleModel, sessionDates } = {}) =>
    salesRepository.getLegacyDetails(id, { SaleModel: getModel(SaleModel), sessionDates }),
  deleteSales: async (ids, { SaleModel, requireRecycleBackup } = {}) =>
    salesRepository.deleteSales(ids, {
      SaleModel: getModel(SaleModel),
      ...(requireRecycleBackup ? { requireRecycleBackup: true } : {}),
    }),
};
