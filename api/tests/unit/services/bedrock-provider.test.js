'use strict';
jest.mock('@aws-sdk/credential-provider-ini', () => ({ fromIni: jest.fn(() => async () => ({})) }));
jest.mock('@aws-sdk/client-bedrock-runtime', () => ({
  ...jest.requireActual('@aws-sdk/client-bedrock-runtime'),
  BedrockRuntimeClient: jest.fn(() => ({ send: async () => ({ usage: {} }), destroy: jest.fn() })),
}));
const provider = require('../../../src/services/bedrock-provider');

test('a dedicated Bedrock profile does not replace process-wide AWS credentials', async () => {
  const prior = process.env.POSNIC_MANAGED_AI_AWS_PROFILE;
  const originalGlobal = process.env.AWS_PROFILE;
  process.env.POSNIC_MANAGED_AI_AWS_PROFILE = 'posnic-ask-bedrock';
  try {
    await provider.ask({ prompt: 'Synthetic request' });
    expect(require('@aws-sdk/credential-provider-ini').fromIni).toHaveBeenCalledWith({
      profile: 'posnic-ask-bedrock',
    });
    expect(require('@aws-sdk/client-bedrock-runtime').BedrockRuntimeClient).toHaveBeenCalledWith(
      expect.objectContaining({ credentials: expect.any(Function) })
    );
    expect(process.env.AWS_PROFILE).toBe(originalGlobal);
  } finally {
    if (prior == null) delete process.env.POSNIC_MANAGED_AI_AWS_PROFILE;
    else process.env.POSNIC_MANAGED_AI_AWS_PROFILE = prior;
  }
});

test('managed requests reuse transport but isolate payloads and drain prior configuration', async () => {
  const { BedrockRuntimeClient } = require('@aws-sdk/client-bedrock-runtime');
  const prior = process.env.AWS_REGION;
  const first = { send: jest.fn(), destroy: jest.fn() };
  let finish;
  first.send
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValue({ usage: { inputTokens: 2 } });
  const second = {
    send: jest.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue({ usage: {} }),
    destroy: jest.fn(),
  };
  BedrockRuntimeClient.mockImplementationOnce(() => first).mockImplementationOnce(() => second);
  try {
    process.env.AWS_REGION = 'test-a';
    const slow = provider.ask({ prompt: 'first' });
    expect((await provider.ask({ prompt: 'second' })).tokensIn).toBe(2);
    expect(first.send.mock.calls.map(([cmd]) => cmd.input.messages[0].content)).toEqual([
      [{ text: 'first' }],
      [{ text: 'second' }],
    ]);
    let finishEmbedding;
    first.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishEmbedding = resolve;
        })
    );
    const search = provider.embed('Approved help');
    process.env.AWS_REGION = 'test-b';
    await expect(provider.ask({ prompt: 'third' })).rejects.toThrow('offline');
    expect(first.destroy).not.toHaveBeenCalled();
    finish({ usage: { inputTokens: 7 } });
    expect((await slow).tokensIn).toBe(7);
    expect(first.destroy).not.toHaveBeenCalled();
    finishEmbedding({
      body: Buffer.from(
        JSON.stringify({ embedding: Array(256).fill(0.0625), inputTextTokenCount: 2 })
      ),
    });
    expect((await search).tokensIn).toBe(2);
    expect(first.destroy).toHaveBeenCalledTimes(1);
    await provider.ask({ prompt: 'fourth' });
    expect(second.send).toHaveBeenCalledTimes(2);
  } finally {
    if (prior === undefined) delete process.env.AWS_REGION;
    else process.env.AWS_REGION = prior;
  }
});

test('Bedrock uses Converse with bounded output and returns usage for the ledger', async () => {
  const client = {
    send: jest.fn(async () => ({
      output: { message: { content: [{ text: 'Supported [1]' }] } },
      usage: { inputTokens: 15, outputTokens: 4 },
    })),
  };
  const result = await provider.ask(
    {
      prompt: 'Question',
      system: 'Only use approved sources',
      model: 'global.amazon.nova-2-lite-v1:0',
      maxOutputTokens: 9999,
    },
    client
  );
  expect(client.send.mock.calls[0][0].input).toEqual({
    modelId: 'global.amazon.nova-2-lite-v1:0',
    messages: [{ role: 'user', content: [{ text: 'Question' }] }],
    system: [{ text: 'Only use approved sources' }],
    inferenceConfig: { maxTokens: 4000, temperature: 0 },
  });
  expect(result).toMatchObject({ text: 'Supported [1]', tokensIn: 15, tokensOut: 4 });
});

