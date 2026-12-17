'use strict';

const {policy,toMinor,fromMinor}=require('../utils/currency');
const currencies=new Set(Intl.supportedValuesOf('currency'));
function moneyMention(text){
  return /(?:₹|€|£|\$|\brs\.?)\s*\d|\d\s*(?:rupees?|dollars?|euros?)\b/i.test(text)
    || (text.match(/\b[A-Za-z]{3}(?=\s*\d)/g)||[]).some(word=>currencies.has(word.toUpperCase()));
}
const follow=/^(?:and |what about |how about |make it |instead )?(?:a )?(?:budget(?: of)? |under |within |with |only )?(?:₹|rs\.?|inr|usd|\$|€|£)?\s*\d[\d,.]*\s*(?:k|lakh|rupees?|inr)?[?!]*$/i;
// Money and a replenishment goal disambiguate an allocation from a stock count.
function allocationTopic(text){
  return /\b(?:stock|inventory|restock\w*|reorder\w*|replenish\w*|procurement|shelves|shortages?)\b/i.test(text)
    && /\b(?:allocat\w*|afford\w*|to spend|spending power|funds?|stretch|earmark\w*|available cash)\b/i.test(text)
    && moneyMention(text);
}
function matches(text){
  if(!/\b(?:budget|spending limit|cap|spend|afford)\b/i.test(text) &&
     (!moneyMention(text) || !/\b(?:purchas\w*|restock\w*|reorder\w*|replenish\w*|buy|buying|procurement)\b/i.test(text)))return false;
  return /\b(?:stock|inventory|purchas(?:e|es|ing)|restock\w*|reorder\w*|replenish\w*|buy|buying|procurement)\b/i.test(text)
    && (/\b(?:budget|spending limit|spend up to|cap)\b/i.test(text) ||
      /\b(?:with|under|within|up to|afford|worth|spend|less than|no more than)\s*(?:a\s+)?(?:₹|rs\.?\s*\d|[A-Za-z]{3}\s*\d|\d|\$|€|£)/i.test(text));
}
function parse(text,currency,previous){
  const code=currency.currencyCode;
  if(!code)return {error:'Set the outlet currency before planning purchases.'};
  const clean=text.replace(/\b(?:for\s+)?(?:the\s+)?(?:next|last|past|previous)\s+\d+\s+(?:days?|weeks?)\b/gi,'').trim();
  const amounts=clean.match(/\d(?:[\d,]*\d)?(?:\.\d+)?/g)||[];
  if(!amounts.length && previous && previous.currency===code && !matches(text) &&
      Number.isSafeInteger(previous.limit) && previous.limit>0)return {limit:previous.limit};
  const invalid={error:'Enter one positive purchase budget in '+code+' for this outlet. Use digits and the outlet currency.'};
  if(/\b(?:only|from|for)\s+(?!a budget|the next|next|this outlet|replenishment|restocking|inventory|stock|purchasing|purchase|all items|all products|₹|\d|inr\b|rs\b)/i.test(clean) ||
     /\b(?:except|excluding|only|just)\b/i.test(clean) && !follow.test(text.trim()))
    return {error:'I can allocate a budget across the whole outlet. Remove the filter to plan for all tracked items.'};
  if(amounts.length!==1 || /\.\d/.test(clean.replace(amounts[0],'')) || /[-−+%/()]|\b(?:million|crores?|thousand|hundred|billion|between|excluding|only for|except|specific|categories|category|suppliers?|branches|outlets|brand|discount|promotions?|send|confirm|place|create|submit|record)\b/i.test(clean))return invalid;
  const amount=amounts[0];
  if(clean.slice(0,clean.indexOf(amount)).endsWith('.') && !/rs\.$/i.test(clean.slice(0,clean.indexOf(amount))))return invalid;
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d\d)*,\d{3})(?:\.\d+)?$/.test(amount))return invalid;
  const labels={INR:/₹|\b(?:rs|rupees?)\b/i,EUR:/€|\beuros?\b/i,USD:/\$|\bdollars?\b/i,GBP:/£|\bpounds?\b/i};
  if(Object.entries(labels).some(([key,re])=>key!==code&&re.test(clean)))return invalid;
  const codes=clean.match(/\b[A-Za-z]{3}(?=\d|\b)/g)||[];
  if(codes.some(c=>(c.toLowerCase()!=='all' || c==='ALL') && c.toUpperCase()!==code && currencies.has(c.toUpperCase())))return invalid;
  const suffix=clean.slice(clean.indexOf(amount)+amount.length);
  if(/^[a-z]/i.test(suffix)&&!/^(?:k|lakhs?|inr|rs|rupees?)\b/i.test(suffix))return invalid;
  const scale=/^\s*k\b/i.test(suffix)?1000:/^\s*lakhs?\b/i.test(suffix)?100000:1;
  const n=amount.replace(/,/g,'');
  if(n.length>16 || (n.split('.')[1]||'').length>currency.currencyDigits)return invalid;
  if(Number(n)*scale*currency.factor>Number.MAX_SAFE_INTEGER)return invalid;
  const limit=toMinor(n,currency)*scale;
  return Number.isSafeInteger(limit)&&limit>0?{limit}:invalid;
}

