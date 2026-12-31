'use strict';
const mockResolveGroup = jest.fn();
jest.mock(
  '../../../src/repositories/settings.repository',
  () =>
    class {
      resolveGroup(...args) {
        return mockResolveGroup(...args);
      }
    }
);
const mockUpsert = jest.fn();
const mockStatus = jest.fn();
jest.mock(
  '../../../src/repositories/quote.repository',
  () =>
    class {
      creationStatus(...args) {
        return mockStatus(...args);
      }
      upsertQuote(...args) {
        return mockUpsert(...args);
      }
    }
);
const controller = require('../../../src/controllers/quotes.controller');
const req = {
  user: {
    branch_id: '64b000000000000000000001',
    license: '64b000000000000000000002',
    access: { sale: { read: true }, setting: { read: false } },
  },
};
const response = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
beforeEach(() => jest.clearAllMocks());
test('checking a quotation creation requires both sale permissions', async () => {
  for (const sale of [
    { read: true, write: false },
    { read: false, write: true },
  ]) {
    const res = response();
    await controller.creationStatus({ user: { access: { sale } } }, res);
    expect(res.status).toHaveBeenCalledWith(403);
  }
});
test('a read uses only the header reference and prevents caching across cashiers', async () => {
  const res = { ...response(), set: jest.fn() };
  mockStatus.mockResolvedValue({ id: 'saved', quote_id: 'QUO-000123' });
  await controller.creationStatus(
    {
      ...req,
      headers: { 'idempotency-key': 'ticket' },
      body: { idempotencyKey: 'ignored' },
    },
    res
  );
  expect(mockStatus).toHaveBeenCalledWith(
    'ticket',
    expect.objectContaining({ branchId: req.user.branch_id })
  );
  expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  expect(res.json.mock.calls[0][0].data.quote_id).toBe('QUO-000123');
});
test('a retry cannot expose the saved number without sale read or create without write', async () => {
  mockUpsert.mockResolvedValue({
    status: false,
    code: 'QUOTE_REQUEST_CONFLICT',
    number: 'QUO-000123',
    message: 'Review quotation',
  });
  for (const read of [true, false]) {
    const res = response();
    await controller.create({ user: { access: { sale: { read, write: true } } } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0]).toEqual({
      type: 'error',
      code: 'QUOTE_REQUEST_CONFLICT',
      message: 'Review quotation',
      data: null,
      ...(read ? { number: 'QUO-000123' } : {}),
    });
  }
  const denied = response();
  await controller.create({ user: { access: { sale: { read: true, write: false } } } }, denied);
  expect(denied.status).toHaveBeenCalledWith(403);
  expect(mockUpsert).toHaveBeenCalledTimes(2);
});
test('cashier can read effective pricing defaults, without settings access or unrelated settings', async () => {
  mockResolveGroup.mockResolvedValue({
    status: true,
    data: {
      values: {
        quote_pricing_mode: 'markup',
        quote_show_markup: true,
        quote_default_bank_details: 'private bank details',
      },
    },
  });
  const res = response();
  await controller.defaults(req, res);
  expect(res.json.mock.calls[0][0].data).toEqual({ pricing_mode: 'markup', show_markup: true });
  expect(mockResolveGroup).toHaveBeenCalledWith(
    'documents',
    expect.objectContaining({ branchId: req.user.branch_id, licenseId: req.user.license })
  );
});
test('missing preferences keep discount mode and a failed lookup is not a silent mode change', async () => {
  mockResolveGroup
    .mockResolvedValueOnce({ status: true, data: { values: {} } })
    .mockResolvedValueOnce({ status: false });
  const res = response();
  await controller.defaults(req, res);
  expect(res.json.mock.calls[0][0].data).toEqual({ pricing_mode: 'discount', show_markup: false });
  await controller.defaults(req, res);
  expect(res.status).toHaveBeenCalledWith(503);
});
test('quote read permission is required', async () => {
  const res = response();
  await controller.defaults({ user: { access: { sale: { read: false } } } }, res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(mockResolveGroup).not.toHaveBeenCalled();
});
