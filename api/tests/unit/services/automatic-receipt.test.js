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

jest.mock('../../../src/models/whatsapp-template.model', () => ({ findOne: jest.fn() }));
jest.mock('../../../src/models/base.model', () => ({ license: 'owner' }));
test('automatic receipt uses the active outlet default with the PDF and no itemized text', async () => {
  const sendWhatsapp = jest.fn().mockResolvedValue({ ok: true });
  Messaging.mockImplementation(() => ({
    getSettings: async () => ({ whatsapp_enabled: true, whatsapp_receipt_template_id: 'choice' }),
    sendWhatsapp,
  }));
  const templates = require('../../../src/models/whatsapp-template.model');
  templates.findOne.mockResolvedValue({ message: 'Thanks {sale_id}' });
  const doc = { invoiceCaption: 'Thanks A100', buffer: Buffer.from('%PDF'), filename: 'bill.pdf' };
  documents.prepare.mockResolvedValue(doc);
  await receipts.deliver('shop', 'sale', 'A100', '447700900123');
  expect(templates.findOne).toHaveBeenCalledWith({
    _id: 'choice',
    branch_id: 'shop',
    license: 'owner',
    template_type: 'sales_receipt',
    is_active: { $ne: false },
  });
  expect(documents.prepare).toHaveBeenCalledWith(
    'sale',
    'shop',
    expect.objectContaining({ captionTemplate: 'Thanks {sale_id}' })
  );
  expect(sendWhatsapp).toHaveBeenCalledWith('shop', '447700900123', 'Thanks A100', {
    purpose: 'Sales receipt',
    document: doc,
  });
});
test('receipt fields are rendered once without interpreting customer names or duplicating rows', () => {
  const captions = require('../../../src/services/receipt-caption');
  expect(
    captions.render(
      'Hi {customer_name}, {company_name} #{sale_id}',
      { customer_name: 'A {sale_id}', sales_id: 'B12' },
      { name: 'Books' }
    )
  ).toBe('Hi A {sale_id}, Books #B12');
  for (const invalid of ['{items_list}', '{unrecognized}', '{sale_id', ' '])
    expect(captions.valid(invalid)).toBe(false);
});

test.each([
  ['Asia/Kolkata', 'dd/mm/yyyy', '28/12/2026'],
  ['America/New_York', 'mm/dd/yyyy', '12/27/2026'],
  ['Asia/Kathmandu', 'yyyy/mm/dd', '2026/12/28'],
  ['Asia/Kolkata', 'unknown', '28/12/2026'],
])('receipt template uses the sale day in %s with %s', (time_zone, client_dateformat, day) => {
  const captions = require('../../../src/services/receipt-caption');
  const outlet = { time_zone, client_dateformat };
  const bill = { date: '2026-12-27T18:31:00Z' };
  expect(captions.render('Invoice {sale_date}', bill, outlet)).toBe('Invoice ' + day);
  expect(captions.render('Invoice {sale_date}', { date: 'invalid' }, outlet)).toBeNull();
  expect(captions.render('Invoice {sale_date}', {}, outlet)).toBeNull();
});
