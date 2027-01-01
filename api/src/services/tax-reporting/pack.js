'use strict';
const Excel = require('exceljs');
const PDF = require('pdfkit');
const moment = require('moment-timezone');

function sections(report) {
  const { scope, period, observedTotals, totals, registers } = report;
  const local = (date) => moment(date).tz(period.timezone).format('YYYY-MM-DD HH:mm:ss Z');
  const overview = [
    ['Registration', scope.registrationId],
    ['Branches', scope.branchIds.join(', ')],
    ['Currency', scope.currency],
    ['Period', period.from + ' to ' + period.through],
    ['Timezone', period.timezone],
    ['Read started', report.cutoff],
    ['Status', report.status],
    ['Review', report.review],
    ['Software version', report.softwareVersion],
    ['Schema version', report.schemaVersion],
    ['Source warning', report.sourceWarning],
    ['Evidence SHA-256', report.fingerprint],
    ['Basis', 'Invoice date. Preparation only. No filing or automatic credit.'],
  ];
  const result = [
    ['Overview', ['Field', 'Value'], overview],
    [
      'Totals',
      ['Register', 'Evidence', 'Documents', 'Net', 'Tax', 'Gross'],
      Object.keys(totals).flatMap((key) =>
        [
          ['Observed', observedTotals[key]],
          ['Complete', totals[key]],
        ].map(([label, t]) => [key, label, t.documents, t.net, t.tax, t.gross])
      ),
    ],
  ];
  for (const [key, rows] of Object.entries(registers)) {
    result.push([
      key,
      [
        'Source ID',
        'Type',
        'Original',
        'Business date',
        'Branch',
        'Number',
        'Party',
        'Tax ID',
        'Place',
        'Net',
        'Tax',
        'Round off',
        'Gross',
        'Difference',
        'Tax evidence',
        'Revision',
        'Classification',
        'Supplier invoice',
        'Supplier invoice date',
        'Adjustment reason',
      ],
      rows.map((r) => [
        r.sourceId,
        r.type,
        r.originalSourceId,
        local(r.documentDate),
        r.branchId,
        r.number,
        r.party,
        r.partyTaxId,
        r.place,
        r.net,
        r.tax,
        r.adjustment,
        r.gross,
        r.difference,
        r.taxEvidence,
        r.revision,
        r.classification,
        r.supplierInvoice,
        r.supplierDate,
        r.reason,
      ]),
    ]);
  }
  function* details() {
    for (const rows of Object.values(registers))
      for (const r of rows)
        for (const l of r.lines) {
          yield [
            r.source,
            r.sourceId,
            r.branchId,
            l.lineId,
            l.name,
            l.quantity,
            l.unit,
            l.hsn,
            l.nature,
            l.rate,
            l.discount,
            l.net,
            l.tax,
            l.heads.cgst,
            l.heads.sgst,
            l.heads.igst,
            l.heads.cess,
            l.uqc,
          ];
        }
  }
  result.push([
    'Lines',
    [
      'Source',
      'ID',
      'Branch',
      'Line',
      'Name',
      'Quantity',
      'Unit',
      'HSN',
      'Nature',
      'Rate',
      'Discount',
      'Net',
      'Tax',
      'CGST',
      'SGST',
      'IGST',
      'Cess',
      'UQC',
    ],
    details(),
  ]);
  for (const [key, fields] of Object.entries({
    breakdown: [
      'register',
      'type',
      'documents',
      'gross',
      'discount',
      'roundOff',
      'net',
      'tax',
      'igst',
      'cgst',
      'sgst',
      'cess',
    ],
    hsn: [
      'register',
      'classification',
      'nature',
      'hsn',
      'unit',
      'uqc',
      'rate',
      'quantity',
      'net',
      'tax',
      'igst',
      'cgst',
      'sgst',
      'cess',
    ],
    reconciliation: ['register', 'sourceId', 'branchId', 'gross', 'explained', 'difference'],
    movements: [
      'sourceId',
      'branchId',
      'documentDate',
      'type',
      'category',
      'recipient',
      'description',
      'gross',
      'taxEvidence',
      'linked',
    ],
    coverage: ['source', 'complete', 'watermark'],
    exceptions: ['source', 'sourceId', 'lineId', 'code', 'difference'],
    excluded: ['source', 'sourceId', 'reason'],
  }))
    result.push([key, fields, report[key].map((row) => fields.map((field) => row[field]))]);
  return result;
}

async function workbook(report, stream, limit = 1048576) {
  const book = new Excel.stream.xlsx.WorkbookWriter({ stream, useStyles: true });
  for (const [name, headers, rows] of sections(report)) {
    let sheet,
      part = 0,
      count = 0;
    function start() {
      part++;
      sheet = book.addWorksheet(part === 1 ? name : name + ' ' + part, {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      sheet.columns = headers.map((h) => ({ width: h === 'Value' ? 72 : 24 }));
      const head = sheet.addRow(headers);
      head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF134E4A' } };
      head.commit();
      count = 1;
    }
    start();
    for (const values of rows) {
      if (count >= limit) {
        sheet.commit();
        start();
      }
      const cells = values.map((v) => (v == null ? 'Not recorded' : String(v)));
      if (cells.some((v) => v.length > 32767)) throw new RangeError('Excel cell limit exceeded');
      // String cells preserve long identifiers, exact decimals and formula-like labels.
      sheet.addRow(cells).commit();
      count++;
    }
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: count, column: headers.length } };
    sheet.commit();
  }
  await book.commit();
}

function pdf(report, stream) {
  const doc = new PDF({
    size: 'A4',
    margin: 40,
    info: { Title: 'Tax and compliance working paper' },
  });
  doc.on('error', (e) => stream.destroy(e));
  doc.pipe(stream);
  doc.fontSize(18).fillColor('#134e4a').text('Tax and compliance');
  doc.fontSize(10).text('Working paper   /   ' + report.scope.currency + '   /   ' + report.status);
  for (const [name, headers, rows] of sections(report)) {
    if (name === 'Lines') continue;
    if (doc.y > 710) doc.addPage();
    doc.moveDown().fontSize(13).fillColor('#134e4a').text(name);
    doc.fontSize(9).fillColor('#17233a');
    for (const values of rows) {
      const text = values
        .map((v, i) => headers[i] + '  ' + (v ?? 'Not recorded'))
        .join('    |    ');
      if (doc.y + doc.heightOfString(text) > 790 && doc.y > 50) doc.addPage();
      doc.moveDown(0.5);
      require('./pdf-text').write(doc, text);
    }
  }
  doc.end();
}
module.exports = { workbook, pdf };
