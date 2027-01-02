'use strict';
const approvalDeadline = require('./ai-assist-approval-deadline');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const platform = require('./ask-posnic-platform.service');
const { purchaseScope, purchaseProductScope } = require('./purchase-visibility');
const { currentSecret } = require('../db/tenant-context');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const { activeCatalog } = require('./ask-posnic-catalog');
const audience = 'posnic-assist-delivery';
const secret = () =>
  currentSecret('SESSION_SECRET', process.env.ASK_POSNIC_ACTION_SECRET || undefined);
const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};

function guidance(text, community, user, features) {
  const question = text.trim();
  const receipt = question
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:how (?:to|(?:do|can|should) (?:i|we))|can (?:i|we)|where (?:do|can) (?:i|we)) /,
      ''
    );
  if (
    /^(?:how|where|can) /i.test(question) &&
    /^(?:(?:receive|get|accept) (?:only )?(?:a )?(?:part|portion|some) of (?:an? |the |my |our )?(?:purchase(?: order)?|po)(?: delivered)?|partially receive (?:an? |the |my |our )?(?:purchase(?: order)?|po)|(?:record|enter|receive) (?:a )?partial (?:delivery|receipt|shipment)(?: (?:for|against|on) (?:an? |the |my |our )?(?:purchase(?: order)?|po))?)$/.test(
      receipt
    )
  )
    return require('./assist-directory').pageDirections(
      question,
      user,
      features,
      'partial purchase receipt'
    );
  const instructions =
    /^(?:how (?:do (?:i|we)|can (?:i|we)|to)|where (?:do i|can i|to)) (?:receive|record|enter|log|accept) (?:part of |some of |only part of )?(?:a |an |my |the )?(?:partial |open )?(?:purchase(?: order)?|goods(?: received)?|delivery|shipment|supplier delivery|stock|items)(?: from (?:a |my |the )?supplier)?[.!?]*$/i.test(
      question
    );
  if (instructions)
    return 'In Purchases, open the order and select Receive.\nEnter only what arrived. Leave the rest open.';
  if (!community) return null;
  if (matches(question))
    return 'In Purchases, open the order and select Receive.\nNo stock changed in chat.';
  const report = require('./ai-assist-outstanding-orders').deliveryQuery(question);
  if (report && !report.followup)
    return 'In Purchases, check Ordered and Partially received.\nOpen an order to see what is still due.';
  return null;
}

function matches(text) {
  return (
    !/\b(?:how|when|did|any|list|show|report|history|return|refund|cancel|pay|cash|card|money|payments?|sales?|yesterday|last week|last month)\b/i.test(
      text
    ) &&
    /\b(?:receive|record|log|book|accept|check in|mark|post|confirm)\b/i.test(text) &&
    /\b(?:goods|delivery|shipment|consignment|stock|supplies|purchase|supplier|vendor|items|products)\b/i.test(
      text
    ) &&
    /\b(?:receive|received|arrived|delivery|shipment|consignment|delivered|check in)\b/i.test(text)
  );
}

function permitted(req, prefs) {
  return (
    req.assistAccess.cloud &&
    prefs.allowed_actions?.includes('purchase_receive') &&
    platform.capabilityAllowed(prefs, 'actions', req.user) &&
    ['item', 'receiving'].every((m) => moduleAccessAllowed(req.user, m, 'read')) &&
    require('../controllers/receivings.controller').checkPermission('receiving', 'write', req.user)
  );
}

async function authorize(req, starting = false) {
  await require('./ai-assist-access').requireMode(req, 'write');
  const prefs = await platform.getPreferences(req);
  if (!permitted(req, prefs))
    fail('Enable receiving deliveries in AI Assist and check item and purchase permissions.', 403);
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db
    .collection('branches')
    .findOne({ _id: branchId, license: licenseId }, { projection: { stock_management: 1 } });
  if (!branch) fail('Check your current outlet.', 409);
  if (branch.stock_management !== true) {
    if (starting) return null;
    fail('Enable stock tracking at this outlet before receiving goods.', 409);
  }
  const filter = {
    ...(await purchaseScope(req.tenantContext)),
    receiving_status: { $in: ['Open', 'Ordered', 'Partial'] },
    closed_short: { $ne: true },
    status: { $nin: ['cancelled', 'draft', 'void'] },
    stock_movement_pending: { $exists: false },
    'items_return.0': { $exists: false },
  };
  const verify = require('./ai-assist-verified-read').beforeWrite(req, prefs);
  // Stock tracking is a branch setting, separate from the module switches.
  // Check it again after loading the purchase and before claiming any movement.
  const verifyAccess = async () => {
    await verify();
    const enabled = await req.db
      .collection('branches')
      .findOne(
        { _id: branchId, license: licenseId, stock_management: true },
        { projection: { _id: 1 } }
      );
    if (!enabled)
      throw Object.assign(new Error('Check outlet stock tracking before receiving.'), {
        statusCode: 409,
        code: 'PURCHASE_MOVEMENT_CONFLICT',
      });
  };
  return { filter, verifyAccess };
}

