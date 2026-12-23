'use strict';

jest.mock('../../../src/models/base.model', () => function MockBaseModel() {});
jest.mock('../../../src/services/ask-posnic-metrics.service', () => ({
  record: jest.fn().mockResolvedValue(),
}));
const platform = require('../../../src/services/ask-posnic-platform.service');

describe('follow-up history scope and retention', () => {
  const BaseModel = require('../../../src/models/base.model');
  const req = { user: { _id: 'user', license: 'shop', branch_id: 'outlet' } };
  const id = '012345678901234567890123';
  afterEach(() => {
    delete BaseModel.prototype.getCollection;
  });

  test('reads only this user, shop and outlet and ignores expired answers', async () => {
    const findOne = jest
      .fn()
      .mockResolvedValueOnce({ store_conversations: true, retention_days: 7 })
      .mockResolvedValueOnce({
        messages: [
          { role: 'assistant', at: new Date(), payload: { intent: 'sales' } },
          { role: 'assistant', at: new Date(0), payload: { intent: 'profit' } },
        ],
      });
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ findOne });
    expect(await platform.previousAnswer(req, id)).toEqual({ intent: 'sales' });
    expect(findOne.mock.calls[1][0]).toEqual({
      _id: expect.any(Object),
      license: 'shop',
      branch_id: 'outlet',
      user_id: 'user',
    });
  });

  test('does not read stored messages when conversation storage is disabled', async () => {
    const findOne = jest.fn().mockResolvedValue({ store_conversations: false });
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ findOne });
    expect(await platform.previousAnswer(req, id)).toBeNull();
    expect(findOne).toHaveBeenCalledTimes(1);
  });
});

