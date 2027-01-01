'use strict';
const { ObjectId } = require('mongodb');
const moment = require('moment-timezone');
const {
  businessDate,
  saleContribution,
  minorUnits,
  assertSaleCurrency,
} = require('./business-metrics');
const { summarizeInsights, saleProjection, validDate } = require('./business-insights');
const {
  channelOf,
  channelFilter,
  normalizeFulfilment,
  CHANNEL,
} = require('../utils/sales-channels');
const decisions = require('./business-order-decisions');
const channels = [CHANNEL.ONLINE, CHANNEL.MARKETPLACE, CHANNEL.ECOMMERCE];
function orderInfo(sale, context) {
  const cancelled =
    ['Cancel', 'cancel', 'Cancelled', 'cancelled', 'Void'].includes(sale.sale_process) ||
    sale.payment_status === 'Cancelled' ||
    sale.order_state === 'cancelled';
  const state =
    sale.order_state === 'rejected'
      ? 'rejected'
      : cancelled
        ? 'cancelled'
        : sale.order_state === 'pending'
          ? 'pending'
          : sale.order_state === 'accepted'
            ? 'accepted'
            : 'placed';
  return {
    channel: channelOf(sale),
    fulfilment: normalizeFulfilment(sale.fulfilment) || null,
    state,
    payment: context.capabilities.includes('tenders.read')
      ? {
          Paid: 'paid',
          'Partialy Paid': 'partial',
          'Partially Paid': 'partial',
          Unpaid: 'unpaid',
          Cancelled: 'cancelled',
        }[sale.payment_status] || null
      : null,
  };
}
function lines(sale, context) {
  if (!context.capabilities.includes('items.read') || !Array.isArray(sale.items)) return null;
  const items = [];
  for (const line of sale.items) {
    const quantity = Number(line?.item_quantity);
    if (
      typeof line?.item_name !== 'string' ||
      !line.item_name.trim() ||
      !Number.isFinite(quantity) ||
      quantity <= 0
    )
      return null;
    items.push({
      name: line.item_name.trim().slice(0, 180),
      quantity,
      unit: typeof line.item_unit === 'string' ? line.item_unit.slice(0, 40) : '',
    });
  }
  return items;
}
// Only expose recorded values on an intact invoice. Return snapshots do not
// preserve tax or unit prices. Never reconstruct them from discounted revenue.
function recordedMoney(digits, ...values) {
  try {
    const amounts = values.filter((v) => v != null).map((v) => minorUnits(v, digits));
    return amounts.length && amounts.every((v) => v === amounts[0]) ? amounts[0] : null;
  } catch {
    return null;
  }
}

async function receiptFacts(db, scope, sale, branch, includeCustomer, includeItems) {
  const { name } = require('../helpers/business-sales-owner')(sale);
  const staff =
    name.includes('@') ||
    name.replace(/\D/g, '').length >= 7 ||
    ['Staff name unavailable', 'Unassigned'].includes(name)
      ? null
      : name;
  let customer = null;
  if (includeCustomer) {
    try {
      customer = await require('./business-insights').receiptCustomer(db, scope, sale, branch);
    } catch (error) {
      // A missing customer record must not hide the original bill.
      if (error.code !== 'summary_unavailable') throw error;
    }
  }
  const origin =
    includeItems && require('./business-item-origin').originalItemFacts(sale, sale.date);
  const lines = origin
    ? origin.lines.map((line, index) => {
        const item = sale.items[index];
        return {
          name: line.name,
          unit: line.unit,
          quantity: line.quantity,
          unitPriceMinor: recordedMoney(branch.currencyDigits, item.unit_price, item.item_price),
          taxMinor: recordedMoney(branch.currencyDigits, item.tax_amount),
        };
      })
    : null;
  return { customer, staff, lines };
}

