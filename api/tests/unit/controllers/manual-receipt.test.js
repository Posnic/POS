jest.mock('../../../src/services/base.service', () => ({}));
const { ObjectId } = require('mongodb');
jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn(), license: 'owner' }));
jest.mock('../../../src/services/messaging.service', () =>
  jest.fn().mockImplementation(() => ({ getSettings: jest.fn() }))
);
jest.mock('../../../src/utils/email', () => ({ resolveConfiguredShopTransport: jest.fn() }));
jest.mock('../../../src/services/receipt-document.service', () => ({
  prepare: jest.fn(),
  savingsCaption: jest.requireActual('../../../src/services/receipt-document.service')
    .savingsCaption,
}));
jest.mock('../../../src/controllers/whatsapp.controller', () => ({ sendMessage: jest.fn() }));
jest.mock('../../../src/controllers/settings.controller', () => ({ salesSmsReceipt: jest.fn() }));
jest.mock('../../../src/services/whatsapp.service', () => ({
  getConnectionStatus: jest.fn(),
  canResume: jest.fn(),
}));
const controller = require('../../../src/controllers/messaging.controller');
const base = require('../../../src/models/base.model');
const transport = require('../../../src/utils/email').resolveConfiguredShopTransport;
const prepare = require('../../../src/services/receipt-document.service').prepare;
const wa = require('../../../src/controllers/whatsapp.controller').sendMessage;
const sms = require('../../../src/controllers/settings.controller').salesSmsReceipt;
const status = require('../../../src/services/whatsapp.service').getConnectionStatus;
const license = new ObjectId(),
  outlet = new ObjectId(),
  id = new ObjectId().toString(),
  customer = new ObjectId();
let records, res, sendMail;
function run(channel, body, usertype = 'super_admin') {
  return controller.manualReceipt(
    {
      params: { id, channel },
      tenantContext: { branchId: outlet, licenseId: license, validated: true },
      user: { usertype },
      method: body ? 'POST' : 'GET',
      body,
    },
    res
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  records = {
    branches: { _id: outlet, sales_sms: true, whatsapp_receipt: true },
    sales: { customer_id: customer, sales_id: 'S1' },
    customers: { phone: '+12025550100', email: 'shop@example.org' },
  };
  base.getDb.mockResolvedValue({
    collection: (name) => ({
      findOne: async (query) => {
        if ((name === 'customers' ? query.license : query.license.$eq) !== license) return null;
        if (name === 'branches' && query._id.$eq !== outlet) return null;
        if (
          name === 'sales' &&
          (String(query._id.$eq) !== id || String(query.branch_id.$eq) !== String(outlet))
        )
          return null;
        if (name === 'customers' && (!query.$and || String(query._id) !== String(customer)))
          return null;
        return records[name];
      },
    }),
  });
  res = { set: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
  controller.service.getSettings.mockResolvedValue({
    whatsapp_device_id: 'dev',
    whatsapp_enabled: true,
    sms_enabled: true,
    sms_provider: 'test',
  });
  status.mockReturnValue('connected');
  sendMail = jest.fn().mockResolvedValue({ messageId: 'abc', accepted: ['other@example.org'] });
  transport.mockResolvedValue({ from: 'sender@example.org', transporter: { sendMail } });
  prepare.mockResolvedValue({ buffer: Buffer.from('test'), filename: 'bill.pdf' });
});
test.each(['sms', 'whatsapp', 'email'])(
  'preview %s never sends and only returns the requested contact',
  async (channel) => {
    await run(channel);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          to: channel === 'email' ? records.customers.email : records.customers.phone,
          number: 'S1',
          country: '',
        },
      })
    );
    expect(wa).not.toHaveBeenCalled();
    expect(sms).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  }
);
test.each(['sms', 'whatsapp', 'email'])('denies %s without permission', async (channel) => {
  await run(channel, {}, 'cashier');
  expect(res.status).toHaveBeenCalledWith(403);
  expect(base.getDb).not.toHaveBeenCalled();
});
test('a saved phone link may resume on submission after restart', async () => {
  status.mockReturnValue('not_initialized');
  require('../../../src/services/whatsapp.service').canResume.mockReturnValueOnce(true);
  await run('whatsapp');
  expect(res.status).toHaveBeenCalledWith(200);
  expect(wa).not.toHaveBeenCalled();
});
test('walk-in does not inherit the default customer details', async () => {
  records.branches.default_customer = customer;
  await run('sms');
  expect(res.json.mock.calls[0][0].data.to).toBe('');
});
test('missing sale is never sent', async () => {
  records.sales = null;
  await run('email', { email: 'other@example.org' });
  expect(res.status).toHaveBeenCalledWith(404);
  expect(prepare).not.toHaveBeenCalled();
});
test('email uses the edited address and a private PDF', async () => {
  await run('email', { email: 'other@example.org' });
  expect(prepare).toHaveBeenCalledWith(id, outlet, { publish: false });
  expect(sendMail).toHaveBeenCalledWith(
    expect.objectContaining({
      to: 'other@example.org',
      attachments: [expect.objectContaining({ filename: 'bill.pdf' })],
    })
  );
  expect(res.status).toHaveBeenCalledWith(200);
});
test('checks the branch and provider again before sending', async () => {
  records.branches.sales_sms = false;
  await run('sms', { customer_sms_fullphone: '+12025550112' });
  status.mockReturnValue('disconnected');
  await run('whatsapp', { phone_number: '12025550112' });
  transport.mockResolvedValue({
    from: 'test',
    transporter: { options: { jsonTransport: true }, sendMail },
  });
  await run('email', { email: 'other@example.org' });
  expect(wa).not.toHaveBeenCalled();
  expect(sms).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
  expect(res.status.mock.calls).toEqual([[400], [400], [400]]);
});
test('phone sends bind to the selected sale and preserve the edited destination', async () => {
  await run('sms', { customer_sms_id: 'stale', customer_sms_fullphone: '+12025550112' });
  await run('whatsapp', { sale_id: 'stale', phone_number: '12025550112' });
  expect(sms.mock.calls[0][0].body).toMatchObject({
    customer_sms_id: id,
    customer_sms_fullphone: '+12025550112',
  });
  expect(wa.mock.calls[0][0].body).toMatchObject({ sale_id: id, phone_number: '12025550112' });
});

