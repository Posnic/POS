'use strict';

const path = require('node:path');
const moment = require('moment-timezone');

function periodLabel(schedule, report) {
  const zone = report.range.timezone || schedule.timezone || 'UTC';
  const format = (date) => moment(date).tz(zone).format('D MMM YYYY, HH:mm');
  if (report.range.snapshot)
    return 'As of ' + format(report.range.starting_date) + ' (' + zone + ')';
  return `${format(report.range.starting_date)} to ${format(report.range.ending_date)} (${zone})`;
}

// The scheduled report uses the same columns, precision and coverage notes
// as the interactive view. Repeat headings after every page break.
function drawReportTable(doc, table) {
  const clearance = table.columns[4] === 'Suggested promotion';
  const staff = table.columns[1] === 'Employee' && table.columns[4] === 'Threshold';
  const widths = staff
    ? [90, 120, 150, 64, 74]
    : table.columns[3] === 'Prior closes' && table.columns.length === 5
      ? [144, 93, 66, 76, 119]
      : table.columns[5] === 'Avg. bill'
        ? [136, 82, 82, 72, 44, 82]
        : clearance
          ? [120, 60, 48, 78, 192]
          : table.columns.length === 6
            ? [144, 94, 62, 60, 56, 82]
            : table.columns.length === 3
              ? [108, 94, 296]
              : table.columns.length === 5
                ? [156, 52, 105, 94, 91]
                : [196, 98, 98, 106];
  const labels = table.columns;
  function header() {
    doc
      .fontSize(12)
      .fillColor('#123052')
      .text(table.title, 48, doc.y, { width: 498 })
      .moveDown(0.45);
    line(labels, true);
  }
  function line(values, heading = false) {
    doc.fontSize(heading ? 9 : 10);
    const height =
      12 +
      Math.max(...values.map((value, i) => doc.heightOfString(value, { width: widths[i] - 14 })));
    if (!heading && doc.y + height > doc.page.height - 56) {
      doc.addPage();
      header();
      doc.fontSize(10);
    }
    const y = doc.y;
    if (heading) doc.rect(48, y, 498, height).fill('#eaf2f8');
    let x = 48;
    values.forEach((value, i) => {
      doc.fillColor(heading ? '#36546d' : '#123052').text(value, x + 7, y + 6, {
        width: widths[i] - 14,
        align:
          i && !(staff && i < 3) && !(clearance && i === 4) && !(i === 2 && widths.length === 3)
            ? 'right'
            : 'left',
      });
      x += widths[i];
    });
    doc
      .moveTo(48, y + height)
      .lineTo(546, y + height)
      .strokeColor('#dae5ec')
      .stroke();
    doc.y = y + height;
    doc.x = 48;
  }
  if (doc.y > doc.page.height - 145) doc.addPage();
  header();
  for (const row of table.rows)
    line(
      row.map((value, index) =>
        index > 1 && typeof value === 'number' && Number.isInteger(table.currencyDigits)
          ? value.toFixed(table.currencyDigits)
          : String(value)
      )
    );
  doc
    .moveDown(0.6)
    .fontSize(9)
    .fillColor('#526174')
    .text(table.note || '', 48, doc.y, { width: 498 })
    .moveDown();
}

