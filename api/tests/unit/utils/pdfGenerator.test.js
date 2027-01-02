'use strict';

const mockDoc = () => {
  const doc = {
    page: { width: 595, height: 842 },
    bufferedPageRange: jest.fn().mockReturnValue({ count: 1 }),
    pipe: jest.fn(),
    end: jest.fn(),
    addPage: jest.fn().mockReturnThis(),
    save: jest.fn().mockReturnThis(),
    restore: jest.fn().mockReturnThis(),
    font: jest.fn().mockReturnThis(),
    fontSize: jest.fn().mockReturnThis(),
    fill: jest.fn().mockReturnThis(),
    fillColor: jest.fn().mockReturnThis(),
    opacity: jest.fn().mockReturnThis(),
    rotate: jest.fn().mockReturnThis(),
    text: jest.fn().mockReturnThis(),
    rect: jest.fn().mockReturnThis(),
    roundedRect: jest.fn().mockReturnThis(),
    fillAndStroke: jest.fn().mockReturnThis(),
    moveTo: jest.fn().mockReturnThis(),
    lineTo: jest.fn().mockReturnThis(),
    stroke: jest.fn().mockReturnThis(),
    image: jest.fn().mockReturnThis(),
    lineWidth: jest.fn().mockReturnThis(),
    widthOfString: jest.fn().mockReturnValue(30),
    heightOfString: jest.fn().mockReturnValue(12),
  };
  /* doc.y is read and assigned by the flowing layout */
  doc.y = 46;
  return doc;
};

jest.mock('pdfkit', () => {
  return jest.fn().mockImplementation(() => mockDoc());
});

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  mkdirSync: jest.fn(),
}));

const PDFDocument = require('pdfkit');
const { generateInvoicePDF, generateReceivingPDF } = require('../../../src/utils/pdfGenerator');

