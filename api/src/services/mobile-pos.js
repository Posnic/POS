'use strict';
const actions = require('./mobile-sale-actions');
function allowDiscount(user) {
  return (
    allowed(user, 'sales') &&
    allowed(user, 'pos', 'discount_apply') &&
    !user.access?.pos_manager_approval?.includes?.('discount_apply') &&
    maxDiscount(user) >= 0
  );
}
const choices = require('./mobile-choices');
const approvals = require('./mobile-approvals');
const provider = require('./mobile-razorpay');
const inventoryEnabled = require('../utils/mobile-inventory-policy');

// Mobile writes have a durable intent before any effects. Each effect has its
// own stable identity, so a lost response or process restart can resume safely
// on standalone MongoDB as well as a replica set.
const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { computeLineTax } = require('./tax-engine');
const id = (v) => String(v || '');
const oid = (v) => new ObjectId(id(v));
const quickLine = require('../utils/mobile-quick-line');
const hash = (v) => crypto.createHash('sha256').update(v).digest('hex');
const { fail } = require('../utils/branch-access');
const { allowed } = require('../utils/mobile-pos-access');
const canConnect = (user, branch) =>
  allowed(user, 'sales') ||
  (allowed(user, 'item', 'read') && (!branch || inventoryEnabled(branch)));
const minor = (n) => Math.round(Number(n || 0) * 100);
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(v);
}
function settings(branch) {
  const s = branch.mobile_pos || {};
  return {
    enabled:
      branch.module_mobile_pos_enable === undefined
        ? s.enabled === true
        : branch.module_mobile_pos_enable === true,
    offlineHours: s.offlineHours || 24,
    historyDays: s.historyDays || 90,
    historyMaxReceipts: s.historyMaxReceipts || 10000,
    quickSale: s.quickSale !== false,
    photoOrders: s.photoOrders === true,
    quickTaxBps: s.quickTaxBps || 0,
    quickTaxInclusive: s.quickTaxInclusive !== false,
    tillId: s.tillId || '',
    ...require('./branch-payments').read(branch),
  };
}
const { configuredCurrency } = require('./branch-payments');
function receiptZone(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 100) return {};
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return { timeZone: zone };
  } catch {
    return {};
  }
}
function currency(branch) {
  const code = configuredCurrency(branch) || 'INR';
  if (
    new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
      .maximumFractionDigits !== 2
  )
    fail('This currency is not supported by Mobile POS yet.');
  return code;
}
async function context(req, requireEnabled = true) {
  const t = req.tenantContext;
  if (!t?.branchId || !t?.licenseId) fail('Choose a branch before connecting Mobile POS.', 403);
  const branch = await req.db
    .collection('branches')
    .findOne({ _id: oid(t.branchId), license: oid(t.licenseId) });
  if (!branch) fail('Branch not found.', 403);
  const config = settings(branch);
  const enabled = await require('./payment-methods').read(req.db, branch, true);
  config.paymentMethods = enabled
    .filter((m) => ['Cash', 'Card', 'Upi'].includes(m))
    .map((m) => m.toLowerCase());
  if (branch.enable_multi_payment === true) {
    config.tenderMethods = enabled.flatMap((label) => {
      if (label === 'Cash' || label === 'Card')
        return [{ id: label.toLowerCase(), kind: label.toLowerCase(), label }];
      if (/^bank[ _-]?transfer$/i.test(label))
        return [{ id: 'bank:' + label, kind: 'transfer', label }];
      return [];
    });
  }
  // Mobile collects against branch receiving accounts only. Do not infer eligibility
  // from the till's regional method defaults or the legacy INR display fallback.
  config.countryCode = require('../utils/branch-country')(branch);
  config.canConfigureUpi = config.upiAvailable;
  config.upiAccounts =
    config.canConfigureUpi &&
    config.paymentMethods.includes('upi') &&
    Array.isArray(config.upiAccounts)
      ? config.upiAccounts.filter((a) => a?.active === true && a.verification === 'manual')
      : [];
  if (!config.upiAccounts.some((a) => a.id === config.defaultUpiAccountId))
    config.defaultUpiAccountId = config.upiAccounts[0]?.id || '';
  if (config.canConfigureUpi && config.paymentMethods.includes('upi'))
    config.gateway = provider.gateway(branch)?.account;
  config.upiAvailable = !!config.gateway || config.upiAccounts.length > 0;
  if (!config.upiAvailable)
    config.paymentMethods = config.paymentMethods.filter((m) => m !== 'upi');
  if (requireEnabled && !config.enabled)
    fail('Enable Mobile POS in Settings → Features on the desktop.', 403);
  return {
    branch,
    config,
    license: oid(t.licenseId),
    branchId: oid(t.branchId),
    userId: oid(req.user._id),
    shopId: require('../utils/mobile-shop-id')(t.licenseId),
  };
}
// The handset sells one integer minor-unit price. Preserve the desktop rule and
// its original inputs on the server grant so offline replay can book the discount.
function canAdjust(user) {
  return (
    allowed(user, 'sales') &&
    allowed(user, 'pos', 'price_override') &&
    allowed(user, 'pos', 'discount_apply') &&
    !['price_override', 'discount_apply'].some((action) =>
      user.access?.pos_manager_approval?.includes?.(action)
    )
  );
}
function maxDiscount(user) {
  const cap = Number(user.access?.pos?.discount_max_percent ?? 0);
  return Number.isFinite(cap) && cap >= 0 && cap <= 100 ? cap : -1;
}
function allowedPrice(line, cap) {
  return (
    Number.isFinite(cap) &&
    cap >= 0 &&
    (cap === 0 ||
      line.price >= line.adjustment.original ||
      100 * (line.adjustment.original - line.price) <= line.adjustment.original * cap)
  );
}
function catalogueDiscount(row, listPrice) {
  const amount = Number(row.discount_amount || 0);
  const percentage = Number(row.discount_percentage || 0);
  if (!amount && !percentage && Number.isFinite(amount) && Number.isFinite(percentage)) return null;
  if (
    !Number.isFinite(amount) ||
    !Number.isFinite(percentage) ||
    amount < 0 ||
    percentage < 0 ||
    percentage > 100 ||
    row.item_weight_machine_based
  )
    return { unsupported: true };
  const unit = listPrice / 100;
  const tax = Number(row.tax || 0);
  const inclusive = row.tax_type === 'inclusive';
  const result = computeLineTax({
    sellingPrice: unit,
    itemAmount: unit,
    itemQuantity: 1,
    itemTax: tax,
    taxType: inclusive ? 'inclusive' : 'exclusive',
    discountAmount: amount,
    discountPercentage: percentage,
  });
  const exact = (inclusive ? result.total : result.total - result.tax) * 100;
  const price = Math.round(exact);
  if (!Number.isSafeInteger(price) || price < 0 || Math.abs(exact - price) > 1e-7) {
    return { unsupported: true };
  }
  return { price, listPrice, amount, percentage, unitDiscount: result.discount };
}

