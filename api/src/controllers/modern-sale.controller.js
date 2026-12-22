'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const sales = require('./sales.controller');
const LoyaltyService = require('../services/loyalty.service');
const { walletOffer } = require('../services/wallet-checkout');
const { quotePoints } = require('../services/loyalty-checkout');
const service = require('../services/sale.service');
const { defaultChargeTax } = require('../services/sale-charges');
const tenders = require('../services/modern-tenders');
const cartQuote = require('../services/cart-quotation');
const documentEmail = require('../services/document-email');
const invoicePricing = require('./invoice-pricing');
const deletion = require('./invoice-deletion');

function canInvoice(scope, user) {
  return scope.branchSettings.invoices_enable === true && !!scope.userId &&
    user?.access?.sale?.read !== false && sales.checkPermission('sales', 'read', user) &&
    policy(scope.branchSettings).currencyDigits === 2;
}

function canQuote(scope, user) {
  return scope.branchSettings.quotes_enable === true && !!scope.userId &&
    user?.access?.sale?.write !== false && user?.access?.sale?.read !== false &&
    sales.checkPermission('sales', 'read', user) && policy(scope.branchSettings).currencyDigits === 2;
}
const orderLine = require('../utils/order-line');
const sellingUnits = require('../helpers/selling-units');
const { policy } = require('../utils/currency');
const { modernSaleReview } = require('../utils/runtime-info');

// The first slice is for a designated isolated retail branch. A client setting
// cannot enable the preview or replace the signed-in branch context.
async function context(req, allowUnavailableShift = false) {
  if (!modernSaleReview(process.env) || !sales.checkPermission('sales', 'write', req.user))
    return null;
  await sales.ensureContext(req);
  const scope = await sales.buildSaleContext(req);
  const branch = scope.branchSettings;
  if (
    String(scope.branchId) !== process.env.POSNIC_MODERN_REVIEW_BRANCH ||
    String(branch?._id) !== String(scope.branchId) ||
    !scope.licenseId ||
    String(branch.license) !== String(scope.licenseId) ||
    branch.table_options ||
    !policy(branch).currencyCode
  )
    return null;
  // Opening the preview must never acquire or transfer a drawer. Login
  // explicitly opens/resumes it. An old client cannot opt in by accident.
  if (branch.cash_register_enable !== false) {
    const id = req.body?.register_id ?? req.query?.register_id;
    const valid = typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
    if (!valid || !scope.userId || !scope.deviceId) return null;
    const db = await BaseModel.getDb();
    const shift = await db.collection('cashregister').findOne({
      _id: new ObjectId(id),
      license: new ObjectId(scope.licenseId),
      branch_id: new ObjectId(scope.branchId),
      current_user_id: { $in: [new ObjectId(scope.userId), String(scope.userId)] },
      lock_device_id: scope.deviceId,
      register_status: 'Opened',
    }, { projection: { register_name: 1 } });
    if (!shift && !allowUnavailableShift) return null;
    scope.register = { id, name: String(shift?.register_name || 'Cash register') };
    if (!shift) scope.registerUnavailable = true;
  }
  const methods = await tenders.available(await BaseModel.getDb(), branch);
  scope.manualMethods = methods.manual;
  return methods.cash ? scope : null;
}

function checkoutFields(branch) {
  return require('../helpers/sales-search-fields').validate(
    'sales_customer_fields',
    branch.sales_customer_fields ?? null
  ) ?? ['phone', 'email', 'date_of_birth', 'address', 'city'];
}

// Apply the active branch policy before using the normal customer validator
// and controller. Never take branch, account or hidden fields from the form.
async function prepareCustomer(req, res, next) {
  try {
    const scope = await context(req);
    if (!scope || !sales.checkPermission('customer', 'write', req.user))
      return res.status(403).json({ message: 'Customer creation unavailable.' });
    const input = req.body || {};
    const data = { branch_id: String(scope.branchId), name: input.name };
    if (typeof data.name !== 'string' || !data.name.trim())
      return res.status(422).json({ message: 'Enter a customer name.' });
    for (const field of checkoutFields(scope.branchSettings)) {
      const [key, required] = field.split(':');
      const value = input[key];
      if ((required && !String(value ?? '').trim()) || (value != null && typeof value !== 'string'))
        return res.status(422).json({ message: 'Check the required customer details.' });
      if (value?.trim()) data[key] = value.trim();
    }
    if (data.phone && input.allow_shared_phone === true) data.allow_shared_phone = true;
    req.body = data;
    return next();
  } catch (error) {
    return next(error);
  }
}

function taxEnabled(branch) {
  if (branch.country === 'India' && branch.indian_gst === 'gst_on') return true;
  return (branch.module_tax_enable ?? branch.tax_checkbox) === true;
}

function chargeOptions(tax) {
  return tax && Number.isFinite(Number(tax.rate)) && Number(tax.rate) > 0
    ? { taxName: String(tax.name || 'Tax').slice(0, 40), rate: Number(tax.rate) }
    : {};
}

async function open(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope) return res.status(403).json({ message: 'Checkout preview unavailable.' });
    const branch = scope.branchSettings;
    const money = policy(branch);
    return res.json({
      user: String(scope.userId),
      branch: String(scope.branchId),
      shop: branch.branch_name,
      ...(scope.register ? { register: scope.register } : {}),
      currency: money.currencyCode,
      digits: money.currencyDigits,
      canHold: true,
      ...(sales.checkPermission('sales', 'read', req.user) ? {
        pendingHolds: await require('../services/held-payment-completion').pendingRequests(await BaseModel.getDb(), scope),
      } : {}),
      ...(canInvoice(scope, req.user) ? {
        ...(documentEmail.canEmail(req.user) && sales.checkPermission('customer', 'read', req.user)
          ? { canEmailInvoice: true } : {}),
        canInvoice: true, canDraftInvoice: canRecordInvoice(scope, req.user), invoiceBuyers: sales.checkPermission('customer', 'read', req.user),
      } : {}),
      ...(canQuote(scope, req.user) ? {
        canQuote: true, quoteBuyers: sales.checkPermission('customer', 'read', req.user),
      } : {}),
      canPreviewReceipt: canPreviewReceipt(req.user),
      ...(scope.register && !scope.registerUnavailable && canCorrect(req.user) &&
        require('../utils/branch-access').allowed(req.user, 'sales', 'read') ? { canCheckDrawer: true } : {}),
      ...(canDesign(req.user) ? { canDesignReceipt: true } : {}),
      canReviewReturn: sales.checkPermission('sales', 'read', req.user),
      canExchange: !!scope.register && !scope.registerUnavailable && req.user?.access?.sales?.write === true &&
        sales.checkPermission('sales', 'read', req.user),
      canOpenDrawer: require('../utils/pos-permission.util').canPos(req.user, 'no_sale_open_drawer'),
      canCollect: sales.checkPermission('sales', 'read', req.user) && money.currencyDigits === 2,
      canResume: sales.checkPermission('sales', 'read', req.user),
      ...(sales.checkPermission('customer', 'write', req.user)
        ? { customerFields: checkoutFields(branch) }
        : {}),
      automaticReceipt: require('../services/automatic-receipt').enabled(branch),
      salesTeamEnabled: branch.sales_team_enable === true,
      tipsEnabled: branch.staff_shifts_enable !== false && branch.staff_tips_enable === true,
      couponsEnabled: branch.module_marketing_enable === true,
      chargesEnabled: branch.custom_charges_enable === true,
      saleTimeZone: require('../helpers/sale-instant').editableZone(branch),
      quickEdit: branch.sale_quick_edit_enable !== false,
      askQuantity: branch.sales_ask_quantity === true,
      scaleEnabled: [true, 'true'].includes(branch.hardware_weight_machine_enable),
    });
  } catch (error) {
    return next(error);
  }
}

function saleProducts(db, license, branch, ids, visibility = {}) {
  return db
    .collection('items')
    .find(
      {
        ...visibility,
        _id: { $in: ids },
        license,
        'branch_access.branch_id': branch,
        del_status: { $nin: [1, '1', true] },
        available_for_sale: { $ne: false },
        item_status: 'active',
        open_price: { $ne: true },
      },
      { projection: { unit: 1, selling_units: 1, item_weight_machine_based: 1 } }
    )
    .toArray();
}

// New invoice products follow the same scoped catalogue and price decision
// as New Sale. A document has no selling-unit conversion snapshot.
async function priceInvoiceAdditions(scope, rows, customerId) {
  const ids = rows.map(row => new ObjectId(row.product));
  const products = await saleProducts(await BaseModel.getDb(), new ObjectId(scope.licenseId),
    new ObjectId(scope.branchId), ids, await require('../services/demo-data').filterFor('items', scope));
  if (products.length !== ids.length || products.some(product =>
    product.selling_units?.length || [true, 'true', 1, '1'].includes(product.item_weight_machine_based))) return null;
  const items = rows.map(row => ({ item_id: row.product, item_quantity: row.qty }));
  const result = await service.previewSale({
    items, ...(customerId ? { customer_id: String(customerId) } : {}),
    ...(scope.register ? { register_id: scope.register.id } : {}),
  }, scope, {});
  if (!result.status || result.data.items.length !== rows.length) return null;
  return cartQuote.documentItems(result.data, items)?.lines || null;
}

