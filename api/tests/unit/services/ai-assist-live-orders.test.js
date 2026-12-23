'use strict';

jest.mock(
  '../../../src/models/base.model',
  () =>
    class BaseModel {
      getCollection(name) {
        if (name === 'ask_posnic_preferences') return { findOne: mockPreferences };
        if (name === 'ask_posnic_conversations') return { updateOne: mockStore };
        throw new Error('Unexpected collection ' + name);
      }
    }
);
const mockPreferences = jest.fn();
const mockStore = jest.fn();
const { saveMessage } = require('../../../src/services/ask-posnic-platform.service');

let req;
beforeEach(() => {
  jest.clearAllMocks();
  mockPreferences.mockResolvedValue({ store_conversations: true });
  req = {
    tenantContext: { licenseId: 'shop', branchId: 'outlet' },
    user: { _id: 'cashier' },
    verifyAssistReport: jest.fn(),
  };
});

describe.each([
  ['floor', { intent: 'kot_status', kot_lookup: { kind: 'floor' } }],
  ['specific table', { intent: 'kot_status', kot_lookup: { kind: 'table', table: 'Garden' } }],
  ['queue', { intent: 'guided_help', page: 'onlineorders', refresh: true }],
])('%s report', (_, payload) => {
  test.each([true, false])(
    'revalidates before delivery with history enabled = %s',
    async (enabled) => {
      mockPreferences.mockResolvedValue({ store_conversations: enabled, insights_enabled: false });
      req.verifyAssistReport.mockRejectedValue(
        Object.assign(new Error('Access changed'), { statusCode: 403 })
      );
      await expect(saveMessage(req, '', 'assistant', payload)).rejects.toMatchObject({
        statusCode: 403,
      });
      expect(req.verifyAssistReport).toHaveBeenCalledWith(
        expect.objectContaining({ insights_enabled: false, store_conversations: enabled })
      );
      expect(mockStore).not.toHaveBeenCalled();
    }
  );
  test('persists only after the latest permission check', async () => {
    await saveMessage(req, '', 'assistant', payload);
    expect(req.verifyAssistReport.mock.invocationCallOrder[0]).toBeLessThan(
      mockStore.mock.invocationCallOrder[0]
    );
    expect(mockStore.mock.calls[0][0]).toMatchObject({
      user_id: 'cashier',
      license: 'shop',
      branch_id: 'outlet',
    });
  });
});

test.each([
  ['user', { question: 'Check pending orders' }],
  ['assistant', { intent: 'guided_help', page: 'onlineorders' }],
  ['assistant', { intent: 'guided_help', page: 'onlineorders', refresh: false }],
  ['assistant', { intent: 'help', page: 'kot' }],
])('does not treat %s %j as a live report', async (role, payload) => {
  await saveMessage(req, '', role, payload);
  expect(req.verifyAssistReport).not.toHaveBeenCalled();
  expect(mockStore).toHaveBeenCalledTimes(1);
});
