'use strict';
const mockResolve = jest.fn();
jest.mock(
  '../../../src/repositories/settings.repository',
  () =>
    class {
      resolveGroup(...args) {
        return mockResolve(...args);
      }
    }
);
jest.mock('../../../src/services/ai-budget', () => ({
  withinCap: jest.fn(),
  record: jest.fn(async () => {}),
}));
jest.mock('../../../src/services/managed-ai-credits.service', () => ({
  reserve: jest.fn(),
  reconcile: jest.fn(),
  release: jest.fn(),
  markUncertain: jest.fn(async () => {}),
}));
jest.mock('../../../src/services/bedrock-provider', () => ({
  DEFAULT_MODEL: 'global.amazon.nova-2-lite-v1:0',
  ask: jest.fn(),
}));
const ai = require('../../../src/services/ai.service');
const ledger = require('../../../src/services/managed-ai-credits.service');
const bedrock = require('../../../src/services/bedrock-provider');
const originalEnv = { ...process.env };
const context = { licenseId: 'shop-a', branchId: 'branch-a' };
beforeEach(() => {
  jest.clearAllMocks();
  process.env.POSNIC_MANAGED_AI_PROVIDER = 'bedrock';
  delete process.env.POSNIC_MANAGED_AI_KEY;
  delete process.env.POSNIC_MANAGED_AI_MODEL;
  mockResolve.mockResolvedValue({ status: true, data: { values: {} } });
  ledger.reserve.mockResolvedValue({ ok: true, id: 'hold' });
  ledger.reconcile.mockResolvedValue();
  ledger.release.mockResolvedValue();
  bedrock.ask.mockResolvedValue({ text: 'Approved answer [1]', tokensIn: 42, tokensOut: 8 });
});
afterAll(() => {
  process.env = originalEnv;
});

test('managed routing budgets the projected native schema and settles actual usage', async () => {
  const tools = [
    {
      toolSpec: {
        name: 'report',
        description: 'மொத்தம்',
        inputSchema: { json: { type: 'object' } },
      },
    },
  ];
  const request = {
    feature: 'assist_report_routing',
    prompt: 'விற்பனை',
    system: 'Read only',
    tools,
  };
  expect((await ai.ask(request, context)).status).toBe(true);
  const payload = bedrock.ask.mock.calls[0][0];
  expect(payload.tools).toEqual(tools);
  const bytes = Buffer.byteLength(
    request.prompt + request.system + JSON.stringify({ tools, toolChoice: { any: {} } })
  );
  expect(ledger.reserve.mock.calls[0][1].promptChars / 3).toBe(bytes + 128);
  expect(ledger.reconcile).toHaveBeenCalledTimes(1);
  expect(ledger.reconcile.mock.calls[0][2]).toMatchObject({ tokensIn: 42, tokensOut: 8 });
});

test('insufficient room for tools stops inference before any provider traffic', async () => {
  ledger.reserve.mockImplementationOnce(async (_, estimate) => ({
    ok: estimate.promptChars / 3 <= 300,
  }));
  const request = {
    feature: 'assist_report_routing',
    prompt: 'Sales',
    tools: [{ toolSpec: { name: 'report', description: 'x'.repeat(400) } }],
  };
  expect((await ai.ask(request, context)).status).toBe(false);
  expect(bedrock.ask).not.toHaveBeenCalled();
  expect(ledger.reconcile).not.toHaveBeenCalled();
});

test('a help request cannot forward tools or increase its hold with unused schemas', async () => {
  await ai.ask({ prompt: 'Help', tools: [{ toolSpec: { name: 'report' } }] }, context);
  expect(bedrock.ask.mock.calls[0][0].tools).toBeUndefined();
  expect(ledger.reserve.mock.calls[0][1].promptChars / 3).toBe(132);
});

test('managed Bedrock works without a tenant API key and reconciles the reservation', async () => {
  expect(await ai.available(context)).toBe(true);
  const settings = await ai.settingsFor(context);
  expect(settings.key).toBe('');
  expect(ai.modeFor(settings)).toBe('managed');
  expect(
    await ai.ask(
      { prompt: 'Question', system: 'Approved sources only', feature: 'ask_posnic_help' },
      context
    )
  ).toEqual({ status: true, data: { text: 'Approved answer [1]' } });
  expect(ledger.reserve).toHaveBeenCalledWith(
    context,
    expect.objectContaining({ feature: 'ask_posnic_help', model: bedrock.DEFAULT_MODEL })
  );
  expect(ledger.reconcile).toHaveBeenCalledWith(context, expect.anything(), {
    model: bedrock.DEFAULT_MODEL,
    tokensIn: 42,
    tokensOut: 8,
  });
});
test.each([
  [undefined, 1000],
  ['low', 4000],
  ['medium', 4000],
])(
  'Bedrock reservation tracks the actual %p reasoning ceiling',
  async (effort, maxOutputTokens) => {
    const selection = jest
      .spyOn(require('../../../src/services/ai-assist-models'), 'selectedEffort')
      .mockReturnValue(effort);
    try {
      expect((await ai.ask({ prompt: 'Question' }, context)).status).toBe(true);
      expect(ledger.reserve.mock.calls[0][1].maxOutputTokens).toBe(maxOutputTokens);
      expect(bedrock.ask.mock.calls[0][0]).toMatchObject({ maxOutputTokens, effort });
    } finally {
      selection.mockRestore();
    }
  }
);
test('exhausted allowance prevents any AWS request', async () => {
  ledger.reserve.mockResolvedValue({ ok: false, message: 'Allowance exhausted' });
  expect((await ai.ask({ prompt: 'Question' }, context)).status).toBe(false);
  expect(bedrock.ask).not.toHaveBeenCalled();
});
test('a definite provider rejection releases the hold and returns no credential detail', async () => {
  bedrock.ask.mockRejectedValue(
    Object.assign(new Error('private provider detail'), { name: 'AccessDeniedException' })
  );
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  const result = await ai.ask({ prompt: 'Question' }, context);
  expect(result.message).toBe('The AI service did not answer');
  expect(ledger.release).toHaveBeenCalled();
  logger.mockRestore();
});

