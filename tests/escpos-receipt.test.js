const test = require('node:test');
const assert = require('node:assert');
const { renderSale, COLUMNS } = require('../src/escpos-receipt');

/*
 * A receipt is only correct if it fits the paper, and the paper is the one
 * thing these tests can check without a printer. So they decode the byte
 * stream back into the lines a printer would render and measure them.
 *
 * Decoding rather than pattern-matching the buffer matters: control codes are
 * consumed by their own length, so a stray 0x0a inside a command cannot be
 * mistaken for a line break and a line's width is what the paper will see.
 */
const ESC = 0x1b, GS = 0x1d;

test('room service charge is itemized on thermal bills', () => {
  const { buildBillPayload } = require('../api/src/helpers/bill-payload');
  const payload = buildBillPayload({
    sales_id: 'ROOM-207', sales_total: 1050, tax: 0, items: [],
    charges: [{ source: 'room', name: 'Room service charge', percent: 5, amount: 50 }],
  }, {});
  for (const paperWidth of ['58', '80']) {
    const text = decode(renderSale(payload, { paperWidth })).lines.join(' ');
    assert.ok(text.includes('Room service charge'));
    assert.ok(text.includes('(5%)'));
    assert.ok(text.includes('50.00'));
  }
});

test('branch grouping reaches reprints, inclusive VAT and both thermal widths', () => {
  const { buildBillPayload } = require('../api/src/helpers/bill-payload');
  const sale = {
    customer_gst_number: 'A123456789X', sales_sub_total: 1000000, sales_total: 1160000, tax: 160000,
    items: [{ item_name: 'Tile', item_quantity: 1, item_base_price: 1000000,
      sale_inline_item_price: 1160000, tax_type: 'inclusive', item_tax: 160000 }],
  };
  for (const [format, total] of [['auto', '1,160,000.00'], ['indian', '11,60,000.00']]) {
    const bill = buildBillPayload(sale, { country: 'Kenya', currency: 'KES', number_format: format });
    assert.equal(bill.items[0].amount, 1160000);
    assert.equal(bill.subTotal, 1000000);
    assert.deepEqual(bill.taxes, [{ label: 'VAT', amount: 160000 }]);
    assert.ok(bill.customer.includes('KRA PIN: A123456789X'));
    assert.equal(bill.receiptDocument.number_format, format);
    for (const paperWidth of ['58', '80']) {
      assert.ok(decode(renderSale(bill, { paperWidth })).lines.join(' ').includes(total));
    }
  }
  const community = buildBillPayload(sale, { country: 'India' });
  assert.equal(community.numberLocale, undefined);
  assert.equal(community.items[0].amount, 1000000);
});

function decode(buf) {
  const lines = [];
  const notes = [];
  let line = '';
  let i = 0;
  let doubled = false;
  let bold = false;
  const emphasized = new Set();
  const wide = new Set();

  while (i < buf.length) {
    const b = buf[i];
    if (b === ESC) {
      const c = buf[i + 1];
      if (c === 0x40) { notes.push('init'); i += 2; continue; }
      if (c === 0x45) { bold = buf[i + 2] !== 0; i += 3; continue; }
      if (c === 0x61 || c === 0x74) { i += 3; continue; }
      /*
       * ESC & y c1 c2 x d... - a downloaded character, and the only variable
       * length command on a receipt. Its bitmap is arbitrary bytes, so a
       * decoder that skips two and carries on reads the glyph as text and
       * reports lines far wider than the paper. That is what happened here
       * the first time the euro glyph was sent.
       */
      if (c === 0x26) {
        const bands = buf[i + 2];
        const from = buf[i + 3];
        const to = buf[i + 4];
        let at = i + 5;
        for (let ch = from; ch <= to; ch += 1) at += 1 + buf[at] * bands;
        i = at;
        continue;
      }
      /* ESC % n - which character set is in use. */
      if (c === 0x25) { i += 3; continue; }
      if (c === 0x64) { lines.push(line); line = ''; i += 3; continue; }
      if (c === 0x70) { notes.push('drawer'); i += 5; continue; }
      i += 2; continue;
    }
    if (b === GS) {
      const c = buf[i + 1];
      if (c === 0x21) { doubled = buf[i + 2] !== 0; i += 3; continue; }
      if (c === 0x56) { notes.push('cut'); i += 4; continue; }
      i += 2; continue;
    }
    if (b === 0x0a) {
      if (bold) emphasized.add(lines.length);
      if (doubled) wide.add(lines.length);
      lines.push(line);
      line = '';
      i += 1;
      continue;
    }
    line += String.fromCharCode(b);
    i += 1;
  }
  if (line) lines.push(line);
  return { lines, notes, wide, emphasized };
}

