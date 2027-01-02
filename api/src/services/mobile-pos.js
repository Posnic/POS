'use strict';
const inventoryEnabled = require('../utils/mobile-inventory-policy');

// Mobile writes have a durable intent before any effects. Each effect has its
// own stable identity, so a lost response or process restart can resume safely
// on standalone MongoDB as well as a replica set.
const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { computeLineTax } = require('./tax-engine');
const id = (v) => String(v || '');
const oid = (v) => new ObjectId(id(v));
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
function currency(branch) {
  const code = require('./branch-payments').configuredCurrency(branch) || 'INR';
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
  config.paymentMethods = (await require('./payment-methods').read(req.db, branch)).map((m) =>
    m.toLowerCase()
  );
  // Mobile supports manual UPI only with a current Indian INR receiving account.
  config.countryCode = require('../utils/branch-country')(branch);
  config.upiAccounts =
    config.upiAvailable &&
    config.paymentMethods.includes('upi') &&
    Array.isArray(config.upiAccounts)
      ? config.upiAccounts.filter((a) => a?.active === true && a.verification === 'manual')
      : [];
  if (!config.upiAccounts.some((a) => a.id === config.defaultUpiAccountId))
    config.defaultUpiAccountId = config.upiAccounts[0]?.id || '';
  if (!config.upiAccounts.length)
    config.paymentMethods = config.paymentMethods.filter((method) => method !== 'upi');
  if (requireEnabled && !config.enabled)
    fail('Enable Mobile POS in Settings → Features on the desktop.', 403);
  return {
    branch,
    config,
    license: oid(t.licenseId),
    branchId: oid(t.branchId),
    userId: oid(req.user._id),
    shopId: hash(id(t.licenseId)).slice(0, 24),
  };
}
// The handset sells one integer minor-unit price. Preserve the desktop rule and
// its original inputs on the server grant so offline replay can book the discount.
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
        row.modifier_group_ids?.length ||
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
  const itemMapper = (row) => mapItem(row, { decimal: req.query?.quantity === 'fixed3' });
  const manifest = paged ? await catalogue.prepare(req.db, c, itemMapper) : null;
  const rows = paged
    ? []
    : await req.db
        .collection('items')
        .find({ branch_id: c.branchId, license: c.license, is_deleted: { $ne: true } })
        .sort({ _id: 1 })
        .toArray();
  const items = rows.map(itemMapper);
  const version = hash(
    canonical({
      items: manifest ? manifest.digest : items,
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
    currency: currency(c.branch),
    staffId: id(c.userId),
    countryCode: c.config.countryCode,
    staffName: req.user.username || req.user.name || '',
    snapshotVersion: key,
    offlineUntil: until.toISOString(),
    historyPolicy: { days: c.config.historyDays, maxReceipts: c.config.historyMaxReceipts },
    receiptProfile: await require('./mobile-receipt-design').profile(c.branch),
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
      priceOverride: false,
      manualUpi: c.config.paymentMethods.includes('upi') && c.config.upiAccounts.length > 0,
    },
    paymentMethods: c.config.paymentMethods,
    upiAccounts: c.config.upiAccounts,
    defaultUpiAccountId: c.config.defaultUpiAccountId || undefined,
    capabilities: {
      tillProof: true,
      inventory: inventoryEnabled(c.branch) && allowed(req.user, 'item', 'read'),
      saleSync: true,
      devicePairing: true,
      tillPrint: true,
      printStatus: true,
      cloudDelivery: Boolean(cloudDelivery),
      terminal: false,
    },
  };
  await req.db.collection('mobile_grants').updateOne(
    { _id: key },
    {
      $set: { until, shop },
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
function validateSale(sale, grant, c, grants = new Map()) {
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
  const lines = sale.cart.lines.map((line) => {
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
    if (
      line.itemId &&
      (!item ||
        !item.active ||
        item.requiresConfiguration ||
        item.price !== line.price ||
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
      quantityScale === 1000
        ? require('./mobile-amounts').lineAmounts({ ...line, quantityScale })
        : null;
    const part = fixed ? fixed.tax : minor(result.tax),
      amount = fixed ? fixed.amount : line.price * line.quantity + (line.taxInclusive ? 0 : part);
    if (!Number.isSafeInteger(amount)) fail('Sale amount is too large.');
    total += amount;
    tax += part;
    return {
      ...line,
      name: item?.name || line.name.trim(),
      unit: item?.unit || 'qty',
      amount,
      taxAmount: part,
      catalogueDiscount: item?.catalogueDiscount || null,
      facts: lineGrant.facts?.[line.itemId] || {},
    };
  });
  if (total <= 0 || total > 99999999999 || total !== sale.total || tax !== sale.tax)
    fail('Sale totals do not match.', 409);
  const p = sale.payment;
  if (grant.shop.paymentMethods && !grant.shop.paymentMethods.includes(p?.method))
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
  } else if (p?.method === 'upi') {
    if (grant.shop.permissions.manualUpi !== true) fail('UPI confirmation is not permitted.', 403);
    if (
      sale.currency !== 'INR' ||
      !c.config.upiAccounts.some((a) => a.id === p.account?.id && a.vpa === p.account?.vpa)
    )
      fail('Check the current UPI account and branch before syncing this payment.', 403);
    const account = grant.shop.upiAccounts.find(
      (a) =>
        a.id === p.account?.id &&
        a.vpa === p.account?.vpa &&
        a.active &&
        a.verification === 'manual'
    );
    if (!account || p.status !== 'staff-confirmed') fail('UPI account or confirmation is invalid.');
  } else fail('Unsupported payment method.');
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
  const key = hash([id(c.license), id(c.branchId), req.handsetDevice, localId].join(':'));
  const immutable = { ...sale };
  delete immutable.sync;
  delete immutable.serverId;
  delete immutable.cloudReceivedAt;
  const digest = hash(canonical(immutable));
  const journal = req.db.collection('mobile_sales');
  let intent = await journal.findOne({ _id: key });
  if (intent && id(intent.userId) !== id(c.userId))
    fail('Sale belongs to another staff member.', 403);
  if (intent && intent.digest !== digest)
    fail('This sale identity was already used for different data.', 409);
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
  if (!intent) {
    if (
      Array.isArray(sale.cart?.lines) &&
      sale.cart.lines.some((line) => !line.itemId) &&
      (!c.config.quickSale || !allowed(req.user, 'pos', 'quick_sale'))
    )
      fail('Quick sales are not permitted for this user.', 403);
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
    const lines = validateSale(sale, grant, c, new Map(hydrated.map((g) => [g._id, g])));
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
      // Replay uses the handset request. Refund recovery checks the saved
      // sale after the branch refreshed the selected customer's details.
      ...(selectedCustomer ? { selectedCustomer } : {}),
      ...(selectedCustomer && immutable.payment.method === 'cash'
        ? { savedCashDigest: hash(canonical([digest, immutable])) }
        : {}),
      lines,
      serverId,
      ack,
      state: 'pending',
      created: new Date(),
      userName: req.user.username || req.user.name || '',
      license: c.license,
      branchId: c.branchId,
      userId: c.userId,
    };
    try {
      await journal.insertOne(intent);
    } catch (e) {
      if (e.code !== 11000) throw e;
      intent = await journal.findOne({ _id: key });
      if (!intent || intent.digest !== digest || id(intent.userId) !== id(c.userId))
        fail('Sale identity conflict.', 409);
      if (Object.hasOwn(intent, 'policyReview')) fail('Check this payment at the till.', 409);
      if (intent.state === 'complete') return intent.ack;
    }
  }
  await finish(req.db, intent, c, dependencies);
  return intent.ack;
}
async function finish(db, intent, c, deps = {}) {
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
      item: line.itemId
        ? oid(line.itemId)
        : new ObjectId(hash(intent._id + ':' + line.id).slice(0, 24)),
      name: line.name,
      quantity: line.quantity,
      unit_price: line.price / 100,
      total: line.amount / 100,
      item_id: line.itemId || '',
      item_name: line.name,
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
          (sum, line) => sum + (line.catalogueDiscount?.unitDiscount || 0) * line.quantity,
          0
        )
      ) / 100;
    const amount = sale.total / 100,
      tax = sale.tax / 100,
      at = new Date(sale.createdAt);
    const number = await repository.generateSalesIdForBranch(c.branchId);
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
        sale.payment.method === 'upi'
          ? 'Staff-confirmed UPI: ' +
            sale.payment.account.vpa +
            ' ' +
            String(sale.payment.reference || '').slice(0, 100)
          : sale.payment.method === 'card'
            ? 'Staff-confirmed Card: ' + String(sale.payment.reference || '').slice(0, 100)
            : '',
      sales_description: 'Mobile POS ' + sale.receipt,
      printing_address: c.branch.printing_address || '',
    });
    try {
      await doc.save();
    } catch (e) {
      if (e.code !== 11000 || !(await Sale.findById(intent.serverId).lean())) throw e;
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
          [marker]: { opening, closing: { $subtract: [opening, quantity] } },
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
        date: new Date(sale.createdAt),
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
  // The register clears this marker only after the refund effects settle.
  // A restored shop may have the bill but no matching handset review.
  if (req.query.cashRecovery === '1') {
    page = page.filter((row) => {
      if (row.sale.payment.method !== 'cash' || !row.unfinishedRefund) return true;
      row.refundReviewRequired = true;
      return false;
    });
  }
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
          cashReview: 1,
          digest: 1,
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
      !cashPlanMatches(claim, row)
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
              _id: 0,
              sales_id: 1,
              hasRefund: { $ne: [{ $ifNull: ['$return_refund_transactions', []] }, []] },
              unfinishedRefund: {
                $ne: [{ $type: '$refund_reconciliation_pending' }, 'missing'],
              },
            },
          },
        ],
        as: 'bill',
      },
    },
    {
      $set: {
        billNumber: { $arrayElemAt: ['$bill.sales_id', 0] },
        hasRefund: { $arrayElemAt: ['$bill.hasRefund', 0] },
        unfinishedRefund: { $arrayElemAt: ['$bill.unfinishedRefund', 0] },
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
          ],
        },
      },
      { $limit: 51 }
    );
  }
  pipeline.push({
    $project: {
      sale: 1,
      lines: 1,
      created: 1,
      billNumber: 1,
      hasRefund: 1,
      unfinishedRefund: 1,
      digest: 1,
      savedCashDigest: 1,
      cashDecision: 1,
      serverId: 1,
      state: 1,
      policyReview: 1,
      drawer: 1,
    },
  });
  const rows = await req.db.collection('mobile_sales').aggregate(pipeline).toArray();
  const page = rows.slice(0, 50);
  const pending = await pendingCashReviews(req, c, page);
  if (
    req.query?.cashRecovery === '1' &&
    (pending.size || page.some((row) => row.cashHistory?.length))
  ) {
    await require('./mobile-cash-recovery').offerRecovery(req, c, page, pending);
    // A locked or corrected bill can still have transactions, even when
    // none can currently prove a cash handover. Only surface the warning.
    for (const row of page) {
      if (!row.recordedCash?.length && row.cashHistory?.some((r) => completedCashReview(row, r)))
        row.refundReviewRequired = true;
    }
  }
  return {
    shopId: c.shopId,
    branchId: id(c.branchId),
    staffId: id(c.userId),
    receipts: page.map((row) => ({
      id: row.sale.id,
      ...(row.returnIds
        ? { returnJournal: row._id, returnIds: row.returnIds, canExchange: false }
        : {}),
      ...(row.cashStatus ? { cashStatus: row.cashStatus } : {}),
      ...(row.refundReviewRequired ? { refundReviewRequired: true } : {}),
      ...(row.recordedCash ? { recordedCash: row.recordedCash } : {}),
      ...(row.recordedIds ? { returnIds: row.recordedIds } : {}),
      ...(pending.has(row._id) ? { pendingRefund: pending.get(row._id) } : {}),
      receipt: row.sale.receipt,
      ...(typeof row.billNumber === 'string' && row.billNumber
        ? { billNumber: row.billNumber }
        : {}),
      createdAt: row.sale.createdAt,
      total: row.sale.total,
      tax: row.sale.tax,
      currency: row.sale.currency,
      customer: row.sale.cart.customer?.name || '',
      method: row.sale.payment.method,
      ...(row.sale.payment.method === 'cash'
        ? { received: row.sale.payment.received, change: row.sale.payment.change }
        : {}),
      lines: (row.lines || row.sale.cart.lines).map((line) => ({
        name: line.name,
        quantity: line.quantity,
        price: line.price,
        ...(Number.isSafeInteger(line.amount) ? { amount: line.amount } : {}),
        ...(line.unit ? { unit: line.unit } : {}),
      })),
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