// Only accept the fields this retail page owns. Read product names and prices
// from the authorized catalog and never accept a caller-provided policy.
async function total(req, res, next, documentType = '', settleExchange = false) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req, true);
    if (!scope) return res.status(403).json({ message: 'Checkout preview unavailable.' });
    if (scope.registerUnavailable) return res.status(403).json({
      data: { code: 'register_unavailable' },
      message: 'Check your register session. Resume it on this device before continuing.',
    });
    const validId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
    const exchange = settleExchange || req.body?.exchangeReturn !== undefined;
    if (exchange && (documentType || req.body.fromQuotation !== undefined || !scope.userId ||
        !sales.checkPermission('sales', 'read', req.user)))
      return res.status(403).json({ message: 'Exchange review unavailable.' });
    if (exchange) {
      scope.customerAccess = sales.checkPermission('customer', 'read', req.user);
      scope.walletAccess = scope.customerAccess;
      if ((req.body.customer_id || req.body.exchangeReturn?.method === 'Wallet') &&
          (!scope.customerAccess || !validId(req.body.customer_id)))
        return res.status(403).json({ message: 'Original customer unavailable.' });
    }
    let coordinator;
    if (settleExchange) {
      if (req.user?.access?.sales?.write !== true)
        return res.status(403).json({ message: 'Sale and return access required.' });
      coordinator = await require('../services/exchange-settlement').open(await BaseModel.getDb(), scope, req.body || {}, settleExchange);
      if (coordinator.response)
        return res.status(coordinator.response.status).json(coordinator.response.body);
      if (['status', 'points', 'links', 'return-only'].includes(settleExchange))
        return res.status(409).json({ message: 'Check the original till before continuing.' });
      // The return review checks the original customer before any write.
      if (req.body.create_customer_on_save || req.body.redeem_points !== undefined ||
          req.body.charges !== undefined || req.body.coupon_code !== undefined || req.body.tip_amount !== undefined)
        return res.status(422).json({ message: 'Check the original customer and remove extra charges.' });
    }
    // Only explicit pre-write refusals may release this till's pending
    // exchange. A status lookup never enters the pricing or write path.
    const rejectPreview = (status, body) => {
      if (coordinator) return res.status(status).json({
        ...body, type: 'error', data: { ...body.data, submission_outcome: 'not_saved',
          request_id: req.body.idempotencyKey },
      });
      return res.status(status).json(body);
    };
    const quotations = canQuote(scope, req.user);
    const invoices = canRecordInvoice(scope, req.user);
    let conversion;
    if (req.body?.fromQuotation !== undefined) {
      if (documentType || !quotations || req.user.access?.sales?.write === false ||
          !sales.checkPermission('customer', 'read', req.user))
        return res.status(403).json({ message: 'Quotations unavailable.' });
      conversion = await require('../services/quote-booking').prepare(scope, req.body.fromQuotation);
      if (!conversion) return res.status(409).json({ message: 'Review the updated quotation.' });
      scope.allowCounterPriceOverride = sales.canOverrideCounterPrice(req, {});
    }
    const invoice = documentType === 'invoice';
    const numberField = invoice ? 'invoice_id' : 'quote_id';
    let documentId, recover;
    const receipt = (number, existing = false) => ({
      number, ...(invoice ? { id: String(documentId) } : {}), ...(existing ? { existing: true } : {}),
    });
    if (documentType) {
      if (!(invoice ? invoices : quotations))
        return res.status(403).json({ message: invoice ? 'Invoices unavailable.' : 'Quotations unavailable.' });
      documentId = cartQuote.identity(scope, req.body || {}, invoice);
      if (!documentId) return res.status(422).json({ message: 'Review the document again.' });
      const db = await BaseModel.getDb();
      recover = () => db.collection(invoice ? 'invoices' : 'quotes').findOne({
        _id: documentId,
        license: new ObjectId(scope.licenseId),
        branch_id: new ObjectId(scope.branchId),
      }, { projection: { [numberField]: 1 } });
      const found = await recover();
      if (found) return res.json(receipt(found[numberField], true));
      if (req.body.checkOnly) return res.status(404).json({ message: invoice ? 'Invoice not found' : 'Quotation not found.' });
    }
    const inputDraft = conversion?.draft || req.body || {};
    const { items, customer_id, extra_discount, extra_discount_type } = inputDraft;
    if (
      !Array.isArray(items) ||
      !items.length ||
      items.length > 100 ||
      items.some(
        (item) =>
          !validId(item?.item_id) ||
          !Number.isFinite(item.item_quantity) ||
          item.item_quantity <= 0 ||
          item.item_quantity > Number.MAX_SAFE_INTEGER
      ) ||
      (customer_id !== '' && !validId(customer_id)) ||
      !Number.isFinite(extra_discount) ||
      extra_discount < 0 ||
      !['price', 'percent'].includes(extra_discount_type)
    )
      return res.status(422).json({ message: 'Check the items and discount.' });
    let tip;
    if (inputDraft.tip_amount !== undefined || inputDraft.tip_in_total !== undefined) {
      const { tip_amount, tip_in_total } = inputDraft;
      if (!Number.isFinite(tip_amount) || tip_amount <= 0 || typeof tip_in_total !== 'boolean')
        return res.status(422).json({ message: 'Check the staff tip amount and collection method.' });
      tip = { tip_amount, tip_in_total };
    }
    let coupon;
    if (inputDraft.coupon_code !== undefined) {
      if (scope.branchSettings.module_marketing_enable !== true)
        return res.status(403).json({ message: 'Coupons are disabled for this branch.' });
      if (typeof inputDraft.coupon_code !== 'string' || !inputDraft.coupon_code.trim())
        return res.status(422).json({ message: 'Enter a coupon code.' });
      coupon = inputDraft.coupon_code.trim();
    }
    let charges;
    if (inputDraft.charges !== undefined) {
      if (scope.branchSettings.custom_charges_enable !== true)
        return res.status(403).json({ message: 'Additional charges are disabled for this branch.' });
      if (!Array.isArray(inputDraft.charges) || inputDraft.charges.length > 20 ||
          inputDraft.charges.some((c) => typeof c?.name !== 'string' ||
            !Number.isFinite(c.amount) || typeof c.taxed !== 'boolean'))
        return res.status(422).json({ message: 'Check the charge names and amounts.' });
      if (!taxEnabled(scope.branchSettings) && inputDraft.charges.some((c) => c.taxed))
        return res.status(422).json({ message: 'Remove tax from charges before continuing.' });
      charges = inputDraft.charges.map(({ name, amount, taxed }) => ({ name, amount, taxed }));
    }
    const db = await BaseModel.getDb();
    const license = new ObjectId(scope.licenseId);
    const branch = new ObjectId(scope.branchId);
    if (inputDraft.create_customer_on_save === true) {
      if (!sales.checkPermission('customer', 'write', req.user))
        return res.status(403).json({ message: 'Customer creation unavailable.' });
      const fields = checkoutFields(scope.branchSettings);
      let plan;
      try {
        plan = await require('../services/sale-customer').plan(db, { branchId: branch, license }, inputDraft, fields);
      } catch (error) {
        if (error.code !== 'customer_review') throw error;
        return res.status(422).json({
          message: error.message, data: { code: error.code, customer_field: error.field },
        });
      }
      if (!plan?.pending)
        return res.status(422).json({ message: 'Choose the saved customer or enter a different name.' });
    }
    const ids = [...new Set(items.map((line) => line.item_id))].map((id) => new ObjectId(id));
    const visible = conversion || exchange ? await require('../services/demo-data').filterFor('items', scope) : {};
    const products = await saleProducts(db, license, branch, ids, visible);
    if (products.length !== ids.length)
      return rejectPreview(422, { message: 'An item is unavailable for this sale.' });
    const requested = inputDraft.redeem_points;
    const canRead = customer_id && sales.checkPermission('customer', 'read', req.user);
    const documentFields = (quotations || invoices) && canRead
      ? { name: 1, phone: 1, email: 1, address: 1, gst_number: 1, gstin: 1 } : {};
    const buyer = customer_id && await db.collection('customers').findOne(
      { _id: new ObjectId(customer_id), license, branch_id: branch, is_deleted: { $ne: true } },
      { projection: canRead ? { ...documentFields, 'loyalty.points': 1, balance: 1, partial_balance: 1 } : { _id: 1 } }
    );
    if (customer_id && !buyer)
      return rejectPreview(422, { message: 'Choose a customer from this branch.' });
    const rules = canRead && await new LoyaltyService().getConfig(branch);
    const balance = Math.max(0, Math.floor(Number(buyer?.loyalty?.points) || 0));
    if (requested !== undefined && (!rules?.enabled || !Number.isSafeInteger(requested) || requested < 1))
      return res.status(422).json({ message: 'Check the customer and points.' });
    const catalog = new Map(products.map((item) => [String(item._id), item]));
    const choices = new Set();
    const linesToPrice = [];
    const quantities = [];
    const invalidUnits = (data) => rejectPreview(422, {
      message: 'Check the selling units and quantities. Refresh the product and try again.',
      ...(data ? { data } : {}),
    });
    try {
      for (const input of items) {
        const { item_id, item_quantity, item_unit } = input;
        const product = catalog.get(item_id);
        const weighed = [true, 'true', 1, '1'].includes(product.item_weight_machine_based);
        if (
          weighed || scope.branchSettings.sales_ask_quantity === true
            ? item_quantity > 100000 || Number(item_quantity.toFixed(3)) !== item_quantity
            : !Number.isSafeInteger(item_quantity)
        )
          return res.status(422).json({ message: 'Check the quantity and decimal places.' });
        const line = { item_id, item_quantity };
        if (conversion?.draft.quote_price_honoured) line.sale_inline_item_price = input.sale_inline_item_price;
        const fixed = input.sale_inline_discount_value;
        const percent = input.sale_inline_discount_pervalue;
        if (fixed !== undefined || percent !== undefined) {
          if (scope.branchSettings.sale_quick_edit_enable === false)
            return res.status(403).json({ message: 'Line editing is disabled for this branch.' });
          if (
            !Number.isFinite(fixed) ||
            !Number.isFinite(percent) ||
            fixed < 0 ||
            percent < 0 ||
            percent > 100 ||
            (fixed > 0 && percent > 0)
          )
            return res.status(422).json({ message: 'Choose an amount or a percentage per unit.' });
          line.sale_inline_discount_value = fixed;
          line.sale_inline_discount_pervalue = percent;
        }
        if (conversion) {
          // Only the product's base quantity is represented on a catalogue
          // quotation. Show that unit in approval and tender review as well.
          const base = sellingUnits.resolve(product);
          const source = conversion.quote.items[linesToPrice.length];
          if (!require('../services/quote-booking').baseQuantity(source, base))
            return invalidUnits({ code: 'quote_unit' });
          if (weighed || product.selling_units?.length) {
            if (!product.unit) throw new Error('Missing base unit.');
            line.item_unit = base.unit;
            line.line_id = 'quote_' + conversion.draft.source_quote_id + '_' + item_id;
          }
        } else if (weighed || product.selling_units?.length || item_unit !== undefined) {
          if (typeof item_unit !== 'string' || !item_unit.trim() || !orderLine.id(input))
            throw new Error('Choose a selling unit.');
          line.item_unit = item_unit.trim();
          line.line_id = input.line_id;
        }
        const unitChoice = sellingUnits.resolve(product, line.item_unit);
        const choice = JSON.stringify([item_id, unitChoice.unit]);
        if (choices.has(choice)) throw new Error('Combine quantities for the same selling unit.');
        choices.add(choice);
        quantities.push(sellingUnits.stockQuantity({ unit_conversion: unitChoice }, item_quantity));
        linesToPrice.push(line);
      }
      orderLine.validate(linesToPrice);
    } catch {
      return invalidUnits();
    }
    // Load one current, scoped rate for both the editor label and the preview.
    const quotedRate = charges && taxEnabled(scope.branchSettings)
      ? await defaultChargeTax(scope)
      : null;
    const result = await service.previewSale(
      {
        items: linesToPrice,
        ...(scope.register ? { register_id: scope.register.id } : {}),
        ...tip,
        ...(charges ? { charges } : {}),
        ...(coupon ? { coupon_code: coupon } : {}),
        customer_id,
        extra_discount,
        extra_discount_type,
      },
      scope,
      {
        quoteChargeTax: !!charges, quotedRate,
        ...(requested !== undefined ? {
          redemption: { price: (sale, basis) => quotePoints(sale, requested, basis, balance, rules) },
        } : {}),
        ...(coupon ? { priceCoupon: (sale, basis) => sales.prepareCouponRedemption(req, sale, basis) } : {}),
      }
    );
    if (!result.status)
      return rejectPreview(422, {
        message: result.message,
        ...(coupon && result.couponIssue === 'customer' ? { couponIssue: 'customer' } : {}),
      });
    const { header, items: lines, subtotal } = result.data;
    if (conversion) {
      const { draft, quote } = conversion;
      if (draft.quote_price_honoured && (header.salesTotalForDoc !== quote.total ||
          lines.length !== quote.items.length || lines.some((line, i) =>
            line.unitPrice !== quote.items[i].unit_price || line.total !== quote.items[i].line_total ||
            (line.taxAmount || 0) !== (quote.items[i].tax_amount || 0))))
        return res.status(409).json({ message: 'Review the updated quotation.', data: { code: 'quote_amount' } });
      draft.customer_name = buyer?.name || 'Walk-In-Customer';
      draft.items = linesToPrice.map((line, i) => ({ ...line, item_name: lines[i].name }));
      if (charges) draft.charges = result.data.charges;
      if (result.data.zeroDueReview) draft.zero_due_review = result.data.zeroDueReview;
      draft.sales_sub_total = subtotal;
    }
    const discounted = linesToPrice.some(
      (line) => line.sale_inline_discount_value > 0 || line.sale_inline_discount_pervalue > 0
    );
    const discountPolicy = extra_discount > 0 || discounted
      ? sales.manualDiscountPolicy(req.user, {
          items: linesToPrice,
          extra_discount,
          extra_discount_type,
          sales_sub_total: subtotal,
          sales_total: header.salesTotalForDoc,
        })
      : undefined;
    let exchangeReview;
    if (exchange) {
      const reviewed = await require('../services/exchange-review').review(db, scope, req.body.exchangeReturn, {
        items: linesToPrice, prices: lines, header, customer_id, charges: result.data.charges,
        extra_discount, extra_discount_type, discountPolicy,
      });
      if (reviewed.status !== 200) return rejectPreview(reviewed.status, reviewed.body);
      if (settleExchange) {
        const outcome = await coordinator.settle({
          reviewed, pricing: result.data,
          payload: { items: linesToPrice, customer_id, extra_discount, extra_discount_type },
          authorize: () => sales.authorizeExchange(req, discountPolicy),
          audit: (refund, replacement) => sales.auditExchange(req, reviewed.body, refund, replacement),
        });
        return res.status(outcome.status).json(outcome.body);
      }
      exchangeReview = {
        ...reviewed.body,
        approval: !require('../utils/pos-permission.util').canPos(req.user, 'refund'),
      };
    }
    const quotation = (quotations || invoices) && (customer_id && !canRead
      ? { issue: 'customer' }
      : cartQuote.prepare(result.data, buyer, linesToPrice, discountPolicy, inputDraft));
    if (documentType) {
      if (!quotation.revision || quotation.revision !== req.body.revision)
        return res.status(409).json({ message: 'The cart changed. Review the document again.' });
      const ctx = {
        branchId: scope.branchId, licenseId: scope.licenseId,
        userName: req.user.username, branchName: scope.branchSettings.branch_name,
      };
      let saved;
      if (invoice) {
        saved = await new InvoiceRepository().upsertInvoice(quotation.data, '', { ...ctx, cartInvoiceId: documentId });
      } else {
        const QuoteRepository = require('../repositories/quote.repository');
        const valid_until = new Date(InvoiceRepository.calendarDay(scope.branchSettings).getTime() + 7 * 86400000).toISOString().slice(0, 10);
        saved = await new QuoteRepository().upsertQuote({ ...quotation.data, valid_until }, '', { ...ctx, cartQuoteId: documentId });
      }
      if (saved.status) return res.json(receipt(saved.data[numberField]));
      const found = await recover();
      if (found) return res.json(receipt(found[numberField], true));
      return res.status(503).json({ message: invoice ? 'Could not confirm the invoice.' : 'Could not confirm the quotation.' });
    }
    const documentReview = quotation && (quotation.issue ? { issue: quotation.issue } :
      { revision: quotation.revision, total: quotation.total });
    const wallet = canRead && !result.data.tip?.collect &&
      walletOffer(buyer, header.salesTotalForDoc, scope.branchSettings);
    return res.json({
      ...(exchangeReview ? { exchangeReview } : {}),
      ...(conversion ? { saleDraft: conversion.draft } : {}),
      ...(quotations ? { quotation: documentReview } : {}),
      ...(invoices ? { invoice: documentReview } : {}),
      ...(scope.manualMethods.length ? { manualMethods: scope.manualMethods } : {}),
      subtotal,
      ...(canRead && [true, 'true'].includes(buyer?.partial_balance) && !result.data.tip?.collect &&
        header.salesTotalForDoc > 0 ? { customerCredit: true } : {}),
      ...(wallet ? { wallet } : {}),
      ...(rules?.enabled ? { loyalty: {
        balance,
        ...(requested !== undefined ? { used: header.loyaltyRedeemPoints, discount: header.loyaltyRedeemValue } : {}),
      } } : {}),
      ...(tip ? { tip: result.data.tip } : {}),
      ...(result.data.zeroDueReview ? { zeroDueReview: result.data.zeroDueReview } : {}),
      ...(charges ? { charges: result.data.charges, chargeOptions: chargeOptions(quotedRate) } : {}),
      ...(coupon ? { coupon: { code: header.couponCode, discount: header.couponDiscountValue } } : {}),
      discountPolicy,
      header: {
        salesTotalForDoc: header.salesTotalForDoc,
        salesExtraDiscount: header.salesExtraDiscount,
        roundOffForDoc: header.roundOffForDoc,
      },
      items: lines.map(({ name, quantity, total, unitPrice, taxAmount, discountAmount, discountPercent }, index) => ({
        ...(Number.isFinite(unitPrice) ? { unitPrice } : {}),
        ...(taxAmount > 0 ? { taxAmount } : {}),
        ...(discountAmount > 0 ? { discountAmount } : discountPercent > 0 ? { discountPercent } : {}),
        name,
        quantity,
        total,
        ...(linesToPrice[index].item_unit
          ? { unit: linesToPrice[index].item_unit, baseQuantity: quantities[index] }
          : scope.branchSettings.sales_ask_quantity === true
            ? { unit: catalog.get(linesToPrice[index].item_id).unit }
            : {}),
      })),
    });
  } catch (error) {
    return next(error);
  }
}