function fail(status = 400) {
  const code = {
    400: 'invalid_request',
    403: 'access_denied',
    404: 'unavailable',
    503: 'summary_unavailable',
  }[status];
  throw Object.assign(new Error(code), { code, status });
}
const validId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
function decode(cursor, scope) {
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) fail();
  try {
    const [key, date, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (key !== scope || !validId(id) || new Date(date).toISOString() !== date) fail();
    return {
      $or: [
        { issued: { $lt: new Date(date) } },
        { issued: new Date(date), _id: { $lt: new ObjectId(id) } },
      ],
    };
  } catch {
    fail();
  }
}
// Issue-date history. Unlike daily activity, each bill includes later refunds through today.
async function readReceipts(db, context, query, id, onReview) {
  if (process.env.POSNIC_BUSINESS_RECEIPTS !== '1') fail(404);
  const branch = context.branches.find((b) => b.id === query.branchId);
  if (
    !branch ||
    !['overview.read', 'reporting.manage'].every((c) => context.capabilities.includes(c))
  )
    fail(403);
  const { timezone, currency, currencyDigits } = branch,
    today = businessDate(new Date(), timezone);
  if (query.orders !== undefined && !['only', 'include'].includes(query.orders)) fail();
  const only = query.orders === 'only';
  const facts = query.receiptFacts === '1';
  if (query.receiptFacts !== undefined && (!facts || !id || only)) fail();
  if (facts && process.env.POSNIC_BUSINESS_RECEIPT_FACTS !== '1') fail(404);
  const includeCustomer =
    facts &&
    process.env.POSNIC_BUSINESS_CUSTOMER_SALES === '1' &&
    context.receiptItemRead === true &&
    context.customerRead === true &&
    context.capabilities.includes('items.read');
  const all = query.period === 'all';
  const from = all ? null : query.from,
    to = all ? today : query.to;
  if (
    (query.period !== undefined && !all) ||
    (all && (query.from !== undefined || query.to !== undefined)) ||
    (!all && (!validDate(from) || from > to)) ||
    !validDate(to) ||
    to > today
  )
    fail();
  if (id !== undefined && (!validId(id) || query.cursor !== undefined)) fail();
  const businessId = context.businessId,
    branchId = branch.id;
  const key = [businessId, branchId, from, to].join('/') + (only ? '/orders' : '');
  const boundary = query.cursor === undefined ? null : decode(query.cursor, key);
  const start = from ? moment.tz(from, timezone) : null,
    end = moment.tz(to, timezone).add(1, 'day');
  const dates = { ...(start ? { $gte: start.toDate() } : {}), $lt: end.toDate() };
  const strings = {
    ...(start ? { $gte: start.clone().subtract(2, 'days').format('YYYY-MM-DD') } : {}),
    $lt: end.clone().add(2, 'days').format('YYYY-MM-DD'),
  };
  const scope = {
    license: { $in: [new ObjectId(businessId), businessId] },
    branch_id: { $in: [new ObjectId(branchId), branchId] },
  };
  const filter = {
    ...scope,
    ...(id ? { _id: new ObjectId(id) } : {}),
    $or: [{ date: dates }, { date: strings }],
    training: { $nin: [true, 'true'] },
    is_training: { $ne: true },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
    ...(only
      ? {
          $and: [channelFilter(channels)],
          sale_process: {
            $in: [
              'Add',
              'Edit',
              'Partial',
              'PartialReturn',
              'FullReturn',
              'KOT',
              'Cancel',
              'cancel',
              'Cancelled',
              'cancelled',
              'Void',
            ],
          },
        }
      : {
          sale_process: {
            $nin: ['Hold', 'Cancel', 'cancel', 'Cancelled', 'cancelled', 'Void', 'Draft'],
          },
          $nor: [{ sale_process: 'KOT', payment_status: { $nin: ['Paid', 'Partialy Paid'] } }],
        }),
  };
  const sales = db.collection('sales');
  const checkedAt = new Date().toISOString();
  const result = {
    schemaVersion: 1,
    businessId,
    branchId,
    timezone,
    currency,
    currencyDigits,
    checkedAt,
    from,
    to,
  };
  try {
    // Keep the bounded top-k sort small even for large item arrays and mixed legacy ISO/BSON dates.
    const keys = await sales
      .aggregate(
        [
          { $match: filter },
          { $project: { issued: { $toDate: '$date' } } },
          { $match: { issued: dates, ...boundary } },
          { $sort: { issued: -1, _id: -1 } },
          { $limit: 21 },
        ],
        { hint: id ? '_id_' : 'business_sales_day', maxTimeMS: 2500, allowDiskUse: false }
      )
      .toArray();
    if (id && !keys.length) fail(404);
    const page = keys.slice(0, 20);
    const docs = await sales
      .find(
        { ...filter, _id: { $in: page.map((k) => k._id) } },
        {
          maxTimeMS: 1000,
          projection: {
            ...(query.orders ? { channel: 1, sale_method: 1, fulfilment: 1, order_state: 1 } : {}),
            ...(id && !only
              ? saleProjection(includeCustomer)
              : {
                  ...(only && id && context.orderDecision
                    ? decisions.projection
                    : only && id && context.capabilities.includes('items.read')
                      ? { 'items.item_name': 1, 'items.item_quantity': 1, 'items.item_unit': 1 }
                      : {}),
                  license: 1,
                  branch_id: 1,
                  date: 1,
                  sales_id: 1,
                  sales_total: 1,
                  currencyCode: 1,
                  currencyDigits: 1,
                  sale_process: 1,
                  payment_status: 1,
                  items_return: 1,
                  items_return_total: 1,
                }),
          },
        }
      )
      .toArray();
    const rows = page.map((k) => {
      const sale = docs.find((d) => String(d._id) === String(k._id));
      if (!sale || !validId(String(k._id)) || +new Date(sale.date) !== +k.issued) fail(503);
      const ref = {
        id: String(k._id),
        number: String(sale.sales_id || sale._id).slice(0, 128),
        date: k.issued.toISOString(),
      };
      const online =
        query.orders && channels.includes(channelOf(sale)) ? orderInfo(sale, context) : null;
      if (only) {
        if (!online) fail(503);
        assertSaleCurrency(sale, branch);
        return { ...ref, online, orderTotalMinor: minorUnits(sale.sales_total, currencyDigits) };
      }
      const { entries } = saleContribution(sale, { ...branch, license: businessId });
      if (!entries.length) fail(503);
      const refundsMinor = entries.reduce(
        (n, e) => n + (e.businessDate <= today ? e.refundsMinor : 0),
        0
      );
      return {
        ...ref,
        ...(online ? { online } : {}),
        billedSalesMinor: entries.find((e) => e.completedSales).billedSalesMinor,
        refundsMinor,
      };
    });
    if (id) {
      if (only) {
        const orderLines = lines(docs[0], context);
        const decision = decisions.review(docs[0], context, orderLines, branch);
        if (decision) onReview?.(docs[0]);
        return { ...result, order: rows[0], lines: orderLines, ...(decision ? { decision } : {}) };
      }
      const report = summarizeInsights(
        docs,
        context,
        branch,
        { from: null, to: today },
        checkedAt,
        Infinity,
        null,
        true
      );
      return {
        ...result,
        receipt: rows[0],
        ...(facts
          ? {
              facts: await receiptFacts(
                db,
                scope,
                docs[0],
                branch,
                includeCustomer,
                context.receiptItemRead === true &&
                  context.capabilities.includes('items.read') &&
                  Boolean(report.items)
              ),
            }
          : {}),
        items: context.receiptItemRead === false ? null : (report.items?.bySales ?? null),
        payments: report.payments,
        discounts: report.discounts,
        returns: report.returns,
        salesAfterReturnsMinor: report.salesAfterReturnsMinor,
      };
    }
    const last = rows.at(-1);
    return {
      ...result,
      rows,
      nextCursor:
        keys.length > 20
          ? Buffer.from(JSON.stringify([key, last.date, last.id])).toString('base64url')
          : null,
    };
  } catch (e) {
    if (e.status) throw e;
    fail(503);
  }
}
async function receiptContext(access, user, query, id) {
  const customers =
    Boolean(id) &&
    query.receiptFacts === '1' &&
    process.env.POSNIC_BUSINESS_RECEIPT_FACTS === '1' &&
    process.env.POSNIC_BUSINESS_CUSTOMER_SALES === '1';
  const context = await access.contextFor(user, { reporting: true, customers });
  const { moduleAccessAllowed } = require('../utils/access-resolver');
  const receiptItemRead = moduleAccessAllowed(user, 'item', 'read');
  return {
    ...context,
    receiptItemRead,
    orderDecision: Boolean(
      id && query.orders === 'only' && query.decisions === '1' && decisions.permitted(user, context)
    ),
    capabilities: receiptItemRead
      ? context.capabilities
      : context.capabilities.filter((capability) => capability !== 'items.read'),
  };
}
module.exports = { readReceipts, receiptContext };
