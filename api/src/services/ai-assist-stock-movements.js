'use strict';

const {ObjectId} = require('mongodb');
const Base = require('../models/base.model');
const {allowed} = require('./ai-assist-operator');
const platform = require('./ask-posnic-platform.service');
const {periodFrom} = require('./ask-posnic.service');
const {reportWindow} = require('./ai-assist-largest-bill');
const {branchTimezone} = require('../utils/date-preference');

function query(question) {
  const cleaned = question.trim().replace(/[?.!]+$/, '');
  const suffix = /\s+(today|yesterday|(?:this|last|previous) (?:week|month|year)|all time|(?:past|last) \d+ (?:days?|weeks?)|\d{4}-\d{2}-\d{2}(?: to \d{4}-\d{2}-\d{2})?)$/i.exec(cleaned);
  const text = suffix ? cleaned.slice(0,suffix.index) : cleaned;
  const review = require('./ai-assist-stock-outliers').parse(text);
  if(review) return {...review,when:suffix?.[1] || 'today'};
  const transfer = /^(?:(?:please )?(?:show|list)(?: me)? )?(?:the )?(?:(incoming|outgoing) )?(?:stock|inventory) transfers?(?: (?:for|of) (.+))?$/i.exec(text);
  if(transfer)return {item:transfer[2]?.trim() || '',when:suffix?.[1] || 'today',direction:transfer[1]?.toLowerCase() || 'both'};
  const match = /^(?:(?:please )?(?:show|list|explain)(?: me)? )?(?:the )?(?:stock|inventory) (?:movements?|history|ledger)(?: (?:for|of) (.+))?$/i.exec(text)
    || /^why did (?:the )?(?:stock|inventory) (?:for|of) (.+?) (?:change|drop|rise|fall)$/i.exec(text);
  return match ? {item:match[1]?.trim() || '',when:suffix?.[1] || 'today'} : null;
}
async function readLedger(collection, filter, reconcile) {
  const fields = {item_name:1,process:1,opening_balance:1,closing_balance:1,date:1,note:1};
  const latest = {date:-1,_id:-1};
  if (!reconcile) {
    return {logs:await collection.find(filter,{projection:fields}).sort(latest).limit(51).toArray()};
  }
  const numeric = field => ({$cond:[
    {$in:[{$type:field},['string','int','long','double','decimal']]},
    {$convert:{input:field,to:'double',onError:null,onNull:null}}, null,
  ]});
  const valid = field => ({$and:[
    {$ne:[field,null]}, {$gte:[field,-Number.MAX_VALUE]}, {$lte:[field,Number.MAX_VALUE]},
  ]});
  const [page] = await collection.aggregate([
    {$match:filter}, {$project:fields},
    {$set:{opening:numeric('$opening_balance'),closing:numeric('$closing_balance')}},
    {$setWindowFields:{sortBy:latest,output:{
      newerOpening:{$shift:{output:'$opening',by:-1,default:null}},
    }}},
    {$facet:{
      logs:[{$sort:latest},{$limit:51}],
      balances:[{$group:{
        _id:null,
        count:{$sum:1},
        before:{$bottom:{sortBy:latest,output:'$opening'}},
        after:{$top:{sortBy:latest,output:'$closing'}},
        gaps:{$sum:{$cond:[{$and:[
          valid('$opening'),valid('$closing'),
          {$or:[{$eq:['$newerOpening',null]},{$lt:[{$abs:{$subtract:['$newerOpening','$closing']}},0.000001]}]},
        ]},0,1]}},
      }}],
    }},
  ],{maxTimeMS:15000,allowDiskUse:true}).toArray();
  return {logs:page.logs,balances:page.balances[0]};
}

