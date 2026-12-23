const test = require('node:test');
const assert = require('node:assert/strict');
const { select } = require('../api/src/helpers/receipt-quote');
const verses = require('../api/src/data/thirukkural/verses.json');

test('bundled Tamil corpus has every numbered two-line couplet once', () => {
  assert.equal(verses.length, 1330);
  verses.forEach((v, i) => {
    assert.equal(v.number, i + 1);
    assert.equal(v.lines.length, 2);
    v.lines.forEach(line => assert.match(line, /[\u0B80-\u0BFF]/));
  });
});
test('quote selection defaults off, follows bill sequence and wraps', () => {
  assert.equal(select(undefined, 'S1'), null);
  const p = { source: 'thirukkural', order: 'sequential' };
  assert.equal(select(p, 'SB1D44-27-000001').number, 1);
  assert.equal(select(p, 'SB1D44-27-001330').number, 1330);
  assert.equal(select(p, 'SB1D44-27-001331').number, 1);
  assert.equal(select(p, 'pending'), null);
});
test('saved selection survives settings changes, disablement and retries', () => {
  const p = { source: 'custom', order: 'random', quotes: ['First', 'Second'] };
  const saved = select(p, 'S123');
  assert.deepEqual(select(p, 'S123'), saved);
  assert.deepEqual(select({ source: 'none' }, 'S123', saved), saved);
  assert.equal(select(p, 'S123', null), null); // old bills stay unchanged
  assert.equal(select({ ...p, order: 'sequential' }, 'S2').text, 'Second');
});

test('ordinary checkouts and text quotes never load the image catalog', () => {
  const images = require.resolve('../api/src/data/thirukkural/qr.json');
  select(undefined, 'A1');
  select({ source: 'custom', quotes: ['Welcome'] }, 'A2');
  const policy = { source: 'thirukkural', order: 'sequential' };
  const text = select(policy, 'A3');
  assert.equal(text.text, verses[2].lines.join('\n'));
  assert.equal(require.cache[images], undefined);
  const withCode = select({ ...policy, showQr: true }, 'A3');
  assert.equal(withCode.text, text.text);
  assert.match(withCode.qr, /^data:image\/png;base64,/);
});
