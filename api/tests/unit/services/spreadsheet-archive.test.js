'use strict';

const ExcelJS = require('exceljs');
const { PassThrough } = require('stream');

test('spreadsheet exports round-trip names, amounts and formulas through the archive libraries', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Orders');
  sheet.addRow(['Order', 'Product', 'Quantity', 'Price', 'Amount']);
  sheet.addRow(['H261101-1', 'Soap 青檸 ×2', 2, 37.5, { formula: 'C2*D2', result: 75 }]);
  sheet.getCell('E2').numFmt = '0.00';
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(await workbook.xlsx.writeBuffer());
  const row = restored.getWorksheet('Orders');
  expect(row.getCell('B2').value).toBe('Soap 青檸 ×2');
  expect(row.getCell('E2').value).toEqual({ formula: 'C2*D2', result: 75 });
  expect(row.getCell('E2').numFmt).toBe('0.00');
});

test('streaming spreadsheet exports remain readable after the archive upgrade', async () => {
  const stream = new PassThrough();
  const chunks = [];
  stream.on('data', (chunk) => chunks.push(chunk));
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true });
  const sheet = workbook.addWorksheet('Sales');
  for (let i = 1; i <= 50; i++) sheet.addRow([`ORDER-${i}`, i, 12.5]).commit();
  await workbook.commit();
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(Buffer.concat(chunks));
  expect(restored.getWorksheet('Sales').rowCount).toBe(50);
  expect(restored.getWorksheet('Sales').getCell('A50').value).toBe('ORDER-50');
});
