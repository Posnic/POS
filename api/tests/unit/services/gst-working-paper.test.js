'use strict';
const { paper, annual } = require('../../../src/services/tax-reporting/returns');
const {
  importStatement,
  match,
  decision,
} = require('../../../src/services/tax-reporting/statement');
const { buildLedger, SOURCES } = require('../../../src/services/tax-reporting/ledger');
const { SELLER_GSTIN, BUYER_OTHER_STATE_GSTIN } = require('../../fixtures/einvoice');
const period = { from: '2026-04-01', through: '2026-04-30', timezone: 'Asia/Kolkata' };
const scope = {
  tenantId: 'tenant',
  registrationId: SELLER_GSTIN,
  branchIds: ['branch'],
  currency: 'INR',
};
const sources = Object.fromEntries(
  SOURCES.map((k) => [k, { status: 'complete', watermark: 'synthetic' }])
);
const line = {
  lineId: '1',
  net: '100',
  tax: '18',
  quantity: '0.25',
  nature: 'taxable',
  hsn: '85171300',
  unit: 'KGS',
};
const doc = {
  ...scope,
  branchId: 'branch',
  sourceId: 'test',
  documentDate: '2026-04-01T09:00:00+05:30',
  type: 'sale',
  status: 'posted',
  revision: '1',
  gross: '118',
  lines: [line],
};
function run(extra = []) {
  const r = buildLedger({
    scope,
    period,
    sources,
    documents: [doc, { ...doc, type: 'purchase', sourceId: 'purchase' }, ...extra],
  });
  for (const row of [...r.registers.sales, ...r.registers.purchases]) {
    Object.assign(row, {
      number: 'AB/01',
      partyTaxId: BUYER_OTHER_STATE_GSTIN,
      classification: 'B2B',
      supplierInvoice: 'AB/01',
      supplierDate: '2026-04-01',
      place: '29',
    });
    Object.assign(row.lines[0], {
      heads: { cgst: '0', sgst: '0', igst: '18', cess: '0' },
      rate: '18',
      uqc: 'KGS',
    });
  }
  return r;
}
const unknownInward = { net: null, cgst: null, sgst: null, igst: null, cess: null };
test('an unitemised expense cannot turn unknown inward tax into zero or hide a known purchase', () => {
  const expense = {
    ...doc,
    type: 'expense',
    sourceId: 'E1',
    gross: '10.01',
    lines: [],
    taxEvidence: 'notRecorded',
  };
  const r = buildLedger({ scope, period, sources, documents: [expense] });
  const result = paper(r);
  expect(result.issues).toContainEqual(
    expect.objectContaining({ code: 'EXPENSE_TAX_NOT_RECORDED' })
  );
  expect(result.gstr3b.recordedInward).toEqual(unknownInward);
  expect(result.gstr3b.observedInward).toEqual(unknownInward);
  const mixed = run([expense]);
  expect(paper(mixed).gstr3b).toMatchObject({
    observedInward: { net: '100', igst: '18' },
    recordedInward: unknownInward,
    eligibleCredit: null,
    netPayable: null,
  });
});
test.each(['purchases', 'purchaseAdjustments', 'expenses'])(
  'missing %s is distinct from a verified empty register',
  (source) => {
    const input = { scope, period, documents: [], sources };
    const zero = { net: '0', cgst: '0', sgst: '0', igst: '0', cess: '0' };
    expect(paper(buildLedger(input)).gstr3b.recordedInward).toEqual(zero);
    const partial = paper(buildLedger({ ...input, sources: { ...sources, [source]: undefined } }));
    expect(partial.gstr3b.recordedInward).toEqual(unknownInward);
    expect(partial.gstr3b.observedInward).toEqual(unknownInward);
  }
);
test('verified purchase evidence preserves exact heads, including an explicit zero', () => {
  const r = run();
  expect(paper(r).gstr3b.recordedInward).toEqual({
    net: '100',
    cgst: '0',
    sgst: '0',
    igst: '18',
    cess: '0',
  });
  r.registers.purchases[0].lines[0].heads.cess = null;
  expect(paper(r).gstr3b.recordedInward).toMatchObject({ net: '100', igst: '18', cess: null });
});
const inv = {
  inum: 'AB/01',
  dt: '01-04-2026',
  val: 118,
  itcavl: 'Y',
  items: [{ txval: 100, igst: 18, cgst: 0, sgst: 0, cess: 0 }],
};
const input = (invoices = [inv], over = {}) =>
  JSON.stringify({
    data: {
      gstin: SELLER_GSTIN,
      rtnprd: '042026',
      docdata: { b2b: [{ ctin: BUYER_OTHER_STATE_GSTIN, inv: invoices }] },
      ...over,
    },
  });
