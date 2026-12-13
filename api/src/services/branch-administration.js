'use strict';
const accountAuthority = require('../utils/account-authority');

const { BRANCH_ADMIN } = require('../constants/roles.constants');
const crypto = require('node:crypto');
const { ObjectId } = require('mongodb');
const denied = () => Object.assign(new Error('Branch access unavailable.'), { status: 403 });
const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

function clean(value, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw invalid('Enter a valid value within the field length limit.');
  }
  return value.trim();
}

async function manage(db, owner, branchId, command, input) {
  if (
    !ObjectId.isValid(branchId) ||
    !owner.license ||
    !accountAuthority.installationOwnerType(owner.usertype)
  )
    throw denied();
  const license = new ObjectId(String(owner.license));
  const branch = new ObjectId(branchId);
  if (
    !(await db.collection('branches').findOne({ _id: branch, license }, { projection: { _id: 1 } }))
  )
    throw denied();
  const email = clean(input.email, 254, true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('Enter a valid email address.');
  const grants = db.collection('branch_admin_grants');
  const _id = digest([license, branch, email].join('/'));
  if (command === 'revoke') {
    await grants.deleteOne({ _id, license, branch });
    return { enabled: false };
  }
  if (command !== 'issue') throw invalid('Unknown grant command.');
  const credential = 'branchadm_' + _id + '.' + crypto.randomBytes(32).toString('hex');
  await grants.updateOne(
    { _id },
    {
      $set: {
        license,
        branch,
        email,
        role: BRANCH_ADMIN.key,
        hash: digest(credential),
        financials: input.financials === true,
        issuedBy: owner._id,
        issuedAt: new Date(),
      },
    },
    { upsert: true }
  );
  return { credential, role: BRANCH_ADMIN.key };
}

async function run(db, credential, action, input) {
  const match = /^branchadm_([a-f0-9]{64})\.[a-f0-9]{64}$/.exec(credential || '');
  if (!match) throw denied();
  const grant = await db
    .collection('branch_admin_grants')
    .findOne({ _id: match[1], hash: digest(credential) });
  // Grants issued before role names were stored have the same restricted scope.
  if (!grant || (grant.role !== undefined && grant.role !== BRANCH_ADMIN.key)) throw denied();
  if (
    !BRANCH_ADMIN.actions.includes(action) &&
    !(action === 'sales-summary' && grant.financials === true)
  )
    throw denied();
  const { branch, license } = grant;
  const target = { _id: branch, license };
  const branches = db.collection('branches');
  const record = await branches.findOne(target, {
    projection: {
      branch_name: 1,
      printing_address: 1,
      store_telephone: 1,
      'register.register_name': 1,
      'register.register_id': 1,
    },
  });
  if (!record) throw denied();
  const staff = db.collection('users');
  // Staff shared with another outlet cannot be administered by one outlet.
  const employees = {
    license,
    usertype: { $in: ['cashier', 'staff'] },
    isActive: { $ne: false },
    role: { $nin: ['super_admin', 'owner', 'admin', 'manager', 'api'] },
    'access.user.write': { $ne: true },
    branch_access: { $size: 1 },
    'branch_access.branch_id': branch,
  };
  if (action === 'view') {
    return {
      branch: record,
      financials: grant.financials === true,
      staff: await staff
        .find(employees, {
          projection: { firstname: 1, lastname: 1, activate: 1, 'registers.register_id': 1 },
        })
        .sort({ firstname: 1, _id: 1 })
        .toArray(),
    };
  }
  if (action === 'sales-summary') {
    const { reportableSales, reportSaleTotal } = require('../helpers/reportable-sales');
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await db
      .collection('sales')
      .aggregate([
        {
          $match: {
            license,
            branch_id: branch,
            date: { $gte: since, $lte: new Date() },
            ...reportableSales(),
          },
        },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: reportSaleTotal() } } },
      ])
      .toArray();
    return { count: rows[0]?.count || 0, amount: rows[0]?.amount || 0 };
  }
  const updated_date = new Date();
  if (action === 'settings') {
    await branches.updateOne(target, {
      $set: {
        printing_address: clean(input.address, 500),
        store_telephone: clean(input.phone, 50),
        updated_date,
      },
    });
  } else if (action === 'register') {
    const name = clean(input.name, 80, true);
    const result = await branches.updateOne(
      { ...target, 'register.register_name': { $ne: name } },
      {
        $push: { register: { register_id: new ObjectId(), register_name: name } },
        $set: { updated_date },
      }
    );
    if (!result.matchedCount)
      throw invalid('This register already exists or the branch is unavailable.');
  } else if (action === 'staff') {
    if (!ObjectId.isValid(input.id)) throw denied();
    if (typeof input.active !== 'boolean' || !Array.isArray(input.registers))
      throw invalid('Select staff access and registers.');
    const requested = new Set(input.registers);
    const registers = (record.register || []).filter((row) =>
      requested.has(String(row.register_id))
    );
    if (requested.size !== registers.length) throw invalid('Choose registers from this branch.');
    const result = await staff.updateOne(
      { ...employees, _id: new ObjectId(input.id) },
      {
        $set: {
          firstname: clean(input.first, 100, true),
          lastname: clean(input.last, 100),
          activate: input.active,
          registers,
          updated_date,
        },
        $inc: { authVersion: 1 },
      }
    );
    if (!result.matchedCount) throw denied();
  } else throw denied();
  return { saved: true };
}

module.exports = { manage, run };
