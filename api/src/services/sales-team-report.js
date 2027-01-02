'use strict';
const { monthOf, month } = require('./sales-team');
const cents = (n) => Math.round(Number(n || 0) * 100);
const blank = () => ({ bills: 0, net: 0, qty: 0, cost: 0, matched: 0 });
function planFor(plans, id, period) {
  let plan;
  for (const p of plans) {
    if (
      p.ids.includes(id) &&
      p.month <= period &&
      (p.method !== 'manual' || p.month === period) &&
      (!plan || p.month >= plan.month)
    )
      plan = p;
  }
  return plan;
}
// All monetary aggregates use minor units. A plan is evaluated once for each
// original month, so crossing a slab or target backwards reverses the difference.
function earned(plan, b) {
  if (!plan) return 0;
  // Integer basis points avoid rounding a half paise down for rates like 29%.
  const percent = (value) => Math.round((value * cents(plan.rate)) / 10000);
  switch (plan.method) {
    case 'percent':
      return percent(b.net);
    case 'bill':
      return b.bills * cents(plan.amount);
    case 'item':
      return Math.round(b.qty * cents(plan.amount));
    case 'manual':
      return cents(plan.amount);
    case 'product':
      return Math.round(b.matched * cents(plan.amount));
    case 'category':
      return percent(b.matched);
    case 'profit':
      return percent(Math.max(0, b.net - b.cost));
    case 'combined':
    case 'target':
      return (
        (plan.method === 'combined' ? percent(b.net) : 0) +
        (b.net >= cents(plan.target) ? cents(plan.bonus) : 0)
      );
    case 'slab': {
      let value = 0;
      for (let i = 1; i <= 3; i++) {
        const lower = cents(plan['from' + i]);
        if (b.net <= lower) break;
        const upper = i === 3 ? b.net : cents(plan['from' + (i + 1)]);
        const share = cents(plan['rate' + i]);
        value = plan.flat ? b.net * share : value + (Math.min(upper, b.net) - lower) * share;
      }
      return Math.round(value / 10000);
    }
    default:
      return 0;
  }
}
// The legacy return path replaces items and recalculates header discounts.
function original(sale) {
  const { sale_extra_discount, coupon_discount_value, loyalty_redeem_value } = sale;
  const items = sale.items.map(
    ({
      item_id,
      line_id,
      item_quantity,
      total_amount,
      tax_amount,
      company_price_total,
      category_id,
      category_name,
      item_sku,
    }) => ({
      item_id,
      line_id,
      item_quantity,
      total_amount,
      tax_amount,
      company_price_total,
      category_id,
      category_name,
      item_sku,
    })
  );
  return { items, sale_extra_discount, coupon_discount_value, loyalty_redeem_value };
}
function basis(sale, remaining, p) {
  const lines = sale.items;
  const total = lines.reduce((a, l) => a + Number(l.total_amount), 0);
  const extra = ['sale_extra_discount', 'coupon_discount_value', 'loyalty_redeem_value'].reduce(
    (a, k) => a + Number(sale[k] || 0),
    0
  );
  const factor = total ? Math.max(0, 1 - extra / total) : 0;
  const b = blank();
  let running = 0,
    allocated = 0;
  lines.forEach((l, i) => {
    const qty = Number(l.item_quantity),
      n = remaining[i],
      fraction = qty ? n / qty : 0;
    running += Math.max(0, l.total_amount - Number(l.tax_amount || 0)) * factor;
    const line = cents(running) - allocated;
    allocated += line;
    const net = Math.round(line * fraction);
    b.net += net;
    b.qty += n;
    b.cost += Math.round(cents(l.company_price_total) * fraction);
    if (
      p?.method === 'category' &&
      [l.category_name, String(l.category_id || '')].includes(p.match)
    )
      b.matched += net;
    if (p?.method === 'product' && [l.item_sku, String(l.item_id)].includes(p.match))
      b.matched += n;
  });
  b.bills = Number(b.qty > 0.000001);
  return b;
}
function aggregate(doc, period, zone, filter = '') {
  month(period);
  const buckets = new Map(),
    exceptions = [];
  function group(person, origin) {
    const key = person.id + ':' + origin;
    if (!buckets.has(key))
      buckets.set(key, {
        id: person.id,
        name: person.name,
        code: person.code,
        origin,
        plan: planFor(doc.plans, person.id, origin),
        start: blank(),
        end: blank(),
        sales: 0,
        returns: 0,
        bills: 0,
        details: [],
      });
    return buckets.get(key);
  }
  function add(sale) {
    const c = sale.salesperson_credit;
    if (
      !c?.at ||
      sale.is_deleted ||
      /^(hold|kot|cancel|cancelled|canceled)$/i.test(sale.sale_process)
    )
      return;
    if (sale.salesperson_origin) sale = { ...sale, ...sale.salesperson_origin };
    const origin = monthOf(new Date(c.at), zone);
    if (origin > period) return;
    const g = group(c, origin);
    const remaining = sale.items.map((l) => Number(l.item_quantity));
    const initial = basis(sale, remaining, g.plan);
    const details = { bill: sale.sales_id, cashier: c.cashier, origin, via: c.via };
    if (origin === period) {
      g.sales += initial.net;
      g.bills++;
      g.details.push({ ...details, amount: initial.net, at: c.at });
    }
    const returns = (sale.items_return || [])
      .map((x) => x.returnArray)
      .filter(Boolean)
      .sort((a, b) => new Date(a.returnDate) - new Date(b.returnDate));
    let before = origin === period ? blank() : initial,
      after = initial;
    for (const r of returns) {
      const when = monthOf(new Date(r.returnDate), zone);
      if (when > period) continue;
      for (const item of r.returnValue || []) {
        let left = Math.abs(Number(item.item_quantity));
        for (let i = 0; i < sale.items.length && left > 0; i++) {
          const l = sale.items[i];
          if (
            String(l.item_id) !== String(item.item_id) ||
            (item.line_id && l.line_id && item.line_id !== l.line_id)
          )
            continue;
          const used = Math.min(left, remaining[i]);
          remaining[i] -= used;
          left -= used;
        }
        if (left > 0.000001) exceptions.push(String(sale.sales_id));
      }
      const current = basis(sale, remaining, g.plan);
      if (when < period) before = current;
      else {
        g.returns += after.net - current.net;
        g.details.push({
          ...details,
          at: r.returnDate,
          returnId: r.returnId,
          amount: current.net - after.net,
        });
      }
      after = current;
    }
    for (const k of Object.keys(after)) {
      g.start[k] += before[k];
      g.end[k] += after[k];
    }
  }
  function finish() {
    for (const person of doc.people)
      if (planFor(doc.plans, person.id, period)?.method === 'manual') group(person, period);
    const rows = new Map();
    for (const g of buckets.values()) {
      if (!g.details.length && !(g.origin === period && g.plan?.method === 'manual')) continue;
      const p = doc.people.find((x) => x.id === g.id) || g;
      if (![p.name, p.code].join(' ').toLowerCase().includes(filter.trim().toLowerCase())) continue;
      if (!rows.has(g.id))
        rows.set(g.id, {
          id: g.id,
          name: p.name,
          code: p.code,
          bills: 0,
          sales: 0,
          returns: 0,
          net: 0,
          incentive: 0,
          groups: [],
        });
      const row = rows.get(g.id);
      const amount = earned(g.plan, g.end) - (g.origin === period ? 0 : earned(g.plan, g.start));
      row.bills += g.bills;
      row.sales += g.sales;
      row.returns += g.returns;
      row.net += g.sales - g.returns;
      row.incentive += amount;
      row.groups.push({ ...g, amount });
    }
    return {
      period,
      rows: [...rows.values()].sort((a, b) => b.net - a.net),
      exceptions: [...new Set(exceptions)],
    };
  }
  return { add, finish };
}
async function report(db, s, doc, period, zone, filter) {
  const calc = aggregate(doc, period, zone, filter);
  // Older invoices in the same earning month participate in the original
  // threshold even when only one was returned this month.
  const projection = {
    salesperson_origin: 1,
    sales_id: 1,
    salesperson_credit: 1,
    items: 1,
    items_return: 1,
    sale_process: 1,
    is_deleted: 1,
    sale_extra_discount: 1,
    loyalty_redeem_value: 1,
    coupon_discount_value: 1,
  };
  // Limit the detailed read to months that can affect the result. Pad UTC
  // bounds by one day and use local business dates to trim the edges.
  function range(value) {
    const [year, m] = value.split('-').map(Number);
    return { $gte: new Date(Date.UTC(year, m - 1, 0)), $lt: new Date(Date.UTC(year, m, 2)) };
  }
  const origins = new Set([period]);
  const sales = db.collection('sales');
  const refunds = sales.find(
    {
      ...s,
      'salesperson_credit.at': { $exists: true },
      'items_return.returnArray.returnDate': range(period),
    },
    { projection: { 'salesperson_credit.at': 1 } }
  );
  for await (const r of refunds) origins.add(monthOf(new Date(r.salesperson_credit.at), zone));
  const cursor = sales.find(
    { ...s, $or: [...origins].map((m) => ({ 'salesperson_credit.at': range(m) })) },
    { projection }
  );
  for await (const sale of cursor) calc.add(sale);
  return calc.finish();
}
module.exports = { original, report, aggregate, earned, planFor };
