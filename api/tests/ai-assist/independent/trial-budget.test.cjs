'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const { budgetClient } = require('./trial-budget.cjs');
const rates = require('../../../infra/ask-posnic-bedrock-pricing.json');
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nova-unit-'));
const messages = [{ role: 'user', content: [{ text: 'Synthetic order' }] }];
const command = (maxTokens = 3000, more = {}) =>
  new ConverseCommand({ modelId: rates.model, messages, inferenceConfig: { maxTokens }, ...more });
function fake(result) {
  const sent = [];
  return {
    sent,
    async send(cmd) {
      sent.push(cmd);
      return result();
    },
  };
}
test('separate phases share a ceiling and settle only actual usage', async () => {
  const root = folder();
  const sdk = fake(() => ({ usage: { inputTokens: 100, outputTokens: 1000 } }));
  for (let i = 0; i < 4; i++) await budgetClient(root, 38, sdk).send(command(1000));
  await assert.rejects(budgetClient(root, 38, sdk).send(command(1000)), /exhausted/);
  assert.equal(sdk.sent.length, 4);
  assert.throws(() => budgetClient(root, 39, sdk), /changed/);
  for (const file of fs.readdirSync(root))
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /Synthetic order/);
});
test('timeouts, interrupted requests and malformed usage retain the maximum charge', async () => {
  for (const result of [
    () => {
      throw Error('Timeout');
    },
    () => ({}),
    () => ({ usage: { inputTokens: 100, outputTokens: 3001 } }),
  ]) {
    const root = folder(),
      sdk = fake(result);
    await assert.rejects(budgetClient(root, 38, sdk).send(command()));
    await assert.rejects(budgetClient(root, 38, sdk).send(command()), /exhausted/);
    assert.equal(sdk.sent.length, 1);
  }
});
test('a second worker cannot spend an in-flight reservation', async () => {
  const root = folder();
  let finish;
  const sdk = fake(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const a = budgetClient(root, 38, sdk),
    b = budgetClient(root, 38, sdk);
  const first = a.send(command());
  await assert.rejects(b.send(command()), /exhausted/);
  finish({ usage: { inputTokens: 100, outputTokens: 1 } });
  await first;
  assert.equal(sdk.sent.length, 1);
});
test('invalid, unpriced and oversized requests never reach inference', async () => {
  const sdk = fake(() => assert.fail('must not invoke'));
  const client = budgetClient(folder(), 1, sdk);
  for (const req of [
    command(0),
    command(4000),
    command(1, { modelId: 'unknown' }),
    command(1, { additionalModelRequestFields: {} }),
  ])
    await assert.rejects(client.send(req), /Unsupported|exhausted/);
  assert.equal(sdk.sent.length, 0);
  assert.throws(() => budgetClient(folder(), 0, sdk), /Invalid/);
});
