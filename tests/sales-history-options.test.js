const { describe, it: test, before: beforeAll, after: afterAll } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('../api/node_modules/mongodb-memory-server');
const { MongoClient, ObjectId } = require('../api/node_modules/mongodb');
const pipeline = require('../api/src/helpers/sales-history-options');

describe('recorded history filter choices', () => {
  let server, client, sales;
  const branchId = new ObjectId(), licenseId = new ObjectId();
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    client = await MongoClient.connect(server.getUri());
    sales = client.db('choices').collection('sales');
    await sales.insertMany([
      { license: licenseId, branch_id: branchId, kitchen_actor: { name: 'Jack' }, created_by: 'Cashier', client: { device_id: 'tablet-1', device_model: 'Kitchen tablet' } },
      { license: licenseId, branch_id: branchId, kitchen_actor: { name: '' }, client: { staff_name: 'Asha', device_id: 'tablet-1', device_model: 'Kitchen tablet' } },
      { license: new ObjectId(), branch_id: branchId, created_by: 'Other tenant' },
      { license: licenseId, branch_id: new ObjectId(), created_by: 'Other branch' },
      ...Array.from({length:12}, (_,i)=>({license:licenseId,branch_id:branchId,created_by:'Staff '+i})),
    ]);
  });
  afterAll(async () => { if (client) await client.close(); if (server) await server.stop(); });
  test('item filter finds discounted receipts across both sale formats in the selected shop', async () => {
    const item = new ObjectId(), other = new ObjectId();
    await sales.insertMany([
      {license:licenseId, branch_id:branchId, items:[{item_id:String(item),item_name:'Tea'}],discount:'5'},
      {license:licenseId, branch_id:branchId, items:[{item, name:'Tea',item_discount:2}]},
      {license:licenseId, branch_id:branchId, items:[{item, name:'Tea'}]},
      {license:licenseId, branch_id:other, items:[{item:other,name:'Tea'}],discount:5}
    ]);
    assert.deepEqual(await options('item','Tea'),[{value:String(item),label:'Tea'}]);
    const clauses = require('../api/src/helpers/sales-list-criteria')({itemLookup:String(item),discounted:'true'},{});
    assert.equal(await sales.countDocuments({license:licenseId,branch_id:branchId,$and:clauses}),2);
  });
  const options = (field, query='') => sales.aggregate(pipeline({branchId,licenseId,field,query})).toArray();
  test('initial choices are capped, tenant scoped and use original order taker', async () => {
    const rows = await options('staff');
    assert.equal(rows.length,10);
    assert.ok(rows.some(r=>r.value==='Asha'));assert.ok(rows.some(r=>r.value==='Jack'));
    assert.deepEqual(await options('staff','Cashier'),[]);
    assert.deepEqual(await options('staff','Other'),[]);
  });
  test('device search uses model or ID and deduplicates records', async () => {
    assert.deepEqual(await options('device','kitchen'),[{label:'Kitchen tablet',value:'tablet-1'}]);
    assert.equal((await options('device','tablet-1')).length,1);
    assert.deepEqual(await options('device','.*'),[]);
  });
  test('seller suggestions preserve separate identities for namesakes and legacy creator IDs', async () => {
    const first = new ObjectId(), second = new ObjectId();
    await sales.insertMany([
      { license: licenseId, branch_id: branchId, user_id: first, user_name: 'Ravi' },
      { license: licenseId, branch_id: branchId, user_id: '', user_name: 'Importer', created_by_id: second, created_by: 'Ravi' },
      { license: licenseId, branch_id: branchId, user_name: 'Ravi' },
      { license: licenseId, branch_id: new ObjectId(), user_id: new ObjectId(), user_name: 'Ravi' },
    ]);
    assert.deepEqual(await options('seller','Ravi'), [first,second].map(id => ({value:String(id),label:'Ravi'})));
  });
  test('invalid field, query objects and branch IDs are rejected', () => {
    for (const extra of [{field:'password'}, {query:{$ne:''}}, {branchId:'invalid'}])
      assert.throws(()=>pipeline({branchId,licenseId,field:'staff',...extra}));
  });
});

test('discount and exact item history apply branch-scoped filters for both ID representations', () => {
 const criteria = require('../api/src/helpers/sales-list-criteria');
 const id = '123456789012345678901234';
 const filters = criteria({ itemLookup:id, discounted:'true' }, {});
 assert.equal(filters.length,2);
 assert.deepEqual(filters[0].$or[0]['items.item_id'].$in.map(String),[id,id]);
 assert.throws(()=>criteria({itemLookup:{$ne:null}},{}));
 const options = require('../api/src/helpers/sales-history-options')({branchId:id,licenseId:id,field:'item',query:'Tea'});
 assert.equal(String(options[0].$match.branch_id),id);
 assert.equal(options[1].$unwind,'$items');
});