const SALE = {
  storeName: 'TONCA SALES CENTRE',
  storeAddress: '12 Main Road, Neermulai, Goa 403001',
  storePhone: '98765 43210',
  gstin: '33AAICP7199L1ZP',
  title: 'SALES RECEIPT',
  billNo: 'Bill #00182',
  date: '31/07/2026 12:21',
  customer: ['Ramesh Kumar', '99441 22334'],
  items: [
    { name: 'ONION', qty: '4.055 kg', amount: 150.03 },
    { name: 'Rice 5kg premium sona masoori basmati', qty: '1 qty', amount: 480 },
  ],
  subTotal: 644.66,
  taxes: [{ label: 'CGST ( 9% )', amount: 29.01 }, { label: 'SGST ( 9% )', amount: 29.01 }],
  total: 703,
  extras: [{ label: 'Payment', value: 'Cash' }, { label: 'Payments/Credits', value: '₹ 800.00' }],
  footer: 'Goods once sold are not returnable after 7 days.',
};

test('stock locations stay off customer receipts while selling units remain visible', () => {
  for (const paperWidth of ['58', '80']) {
    const payload = { ...SALE, stock_locations: ['PRIVATE-RACK-123'], items: [{ name: 'Pipe', qty: '10 ft', amount: 304.8, stock_locations: ['PRIVATE-RACK-123'] }] };
    const text = decode(renderSale(payload, { paperWidth })).lines.join(' ');
    assert.ok(text.includes('10 ft'));
    assert.ok(!text.includes('PRIVATE-RACK-123'));
  }
});

test('no line is wider than the paper, on either roll', () => {
  for (const width of ['58', '80']) {
    const { lines } = decode(renderSale(SALE, { paperWidth: width }));
    for (const line of lines) {
      assert.ok(line.length <= COLUMNS[width],
        `${width}mm: "${line}" is ${line.length} of ${COLUMNS[width]} columns`);
    }
  }
});

test('amounts end flush against the right margin', () => {
  // The failure this guards against printed the amounts off the edge of the
  // paper, so their position is the whole point of the layout.
  for (const width of ['58', '80']) {
    const cols = COLUMNS[width];
    const { lines } = decode(renderSale(SALE, { paperWidth: width }));
    for (const amount of ['644.66', '703.00', '150.03', '480.00', '29.01']) {
      const line = lines.find((l) => l.endsWith(amount));
      assert.ok(line, `${width}mm: no line ends with ${amount}`);
      assert.strictEqual(line.length, cols,
        `${width}mm: "${line}" stops at ${line.length}, not the ${cols}th column`);
    }
  }
});

test('a name too long for the paper wraps instead of being cut', () => {
  const { lines } = decode(renderSale(SALE, { paperWidth: '58' }));
  const joined = lines.join(' ').replace(/\s+/g, ' ');
  assert.ok(joined.includes('Rice 5kg premium sona masoori basmati'),
    'the item name lost its tail: ' + joined);
});

test('the rupee sign becomes Rs., because the code page has no glyph for it', () => {
  // Sent as a byte, U+20B9 truncates to 0xB9 and prints as a superscript one.
  const { lines } = decode(renderSale(SALE, { paperWidth: '80' }));
  const line = lines.find((l) => l.startsWith('Payments/Credits'));
  assert.ok(line.includes('Rs. 800.00'), line);
  assert.ok(!line.includes('¹'), 'a superscript one reached the paper: ' + line);
  assert.strictEqual(line.length, COLUMNS['80'],
    'substituting the symbol moved the amount off the margin: ' + line);
});

test('centered bold headings cannot darken the address, bill number or footer', () => {
  for (const paperWidth of Object.keys(COLUMNS)) {
    const sale = { ...SALE, storeName: 'TEST SHOP', storeAddress: '444 Main Street', footer: 'CHECK 444',
      savings: { rows: [['Item','MRP','Price'], ['Rice','45','44']], highlight: 'Saved 1' } };
    const { lines, emphasized, wide } = decode(renderSale(sale, { paperWidth }));
    for (const label of [sale.storeName, sale.title, sale.savings.highlight]) {
      assert.ok(emphasized.has(lines.indexOf(label)), label);
    }
    for (const label of [sale.storeAddress, sale.billNo, sale.footer]) {
      const row = lines.findIndex(line => line.includes(label));
      assert.ok(row >= 0 && !emphasized.has(row) && !wide.has(row), label + ' on ' + paperWidth);
    }
  }
});