test('Bedrock propagates failures to the common neutral error handler', async () => {
  await expect(
    provider.ask(
      { prompt: 'Question' },
      {
        send: async () => {
          throw new Error('AccessDenied');
        },
      }
    )
  ).rejects.toThrow('AccessDenied');
});

test('Titan embeddings use normalized 256-dimensional floats and return exact input usage', async () => {
  const vector = Array(256).fill(0.0625);
  const client = {
    send: jest.fn(async () => ({
      body: Buffer.from(JSON.stringify({ embedding: vector, inputTextTokenCount: 9 })),
    })),
  };
  expect(await provider.embed('Approved passage', client)).toEqual({
    vector,
    tokensIn: 9,
    tokensOut: 0,
    model: 'amazon.titan-embed-text-v2:0',
  });
  expect(JSON.parse(client.send.mock.calls[0][0].input.body)).toEqual({
    inputText: 'Approved passage',
    dimensions: 256,
    normalize: true,
    embeddingTypes: ['float'],
  });
  await expect(provider.embed('க'.repeat(3000), client)).rejects.toThrow('8,000');
  expect(client.send).toHaveBeenCalledTimes(1);
});

test('embedding output with missing usage or invalid dimensions cannot be treated as free usable data', async () => {
  for (const data of [
    { embedding: [1], inputTextTokenCount: 1 },
    { embedding: Array(256).fill(0), inputTextTokenCount: 1 },
    { embedding: Array(256).fill(0.1) },
  ]) {
    await expect(
      provider.embed('Approved', {
        send: async () => ({ body: Buffer.from(JSON.stringify(data)) }),
      })
    ).rejects.toThrow('Invalid embedding');
  }
});

test.each(['low', 'medium'])('Nova sends %s effort within the POS output cap', async (effort) => {
  const client = { send: jest.fn(async () => ({ usage: {} })) };
  await provider.ask({ prompt: 'Check stock', effort }, client);
  const input = client.send.mock.calls[0][0].input;
  expect(input.additionalModelRequestFields.reasoningConfig).toEqual({
    type: 'enabled',
    maxReasoningEffort: effort,
  });
  expect(input.inferenceConfig.maxTokens).toBe(4000);
});

test('native report planning keeps filters and schema choices without repeating the catalog', async () => {
  const tool = (name, properties, description) => ({
    toolSpec: { name, description, inputSchema: { json: { type: 'object', properties } } },
  });
  const tools = [
    tool('report', { report: { enum: ['total', 'profit'] }, period: { enum: ['today'] } }),
    tool('add_customer', {}),
    tool('stock_expiry', { period: { enum: ['next_days'] } }, 'Use the requested duration'),
  ];
  const context = {
    question: 'And this week?',
    lastReport: { intent: 'total', employee: 'Rita' },
    reports: { total: 'Sales' },
    accessMode: 'ask',
    expectedDeliveryPeriods: ['next week'],
  };
  const body = {
    ...context,
    otherReportKeys: ['profit'],
    periods: ['today'],
    availableActionTools: ['add_customer'],
    expiryReport: {
      description: 'Use the requested duration',
      periods: ['next_days'],
      jsonFormat: {},
    },
  };
  async function sent(input, feature = 'assist_report_routing') {
    const client = { send: jest.fn().mockResolvedValue({ usage: {} }) };
    await provider.ask({ prompt: JSON.stringify(input), tools, feature }, client);
    const command = client.send.mock.calls[0][0].input;
    expect(command.toolConfig.tools).toEqual(tools);
    return JSON.parse(command.messages[0].content[0].text);
  }
  expect(await sent(body)).toEqual({ ...context, expiryReport: { jsonFormat: {} } });
  expect(await sent(body, 'other')).toEqual(body);
  const extra = {
    ...body,
    otherReportKeys: ['another'],
    periods: ['tomorrow'],
    availableActionTools: ['new_tool'],
    expiryReport: { description: 'Extra guidance' },
  };
  expect(await sent(extra)).toEqual(extra);
});