const InvoiceRepository = require('../repositories/invoice.repository');

async function quotationInvoice(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canQuote(scope, req.user) || scope.branchSettings.invoices_enable !== true)
      return res.status(403).json({ message: 'Quotations unavailable.' });
    const { id, revision } = req.body || {};
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id) ||
        typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))
      return res.status(400).json({ message: 'Review the updated quotation.' });
    return await require('./invoices.controller').convertQuotation(req, res, {
      branchId: scope.branchId, licenseId: scope.licenseId, branchName: scope.branchSettings.branch_name,
      userId: scope.userId, userName: req.user.username || req.user.email || '',
    }, id, revision);
  } catch (error) {
    return next(error);
  }
}

function editQuotation(req, res, next) {
  return savedDocuments(req, res, next, false, 'editQuote');
}

function deleteQuotation(req, res, next) {
  return savedDocuments(req, res, next, false, 'deleteQuote');
}

function decideQuotation(req, res, next) {
  return savedDocuments(req, res, next, false, 'decideQuote');
}

function savedQuotations(req, res, next) {
  return savedDocuments(req, res, next, false);
}

function canRecordInvoice(scope, user) {
  return canInvoice(scope, user) && user.access?.sale?.write !== false && user.access?.sales?.write !== false;
}

async function invoiceTaxes(scope) {
  if (!taxEnabled(scope.branchSettings)) return [];
  const db = await BaseModel.getDb();
  const taxes = await db.collection('grouptax').find({
    license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId),
    del_status: { $nin: [1, '1', true] }, is_deleted: { $ne: true },
  }, { projection: { name: 1, rate: 1 } }).sort({ name: 1, _id: 1 }).toArray();
  return taxes.filter(row => row.name && Number(row.rate) > 0 && Number(row.rate) <= 100)
    .map(row => ({ id: String(row._id), name: String(row.name).slice(0, 40), rate: Number(row.rate) }));
}