test('two identical amounts with separate identities remain separate, match never grants credit', () => {
  const r = run();
  const result = match(r, importStatement(input([inv, { ...inv, inum: 'AB/02' }]), r));
  expect(result.rows.map((d) => d.status)).toEqual(['matched', 'missingInBooks']);
  expect(result.reviewedEligibleCredit).toBeNull();
  expect(
    decision(result, result.rows[0].key, 'eligible', 'Checked invoice', 'reviewer').decision
  ).toBe('eligible');
});
test.each([
  [[inv, inv], 'duplicate'],
  [[{ ...inv, val: 120 }], 'mismatch'],
  [[], 'missingInStatement'],
])('review is blocked on unresolved evidence %j', (invoices, status) => {
  const r = run(),
    result = match(r, importStatement(input(invoices), r));
  expect(result.rows[0].status).toBe(status);
  expect(() => decision(result, result.rows[0].key, 'eligible', 'Check', 'staff')).toThrow();
});
test('foreign month and registration rejected and invalid amounts quarantined', () => {
  const r = run();
  for (const over of [{ rtnprd: '052026' }, { gstin: BUYER_OTHER_STATE_GSTIN }])
    expect(() => importStatement(input([inv], over), r)).toThrow();
  expect(importStatement(input([{ ...inv, val: '0.001' }]), r).errors).toHaveLength(1);
  expect(
    importStatement(input().replace('"val":118', '"val":118.000000000000001'), r).errors
  ).toHaveLength(1);
});
test.each([
  ['2024-07-01', '250000', 'b2cs'],
  ['2024-07-01', '250000.01', 'b2cl'],
  ['2024-08-01', '100000', 'b2cs'],
  ['2024-08-01', '100000.01', 'b2cl'],
])('interstate B2C boundary %s %s', (date, gross, section) => {
  const r = run();
  Object.assign(r.registers.sales[0], {
    documentDate: date + 'T12:00:00+05:30',
    gross,
    classification: 'B2C',
    partyTaxId: null,
  });
  expect(paper(r).gstr1[section]).toHaveLength(1);
});
test('tax heads, HSN and missing months', () => {
  const r = run();
  expect(paper(r).gstr1.hsn[0]).toMatchObject({ category: 'B2B', quantity: '0.25', igst: '18' });
  expect(paper(r).gstr3b.eligibleCredit).toBeNull();
  expect(annual([r], 2026).missing).toHaveLength(11);
  expect(annual([r], 2026).complete).toBeNull();
  expect(() => annual([r, r], 2026)).toThrow();
  r.registers.sales[0].place = '33';
  expect(paper(r).issues[0].code).toBe('SPLIT_MISMATCH');
});
const { prepareGst } = require('../../../src/services/tax-reporting/preparation');
test('statement review is append-only, scoped and invalidated by book, outlet and file changes', async () => {
  const events = [];
  const history = {
    insertOne: jest.fn(async (event) => events.push(event)),
    find: ({ batch }) => ({
      sort: () => ({ toArray: async () => events.filter((e) => e.batch === batch) }),
    }),
  };
  const r = run();
  r.fingerprint = 'original';
  const req = {
    db: { collection: () => history },
    user: { _id: 'staff' },
    query: {},
    body: { month: '2026-04', statement: input() },
  };
  const prepare = () => prepareGst(req, async () => r);
  const { gstr2b } = await prepare();
  req.body.review = {
    batch: gstr2b.batch,
    key: gstr2b.rows[0].key,
    choice: 'deferred',
    reason: 'Check evidence',
  };
  expect((await prepare()).gstr2b.rows[0].decision).toBe('deferred');
  expect(history.insertOne).toHaveBeenCalledWith(
    expect.objectContaining({ batch: gstr2b.batch }),
    expect.objectContaining({ writeConcern: { j: true } })
  );
  req.body.review.choice = 'blocked';
  expect((await prepare()).gstr2b.events).toHaveLength(2);
  req.body.statement += ' ';
  await expect(prepare()).rejects.toMatchObject({ status: 409 });
  req.body.statement = input();
  r.scope = { ...scope, branchIds: ['other'] };
  await expect(prepare()).rejects.toMatchObject({ status: 409 });
  r.scope = scope;
  r.fingerprint = 'updated';
  await expect(prepare()).rejects.toMatchObject({ status: 409 });
  delete req.body.review;
  expect((await prepare()).gstr2b.rows[0].decision).toBe('unreviewed');
  expect(events).toHaveLength(2);
});
test('April-March uses full local months and blocks complete totals for incomplete coverage', async () => {
  const months = [];
  const prepare = await prepareGst(
    { query: {}, body: { month: '2027-01', yearly: true } },
    async ({ query }) => {
      months.push(query.from);
      return { ...run(), period: { ...period, ...query }, status: 'needsAttention' };
    }
  );
  expect(new Set(months).size).toBe(12);
  expect(prepare.annual.months.at(-1).period.through).toBe('2027-03-31');
  expect(prepare.annual.incomplete).toHaveLength(12);
  expect(prepare.annual.complete).toBeNull();
});
test('signed notes reduce the tax heads and HSN quantity once', () => {
  const r = run(),
    row = r.registers.sales[0];
  r.registers.sales.push({
    ...row,
    type: 'saleCredit',
    number: 'CR/01',
    noteNumber: 'CR/01',
    sourceId: 'credit',
    originalSourceId: row.sourceId,
    gross: '-118',
    lines: [
      {
        ...row.lines[0],
        net: '-100',
        quantity: '-0.25',
        tax: '-18',
        heads: { igst: '-18', cgst: '0', sgst: '0', cess: '0' },
      },
    ],
  });
  const result = paper(r);
  expect(result.gstr1.cdnr).toHaveLength(1);
  expect(result.gstr1.hsn[0]).toMatchObject({ quantity: '0', igst: '0' });
  expect(result.gstr3b.outward[0].net).toBe('0');
});