describe('Search across published cloud and shop sources', () => {
  const BaseModel = require('../../../src/models/base.model');
  const req = { user: { _id: 'user', license: 'shop', branch_id: 'outlet' } };
  afterEach(() => {
    delete BaseModel.prototype.getCollection;
  });

  test.each([0, 499, 500, 1001])('finds a shop FAQ after %i published documents', async (count) => {
    const faq = {
      _id: 'local',
      title: 'Who approves a refund?',
      kind: 'faq',
      content: 'The duty manager.',
    };
    const find = jest.fn(async function* () {
      for (let i = 0; i < count; i++)
        yield { _id: i, title: 'Refund rules', content: 'A supervisor approves refund requests.' };
      yield faq;
    });
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
    expect(await platform.retrieve(req, 'Who approves a REFUND')).toEqual([
      expect.objectContaining({ exact: true, document_id: 'local', text: faq.content }),
    ]);
    expect(find).toHaveBeenCalledWith({
      license: 'shop',
      status: 'published',
      visibility: 'customer',
    });
  });

  test.each([
    ['Who can change cashier privileges?', 'Manage employee permissions and staff access.'],
    ['Why is the till printer silent?', 'Select a receipt printer and print a test receipt.'],
    ['What merchandise is running low?', 'Review stock on hand and reorder levels for products.'],
    [
      'Can I give money back for a defective purchase?',
      'Return sold goods and refund the customer from a paid invoice.',
    ],
    ['How do I see vendor dues?', 'Review outstanding supplier balances.'],
    ['Where are client rewards?', 'Check customer loyalty points.'],
    ['How do I print SKU stickers?', 'Print labels for each barcode.'],
    ['Move goods between stores', 'Transfer inventory between outlets.'],
  ])(
    'retrieves approved wording for %s without asserting an exact answer',
    async (question, content) => {
      async function* find() {
        yield {
          _id: 'other',
          title: 'Security',
          content: 'A supervisor can change the till password.',
        };
        yield { _id: 'guide', title: 'Manual', content };
      }
      BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
      const [result] = await platform.retrieve(req, question);
      expect(result).toMatchObject({ document_id: 'guide', text: content });
      expect(result.exact).toBeFalsy();
      expect(result.manual).toBeFalsy();
    }
  );

  test.each([0, 500, 1001])(
    'complete topic survives partial matches after %i documents',
    async (count) => {
      async function* find() {
        yield { _id: 'partial', title: 'Register', content: 'Count the till in silent mode.' };
        for (let i = 0; i < count; i++)
          yield { _id: i, title: 'Billing', content: 'Accept cash at checkout.' };
        yield {
          _id: 'guide',
          title: 'Hardware',
          content: 'Print a test page on the receipt printer.',
        };
      }
      BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
      const question = 'Why is the till printer silent?';
      expect((await platform.retrieve(req, question, 1)).map((m) => m.document_id)).toEqual([
        'guide',
      ]);
      expect((await platform.retrieve(req, question)).map((m) => m.document_id)).toEqual([
        'guide',
        'partial',
      ]);
    }
  );

  test.each(['own_key', 'managed'])(
    'a partial vector match cannot displace a complete topic in %s',
    async (mode) => {
      const engine = require(
        mode === 'own_key'
          ? '../../../src/services/ask-posnic-own-key-semantic.service'
          : '../../../src/services/ask-posnic-semantic.service'
      );
      const ai = require('../../../src/services/ai.service');
      const partial = 'Check client phone numbers.';
      async function* find() {
        for (let i = 0; i < 10; i++)
          yield { _id: i, title: 'Pricing', content: 'Apply discounts before payment.' };
        yield { _id: 'a', title: 'Contacts', content: partial };
        yield { _id: 'b', title: 'Benefits', content: 'Review customer loyalty points.' };
      }
      BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
      BaseModel.getDb = jest.fn().mockResolvedValue({});
      try {
        jest.spyOn(ai, 'settingsFor').mockResolvedValue({});
        jest.spyOn(ai, 'modeFor').mockReturnValue(mode);
        const retrieve = jest
          .spyOn(engine, 'retrieve')
          .mockResolvedValue([{ document_id: 'a', chunk: 0, text: partial }]);
        const hits = await platform.retrieve(req, 'How do I check client rewards?');
        expect(retrieve).toHaveBeenCalledTimes(1);
        expect(hits.map((m) => m.document_id)).toEqual(['b', 'a']);
        expect(hits[0].hybrid_score).toBeLessThan(hits[1].hybrid_score);
      } finally {
        delete BaseModel.getDb;
        jest.restoreAllMocks();
      }
    }
  );

  test('ranks action-specific instructions across chunks and full batches', async () => {
    const generic = 'Customers earn loyalty points on paid sales.';
    const instructions = 'Check customer loyalty points under Benefits.';
    async function* find() {
      for (let i = 0; i < 502; i++) yield { _id: i, title: 'Points', content: generic };
      yield { _id: 'late', title: 'Guide', chunks: [generic, instructions] };
    }
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
    expect(await platform.retrieve(req, 'How do I check client rewards?', 1)).toEqual([
      expect.objectContaining({ document_id: 'late', chunk: 1, text: instructions }),
    ]);
  });

  test('unrelated paragraphs and separate documents cannot form one match', () => {
    const search = require('../../../src/services/ai-assist-help-concepts').conceptSearch(
      'cashier privileges'
    );
    expect(
      search(
        [
          { content: 'Employee scheduling.\n\nDevice permissions.' },
          { content: 'Employee scheduling.' },
          { content: 'Device permissions.' },
        ],
        3
      )
    ).toEqual([]);
  });

  test('exact FAQ priority is stable across cursor orders and equal publication times', async () => {
    const question = 'Who approves a refund?';
    const faq = { title: question, kind: 'faq', published_at: new Date(1000) };
    const sources = [
      {
        ...faq,
        _id: '9',
        origin: 'posnic-intranet',
        content: 'Supervisor',
        published_at: new Date(3000),
      },
      {
        ...faq,
        _id: '8',
        content: 'Cashier',
        published_at: new Date(999),
        updated_at: new Date(4000),
      },
      { ...faq, _id: '1', content: 'Manager' },
      { ...faq, _id: '2', content: 'Owner' },
      { ...faq, _id: '3', content: '  ' },
    ];
    for (const rows of [sources, [...sources].reverse()]) {
      BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find: () => rows });
      expect(await platform.retrieve(req, 'Who approves a REFUND')).toEqual([
        expect.objectContaining({ exact: true, document_id: '2', text: 'Owner' }),
      ]);
    }
  });

  test('topic search cannot displace a later exact FAQ', async () => {
    async function* find() {
      yield { _id: 'guide', title: 'Access', content: 'Review employee permissions.' };
      for (let i = 0; i < 500; i++)
        yield { _id: i, title: 'Accounting', content: 'Close a register.' };
      yield {
        _id: 'policy',
        title: 'Cashier privileges',
        kind: 'faq',
        content: 'The shop owner assigns access.',
      };
    }
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
    expect(await platform.retrieve(req, 'Cashier privileges')).toEqual([
      expect.objectContaining({ document_id: 'policy', exact: true }),
    ]);
  });

  test.each([
    'cashier privileges for satellite weather',
    'vendor dues and customer rewards',
    'employee',
    'print',
    'customer loyalty 9000',
    'cashier privileges for cryptocurrency',
  ])('does not drop unsupported subjects or combine unrelated sources for %s', (question) => {
    expect(
      require('../../../src/services/ai-assist-help-concepts').conceptSearch(question)
    ).toBeNull();
  });

  test('retains earlier relevant passages after scanning a later batch', async () => {
    async function* find() {
      yield { _id: 'need', title: 'Receipt', content: 'Align receipt printer paper.' };
      for (let i = 0; i < 501; i++) yield { _id: i, title: 'Inventory', content: 'Count items.' };
    }
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ find });
    expect(await platform.retrieve(req, 'receipt printer paper')).toEqual([
      expect.objectContaining({ document_id: 'need' }),
    ]);
  });
});

