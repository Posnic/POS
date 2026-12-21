const { saleFinancialStages, lineFinancialExpressions } = require('../helpers/report-profit');
const { saleInstant, reviewedSaleTime, editableZone } = require('../helpers/sale-instant');
const heldPayment = require('./held-payment-completion');
const heldStock = require('./held-stock');
const { roundStock, stockThreshold } = require('../helpers/selling-units');
const holdReservation = require('./hold-reservation');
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
const { calculateSaleHeader, round2 } = require('./sale-header');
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
const processSale = async (
  data,
  id = '',
  process = 'Add',
  context = {},
  {
    preview = false,
    priceCoupon,
    couponReservation,
    redemption,
    creditService,
    heldCash,
    retailCash,
    balanceCash,
    quoteChargeTax = false,
    quotedRate,
    beforeCommit,
    stockGrant,
    beforeStockCommit,
    exchange,
    invoiceInsert,
    prepareAllocated = false,
    preparePaidEdit = false,
  } = {}
) => {
  // Retry identity describes the submitted request, not derived charge/tax fields.
  const submittedPayload = structuredClone(data);
  // The decision gate closes over the caller's trusted context. Pricing adds
  // a local copy below; retain the gate's later verified device identity.
  const decisionContext = context;
  let quoteBooking;
  let finishCaptainEdit;
  let finishCapacityEdit;
  let paidRetailEdit = false;
  let wallet;
  try {
    // Only the invoice service can bind a new sale. JSON cannot supply
    // the internal callback which owns the reserved ID.
    if (data.source_invoice_id && (!id || process === 'Add') && typeof invoiceInsert !== 'function')
      return { status: false, message: 'Issue this invoice from Invoices.' };
    if (id && data.source_invoice_id) data = { ...data, source_invoice_id: undefined };
    if (id && (data.source_quote_id || data.quote_price_honoured !== undefined)) {
      data = { ...data, source_quote_id: undefined, quote_price_honoured: undefined };
    }
    if (data.source_quote_id && (process !== 'Add' || invoiceInsert || stockGrant !== undefined ||
        !ObjectId.isValid(String(data.source_quote_id)) || !data.source_quote_revision))
      return { status: false, message: 'Review the updated quotation.' };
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
      ((heldCash || retailCash ? !id || process !== 'Edit' : id !== '' || process !== 'Add') ||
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

    const savedAnswer = async (saleId, saleNumber, duplicate = null) => {
      if (duplicate && data.source_quote_id) {
        await require('./quote-booking').recover(await BaseModel.getDb(), {
          _id: new ObjectId(data.source_quote_id), branch_id: branchId, license: licenseId,
        }, saleId);
      }
      // A lost response may follow a sale insert but precede its ledger
      // write. Never acknowledge missing credit or recreate a settled debt.
      if (duplicate && data.credit_due !== undefined && ![true, 'true'].includes(data.wallet_check)) {
        const db = await BaseModel.getDb();
        const entry = await db.collection('transaction').findOne({
          license: licenseId, branch_id: branchId, sale_id: saleId,
          customer_id: new ObjectId(data.customer_id), type: 'out',
        }, { projection: { _id: 1 } });
        if (!entry) throw new Error('Sale recorded. Check the missing credit entry before retrying.');
      }
      const walletBalance = id === '' && [true, 'true'].includes(data.wallet_check)
        ? await require('./wallet-checkout').finishWallet(await BaseModel.getDb(), context, saleId)
        : undefined;
      if (exchange?.walletTransfer && walletBalance === undefined)
        throw new Error('Check the exchange wallet debit.');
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
          sms: context.branchSettings?.sales_sms || false,
          whatsapp: context.branchSettings?.whatsapp_receipt || false,
          print: context.branchSettings?.printall || false,
          mail: context.branchSettings?.sales_mail || false,
          waring: 'success',
          name: (data.customer_name || '').trim(),
          phone: (data.customer_phone || '').trim(),
          customer_balance: walletBalance ?? (duplicate ? 0 : customer ? customer.balance || 0 : 0),
          country_sort: context.branchSettings?.sortname || 'in',
          ...(duplicate ? { duplicate: true } : {}),
          ...(duplicate && await require('./sale-register-review')(duplicate, branchId, licenseId)
            ? { register_review_required: true } : {}),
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
      if (existing) return await savedAnswer(existing._id, existing.sales_id, existing);
      if (process === 'Hold' && data.hold_request === true) {
        try {
          const refusal = await holdReservation.recoverRelease(
            await BaseModel.getDb(), { branchId, license: licenseId }, String(userId || ''), submittedPayload
          );
          if (refusal) return refusal;
        } catch {
          return holdReservation.unknown();
        }
      }
    }

    // Recover an already committed request above even if a tender was
    // subsequently disabled. New allocations must still be available.
    if (!preview && id === '' && data.modern_split === true &&
        !(await require('./modern-tenders').accepts(await BaseModel.getDb(), context.branchSettings, data))) {
      return {
        status: false,
        message: 'Payment methods changed. Review the sale again.',
        data: { submission_outcome: 'not_saved', request_id: data.idempotencyKey },
      };
    }

    let reviewedDate;
    if (data.modern_sale_time !== undefined) {
      if (process === 'Add' && id === '' && !data.source_quote_id && data.date === undefined)
        reviewedDate = reviewedSaleTime(data.modern_sale_time, context.branchSettings);
      if (!reviewedDate) {
        const zone = editableZone(context.branchSettings);
        const changed = !zone || zone !== data.modern_sale_time?.zone;
        return {
          status: false,
          message: changed
            ? 'The shop date settings changed. No sale was saved. Choose Now and review the payment.'
            : 'No sale was saved. Choose a valid, unambiguous past time or use Now.',
          data: {
            submission_outcome: 'not_saved',
            request_id: data.idempotencyKey,
            code: changed ? 'sale_time_policy' : 'sale_time_invalid',
          },
        };
      }
    }

    // 2. Check Plan / Max Sales (Skipped for now, assuming valid plan)
    // In strict PHP parity, we would check collection count.

    // Repositories for dependent modules to keep DB access out of services
    const itemRepository = new ItemRepository();
    const customerRepository = new CustomerRepository();
    const registerRepository = new RegisterRepository();

    const shift = { registerId: data.register_id, branchId, licenseId, userId, deviceId: context.deviceId };
    let registerSnapshot, expectedRegisterRow;
    let firstRegisterEntry = id === '';
    if (data.register_id) {
      const registerSession = await registerRepository.validateSessionOwner(
        data.register_id,
        context.userId,
        context.deviceId,
        { branchId, licenseId, acquire: !(preview || preparePaidEdit) }
      );
      registerSnapshot = registerSession.data;
      if (!registerSession.status) {
        return {
          status: false,
          data: id === '' && data.idempotencyKey
            ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey, code: 'register_unavailable' }
            : null,
          message:
            registerSession.message ||
            'This cash register session is locked by another user or device.',
        };
      }
    }

    // 3. Process Items & Calculations
    let items = data.items || [];
    // Product stock is shared, but edits and conversion snapshots belong to a line.
    const orderLine = require('../utils/order-line');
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
      // A numeric per-unit invoice discount may use exponential notation.
      // Only formatted strings need currency and grouping characters stripped.
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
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
    let heldMovements, heldRecovery, reviewedHold;
    const existing_changes = [];
    const oldItemsData = {};

    // Fetch Existing Sale if Edit
    let existingSale = null;
    if (id !== '') {
      existingSale = await salesRepository.getById(id);
      if (heldCash && (!existingSale || existingSale.captain_payment_plan || existingSale.sale_process !== 'Hold' ||
          existingSale.payment_status !== 'Unpaid' || String(existingSale.branch_id) !== String(branchId) ||
          String(existingSale.license) !== String(licenseId)))
        return { status: false, message: 'The held sale changed.' };
      if (existingSale) {
        if (existingSale.hold_edit_pending && existingSale.hold_edit_pending.receipt !== heldCash?.receipt)
          return { status: false, message: 'Finish the pending hold edit on the original till.' };
        if (existingSale.hold_cancellation || existingSale.get?.('hold_cancellation'))
          return { status: false, message: 'This hold is being cancelled or was already cancelled.' };
        if (existingSale.exchange_origin)
          return { status: false, message: 'Review the linked exchange before changing this sale.' };
        paidRetailEdit = process === 'Edit' && !preparePaidEdit && !heldCash && !balanceCash &&
          data.collect_balance === undefined && !existingSale.captain_payment_plan &&
          existingSale.payment_status === 'Paid' && ['Add', 'Edit'].includes(existingSale.sale_process);
        if (data.retail_revision !== undefined && (!paidRetailEdit ||
            data.retail_revision !== new Date(existingSale.updated_date || existingSale.created_date || 0).toISOString() ||
            Number(data.retail_original_total) !== Number(existingSale.sales_total)))
          return { status: false, message: 'This bill changed. Reopen it before editing. Check any cash received.',
            data: { code: 'retail_bill_changed' } };
        if (registerSnapshot) {
          const links = (registerSnapshot.register_sales || []).filter(
            row => String(row.sales_id ?? row.sale_id) === String(id)
          );
          // An unpaid order started without a drawer may first collect
          // payment here. Never move an existing link between shifts.
          if (heldCash) expectedRegisterRow = links[0];
          firstRegisterEntry = !existingSale.cashregister_id && !links.length &&
            !existingSale.paid_amount && !existingSale.partial_balance &&
            ['Hold', 'KOT'].includes(existingSale.sale_process);
          if ((!firstRegisterEntry && links.length !== 1) || (existingSale.cashregister_id &&
              String(existingSale.cashregister_id) !== String(data.register_id)))
            return { status: false, message: 'Check the original register and sale entry before editing.' };
        }
        if (existingSale.payment_correction_pending)
          return { status: false, message: 'Finish the pending payment correction first.' };
        if (existingSale.extension_stock_operation)
          return { status: false, message: 'Use the normal return process for an allocated sale.' };
        if (existingSale.paid_bill_corrections?.length && !preparePaidEdit)
          return { status: false, message: 'Review the paid bill correction before saving.' };
        if (existingSale.captain_payment_plan && !preparePaidEdit)
          await require('./captain-payment-guard').mutable(await BaseModel.getDb(), existingSale);
        const paymentBranch = await getBranchById(existingSale.branch_id || context.branchId);
        if (data.collect_balance !== undefined) {
          const methods = paymentBranch && await require('./payment-methods').read(
            await BaseModel.getDb(), paymentBranch, true
          );
          const names = Object.keys(data.multi_payment || {});
          if (!methods || !names.length || names.some(name => !methods.includes(name)) ||
              (names.length > 1 && paymentBranch.enable_multi_payment !== true))
            return { status: false, message: 'Review the available payment methods before collecting.' };
        }
        if (
          !preview && !preparePaidEdit &&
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
    let customerPlan;
    // Classic also sends its inline-create flag for an unchanged walk-in
    // label. Editing the quantity must not create or attach a namesake.
    const retainedBuyer = paidRetailEdit && !existingSale.customer_id && !data.customer_id &&
      data.customer_new_only !== true &&
      ['customer_name', 'customer_phone', 'customer_email', 'customer_address'].every(field =>
        String(data[field] || '').trim() === String(existingSale[field] || '').trim());
    if (data.create_customer_on_save === true && !retainedBuyer) {
      try {
        customerPlan = await require('./sale-customer').plan(
          await BaseModel.getDb(),
          { branchId, license: licenseId, canCreateCustomer: context.canCreateCustomer },
          data,
          context.branchSettings?.sales_customer_fields
        );
      } catch (error) {
        // Only a known planning refusal after the replay lookup can release
        // this exact order. A failed database read remains indeterminate.
        if (error.code !== 'customer_review') throw error;
        return {
          status: false, message: error.message,
          data: !preview && id === '' && typeof data.idempotencyKey === 'string'
            ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey, code: 'customer_review', customer_field: error.field }
            : null,
        };
      }
    }
    if (customerPlan) data.customer_id = String(customerPlan.id);
    const pricingBranch = context.branchSettings || {};
    const rawTip = data.tip_amount ?? existingSale?.tip_amount ?? 0;
    const tipAmount = Number(rawTip);
    const tipInTotal = String(data.tip_in_total ?? existingSale?.tip_in_total) === 'true' && tipAmount > 0;
    if (!['number', 'string'].includes(typeof rawTip) || !Number.isFinite(tipAmount) ||
        tipAmount < 0 || !Number.isSafeInteger(Math.round(tipAmount * 100)) || round2(tipAmount, 2) !== tipAmount)
      return { status: false, message: 'Check the staff tip amount.' };
    if (tipAmount > 0 && (tipAmount !== existingSale?.tip_amount || tipInTotal !== existingSale?.tip_in_total) &&
        (pricingBranch.staff_shifts_enable === false || pricingBranch.staff_tips_enable !== true))
      return {
        status: false,
        message: 'Staff tips are disabled for this branch.',
        data: id === '' && typeof data.idempotencyKey === 'string'
          ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
          : null,
      };
    const pricingCustomer = data.customer_id
      ? await customerRepository.findById(data.customer_id)
      : null;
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
    let priceList;
    if (pricingCustomer?.category_id) {
      const pricingDb = await BaseModel.getDb();
      priceList = await pricingDb.collection('price_lists').findOne({
        branch_id: branchId,
        license: licenseId,
        customer_category_id: String(pricingCustomer.category_id),
      });
    }
    const itemsale = [];
    const heldInventory = preview && (heldCash || retailCash) ? new Map() : null;
    const originalPolicy = paidRetailEdit || existingSale?.sale_process === 'Hold'
      ? heldStock.trackingPolicy(heldCash?.snapshot?.items || existingSale.items || [])
      : null;
    const total_available_qty_map = {}; // To track simulated deductions within this batch

    // Only the invoice issuer can stage non-stock items. These objects are
    // internal to this booking and cannot be supplied in checkout JSON.
    const staged = typeof invoiceInsert === 'function' ? context.invoiceInstants : null;
    // Iterate Items (Validation + Calc)
    for (const item of items) {
      const itemQuantity = parseFloat(item.item_quantity);
      const itemId = item.item_id;

      // Fetch Item from DB via repository
      const document = staged?.get(itemId)?.document || await itemRepository.findItemById(itemId);

      if (!document) {
        return {
          status: false,
          data: null,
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

      if (originalPolicy) heldStock.checkTracking(originalPolicy, itemId, document);
      if (heldInventory) heldInventory.set(itemId, document);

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
          // Invoice overrides belong only to the approved payload objects.
          allowCounterPriceOverride: context.allowCounterPriceOverride === true ||
            (typeof invoiceInsert === 'function' && context.invoicePrices?.has(item) === true),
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
       * per-line tax rounds to 2dp while the header sums keep the raw
       * value, and only the legacy GST-amount fallback may override the
       * item's declared tax rate and type.
       */
      const gstAmountForFallback = 0;
      const engineLine = computeLineTax({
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
      });
      if (
        discountAmount < 0 ||
        discountPercentage < 0 ||
        discountPercentage > 100 ||
        !Number.isFinite(engineLine.total) ||
        engineLine.total < 0
      )
        throw new BadRequestError('Item discount must not exceed the item amount or 100%.');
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
      total_data.push({ totalsales_Amount: engineLine.total });
      tax_data.push({ tax_amount: engineLine.tax });
      discount_data.push({ discount_amount: engineLine.discount });
      subtotal_data.push({ subtotal_amount: engineLine.subtotal });

      // Inventory check
      const availablequatity = parseFloat(document.available_quantity || 0);
      const total_available_qty = availablequatity - stockQuantity;

      // Calculate Changes (Old Item logic)
      let changeQty = 0;
      let changeProcess = '';
      let finalStatus = item.item_status || '';

      if (id === '') {
        // Add Mode
        changeProcess = 'add';
        changeQty = itemQuantity;
      } else {
        // Edit Mode
        const itemIdStr = orderLine.key(item);
        let oldQty = 0;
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
          stock_quantity: require('../helpers/selling-units').stockQuantity(
            { unit_conversion: unitConversion },
            changeQty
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
        sale_inline_item_price: sellingPrice,
        sale_inline_discount_value: discountAmount,
        sale_inline_discount_pervalue: discountPercentage,
        item_status: finalStatus,
        return: false,
        item_name: document.name,
        ...require('../utils/item-localization').snapshot(document),
        item_sku: document.itemid,
        item_price: sellingPrice,
        item_discount: discountAmount,
        item_discount_percentage: discountPercentage,
        item_quantity: itemQuantity,
        unit_conversion: unitConversion,
        item_available_quantity: itemAvailableQty,
        item_id: itemId || '',
        item_unit: unitConversion.unit,
        total_amount: itemDiscountAmountTotalCalculation,
        barcode_id: document.barcode_id || '',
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
        track_inventory: heldStock.tracked(document),
        negative_stock:
          typeof document.negative_stock === 'boolean' ? document.negative_stock : false,
      });
    } // End Item Loop

    // Summing Totals (base on PHP-style item calculations)
    let sale_tot_amount = total_data.reduce((acc, i) => acc + i.totalsales_Amount, 0);
    let sale_subtotal_amount = subtotal_data.reduce((acc, i) => acc + i.subtotal_amount, 0);
    let sale_discount_amount = discount_data.reduce((acc, i) => acc + i.discount_amount, 0);
    let sale_tax_amount = tax_data.reduce((acc, i) => acc + i.tax_amount, 0);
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
    let mongo_date = reviewedDate || saleInstant(
      data.date,
      pricingBranch.time_zone,
      paidRetailEdit && data.date && existingSale.date ? new Date(existingSale.date) : undefined
    );
    if (!mongo_date || !Number.isFinite(mongo_date.getTime()))
      return { status: false, message: 'Check the sale date and shop time zone.' };
    // Classic's minute picker cannot round-trip the original seconds.
    if (paidRetailEdit && data.date && existingSale.date && mongo_date.getTime() % 60000 === 0) {
      const original = new Date(existingSale.date);
      if (Math.floor(original.getTime() / 60000) === mongo_date.getTime() / 60000) mongo_date = original;
    }

    // A correction needs a fresh sync checkpoint even when the business
    // date is unchanged or the till clock has fallen behind the last edit.
    const revisingSale = paidRetailEdit || existingSale?.sale_process === 'Hold';
    const revisionDate = revisingSale
      ? new Date(Math.max(Date.now(), (new Date(existingSale.updated_date).getTime() || 0) + 1))
      : mongo_date;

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
        timestamp: revisionDate,
        items: changes_items,
      });
    }

    // Stop before numbering, stock, payment or sale writes. This internal
    // preview uses the exact checkout tax and header calculations above/below.
    const manualCharges = await normalizeSaleCharges(
      Array.isArray(data.charges)
        ? data.charges.filter((c) => c?.source !== 'parcel' && (!outlet || c?.source !== 'outlet'))
        : data.charges,
      (existingSale?.charges || []).filter((c) => c.source !== 'outlet'),
      context,
      { quoteTax: preview && quoteChargeTax, quotedRate }
    );
    data = {
      ...data,
      charges: require('./parcel-charge').withParcelCharge(
        manualCharges,
        data.dine_type ?? existingSale?.dine_type,
        itemsale
      ),
    };
    if (priceCoupon) {
      // Classic applies the offer to the line total before order-level
      // discounts, loyalty, charges and rounding. Use the priced lines.
      const issue = await priceCoupon(data, sale_tot_amount);
      let message = issue?.message || issue;
      if (!message && data.coupon_expected_discount !== undefined &&
          calculateSaleHeader(data, sale_tot_amount, context).couponDiscountValue !== data.coupon_expected_discount)
        message = 'Coupon discount changed. Review the total before taking payment.';
      if (message) {
        // The original request has been checked above. No sale, payment
        // or stock write has started, so the till can correct this cart.
        return {
          status: false,
          message,
          ...(issue?.couponIssue === 'customer' ? { couponIssue: 'customer' } : {}),
          data: id === '' && typeof data.idempotencyKey === 'string'
            ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
            : null,
        };
      }
    }
    if (redemption) {
      // A repeat submission has already returned above. Price against the
      // actual merchandise left after coupon and manual discounts.
      const basis = calculateSaleHeader(data, sale_tot_amount, {
        ...context, roundOff: false, outletCharge: 0,
      }).salesTotalForDoc;
      const message = await redemption.price(data, basis);
      if (message) {
        return {
          status: false,
          message,
          data: id === '' && typeof data.idempotencyKey === 'string'
            ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
            : null,
        };
      }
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
    // A coupon or order discount can leave less room than the requested
    // redemption. Never post the full points debit for a partial discount.
    if (Number(data.loyalty_redeem_points) > 0) {
      const applied = calculateSaleHeader(data, sale_tot_amount, context).loyaltyRedeemValue;
      if (applied <= 0 || applied !== Number(data.loyalty_redeem_value)) {
        return {
          status: false,
          message: 'The bill cannot use all these points. Reduce the points and review the total.',
          data: id === '' && typeof data.idempotencyKey === 'string'
            ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
            : null,
        };
      }
    }
    const reviewingZero = !preview && id === '' && data.zero_due_review !== undefined;
    const reviewDiscount = paidRetailEdit && (retailCash || changes_items.length) &&
      (sale_discount_amount > 0 || Number(data.extra_discount) > 0);
    const decisionPricing =
      preview || exchange || heldCash?.pricing || retailCash || reviewDiscount || reviewingZero || beforeCommit || beforeStockCommit || prepareAllocated
        ? {
            header: calculateSaleHeader(data, sale_tot_amount, context),
            roundOff: context.roundOff === true,
            subtotal: sale_subtotal_amount,
            tax: sale_tax_amount,
            lineDiscount: sale_discount_amount,
            items: itemsale.map((item) => ({
              itemId: String(item.item_id),
              name: item.item_name,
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
    if (retailCash && (!paidRetailEdit || decisionPricing.items.length !== retailCash.snapshot.items.length ||
        decisionPricing.items.some((line, i) => {
          const original = retailCash.snapshot.items[i];
          return line.itemId !== String(original.item_id) || line.unitPrice !== original.item_price ||
            line.quantity !== data.items[i].item_quantity ||
            line.discountAmount !== (original.sale_inline_discount_value || 0) ||
            line.discountPercent !== (original.sale_inline_discount_pervalue || 0) ||
            line.taxRate !== original.tax || line.taxType !== original.tax_type;
        }) || (!preview && (decisionPricing.header.salesTotalForDoc !== retailCash.total ||
          require('../utils/order-request-fingerprint')(decisionPricing) !== retailCash.pricing))))
      return { status: false, message: 'Review the bill again.', data: { code: 'retail_price_changed' } };
    if (reviewDiscount && (retailCash || context.reviewRetailDiscount)) {
      const approved = context.reviewRetailDiscount?.({
        ...decisionPricing, orderDiscountType: data.extra_discount_type || 'price',
      });
      if (!preview && !approved)
        return { status: false, message: ERROR_MESSAGES.DISCOUNT_NEEDS_APPROVAL,
          data: { code: 'retail_discount_approval' } };
    }
    if (heldCash?.pricing &&
        require('../utils/order-request-fingerprint')(decisionPricing) !== heldCash.pricing)
      return { status: false, message: 'Held sale pricing changed.' };
    // A 100% discount can hide a changed item price behind the same zero
    // tender. Compare the priced lines and adjustments before allocating a
    // bill number. Saved retries have already returned above.
    if (reviewingZero || (preview && decisionPricing.header.salesTotalForDoc === 0)) {
      const { header, items } = decisionPricing;
      const review = require('../utils/order-request-fingerprint')({ header, items, charges: data.charges });
      if (reviewingZero && (header.salesTotalForDoc !== 0 || data.zero_due_review !== review)) {
        return {
          status: false,
          message: 'Prices or discounts changed. Review the sale again.',
          data: typeof data.idempotencyKey === 'string'
            ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
            : null,
        };
      }
      if (preview) decisionPricing.zeroDueReview = review;
    }
    const payableWithTip = (base) => tipInTotal ? round2(base + tipAmount, 2) : base;
    if (preview) {
      if (heldInventory) {
        // Advisory only. The conditional deduction still runs at confirmation.
        for (const change of heldStock.changes(existingSale.items || [], itemsale)) {
          if (change.process !== 'add') continue;
          const item = heldInventory.get(String(change.item_id));
          if (!item || ([true, 'true'].includes(item.track_inventory) && item.negative_stock !== true &&
              !(Number(item.available_quantity) >= change.stock_quantity)))
            throw new heldStock.HeldStockShortage();
        }
      }
      if (tipAmount > 0) {
        decisionPricing.tip = {
          amount: tipAmount,
          collect: tipInTotal,
          due: payableWithTip(decisionPricing.header.salesTotalForDoc),
        };
      }
      if (quoteChargeTax) decisionPricing.charges = manualCharges;
      return { status: true, data: decisionPricing };
    }

    // Generate Sales ID if New.
    //
    // Allocated from the atomic per-branch counter rather than by reading the
    // last sale and adding one: two simultaneous saves used to both read the
    // same "last" and mint the same bill number, and the old parse also
    // assumed every prefix was three characters, which corrupted the sequence
    // for any shop with a custom prefix of another length.
    async function nextBillNumber() {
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
      return salesRepository.generateSalesIdForBranch(branchId, {
        fallbackPrefix: prefixValue,
      });
    }

    // A rejected draft must not consume a sale number. Wait for the
    // authoritative price, inventory and credit checks on this path.
    let prefixId = id === '' && !invoiceInsert ? await nextBillNumber() : '';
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
    } = calculateSaleHeader(data, sale_tot_amount, context);

    // PHP-like helper functions for exact logic parity
    const isset = (value) => value !== undefined && value !== null;
    const empty = (value) => !value || (typeof value === 'string' && value.trim() === '');

    // Partial / payment status (PHP parity - exact match to salesInsertUpdate lines 544-579)
    let partialCheck = false;
    let partialBalance = finalSaleTotAmount;
    let paymentStatus = 'Paid';
    let paymentPending = 0.0;

    // PHP line 547-552: Check if partial_check is 'true'
    /*
     * Tip in the bill (TIP_IN_TOTAL_DESIGN.md, revised): India default keeps
     * the tip OUT of the payable; when the till ticked "add to bill"
     * (tip_in_total), the amount due grows by the tip. Flag absent =>
     * effectiveDue === finalSaleTotAmount and every comparison below is
     * byte-identical to before.
     */
    const effectiveDue = payableWithTip(finalSaleTotAmount);
    if (invoiceInsert && effectiveDue !== data.sales_total)
      return { status: false, code: 'INVOICE_TOTAL', message: 'Review the invoice total before issuing.' };
    const collecting = data.collect_balance !== undefined;
    let debt;
    let collectionReview = false;
    if (collecting) {
      const next = existingSale && process === 'Edit' && changes_items.length === 0 &&
        !heldCash && !preparePaidEdit && !existingSale.captain_payment_plan &&
        String(existingSale.branch_id) === String(branchId) && String(existingSale.license) === String(licenseId) &&
        String(existingSale.cashregister_id || '') === String(data.register_id || '') &&
        require('./sale-collection').collection(existingSale, data, effectiveDue);
      if (!next) return { status: false, message: 'The bill or balance changed. Reopen the sale before collecting payment.' };
      const transactions = (await BaseModel.getDb()).collection('transaction');
      const filter = {
        sale_id: new ObjectId(id), customer_id: new ObjectId(data.customer_id),
        license: licenseId, branch_id: branchId, type: 'out',
      };
      const rows = await transactions.find(filter).limit(2).toArray();
      if (rows.length !== 1 || rows[0].pending !== Number(data.collect_balance))
        return { status: false, message: 'Check the customer balance before collecting payment.' };
      if (balanceCash && !require('node:util').isDeepStrictEqual(rows[0], balanceCash.rows.ledger))
        return { status: false, message: 'Check the customer balance before collecting payment.' };
      debt = { transactions, filter: { ...filter, _id: rows[0]._id, pending: rows[0].pending,
        ...(balanceCash ? { $expr: { $eq: ['$$ROOT', { $literal: rows[0] }] } } : {}),
      } };
      Object.assign(data, next);
    }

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

    // Collection amounts have already been validated as integer cents.
    // Subtract in cents too, or the next exact ledger comparison can fail.
    if (collecting) paymentPending = (Math.round(effectiveDue * 100) - Math.round(partialBalance * 100)) / 100;

    // PHP line 571-579: If unpaid toggle is set or payment_mode is empty, force Unpaid status
    if (!empty(data.unpaid) && String(data.unpaid) === 'true') {
      paymentStatus = 'Unpaid';
      paymentPending = effectiveDue;
    } else if (empty(data.payment_mode) || String(data.payment_mode).trim() === '') {
      paymentStatus = 'Unpaid';
      paymentPending = effectiveDue;
    }

    // Parking reserves inventory but collects nothing. Never carry defaults
    // from a dismissed payment panel into the held bill or customer ledger.
    if (process === 'Hold') {
      paymentStatus = 'Unpaid';
      partialBalance = 0;
      paymentPending = effectiveDue;
      data.payment_mode = '';
      data.multi_payment = {};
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

    // Older tills could tick Add to bill without increasing the tender.
    // Require the actual breakdown before recording a new collected tip.
    if (id === '' && tipInTotal && paymentStatus === 'Paid' &&
        (!data.multi_payment || typeof data.multi_payment !== 'object' || !Object.keys(data.multi_payment).length)) {
      return {
        status: false,
        message: 'Review the payment amount including the staff tip before saving.',
        data: typeof data.idempotencyKey === 'string'
          ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
          : null,
      };
    }

    // A full payment must cover the server-calculated bill, including tax;
    // an explicit partial tender must cover the amount being recorded as paid.
    // Wallet flows have separate ledger semantics. Never silently
    // increase a submitted tender or rewrite an already collected payment.
    if (
      (paymentStatus === 'Paid' || paymentStatus === 'Partialy Paid') &&
      data.wallet_check !== true &&
      data.wallet_check !== 'true' &&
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
        (sum, amount) => sum + Math.round(Number(amount) * 100),
        0
      );
      const expectedTender = partialCheck ? partialBalance : effectiveDue;
      const dueMinor = Math.round(expectedTender * 100);
      if (invalid || !Number.isSafeInteger(tenderMinor) || tenderMinor !== dueMinor) {
        return {
          status: false,
          // This validation precedes every sale, stock and payment write. The
          // desktop may release this request from uncertain-submit recovery.
          data:
            id === '' && typeof data.idempotencyKey === 'string'
              ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey }
              : null,
          message: `Payment total does not match the ${partialCheck ? 'payment amount' : 'bill total'} (${expectedTender.toFixed(2)}). Review the payment amount before saving.`,
        };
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
      wallet_amount: 0.0,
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
      updated_date: revisingSale ? revisionDate : mongo_date,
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
      sale_extra_discount: round2(salesExtraDiscount, 2),
      extra_discount_type: data.extra_discount_type,
      extra_discount: round2(extraDiscount, 2),
      loyalty_redeem_points: loyaltyRedeemPoints,
      loyalty_redeem_value: loyaltyRedeemValue,
      coupon_code: couponCode,
      coupon_discount_value: couponDiscountValue,
      // Tip captured at tender (standard POS tip line). Metadata beside the
      // bill: never part of sales_total, tax or drawer expectations (tip-jar
      // model); reported per employee via the labour report. An Edit that does
      // not send the field preserves the recorded tip.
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
      ...(data.quote_price_honoured !== undefined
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

    const receiptQuote = () => require('../helpers/receipt-quote').select(
      context.branchSettings?.receipt_designs?.quoteFooter,
      existingSale?.sales_id || prefixId,
      existingSale ? (existingSale.receipt_quote ?? null) : undefined
    );

    if (!invoiceInsert) updateData.receipt_quote = receiptQuote();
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
          return {
            status: false,
            message: error.status ? error.message : 'Could not verify the salesperson.',
            data: { submission_outcome: 'not_saved', request_id: data.idempotencyKey },
          };
        }
      } else if (existingSale?.salesperson_credit) updateData.salesperson_credit = null;
    }
    let finalSaleData = id === '' ? { ...insertData, ...updateData } : updateData;
    if (id === '' && !preview && !extensionStock && data.modern_split === true &&
        saleProcess === 'Add' && paymentStatus === 'Paid' && finalSaleData.multi_payment?.Card > 0 &&
        ['Card', 'Cash, Card', 'Card, Cash'].includes(finalSaleData.payment_mode)) {
      finalSaleData.manual_card_amount = finalSaleData.multi_payment.Card;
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
      if (existing) return await savedAnswer(existing._id, existing.sales_id, existing);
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
      if (existing) return await savedAnswer(existing._id, existing.sales_id, existing);
    }

    // A retry may already own the last unit. The atomic deduction below
    // checks availability on the first attempt and the receipt on retry.
    const keyedHold = id === '' && process === 'Hold' && data.hold_request === true &&
      submissionDb && !extensionStock && !finalSaleData._id;
    let holdCommand;
    // Only an ordinary keyed retail checkout opts into a receipt for this
    // failed attempt. Legacy clients still read the original quantity array.
    const stockRefusal = (rows) => {
      if (process !== 'Add' || !submissionDb || data.modern_stock_review !== true ||
          useSeating || extensionStock || exchange || data.source_quote_id) return rows;
      return {
        // No write by this attempt. A concurrent retry may still own this key.
        submission_outcome: 'attempt_refused',
        request_id: data.idempotencyKey,
        code: 'stock_shortage',
        shortages: rows.map(({ item_id, item_quantity }) => ({
          item_id, available: Math.max(0, Number(item_quantity)),
        })),
      };
    };
    // Inventory Verification BEFORE Insert (PHP lines 653-690)
    if (id === '' && !extensionStock && !keyedHold) {
      const insufficientItems = [];
      for (const item of items) {
        const doc = staged?.get(item.item_id)?.document || await itemRepository.findItemById(item.item_id);
        if (doc && heldStock.tracked(doc) && !doc.negative_stock) {
          const requiredStock = require('../helpers/selling-units').stockQuantity(
            itemsale.find((line) => orderLine.key(line) === orderLine.key(item)),
            item.item_quantity
          );
          if (doc.available_quantity < stockThreshold(requiredStock)) {
            insufficientItems.push({
              item_id: String(doc._id),
              item_quantity: doc.available_quantity,
            });
          }
        }
      }
      if (insufficientItems.length > 0) {
        return {
          status: false,
          data: stockRefusal(insufficientItems),
          message: 'Your sales item quantity is mismatched.',
        };
      }
    }

    // Use the amount that will be posted, after pricing and duplicate resolution.
    // The controller supplies this guard only for explicit credit requests.
    if (creditService && id === '' && process !== 'Hold') {
      const reject = message => ({
        status: false, message,
        data: typeof data.idempotencyKey === 'string'
          ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey } : null,
      });
      if (!Number.isFinite(paymentPending) || (partialCheck &&
          (!Number.isFinite(partialBalance) || partialBalance < 0 || partialBalance > effectiveDue)))
        return reject('Review the amount paid before saving.');
      const reviewCredit = data.credit_due !== undefined;
      if (reviewCredit) {
        const money = require('../utils/currency');
        const settings = context.branchSettings;
        const minor = value => money.toMinor(value, settings);
        const paid = money.fromMinor(minor(partialBalance), settings);
        const due = money.fromMinor(minor(effectiveDue) - minor(paid), settings);
        if (!partialCheck || !data.idempotencyKey || data.sales_total !== effectiveDue ||
            paid !== partialBalance || due <= 0 || due !== data.credit_due ||
            (paymentStatus === 'Unpaid') !== (paid === 0) || saleProcess === 'KOT' || tipInTotal)
          return reject('Payment or total changed. Review the balance due.');
        if (![true, 'true'].includes(data.wallet_check)) {
          const methods = data.multi_payment;
          if (!methods || Array.isArray(methods) || typeof methods !== 'object' ||
              (paid === 0 ? Object.keys(methods).length !== 0 :
                Object.keys(methods).length !== 1 || methods.Cash !== paid || data.payment_mode !== 'Cash'))
            return reject('Check the cash received and the balance due.');
        }
        finalSaleData.payment_pending = paymentPending = due;
      }
      if (paymentPending > 0) {
        try {
          const result = await creditService.checkCreditLimit(data.customer_id, paymentPending, branchId,
            { ...context, reviewCredit });
          if (!result.allowed) {
            const refusal = reject('Credit limit exceeded. Increase the payment or review the customer account.');
            if (invoiceInsert) refusal.code = 'CREDIT_LIMIT';
            // Only disclose how much of this reviewed sale can remain unpaid.
            // The next submission still checks the current account and price.
            if (reviewCredit && refusal.data && Number.isFinite(result.limit) && Number.isFinite(result.outstanding)) {
              const money = require('../utils/currency');
              const settings = context.branchSettings;
              const available = Math.max(0, money.toMinor(result.limit, settings) -
                money.toMinor(result.outstanding, settings));
              if (available < money.toMinor(paymentPending, settings))
                refusal.data.maximum_credit_due = money.fromMinor(available, settings);
            }
            return refusal;
          }
        } catch {
          return reject('Unable to verify customer credit. Check the account and try again.');
        }
      }
    }

    if (process === 'Hold' && data.hold_request === true &&
        (saleProcess !== 'Hold' || data.sales_total !== finalSaleData.sales_total ||
         data.create_customer_on_save || data.redeem_points || data.coupon_code || data.tip_amount ||
         data.wallet_check || data.credit_due !== undefined)) {
      return {
        status: false, message: 'The cart changed. Review it before holding.',
        data: { submission_outcome: 'not_saved', request_id: data.idempotencyKey },
      };
    }

    if (invoiceInsert) {
      if (staged) for (const entry of staged.values()) await entry.persist();
      prefixId = await nextBillNumber();
      finalSaleData.sales_id = prefixId;
      finalSaleData.receipt_quote = receiptQuote();
    }
    if (data.source_quote_id) {
      if (saleProcess !== 'Add' || useSeating || !data.idempotencyKey)
        return { status: false, message: 'Review the updated quotation.' };
      quoteBooking = await require('./quote-booking').reserve(await BaseModel.getDb(), context, data, finalSaleData);
      if (!quoteBooking) return { status: false, message: 'Review the updated quotation.' };
    }
    // Lock the reviewed customer funds before acquiring stock.
    if (exchange?.walletTransfer) {
      // The issuer binds this debit while completing the original return.
      // Do not acquire the same customer twice or run legacy wallet logic.
      finalSaleData.wallet_amount = exchange.walletTransfer.amount;
    } else if (id === '' && [true, 'true'].includes(data.wallet_check)) {
      if (extensionStock || process !== 'Add')
        return { status: false, message: 'Review wallet payment on a new sale.' };
      wallet = require('./wallet-checkout').walletCheckout(await BaseModel.getDb(), context, data);
      const message = await wallet.reserve(finalSaleData, effectiveDue);
      if (message) return {
        status: false, message,
        data: typeof data.idempotencyKey === 'string'
          ? { submission_outcome: 'not_saved', request_id: data.idempotencyKey } : null,
      };
    }
    // Only the internal exchange coordinator supplies this gate. Validate
    // the actual replacement pricing before reserving any inventory.
    if (exchange) exchange.check(decisionPricing, finalSaleData);

    // Reserve tracked stock atomically before creating the sale. A normal
    // read-then-update allows two counters to sell the same final quantity.
    const stockReservations = new Map();
    if (id === '' && !extensionStock) {
      const stockRequests = new Map();
      for (const item of items) {
        const doc = await itemRepository.findItemById(item.item_id);
        const qty = require('../helpers/selling-units').stockQuantity(
          itemsale.find((line) => orderLine.key(line) === orderLine.key(item)),
          item.item_quantity
        );
        const isTracked = doc && (doc.track_inventory === true || doc.track_inventory === 'true');
        if (!isTracked || doc.negative_stock === true) continue;
        const key = String(doc._id);
        const request = stockRequests.get(key) || { doc, quantity: 0, itemName: '' };
        request.quantity = roundStock(request.quantity + qty);
        request.itemName = request.itemName || item.item_name || doc.name || '';
        stockRequests.set(key, request);
      }

      if (keyedHold) {
        try {
          holdCommand = await holdReservation.begin(submissionDb, finalSaleData, stockRequests);
        } catch {
          return holdReservation.unknown();
        }
      }
      for (const request of stockRequests.values()) {
        let reserved;
        if (holdCommand) {
          try {
            reserved = await holdCommand.deduct(itemRepository, stockReservations.size);
            if (!reserved) await holdCommand.finish(true, stockReservations.size);
          } catch {
            return holdReservation.unknown();
          }
        } else {
          reserved = await itemRepository.deductStockIfAvailable(request.doc._id, request.quantity);
        }
        if (!reserved) {
          if (holdCommand) return holdReservation.refused(data.idempotencyKey, 'shortage');
          let releaseFailed = false;
          for (const reservation of stockReservations.values()) {
            try {
              const restored = await itemRepository.updateStock(reservation.itemId, reservation.quantity);
              if (restored?.modifiedCount !== 1) releaseFailed = true;
            } catch {
              // Still release the remaining lines. Never acknowledge an incomplete rollback.
              releaseFailed = true;
            }
          }
          if (releaseFailed) throw new Error('Unable to verify stock restoration.');
          const latest = await itemRepository.findItemById(request.doc._id);
          return {
            status: false,
            data: stockRefusal([
              {
                item_id: String(request.doc._id),
                item_name: request.itemName,
                requested_quantity: request.quantity,
                item_quantity: Number(latest?.available_quantity || 0),
              },
            ]),
            message:
              'Stock changed at another billing counter. Please refresh the item and try again.',
          };
        }
        stockReservations.set(String(request.doc._id), {
          itemId: request.doc._id,
          quantity: request.quantity,
          opening: roundStock(Number(reserved.available_quantity) + request.quantity),
          closing: Number(reserved.available_quantity),
        });
      }
    }

    if (holdCommand) {
      try {
        await holdCommand.lock();
      } catch {
        return holdReservation.unknown();
      }
    }

    // --- DB OPERATIONS ---
    // Internal provider preparation: pricing, allocation and submission identity
    // have been validated. Return the exact core document before any sale write.
    // The payment coordinator persists it before asking a terminal to charge.
    if (prepareAllocated) return { status: true, data: decisionPricing, document: finalSaleData };
    const drawerEntry = (saleId, salePrefixedId) => ({
      // Internal Mongo ObjectId reference for cleanup / linkage
      sales_id: saleId,
      // Human-readable sale number for UI (e.g. SDS000123)
      sale_no: salePrefixedId,
      date: mongo_date,
      // Preserve the row identity without counting unpaid holds in the
      // register overview. Settlement updates this same entry.
      register_amount: process === 'Hold' ? 0 : parseFloat(finalSaleTotAmount),
      register_discount: process === 'Hold' ? 0 : parseFloat(sale_discount_amount),
      register_tax: process === 'Hold' ? 0 : parseFloat(sale_tax_amount),
      registerItems_return_total: 0.0,
      register_paymentmode: data.payment_mode,
      multi_payment: data.multi_payment || [],
    });

    let result;
    if (id === '') {
      let holdInsert;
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
              seatingAttempt.existing
            );
          }
        }
        // If the unique bill-number index catches a one-in-a-million clash,
        // take the next number and retry rather than fail the sale.
        await redemption?.bind(finalSaleData);
        await couponReservation?.bind(finalSaleData, {
          customerId: data.customer_id,
          userId,
          billTotal: finalSaleData.sales_total,
          discount: finalSaleData.coupon_discount_value,
        });
        await wallet?.bind(finalSaleData);
        // Never infer past deductions from today's tracking flags or a
        // missing stock log. Negative-stock lines are decremented later and
        // cannot be attested here. No client-provided evidence is accepted.
        if (saleProcess === 'Hold' && stockReservations.size) {
          finalSaleData.hold_initial_reservations = Array.from(
            stockReservations, ([item_id, { quantity }]) => ({ item_id, quantity })
          );
        }
        if (invoiceInsert) finalSaleData._id = invoiceInsert();
        if (exchange) await exchange.bind(finalSaleData);
        quoteBooking?.inserting(finalSaleData);
        if (saleProcess === 'Hold' && !finalSaleData._id && !quoteBooking && !exchange) {
          // Identify this exact write, not another till's successful duplicate
          // with the same request key. Keep the ID across bill-number retries.
          finalSaleData._id = holdCommand?.saleId || new ObjectId();
          holdInsert = {
            _id: finalSaleData._id, license: licenseId, branch_id: branchId,
            sale_process: 'Hold', payment_status: 'Unpaid',
            ...(finalSaleData.idempotency_key ? {
              idempotency_key: finalSaleData.idempotency_key,
              submission_payload_hash: finalSaleData.submission_payload_hash,
            } : {}),
            ...(finalSaleData.hold_initial_reservations ? {
              hold_initial_reservations: finalSaleData.hold_initial_reservations,
            } : {}),
          };
        }
        result = await salesRepository.createSaleUnique(finalSaleData, async () => {
          const pv = context.salesPrefix || 'INV';
          return salesRepository.generateSalesIdForBranch(branchId, { fallbackPrefix: pv });
        });
      } catch (error) {
        // A committed quote sale may have lost only the acknowledgement.
        // Prove absence before compensating stock or opening another attempt.
        result = exchange ? await exchange.checkInsert(error) : await quoteBooking?.checkInsert(error);
        if (holdInsert && error.name !== 'ValidationError' &&
            !(error.name === 'MongoServerError' && (
              (error.code === 11000 && !error.keyPattern?._id) ||
              (error.code === 121 && String(error.errInfo?.failingDocumentId) === String(holdInsert._id))
            ))) {
          // A timeout does not prove rejection. A matching insert continues
          // normal logging once. Never release stock on an inconclusive read.
          try {
            const db = submissionDb || await BaseModel.getDb();
            result = await db.collection('sales').findOne(holdInsert, {
              projection: { _id: 1, sales_id: 1 }, readPreference: 'primary',
            });
          } catch {
            // Keep the original request pending while the database is offline.
          }
          if (!result) return {
            status: false, data: { submission_outcome: 'unknown' },
            message: 'Hold status unknown. Check the parked sale and stock before starting another sale.',
          };
        }
        if (!result) {
          let released = true;
          if (holdCommand) {
            try { await holdCommand.finish(true); } catch { return holdReservation.unknown(); }
          } else {
            for (const reservation of stockReservations.values()) {
              const restored = await itemRepository.updateStock(reservation.itemId, reservation.quantity);
              if (restored?.matchedCount !== 1) released = false;
            }
          }
          if (released) await exchange?.stockReleased?.();
          await wallet?.insertFailed(error, finalSaleData._id);
          await redemption?.insertFailed(error);
          await couponReservation?.insertFailed(error);
          if (submissionDb && error.code === 11000) {
            const existing = await require('./desktop-submission').lookup(
              submissionDb,
              { branchId, license: licenseId },
              String(userId || ''),
              extensionSubmission || submittedPayload
            );
            if (existing) return await savedAnswer(existing._id, existing.sales_id, existing);
          }
          if (holdCommand) return holdReservation.refused(data.idempotencyKey, 'rejected');
          if (seatingAttempt && error.code === 11000) {
            const existing = await seatingDb.collection('sales').findOne({
              _id: finalSaleData._id,
              branch_id: branchId,
              license: licenseId,
              seating_request_id: seatingAttempt.claim.id,
            });
            if (existing) return await savedAnswer(existing._id, existing.sales_id, existing);
          }
          throw error;
        }
      }
      await quoteBooking?.inserted();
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
        'hold_cancellation',
        'hold_edit_pending',
        'payment_correction_pending',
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
      // Live-Order storage omits the Node aliases after validation. Restore
      // them from the original snapshot for validation on this save only.
      if ((collecting || (heldCash && !heldCash.pricing)) && doc.sale_method === 'Live-Order') {
        for (const line of doc.items) {
          line.item = line.item_id;
          line.quantity = line.item_quantity;
          line.name = line.item_name;
        }
      }
      if (revisingSale && doc.$locals) doc.$locals.retailRevision = revisionDate;
      const repricedFields = ['items', 'changes', 'total', 'sales_total', 'sales_round_off', 'round_off',
        'subtotal', 'sales_sub_total', 'items_total', 'items_subtotal', 'total_companyprice',
        'tax', 'gst', 'discount', 'sale_extra_discount', 'extra_discount', 'number_of_items'];
      if (retailCash) {
        if (!paidRetailEdit || paymentStatus !== 'Paid' || saleProcess !== 'Edit' ||
            effectiveDue !== retailCash.total || updateData.sales_total !== retailCash.total)
          return { status: false, message: 'Review the bill again.', data: { code: 'retail_bill_changed' } };
        const expected = { ...retailCash.snapshot, ...finishCaptainEdit?.lease };
        doc.$where.$expr = { $eq: ['$$ROOT', { $literal: expected }] };
        heldMovements = heldStock.changes(retailCash.snapshot.items, itemsale);
        // Keep the original date, cashier, seller, customer, notes and receipt.
        doc.set(Object.fromEntries([...repricedFields, 'updated_date', 'updated_by', 'updated_by_id',
          'sale_process', 'payment_status', 'payment_pending', 'partial_balance', 'partial_check',
          'payment_mode', 'multi_payment'].map(field => [field, updateData[field]])));
      } else if (heldCash) {
        // Only a separately reviewed quantity edit may change the saved lines.
        if ((!heldCash.pricing && changes_items.length) || paymentStatus !== 'Paid' || saleProcess !== 'Edit' ||
            effectiveDue !== heldCash.total || updateData.sales_total !== heldCash.total)
          return { status: false, message: 'Review the changed price or items in Classic.' };
        // The edit lease is the only change allowed since review. Include
        // our exact token and expiry so a replacement lease fails the save.
        if (doc.captain_payment_plan) return { status: false, message: 'The held sale changed.' };
        reviewedHold = { ...heldCash.snapshot, ...finishCaptainEdit?.lease };
        doc.$where.$expr = { $eq: ['$$ROOT', { $literal: reviewedHold }] };
        doc.$where.hold_settlement_id = { $exists: false };
        if (heldCash.pricing) {
          heldMovements = heldStock.changes(heldCash.snapshot.items, itemsale);
          // Keep the original customer, notes, receipt and other bill metadata.
          doc.set(Object.fromEntries(repricedFields.map(field => [field, updateData[field]])));
        }
        doc.set({
          ...Object.fromEntries(['date', 'updated_date', 'updated_by', 'updated_by_id', 'user_id',
            'user_name', 'sale_process', 'payment_status', 'payment_pending', 'partial_balance',
            'partial_check', 'payment_mode', 'multi_payment'].map(field => [field, updateData[field]])),
          ...(data.register_id ? { cashregister_id: String(data.register_id) } : {}),
          hold_settlement_id: heldCash.receipt,
        });
      } else if (collecting) {
        if (balanceCash) {
          const expected = { ...balanceCash.snapshot, ...finishCaptainEdit?.lease };
          doc.$where.$expr = { $eq: ['$$ROOT', { $literal: expected }] };
          doc.$where.balance_collection_id = { $exists: false };
          if (balanceCash.installment) {
            if (paymentPending !== balanceCash.installment.remaining || paymentStatus !== 'Partialy Paid')
              return { status: false, message: 'Review the changed balance.' };
            doc.set({ balance_installments: [
              ...(balanceCash.snapshot.balance_installments || []),
              { ...balanceCash.installment, receipt: balanceCash.receipt, received_at: new Date() },
            ] });
          } else {
            doc.set({ balance_collection_id: balanceCash.receipt });
          }
        }
        // Keep the original cashier, lines, dates, tax and price snapshots.
        for (const field of ['sales_total','customer_id','updated_date','multi_payment','payment_mode'])
          doc.$where[field] = existingSale.$isDefault?.(field) ? { $exists: false } : existingSale[field];
        doc.set(Object.fromEntries(['updated_date','updated_by','updated_by_id','payment_status',
          'payment_pending','partial_balance','partial_check','payment_mode','multi_payment']
          .map(field => [field, updateData[field]])));
      } else {
        if (revisingSale) {
          heldMovements = heldStock.changes(existingSale.items || [], itemsale);
          // A second till can change a reservation without changing payment
          // status or total. Bind the stock delta to the first read, even if
          // the second read already contains the other till's changes.
          for (const field of ['updated_date', 'sales_total', 'changes']) {
            doc.$where[field] = existingSale[field] === undefined || existingSale.$isDefault?.(field)
              ? { $exists: false } : existingSale[field];
          }
          if (paidRetailEdit && existingSale.created_date) updateData.created_date = existingSale.created_date;
        }
        doc.set(updateData);
      }
      heldRecovery = heldCash?.pricing && heldMovements?.length
        ? await require('./held-edit-reservation').claim(await BaseModel.getDb(), doc, reviewedHold, heldCash.receipt, heldMovements, heldCash.recovery)
        : null;
      const saveEdit = () => {
        if (heldCash) {
          doc.set('hold_edit_pending', heldPayment.prepare({
            movements: heldMovements, receipt: heldCash.receipt, recovery: heldCash.recovery, shift,
            registerData: data.register_id && drawerEntry(doc._id, existingSale.sales_id),
            first: firstRegisterEntry, expectedRow: expectedRegisterRow, at: mongo_date,
            userName, reference: data.alternative_id || existingSale.sales_id || id, log: context.stockManagement,
          }));
        }
        return salesRepository.save(doc);
      };
      result = heldMovements
        ? await heldStock.saveWithStock(itemRepository, heldMovements, saveEdit,
          paidRetailEdit ? heldStock.trackingPolicy([...(existingSale.items || []), ...itemsale]) : originalPolicy, heldRecovery)
        : await saveEdit();
    }

    const saleId = id === '' ? result._id : new ObjectId(id);
    // For new sales use generated prefixId; for edits, keep the existing sales_id if available
    const salePrefixedId =
      id === '' ? prefixId : existingSale && existingSale.sales_id ? existingSale.sales_id : '';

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
      if (!heldCash) {
        enqueue({ collection: 'sales', documentId: saleId, reason: REASONS.SALE });
        require('../sync/nudge').nudgeSyncAgent();
      }
    } catch (e) {
      /* accelerator only - the periodic scan still delivers */
    }

    // Update Stock & Logs (PHP lines 696-710 for Add, 753-778 for Edit)
    const stockLogsRepository = new StockLogsRepository();
    const stockLogStatus = context.stockLogStatus || true; // Default true

    if (id === '') {
      // ADD

      for (const item of items) {
        const doc = await itemRepository.findItemById(item.item_id);
        if (!doc && exchange) throw new Error('Check the exchange inventory.');
        if (!doc) continue;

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
          ? roundStock(reservation.opening - (reservation.loggedQuantity || 0))
          : doc.available_quantity;
        const newAvailable = reservation ? roundStock(opening - qty) : opening - qty;
        if (reservation) reservation.loggedQuantity = roundStock((reservation.loggedQuantity || 0) + qty);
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
            const stockLogResult = await stockLogsRepository.createStockLog({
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
              reference: prefixId,
              changed_by: userName || 'System',
            });

            if (!stockLogResult.status) {
              if (exchange) throw new Error('Check the exchange stock movement.');
              console.error('[SALES] Stock log creation failed:', stockLogResult.message);
            }
          }
        }
      }
    } else if (!heldCash) {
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

      for (const change of heldMovements || changes_items) {
        const doc = change.stockItem || await itemRepository.findItemById(change.item_id);
        const isTracked = doc && (doc.track_inventory === true || doc.track_inventory === 'true');
        if (!isTracked) continue;

        const qtyChange = change.stock_quantity ?? change.item_quantity;
        const opening = change.reservation?.opening ?? doc.available_quantity;
        let newAvailable = opening;
        let action = '';
        let count = '';

        if (change.process === 'add') {
          // Added more items -> Reduce Stock
          newAvailable = opening - qtyChange;
          action = 'Subtract';
          count = `-${qtyChange}`;
          // A guarded increase was reserved before the conditional save.
          if (!change.reservation) await itemRepository.updateStock(doc._id, -qtyChange);
        } else {
          // Cancelled/Reduced items -> Increase Stock
          newAvailable = opening + qtyChange;
          action = 'Add';
          count = `+${qtyChange}`;
          if (!change.reservation) await itemRepository.updateStock(doc._id, qtyChange);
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
    // A concurrent shift close can still win after the bill commits. Never
    // tell the caller to submit a second sale in that case.
    let registerReview = heldCash
      ? await heldPayment.finish(await BaseModel.getDb(), context, saleId, heldCash.receipt)
      : false;
    // Update Register (PHP lines 713 (Add), 781 (Edit))
    if (data.register_id && !heldCash) {
      const registerData = drawerEntry(saleId, salePrefixedId);
      const projection = firstRegisterEntry
        ? await registerRepository.addSaleRegisterEntry({ ...shift, registerData })
        : await registerRepository.updateSaleRegisterEntry({ ...shift, saleId: id, registerData,
          ...(balanceCash ? { expectedRow: balanceCash.rows.entry } : {}),
        });
      registerReview = projection?.status === false;
    }

    // Handle Partial Payment Transaction (PHP lines 822-876, 877-934)
    // Create/Update transaction collection record for partial payment customers
    if (collecting) {
      // The sale has committed. A concurrent ledger change needs review,
      // never another collection or a replacement of an earlier wallet debit.
      try {
        const change = await debt.transactions.updateOne(debt.filter, {
          $set: { pending: paymentPending, updated_date: mongo_date },
        });
        collectionReview = change.matchedCount !== 1;
      } catch {
        collectionReview = true;
      }
    } else if (process !== 'Hold' && !wallet && !exchange?.walletTransfer && partialCheck && String(partialCheck) === 'true') {
      const db = await BaseModel.getDb();
      const transactionCollection = db.collection('transaction');

      // Common transaction data (PHP $commonTransactionData)
      const commonTransactionData = {
        updated_date: mongo_date,
        customer_id: new ObjectId(data.customer_id),
        customer_name: (data.customer_name || '').trim(),
        transaction_image: 'category.svg',
        license: licenseId,
        branch_id: branchId,
      };

      if (id === '') {
        // ADD: Insert new transaction record (PHP lines 822-876)
        const transactionInsertData = {
          sale_id: saleId, amount: 0.0, type: 'out',
          pending: data.credit_due !== undefined ? paymentPending : finalSaleTotAmount - partialBalance,
          sale_total: finalSaleTotAmount, description: 'Add sale',
        };

        const transactionCollectionData = { ...commonTransactionData, ...transactionInsertData };
        await transactionCollection.insertOne(transactionCollectionData);

        console.log('[SALES TRANSACTION] Created transaction record for partial payment:', {
          sale_id: saleId,
          customer_id: data.customer_id,
          amount: transactionInsertData.amount,
          pending: transactionInsertData.pending,
        });
      } else {
        // EDIT: Update existing transaction record (PHP lines 877-934)
        const existingTransaction = await transactionCollection.findOne({
          sale_id: saleId,
        });

        const walletCheck = data.wallet_check === 'true' || data.wallet_check === true;
        const customerCurrentBalance = parseFloat(data.customer_current_balance || 0);

        if (walletCheck && customerCurrentBalance >= finalSaleTotAmount) {
          // Customer wallet covers full sale amount
          await transactionCollection.updateOne(
            {
              sale_id: saleId,
              customer_id: new ObjectId(data.customer_id),
            },
            {
              $set: {
                amount: finalSaleTotAmount,
                type: 'out',
                updated_date: mongo_date,
                pending: finalSaleTotAmount - partialBalance,
                sale_total: finalSaleTotAmount,
                description: 'Edit sale',
              },
            }
          );

          await salesRepository.updateWalletAmount(saleId, finalSaleTotAmount);
        } else if (walletCheck && customerCurrentBalance < finalSaleTotAmount) {
          // Customer wallet partially covers sale amount
          await transactionCollection.updateOne(
            {
              sale_id: saleId,
              customer_id: new ObjectId(data.customer_id),
            },
            {
              $set: {
                amount: customerCurrentBalance,
                type: 'out',
                updated_date: mongo_date,
                pending: finalSaleTotAmount - partialBalance,
                sale_total: finalSaleTotAmount,
                description: 'Edit sale',
              },
            }
          );

          await salesRepository.updateWalletAmount(saleId, customerCurrentBalance);
        } else {
          // No wallet usage
          await transactionCollection.updateOne(
            {
              sale_id: saleId,
              customer_id: new ObjectId(data.customer_id),
            },
            {
              $set: {
                amount: 0.0,
                type: 'out',
                updated_date: mongo_date,
                pending: finalSaleTotAmount - partialBalance,
                sale_total: finalSaleTotAmount,
                description: 'Edit sale',
              },
            }
          );
        }

        console.log('[SALES TRANSACTION] Updated transaction record for partial payment:', {
          sale_id: saleId,
          customer_id: data.customer_id,
        });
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
    const answer = await savedAnswer(saleId, salePrefixedId);
    if (holdCommand) {
      try { await holdCommand.finish(false, undefined, !registerReview); } catch {
        console.warn('[hold] Local reservation cleanup pending');
      }
    }
    if (collectionReview && answer.status) answer.data.collection_review_required = true;
    if (registerReview && answer.status) answer.data.register_review_required = true;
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
    if (paidRetailEdit && error instanceof heldStock.HeldTrackingChanged)
      return { status: false, message: 'Inventory tracking changed. The bill was not edited. Check the item settings and any cash received.',
        data: { code: 'retail_tracking_changed' } };
    if (paidRetailEdit && error instanceof heldStock.HeldStockShortage)
      return { status: false, message: 'Stock changed. The original bill is unchanged. Reduce the quantity and check any cash received.',
        data: { code: 'retail_stock_shortage' } };
    if (error instanceof heldStock.HeldTrackingChanged) {
      return { status: false, message: error.message, data: { code: 'held_tracking_changed' } };
    }
    if (error instanceof heldStock.HeldStockShortage) {
      return { status: false, message: error.message, data: { code: 'held_stock_shortage' } };
    }
    // Conditional settlement filters contain the complete reviewed bill.
    console.error('processSale Error:', heldCash || balanceCash ? error.name : error);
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
    try {
      await quoteBooking?.release();
    } catch {
      console.warn('[sales] Quotation reservation requires review');
    }
    await wallet?.release();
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

const getTablesWithActiveOrders = async (branchId) => {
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

    await require('./takeaway-completion').recover(await BaseModel.getDb(), {
      branchId: branchObjectId,
      license: BaseModel.license,
    });

    const pipeline = [
      {
        $match: {
          branch_id: branchObjectId,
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
      const tNum = res.table_number || '';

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
const getLatestSales = async ({ branchId, licenseId, holdOnly }, { SaleModel } = {}) => {
  const Model = getModel(SaleModel);

  if (!mongoose.Types.ObjectId.isValid(String(branchId || ''))) return [];
  const branch = new mongoose.Types.ObjectId(String(branchId));
  const parked = require('./parked-sales');

  const baseFilter = {
    // Include 'Hold' so parked sales surface in the New Sale "Recent Sales" tab
    // for one-click retrieval, without leaving the billing screen.
    // The Parked tab asks for holds alone and gets a longer list.
    sale_process: holdOnly ? { $in: ['Hold'] } : { $in: ['Add', 'Edit', 'Hold'] },
  };

  baseFilter.$or = parked.branchMatch(branch);

  if (licenseId) {
    baseFilter.license = licenseId;
  }

  const pipeline = [
    { $match: baseFilter },
    { $sort: { _id: -1 } },
    ...parked.visibilityStages(),
    { $limit: holdOnly ? 20 : 6 },
  ];

  const sales = await salesRepository.aggregate(pipeline, { SaleModel: Model });

  const latestSales = sales.map((sale) => {
    const numberOfItems =
      typeof sale.number_of_items === 'number'
        ? sale.number_of_items
        : Array.isArray(sale.items)
          ? sale.items.length
          : 0;

    return {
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
const getDailyReportPdfAggregates = async ({ match }, { SaleModel } = {}) => {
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
      { $sort: { totalQty: -1 } },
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
    'extra_discount sale_extra_discount extra_discount_type',
    { SaleModel: Model }
  );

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
    extra_discount_total: round2(data.extra_discount_total),
    sale_extra_discount_total: round2(data.sale_extra_discount_total),
    count_sales: data.count_sales,
  }));

  const extraDiscountSummary = {
    total_extra_discount: round2(totalExtraDiscount),
    total_sale_extra_discount: round2(totalSaleExtraDiscount),
    by_type: extraDiscountByType,
  };

  return { productAgg, paymentAgg, taxAgg, extraDiscountSummary };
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
          _id: null,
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
    ],
    { SaleModel: Model }
  );

  // Aggregate order type summary (dine_type)
  const orderTypeAgg = await salesRepository.aggregate(
    [
      { $match: match },
      {
        $group: {
          _id: '$dine_type',
          total_sales: {
            $sum: {
              $toDouble: {
                $ifNull: ['$sales_total', { $ifNull: ['$total', 0] }],
              },
            },
          },
          sale_count: { $sum: 1 },
        },
      },
      { $sort: { total_sales: -1 } },
    ],
    { SaleModel: Model }
  );

  const summary =
    salesAgg.length > 0
      ? salesAgg[0]
      : {
          sales_include_tax: 0,
          total_tax: 0,
          total_discount: 0,
          total_cogs: 0,
          refunds: 0,
          sale_count: 0,
        };

  const sales_include_tax = summary.sales_include_tax || 0;
  const total_tax = summary.total_tax || 0;
  const sales_exclude_tax = sales_include_tax - total_tax;
  const discounts = summary.total_discount || 0;
  const refunds = summary.refunds || 0;

  // Net Sales = Sales (Exclude Tax) − Discounts − Refunds
  const net_sales = sales_exclude_tax - discounts - refunds;

  // COGS is already aggregated as Σ(Qty Sold × Cost Price) into total_companyprice
  const cogs = summary.total_cogs || 0;

  // Profit (Gross Profit) = Net Sales − COGS
  const gross_profit = net_sales - cogs;

  const order_type_summary = orderTypeAgg.map((item) => ({
    dine_type: item._id || 'Unknown',
    total_sales: round2(item.total_sales || 0),
    sale_count: item.sale_count || 0,
  }));

  return {
    sales_include_tax: round2(sales_include_tax),
    sales_exclude_tax: round2(sales_exclude_tax),
    net_sales: round2(net_sales),
    net_sales_tax: round2(total_tax),
    discounts: round2(discounts),
    gross_profit: round2(gross_profit),
    refunds: round2(refunds),
    cogs: round2(cogs),
    order_type_summary,
  };
};

module.exports = {
  processSale,
  previewSale: (data, context, { quoteChargeTax = false, quotedRate, priceCoupon, redemption } = {}) =>
    processSale(data, '', 'Add', context, { preview: true, quoteChargeTax, quotedRate, priceCoupon, redemption }),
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
  getInstantSalesReportsData: async ({ match, page, limit }, { SaleModel } = {}) => {
    const Model = getModel(SaleModel);
    const skip = (page - 1) * limit;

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
          date: 1,
          string_date: 1,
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
  getCustomerSalesReportTableData: async ({ match, skip, limit }, { SaleModel } = {}) => {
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
          sales_count: { $sum: 1 },
          sales_avg: { $avg: '$normalizedSaleTotal' },
        },
      },
      {
        $sort: {
          sales_payment: -1,
          sales_count: -1,
          '_id.customer_name': 1,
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
      },
    ];

    const [result] = await salesRepository.aggregate(pipeline, {
      SaleModel: Model,
    });
    const total = result?.total || 0;
    const list = Array.isArray(result?.list) ? result.list : [];

    return { total, list };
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
      return require('./return-receipt').project(sale);
    }

    // Backward-compatible fallback: allow legacy string-based sales_id
    // values that may be passed from older frontends.
    sale = await salesRepository.findOne({ sales_id: id }, null, { SaleModel: Model });

    return require('./return-receipt').project(sale);
  },
  // Thin wrappers around additional legacy static helpers used by
  // the controller outside of the main reporting endpoints.
  returnSalesOrder: async (data, { SaleModel, deviceId, exchange, walletTransfer, exchangePoints } = {}) =>
    salesRepository.returnSalesOrder(data, {
      ...(exchange ? { exchange, walletTransfer, ...(exchangePoints ? { exchangePoints } : {}) } : {}),
      SaleModel: getModel(SaleModel),
      deviceId,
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
    { SaleModel, staffOrder = false, paperOrder = null, trustedCheckout = false } = {}
  ) =>
    salesRepository.createOnlineOrder(data, {
      SaleModel: getModel(SaleModel),
      /* Carried through untouched: the route decides it, nothing else may. */
      staffOrder,
      paperOrder,
      trustedCheckout,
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
  getLegacySaleDetails: async (id, { SaleModel } = {}) =>
    salesRepository.getLegacyDetails(id, { SaleModel: getModel(SaleModel) }),
  deleteSales: async (ids, { SaleModel, requireRecycleBackup } = {}) =>
    salesRepository.deleteSales(ids, {
      SaleModel: getModel(SaleModel),
      ...(requireRecycleBackup ? { requireRecycleBackup: true } : {}),
    }),
};
