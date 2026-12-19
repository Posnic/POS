jest.mock('../../../src/services/sale.service', () => ({
  getSaleForPdf: jest.fn(),
  getBranchById: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../../src/utils/pdfGenerator', () => ({
  generateInvoicePDF: jest.fn(({ res }) => res.end(Buffer.from('%PDF-test'))),
}));
jest.mock('../../../src/utils/s3', () => ({
  s3Config: jest.fn(() => ({})),
  getS3Client: jest.fn(),
  publicUrlFor: jest.fn((key) => 'https://bill.example/' + key),
}));
jest.mock('../../../src/repositories/customer.repository');
const CustomerRepository = require('../../../src/repositories/customer.repository');
const sales = require('../../../src/services/sale.service');
const s3 = require('../../../src/utils/s3');
const receipt = require('../../../src/services/receipt-document.service');
beforeEach(() => {
  jest.clearAllMocks();
  s3.s3Config.mockReturnValue({});
  sales.getBranchById.mockResolvedValue({ whatsapp_auto_receipt: true });
  CustomerRepository.mockImplementation(() => ({
    findById: async () => ({ phone: '+447700900123' }),
    findByPhone: async () => null,
  }));
  sales.getSaleForPdf.mockResolvedValue({ _id: 'sale', branch_id: 'outlet', sales_id: 'INV/1' });
});
test('rejects another outlet before generating or publishing a PDF', async () => {
  await expect(receipt.prepare('sale', 'other')).rejects.toThrow('not found');
  expect(sales.getBranchById).not.toHaveBeenCalled();
});
test('local sender gets PDF bytes even without cloud sharing configured', async () => {
  const doc = await receipt.prepare('sale', 'outlet');
  expect(doc.buffer.toString()).toBe('%PDF-test');
  expect(doc.filename).toBe('invoice-INV_1.pdf');
  expect(doc.url).toBeNull();
});
test('publishes a fresh PDF snapshot instead of reusing a stale invoice link', async () => {
  sales.getSaleForPdf.mockResolvedValue({
    branch_id: 'outlet',
    sales_id: 'INV1',
    invoice_key: 'old',
  });
  s3.s3Config.mockReturnValue({ bucket: 'test' });
  const send = jest.fn().mockResolvedValue({});
  s3.getS3Client.mockReturnValue({ send });
  const doc = await receipt.prepare('sale', 'outlet');
  expect(send.mock.calls[0][0].input.ContentType).toBe('application/pdf');
  expect(send.mock.calls[0][0].input.Key).not.toBe('old');
  expect(doc.url).toMatch(/^https:\/\/bill.example\//);
});

test('automatic desktop receipt generates an actual PDF without publishing it', async () => {
  s3.s3Config.mockReturnValue({ bucket: 'configured' });
  sales.getSaleForPdf.mockResolvedValue({
    branch_id: 'outlet',
    sales_id: 'S-123',
    customer_id: 'buyer',
    sale_process: 'Add',
    customer_phone: '+447700900123',
    payment_status: 'Paid',
    date: new Date(),
    sales_total: 120,
    items: [{ item_name: 'Lamp', quantity: 1, item_price: 120, item_price_total: 120 }],
  });
  const pdf = require('../../../src/utils/pdfGenerator');
  pdf.generateInvoicePDF.mockImplementationOnce(
    jest.requireActual('../../../src/utils/pdfGenerator').generateInvoicePDF
  );
  const doc = await receipt.prepare('sale', 'outlet', {
    publish: false,
    recipient: '447700900123',
  });
  expect(doc.buffer.subarray(0, 5).toString()).toBe('%PDF-');
  expect(doc.buffer.length).toBeGreaterThan(1000);
  expect(doc.url).toBeNull();
  expect(s3.getS3Client).not.toHaveBeenCalled();
  await expect(receipt.prepare('sale', 'outlet', { recipient: '447700900124' })).rejects.toThrow(
    'recipient'
  );
});

test.each(['missing', 'shared', 'changed', 'another owner', 'disabled'])(
  'automatic receipt stops before PDF creation when destination is %s',
  async (condition) => {
    sales.getSaleForPdf.mockResolvedValue({
      branch_id: 'outlet',
      sale_process: 'Add',
      payment_status: 'Paid',
      customer_id: 'buyer',
      customer_phone: '+447700900123',
    });
    sales.getBranchById.mockResolvedValue({ whatsapp_auto_receipt: condition !== 'disabled' });
    CustomerRepository.mockImplementation(() => ({
      findById: async () => condition === 'missing' ? null : {
        phone: condition === 'changed' ? '+447700900124' : '+447700900123',
        allow_shared_phone: condition === 'shared',
      },
      findByPhone: async (pattern, exclude) => {
        expect(exclude).toBe('buyer');
        expect(pattern.test('+44 (7700) 900-123')).toBe(true);
        expect(pattern.test('+4477009001234')).toBe(false);
        return condition === 'another owner' ? { _id: 'second' } : null;
      },
    }));
    await expect(receipt.prepare('sale', 'outlet', { recipient: '447700900123' })).rejects.toThrow('recipient');
    expect(require('../../../src/utils/pdfGenerator').generateInvoicePDF).not.toHaveBeenCalled();
    expect(s3.getS3Client).not.toHaveBeenCalled();
  }
);

test('manual sharing refuses a changed sale before rendering or publishing', async () => {
  const revision = require('../../../src/services/receipt-message').revision;
  const sale = { _id: 'sale', branch_id: 'outlet', sales_total: 10 };
  sales.getSaleForPdf.mockResolvedValue({ ...sale, sales_total: 12 });
  await expect(receipt.prepare('sale', 'outlet', { revision: revision(sale) })).rejects.toThrow('Review');
  expect(require('../../../src/utils/pdfGenerator').generateInvoicePDF).not.toHaveBeenCalled();
  expect(s3.getS3Client).not.toHaveBeenCalled();
});
