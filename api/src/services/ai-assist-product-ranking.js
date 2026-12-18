'use strict';

const {createHash} = require('node:crypto');
const {allowed} = require('./ai-assist-operator');
const financial = ['product_margin','product_loss','product_profit'];
const intents = ['top_items','slow_items','no_sale_items',...financial];

async function read(model, range, intent, period) {
  let answer, rows, ids, columns;
  if (intent === 'top_items') {
    const result = await model.getDashboardBestSellingProductsModel({
      starting_date:range.start_date, ending_date:range.end_date,
    },true);
    if (!result.status) throw new Error('Could not load the product ranking.');
    const all = result.data.best_selling_products;
    const names = new Map();
    for (const item of all) names.set(item.item_name,(names.get(item.item_name)||0)+1);
    const products = all.map(item=>({
      ...item, item_name:item.item_sku && names.get(item.item_name)>1
        ? item.item_name+' ('+item.item_sku+')' : item.item_name,
    }));
    rows = products.map(item=>[item.item_name,item.total_qty]);
    ids = products.map(item=>item.item_id || null);
    answer = require('./ask-posnic.service').answerOverview(intent,{topItems:products.slice(0,5).map(
      ({item_name,item_id,total_qty})=>({item_name,item_id,total_qty}))},period);
    if (rows.length>5) answer.presentation.note='Showing 5 of '+rows.length+' products ranked by units sold.';
  } else if (financial.includes(intent)) {
    const groups=[];
    answer=await require('./ask-posnic-product-profit').productProfit(model,range,period,intent,groups);
    columns=['Currency',...(answer.presentations[0]?.columns || [])];
    rows=groups.flatMap(group=>group.ranked.map(row=>[group.currency,...row]));
    ids=groups.map(({currency,incomplete,zeroRevenue})=>[currency,incomplete,zeroRevenue]);
  } else {
    const insights = require('./ask-posnic-commerce-insights.service');
    const all = await insights.read(model,range,intent,true);
    answer = insights.answer({...all,rows:all.rows.slice(0,10)},intent,period);
    rows = all.rows.map(row=>[row.label,row.units,row.stock,row.unit]);
    ids = all.rows.map(row=>row.id);
  }
  if (rows.length) {
    columns=columns || answer.presentation.columns;
    const check=createHash('sha256').update(JSON.stringify([String(model.licenseId),String(model.branchId),intent,
      new Date(range.start_date).toISOString(),new Date(range.end_date).toISOString(),columns,ids,rows])).digest('hex');
    answer.ranking_export={count:rows.length,check,
      digest:createHash('sha256').update(JSON.stringify([columns,rows])).digest('hex')};
  }
  return {answer,rows,columns};
}

async function exportRows(req,res) {
  const {intent,from,to,report_branch,check}=req.body || {};
  const platform=require('./ask-posnic-platform.service');
  const dashboard=require('../controllers/dashboard.controller');
  const denied=()=>res.status(403).json({type:'error',message:'Report access is required at the original outlet.'});
  if(!req.assistAccess?.cloud || report_branch!==String(req.tenantContext.branchId) ||
     !dashboard.canSeeFinancials(req.user) || !allowed(req.user,'sales','read') ||
     (intent!=='top_items' && !allowed(req.user,'item','read')) ||
     !platform.capabilityAllowed(await platform.getPreferences(req),'insights',req.user))return denied();
  const valid=s=>typeof s==='string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s;
  if(!intents.includes(intent) || !valid(from) || !valid(to) || Date.parse(to)<Date.parse(from) ||
     Date.parse(to)-Date.parse(from)>367*86400000 || typeof check!=='string' || !/^[a-f0-9]{64}$/.test(check))
    return res.status(400).json({type:'error',message:'Run the product ranking again.'});
  const range={start_date:new Date(from),end_date:new Date(to)};
  if(req.user.access?.sales?.session_filter===true){
    const session=await require('./ai-assist-recorded-sales').receiptSessionDates(req,await require('../models/base.model').getDb());
    if(!session || !(range.start_date>=session.$gte && range.end_date<=session.$lte))return denied();
  }
  const {answer,rows,columns}=await read(await dashboard.ensureContext(req),range,intent,'selected period');
  if(answer.ranking_export?.check!==check)
    return res.status(409).json({type:'error',message:'Product ranking changed. Run the report again.'});
  res.set('Cache-Control','private, no-store');
  return res.json({type:'success',data:{check,columns,rows}});
}

module.exports={read,exportRows,intents};
