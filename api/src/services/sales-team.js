'use strict';
const { ObjectId } = require('mongodb');
const { createHash, randomUUID } = require('crypto');
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
function oid(value) {
  if (!/^[a-f0-9]{24}$/i.test(String(value))) fail('Select a branch first.', 403);
  return new ObjectId(String(value));
}
function scope(license, branch) {
  return { license: oid(license), branch_id: oid(branch) };
}
function key(s) {
  const id = createHash('sha256')
    .update('sales-team:' + s.license + ':' + s.branch_id)
    .digest('hex')
    .slice(0, 24);
  return { ...s, _id: oid(id), kind: 'sales_team' };
}
async function read(db, s) {
  const filter = key(s);
  return (
    (await db.collection('settings').findOne(filter)) || {
      ...filter,
      revision: 0,
      people: [],
      plans: [],
      mode: 'optional',
    }
  );
}
function local(date, zone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
}
const monthOf = (date, zone) => local(date, zone).slice(0, 7);
const month = (m) =>
  typeof m === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(m) ? m : fail('Choose a valid month.');
const label = (v) =>
  typeof v === 'string' && v.trim() && v.trim().length <= 80
    ? v.trim()
    : fail('Enter a name of up to 80 characters.');
const methods = [
  'percent',
  'bill',
  'item',
  'slab',
  'target',
  'profit',
  'category',
  'product',
  'manual',
  'combined',
];
function validatePlan(input, people) {
  const { method } = input;
  if (!methods.includes(method)) fail('Choose an incentive method.');
  const ids = [...new Set(Array.isArray(input.ids) ? input.ids : [])];
  if (!ids.length || ids.some((id) => !people.some((p) => p.active && p.id === id)))
    fail('Select active salespeople.');
  const plan = {
    id: randomUUID(),
    name: label(input.name),
    month: month(input.month),
    ids,
    method,
  };
  function number(k, limit = 100000000, min = 0) {
    const v = input[k];
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < min ||
      v > limit ||
      Math.abs(v * 100 - Math.round(v * 100)) > 1e-5
    )
      fail('Check ' + k + ' and enter at most two decimals.');
    plan[k] = v;
  }
  if (['percent', 'profit', 'combined', 'category'].includes(method)) number('rate', 100);
  if (['item', 'bill', 'product', 'manual'].includes(method)) number('amount');
  if (['product', 'category'].includes(method)) plan.match = label(input.match);
  if (['combined', 'target'].includes(method)) {
    number('target', 100000000, 0.01);
    number('bonus');
  }
  if (method === 'slab') {
    plan.flat = input.flat === true;
    for (let i = 1; i <= 3; i++) {
      number('from' + i, 100000000, (plan['from' + (i - 1)] || 0) + 0.01);
      number('rate' + i, 100);
    }
  }
  return plan;
}
async function change(db, s, body, actor, now = new Date()) {
  const doc = await read(db, s);
  if (body.revision !== doc.revision) fail('Sales Team changed. Reload and try again.', 409);
  if (body.action === 'rules') {
    if (!['optional', 'required', 'self'].includes(body.mode)) fail('Invalid selection rule.');
    doc.mode = body.mode;
  } else if (body.action === 'plan') {
    const plan = validatePlan(body, doc.people);
    doc.plans.push({ ...plan, by: String(actor), at: now });
  } else {
    const person = doc.people.find((p) => p.id === body.id);
    if (body.action === 'person') {
      if (body.id && !person) fail('Unknown salesperson.');
      const code = String(body.code || '')
        .trim()
        .toUpperCase();
      if (!/^[A-Z0-9-]{1,16}$/.test(code) || code.startsWith('PNSELL1-'))
        fail('Enter a short code using letters, numbers or hyphens.');
      const user = body.user ? String(oid(body.user)) : '';
      if (person && (code !== person.code || (person.user && person.user !== user)))
        fail('Existing codes and linked accounts cannot be reassigned.');
      if (doc.people.some((p) => p !== person && (p.code === code || (user && p.user === user))))
        fail('Code or account already assigned.');
      if (
        user &&
        !(await db.collection('users').findOne(
          {
            _id: oid(user),
            license: s.license,
            $or: [
              { 'branch_access.branch_id': { $in: [s.branch_id, String(s.branch_id)] } },
              { branch_id: s.branch_id },
            ],
          },
          { projection: { _id: 1 } }
        ))
      )
        fail('Choose an account in this branch.');
      const p = person || { id: String(new ObjectId()), badge: randomUUID(), active: true };
      Object.assign(p, { name: label(body.name), code, user });
      if (!person) doc.people.push(p);
    } else if (person && body.action === 'badge') person.badge = randomUUID();
    else if (person && body.action === 'toggle') {
      person.active = !person.active;
      person.badge = randomUUID();
    } else fail('Invalid Sales Team change.');
  }
  if (Buffer.byteLength(JSON.stringify(doc)) > 4 * 1024 * 1024)
    fail('Sales Team storage limit reached.');
  const revision = doc.revision++;
  doc.updated_date = now;
  doc.updated_by = String(actor);
  doc.created_date ||= now;
  try {
    if (!revision) await db.collection('settings').insertOne(doc);
    else if (
      !(await db.collection('settings').replaceOne({ ...key(s), revision }, doc)).matchedCount
    )
      fail('Reload Sales Team before saving.', 409);
  } catch (e) {
    if (e.code === 11000) fail('Reload Sales Team before saving.', 409);
    throw e;
  }
  return doc;
}
function resolve(doc, input, user, held) {
  const code = String(input ?? '')
    .trim()
    .toUpperCase();
  const p = code
    ? doc.people.find(
        (x) => x.active && (x.code === code || 'PNSELL1-' + x.badge.toUpperCase() === code)
      )
    : doc.mode === 'self' && input == null
      ? doc.people.find((x) => x.active && x.user === String(user))
      : null;
  if (code && !p) fail('Unknown or inactive salesperson. Scan again or choose a name.');
  if (!p && !held && doc.mode === 'required') fail('Choose a salesperson before payment.');
  return p
    ? {
        id: p.id,
        name: p.name,
        code: p.code,
        via: !code ? 'self' : code.startsWith('PNSELL1-') ? 'badge' : 'code',
      }
    : { id: '', name: 'Unassigned', code: '', via: 'none' };
}
async function credit(db, ctx, input, existing, held) {
  const doc = await read(db, scope(ctx.licenseId, ctx.branchId));
  const selected = resolve(doc, input ?? existing?.salesperson_credit?.code, ctx.userId, held);
  return { ...selected, at: new Date(), cashier: ctx.userName };
}
module.exports = {
  scope,
  read,
  change,
  resolve,
  credit,
  month,
  monthOf,
  local,
  fail,
  validatePlan,
};
