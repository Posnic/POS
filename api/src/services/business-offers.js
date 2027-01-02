'use strict';

const { ObjectId } = require('mongodb');
const { createHash } = require('node:crypto');
const CouponService = require('./coupon.service');
const { moduleAccessAllowed } = require('../utils/access-resolver');

const enabled = () => process.env.POSNIC_BUSINESS_OFFERS === '1';
const validId = (value) => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);
const codePattern = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
const keys = (obj, names) =>
  obj && typeof obj === 'object' && Object.keys(obj).sort().join(',') === names;
function fail(status) {
  const code = {
    400: 'invalid_request',
    403: 'access_denied',
    404: 'unavailable',
    409: 'offer_changed',
    503: 'offers_unavailable',
  }[status];
  throw Object.assign(new Error(code), { status, code });
}
async function authorize(access, identity, branchId) {
  if (!enabled()) fail(404);
  if (!validId(branchId)) fail(400);
  const user = identity.user;
  const context = await access.contextFor(user);
  const branch = context.branches.find((row) => row.id === branchId);
  if (
    identity.session.ownerRead ||
    !branch ||
    !context.capabilities.includes('reporting.manage') ||
    !moduleAccessAllowed(user, 'branch', 'read') ||
    !moduleAccessAllowed(user, 'branch', 'write') ||
    !moduleAccessAllowed(user, 'sales', 'write')
  )
    fail(403);
  // The existing coupon engine rounds discounts to hundredths.
  if (branch.currencyDigits !== 2) fail(503);
  return { branch, accountId: context.accountId, businessId: context.businessId };
}
function scopeFor({ businessId, branch }) {
  // Personal offers and license-wide campaigns belong to the POS administrator.
  return {
    license: new ObjectId(businessId),
    branch_id: new ObjectId(branch.id),
    customer_id: null,
    discount_budget: null,
    quantity_rule: null,
    start_date: null,
    end_date: null,
    usage_limit: 0,
    per_customer_limit: 0,
    currency: branch.currency,
  };
}
const revisionFields = [
  '_id',
  'license',
  'branch_id',
  'code',
  'active',
  'type',
  'value',
  'min_spend',
  'max_discount',
  'times_used',
  'updated_date',
  'description',
];
function terms(type, amount, minimum, cap) {
  if (
    !['percent', 'fixed'].includes(type) ||
    ![amount, minimum, cap].every((v) => Number.isSafeInteger(v) && v >= 0 && v <= 1000000000) ||
    !amount ||
    (type === 'percent' ? amount > 10000 : cap !== 0)
  )
    fail(400);
}
function present(row) {
  const amount = Math.round(row.value * 100),
    minimum = Math.round(row.min_spend * 100),
    cap = Math.round(row.max_discount * 100);
  if (
    typeof row.code !== 'string' ||
    !codePattern.test(row.code) ||
    typeof row.active !== 'boolean' ||
    !validId(String(row._id)) ||
    !Number.isSafeInteger(row.times_used) ||
    row.times_used < 0 ||
    row.value !== amount / 100 ||
    row.min_spend !== minimum / 100 ||
    row.max_discount !== cap / 100
  )
    fail(503);
  try {
    terms(row.type, amount, minimum, cap);
  } catch {
    fail(503);
  }
  return {
    id: String(row._id),
    code: row.code,
    active: row.active,
    type: row.type,
    amount,
    minimum,
    cap,
    used: row.times_used,
    revision: createHash('sha256')
      .update(JSON.stringify(revisionFields.map((k) => row[k])))
      .digest('hex'),
  };
}
function envelope(auth) {
  return {
    schemaVersion: 1,
    branchId: auth.branch.id,
    businessId: auth.businessId,
    currency: auth.branch.currency,
  };
}
async function offers(req, authenticate) {
  const read = req.method === 'GET',
    input = read ? req.query : req.body;
  const auth = await authorize(req.businessAccess, req.businessIdentity, input?.branchId);
  const { branch, accountId } = auth;
  const coupons = req.db.collection('coupons'),
    scope = scopeFor(auth);
  if (read) {
    if (!keys(input, 'branchId') && !(keys(input, 'branchId,cursor') && validId(input.cursor)))
      fail(400);
    const docs = await coupons
      .find(
        { ...scope, ...(input.cursor ? { _id: { $lt: new ObjectId(input.cursor) } } : {}) },
        { maxTimeMS: 1500 }
      )
      .sort({ _id: -1 })
      .limit(21)
      .toArray();
    return {
      ...envelope(auth),
      rows: docs.slice(0, 20).map(present),
      nextCursor: docs.length > 20 ? String(docs[19]._id) : null,
    };
  }
  const create = input.action === 'create',
    edit = input.action === 'edit';
  const { id, code, type, amount, minimum, cap, revision } = input;
  if (create) {
    if (
      !keys(input, 'action,amount,branchId,cap,code,minimum,type') ||
      typeof code !== 'string' ||
      !codePattern.test(code)
    )
      fail(400);
  } else if (
    !validId(id) ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(revision) ||
    !(edit
      ? keys(input, 'action,amount,branchId,cap,id,minimum,revision,type')
      : ['activate', 'pause'].includes(input.action) && keys(input, 'action,branchId,id,revision'))
  )
    fail(400);
  if (create || edit) terms(type, amount, minimum, cap);
  const row = create ? null : await coupons.findOne({ ...scope, _id: new ObjectId(id) });
  if (!create) {
    if (!row) fail(404);
    if (present(row).revision !== revision || (input.action === 'pause' ? !row.active : row.active))
      fail(409);
  }
  if (create) {
    // A concurrent submission must never insert a second use of the same code.
    try {
      await coupons.createIndex(
        { license: 1, code: 1 },
        {
          unique: true,
          partialFilterExpression: { code: { $type: 'string' } },
        }
      );
    } catch {
      fail(503);
    }
  }
  const live = await authorize(req.businessAccess, await authenticate(), branch.id);
  if (
    live.accountId !== accountId ||
    live.businessId !== auth.businessId ||
    live.branch.currency !== branch.currency
  )
    fail(403);
  const expected = { ...scope };
  if (row)
    for (const key of revisionFields)
      expected[key] = Object.hasOwn(row, key) ? { $eq: row[key] } : { $exists: false };
  if (!create && !edit) {
    const changed = await coupons.findOneAndUpdate(
      expected,
      {
        $set: {
          active: input.action === 'activate',
          updated_date: new Date(),
          updated_by: accountId,
        },
      },
      { returnDocument: 'after' }
    );
    if (!changed) fail(409);
    return { ...envelope(auth), offer: present(changed) };
  }
  let result;
  try {
    result = await new CouponService().save(
      id || '',
      {
        code: row?.code ?? code,
        type,
        value: amount / 100,
        min_spend: minimum / 100,
        max_discount: cap / 100,
        description: row?.description || '',
        active: false,
      },
      {
        branchId: branch.id,
        branchName: branch.name,
        currency: branch.currency,
        userName: accountId,
      },
      { db: req.db, license: scope.license, expected }
    );
  } catch (e) {
    if (e.code === 11000) fail(409);
    throw e;
  }
  if (!result.status || !result.data) fail(409);
  return { ...envelope(auth), offer: present(result.data) };
}

module.exports = { enabled, offers };