function configureLineReview(ctx, req, scope) {
  ctx.priceAdditions = (rows, customer) => priceInvoiceAdditions(scope, rows, customer);
  Object.assign(ctx, invoicePricing(req, scope.branchSettings));
  ctx.invoiceTaxes = () => invoiceTaxes(scope);
  ctx.checkPrices = async (lines, customer) => {
    const items = lines.map(line => ({
      item_id: String(line.item_id), item_quantity: line.qty, sale_inline_item_price: line.unit_price,
      item_price: line.unit_price, tax: line.tax_value, tax_type: line.tax_type,
    }));
    const decision = await service.previewSale({
      items, ...(customer ? { customer_id: String(customer) } : {}),
      ...(scope.register ? { register_id: scope.register.id } : {}),
    }, { ...scope, allowCounterPriceOverride: true });
    return decision.status && decision.data.items.length === items.length &&
      decision.data.items.every((item, i) => item.unitPrice === lines[i].unit_price);
  };
}

async function editInvoice(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canRecordInvoice(scope, req.user) || !sales.checkPermission('customer', 'read', req.user))
      return res.status(403).json({ message: 'Invoices unavailable.' });
    const body = req.body || {};
    if (typeof body.id !== 'string' || !/^[a-f0-9]{24}$/i.test(body.id) || typeof body.reviewedAt !== 'string')
      return res.status(422).json({ message: 'Check the invoice before continuing.' });
    const ctx = { branchId: scope.branchId, licenseId: scope.licenseId,
      userName: req.user.username || req.user.email || '' };
    ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
    const changeBuyer = Object.hasOwn(body, 'buyerId');
    if (changeBuyer || Object.hasOwn(body, 'lines')) {
      if (changeBuyer) {
        if (typeof body.buyerId !== 'string' || !/^[a-f0-9]{24}$/.test(body.buyerId) ||
            Object.keys(body).some(key => ['lines', 'invoiceDiscount', 'adjustments'].includes(key)))
          return res.status(422).json({ message: 'Check the invoice before continuing.' });
        ctx.resolveBuyer = async id => {
          const db = await BaseModel.getDb();
          const customer = await db.collection('customers').findOne({
            _id: new ObjectId(id), license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId),
            is_deleted: { $ne: true }, ...await require('../services/demo-data').filterFor('customers', scope),
          }, { projection: { name: 1, phone: 1, email: 1, address: 1, gst_number: 1, gstin: 1 } });
          return customer && { customer_id: customer._id, ...cartQuote.buyerSnapshot(customer) };
        };
        ctx.creditAllowed = async (id, total) => {
          const CreditService = require('../services/credit.service');
          return (await new CreditService().checkCreditLimit(id, total, scope.branchId, scope)).allowed;
        };
      }
      configureLineReview(ctx, req, scope);
      const result = await new InvoiceRepository().editLines(body.id, body, ctx);
      if (!result.status) return res.status(result.code).json({ message: 'Check the invoice before continuing.' });
      return res.json(result.preview ? { preview: result.preview } : { saved: true });
    }
    const result = await new InvoiceRepository().editDetails(body.id, body, ctx);
    if (!result.status) return res.status(result.code).json({ message: 'Check the invoice before continuing.' });
    return res.json({ saved: true });
  } catch (error) {
    return next(error);
  }
}

async function deleteInvoice(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canRecordInvoice(scope, req.user) || !deletion.canDeleteDraft(req.user))
      return res.status(403).json({ message: 'Invoices unavailable.' });
    const { id, reviewedAt } = req.body || {};
    const ctx = { branchId: scope.branchId, licenseId: scope.licenseId, reviewedAt: deletion.revision(reviewedAt) };
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id) || !ctx.reviewedAt)
      return res.status(422).json({ message: 'Check the invoice before continuing.' });
    ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
    const result = await new InvoiceRepository().deleteInvoice(id, ctx);
    if (!result.status) return res.status(409).json({ message: 'Check the invoice before continuing.' });
    return res.json({ deleted: true });
  } catch (error) {
    return next(error);
  }
}

async function cancelInvoice(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canRecordInvoice(scope, req.user))
      return res.status(403).json({ message: 'Invoices unavailable.' });
    const { id, reviewedAt, reason } = req.body || {};
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id) ||
        typeof reviewedAt !== 'string' || !Number.isFinite(Date.parse(reviewedAt)) ||
        typeof reason !== 'string' || reason.length > 200)
      return res.status(422).json({ message: 'Check the invoice before continuing.' });
    const ctx = { branchId: scope.branchId, licenseId: scope.licenseId, userName: req.user.username || req.user.email || '' };
    ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
    const result = await new InvoiceRepository().transition(id, 'cancel', { reviewedAt, reason }, ctx);
    if (!result.status) return res.status(409).json({ message: 'Check the invoice before continuing.' });
    return res.json({ cancelled: true });
  } catch (error) {
    return next(error);
  }
}

async function invoiceIssue(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canRecordInvoice(scope, req.user))
      return res.status(403).json({ message: 'Invoices unavailable.' });
    const { id, reviewedAt, reviewedTotal, checkOnly } = req.body || {};
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/i.test(id) ||
        (checkOnly !== true && (checkOnly !== false || typeof reviewedAt !== 'string' ||
          !Number.isFinite(Date.parse(reviewedAt)) || !Number.isFinite(reviewedTotal) || reviewedTotal < 0)))
      return res.status(422).json({ message: 'Check the invoice before continuing.' });
    const ctx = { branchId: scope.branchId, licenseId: scope.licenseId,
      branchName: scope.branchSettings.branch_name, userId: scope.userId,
      userName: req.user.username || req.user.email || '', checkIssueOnly: checkOnly,
      reviewedAt, reviewedTotal, ...invoicePricing(req, scope.branchSettings) };
    ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
    const result = await require('../services/invoice-booking').issueInvoice(id, ctx);
    if (!result.status) {
      const code = ['CREDIT_LIMIT', 'INVOICE_TOTAL', 'INVOICE_PERMISSION'].includes(result.code) ? result.code : 'REVIEW';
      return res.status(409).json({ code, message: 'Check the invoice before continuing.' });
    }
    return res.json({ issued: true, pending: result.data.mirrored === false, recovered: result.data.already === true });
  } catch (error) {
    return next(error);
  }
}

