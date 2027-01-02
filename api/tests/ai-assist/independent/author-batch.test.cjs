'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const batch = require('./author-batch.cjs');

const input = { model: 'synthetic', prompt: 'a basket', system: 'use short questions' };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'author-unit-'));
  const file = path.join(root, 'source-0.json');
  t.after(() => {
    fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  return file;
}
test('parallel authors share one attempt and reuse the exact result on resume', async (t) => {
  const file = fixture(t),
    client = {};
  let release,
    calls = 0;
  const ask = async (request, actual) => {
    calls++;
    assert.equal(actual, client);
    assert.deepEqual(request, { ...input, maxOutputTokens: 3000 });
    await new Promise((resolve) => {
      release = resolve;
    });
    return { text: 'synthetic' };
  };
  const first = batch(file, input, ask, client);
  const pending = await batch(file, input, ask, client);
  assert.throws(() => JSON.parse(pending), SyntaxError);
  release();
  const completed = await first;
  assert.deepEqual(JSON.parse(completed), { ...input, text: 'synthetic' });
  assert.equal(await batch(file, input, ask, client), completed);
  assert.equal(calls, 1);
});
test('an interrupted batch cannot silently trigger a second request', async (t) => {
  const file = fixture(t);
  await assert.rejects(
    batch(file, input, async () => {
      throw Error('interrupted');
    }),
    /interrupted/
  );
  const raw = await batch(file, input, () => assert.fail('unexpected second request'));
  assert.throws(() => JSON.parse(raw), SyntaxError);
});
