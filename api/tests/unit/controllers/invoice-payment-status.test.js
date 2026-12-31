'use strict';

const mockInvoice = jest.fn();
jest.mock(
  '../../../src/repositories/invoice.repository',
  () =>
    class {
      getInvoice(...args) {
        return mockInvoice(...args);
      }
    }
);
jest.mock('../../../src/repositories/quote.repository', () => class {});
jest.mock('../../../src/services/invoice-booking', () => ({ issueInvoice: jest.fn() }));
jest.mock('../../../src/services/invoice-sync', () => ({
  loadInvoiceSale: jest.fn(),
  recordPayment: jest.fn(),
  validPaymentRequestId: (key) => typeof key === 'string' && key.length > 0,
}));
const controller = require('../../../src/controllers/invoices.controller');
const sync = require('../../../src/services/invoice-sync');
const booking = require('../../../src/services/invoice-booking');
const body = { request_id: 'counter-original', register_id: 'A' };
const input = { amount: 50, method: 'Cash', reference: 'invoice recovery' };
const sale = {
  invoice_payment_receipts: [{ input, register_id: 'A', requestId: body.request_id }],
};
const invoice = { _id: 'invoice', sale_id: 'sale' };
async function check(data = body, read = true, write = true) {
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  const user = { access: { sales: { read, write } }, branch_id: 'branch', license: 'shop' };
  await controller.paymentStatus({ user, params: { id: 'invoice' }, body: data }, res);
  return res;
}
beforeEach(() => {
  jest.clearAllMocks();
  mockInvoice.mockResolvedValue({ status: true, data: invoice });
  sync.loadInvoiceSale.mockResolvedValue(sale);
  sync.recordPayment.mockResolvedValue({
    status: true,
    data: { amount: 50 },
    message: 'Confirmed',
  });
});
afterEach(() => expect(booking.issueInvoice).not.toHaveBeenCalled());

test.each([
  [false, true],
  [true, false],
  [false, false],
])('requires both invoice permissions %s %s', async (read, write) => {
  expect((await check(body, read, write)).status).toHaveBeenCalledWith(403);
  expect(mockInvoice).not.toHaveBeenCalled();
});
test.each([
  [{ ...body, amount: 500 }, 400],
  [{ register_id: 'A' }, 400],
  [{ ...body, register_id: 'B' }, 409],
  [{ ...body, request_id: 'counter-other' }, 409],
])('rejects altered check %j', async (data, status) => {
  expect((await check(data)).status).toHaveBeenCalledWith(status);
  expect(sync.recordPayment).not.toHaveBeenCalled();
});
test('a missing sale cannot start a collection', async () => {
  sync.loadInvoiceSale.mockResolvedValue(null);
  expect((await check()).status).toHaveBeenCalledWith(409);
  expect(sync.recordPayment).not.toHaveBeenCalled();
});
test('only reconciles the original scoped receipt using its stored input', async () => {
  const res = await check();
  expect(sync.loadInvoiceSale).toHaveBeenCalledWith(
    'sale',
    'invoice',
    expect.objectContaining({ branchId: 'branch', licenseId: 'shop' })
  );
  expect(sync.recordPayment).toHaveBeenCalledWith(
    invoice,
    { ...body, ...input },
    expect.objectContaining({
      checkExistingOnly: true,
      explicitRecovery: true,
      counterPayment: true,
    })
  );
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { amount: 50 } }));
});
