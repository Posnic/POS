'use strict';
/*
 * Receipts as ESC/POS commands.
 *
 * The desktop app used to print receipts by handing HTML to the Windows
 * driver. That works in a browser because the print dialog quietly scales the
 * page to fit; a silent print has no such rescue, so the layout had to be
 * exactly right and it never was.
 *
 * A thermal printer does not want a page. It wants characters and a handful of
 * control codes, and it has a fixed number of columns:
 *
 *   58mm roll   32 characters   384 dots
 *   80mm roll   48 characters   576 dots
 *
 * Laying out to columns instead of millimetres removes every question about
 * scaling, driver page sizes and CSS. A line either fits in 48 characters or
 * it does not, and that is decidable here rather than on the paper.
 *
 * The browser keeps printing HTML, which is what its users already have.
 */

const ESC = 0x1b;
const GS = 0x1d;

// Columns at Font A. Font B is narrower but harder to read on a receipt a
// customer has to check at a counter.
const COLUMNS = { '58': 32, '80': 48, '112': 69 };

/*
 * The same paper, measured in dots.
 *
 * A receipt printer is 203dpi, which is 8 dots per mm, so 72mm of printable
 * paper at 80mm is 576 dots and 48mm at 58mm is 384. That is also 12 dots
 * per character, which is where 48 and 32 columns come from - the two tables
 * are the same measurement written twice, and they have to agree.
 */
const DOTS = { '58': 384, '80': 576, '112': 832 };

/*
 * Text a thermal printer can actually render.
 *
 * The printer is set to code page 1252, which has no rupee sign: U+20B9 sent
 * as a byte becomes 0xB9, a superscript one, so "₹ 800.00" prints as
 * "¹ 800.00". Nor does it have the curly quotes and en-dashes that arrive with
 * text pasted into a shop's receipt template from a word processor.
 *
 * So the substitutions happen here, in characters, before anything is laid
 * out. Doing it at the byte stage instead would be too late: "Rs." is three
 * characters where "₹" was one, and pair() has already counted the columns by
 * then, which would push every amount one place off the right margin.
 */
/*
 * A SYMBOL THE PRINTER DOES NOT HAVE, TAUGHT TO IT.
 *
 * The font has no euro and `ESC t` does nothing here, so for a while the
 * receipt spelled it "EUR". A shop in Italy reading its own totals as
 * "EUR13.00" is correct and looks like a workaround, because it was one.
 *
 * But a thermal printer draws dots, and ESC/POS has a command for exactly
 * this: `ESC &` downloads a bitmap into a character slot and `ESC % 1`
 * switches the user-defined set on, after which that slot prints the bitmap
 * as an ordinary character. One column wide, so none of the 48-column
 * arithmetic below changes - which is the whole reason to do it this way
 * rather than as a raster image, which would break the line.
 *
 * PROVED ON A REAL POS-80C before this shipped, because `ESC t` looked just
 * as standard on paper and turned out to be ignored. The probe that settled
 * it is tests/tools/can-this-printer-learn-a-euro.js, and it checks the part
 * that would be unshippable if it failed: that the printer LEAVES the
 * user-defined set again afterwards. One that stayed in it would garble
 * every receipt after this one.
 *
 * The slot is a backtick: the one printable ASCII character that never
 * legitimately appears on a receipt, so borrowing it costs nothing. Any
 * backtick in a shop's own text is removed before this, so a stray one
 * cannot turn into a currency symbol.
 *
 * A printer that ignores the download prints whatever its ROM has in that
 * slot instead, which is why `symbolGlyphs: false` exists and spells the
 * word again.
 */
const GLYPH_SLOT = 0x60;

/* 12 dots wide and 24 tall, which is Font A. Drawn as rows because that is
   how a person checks it; transposed to columns for the printer below. The
   two bars overhang the C deliberately - at receipt size that overhang is
   what stops it reading as a C with stripes. */
const EURO = [
  '............',
  '............',
  '............',
  '.....######.',
  '....########',
  '...###....##',
  '...##.......',
  '..###.......',
  '..###.......',
  '############',
  '############',
  '..###.......',
  '..###.......',
  '############',
  '############',
  '..###.......',
  '..###.......',
  '...##.......',
  '...###....##',
  '....########',
  '.....######.',
  '............',
  '............',
  '............',
];

/**
 * `ESC & y c1 c2 x d...` - y bytes tall, one slot, x columns, then x*y bytes
 * read top to bottom with the most significant bit at the top.
 */
function downloadGlyph(rows, slot) {
  const bands = rows.length / 8;
  const width = rows[0].length;
  const data = [];
  for (let col = 0; col < width; col++) {
    for (let band = 0; band < bands; band++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        if (rows[band * 8 + bit][col] === '#') byte |= 0x80 >> bit;
      }
      data.push(byte);
    }
  }
  return Buffer.from([ESC, 0x26, bands, slot, slot, width, ...data]);
}