describe('pdfGenerator', () => {
  test.each([
    ['INR', 2, 14.4, 152.46, '14.40', '152.46'],
    ['KWD', 3, '1.234', 12.345, '1.234', '12.345'],
    ['JPY', 0, 15, 200, '15', '200'],
  ])(
    'prints saved tax once before the bill discount and total in %s',
    (code, digits, tax, total, printedTax, printedTotal) => {
      const data = {
        sales_id: 'TAX-1',
        currencyCode: code,
        currencyDigits: digits,
        items: [
          { item_name: 'Tea', item_quantity: 2, item_price: 40, tax: 18, total_amount: 94.4 },
        ],
        sales_sub_total: 155,
        tax,
        sale_extra_discount: 16.94,
        sales_total: total,
      };
      generateInvoicePDF({
        data,
        branch: { currency_type: 'USD', currencyDigits: 2 },
        res: { setHeader: jest.fn() },
        wording: { values: { lang_module_tax: 'Tax paid' } },
      });
      const texts = PDFDocument.mock.results.at(-1).value.text.mock.calls.map(([text]) => text);
      expect(texts.filter((t) => t === 'Tax paid')).toHaveLength(1);
      const i = texts.indexOf('Tax paid');
      expect(texts[i + 1]).toBe(code + ' ' + printedTax);
      expect(i).toBeGreaterThan(texts.indexOf('Subtotal'));
      expect(i).toBeLessThan(texts.indexOf('Extra discount'));
      expect(texts[texts.indexOf('TOTAL') + 1]).toBe(code + ' ' + printedTotal);
    }
  );

  test.each([undefined, null, 0, '0.00', 'invalid', -5, Infinity, true])(
    'does not infer tax from line rates when tax is %s',
    (tax) => {
      const data = {
        sales_id: 'LEGACY',
        tax,
        sales_total: 10,
        items: [{ item_name: 'Tea', item_quantity: 1, item_price: 10, tax: 18, total_amount: 10 }],
      };
      generateInvoicePDF({ data, branch: { currency_type: 'INR' }, res: { setHeader: jest.fn() } });
      const texts = PDFDocument.mock.results.at(-1).value.text.mock.calls.map(([text]) => text);
      expect(texts).not.toContain('Tax');
    }
  );

  test('partial returns print remaining tax without subtracting returned tax again', () => {
    const data = {
      sales_id: 'PARTIAL',
      sale_process: 'PartialReturn',
      items_total: 109.98,
      sales_total: 152.46,
      tax: 7.2,
      return_tax: 7.2,
      items: [],
    };
    generateInvoicePDF({ data, branch: { currency_type: 'INR' }, res: { setHeader: jest.fn() } });
    const texts = PDFDocument.mock.results.at(-1).value.text.mock.calls.map(([text]) => text);
    expect(texts[texts.indexOf('Tax') + 1]).toBe('INR 7.20');
    expect(texts[texts.indexOf('After returns') + 1]).toBe('INR 109.98');
    expect(texts).not.toContain('Subtotal');
  });

  test.each([
    [12.22, true],
    [16.94, false],
  ])('only shows a reconciled retained discount of %s', (sale_extra_discount, visible) => {
    const data = {
      sales_id: 'RETAINED',
      sale_process: 'PartialReturn',
      items_total: 109.98,
      sales_total: 152.46,
      tax: 7.2,
      return_tax: 7.2,
      return_extra_discount: 4.72,
      sale_extra_discount,
      items: [
        { item_name: 'Coke', item_quantity: 1, item_price: 40, total_amount: 47.2 },
        { item_name: 'Pepsi', item_quantity: 3, item_price: 25, total_amount: 75 },
      ],
    };
    generateInvoicePDF({ data, branch: { currency_type: 'INR' }, res: { setHeader: jest.fn() } });
    const texts = PDFDocument.mock.results.at(-1).value.text.mock.calls.map(([text]) => text);
    expect(texts.includes('Extra discount')).toBe(visible);
    if (visible) expect(texts[texts.indexOf('Extra discount') + 1]).toBe('- INR 12.22');
    expect(texts[texts.indexOf('After returns') + 1]).toBe('INR 109.98');
  });

  test.each([420, 0])('uses persisted sale totals, including a legitimate zero: %s', (total) => {
    generateInvoicePDF({
      data: {
        sales_id: 'TEST',
        items: [],
        sales_sub_total: total,
        sales_total: total,
        items_subtotal: 999,
        items_total: 999,
      },
      branch: { currency_type: 'INR' },
      res: { setHeader: jest.fn() },
    });
    const texts = PDFDocument.mock.results.at(-1).value.text.mock.calls.map((call) => call[0]);
    expect(
      texts.filter((text) => text === `INR ${total.toFixed(2)}`).length
    ).toBeGreaterThanOrEqual(2);
    expect(texts).not.toContain('INR 999.00');
  });
  test.each([
    ['PartialReturn', 50, 'INR 50.00'],
    ['FullReturn', 0, 'INR 0.00'],
  ])(
    'prints the retained balance for %s without stale invoice values',
    (sale_process, items_total, total) => {
      const data = {
        sales_id: 'RETAINED',
        sale_process,
        items_total,
        sales_total: 70,
        sales_sub_total: 80,
        sale_extra_discount: 10,
        multi_payment: { cash: 70 },
        partial_check: true,
        partial_balance: 60,
        payment_pending: 10,
        items: items_total
          ? [{ item_name: 'Tea', item_price: 25, item_quantity: 2, total_amount: 50 }]
          : [],
      };
      generateInvoicePDF({ data, branch: { currency_type: 'INR' }, res: { setHeader: jest.fn() } });
      const texts = PDFDocument.mock.results.at(-1).value.text.mock.calls.map(([text]) => text);
      expect(texts[texts.indexOf('After returns') + 1]).toBe(total);
      expect(texts.join(' ')).not.toMatch(
        /Subtotal|Extra discount|Balance due|INR (?:70|80|10|60)\.00/
      );
      expect(data.sales_total).toBe(70);
    }
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('generateInvoicePDF writes headers, items and ends the document', () => {
    const res = {
      setHeader: jest.fn(),
    };
    const data = {
      sales_id: 'SID001',
      date: '2025-01-01T10:00:00.000Z',
      customer: { customer_name: 'John Doe' },
      items: [
        {
          item_name: 'Item A',
          item_quantity: 2,
          item_price: 50,
          total_amount: 100,
        },
      ],
      items_subtotal: 100,
      items_total: 100,
      payment_mode: 'Cash',
      payment_status: 'Paid',
    };
    const branch = {
      branch_name: 'Main Store',
      currency_type: '$',
      store_address: 'Street 1',
      store_email: 'store@test.com',
      store_telephone: '1234567890',
      logo: 'store.png',
      posnic_logo: 'posnic.png',
    };

    generateInvoicePDF({ data, branch, res });

    expect(PDFDocument).toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining('SID001_01_01_2025.pdf')
    );
    const doc = PDFDocument.mock.results[0].value;
    expect(doc.pipe).toHaveBeenCalledWith(res);
    /* the q-sheet redesign: letterhead name flows at the top-left margin */
    expect(doc.text).toHaveBeenCalledWith('Main Store', 50, expect.any(Number), expect.any(Object));
    /* no GSTIN on this branch, so the sheet titles itself a receipt */
    expect(doc.text).toHaveBeenCalledWith(
      'SALES RECEIPT',
      expect.any(Number),
      expect.any(Number),
      expect.objectContaining({ align: 'right' })
    );
    expect(doc.text).toHaveBeenCalledWith(
      'Item A',
      expect.any(Number),
      expect.any(Number),
      expect.any(Object)
    );
    expect(doc.end).toHaveBeenCalled();
  });

  test('generateReceivingPDF writes headers and ends the document', () => {
    const res = {
      setHeader: jest.fn(),
    };
    const data = {
      receiving_id: 'RID001',
      date: '2025-01-01T10:00:00.000Z',
      supplier: { supplier_name: 'Supplier A' },
      items: [
        {
          item_name: 'Item B',
          item_quantity: 3,
          item_price: 25,
          total_amount: 75,
        },
      ],
      subtotal: 75,
      tax: 0,
      items_total: 75,
      payment_mode: 'Cash',
    };
    const branch = {
      branch_name: 'Main Store',
      currency_type: '$',
      store_address: 'Street 1',
      store_email: 'store@test.com',
      store_telephone: '1234567890',
      logo: 'store.png',
      posnic_logo: 'posnic.png',
    };

    generateReceivingPDF({ data, branch, res });

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining('RID001_01_01_2025.pdf')
    );
    const doc = PDFDocument.mock.results[0].value;
    expect(doc.pipe).toHaveBeenCalledWith(res);
    expect(doc.text).toHaveBeenCalledWith('Main Store', 50, 40);
    expect(doc.end).toHaveBeenCalled();
  });
});

