'use strict';

const { catalogNumber, catalogExpression, outletDay, expiryIssue } = require('./ai-assist-sale-values');
const platform = require('./ask-posnic-platform.service');
const { allowed } = require('./ai-assist-operator');
const { chatLines } = require('./ai-assist-order-lines');
const drafts = require('./ask-posnic-sale-draft.service');
const { priceBasket } = require('./ai-assist-cash-sales');
const dashboard = require('../controllers/dashboard.controller');

function basket(question) {
  const text = question.trim().replace(/[?.!]$/, '');
  const priced = /^(?:(?:please\s+)?(?:calculate|estimate|show me|give me)\s+(?:the\s+)?(?:total|price|cost)(?:\s+(?:including|with|after)\s+(?:applicable\s+)?(?:tax(?:es)?|GST))?\s+(?:of|for)|how much (?:for|are|is)|what(?:'s| is) the (?:price|cost|total) (?:of|for))\s+([\s\S]+)$/i.exec(text);
  if (!priced) return null;
  const query = priced[1].replace(/\s+(?:including|with|after)\s+(?:applicable\s+)?(?:tax(?:es)?|GST)$/i, '');
  // Historical totals and operational metrics have their own scoped report handlers.
  if (/\b(?:sales?|transactions?|revenue|profit|inventory|stock|invoices?|bills?|purchases?|refunds?|yesterday|today|this (?:month|week)|last (?:month|week))\b/i.test(query)) return null;
  return query;
}

async function stockAlternatives(model, items, explicitlyRequested, today) {
  const {sellableCatalog,catalogMatches}=require('./ask-posnic-catalog');
  const catalog=await model.getCollection('items');
  const rows=[];
  for (const {item,qty} of items) {
    const available=catalogNumber(item.available_quantity);
    if (!explicitlyRequested && !expiryIssue(item.items_expiry_date,today) && (String(item.track_inventory)!=='true' || !Number.isFinite(available) || available>=qty)) continue;
    const family=item.variant_group_id ? {variant_group_id:item.variant_group_id} :
      item.variant_parent_name ? {variant_parent_name:item.variant_parent_name} : null;
    if (!family) continue;
    const match=model.getContextMatch({...sellableCatalog('pos'),...family,
      _id:{$nin:items.map(row=>row.item._id)},track_inventory:{$in:[true,'true']}});
    const cursor=catalog.aggregate([
      {$match:match},
      {$project:{name:1,channel_hours:1,open_price:1,selling_price:1,tax:1,tax_type:1,unit:1,
        discount_amount:1,discount_percentage:1,items_expiry_date:1,track_inventory:1,
        negative_stock:1,available_quantity:1,price:catalogExpression('$selling_price'),
        stock:catalogExpression('$available_quantity')}},
      {$match:{stock:{$gte:qty,$lte:Number.MAX_SAFE_INTEGER},price:{$gte:0,$lte:Number.MAX_SAFE_INTEGER}}},
      {$set:{priceDifference:{$abs:{$subtract:['$price',catalogNumber(item.selling_price)||0]}}}},
      {$sort:{priceDifference:1,name:1,_id:1}}
    ]);
    for (const choice of await catalogMatches(cursor,3,'pos',model.timeZone,
      candidate=>drafts.eligibleAlternative(candidate,qty,today)))
      rows.push([item.name,choice.name,choice.stock,choice.price]);
  }
  return rows;
}

async function fromChat(req,question,prefs,selected) {
  const text=question.trim().replace(/[?.!]$/, '');
  const availability=/^(?:do (?:we|you) have (?:enough (?:stock )?(?:for )?)?|(?:check|show) (?:stock )?availability (?:of|for) )(.+)$/i.exec(text) ||
    /^(?:are|is) (.+?) (?:available|in stock)$/i.exec(text);
  const alternatives=/^(?:(?:please )?(?:show|find|recommend|suggest) (?:an? |some )?)?(?:in-stock )?(?:substitutes?|alternatives?) (?:to|for) (.+)$/i.exec(text);
  const stockQuery=availability || alternatives || (selected && selected.enquiry!=='price');
  const query=selected ? selected.items : stockQuery ? stockQuery[1].replace(/\s+in stock$/i,'') : basket(question);
  if (!query || !req.assistAccess.cloud) return null;
  const explicitBasket = /^(?:check|show) (?:stock )?availability (?:of|for) \d+(?:\.\d+)?\s+/i.test(text);
  if (availability && !explicitBasket && /\b(?:employees?|branches|payments?|transactions?|sales?|invoices?|expir(?:ed|ing)|low stock|overdue)\b/i.test(query)) return null;
  if (!allowed(req.user,'item','read') || (!stockQuery && !allowed(req.user,'sales','read')) || !platform.capabilityAllowed(prefs,'insights',req.user))
    throw Object.assign(new Error(stockQuery ? 'Your role needs item read access and AI Assist insights to check stock.' : 'Your role needs item and sales read access and AI Assist insights to check checkout prices.'),{statusCode:403});
  const model=await dashboard.ensureContext(req);
  const branch=await req.db.collection('branches').findOne({_id:req.tenantContext.branchId,license:req.tenantContext.licenseId},{projection:{branch_name:1,time_zone:1,currency:1,currencyCode:1,currency_code:1,currencyDigits:1,currency_digits:1,roundOff:1}});
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'),{statusCode:403});
  const lines=await chatLines(req,query,{forSale:true,deferChoices:true,channel:'pos'});
  let response;
  try {
    if (stockQuery) {
      const items=await drafts.resolveItems(model,lines,'pos',true);
      const today=outletDay(branch);
      const rows=items.map(({item,qty})=>{
        const tracked=String(item.track_inventory)==='true';
        const raw=catalogNumber(item.available_quantity);
        const known=tracked && Number.isFinite(raw);
        const stock=known ? raw : null;
        const status=!tracked ? 'Quantity not tracked' : !known ? 'Quantity unknown' : stock>=qty ? 'Available' :
          stock<=0 ? 'Out of stock' : qty-stock<0.0005 ? 'Short by less than 0.001' : 'Short by '+Number((qty-stock).toFixed(3));
        return [item.name,qty,stock ?? '—',expiryIssue(item.items_expiry_date,today)||status];
      });
      const usable=rows.filter(row=>!['Expired','Check expiry date'].includes(row[3]));
      const held=rows.length-usable.length;
      const unknown=usable.filter(row=>row[2]==='—').length;
      const short=usable.filter(row=>row[2]!=='—' && row[2]<row[1]).length;
      const answer=rows.length===1
        ? rows[0][0]+' · '+rows[0][3]+'.'
        : short || unknown || held
          ? [held && (held===1?'1 item needs an expiry check.':held+' items need expiry checks.'),short && (short===1?'1 item is short.':short+' of '+rows.length+' items are short.'),
             unknown && (unknown===1?'1 item needs a stock check.':unknown+' need a stock check.')].filter(Boolean).join(' ')
          : 'The requested quantities are in stock.';
      response={intent:'item_availability',answer,summary:answer,scope:{outlet:branch.branch_name,branch_id:String(branch._id)},
        presentation:{version:1,title:'Stock availability',layout:'basketCheck',columns:['Item','Requested','On hand','Availability'],rows}};
      const wantsAlternatives=Boolean(alternatives || selected?.enquiry==='alternatives');
      const options=await stockAlternatives(model,items,wantsAlternatives,today);
      if (options.length) {
        response.presentations=[response.presentation,{version:1,title:'In-stock alternatives',layout:'basketCheck',
          columns:['Requested item','Alternative','On hand','Unit price'],rows:options.map(([from,to,qty,price])=>
            [from,to,qty,require('../utils/currency').format(price,branch)]),note:'Catalog prices exclude any checkout adjustments. Each option covers one requested line. Stock is shared across lines and is not reserved.'}];
      } else if (wantsAlternatives) {
        response.presentation.note=
          'No in-stock variant from the same product family could be recommended for this quantity.';
      }
    } else {
      const draft=await drafts.prepare(model,{lines_text:lines},true,'pos',{requireStock:false});
      const {currency,header,tax,rows}=priceBasket(branch,draft.lines);
      const label=currency.currencyCode || branch.currency || '';
      const money=require('../utils/currency');
      const format=value=>[label,money.fromMinor(money.toMinor(value,currency),currency).toFixed(currency.currencyDigits)].filter(Boolean).join(' ');
      const total=format(header.salesTotalForDoc);
      const answer='The total including tax is '+total+'.';
      response={intent:'price_estimate',answer,summary:answer,scope:{outlet:branch.branch_name,branch_id:String(branch._id)},
        presentation:{version:1,title:'Price estimate',layout:'basketCheck',columns:['Item','Qty','Tax','Line total'],
          rows:rows.map(row=>[row.name,row.quantity,format(row.tax),format(row.total)]),
          stats:[['Tax included',format(tax)],['Estimated total',total]],
          ...(header.roundOffForDoc ? {note:'Outlet rounding adjustment '+format(header.roundOffForDoc)+'.'} : {})}};
    }
  } catch (error) {
    if (!error.picker && !/today.s price|catalog discount|catalog price|unique item|sellable item|item lines|quantity/i.test(error.message)) throw error;
    const picker=error.picker;
    if (availability && /^do (?:we|you) have /i.test(text) && picker && !picker.choices.length) return null;
    response={intent:'price_estimate_help',answer:error.message};
    if(picker?.choices?.length) {
      response.answer='Which item should I use for '+picker.quantity+' × '+picker.query+'?';
      response.suggestions=picker.choices.slice(0,5).map(choice=>((alternatives || selected?.enquiry==='alternatives')?'Find alternatives for ':stockQuery?'Check availability for ':'Calculate the total for ')+picker.lines.map((line,index)=>
        index===picker.line ? picker.quantity+' x '+(choice.code || choice.name) : line).join(', '));
    }
  }
  const conversation_id=await platform.saveMessage(req,req.body.conversation_id,'user',{question});
  await platform.saveMessage(req,conversation_id,'assistant',response);
  return {...response,conversation_id};
}

module.exports={fromChat,basket};
