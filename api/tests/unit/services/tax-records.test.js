'use strict';
const { prepare } = require('../../../src/services/tax-reporting/records');
const { SOURCES } = require('../../../src/services/tax-reporting/ledger');
const scope = { tenantId: 't', branchIds: ['b'], registrationId: 'r', currency: 'INR' };
const period = { from: '2026-02-01', through: '2026-02-28', timezone: 'Asia/Kolkata' };
const sources = Object.fromEntries(
  SOURCES.map((k) => [k, { status: 'complete', watermark: 'local-test' }])
);
const item = {
  quantity: '0.125',
  total_amount: '118.01',
  tax_amount: '18',
  cgst_tax: '9',
  sgst_tax: '9',
  igst_tax: '0',
  discount: '3',
  hsncode: '0012',
  name: '=1+1',
};
const row = {
  license: 't',
  branch_id: 'b',
  registrationId: 'r',
  currencyCode: 'INR',
  _id: '1',
  date: new Date('2026-01-31T18:30:00Z'),
  updated_date: new Date('2026-03-02T00:00:00Z'),
  sale_process: 'Add',
  sales_total: '118.01',
  items: [item],
};
const run = (records) =>
  prepare({
    scope,
    period,
    sources,
    records: { sales: [], purchases: [], expenses: [], ...records },
  });
test('local boundaries, stored evidence, equal amounts and cancelled bills', () => {
  const report = run({
    sales: [
      row,
      { ...row, _id: '2' },
      { ...row, _id: '3', date: new Date('2026-02-28T18:30:00Z') },
      { ...row, _id: '4', payment_status: 'Cancelled' },
    ],
  });
  expect(report.totals.sales).toEqual({ gross: '236.02', tax: '36', net: '200.02', documents: 2 });
  expect(report.registers.sales[0].lines[0]).toMatchObject({
    quantity: '0.125',
    discount: '3',
    hsn: '0012',
    heads: { cgst: '9', sgst: '9' },
  });
  expect(report.excluded).toHaveLength(1);
});
test('separate credit events reverse only once on their local date', () => {
  const event = { returnDate: row.date, returnValue: [item], itemsTotalAmount: '118.01' };
  const sale = {
    ...row,
    sale_process: 'FullReturn',
    items: [],
    items_return: ['a', 'b'].map((returnId) => ({ returnArray: { ...event, returnId } })),
  };
  const report = run({ sales: [sale] });
  expect(report.totals.sales.tax).toBeNull();
  expect(report.observedTotals.sales.gross).toBe('-236.02');
  expect(report.registers.sales[0].lines[0].heads.cgst).toBe('-9');
  expect(report.exceptions).toContainEqual(
    expect.objectContaining({ code: 'ORIGINAL_LINES_UNAVAILABLE' })
  );
  expect(
    run({ sales: [{ ...sale, date: new Date('2025-01-01T00:00:00Z') }] }).totals.sales.tax
  ).toBe('-36');
});
test('two equal purchase amounts do not collapse or grant credit', () => {
  const purchase = { ...row, status: 'received', total_amount: '118.01' };
  const report = run({ purchases: [purchase, { ...purchase, _id: '2' }] });
  expect(report.recordedPurchaseTax).toBe('36');
  expect(report.reviewedEligibleCredit).toBeNull();
  expect(run({ purchases: null }).totals.purchases.tax).toBeNull();
});
test('legacy money out is reviewable, linked payments are not additional expenses', () => {
  const debit = { ...row, items: undefined, type: 'debit', amount: '77' };
  const report = run({
    expenses: [
      debit,
      { ...debit, _id: '2', receiving_id: 'p' },
      { ...debit, _id: '3', classification: 'capital' },
    ],
  });
  expect(report.movements).toHaveLength(2);
  expect(report.observedTotals.expenses).toMatchObject({ gross: '77', tax: null });
});
test.each([{ license: 'other' }, { branch_id: 'other' }])(
  'rejects out of scope records',
  (overrides) => {
    expect(() => run({ sales: [{ ...row, ...overrides }] })).toThrow(/Unauthorised/);
  }
);
test('missing values and currency conflicts block totals', () => {
  for (const override of [
    { currencyCode: 'USD' },
    { items: [{}] },
    { registrationId: 'other' },
    { date: null },
  ]) {
    expect(run({ sales: [{ ...row, ...override }] }).totals.sales.tax).toBeNull();
  }
});
const { PassThrough } = require('node:stream');
const { workbook, pdf } = require('../../../src/services/tax-reporting/pack');
const Excel = require('exceljs');

