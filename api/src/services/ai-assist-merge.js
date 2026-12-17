'use strict';
const products=require('./item-merge');

function parse(text){
  const match=/^(?:(?:please|can you|could you)\s+)*(?:merge|combine|consolidate)\s+(?:(?:duplicate|product|item|sku)\s+)*([\w.-]+)\s+into\s+(?:(?:product|item|sku)\s+)?([\w.-]+)$/i.exec(text);
  return match ? {kind:'merge_items',source:match[1],keep:match[2]} : null;
}
function review(req,db,op,options={}){
  return products.prepare(db,req.tenantContext,require('./ai-assist-catalog').outlet(req),op,options);
}
function preview(op,plan){
  const [a,b]=plan.changes;
  return {answer:'Merge '+a.sku+' into '+b.sku+' at '+plan.branch+'? This retires '+a.sku+' and moves its stock to '+b.sku+'.',
    presentation:{version:1,title:plan.name,columns:['SKU','Action','Before','After'],
      rows:[[a.sku,'Retire',a.before,0],[b.sku,'Keep',b.before,b.after]],note:'Review both SKUs. This merge cannot be undone here.'}};
}
function confirm(req,db,filter,row){
  return require('./ai-assist-item-batch')(req,db,filter,row,{review,atomic:true,
    assign:(database,scope,changes,options)=>products.consolidate(database,scope,changes,options,req,row._id),
    summary:({verified:[a,b]})=>'Merged '+a.sku+' into '+b.sku+'. '+b.sku+' now has '+b.after+' units on hand.'});
}
// Resolve only against the immediately preceding outlet report. A refreshed
// catalogue must still contain the same pair before we can suggest a direction.
async function follow(req,question,preferences,readReport){
  if(!req.body.conversation_id)return;
  const command=question.trim().replace(/^(?:(?:please|can you|could you|would you)\s+)+/i,'').replace(/[!?]$/,'').trim();
  const merge=/^(?:merge|combine|consolidate)\s+(?:them|these|those|both|the duplicates)(?:\s+(?:together|two))?(?:,?\s+(?:and\s+)?(?:keep(?:ing)?|into|retain)\s+(?:sku\s+)?([\w.-]+))?$/i.exec(command);
  const keep=/^(?:keep|retain)\s+(?:sku\s+)?([\w.-]+)$/i.exec(command);
  if(!merge && !keep)return;
  const platform=require('./ask-posnic-platform.service');
  const previous=await platform.previousAnswer(req,req.body.conversation_id,{requireLastMessage:true});
  if(previous?.intent!=='duplicate_products'||previous.catalog_branch!==String(req.tenantContext.branchId))return;
  const catalog=require('./ai-assist-catalog');
  const current=await readReport(req,preferences,'duplicate_products');
  const pair=view=>view?.rows?.length===2 && view.itemIds?.length===2 &&
    view.rows.map((row,i)=>[view.itemIds[i],row[1],row[0]]).sort(([a],[b])=>String(a).localeCompare(String(b)));
  const before=pair(previous.presentation),now=pair(current.presentation);
  const choice=merge?.[1]||keep?.[1];
  const unchanged=before && now && require('node:util').isDeepStrictEqual(before,now);
  const matches=unchanged && choice && now.filter(([,sku])=>sku.toLowerCase()===choice.toLowerCase());
  if(matches?.length===1){
    const retained=matches[0],source=now.find(row=>row!==retained);
    return catalog.propose(req,question,{kind:'merge_items',source:source[1],keep:retained[1],pairIds:[source[0],retained[0]]});
  }
  current.catalog_branch=String(req.tenantContext.branchId);
  if(current.presentation?.itemEditor && now){
    const [a,b]=now.map(row=>row[1]);
    current.answer=(!unchanged?'The duplicate list changed. ':choice?'That code does not identify one of these products. ':'')+
      'Which SKU should keep the combined stock? I’ll show the balances before you approve.';
    if(a.toLowerCase()!==b.toLowerCase() && [a,b].every(code=>/^[\w.-]+$/.test(code))){
      current.suggestions=[a,b].map(code=>'Keep SKU '+code);
      current.presentation.note='Choose the SKU to keep. You can review both balances before approving the merge.';
    }
  }
  const conversation_id=await platform.saveMessage(req,req.body.conversation_id,'user',{question});
  await platform.saveMessage(req,conversation_id,'assistant',current);
  return {...current,conversation_id};
}
module.exports={parse,review,preview,confirm,follow};
