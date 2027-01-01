'use strict';
const f = require('../../fixtures/einvoice');
const { prepareInvoice } = require('../../../src/services/einvoice/export');
const context = { branch: f.branch(), state: f.state(), now: f.NOW };
const sale = (over = {}) =>
  f.sale({
    registrationId: f.SELLER_GSTIN,
    currencyCode: 'INR',
    place_of_supply: 'Tamil Nadu',
    ...over,
  });
const output = (over = {}) => prepareInvoice({ ...context, sale: sale(over) });

test('notified 1.1 domestic B2B document has stable bytes and no local fields', () => {
  const result = output();
  expect(result.status).toBe('ready');
  expect(result.json).toBe(output().json);
  expect(JSON.parse(result.json)).toEqual(require('../../fixtures/einvoice/intra.json'));
  expect(result.json).not.toContain('fixture-1');
});
test('interstate uses only IGST', () => {
  const result = output({ ...f.saleInterState(), place_of_supply: 'Karnataka' });
  expect(JSON.parse(result.json).ValDtls).toMatchObject({
    CgstVal: 0,
    SgstVal: 0,
    IgstVal: 1825,
    TotInvVal: 12325,
  });
});
test('walk-ins need no correction', () => {
  const result = output(f.saleToConsumer());
  expect(result.status).toBe('not_applicable');
  expect(result.json).toBeNull();
});
test.each([
  { sale_process: 'Hold' },
  { payment_status: 'Cancelled' },
  { sale_process: 'FullReturn' },
  { items_return: [{}] },
  { training: 'true' },
  { deleted: true },
  { tax_adjustments: [{}] },
  { status: 'cancelled' },
  { einvoice: { irn: 'test' } },
  { customer_pincode: '' },
  { customer_legal_name: '' },
  { currencyCode: 'USD' },
  { place_of_supply: 'Goa' },
  { tax: 1824 },
  { sales_total: 12326 },
  { discount: 1 },
  { reverse_charge: true },
  { supply_type: 'SEZWP' },
  { charges: [{}] },
  { registrationId: 'another' },
  { date: new Date('2031-01-01') },
])('blocks unsupported or incomplete header %j', (over) => {
  expect(output(over).json).toBeNull();
});
test.each([
  { quantity: -2 },
  { tax_amount: 24 },
  { total: 526 },
  { cgst_tax: 12.4 },
  { igst_tax: 25 },
  { hsncode: '' },
  { item_unit: 'unknown' },
  { unit_price: 251 },
  { discount: 1 },
  { tax_type: 'inclusive' },
  { is_service: true },
  { tax_rate: 18 },
  { cess_tax: 1 },
  { rsp: true },
])('invalid line %j cannot export', (over) => {
  expect(output({ items: [f.riceIntra(over), f.handsetIntra()] }).json).toBeNull();
});
test('correct draft can be reviewed without changing the original bill', () => {
  const bill = sale({ customer_pincode: '' });
  const before = JSON.stringify(bill);
  expect(prepareInvoice({ ...context, sale: bill }).json).toBeNull();
  expect(prepareInvoice({ ...context, sale: { ...bill, customer_pincode: '600002' } }).status).toBe(
    'ready'
  );
  expect(JSON.stringify(bill)).toBe(before);
});
test('reporting window uses local dates', () => {
  expect(
    prepareInvoice({
      ...context,
      sale: sale(),
      state: f.state({ reportingWindow: true }),
      now: f.MUCH_LATER,
    }).json
  ).toBeNull();
});
