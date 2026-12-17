'use strict';

const { ObjectId } = require('mongodb');
const { requestScope } = require('../utils/record-scope');
const Money = require('../utils/currency');
const { AppError } = require('../utils/appError');

function fail(message, code = 400) { throw new AppError(message, code); }
function id(value) {
  if (!ObjectId.isValid(String(value))) fail('Invalid document reference.');
  return new ObjectId(String(value));
}
function date(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('Enter a valid ' + label + '.');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail('Invalid ' + label + '.');
  return value;
}
function required(value, label, limit = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) fail('Enter a valid ' + label + '.');
  return value.trim();
}
function grants(user) {
  const owner = ['owner','super_admin','admin'].includes(String(user?.usertype || user?.role || '').toLowerCase());
  return { read: owner || user?.access?.receiving?.read === true,
    invoice: owner || user?.access?.pos?.supplier_bill_record === true,
    pay: owner || user?.access?.pos?.supplier_bill_pay === true };
}
function actor(user) {
  return { id: id(user?._id || user?.id), name: String(user?.username || user?.name || user?.email || '') };
}
function context(req, action) {
  if (process.env.POSNIC_DESKTOP === '1') fail('Open your cloud account to check the current supplier balance.',409);
  const rights = grants(req.user);
  if (!rights.read || !rights[action]) fail('Your role cannot perform this purchasing action.',403);
  return requestScope(req);
}
function statement(bill) {
  const { _id, invoiceNumber, invoiceDate, dueDate, currency, digits, totalMinor, paidMinor, receipts, payments, recordedBy, recordedAt } = bill;
  return { id: String(_id), invoiceNumber, invoiceDate, dueDate, currency, digits, receipts, payments, recordedBy, recordedAt,
    totalMinor, paidMinor, balanceMinor: totalMinor - paidMinor,
    status: paidMinor === totalMinor ? 'Paid' : paidMinor ? 'Part paid' : 'Unpaid' };
}
async function list(req) {
  const wall = context(req, 'read');
  const po = id(req.params.id);
  const receipts = await req.db.collection('receivings').find({ ...wall, source_po_id: po, receiving_status:'Received' },
    {projection:{receiving_id:1, supplier_id:1, supplier_name:1, date:1, total_amount:1, delivery_note_ref:1, supplier_invoice_number:1, attachments:1}}).toArray();
  const bills = await req.db.collection('supplier_bills').find({...wall, orderId:po}).sort({invoiceDate:1}).toArray();
  const supplierId = receipts[0]?.supplier_id || bills[0]?.supplierId;
  const supplierBalances = supplierId ? await req.db.collection('supplier_bills').aggregate([
    {$match:{...wall,supplierId}},
    {$group:{_id:{currency:'$currency',digits:'$digits'},outstandingMinor:{$sum:{$subtract:['$totalMinor','$paidMinor']}}}},
    {$project:{_id:0,currency:'$_id.currency',digits:'$_id.digits',outstandingMinor:1}}
  ]).toArray() : [];
  return { receipts, bills:bills.map(statement), supplierBalances, grants:grants(req.user) };
}
async function record(req) {
  const wall=context(req,'invoice'), orderId=id(req.params.id), body=req.body || {};
  const invoiceNumber=required(body.invoiceNumber,'supplier invoice number');
  const invoiceDate=date(body.invoiceDate,'invoice date'), dueDate=date(body.dueDate,'due date');
  if (dueDate < invoiceDate) fail('Due date must be on or after the invoice date.');
  if (!Array.isArray(body.receiptIds) || !body.receiptIds.length || body.receiptIds.length>200) fail('Choose the goods receipts covered by this invoice.');
  const receiptIds=body.receiptIds.map(id);
  const rows=await req.db.collection('receivings').find({...wall,source_po_id:orderId,_id:{$in:receiptIds},receiving_status:'Received'}).toArray();
  if(rows.length!==receiptIds.length || !rows[0].supplier_id || rows.some(r=>String(r.supplier_id)!==String(rows[0].supplier_id))) fail('Select distinct receipts from the same order and supplier.');
  const branch=await req.db.collection('branches').findOne({_id:wall.branch_id,license:wall.license});
  if (!branch) fail('Branch not found.',404);
  const policy=Money.policy(branch);
  const receipts=rows.map(row=>{
    const amount=Number(row.total_amount ?? row.items_total);
    if(!Number.isFinite(amount) || amount<0) fail('Receipt total is unavailable.');
    return {id:row._id,number:row.receiving_id,date:row.date,totalMinor:Money.toMinor(amount,policy),deliveryNote:row.delivery_note_ref || ''};
  });
  const totalMinor=receipts.reduce((sum,r)=>sum+r.totalMinor,0);
  if(!Number.isSafeInteger(totalMinor) || totalMinor<=0 || Money.toMinor(body.amount,policy)!==totalMinor) fail('The invoice amount must match the selected receipt totals.');
  const bills=req.db.collection('supplier_bills');
  await bills.createIndex({license:1,branch_id:1,supplierId:1,invoiceKey:1},{unique:true});
  await bills.createIndex({license:1,branch_id:1,'receipts.id':1},{unique:true});
  const bill={...wall,orderId,supplierId:rows[0].supplier_id,invoiceNumber,invoiceKey:invoiceNumber.toUpperCase(),
    invoiceDate,dueDate,currency:policy.currencyCode,digits:policy.currencyDigits,totalMinor,paidMinor:0,receipts,payments:[],
    recordedBy:actor(req.user),recordedAt:new Date()};
  try { const result=await bills.insertOne(bill);bill._id=result.insertedId; }
  catch(error){ if(error.code===11000) fail('This invoice number or one of these receipts has already been recorded.',409);throw error; }
  return statement(bill);
}
async function pay(req) {
  const wall=context(req,'pay'), filter={...wall,_id:id(req.params.billId),orderId:id(req.params.id)};
  const bills=req.db.collection('supplier_bills'),bill=await bills.findOne(filter);
  if(!bill) fail('Supplier bill not found.',404);
  const body=req.body || {}, key=required(body.requestId,'payment request ID',64);
  if(!/^[a-z0-9-]{12,64}$/i.test(key)) fail('Invalid payment request ID.');
  const method=body.method;
  if(!['Cash','Bank transfer','Cheque'].includes(method)) fail('Choose a payment method.');
  const amountMinor=Money.toMinor(body.amount,{currencyDigits:bill.digits});
  if(!Number.isSafeInteger(amountMinor) || amountMinor<=0) fail('Enter a positive payment amount.');
  const payment={key, amountMinor, date:date(body.date,'payment date'),method,
    source:required(body.source,'cash or bank account'),reference:required(body.reference,'payment reference'),
    chequeDate:method==='Cheque'?date(body.chequeDate,'cheque date'):null};
  const saved=await bills.updateOne({...filter,'payments.key':{$ne:key},paidMinor:{$lte:bill.totalMinor-amountMinor}},
    {$inc:{paidMinor:amountMinor},$push:{payments:{...payment,by:actor(req.user),at:new Date()}}});
  const current=await bills.findOne(filter);
  if(!saved.modifiedCount){
    const previous=current?.payments.find(p=>p.key===key);
    if(!previous || String(previous.by.id)!==String(req.user._id || req.user.id) ||
      Object.keys(payment).some(k=>previous[k]!==payment[k])) fail('Payment conflicts with the current balance or an earlier receipt.',409);
  }
  return statement(current);
}
module.exports={list,record,pay,grants,statement};
