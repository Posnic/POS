'use strict';

const performance=require('./ai-assist-supplier-performance');
const platform=require('./ask-posnic-platform.service');
const pricing=require('./ai-assist-supplier-prices');
const demo=require('./demo-data');
const {branchTimezone}=require('../utils/date-preference');
const moment=require('moment-timezone');

function discovery(question) {
  return /\b(?:vendors?|suppliers?|deliveries|shipments?|receipts?)\b/i.test(question) &&
    /\b(?:ordered|orders?|pos?)\b/i.test(question) &&
    /\b(?:line up|agree|tally|match\w*|align\w*|different|differ\w*|missing|wrong|extra|fewer|more|less|short|compare\w*|discrepanc\w*)\b/i.test(question) &&
    !/\b(?:pay|return|place|cancel|create|order more|change|send|late|due|expected|customers?|sales|when|arriving|eta)\b/i.test(question);
}
function intent(question) {
  const supplier=performance.intent(question);
  if(supplier)return supplier;
  if(!/\b(?:purchase orders?|pos?)\b/i.test(question) ||
     /\b(?:create|add|receive|cancel|delete|edit|update|send|pay|approve|how to)\b/i.test(question))return;
  if(/\b(?:discrepanc\w*|mismatch\w*|differences?|exceptions?|shortages?|over[ -]?deliver\w*|short[ -]?deliver\w*|variances?)\b/i.test(question))
    return 'order_exceptions';
  if(/\b(?:match\w*|compare|reconcile|check|verify|against)\b/i.test(question) &&
     /\b(?:invoices?|bills?|receipts?|deliveries|receivings?)\b/i.test(question))return 'order_match';
}

function number(value) {
  if(typeof value!=='number' && !(typeof value==='string' && /^\d+(?:\.\d+)?$/.test(value)))return null;
  const n=Number(value);
  return n>=0 && n<Number.MAX_SAFE_INTEGER/1000?n:null;
}
function units(value) {
  const n=number(value);
  return n===null || Math.abs(Math.round(n*1000)-n*1000)>1e-6?null:Math.round(n*1000);
}
const key=value=>/^[a-f0-9]{24}$/i.test(String(value))?String(value).toLowerCase():null;

function reconcile(po) {
  const lines=new Map(),issues=new Set(),references=[];
  function line(id,label) {
    const k=key(id);
    if(!k){issues.add('Missing item ID');return;}
    if(!lines.has(k))lines.set(k,{name:label||k,ordered:0,arrived:0,costs:new Set(),prices:new Set()});
    return lines.get(k);
  }
  function add(row,field,value) {
    const n=units(value);
    if(n===null || !Number.isSafeInteger(row[field]+n)){issues.add('Invalid quantity');row.invalid=true;}
    else row[field]+=n;
  }
  if(!po.items?.length)issues.add('No order lines');
  for(const item of po.items||[]) {
    const row=line(item.item_id,item.item_name);
    if(!row)continue;
    if(!units(item.qty_ordered))issues.add('Invalid order quantity');
    add(row,'ordered',item.qty_ordered);
    row.costs.add(number(item.unit_cost));
  }
  for(const r of po.links) {
    references.push(r.receiving_id||String(r._id));
    if(!key(po.supplier_id) || !key(r.supplier_id))issues.add('Verify supplier ID');
    else if(key(po.supplier_id)!==key(r.supplier_id))issues.add('Supplier differs');
    if(r.invoice_total_declared!=null) {
      const a=number(r.invoice_total_declared),b=number(r.total_amount);
      if(a===null||b===null)issues.add('Verify invoice amount');
      else if(Math.abs(Math.round(a*100)-Math.round(b*100))>50)issues.add('Invoice total differs');
    }
    if(!['Open','Ordered','Partial','Received','PartialReturn','FullReturn','Closed'].includes(r.receiving_status))issues.add('Verify receipt status');
    if(!r.items?.length)issues.add('Check empty receipt');
    for(const item of r.items||[]) {
      const row=line(item.item_id??item.item,item.item_name);
      if(!row)continue;
      // Same arrival semantics as po-receive-bridge, without the PO mirror's cap.
      const pending=['Ordered','Open','Partial'].includes(r.receiving_status);
      add(row,'arrived',item.qty_received??(pending?0:item.item_quantity??item.quantity));
      row.prices.add(number(item.item_price));
    }
    for(const batch of r.items_return||[])for(const item of batch.returnArray?.returnValue||[]) {
      if(item.reduces_received_balance!==true)continue;
      const row=line(item.item_id,item.item_name);
      if(row)add(row,'arrived',item.item_quantity);
    }
  }
  if(!po.links.length)issues.add('No linked receipt');
  const differences=[];
  for(const row of lines.values()) {
    if(row.invalid)continue;
    if(!row.costs.size)issues.add('Unordered product');
    if(row.costs.size>1 || row.costs.has(null) || row.prices.has(null))issues.add('Verify unit cost');
    else if(row.costs.size && [...row.prices].some(v=>!row.costs.has(v))) {
      issues.add('Unit cost differs');
      differences.push(row.name+' cost '+[...row.costs].join('/')+' → '+[...row.prices].join('/'));
    }
    if(row.ordered!==row.arrived) {
      issues.add(row.arrived>row.ordered?'Over-delivered':po.status==='closed'?'Closed short':'Outstanding');
      differences.push(row.name+' '+row.ordered/1000+' → '+row.arrived/1000);
    }
  }
  return {row:[po.po_id||String(po._id),po.supplier_name||'Unknown',references.join(', ')||'—',
    [...issues].join(' · ')||'Matched',differences.join('; ')||'—'],review:issues.size>0};
}