test('thermal totals use normal size and respect explicit emphasis on each roll', () => {
  for (const paperWidth of ['58', '80', '112']) {
    for (const bold of [undefined, false, true]) {
      const sale = { ...SALE, subTotal: 45, total: 47.25, payments: [{ label: 'Cash', amount: 47.25 }], taxes: [{ label: 'Tax', amount: 2.25 }] };
      if (bold !== undefined) {
        sale.receiptDocument = { receipt_designs: { layouts: { [paperWidth]: { blocks: [{ type: 'totals', bold }] } } } };
      }
      const { lines, wide, emphasized } = decode(renderSale(sale, { paperWidth }));
      const index = lines.findIndex(line => line.startsWith('TOTAL'));
      assert.ok(index >= 0);
      assert.match(lines[index], /47[.]25$/);
      assert.equal(wide.has(index), false);
      assert.equal(emphasized.has(index), bold === true);
      const cash = lines.findIndex(line => line.startsWith('Cash'));
      assert.ok(cash > index && !emphasized.has(cash));
      const html = require('../src/receipt-media').saleDocument(sale, paperWidth);
      const style = html.match(/class="pair" style="([^"]+)"><div dir="auto">TOTAL</)[1];
      assert.ok(style.includes('font-size:12px;'));
      assert.equal(style.includes('font-weight:700;'), bold === true);
    }
  }
});

test('a drawer opens only when asked, and the paper is always cut', () => {
  assert.ok(!decode(renderSale(SALE, {})).notes.includes('drawer'));
  assert.ok(decode(renderSale(SALE, { openDrawer: true })).notes.includes('drawer'));
  assert.ok(decode(renderSale(SALE, {})).notes.includes('cut'));
  assert.ok(!decode(renderSale(SALE, { cut: false })).notes.includes('cut'));
});

test('rows the shop added to its own template still print', () => {
  // The receipt template is editable, so anything it carried that this code
  // does not recognise has to survive rather than be dropped.
  const sale = Object.assign({}, SALE, {
    extras: [{ label: 'Loyalty points', value: '128' }],
  });
  const { lines } = decode(renderSale(sale, { paperWidth: '80' }));
  assert.ok(lines.some((l) => l.startsWith('Loyalty points') && l.endsWith('128')));
});

test('nothing optional leaves an empty line behind', () => {
  // A walk-in sale has no customer and no GSTIN; a blank line where a name
  // would go reads as a fault rather than as an absence.
  const bare = { items: [{ name: 'TEA', qty: '1', amount: 10 }], total: 10 };
  const { lines } = decode(renderSale(bare, { paperWidth: '58' }));
  const body = lines.slice(0, lines.findIndex((l) => l.startsWith('TOTAL')));
  assert.ok(!body.some((l) => l.trim() === ''), 'blank line in: ' + JSON.stringify(body));
});

test('UK thermal printer output preserves the VAT registration label',()=>{
 for(const paperWidth of ['58','80']) {
  const {lines}=decode(renderSale({...SALE,gstin:'464448078',taxRegistrationLabel:'VAT No.'},{paperWidth}));
  const text=lines.join('\n');assert.match(text,/VAT No\.: 464448078/);assert.doesNotMatch(text,/GSTIN/);
 }
});
test('native receipt keeps subtotal and final emphasis independent', () => {
  for (const weight of ['normal', 'medium', 'bold', 'black']) {
    const block = { type: 'totals', bold: true, subtotalWeight: 'normal', grandTotalWeight: weight, grandTotalSize: 15 };
    const receiptDocument = { receipt_designs: { layouts: { '80': { blocks: [block] } } } };
    const { lines, emphasized } = decode(renderSale({ ...SALE, receiptDocument }, { paperWidth: '80' }));
    const subtotal = lines.findIndex(line => line.startsWith('Subtotal'));
    const total = lines.findIndex(line => line.startsWith('TOTAL'));
    assert.ok(subtotal >= 0 && total > subtotal);
    assert.equal(emphasized.has(subtotal), false);
    assert.equal(emphasized.has(total), ['bold', 'black'].includes(weight));
    const html = require('../src/receipt-media').saleDocument({ ...SALE, receiptDocument }, '80');
    const style = html.match(/class="pair" style="([^"]+)"><div dir="auto">TOTAL</)[1];
    assert.ok(style.includes('font-size:15px;'));
    assert.ok(style.includes('font-weight:' + ({normal:400, medium:500, bold:700, black:900})[weight] + ';'));
  }
});
