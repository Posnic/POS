'use strict';
const path = require('node:path');
const { fonts } = require('../../fonts/noto/manifest.json');
const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
const latin = 'Helvetica';
function covers(font, point) {
  let low = 0,
    high = font.ranges.length - 1;
  while (low <= high) {
    const i = (low + high) >> 1;
    const [from, to] = font.ranges[i];
    if (point < from) high = i - 1;
    else if (point > to) low = i + 1;
    else return true;
  }
  return false;
}
function face(cluster) {
  if (/^[\x20-\x7e\r\n\t]+$/.test(cluster)) return latin;
  const points = Array.from(cluster, (c) => c.codePointAt(0)).filter(
    (n) => ![0x200c, 0x200d, 0xfe0f].includes(n)
  );
  const font = fonts.find((candidate) => points.every((point) => covers(candidate, point)));
  if (!font) throw new RangeError('No bundled PDF font covers this text. Use the workbook.');
  return path.join(__dirname, '../../fonts/noto', font.file);
}
// Shape adjacent graphemes in a single run. Splitting at code point boundaries
// would detach a vowel or virama from its base consonant.
function runs(text) {
  const result = [];
  for (const { segment } of segmenter.segment(text)) {
    const font = face(segment),
      last = result.at(-1);
    if (last?.font === font) last.text += segment;
    else result.push({ font, text: segment });
  }
  return result;
}
function write(doc, text) {
  if (/^[\x20-\x7e\r\n\t]*$/.test(text)) return doc.text(text);
  const parts = runs(text);
  for (const [i, part] of parts.entries()) {
    // The variable CJK fonts have a 100 default weight. A light matching
    // outline keeps the embedded subset legible on paper.
    const outline = /NotoSans(SC|TC|JP|KR)\.ttf$/.test(part.font);
    if (outline) doc.lineWidth(0.2).strokeColor('#17233a');
    doc
      .font(part.font)
      .text(part.text, {
        continued: i + 1 < parts.length,
        baseline: -9.5,
        lineGap: 3,
        stroke: outline,
        fill: true,
      });
  }
  doc.font(latin);
}
module.exports = { write };