describe('AI Assist capability policy', () => {
  const req = { user: { _id: 'user', license: 'shop', branch_id: 'outlet' } };

  test('source review keeps shop isolation while normal citations exclude unpublished sources', async () => {
    const BaseModel = require('../../../src/models/base.model');
    const findOne = jest.fn().mockResolvedValue(null);
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ findOne });
    try {
      const id = '012345678901234567890123';
      await platform.getDocument(req, id);
      expect(findOne.mock.calls[0][0]).toMatchObject({
        license: 'shop',
        status: 'published',
        visibility: 'customer',
      });
      await platform.getDocument(req, id, { review: true });
      expect(findOne.mock.calls[1][0]).toEqual({ _id: expect.any(Object), license: 'shop' });
      await platform.getDocument(req, id, { review: 'true' });
      expect(findOne.mock.calls[2][0]).toMatchObject({
        status: 'published',
        visibility: 'customer',
      });
    } finally {
      delete BaseModel.prototype.getCollection;
    }
  });

  test('action signing keeps standalone fallbacks and isolates tenant secrets', async () => {
    const crypto = require('node:crypto');
    const ctx = require('../../../src/db/tenant-context');
    const BaseModel = require('../../../src/models/base.model');
    const names = ['ASK_POSNIC_ACTION_SECRET', 'SESSION_SECRET'];
    const previous = names.map((name) => process.env[name]);
    const previousMode = ctx.isMultiTenant();
    const insertOne = jest.fn().mockResolvedValue({ insertedId: 'draft' });
    BaseModel.prototype.getCollection = jest.fn().mockResolvedValue({ insertOne });
    const verify = async (secret) => {
      const draft = await platform.createDraft(req, 'stock_count', {});
      const [body, signature] = draft.token.split('.');
      expect(signature).toBe(crypto.createHmac('sha256', secret).update(body).digest('base64url'));
    };
    try {
      ctx.enableMultiTenant(false);
      process.env.SESSION_SECRET = 'synthetic-standalone-session';
      for (const value of [undefined, '', 'synthetic-standalone-action']) {
        if (value === undefined) delete process.env.ASK_POSNIC_ACTION_SECRET;
        else process.env.ASK_POSNIC_ACTION_SECRET = value;
        await verify(value || process.env.SESSION_SECRET);
      }
      ctx.enableMultiTenant(true);
      await Promise.all(
        ['synthetic-shop-a', 'synthetic-shop-b'].map((secret) =>
          ctx.runWithTenant({ db: {}, secrets: { SESSION_SECRET: secret } }, async () => {
            await new Promise((resolve) => setImmediate(resolve));
            await verify(secret);
          })
        )
      );
      insertOne.mockClear();
      await expect(platform.createDraft(req, 'stock_count', {})).rejects.toThrow(
        /no SESSION_SECRET for the shop in context/
      );
      await ctx.runWithTenant({ db: {}, secrets: {} }, async () => {
        await expect(platform.createDraft(req, 'stock_count', {})).rejects.toThrow(
          /no SESSION_SECRET for the shop in context/
        );
      });
      expect(insertOne).not.toHaveBeenCalled();
    } finally {
      ctx.enableMultiTenant(previousMode);
      names.forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
      });
      delete BaseModel.prototype.getCollection;
    }
  });

  test('scoping never propagates the API credential or password into identifier inputs', () => {
    expect(
      platform.scope({
        user: { ...req.user, apikey: 'synthetic-key', password: 'synthetic-password' },
      })
    ).toEqual({ license: 'shop', branch_id: 'outlet', user_id: 'user' });
  });

  test('even signed malformed claims cannot supply Mongo operators or bypass expiry validation', async () => {
    const crypto = require('node:crypto');
    const oldSecret = process.env.ASK_POSNIC_ACTION_SECRET;
    process.env.ASK_POSNIC_ACTION_SECRET = 'synthetic-action-validation-secret';
    const BaseModel = require('../../../src/models/base.model');
    const getCollection = jest.fn();
    BaseModel.prototype.getCollection = getCollection;
    const execute = jest.fn();
    const claims = {
      ...platform.scope(req),
      nonce: 'a'.repeat(32),
      type: 'stock_count',
      expires: Date.now() + 60000,
    };
    const signed = (value) => {
      const body = Buffer.from(JSON.stringify(value)).toString('base64url');
      return (
        body +
        '.' +
        crypto
          .createHmac('sha256', process.env.ASK_POSNIC_ACTION_SECRET)
          .update(body)
          .digest('base64url')
      );
    };
    try {
      for (const value of [
        null,
        [],
        { ...claims, nonce: { $ne: null } },
        { ...claims, nonce: ['a'.repeat(32)] },
        { ...claims, type: { $ne: null } },
        { ...claims, expires: null },
        { ...claims, expires: 'never' },
      ]) {
        await expect(platform.confirmDraft(req, signed(value), execute)).rejects.toThrow(
          /Invalid action confirmation/
        );
      }
      for (const token of [
        { $ne: null },
        signed(claims) + '.extra',
        'a'.repeat(2 * 1024 * 1024 + 1),
      ]) {
        await expect(platform.confirmDraft(req, token, execute)).rejects.toThrow(
          /Invalid action confirmation/
        );
      }
      expect(getCollection).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      const findOneAndUpdate = jest.fn().mockResolvedValue(null);
      getCollection.mockResolvedValue({ findOneAndUpdate });
      await expect(platform.confirmDraft(req, signed(claims), execute)).rejects.toThrow(
        /already used/
      );
      expect(findOneAndUpdate.mock.calls[0][0]).toMatchObject({
        nonce: { $eq: claims.nonce },
        type: { $eq: 'stock_count' },
        expires_at: { $gt: expect.any(Date) },
        license: 'shop',
        branch_id: 'outlet',
        user_id: 'user',
        status: 'pending',
      });
    } finally {
      if (oldSecret === undefined) delete process.env.ASK_POSNIC_ACTION_SECRET;
      else process.env.ASK_POSNIC_ACTION_SECRET = oldSecret;
      delete BaseModel.prototype.getCollection;
    }
  });

  test.each(['stock_count', 'sale_draft'])(
    '%s cannot verify a missing approval or malformed saved line',
    (type) => {
      const { matchesApprovedRows } = require('../../../src/services/ask-posnic-action-identity');
      const item = { item_id: 'product', expected_quantity: 7, qty: 1, unit_price: 3 };
      const row = { quote_id: 'quote', items: [item] };
      const key = type === 'stock_count' ? 'items' : 'lines';
      expect(matchesApprovedRows({ type }, row)).toBe(false);
      expect(matchesApprovedRows({ type, payload: { [key]: [null] } }, row)).toBe(false);
      expect(
        matchesApprovedRows({ type, payload: { [key]: [item] } }, { ...row, items: [null] })
      ).toBe(false);
    }
  );

  test('confirmed-action telemetry counts only the first audit projection, including recovery replays', async () => {
    const BaseModel = require('../../../src/models/base.model');
    const metrics = require('../../../src/services/ask-posnic-metrics.service');
    const updateOne = jest
      .fn()
      .mockResolvedValueOnce({ upsertedCount: 1 })
      .mockResolvedValue({ upsertedCount: 0 });
    const draft = {
      _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      type: 'stock_count',
      status: 'completed',
      payload: { items: [{ item_id: 'product', expected_quantity: 7 }] },
      output: { private: 'business output' },
    };
    BaseModel.prototype.getCollection = jest.fn(async (name) =>
      name === 'ask_posnic_audit'
        ? { updateOne }
        : {
            findOne: async () =>
              name === 'ask_posnic_action_drafts'
                ? draft
                : { _id: 'saved-count', items: [{ item_id: 'product', expected_quantity: 7 }] },
          }
    );
    const actor = {
      user: {
        ...req.user,
        license: 'bbbbbbbbbbbbbbbbbbbbbbbb',
        branch_id: 'cccccccccccccccccccccccc',
      },
    };
    await platform.actionOutcome(actor, draft._id);
    await platform.actionOutcome(actor, draft._id);
    expect(metrics.record).toHaveBeenCalledTimes(1);
    expect(metrics.record).toHaveBeenCalledWith({ licenseId: actor.user.license }, 'quality', {
      actions_confirmed: 1,
    });
    delete BaseModel.prototype.getCollection;
  });

  test('rejects oversized authored knowledge instead of truncating restrictions', async () => {
    await expect(
      platform.saveDocument(req, { title: 'Policy', content: 'x'.repeat(200001) })
    ).rejects.toThrow(/200,000/);
    await expect(
      platform.saveDocument(req, { title: 'x'.repeat(201), content: 'Policy' })
    ).rejects.toThrow(/title exceeds 200/);
  });

  test('validates every bundle source before opening a collection for writes', async () => {
    const valid = {
      title: 'Policy',
      content: 'Complete instructions',
      status: 'published',
      visibility: 'customer',
    };
    await expect(
      platform.importBundle(req, {
        schema: 'posnic.ask-knowledge.v1',
        documents: [valid, { ...valid, content: 'x'.repeat(200001) }],
      })
    ).rejects.toThrow(/200,000/);
    await expect(
      platform.importBundle(req, { schema: 'posnic.ask-knowledge.v1', documents: [valid, null] })
    ).rejects.toThrow(/invalid source/);
  });

  test('defaults to enabled when no role list is configured', () => {
    expect(
      platform.capabilityAllowed({ insights_enabled: true, roles: {} }, 'insights', {
        role: 'cashier',
      })
    ).toBe(true);
  });

  test('honours capability switches and role allowlists', () => {
    expect(
      platform.capabilityAllowed({ actions_enabled: false, roles: {} }, 'actions', {
        role: 'admin',
      })
    ).toBe(false);
    expect(
      platform.capabilityAllowed(
        { actions_enabled: true, roles: { actions: ['admin', 'manager'] } },
        'actions',
        { role: 'cashier' }
      )
    ).toBe(false);
    expect(
      platform.capabilityAllowed(
        { actions_enabled: true, roles: { actions: ['admin', 'manager'] } },
        'actions',
        { role: 'manager' }
      )
    ).toBe(true);
  });

  test('normalizes role policy and discards unknown roles', () => {
    expect(
      platform.normalizeRoles({
        help: ['Manager', 'manager', 'unknown'],
        insights: ['owner', 'cashier'],
        unrelated: ['admin'],
      })
    ).toEqual({ help: ['manager'], insights: ['owner', 'cashier'] });
  });

  test('normalizes FAQ questions for exact matching', () => {
    expect(platform.normalizeQuestion('How do I return a sale?')).toBe('how do i return a sale');
    expect(platform.normalizeQuestion('  HOW-do I return a sale!! ')).toBe(
      'how do i return a sale'
    );
  });

  test('an invalid-only role list cannot silently become allow-all', () => {
    expect(() => platform.normalizeRoles({ actions: ['invented'] })).toThrow('valid role');
  });
});
