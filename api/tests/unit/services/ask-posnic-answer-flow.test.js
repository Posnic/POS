'use strict';

jest.mock('../../../src/controllers/dashboard.controller', () => ({
  canSeeFinancials: jest.fn().mockReturnValue(false),
  ensureContext: jest.fn(),
}));
jest.mock('../../../src/utils/session-filter.util', () => ({}));
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  getPreferences: jest.fn(),
  capabilityAllowed: jest.fn(),
  previousAnswer: jest.fn(),
  saveMessage: jest.fn(),
  retrieve: jest.fn(),
  currentMatches: jest.fn(),
  audit: jest.fn(),
  scope: () => ({ license: 'shop', branch_id: 'outlet', user_id: 'user' }),
}));
jest.mock('../../../src/services/ai.service', () => ({ available: jest.fn() }));
jest.mock('../../../src/services/ask-posnic-knowledge-sync.service', () => ({ sync: jest.fn() }));
jest.mock('../../../src/services/ask-posnic-grounding.service', () => ({ answer: jest.fn() }));
jest.mock('../../../src/repositories/purchase-order.repository', () => ({}));
jest.mock('../../../src/repositories/inventory-count.repository', () => ({}));
jest.mock('../../../src/repositories/invoice.repository', () => ({}));
jest.mock('../../../src/services/knowledge-document.service', () => ({}));
jest.mock('../../../src/services/managed-ai-credits.service', () => ({}));
jest.mock('../../../src/services/ask-posnic-schedule.service', () => ({}));
jest.mock('../../../src/services/campaign.service', () => ({}));
jest.mock('../../../src/services/ask-posnic-runner.service', () => ({}));
jest.mock('../../../src/services/ask-posnic-outlet-insights.service', () => ({}));
jest.mock('../../../src/services/ask-posnic-reorder.service', () => ({}));

const platform = require('../../../src/services/ask-posnic-platform.service');
const ai = require('../../../src/services/ai.service');
const grounding = require('../../../src/services/ask-posnic-grounding.service');
const sync = require('../../../src/services/ask-posnic-knowledge-sync.service');
const dashboard = require('../../../src/controllers/dashboard.controller');
const controller = require('../../../src/controllers/ask-posnic.controller');
const request = (question) => ({
  body: { question, conversation_id: '012345678901234567890123' },
  user: { role: 'cashier' },
});
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

beforeEach(() => {
  jest.clearAllMocks();
  platform.getPreferences.mockResolvedValue({ default_period: 'today' });
  platform.capabilityAllowed.mockReturnValue(true);
  platform.saveMessage.mockResolvedValue('conversation');
  platform.audit.mockResolvedValue();
  platform.retrieve.mockResolvedValue([]);
  platform.currentMatches.mockImplementation(async (_req, matches) => matches);
  sync.sync.mockResolvedValue();
});

test('a greeting needs no provider or knowledge synchronization', async () => {
  const res = response();
  await controller.ask(request('Hello'), res);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        answer: expect.stringContaining('Hello!'),
        suggestions: expect.any(Array),
      }),
    })
  );
  expect(sync.sync).not.toHaveBeenCalled();
  expect(ai.available).not.toHaveBeenCalled();
});

test('an irrelevant source rejected by grounding becomes an unverified clarification', async () => {
  platform.retrieve.mockResolvedValue([
    {
      title: 'General boundaries',
      text: 'unrelated policy',
      document_id: 'abc',
      revision: '1',
      chunk: 0,
    },
  ]);
  ai.available.mockResolvedValue(true);
  grounding.answer.mockResolvedValue({
    text: 'Repeated generic refusal',
    mode: 'refusal',
    reason: 'unsupported',
  });
  const res = response();
  await controller.ask(request('Why is my terminal broken?'), res);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        mode: 'clarification',
        verified: false,
        citations: [],
        suggestions: expect.any(Array),
        answer: expect.stringContaining('specific question'),
      }),
    })
  );
});

test('a report follow-up must pass the current insights policy before reading data', async () => {
  platform.previousAnswer.mockResolvedValue({ intent: 'profit' });
  platform.capabilityAllowed.mockReturnValue(false);
  const res = response();
  await controller.ask(request('What about yesterday?'), res);
  expect(platform.capabilityAllowed).toHaveBeenCalledWith(
    expect.any(Object),
    'insights',
    expect.any(Object)
  );
  expect(res.status).toHaveBeenCalledWith(403);
  expect(dashboard.ensureContext).not.toHaveBeenCalled();
  expect(platform.saveMessage).not.toHaveBeenCalled();
});

describe('Low Stock directions', () => {
  test.each([
    'how to find low stock ?',
    'Where can I check the low-stock list?',
    'hw to find low stck',
    'low stok report where?',
    'how can i see wats running low',
    'How to chek lo stock?',
    'Where do I see items running low?',
  ])('gives short directions instead of source excerpts for %s', async (question) => {
    const req = request(question);
    req.user.access = { item: { read: true }, receiving: { write: true } };
    const res = response();
    platform.retrieve.mockResolvedValue([{ text: 'Sales History '.repeat(100) }]);
    await controller.ask(req, res);
    const data = res.json.mock.calls[0][0].data;
    expect(data).toMatchObject({
      intent: 'help',
      mode: 'direct',
      conversation_id: 'conversation',
      link: '#/lowstockitems',
      citations: [],
    });
    expect(data.answer).toMatch(/^Open Low Stock.*branch.*\n.*Restock/);
    expect(data.answer.length).toBeLessThan(155);
    expect(platform.retrieve).not.toHaveBeenCalled();
    expect(sync.sync).not.toHaveBeenCalled();
    expect(ai.available).not.toHaveBeenCalled();
    expect(platform.saveMessage).toHaveBeenLastCalledWith(req, 'conversation', 'assistant', data);
  });

  test('respects inventory read, receiving write and the help policy', async () => {
    const req = request('How do I find low stock?');
    const limited = response();
    await controller.ask(req, limited);
    expect(limited.json.mock.calls[0][0].data.answer).toMatch(/permission/i);
    expect(limited.json.mock.calls[0][0].data.link).toBeUndefined();
    req.user.access = { item: { read: true } };
    const reader = response();
    await controller.ask(req, reader);
    expect(reader.json.mock.calls[0][0].data.answer).toMatch(/^Open Low Stock/);
    expect(reader.json.mock.calls[0][0].data.answer).not.toMatch(/Restock/);
    platform.capabilityAllowed.mockReturnValueOnce(false);
    const denied = response();
    await controller.ask(req, denied);
    expect(denied.status).toHaveBeenCalledWith(403);
    expect(platform.capabilityAllowed).toHaveBeenLastCalledWith(
      expect.anything(),
      'help',
      req.user
    );
  });

  test('keeps live data and qualified requests separate from page directions', () => {
    const { intentFrom } = require('../../../src/services/ask-posnic.service');
    expect(intentFrom('Show low stock')).toBe('low_stock');
    for (const text of [
      'How to find low stock for Coke?',
      'Where is low stock at Outlet 2?',
      'How to find low stock 茶?',
      'How to find low stock yesterday?',
      'How to find low stock and email it?',
      'How to set low stock alerts?',
    ])
      expect(intentFrom(text)).toBe('unknown');
  });
});
