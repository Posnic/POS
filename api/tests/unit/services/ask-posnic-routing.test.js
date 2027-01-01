'use strict';
// Intent discovery imports report modules. Routing tests must never connect to a shop.
jest.mock('../../../src/models/base.model', () => function MockBaseModel() {});
const { clarify, classifyGap } = require('../../../src/services/ask-posnic-routing');

describe('message draft routing', () => {
  const context = { mode: 'ask', commands: ['campaign', 'supplier_message', 'cash_sale'] };
  const question = 'Help me write to the vendor about the remaining delivery';
  const run = (plan, options = context) =>
    clarify(question, 'action', options, async () => ({
      status: true,
      data: { text: JSON.stringify(plan) },
    }));
  test('offers only the intended form and accepts no transaction arguments', async () => {
    expect(classifyGap(question, 'unknown')).toBe('action');
    const valid = { command: 'supplier_message', arguments: {} };
    expect(await run(valid)).toMatchObject({ proposedTool: 'supplier_message' });
    for (const plan of [
      { ...valid, token: 'unexpected' },
      { ...valid, arguments: { send: 'yes' } },
      { ...valid, command: 'campaign' },
      { toolUse: { name: 'supplier_message', input: { recipient: 'all' } } },
      { command: 'cash_sale', arguments: {} },
    ])
      expect(await run(plan)).not.toHaveProperty('proposedTool');
    expect(await run(valid, { mode: 'read', commands: context.commands })).not.toHaveProperty(
      'proposedTool'
    );
    expect(await run(valid, { mode: 'ask', commands: ['campaign'] })).not.toHaveProperty(
      'proposedTool'
    );
  });
  test('asks about mixed audiences without calling a provider', async () => {
    const ask = jest.fn();
    const reply = await clarify(
      'Write a message to customers and suppliers',
      'action',
      context,
      ask
    );
    expect(reply.answer).toMatch(/customers or for a supplier/);
    expect(ask).not.toHaveBeenCalled();
  });
  test('keeps instructions and delivery questions separate from composition', async () => {
    expect(classifyGap('How do I write a message to customers?', 'unknown')).toBeNull();
    const reply = await clarify(
      'When is the next delivery from our vendor?',
      'report',
      context,
      async () => ({
        status: true,
        data: { text: JSON.stringify({ command: 'supplier_message', arguments: {} }) },
      })
    );
    expect(reply).not.toHaveProperty('proposedTool');
  });
});
test.each([
  ['Add up all our sales yesterday', 'report'],
  ['Please add up the receipts for this week', 'report'],
  ['Could you add 3 pens to the sale?', 'action'],
  ['Add a product category for tea', 'action'],
])('distinguishes aggregation from creation for %s', (question, expected) => {
  expect(classifyGap(question, 'unknown')).toBe(expected);
});

test.each(['report', 'interpret'])(
  'a read-only %s excludes stale commands and rejects injected actions',
  async (kind) => {
    for (const mode of kind === 'report' ? ['ask', 'auto', 'read'] : ['read']) {
      for (const response of [
        { command: 'add_customer', arguments: { name: 'Sam', phone: '2025550101' } },
        { toolUse: { name: 'add_customer', input: { name: 'Sam', phone: '2025550101' } } },
      ]) {
        const ask = jest
          .fn()
          .mockResolvedValue({ status: true, data: { text: JSON.stringify(response) } });
        const plan = await clarify(
          'Show sales for Sam 2025550101',
          kind,
          {
            mode,
            commands: ['add_customer', 'receipt_review', 'cash_sale'],
            reportAllowed: true,
          },
          ask
        );
        expect(ask).toHaveBeenCalledTimes(1);
        const { prompt, tools, system } = ask.mock.calls[0][0];
        expect(JSON.parse(prompt).availableActionTools).toEqual([]);
        expect(system).not.toMatch(/cash_sale|receipt_review|command,arguments/);
        const names = tools.map((entry) => entry.toolSpec.name);
        expect(names).toContain('report');
        expect(
          names.filter((n) => ['add_customer', 'receipt_review', 'cash_sale'].includes(n))
        ).toEqual([]);
        expect(plan.proposedTool).toBeUndefined();
        expect(plan.mode).not.toBe('model_action_preview');
      }
    }
  }
);

test('spoken product plurals require a unique matching name in a counted POS sale', async () => {
  const { chatLines } = require('../../../src/services/ai-assist-order-lines');
  const resolve = (line, catalog, options = {}) =>
    chatLines({}, line, {
      forSale: true,
      channel: 'pos',
      lookupItem: async (name) => catalog[name],
      ...options,
    });
  const berry = { _id: 'b1', name: 'Berry' };
  const catalog = { Berry: berry };
  expect(await resolve('3 Berries', catalog)).toBe('3 x b1');
  for (const choices of [
    { ...catalog, Berries: { _id: 'b2', name: 'Berries' } },
    { ...catalog, Berrie: { _id: 'b3', name: 'Berrie' } },
    { ...catalog, Berries: { _id: 'Berries' } },
    { Berry: { _id: 'b4', name: 'Berry syrup' } },
  ])
    expect(await resolve('3 Berries', choices)).toBe('3 x Berries');
  for (const options of [{ forSale: false }, { channel: 'online' }])
    expect(await resolve('3 Berries', catalog, options)).toBe('3 x Berries');
  expect(await resolve('1 Berries', catalog)).toBe('1 x Berries');
  expect(await resolve('3 Berry cartons', catalog)).toBe('3 x Berry cartons');
  expect(await resolve('3 ABC123s', { ABC123: berry })).toBe('3 x ABC123s');
});

test('a single-line provider command cannot select just part of a basket', async () => {
  const command = { command: 'cash_sale', arguments: { item: 'Tea', quantity: '2' } };
  for (const response of [command, { toolUse: { name: 'cash_sale', input: command.arguments } }]) {
    for (const question of [
      'Charge 2 Tea and a muffin to cash',
      '2 Tea, 3 Bread for cash',
      'Charge 2 Tea plus jam in cash',
    ]) {
      const ask = jest
        .fn()
        .mockResolvedValue({ status: true, data: { text: JSON.stringify(response) } });
      const plan = await clarify(question, 'action', { mode: 'ask', commands: ['cash_sale'] }, ask);
      expect(ask).toHaveBeenCalled();
      expect(plan.mode).not.toBe('model_action_preview');
      expect(plan.proposedTool).toBeUndefined();
    }
  }
});

test('a latest-only model suggestion cannot truncate a plural receipt request', async () => {
  const ask = jest.fn().mockResolvedValue({
    status: true,
    data: { text: JSON.stringify({ report: 'latest', period: null }) },
  });
  const plan = await clarify(
    'Fetch 12 recent receipts for Pat',
    'report',
    { mode: 'ask', reportAllowed: true },
    ask
  );
  expect(ask).toHaveBeenCalled();
  expect(plan.tool?.recent).toBeUndefined();
});

test('action discovery excludes unreachable reports from both provider formats', async () => {
  const ask = jest.fn().mockResolvedValue({ status: false });
  await clarify(
    'Set up a department for spices',
    'action',
    {
      mode: 'ask',
      reportAllowed: true,
      commands: ['create_category'],
    },
    ask
  );
  expect(ask).toHaveBeenCalledTimes(1);
  const { prompt, tools } = ask.mock.calls[0][0];
  const names = tools.map((entry) => entry.toolSpec.name);
  expect(names).toContain('create_category');
  expect(names).not.toContain('commerce_review');
  expect(names).not.toContain('report');
  expect(JSON.parse(prompt).reports).toEqual({});
  expect(JSON.parse(prompt).combinedReport).toBeUndefined();
});