function canRead(req,preferences) {
  return pricing.canRead(req,preferences) && require('./ai-assist-operator').allowed(req.user,'receiving','read');
}
async function fromChat(req,question,preferences,kind,prior) {
  if(!canRead(req,preferences))throw Object.assign(new Error('Receiving and financial access are required.'),{statusCode:403});
  const {branchId,licenseId}=req.tenantContext;
  const scope={branch_id:String(branchId)};
  const data={intent:kind,mode:'direct',scope,metrics:[]};
  const requested=question.match(performance.calendar)?.[0];
  const remainder=requested?question.replace(new RegExp('\\b(?:for\\s+|during\\s+|in\\s+)?'+requested+'\\b','i'),' '):question;
  if(performance.intents.includes(kind))Object.assign(data,await performance.read(req,question,kind,prior));
  else if(/\b(?:today|yesterday|tomorrow|last|previous|next|this|past|days?|weeks?|months?|quarters?|years?|since|before|after|only|between|excluding|from|for|except|20\d\d|named|all time|supplier\s+\w+\s+only)\b|#|\b(?:po|inv)[- ]?\d/i.test(remainder)) {
    data.answer='I can compare the latest 100 purchase orders at this outlet with their linked receipts. I cannot apply that filter here.';
    data.suggestions=['Match supplier invoices with purchase orders'];
  } else {
    const wall={license:licenseId,branch_id:branchId,is_deleted:{$ne:true},deleted:{$ne:true},training:{$ne:true},is_training:{$ne:true}};
    const dateFilter={};
    if(requested){
      const branch=await req.db.collection('branches').findOne({_id:branchId,license:licenseId});
      if(!branch)throw Object.assign(new Error('Outlet unavailable.'),{statusCode:403});
      const zone=branchTimezone(branch);
      const {periodFrom,dateRange}=require('./ask-posnic.service');
      data.period=periodFrom(requested);
      const {start_date,end_date}=dateRange(data.period,zone);
      dateFilter.order_date={$gte:start_date,$lte:end_date};
      Object.assign(scope,{from:start_date.toISOString(),to:end_date.toISOString(),timezone:zone});
    }
    // Select by issue date. Later receipts still contribute to each selected order.
    const receiptScope={...wall,...await demo.filter({licenseId,branchId}),receiving_status:{$ne:'Cancelled'}};
    const orders=await req.db.collection('purchase_orders').aggregate([
      {$match:{...wall,...dateFilter,status:{$in:['ordered','partial','closed']}}},
      {$sort:{order_date:-1,_id:-1}},{$limit:101},
      {$project:{po_id:1,supplier_id:1,supplier_name:1,status:1,items:1,order_date:1}},
      {$lookup:{from:'receivings',localField:'_id',foreignField:'source_po_id',pipeline:[
        {$match:receiptScope},{$sort:{date:1,_id:1}},
        {$project:{receiving_id:1,supplier_id:1,items:1,items_return:1,receiving_status:1,invoice_total_declared:1,total_amount:1}}
      ],as:'links'}}
    ],{maxTimeMS:15000}).toArray();
    const truncated=orders.length>100;
    if(truncated)orders.pop();
    const checked=orders.map(po=>{
      const result=reconcile(po);
      if(requested)result.row.push(moment.tz(po.order_date,scope.timezone).format('YYYY-MM-DD'));
      return {...result,id:String(po._id)};
    });
    const flagged=checked.filter(x=>x.review);
    const visible=kind==='order_exceptions'?flagged:checked;
    data.answer=orders.length?'Checked '+orders.length+(orders.length===1?' purchase order. ':' purchase orders. ')+flagged.length+(flagged.length===1?' needs review. ':' need review. ')+(orders.length-flagged.length)+' matched.':'No issued purchase orders found at this outlet.';
    if(requested){
      const date=v=>moment.tz(v,scope.timezone).format('YYYY-MM-DD');
      data.answer='Order dates '+date(scope.from)+' to '+date(scope.to)+' ('+scope.timezone+'). '+
        (orders.length?data.answer:'No issued purchase orders found for these dates.');
    }
    if(truncated)data.answer+=' Only the latest 100 orders were checked. Earlier orders are excluded.';
    if(visible.length)data.presentation={version:1,title:kind==='order_exceptions'?'Purchase order exceptions':'Order and receipt comparison',
      layout:'visitHistory',paginate:true,orderIds:visible.map(x=>x.id),rows:visible.map(x=>x.row),
      columns:['Order','Supplier','Receipts','Check','Ordered → actual',...(requested?['Issued']:[])],
      note:(requested?'Order issue dates in this period. Includes later linked receipts. ':'Latest 100 issued orders. Uses linked receipts only. ')+
        (truncated?'Limited to the latest 100 orders. ':'')+'Quantities count arrivals before returns. Outstanding units can still be in transit. Invoice totals are checked against the recorded purchase when declared, using the POS tolerance of 0.50.'};
  }
  data.conversation_id=await platform.saveMessage(req,req.body.conversation_id,'user',{question});
  await platform.saveMessage(req,data.conversation_id,'assistant',data);
  await platform.audit(req,'question',{intent:kind});
  return data;
}
module.exports={discovery,intent,canRead,fromChat,intents:[...performance.intents,'order_match','order_exceptions']};