// Use one definition of purchase identity for review, stock reservation and recovery.
// Payment history can advance independently without changing the goods received.
const purchaseFields = [
  'receiving_id',
  'receiving_number',
  'supplier_id',
  'supplier_name',
  'source_po_id',
  'total_amount',
  'items_total',
  'additional_charges_total',
  'currencyCode',
  'currencyDigits',
  'currencySymbol',
  'currency_code',
  'currency_digits',
  'currency_symbol',
  'invoice_total_mismatch',
  'status',
  'is_deleted',
  'deleted',
  'training',
  'is_training',
  'closed_short',
  'items_return',
];
function approvalFilter(doc) {
  return Object.fromEntries(purchaseFields.map((key) => [key, { $eq: doc[key] ?? null }]));
}
function fingerprint(doc, includeTimestamp = true) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        doc._id,
        ...purchaseFields.map((k) => doc[k]),
        includeTimestamp ? doc.updated_date : null,
        doc.receiving_status,
        doc.items,
      ])
    )
    .digest('hex');
}
function expectedReceipt(doc, selection) {
  const amounts = new Map(selection.map((item) => [item.item_id, Math.round(item.qty * 1000)]));
  const items = doc.items.map((line) => {
    const previous = Math.round(Number(line.qty_received ?? 0) * 1000);
    const delta = amounts.get(String(line.item_id)) || 0;
    return { ...line, qty_received: (previous + delta) / 1000 };
  });
  const complete = items.every((line) => line.qty_received === Number(line.item_quantity));
  return fingerprint({ ...doc, items, receiving_status: complete ? 'Received' : 'Partial' }, false);
}

async function continuation(req, question) {
  if (!req.body.conversation_id) return;
  const match = question
    .trim()
    .match(
      /^(?:(?:only|just|show only|filter by)\s+)?(?:from|supplier|vendor)\s+(.{1,120}?)\s*[.?!]*$/i
    );
  if (
    !match ||
    /^(?:yesterday|today|(?:last|this|next)\s+\w+|\d{4}[-/]\d+|the (?:last|previous) \w+)\b/i.test(
      match[1]
    )
  )
    return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    prior?.intent === 'purchase_receive' &&
    prior.scope?.branch_id === String(req.tenantContext.branchId)
  )
    return match[1];
}

async function fromChat(req, question, supplier) {
  const { filter } = (await authorize(req, true)) || {};
  if (!filter) return require('./ai-assist-setup-guide').guide(req, question, 'inventory');
  const text = supplier || question.match(/\bfrom\s+(.+?)\s*[.?!]*$/i)?.[1].trim();
  if (text && !/^(?:a |the |my )?(?:supplier|vendor)$/i.test(text))
    filter.supplier_name = new RegExp(
      text.replace(/^(?:supplier|vendor)\s+/i, '').replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'),
      'i'
    );
  const docs = await req.db
    .collection('receivings')
    .find(filter)
    .sort({ date: -1, _id: -1 })
    .limit(26)
    .toArray();
  const deliveries = docs.slice(0, 25).map((doc) => ({
    id: String(doc._id),
    signature: fingerprint(doc),
    reference: String(doc.receiving_id || doc._id),
    supplier: String(doc.supplier_name || 'Unknown supplier'),
  }));
  const answer = deliveries.length
    ? 'Choose the open purchase that arrived. Enter only the quantities in this delivery.' +
      (docs.length > 25
        ? ' Showing the latest 25. Include the supplier name to narrow the list.'
        : '')
    : 'No matching open purchase was found here. Open Purchases to record a new delivery or check the supplier.';
  const result = {
    intent: 'purchase_receive',
    answer,
    deliveries,
    link: '#/receivings',
    scope: { branch_id: String(filter.branch_id) },
  };
  const conversation = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  if (conversation) {
    result.conversation_id = conversation;
    // Never replay stale purchase choices or persist their approval signatures.
    await platform.saveMessage(req, conversation, 'assistant', {
      intent: result.intent,
      scope: result.scope,
      link: result.link,
      answer: deliveries.length
        ? 'Delivery review opened. Ask to receive goods again to see current purchases.'
        : answer,
    });
  }
  return result;
}