describe('model report windows must come from the operator', () => {
  const route = (question, name, input, context = {}) =>
    clarify(
      question,
      'interpret',
      {
        rankingSalesAllowed: true,
        catalogReportAllowed: true,
        reportAllowed: true,
        taxReportAllowed: true,
        ...context,
      },
      async () => ({
        status: true,
        data: { text: JSON.stringify({ toolUse: { name, input } }) },
      })
    );
  test.each([
    ['Break down receipts by time of day yesterday', 'hourly', 'last month', 'yesterday'],
    ['What did we take per day last week?', 'dailyTrend', 'this month', 'last week'],
    ['How did people pay today?', 'salesByTender', 'last year', 'today'],
    ['Which department led in revenue கடந்த மாதம்?', 'categories', 'today', 'last month'],
    ['Which stock was untouched this year?', 'unsold', null, 'this year'],
    ['What was the highest receipt the previous day?', 'bill', 'today', 'yesterday'],
    ['What is our tax payable this month?', 'tax', 'last year', 'this month'],
    ['How much did the shop take?', 'total', 'last year', null],
    ['What was a typical basket worth?', 'averageTransactionValue', 'yesterday', null],
    ['Which products sold the most?', 'items', 'last week', null],
    [
      'What did each checkout bring in this past week?',
      'averageTransactionValue',
      'this month',
      undefined,
    ],
  ])('%s', async (question, report, period, expected) => {
    const result = await route(
      question,
      'report',
      { report, period },
      report === 'bill' ? { invoiceReportAllowed: true } : {}
    );
    if (expected === undefined) expect(result.tool).toBeUndefined();
    else expect(result.tool?.period).toBe(expected);
  });

  test.each([
    ['Show sales by department and checkout method yesterday', 'today', 'yesterday'],
    ['Split revenue by department and payment method', 'last week', null],
    ['Revenue by payment method and category आज', 'last year', 'today'],
    ['Sales by payment last month and category this week', 'last month', undefined],
    ['Sales by payment and department during Q3', 'today', undefined],
    ['Payment and department breakdown for March 2025', 'this month', undefined],
  ])('composed report · %s', async (question, period, expected) => {
    const result = await route(question, 'commerce_review', {
      reports: ['categories', 'salesByTender'],
      period,
    });
    if (expected === undefined) expect(result.tool).toBeUndefined();
    else expect(result.tool).toMatchObject({ intent: 'commerce_review', period: expected });
  });

  test.each([
    ['Show turnover by month for the last 6 months', 'monthlyTrend'],
    ['Break down turnover by week over the past 8 weeks', 'weeklyTrend'],
  ])('rolling periods are handled by the trend service · %s', async (question, report) => {
    const result = await route(question, 'report', { report, period: 'today' });
    expect(result.tool?.period).toBeNull();
    expect(result.period_selection).toBeUndefined();
  });

  test('sat on the shelf is not a Saturday filter', async () => {
    const result = await route(
      'What just sat on the shelf and how often did buyers come back?',
      'commerce_review',
      { reports: ['unsold', 'segments'], period: 'this year' }
    );
    expect(result.tool).toMatchObject({ intent: 'commerce_review', period: null });
  });

  test('a date choice can restore every offered single-report clarification', async () => {
    const { resolve } = require('../../../src/services/ask-posnic-conversation');
    const { reportCapabilities } = require('../../../src/services/ai-assist-report-capabilities');
    const missing = [];
    for (const [report, cap] of Object.entries(reportCapabilities)) {
      if (!cap.calendarActivity && !cap.combine) continue;
      const response = await route(
        'What happened in July?',
        'report',
        { report, period: 'today' },
        {
          employeeReportAllowed: true,
          staffActivityAllowed: true,
          customerRevenueAllowed: true,
          rankingSalesAllowed: true,
          netEarningsAllowed: true,
        }
      );
      if (!response.period_selection) continue;
      for (const choice of response.suggestions) {
        const next = resolve(choice, { ...response, intent: 'clarification' });
        if (next.intent !== cap.intent || !next.period) missing.push([report, choice]);
      }
    }
    expect(missing).toEqual([]);
  });

  test.each([
    ['employee_sales', 'currentCashier', 'continue_cashier_report'],
    ['customer_revenue', 'currentCustomer', 'continue_customer_report'],
  ])('follow-up window for %s', async (intent, flag, tool) => {
    const context = {
      lastReport: { intent, period: 'last_month' },
      [flag]: true,
      employeeReportAllowed: true,
      customerRevenueAllowed: true,
    };
    if (flag === 'currentCustomer') {
      const revoked = await route(
        'And by card?',
        tool,
        { tender: 'card', period: 'today' },
        { ...context, customerRevenueAllowed: false }
      );
      expect(revoked.tool).toBeUndefined();
    }
    const result = await route('And by card?', tool, { tender: 'card', period: 'today' }, context);
    expect(result.tool?.intent).toBe(intent);
    expect(result.tool?.tender).toBe('card');
    expect(result.tool?.period).toBeUndefined();
    const dated = await route(
      'And by card yesterday?',
      tool,
      { tender: 'card', period: 'this year' },
      context
    );
    expect(dated.tool?.period).toBe('yesterday');
    expect(
      (await route('And by card in July?', tool, { tender: 'card' }, context)).tool
    ).toBeUndefined();
  });
});

describe('same customer report continuation', () => {
  const run = async (
    profile,
    changes = {},
    input = { period: 'today' },
    question = 'And yesterday?'
  ) => {
    const context = {
      reportAllowed: true,
      statementAllowed: true,
      customerProductsAllowed: true,
      currentCustomer: true,
      lastReport: { intent: 'customer_revenue', profile, period: 'month' },
      ...changes,
    };
    let request;
    const result = await clarify(question, 'interpret', context, async (value) => {
      request = value;
      return {
        status: true,
        data: { text: JSON.stringify({ toolUse: { name: 'continue_customer_report', input } }) },
      };
    });
    const tool = request.tools.find(
      (x) => x.toolSpec.name === 'continue_customer_report'
    )?.toolSpec;
    return { result, tool, prior: JSON.parse(request.prompt).lastReport };
  };
  test.each([
    ['statement', 'customerStatement', 'statementAllowed'],
    ['history', 'customerPurchases', 'customerProductsAllowed'],
    ['recommend', 'customerSuggestions', 'customerProductsAllowed'],
  ])('retains %s only for an available customer and current grant', async (profile, key, grant) => {
    const { prior, tool, result } = await run(profile);
    expect(prior).toEqual({
      intent: 'customer_revenue',
      tool: 'continue_customer_report',
      report: key,
    });
    expect(tool.inputSchema.json.required).toEqual(['period']);
    expect(Object.keys(tool.inputSchema.json.properties)).toEqual(['period']);
    expect(result.tool).toEqual({
      intent: 'customer_revenue',
      continueCustomer: true,
      profile,
      period: 'yesterday',
    });
    for (const deny of [{ [grant]: false }, { currentCustomer: false }]) {
      const absent = await run(profile, deny);
      expect(absent.tool).toBeUndefined();
      expect(absent.result.tool).toBeUndefined();
      expect(absent.prior).toBeNull();
    }
    for (const [question, input] of [
      ['And yesterday by card?', { period: 'yesterday', tender: 'card' }],
      ['And in July?', { period: 'yesterday' }],
      ['And for them?', { period: 'yesterday' }],
    ]) {
      expect((await run(profile, {}, input, question)).result.tool).toBeUndefined();
    }
  });
  test('unavailable and unknown customer views never default to another profile', async () => {
    for (const [profile, extra] of [
      [undefined, { currentCustomer: false }],
      ['other', {}],
    ]) {
      const { prior, tool, result } = await run(profile, extra);
      expect(prior).toBeNull();
      expect(tool).toBeUndefined();
      expect(result.tool).toBeUndefined();
    }
  });
});

test.each([
  ['Hourly sales after 09:30 today', 'hourly'],
  ['Sales yesterday until 2pm', 'total'],
  ['Vendas hoje das 8h às 18h', 'hourly'],
  ['Average transaction value before 10 a.m. yesterday', 'averageTransactionValue'],
])('a model cannot replace partial hours with a calendar day for %s', async (question, report) => {
  const reply = await routedMetric(question, report, 'today');
  expect(reply.tool).toBeUndefined();
  expect(reply.mode).toBe('clarification');
  expect(reply.answer).toMatch(/requested hours/);
});

async function routedMetric(question, report, period, access = true) {
  return clarify(
    question,
    'report',
    {
      reportAllowed: access,
      rankingSalesAllowed: access,
      netEarningsAllowed: access,
      employeeReportAllowed: access,
      staffActivityAllowed: access,
    },
    async () => ({
      status: true,
      data: { text: JSON.stringify({ toolUse: { name: 'report', input: { report, period } } }) },
    })
  );
}
test.each([
  ['இன்றைய சராசரி பில் மதிப்பு என்ன?', 'averageTransactionValue', 'this year', 'today'],
  ['What was my average bill நேற்று?', 'averageTransactionValue', 'today', 'yesterday'],
  ['Ippothu staff attendance?', 'staffAttendance', null, 'today'],
  ['Show employee attendance पिछले महीने', 'staffAttendance', 'this week', 'last month'],
  ['Compare sales between our cashiers today', 'teamSales', 'this month', 'today'],
  ['Compare revenue between employees last week', 'teamSales', 'today', 'last week'],
  ['Show average bill this week', 'averageTransactionValue', 'today', 'this week'],
  ['கடந்த வாரம் கடை செலவுகளுக்கு முன் கிடைத்த லாபம்', 'grossProfit', null, 'last week'],
  ['Profit after overheads last year', 'netProfit', 'today', 'last year'],
])('activity calendar is grounded in %s', async (q, report, proposed, expected) => {
  const answer = await routedMetric(q, report, proposed);
  expect(answer.tool?.period).toBe(expected);
});
test.each([
  ['Show average bill आज vs yesterday', 'averageTransactionValue', 'today'],
  ['Average bill கடந்த மாதம் and this month', 'averageTransactionValue', 'this month'],
  ['Compare sales between Monday and Friday between cashiers', 'teamSales', 'today'],
  ['Show attendance in the past 30 days', 'staffAttendance', 'this month'],
  ['Profit before overheads', 'netProfit', 'today'],
  ['Earnings after store expenses', 'grossProfit', 'today'],
  ['Show average bill today', 'averageTransactionValue', 'invalid'],
])('reject contradictory or unsupported report for %s', async (q, report, proposed) => {
  expect((await routedMetric(q, report, proposed)).tool).toBeUndefined();
});
test('employee reporting alone does not authorize attendance', async () => {
  const result = await clarify(
    'Staff attendance today',
    'report',
    { reportAllowed: true, employeeReportAllowed: true, staffActivityAllowed: false },
    async () => ({
      status: true,
      data: {
        text: JSON.stringify({
          toolUse: { name: 'report', input: { report: 'staffAttendance', period: 'today' } },
        }),
      },
    })
  );
  expect(result.tool).toBeUndefined();
});
test('activity resolution cannot add employee access', async () => {
  expect(
    (await routedMetric('Ippothu staff attendance?', 'staffAttendance', null, false)).tool
  ).toBeUndefined();
});
test.each([
  { reports: ['unsold', 'unsold'] },
  { reports: ['slow', 'create_sale'] },
  { reports: ['slow', 'segments', 'categories', 'unsold'] },
  { reports: ['slow', 'segments'], period: 'whenever' },
  { reports: ['slow', 'segments'], branch: 'different outlet' },
])('invalid compound plans are never dispatched: %j', async (input) => {
  const respond = async () => ({
    status: true,
    data: { text: JSON.stringify({ toolUse: { name: 'commerce_review', input } }) },
  });
  expect(
    (
      await clarify(
        'Check my inventory and customers',
        'interpret',
        { reportAllowed: true },
        respond
      )
    ).tool
  ).toBeUndefined();
});

