'use strict';

// Shared GSTR-1 B2B grouping. The legacy endpoint supplies numbers, the
// working paper supplies exact strings and groups by source identity.
function b2b(rows) {
  const byCtin = new Map();
  for (const row of rows) {
    const { ctin, inum, idt, val, pos, detail } = row;
    if (!inum) continue;
    if (!byCtin.has(ctin)) byCtin.set(ctin, new Map());
    const invoices = byCtin.get(ctin);
    const key = row.sourceKey ?? inum;
    if (!invoices.has(key))
      invoices.set(key, { inum, idt, val, pos, rchrg: 'N', inv_typ: 'R', itms: [] });
    const invoice = invoices.get(key);
    invoice.itms.push({ num: invoice.itms.length + 1, itm_det: detail });
  }
  return Array.from(byCtin, ([ctin, invoices]) => ({ ctin, inv: [...invoices.values()] }));
}
module.exports = { b2b };
