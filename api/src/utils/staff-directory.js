'use strict';
const { companyOwnerType } = require('./account-authority');
const { assignedBranches, employeeScope } = require('./assigned-branches');
const owner = (user) => companyOwnerType(user.usertype || user.role);
function scope(user, currentBranch, license) {
  if (!user || !currentBranch || !license) throw new Error('Staff scope required');
  const allowed = assignedBranches(user, { validated: true, branchId: currentBranch });
  return {
    ...employeeScope(allowed),
    license,
    'branch_access.branch_id': currentBranch,
    ...(!owner(user) && { usertype: { $nin: ['owner', 'super_admin'] } }),
  };
}
function filters(input, user) {
  if (
    !input ||
    Array.isArray(input) ||
    typeof input !== 'object' ||
    Object.keys(input).some((k) => !['term', 'field', 'exact', 'from', 'to', 'id'].includes(k))
  )
    throw new Error('Invalid filters');
  const { term = '', field = 'all', exact = false, id, from, to } = input;
  const names = owner(user) ? ['username', 'email'] : ['username'];
  if (
    typeof term !== 'string' ||
    term.length > 100 ||
    typeof exact !== 'boolean' ||
    (field !== 'all' && !names.includes(field))
  )
    throw new Error('Invalid search');
  const result = {};
  if (id !== undefined) {
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw new Error('Invalid id');
    result._id = new (require('mongodb').ObjectId)(id);
  }
  if (term.trim()) {
    const escape = (value) => value.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
    const words = exact ? [term] : term.trim().split(/\s+/);
    if (words.length > 12) throw new Error('Too many words');
    result.$or = (field === 'all' ? names : [field]).map((name) => ({
      $and: words.map((word) => ({
        [name]: { $regex: exact ? '^' + escape(word) + '$' : escape(word), $options: 'i' },
      })),
    }));
  }
  for (const [key, value] of [
    ['$gte', from],
    ['$lte', to],
  ]) {
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 30 || !Number.isFinite(Date.parse(value)))
      throw new Error('Invalid date');
    (result.created_date ||= {})[key] = new Date(value);
  }
  return result;
}
const fields = (user) => [
  '_id',
  'username',
  'image',
  'usertype',
  'role_id',
  'role_name',
  'activate',
  ...(owner(user) ? ['email'] : []),
];
function row(user, item) {
  return Object.fromEntries(
    fields(user)
      .filter((key) => Object.hasOwn(item, key))
      .map((key) => [key, item[key]])
  );
}
module.exports = { scope, filters, fields, row };