test('registered aggregate names compose in order and never discard qualifiers', () => {
  const {
    explicitCommerce,
    commerceReports,
    offeredCommerce,
  } = require('../../../src/services/ai-assist-report-capabilities');
  const choices = { dailyTrend: 'Daily sales', salesByTender: 'Sales by payment method' };
  expect(offeredCommerce(choices)).toEqual(['dailyTrend', 'salesByTender']);
  expect(commerceReports).toContain('salesByTender');
  expect(explicitCommerce('For this week, show sales by payment method & daily turnover?')).toEqual(
    { components: ['payment_mix', 'daily_sales'] }
  );
  expect(explicitCommerce('Hourly sales and payment mix yesterday')).toEqual({
    components: ['hourly_sales', 'payment_mix'],
  });
  expect(explicitCommerce('Show daily sales and category revenue and customer segments')).toEqual({
    components: ['daily_sales', 'category_performance', 'customer_segments'],
  });
  for (const expression of [
    'sales by category and payment breakdown for Joe',
    'daily sales and cash only',
    'daily sales and payment mix yesterday, void my last bill',
    'payment mix and daily sales for the north outlet',
  ])
    expect(explicitCommerce(expression)).toBeNull();
  for (const text of [
    'daily sales today and hourly sales yesterday',
    'daily sales plus daily revenue',
  ])
    expect(explicitCommerce(text)).toHaveProperty('clarification');
});

test('model cannot broaden filtered tender questions into combined outlet reports', async () => {
  const respond = async () => ({
    status: true,
    data: {
      text: JSON.stringify({
        toolUse: {
          name: 'commerce_review',
          input: { reports: ['salesByTender', 'dailyTrend'], period: 'today' },
        },
      }),
    },
  });
  for (const text of [
    'daily sales and payment split for cash only',
    'Sales by payment method and day excluding card',
  ])
    expect((await clarify(text, 'report', { reportAllowed: true }, respond)).tool).toBeUndefined();
  expect(
    (await clarify('Daily sales and how people paid', 'report', { reportAllowed: false }, respond))
      .tool
  ).toBeUndefined();
});

test('report tools cannot redirect to an action by adding an unexpected field', async () => {
  const respond = async () => ({
    status: true,
    data: {
      text: JSON.stringify({
        toolUse: {
          name: 'report',
          input: {
            report: 'total',
            command: 'customer',
            arguments: { name: 'Mira', phone: '9000000000' },
          },
        },
      }),
    },
  });
  const result = await clarify(
    'Add Mira 9000000000',
    'action',
    { commands: ['add_customer'] },
    respond
  );
  expect(result.proposedTool).toBeUndefined();
  expect(result.suggestions).toEqual([]);
});
test.each([
  ['What stock just sits on the shelf this month?', 'unsold', 'no_sale_items'],
  ['Which sections brought in the money this month?', 'categories', 'category_performance'],
  ['Show first-time versus repeat buyers this month', 'segments', 'customer_segments'],
  ['Plot takings hour by hour this month', 'hourly', 'hourly_sales'],
])('a model can discover and select a scoped report for %s', async (question, key, intent) => {
  const result = await clarify(
    question,
    'interpret',
    { rankingSalesAllowed: true, catalogReportAllowed: true, reportAllowed: true },
    async (request) => {
      const catalog = JSON.parse(request.prompt).reports;
      expect(catalog[key]).toBeTruthy();
      return {
        status: true,
        data: {
          text: JSON.stringify({
            toolUse: { name: 'report', input: { report: key, period: 'this month' } },
          }),
        },
      };
    }
  );
  expect(result.tool).toEqual({ intent, period: 'this month' });
});

test.each([true, false])(
  'tax report discovery and dispatch respect report access %s',
  async (allowed) => {
    const result = await clarify(
      'What GST do we owe?',
      'interpret',
      { reportAllowed: true, taxReportAllowed: allowed },
      async (request) => {
        const report = request.tools.find((entry) => entry.toolSpec.name === 'report');
        const keys = report.toolSpec.inputSchema.json.properties.report.enum;
        expect(keys.includes('tax')).toBe(allowed);
        return {
          status: true,
          data: { text: JSON.stringify({ report: 'tax', period: 'this month' }) },
        };
      }
    );
    if (allowed) expect(result.tool.intent).toBe('tax_payable');
    else expect(result.useKnowledge).toBe(true);
  }
);
test('the interpreter can suggest only a known report and period', async () => {
  const provider = (plan) => async () => ({ status: true, data: { text: JSON.stringify(plan) } });
  const ask = (plan) =>
    clarify(
      'What moved the most this week?',
      'report',
      { rankingSalesAllowed: true, reportAllowed: true },
      provider(plan)
    );
  expect((await ask({ report: 'items', period: 'this week' })).tool).toMatchObject({
    intent: 'top_items',
    period: 'this week',
  });
  for (const plan of [
    { report: 'create_sale', period: 'today' },
    { report: 'total', period: 'custom date' },
  ])
    expect((await ask(plan)).mode).toBe('clarification');
});
test('plain totals, guide questions and filtered totals take different paths', () => {
  expect(classifyGap('Show total sales today', 'sales')).toBeNull();
  expect(classifyGap('How do I make a sale?', 'unknown')).toBeNull();
  expect(classifyGap('Show sales for Maya today', 'sales')).toBe('report');
  expect(classifyGap('Please remove the customer credit limit', 'unknown')).toBe('action');
});

test('model-prepared actions are editable and require source-backed fields', async () => {
  const provider = (phone) => async () => ({
    status: true,
    data: { text: JSON.stringify({ command: 'customer', arguments: { name: 'Rowan', phone } }) },
  });
  const question = 'Please register Rowan with number 2025550101';
  expect(
    (await clarify(question, 'action', { commands: ['add_customer'] }, provider('2025550101')))
      .suggestions
  ).toEqual(['Add customer Rowan 2025550101']);
  expect(
    (await clarify(question, 'action', { commands: ['add_customer'] }, provider('2025550199')))
      .suggestions
  ).toEqual([]);
});

test('Bedrock tool arguments bind to a customer preview without writing', async () => {
  const ask = async () => ({
    status: true,
    data: {
      text: JSON.stringify({
        toolUse: { name: 'add_customer', input: { name: 'Rowan', phone: '2025550101' } },
      }),
    },
  });
  const result = await clarify(
    'Please put Rowan in my customer book with the number 2025550101.',
    'interpret',
    { commands: ['add_customer'] },
    ask
  );
  expect(result.suggestions).toEqual(['Add customer Rowan 2025550101']);
  expect(result.mode).toBe('model_action_preview');
});

test.each([
  'Generate internal barcodes for all products without barcodes',
  'Create a new customer group called Weekend Buyers',
  'Increase selling prices for the Beverages category by 6%',
])(
  'read-only actions explain permissions locally without spending tokens for %s',
  async (question) => {
    const ask = jest.fn();
    const kind = require('../../../src/services/ask-posnic-routing').classifyGap(
      question,
      'unknown'
    );
    expect(kind).toBe('action');
    const result = await clarify(question, kind, { mode: 'read', commands: [] }, ask);
    expect(ask).not.toHaveBeenCalled();
    expect(result.answer).toMatch(/read-only access.*Nothing changed/);
    expect(result.proposedTool).toBeUndefined();
  }
);

test('a disabled model tool is omitted and its unsolicited plan is ignored', async () => {
  const question = 'Please register Rowan with number 2025550101';
  const result = await clarify(
    question,
    'action',
    { mode: 'ask', commands: [], reportAllowed: false },
    async (input) => {
      expect(input.tools.map((tool) => tool.toolSpec.name)).toEqual(['outside_scope', 'clarify']);
      return {
        status: true,
        data: {
          text: JSON.stringify({
            command: 'customer',
            arguments: { name: 'Rowan', phone: '2025550101' },
          }),
        },
      };
    }
  );
  expect(result.suggestions).toEqual([]);
  expect(result.proposedTool).toBeUndefined();
});

test('Assist accepts interactive POS operators and rejects service identities', () => {
  const { requireOperator, allowed } = require('../../../src/services/ai-assist-operator');
  const user = {
    role: 'admin',
    access: { sales: { write: false }, pos_manager_approval: ['reprint_receipt'] },
  };
  expect(allowed(user, 'sales', 'write')).toBe(false);
  expect(allowed(user, 'pos', 'reprint_receipt')).toBe(false);
  for (const identity of [
    { isScopedApiToken: true },
    { isApiKey: true },
    { headers: { 'x-api-key': 'fixture' } },
  ]) {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() },
      next = jest.fn();
    requireOperator({ user, headers: {}, ...identity }, response, next);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  }
});