async function inspect(req, claim) {
  const { filter, verifyAccess } = await authorize(req);
  if (typeof claim.id !== 'string' || !/^[a-f\d]{24}$/i.test(claim.id))
    fail('Select an open purchase.');
  const doc = await req.db
    .collection('receivings')
    .findOne({ ...filter, _id: new ObjectId(claim.id) });
  if (!doc || fingerprint(doc) !== claim.signature)
    fail('This purchase changed. Refresh open deliveries before continuing.', 409);
  const pending = [];
  const seen = new Set();
  for (const line of doc.items || []) {
    const id = String(line.item_id),
      ordered = Number(line.item_quantity),
      got = Number(line.qty_received ?? 0);
    const remaining = Math.round((ordered - got) * 1000);
    if (
      !/^[a-f\d]{24}$/i.test(id) ||
      seen.has(id) ||
      !Number.isSafeInteger(remaining) ||
      remaining < 0 ||
      got < 0 ||
      Math.abs(remaining - (ordered - got) * 1000) > 1e-6
    )
      fail('Check the purchase lines in Purchases before receiving.', 409);
    seen.add(id);
    if (remaining) pending.push({ item_id: id, remaining: remaining / 1000 });
  }
  if (!pending.length || pending.length > 100) fail('Review this delivery in Purchases.', 409);
  const tracked = {
    ...activeCatalog(),
    ...(await purchaseProductScope(req.tenantContext)),
    track_inventory: { $in: [true, 'true'] },
  };
  const products = await req.db
    .collection('items')
    .find(
      { ...tracked, _id: { $in: pending.map((l) => new ObjectId(l.item_id)) } },
      { projection: { name: 1, itemid: 1 } }
    )
    .toArray();
  for (const line of pending) {
    const item = products.find((p) => String(p._id) === line.item_id);
    if (!item) fail('Check active tracked products at this outlet before receiving.', 409);
    line.name = String(item.name);
    line.sku = String(item.itemid || '');
  }
  const productFilters = new Map(
    products.map((item) => [
      String(item._id),
      {
        ...tracked,
        _id: item._id,
        name: { $eq: item.name ?? null },
        itemid: { $eq: item.itemid ?? null },
      },
    ])
  );
  return {
    doc,
    verifyAccess,
    productFilters,
    data: {
      reference: String(doc.receiving_id || doc._id),
      supplier: String(doc.supplier_name || ''),
      pending,
    },
  };
}

async function review(req, res) {
  const { id, signature, lines } = req.body;
  res.set('Cache-Control', 'private, no-store');
  const { doc, data, verifyAccess } = await inspect(req, { id, signature });
  // Both the outstanding quantities and the signed review disclose shop data.
  await verifyAccess();
  if (lines === undefined) return res.json({ type: 'success', data });
  if (!Array.isArray(lines) || !lines.length || lines.length > data.pending.length)
    fail('Enter quantities received.');
  const selected = new Set();
  const items = lines.map((line) => {
    const product = data.pending.find((p) => p.item_id === line?.item_id);
    if (
      !product ||
      selected.has(product.item_id) ||
      typeof line.qty !== 'string' ||
      !/^\d{1,9}(?:\.\d{1,3})?$/.test(line.qty) ||
      Number(line.qty) <= 0 ||
      Number(line.qty) > product.remaining
    )
      fail('Use a positive quantity within the outstanding amount for each item.');
    selected.add(product.item_id);
    return { ...product, qty: Number(line.qty) };
  });
  const token = jwt.sign(
    {
      ...platform.scope(req),
      id,
      signature,
      items,
      expected: expectedReceipt(doc, items),
      jti: crypto.randomUUID(),
    },
    secret(),
    { algorithm: 'HS256', audience, expiresIn: '5m' }
  );
  return res.json({
    type: 'success',
    data: { reference: data.reference, supplier: data.supplier, items, token },
  });
}

