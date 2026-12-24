'use strict';
const accountAuthority = require('../utils/account-authority');
const moment = require('moment-timezone');
const { moduleAccessAllowed: allowed } = require('../utils/access-resolver');
const { context, fail } = require('../utils/branch-access');
function preference(branch) {
  const saved = branch.expiry_reminders;
  return {
    enabled: saved?.enabled === true,
    days: Number.isInteger(saved?.days) && saved.days >= 0 && saved.days <= 365 ? saved.days : 7,
  };
}
async function scoped(req, write = false) {
  if (!req.user || !allowed(req.user, 'item', 'read')) fail('Item permission is required.', 403);
  if (write && !accountAuthority.moduleAdminType(req.user.usertype))
    fail('An administrator must configure expiry reminders.', 403);
  return context(req);
}
async function read(req) {
  return preference((await scoped(req)).branch);
}
async function save(req) {
  const c = await scoped(req, true);
  const { enabled, days } = req.body || {};
  if (typeof enabled !== 'boolean' || !Number.isInteger(days) || days < 0 || days > 365)
    fail('Choose a reminder period between 0 and 365 days.');
  await req.db
    .collection('branches')
    .updateOne(
      { _id: c.branchId, license: c.license },
      { $set: { expiry_reminders: { enabled, days }, updated_date: new Date() } }
    );
  return { enabled, days };
}
function windowFor(branch, days, now) {
  const timezone = moment.tz.zone(branch.time_zone) ? branch.time_zone : 'UTC';
  const today = moment(now).tz(timezone).format('YYYY-MM-DD');
  return { today, through: moment.utc(today).add(days, 'days').format('YYYY-MM-DD'), timezone };
}
async function list(req, now = new Date(), report = false, full = false, pricing = false) {
  const c = await scoped(req),
    settings = preference(c.branch);
  const page = Number(req.query?.page ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail('Choose a valid page.');
  const days = report ? Number(req.query?.days ?? 30) : settings.days;
  if (!Number.isInteger(days) || days < 0 || days > 365)
    fail('Choose a period between 0 and 365 days.');
  const status = report ? req.query?.status || 'all' : 'all';
  const period = report ? req.query?.period || 'window' : 'window';
  const monthOffset = { last_month: -1, this_month: 0, next_month: 1 };
  const weekOffset = { last_week: -1, week: 0, next_week: 1 };
  const dayOffset = { yesterday: -1, today: 0, tomorrow: 1 };
  if (
    !['window', 'past_days', 'dates', 'all'].includes(period) &&
    !Object.hasOwn(dayOffset, period) &&
    !Object.hasOwn(weekOffset, period) &&
    !Object.hasOwn(monthOffset, period)
  )
    fail('Invalid expiry period.');
  const sort = report ? req.query?.sort || 'asc' : 'asc';
  if (!['all', 'expired', 'upcoming'].includes(status) || !['asc', 'desc'].includes(sort))
    fail('Invalid report filter.');
  const search = report ? String(req.query?.search || '').trim() : '';
  if (search.length > 100) fail('Search must be at most 100 characters.');
  const range = windowFor(c.branch, days, now);
  if (period === 'dates') {
    range.from = req.query.from || null;
    range.through = req.query.through;
    const valid = (value) =>
      typeof value === 'string' && moment.utc(value, 'YYYY-MM-DD', true).isValid();
    if (!valid(range.through) || (range.from && (!valid(range.from) || range.from > range.through)))
      fail('Choose a valid expiry date range.');
  }
  if (Object.hasOwn(dayOffset, period)) {
    range.from = range.through = moment
      .utc(range.today)
      .add(dayOffset[period], 'days')
      .format('YYYY-MM-DD');
  }
  if (period === 'past_days') {
    range.from = moment.utc(range.today).subtract(days, 'days').format('YYYY-MM-DD');
    range.through = moment.utc(range.today).subtract(1, 'day').format('YYYY-MM-DD');
  }
  if (Object.hasOwn(weekOffset, period)) {
    const day = moment.utc(range.today).add(weekOffset[period], 'weeks');
    range.from = day.clone().startOf('isoWeek').format('YYYY-MM-DD');
    range.through = day.endOf('isoWeek').format('YYYY-MM-DD');
  }
  if (Object.hasOwn(monthOffset, period)) {
    const month = moment.utc(range.today).startOf('month').add(monthOffset[period], 'months');
    range.from = month.format('YYYY-MM-DD');
    range.through = month.endOf('month').format('YYYY-MM-DD');
  }
  if (range.from && status === 'upcoming' && range.from < range.today) range.from = range.today;
  if (!report && !settings.enabled)
    return {
      ...settings,
      ...range,
      canManage: accountAuthority.moduleAdminType(req.user.usertype),
      page,
      total: 0,
      rows: [],
    };
  const pipeline = [
    {
      $match: {
        license: { $in: [c.license, String(c.license)] },
        ...require('../utils/item-barcodes').branchScope({ $in: [c.branchId, String(c.branchId)] }),
        item_status: { $ne: 'instant' },
        ...(pricing
          ? {
              ...require('./ask-posnic-catalog').activeCatalog(),
              ...(await require('./demo-data').filter({
                branchId: c.branchId,
                licenseId: c.license,
              })),
              track_inventory: { $in: [true, 'true'] },
            }
          : {}),
        ...(search
          ? { name: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }
          : {}),
      },
    },
    // Item expiry is a calendar date; never shift it to the browser timezone.
    {
      $set: {
        available_quantity: {
          $convert: { input: '$available_quantity', to: 'double', onError: null, onNull: null },
        },
        sku: { $ifNull: ['$sku', '$itemid'] },
        expiryDay: {
          $substrCP: [
            { $convert: { input: '$items_expiry_date', to: 'string', onError: '', onNull: '' } },
            0,
            10,
          ],
        },
      },
    },
    {
      $match: {
        available_quantity: { $gt: 0 },
        expiryDay: {
          $regex: '^\\d{4}-\\d{2}-\\d{2}$',
          ...(period === 'today' ? { $eq: range.today } : {}),
          ...(range.from || period === 'window' || period === 'dates'
            ? { $lte: range.through }
            : {}),
          ...(range.from ? { $gte: range.from } : {}),
          ...(status === 'expired'
            ? { $lt: range.today }
            : status === 'upcoming' && !range.from
              ? { $gte: range.today }
              : {}),
        },
      },
    },
    {
      $set: {
        expiryParsed: {
          $convert: { input: '$expiryDay', to: 'date', onError: null, onNull: null },
        },
      },
    },
    {
      $match: {
        expiryParsed: { $ne: null },
        $expr: {
          $eq: [
            '$expiryDay',
            { $dateToString: { date: '$expiryParsed', format: '%Y-%m-%d', onNull: '' } },
          ],
        },
      },
    },
    { $sort: { expiryDay: sort === 'desc' ? -1 : 1, _id: 1 } },
  ];
  // A scheduled document reads one ordered cursor instead of re-running a
  // separate inventory aggregation for every 25 products.
  if (full) {
    pipeline.push({ $project: { name: 1, sku: 1, available_quantity: 1, expiryDay: 1 } });
  } else
    pipeline.push({
      $facet: {
        count: [{ $count: 'total' }],
        rows: [
          { $skip: (page - 1) * 25 },
          { $limit: pricing ? 500 : 25 },
          {
            $project: {
              name: 1,
              sku: 1,
              available_quantity: 1,
              expiryDay: 1,
              ...(pricing
                ? {
                    pricing: {
                      company_price: '$company_price',
                      cost_price: '$cost_price',
                      purchase_price: '$purchase_price',
                      selling_price: '$selling_price',
                      currencyCode: '$currencyCode',
                      currency_code: '$currency_code',
                      open_price: '$open_price',
                      tax: '$tax',
                      tax_type: '$tax_type',
                      tax_id: '$tax_id',
                      tax_group_id: '$tax_group_id',
                      tax_name: '$tax_name',
                      tax_fields: '$tax_fields',
                      taxes: '$taxes',
                      discount_percentage: '$discount_percentage',
                      discount_amount: '$discount_amount',
                      selling_price_hold_until: '$selling_price_hold_until',
                    },
                  }
                : {}),
            },
          },
        ],
      },
    });
  const records = await req.db
    .collection('items')
    .aggregate(pipeline, { maxTimeMS: 5000 })
    .toArray();
  const result = full ? { count: [{ total: records.length }], rows: records } : records[0];
  return {
    ...settings,
    ...range,
    canManage: accountAuthority.moduleAdminType(req.user.usertype),
    page,
    ...(pricing ? { currency: require('../utils/currency').policy(c.branch) } : {}),
    total: result?.count[0]?.total || 0,
    rows: (result?.rows || []).map((row) => ({
      id: String(row._id),
      name: row.name,
      sku: row.sku || '',
      quantity: row.available_quantity,
      expiryDate: row.expiryDay,
      ...(pricing ? { pricing: row.pricing } : {}),
      daysRemaining: moment.utc(row.expiryDay).diff(moment.utc(range.today), 'days'),
    })),
  };
}
module.exports = {
  read,
  save,
  list,
  pricingReport: (req, now) => list(req, now, true, false, true),
  scheduledReport: (req, now) => list(req, now, true, true),
  report: (req, now) => list(req, now, true),
  preference,
  windowFor,
};
