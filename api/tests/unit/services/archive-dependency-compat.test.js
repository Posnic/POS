'use strict';

const ExcelJS = require('exceljs');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const excelRequire = createRequire(require.resolve('exceljs'));
const archiveRequire = createRequire(excelRequire.resolve('archiver'));
const archiveUtils = archiveRequire('archiver-utils');

test('patched archive dependencies preserve workbook export and import', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sales');
  sheet.addRow(['Item', 'Quantity', 'Amount']);
  sheet.addRow(['Test item', 2, 30.5]);
  const buffer = await workbook.xlsx.writeBuffer();
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(buffer);
  expect(restored.getWorksheet('Sales').getRow(2).values.slice(1)).toEqual(['Test item', 2, 30.5]);
});

test('legacy archive utilities work with patched glob and honor ignore paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-archive-{test}-'));
  try {
    fs.writeFileSync(path.join(dir, 'public.txt'), 'test');
    fs.writeFileSync(path.join(dir, 'private.txt'), 'test');
    const files = archiveUtils.file.expand(
      { cwd: dir, ignore: [path.join(dir, 'private.txt').replace(/\\/g, '/')] },
      '*.txt'
    );
    expect(files).toEqual(['public.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
