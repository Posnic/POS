'use strict';
// Revalidate recorded planner outputs after a local validator change. Abort if
// any model-visible input differs. This never invokes an inference provider.
const fs = require('node:fs'),
  crypto = require('node:crypto'),
  assert = require('node:assert/strict');
const routing = require('../../../src/services/ask-posnic-routing');
const { focusReports } = require('../../../src/services/ai-assist-report-ranking');
const verifyInference = require('./verify-inference.cjs');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
async function replay(input, output) {
  const source = fs.readFileSync(input);
  const { manifest, rows } = JSON.parse(source);
  assert.equal(manifest.development, true);
  assert.equal(rows.length, 200);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  const results = [];
  for (const { question, id, attempt } of rows) {
    verifyInference(attempt, true);
    const { restricted, calls } = attempt;
    const context = {
      ...manifest.permissions,
      mode: restricted ? 'read' : 'ask',
      commands: restricted ? [] : manifest.commands.slice(),
    };
    const kind = routing.classifyGap(question, 'unknown') || 'interpret';
    assert.equal(kind, attempt.kind);
    let used = 0;
    const checked = [];
    const plan = await routing.clarify(question, kind, context, async (request) => {
      const original = calls[used++];
      const actual = focusReports(request);
      checked.push({
        prompt: hash(actual.prompt),
        system: hash(actual.system),
        tools: hash(JSON.stringify(actual.tools)),
      });
      return { status: true, data: { text: original.text } };
    });
    // The planner may catch provider errors. Check outside its callback.
    assert.equal(used, calls.length);
    assert.deepEqual(
      checked,
      calls.map(({ prompt, system, tools }) => ({ prompt, system, tools })),
      id
    );
    results.push({ id, checked, plan });
  }
  const validator = hash(
    fs.readFileSync(require.resolve('../../../src/services/ask-posnic.service'))
  );
  fs.writeFileSync(output, JSON.stringify({ source: hash(source), validator, results }, null, 2), {
    flag: 'wx',
  });
}
if (require.main === module)
  replay(...process.argv.slice(2)).then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    }
  );