test('an action referencing a sale cannot fall through to an unrelated report', async () => {
  const question = 'Could you take back the latest receipt?';
  expect(classifyGap(question, 'recent_sales')).toBe('action');
  const context = { commands: ['receipt_review'] };
  const run = (text, target, operation = 'return') =>
    clarify(text, 'action', context, async () => ({
      status: true,
      data: {
        text: JSON.stringify({ toolUse: { name: 'receipt_review', input: { target, operation } } }),
      },
    }));
  expect((await run(question, 'latest')).receiptReview).toEqual({ field: 'return' });
  expect((await run('Refund this bill', 'current')).receiptReview).toBeUndefined();
  expect((await run('Refund bill ABC', 'latest')).receiptReview).toBeUndefined();
  expect((await run('Void the last sale', 'latest')).receiptReview).toBeUndefined();
  for (const phrase of [
    'पिछले बिल का पैसा वापस करो',
    'முந்தைய ரசீதுக்கு பணத்தைத் திருப்பிக் கொடு',
  ]) {
    expect((await run(phrase, 'latest')).receiptReview).toEqual({ field: 'return' });
  }
  for (const phrase of [
    'पिछले महीने का बिल',
    'पिछला बिल रद्द करो',
    'கடைசி பில்லை ரத்து செய்',
    'கடந்த வார ரசீது',
  ]) {
    expect((await run(phrase, 'latest')).receiptReview).toBeUndefined();
  }
  expect((await run('Start a refund for last week', 'latest')).receiptReview).toBeUndefined();
  expect(classifyGap('Please open the previous ticket for a reimbursement', 'refund_help')).toBe(
    'action'
  );
  expect(classifyGap('How do I start a refund for the last checkout?', 'refund_help')).toBeNull();
  expect(classifyGap('Show the refund rate for the last week', 'refund_help')).toBeNull();
});
test('a read-only receipt lookup cannot be overridden by an excluded operation', () => {
  for (const q of [
    'Open our latest receipt without editing it',
    'Read me the last sale, no refund',
  ]) {
    expect(classifyGap(q, 'recent_sales')).toBeNull();
  }
});
test('ambiguous transaction reversal asks what to reverse without offering a write tool', async () => {
  const request = 'Undo the previous transaction';
  const kind = classifyGap(request, 'unknown');
  const provider = jest.fn();
  expect((await clarify(request, kind, { commands: ['receipt_review'] }, provider)).answer).toMatch(
    /customer refund.*supplier return.*payment correction/
  );
  expect(provider).not.toHaveBeenCalled();
});

test('employee report discovery requires permission and a name from the request', async () => {
  const question = 'What did River ring up at the till today?';
  for (const [allowed, name, accepted] of [
    [true, 'River', true],
    [false, 'River', false],
    [true, 'Jo', false],
  ]) {
    const result = await clarify(
      question,
      'interpret',
      { reportAllowed: true, employeeReportAllowed: allowed },
      async (request) => {
        expect(Boolean(JSON.parse(request.prompt).reports.employee)).toBe(allowed);
        return {
          status: true,
          data: {
            text: JSON.stringify({ report: 'employee', employeeName: name, period: 'today' }),
          },
        };
      }
    );
    expect(result.tool?.intent).toBe(accepted ? 'employee_sales' : undefined);
  }
});

test.each([
  [false, true, []],
  [true, false, ['availability', 'alternatives']],
  [true, true, ['price', 'availability', 'alternatives']],
])(
  'basket schemas and JSON routing follow item and sales grants %s %s',
  async (basketAllowed, basketPriceAllowed, expected) => {
    for (const enquiry of ['availability', 'price', 'alternatives']) {
      for (const native of [true, false]) {
        let request;
        const basket = { enquiry, items: '2 Spark Soda' };
        const result = await clarify(
          'What about 2 Spark Soda?',
          'interpret',
          { basketAllowed, basketPriceAllowed },
          async (input) => {
            request = input;
            const reply = native
              ? { toolUse: { name: 'basket_enquiry', input: basket } }
              : { basket };
            return { status: true, data: { text: JSON.stringify(reply) } };
          }
        );
        const tool = request.tools.find((x) => x.toolSpec.name === 'basket_enquiry')?.toolSpec;
        expect(tool?.inputSchema.json.properties.enquiry.enum ?? []).toEqual(expected);
        expect(JSON.parse(request.prompt).basketEnquiry?.enquiries ?? []).toEqual(expected);
        expect(result.basket).toEqual(expected.includes(enquiry) ? basket : undefined);
      }
    }
  }
);

test.each([
  { enquiry: 'price' },
  { items: '2 Spark Soda' },
  { enquiry: 'price', items: '2 Spark Soda', outlet: 'elsewhere' },
])('incomplete or over-specified basket arguments stay out of execution %j', async (basket) => {
  for (const plan of [{ basket }, { toolUse: { name: 'basket_enquiry', input: basket } }]) {
    const result = await clarify(
      'What would 2 Spark Soda cost?',
      'interpret',
      { basketAllowed: true, basketPriceAllowed: true },
      async () => ({ status: true, data: { text: JSON.stringify(plan) } })
    );
    expect(result.basket).toBeUndefined();
  }
});

test.each([
  ['What would 2 Spark Soda cost?', '2 Spark Soda', true, true],
  ['What would 2 Spark Soda cost?', '3 Spark Soda', true, false],
  ['What would two Tea and five Soda cost?', 'five Soda', true, false],
  ['What would 2 Spark Soda cost?', '2 Spark Soda', false, false],
])(
  'basket tools keep source quantities and access for %s',
  async (question, items, allowed, expected) => {
    const result = await clarify(
      question,
      'interpret',
      { basketAllowed: allowed, basketPriceAllowed: allowed },
      async () => ({
        status: true,
        data: {
          text: JSON.stringify({
            toolUse: { name: 'basket_enquiry', input: { enquiry: 'price', items } },
          }),
        },
      })
    );
    expect(Boolean(result.basket)).toBe(expected);
  }
);

test.each([
  [true, null, 'missing_purchase_costs'],
  [false, null, undefined],
  [true, 'last month', undefined],
])(
  'catalog reports check financial access and current data scope',
  async (allowed, period, expected) => {
    const result = await clarify(
      'Which products lack buying prices?',
      'report',
      {
        catalogReportAllowed: true,
        catalogCostReportAllowed: allowed,
      },
      async (request) => {
        expect(Boolean(JSON.parse(request.prompt).reports.missingPurchaseCosts)).toBe(allowed);
        return {
          status: true,
          data: {
            text: JSON.stringify({
              toolUse: { name: 'report', input: { report: 'missingPurchaseCosts', period } },
            }),
          },
        };
      }
    );
    expect(result.tool?.intent).toBe(expected);
  }
);

test.each([
  [true, null, 'below_purchase_cost'],
  [false, null, undefined],
  [true, 'yesterday', undefined],
])(
  'below-cost review requires financial access and current scope',
  async (allowed, period, expected) => {
    const result = await clarify(
      'Are any list prices less than what we pay vendors?',
      'report',
      {
        catalogReportAllowed: true,
        catalogCostReportAllowed: allowed,
      },
      async (request) => {
        expect(Boolean(JSON.parse(request.prompt).reports.belowPurchaseCost)).toBe(allowed);
        const input = { report: 'belowPurchaseCost', period };
        return {
          status: true,
          data: { text: JSON.stringify({ toolUse: { name: 'report', input } }) },
        };
      }
    );
    expect(result.tool?.intent).toBe(expected);
  }
);

test('receipt workflow discovery matches dispatch eligibility in both tool and JSON modes', async () => {
  for (const [question, kind, eligible] of [
    ['What did we just sell?', 'interpret', false],
    ['Show the previous invoice', 'report', false],
    ['Cancel the last sale', 'action', false],
    ['Refund the previous bill', 'action', true],
    ['Correct this invoice', 'action', true],
  ]) {
    let observed;
    await clarify(question, kind, { commands: ['receipt_review'] }, async (request) => {
      observed = [
        request.tools.some((t) => t.toolSpec.name === 'receipt_review'),
        JSON.parse(request.prompt).availableActionTools.includes('receipt_review'),
      ];
      return { status: false };
    });
    expect(observed).toEqual([eligible, eligible]);
  }
});

test('provider output cannot switch a lookup to a return or exchange corrections for refunds', async () => {
  for (const [question, expected] of [
    ['Pull up the latest receipt', undefined],
    ['Show the refund on the previous ticket', undefined],
    ['Don’t refund that bill', undefined],
    ['Refund and edit the last sale', undefined],
    ['Issue a reimbursement for the previous checkout', 'return'],
    ['Please revise the latest transaction', 'editor'],
    ['Last shopper wants their money back on the newest invoice', 'return'],
    ['Pichhle bill ka paisa wapas karo', 'return'],
    ['Pichle bill ka paisa wapas mat karo', undefined],
    ['कृपया अभी जो बिल बनाया है उसका रिफंड मत करना', undefined],
    ['கடைசி பில்லில் பொருட்களை திரும்பப் பெற வேண்டும்', 'return'],
    ['Show me the latest receipt, no refund please', undefined],
    ['Change the layout of the latest receipt', undefined],
    ['Return the last supplier invoice', undefined],
  ]) {
    for (const operation of ['return', 'editor']) {
      for (const native of [true, false]) {
        let schema;
        const result = await clarify(
          question,
          'interpret',
          { commands: ['receipt_review'] },
          async (request) => {
            schema = request.tools.find((t) => t.toolSpec.name === 'receipt_review')?.toolSpec
              .inputSchema.json.properties;
            const input = { target: 'latest', operation };
            const plan = native
              ? { toolUse: { name: 'receipt_review', input } }
              : { command: 'receipt_review', arguments: input };
            return { status: true, data: { text: JSON.stringify(plan) } };
          }
        );
        expect(schema?.operation.enum).toEqual(expected ? [expected] : undefined);
        expect(schema?.target.enum).toEqual(expected ? ['latest'] : undefined);
        expect(result.receiptReview?.field).toBe(expected === operation ? expected : undefined);
      }
    }
  }
});