async function invoicePayment(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canRecordInvoice(scope, req.user))
      return res.status(403).json({ message: 'Invoices unavailable.' });
    const { id, request_id, checkOnly, amount, expectedBalance, method, reference } = req.body || {};
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/i.test(id) ||
        typeof request_id !== 'string' || !/^[a-zA-Z0-9:_-]{16,160}$/.test(request_id))
      return res.status(422).json({ message: 'Check the payment request.' });
    const sync = require('../services/invoice-sync');
    if (checkOnly !== true && (typeof amount !== 'number' || !sync.validAmount(amount) ||
        typeof expectedBalance !== 'number' || !sync.validAmount(expectedBalance) ||
        !['Cash', 'Bank transfer', 'UPI', 'Card', 'Cheque', 'Other'].includes(method) ||
        typeof reference !== 'string' || reference.length > 80))
      return res.status(422).json({ message: 'Check the payment request.' });
    const ctx = { branchId: scope.branchId, licenseId: scope.licenseId,
      userName: req.user.username || req.user.email || '' };
    ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
    const found = await new InvoiceRepository().getInvoice(id, ctx);
    if (found.linkPending) return res.status(409).json({ message: found.message });
    if (found.unavailable) return res.status(503).json({ message: 'Invoices unavailable.' });
    if (!found.status) return res.status(404).json({ message: 'Invoice not found' });
    const invoice = found.data;
    if (!invoice.sale_id || !['unpaid', 'partial', 'paid'].includes(invoice.status))
      return res.status(409).json({ message: 'Check the invoice before continuing.' });
    const result = await sync.recordPayment(invoice, checkOnly === true ? { request_id, checkOnly: true } :
      { request_id, amount, expectedBalance, method, reference }, ctx);
    if (!result.status || !Number.isFinite(result.data?.amount))
      return res.status(result.pending ? 503 : 409).json({ message: 'Check the invoice before continuing.' });
    return res.json({ received: result.data.amount, remaining: result.data.balance });
  } catch (error) {
    return next(error);
  }
}

function savedInvoices(req, res, next) {
  return savedDocuments(req, res, next, true);
}

function emailQuotation(req, res, next) {
  return savedDocuments(req, res, next, false, 'email');
}

function shareQuotation(req, res, next) {
  return savedDocuments(req, res, next, false, 'link');
}

function emailInvoice(req, res, next) {
  return savedDocuments(req, res, next, true, 'email');
}

function refreshInvoice(req, res, next) {
  return savedDocuments(req, res, next, true, 'refresh');
}

function shareInvoice(req, res, next) {
  return savedDocuments(req, res, next, true, 'link');
}