async function render(writer, sales = [row, { ...row, _id: '2' }, { ...row, _id: '3' }]) {
  const stream = new PassThrough();
  const buffers = [];
  stream.on('data', (chunk) => buffers.push(chunk));
  const done = require('node:stream/promises').finished(stream);
  const report = run({ sales });
  await writer(report, stream, 3);
  await done;
  return Buffer.concat(buffers);
}

test('Excel keeps decimal text, repeated rows, formula-like names and split sheets', async () => {
  const book = new Excel.Workbook();
  await book.xlsx.load(await render(workbook));
  expect(book.getWorksheet('Lines').getCell('E2').value).toBe('=1+1');
  expect(book.getWorksheet('Lines').getCell('L2').value).toBe('100.01');
  expect(book.getWorksheet('Lines 2').getCell('B2').value).toBe('3');
  expect(book.getWorksheet('sales').getCell('M2').value).toBe('118.01');
});
test('PDF and workbook preserve mixed-script names, suffixes and equal amounts', async () => {
  const names = ['QA தமிழ் 客户 END', 'QA plain END'];
  const sales = names.map((customer_name, i) => ({ ...row, _id: String(i + 1), customer_name }));
  const book = new Excel.Workbook();
  await book.xlsx.load(await render(workbook, sales));
  const { parsePdf } = require('../../../src/services/knowledge-pdf-parser');
  const { text } = await parsePdf(await render(pdf, sales));
  names.forEach((name, i) => {
    expect(book.getWorksheet('sales').getCell('G' + (i + 2)).value).toBe(name);
    expect(book.getWorksheet('sales').getCell('M' + (i + 2)).value).toBe('118.01');
    expect(text).toContain(name);
  });
  expect(text).toContain('Gross 236.02');
}, 30000);
test('PDF renders a complete file', async () => {
  const data = await render(pdf);
  expect(data.subarray(0, 5).toString()).toBe('%PDF-');
  expect(data.subarray(-10).toString()).toContain('%%EOF');
});
const {
  originalTaxSnapshot,
  scopeSnapshot,
} = require('../../../src/services/tax-reporting/snapshot');
test('first return freezes original sales and purchase evidence for later credits', () => {
  const snapshot = originalTaxSnapshot(row);
  expect(snapshot.items[0].hsncode).toBe('0012');
  const changed = {
    ...row,
    original_tax_snapshot: snapshot,
    items: [],
    sale_process: 'FullReturn',
    items_return: [
      {
        returnArray: {
          returnDate: row.date,
          returnId: 'return1',
          itemsTotalAmount: '118.01',
          returnValue: [item],
        },
      },
    ],
  };
  expect(originalTaxSnapshot(changed)).toBeNull();
  const result = run({ sales: [changed] });
  expect(result.observedTotals.sales).toEqual({ documents: 2, gross: '0', net: '0', tax: '0' });
  expect(result.hsn[0]).toMatchObject({ quantity: '0', tax: '0', cgst: '0' });
  const purchase = {
    ...changed,
    receiving_status: 'FullReturn',
    original_tax_snapshot: { ...snapshot, total_amount: '118.01' },
  };
  expect(run({ purchases: [purchase] }).observedTotals.purchases.tax).toBe('0');
  expect(
    run({
      purchases: [{ ...purchase, original_tax_snapshot: { ...snapshot, license: 'elsewhere' } }],
    }).exceptions
  ).toContainEqual(expect.objectContaining({ code: 'ORIGINAL_SCOPE_CONFLICT' }));
});
test.each(['sales', 'purchases'])('%s isolates partial credits by saved currency', (source) => {
  const original = { ...row, total_amount: row.sales_total };
  const event = {
    returnId: 'partial',
    returnDate: row.date,
    returnValue: [
      { ...item, total_amount: '59', tax_amount: '9', cgst_tax: '4.5', sgst_tax: '4.5' },
    ],
    itemsTotalAmount: '59',
  };
  const snapshot = originalTaxSnapshot(original);
  const read = (saved, credit) =>
    run({
      [source]: [
        {
          ...original,
          sale_process: 'PartialReturn',
          receiving_status: 'PartialReturn',
          original_tax_snapshot: { ...snapshot, ...saved },
          items_return: [{ returnArray: { ...event, ...credit } }],
        },
      ],
    });
  expect(read().observedTotals[source].gross).toBe('59.01');
  const conflict = read({ currencyCode: 'USD' });
  expect(conflict.registers[source]).toHaveLength(0);
  expect(conflict.exceptions).toContainEqual(
    expect.objectContaining({ code: 'ORIGINAL_SCOPE_CONFLICT' })
  );
  const credit = read({}, { currencyCode: 'USD' });
  expect(credit.observedTotals[source].gross).toBe('118.01');
  expect(credit.totals[source].tax).toBeNull();
  expect(credit.exceptions).toContainEqual(
    expect.objectContaining({ code: 'INVALID_RETURN_EVIDENCE' })
  );
});
test('capture known tax identity only', () => {
  expect(scopeSnapshot({})).toEqual({});
  expect(
    scopeSnapshot({
      branch_gstin_number: ' R ',
      currency_value: [{ currency_text: 'INR' }],
      time_zone: 'Asia/Kolkata',
    })
  ).toEqual({ registrationId: 'R', tax_currency: 'INR', tax_timezone: 'Asia/Kolkata' });
});
test('dated debit and credit adjustments use the original document only as a link', () => {
  const note = {
    date: row.date,
    number: 'C1',
    kind: 'credit',
    _id: 'adjust',
    items: [item],
    total: '118.01',
    status: 'posted',
  };
  const original = { ...row, date: new Date('2025-02-01T12:00:00Z'), tax_adjustments: [note] };
  const debit = { ...note, _id: 'debit', kind: 'debit', number: 'D1' };
  const result = run({
    sales: [original],
    purchases: [{ ...original, status: 'received', tax_adjustments: [debit] }],
  });
  expect(result.totals.sales.gross).toBe('-118.01');
  expect(result.totals.purchases.tax).toBe('18');
  expect(result.registers.sales[0].originalSourceId).toBe('1');
  expect(
    run({ sales: [{ ...original, tax_adjustments: [note, note] }] }).totals.sales.tax
  ).toBeNull();
});