test('supplier comparison capabilities require explicit financial and receiving eligibility', async () => {
  for (const permitted of [true, false]) {
    for (const [report, intent] of [
      ['supplierPrices', 'supplier_prices'],
      ['cheapestSupplier', 'cheapest_supplier'],
      ['purchaseIncreases', 'purchase_increases'],
    ]) {
      let offered, fields;
      const result = await clarify(
        'What have the vendors been charging us?',
        'interpret',
        { supplierPricesAllowed: permitted, receivingReportAllowed: true },
        async (request) => {
          fields = request.tools.find((t) => t.toolSpec.name === 'report')?.toolSpec.inputSchema
            .json.properties;
          offered = Object.hasOwn(JSON.parse(request.prompt).reports, report);
          return {
            status: true,
            data: {
              text: JSON.stringify({
                toolUse: { name: 'report', input: { report, period: 'last month' } },
              }),
            },
          };
        }
      );
      expect(Boolean(fields?.product)).toBe(permitted);
      expect(Boolean(fields?.supplier)).toBe(permitted);
      expect(offered).toBe(permitted);
      expect(result.tool?.intent).toBe(permitted ? intent : undefined);
      if (permitted) expect(result.tool.period).toBe('last month');
    }
  }
});

test('supplier discovery keeps full names and time windows and exposes only granted fields', async () => {
  for (const [question, input, expected] of [
    ['Compare buying prices for Dark Tea last month', { product: 'Dark Tea' }, 'dark tea'],
    ['Compare buying prices for Dark Tea', { product: 'Tea' }],
    ['Compare buying prices for Dark Tea', { product: 'Coffee' }],
    ['Compare buying prices for Dark Tea', { supplier: 'Dark Tea' }],
    ['Compare buying prices for Tea last month', { product: 'Tea', period: 'today' }],
    ['Compare Dark Tea purchase prices', {}],
    ['Which Lake Foods bills remain unpaid?', { report: 'supplierBalances' }],
    [
      'Which bills remain unpaid for Lake Foods?',
      { report: 'supplierBalances', supplier: 'Lake Foods' },
      'Lake Foods',
    ],
    [
      'Which bills remain unpaid for Lake Foods yesterday?',
      { report: 'supplierBalances', supplier: 'Lake Foods' },
    ],
  ]) {
    const result = await clarify(
      question,
      'interpret',
      { supplierPricesAllowed: true, receivingReportAllowed: true },
      async () => ({
        status: true,
        data: {
          text: JSON.stringify({
            toolUse: { name: 'report', input: { report: 'supplierPrices', ...input } },
          }),
        },
      })
    );
    if (expected) expect(result.tool?.product ?? result.tool?.supplier).toBe(expected);
    else expect(result.tool).toBeUndefined();
  }
});

test('supplier balance discovery respects access and refuses to discard filters or payment instructions', async () => {
  const general = 'Which vendor bills remain unsettled?';
  for (const [question, permitted, period, accepted] of [
    [general, true, null, true],
    [general, false, null, false],
    [general, true, 'last month', false],
    ['Which vendor bills are overdue?', true, null, false],
    ['Show unpaid bills for Garden Tea', true, null, false],
    ['Pay all outstanding vendor bills', true, null, false],
  ]) {
    let offered;
    const result = await clarify(
      question,
      'interpret',
      { supplierPricesAllowed: permitted },
      async (request) => {
        offered = Object.hasOwn(JSON.parse(request.prompt).reports, 'supplierBalances');
        const toolUse = { name: 'report', input: { report: 'supplierBalances', period } };
        return { status: true, data: { text: JSON.stringify({ toolUse }) } };
      }
    );
    expect(offered).toBe(permitted);
    expect(result.tool?.intent).toBe(accepted ? 'supplier_balances' : undefined);
  }
});

test('recurring sales and checkout timing compose without dropping unsupported filters', async () => {
  const input = { reports: ['weekdaySales', 'busiestHours'], period: 'last month' };
  const respond = async () => ({
    status: true,
    data: { text: JSON.stringify({ toolUse: { name: 'commerce_review', input } }) },
  });
  const question = 'Compare weekday revenue and checkout traffic by hour last month';
  const result = await clarify(question, 'report', { reportAllowed: true }, respond);
  expect(result.tool).toEqual({
    intent: 'commerce_review',
    components: ['weekday_sales', 'busy_hours'],
    period: 'last month',
  });
  expect(
    (await clarify(question + ' for cash only', 'report', { reportAllowed: true }, respond)).tool
  ).toBeUndefined();
  expect(
    (await clarify(question, 'report', { reportAllowed: false }, respond)).tool
  ).toBeUndefined();
});

test('demand discovery requires outlet access and rejects incompatible calendar periods', async () => {
  for (const [permitted, period, accepted] of [
    [true, null, true],
    [false, null, false],
    [true, 'last month', false],
  ]) {
    let offered;
    const result = await clarify(
      'Which products are carrying a surplus?',
      'interpret',
      { reorderReportAllowed: permitted },
      async (request) => {
        offered = Object.hasOwn(JSON.parse(request.prompt).reports, 'surplusStock');
        return {
          status: true,
          data: {
            text: JSON.stringify({
              toolUse: { name: 'report', input: { report: 'surplusStock', period } },
            }),
          },
        };
      }
    );
    expect(offered).toBe(permitted);
    expect(result.tool?.intent).toBe(accepted ? 'stock_excess' : undefined);
  }
});

test('wallet discovery accepts only an authorised current lookup for a supplied customer', async () => {
  for (const [permitted, customerName, period, accepted] of [
    [true, 'Mira', null, true],
    [false, 'Mira', null, false],
    [true, 'Else', null, false],
    [true, 'Mira', 'last month', false],
  ]) {
    let offered;
    const result = await clarify(
      'How is Mira doing with rewards?',
      'interpret',
      { loyaltyReportAllowed: permitted },
      async (request) => {
        offered = Object.hasOwn(JSON.parse(request.prompt).reports, 'loyaltyPoints');
        return {
          status: true,
          data: {
            text: JSON.stringify({
              toolUse: { name: 'report', input: { report: 'loyaltyPoints', customerName, period } },
            }),
          },
        };
      }
    );
    expect(offered).toBe(permitted);
    expect(result.tool?.intent).toBe(accepted ? 'loyalty_points' : undefined);
  }
});

test('customer rankings require financial access and cannot silently accept named filters', async () => {
  for (const [permitted, filter, accepted] of [
    [true, {}, true],
    [false, {}, false],
    [true, { customerName: 'Alex' }, false],
  ]) {
    let offered;
    const result = await clarify(
      'Which patrons brought in the most business like Alex?',
      'interpret',
      { customerRankingAllowed: permitted },
      async (request) => {
        offered = Object.hasOwn(JSON.parse(request.prompt).reports, 'customerRanking');
        return {
          status: true,
          data: {
            text: JSON.stringify({
              toolUse: {
                name: 'report',
                input: { report: 'customerRanking', period: null, ...filter },
              },
            }),
          },
        };
      }
    );
    expect(offered).toBe(permitted);
    expect(result.tool?.intent).toBe(accepted ? 'customer_ranking' : undefined);
  }
});

test('customer trends compare matched elapsed time at month end and across daylight saving', () => {
  const { windows } = require('../../../src/services/ai-assist-customer-trends');
  const dates = (date, zone) =>
    windows('month', zone, new Date(date)).map((t) => t.format('YYYY-MM-DD HH:mm Z'));
  expect(dates('2024-03-31T13:00:00Z', 'Asia/Kolkata')).toEqual([
    '2024-02-01 00:00 +05:30',
    '2024-03-01 00:00 +05:30',
    '2024-03-01 00:00 +05:30',
    '2024-03-30 00:00 +05:30',
  ]);
  expect(dates('2026-03-12T13:00:00Z', 'America/New_York')).toEqual([
    '2026-02-01 00:00 -05:00',
    '2026-02-12 09:00 -05:00',
    '2026-03-01 00:00 -05:00',
    '2026-03-12 09:00 -04:00',
  ]);
});

test.each([
  ['What money came in and went out yesterday?', true, ['cashFlow'], 'total'],
  ['What were our inflows and outflows?', false, [], 'cashFlow'],
  ['Which merchandise earned the most last month?', true, ['productProfit'], 'productMargin'],
])(
  'financial routing preserves the metric and permissions for %s',
  async (question, cashFlowAllowed, expected, wrong) => {
    let offered;
    const result = await clarify(
      question,
      'interpret',
      {
        cashFlowAllowed,
        rankingSalesAllowed: true,
        catalogReportAllowed: true,
        reportAllowed: true,
      },
      async (request) => {
        offered = Object.keys(JSON.parse(request.prompt).reports);
        return {
          status: true,
          data: { text: JSON.stringify({ toolUse: { name: 'report', input: { report: wrong } } }) },
        };
      }
    );
    expect(offered).toEqual(expected);
    expect(result.intent).toBeUndefined();
  }
);

test.each([
  ['Could we promote some excess inventory?', true],
  ['Help me choose markdowns for overstocked items', false],
])('surplus recommendations preserve stock report access for %s', async (question, allowed) => {
  expect(classifyGap(question, 'low_stock')).toBe('report');
  let offered;
  const result = await clarify(
    question,
    'report',
    { reportAllowed: true, reorderReportAllowed: allowed },
    async (request) => {
      offered = Object.keys(JSON.parse(request.prompt).reports);
      return {
        status: true,
        data: {
          text: JSON.stringify({
            toolUse: { name: 'report', input: { report: 'clearanceReview', period: null } },
          }),
        },
      };
    }
  );
  expect(offered).toEqual(allowed ? ['clearanceReview'] : []);
  expect(result.tool?.intent).toBe(allowed ? 'clearance_review' : undefined);
});

