'use strict';
const { sum, negate } = require('./decimal');

// Aggregate signed line evidence only. Document-level amounts are counted once.
function summaries(registers) {
  const byCode = new Map(),
    byType = new Map(),
    reconciliation = [];
  const headKeys = ['igst', 'cgst', 'sgst', 'cess'];
  function add(map, dimensions, values) {
    const id = JSON.stringify(dimensions);
    let row = map.get(id);
    if (!row) {
      row = { ...dimensions };
      map.set(id, row);
    }
    for (const [k, v] of Object.entries(values)) {
      row[k] = v == null || row[k] === null ? null : sum([row[k] ?? '0', v]);
    }
  }
  for (const [register, rows] of Object.entries(registers)) {
    for (const row of rows) {
      const key = { register, type: row.type };
      add(byType, key, {
        documents: '1',
        gross: row.gross,
        roundOff: row.adjustment,
        net: row.net,
        tax: row.tax,
      });
      for (const l of row.lines) {
        const components = Object.fromEntries(headKeys.map((h) => [h, l.heads[h] ?? null]));
        add(byType, key, { discount: l.discount, ...components });
        add(
          byCode,
          {
            register,
            classification: row.classification,
            nature: l.nature,
            hsn: l.hsn,
            unit: l.unit,
            uqc: l.uqc,
            rate: l.rate,
          },
          { quantity: l.quantity, net: l.net, tax: l.tax, ...components }
        );
      }
      const explained = row.net == null ? null : sum([row.net, row.tax, row.adjustment]);
      reconciliation.push({
        register,
        sourceId: row.sourceId,
        branchId: row.branchId,
        gross: row.gross,
        explained,
        difference: explained === null ? null : sum([row.gross, negate(explained)]),
      });
    }
  }
  return { breakdown: [...byType.values()], hsn: [...byCode.values()], reconciliation };
}
module.exports = { summaries };