test('day close and tax registers agree on discounted sales, exclusions and partial table payments', () => {
  const { registerSaleContribution } = require('../../../src/services/business-register-metrics');
  const branch = {
    id: 'a'.repeat(24),
    license: 'b'.repeat(24),
    currency: 'INR',
    currencyDigits: 2,
    timezone: period.timezone,
  };
  const close = {
    branchId: branch.id,
    sessionId: 'c'.repeat(24),
    openedAt: '2026-01-31T18:29:00Z',
    closedAt: '2026-01-31T19:31:00Z',
  };
  const sales = [
    {},
    { sale_process: 'KOT', payment_status: 'Partialy Paid' },
    { sale_process: 'Partial' },
    { sale_process: 'KOT', payment_status: 'Unpaid' },
    { sale_process: 'Cancel' },
    { training: 'true' },
    { is_training: true },
    { is_deleted: true },
    { deleted: true },
  ].map((changes, i) => ({
    ...row,
    _id: String(i + 1).padStart(24, '0'),
    branch_id: branch.id,
    license: branch.license,
    updated_date: row.date,
    cashregister_id: close.sessionId,
    items: [{ ...item, item_discount: '1' }],
    ...changes,
  }));
  const billed = sales.reduce(
    (total, sale) => total + registerSaleContribution(sale, branch, close).billedSalesMinor,
    0
  );
  const result = prepare({
    scope: { ...scope, tenantId: branch.license, branchIds: [branch.id] },
    period,
    sources,
    records: { sales, purchases: [], expenses: [] },
  });
  expect(result.totals.sales.gross).toBe('354.03');
  expect(billed).toBe(35403);
  expect(result.breakdown[0].discount).toBe('9');
  expect(result.excluded).toHaveLength(6);
});