async function savedDocuments(req, res, next, invoices, action) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    const unavailable = () => invoices ? { message: 'Invoices unavailable.' } : { message: 'Quotations unavailable.' };
    if (!scope || !(invoices ? canInvoice : canQuote)(scope, req.user))
      return res.status(403).json(unavailable());
    const includeBuyer = sales.checkPermission('customer', 'read', req.user);
    const ctx = { branchId: scope.branchId, licenseId: scope.licenseId,
      invoiceSummary: invoices, quoteSummary: !invoices, includeBuyer };
    const body = req.body || {};
    const copies = () => BaseModel.getDb().then(db =>
      require('../services/document-summaries').reader(db, invoices ? 'invoices' : 'quotes', ctx));
    if (body.copies === true) {
      if (action || body.linked || body.paperRevision || body.section) return res.status(400).json(unavailable());
      if (Object.hasOwn(body, 'id')) {
        const copy = await (await copies()).get(body.id);
        return copy ? res.json(copy) : res.status(404).json(unavailable());
      }
    }
    // Only the dedicated command routes may send or publish a document.
    const shareAllowed = invoices && includeBuyer && canRecordInvoice(scope, req.user);
    const canEditQuote = !invoices && includeBuyer && req.user.access?.sales?.write !== false &&
      sales.checkPermission('sales', 'write', req.user);
    if (action === 'deleteQuote') {
      if (!canEditQuote || !deletion.canDeleteDraft(req.user)) return res.status(403).json(unavailable());
      if (typeof body.id !== 'string' || !/^[a-f0-9]{24}$/i.test(body.id) || typeof body.revision !== 'string')
        return res.status(422).json(unavailable());
      const Quote = require('../repositories/quote.repository');
      const result = await new Quote().deleteQuote(body.id, ctx, body.revision);
      if (!result.status) return res.status(result.uncertain ? 503 : 409).json(unavailable());
      return res.json({ deleted: true });
    }
    if (action === 'editQuote' || action === 'decideQuote') {
      if (!canEditQuote) return res.status(403).json(unavailable());
      if (typeof body.id !== 'string' || !/^[a-f0-9]{24}$/i.test(body.id))
        return res.status(422).json(unavailable());
      const Quote = require('../repositories/quote.repository');
      if (action === 'decideQuote') {
        if (body.decision === 'check-sale') {
          const result = await new Quote().transition(body.id, 'check-sale', {}, ctx);
          if (!result.status) return res.status(result.uncertain ? 503 : 409).json(unavailable());
          return res.json({ saved: true });
        }
        if (!['accept', 'decline', 'cancel'].includes(body.decision) || typeof body.revision !== 'string')
          return res.status(422).json(unavailable());
        const repo = new Quote();
        const { data: reviewed, status: found } = await repo.getQuote(body.id, ctx);
        if (!found || !reviewed) return res.status(404).json(unavailable());
        if (!Quote.editable(reviewed) || body.revision !== InvoiceRepository.quoteRevision(reviewed))
          return res.status(409).json(unavailable());
        const result = await repo.transition(body.id, body.decision, {}, ctx, reviewed);
        if (!result.status) return res.status(result.uncertain ? 503 : 409).json(unavailable());
        return res.json({ saved: true });
      }
      if (body.section === 'lines' || body.section === 'pricing') {
        configureLineReview(ctx, req, scope);
        const result = await new Quote().editLines(body.id, { ...body.details, reviewedAt: body.reviewedAt },
          { ...ctx, quotePricing: body.section === 'pricing', userName: req.user.username || req.user.email || '' });
        if (!result.status) return res.status(result.code).json(unavailable());
        return res.json(result.preview ? { preview: result.preview } : { saved: true });
      }
      const saved = await new Quote().editDetails(body.id, body.reviewedAt, body.details,
        { ...ctx, quoteSection: body.section, userName: req.user.username || req.user.email || '' });
      if (!saved.status) return res.status(saved.conflict ? 409 : 422).json(unavailable());
      return res.json({ saved: true });
    }
    if (action === 'refresh') {
      if (!canRecordInvoice(scope, req.user)) return res.status(403).json(unavailable());
      if (!body.id) return res.status(400).json(unavailable());
    } else if (action) {
      const mayPublish = invoices ? shareAllowed : canEditQuote;
      const mayEmail = (invoices ? includeBuyer : canEditQuote) && documentEmail.canEmail(req.user);
      if (action === 'link' ? !mayPublish : !mayEmail) {
        return res.status(403).json(unavailable());
      }
      if (!body.id || !body.paperRevision || body.linked || Object.hasOwn(body, 'section'))
        return res.status(400).json(unavailable());
    }
    if (invoices || body.linked === true)
      ctx.invoiceVisibility = await require('../services/demo-data').filterFor('invoices', ctx);
    const QuoteRepository = require('../repositories/quote.repository');
    const repository = invoices ? new InvoiceRepository() : new QuoteRepository();
    const invoiceSummary = (doc) => ({
      id: String(doc._id), number: doc.invoice_id, status: doc.pending_receipt ? 'collecting' : doc.issue_pending ? 'pending' : doc.status,
      created: doc.created_date, total: doc.total,
      ...(includeBuyer ? { buyer: doc.customer_name } : {}),
      ...(!doc.pending_receipt && ['unpaid', 'partial', 'paid'].includes(doc.status) ? {
        due: doc.due_date, balance: doc.balance ?? (doc.status === 'paid' ? 0 : doc.total),
        overdue: doc.is_overdue,
      } : {}),
    });
    const quoteDay = invoices ? null : InvoiceRepository.calendarDay(scope.branchSettings);
    const summary = invoices ? invoiceSummary : (q) => ({
      id: String(q._id), number: q.quote_id, status: q.sale_pending ? 'pending' : q.status, created: q.created_date,
      valid: q.valid_until, elapsed: !!q.valid_until && new Date(q.valid_until) < quoteDay, total: q.total, ...(includeBuyer ? { buyer: q.customer_name } : {}),
    });
    async function lineOptions(doc, rights) {
      const markup = !invoices && doc.pricing_mode === 'markup';
      return {
        ...(markup ? { markups: doc.items.map(line => ({ base: line.base_unit_price, percent: line.markup?.value })) } : {}),
        ...(rights.editCustom ? {
          customTaxes: await invoiceTaxes(scope),
          customLines: doc.items.map(line => line.kind === 'custom' ? {
            rate: line.tax_value, name: line.tax_name, mode: line.tax_type,
          } : null),
        } : {}),
        ...(rights.editCharges ? { adjustments: (doc.charges || []).map(({name, sign, type, value}) =>
          ({ name, sign, type, value })) } : {}),
        editPrices: rights.editPrices, editDiscounts: !markup && rights.editDiscounts,
        lineDiscounts: doc.items.map(line => line.discount || null),
        invoiceDiscount: doc.discount || null,
        productIds: doc.items.map(item => item.item_id || null),
      };
    }
    function breakdown(doc) {
      return {
        subtotal: doc.subtotal, tax: doc.tax_total, discount: doc.discount?.computed,
        items: doc.items.map(line => ({
          name: line.item_name, description: line.description, qty: line.qty, price: line.unit_price,
          total: line.line_total, discount: line.discount?.computed, tax: line.tax_amount,
          ...(line.tax_amount ? { taxType: line.tax_type } : {}),
        })),
        charges: (doc.charges || []).map(c => ({ name: c.name, amount: c.sign * c.computed })),
      };
    }
    // Whitelist printed fields. Never return the underlying sale, customer
    // record, request IDs, payment journal or internal invoice metadata.
    function paperOf(doc, quotation = false) {
      const keys = ['invoice_id','status','created_date','issue_date','due_date','reference',
        'source_quote_number','sale_number','is_overdue','customer_name','customer_address',
        'customer_phone','customer_email','customer_gstin','payment_method','bank_details',
        'terms','notes','layout','subtotal','tax_total','total','paid_amount','balance','sale_total'];
      const values = Object.fromEntries(keys.map(key => [key, doc[key]]));
      const discount = d => d && { type:d.type, value:d.value, computed:d.computed };
      const disclose = quotation && doc.pricing_mode === 'markup' && doc.show_markup === true;
      if (quotation) {
        for (const key of ['invoice_id','issue_date','due_date','reference','source_quote_number','sale_number',
          'is_overdue','paid_amount','balance','sale_total']) delete values[key];
        Object.assign(values, { quote_id: doc.quote_id, valid_until: doc.valid_until,
          terms: doc.terms || doc.note || '', show_markup: disclose });
      }
      return {
        ...values, ...(!quotation ? { sale_id:!!doc.sale_id } : {}), discount:discount(doc.discount),
        custom_blocks:(doc.custom_blocks || []).map(({title,text}) => ({title,text})),
        charges:(doc.charges || []).map(({name,sign,computed}) => ({name,sign,computed})),
        items:doc.items.map(l => ({
          item_name:l.item_name, description:l.description, qty:l.qty, unit_price:l.unit_price,
          tax_name:l.tax_name, tax_type:l.tax_type, tax_value:l.tax_value, tax_amount:l.tax_amount,
          line_total:l.line_total, discount:discount(l.discount),
          ...(disclose && l.markup ? { base_unit_price:l.base_unit_price, markup:discount(l.markup) } : {}),
        })),
      };
    }
    async function invoiceDetail(doc) {
      const rights = invoicePricing(req, scope.branchSettings);
      const draft = invoices && !doc.sale_id && doc.status === 'draft' && !doc.pending_receipt &&
        !doc.paid_amount && canRecordInvoice(scope, req.user);
      const pending = invoices && doc.status === 'draft' &&
        (doc.issue_pending || await repository.hasBooking(doc._id, ctx));
      const sync = require('../services/invoice-sync');
      const sale = invoices && doc.sale_id ? await sync.linkedSale(doc, ctx) : null;
      const snapshot = sale && sync.snapshotFromSale(sale);
      const mismatch = snapshot && (snapshot.balance !== doc.balance || snapshot.paid_amount !== doc.paid_amount ||
        snapshot.total !== (doc.sale_total ?? doc.total) || (snapshot.sale_number && snapshot.sale_number.slice(0, 40) !== doc.sale_number) ||
        doc.status !== (snapshot.balance <= 0 ? 'paid' : snapshot.paid_amount > 0 ? 'partial' : 'unpaid'));
      const printable = !mismatch && invoices && includeBuyer && !doc.pending_receipt && !doc.issue_pending && !pending &&
        ((doc.status === 'draft' && !doc.sale_id && !doc.paid_amount) || doc.status === 'cancelled' ||
          (doc.sale_id && ['unpaid','partial','paid'].includes(doc.status)));
      const paper = printable && paperOf(doc);
      const revision = paper && require('../utils/order-request-fingerprint')({
        id:String(doc._id), document:JSON.parse(JSON.stringify(paper)),
      });
      return {
        ...invoiceSummary(doc), ...breakdown(doc),
        ...(snapshot ? { linkedSale: {
          number: snapshot.sale_number, paid: snapshot.paid_amount, balance: snapshot.balance, total: snapshot.total,
          changed: !!mismatch, refresh: canRecordInvoice(scope, req.user),
          ...(includeBuyer && canPreviewReceipt(req.user) && sale.sale_process && snapshot.sale_number
            ? { receiptId: String(sale._id) } : {}),
        } } : {}),
        ...(revision && shareAllowed && require('../services/invoice-link').configured() ? { canLink: true } : {}),
        ...(revision ? { paperRevision:revision, ...(body.paperRevision === revision ? { paper } : {}) } : {}),
        ...(doc.status === 'cancelled' && includeBuyer && doc.cancel_reason ? { reason: doc.cancel_reason } : {}),
        ...(draft ? {
          ...(await deletion.available(repository, doc, ctx, req.user, pending) ? { canDelete: true } : {}),
          ...(pending ? { checkIssue: true, status: 'pending' } :
            { reviewedAt: doc.updated_date, linkedQuote: !!doc.source_quote_id }),
          due: doc.due_date,
          ...(includeBuyer && doc.updated_date && !pending ? {
            ...await lineOptions(doc, rights), details: {
            customer_email: doc.customer_email || '', customer_phone: doc.customer_phone || '',
            customer_address: doc.customer_address || '',
            reference: doc.reference || '', terms: doc.terms || '', notes: doc.notes || '',
          } } : {}),
        } : {}),
        ...(invoices && doc.sale_id && canRecordInvoice(scope, req.user) ? {
          ...(doc.pending_receipt ? { check: { request_id: doc.pending_receipt.request_id,
            amount: doc.pending_receipt.amount, method: doc.pending_receipt.method } } :
            { collectible: !mismatch && ['unpaid', 'partial'].includes(doc.status) && doc.balance > 0 }),
        } : {}),
        ...(!doc.pending_receipt && ['unpaid', 'partial', 'paid'].includes(doc.status) ? {
          paid: doc.paid_amount ?? (doc.status === 'paid' ? doc.total : 0),
          saleTotal: doc.sale_total,
        } : {}),
      };
    }
    if (Object.hasOwn(body, 'id')) {
      const missing = () => res.status(404).json(invoices ? { message: 'Invoice not found' } : { message: 'Quotation not found.' });
      if (typeof body.id !== 'string' || !/^[0-9a-f]{24}$/i.test(body.id)) return missing();
      if (invoices) {
        const found = await repository.getInvoice(body.id, ctx);
        if (found.linkPending) return res.status(409).json({ message: found.message });
        if (found.unavailable) return res.status(503).json(unavailable());
        if (!found.status) return missing();
        if (action === 'refresh') {
          const result = await require('../services/invoice-sync').refreshInvoice(found.data, ctx);
          if (!result.synced) return res.status(409).json(unavailable());
          return res.json({ refreshed: true });
        }
        const detail = await invoiceDetail(found.data);
        if (Object.hasOwn(body, 'paperRevision')) {
          if (!includeBuyer) return res.status(403).json(unavailable());
          if (!detail.paper) return res.status(409).json(unavailable());
          if (action === 'link') {
            return await require('../services/invoice-link').publish(repository, ctx, found.data, body.pdf_base64, res);
          }
          if (action === 'email') {
            const label = detail.paper.status === 'draft' ? 'Proforma invoice' : 'Invoice';
            return await documentEmail.deliver(res, scope.branchSettings, scope.branchSettings.branch_name || 'Posnic POS', {
              to: body.to, pdf_base64: body.pdf_base64,
              filename: detail.number, title: label + ' ' + detail.number,
            });
          }
          return res.json({
            paper: detail.paper,
            ...(shareAllowed && require('../utils/messaging-access').allowed(req.user, 'send_whatsapp')
              ? { canWhatsApp: true } : {}),
          });
        }
        return res.json(detail);
      }
      const record = await repository.getQuote(body.id, ctx);
      if (record.unavailable) return res.status(503).json({ message: 'Quotations unavailable.' });
      if (!record.status) return missing();
      const q = record.data;
      if (Object.hasOwn(body, 'section')) {
        if (!canEditQuote) return res.status(403).json(unavailable());
        if (body.reviewedAt !== (q.updated_date ? new Date(q.updated_date).toISOString() : null))
          return res.status(409).json(unavailable());
        if (body.section === 'lines' && QuoteRepository.editable(q))
          return res.json({ id: String(q._id), fields: await lineOptions(q, invoicePricing(req, scope.branchSettings)) });
        if (body.section === 'pricing' && QuoteRepository.editable(q)) {
          const rights = invoicePricing(req, scope.branchSettings);
          if (!QuoteRepository.canPrice(q, rights)) return res.status(403).json(unavailable());
          const markup = q.pricing_mode === 'markup';
          return res.json({ id: String(q._id), fields: {
            mode: markup ? 'markup' : 'discount', show: markup && q.show_markup === true,
          } });
        }
        const fields = QuoteRepository.section(q, body.section);
        if (!fields) return res.status(409).json(unavailable());
        return res.json({ id: String(q._id), fields });
      }
      if (body.linked === true) {
        if (scope.branchSettings.invoices_enable !== true || !['invoiced', 'converted'].includes(q.status) || !q.invoice_id)
          return missing();
        const found = await new InvoiceRepository().getInvoice(q.invoice_id, ctx);
        if (!found.status || String(found.data.source_quote_id) !== String(q._id)) return missing();
        return res.json({ ...await invoiceDetail(found.data), id: String(q._id), linked: true });
      }
      const paper = includeBuyer && paperOf(q, true);
      const revisionOf = doc => require('../utils/order-request-fingerprint')({
        id:String(doc._id), document:JSON.parse(JSON.stringify(paperOf(doc, true))),
      });
      const paperRevision = paper && revisionOf(q);
      const deliverable = canEditQuote && !q.sale_pending;
      if (Object.hasOwn(body, 'paperRevision')) {
        if (!paper) return res.status(403).json(unavailable());
        if (body.paperRevision !== paperRevision) return res.status(409).json(unavailable());
        if (action && !deliverable) return res.status(409).json(unavailable());
        if (action === 'link')
          return await require('../services/quote-link').publish(repository, ctx, q, body.pdf_base64, res, revisionOf);
        if (action === 'email') {
          return await documentEmail.deliver(res, scope.branchSettings, scope.branchSettings.branch_name || 'Posnic POS', {
            to: body.to, pdf_base64: body.pdf_base64,
            filename: q.quote_id, title: 'Quotation ' + q.quote_id,
          }, async () => !['open','draft'].includes(q.status) ||
            (await repository.transition(body.id, 'send', {}, ctx, q)).status);
        }
        if (body.message && !deliverable) return res.status(409).json(unavailable());
        return res.json({ id:String(q._id), paperRevision, paper,
          ...(deliverable && require('../utils/messaging-access').allowed(req.user, 'send_whatsapp')
            ? { canWhatsApp: true } : {}),
        });
      }
      return res.json({
        ...(paperRevision ? { paperRevision } : {}),
        ...(deliverable ? {
          canMessage: true,
          ...(documentEmail.canEmail(req.user) ? { canEmail: true } : {}),
          ...(require('../services/quote-link').configured() ? { canLink: true } : {}),
        } : {}),
        ...(q.sale_pending && canEditQuote ? { checkSale: true } : {}),
        ...(canEditQuote && !q.sale_pending && !q.invoice_id && !q.converted_sale_id &&
          ['open', 'draft', 'sent', 'accepted'].includes(q.status) && q.items?.length &&
          q.items.every(line => line.item_id && line.kind !== 'custom')
          ? { saleRevision: InvoiceRepository.quoteRevision(q) } : {}),
        ...(scope.branchSettings.invoices_enable === true ? {
          ...(!q.sale_pending && ['open', 'draft', 'sent', 'accepted'].includes(q.status)
            ? { revision: InvoiceRepository.quoteRevision(q) } : {}),
          ...(q.invoice_id && ['invoiced', 'converted'].includes(q.status) ? { invoice: q.invoice_number } : {}),
        } : {}),
        ...summary(q), ...breakdown(q),
        ...(canEditQuote && QuoteRepository.editable(q) ? {
          ...(QuoteRepository.canPrice(q, invoicePricing(req, scope.branchSettings)) ? { canPrice: true } : {}),
          decisionRevision: InvoiceRepository.quoteRevision(q),
          ...(deletion.canDeleteDraft(req.user) && await repository.removable(q, ctx) ? { canDelete: true } : {}),
          reviewedAt: q.updated_date ?? null, quoteDetails: { terms: q.terms || q.note || '', notes: q.notes || '' },
        } : {}),
      });
    }
    const { search = '', page = 1, from, to, status, sort } = body;
    if (typeof search !== 'string' || search.length > 80 ||
        !Number.isSafeInteger(page) || page < 1 || page > 1000000 ||
        [from, to].some(value => value !== undefined &&
          (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) ||
        (from && to && Date.parse(from) > Date.parse(to)))
      return res.status(422).json({ message: 'Check the filters.' });
    if (body.copies === true) {
      const result = await (await copies()).list({ search, page, from, to, status, sort });
      return result ? res.json(result) : res.status(422).json({ message: 'Check the filters.' });
    }
    const method = invoices ? 'listInvoices' : 'listQuotes';
    const result = await repository[method]({
      search, page, from, to, limit: 12, status: typeof status === 'string' ? status : '',
      sort: typeof sort === 'string' ? sort : '', field: includeBuyer ? 'all' : invoices ? 'invoice_id' : 'quote_id',
    }, ctx);
    if (!result.status) return res.status(503).json(unavailable());
    // A missing summary store must never prevent access to local originals.
    const hasCopies = await copies().then(reader => reader.available()).catch(() => false);
    return res.json({ rows: result.data.map(summary), meta: { ...result.meta, hasCopies } });
  } catch (error) {
    return next(error);
  }
}

