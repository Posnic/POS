'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const service = require('../../../src/services/supplier-bills');
jest.setTimeout(60000);
let db, client, mongo;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('supplier_test');
});
afterAll(async () => {
  await client?.close();
  await mongo?.stop();
});
test('invoice after delivery never receives stock twice and concurrent payments cannot overpay', async () => {
  const license = new ObjectId(),
    branch_id = new ObjectId(),
    order = new ObjectId(),
    receipt = new ObjectId(),
    supplier_id = new ObjectId();
  const item = new ObjectId();
  await db
    .collection('purchase_orders')
    .insertOne({
      _id: order,
      license,
      branch_id,
      supplier_id,
      items: [{ item_id: item, unit_cost: 11600, qty_ordered: 1 }],
    });
  await db.collection('branches').insertOne({ _id: branch_id, license, currency_code: 'KES' });
  await db
    .collection('receivings')
    .insertOne({
      _id: receipt,
      license,
      branch_id,
      source_po_id: order,
      supplier_id,
      receiving_status: 'Received',
    payment_mode: 'On account',
      receiving_id: 'GR-1',
      total_amount: 11600,
      items: [{ item_id: item, item_price: 11600, item_quantity: 1 }],
    });
  const user = {
    _id: new ObjectId(),
    username: 'accounts',
    access: {
      receiving: { read: true },
      pos: { supplier_bill_record: true, supplier_bill_pay: true },
    },
  };
  const req = {
    db,
    user,
    params: { id: String(order) },
    tenantContext: { licenseId: license, branchId: branch_id },
    body: {
      receiptIds: [String(receipt)],
      invoiceNumber: 'INV-14',
      invoiceDate: '2026-11-20',
      dueDate: '2026-12-20',
      amount: '11600',
    },
  };
  const bill = await service.record(req);
  expect(bill.status).toBe('Unpaid');
  expect(await db.collection('receivings').countDocuments()).toBe(1);
  await expect(service.record(req)).rejects.toThrow(/already/);
  const body = {
    amount: '6000',
    method: 'Cheque',
    source: 'Operating bank',
    reference: '0041',
    date: '2026-11-23',
    chequeDate: '2026-11-23',
    requestId: 'request-one-001',
  };
  const pay = { ...req, params: { ...req.params, billId: bill.id }, body };
  await expect(
    service.pay({ ...pay, user: { ...user, access: { receiving: { read: true } } } })
  ).rejects.toThrow(/role/);
  const results = await Promise.allSettled([
    service.pay(pay),
    service.pay({ ...pay, body: { ...body, requestId: 'request-two-002' } }),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const saved = await service.list(req);
  expect(saved.bills[0]).toMatchObject({
    paidMinor: 600000,
    balanceMinor: 560000,
    status: 'Part paid',
  });
  expect(saved.supplierBalances[0].outstandingMinor).toBe(560000);
  const key = saved.bills[0].payments[0].key;
  await service.pay({ ...pay, body: { ...body, requestId: key } });
  await expect(
    service.pay({ ...pay, body: { ...body, requestId: key, amount: 100 } })
  ).rejects.toThrow(/conflicts/);
  const final = await service.pay({
    ...pay,
    body: {
      ...body,
      method: 'Cash',
      source: 'Petty cash',
      requestId: 'request-final-003',
      amount: 5600,
    },
  });
  expect(final).toMatchObject({ status: 'Paid', balanceMinor: 0 });
  expect(final.payments).toHaveLength(2);
  expect(
    (
      await service.list({
        ...req,
        tenantContext: { licenseId: license, branchId: new ObjectId() },
      })
    ).bills
  ).toEqual([]);
});
