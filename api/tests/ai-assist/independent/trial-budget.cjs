'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const rates = require('../../../infra/ask-posnic-bedrock-pricing.json');

// Integer nanodollars. Never discount a reservation on a timeout or unknown usage.
function cost(input, output) {
  const total = input * Math.ceil(rates.in * 1000) + output * Math.ceil(rates.out * 1000);
  if (
    !Number.isSafeInteger(input) ||
    input < 1 ||
    !Number.isSafeInteger(output) ||
    output < 0 ||
    !Number.isSafeInteger(total) ||
    total < 1
  )
    throw Error('Invalid trial usage');
  return total;
}

function budgetClient(dir, cents, client) {
  if (!path.isAbsolute(dir) || !/^[1-9]\d{0,6}$/.test(String(cents)))
    throw Error('Invalid trial budget');
  const limit = Number(cents) * 10000000;
  const policy = JSON.stringify({ limit, rates });
  const config = path.join(dir, 'budget.json');
  try {
    fs.writeFileSync(config, policy, { flag: 'wx', flush: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (fs.readFileSync(config, 'utf8') !== policy)
      throw Error('Trial budget changed', { cause: error });
  }

  // Contiguous, exclusive reservation files prevent simultaneous workers from
  // spending the same balance. Each completion can only reduce its reservation.
  function reserve(amount) {
    let remaining = limit;
    for (let i = 1; ; i++) {
      const slot = path.join(dir, 'request-' + i);
      const held = slot + '.reserved',
        settled = slot + '.settled';
      if (!fs.existsSync(held)) {
        if (remaining < amount) throw Error('Trial budget exhausted');
        fs.writeFileSync(held, JSON.stringify({ amount }), { flag: 'wx', flush: true });
        return settled;
      }
      const max = JSON.parse(fs.readFileSync(held, 'utf8')).amount;
      const used = fs.existsSync(settled)
        ? JSON.parse(fs.readFileSync(settled, 'utf8')).amount
        : max;
      if (
        !Number.isSafeInteger(max) ||
        !Number.isSafeInteger(used) ||
        used <= 0 ||
        max < used ||
        max > remaining
      )
        throw Error('Invalid trial ledger');
      remaining -= used;
    }
  }
  return {
    async send(command, options) {
      if (!(command instanceof ConverseCommand))
        throw Error('Expected a standard Converse request');
      const { modelId, inferenceConfig } = command.input;
      const other = Object.keys(command.input).filter(
        (k) => !['modelId', 'messages', 'system', 'toolConfig', 'inferenceConfig'].includes(k)
      );
      const max = inferenceConfig?.maxTokens;
      if (
        modelId !== rates.model ||
        other.length ||
        !Number.isSafeInteger(max) ||
        max <= 0 ||
        max > 4000
      )
        throw Error('Unsupported trial request');
      // Nova 2 Lite does not implement CountTokens. Reserve more than its
      // documented million-token window before making any paid request.
      const windowTokens = 1048576;
      const settled = reserve(cost(windowTokens, max));
      const result = await client.send(command, options);
      const { inputTokens, outputTokens } = result.usage || {};
      if (inputTokens > windowTokens || outputTokens > max) throw Error('Unexpected trial usage');
      fs.writeFileSync(settled, JSON.stringify({ amount: cost(inputTokens, outputTokens) }), {
        flag: 'wx',
        flush: true,
      });
      return result;
    },
    destroy() {
      client.destroy();
    },
  };
}

function trialClient(provider) {
  const dir = process.env.ASSIST_NOVA_LEDGER;
  const cents = process.env.ASSIST_NOVA_CENTS;
  if (dir === undefined && cents === undefined) return undefined;
  const config = provider.clientConfig();
  if (
    !dir ||
    !cents ||
    Number(cents) > 300 ||
    config.region !== rates.region ||
    config.maxAttempts !== 1
  )
    throw Error('Incomplete Nova trial configuration');
  return budgetClient(dir, cents, new BedrockRuntimeClient(config));
}
module.exports = { budgetClient, trialClient };