test.each(['sales', 'purchases'])(
  '%s rejects conflicting currency aliases on documents and adjustments',
  (source) => {
    const document = {
      ...row,
      ...(source === 'purchases' ? { status: 'received', total_amount: '118.01' } : {}),
    };
    const read = (record) => run({ [source]: [record] });
    const mixed = read({ ...document, currency: 'USD' });
    expect(mixed.registers[source]).toHaveLength(0);
    expect(mixed.exceptions).toContainEqual(
      expect.objectContaining({ code: 'HISTORICAL_SCOPE_CONFLICT' })
    );
    expect(read({ ...document, currency: 'INR' }).totals[source].gross).toBe('118.01');

    const note = {
      date: row.date,
      number: 'C1',
      kind: 'credit',
      _id: 'valid',
      items: [item],
      total: '118.01',
      status: 'posted',
      currencyCode: 'INR',
    };
    for (const field of ['currency', 'tax_currency']) {
      const report = read({
        ...document,
        date: new Date('2025-02-01T12:00:00Z'),
        tax_adjustments: [
          { ...note, number: 'C2', _id: 'invalid', [field]: 'USD' },
          { ...note, [field]: 'INR' },
        ],
      });
      expect(report.registers[source]).toHaveLength(1);
      expect(report.observedTotals[source].gross).toBe('-118.01');
      expect(report.totals[source].gross).toBeNull();
      expect(report.exceptions).toContainEqual(
        expect.objectContaining({ code: 'INVALID_ADJUSTMENT_EVIDENCE' })
      );
    }
  }
);

test.each(['sales', 'purchases'])(
  '%s rejects a different saved registration before applying later credits',
  (source) => {
    const original = { ...row, date: new Date('2026-01-01T12:00Z'), total_amount: row.sales_total };
    const saved = originalTaxSnapshot(original);
    const report = (snapshot, event = {}, fields = {}) =>
      run({
        [source]: [
          {
            ...original,
            sale_process: 'PartialReturn',
            receiving_status: 'PartialReturn',
            original_tax_snapshot: { ...saved, ...snapshot },
            items_return: [
              {
                returnArray: {
                  returnId: 'later',
                  returnDate: row.date,
                  returnValue: [item],
                  itemsTotalAmount: row.sales_total,
                  ...event,
                },
              },
            ],
            ...fields,
          },
        ],
      });
    expect(report({}, { registrationId: 'r' }).observedTotals[source].gross).toBe('-118.01');
    for (const conflict of [
      { registrationId: 'other' },
      { branch_gstin_number: 'other' },
      { branch_id: 'other' },
      { license: 'other' },
      { _id: 'other' },
      { date: row.date },
    ]) {
      const invalid = report(conflict);
      expect(invalid.registers[source]).toHaveLength(0);
      expect(invalid.exceptions).toContainEqual(
        expect.objectContaining({ code: 'ORIGINAL_SCOPE_CONFLICT' })
      );
    }
    for (const field of ['registrationId', 'branch_gstin_number']) {
      expect(report({}, { [field]: 'other' }).registers[source]).toHaveLength(0);
    }
    expect(report({}, {}, { branch_gstin_number: 'other' }).registers[source]).toHaveLength(0);
  }
);