test.each(['ten percent', '10%', 'ten per cent'])(
  'daily sales alerts preserve the exact requested decline for %s',
  (condition) => {
    const { setupFromQuestion } = require('../../../src/services/ask-posnic-schedule.service');
    const setup = setupFromQuestion('Alert me if daily sales drop by ' + condition);
    expect(setup).toMatchObject({ report: 'sales_drop', frequency: 'daily', decline_percent: 10 });
    expect(setup.clarification).toBeUndefined();
  }
);

test.each([
  '0%',
  '101%',
  '1.5%',
  '-5%',
  'more than 10%',
  'more than ten percent',
  'ten or fifteen percent',
  'ten point five percent',
  '5% vs last year',
  '10% for cash sales',
])('sales alerts do not silently replace the requested condition %s', (condition) => {
  const { setupFromQuestion } = require('../../../src/services/ask-posnic-schedule.service');
  expect(
    setupFromQuestion('Alert me if daily sales drop by ' + condition).clarification
  ).toBeTruthy();
});

test('a proposed catalog discount must match a complete shopwide request', async () => {
  const choose = async () => ({
    status: true,
    data: {
      text: JSON.stringify({ toolUse: { name: 'discount_items', input: { percent: '7' } } }),
    },
  });
  const review = (question) =>
    clarify(question, 'action', { commands: ['discount_items'] }, choose);
  expect((await review('Set a 7% discount across the entire shop')).proposedTool).toBe(
    'discount_items'
  );
  for (const text of [
    'Set a 7% discount on all items except Tea',
    'How do I apply 7% discount to all items?',
    'Give 7% off every product next week',
    'Apply 17% discount to all items',
    'Apply 7% or 8% discount to all items',
    'Do not set 7% discount on all products',
    'Apply a 7% discount on every item in this cart',
    'Give every member 7% off',
  ]) {
    expect((await review(text)).proposedTool).toBeUndefined();
  }
});

test('invoice tools retain missing tender and reject changes to payment scope', async () => {
  const request = (question, fields = {}) =>
    clarify(question, 'action', { commands: ['invoice_payment'] }, async () => ({
      status: true,
      data: {
        text: JSON.stringify({
          toolUse: {
            name: 'invoice_payment',
            input: { invoice: 'AB-27', amount: '80', ...fields },
          },
        }),
      },
    }));
  const base = 'Book 80 for invoice AB-27';
  const draft = await request(base);
  expect(draft.proposedTool).toBe('invoice_payment');
  expect(draft.suggestions).toEqual(['Collect 80 for invoice AB-27']);
  expect((await request(base + ' in cash', { method: 'cash' })).suggestions).toEqual([
    'Collect 80 cash for invoice AB-27',
  ]);
  for (const [question, fields] of [
    [base, { method: 'cash' }],
    [base + ' by card', {}],
    [base + ' in cash or card', { method: 'card' }],
    [base + ' if paid', {}],
    [base + ' and 10 extra', {}],
    [base + ' tomorrow', {}],
  ])
    expect((await request(question, fields)).proposedTool).toBeUndefined();
});

test.each([
  ['Make Green Tea available again', 'restore_product'],
  ['Take Green Tea off the menu', 'withdraw_product'],
])('availability discovery binds the whole reference in %s', async (question, name) => {
  const context = {
    commands: ['withdraw_product', 'restore_product', 'cash_sale'],
    basketAllowed: true,
    expiryAllowed: true,
  };
  for (const product of ['Tea', 'Green', 'Green Tea']) {
    for (const native of [true, false]) {
      const choose = async (request) => {
        expect(request.tools.map((t) => t.toolSpec.name).sort()).toEqual(['clarify', name].sort());
        const input = { product };
        const payload = native ? { toolUse: { name, input } } : { command: name, arguments: input };
        return { status: true, data: { text: JSON.stringify(payload) } };
      };
      const preview = await clarify(question, 'action', context, choose);
      expect(preview.proposedTool).toBe(product === 'Green Tea' ? name : undefined);
    }
  }
  const denied = jest.fn();
  const refusal = await clarify(
    question,
    'action',
    { ...context, commands: context.commands.filter((c) => c !== name) },
    denied
  );
  expect(refusal.answer).toMatch(/access/);
  expect(denied).not.toHaveBeenCalled();
});
test('cash withdrawals and negative instructions cannot become product withdrawals', async () => {
  const choose = async () => ({
    status: true,
    data: {
      text: JSON.stringify({ toolUse: { name: 'withdraw_product', input: { product: 'cash' } } }),
    },
  });
  const review = (question) =>
    clarify(question, 'action', { commands: ['withdraw_product'] }, choose);
  for (const text of [
    'Withdraw cash from drawer',
    'Never stop offering cash',
    'Do not withdraw product cash',
  ])
    expect((await review(text))?.proposedTool).toBeFalsy();
});

test('product reactivation requires an explicit sale direction and one literal product', async () => {
  const choose = async () => ({
    status: true,
    data: {
      text: JSON.stringify({
        toolUse: { name: 'restore_product', input: { product: 'Tea 500g' } },
      }),
    },
  });
  const review = (question) =>
    clarify(question, 'action', { commands: ['restore_product'] }, choose);
  expect((await review('Make Tea 500g available again')).proposedTool).toBe('restore_product');
  for (const question of [
    'Recover deleted Tea 500g',
    'Put Tea 500g back on sale tomorrow',
    'Resume selling Tea 500g and Milk',
    'Do not reactivate Tea 500g',
    'Restore stock of Tea 500g',
    'Make Tea 1kg available again',
    'Stop selling Tea 500g',
  ])
    expect((await review(question))?.proposedTool).toBeFalsy();
});

test('product withdrawal cannot replace an inventory loss even if proposed by the provider', async () => {
  const choose = async () => ({
    status: true,
    data: {
      text: JSON.stringify({
        toolUse: { name: 'withdraw_product', input: { product: 'Tea 500g' } },
      }),
    },
  });
  const review = (question) =>
    clarify(question, 'action', { commands: ['withdraw_product'] }, choose);
  expect((await review('Stop offering Tea 500g for sale')).proposedTool).toBe('withdraw_product');
  for (const question of [
    'Log broken Tea 500g',
    'Remove 2 Tea 500g',
    'Tea 500g का नुकसान दर्ज करें',
    'சேதமடைந்த Tea 500g-வை இழப்பாக பதிவு செய்யவும்',
    'Write off Tea 500g',
  ]) {
    expect((await review(question)).proposedTool).toBeUndefined();
  }
});

test('barcode discovery rejects requests narrower than the outlet and unavailable actions', async () => {
  const choose = async () => ({
    status: true,
    data: { text: JSON.stringify({ toolUse: { name: 'assign_barcodes', input: {} } }) },
  });
  const context = { commands: ['assign_barcodes'] };
  const question = 'Give every product without a barcode a new code.';
  expect((await clarify(question, 'action', context, choose)).proposedTool).toBe('assign_barcodes');
  for (const prompt of [
    'Assign a barcode to the product without one',
    'Generate missing barcodes for tea only',
    'Do not create missing barcodes for items',
    'Give products without barcodes in Mumbai new codes',
    'Print missing barcodes for products',
    'Assign missing barcodes for 10 products',
  ]) {
    expect((await clarify(prompt, 'action', context, choose)).proposedTool).toBeUndefined();
  }
  expect(
    (await clarify(question, 'action', { commands: [] }, choose)).proposedTool
  ).toBeUndefined();
  expect((await clarify(question, 'report', context, choose)).proposedTool).toBeUndefined();
});

test.each(['action', 'interpret'])(
  'contextual receipt %s uses a scoped plan without sending the bill or unrelated tools',
  async (kind) => {
    const currentReceipt = 'a'.repeat(24);
    const context = {
      currentReceipt,
      commands: ['receipt_review', 'create_category'],
      mode: 'ask',
      basketAllowed: true,
      expiryAllowed: true,
    };
    for (const [question, operation] of [
      ['Please reimburse the shopper for this invoice', 'return'],
      ['Correct the same ticket', 'editor'],
    ]) {
      let request;
      const run = (target) =>
        clarify(question, kind, context, async (input) => {
          request = input;
          return {
            status: true,
            data: {
              text: JSON.stringify({
                toolUse: { name: 'receipt_review', input: { target, operation } },
              }),
            },
          };
        });
      expect((await run('current')).receiptReview).toEqual({
        field: operation,
        id: currentReceipt,
      });
      expect(request.tools.map((x) => x.toolSpec.name).sort()).toEqual([
        'clarify',
        'receipt_review',
      ]);
      expect(JSON.parse(request.prompt)).toEqual({
        question,
        accessMode: 'ask',
        availableActionTools: ['receipt_review'],
      });
      expect(request.system).toContain('"target":"current"');
      expect(JSON.stringify(request)).not.toContain(currentReceipt);
      expect((await run('latest')).receiptReview).toBeUndefined();
    }
  }
);

test.each([
  ['Riverdale', 'River', false],
  ['river.k', 'river', false],
  ['river-12', 'river', false],
  ['River_23', 'River', false],
  ['O’Neil', 'Neil', false],
  ['River@example.org', 'River', false],
  ['River@example.org', 'example.org', false],
  ['அருண்', 'அரு', false],
  ['River', 'RIVER', true],
  ['River’s', 'River', true],
  ['River.K', 'River.K', true],
  ['river+pos@example.org', 'river+pos@example.org', true],
  ['李明', '李明', true],
  ['அருண்', 'அருண்', true],
])(
  'employee name %s must support the whole proposed identity %s',
  async (operator, proposed, accepted) => {
    const result = await clarify(
      'What did ' + operator + ' ring up at the till today?',
      'interpret',
      { reportAllowed: true, employeeReportAllowed: true },
      async () => ({
        status: true,
        data: {
          text: JSON.stringify({ report: 'employee', employeeName: proposed, period: 'today' }),
        },
      })
    );
    if (accepted)
      expect(result.tool).toMatchObject({
        intent: 'employee_sales',
        employeeName: operator.replace(/’s$/, ''),
        period: 'today',
      });
    else expect(result.tool).toBeUndefined();
  }
);

