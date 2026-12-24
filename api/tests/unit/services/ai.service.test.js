'use strict';

/*
 * The plumbing every AI feature goes through, and the rules it enforces so no
 * feature has to remember them.
 *
 * THE KEY NEVER LEAVES THE SERVER. Every path out of here is checked for it,
 * including the failure paths - which is where a provider's own error message
 * would otherwise carry the request, and sometimes the Authorization header,
 * back to a browser.
 *
 * OFF BY DEFAULT. A shop that configured nothing gets nothing, silently and
 * correctly, and pays nobody.
 *
 * CAPS ARE NOT ADVISORY. These are the shop's money. A loop that asks the same
 * question a thousand times is a mistake somebody makes once, and it should
 * cost them a rupee.
 *
 * THE WIRING IS REAL. settings.repository exports a CLASS; calling resolveGroup
 * on the export gives undefined, which throws, which the caller turns into
 * "could not do that" - dead for every shop and indistinguishable from a
 * provider having a bad day. data-sharing.js shipped with exactly that bug
 * behind twenty-one green tests, so the seam is asserted against the real
 * module and never mocked.
 */

const SettingsRepository = require('../../../src/repositories/settings.repository');
const service = require('../../../src/services/ai.service');
const { GROUPS, groupOf } = require('../../../src/services/settings-groups');

const context = { branchId: 'b', licenseId: 'l' };

/* What a branch has saved, answered the way the real repository answers it. */
const configured = (provider, key, extra = {}) =>
  jest.spyOn(service._repo(), 'resolveGroup').mockImplementation(async (group) => ({
    status: true,
    message: 'success',
    data: {
      group,
      values: group === 'preferences' ? { ai_provider: provider, ...extra } : { ai_api_key: key },
      source: {},
      inherited: {},
    },
  }));

const answered = (text) =>
  jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ content: [{ text }] }),
  });

afterEach(() => {
  jest.restoreAllMocks();
  delete global.fetch;
});

describe('the settings repository is reached the way it is actually exported', () => {
  test('the module exports a constructor, not a ready-made instance', () => {
    expect(typeof SettingsRepository).toBe('function');
    expect(SettingsRepository.prototype.resolveGroup).toBeInstanceOf(Function);
  });

  test('the service holds an INSTANCE, so resolveGroup is callable', () => {
    expect(service._repo()).toBeInstanceOf(SettingsRepository);
    expect(typeof service._repo().resolveGroup).toBe('function');
  });
});

describe('the settings have a home, or the save path would refuse them', () => {
  test('the provider and model are preferences - a screen may show them', () => {
    expect(groupOf('ai_provider')).toBe('preferences');
    expect(groupOf('ai_model')).toBe('preferences');
  });

  test('the key is a secret, so the settings endpoint can only say it exists', () => {
    expect(groupOf('ai_api_key')).toBe('secrets');
    expect(GROUPS.secrets).toContain('ai_api_key');
  });
});

describe('AI Assist models shared with application workflows', () => {
  const id = 'a'.repeat(32);
  const access = () => jest.spyOn(require('../../../src/services/ai-assist-beta'), 'access');
  test('item and ordering tools reuse the scoped connection, while chat keeps its configuration', async () => {
    configured('anthropic', 'legacy', { ai_workflow_model: 'shop-' + id });
    access().mockResolvedValue({ cloud: true });
    const lookup = jest
      .spyOn(require('../../../src/services/ai-assist-shop-models'), 'selectedForLicense')
      .mockResolvedValue({ provider: 'openai', model: 'connected-model', key: 'connected-key' });
    for (const feature of [
      'item_description',
      'item_translation',
      'dish_facts',
      'ordering_assistant',
      'voice_order',
      'voice_order_live',
    ]) {
      await expect(service.settingsFor(context, feature)).resolves.toMatchObject({
        provider: 'openai',
        key: 'connected-key',
      });
    }
    await expect(service.realtimeCapable(context)).resolves.toBe(true);
    expect(lookup).toHaveBeenCalledWith(context.licenseId, id);
    await expect(service.settingsFor(context, 'ask_posnic_help')).resolves.toMatchObject({
      key: 'legacy',
    });
  });
  test('assigned models require a current grant and provide text only', async () => {
    configured('openai', 'legacy', { ai_workflow_model: id });
    const grant = access().mockResolvedValue({ cloud: true, assignedModels: [{ id }] });
    await expect(service.settingsFor(context, 'ordering_assistant')).resolves.toMatchObject({
      provider: 'managed_profile',
      model: id,
      key: '',
    });
    await expect(service.realtimeCapable(context)).resolves.toBe(false);
    grant.mockResolvedValue({ cloud: false });
    await expect(service.available(context, undefined, 'item_description')).resolves.toBe(false);
  });
});