// Unit benefit is one fully covered SKU. Within each urgency tier, ascending
// total cost maximises completed lines. Only then spend spare funds on partials.
function allocate(rows,limit,currency){
  const lines=rows.map(r=>{
    const price=r.unit_cost;
    const qty=Math.ceil(r.qty_ordered);
    const unit=price>0 && price<=Number.MAX_SAFE_INTEGER/currency.factor?toMinor(price,currency):0;
    const valid=unit>0 && fromMinor(unit,currency)===price && Number.isSafeInteger(qty*unit);
    return {r,qty,unit:valid?unit:0,full:valid?qty*unit:Infinity,urgent:r.current_quantity+r.incoming<=0,buy:0};
  }).sort((a,b)=>Number(b.urgent)-Number(a.urgent)||a.full-b.full||String(a.r.item_id).localeCompare(String(b.r.item_id)));
  let left=limit;
  for(const line of lines){
    if(line.full<=left){line.buy=line.qty;left-=line.full;}
  }
  for(const line of lines){
    if(!line.buy && line.unit){
      line.buy=Math.min(line.qty,Math.floor(left/line.unit));
      left-=line.buy*line.unit;
    }
  }
  if(left<0 || lines.reduce((n,l)=>n+l.buy*l.unit,0)!==limit-left)throw new Error('Purchase budget did not reconcile.');
  return {lines,left};
}

async function plan(req,model,settings,question,prior){
  const {branchId,licenseId}=req.tenantContext;
  const branch=await req.db.collection('branches').findOne({_id:branchId,license:licenseId});
  if(!branch || (prior && prior.branch_id!==String(branchId)))
    throw Object.assign(new Error('Reopen the plan in its original outlet.'),{statusCode:403});
  const currency=policy(branch),code=currency.currencyCode;
  const {limit,error}=parse(question,currency,prior?.budget);
  const clarify=answer=>({intent:'clarification',answer,source:'Purchase planning'});
  if(error)return clarify(error);
  const result=await require('./ask-posnic-reorder.service').read(model,settings);
  if(result.count!==result.rows.length)return clarify('More than 500 items need stock. Review the full reorder list before allocating this budget.');
  const {lines,left}=allocate(result.rows,limit,currency);
  const money=n=>fromMinor(n,currency).toFixed(currency.currencyDigits);
  const full=lines.filter(l=>l.buy===l.qty).length;
  const missing=lines.filter(l=>!l.unit).length;
  const partial=lines.filter(l=>l.buy && l.buy<l.qty).length;
  return {scope:{...result.plan,branch_id:String(branchId),outlet:branch.branch_name,budget:{currency:code,limit}},
    source:'Outlet purchase costs, tracked stock, synced sales and incoming orders',link:'#/purchaseorders',
    answer:(lines.length?'Estimated spend '+code+' '+money(limit-left)+' of '+money(limit)+'. '+full+' fully covered, '+partial+' partly funded and '+(lines.length-full-partial)+' deferred.':
      'No eligible items need replenishment.')+' '+money(left)+' '+code+' remains. No order was created.'+
      (missing?' '+missing+' items need a valid purchase cost.':'')+(result.excluded?' '+result.excluded+' invalid stock records excluded.':''),
    ...(lines.length?{presentation:{version:1,layout:'stockPlanning',paginate:true,currency:code,
      warning:'Estimate before tax and shipping. Budget '+money(limit)+' '+code+'. '+result.excluded+' stock records excluded.',
      title:'Purchase plan · '+code,stats:[['Budget',money(limit)],['Estimated spend',money(limit-left)],['Unallocated',money(left)],['Fully covered',full+' / '+lines.length]],
      columns:['Item','Need','Buy','Unit cost','Spend','Status'],
      rows:lines.map(({r,qty,buy,unit})=>[r.item_name+(r.barcode_id?' · '+r.barcode_id:'')+(r.unit?' ('+r.unit+')':''),qty,buy,unit?money(unit):'—',money(buy*unit),
        !unit?'Check cost':!buy?'Deferred':buy<qty?'Partial':'Covered']),
      note:'Next '+settings.coverage_days+' days based on '+settings.lookback_days+' days of sales, reorder levels, stock and incoming orders. Whole units, stockouts first, then lowest full-line cost. Remaining funds cover partial lines. Check supplier prices, tax and shipping before ordering.'}}:{})};
}
module.exports={allocationTopic,matches,follow,plan,allocate,parse};