async function reviewClear(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope?.userId) return res.status(403).json({ message: 'Sale access required.' });
    const review = await require('../services/parked-sales').reviewClear(await BaseModel.getDb(), scope);
    return res.json({ ...review, branch: String(scope.branchId), shop: scope.branchSettings.branch_name });
  } catch (error) {
    return next(error);
  }
}

// Only an explicit action may move an existing shift. Resolve both IDs
// on the server, then use the normal audited register command. In particular,
// do not open a replacement shift if the old one closed during confirmation.
async function resumeRegister(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req, true);
    if (!scope?.register) return res.status(403).json({ message: 'Register access required.' });
    const db = await BaseModel.getDb();
    const session = await db.collection('cashregister').findOne({
      _id: new ObjectId(scope.register.id),
      branch_id: new ObjectId(scope.branchId),
      license: new ObjectId(scope.licenseId),
      current_user_id: { $in: [new ObjectId(scope.userId), String(scope.userId)] },
      register_status: 'Opened',
    }, { projection: { register_id: 1 } });
    if (!session?.register_id)
      return res.status(409).json({ message: 'This shift is no longer available. Check Cash Register.' });
    req.body = {
      register_Id: String(session.register_id),
      expected_session: scope.register.id,
      branch_id: String(scope.branchId),
      opening_float: '0',
    };
    return require('./registers.controller').registerAdd(req, res);
  } catch (error) {
    return next(error);
  }
}

async function balance(req, res, next, settle) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req, settle);
    if (!scope?.userId || !sales.checkPermission('sales', 'read', req.user) ||
        policy(scope.branchSettings).currencyDigits !== 2)
      return res.status(403).json({ message: 'Sale access required.' });
    const result = await require('../services/balance-sale').reviewOrSettle(
      await BaseModel.getDb(), scope, req.body, settle, service.processSale
    );
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
}

function canCorrect(user) {
  return canPreviewReceipt(user) && user.access?.sales?.read !== false && user.access?.sales?.write !== false &&
    user.access?.sale?.write !== false && user.access?.sale?.read !== false;
}

async function lockedReceipt(req, res, next) {
  try {
    const scope = await context(req);
    if (!scope?.register || !canCorrect(req.user)) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    return res.json(await require('../services/payment-correction').lockedReceipt(req.db, scope, req.user));
  } catch (error) {
    if (error.status === 403 || error.status === 404) return res.sendStatus(error.status);
    return next(error);
  }
}

async function correctPayment(req, res, next) {
  try {
    const scope = await context(req);
    if (!scope?.userId || !canCorrect(req.user)) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    const result = await require('../services/payment-correction').save(req, scope);
    return res.json(result);
  } catch (error) {
    if ([403, 404, 409, 422].includes(error.status)) return res.status(error.status).json({ code: 'check' });
    return next(error);
  }
}

async function retail(req, res, next, save) {
  try {
    const scope = await context(req);
    if (!scope?.userId || !canCorrect(req.user)) return res.status(403).json({ code: 'unavailable' });
    const discount = sales.retailDiscountReview(req, save ? req.body?.approval_token : undefined);
    scope.reviewRetailDiscount = discount.check;
    const result = await require('../services/retail-correction').correct(
      await BaseModel.getDb(), scope, req.body || {}, save, service.processSale
    );
    if (discount.change && result.status === 200) {
      if (save) await discount.record(result.saleNumber);
      else result.body.discountPolicy = discount.policy;
    }
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
}

function canCancelHold(user) {
  return user?.access?.sales?.delete === true && user.access.sales.write === true &&
    user.access.sales.read === true && sales.checkPermission('sales', 'delete', user) &&
    require('../utils/pos-permission.util').canPos(user, 'void_sale');
}

async function cancelHold(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    const scope = await context(req);
    if (!scope?.userId || !sales.checkPermission('sales', 'read', req.user) || !canCancelHold(req.user))
      return res.status(403).json({ message: 'Sale access required.' });
    scope.canCancelHold = true;
    const StockLogs = require('../repositories/stock-log.repository');
    const result = await require('../services/hold-cancellation').cancel(
      await BaseModel.getDb(), scope, req.body, new StockLogs()
    );
    if (result.body.cancelled && !result.body.duplicate)
      await sales.auditHoldCancellation(req, result.body.number, result.body.id);
    return res.status(result.status).json(result.body);
  } catch {
    return res.status(503).json({ message: 'Check the cancellation in Parked.' });
  }
}

async function heldSale(req, res, next, settle) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req, settle);
    if (!scope || !scope.userId || !sales.checkPermission('sales', 'read', req.user))
      return res.status(403).json({ message: 'Sale access required.' });
    scope.canCancelHold = canCancelHold(req.user);
    const result = await require('../services/held-sale').reviewOrSettle(
      await BaseModel.getDb(), scope, req.body, settle, service.processSale
    );
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
}

async function finishReturnPoints(req, res, next) {
  try {
    const scope = await context(req);
    if (!scope?.userId || req.user?.access?.sales?.write !== true ||
        !sales.checkPermission('sales', 'read', req.user) || !sales.checkPermission('customer', 'read', req.user))
      return res.status(403).json({ message: 'Points recovery unavailable.' });
    if (!require('../utils/pos-permission.util').canPos(req.user, 'refund') &&
        !require('../utils/approval-token.util').isApprovedFor(req.body?.approval_token, 'refund', req.user._id))
      return res.status(403).json({ message: 'Manager approval required.' });
    const done = await require('../services/loyalty-return').finish(
      await BaseModel.getDb(), { ...scope, customerAccess: true }, req.body
    );
    if (!done) return res.status(409).json({ message: 'Check refund history on the issuing till.' });
    return res.status(200).json({ completed: true });
  } catch (error) {
    return next(error);
  }
}