test.each([
  [true, 1000, true],
  [false, 1000, false],
  [true, undefined, false],
])('invoice savings switch %s and snapshot %s', (enabled, mrp, visible) => {
  generateInvoicePDF({
    data: {
      sales_total: 1800,
      items: [
        {
          item_name: 'Shirt',
          item_quantity: 2,
          item_price: 950,
          receipt_mrp: mrp,
          total_amount: 1800,
        },
      ],
    },
    branch: { currency_type: 'INR', print_savings: enabled },
    res: { setHeader: jest.fn() },
  });
  const text = PDFDocument.mock.results.at(-1).value.text.mock.calls.map((call) => call[0]);
  expect(text.includes('MRP')).toBe(visible);
  expect(text.includes('You saved')).toBe(visible);
  if (visible)
    expect(text).toEqual(expect.arrayContaining(['INR 1000.00', 'INR 900.00', 'INR 200.00']));
});
test.each([
  ['Asia/Kolkata', 'dd/mm/yyyy', '2026-12-27T16:33:54Z', '27/12/2026 10:03 pm', '12_27_2026'],
  ['Asia/Kolkata', 'dd/mm/yyyy', '2026-12-26T19:00:00Z', '27/12/2026 12:30 am', '12_27_2026'],
  ['America/New_York', 'mm/dd/yyyy', '2026-12-27T01:00:00Z', '12/26/2026 08:00 pm', '12_26_2026'],
  ['Asia/Kathmandu', 'yyyy/mm/dd', '2026-12-27T18:15:00Z', '2026/12/28 12:00 am', '12_28_2026'],
])('sale PDF uses the outlet date and time in %s for %s at %s', (zone, order, date, stamp, day) => {
  const res = { setHeader: jest.fn() };
  generateInvoicePDF({
    data: { sales_id: 'CLOCK', date, items: [], sales_total: 100 },
    branch: { time_zone: zone, client_dateformat: order },
    res,
  });
  expect(PDFDocument.mock.results.at(-1).value.text.mock.calls.map((call) => call[0])).toContain(
    stamp
  );
  expect(res.setHeader).toHaveBeenCalledWith(
    'Content-Disposition',
    expect.stringContaining('CLOCK_' + day + '.pdf')
  );
});
