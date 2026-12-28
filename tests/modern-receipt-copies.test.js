'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { copyDocument, paymentAudit, lines, returnedMatches, snapshotCodes, savedCodes, criteria } = require('../api/src/helpers/receipt-picker');

test('alternate scans remain tied to the receipt across edits and returns', () => {
  const original = snapshotCodes({ itemid: 'S-19', barcode_id: '0777',
    barcodes: ['0777', '0012+3', 'S-19', ' 0012+3 ', '00.A', '', null] });
  assert.deepEqual(original, { item_sku: 'S-19', barcode_id: '0777', barcode_aliases: ['0012+3', '00.A'] });
  const changed = { itemid: 'NEW', barcode_id: '900', barcodes: ['901'] };
  const settled = snapshotCodes(changed, original);
  assert.deepEqual(settled, original);
  assert.deepEqual(snapshotCodes(changed, {}), { item_sku: '', barcode_id: '' });
  assert.deepEqual(savedCodes({ ...settled, barcodes: ['not-saved'], supplier_code: 'private' }),
    { codes: ['S-19', '0777', '0012+3', '00.A'] });
  const returned = { sale_process: 'PartialReturn', items_return: [
    { returnArray: { returnValue: [{ ...settled, item_name: 'Tea', item_quantity: 1 }] } },
  ] };
  assert.equal(returnedMatches(returned, '0012+3').length, 1);
  assert.deepEqual(returnedMatches(returned, '001223'), []);
  assert.deepEqual(returnedMatches(returned, '901'), []);
  const filter = JSON.stringify(criteria({ receipt_item: '0012+3' }, 'branch', 'UTC'));
  assert.ok(filter.includes('items.barcode_aliases'));
  assert.ok(filter.includes('items_return.returnArray.returnValue.barcode_aliases'));
});

test('receipt history preserves units and separates whole refund amounts from filtered hits', () => {
  const tea = { item_name: 'Tea', item_quantity: 0.125, item_unit: 'kg' };
  const pack = { item_name: 'Coffee', item_quantity: 1, unit_conversion: { unit: 'box' } };
  const sale = { sale_process: 'PartialReturn', currencyCode: 'KWD', currencyDigits: 3,
    items_return_total: 1.235, items: [tea, pack, { item_name: 'Legacy', item_unit: 'qty' }],
    items_return: [
      { returnArray: { itemsTotalAmount: 1.115, returnValue: [tea, pack] } },
      { returnArray: { itemsTotalAmount: 0.12, returnValue: [tea] } },
    ] };
  assert.deepEqual(lines(sale).map(row => row.unit), ['kg', 'box', undefined]);
  const history = returnedMatches(sale, '', true);
  assert.deepEqual(history.map(line => line.eventTotal), [1.115, undefined, 0.12]);
  assert.deepEqual(history.map(line => line.unit), ['kg', 'box', 'kg']);
  assert.deepEqual(returnedMatches(sale, 'Coffee', true), [
    { name: 'Coffee', quantity: 1, unit: 'box', event: 1 },
  ]);
  for (const changed of [{ currencyDigits: 2 }, { currencyDigits: 9 }, { currencyCode: '' },
    { items_return_total: 1.236 }, { refund_reconciliation_pending: {} },
    { items_return: [{ returnArray: { returnValue: [tea] } }] }]) {
    const rows = returnedMatches({ ...sale, ...changed }, '', true);
    assert.ok(rows.length && rows.every(row => !('eventTotal' in row)));
  }
});

test('receipt code lookup keeps leading zeros and treats SKU punctuation literally', () => {
  const saved = { item_name: 'Tea', item_sku: 'XY+6.', barcode_id: '000031', sku: 'XY+6.',
    barcode: null, item_id: 'private-id', supplier_code: 'private-supplier' };
  const record = { sale_process: 'PartialReturn', items: [saved],
    items_return: [{ returnArray: { returnValue: [saved, { item_name: 'Cake', sku: 'XY66' }] } }] };
  const line = { name: 'Tea', quantity: null, codes: ['XY+6.', '000031'] };
  assert.deepEqual(lines(record), [line]);
  for (const term of ['xy+6.', '00003'])
    assert.deepEqual(returnedMatches(record, term), [{ ...line, event: 1 }]);
  assert.deepEqual(returnedMatches(record, 'private'), []);
  assert.deepEqual(returnedMatches(record, 'xy+6a'), []);
});

const branch = {
  branch_name: 'Sample shop', time_zone: 'Asia/Kolkata', currencyCode: 'INR', currencyDigits: 2,
};
const sale = {
  sales_id: 'R-1', date: new Date('2026-01-02T20:30:00Z'), currencyCode: 'INR',
  currencyDigits: 2, items: [{ item_name: 'Tea', item_price: 20, item_quantity: 2,
    total_amount: 36, cost_price: 9876 }], sales_total: 36, discount: 4,
  customer_phone: 'private-phone', customer_address: 'private-address', customer_email: 'private-email',
  sales_description: 'private-note', payment_description: 'private-reference',
  captain_payments: [{method:'Cash',amount:36,reference:'private-payment'}],
};
const payments = [{ method: 'Cash', amount: 36 }];