async function refund(req, res, next, record) {
  try {
    const scope = await context(req);
    if (!scope?.userId || !sales.checkPermission('sales', 'read', req.user))
      return res.status(403).json({ message: 'Return unavailable.' });
    if (record && (req.body?.exchangeReview !== undefined || req.body?.exchangeReturn !== undefined))
      return res.status(409).json({ message: 'An exchange review cannot be submitted as a refund.' });
    scope.customerAccess = sales.checkPermission('customer', 'read', req.user);
    scope.walletAccess = scope.customerAccess;
    const result = await require('../services/modern-return').review(
      await BaseModel.getDb(), scope, req.body, record
    );
    if (result.command) {
      // Keep Classic's write permission, manager approval and refund audit.
      req.body = result.command;
      return sales.returnSales(req, res, true);
    }
    if (result.body?.canReprint && !canPreviewReceipt(req.user)) delete result.body.canReprint;
    if (result.status === 200)
      result.body.approval = !require('../utils/pos-permission.util').canPos(req.user, 'refund');
    return res.status(result.status).json(result.body);
  } catch (error) {
    if ([403, 409].includes(error.status)) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
}

function canPreviewReceipt(user) {
  return sales.checkPermission('sales', 'read', user) &&
    require('../utils/pos-permission.util').canPos(user, 'reprint_receipt');
}

// Never expose sender configuration or secrets in the receipt response.
async function shareOption(user, scope, snapshot) {
  const branch = scope.branchSettings;
  if (branch.whatsapp_receipt !== true || branch.module_messaging_enable === false ||
      !require('../utils/messaging-access').allowed(user, 'send_whatsapp')) return null;
  const MessagingService = require('../services/messaging.service');
  const settings = await new MessagingService().getSettings(scope.branchId);
  if (!settings.whatsapp_enabled) return null;
  const link = require('../services/receipt-message').needsLink(settings);
  return {
    link,
    automatic: branch.whatsapp_auto_receipt === true,
    revision: require('../services/receipt-message').revision(snapshot),
  };
}

function canDesign(user) {
  return canPreviewReceipt(user) && sales.checkPermission('branch', 'write', user);
}

async function receiptDesign(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope || !canDesign(req.user)) return res.sendStatus(403);
    const { edit } = require('../services/receipt-layout');
    const result = await edit(await BaseModel.getDb(), scope, req.method === 'POST' ? req.body || {} : null);
    if (!result.data) return res.sendStatus(result.status);
    return res.json(result.data);
  } catch (error) {
    return next(error);
  }
}

async function receipt(req, res, next, sharing = false, byNumber = false) {
  try {
    const scope = await context(req);
    if (!scope || !canPreviewReceipt(req.user))
      return res.status(403).json({ message: 'Receipt printing is not permitted for this user.' });
    const missing = () => res.status(404).json({ message: 'Receipt not found in this outlet.' });
    const number = byNumber && typeof req.body?.number === 'string' ? req.body.number.trim() : '';
    if (byNumber ? (!number || number.length > 128) : !/^[a-f0-9]{24}$/i.test(req.params.id))
      return missing();
    const db = await BaseModel.getDb();
    const sales = db.collection('sales');
    const filter = {
      license: new ObjectId(scope.licenseId),
      branch_id: new ObjectId(scope.branchId),
      is_deleted: { $ne: true },
      sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] },
    };
    let snapshot;
    if (byNumber) {
      const matches = await sales.find({ ...filter, sales_id: number }).limit(2).toArray();
      if (matches.length !== 1) return missing();
      [snapshot] = matches;
    } else {
      snapshot = await sales.findOne({ ...filter, _id: new ObjectId(req.params.id) });
    }
    if (!snapshot) return missing();
    if (snapshot.payment_correction_pending) {
      if (sharing) return res.status(409).json({ code: 'check' });
      res.set('Cache-Control', 'no-store');
      const pending = canCorrect(req.user)
        ? await require('../services/payment-correction').review(db, snapshot, scope, req.user)
        : { blocked: true };
      return res.json({ data: { sales_id: snapshot.sales_id }, pending,
        ...(byNumber ? { receiptId: String(snapshot._id) } : {}) });
    }
    const projected = require('../services/return-receipt').project(snapshot);
    if (!projected) return missing();
    const offer = projected.receipt_returns ? null : await shareOption(req.user, scope, snapshot).catch(() => null);
    if (sharing) {
      if (!offer) return res.status(403).json({ message: 'Receipt sharing unavailable.' });
      const { revision, link, message, phone } = req.body;
      if (revision !== offer.revision || link !== offer.link)
        return res.status(409).json({ message: 'Review this receipt again before sharing.' });
      if (typeof phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phone) ||
          typeof message !== 'string' || !message.trim() || message.length > 1024)
        return res.status(422).json({ message: 'Check the receipt number and message.' });
      // Only the reviewed plain text goes to the existing sender. Do not
      // reapply a template after the cashier has edited or confirmed it.
      req.body = { sale_id: req.params.id, phone_number: phone.slice(1), message: message.trim() };
      return require('./whatsapp.controller').sendMessage(req, res, { link, revision });
    }
    // Use the same saved receipt projection as Classic, without recycle-bin fallback.
    const result = await require('../repositories/sale.repository').getLegacyDetails(String(snapshot._id), { snapshot: projected });
    if (!result.status || !result.data) return missing();
    if (projected.receipt_returns) result.data.receipt_returns = projected.receipt_returns;
    const audit = canCorrect(req.user)
      ? require('../services/receipt-audit')(snapshot, scope.branchSettings, req.user) : undefined;
    // Internal correction jobs must never reach the print or sharing payload.
    for (const key of ['payment_corrections', 'paid_bill_corrections', 'payment_correction_pending'])
      delete result.data[key];
    const branch = scope.branchSettings;
    const presentation = {};
    for (const key of [
      'branch_name', 'printing_address', 'store_telephone', 'store_email', 'website',
      'print_type', 'print_width', 'print_logoimg', 'header_print', 'customer_print',
      'print_sale_notes', 'footer_print', 'footer_qr_url', 'receipt_barcode', 'print_url',
      'bill_print_table', 'bill_print_dine_type', 'bill_print_covers', 'bill_print_steward',
      'bill_print_session', 'bill_print_fssai', 'bill_print_source', 'bill_print_hsn', 'bill_print_total_qty',
    ]) presentation[key] = branch[key];
    res.set('Cache-Control', 'no-store');
    const exchanges = await require('../services/exchange-receipts').related(sales, filter, snapshot)
      .catch(() => ({ links: [], incomplete: true }));
    return res.json({ data: result.data, presentation, ...(audit ? { audit } : {}), ...(offer ? { share: offer } : {}),
      ...(exchanges ? { exchanges } : {}),
      ...(!projected.receipt_returns && require('../services/balance-sale').canReview(snapshot, scope)
        ? { canReviewBalance: true } : {}),
      ...(!projected.receipt_returns && canCorrect(req.user) ? {
        paymentReview: require('../services/payment-correction').modernOffer(snapshot, scope, req.user),
        correction: await require('../services/retail-correction').offer(db, snapshot, scope).catch(() => null),
      } : {}),
      ...(byNumber ? { receiptId: String(snapshot._id) } : {}) });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  exchangePoints: (req, res, next) => total(req, res, next, '', 'points'),
  exchangeReturnOnly: (req, res, next) => total(req, res, next, '', 'return-only'),
  exchangeLinks: (req, res, next) => total(req, res, next, '', 'links'),
  exchangeStatus: (req, res, next) => total(req, res, next, '', 'status'),
  settleExchange: (req, res, next) => total(req, res, next, '', true),
  finishReturnPoints,
  reviewReturn: (req, res, next) => refund(req, res, next, false),
  recordReturn: (req, res, next) => refund(req, res, next, true),
  receipt, receiptDesign, correctPayment, lockedReceipt,
  findReceipt: (req, res, next) => receipt(req, res, next, false, true),
  share: (req, res, next) => receipt(req, res, next, true),
  quotation: (req, res, next) => total(req, res, next, 'quotation'),
  draftInvoice: (req, res, next) => total(req, res, next, 'invoice'),
  open, total, quotationInvoice, emailQuotation, shareQuotation, savedQuotations, editQuotation, decideQuotation, deleteQuotation, savedInvoices, emailInvoice, shareInvoice, refreshInvoice, invoicePayment, invoiceIssue, editInvoice, cancelInvoice, deleteInvoice, prepareCustomer, reviewClear, resumeRegister,
  reviewBalance: (req, res, next) => balance(req, res, next, false),
  settleBalance: (req, res, next) => balance(req, res, next, true),
  reviewRetail: (req, res, next) => retail(req, res, next, false),
  confirmRetail: (req, res, next) => retail(req, res, next, true),
  cancelHold,
  reviewHold: (req, res, next) => heldSale(req, res, next, false),
  settleHold: (req, res, next) => heldSale(req, res, next, true),
};
