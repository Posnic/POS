'use strict';
const { Receipt, COLUMNS } = require('./escpos-receipt');
// Fast mode accepts printable text only, never embedded printer commands.
function renderFastReceipt(lines, paper) {
  if (!COLUMNS[paper] || !Array.isArray(lines) || !lines.length || lines.length > 5000) throw new Error('Invalid fast receipt');
  // Fast lines are already ASCII. Downloaded glyphs can corrupt output
  // on printers that do not implement the programmable character set.
  const receipt = new Receipt(paper, { glyphs: false });
  const columns = receipt.paper === '80' ? 45 : receipt.width;
  // Increase height only. Double width would wrap the amount column.
  if (receipt.paper === '80') receipt.size(0, 1).bold(true);
  let size = 0;
  for (const value of lines) {
    if (typeof value !== 'string' || /[^\x20-\x7e]/.test(value)) throw new Error('Fast receipt requires printable text');
    size += value.length;
    if (size > 200000) throw new Error('Fast receipt is too long');
    let remaining = value;
    while (remaining.length > columns) {
      let cut = remaining.lastIndexOf(' ', columns);
      if (cut < 1) cut = columns;
      receipt.line(remaining.slice(0, cut));
      remaining = remaining.slice(cut).trimStart();
    }
    receipt.line(remaining);
  }
  if (receipt.paper === '80') receipt.size().bold(false);
  receipt.cut(); // Includes one line of clearance for the cutter.
  return receipt.build();
}
module.exports = { renderFastReceipt };
