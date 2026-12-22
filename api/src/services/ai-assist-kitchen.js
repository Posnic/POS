'use strict';

const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const Base = require('../models/base.model');
const catalog = require('./ai-assist-catalog');
const access = require('./ai-assist-access');
const platform = require('./ask-posnic-platform.service');
const verifiedRead = require('./ai-assist-verified-read');
const drafts = require('./ask-posnic-sale-draft.service');
const ordering = require('../utils/online-ordering');
const { chatLines, spokenNumber, startsWithQuantity } = require('./ai-assist-order-lines');

async function authorize(req, write) {
  if (!req.assistAccess.cloud || !req.assistAccess.restaurant)
    catalog.fail('Choose a Cloud restaurant outlet.', 403);
  if (!require('./ai-assist-workflows').canOpenKot(req.user))
    catalog.fail('Your role cannot review restaurant orders.', 403);
  if (write) {
    await access.requireMode(req, 'write');
    catalog.right(req, 'sales', 'write');
  }
  const prefs = await platform.getPreferences(req);
  if (
    !platform.capabilityAllowed(prefs, 'actions', req.user) ||
    !prefs.allowed_actions.includes('sale_draft')
  )
    catalog.fail('Kitchen actions are disabled for this operator.', 403);
  return prefs;
}
async function destinations(req, res) {
  await authorize(req, false);
  const db = await Base.getDb();
  const tables = await db
    .collection('tableorder')
    .find(catalog.outlet(req), { projection: { tableorder_value: 1 } })
    .sort({ tableorder_value: 1, _id: 1 })
    .toArray();
  return res.json({
    type: 'success',
    data: {
      tables: tables
        .filter((t) => String(t.tableorder_value ?? '').trim())
        .map((t) => ({ id: String(t._id), name: String(t.tableorder_value) })),
    },
  });
}
async function snapshot(req, destination, linesText) {
  const db = await Base.getDb(),
    scope = catalog.outlet(req);
  const branch = await db
    .collection('branches')
    .findOne(
      { _id: scope.branch_id, license: scope.license },
      { projection: { online_ordering: 1, time_zone: 1 } }
    );
  const channel = ordering.channelState(ordering.storefront(branch), {
    timeZone: branch?.time_zone,
  });
  if (!channel.accepting)
    catalog.fail(
      channel.message +
        ' Use the POS kitchen ticket, or check Settings → Online Ordering for handset ordering.'
    );
  let table = 'TA';
  if (destination !== 'takeaway') {
    if (typeof destination !== 'string' || !/^[a-f\d]{24}$/i.test(destination))
      catalog.fail('Choose a table or takeaway.');
    const row = await db
      .collection('tableorder')
      .findOne(
        { ...scope, _id: new ObjectId(destination) },
        { projection: { tableorder_value: 1 } }
      );
    if (!row || !String(row.tableorder_value ?? '').trim())
      catalog.fail('This table is unavailable at the current outlet.');
    table = String(row.tableorder_value);
  }
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  let order;
  try {
    order = await drafts.prepare(model, { lines_text: linesText }, true, 'tableside', { branch });
  } catch (error) {
    catalog.fail(error.message);
  }
  const ids = order.lines.map((l) => new ObjectId(l.item_id));
  const options = await db.collection('items').findOne(
    {
      ...model.getContextMatch({ _id: { $in: ids } }),
      'modifier_group_ids.0': { $exists: true },
    },
    { projection: { name: 1 } }
  );
  if (options)
    catalog.fail('Choose the modifiers for ' + options.name + ' in the POS kitchen ticket.');
  return { destination, table, lines: order.lines };
}
async function prepareReview(req, destination, linesText, verify) {
  const order = await snapshot(req, destination, linesText);
  const reviews = (await Base.getDb()).collection('assist_kitchen_reviews');
  await reviews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await verify();
  const inserted = await reviews.insertOne({
    session: access.session(req),
    linesText,
    order,
    expires: new Date(Date.now() + 15 * 60000),
  });
  return {
    review: String(inserted.insertedId),
    destination: order.destination,
    table: order.table,
    lines: order.lines.map(({ item_name, qty }) => ({ item_name, qty })),
  };
}
async function preview(req, res) {
  const verify = verifiedRead.beforeWrite(req, await authorize(req, true));
  res.json({
    type: 'success',
    data: await prepareReview(req, req.body?.destination, req.body?.lines_text, verify),
  });
}
async function configuredTable(req, label) {
  const tables = (await Base.getDb()).collection('tableorder');
  const literal = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = [{ tableorder_value: { $regex: '^' + literal + '$', $options: 'i' } }];
  if (String(Number(label)) === label) names.push({ tableorder_value: Number(label) });
  const find = (filter) =>
    tables
      .find({ ...catalog.outlet(req), ...filter }, { projection: { tableorder_value: 1 } })
      .limit(2)
      .toArray();
  let matches = await find({ $or: names });
  const number = spokenNumber(label);
  if (!matches.length && number !== undefined)
    matches = await find({ tableorder_value: { $in: [number, String(number)] } });
  if (matches.length > 1) catalog.fail('Choose an exact, unique table name from this outlet.');
  return matches[0];
}
async function fromChat(req, question) {
  if (!req.assistAccess.restaurant) return null;
  const order = question
    .trim()
    .match(
      /^(?:(?:please|can you|could you|would you)\s+)*(?:send|order|add)\s+([\s\S]+?)(?:\s+to\s+(?:the\s+)?kitchen)?\s+(?:to|for)\s+(?:table\s+([\p{L}\p{M}\p{N}_-]+(?: [\p{L}\p{M}\p{N}_-]+)*)|take[ -]?away)[.!?]?$/iu
    );
  if (!order || !startsWithQuantity(order[1])) return null;
  let answer, offer, review;
  if (req.assistAccess.cloud) {
    const readOnly = (await access.get(req)) === 'read';
    const prefs = await authorize(req, !readOnly);
    const verify = readOnly ? verifiedRead.begin(req, prefs) : verifiedRead.beforeWrite(req, prefs);
    let destination = 'takeaway';
    if (order[2]) {
      const table = await configuredTable(req, order[2]);
      if (!table) catalog.fail('Choose an exact, unique table name from this outlet.');
      destination = String(table._id);
    }
    const lines = await chatLines(req, order[1], { forSale: true, channel: 'tableside' });
    const prepared = readOnly
      ? await snapshot(req, destination, lines)
      : await prepareReview(req, destination, lines, verify);
    if (readOnly) await verify();
    review = prepared.review;
    const target = destination === 'takeaway' ? 'takeaway' : 'table ' + prepared.table;
    const dishes = prepared.lines.map((l) => l.qty + ' × ' + l.item_name).join('\n');
    answer = readOnly
      ? 'Kitchen order preview for ' +
        target +
        '\n' +
        dishes +
        '\nRead only is on. Sending requires Sales Write and Ask before changes or Full access.'
      : 'Send this kitchen ticket for ' + target + '?\n' + dishes + '\nPayment is collected later.';
  } else {
    offer = { community: 'signup', expired: 'renew' }[req.assistAccess.state];
    answer =
      'To send the order manually, open KOT, choose the table or takeaway, add the dishes and send the ticket. Sending it from chat requires Posnic Cloud.';
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const intent = req.assistAccess.cloud
    ? review
      ? 'kitchen_action'
      : 'kitchen_preview_action'
    : 'help';
  const data = { conversation_id, answer, intent, ...(offer ? { cloud_offer: offer } : {}) };
  await platform.saveMessage(
    req,
    conversation_id,
    'assistant',
    review ? { ...data, checkoutKey: 'assist-kot-' + review } : data
  );
  return { ...data, ...(review ? { kitchen_review: review } : {}) };
}
async function confirm(req, res) {
  const verify = verifiedRead.beforeWrite(req, await authorize(req, true));
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) catalog.fail('Invalid kitchen review.');
  const db = await Base.getDb(),
    review = await db.collection('assist_kitchen_reviews').findOne({
      _id: new ObjectId(req.params.id),
      session: access.session(req),
      expires: { $gt: new Date() },
    });
  if (!review) catalog.fail('Review the kitchen ticket again.', 403);
  const key = 'assist-kot-' + req.params.id;
  const saved = await db
    .collection('sales')
    .findOne(
      { ...catalog.outlet(req), idempotency_key: key },
      { projection: { sales_id: 1, table_number: 1, date: 1 } }
    );
  if (saved) {
    const window = await require('./ai-assist-recorded-sales').recoveryWindow(req, db, [
      saved.date,
    ]);
    if (!window.allowed)
      catalog.fail(
        'Ticket access changed. Ask a manager to check the order before sending it again.',
        403
      );
    await verify();
    return res.json({
      type: 'success',
      data: {
        sale_id: String(saved._id),
        sales_id: saved.sales_id,
        table_number: saved.table_number,
      },
    });
  }
  const order = await snapshot(req, review.order.destination, review.linesText);
  if (!isDeepStrictEqual(order, review.order))
    catalog.fail('The table or menu changed. Review the order again.');
  const dine = order.destination === 'takeaway' ? 'Take away' : 'Dine-in';
  req.body = {
    branch: String(req.tenantContext.branchId),
    idempotencyKey: key,
    sale_method: 'Table-Order',
    kiosk_table_no: order.table,
    kiosk_table_id: order.destination === 'takeaway' ? '' : order.destination,
    order: dine,
    dine_type: dine,
    items: order.lines.map((l) => ({ item_id: l.item_id, item_quantity: l.qty })),
  };
  await verify();
  return require('../controllers/sales.controller').qrOrder(req, res);
}
module.exports = { authorize, destinations, preview, confirm, fromChat, configuredTable };