const canRead = req => allowed(req.user,'branch','write');
async function answer(req,question,preferences,item,itemId,direction) {
  if (!canRead(req) || !platform.capabilityAllowed(preferences,'insights',req.user))
    throw Object.assign(new Error('Stock log access and AI Assist insights are required.'),{statusCode:403});
  const db=await Base.getDb();
  const {branchId,licenseId}=req.tenantContext;
  const scope={branch_id:branchId,license:licenseId};
  const branch=await db.collection('branches').findOne({_id:branchId,license:licenseId});
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'),{statusCode:403});
  const when=query(question)?.when || question;
  const range=reportWindow(when,periodFrom(when),branchTimezone(branch),branch);
  const result={intent:'stock_movements',mode:'direct',period:range.period,stock_item:item,scope:{branch_id:String(branchId)},link:'#/stocklogs'};
  const filter={...scope,is_deleted:{$ne:true},date:{$lte:range.end_date}};
  let subject='stock movements';
  if(direction==='outliers'){
    result.stock_direction=direction;
    subject='unusual stock adjustments';
  } else if(direction){
    const processes={incoming:['Transfer In'],outgoing:['Transfer Out'],both:['Transfer In','Transfer Out']};
    filter.process={$in:processes[direction]};
    result.stock_direction=direction;
    subject=direction==='both'?'stock transfers':direction+' stock transfers';
  }
  if (range.start_date) filter.date.$gte=range.start_date;
  if (item) {
    const outletIds=[branchId,String(branchId)];
    const catalogue=db.collection('items');
    const visibleItems={license:licenseId,is_deleted:{$ne:true},
      $or:[{branch_id:{$in:outletIds}},{'branch_access.branch_id':{$in:outletIds}}]};
    const findItems=filter=>catalogue.find({...visibleItems,...filter},{projection:{itemid:1,name:1}})
      .collation({locale:'en',strength:2}).sort({name:1,itemid:1,_id:1}).limit(6).toArray();
    let matches;
    if(itemId){
      result.stock_item_id=itemId;
      matches=await findItems({_id:new ObjectId(itemId)});
      if(!matches.length)return {...result,answer:'The previously selected item is unavailable in this outlet. Search for another item.'};
      item=matches[0].itemid || matches[0].name || item;
      result.stock_item=item;
    }else{
      matches=await findItems({itemid:item});
    }
    if(!matches.length) matches=await findItems({name:item});
    if(matches.length!==1) {
      if(!matches.length && item.length>=2){
        const literal=item.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        matches=await findItems({name:new RegExp('^'+literal,'i')});
      }
      const choices=matches.slice(0,5).filter(row=>row.itemid).map(row=>({
        label:row.name+' · '+row.itemid, prompt:'Show '+subject+' for '+row.itemid+' '+when
      }));
      if(choices.length) return {...result,answer:'Choose the item to view its '+subject+'.',stock_choices:choices};
      return {...result,answer:'No matching SKU in this outlet. Use the exact item name or SKU.'};
    }
    result.stock_item_id=String(matches[0]._id);
    filter.view_item_id={$in:[matches[0]._id,String(matches[0]._id)]};
  }
  if(direction==='outliers') return require('./ai-assist-stock-outliers').read(req,result,filter,range,branchTimezone(branch),branch.stock_management===true && branch.stock_management_log!==false);
  const {logs,balances}=await readLedger(db.collection('stocklogs'),filter,
    !direction && !!item && branch.stock_management===true);
  const coverage=branch.stock_management===true?'':' Stock management is off for this outlet. Some quantity changes may have no ledger entry.';
  if(!logs.length)return {...result,answer:'No recorded '+subject+' for '+(item?item+' during ':'')+range.label+'.'+coverage};
  const balance=v=>(typeof v==='number' || typeof v==='string' || v?._bsontype==='Decimal128' || v?._bsontype==='Long') && String(v).trim()!=='' && Number.isFinite(Number(v))?Number(v):null;
  const dates=new Intl.DateTimeFormat('en-GB',{timeZone:branchTimezone(branch),dateStyle:'short',timeStyle:'short'});
  const visible=logs.slice(0,50);
  const showNotes=visible.some(log=>typeof log.note==='string' && log.note.trim());
  const columns=['Outlet time','Item','Movement','Before','After','Change'];
  if(showNotes) columns.push('Note');
  const rows=visible.map(log=>{
    const opening=balance(log.opening_balance),closing=balance(log.closing_balance);
    return [dates.format(log.date),log.item_name||item||'Unnamed item',log.process||'Unspecified',opening??'—',closing??'—',
      opening===null||closing===null?'—':Number((closing-opening).toFixed(3)),...(showNotes?[String(log.note||'')]:[])];
  });
  let summary='Rows are newest first.';
  let stats;
  if (balances) {
    if (balances.gaps===0) {
      const {before,after}=balances;
      stats=[['Opening balance',before],['Closing balance',after],['Net change',Number((after-before).toFixed(3))]];
      summary='Recorded opening balance: '+before+'. Closing balance: '+after+'. Net change: '+Number((after-before).toFixed(3))+'. '+summary;
    } else {
      summary='The recorded balances are incomplete or do not join between movements. Review the stock log. '+summary;
    }
  }
  const title=subject[0].toUpperCase()+subject.slice(1);
  return {...result,answer:title+' for '+(item?item+' · ':'')+range.label+'. '+(logs.length>50?'Showing the latest 50'+(balances?' of '+balances.count:'')+'. ':'')+summary+coverage,
    presentation:{version:1,title,columns,rows,...(stats?{stats}:{})}};
}
module.exports={query,answer,canRead};
