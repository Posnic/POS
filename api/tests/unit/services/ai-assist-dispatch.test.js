'use strict';
jest.mock('../../../src/services/ai-assist-physical-stock',()=>({fromChat:jest.fn()}));
jest.mock('../../../src/services/ai-assist-transfer',()=>({fromChat:jest.fn()}));
const registry=require('../../../src/services/ai-assist-action-registry');
const stock=require('../../../src/services/ai-assist-physical-stock');
const transfer=require('../../../src/services/ai-assist-transfer');
const entries=registry.manifest();
function fixture(entry){
 const req={body:{conversation_id:'thread'}};
 const command='Apply 10% discount to all items';
 const preferences={};
 const question='my latest sale';
 const op={kind:entry.catalogKind||'customer'};
 const ctx={req,preferences,question,command,review:{field:'return',goods:'one pen'},
 catalog:{parse:jest.fn(()=>op),propose:jest.fn(),reviewDiscount:jest.fn()},
 receipts:{propose:jest.fn()},invoicePayments:{proposal:jest.fn()},expenses:{propose:jest.fn()},
 cashSales:{parse:jest.fn(()=>[op]),propose:jest.fn()},
 requirePurchaseAccess:jest.fn(),dashboardController:{ensureContext:jest.fn(()=>req)},
 inventoryChat:{supplierOrder:jest.fn(()=>op),startSupplierOrder:jest.fn()},
 platform:{saveMessage:jest.fn(()=>'thread')}};
 const calls={
 physical_stock:[stock.fromChat.mockReset(),req,command,preferences],
 stock_transfer:[transfer.fromChat.mockReset(),req,command],
 invoice_payment:[ctx.invoicePayments.proposal,req,command,question],
 expense_create:[ctx.expenses.propose,req,question,preferences,command],
 cash_sale:[ctx.cashSales.propose,req,question,[op]],
 receipt_review:[ctx.receipts.propose,req,question,{field:'return',goods:'one pen',mine:true,fromModel:true},preferences],
 supplier_order:[ctx.inventoryChat.startSupplierOrder,req,op,preferences],
 discount_items:[ctx.catalog.reviewDiscount,req,10,'thread'],
 };
 const catalog=[ctx.catalog.propose,req,question,op];
 const [submit,...args]=calls[entry.name]||catalog;
 return {ctx,submit,args,services:[...Object.values(calls),catalog].map(c=>c[0])};
}
describe.each(entries)('$name',entry=>{
 const name=entry.name;
 test('dispatches once to the designated service',async()=>{
 const {ctx,submit,args,services}=fixture(entry);
 const reply={intent:name,answer:'Review required'};
 submit.mockResolvedValue(reply);
 expect(await registry.dispatch(name,[name],ctx)).toBe(reply);
 expect(submit).toHaveBeenCalledWith(...args);
 expect(services.flatMap(fn=>fn.mock.calls)).toHaveLength(1);
 });
 test('withheld action has no effects',async()=>{
 const {ctx,services}=fixture(entry);
 expect(await registry.dispatch(name,entries.map(e=>e.name).filter(n=>n!==name),ctx)).toBeNull();
 expect(services.flatMap(fn=>fn.mock.calls)).toHaveLength(0);
 expect(ctx.platform.saveMessage).not.toHaveBeenCalled();
 });
 test('propagates failure without retry',async()=>{
 const {ctx,submit}=fixture(entry);
 const error=new Error('POS unavailable');
 submit.mockRejectedValue(error);
 await expect(registry.dispatch(name,[name],ctx)).rejects.toBe(error);
 expect(submit).toHaveBeenCalledTimes(1);
 });
 test('rejects incomplete replies',async()=>{
 const {ctx,submit}=fixture(entry);
 submit.mockResolvedValue({intent:name,answer:' ',presentation:{version:2,rows:[]}});
 await expect(registry.dispatch(name,[name],ctx)).rejects.toMatchObject({statusCode:502});
 expect(submit).toHaveBeenCalledTimes(1);
 });
});
test('manifest is isolated from live bindings and provider tools',()=>{
 const copy=registry.manifest();
 copy[0].components.length=0;
 copy[0].outputSchema.required.length=0;
 expect(registry.manifest()).toEqual(entries);
 for(const tool of Object.values(registry.tools()).flat())expect(tool.toolSpec).not.toHaveProperty('executionHandler');
});
test('unregistered names, mismatched operations and incomplete access are refused',async()=>{
 expect(registry.available()).toEqual([]);
 expect(await registry.dispatch('unknown',['unknown'],{})).toBeNull();
 const {ctx,submit}=fixture(entries[0]);
 ctx.catalog.parse.mockReturnValue({kind:'category'});
 expect(await registry.dispatch(entries[0].name,[entries[0].name],ctx)).toBeNull();
 expect(submit).not.toHaveBeenCalled();
});