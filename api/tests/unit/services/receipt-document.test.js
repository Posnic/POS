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
const sales = require('../../../src/services/sale.service');
const s3 = require('../../../src/utils/s3');
const receipt = require('../../../src/services/receipt-document.service');
beforeEach(() => {
  jest.clearAllMocks();
  s3.s3Config.mockReturnValue({});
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

test('WhatsApp uses the saved unit prices and final total including cart discount once', async () => {
  const sale = {
    branch_id: 'outlet',
    sale_process: 'Add',
    sales_total: 1750,
    items: [{ item_name: 'Oxford shirt', item_quantity: 2, receipt_mrp: 1000, total_amount: 1800 }],
  };
  const branch = { print_savings: true, currency_type: 'INR' };
  sales.getSaleForPdf.mockResolvedValueOnce(sale);
  sales.getBranchById.mockResolvedValueOnce(branch);
  const doc = await receipt.prepare('sale', 'outlet');
  expect(doc.savingsCaption).toBe(
    '2 × Oxford shirt\nMRP INR 1000.00  ·  Price INR 900.00\n\nTotal INR 1750.00\nYou saved INR 250.00'
  );
  expect(receipt.savingsCaption({ ...sale, sale_process: 'Edit' }, branch)).toBe(
    doc.savingsCaption
  );
  expect(receipt.savingsCaption(sale, {})).toBe('');
  for (const delta of [
    { items_return: [{}] },
    { items: [...sale.items, {}] },
    { transferred_bill: true },
    { sale_process: 'Return' },
    { sales_total: 2000 },
  ])
    expect(receipt.savingsCaption({ ...sale, ...delta }, branch)).toBe('');
  for (const [currencyCode, currencyDigits, value] of [
    ['JPY', 0, '250'],
    ['KWD', 3, '250.000'],
  ])
    expect(receipt.savingsCaption({ ...sale, currencyCode, currencyDigits }, branch)).toContain(
      'You saved ' + currencyCode + ' ' + value
    );
  expect(
    receipt.savingsCaption(
      { ...sale, items: Array(30).fill(sale.items[0]), sales_total: 54000 },
      branch
    )
  ).toBe('Total INR 54000.00\nYou saved INR 6000.00');
});