function mapItem(row, options = {}) {
  const taxBps = Math.round(Number(row.tax || 0) * 100);
  const listPrice = minor(row.selling_price);
  const config = choices.describe(row, options.choices);
  const discount = catalogueDiscount(row, listPrice);
  const price = discount?.price ?? listPrice;
  const code = String(row.plu_code || '');
  const rawImage =
    typeof row.image === 'string'
      ? require('../utils/image-store').resolve(row.image) || row.image
      : '';
  const image =
    /^(https?:\/\/|\/uploads\/)/.test(rawImage) && rawImage.length <= 2048 ? rawImage : undefined;
  return {
    id: id(row._id),
    ...config,
    name: String(row.name || row.item_name || 'Item'),
    stockLocations: require('../helpers/stock-locations').read(row),
    ...(options.decimal && row.item_weight_machine_based
      ? {
          quantityScale: 1000,
          unit: String(row.unit || '')
            .trim()
            .slice(0, 30),
        }
      : {}),
    price: Number.isSafeInteger(price) && price >= 0 && price <= 99999999999 ? price : 0,
    ...(discount && !discount.unsupported ? { catalogueDiscount: discount } : {}),
    code: /^\d{1,6}$/.test(code) ? code : '',
    barcode: String(row.barcode_id || ''),
    barcodes: require('../utils/item-barcodes').codes(row),
    category: String(row.category_name || 'Items'),
    visual: typeof row.icon === 'string' && row.icon ? row.icon : '■',
    ...(image
      ? {
          image,
          ...(!/[a-f0-9]{64}/.test(image)
            ? {
                imageRevision: String(row.image_updated_at || row.updated_date || '').slice(0, 100),
              }
            : {}),
        }
      : {}),
    ...(['circle', 'square', 'diamond'].includes(row.tile_shape) ? { shape: row.tile_shape } : {}),
    taxBps: Number.isInteger(taxBps) ? Math.min(10000, Math.max(0, taxBps)) : 0,
    taxInclusive: row.tax_type === 'inclusive',
    active:
      row.item_status !== 'instant' &&
      row.available_for_sale !== false &&
      !row.is_deleted &&
      ![1, '1', true].includes(row.del_status) &&
      row.activate !== false &&
      row.active !== false &&
      row.status !== 'inactive' &&
      !row.channel_off?.includes('pos'),
    requiresConfiguration:
      !Number.isSafeInteger(price) ||
      price > 99999999999 ||
      !Number.isInteger(taxBps) ||
      price < 0 ||
      taxBps < 0 ||
      taxBps > 10000 ||
      !Number.isSafeInteger(listPrice) ||
      listPrice < 0 ||
      listPrice > 99999999999 ||
      Boolean(discount?.unsupported) ||
      Boolean(
        row.open_price ||
        row.modifiers?.length ||
        row.variants?.length ||
        row.modifier_groups?.length ||
        (row.modifier_group_ids?.length &&
          (!config.groups || discount || row.item_weight_machine_based)) ||
        (row.item_weight_machine_based && (!options.decimal || !String(row.unit || '').trim()))
      ),
  };
}
async function bootstrap(req) {
  const c = await context(req);
  if (!canConnect(req.user, c.branch)) fail('This account cannot use Mobile POS.', 403);
  if (!req.handsetDevice)
    fail('Update the mobile app and sign in again to register this device.', 403);
  await req.db.collection('handsets').updateOne(
    { device_id: req.handsetDevice },
    {
      $set: {
        app: 'mobile-pos',
        branch_id: id(c.branchId),
        branch_name: c.branch.branch_name,
        last_seen: new Date(),
      },
    }
  );
  const paged = req.query?.catalogue === 'paged';
  const catalogue = require('./mobile-catalogue');
  const config = req.query?.options === '1' ? await choices.options(req.db, c) : undefined;
  const itemMapper = (row) =>
    mapItem(row, { decimal: req.query?.quantity === 'fixed3', choices: config });
  const manifest = paged ? await catalogue.prepare(req.db, c, itemMapper) : null;
  const rows = paged
    ? []
    : await req.db
        .collection('items')
        .find({
          branch_id: c.branchId,
          license: c.license,
          is_deleted: { $ne: true },
          item_status: { $ne: 'instant' },
        })
        .sort({ _id: 1 })
        .toArray();
  const items = rows.map(itemMapper);
  const aiAssist = await require('./ai-assist-beta').enabled(c.branchId, c.license);
  // A refreshed grant must not change the zone on an older offline sale.
  const zone = receiptZone(c.branch.time_zone);
  const quickMethods = await require('./quick-sale').methods(req.db, c.branch);
  const preferred = c.branch.quick_sale_method || 'Cash';
  const quickDefaults = {
    name: String(c.branch.quick_sale_name || '')
      .trim()
      .slice(0, 100),
    method:
      quickMethods.includes(preferred) && c.config.paymentMethods.includes(preferred.toLowerCase())
        ? preferred.toLowerCase()
        : 'review',
  };
  const saleActions = allowed(req.user, 'sales')
    ? await actions.policy(req.db, c, allowDiscount(req.user))
    : undefined;
  const version = hash(
    canonical({
      ...zone,
      quickDefaults,
      saleActions,
      aiAssist,
      items: manifest ? manifest.digest : items,
      saveNamedQuick: c.branch.sales_save_quick_items === true,
      config: c.config,
      currency: currency(c.branch),
      access: req.user.access || {},
      role: req.user.usertype || req.user.role || '',
    })
  );
  const now = new Date();
  const cloudDelivery = await req.db
    .collection('mobile_cloud_capabilities')
    .findOne({ _id: 'delivery:' + id(c.license), protocol: 1 });
  const until = new Date(+now + c.config.offlineHours * 3600000);
  const key = hash(
    [id(c.license), id(c.branchId), id(c.userId), req.handsetDevice, version].join(':')
  );
  const shop = {
    id: c.shopId,
    branchId: id(c.branchId),
    name: c.branch.company_name || c.branch.branch_name || 'Posnic',
    branchName: c.branch.branch_name || '',
    ...zone,
    countryCode: c.config.countryCode,
    currency: currency(c.branch),
    staffId: id(c.userId),
    staffName: req.user.username || req.user.name || '',
    snapshotVersion: key,
    saleActions,
    discountLimit: maxDiscount(req.user),
    offlineUntil: until.toISOString(),
    historyPolicy: { days: c.config.historyDays, maxReceipts: c.config.historyMaxReceipts },
    receiptProfile: await require('./mobile-receipt-design').profile(c.branch),
    quickDefaults,
    quickTaxBps: c.config.quickTaxBps,
    quickTaxInclusive: c.config.quickTaxInclusive,
    permissions: {
      quickStock:
        ![false, 'false'].includes(c.branch.stock_management) &&
        inventoryEnabled(c.branch) &&
        allowed(req.user, 'item', 'read') &&
        allowed(req.user, 'item', 'write'),
      inventoryWrite: allowed(req.user, 'item', 'read') && allowed(req.user, 'item', 'write'),
      supplierRead: allowed(req.user, 'supplier', 'read'),
      sell: allowed(req.user, 'sales'),
      quickSale:
        allowed(req.user, 'sales') && c.config.quickSale && allowed(req.user, 'pos', 'quick_sale'),
      voidLine: allowed(req.user, 'pos', 'void_line'),
      receiptPrint: allowed(req.user, 'pos', 'reprint_receipt'),
      customerWrite: allowed(req.user, 'customer'),
      customerLookup: canLookupCustomer(req.user),
      itemWrite: allowed(req.user, 'item', 'read') && allowed(req.user, 'item', 'write'),
      priceOverride: canAdjust(req.user),
      managerPrice: approvals.canRequestPrice(req.user),
      splitUpi:
        c.branch.enable_multi_payment === true &&
        c.config.paymentMethods.includes('cash') &&
        c.config.paymentMethods.includes('upi') &&
        c.config.upiAvailable,
      manualUpi: c.config.paymentMethods.includes('upi') && c.config.upiAccounts.length > 0,
    },
    ...(c.config.gateway && allowed(req.user, 'sales') ? { razorpay: c.config.gateway } : {}),
    paymentMethods: c.config.paymentMethods,
    ...(c.config.tenderMethods?.length ? { tenderMethods: c.config.tenderMethods } : {}),
    upiAccounts: c.config.upiAccounts,
    defaultUpiAccountId: c.config.defaultUpiAccountId || undefined,
    capabilities: {
      aiAssist,
      tillProof: true,
      inventory: inventoryEnabled(c.branch) && allowed(req.user, 'item', 'read'),
      saleSync: true,
      devicePairing: true,
      tillPrint: true,
      receiptCounters: true,
      printStatus: true,
      cloudDelivery: Boolean(cloudDelivery),
      terminal: false,
    },
  };
  await req.db.collection('mobile_grants').updateOne(
    { _id: key },
    {
      $set: { until, shop, saveNamedQuick: c.branch.sales_save_quick_items === true },
      $setOnInsert: {
        license: c.license,
        branchId: c.branchId,
        userId: c.userId,
        device: req.handsetDevice,
        ...(manifest
          ? { pages: manifest.pages, counts: manifest.counts, count: manifest.count }
          : { items }),
        facts: Object.fromEntries(
          rows.map((r) => [
            id(r._id),
            {
              hsncode: r.hsncode || '',
              company_price: Number(r.company_price || 0),
              barcode_id: r.barcode_id || '',
              category_name: r.category_name || '',
              supplier_name: r.supplier_name || '',
            },
          ])
        ),
        issued: now,
      },
    },
    { upsert: true }
  );
  return manifest
    ? {
        shop,
        catalogue: {
          protocol: 1,
          version: key,
          count: manifest.count,
          pages: manifest.pages.map((page, index) => ({ id: page, count: manifest.counts[index] })),
        },
      }
    : { shop, items };
}
async function cataloguePage(req) {
  const c = await context(req);
  if (!req.handsetDevice || !canConnect(req.user, c.branch))
    fail('Catalogue access is required.', 403);
  const { version, page } = req.params;
  if (!/^[a-f0-9]{64}$/.test(version) || !/^\d{1,8}$/.test(page))
    fail('Invalid catalogue page.', 400);
  const grant = await req.db.collection('mobile_grants').findOne({
    _id: version,
    license: c.license,
    branchId: c.branchId,
    userId: c.userId,
    device: req.handsetDevice,
  });
  if (!grant || !grant.pages || +grant.until <= Date.now())
    fail('Refresh the catalogue permission.', 403);
  const key = grant.pages[Number(page)];
  if (!key) fail('Catalogue page not found.', 404);
  const saved = await req.db.collection('mobile_catalogue_pages').findOne({ _id: key });
  if (!saved) fail('Catalogue page not found.', 404);
  return {
    version,
    index: Number(page),
    id: key,
    shopId: c.shopId,
    branchId: id(c.branchId),
    staffId: id(c.userId),
    items: saved.items,
  };
}
function validateSale(sale, grant, c, grants = new Map(), approved = new Set()) {
  if (grant.shop.permissions.sell !== true) fail('Selling is not permitted.', 403);
  if (
    !sale ||
    sale.training !== false ||
    sale.shopId !== c.shopId ||
    sale.branchId !== id(c.branchId) ||
    sale.staffId !== id(c.userId)
  )
    fail('Sale belongs to another shop, branch or staff member.', 403);
  const at = Date.parse(sale.createdAt);
  if (
    !Number.isFinite(at) ||
    at < +grant.issued - 60000 ||
    at > +grant.until ||
    at > Date.now() + 300000
  )
    fail('Sale is outside its offline permission period.', 409);
  if (sale.currency !== grant.shop.currency) fail('Currency does not match the branch.');
  if (!Array.isArray(sale.cart?.lines) || !sale.cart.lines.length || sale.cart.lines.length > 500)
    fail('A sale needs 1 to 500 lines.');
  let total = 0,
    tax = 0;
  const configuredIds = new Set();
  const parts = actions.allocations(sale.cart, grant.shop);
  const lines = sale.cart.lines.map((line, index) => {
    if (
      !Number.isSafeInteger(line.price) ||
      line.price < 0 ||
      line.price > 99999999999 ||
      !Number.isFinite(line.quantity) ||
      line.quantity <= 0 ||
      line.quantity > 100000
    )
      fail('Invalid price or quantity.');
    if (typeof line.name !== 'string' || !line.name.trim() || line.name.length > 200)
      fail('Invalid item name.');
    const lineGrant = line.snapshotVersion
      ? grants.get(line.snapshotVersion) || (line.snapshotVersion === grant._id ? grant : null)
      : grant;
    if (!lineGrant || at > +lineGrant.until || at < +lineGrant.issued - 60000)
      fail('This cart line has expired. Review its catalogue price.', 409);
    const item = line.itemId ? lineGrant.items.find((i) => i.id === line.itemId) : null;
    const allocation = parts[index];
    if (allocation.amount) {
      actions.check(allocation, grant.shop);
      actions.check(allocation, lineGrant.shop);
    }
    if (
      (sale.cart.details?.discount || line.details?.discount) &&
      (line.adjustment || item?.catalogueDiscount)
    )
      fail('Discounts cannot be combined with an adjusted price.', 409);
    const resolved = choices.resolve(item, line);
    if (resolved || line.savings || line.details) {
      if (typeof line.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(line.id))
        fail('Invalid line identity.');
      if (configuredIds.has(line.id)) fail('Duplicate option line.', 409);
      configuredIds.add(line.id);
    }
    if (line.adjustment !== undefined) {
      const a = line.adjustment;
      if (
        !item ||
        !a ||
        a.original !== item.price ||
        line.price === item.price ||
        line.price <= 0 ||
        !item.price ||
        item.catalogueDiscount ||
        item.quantityScale === 1000 ||
        typeof a.reason !== 'string' ||
        !a.reason.trim() ||
        a.reason.length > 120 ||
        (approved.has(a.approval)
          ? !grant.shop.permissions.managerPrice || !lineGrant.shop.permissions.managerPrice
          : !grant.shop.permissions.priceOverride ||
            !lineGrant.shop.permissions.priceOverride ||
            !allowedPrice(line, grant.shop.discountLimit) ||
            !allowedPrice(line, lineGrant.shop.discountLimit))
      )
        fail('Price adjustment requires approval at the till.', 403);
    }
    if (
      line.itemId &&
      (!item ||
        !item.active ||
        item.requiresConfiguration ||
        (!resolved && !line.adjustment && item.price !== line.price) ||
        item.taxBps !== line.taxBps ||
        item.taxInclusive !== line.taxInclusive)
    )
      fail('Item does not match the downloaded catalogue.', 409);
    if (
      !line.itemId &&
      (!grant.shop.permissions.quickSale ||
        !lineGrant.shop.permissions.quickSale ||
        line.taxBps !== lineGrant.shop.quickTaxBps ||
        line.taxInclusive !== lineGrant.shop.quickTaxInclusive)
    )
      fail('Quick sale is not permitted.', 403);
    const quantityScale = item?.quantityScale === 1000 ? 1000 : 1;
    const quantityUnits = Math.round(line.quantity * quantityScale);
    if (
      quantityUnits / quantityScale !== line.quantity ||
      (line.quantityScale || 1) !== quantityScale
    )
      fail('Quantity does not match the item unit.', 409);
    const result = computeLineTax({
      itemAmount: (line.price * line.quantity) / 100,
      sellingPrice: line.price / 100,
      itemQuantity: line.quantity,
      itemTax: line.taxBps / 100,
      taxType: line.taxInclusive ? 'inclusive' : 'exclusive',
      discountAmount: 0,
      discountPercentage: 0,
    });
    const fixed =
      quantityScale === 1000 || allocation.amount
        ? require('./mobile-amounts').lineAmounts({ ...line, quantityScale }, allocation.amount)
        : null;
    const part = fixed ? fixed.tax : minor(result.tax),
      amount = fixed ? fixed.amount : line.price * line.quantity + (line.taxInclusive ? 0 : part);
    if (!Number.isSafeInteger(amount)) fail('Sale amount is too large.');
    total += amount;
    tax += part;
    return {
      ...line,
      saveNamedQuick: !item && line.receiptOnly !== true && lineGrant.saveNamedQuick === true,
      name: resolved?.name || item?.name || line.name.trim(),
      modifiers: resolved?.modifiers || null,
      unit: item?.unit || 'qty',
      amount,
      taxAmount: part,
      catalogueDiscount:
        line.adjustment && line.price < item.price
          ? {
              listPrice: item.price,
              unitDiscount: (item.price - line.price) / 100,
              amount: (item.price - line.price) / 100,
              percentage: 0,
            }
          : item?.catalogueDiscount || null,
      facts: lineGrant.facts?.[line.itemId] || {},
    };
  });
  if (total <= 0 || total > 99999999999 || total !== sale.total || tax !== sale.tax)
    fail('Sale totals do not match.', 409);
  const p = sale.payment;
  const automatic = ['upi', 'split'].includes(p?.method) && p.status === 'awaiting-provider';
  if (
    automatic &&
    (!c.config.gateway ||
      grant.shop.razorpay?.id !== c.config.gateway.id ||
      p.gatewayId !== c.config.gateway.id ||
      p.reference !== undefined ||
      p.account !== undefined ||
      +grant.until < Date.now())
  )
    fail('Refresh the UPI gateway before collecting.', 403);
  if (
    (p?.method === 'upi' || p?.method === 'split') &&
    (sale.currency !== 'INR' ||
      !c.config.upiAvailable ||
      (!automatic &&
        !c.config.upiAccounts.some(
          (a) =>
            a.active &&
            a.verification === 'manual' &&
            a.id === p.account?.id &&
            a.vpa === p.account?.vpa
        )))
  )
    fail('UPI is disabled for this branch or account.', 403);
  if (p?.method === 'multiple') {
    const matches = (methods, r) =>
      methods?.some((m) => m.id === r.methodId && m.label === r.label && m.kind === r.kind);
    if (!Array.isArray(p.rows) || p.rows.length < 2) fail('Add two or more payments.', 400);
    const ids = new Set(),
      references = new Set();
    let due = total;
    for (const r of p.rows) {
      if (!r || !matches(grant.shop.tenderMethods, r) || !matches(c.config.tenderMethods, r))
        fail('Split payment method is disabled.', 403);
      if (
        typeof r.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(r.id) ||
        ids.has(r.id) ||
        !Number.isSafeInteger(r.received) ||
        r.received <= 0 ||
        due <= 0 ||
        r.applied !== Math.min(r.received, due) ||
        r.change !== r.received - r.applied ||
        (r.kind !== 'cash' && r.change !== 0)
      )
        fail('Review split payment amounts.', 400);
      ids.add(r.id);
      if (
        typeof r.reference !== 'string' ||
        r.reference.length > 100 ||
        r.reference.trim() !== r.reference ||
        (r.kind === 'cash'
          ? r.reference !== ''
          : !r.reference || references.has(r.methodId + ':' + r.reference))
      )
        fail('Review split payment references.', 400);
      references.add(r.methodId + ':' + r.reference);
      due -= r.applied;
    }
    if (due !== 0) fail('Review split payment amounts.', 400);
  } else if (p?.method === 'split') {
    if (
      !grant.shop.permissions.splitUpi ||
      c.branch.enable_multi_payment !== true ||
      !['cash', 'upi'].every(
        (m) => grant.shop.paymentMethods?.includes(m) && c.config.paymentMethods.includes(m)
      )
    )
      fail('Split payments are disabled.', 403);
    if (
      !Number.isSafeInteger(p.cashAmount) ||
      !Number.isSafeInteger(p.upiAmount) ||
      p.cashAmount <= 0 ||
      p.upiAmount <= 0 ||
      p.cashAmount + p.upiAmount !== total ||
      (!automatic &&
        (typeof p.reference !== 'string' || !p.reference.trim() || p.reference.length > 100))
    )
      fail('Review the split amounts and payment reference.', 400);
  } else if (grant.shop.paymentMethods && !grant.shop.paymentMethods.includes(p?.method))
    fail('Payment method is disabled.', 403);
  if (p?.method === 'cash') {
    if (!Number.isSafeInteger(p.received) || p.received < total || p.change !== p.received - total)
      fail('Cash payment does not match.');
  } else if (p?.method === 'card') {
    if (
      !grant.shop.paymentMethods?.includes('card') ||
      p.status !== 'staff-confirmed' ||
      (p.reference !== undefined && (typeof p.reference !== 'string' || p.reference.length > 100))
    )
      fail('Card confirmation is invalid.', 403);
  } else if (p?.method === 'upi' || p?.method === 'split') {
    if (!automatic) {
      if (grant.shop.permissions.manualUpi !== true)
        fail('UPI confirmation is not permitted.', 403);
      const account = grant.shop.upiAccounts.find(
        (a) =>
          a.id === p.account?.id &&
          a.vpa === p.account?.vpa &&
          a.active &&
          a.verification === 'manual'
      );
      if (!account || p.status !== 'staff-confirmed')
        fail('UPI account or confirmation is invalid.');
    }
  } else if (p?.method !== 'multiple') fail('Unsupported payment method.');
  if (sale.cart.customer && !grant.shop.permissions.customerWrite)
    fail('Customer creation is not permitted.', 403);
  const customer = sale.cart.customer;
  if (
    customer &&
    (typeof customer.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(customer.id) ||
      typeof customer.name !== 'string' ||
      typeof customer.phone !== 'string' ||
      customer.name.length > 200 ||
      customer.phone.length > 40)
  )
    fail('Invalid customer.');
  return lines;
}
async function ingest(req, dependencies = {}) {
  const c = await context(req);
  if (!allowed(req.user, 'sales') || !req.handsetDevice) fail('This device cannot sell.', 403);
  const sale = req.body?.sale,
    localId = req.body?.idempotencyKey;
  if (typeof localId !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(localId) || sale?.id !== localId)
    fail('Invalid sale identity.');
  if (localId.startsWith('exchange_') && !dependencies.prepareExchange)
    fail('Reserved sale identity.', 409);
  const automatic =
    ['upi', 'split'].includes(sale.payment?.method) && sale.payment.status === 'awaiting-provider';
  if (automatic !== (dependencies.collectUpi === true))
    fail('Use the matching payment endpoint.', 400);
  const key = hash([id(c.license), id(c.branchId), req.handsetDevice, localId].join(':'));
  const immutable = { ...sale };
  delete immutable.sync;
  delete immutable.serverId;
  delete immutable.cloudReceivedAt;
  const digest = hash(canonical(immutable));
  const journal = req.db.collection('mobile_sales');
  let intent = await journal.findOne({ _id: key });
  if (intent && dependencies.prepareExchange) fail('Exchange already submitted.', 409);
  if (intent && id(intent.userId) !== id(c.userId))
    fail('Sale belongs to another staff member.', 403);
  if (intent && intent.digest !== digest)
    fail('This sale identity was already used for different data.', 409);
  if (automatic && dependencies.cancel && !intent) {
    // Reserve the id even if a delayed create request is still in flight.
    try {
      await journal.insertOne({
        _id: key,
        license: c.license,
        branchId: c.branchId,
        userId: c.userId,
        digest,
        state: 'cancelled',
        created: new Date(),
      });
      return { status: 'cancelled' };
    } catch (error) {
      if (error.code !== 11000) throw error;
      intent = await journal.findOne({ _id: key });
      if (!intent || intent.digest !== digest || id(intent.userId) !== id(c.userId))
        fail('Sale identity conflict.', 409);
    }
  }
  if (intent && Object.hasOwn(intent, 'policyReview')) fail('Check this payment at the till.', 409);
  // A newer handset can reconnect to a server without cash approval support.
  // Only an exact completed replay may reuse a saved decision here.
  if (
    Object.hasOwn(req.body, 'drawer') ||
    (Object.hasOwn(req.body, 'cashDecision') &&
      (intent?.state !== 'complete' ||
        typeof req.body.cashDecision !== 'string' ||
        !req.body.cashDecision ||
        intent.cashDecision?._id !== req.body.cashDecision))
  )
    fail('Check this payment at the till.', 409);
  if (intent?.state === 'complete') return intent.ack;
  if (intent?.state === 'cancelled') return { status: 'cancelled' };
  if (!intent) {
    if (
      Array.isArray(sale.cart?.lines) &&
      sale.cart.lines.some((line) => !line.itemId) &&
      (!c.config.quickSale || !allowed(req.user, 'pos', 'quick_sale'))
    )
      fail('Quick sales are not permitted for this user.', 403);
    const approved =
      Array.isArray(sale.cart?.lines) && sale.cart.lines.length <= 500
        ? await approvals.checkPrices(req, c, sale)
        : new Set();
    if (
      Array.isArray(sale.cart?.lines) &&
      sale.cart.lines.some(
        (l) =>
          l?.adjustment &&
          !approved.has(l.adjustment.approval) &&
          (!canAdjust(req.user) || !allowedPrice(l, maxDiscount(req.user)))
      )
    )
      fail('Price adjustment requires approval at the till.', 403);
    if (sale.cart?.customer && !allowed(req.user, 'customer'))
      fail('Customer creation is not permitted for this user.', 403);
    if (typeof sale.snapshotVersion !== 'string' || !/^[a-f0-9]{64}$/.test(sale.snapshotVersion))
      fail('Refresh the catalogue before selling.', 409);
    let grant = await req.db.collection('mobile_grants').findOne({
      _id: sale.snapshotVersion,
      license: c.license,
      branchId: c.branchId,
      userId: c.userId,
      device: req.handsetDevice,
    });
    if (!grant)
      fail('The sale has no valid catalogue permission. Sign in and refresh the catalogue.', 409);
    // An offline upload may arrive after a rollback. A newer grant must
    // never turn into an ordinary cash sale just because approval is absent.
    if (
      sale.payment?.method === 'cash' &&
      Object.hasOwn(grant.shop?.capabilities ?? {}, 'cashAuthorization')
    )
      fail('Check this payment at the till.', 409);
    const versions = Array.isArray(sale.cart?.lines)
      ? [
          ...new Set(
            sale.cart.lines
              .map((l) => l.snapshotVersion)
              .filter((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
          ),
        ].slice(0, 500)
      : [];
    const previous = await req.db
      .collection('mobile_grants')
      .find({
        _id: { $in: versions },
        license: c.license,
        branchId: c.branchId,
        userId: c.userId,
        device: req.handsetDevice,
      })
      .toArray();
    const itemIds = Array.isArray(sale.cart?.lines)
      ? sale.cart.lines
          .slice(0, 500)
          .map((l) => l.itemId)
          .filter((v) => typeof v === 'string')
      : [];
    const catalogue = require('./mobile-catalogue');
    grant = await catalogue.hydrate(req.db, grant, itemIds);
    const hydrated = await Promise.all(previous.map((g) => catalogue.hydrate(req.db, g, itemIds)));
    const lines = validateSale(sale, grant, c, new Map(hydrated.map((g) => [g._id, g])), approved);
    if (
      lines.some((l) => l.savings) &&
      (!allowDiscount(req.user) ||
        lines.some(
          (l) =>
            l.savings &&
            maxDiscount(req.user) > 0 &&
            (l.savings.item + l.savings.sale) * 100 >
              Math.round(l.price * l.quantity) * maxDiscount(req.user)
        ))
    )
      fail('Discount is not permitted.', 403);
    const seller = await actions.credit(
      req.db,
      c,
      sale.cart,
      grant.shop.saleActions,
      req.user.username || req.user.name || ''
    );
    let selectedCustomer;
    if (sale.cart.customer?.id.startsWith('branch_')) {
      if (!grant.shop.permissions.customerLookup || !canLookupCustomer(req.user))
        fail('Customer lookup is not permitted.', 403);
      const key = sale.cart.customer.id.slice(7);
      if (!/^[a-f0-9]{24}$/.test(key)) fail('Invalid customer.');
      selectedCustomer = await req.db
        .collection('customers')
        .findOne({ ...customerScope(c), _id: oid(key) }, { projection: { name: 1, phone: 1 } });
      if (!selectedCustomer) fail('Customer is no longer available at this branch.', 409);
      immutable.cart = { ...sale.cart, customer: customerSummary(selectedCustomer) };
    }
    const serverId = new ObjectId();
    const ack = {
      saleId: localId,
      serverId: id(serverId),
      shopId: c.shopId,
      branchId: id(c.branchId),
    };
    intent = {
      _id: key,
      digest,
      sale: immutable,
      ...(seller ? { seller } : {}),
      ...receiptZone(grant.shop.timeZone),
      ...(selectedCustomer ? { selectedCustomer } : {}),
      lines,
      serverId,
      ack,
      state: automatic ? 'awaiting-upi' : 'pending',
      created: new Date(),
      userName: req.user.username || req.user.name || '',
      license: c.license,
      branchId: c.branchId,
      userId: c.userId,
    };
    if (dependencies.prepareExchange) return intent;
    try {
      await journal.insertOne(intent);
    } catch (e) {
      if (e.code !== 11000) throw e;
      intent = await journal.findOne({ _id: key });
      if (!intent || intent.digest !== digest || id(intent.userId) !== id(c.userId))
        fail('Sale identity conflict.', 409);
      if (Object.hasOwn(intent, 'policyReview')) fail('Check this payment at the till.', 409);
      if (intent.state === 'cancelled') return { status: 'cancelled' };
    }
  }
  if (intent.state === 'awaiting-upi') {
    const response = await provider.collect(journal, intent, c, dependencies);
    if (response) return response;
  }
  if (intent.state === 'complete') return intent.ack;
  await finish(req.db, intent, c, dependencies);
  return intent.ack;
}
async function finish(db, intent, c, deps = {}) {
  if (intent.state !== 'pending') fail('Payment has not been verified.', 409);
  const journal = db.collection('mobile_sales');
  const identity = {
    _id: intent._id,
    digest: intent.digest,
    userId: c.userId,
    branchId: c.branchId,
    license: c.license,
    serverId: intent.serverId,
    // Match settings recovery at both the initial read and the completion write.
    policyReview: { $exists: false },
    cashDecision: { $exists: false },
    drawer: { $exists: false },
  };
  const current = await journal.findOne(identity, { projection: { state: 1 } });
  if (current?.state === 'complete') return;
  if (current?.state !== 'pending') fail('Check this payment at the till.', 409);
  const Sale = deps.Sale || require('../models/sale.model');
  const repository = deps.repository || require('../repositories/sale.repository');
  const sale = intent.sale;
  // Stable customer ids prevent a replay creating another customer. A phone
  // number is not silently treated as identity (family members can share one).
  let customerId;
  const customer = intent.selectedCustomer || sale.cart.customer;
  if (intent.selectedCustomer) customerId = intent.selectedCustomer._id;
  else if (customer) {
    if (
      typeof customer.id !== 'string' ||
      typeof customer.name !== 'string' ||
      typeof customer.phone !== 'string' ||
      customer.name.length > 200 ||
      customer.phone.length > 40
    )
      fail('Invalid customer.');
    customerId = new ObjectId(hash(id(c.license) + ':' + customer.id).slice(0, 24));
    await db.collection('customers').updateOne(
      { _id: customerId, license: c.license },
      {
        $setOnInsert: {
          name: customer.name,
          phone: customer.phone,
          branch_id: c.branchId,
          license: c.license,
          created_date: new Date(),
          balance: 0,
        },
      },
      { upsert: true }
    );
  }
  let document = await Sale.findById(intent.serverId).lean();
  if (!document) {
    const items = intent.lines.map((line) => ({
      item: line.itemId ? oid(line.itemId) : new ObjectId(quickLine.key(intent._id, line.id)),
      name: line.name,
      quantity: line.quantity,
      unit_price: line.price / 100,
      total: line.amount / 100,
      item_id: line.itemId || '',
      item_name: line.name,
      ...(line.details?.receiptNote ? { item_description: line.details.receiptNote } : {}),
      ...(line.savings
        ? {
            item_discount: (line.savings.item + line.savings.sale) / (100 * line.quantity),
            sale_inline_discount_value:
              (line.savings.item + line.savings.sale) / (100 * line.quantity),
          }
        : {}),
      ...(line.modifiers || (line.itemId && (line.savings || line.details))
        ? { ...(line.modifiers ? { modifiers: line.modifiers } : {}), line_id: line.id }
        : !line.itemId
          ? { line_id: quickLine.key(intent._id, line.id) }
          : {}),
      ...(line.adjustment
        ? {
            mobile_price_review: {
              original: line.adjustment.original / 100,
              price: line.price / 100,
              reason: line.adjustment.reason.trim(),
              ...(line.adjustment.approval ? { approval: line.adjustment.approval } : {}),
              staff: c.userId,
            },
          }
        : {}),
      item_status: line.itemId ? '' : 'instant',
      item_quantity: line.quantity,
      item_price: (line.catalogueDiscount?.listPrice ?? line.price) / 100,
      sale_inline_item_price: (line.catalogueDiscount?.listPrice ?? line.price) / 100,
      ...(line.catalogueDiscount
        ? {
            item_discount: line.catalogueDiscount.amount,
            item_discount_percentage: line.catalogueDiscount.percentage,
            sale_inline_discount_value: line.catalogueDiscount.amount,
            sale_inline_discount_pervalue: line.catalogueDiscount.percentage,
          }
        : {}),
      total_amount: line.amount / 100,
      item_unit: line.unit || 'qty',
      tax: line.taxBps / 100,
      tax_type: line.taxInclusive ? 'inclusive' : 'exclusive',
      tax_amount: line.taxAmount / 100,
      hsncode: line.facts.hsncode || '',
      barcode_id: line.facts.barcode_id || '',
      category_name: line.facts.category_name || '',
      supplier_name: line.facts.supplier_name || '',
      company_price_total: (line.facts.company_price || 0) * line.quantity,
      tax_components: require('./tax-profiles').buildTaxComponents(
        require('./tax-profiles').profileForBranch(c.branch).profile,
        line.taxAmount / 100,
        false
      ),
      cgst_tax: c.branch.indian_gst === 'gst_on' ? line.taxAmount / 200 : 0,
      sgst_tax: c.branch.indian_gst === 'gst_on' ? line.taxAmount / 200 : 0,
    }));
    const discount =
      minor(
        intent.lines.reduce(
          (sum, line) =>
            sum +
            (line.catalogueDiscount?.unitDiscount || 0) * line.quantity +
            ((line.savings?.item || 0) + (line.savings?.sale || 0)) / 100,
          0
        )
      ) / 100;
    const amount = sale.total / 100,
      tax = sale.tax / 100,
      at = new Date(sale.createdAt);
    const numberingContext = { db, license: c.license };
    const number = await repository.generateSalesIdForBranch(c.branchId, { numberingContext });
    const doc = new Sale({
      _id: intent.serverId,
      license: c.license,
      branch_id: c.branchId,
      branch_name: c.branch.branch_name,
      sales_id: number,
      billing_transaction_id: 'mobile:' + intent._id,
      sale_method: 'Live-Order',
      sale_process: 'Add',
      channel: 'pos',
      items,
      number_of_items: items.length,
      date: at,
      created_date: at,
      updated_date: new Date(),
      ...(intent.seller ? { salesperson_credit: intent.seller } : {}),
      created_by: intent.userName || sale.staffId,
      created_by_id: c.userId,
      updated_by: intent.userName || sale.staffId,
      updated_by_id: c.userId,
      user_id: sale.staffId,
      user_name: intent.userName || sale.staffId,
      customer_id: customerId,
      customer_name: customer?.name || 'Walk-in',
      customer_phone: customer?.phone || '',
      // Keep the sale-time currency from the validated catalogue grant.
      // An offline receipt may arrive after the branch settings changed.
      currencyCode: sale.currency,
      currencyDigits: 2,
      ...(sale.payment.method === 'cash'
        ? { cash_received: sale.payment.received / 100, change_due: sale.payment.change / 100 }
        : {}),
      sales_total: amount,
      items_total: amount,
      sales_sub_total: amount - tax + discount,
      items_subtotal: amount - tax + discount,
      tax,
      payment_status: 'Paid',
      payment_mode:
        sale.payment.method === 'cash' ? 'Cash' : sale.payment.method === 'card' ? 'Card' : 'Upi',
      ...(sale.payment.method === 'multiple'
        ? {
            payment_mode: 'Multiple',
            multi_payment: Object.fromEntries(
              [...new Set(sale.payment.rows.map((r) => r.label))].map((label) => [
                label,
                sale.payment.rows
                  .filter((r) => r.label === label)
                  .reduce((sum, r) => sum + r.applied, 0) / 100,
              ])
            ),
            mobile_tenders: sale.payment.rows.map(({ id, label, received, applied, change }) => ({
              id,
              label,
              received,
              applied,
              change,
            })),
          }
        : {}),
      ...(sale.payment.method === 'split'
        ? {
            payment_mode: 'Multiple',
            multi_payment: {
              Cash: sale.payment.cashAmount / 100,
              Upi: sale.payment.upiAmount / 100,
            },
          }
        : {}),
      partial_balance: amount,
      payment_pending: 0,
      paid_amount: amount,
      balance: 0,
      discount,
      round_off: 0,
      sales_round_off: 0,
      gst: c.branch.indian_gst === 'gst_on' ? 'enable' : 'disable',
      total_companyprice: intent.lines.reduce(
        (sum, line) => sum + (line.facts.company_price || 0) * line.quantity,
        0
      ),
      payment_description:
        sale.payment.method === 'upi' || sale.payment.method === 'split'
          ? sale.payment.status === 'verified'
            ? 'Razorpay UPI: ' + sale.payment.reference
            : 'Staff-confirmed UPI: ' +
              sale.payment.account.vpa +
              ' ' +
              String(sale.payment.reference || '').slice(0, 100)
          : sale.payment.method === 'card'
            ? 'Staff-confirmed Card: ' + String(sale.payment.reference || '').slice(0, 100)
            : '',
      sales_description:
        sale.cart.details?.receiptNote ||
        'Mobile POS ' + sale.receipt + (intent.exchangeReturn ? ' / ' + intent.exchangeReturn : ''),
      printing_address: c.branch.printing_address || '',
    });
    // Counters are per branch, but bill numbers are unique across the licence.
    // Keep the journal identity fixed, even when a sibling branch took a number.
    for (let attempt = 1; ; attempt++) {
      try {
        await doc.save();
        break;
      } catch (e) {
        if (e.code !== 11000 && e.code !== 11001) throw e;
        if (await Sale.findById(intent.serverId).lean()) break;
        if (attempt >= 5 || !repository.isDuplicateSalesIdError(e)) throw e;
        doc.sales_id = await repository.generateSalesIdForBranch(c.branchId, {
          numberingContext,
          reseed: true,
        });
      }
    }
    document = await Sale.findById(intent.serverId).lean();
  }
  // Money has already been collected offline. Stock may go negative; record the
  // fact instead of rejecting a paid sale or asking for money again. The marker
  // and decrement are ONE Mongo update, surviving crashes between effects.
  const quantities = new Map();
  for (const line of intent.lines)
    if (line.itemId)
      quantities.set(line.itemId, (quantities.get(line.itemId) || 0) + line.quantity);
  for (const [itemId, quantity] of quantities) {
    const marker = 'mobile_effects.' + intent._id;
    const filter = {
      _id: oid(itemId),
      license: c.license,
      branch_id: c.branchId,
      track_inventory: { $in: [true, 'true'] },
      [marker]: { $exists: false },
    };
    const opening = {
      $convert: { input: '$available_quantity', to: 'double', onError: 0, onNull: 0 },
    };
    await db.collection('items').updateOne(filter, [
      {
        $set: {
          [marker]: {
            opening,
            closing: { $subtract: [opening, quantity] },
            ...(intent.exchangeReturn ? { appliedAt: '$$NOW' } : {}),
          },
          available_quantity: { $subtract: [opening, quantity] },
          updated_date: '$$NOW',
        },
      },
    ]);
    const item = await db
      .collection('items')
      .findOne({ _id: oid(itemId), license: c.license, branch_id: c.branchId });
    const effect = item?.mobile_effects?.[intent._id];
    if (!item || effect?.closing < 0)
      await db.collection('mobile_sales').updateOne(
        { _id: intent._id },
        {
          $addToSet: {
            issues: !item ? 'Sold item was removed: ' + itemId : 'Stock below zero: ' + item.name,
          },
        }
      );
    if (effect && c.branch.stock_management !== false) {
      const StockLogs = require('../repositories/stock-log.repository');
      const logged = await new StockLogs().createStockLog({
        operationId: hash(intent._id + ':' + itemId).slice(0, 24),
        branch_id: c.branchId,
        view_item_id: item._id,
        item_name: item.name,
        item_barcode_id: item.barcode_id || '',
        item_quantity: quantity,
        process: 'Add Sale',
        reference: document.sales_id,
        // Replacement receipts are prepared before the return. Order their stock
        // movement by the atomic deduction, preserving that time across retries.
        date: effect.appliedAt || new Date(sale.createdAt),
        action: 'subtract',
        count: '-' + quantity,
        changed_by: sale.staffId,
        changed_by_userid: c.userId,
        opening_balance: effect.opening,
        closing_balance: effect.closing,
        stocklog: true,
      });
      if (!logged.status) throw new Error('Stock log could not be saved.');
    }
  }
  if (deps.afterEffects) await deps.afterEffects();
  await require('./paid-quick-items').afterPayment(db, c, intent.lines, true);
  // Recovery and a second handset request can race. Only acknowledge the
  // original unheld journal, including when another worker completed it.
  const result = await journal.updateOne(
    { ...identity, state: 'pending' },
    { $set: { state: 'complete', completed: new Date() } }
  );
  if (!result.matchedCount) {
    if (await journal.findOne({ ...identity, state: 'complete' }, { projection: { _id: 1 } }))
      return;
    fail('Check this payment at the till.', 409);
  }
  try {
    require('../sync/outbox').enqueue({
      collection: 'sales',
      documentId: intent.serverId,
      reason: 'sale',
    });
    require('../sync/nudge').nudgeSyncAgent();
  } catch {
    /* periodic scanner remains available */
  }
}
function canLookupCustomer(user) {
  return allowed(user, 'sales') && allowed(user, 'customer') && allowed(user, 'customer', 'read');
}
function customerScope(c) {
  return {
    license: c.license,
    branch_id: c.branchId,
    is_deleted: { $ne: true },
    status: { $in: ['active', null] },
  };
}
function customerSummary(row) {
  return {
    id: 'branch_' + id(row._id),
    name: String(row.name || '').slice(0, 200),
    phone: String(row.phone || '')
      .replace(/[^0-9]/g, '')
      .slice(-4),
  };
}
async function searchCustomers(req) {
  const c = await context(req);
  if (!req.handsetDevice || !canLookupCustomer(req.user))
    fail('Customer lookup is not permitted.', 403);
  const query = req.body?.query;
  if (typeof query !== 'string' || query.trim().length < 3 || query.length > 80)
    fail('Enter 3 to 80 characters.');
  const literal = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(literal, 'i');
  const customers = await req.db
    .collection('customers')
    .find(
      { ...customerScope(c), $or: [{ name: match }, { phone: match }] },
      { projection: { name: 1, phone: 1 } }
    )
    .sort({ name: 1, _id: 1 })
    .limit(10)
    .toArray();
  return {
    shopId: c.shopId,
    branchId: id(c.branchId),
    staffId: id(c.userId),
    customers: customers.map(customerSummary),
  };
}
// The journal retains the original purchase. The scoped till bill retains only
// units still held by the buyer, including after an exchange or a damaged return.
function receiptLines(row, allowedToReturn, fixed3) {
  const remaining = new Map();
  const items = quickLine.identify(row._id, row.remainingItems || []);
  const lines = row.lines || row.sale.cart.lines;
  const keys = quickLine.receiptKeys(row._id, lines, items);
  for (const item of items) {
    const key = String(item.line_id || item.item_id);
    remaining.set(key, remaining.has(key) ? 0 : item.item_quantity);
  }
  return lines.map((line, index) => {
    const key = keys[index];
    const balance = remaining.get(key);
    const weighed = fixed3 && line.itemId && line.quantityScale === 1000;
    const quantity =
      require('./mobile-amounts').validReturnQuantity(balance, weighed ? 1000 : 1) &&
      balance <= line.quantity
        ? balance
        : 0;
    return {
      name: line.name,
      quantity: line.quantity,
      price: line.price,
      ...(line.adjustment ? { originalPrice: line.adjustment.original } : {}),
      ...(line.details?.receiptNote ? { receiptNote: line.details.receiptNote } : {}),
      ...(line.savings ? { itemSavings: line.savings.item, saleSavings: line.savings.sale } : {}),
      ...(!line.itemId ? { quickSale: true } : {}),
      ...(weighed && allowedToReturn ? { quantityScale: 1000 } : {}),
      ...(allowedToReturn
        ? { returnableQuantity: quantity, ...(quantity ? { returnKey: key } : {}) }
        : {}),
      ...(Number.isSafeInteger(line.amount) ? { amount: line.amount } : {}),
      ...(line.unit ? { unit: line.unit } : {}),
    };
  });
}

// Receipt lookup is scoped to the signed-in cashier and branch, including owners.
// It cannot expose another cashier's receipts through a client-supplied identity.
// Older handsets can leave a cash return in progress after an interrupted reply.
// Surface the existing check-at-till warning without granting return authority,
// changing the review, or treating a merchandise return as proof of a payout.
function completedCashReview(row, claim) {
  return (
    claim.state === 'complete' &&
    claim.outcome?.review === id(claim._id) &&
    (claim.payloadType === 'missing' || claim.payload?.sales_id === id(row.serverId))
  );
}
async function pendingCashReviews(req, c, page) {
  // A restore can remove the bill posting while leaving a completed review.
  const missingPosting = (row, claim) => !row.hasRefund && completedCashReview(row, claim);
  const result = new Map();
  if (req.query?.digital !== '1' || !allowed(req.user, 'pos', 'refund')) return result;
  const owned = page.filter(
    (row) =>
      row.sale.payment.method === 'cash' &&
      row.serverId &&
      row._id === hash([id(c.license), id(c.branchId), req.handsetDevice, row.sale.id].join(':'))
  );
  // A replacement phone can see the cashier's receipt, but cannot verify
  // another device's handover. Keep the warning alongside verified history.
  const historyOnly = [];
  if (req.query.cashRecovery === '1') {
    const other = page.filter(
      (row) => row.sale.payment.method === 'cash' && row.serverId && !owned.includes(row)
    );
    const unposted = new Map();
    for (const row of other) {
      if (row.hasRefund) {
        row.refundReviewRequired = true;
        historyOnly.push(row);
      } else unposted.set(row._id, row);
    }
    if (unposted.size) {
      const interrupted = await req.db
        .collection('mobile_return_reviews')
        .find(
          {
            license: c.license,
            branchId: c.branchId,
            userId: c.userId,
            journal: { $in: [...unposted.keys()] },
            state: { $in: ['processing', 'complete'] },
            transfer: null,
            replacement: null,
          },
          {
            projection: {
              journal: 1,
              device: 1,
              state: 1,
              'payload.sales_id': 1,
              payloadType: { $type: '$payload' },
              'outcome.review': 1,
            },
          }
        )
        .toArray();
      for (const claim of interrupted) {
        const row = unposted.get(claim.journal);
        if (
          row &&
          typeof claim.device === 'string' &&
          claim.device &&
          ((claim.state === 'processing' && claim.payload?.sales_id === id(row.serverId)) ||
            missingPosting(row, claim)) &&
          row._id === hash([id(c.license), id(c.branchId), claim.device, row.sale.id].join(':'))
        )
          row.refundReviewRequired = true;
      }
    }
  }
  if (!owned.length && !historyOnly.length) return result;
  const claims = await req.db
    .collection('mobile_return_reviews')
    .find(
      {
        license: c.license,
        branchId: c.branchId,
        userId: c.userId,
        $or: [
          {
            device: req.handsetDevice,
            journal: { $in: owned.map((row) => row._id) },
            state:
              req.query.cashRecovery === '1' ? { $in: ['processing', 'complete'] } : 'processing',
          },
          { journal: { $in: historyOnly.map((row) => row._id) }, state: 'complete' },
        ],
        transfer: null,
        replacement: null,
      },
      {
        projection: {
          journal: 1,
          device: 1,
          amount: 1,
          state: 1,
          outcome: 1,
          'payload.sales_id': 1,
          ...(req.query.cashRecovery === '1'
            ? {
                'payload.items_return.item_id': 1,
                'payload.items_return.product_id': 1,
                'payload.items_return.item': 1,
                'payload.items_return._id': 1,
                'payload.items_return.item_quantity': 1,
                'payload.items_return.line_id': 1,
                'payload.items_return.refund_condition': 1,
              }
            : {}),
          recovery: 1,
          payloadType: { $type: '$payload' },
        },
      }
    )
    .toArray();
  for (const row of historyOnly) {
    row.cashHistory = claims.filter(
      (claim) =>
        claim.journal === row._id &&
        claim.state === 'complete' &&
        typeof claim.device === 'string' &&
        claim.device &&
        row._id === hash([id(c.license), id(c.branchId), claim.device, row.sale.id].join(':'))
    );
  }
  for (const row of owned) {
    const matches = claims.filter((claim) => claim.journal === row._id);
    const { cashPlanMatches } = require('./mobile-cash-recovery');
    // Keep conflicts for the receipt check. Dropping them here hides a posted refund.
    row.cashHistory = matches.filter((claim) => claim.state === 'complete');
    if (row.cashHistory.some((claim) => missingPosting(row, claim))) {
      row.refundReviewRequired = true;
      continue;
    }
    const active = matches.filter((claim) => claim.state === 'processing');
    if (!active.length) continue;
    const [claim] = active;
    const amount = Number.isFinite(claim.amount) ? Math.round(claim.amount * 100) : NaN;
    if (
      active.length !== 1 ||
      claim.payload?.sales_id !== id(row.serverId) ||
      !/^[a-f0-9]{24}$/.test(id(claim._id)) ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount / 100 !== claim.amount ||
      amount > row.sale.total ||
      !cashPlanMatches(claim)
    ) {
      // Warn only for a review linked to this sale. Never expose an
      // unverified amount, claim or retry key.
      if (
        req.query.cashRecovery === '1' &&
        active.some((candidate) => candidate.payload?.sales_id === id(row.serverId))
      )
        row.refundReviewRequired = true;
      continue;
    }
    row.cashSelection = claim.payload;
    if (Object.hasOwn(claim, 'outcome')) row.cashOutcome = claim.outcome;
    result.set(row._id, { review: id(claim._id), amount, cash: amount, digital: 0 });
  }
  return result;
}

async function receipts(req) {
  const c = await context(req);
  if (!req.handsetDevice || !allowed(req.user, 'sales', 'read'))
    fail('Receipt access is required.', 403);
  const query = req.query?.q ?? '';
  const before = req.query?.before;
  if (
    typeof query !== 'string' ||
    query.length > 100 ||
    (before !== undefined &&
      (typeof before !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\|[a-f0-9]{64}$/.test(before) ||
        !Number.isFinite(Date.parse(before.split('|')[0]))))
  )
    fail('Invalid receipt search.', 400);
  const filter = {
    license: c.license,
    branchId: c.branchId,
    userId: c.userId,
    state: 'complete',
    policyReview: { $exists: false },
  };
  const unsupported = ['split', 'multiple'].filter((key) => req.query?.[key] !== '1');
  if (unsupported.length) filter['sale.payment.method'] = { $nin: unsupported };
  if (before) {
    const [time, key] = before.split('|');
    filter.$and = [
      {
        $or: [{ created: { $lt: new Date(time) } }, { created: new Date(time), _id: { $lt: key } }],
      },
    ];
  }
  // Scope the mobile journal before joining its immutable sale identity.
  // Older handsets only stored the mobile reference, not the till bill number.
  const pipeline = [
    { $match: filter },
    { $sort: { created: -1, _id: -1 } },
    ...(!query.trim() ? [{ $limit: 51 }] : []),
    {
      $lookup: {
        from: 'sales',
        let: { serverId: '$serverId', link: { $concat: ['mobile:', '$_id'] } },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$_id', '$$serverId'] },
                  { $eq: ['$billing_transaction_id', '$$link'] },
                ],
              },
              license: c.license,
              branch_id: c.branchId,
              user_id: c.userId,
            },
          },
          {
            $project: {
              _id: 1,
              billing_transaction_id: 1,
              payment_description: 1,
              'return_refund_transactions.mobile_review_id': 1,
              'return_refund_transactions.created_by': 1,
              'return_refund_transactions.item_count': 1,
              'return_refund_transactions.cashregister_id': 1,
              'items_return.returnArray.cashregister_id': 1,
              'items_return.returnArray.returnValue.return_id': 1,
              sales_id: 1,
              payment_status: 1,
              payment_mode: 1,
              paid_amount: 1,
              sales_total: 1,
              multi_payment: 1,
              mobile_tenders: 1,
              cashregister_id: 1,
              payment_correction_pending: 1,
              refund_reconciliation_pending: 1,
              return_refund_lock: 1,
              'return_refund_transactions.return_id': 1,
              'return_refund_transactions.return_obj_id': 1,
              'return_refund_transactions.amount': 1,
              'items_return.returnArray.returnId': 1,
              'items_return.returnArray.returnObjId': 1,
              'items_return.returnArray.itemsTotalAmount': 1,
              mobileReviews: '$return_refund_transactions.mobile_review_id',
              ...require('./mobile-cash-recovery').quantityProjection,
              returnIds: {
                $map: {
                  input: { $ifNull: ['$items_return', []] },
                  as: 'r',
                  in: '$$r.returnArray.returnId',
                },
              },
              hasRefund: { $ne: [{ $ifNull: ['$return_refund_transactions', []] }, []] },
            },
          },
        ],
        as: 'bill',
      },
    },
    {
      $set: {
        sourceBill: { $arrayElemAt: ['$bill', 0] },
        mobileReviews: { $arrayElemAt: ['$bill.mobileReviews', 0] },
        billNumber: { $arrayElemAt: ['$bill.sales_id', 0] },
        remainingItems: { $arrayElemAt: ['$bill.items', 0] },
        returnIds: { $arrayElemAt: ['$bill.returnIds', 0] },
        hasRefund: { $arrayElemAt: ['$bill.hasRefund', 0] },
      },
    },
  ];
  if (query.trim()) {
    const literal = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = { $regex: literal, $options: 'i' };
    pipeline.push(
      {
        $match: {
          $or: [
            { 'sale.receipt': match },
            { 'sale.cart.customer.name': match },
            { billNumber: match },
            // The original receipt shows this reference even after a lost exchange reply.
            { exchangeReturn: { $regex: '^' + literal + '$', $options: 'i' } },
          ],
        },
      },
      { $limit: 51 }
    );
  }
  pipeline.push({
    $project: {
      sale: 1,
      timeZone: 1,
      hasRefund: 1,
      'ack.payment': 1,
      state: 1,
      policyReview: 1,
      drawer: 1,
      mobileReviews: 1,
      sourceBill: 1,
      serverId: 1,
      seller: 1,
      exchangeFor: 1,
      exchangeReturn: 1,
      lines: 1,
      created: 1,
      billNumber: 1,
      returnIds: 1,
      remainingItems: 1,
    },
  });
  const rows = await req.db.collection('mobile_sales').aggregate(pipeline).toArray();
  const page = rows.slice(0, 50);
  const unresolvedCash = new Set();
  const canReturn = (row) =>
    !unresolvedCash.has(row._id) &&
    require('./mobile-returns').ownsPayment(req, c, row) &&
    require('./mobile-returns').billAvailable(row.sourceBill) &&
    require('./mobile-cash-recovery').consistentCashSource(row, row.sourceBill) &&
    (row.sale.payment.method === 'cash' ||
      (row.sale.payment.method === 'multiple' &&
        req.query?.cashRows === '1' &&
        require('./mobile-digital-refunds').cashOnly(row.sale.payment)) ||
      (req.query?.digital === '1' &&
        ['upi', 'split'].includes(row.sale.payment.method) &&
        require('./mobile-digital-refunds').refundable(row.sale.payment) &&
        row.sale.payment.gatewayId === c.config.gateway?.id));
  const cashBaskets = new Map(
    page
      .filter(
        (row) =>
          row.sale.payment.method === 'multiple' &&
          require('./mobile-returns').eligible(req.user, c.branch) &&
          canReturn(row)
      )
      .map((row) => [row._id, row])
  );
  // A split made entirely of cash uses the multiple-payment bill shape.
  // Check the whole page together, including clients without digital refunds.
  if (cashBaskets.size) {
    const completed = await req.db
      .collection('mobile_return_reviews')
      .find(
        {
          license: c.license,
          branchId: c.branchId,
          userId: c.userId,
          device: req.handsetDevice,
          journal: { $in: [...cashBaskets.keys()] },
          state: 'complete',
          transfer: null,
        },
        { projection: { journal: 1 } }
      )
      .toArray();
    for (const review of completed) {
      const row = cashBaskets.get(review.journal);
      if (row && !row.mobileReviews?.includes(String(review._id))) {
        row.refundReviewRequired = true;
        unresolvedCash.add(row._id);
      }
    }
  }
  // Only show settled amounts when every posting agrees with the original tender.
  // A restored bill may have lost all its postings. Check the handset reviews
  // even when the bill itself no longer reports a return.
  const digitalRows = page.filter(
    (row) => req.query?.digital === '1' && ['upi', 'split'].includes(row.sale.payment.method)
  );
  const refunds =
    req.query?.digital === '1'
      ? await req.db
          .collection('mobile_return_reviews')
          .find(
            {
              license: c.license,
              branchId: c.branchId,
              userId: c.userId,
              device: req.handsetDevice,
              journal: { $in: page.map((r) => r._id) },
              $or: [
                { state: { $in: ['settling', 'exchanging'] } },
                {
                  journal: { $in: digitalRows.map((row) => row._id) },
                  state: { $in: ['complete', 'processing'] },
                },
                {
                  state: 'processing',
                  _id: {
                    $in: page
                      .flatMap((r) => r.mobileReviews || [])
                      .filter((v) => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v))
                      .map(oid),
                  },
                },
              ],
            },
            {
              projection: {
                state: 1,
                outcome: 1,
                journal: 1,
                recovery: 1,
                amount: 1,
                transfer: 1,
                refundId: 1,
              },
            }
          )
          .toArray()
      : [];
  // A processing result is not a verified posting. Keep only its retry plan
  // until the recovery path has checked the receipt and the original review.
  const pending = new Map();
  for (const r of refunds) {
    if (r.state === 'complete') continue;
    if (r.state === 'processing' && Object.hasOwn(r, 'outcome')) {
      unresolvedCash.add(r.journal);
      continue;
    }
    const plan = r.outcome || r.recovery;
    if (!plan) continue;
    // Only expose the handset retry contract. Posting IDs belong to confirmed results.
    const { review, amount, cash, digital, replacement, status, providerFailed } = plan;
    pending.set(r.journal, {
      review,
      amount,
      cash,
      digital,
      ...(replacement ? { replacement } : {}),
      ...(status === 'pending' || status === 'review' ? { status } : {}),
      ...(providerFailed === true ? { providerFailed } : {}),
    });
  }
  if (digitalRows.length) {
    const scope = { license: c.license, branchId: c.branchId, userId: c.userId };
    for (const row of digitalRows) {
      const related = refunds.filter((review) => review.journal === row._id);
      if (!related.length && !row.hasRefund && !row.returnIds?.length && !pending.has(row._id))
        continue;
      const prior = related
        .filter((review) => review.state === 'complete')
        .map((review) => ({ ...review, ...scope }));
      const active = related.filter((review) => review.state !== 'complete');
      const history =
        canReturn(row) &&
        require('./mobile-returns').eligible(req.user, c.branch) &&
        active.length <= 1 &&
        (await require('./mobile-digital-refunds').receiptHistory(
          req,
          { ...row, ...scope },
          prior,
          active[0] && { ...active[0], ...scope }
        ));
      if (!history) {
        pending.delete(row._id);
        unresolvedCash.add(row._id);
        row.refundReviewRequired = true;
        continue;
      }
      if (history.processed.length) row.processedRefunds = history.processed;
      if (history.allocations.length) row.cashReturnAllocations = history.allocations;
    }
  }
  const historical = await pendingCashReviews(req, c, page);
  // Older clients cannot validate a processing result. Leave them read-only.
  if (req.query?.cashRecovery !== '1') {
    for (const journal of unresolvedCash) historical.delete(journal);
  }
  if (req.query?.cashRecovery === '1') {
    // The modern recovery plan and the original claim can describe the
    // same posted refund. A different pending operation must never inherit it.
    const candidates = page.filter((row) => {
      if (row.refundReviewRequired) {
        pending.delete(row._id);
        unresolvedCash.add(row._id);
        // A warning blocks actions, but verified completed records remain readable.
        return !historical.has(row._id) && !!row.cashHistory?.length;
      }
      const plan = pending.get(row._id);
      const claim = historical.get(row._id);
      return (
        !plan ||
        (claim &&
          !plan.replacement &&
          plan.digital === 0 &&
          plan.review === claim.review &&
          plan.amount === claim.amount &&
          plan.cash === claim.amount)
      );
    });
    await require('./mobile-cash-recovery').offerRecovery(req, c, candidates, historical);
    for (const row of page) {
      // A locked or corrected bill can retain unverified cash transactions.
      if (
        !row.recordedCash?.length &&
        !row.recordedExchanges?.length &&
        row.cashHistory?.some((r) => completedCashReview(row, r))
      )
        row.refundReviewRequired = true;
      if (!row.refundReviewRequired) continue;
      pending.delete(row._id);
      unresolvedCash.add(row._id);
    }
    // A receipt join alone cannot prove a prior mobile cash return. Never
    // restore its action or remaining quantities after a failed review match.
    for (const row of page) {
      if (row.sale.payment.method !== 'cash' || !row.mobileReviews?.length) continue;
      const verified = new Set(row.recordedIds || []);
      if ((row.returnIds || []).some((ref) => !verified.has(String(ref)))) {
        unresolvedCash.add(row._id);
      }
    }
  }
  for (const [journal, value] of historical) {
    if (!pending.has(journal)) pending.set(journal, value);
  }
  return {
    shopId: c.shopId,
    branchId: id(c.branchId),
    staffId: id(c.userId),
    receipts: page.map((row) => ({
      id: row.sale.id,
      ...(row.exchangeReturn
        ? { exchangeFor: row.exchangeFor, exchangeReturn: row.exchangeReturn }
        : {}),
      ...(row.recoveryIds
        ? { returnJournal: row._id, returnIds: row.recoveryIds, canExchange: false }
        : {}),
      ...(row.cashStatus ? { cashStatus: row.cashStatus } : {}),
      ...(row.refundReviewRequired ? { refundReviewRequired: true } : {}),
      ...(row.recordedCash ? { recordedCash: row.recordedCash } : {}),
      ...(row.recordedExchanges ? { recordedExchanges: row.recordedExchanges } : {}),
      ...(row.processedRefunds ? { processedRefunds: row.processedRefunds } : {}),
      ...(row.cashReturnAllocations ? { cashReturnAllocations: row.cashReturnAllocations } : {}),
      ...(row.recordedIds ? { returnIds: row.recordedIds } : {}),
      ...(pending.has(row._id) ? { pendingRefund: pending.get(row._id) } : {}),
      ...(!pending.has(row._id) &&
      canReturn(row) &&
      require('./mobile-returns').eligible(req.user, c.branch)
        ? {
            canExchange: (row.remainingItems || []).some(
              (line) => Number.isSafeInteger(line.item_quantity) && line.item_quantity > 0
            ),
            canMarkDamaged: require('./mobile-returns').mayMarkDamaged(req.user),
            returnJournal: row._id,
            returnIds: (row.returnIds || []).map(String),
          }
        : {}),
      receipt: row.sale.receipt,
      ...(row.billNumber ? { billNumber: row.billNumber } : {}),
      createdAt: row.sale.createdAt,
      ...(row.timeZone ? { timeZone: row.timeZone } : {}),
      total: row.sale.total,
      tax: row.sale.tax,
      currency: row.sale.currency,
      customer: row.sale.cart.customer?.name || '',
      ...(row.sale.cart.details?.receiptNote
        ? { receiptNote: row.sale.cart.details.receiptNote }
        : {}),
      ...(row.seller?.id ? { salesperson: { id: row.seller.id, name: row.seller.name } } : {}),
      method: row.sale.payment.method,
      ...(row.sale.payment.status === 'verified'
        ? { verifiedUpi: row.sale.payment.reference }
        : {}),
      ...(row.sale.payment.method === 'multiple'
        ? {
            ...(req.query?.cashRows === '1' && canReturn(row) ? { cashRows: true } : {}),
            tenders: row.sale.payment.rows.map(({ label, applied, change }) => ({
              label,
              applied,
              change,
            })),
          }
        : {}),
      ...(row.sale.payment.method === 'split'
        ? { cashAmount: row.sale.payment.cashAmount, upiAmount: row.sale.payment.upiAmount }
        : {}),
      ...(row.sale.payment.method === 'cash'
        ? { received: row.sale.payment.received, change: row.sale.payment.change }
        : {}),
      lines: receiptLines(
        row,
        !pending.has(row._id) &&
          canReturn(row) &&
          require('./mobile-returns').eligible(req.user, c.branch),
        req.query?.quantity === 'fixed3' && row.sale.payment.method === 'cash'
      ),
    })),
    next:
      rows.length > 50
        ? page[page.length - 1].created.toISOString() + '|' + page[page.length - 1]._id
        : null,
  };
}
async function deliveryStatus(req) {
  const c = await context(req);
  if (!req.handsetDevice || !allowed(req.user, 'sales', 'read'))
    fail('Receipt access is required.', 403);
  const ids = req.body?.ids;
  if (
    !Array.isArray(ids) ||
    ids.length > 50 ||
    ids.some((value) => typeof value !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(value))
  )
    fail('Provide up to 50 receipt identities.', 400);
  const capability = await req.db
    .collection('mobile_cloud_capabilities')
    .findOne({ _id: 'delivery:' + id(c.license), protocol: 1 });
  const result = {
    shopId: c.shopId,
    branchId: id(c.branchId),
    staffId: id(c.userId),
    available: Boolean(capability),
    receipts: [],
  };
  if (!capability || !ids.length) return result;
  const receipts = await req.db
    .collection('mobile_sales')
    .find({
      license: c.license,
      branchId: c.branchId,
      userId: c.userId,
      state: 'complete',
      policyReview: { $exists: false },
      _id: {
        $in: ids.map((localId) =>
          hash([id(c.license), id(c.branchId), req.handsetDevice, localId].join(':'))
        ),
      },
    })
    .limit(50)
    .toArray();
  for (const receipt of receipts) {
    const proof = await req.db.collection('mobile_cloud_receipts').findOne({
      _id: 'mobile:' + receipt._id,
      saleId: id(receipt.serverId),
      branchId: id(c.branchId),
      authority: capability.authority,
    });
    if (proof && Number.isFinite(Date.parse(proof.receivedAt)))
      result.receipts.push({
        id: receipt.sale.id,
        serverId: id(receipt.serverId),
        receivedAt: proof.receivedAt,
      });
  }
  return result;
}
module.exports = {
  canConnect,
  deliveryStatus,
  cataloguePage,
  receipts,
  searchCustomers,
  bootstrap,
  ingest,
  finish,
  context,
  settings,
  currency,
  mapItem,
  validateSale,
  allowed,
  hash,
  fail,
  canonical,
};