function checkedReview(req) {
  let claim;
  try {
    claim = jwt.verify(req.body.token, secret(), { algorithms: ['HS256'], audience });
  } catch {
    fail('Review this delivery again.');
  }
  if (Object.entries(platform.scope(req)).some(([k, v]) => claim[k] !== v))
    fail('Use the original operator and outlet.', 403);
  return claim;
}

// The status lookup never calls receivePartial. A newer delivery supersedes this
// marker, so an old review cannot claim another operation's stock movements.
async function status(req, res) {
  const claim = checkedReview(req);
  const { filter, verifyAccess } = await authorize(req);
  if (!claim.jti) fail('Check this delivery in Purchases.', 409);
  const doc = await req.db.collection('receivings').findOne({
    ...filter,
    _id: new ObjectId(claim.id),
    last_assist_delivery: claim.jti,
    receiving_status: { $in: ['Partial', 'Received'] },
  });
  const unresolved = () =>
    fail('This delivery could not be verified. Check Purchases before trying again.', 409);
  if (!doc || fingerprint(doc, false) !== claim.expected) return unresolved();
  const visible = await req.db.collection('items').countDocuments({
    ...(await purchaseProductScope(req.tenantContext)),
    _id: { $in: claim.items.map((item) => new ObjectId(item.item_id)) },
  });
  if (visible !== claim.items.length) return unresolved();
  const logs = await req.db
    .collection('stocklogs')
    .find(
      {
        license: filter.license,
        branch_id: filter.branch_id,
        assist_delivery: claim.jti,
        ...(doc.last_delivery_claim ? { delivery_claim: doc.last_delivery_claim } : {}),
      },
      {
        projection: {
          process: 1,
          action: 1,
          reference: 1,
          changed_by_userid: 1,
          view_item_id: 1,
          item_quantity: 1,
          count: 1,
          opening_balance: 1,
          closing_balance: 1,
        },
      }
    )
    .limit(claim.items.length + 1)
    .toArray();
  if (
    logs.length !== claim.items.length ||
    !claim.items.every((item) => {
      const log = logs.find((row) => String(row.view_item_id) === item.item_id);
      const line = doc.items.find((row) => String(row.item_id) === item.item_id);
      return (
        log &&
        line &&
        log.process === 'Receive Purchase' &&
        log.action === 'Add' &&
        String(log.changed_by_userid) === claim.user_id &&
        log.reference === doc.receiving_id &&
        log.item_quantity === log.count &&
        Number.isFinite(log.count) &&
        Math.abs(log.count - item.qty) < 1e-9 &&
        Number.isFinite(log.opening_balance) &&
        Number.isFinite(log.closing_balance) &&
        Math.abs(log.closing_balance - log.opening_balance - item.qty) < 1e-9 &&
        Math.abs(
          Number(line.item_quantity) - Number(line.qty_received) - item.remaining + item.qty
        ) < 1e-9
      );
    })
  )
    return unresolved();
  await verifyAccess();
  if (!approvalDeadline.current(claim)) return unresolved();
  return res.json({
    type: 'success',
    data: { receiving_status: doc.receiving_status, verified: true },
  });
}

async function confirm(req, res) {
  const claim = checkedReview(req);
  const { doc, data, verifyAccess, productFilters } = await inspect(req, claim);
  if (!claim.jti || expectedReceipt(doc, claim.items) !== claim.expected)
    fail('Review this delivery again.', 409);
  if (
    !claim.items.every((i) =>
      data.pending.some((p) => p.item_id === i.item_id && p.name === i.name && p.sku === i.sku)
    )
  )
    fail('Product details changed. Review this delivery again.', 409);
  req.params.id = claim.id;
  req.assistDelivery = {
    verifyAccess,
    productFilters,
    verify: fingerprint,
    approvalFilter: (receipt) => ({
      ...approvalFilter(receipt),
      ...approvalDeadline.filter(claim),
    }),
    signature: claim.signature,
    eventId: claim.jti,
  };
  req.body = { lines: claim.items.map(({ item_id, qty }) => ({ item_id, qty })) };
  return require('../controllers/receivings.controller').receive(req, res);
}
module.exports = { guidance, matches, continuation, permitted, fromChat, review, confirm, status };
