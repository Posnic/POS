'use strict';
const accountAuthority = require('../utils/account-authority');

const { ObjectId } = require('mongodb');
const { requestScope } = require('../utils/record-scope');
const Money = require('../utils/currency');
const { AppError } = require('../utils/appError');

function fail(message, code = 400) {
  throw new AppError(message, code);
}
function id(value) {
  if (!ObjectId.isValid(String(value))) fail('Invalid document reference.');
  return new ObjectId(String(value));
}
function enteredAmount(value, policy) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim());
  if (!match || /[1-9]/.test((match[2] || '').slice(policy.currencyDigits))) {
    fail('Enter an amount in the invoice currency precision.');
  }
  try {
    return Money.toMinor(value, policy);
  } catch {
    fail('Invalid amount.');
  }
}
function date(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail('Enter a valid ' + label + '.');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    fail('Invalid ' + label + '.');
  return value;
}
function required(value, label, limit = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    fail('Enter a valid ' + label + '.');
  return value.trim();
}
// Store the optional original in the same atomic insert as the invoice.
const attachmentLimit = 2 * 1024 * 1024;
function invoiceAttachment(file) {
  if (file == null) return null;
  const name = required(file.name, 'invoice filename', 180);
  if (
    // Reject control characters as well as directory separators in filenames.
    // eslint-disable-next-line no-control-regex
    /[\\/\x00-\x1f]/.test(name) ||
    typeof file.content !== 'string' ||
    !file.content.length ||
    file.content.length > 4 * Math.ceil(attachmentLimit / 3)
  ) {
    fail('Choose a PDF, JPEG or PNG invoice of up to 2 MB.');
  }
  const bytes = Buffer.from(file.content, 'base64');
  if (bytes.length > attachmentLimit || bytes.toString('base64') !== file.content)
    fail('Invalid invoice attachment.');
  const formats = [
    ['application/pdf', Buffer.from('%PDF-')],
    ['image/png', Buffer.from('89504e470d0a1a0a', 'hex')],
    ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
  ];
  const format = formats.find(([, signature]) =>
    bytes.subarray(0, signature.length).equals(signature)
  );
  if (!format) fail('Choose a PDF, JPEG or PNG invoice.');
  return { name, type: format[0], size: bytes.length, content: file.content };
}
const summaryProjection = { 'attachment.content': 0 };
function grants(user) {
  const owner = accountAuthority.moduleAdminType(
    String(user?.usertype || user?.role || '').toLowerCase()
  );
  return {
    read: owner || user?.access?.receiving?.read === true,
    invoice: owner || user?.access?.pos?.supplier_bill_record === true,
    pay: owner || user?.access?.pos?.supplier_bill_pay === true,
  };
}
function actor(user) {
  return {
    id: id(user?._id || user?.id),
    name: String(user?.username || user?.name || user?.email || ''),
  };
}
function context(req, action) {
  if (process.env.POSNIC_DESKTOP === '1')
    fail('Open Purchases on the shared company server to check the current supplier balance.', 409);
  const rights = grants(req.user);
  if (!rights.read || !(rights.invoice || rights.pay) || !rights[action])
    fail('Your role cannot perform this purchasing action.', 403);
  return requestScope(req);
}
function statement(bill) {
  const {
    _id,
    invoiceNumber,
    invoiceDate,
    dueDate,
    currency,
    digits,
    totalMinor,
    paidMinor,
    receipts,
    payments,
    recordedBy,
    recordedAt,
  } = bill;
  return {
    id: String(_id),
    invoiceNumber,
    invoiceDate,
    dueDate,
    currency,
    digits,
    receipts,
    payments,
    recordedBy,
    recordedAt,
    totalMinor,
    paidMinor,
    balanceMinor: totalMinor - paidMinor,
    attachment: bill.attachment
      ? { name: bill.attachment.name, type: bill.attachment.type, size: bill.attachment.size }
      : null,
    status: paidMinor === totalMinor ? 'Paid' : paidMinor ? 'Part paid' : 'Unpaid',
  };
}
async function list(req) {
  const wall = context(req, 'read');
  const po = id(req.params.id);
  const receipts = await req.db
    .collection('receivings')
    .find(
      { ...wall, source_po_id: po, receiving_status: 'Received' },
      {
        projection: {
          receiving_id: 1,
          supplier_id: 1,
          supplier_name: 1,
          date: 1,
          total_amount: 1,
          delivery_note_ref: 1,
          supplier_invoice_number: 1,
          payment_mode: 1,
        },
      }
    )
    .toArray();
  const bills = await req.db
    .collection('supplier_bills')
    .find({ ...wall, orderId: po }, { projection: summaryProjection })
    .sort({ invoiceDate: 1 })
    .toArray();
  const supplierId = receipts[0]?.supplier_id || bills[0]?.supplierId;
  const supplierBalances = supplierId
    ? await req.db
        .collection('supplier_bills')
        .aggregate([
          { $match: { ...wall, supplierId } },
          {
            $group: {
              _id: { currency: '$currency', digits: '$digits' },
              outstandingMinor: { $sum: { $subtract: ['$totalMinor', '$paidMinor'] } },
            },
          },
          {
            $project: {
              _id: 0,
              currency: '$_id.currency',
              digits: '$_id.digits',
              outstandingMinor: 1,
            },
          },
        ])
        .toArray()
    : [];
  return { receipts, bills: bills.map(statement), supplierBalances, grants: grants(req.user) };
}
async function record(req) {
  const wall = context(req, 'invoice'),
    orderId = id(req.params.id),
    body = req.body || {};
  const invoiceNumber = required(body.invoiceNumber, 'supplier invoice number');
  const invoiceDate = date(body.invoiceDate, 'invoice date'),
    dueDate = date(body.dueDate, 'due date');
  if (dueDate < invoiceDate) fail('Due date must be on or after the invoice date.');
  if (!Array.isArray(body.receiptIds) || !body.receiptIds.length || body.receiptIds.length > 200)
    fail('Choose the goods receipts covered by this invoice.');
  const receiptIds = body.receiptIds.map(id);
  const rows = await req.db
    .collection('receivings')
    .find({
      ...wall,
      source_po_id: orderId,
      _id: { $in: receiptIds },
      receiving_status: 'Received',
    })
    .toArray();
  if (
    rows.length !== receiptIds.length ||
    !rows[0].supplier_id ||
    rows.some((r) => String(r.supplier_id) !== String(rows[0].supplier_id))
  )
    fail('Select distinct receipts from the same order and supplier.');
  if (rows.some((row) => row.payment_mode !== 'On account')) {
    fail(
      'Only deliveries marked On account can create a supplier payable. Check the original payment record.'
    );
  }
  const branch = await req.db
    .collection('branches')
    .findOne({ _id: wall.branch_id, license: wall.license });
  if (!branch) fail('Branch not found.', 404);
  const policy = Money.policy(branch);
  const order = await req.db.collection('purchase_orders').findOne({ ...wall, _id: orderId });
  if (!order || !order.supplier_id || String(order.supplier_id) !== String(rows[0].supplier_id))
    fail('Receipt supplier must match the purchase order.');
  // Match the supplier and agreed unit cost, including split deliveries. Validate the
  // total delivered quantity separately from the receipts chosen for this invoice.
  const quantities = new Map();
  const lineKey = (itemId, price) => String(itemId) + ':' + Money.toMinor(price, policy);
  for (const line of order.items || []) {
    const key = lineKey(line.item_id, line.unit_cost);
    quantities.set(key, (quantities.get(key) || 0) + Number(line.qty_ordered));
  }
  const deliveries = req.db
    .collection('receivings')
    .find(
      { ...wall, source_po_id: orderId, receiving_status: 'Received' },
      { projection: { items: 1, supplier_id: 1 } }
    );
  for await (const delivery of deliveries) {
    if (String(delivery.supplier_id) !== String(order.supplier_id) || !delivery.items?.length)
      fail('Check the supplier and lines on the goods receipt.');
    for (const line of delivery.items) {
      const key = lineKey(line.item_id, line.item_price);
      const remaining = quantities.get(key) - Number(line.item_quantity);
      if (!Number.isFinite(remaining) || Number(line.item_quantity) <= 0 || remaining < -0.000001) {
        fail(
          'Received quantities or unit costs differ from the order. Review the order and receipts before invoicing.'
        );
      }
      quantities.set(key, remaining);
    }
  }
  const receipts = rows.map((row) => {
    const amount = Number(row.total_amount ?? row.items_total);
    if (!Number.isFinite(amount) || amount < 0) fail('Receipt total is unavailable.');
    return {
      id: row._id,
      number: row.receiving_id,
      date: row.date,
      totalMinor: Money.toMinor(amount, policy),
      deliveryNote: row.delivery_note_ref || '',
    };
  });
  const totalMinor = receipts.reduce((sum, r) => sum + r.totalMinor, 0);
  if (
    !Number.isSafeInteger(totalMinor) ||
    totalMinor <= 0 ||
    enteredAmount(body.amount, policy) !== totalMinor
  )
    fail('The invoice amount must match the selected receipt totals.');
  const bills = req.db.collection('supplier_bills');
  await bills.createIndex(
    { license: 1, branch_id: 1, supplierId: 1, invoiceKey: 1 },
    { unique: true }
  );
  await bills.createIndex({ license: 1, branch_id: 1, 'receipts.id': 1 }, { unique: true });
  const bill = {
    ...wall,
    orderId,
    supplierId: rows[0].supplier_id,
    invoiceNumber,
    invoiceKey: invoiceNumber.toUpperCase(),
    invoiceDate,
    dueDate,
    currency: policy.currencyCode,
    digits: policy.currencyDigits,
    totalMinor,
    paidMinor: 0,
    receipts,
    payments: [],
    attachment: invoiceAttachment(body.attachment),
    recordedBy: actor(req.user),
    recordedAt: new Date(),
  };
  try {
    const result = await bills.insertOne(bill);
    bill._id = result.insertedId;
  } catch (error) {
    if (error.code === 11000)
      fail('This invoice number or one of these receipts has already been recorded.', 409);
    throw error;
  }
  return statement(bill);
}
async function pay(req) {
  const wall = context(req, 'pay'),
    filter = { ...wall, _id: id(req.params.billId), orderId: id(req.params.id) };
  const bills = req.db.collection('supplier_bills'),
    bill = await bills.findOne(filter, { projection: summaryProjection });
  if (!bill) fail('Supplier bill not found.', 404);
  const body = req.body || {},
    key = required(body.requestId, 'payment request ID', 64);
  if (!/^[a-z0-9-]{12,64}$/i.test(key)) fail('Invalid payment request ID.');
  const method = body.method;
  if (!['Cash', 'Bank transfer', 'Cheque'].includes(method)) fail('Choose a payment method.');
  const amountMinor = enteredAmount(body.amount, { currencyDigits: bill.digits });
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    fail('Enter a positive payment amount.');
  const payment = {
    key,
    amountMinor,
    date: date(body.date, 'payment date'),
    method,
    source: required(body.source, 'cash or bank account'),
    reference: required(body.reference, 'payment reference'),
    chequeDate: method === 'Cheque' ? date(body.chequeDate, 'cheque date') : null,
  };
  const referenceKey = JSON.stringify([
    method,
    payment.source.toLowerCase(),
    payment.reference.toLowerCase(),
  ]);
  const saved = await bills.updateOne(
    {
      ...filter,
      'payments.key': { $ne: key },
      'payments.referenceKey': { $ne: referenceKey },
      paidMinor: { $lte: bill.totalMinor - amountMinor },
    },
    {
      $inc: { paidMinor: amountMinor },
      $push: { payments: { ...payment, referenceKey, by: actor(req.user), at: new Date() } },
    }
  );
  const current = await bills.findOne(filter, { projection: summaryProjection });
  if (!saved.modifiedCount) {
    const previous = current?.payments.find((p) => p.key === key);
    if (
      !previous ||
      String(previous.by.id) !== String(req.user._id || req.user.id) ||
      Object.keys(payment).some((k) => previous[k] !== payment[k])
    )
      fail('Payment conflicts with the current balance or an earlier receipt.', 409);
  }
  return statement(current);
}
async function attachment(req) {
  const wall = context(req, 'read');
  const bill = await req.db.collection('supplier_bills').findOne(
    {
      ...wall,
      _id: id(req.params.billId),
      orderId: id(req.params.id),
    },
    { projection: { attachment: 1 } }
  );
  if (!bill?.attachment) fail('Invoice attachment not found.', 404);
  return bill.attachment;
}
module.exports = { list, record, pay, attachment, grants, statement };
