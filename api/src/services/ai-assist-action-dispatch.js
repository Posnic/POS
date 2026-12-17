'use strict';

// Only server code can register executors. Commands are validated by the planner
// and parsed a second time by the existing POS domain before a review is created.
const policies = {
  coupon_retire: ['Promotions','Review expired codes at the selected outlet','Coupon review'],
  quantity_coupon: ['Promotions','Validate quantities and the free quantity or percentage','Coupon review'],
  seasonal_coupon: ['Promotions','Validate the promotion window in outlet time','Coupon review'],
  customer_coupon: ['Promotions','Resolve the requested customer and coupon terms','Coupon review'],
  loyalty_program: ['Loyalty','Review programme settings before enabling rewards','Programme review'],
  customer_group: ['Customers','Resolve the customer group name','Group review'],
  group_pricing: ['Pricing','Check the customer group and price adjustment','Price review'],
  customer_contact: ['Customers','Match a single customer and the requested contact change','Contact review'],
  add_customer: ['Customers','Require the name and phone and check for an existing customer','Customer review'],
  discount_items: ['Pricing','Validate the percentage and preview affected items','Discount review'],
  create_variants: ['Products','Resolve the parent product and variant names','Variant review'],
  categorise_products: ['Products','Validate destination category and affected products','Category review'],
  assign_barcodes: ['Products','Select eligible items missing barcodes','Barcode review'],
  create_category: ['Products','Validate the category name for this outlet','Category review'],
  category_prices: ['Pricing','Check category, rate and affected prices','Price review'],
  restore_product: ['Products','Verify the withdrawn product and outlet availability','Product review'],
  withdraw_product: ['Products','Resolve the product and review affected bundles','Product review'],
  define_bundle: ['Products','Resolve components and quantities','Bundle review'],
  physical_stock: ['Inventory','Resolve tracked goods and check current balance','Stock count review'],
  stock_transfer: ['Inventory','Resolve both outlets, goods and quantities','Transfer review'],
  branch_share: ['Products','Check source item and destination outlet','Outlet sharing review'],
  supplier_order: ['Purchasing','Resolve the supplier before collecting lines','Supplier selection'],
  expense_create: ['Cash Book','Validate the expense category and amount','Expense review'],
  invoice_payment: ['Payments','Check invoice, unpaid balance and tender','Payment review'],
  cash_sale: ['Sales','Resolve item, quantity, cash tender and checkout availability','Sale draft'],
  receipt_review: ['Sales','Check receipt identity, status and remaining return quantities','Receipt editor or return review'],
};

async function catalogReview({catalog,req,question,command},kind){
  const operation=catalog.parse(command);
  if(!operation || operation.kind!==kind || (kind==='customer' && operation.incomplete)) return null;
  return catalog.propose(req,question,operation);
}
const handlers = {
  add_customer: ctx=>catalogReview(ctx,'customer'),
  physical_stock: ({req,command,preferences})=>require('./ai-assist-physical-stock').fromChat(req,command,preferences),
  stock_transfer: ({req,command})=>require('./ai-assist-transfer').fromChat(req,command),
  invoice_payment: ({req,command,question,invoicePayments})=>invoicePayments.proposal(req,command,question),
  expense_create: ({req,command,question,preferences,expenses})=>expenses.propose(req,question,preferences,command),
  cash_sale: ({req,question,command,cashSales})=>{
    const lines=cashSales.parse(command);
    return lines ? cashSales.propose(req,question,lines) : null;
  },
  receipt_review: ({req,question,review,receipts,preferences})=>{
    if(!['editor','return'].includes(review?.field))return null;
    const ref={field:review.field,...(review.id ? {id:review.id}:{})};
    if(ref.field==='return'){
      ref.fromModel=true;
      if(typeof review.goods==='string')ref.goods=review.goods;
      if(!ref.id && /\bmy (?:last|latest|previous|most recent)\b/i.test(question))ref.mine=true;
    }
    return receipts.propose(req,question,ref,preferences);
  },
  supplier_order: async ({req,question,command,preferences,requirePurchaseAccess,inventoryChat,dashboardController,platform})=>{
    await requirePurchaseAccess(req,preferences);
    const supplier=inventoryChat.supplierOrder(command);
    if(!supplier||supplier.lines)return null;
    const data=await inventoryChat.startSupplierOrder(await dashboardController.ensureContext(req),supplier,preferences);
    data.conversation_id=await platform.saveMessage(req,req.body.conversation_id,'user',{question});
    await platform.saveMessage(req,data.conversation_id,'assistant',data);
    return data;
  },
  discount_items: async ({req,question,command,catalog,platform})=>{
    const rate=/^Apply (\d+(?:\.\d+)?)% discount to all items$/.exec(command);
    if(!rate)return null;
    const chat=await platform.saveMessage(req,req.body.conversation_id,'user',{question});
    const data=await catalog.reviewDiscount(req,Number(rate[1]),chat);
    await platform.saveMessage(req,chat,'assistant',data);
    return data;
  }
};

const outputSchema={
  type:'object',required:['intent'],
  properties:{intent:{type:'string',pattern:'\\S'}},
  anyOf:[
    ...['answer','summary'].map(key=>({required:[key],properties:{[key]:{type:'string',pattern:'\\S'}}})),
    {required:['presentation'],properties:{presentation:{type:'object',required:['version','rows'],properties:{version:{const:1},rows:{type:'array'}}}}}
  ]
};

function verifyReply(data){
  return typeof data?.intent==='string' && !!data.intent.trim() &&
    ([data.answer,data.summary].some(value=>typeof value==='string' && value.trim()) ||
     (data.presentation?.version===1 && Array.isArray(data.presentation.rows)));
}

function bind(entry){
  const name=entry.tool.toolSpec.name;
  const kind=entry.catalogKind;
  const execute=kind ? ctx=>catalogReview(ctx,kind) : handlers[name];
  if(!Object.hasOwn(policies,name)||typeof execute!=='function')
    throw new Error('Missing action contract for '+name);
  const [category,validation,component]=policies[name];
  const routine=name==='add_customer';
  const collect=name==='supplier_order';
  const contract={
    category,outputSchema,operations:[collect?'collect order details':'prepare review'],
    subscription:'Cloud',tenantScope:'Signed-in company',
    outletScope:['stock_transfer','branch_share'].includes(name)?'Authorised source and destination':'Current outlet',
    risk:['invoice_payment','expense_create','cash_sale','receipt_review','stock_transfer','physical_stock','discount_items','category_prices'].includes(name)?'high':routine?'routine':'standard',
    access:'write workflow',
    approval:collect?'No order created at this step':routine?'Operator mode and POS routine approval policy':'Review in POS before committing',
    validation:[validation],executionHandler:kind?'catalogReview.'+kind:name,
    verificationHandler:'verifyReply',
    idempotency:routine?'Use existing customer resolution and proposal state. Never retry an uncertain result automatically.':'Prepare only. Never automatically resubmit a confirmation.',
    reversal:routine?'Review the saved customer in Customers before making corrections.':'Discard the pending review. Posted changes require the domain correction workflow.',
    dependencies:[...entry.checks,...(entry.action?[entry.action]:[])],
    components:[component,'Clarification'],userActions:collect?['Supply items','Cancel']:['Review','Cancel'],
    errors:['Not available for this operator','Unresolved input','Invalid response'],
    testReferences:['api/tests/unit/services/ai-assist-action-registry.test.js','api/tests/unit/services/ai-assist-dispatch.test.js'],
    status:'registered'
  };
  return {contract,execute,verify:verifyReply};
}
module.exports={bind};
