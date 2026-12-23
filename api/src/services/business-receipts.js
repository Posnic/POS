'use strict';
const { ObjectId } = require('mongodb');
const moment = require('moment-timezone');
const { businessDate, saleContribution } = require('./business-metrics');
const { summarizeInsights, saleProjection, validDate } = require('./business-insights');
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
async function readReceipts(db, context, query, id) {
  if (process.env.POSNIC_BUSINESS_RECEIPTS !== '1') fail(404);
  const branch = context.branches.find((b) => b.id === query.branchId);
  if (
    !branch ||
    !['overview.read', 'reporting.manage'].every((c) => context.capabilities.includes(c))
  )
    fail(403);
  const { timezone, currency, currencyDigits } = branch,
    today = businessDate(new Date(), timezone);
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
  const key = [businessId, branchId, from, to].join('/');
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
    sale_process: { $nin: ['Hold', 'Cancel', 'cancel', 'Cancelled', 'cancelled', 'Void', 'Draft'] },
    $nor: [{ sale_process: 'KOT', payment_status: { $nin: ['Paid', 'Partialy Paid'] } }],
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
          projection: id
            ? saleProjection()
            : {
                license: 1,
                branch_id: 1,
                date: 1,
                sales_id: 1,
                sales_total: 1,
                sale_process: 1,
                payment_status: 1,
                items_return: 1,
                items_return_total: 1,
              },
        }
      )
      .toArray();
    const rows = page.map((k) => {
      const sale = docs.find((d) => String(d._id) === String(k._id));
      if (!sale || !validId(String(k._id)) || +new Date(sale.date) !== +k.issued) fail(503);
      const { entries } = saleContribution(sale, { ...branch, license: businessId });
      if (!entries.length) fail(503);
      const refundsMinor = entries.reduce(
        (n, e) => n + (e.businessDate <= today ? e.refundsMinor : 0),
        0
      );
      return {
        id: String(k._id),
        number: String(sale.sales_id || sale._id).slice(0, 128),
        date: k.issued.toISOString(),
        billedSalesMinor: entries.find((e) => e.completedSales).billedSalesMinor,
        refundsMinor,
      };
    });
    if (id) {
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
        items: report.items?.bySales ?? null,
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
module.exports = { readReceipts };