describe('off by default', () => {
  test('a shop that configured nothing is not switched on', async () => {
    configured('', '');
    await expect(service.available(context)).resolves.toBe(false);

    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result.status).toBe(false);
    expect(result.message).toMatch(/not set up/i);
  });

  test('a provider chosen but no key pasted is NOT switched on', async () => {
    /* The setting alone is not the feature. A screen that believes it is puts
       a button in front of somebody and fails when they press it. */
    configured('anthropic', '');
    await expect(service.available(context)).resolves.toBe(false);

    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result.message).toMatch(/no api key/i);
  });

  test('a key with no provider is not switched on either', async () => {
    configured('', 'sk-live');
    await expect(service.available(context)).resolves.toBe(false);
  });

  test('switched off explicitly stays off', async () => {
    configured('off', 'sk-live');
    await expect(service.available(context)).resolves.toBe(false);
  });

  test('both set is switched on', async () => {
    configured('anthropic', 'sk-live');
    await expect(service.available(context)).resolves.toBe(true);
  });

  test('available NEVER throws, so a screen can always ask', async () => {
    jest.spyOn(service._repo(), 'resolveGroup').mockRejectedValue(new Error('no database'));
    await expect(service.available(context)).resolves.toBe(false);
  });

  test('a settings read that fails reads as unconfigured, not as a crash', async () => {
    jest.spyOn(service._repo(), 'resolveGroup').mockResolvedValue({
      status: false,
      data: null,
      message: 'Branch context is required',
    });
    await expect(service.settingsFor(context)).resolves.toEqual({
      provider: '',
      model: '',
      key: '',
      /* A shop that never named a spending limit has not asked to be
         stopped, so an unreadable settings row reads as no cap, the same
         way it reads as no provider and no key. */
      cap: null,
      /* Not explicitly switched off. The read failed, so there is no flag
         either way, and absent means on for every switch in that list. It
         is still unusable: no provider and no key. */
      enabled: true,
      askPosnicEnabled: false,
    });
  });
});

describe('reading what a branch configured', () => {
  test('the provider and key come from data.values, not data', async () => {
    /* Reading data itself is the quiet version of the class-vs-instance bug:
       every shop reads as unconfigured however carefully it was set up. */
    configured('Anthropic', ' sk-live ', { ai_model: ' claude-opus-5 ' });
    const settings = await service.settingsFor(context);
    expect(settings.provider).toBe('anthropic'); // cased however it was typed
    expect(settings.key).toBe('sk-live'); // a pasted key carries whitespace
    expect(settings.model).toBe('claude-opus-5');
  });
});