test.each(['Mira', 'Amy', 'Mira-A', 'Mira-Amy@shop'])(
  'loyalty cannot use part of the requested account (%s)',
  async (customerName) => {
    const result = await clarify(
      'How is Mira-Amy@shop.example doing with rewards?',
      'interpret',
      { loyaltyReportAllowed: true },
      async () => ({
        status: true,
        data: {
          text: JSON.stringify({
            toolUse: {
              name: 'report',
              input: { report: 'loyaltyPoints', customerName, period: null },
            },
          }),
        },
      })
    );
    expect(result.tool).toBeUndefined();
  }
);

test('report identity preserves the operator text and removes the correct occurrence from filters', () => {
  const { reportIdentity } = require('../../../src/services/ai-assist-report-capabilities');
  expect(reportIdentity('Cashier Cash took card today.', 'cash')).toEqual({
    name: 'Cash',
    filters: 'Cashier   took card today.',
  });
  expect(reportIdentity("Show sales by O'Neil.", "O'Neil").name).toBe("O'Neil");
  expect(reportIdentity('Show sales by r.k.', 'r.k').name).toBe('r.k');
  expect(reportIdentity('Show sales by rak.', 'r.k')).toBeUndefined();
  expect(reportIdentity('Show sales by Alice.', ' Alice')).toBeUndefined();
});

test('employee plan with no optional period uses the question and never substitutes a store total', async () => {
  const proposal = { report: 'employee', employeeName: 'alex.s' };
  const result = await clarify(
    'What did Alex.S ring up at the till yesterday?',
    'interpret',
    { reportAllowed: true, employeeReportAllowed: true },
    async () => ({ status: true, data: { text: JSON.stringify(proposal) } })
  );
  expect(result.tool).toMatchObject({
    intent: 'employee_sales',
    employeeName: 'Alex.S',
    period: 'yesterday',
  });
});

test('direct cashier queries retain the full tagged email address', () => {
  const { salesRequest } = require('../../../src/services/ai-assist-employees');
  expect(salesRequest('Sales by river+pos@example.org today').name).toBe('river+pos@example.org');
});

describe('scoped seller discovery', () => {
  const context = {
    mode: 'read',
    reportAllowed: true,
    employeeReportAllowed: true,
    seller: { name: 'Asha' },
  };
  const answer = (input) =>
    jest.fn().mockResolvedValue({
      status: true,
      data: {
        text: JSON.stringify({ toolUse: { name: 'report', input } }),
      },
    });
  test.each([
    { report: 'employee', employeeName: 'Ash' },
    { report: 'employee', employeeName: 'Asha', branch: 'all' },
    { report: 'employee', employeeName: 'Asha', period: 'next week' },
    { report: 'customerPurchases', customerName: 'Asha' },
    { report: 'dailyTrend' },
  ])('cannot change the employee or report %j', async (input) => {
    const result = await clarify('What did Asha ring up?', 'report', context, answer(input));
    expect(result.mode).toBe('clarification');
    expect(result.tool).toBeUndefined();
  });
  test.each([
    ['Kal Asha sales?', context.seller],
    ['What did Asha ring up yesterday and today?', context.seller],
    ['What did Asha and Sam ring up?', { ambiguous: true }],
    ['What did Ashanti ring up?', context.seller],
  ])('requires clarification before inference for %s', async (question, seller) => {
    const ask = jest.fn();
    expect((await clarify(question, 'report', { ...context, seller }, ask)).mode).toBe(
      'clarification'
    );
    expect(ask).not.toHaveBeenCalled();
  });
  test('preserves the user date and offers only a scoped read or clarification', async () => {
    const ask = answer({ report: 'employee', employeeName: 'Asha', period: 'today' });
    const result = await clarify('Kal Asha ne kitni sales ki?', 'report', context, ask);
    expect(result.tool).toEqual({
      intent: 'employee_sales',
      employeeName: 'Asha',
      period: 'yesterday',
    });
    expect(ask.mock.calls[0][0].tools.map((t) => t.toolSpec.name)).toEqual(['report', 'clarify']);
  });
  test('a hint cannot grant report access', async () => {
    const ask = answer({ report: 'employee', employeeName: 'Asha' });
    const result = await clarify(
      'What did Asha ring up?',
      'report',
      { ...context, employeeReportAllowed: false },
      ask
    );
    expect(result.tool).toBeUndefined();
  });
  test('a role distinguishes the name from the tender', () => {
    const { reportIdentity } = require('../../../src/services/ai-assist-report-capabilities');
    expect(reportIdentity('card takings for cashier Card', 'Card')).toEqual({
      name: 'Card',
      filters: 'card takings for cashier  ',
    });
  });
});

test.each(['bill', 'latest'])(
  'the model cannot recover revoked invoice report %s',
  async (report) => {
    const question =
      report === 'bill' ? 'What was the highest receipt yesterday?' : 'Retrieve my last receipt';
    const result = await clarify(
      question,
      'interpret',
      { reportAllowed: true, invoiceReportAllowed: false },
      async () => ({
        status: true,
        data: { text: JSON.stringify({ toolUse: { name: 'report', input: { report } } }) },
      })
    );
    expect(result.tool).toBeUndefined();
  }
);

describe('localized report and checkout planning', () => {
  const askFor = (name, input) => async () => ({
    status: true,
    data: { text: JSON.stringify({ toolUse: { name, input } }) },
  });
  test.each([
    ['Ventas de ayer', 'yesterday'],
    ['Quel chiffre d’affaires hier ?', 'yesterday'],
    ['Gesamtumsatz gestern', 'yesterday'],
    ['Total de ontem', 'yesterday'],
    ['कल कितनी बिक्री हुई थी', 'yesterday'],
    ['kal kitni sales hui', 'yesterday'],
    ['Vendas hoje', 'today'],
    ['Umsatz heute', 'today'],
    ['Ventas hoy', 'today'],
    ['Ventes d’aujourd’hui', 'today'],
  ])('resolves %s independently of model dates', async (text, period) => {
    const plan = await clarify(
      text,
      'report',
      { reportAllowed: true },
      askFor('report', { report: 'total', period: period === 'today' ? 'yesterday' : 'today' })
    );
    expect(plan.tool).toMatchObject({ intent: 'recorded_total', period });
  });
  test.each([
    'Ventas desde ayer',
    'आज और कल कितनी बिक्री हुई',
    'kal sales',
    'Ventes demain',
    'heute und gestern',
  ])('asks for a single calendar period on %s', async (text) => {
    const plan = await clarify(
      text,
      'report',
      { reportAllowed: true },
      askFor('report', { report: 'total', period: 'today' })
    );
    expect(plan.period_selection).toBe(true);
  });
  test.each([
    'How many active shops in north district?',
    'Quantas lojas no centro?',
    'எத்தனை கிளைகள் புதியது?',
    'कितनी दुकानें खुली हैं?',
  ])('never answers a location count with revenue for %s', async (text) => {
    const plan = await clarify(
      text,
      'report',
      { reportAllowed: true },
      askFor('report', { report: 'total', period: 'today' })
    );
    expect(plan.mode).toBe('clarification');
    expect(plan.tool).toBeUndefined();
  });
  test('the watchlist requires access and cannot report past inventory', async () => {
    const run = (text, allowed) =>
      clarify(
        text,
        'report',
        { reportAllowed: true, catalogReportAllowed: allowed },
        askFor('report', { report: 'lowStock' })
      );
    expect((await run('Produits sous le seuil', true)).tool?.intent).toBe('low_stock');
    expect((await run('Produits sous le seuil', false)).tool).toBeUndefined();
    expect((await run('Produits sous le seuil hier', true)).tool).toBeUndefined();
  });
  test.each([
    ['Editar la última venta', 'editor'],
    ['Modifier la dernière facture', 'editor'],
    ['Acesse a última venda para fazer uma correção', 'editor'],
    ['Öffne die letzte Quittung zur Korrektur', 'editor'],
    ['Ajustar la transacción más reciente', 'editor'],
    ['सबसे ताज़ी बिक्री की रसीद सुधारें', 'editor'],
    ['கடைசி ரசீதுக்கு திருப்பீடு தயாரி', 'return'],
    ['Mache eine vollständige Rückerstattung für den letzten Verkauf fertig', 'return'],
    ['Prepara un reembolso de la última venta', 'return'],
    ['Bereite eine Rückerstattung für den letzten Verkauf vor', 'return'],
    ['Abra o último recibo para corrigir os itens', 'editor'],
    ['पिछली बिक्री सुधारो', 'editor'],
    ['சமீபத்தில் விற்கப்பட்ட பில்லை திருத்த வேண்டும்', 'editor'],
  ])('offers only the requested checkout review for %s', async (text, operation) => {
    const context = { commands: ['receipt_review'], mode: 'ask' };
    expect(classifyGap(text, 'unknown')).toBe('action');
    const run = (op) =>
      clarify(
        text,
        'action',
        context,
        askFor('receipt_review', { operation: op, target: 'latest' })
      );
    expect((await run(operation)).receiptReview).toEqual({ field: operation });
    expect((await run(operation === 'editor' ? 'return' : 'editor')).receiptReview).toBeUndefined();
  });
  test.each([
    'No editar la última venta',
    'Ne pas modifier la dernière facture',
    'Editar la última factura de compra',
    'Como corrigir o último recibo',
  ])('withholds unsupported review for %s', async (text) => {
    const plan = await clarify(
      text,
      'action',
      { commands: ['receipt_review'], mode: 'ask' },
      askFor('receipt_review', { operation: 'editor', target: 'latest' })
    );
    expect(plan.receiptReview).toBeUndefined();
  });
});