/*
 * EVERYTHING THAT REACHES THE PAPER IS ASCII.
 *
 * This used to send `ESC t 16` to select WPC1252 and then write bytes above
 * 0x7E - 0x80 for a euro, 0xE0 for an a-grave - on the strength of a
 * datasheet. A POS-80C printed "EUR13.00" as "C13.00" with a cedilla, which
 * is 0x80 in PC437, the page it had never left.
 *
 * A probe settled it: eighteen candidate pages selected in turn, each
 * followed by the same three bytes, and EVERY ROW PRINTED IDENTICALLY. The
 * printer does not implement `ESC t`. It is not a numbering difference and
 * not a missing page - the command does nothing.
 *
 * That is the common case, not a broken unit. These printers are built to a
 * price against a spec they implement in part, and there is no way to ask
 * one what it supports. So nothing above 0x7E is ever sent. An accent lost
 * is a word a customer can still read; a byte the printer renders from some
 * other table is a receipt with Greek letters in the shop's address, which
 * is what "Citta" would have become.
 *
 * THE COST IS REAL AND IT IS THE RIGHT TRADE. "Perche" is not "Perche" with
 * an accent, and a shop in Italy or France or Germany will notice. But it
 * is their own word, spelled flat, on every printer they might ever buy -
 * against the alternative, which is correct on the printers that honour a
 * command and mojibake on the ones that do not, with no way to tell which
 * they have until a customer complains.
 */
const SUBSTITUTIONS = [
  [/[\u20b9\u20a8]/g, 'Rs.'], // rupee sign, and the older Rs ligature
  // euro is handled per-receipt: a taught glyph, or the code when it cannot be
  [/\u00a3/g, 'GBP'],
  [/\u00a5/g, 'JPY'],
  [/\u00a2/g, 'c'],
  [/[\u2018\u2019\u201b\u2032]/g, "'"],
  [/[\u201c\u201d\u2033]/g, '"'],
  [/[\u2013\u2014\u2212\u2010\u2011]/g, '-'],
  [/\u2026/g, '...'],
  [/[\u00a0\u2007\u202f]/g, ' '],
  [/\u2022/g, '*'],
  [/\u2122/g, '(TM)'],
  [/\u00ae/g, '(R)'],
  [/\u00a9/g, '(C)'],
  [/\u2030/g, 'o/oo'],
  [/[\u2020\u2021]/g, '+'],
  [/\u00d7/g, 'x'],
  [/[\u00f7]/g, '/'],
  [/[\u00bd]/g, '1/2'],
  [/[\u00bc]/g, '1/4'],
  [/[\u00be]/g, '3/4'],
  [/[\u00ab\u2039]/g, '<'],
  [/[\u00bb\u203a]/g, '>'],
];

/*
 * Letters, flattened.
 *
 * Every accented letter in Latin-1 and CP1252, and the handful of ligatures
 * that come with them. Written out rather than produced by NFD-and-strip,
 * because the cases that matter are the ones normalisation gets wrong: a
 * German eszett is "ss" and not "s", an ash is "ae", a d-stroke is "d", and
 * a Nordic o-slash has no decomposition at all.
 */
const LETTERS = {
  '\u00c0': 'A', '\u00c1': 'A', '\u00c2': 'A', '\u00c3': 'A', '\u00c4': 'A', '\u00c5': 'A',
  '\u00e0': 'a', '\u00e1': 'a', '\u00e2': 'a', '\u00e3': 'a', '\u00e4': 'a', '\u00e5': 'a',
  '\u00c6': 'AE', '\u00e6': 'ae',
  '\u00c7': 'C', '\u00e7': 'c',
  '\u00c8': 'E', '\u00c9': 'E', '\u00ca': 'E', '\u00cb': 'E',
  '\u00e8': 'e', '\u00e9': 'e', '\u00ea': 'e', '\u00eb': 'e',
  '\u00cc': 'I', '\u00cd': 'I', '\u00ce': 'I', '\u00cf': 'I',
  '\u00ec': 'i', '\u00ed': 'i', '\u00ee': 'i', '\u00ef': 'i',
  '\u00d0': 'D', '\u00f0': 'd',
  '\u00d1': 'N', '\u00f1': 'n',
  '\u00d2': 'O', '\u00d3': 'O', '\u00d4': 'O', '\u00d5': 'O', '\u00d6': 'O', '\u00d8': 'O',
  '\u00f2': 'o', '\u00f3': 'o', '\u00f4': 'o', '\u00f5': 'o', '\u00f6': 'o', '\u00f8': 'o',
  '\u0152': 'OE', '\u0153': 'oe',
  '\u00d9': 'U', '\u00da': 'U', '\u00db': 'U', '\u00dc': 'U',
  '\u00f9': 'u', '\u00fa': 'u', '\u00fb': 'u', '\u00fc': 'u',
  '\u00dd': 'Y', '\u0178': 'Y', '\u00fd': 'y', '\u00ff': 'y',
  '\u00de': 'Th', '\u00fe': 'th',
  '\u00df': 'ss',
  '\u0160': 'S', '\u0161': 's',
  '\u017d': 'Z', '\u017e': 'z',
  '\u0192': 'f',
  '\u00b5': 'u',
  '\u00aa': 'a', '\u00ba': 'o',
  '\u00a1': '!', '\u00bf': '?',
};

const LETTER_RE = new RegExp('[' + Object.keys(LETTERS).join('') + ']', 'g');

/*
 * A euro on its way to the paper, in two steps.
 *
 * ascii() leaves this mark, which is one character wide however the receipt
 * ends up printing it, so every column is counted correctly before a byte is
 * sent. text() turns it into the taught glyph, or into the letters when the
 * printer cannot be taught.
 */
const EURO_MARK = String.fromCharCode(1);

/*
 * WHAT ascii() LEAVES, and it must be exactly as wide as what prints.
 *
 * The mark ONLY when the printer has been taught the glyph, because then it
 * becomes one character. When it has not, the letters go in here directly.
 *
 * Writing a one-character mark and expanding it to three letters in text()
 * put every amount two columns past the right margin - pair() had already
 * counted. That is the bug this comment exists to stop somebody putting
 * back.
 */