test('a timeout retains its hold until billing can be reconciled', async () => {
  bedrock.ask.mockRejectedValue(
    Object.assign(new Error('private timeout detail'), { name: 'TimeoutError' })
  );
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await ai.ask({ prompt: 'Question' }, context)).status).toBe(false);
    expect(ledger.release).not.toHaveBeenCalled();
    expect(ledger.markUncertain).toHaveBeenCalledWith(
      context,
      expect.objectContaining({ id: 'hold' })
    );
  } finally {
    logger.mockRestore();
  }
});
test.each([
  [undefined, 3],
  [0, 3],
  [-1, 3],
  [2.5, 3],
  ['42', 3],
  [42, undefined],
  [42, null],
  [42, -1],
  [42, 0],
  [42, Number.MAX_SAFE_INTEGER + 1],
])('unverified usage %p / %p retains the reservation', async (tokensIn, tokensOut) => {
  bedrock.ask.mockResolvedValueOnce({ text: 'Paid answer', tokensIn, tokensOut });
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await ai.ask({ prompt: 'Question' }, context)).toMatchObject({
      status: false,
      data: null,
    });
    expect(bedrock.ask).toHaveBeenCalledTimes(1);
    expect(ledger.release).not.toHaveBeenCalled();
    expect(ledger.reconcile).not.toHaveBeenCalled();
    expect(require('../../../src/services/ai-budget').record).not.toHaveBeenCalled();
    expect(ledger.markUncertain).toHaveBeenCalledWith(
      context,
      expect.objectContaining({ id: 'hold' })
    );
  } finally {
    logger.mockRestore();
  }
});

test('empty paid response still reconciles reported usage', async () => {
  bedrock.ask.mockResolvedValue({ text: '', tokensIn: 42, tokensOut: 1 });
  expect((await ai.ask({ prompt: 'Question' }, context)).status).toBe(false);
  expect(ledger.reconcile).toHaveBeenCalled();
});
test('own provider takes precedence over managed model settings', async () => {
  mockResolve.mockImplementation(async (group) => ({
    status: true,
    data: {
      values:
        group === 'secrets'
          ? { ai_api_key: 'own-key' }
          : group === 'preferences'
            ? { ai_provider: 'openai', ai_model: 'gpt-4o-mini' }
            : {},
    },
  }));
  const settings = await ai.settingsFor(context);
  expect(settings.provider).toBe('openai');
  expect(settings.model).toBe('gpt-4o-mini');
  expect(ai.modeFor(settings)).toBe('own_key');
  const previous = process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK;
  process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK = '1';
  try {
    const { includedCloudAssist } = require('../../../src/services/ai-assist-usage');
    const included = await ai.settingsFor({ ...context, [includedCloudAssist]: true });
    expect(included.provider).toBe('bedrock');
    expect(included.key).toBe('');
    expect((await ai.settingsFor({ ...context, includedCloudAssist: true })).provider).toBe(
      'openai'
    );
  } finally {
    if (previous === undefined) delete process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK;
    else process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK = previous;
  }
});

test.each([0, -1])(
  'managed planner reserves the exact native message with %i bytes of headroom',
  async (extra) => {
    const tools = [
      {
        toolSpec: {
          name: 'report',
          inputSchema: { json: { properties: { report: { enum: ['total', 'profit'] } } } },
        },
      },
    ];
    const contextFields = { question: 'विक्रय', lastReport: { intent: 'total' } };
    const prompt = JSON.stringify({ ...contextFields, otherReportKeys: ['profit'] });
    const system = 'Read only';
    const expected =
      128 +
      Buffer.byteLength(
        JSON.stringify(contextFields) + system + JSON.stringify({ tools, toolChoice: { any: {} } })
      );
    ledger.reserve.mockImplementationOnce(async (_, estimate) => ({
      ok: estimate.promptChars / 3 <= expected + extra,
      id: 'hold',
    }));
    const result = await ai.ask(
      { feature: 'assist_report_routing', prompt, system, tools },
      context
    );
    expect(ledger.reserve.mock.calls[0][1].promptChars / 3).toBe(expected);
    expect(result.status).toBe(extra === 0);
    expect(bedrock.ask).toHaveBeenCalledTimes(extra === 0 ? 1 : 0);
    if (!extra) expect(bedrock.ask.mock.calls[0][0].feature).toBe('assist_report_routing');
  }
);