test.each([
  'மிக சமீபத்தில் பதிவான ரசீட்டில் உள்ள எல்லா பொருட்களுக்கும் முழு ரீஃபண்ட் செய்யவும்',
  'Refund the entire latest invoice',
  '¿Preparas el reembolso completo de la última factura?',
  'Prépare un remboursement complet pour le dernier reçu',
  'Prepare um reembolso completo para o último cupom fiscal',
  'Prepare a complete return on the previous invoice',
  'Prepare a complete reimbursement for all products purchased on the latest transaction',
  'Prepare uma devolução integral para cada produto do último recibo fiscal',
  'Mache eine vollständige Rückerstattung für alle Artikel der letzten Rechnung fertig',
  'सबसे हालिया बिक्री की रसीद के सभी सामानों का पूर्ण प्रतिपूर्ति तैयार करें',
  'கடைசி ரசீட்டில் உள்ள அனைத்து பொருட்களுக்கும் முழு திருப்பீடு தயாரி',
  'Prepara un reembolso completo de la última venta',
  'Effectue un remboursement complet de la dernière facture',
  'Bereite eine vollständige Rückerstattung für den letzten Verkauf vor',
  'Prepare um reembolso integral para o último recibo',
  'Last bill ka full refund karo',
  'पिछली बिक्री का पूरा रिफंड करो',
  'கடைசி பில் முழுவதையும் திருப்பி செலுத்தவும்',
])('only unqualified whole-bill reviews select all remaining goods for %s', (text) => {
  const selection = require('../../../src/services/ai-assist-return-selection');
  const full = selection.literalGoods('refund the last receipt in full');
  expect(typeof full).toBe('symbol');
  expect(selection.literalGoods(text)).toBe(full);
  for (const suffix of [
    ' except tea',
    ' if approved',
    ' 25%',
    ' sauf café',
    ' excepto uno',
    ' nur Brot',
    ' sem leite',
    ' नहीं',
    ' தவிர',
  ]) {
    expect(selection.literalGoods(text + suffix)).toBeUndefined();
  }
});

test('printing order cannot be inferred from checkout time', () => {
  const { receiptListChoice } = require('../../../src/services/ask-posnic.service');
  expect(receiptListChoice('Show the latest printed invoice').clarification).toMatch(
    /receipt number/
  );
  expect(receiptListChoice('View the logo on the last printed receipt')).toBeUndefined();
});
test.each([
  'குறைந்த இருப்பு உள்ள பொருட்கள் எவை?',
  'Which items are low on stock?',
  'List low-stock products',
])('current inventory resolves locally with catalog access only · %s', async (question) => {
  const provider = jest.fn();
  const allowed = await clarify(
    question,
    'interpret',
    { reportAllowed: true, catalogReportAllowed: true },
    provider
  );
  expect(allowed.tool).toEqual({ intent: 'low_stock', period: null });
  expect(provider).not.toHaveBeenCalled();
  const denied = await clarify(
    question,
    'interpret',
    { reportAllowed: true, catalogReportAllowed: false },
    provider
  );
  expect(denied.tool).toBeUndefined();
});
test('zero sales and low inventory preserve the requested measure and period', async () => {
  const read = (text) =>
    clarify(
      text,
      'interpret',
      { catalogReportAllowed: true, rankingSalesAllowed: true, reportAllowed: true },
      jest.fn()
    );
  expect((await read('Which in-stock items sold zero units yesterday?')).tool).toEqual({
    intent: 'no_sale_items',
    period: 'yesterday',
  });
  expect(
    (await read('Which in-stock products sold zero units until today?')).period_selection
  ).toBe(true);
  expect((await read('குறைந்த இருப்பு உள்ள பொருட்கள் எவை?')).tool?.intent).toBe('low_stock');
  expect((await read('நேற்று குறைந்த இருப்பு உள்ள பொருட்கள் எவை?')).tool).toBeUndefined();
});
test('standalone tender subtotals preserve the period and skip inference without dropping filters', async () => {
  for (const [question, period] of [
    ['Whats the total cash n card sales today up til now?', 'today'],
    ['Show combined cards + cash revenue for last month', 'last month'],
    ['Sum of card & cash payments this week so far', 'this week'],
  ]) {
    const ask = jest.fn();
    const result = await clarify(
      question,
      'report',
      { rankingSalesAllowed: true, reportAllowed: true },
      ask
    );
    expect(result.tool).toEqual({ intent: 'payment_mix', period });
    expect(ask).not.toHaveBeenCalled();
  }
  for (const question of [
    'Total cash and card sales today for Joe',
    'Total cash and card sales last month so far',
    'Total cash and card sales today except tea',
    'Total cash and cash sales today',
  ]) {
    const result = await clarify(
      question,
      'report',
      { rankingSalesAllowed: true, reportAllowed: true },
      async () => ({ status: false })
    );
    expect(result.tool).toBeUndefined();
  }
});

test('aggregate tender requests and separate tender totals stay distinct', async () => {
  const read = (text) =>
    clarify(text, 'report', { rankingSalesAllowed: true, reportAllowed: true }, async () => ({
      status: true,
      data: {
        text: JSON.stringify({
          toolUse: { name: 'report', input: { report: 'salesByTender', period: 'today' } },
        }),
      },
    }));
  expect((await read('Overall sales across all tenders today')).tool?.intent).toBe(
    'recorded_total'
  );
  expect((await read('Split total sales across all tenders today')).tool?.intent).toBe(
    'payment_mix'
  );
});

test.each([
  [
    'Total de vendas hoje com todos os meios de pagamento',
    'salesByTender',
    'recorded_total',
    'today',
  ],
  ['Total de ventas por todos los métodos ayer', 'salesByTender', 'payment_mix', 'yesterday'],
  ['Gross sales yesterdy', 'total', 'recorded_total', 'yesterday'],
  ['Qual foi o lucro bruto hoje?', 'grossMargin', 'gross_profit', 'today'],
  ['Beneficio bruto hoy en porcentaje', 'grossMargin', 'gross_margin', 'today'],
  ['Beneficio bruto ayer', 'grossMargin', 'gross_profit', 'yesterday'],
])('keeps amount, ratio and day distinct in %s', async (question, report, intent, period) => {
  const result = await clarify(
    question,
    'report',
    { rankingSalesAllowed: true, reportAllowed: true },
    async () => ({
      status: true,
      data: {
        text: JSON.stringify({ toolUse: { name: 'report', input: { report, period: 'today' } } }),
      },
    })
  );
  expect(result.tool).toMatchObject({ intent, period });
});

test('ambiguous cashback never selects a cash-only bill or starts a refund', async () => {
  for (const term of ['cashback', 'cash back', 'cash-back']) {
    const question = 'I want ' + term + ' on the last receipt';
    const ask = jest.fn();
    const plan = await clarify(
      question,
      classifyGap(question, 'unknown'),
      { mode: 'ask', commands: ['receipt_review'], reportAllowed: true },
      ask
    );
    expect(plan.mode).toBe('clarification');
    expect(plan.answer).toMatch(/reward/);
    expect(ask).not.toHaveBeenCalled();
  }
});

test('receipt references narrow candidates without authorizing a partial match', () => {
  const language = require('../../../src/services/ai-assist-receipt-language');
  const inventory = 'Which items will run out in six days?';
  expect(language.hasTarget(inventory)).toBe(false);
  expect(language.operation(inventory)).toBeUndefined();
  for (const [request, kind] of [
    ['show me the latest receipt', 'view'],
    ['return all items on the last receipt', 'refund'],
  ]) {
    expect(language.operation(request)).toBe(kind);
    const qualified = request + ' except tea';
    expect(language.hasTarget(qualified)).toBe(true);
    expect(language.operation(qualified)).toBeUndefined();
  }
  // The suffix attaches to the bill. A whole-word filter would lose it.
  expect(
    language.operation('கடைசியா பதிவு செஞ்ச பில்லுக்கு முழுசா ரீஃபண்ட் கொடுக்க தயார் பண்ணுங்க')
  ).toBe('refund');
  expect(language.operation('முந்தைய பில்லை காட்டுங்க')).toBe('view');
});

test.each([
  ['Tea   2   and   Cocoa 12', '2 x Tea\n12 x Cocoa'],
  ['Tea\t2 AND Cocoa\t3', '2 x Tea\n3 x Cocoa'],
  ['Tea 2 and Cocoa', '1 x Tea 2\n1 x Cocoa'],
  ['Tea 2 and Cocoa 99', '1 x Tea 2\n99 x Cocoa', { 'Tea 2': { _id: 'numbered' } }],
  ['Milk 500 - ml and Tea', '1 x milk\n1 x Tea', { 'Milk 500 - ml': { _id: 'milk' } }],
  ['Salt and Pepper', '1 x Salt and Pepper', { 'Salt and Pepper': { _id: 'mix' } }],
])(
  'keeps counter quantities distinct from item names in %s',
  async (line, expected, catalog = {}) => {
    const { chatLines } = require('../../../src/services/ai-assist-order-lines');
    const result = await chatLines({}, line, {
      forSale: true,
      channel: 'pos',
      lookupItem: async (name) => catalog[name],
    });
    expect(result).toBe(expected);
  }
);
