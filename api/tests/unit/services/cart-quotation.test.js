'use strict';

const {ObjectId} = require('mongodb');
const {prepare,identity} = require('../../../src/services/cart-quotation');

const itemId = String(new ObjectId());
const line = {itemId, name:'Cakes', quantity:2, unitPrice:50, discountAmount:5,
  taxRate:10, taxType:'exclusive', taxAmount:9, total:99};
const inputs = [{item_id:itemId}];
const buyer = {name:'Sample', phone:'123'};
const pricing = {items:[line],tax:9,header:{salesExtraDiscount:4,salesTotalForDoc:95}};
const build = (overrides={},cart={},rows=inputs,policy={}) =>
  prepare({...pricing,...overrides},buyer,rows,policy,cart);

test('uses server prices, tax, per-unit discount and verified buyer, ignoring submitted money',()=>{
  const result=build({}, {total:1,customer_name:'Other',items:[{unit_price:0}]});
  expect(result.total).toBe(95);
  expect(result.data.customer_name).toBe('Sample');
  expect(result.data.items[0]).toMatchObject({unit_price:50,discount:{type:'amount',value:10},tax_value:10});
  expect(result.data.discount.value).toBe(4);
  expect(build({items:[{...line,discountAmount:0,discountPercent:10}]}).revision).not.toBe(result.revision);
  expect(build({items:[{...line,total:98}]}).issue).toBe('amount');
  expect(build({tax:8}).issue).toBe('amount');
  expect(build({header:{salesTotalForDoc:96,salesExtraDiscount:4}}).issue).toBe('amount');
});

test('document snapshot uses current tax registration, with legacy fallback',()=>{
  const snapshot = buyer => prepare(pricing,buyer,inputs,{},{}).data.customer_gstin;
  expect(snapshot({gst_number:'current',gstin:'prior'})).toBe('current');
  expect(snapshot({gstin:'prior'})).toBe('prior');
});

test('charges and rounding reconcile before saving',()=>{
  const header={salesTotalForDoc:100,roundOffForDoc:-0.25};
  const result=build({header},{charges:[{name:'Delivery',amount:1.25}]});
  expect(result.total).toBe(100);
  expect(result.data.charges.map(c=>c.sign)).toEqual([1,-1]);
});

test('do not silently discard unsupported terms or bypass discount approvals',()=>{
  for(const cart of [{redeem_points:1},{coupon_code:'TEST'},{tip_amount:1}])
    expect(build({},cart).issue).toBe('sale');
  expect(build({},{create_customer_on_save:true}).issue).toBe('customer');
  expect(build({},{charges:[{taxed:true}]}).issue).toBe('tax');
  expect(build({}, {}, [{item_id:itemId,item_unit:'Box'}]).issue).toBe('unit');
  expect(build({}, {},inputs,{needsApproval:true}).issue).toBe('approval');
});

test('recovery identity belongs to exactly one scoped attempt and price revision',()=>{
  const scope={licenseId:new ObjectId(),branchId:new ObjectId(),userId:new ObjectId()};
  const body={key:require('crypto').randomUUID(),revision:build().revision};
  const id=String(identity(scope,body));
  expect(String(identity(scope,body,true))).not.toBe(id);
  expect(String(identity(scope,body,true))).toBe(String(identity(scope,{...body,checkOnly:true},true)));
  expect(String(identity(scope,{...body,checkOnly:true}))).toBe(id);
  for(const key of Object.keys(scope))expect(String(identity({...scope,[key]:new ObjectId()},body))).not.toBe(id);
  expect(String(identity(scope,{...body,revision:'a'.repeat(64)}))).not.toBe(id);
  expect(identity(scope,{...body,key:'bad'})).toBeNull();
});
