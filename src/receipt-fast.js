'use strict';
const { Receipt, COLUMNS } = require('./escpos-receipt');
// Fast mode accepts printable text only, never embedded printer commands.
function renderFastReceipt(lines, paper, boldRows = []) {
  if (!COLUMNS[paper] || !Array.isArray(lines) || !lines.length || lines.length > 5000) throw new Error('Invalid fast receipt');
  // Fast lines are already ASCII. Downloaded glyphs can corrupt output
  // on printers that do not implement the programmable character set.
  const receipt = new Receipt(paper, { glyphs: false });
  const columns = receipt.paper === '80' ? 45 : receipt.width;
  // Normal proportions with a 36-dot baseline pitch on common thermal printers.
  const emphasis = new Set(Array.isArray(boldRows) ? boldRows.slice(0, lines.length) : []);
  receipt.size().raw(0x1b, 0x33, 36);
  let bold = false;
  let size = 0;
  for (const [index, value] of lines.entries()) {
    const next = emphasis.has(index);
    if (next !== bold) receipt.bold(next);
    bold = next;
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
  if (bold) receipt.bold(false);
  receipt.raw(0x1b, 0x32); // Restore default line spacing before feeding.
  receipt.cut(); // Includes one line of clearance for the cutter.
  return receipt.build();
}
module.exports = { renderFastReceipt };