test('requires validated branch and license identifiers before looking up a receipt', async () => {
  for (const tenantContext of [
    { branchId: outlet, licenseId: license, validated: false },
    { branchId: {}, licenseId: license, validated: true },
    { branchId: outlet, licenseId: {}, validated: true },
  ]) {
    await controller.manualReceipt(
      {
        method: 'GET',
        params: { channel: 'email', id },
        tenantContext,
        user: { usertype: 'super_admin' },
      },
      res
    );
    expect(res.status).toHaveBeenLastCalledWith(404);
  }
  expect(base.getDb).not.toHaveBeenCalled();
});
test('a cleared customer contact never falls back to a stale sale address', async () => {
  records.customers.email = '';
  records.sales.customer_email = 'old@example.org';
  await run('email');
  expect(res.json.mock.calls[0][0].data.to).toBe('');
});
test.each(['whatsapp', 'sms', 'email'])(
  'demo previews %s without a provider and refuses delivery',
  async (channel) => {
    const demo = jest
      .spyOn(require('../../../src/config/demo-mode'), 'isDemoMode')
      .mockReturnValue(true);
    try {
      await run(channel);
      expect(res.json.mock.calls[0][0].data.preview).toBe(true);
      await run(channel, {});
      expect(res.status).toHaveBeenLastCalledWith(403);
      expect(transport).not.toHaveBeenCalled();
      expect(controller.service.getSettings).not.toHaveBeenCalled();
      expect(wa).not.toHaveBeenCalled();
      expect(sms).not.toHaveBeenCalled();
    } finally {
      demo.mockRestore();
    }
  }
);

test.each([1, '1', 'true'])(
  'manual WhatsApp respects enabled legacy receipt setting %p',
  async (flag) => {
    records.branches.whatsapp_receipt = flag;
    await run('whatsapp');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(wa).not.toHaveBeenCalled();
  }
);
test.each([false, 'false', 0, '0', undefined])(
  'disabled receipt setting %p explains the right tab without sending',
  async (flag) => {
    records.branches.whatsapp_receipt = flag;
    await run('whatsapp', { to: '+12025550100' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/Automatic messages/) })
    );
    expect(wa).not.toHaveBeenCalled();
  }
);
test('a disabled sender points to Connections before checking the receipt switch', async () => {
  controller.service.getSettings.mockResolvedValueOnce({ whatsapp_enabled: false });
  await run('whatsapp');
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringMatching(/Connections/) })
  );
  expect(wa).not.toHaveBeenCalled();
});

test('only WhatsApp preview adds the comparison and never exposes private line data', async () => {
  Object.assign(records.branches, { print_savings: true, currency_type: 'INR' });
  Object.assign(records.sales, {
    sales_total: 900,
    items: [
      { item_name: 'Shirt', item_quantity: 1, receipt_mrp: 1000, total_amount: 900, cost: 456 },
    ],
  });
  await run('whatsapp');
  const data = res.json.mock.calls[0][0].data;
  expect(data.savingsCaption).toContain('You saved INR 100.00');
  expect(JSON.stringify(data)).not.toContain('456');
  await run('sms');
  expect(res.json.mock.calls[1][0].data.savingsCaption).toBeUndefined();
  expect(wa).not.toHaveBeenCalled();
});