describe('the caps, because a bug must not become an invoice', () => {
  test('nothing asked is refused before any provider is paid', async () => {
    configured('anthropic', 'sk-live');
    global.fetch = jest.fn();
    for (const prompt of ['', '   ', null, undefined]) {
      const result = await service.ask({ prompt }, context);
      expect(result.status).toBe(false);
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('a very long question is cut, not sent whole', async () => {
    configured('anthropic', 'sk-live');
    global.fetch = answered('ok');
    await service.ask({ prompt: 'x'.repeat(service.MAX_PROMPT_CHARS * 3) }, context);

    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    const sent = body.messages[0].content.find((part) => part.type === 'text').text;
    expect(sent.length).toBe(service.MAX_PROMPT_CHARS);
  });

  test('more pictures than the cap allows are trimmed', async () => {
    configured('anthropic', 'sk-live');
    global.fetch = answered('ok');
    const page = { data: 'AAAA', mimeType: 'image/jpeg' };
    await service.ask({ prompt: 'read these', images: Array(20).fill(page) }, context);

    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    const images = body.messages[0].content.filter((part) => part.type === 'image');
    expect(images.length).toBe(service.MAX_IMAGES);
  });

  test('an oversized picture is refused, not uploaded', async () => {
    configured('anthropic', 'sk-live');
    global.fetch = jest.fn();
    /* Measured DECODED, which is what a provider bills for. base64 is a third
       larger than the bytes it carries, so checking the string length would
       let a file through that is really over the cap. */
    const huge = 'A'.repeat(Math.ceil((service.MAX_IMAGE_BYTES + 1024) * (4 / 3)));

    const result = await service.ask(
      { prompt: 'read this', images: [{ data: huge, mimeType: 'image/jpeg' }] },
      context
    );
    expect(result.status).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('a file that is not a picture is refused', async () => {
    configured('anthropic', 'sk-live');
    global.fetch = jest.fn();
    const result = await service.ask(
      { prompt: 'read this', images: [{ data: 'AAAA', mimeType: 'application/pdf' }] },
      context
    );
    expect(result.status).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('asking with no pictures at all is still a normal question', async () => {
    configured('anthropic', 'sk-live');
    global.fetch = answered('ok');
    await expect(service.ask({ prompt: 'hello' }, context)).resolves.toEqual({
      status: true,
      data: { text: 'ok' },
    });
  });
});

describe('the key does not come back out', () => {
  const KEY = 'sk-super-secret-value';
  beforeEach(() => configured('anthropic', KEY));

  test('a provider that throws is reported in one sentence of our own words', async () => {
    /* The realistic leak: a provider echoes the auth header, or the whole
       request, into its error. Pass that through and the key is in a browser. */
    global.fetch = jest.fn().mockRejectedValue(new Error(`401 for x-api-key ${KEY}`));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result.status).toBe(false);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  test('a provider that answers with a status does not leak it either', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 429 });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result.status).toBe(false);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  test('an empty answer is a failure, not a silent success', async () => {
    global.fetch = answered('   ');
    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result.status).toBe(false);
  });

  test('the happy path returns words and nothing else', async () => {
    global.fetch = answered('  the answer  ');
    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result).toEqual({ status: true, data: { text: 'the answer' } });
  });

  test('the key travels to the provider, and only there', async () => {
    global.fetch = answered('ok');
    await service.ask({ prompt: 'hello' }, context);

    const [url, init] = global.fetch.mock.calls[0];
    expect(String(url)).toContain('api.anthropic.com');
    expect(init.headers['x-api-key']).toBe(KEY);
  });
});

describe('every provider keeps the same shape', () => {
  /* A provider that needed its request or its reply special-cased upstream
     would leak which one a shop uses to the caller, which is the thing this
     file exists to prevent. */
  test('each is a function of one options object', () => {
    const names = Object.keys(service.PROVIDERS);
    expect(names.length).toBeGreaterThan(1);
    for (const name of names) {
      expect(typeof service.PROVIDERS[name]).toBe('function');
      expect(service.PROVIDERS[name].length).toBeLessThanOrEqual(1);
      expect(name).toBe(name.toLowerCase());
    }
  });

  test('each sends the key its own way and answers with plain text', async () => {
    const replies = {
      anthropic: { content: [{ text: 'said' }] },
      openai: { choices: [{ message: { content: 'said' } }] },
      google: { candidates: [{ content: { parts: [{ text: 'said' }] } }] },
    };
    // IAM-backed Bedrock is covered by ask-posnic-bedrock.test.js; these
    // providers use the shop's API key and the HTTP fetch contract below.
    for (const name of Object.keys(replies)) {
      configured(name, 'sk-live');
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => replies[name] });

      const result = await service.ask(
        { prompt: 'hello', images: [{ data: 'AAAA', mimeType: 'image/png' }] },
        context
      );
      expect(result).toEqual({ status: true, data: { text: 'said' } });
      jest.restoreAllMocks();
    }
  });

  test('an unknown provider is named, not shrugged at', async () => {
    configured('some-gateway', 'sk-live');
    const result = await service.ask({ prompt: 'hello' }, context);
    expect(result.status).toBe(false);
    expect(result.message).toMatch(/some-gateway/);
  });

  test('a shop may name its own model', async () => {
    /* Accounts differ in which models they are allowed. A shop on a tier the
       default is not on would otherwise be locked out with a 404 it cannot
       act on. */
    configured('anthropic', 'sk-live', { ai_model: 'claude-opus-5' });
    global.fetch = answered('ok');
    await service.ask({ prompt: 'hello' }, context);
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe('claude-opus-5');
  });
});

describe('reading JSON back out of an answer', () => {
  /* Models wrap JSON in prose and in code fences however firmly they are asked
     not to. A feature that crashes on that works in testing and fails on a
     Tuesday. */
  test('plain JSON', () => {
    expect(service.jsonFrom('[{"name":"Dosa"}]')).toEqual([{ name: 'Dosa' }]);
  });

  test('inside a code fence', () => {
    expect(service.jsonFrom('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(service.jsonFrom('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  test('wrapped in an apology', () => {
    expect(service.jsonFrom('Sure! Here you go:\n[{"a":1}]\nLet me know.')).toEqual([{ a: 1 }]);
  });

  test('nonsense answers null, and every caller must survive that', () => {
    for (const said of ['', '   ', null, undefined, 'I cannot do that', '{broken']) {
      expect(service.jsonFrom(said)).toBeNull();
    }
  });

  test('one stray bracket after the answer does not throw the answer away', () => {
    /*
     * WHAT THE OWNER WAS SHOWN, on develop, in the chat, as if it were a
     * sentence:
     *
     *   {"reply":"You might enjoy the Paneer Butter Masala or the Veg
     *   Thali! Both are delicious options.","actions":[]}]
     *
     * The model closed its object and added one character. Both of the old
     * attempts run to the LAST bracket in the text, so both ended on that
     * stray one and both failed; jsonFrom returned null, and the caller's
     * prose fallback printed the JSON at the customer. Counting brackets
     * stops at the character that closes what was opened, so whatever
     * follows is simply not part of it.
     */
    expect(service.jsonFrom('{"reply":"Both are delicious options.","actions":[]}]')).toEqual({
      reply: 'Both are delicious options.',
      actions: [],
    });
    expect(service.jsonFrom('[{"verb":"add"}]]')).toEqual([{ verb: 'add' }]);
    expect(service.jsonFrom('{"a":1}} trailing words')).toEqual({ a: 1 });
  });

  test('a bracket inside a dish name is not the end of the answer', () => {
    /* A shop may well have typed "Curry {special}" on its menu, and a brace
       counted inside a string would cut the object off mid-answer. */
    expect(service.jsonFrom('{"reply":"Try the Curry {special}","actions":[]}}')).toEqual({
      reply: 'Try the Curry {special}',
      actions: [],
    });
    expect(service.jsonFrom('{"reply":"He said \\"}\\" to me","actions":[]}')).toEqual({
      reply: 'He said "}" to me',
      actions: [],
    });
  });
});

test('empty provider answers retain reported usage once without an automatic retry', async () => {
  configured('anthropic', 'fixture');
  const budget = require('../../../src/services/ai-budget');
  const meter = jest.spyOn(budget, 'record').mockResolvedValue(0);
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      content: [],
      usage: { input_tokens: 121, output_tokens: 7 },
    }),
  });
  const result = await service.ask(
    { feature: 'assist_report_routing', prompt: 'fixture' },
    context
  );
  expect(result.status).toBe(false);
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(meter).toHaveBeenCalledTimes(1);
  expect(meter).toHaveBeenCalledWith(
    expect.objectContaining({
      feature: 'assist_report_routing',
      tokensIn: 121,
      tokensOut: 7,
      payer: 'shop',
    }),
    context
  );
});

describe('AI Assist text provider operation discovery', () => {
  const { clarify } = require('../../../src/services/ask-posnic-routing');
  const { reportGates } = require('../../../src/services/ai-assist-report-capabilities');
  const { manifest } = require('../../../src/services/ai-assist-action-registry');
  const { textPlannerRequest } = require('../../../src/services/ai-assist-report-ranking');
  const question = 'Please create a customer group named Family';
  const selection = JSON.stringify({
    toolUse: { name: 'customer_group', input: { name: 'Family' } },
  });

  test.each(['anthropic', 'openai', 'google', 'openrouter'])(
    '%s receives only the offered action contract',
    async (provider) => {
      configured(provider, 'fixture');
      jest.spyOn(require('../../../src/services/ai-budget'), 'record').mockResolvedValue(0);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: selection } }],
          content: [{ text: selection }],
          candidates: [{ content: { parts: [{ text: selection }] } }],
          usage: {
            input_tokens: 150,
            output_tokens: 30,
            prompt_tokens: 150,
            completion_tokens: 30,
          },
          usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 30, totalTokenCount: 180 },
        }),
      });
      const run = (commands) =>
        clarify(question, 'action', { mode: 'ask', commands }, (request) =>
          service.ask(request, context)
        );
      const result = await run(['customer_group']);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      const body = JSON.parse(global.fetch.mock.calls[0][1].body);
      const prompt = JSON.parse(
        body.contents?.[0].parts[0].text || body.messages.at(-1).content[0].text
      );
      expect(prompt.question).toBe(question);
      expect(prompt.tools.customer_group.input.required).toEqual(['name']);
      expect(prompt.tools.customer_group.input.properties.name.type).toBe('string');
      expect(prompt.tools).not.toHaveProperty('discount_items');
      expect(result).toMatchObject({ proposedTool: 'customer_group' });
      const denied = await run(['cash_sale']);
      expect(denied.proposedTool).toBeUndefined();
      expect(denied.command).toBeUndefined();
    }
  );

  test('wide discovery preserves every offered schema and prior context within the prompt limit', async () => {
    const grants = Object.fromEntries(
      Object.values(reportGates)
        .flat()
        .map((key) => [key, true])
    );
    const commands = manifest().map((entry) => entry.name);
    let inspected = false;
    await clarify(
      'Which products had the highest quantity sold?',
      'interpret',
      {
        ...grants,
        mode: 'ask',
        commands,
        basketAllowed: true,
        expiryAllowed: true,
        expiryPricingAllowed: true,
      },
      async (request) => {
        const original = JSON.stringify(request);
        const data = JSON.parse(request.prompt);
        data.lastReport = { intent: 'recorded_total', period: 'yesterday' };
        const projected = textPlannerRequest(
          { ...request, prompt: JSON.stringify(data) },
          service.MAX_PROMPT_CHARS
        );
        expect(projected.prompt.length).toBeLessThanOrEqual(service.MAX_PROMPT_CHARS);
        const payload = JSON.parse(projected.prompt);
        expect(payload.lastReport).toEqual(data.lastReport);
        expect(payload.question).toEqual(data.question);
        expect(payload.reports.total).toEqual(data.reports.total);
        expect(payload.reports.items).toEqual(data.reports.items);
        expect(payload.tools.report.input.properties.report.enum).toEqual(
          Object.keys(data.reports)
        );
        expect(Object.keys(payload.tools).length).toBeGreaterThan(20);
        for (const { toolSpec: t } of request.tools)
          expect(payload.tools[t.name].input).toEqual(t.inputSchema.json);
        expect(JSON.stringify(request)).toBe(original);
        inspected = true;
        return { status: false };
      }
    );
    expect(inspected).toBe(true);
  });

  test('an oversized planner request cannot send partial JSON or incur a charge', async () => {
    configured('anthropic', 'fixture');
    global.fetch = jest.fn();
    const result = await service.ask(
      {
        feature: 'assist_report_routing',
        tools: [
          {
            toolSpec: {
              name: 'clarify',
              description: 'Request more information',
              inputSchema: { json: { type: 'object', properties: {} } },
            },
          },
        ],
        prompt: JSON.stringify({ question: 'a'.repeat(service.MAX_PROMPT_CHARS) }),
      },
      context
    );
    expect(result.status).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
