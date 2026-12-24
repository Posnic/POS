const receipts = require('../../../src/services/automatic-receipt');
const Messaging = require('../../../src/services/messaging.service');
const documents = require('../../../src/services/receipt-document.service');
jest.mock('../../../src/services/messaging.service');
jest.mock('../../../src/services/receipt-document.service');

const branch = { whatsapp_auto_receipt: true, default_customer: 'walk-in' };
const customer = { phone: '+44 7700 900123' };
const sale = {
  sale_process: 'Add',
  payment_status: 'Paid',
  customer_id: 'buyer',
  customer_phone: customer.phone,
};

test('requires an opted-in shop and a paid bill with a known international destination', () => {
  expect(receipts.recipient(branch, sale, customer)).toBe('447700900123');
  expect(receipts.recipient({ whatsapp_receipt: true }, sale, customer)).toBeNull();
  expect(
    receipts.recipient({ ...branch, module_messaging_enable: false }, sale, customer)
  ).toBeNull();
  for (const changes of [
    { sale_process: 'Edit' },
    { sale_process: 'KOT' },
    { sale_process: 'Hold' },
    { payment_status: 'Unpaid' },
    { payment_status: 'Partialy Paid' },
    { customer_id: 'walk-in' },
    { customer_id: null },
    { customer_phone: '' },
    { customer_phone: '+447700900124' },
  ]) {
    expect(receipts.recipient(branch, { ...sale, ...changes }, customer)).toBeNull();
  }
  expect(receipts.recipient(branch, sale, { ...customer, allow_shared_phone: true })).toBeNull();
  expect(receipts.recipient(branch, sale, null)).toBeNull();
  expect(
    receipts.recipient(branch, { ...sale, customer_phone: '07700900123' }, { phone: '07700900123' })
  ).toBeNull();
});

test.each([null, 'https://example.test/bill'])(
  'passes the generated PDF and optional link to the branch sender %s',
  async (url) => {
    const sendWhatsapp = jest.fn().mockResolvedValue({ ok: true });
    Messaging.mockImplementation(() => ({
      getSettings: async () => ({ whatsapp_enabled: true, whatsapp_mode: url ? 'cloud' : 'web' }),
      sendWhatsapp,
    }));
    const document = { buffer: Buffer.from('%PDF'), filename: 'invoice-test.pdf', url };
    documents.prepare.mockResolvedValue(document);
    await receipts.deliver('shop', 'sale', 'A100', '447700900123');
    expect(documents.prepare).toHaveBeenCalledWith('sale', 'shop', {
      publish: !!url,
      recipient: '447700900123',
    });
    expect(sendWhatsapp).toHaveBeenCalledWith(
      'shop',
      '447700900123',
      url
        ? expect.stringContaining(url)
        : 'Thank you for your purchase! Here is your invoice A100.',
      { purpose: 'Sales receipt', document }
    );
  }
);
test('disabled sender does not prepare or upload documents', async () => {
  documents.prepare.mockClear();
  Messaging.mockImplementation(() => ({ getSettings: async () => ({ whatsapp_enabled: false }) }));
  await receipts.deliver('shop', 'sale', 'A100', '447700900123');
  expect(documents.prepare).not.toHaveBeenCalled();
});

test('automatic WhatsApp leaves savings in the PDF and adds one link', async () => {
  const sendWhatsapp = jest.fn().mockResolvedValue({ ok: true });
  Messaging.mockImplementation(() => ({
    getSettings: async () => ({ whatsapp_enabled: true, whatsapp_mode: 'cloud' }),
    sendWhatsapp,
  }));
  documents.prepare.mockResolvedValue({
    url: 'https://bill.example/test',
    savingsCaption: 'You saved INR 200.00',
  });
  await receipts.deliver('shop', 'sale', 'A100', '447700900123');
  expect(sendWhatsapp.mock.calls[0][2]).toBe(
    'Thank you for your purchase! Here is your invoice A100.\n\nhttps://bill.example/test'
  );
});
