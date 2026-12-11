'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');

// Execute the production report pipelines against MongoDB, including duplicate
// tax amounts on different lines/invoices (the old grouping silently lost them).
test('GST preparation sums every line, separates eligible input GST and scopes branches', async () => {
  const binary = path.resolve(__dirname, '../../mongodb/bin/mongod.exe');
  const server = await MongoMemoryServer.create({binary: fs.existsSync(binary) ? {systemBinary: binary} : {}});
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('gst_preparation');
    const branch = new ObjectId(), license = new ObjectId();
    const scope = {branch_id: branch, license, date: new Date('2026-12-10'), gst: 'enable'};
    const line = {total_amount: 118, tax: 18, igst_tax: 0, cgst_tax: 9, sgst_tax: 9};
    await db.collection('sales').insertOne({...scope, sales_id:'S1', items_subtotal:200, items:[line, line]});
    const purchase = {...scope, receiving_status:'Received', supplier_gst_type:'regular', supplier_state:'Goa', items:[line]};
    await db.collection('receivings').insertMany([
      {...purchase, receiving_id:'P1', supplier_invoice_number:'0007/HK-2026', items:[line,line]},
      {...purchase, receiving_id:'P2'},
      {...purchase, receiving_id:'P3', itc_eligible:false},
      {...purchase, receiving_id:'P4', branch_id:new ObjectId()},
      {...purchase, receiving_id:'P5', receiving_status:'Ordered'},
      {...purchase, receiving_id:'P6', del_status:1},
      {...purchase, supplier_gst_type:'consumer', supplier_state:'Maharashtra', branch_id:new ObjectId()},
    ]);
    const source = fs.readFileSync(path.join(__dirname,'../src/repositories/sale.repository.js'),'utf8');
    const start = source.indexOf('  async gstThreeReportPage(');
    const end = source.indexOf('\n  /*', start);
    const method = source.slice(start,end).trim();
    const repo = new Function('currentConnection','mongoose','ObjectId', 'return ({'+method+'});')(() => db,{connection:{}},ObjectId);
    const result = await repo.gstThreeReportPage({starting_date:'2026-12-01',ending_date:'2026-12-31',branch_id:branch.toHexString(),license:license.toHexString(),branch_state:'Goa'});
    assert.equal(result.status,true, result.message);
    assert.equal(result.data.sub_amount,200);
    assert.equal(result.data.cgst,18);
    assert.equal(result.data.sgst,18);
    assert.equal(result.data.purchasetax_cgst,27);
    assert.equal(result.data.purchasetax_sgst,27);
    assert.equal(result.data.purchase_interstatedata,0);
    assert.equal(result.data.intra_state_purchase,0);
    const ps = source.indexOf('  async taxPayablePage(');
    const pe = source.indexOf('\n  /*', ps);
    const payable = new Function('currentConnection','mongoose','ObjectId','require','return ({'+source.slice(ps,pe).trim()+'});')(() => db,{connection:{}},ObjectId,() => require('../src/utils/tax-netting'));
    const totals = await payable.taxPayablePage({starting_date:'2026-12-01',ending_date:'2026-12-31',branch_id:branch.toHexString(),license:license.toHexString()});
    assert.equal(totals.status,true,totals.message);
    assert.equal(totals.data.months[0].input.cgst,27);
    assert.equal(totals.data.months[0].output.cgst,18);

    const controllerSource = fs.readFileSync(path.join(__dirname,'../src/controllers/receivings.controller.js'),'utf8');
    const cs = controllerSource.indexOf('  async gstTwoReportTable(');
    const ce = controllerSource.indexOf('\n  /**', cs);
    const controller = new Function('currentConnection','mongoose','ObjectId', 'return ({'+controllerSource.slice(cs,ce).trim()+'});')(() => db,{connection:{}},ObjectId);
    controller.checkPermission = () => true;
    controller.success = (_res,data) => data;
    controller.error = (_res,message) => {throw new Error(message);};
    const purchases = await controller.gstTwoReportTable({session:{branch_id:branch.toHexString()},user:{license:license.toHexString()},query:{starting_date:'2026-12-01',ending_date:'2026-12-31'}},{status: () => ({json: payload => payload.data})});
    const invoice = purchases.sales_data.find(row => row.item_receiving_id === 'P1');
    assert.equal(invoice.supplier_invoice_number,'0007/HK-2026');
    assert.equal(invoice.item_total,236);
    assert.equal(invoice.item_subtotal,200);
    assert.equal(invoice.item_cgst_tax,18);
    assert.equal(purchases.sales_data.find(row => row.item_receiving_id === 'P3').itc_eligible,false);
    assert.equal(purchases.sales_data.some(row => ['P4','P5','P6'].includes(row.item_receiving_id)),false);

  } finally {await client.close(); await server.stop();}
});