test('Receipt copy uses saved amounts, outlet time and guest fields only', () => {
  const data = copyDocument(sale, branch, payments);
  assert.equal(data.receipt_date, '03/01/2026 02:00');
  assert.equal(data.items_subtotal, 40);
  assert.equal(data.discount, 4);
  assert.equal(data.items_total, 36);
  assert.equal(data.receipt_line_rows[0].amount, 40);
  assert.doesNotMatch(JSON.stringify(data), /private-|9876/);
  assert.equal(sale.customer_phone, 'private-phone');
});

test('cash handover is reconciled and never counted as another payment', () => {
  const paid = { ...sale, cash_received: 50.25, change_due: 14.25 };
  const copy = (patch, rows = payments) => copyDocument({ ...paid, ...patch }, branch, rows);
  assert.deepEqual(copy({}).receipt_cash, { received: 50.25, change: 14.25 });
  assert.deepEqual(copy({}).multi_payment, payments);
  const split = [{ method: 'Wallet', amount: 16 }, { method: 'Cash', amount: 20 }];
  const settled = { payment_status: 'Paid', payment_pending: 0, partial_check: true, partial_balance: 36, wallet_amount: 16 };
  assert.equal(copy(settled, split).partial_check, false);
  assert.equal(copy({ ...settled, payment_pending: 1 }, split).partial_check, true);
  const gross = { cash_received: 25, change_due: 5 };
  assert.deepEqual(copy(gross, split).receipt_cash, { received: 25, change: 5 });
  assert.equal(copy({ ...gross, payment_corrections: [{}] }, split).receipt_cash, undefined);
  assert.equal(copy(gross, [{ method: 'Cash', amount: 16 }, split[1]]).receipt_cash, undefined);
  for (const patch of [{ cash_received: 50 }, { change_due: 14.251 }, { change_due: Infinity },
    { cash_received: '50.25' }, { payment_corrections: [{}] }, { cash_received: 36, change_due: 0 }])
    assert.equal(copy(patch).receipt_cash, undefined);
  assert.equal(copy({}, [{ method: 'Card', amount: 36 }]).receipt_cash, undefined);
  assert.equal(copy({}, [{ method: 'Cash', amount: 20 }, { method: 'Card', amount: 16 }]).receipt_cash, undefined);
});

test('Missing rates, mismatched totals and stale tender cannot produce a copy', () => {
  const item = sale.items[0];
  for (const changes of [
    {items: [{...item, item_price: undefined}]}, {items: [{...item, item_price: 0}]},
    {items: []}, {date: null}, {discount: 5}, {sales_total: 40},
  ]) assert.equal(copyDocument({...sale,...changes}, branch, payments), null);
  assert.equal(copyDocument(sale,branch,[{method:'Cash',amount:40}]), null);
});

test('Audit history is newest first, strips private fields and stays out of customer copies', () => {
  const change = {
    at: new Date('2026-01-02T20:31:00Z'), actor: 'Operator', actorId: 'private-staff-id',
    reason: 'Wrong method selected', before: [{method:'Card',amount:36,reference:'private-reference'}],
    after: payments, id: 'private-request', fingerprint: 'private-key', previousCash:{cash_received:100},
  };
  const second = {...change, at:'2026-01-02T20:32:00Z', before: payments,
    after: [{method:'Card',amount:36}], reason:'custom <b>reason</b>'};
  const record = {...sale, payment_corrections:[change,second]};
  const audit = paymentAudit(record,branch);
  assert.equal(audit.timeZone,branch.time_zone);
  assert.equal(audit.currencyCode,sale.currencyCode);
  assert.deepEqual(audit.entries.map(item=>item.reason),[second.reason,change.reason]);
  assert.equal(audit.entries[1].at,change.at.toISOString());
  assert.deepEqual(audit.entries[1].before,[{method:'Card',amount:36}]);
  assert.doesNotMatch(JSON.stringify(audit),/private-|previousCash|fingerprint|actorId/);
  assert.equal(record.payment_corrections[0],change);
  const guest=copyDocument(record,branch,second.after);
  assert.ok(guest);
  assert.doesNotMatch(JSON.stringify(guest),/private-|Wrong method selected|custom <b>|Operator/);
  assert.equal(paymentAudit(sale,branch),null);
  assert.equal(paymentAudit({...sale,payment_corrections:[{...change,before:[]}]},branch),null);
  assert.equal(paymentAudit({...sale,payment_corrections:[{...change,after:[{amount:NaN}]}]},branch),null);
  assert.equal(paymentAudit({...sale,payment_corrections:[{...change,at:'bad'}]},{}).entries[0].at,null);
});

test('Saved printer choices survive, a kitchen default is never guessed and four-inch paper matches', async () => {
  const { destinations } = await import('../frontend/modern/receipt-output.mjs');
  const printer = {
    getDocumentSettings: async () => ({sales:[
      {name:'default',pageSize:'80mm'}, {name:'Counter',pageSize:'80mm'},
      {name:'Wide',pageSize:'100mm'}, {name:'Kitchen',pageSize:'58mm'},
    ]}),
    getDefault: async ()=>' Kitchen ',
  };
  const kot = {getConfig: async ()=>({printers:[{name:'kitchen'}]})};
  for (const [format,chosen] of [['80','Counter'],['112','Wide'],['58','Kitchen']]){
    const options = await destinations(format,printer,kot);
    assert.equal(options.length,2);
    assert.equal(options[0].target.name,chosen);
    assert.equal(options[1].file,true);
  }
  const none = await destinations('a4',printer,kot);
  assert.equal(none.length,1);
  assert.equal(none[0].file,true);
});