// Input comes only from the authorized report builder, never a caller URL or file.
async function prepare(schedule, report, { share = false } = {}) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 48 });
  const chunks = [];
  const complete = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.font(path.join(__dirname, '../fonts/DejaVuSansCondensed.ttf'));
  doc
    .fillColor('#123052')
    .fontSize(22)
    .text(
      report.monitorTitle ||
        (schedule.report === 'profit'
          ? 'Profit and loss'
          : schedule.report === 'stock_expiry'
            ? 'Stock approaching expiry'
            : 'Business summary')
    );
  doc
    .moveDown(0.5)
    .fontSize(12)
    .text(report.branch.branch_name || schedule.branch_id);
  doc.moveDown(0.5).fillColor('#526174').fontSize(9).text(periodLabel(schedule, report));
  doc
    .moveDown(1.5)
    .fillColor('#123052')
    .fontSize(11)
    .text(report.answer || '');
  doc.moveDown();
  for (const table of report.tables || []) drawReportTable(doc, table);
  for (const statement of report.statements || []) {
    // Damaged returns and cash book expenses can both precede net profit.
    const rowHeight = 28;
    const height = 40 + statement.rows.length * rowHeight;
    const noteHeight = statement.note
      ? doc.fontSize(9).heightOfString(statement.note, { width: 498 }) + 12
      : 0;
    if (doc.y + height + noteHeight + 21 > doc.page.height - 48) doc.addPage();
    const y = doc.y;
    doc.roundedRect(48, y, 498, height, 8).fill('#f2f6fa');
    doc
      .fillColor('#265578')
      .fontSize(10)
      .text(statement.currency, 64, y + 12);
    statement.rows.forEach(([label, amount], index) => {
      const top = y + 39 + index * rowHeight;
      const total = index === statement.rows.length - 1;
      if (total)
        doc
          .moveTo(64, top - 7)
          .lineTo(530, top - 7)
          .strokeColor('#cadbe6')
          .stroke();
      doc
        .fontSize(total ? 12 : 10)
        .fillColor(total ? '#123052' : '#42576d')
        .text(label, 64, top, { width: 220 })
        .text(amount, 290, top, { width: 240, align: 'right' });
    });
    doc
      .fontSize(9)
      .fillColor('#526174')
      .text(statement.note || '', 48, y + height + 12, { width: 498 });
    doc.y = Math.max(doc.y, y + height + noteHeight + 21);
  }
  if (report.expiryRows?.length) {
    const headings = () => {
      const y = doc.y;
      doc.rect(48, y, 498, 24).fill('#eaf2f8');
      doc
        .fontSize(10)
        .fillColor('#123052')
        .text('Expiry date', 56, y + 6)
        .text('Item and SKU', 149, y + 6)
        .text('On hand', 440, y + 6, { width: 96, align: 'right' });
      doc.y = y + 26;
    };
    if (doc.y > doc.page.height - 130) doc.addPage();
    headings();
    for (const row of report.expiryRows) {
      const label = [row.name || 'Unnamed item', row.sku].filter(Boolean).join(' · ');
      const height = doc.fontSize(10).heightOfString(label, { width: 275 }) + 14;
      if (doc.y + height > doc.page.height - 48) {
        doc.addPage();
        headings();
      }
      const y = doc.y;
      doc
        .fillColor(row.daysRemaining === 0 ? '#a93123' : '#123052')
        .text(row.expiryDate, 56, y + 6, { width: 90 })
        .text(label, 149, y + 6, { width: 275 })
        .text(String(row.quantity), 440, y + 6, { width: 96, align: 'right' });
      doc
        .moveTo(48, y + height)
        .lineTo(546, y + height)
        .strokeColor('#d9e3ef')
        .stroke();
      doc.y = y + height;
    }
    doc.x = 48;
    doc.moveDown();
  }
  if (!report.statements?.length && !(schedule.report === 'low_stock' && report.tables?.length))
    for (const metric of report.metrics || []) {
      doc.fontSize(12).text(`${metric.label}: ${metric.value}`).moveDown(0.5);
    }
  doc
    .moveDown()
    .fillColor('#526174')
    .fontSize(9)
    .text(`Source: ${report.source || 'Sales report'}`);
  doc.end();
  const buffer = await complete;
  const filename = `posnic-summary-${moment(report.range.starting_date)
    .tz(report.range.timezone || schedule.timezone || 'UTC')
    .format('YYYY-MM-DD')}.pdf`;
  let url = null;
  if (share) {
    const { s3Config, uploadObject } = require('../utils/s3');
    if (!s3Config().bucket)
      throw new Error('Configure document sharing before sending report links.');
    // Reuse the receipt sharing path and its unguessable, per-send snapshot keys.
    // No tenant, branch, customer or financial data is exposed in the URL.
    const key = `${process.env.SHARE_LINK_PREFIX || ''}i/${require('node:crypto').randomBytes(24).toString('base64url')}`;
    const uploaded = await uploadObject({
      key,
      body: buffer,
      contentType: 'application/pdf',
      contentDisposition: `inline; filename="${filename}"`,
    });
    url = uploaded.Location;
  }
  return { buffer, filename, url };
}

module.exports = { prepare, periodLabel };
