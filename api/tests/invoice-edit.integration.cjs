'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Repository = require('../src/repositories/invoice.repository');

test('calendar days, branch midnight and competing invoice editors', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('invoice_edit');
  t.mock.method(Base, 'getDb', async () => db);
  t.mock.method(Base.prototype, 'initializeDB', async () => db);
  t.mock.method(Base.prototype, 'getCollection', async name => db.collection(name));
  const branch_id = new ObjectId(), license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userName: 'test', invoiceSummary: true };
  const repo = new Repository();
  const docs = db.collection('invoices');
  const branch = { _id: branch_id, license, time_zone: 'America/Los_Angeles', invoice_due_days: 0 };
  await db.collection('branches').insertOne(branch);
  const due_date = new Date('2028-03-12');
  const owed = { branch_id, license, status: 'unpaid', total: 80, balance: 80, due_date };
  const now = new Date('2028-03-13T06:59:59.999Z');
  assert.equal(Repository.isOverdue(owed, new Date('2028-03-12T23:00:00Z')), false);
  await docs.insertOne(owed);
  const clock = t.mock.method(Date, 'now', () => now.getTime());
  for (const expected of [false,true]) {
    const summary = await repo.summary(ctx);
    assert.equal(summary.data.overdue_total, expected ? 80 : 0);
    assert.equal((await repo.listInvoices({status:'overdue'},ctx)).data.length, Number(expected));
    assert.equal((await repo.getInvoice(String(owed._id),ctx)).data.is_overdue,expected);
    now.setTime(now.getTime()+1);
  }
  clock.mock.restore();
  const items = [{item_id:new ObjectId(),item_name:'Tea',qty:2,unit_price:40}];
  const created = await repo.upsertInvoice({items,notes:'Original',due_date:'2028-02-29'},'',ctx);
  assert.equal(created.status,true,created.message);
  const id = created.data.id;
  const read = async () => (await repo.getInvoice(id,ctx)).data;
  const original = await read();
  const patch = {reviewedAt:original.updated_date.toISOString(),due_date:'2028-03-12',reference:'PO-10',terms:'Net 10',notes:'Door 2',
    customer_email:' ops@example.test ',customer_phone:'+91 000 000 0000',customer_address:'Door 2',
    customer_id:String(new ObjectId()),customer_name:'Different account'};
  for(const invalid of [{customer_email:'missing-at'},{customer_email:'a@b,other@b'},
    {customer_phone:'no digits'},{customer_address:'x'.repeat(301)},{customer_email:{}}]){
    assert.equal((await repo.editDetails(id,{...patch,...invalid},ctx)).code,422);
  }
  assert.deepEqual(await read(),original);
  for (const invalid of ['2027-02-29','2028-04-31','2028-03-01T00:00:00Z','bad'])
    assert.equal((await repo.editDetails(id,{...patch,due_date:invalid},ctx)).status,false);
  assert.equal((await repo.editDetails(id,patch,{...ctx,branchId:new ObjectId()})).status,false);
  const results = await Promise.all(['A','B'].map(notes=>repo.editDetails(id,{...patch,notes},ctx)));
  assert.equal(results.filter(r=>r.status).length,1);
  const saved = await read();
  assert.equal(saved.customer_email,'ops@example.test');
  assert.equal(saved.customer_id,original.customer_id);
  assert.equal(saved.customer_name,original.customer_name);
  assert.deepEqual(saved.items,original.items);
  assert.equal(saved.total,80);
  assert.equal(saved.due_date.toISOString().slice(0,10),'2028-03-12');
  assert.equal((await repo.upsertInvoice({items,reviewedAt:patch.reviewedAt},id,ctx)).status,false);
  assert.equal((await repo.editDetails(id,patch,ctx)).status,false);
  assert.equal((await repo.editDetails(id,{...patch,notes:saved.notes},ctx)).status,true);
  assert.deepEqual(await read(),saved);
  const draft = await repo.upsertInvoice({
    items:[{...items[0],tax_type:'exclusive',tax_value:10,discount:{type:'amount',value:10}}],
    discount:{type:'percent',value:10},charges:[{name:'Delivery',type:'percent',value:5}],
  },'',ctx);
  const key = draft.data.id;
  const current = async () => (await repo.getInvoice(key,ctx)).data;
  const first = await current();
  const line = {qty:3,description:'  Tea box  ',unit_price:1,discount:null,item_id:new ObjectId()};
  const request = {lines:[line],reviewedAt:first.updated_date.toISOString(),confirm:null};
  const edit = (patch={},scope={}) => repo.editLines(key,{...request,...patch},{...ctx,allowLines:()=>true,...scope});
  for (const qty of [0,-1,0.0001,1e22,null,'2',NaN,Infinity])
    assert.equal((await edit({lines:[{...line,qty}]})).code,422);
  assert.equal((await edit({}, {allowLines:()=>false})).code,403);
  assert.equal((await edit({}, {branchId:new ObjectId()})).code,409);
  assert.equal((await edit({}, {invoiceVisibility:{demo:true}})).code,409);
  for (const field of ['tax_total','total']) {
    await docs.updateOne({_id:first._id},{$inc:{[field]:1}});
    assert.equal((await edit()).code,412);
    assert.equal((await current())[field],first[field]+1);
    await docs.updateOne({_id:first._id},{$set:{[field]:first[field]}});
  }
  const product = String(new ObjectId());
  const addition = {product,qty:2,description:'New',unit_price:1,discount:{type:'amount',value:1}};
  const replacement = {lines:[{remove:true},addition]};
  assert.equal((await edit({lines:[{remove:true}]})).code,422);
  assert.equal((await edit({lines:[line,addition,addition]})).code,422);
  assert.equal((await edit({lines:[line,{...addition,product:String(items[0].item_id)}]})).code,422);
  assert.equal((await edit(replacement,{priceAdditions:async()=>null})).code,424);
  const scope = {priceAdditions:async()=>[{item_id:product,item_name:'Coffee',qty:2,unit_price:30}]};
  const quote = (await edit(replacement,scope)).preview;
  assert.equal(quote.lines.length,1);
  assert.equal(quote.lines[0].name,'Coffee');
  assert.equal(quote.lines[0].total,60);
  assert.equal(quote.total,56.7);
  assert.equal((await edit({...replacement,confirm:quote.revision},{priceAdditions:async()=>[
    {item_id:product,item_name:'Coffee',qty:2,unit_price:31},
  ]})).code,428);
  assert.deepEqual(await current(),first);
  const fee = {name:'Freight',sign:1,type:'percent',value:10,computed:999};
  const deduction = {name:'Rebate',sign:-1,type:'amount',value:1};
  const adjustment = {adjustments:[fee,deduction]};
  const enabled = {editCharges:true,editDiscounts:true};
  assert.equal((await edit(adjustment)).code,403);
  assert.equal((await edit(adjustment,{editCharges:true})).code,403);
  for(const change of [{name:'  '},{name:'x'.repeat(61)},{sign:0},{value:0},{value:1.234},{value:101},{type:'fixed'}]){
    assert.equal((await edit({adjustments:[{...fee,...change}]},enabled)).code,422);
  }
  assert.equal((await edit({adjustments:Array(21).fill(fee)},enabled)).code,422);
  assert.equal((await edit({adjustments:[{...deduction,value:115},fee]},enabled)).code,422);
  const adjustedFees = (await edit(adjustment,enabled)).preview;
  assert.deepEqual(adjustedFees.charges,[{name:'Freight',amount:10.89},{name:'Rebate',amount:-1}]);
  assert.equal(adjustedFees.total,118.79);
  assert.equal((await edit({...adjustment,confirm:adjustedFees.revision})).code,403);
  assert.equal((await edit({adjustments:[],confirm:adjustedFees.revision},enabled)).code,409);
  assert.deepEqual(await current(),first);
  const custom = {name:'Setup',price:20,tax:'local',taxName:'Local tax',rate:10,mode:'exclusive'};
  const extra = {custom,qty:1,description:'Per order'};
  const editor = {editCustom:true,invoiceTaxes:async()=>[{id:'local',name:'Local tax',rate:10}]};
  const replace = {lines:[{remove:true},extra]};
  assert.equal((await edit(replace)).code,403);
  assert.equal((await edit(replace,{...editor,invoiceTaxes:async()=>[]})).code,409);
  for(const delta of [{name:' '},{price:0},{price:-1},{price:0.005},{mode:'unknown'}]){
    assert.equal((await edit({lines:[line,{...extra,custom:{...custom,...delta}}]},editor)).code,422);
  }
  assert.equal((await edit({lines:[{...line,custom}]},editor)).code,422);
  assert.equal((await edit({lines:[line,{...extra,product}]},editor)).code,422);
  const quoted = (await edit(replace,editor)).preview;
  assert.equal(quoted.lines[0].total,22);
  assert.equal(quoted.tax,2);
  assert.equal((await edit({...replace,confirm:quoted.revision},{...editor,invoiceTaxes:async()=>[
    {id:'local',name:'Local tax',rate:12},
  ]})).code,409);
  assert.deepEqual(await current(),first);
  const priceEdit = {lines:[{...line,price:45,lineDiscount:{type:'percent',value:10}}],
    invoiceDiscount:{type:'amount',value:5}};
  const rights = {editPrices:true,editDiscounts:true,checkPrices:async()=>true};
  assert.equal((await edit(priceEdit)).code,403);
  assert.equal((await edit(priceEdit,{...rights,editDiscounts:false})).code,403);
  assert.equal((await edit(priceEdit,{...rights,checkPrices:async()=>false})).code,406);
  for (const price of [0,-1,1.234,1000001,'30',null]) {
    assert.equal((await edit({lines:[{...line,price}]},rights)).code,422);
  }
  for (const lineDiscount of [{type:'amount',value:121},{type:'percent',value:101},{type:'percent',value:-2}]) {
    assert.equal((await edit({lines:[{...line,lineDiscount}]},rights)).code,422);
  }
  const reviewed = await edit(priceEdit,rights);
  assert.equal(reviewed.preview.lines[0].price,45);
  assert.equal(reviewed.preview.lines[0].discount,13.5);
  assert.equal(reviewed.preview.discount,5);
  assert.equal((await edit({...priceEdit,confirm:reviewed.preview.revision},{...rights,editPrices:false})).code,403);
  assert.deepEqual(await current(),first);
  const {preview} = await edit();
  assert.equal(preview.tax,11);
  assert.equal(preview.discount,12.1);
  assert.equal(preview.total,114.35);
  const confirm = preview.revision;
  assert.equal((await edit({confirm,lines:[{...line,qty:4}]})).code,409);
  assert.equal((await edit({confirm},{allowLines:()=>false})).code,403);
  assert.deepEqual(await current(),first);
  const competing = {lines:[{...line,qty:5}]};
  const alternate = (await edit(competing)).preview.revision;
  const writes = await Promise.all([edit({confirm}),edit({...competing,confirm:alternate})]);
  assert.equal(writes.filter(result=>result.status).length,1);
  const changed = await current();
  assert.equal(changed.items[0].qty,writes[0].status?3:5);
  assert.equal(changed.items[0].description,'Tea box');
  assert.equal(changed.items[0].unit_price,40);
  assert.deepEqual(changed.items[0].item_id,items[0].item_id);
  assert.equal(changed.items[0].discount.computed,10);
  assert.equal(changed.total,changed.balance);
  assert.equal((await edit({confirm})).status,writes[0].status);
  assert.deepEqual(await current(),changed);
  const footer = {layout:['billto','items','charges','custom','terms','payment','notes'],
    custom_blocks:[{title:'Delivery',text:'Before noon'}]};
  const second = await repo.upsertInvoice({items,...footer},'',ctx);
  const secondId = second.data.id;
  const reread = async () => (await repo.getInvoice(secondId,ctx)).data;
  const adjusted = {reviewedAt:(await reread()).updated_date.toISOString(),lines:[{...line,price:45}],confirm:null};
  const operator = {...ctx,...rights,allowLines:()=>true};
  adjusted.confirm = (await repo.editLines(secondId,adjusted,operator)).preview.revision;
  assert.equal((await repo.editLines(secondId,adjusted,operator)).status,true);
  const prior = await reread();
  assert.equal(prior.items[0].counter_price_override,true);
  const classic = {items:[{...items[0],unit_price:45}],reviewedAt:prior.updated_date.toISOString(),notes:'Classic'};
  assert.equal((await repo.upsertInvoice(classic,secondId,ctx)).status,true);
  const again = await reread();
  assert.equal(again.items[0].counter_price_override,true);
  assert.equal(again.notes,'Classic');
  assert.deepEqual(again.layout,footer.layout);
  assert.deepEqual(again.custom_blocks,footer.custom_blocks);
  const other = {items:[{...items[0],unit_price:1,counter_price_override:true}],reviewedAt:again.updated_date.toISOString()};
  assert.equal((await repo.upsertInvoice(other,secondId,ctx)).status,true);
  assert.equal((await reread()).items[0].counter_price_override,undefined);
  const mixed = await repo.upsertInvoice({
    items:[...items,{kind:'custom',item_name:'Wrap',unit_price:10,qty:1}],
    discount:{type:'percent',value:10},charges:[{name:'Freight',type:'amount',value:5}],
  },'',ctx);
  const getMixed = async () => (await repo.getInvoice(mixed.data.id,ctx)).data;
  const initial = await getMixed();
  const account = new ObjectId();
  const buyerChange = {buyerId:String(account),reviewedAt:initial.updated_date.toISOString(),confirm:null};
  let price = 30;
  const buyerContext = {...operator,
    resolveBuyer:async()=>({customer_id:account,customer_name:'Corner',customer_phone:'',customer_email:'',
      customer_address:'',customer_gstin:''}),
    priceAdditions:async(rows,customer)=>{
      assert.equal(rows.length,1);
      assert.equal(String(customer),String(account));
      return [{...items[0],unit_price:price}];
    },
    creditAllowed:async()=>true};
  const reprice = (body={},overrides={})=>repo.editLines(mixed.data.id,{...buyerChange,...body},{...buyerContext,...overrides});
  assert.equal((await reprice({},{allowLines:()=>false})).code,403);
  const proposedBuyer = (await reprice()).preview;
  assert.equal(proposedBuyer.total,68);
  assert.equal(proposedBuyer.lines[1].name,'Wrap');
  const accept = {confirm:proposedBuyer.revision};
  price=35;
  assert.equal((await reprice(accept)).code,428);
  assert.deepEqual(await getMixed(),initial);
  price=30;
  assert.equal((await reprice(accept)).status,true);
  assert.equal((await getMixed()).balance,68);
  assert.equal((await reprice(accept)).status,true);
  assert.equal((await reprice({...accept,buyerId:String(new ObjectId())})).code,409);
  for(const update of [{issue_pending:new ObjectId()},{issue_pending:null,status:'unpaid',sale_id:new ObjectId()}]){
    await docs.updateOne({_id:changed._id},{$set:update});
    assert.equal((await edit({reviewedAt:changed.updated_date.toISOString()})).code,409);
    await docs.updateOne({_id:saved._id},{$set:update});
    assert.equal((await repo.editDetails(id,{...patch,reviewedAt:saved.updated_date.toISOString()},ctx)).status,false);
  }
});