let euroText = 'EUR';

function ascii(s) {
  let out = String(s == null ? '' : s);
  /* A backtick somebody typed into their own footer must never come out as
     a currency symbol, and the borrowed slot is a backtick. */
  out = out.replace(/`/g, "'");
  /*
   * MARKED, not substituted. ascii() runs TWICE on most lines - pair()
   * calls it to measure the columns and line() calls it again on the
   * composed string - so a backtick written here would be stripped by the
   * rule above on the second pass, and the euro would come out as a quote.
   * That is exactly what the first version of this did.
   *
   * The mark is one character wide, which is what the column arithmetic
   * needs, and becomes bytes in text().
   */
  out = out.replace(/\u20ac/g, euroText);
  for (const [pattern, with_] of SUBSTITUTIONS) out = out.replace(pattern, with_);
  out = out.replace(LETTER_RE, (c) => LETTERS[c]);
  /*
   * Whatever is left that the paper cannot carry. Dropped rather than sent:
   * a byte above 0x7E is rendered from whichever table the printer happens
   * to be on, and a wrong character reads as a fault where a missing one
   * reads as a gap.
   */
  return out.replace(/[^\x20-\x7e\n\u0001]/g, '');
}

class Receipt {
  constructor(paperWidth = '80', { glyphs = true } = {}) {
    this.paper = COLUMNS[paperWidth] ? paperWidth : '80';
    this.width = COLUMNS[this.paper];
    this.parts = [];
    this.raw(ESC, 0x40);             // initialise: clears any state a previous job left
    /* Still asked for, and nothing depends on the answer: every byte after
       this is ASCII, which every code page agrees about. It costs three
       bytes and leaves a printer that DOES honour it on a known page rather
       than on whatever the last job left behind. */
    this.raw(ESC, 0x74, 0x10);

    /*
     * AFTER the initialise above, never before: `ESC @` clears downloaded
     * characters on most firmware, so teaching the glyph first would teach
     * it to nothing.
     */
    if (glyphs) {
      this.parts.push(downloadGlyph(EURO, GLYPH_SLOT));
      this.raw(ESC, 0x25, 1);
    }
  }

  raw(...bytes) { this.parts.push(Buffer.from(bytes)); return this; }
  /*
   * The last gate before bytes. Callers that lay out columns sanitise first,
   * because they have to count characters; this catches everything else -
   * a bill number, a customer name - that goes straight to the paper.
   */
  text(s) {
    const out = ascii(s).split(EURO_MARK).join(String.fromCharCode(GLYPH_SLOT));
    this.parts.push(Buffer.from(out, 'latin1'));
    return this;
  }

  /* Alignment: 0 left, 1 centre, 2 right. */
  align(n) { return this.raw(ESC, 0x61, n); }
  bold(on) { return this.raw(ESC, 0x45, on ? 1 : 0); }

  /*
   * Character size. ESC/POS packs width and height into one byte, 0-7 each,
   * so a "double" is one step rather than a point size.
   */
  size(w = 0, h = 0) { return this.raw(GS, 0x21, ((w & 7) << 4) | (h & 7)); }

  line(s = '') { return this.text(s).raw(0x0a); }

  /* A row of dashes the exact width of the paper. */
  rule(ch = '-') { return this.line(ch.repeat(this.width)); }

  feed(n = 1) { return this.raw(ESC, 0x64, n); }

  /*
   * A bitmap, as GS v 0.
   *
   * `GS v 0 m xL xH yL yH` then the bits: m=0 is normal density, x is the
   * row length in BYTES (not dots, which is the mistake this command
   * invites), y is the number of dot rows, and the data that follows is
   * row-major, MSB first, 1 = black.
   *
   * The bitmap arrives already padded to the full paper width with the
   * logo centred inside it, because ESC a 1 centres text on every printer
   * and raster images on most of them, and "most" is not a thing worth
   * discovering on a shop counter.
   *
   * A bitmap WIDER than this paper is refused rather than printed. It
   * happens when one receipt goes to an 80mm and a 58mm printer at once:
   * the bits were packed for the shop's own paper, and the narrow printer
   * would render the overflow as garbage rows. A receipt without a logo is
   * a receipt; a receipt with a shredded one is a fault report.
   */
  raster(logo) {
    if (!logo || !logo.data) return this;
    const dots = DOTS[this.paper] || DOTS['80'];
    const width = Number(logo.width) || 0;
    const height = Number(logo.height) || 0;
    if (width <= 0 || height <= 0 || width > dots || width % 8 !== 0) return this;

    const bytes = Buffer.from(String(logo.data), 'base64');
    const perRow = width / 8;
    if (bytes.length !== perRow * height) return this;

    this.raw(GS, 0x76, 0x30, 0x00, perRow & 0xff, (perRow >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff);
    this.parts.push(bytes);
    return this;
  }

  /*
   * Cut the paper, after feeding enough to clear the blade.
   *
   * The cutter sits a couple of centimetres past the print head, so cutting
   * without feeding first takes the last lines of the receipt with it.
   */
  /*
   * CUT, WITHOUT PAYING FOR THE FEED TWICE.
   *
   * `GS V 66 n` feeds to the cutting position and then cuts. It does the
   * travelling itself - the last printed line is at the print head, the
   * blade is about 25mm further on, and the command moves the paper that
   * 25mm before firing.
   *
   * This used to feed FOUR LINES first, which is 15mm of roll on every
   * receipt of every shop, spent on nothing.
   *
   * HOW THAT WAS SETTLED WITHOUT GUESSING. Not from the spec, which has
   * been wrong about this printer twice: it ignores `ESC t` and it ignores
   * reverse feed, both of which the datasheet promises. It was settled from
   * receipts already printed. If the cut did NOT feed, the blade would be
   * 25mm ahead of the head with only 15mm fed, so it would slice ten
   * millimetres ABOVE the last line and every receipt would lose the bottom
   * of its QR onto the next one. Printed receipts are whole. So it feeds.
   *
   * ONE line is kept rather than none, and that is not caution - it is the
   * bottom margin. Feeding nothing means the blade lands on the last row of
   * pixels, and a receipt cut through the descenders of its own last line
   * looks like the printer ran out of paper.
   *
   * The inch ABOVE the logo is not this and cannot be fixed: it is the same
   * 25mm on the other side of the cut, sitting between the cut edge and the
   * head, and this printer ignores the reverse feed that could reclaim it.
   * See tests/tools/can-this-printer-go-backwards.js.
   */
  cut() { return this.feed(1).raw(GS, 0x56, 0x42, 0x00); }

  /* Open a drawer wired to the printer, which is how most tills are set up. */
  openDrawer(pin = 0) { return this.raw(ESC, 0x70, pin === 0 ? 0 : 1, 0x19, 0xfa); }

  /*
   * A line with a stroke drawn THROUGH it.
   *
   * ESC/POS has no strike-through - bold, underline, reverse video and
   * character size is the whole list - so the line is drawn as dots, and it
   * is the only thing that works on the hardware. See src/escpos-raster-text.js
   * for the three cheaper ideas that were printed on a real POS-80C and failed
   * on it, and for the three cuts that took a struck dish from 1,736 bytes to
   * under 200: only the cells with text, only the rows with ink, half the
   * columns with the printer doubling them back.
   *
   * Only a cancelled dish pays for it. A new order, which is nearly every
   * ticket, never comes through here.
   */
  strikeLine(s) {
    const text = ascii(s);
    if (!text) return this.line('');
    const { renderLine } = require('./escpos-raster-text');
    this.parts.push(renderLine(text, { columns: this.width, strike: true }));
    return this.raw(0x0a);
  }

  /*
   * Two columns, the second hard against the right edge.
   *
   * This is what an amount needs: whatever the label, the number ends at the
   * last column. Overlong labels are trimmed rather than wrapped, because a
   * wrapped label pushes the amount onto a line of its own and the receipt
   * stops being readable at a glance.
   */
  /**
   * The service rows, TWO TO A LINE.
   *
   * Owner, reading a printed bill: "Table number, order type, covers, total
   * quantity all these information can organize better as per international
   * standards and may be two column".
   *
   * He is right. Four facts about the table took four lines and pushed the
   * items down the paper, and a bill is read at a glance rather than down a
   * list. Every printed restaurant bill that carries these puts them in a
   * block.
   *
   * ONE TO A LINE ON NARROW PAPER. A 58mm roll is 32 characters; halved, that
   * is sixteen, and "Order type" plus a value does not fit in sixteen without
   * becoming "Order ty.". Losing a word to save a line is the wrong trade on
   * the one document the guest keeps.
   */
  serviceGrid(rows) {
    const list = (rows || []).filter((r) => r && r.label);
    if (!list.length) return this;

    if (this.width < 44) {
      for (const row of list) this.pair(row.label, row.value);
      return this;
    }

    /* Two characters of gutter, or the left value runs straight into the right
       label and prints "6AOrder type". */
    const GUTTER = 2;
    const half = Math.floor(this.width / 2);
    const cell = (row, room) => {
      if (!row) return ' '.repeat(room);
      const value = ascii(String(row.value == null ? '' : row.value));
      const space = room - value.length - 1;
      const label = ascii(String(row.label));
      const cut = label.length > space ? label.slice(0, Math.max(0, space - 1)) + '.' : label;
      const gap = Math.max(1, room - cut.length - value.length);
      return cut + ' '.repeat(gap) + value;
    };

    for (let i = 0; i < list.length; i += 2) {
      const left = cell(list[i], half - GUTTER) + ' '.repeat(GUTTER);
      const right = list[i + 1] ? cell(list[i + 1], this.width - half) : '';
      this.line((left + right).replace(/\s+$/, ''));
    }
    return this;
  }

  /**
   * A label and a value, with the value ending at a GIVEN column rather than
   * at the edge of the paper.
   *
   * Falls back to the ordinary right-aligned pair when there is no column to
   * aim at - a receipt with no item table, or one so narrow the name took a
   * line of its own - because a total printed somewhere odd is worse than a
   * total printed where every other total goes.
   */
  pairAtColumn(left, right, column) {
    const r = ascii(right == null ? '' : String(right));
    const l = ascii(left);
    if (!column || column <= 0 || column > this.width || column < l.length + r.length + 1) {
      return this.pair(left, r);
    }
    return this.line(l + ' '.repeat(column - l.length - r.length) + r);
  }

  pair(left, right, { bold = false, strike = false } = {}) {
    const r = ascii(right);
    const room = this.width - r.length - 1;
    const left_ = ascii(left);
    const l = left_.length > room ? left_.slice(0, Math.max(0, room - 1)) + '.' : left_;
    const gap = Math.max(1, this.width - l.length - r.length);
    /*
     * A struck line is drawn as dots, and dots are paid for by the column -
     * padding the quantity out to the right edge would raster thirty blank
     * cells to carry one digit. So a cancelled dish reads "NAME  2" with the
     * quantity two spaces after the words, and the raster is only as wide as
     * that. Two spaces exactly: that gap is how the stroke knows where the
     * words stop (see wordCells), and one would be mistaken for part of a
     * name like "BARBEQUE - FULL".
     */
    const composed = strike ? l + '  ' + r : l + ' '.repeat(gap) + r;
    if (bold) this.bold(true);
    if (strike) this.strikeLine(composed);
    else this.line(composed);
    if (bold) this.bold(false);
    return this;
  }

  /*
   * The item table, in columns measured once for the whole receipt.
   *
   * This is the part that has to be exact. The previous version sized the name
   * column per row, from the width of that row's own amount - so a line of
   * 188.00 and a line of 40.00 put their quantities one character apart, and
   * the "kg" of one row sat under the space of the next. Nothing was wrong with
   * any single line; they simply were not the same table.
   *
   * Columns, from the right:
   *
   *   AMOUNT  right-aligned. Money is always two decimals, so right-aligning
   *           equal-width strings lines the decimal points up as a consequence
   *           rather than as a special case.
   *   UNIT    left-aligned, its own column, so kg sits under kg and pcs under
   *           pcs even on a receipt that mixes them.
   *   QTY     right-aligned, so 0.250 and 2 line up on the decimal too.
   *   ITEM    whatever is left, wrapping rather than truncating.
   *
   * Every width is the longest cell in that column across the whole table,
   * header included, so the widths are known before the first line is printed
   * and no row can push another out of true. The four columns plus their single
   * -space gutters add up to exactly the paper width - the line is built to fill
   * it, never to overflow it, because a line one character too long wraps on the
   * printer and takes the column with it.
   */
  itemTable(rows, header, { afterHeader } = {}) {
    const split = (qty) => {
      const q = ascii(qty == null ? '' : qty).trim();
      const at = q.indexOf(' ');
      return at === -1
        ? { value: q, unit: '' }
        : { value: q.slice(0, at), unit: q.slice(at + 1).trim() };
    };

    const cells = rows.map((r) => {
      const { value, unit } = split(r.qty);
      return {
        name: ascii(r.name),
        /*
         * OPTIONAL, and absent on every receipt that does not ask for it.
         *
         * A tax invoice states what one of a thing costs - it is the number a
         * customer checks against the menu and an accountant checks against
         * anything. A settled counter receipt does not need it, so the column
         * appears only when a row carries a rate and every existing caller is
         * unchanged.
         */
        rate: ascii(r.rate == null ? '' : r.rate),
        /* OPTIONAL, like the rate. A tax invoice in India may need the HSN or
           SAC code per line; a counter receipt never does. */
        hsn: ascii(r.hsn == null ? '' : r.hsn),
        value,
        unit,
        mrp: ascii(r.mrp ?? ''),
        amount: ascii(r.amount == null ? '' : r.amount),
      };
    });

    const measured = header
      ? cells.concat([
          {
            name: ascii(header.name),
            rate: ascii(header.rate == null ? '' : header.rate),
            hsn: ascii(header.hsn == null ? '' : header.hsn),
            mrp: ascii(header.mrp ?? ''),
            ...split(header.qty),
            amount: ascii(header.amount),
          },
        ])
      : cells;
    const widest = (pick) => measured.reduce((w, c) => Math.max(w, pick(c).length), 0);

    /*
     * The header word alone must not open the column. A caller can always pass
     * 'RATE' and still print a receipt with no rates on it; measuring the
     * header would then reserve five characters of a 48-character line to
     * print the word RATE over nothing.
     */
    const anyRate = cells.some((c) => c.rate);
    const rateW = anyRate ? widest((c) => c.rate) : 0;
    const anyHsn = cells.some((c) => c.hsn);
    const hsnW = anyHsn ? widest((c) => c.hsn) : 0;
    const mrpW = cells.some(c => c.mrp) ? widest(c => c.mrp) : 0;
    const qtyW = widest((c) => c.value);
    const unitW = widest((c) => c.unit);
    const amtW = widest((c) => c.amount);

    /* One gutter before each column that is actually present. */
    const gutters = (hsnW ? 1 : 0) + (rateW ? 1 : 0) + 1 + (unitW ? 1 : 0) + 1;
    const nameW = this.width - (mrpW ? mrpW + 1 : 0) - hsnW - rateW - qtyW - unitW - amtW - gutters;

    /*
     * If the numbers leave the name no usable room - a narrow roll, or prices
     * in the tens of thousands - the name takes a line of its own and the
     * numbers follow on the next, still in their columns. Squeezing the name to
     * three characters would be worse than spending the paper.
     */
    const MIN_NAME = 8;
    const stacked = nameW < MIN_NAME;
    const nameCol = stacked ? this.width : nameW;

    /*
     * WHERE THE QUANTITY COLUMN ENDS, so a total underneath can line up with
     * the numbers it totals.
     *
     * Owner, on a printed bill: "total quantity just make it same alignment of
     * quantity column. not to the last. i think its better."
     *
     * He is right. A count printed hard against the right edge sits under the
     * AMOUNT column and reads as money at a glance - the one column on a bill
     * where a number must not be mistaken. Under the quantities it is
     * obviously a count of them.
     *
     * Recorded here because here is the only place the widths are known. Every
     * other file would be guessing, and a guess would be wrong the first time
     * a shop sold something by the kilo.
     */
    this.qtyColumn = stacked
      ? 0
      : nameW + 1 + (hsnW ? hsnW + 1 : 0) + (rateW && !mrpW ? rateW + 1 : 0) + qtyW;

    const numbers = (c) => {
      /* Rate before quantity, the way a bill is read: this many, at this
         price, comes to this. */
      const parts = [];
      /* Code, then price, then how many - the order the reference invoice uses
         and the order a line is read in. */
      if (hsnW) parts.push(c.hsn.padStart(hsnW));
      if (rateW && !mrpW) parts.push(c.rate.padStart(rateW));
      parts.push(c.value.padStart(qtyW));
      if (unitW) parts.push(c.unit.padEnd(unitW));
      if (mrpW) {
        parts.push(c.mrp.padStart(mrpW));
        if (rateW) parts.push(c.rate.padStart(rateW));
      }
      parts.push(c.amount.padStart(amtW));
      return parts.join(' ');
    };

    const render = (c) => {
      const n = c.name || '';

      /*
       * A name that fits takes its numbers alongside.
       *
       * One that does not is printed whole, across the full width, and its
       * numbers follow on the next line - indented by exactly the name column
       * so they land in the same places as every other row. Splitting the name
       * around the numbers would keep the table tidy at the cost of the one
       * thing a customer checking their bill reads: "Rice 5kg 1 qty 480.00
       * premium sona masoori basmati" is not a product anybody sold.
       */
      if (!stacked && n.length <= nameW) {
        this.line(n.padEnd(nameW) + ' ' + numbers(c));
        return;
      }

      for (const l of wrap(n, this.width)) this.line(l);
      this.line(' '.repeat(stacked ? Math.max(0, this.width - numbers(c).length) : nameW + 1)
        + numbers(c));
    };

    if (header) {
      this.bold(true);
      render({
        name: ascii(header.name),
        rate: ascii(header.rate == null ? '' : header.rate),
        hsn: ascii(header.hsn == null ? '' : header.hsn),
        mrp: ascii(header.mrp ?? ''),
        ...split(header.qty),
        amount: ascii(header.amount),
      });
      this.bold(false);
      if (afterHeader) afterHeader(this);
    }
    for (const c of cells) render(c);
    return this;
  }

  /* A single item line, laid out as a one-row table. */
  item(name, qty, amount) {
    return this.itemTable([{ name, qty, amount }]);
  }

  /* Centre a line without padding it, so the printer does the centring. */
  centre(s, { bold = false, size = 0 } = {}) {
    this.align(1);
    if (size) this.size(size, size);
    if (bold) this.bold(true);
    /*
     * Centred text is wrapped here rather than left to the printer, which
     * would break it at whatever character reached the last column. Double
     * width halves how much fits, so the store name wraps at 24 on an 80mm
     * roll, not 48.
     */
    for (const w of wrap(ascii(s), size ? Math.floor(this.width / (size + 1)) : this.width)) {
      this.line(w);
    }
    // ESC E survives line feeds and alignment changes on a thermal printer.
    if (bold) this.bold(false);
    if (size) this.size(0, 0);
    this.align(0);
    return this;
  }

  build() { return Buffer.concat(this.parts); }

  centreWrapped(s) {
    for (const line of wrap(s, this.width)) this.centre(line);
    return this;
  }
}

/*
 * Break text on word boundaries at a given width.
 *
 * A word longer than the paper - a URL, usually - is cut, because there is no
 * boundary to break it on and the printer would otherwise wrap it anywhere.
 */
function wrap(text, width) {
  const out = [];
  let line = '';
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    while (word.length > width) {
      if (line) { out.push(line); line = ''; }
      out.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ' ' + word;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out;
}

/*
 * A sale, as bytes.
 *
 * Everything optional is absent rather than blank: a receipt with an empty
 * GSTIN line looks broken, where one without the line simply does not mention
 * tax.
 */
function renderSale(sale, options = {}, renderer) {
  /*
   * Whether this printer can be taught a symbol its font lacks.
   *
   * Set here rather than inside Receipt because ascii() is module-level and
   * every caller below measures columns with it - the euro is one character
   * or three, and pair() has counted before a byte is sent.
   */
  /*
   * ONLY WHEN THERE IS A EURO TO PRINT.
   *
   * Downloading the glyph costs 43 bytes and, more to the point, puts a
   * command carrying arbitrary binary onto every receipt - including the
   * ones from shops that will never see a euro. A reader that does not know
   * `ESC &` reads its bitmap as text, which is what four existing tests did
   * the moment this was sent unconditionally. A printer parses it correctly;
   * spending it on nothing is still waste.
   *
   * The logo is excluded from the search because it is 17KB of base64 that
   * cannot contain a euro and would be scanned on every sale.
   */
  const { logo: _logo, ...text } = sale || {};
  const wantsEuro = JSON.stringify(text).indexOf(String.fromCharCode(0x20ac)) > -1;
  const glyphs = options.symbolGlyphs !== false && wantsEuro;
  euroText = glyphs ? EURO_MARK : 'EUR';
  // Both text and shaped graphic receipts use the same fields and arithmetic.
  const r = renderer || new Receipt(options.paperWidth || '80', { glyphs });
  /*
   * Amounts carry the symbol the receipt was already showing.
   *
   * They used not to, on this path only: `num` keeps the digits and drops
   * the rest, so an A4 sheet read "\u20ac 8.00" and the roll read "8.00".
   * In a shop where the money is obvious that reads as terse; in a country
   * where it is not, it reads as missing.
   *
   * No space after it, because a column is a column. The symbol goes
   * through `ascii` with everything else, so a rupee becomes "Rs." BEFORE
   * `pair` and `itemTable` measure - which is the whole reason those two
   * substitute in characters rather than in bytes. A wider amount column
   * narrows the item name column, which wraps; it cannot overflow the line.
   */
  const symbol = sale.currency ? String(sale.currency) : '';
  const digits = Number.isInteger(sale.currencyDigits) && sale.currencyDigits >= 0 && sale.currencyDigits <= 4 ? sale.currencyDigits : 2;
  const formatter = ['en-IN', 'en-KE'].includes(sale.numberLocale)
    ? new Intl.NumberFormat(sale.numberLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : null;
  const amount = n => formatter ? formatter.format(Number(n || 0)) : Number(n || 0).toFixed(digits);
  const money = n => symbol + amount(n);

  /*
   * The logo goes above the name, where a letterhead goes.
   *
   * Prepared in the page rather than here: the main process has no canvas,
   * no image decoder and no idea what a PNG is, and the page that is about
   * to print has the logo on screen already decoded. See
   * PosnicPro.receiptLogo in receipt-data.js.
   */
  if (sale.logo) r.raster(sale.logo);
  if (sale.storeName) r.centre(sale.storeName, { bold: true, size: 1 });
  if (sale.storeAddress) String(sale.storeAddress).split('\n').forEach((l) => r.centre(l));
  if (sale.storePhone) r.centre(sale.storePhone);
  if (sale.storeEmail) r.centre(sale.storeEmail);
  if (sale.gstin) r.centre((sale.taxRegistrationLabel || 'GSTIN') + ': ' + sale.gstin);
  /* A food business in India shows its FSSAI licence on the invoice. Printed
     under the GSTIN, where the owner's own reference bill puts it. */
  if (sale.fssai) r.centre('FSSAI: ' + sale.fssai);
  r.rule();

  /*
   * What kind of document this is.
   *
   * A sale, a sale return, a purchase and a purchase return all come through
   * here, and on a roll of paper with no letterhead the title is the only
   * thing telling them apart. It is configurable per shop, so it is printed
   * rather than assumed.
   */
  if (sale.title) r.centre(sale.title, { bold: true });

  if (sale.billNo || sale.date) {
    if (sale.billNo && sale.date) r.pair(sale.billNo, sale.date);
    else r.line(sale.billNo || sale.date);
  }
  if (sale.cashier) r.pair('Cashier: ' + sale.cashier, sale.branch || '');
  /*
   * Where the order came from, when the shop asks for it.
   *
   * The payload decides: it is a switch that now defaults OFF, because the
   * owner read one off the roll - "'From' not required in the bill. only kot
   * fine." The kitchen ticket is built by escpos-kot.js and still prints it
   * every time, which is where it was always earning its space.
   *
   * Absent prints nothing rather than an empty line.
   */
  if (sale.source) r.line('From: ' + sale.source);
  // A walk-in sale has no customer, and a blank name line reads as a fault.
  for (const c of sale.customer || []) r.line(c);

  /*
   * Which service, which table, who took it - in the header, where a bill is
   * read. Each one is a per-shop switch and the list is empty unless a shop
   * turned something on, so nothing moves for anybody who has not asked.
   */
  r.serviceGrid(sale.serviceRows);
  r.rule();

  /*
   * Header and items are laid out together, so the column widths are measured
   * across every row of the table at once - including the header. Printing the
   * header separately is what let "QTY AMOUNT" sit over columns the items did
   * not actually use.
   */
  /*
   * RATE is what one of the thing costs, before tax.
   *
   * The owner, reading a printed bill: "paneer starter 2 x 240 its wrong. it
   * supposed to 200. means 200 x 2. then we add tax. its exlusive properly
   * need to be displayed."
   *
   * The line used to print the tax-inclusive amount against the quantity with
   * no unit price at all, so 2 of a 200 rupee dish read as 480 sitting beside
   * a subtotal of 400 and the paper contradicted itself. Rate x quantity now
   * equals the amount, the amount adds up to the subtotal, and the tax is
   * added underneath where an exclusive tax belongs.
   *
   * The column is omitted entirely when the payload carries no rates, so a
   * counter receipt is unchanged.
   */
  const items = sale.items || [];
  const comparison = sale.savings && items.length && items.every(it => it.mrp > 0 && Number.isFinite(it.sellingPrice));
  const extended = comparison && items.some(it => parseFloat(it.qty) !== 1);
  r.itemTable(
    items.map((it) => ({
      name: it.name,
      hsn: it.hsn,
      rate: comparison ? (extended ? amount(it.sellingPrice) : '') :
        formatter && it.rate != null && it.rate !== '' && Number.isFinite(Number(it.rate)) ? amount(it.rate) : it.rate,
      qty: it.qty,
      ...(comparison ? { mrp: amount(it.mrp) } : {}),
      amount: comparison ? amount(it.amount) : money(it.amount),
    })),
    { name: 'ITEM', hsn: 'HSN', rate: comparison ? 'PRICE' : 'RATE', qty: 'QTY',
      ...(comparison ? { mrp: 'MRP' } : {}), amount: comparison && !extended ? 'PRICE' : 'AMOUNT' },
    { afterHeader: (rec) => rec.rule() },
  );

  r.rule();
  /*
   * How many dishes, immediately above what they came to. It used to sit in the
   * header beside the table number, which is where a restaurant looks and not
   * where a guest does - a count belongs with the arithmetic it is part of.
   */
  if (sale.totalQty) r.pairAtColumn('Total Qty', String(sale.totalQty), r.qtyColumn);
  // Keep the same digit size as Subtotal. Hardware tests have no design.
  const layouts = sale.receiptDocument?.receipt_designs?.layouts;
  const layout = layouts?.[r.paper] ?? (String(r.paper) === '112' ? layouts?.['80'] : undefined);
  const totals = Array.isArray(layout?.blocks) && layout.blocks.find(block => block?.type === 'totals');
  function rowStyle(key) {
    const weight = totals?.[key + 'Weight'];
    const size = totals?.[key + 'Size'];
    return {
      bold: weight ? weight === 'bold' || weight === 'black' : totals?.bold === true,
      weight,
      size,
    };
  }
  if (sale.subTotal != null) r.pair('Subtotal', money(sale.subTotal), rowStyle('subtotal'));
  for (const t of sale.taxes || []) r.pair(t.label, money(t.amount));
  for (const c of sale.charges || []) r.pair(c.name || 'Charge', money(c.amount));
  if (sale.discount) {
    const rate = Number(sale.discountPercent);
    const suffix = rate > 0 && rate <= 100 ? ' (' + Number(rate.toFixed(2)) + '%)' : '';
    const extra = Number(sale.percentageAmount);
    const split = suffix && extra > 0 && sale.discount > extra;
    if (split) r.pair('Discount', '-' + money(sale.discount - extra));
    r.pair('Discount' + suffix, '-' + money(split ? extra : sale.discount));
  }
  if (sale.roundOff) r.pair('Round off', money(sale.roundOff));

  r.rule('=');
  r.pair('TOTAL', money(sale.total), rowStyle('grandTotal'));
  r.rule('=');

  for (const p of sale.payments || []) r.pair(p.label, money(p.amount));
  if (sale.change != null) r.pair('Change', money(sale.change));

  /*
   * Rows the shop's own template carried that this code does not know by name.
   *
   * The receipt template is editable, so a shop can add a line - a loyalty
   * balance, a vehicle number, a delivery slot - and it would silently vanish
   * if only the recognised totals were printed. These keep their label and
   * their text exactly as the template produced them.
   */
  for (const e of sale.extras || []) r.pair(e.label, e.value);

  if (sale.itemCount != null || sale.totalWeight != null) {
    r.rule();
    if (sale.itemCount != null) r.pair('No. of items', String(sale.itemCount));
    if (sale.totalWeight != null) r.pair('Total weight', sale.totalWeight);
  }

  r.feed(1);
  /*
   * The footer is free text - a return policy, an offer, a website - so unlike
   * every other line here its length is unbounded. Wrapping on words keeps it
   * readable; letting the printer wrap it would break mid-word at column 48.
   *
   * THE CANNED LINE IS A FALLBACK, NOT A SIGNATURE.
   *
   * It used to print underneath whatever the shop had written, which nobody
   * ever saw: until the extractor learned to read .footer-content the footer
   * arrived empty every time, so the fallback was the only line there was. An
   * A4 invoice prints the shop's words and nothing else, and a roll that added
   * 'Thank you, please visit again' to them would be the till talking over the
   * shop.
   */
  if (sale.savings?.highlight) {
    r.rule();
    r.centre(sale.savings.highlight, { bold: true });
    r.rule();
  }
  if (sale.footer) {
    for (const line of String(sale.footer).split('\n')) {
      r.centreWrapped(line);
    }
  } else if (sale.showThanks !== false) {
    r.centre('Thank you, please visit again');
  }

  /* Back to the ROM set. A printer left in the user-defined one would render
     the borrowed slot as a euro on every job that followed, including other
     software's. */
  if (glyphs) r.raw(ESC, 0x25, 0);

  /*
   * A PICTURE UNDER THE TOTAL, AND A LINE INTRODUCING IT.
   *
   * Owner: "instead of saying visit website user can upload qr code image,
   * asking customer to scan for online store" - and then "still need text
   * we provide option".
   *
   * The caption comes FIRST because it is an instruction: "Please scan
   * below QR for our online store" printed underneath the thing it is
   * telling you to scan has told you nothing. It is a separate field from
   * the footer text so that a shop which clears the picture does not leave
   * a sentence pointing at nothing.
   *
   * After everything else on purpose. A customer folds a receipt to the
   * bottom to scan it, and a QR in the middle of the totals is one they
   * have to flatten the paper to reach.
   */
  if (sale.footerImage) {
    /* A line of air first. Without it the caption reads as one more line of
       the shop footer above it - on real paper the QR block and the footer
       ran together into six lines of small print. */
    r.feed(1);
    if (sale.footerImageCaption) {
      for (const line of String(sale.footerImageCaption).split(String.fromCharCode(10))) {
        r.centreWrapped(line);
      }
    }
    r.raster(sale.footerImage);
  }

  if (options.openDrawer) r.openDrawer(options.drawerPin);
  if (options.cut !== false) r.cut();

  return r.build();
}

module.exports = { Receipt, renderSale, COLUMNS };
