'use strict';

// Server-owned registrations for current-outlet snapshots. Only metadata leaves
// this module through discovery. Readers must enforce their own POS permissions.
const definitions = [
  require('./ai-assist-missing-barcodes'),
  {
    name:'stockAgeing', intent:'stock_ageing', category:'Inventory', permission:'stockAgeAllowed',
    description:'Estimate age distribution of current inventory value at catalog cost using FIFO and stock logs. All products in the current outlet only, no filters or past dates.',
    components:['Answer','Metrics','Chart','Table'],
    matches:q=>require('./ai-assist-stock-ageing').matches(q),
    supports:q=>require('./ai-assist-stock-ageing').supported(q),
    read:(...args)=>require('./ai-assist-stock-ageing').answer(...args),
  },
  {
    name:'countVariance', intent:'inventory_variance', category:'Inventory', permission:'catalogReportAllowed',
    description:'Review differences between recorded inventory and completed physical counts at this outlet. Includes shortages and surpluses. Latest 100 counts only, no product or date filters. Does not change stock.',
    components:['Answer','Metrics','Table'],
    currentOnly:true,
    change:q=>require('./ai-assist-physical-stock').varianceChange(q),
    refine:(prior,change)=>require('./ai-assist-physical-stock').refineVariance(prior.count_filter,change),
    matches:q=>require('./ai-assist-physical-stock').varianceQuery(q)!==null,
    supports:q=>require('./ai-assist-physical-stock').varianceQuery(q)!==null,
    read:(...args)=>require('./ai-assist-physical-stock').discrepancies(...args),
  },
];

const byIntent = new Map();
const metadata = {};
for (const definition of definitions) {
  const {name,intent,category,description,permission,components,currentOnly} = definition;
  if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || name in metadata || !/^[a-z][a-z_]+$/.test(intent) ||
      byIntent.has(intent) || !category || !description || !permission ||
      (definition.workspace!==undefined && definition.workspace!=='items') ||
      !components.length || !['matches','supports','read'].every(key=>typeof definition[key]==='function'))
    throw Error('Invalid outlet report registration '+name);
  byIntent.set(intent,Object.freeze(definition));
  metadata[name]=Object.freeze({intent,description,permission,category,components:Object.freeze(components),currentOnly});
}
Object.freeze(metadata);

async function resume(req,question,preferences,grants) {
  if (!req.assistAccess.cloud || !req.body.conversation_id || !preferences.store_conversations)return null;
  const candidates=definitions.filter(entry=>entry.change?.(question));
  if(!candidates.length)return null;
  const platform=require('./ask-posnic-platform.service');
  const prior=await platform.previousAnswer(req,req.body.conversation_id,{requireLastMessage:true});
  const entry=candidates.find(item=>item.intent===prior?.intent);
  if (!entry || prior.scope?.branch_id!==platform.scope(req).branch_id)return null;
  const filter=entry.refine(prior,entry.change(question));
  return filter?execute(req,question,preferences,entry,grants,filter):null;
}

async function execute(req,question,preferences,entry,grants,filter) {
  if (!entry || byIntent.get(entry.intent)!==entry || !req.assistAccess.cloud ||
      !Object.hasOwn(grants,entry.permission) || grants[entry.permission]!==true)
    throw Object.assign(Error('This report requires access to the current outlet.'),{statusCode:403});
  const platform=require('./ask-posnic-platform.service');
  const contract=require('./ai-assist-capability-contract');
  const {branch_id}=platform.scope(req);
  const result=await entry.read(req,question,preferences,filter);
  if (result?.intent==='clarification' && !entry.supports(question) && typeof result.answer==='string')
    return {intent:'clarification',answer:result.answer,suggestions:result.suggestions};
  if (!branch_id || !contract.verifyReport(entry.name,result) ||
      (result.scope && result.scope.branch_id!==branch_id))
    throw Object.assign(Error('This outlet report could not be verified.'),{statusCode:409});
  const data={...result,scope:{...result.scope,branch_id}};
  if(entry.workspace)data.workspace=entry.workspace;
  else delete data.workspace;
  data.conversation_id=await platform.saveMessage(req,req.body.conversation_id,'user',{question});
  await platform.saveMessage(req,data.conversation_id,'assistant',data);
  return data;
}

module.exports=Object.freeze({
  metadata, execute, resume,
  find:intent=>byIntent.get(intent),
  match:question=>definitions.find(entry=>entry.matches(question)),
});
