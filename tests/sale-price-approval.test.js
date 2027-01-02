'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
test('sale-only price approval reaches checkout without requiring a discount', () => {
  const PosnicPro = { sales: { lineEdit: { _priceApprovalToken: 'signed-price-approval' }, _manualDiscountOn: () => false } };
  const start = source.indexOf('PosnicPro.sales.guardDiscountApproval = function');
  const end = source.indexOf('/*********** START - ADD NEW SALES', start);
  vm.runInNewContext(source.slice(start, end), { PosnicPro });
  const params = { data: JSON.stringify({ items: [{ sale_inline_item_price: 70 }] }) };
  let proceeded = false;
  PosnicPro.sales.guardDiscountApproval(params, () => { proceeded = true; });
  assert.equal(proceeded, true);
  assert.equal(JSON.parse(params.data).price_override_approval_token, 'signed-price-approval');
  assert.equal(JSON.parse(params.data).items[0].sale_inline_item_price, 70);
});

test('catalogue savings reach tender, but an incremental line or bill discount needs approval',()=>{
 const PosnicPro={sales:{lineEdit:{},SaleTableLineItems:{sku:{addSalesLineItemDiscountPercentage:10}}},posCan:()=>false,i18n:{t:(_,s)=>s}};
 let approved=0,prompted=0;
 PosnicPro.requireManagerApproval=(action)=>{assert.equal(action,'discount_apply');prompted++};
 vm.runInNewContext(source.slice(source.indexOf('PosnicPro.sales._num ='),source.indexOf('/*********** START - ADD NEW SALES')),{PosnicPro});
 const run=(pct,extra=0)=>PosnicPro.sales.guardDiscountApproval({data:JSON.stringify({items:[{item_id:'sku',item_price_total:1000,item_quantity:2,item_discount_percentage:pct}],extra_discount:extra})},()=>approved++);
 run(10);run(15);run(10,20);
 assert.equal(approved,1);
 assert.equal(prompted,2);
});
