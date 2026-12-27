'use strict';
const team = require('./sales-team');
const { fail } = require('../utils/branch-access');
async function policy(db, c, discount) {
  const result = { discount };
  if (c.branch.sales_team_enable !== true) return result;
  const doc = await team.read(db, team.scope(c.license, c.branchId));
  result.people = doc.people
    .filter((x) => x.active)
    .map(({ id, name }) => ({ id: String(id), name }));
  result.required = doc.mode === 'required';
  if (doc.mode === 'self')
    result.defaultId = team.resolve(doc, null, c.userId, true).id || undefined;
  return result;
}
async function credit(db, c, cart, snapshot, userName) {
  const selected = cart.details?.sellerId || snapshot?.defaultId;
  if (!snapshot?.people && !selected) return;
  if (!snapshot?.people || c.branch.sales_team_enable !== true)
    fail('Sales team settings changed. Review the sale.');
  const doc = await team.read(db, team.scope(c.license, c.branchId));
  const person = selected && doc.people.find((p) => p.active && String(p.id) === selected);
  if (selected && (!person || !snapshot.people.some((p) => p.id === selected)))
    fail('Choose an active salesperson at this branch.');
  if (!selected && (snapshot.required || doc.mode === 'required'))
    fail('Choose a salesperson before payment.');
  const resolved = team.resolve(doc, person ? person.code : '', c.userId, false);
  if (selected && String(resolved.id) !== selected) fail('Salesperson changed. Check the sale.');
  return { ...resolved, at: new Date(), cashier: userName };
}
function validate(d, shop, item) {
  if (d === undefined) return;
  if (!shop.saleActions || !d || typeof d !== 'object' || Array.isArray(d))
    fail('Refresh the branch permissions.', 403);
  for (const [key, v] of Object.entries(d)) {
    if (key === 'discount') continue;
    if (key === 'sellerId' && !item && shop.saleActions.people?.some((p) => p.id === v)) continue;
    if (
      !['staffNote', 'receiptNote'].includes(key) ||
      typeof v !== 'string' ||
      v.length > 240 ||
      Array.from(v).some((char) => {
        const n = char.charCodeAt(0);
        return n === 127 || (n < 32 && n !== 9 && n !== 10 && n !== 13);
      })
    )
      fail('Invalid sale detail.');
  }
}
function deduction(d, n) {
  if (d === undefined) return 0;
  if (
    !d ||
    !['percent', 'fixed'].includes(d.kind) ||
    !Number.isSafeInteger(d.value) ||
    d.value < 1 ||
    (d.kind === 'percent' && d.value > 10000)
  )
    fail('Invalid discount.');
  const result =
    d.kind === 'fixed' ? d.value : Number((BigInt(n) * BigInt(d.value) + 5000n) / 10000n);
  if (!result || result > n) fail('Discount exceeds the available amount.');
  return result;
}
function allocations(cart, shop) {
  validate(cart.details, shop, false);
  const parts = cart.lines.map((l) => {
    if (
      !l ||
      !Number.isSafeInteger(l.price) ||
      l.price < 0 ||
      !Number.isFinite(l.quantity) ||
      l.quantity <= 0 ||
      l.quantity > 100000
    )
      fail('Invalid price or quantity.', 400);
    validate(l.details, shop, true);
    const scale = l.quantityScale === 1000 ? 1000 : 1;
    const base = Number(
      (BigInt(l.price) * BigInt(Math.round(l.quantity * scale)) + BigInt(Math.floor(scale / 2))) /
        BigInt(scale)
    );
    const item = deduction(l.details?.discount, base);
    return { item, base, net: base - item };
  });
  const subtotal = parts.reduce((sum, p) => sum + p.net, 0);
  const discount = deduction(cart.details?.discount, subtotal);
  let spent = 0,
    cumulative = 0;
  return parts.map(({ net, item, base }, i) => {
    cumulative += net;
    const upto = discount
      ? Number(
          (2n * BigInt(discount) * BigInt(cumulative) + BigInt(subtotal)) / (2n * BigInt(subtotal))
        )
      : 0;
    const sale = upto - spent;
    spent = upto;
    const got = cart.lines[i].savings;
    if (
      (item + sale || got !== undefined) &&
      (got?.item !== item || got?.sale !== sale || !(item + sale))
    )
      fail('Discount allocations changed.');
    return { base, amount: item + sale };
  });
}
function check(part, shop) {
  const cap = shop.discountLimit;
  if (
    !shop.saleActions?.discount ||
    !Number.isFinite(cap) ||
    cap < 0 ||
    (cap > 0 && part.amount * 100 > cap * part.base)
  )
    fail('Discount is not permitted.', 403);
}
module.exports = { policy, credit, allocations, check };
