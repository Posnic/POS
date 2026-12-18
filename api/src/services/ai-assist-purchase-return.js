'use strict';

const BaseModel = require('../models/base.model');
const { canRead } = require('./ai-assist-stock-received');
const { allowed } = require('./ai-assist-operator');
const platform = require('./ask-posnic-platform.service');

const returns = require('../models/receiving-return.model');
const money = require('../utils/currency');
const {quantity} = require('./business-stock-facts');

const { ObjectId } = require('mongodb');
const { chatLines } = require('./ai-assist-order-lines');
const { parse } = require('./ask-posnic-sale-draft.service');

function requestDetails(question) {
  const match = /^(?:please\s+)?(?:(?:i (?:want|need) to|can you|could you)\s+)?(?:return|send back)\s+(?:(.+?)\s+(?:from|on)\s+)?(?:(all)\s+)?(?:(?:the|my|our)\s+)?(?:(?:last|latest|most recent)\s+(?:purchase(?: receipt)?|supplier delivery)|(?:purchase(?: receipt)?|supplier delivery)\s+(?:(?:no\.?|number|id)\s+)?#?([\w][\w./-]{0,78}[\w-]|[\w]))(?:\s+to (?:the |my )?supplier)?[?.!]*$/i.exec(question.trim());
  if (!match) return null;
  const description = match[1];
  return { reference:match[3], all: (!description && Boolean(match[2])) || /^all(?: items| goods)?$/i.test(description || ''), description };
}

function candidates(items, query, exactOnly=false) {
  const norm = text => String(text ?? '').trim().toLowerCase();
  const key = norm(query);
  const exact = items.filter(item => [item.item_id,item.item_name,item.item_sku,item.barcode_id].some(value=>norm(value)===key));
  if (exact.length || exactOnly) return exact;
  return items.filter(item=>norm(item.item_name).includes(key));
}

async function prepareReturn(req,request,receipt,preferences,data) {
  const name = receipt.receiving_id || String(receipt._id);
  const status = receipt.receiving_status;
  const currency = money.snapshot(receipt);
  const lines = [], rows = [], credits = [];
  let totalMinor = 0;
  let parts = request.parts;
  if (!request.all && !parts) {
    try {
      const lookupItem = text => {
        const matches = candidates(receipt.items,text,true);
        return matches.length ? {_id:matches.length === 1 ? matches[0].item_id : text} : null;
      };
      parts = parse(await chatLines(req,request.description,{lookupItem}));
    } catch (error) { data.answer=error.message; return; }
  }
  const selected = new Map();
  for (const [index,part] of (parts || []).entries()) {
    const found = candidates(receipt.items,part.query);
    if (found.length !== 1) {
      if (!found.length) data.answer='No item matches “'+part.query+'” on purchase '+name+'. Open the receipt to check its lines.';
      else if (!preferences.store_conversations) {
        data.answer='Several lines match “'+part.query+'” on purchase '+name+'. Choose the item in the purchase form.';
      } else {
        data.answer='Which '+part.query+' on purchase '+name+' should be returned?';
        const options=found.map(item=>({id:String(item.item_id),label:'Choose '+item.item_name}));
        for(const option of options){
          if(found.filter(item=>'Choose '+item.item_name===option.label).length>1)option.label+=' ('+option.id+')';
        }
        data.suggestions=options.map(option=>option.label);
        data.purchase_return_choice={receipt:String(receipt._id),parts,index,options};
      }
      return;
    }
    const id=String(found[0].item_id);
    selected.set(id,(selected.get(id)||0)+quantity(part.qty));
  }
  for (const item of receipt.items) {
    const id=String(item.item_id);
    if (!request.all && !selected.has(id)) continue;
    const ordered = quantity(item.item_quantity);
    const available = Math.min(ordered,quantity(item.qty_received ?? (status==='Partial'?0:item.item_quantity)));
    const delivered = request.all ? available : selected.get(id);
    if (delivered>available) {
      data.answer='Only '+available/1000+' of '+item.item_name+' is available to return on purchase '+name+'.';
      return;
    }
    if (!delivered) continue;
    const credit = returns.allocate(returns.lineGross(item),delivered,ordered,currency).returned;
    credits.push(money.toMinor(credit,currency));
    totalMinor += credits.at(-1);
    lines.push({item_id:String(item.item_id),return_quantity:delivered/1000,item_quantity:(ordered-delivered)/1000});
    rows.push([item.item_name || String(item.item_id),delivered/1000,credit.toFixed(currency.currencyDigits)]);
  }
  if (lines.length) {
    const format = minor => (minor / currency.factor).toFixed(currency.currencyDigits);
    const stats = [['Total return credit',format(totalMinor)]];
    const due = returns.dueFields(receipt)[0];
    let split = null;
    if (due || String(receipt.payment_status).toLowerCase() === 'paid') {
      const outstanding = due ? Math.max(0,money.toMinor(receipt[due],currency)) : 0;
      const applied = Math.min(totalMinor,outstanding);
      split = {applied,excess:totalMinor-applied};
      stats.push(['Applied to balance',format(applied)],['Excess credit',format(split.excess)],
        ['Remaining due',format(outstanding-applied)]);
    }
    const unit = currency.currencyCode || currency.currencySymbol;
    const expected = {digits:currency.currencyDigits,unit,credits,split};
    data.presentation = {version:1,title:'Return purchase '+name+(unit ? ' · '+unit : ''),stats,columns:['Item','Return quantity','Return amount'],rows};
    const reference = receipt.receiving_number && receipt.receiving_number !== name ? ' ('+receipt.receiving_number+')' : '';
    data.answer = 'Confirm the goods going back to '+(receipt.supplier_name || 'the supplier')+' for purchase '+name+reference+'.';
    const review={answer:data.answer,presentation:data.presentation};
    const draft = await platform.createDraft(req,'purchase_return',{
      id:String(receipt._id),revision:returns.reviewRevision(receipt),lines,expected,review
    });
    data.purchase_action_id = draft.id;
    data.purchase_return_token = draft.token;
  }
}

async function review(req, question, preferences, request) {
  if (!canRead(req) || !allowed(req.user,'receiving','write') || !platform.capabilityAllowed(preferences,'actions',req.user))
    throw Object.assign(new Error('Purchase read and write access and AI Assist actions are required.'),{statusCode:403});
  const {branchId,licenseId} = req.tenantContext;
  const db = await BaseModel.getDb();
  const filter = {branch_id:branchId,license:licenseId,is_deleted:{$ne:true}};
  if (request.receipt) filter._id = new ObjectId(request.receipt);
  const purchases = db.collection('receivings');
  let receipt;
  if (request.reference) {
    // Never substitute the newest purchase for a missing or ambiguous number.
    filter.$or = [{receiving_id:request.reference},{receiving_number:request.reference}];
    const matches = await purchases.find(filter,{projection:returns.reviewProjection})
      .collation({locale:'en',strength:2}).limit(2).toArray();
    if (matches.length === 1) receipt = matches[0];
  } else {
    receipt = await purchases.findOne(filter,{sort:{date:-1,_id:-1},projection:returns.reviewProjection});
  }
  const data = {intent:'purchase_return_review',link:'#/receivings',answer:request.receipt ? 'The selected purchase is no longer available in this outlet.' : 'There are no purchase receipts in this outlet.'};
  if (request.reference && !receipt)
    data.answer = 'I could not identify a single purchase for '+request.reference+' in this outlet. Check the number in Purchases.';
  if (receipt) {
    const name = receipt.receiving_id || String(receipt._id);
    const status = receipt.receiving_status;
    const eligible = ['Received','Partial','PartialReturn'].includes(status) && !receipt.stock_movement_pending &&
      receipt.items?.some(line => Number(line.item_quantity)>0 && Number(line.qty_received ?? (status==='Partial'?0:line.item_quantity))>0);
    if (eligible) {
      data.link = '#/receivings/'+receipt._id+'/return';
      data.answer = 'Review the return for purchase '+name+'. Select the delivered quantities going back to the supplier, then confirm in the purchase form.';
      if ((request.all || request.description || request.parts) && preferences.allowed_actions?.includes('purchase_return')) {
        await prepareReturn(req,request,receipt,preferences,data);
      }
    } else {
      data.answer = 'Purchase '+name+' ('+(status || 'unknown status')+') has no goods available for return right now.';
    }
  }
  data.conversation_id = await platform.saveMessage(req,req.body.conversation_id,'user',{question});
  const {purchase_return_token, ...history} = data;
  await platform.saveMessage(req,data.conversation_id,'assistant',history);
  return data;
}

async function resolveRequest(req,question) {
  const explicit = requestDetails(question);
  if (explicit || !/^choose /i.test(question) || !req.body.conversation_id) return explicit;
  const previous = await platform.previousAnswer(req,req.body.conversation_id);
  const choice = previous?.purchase_return_choice;
  const option = choice?.options.find(row=>row.label.toLowerCase()===question.toLowerCase());
  if (!option) return null;
  return {receipt:choice.receipt,parts:choice.parts.map((part,i)=>i===choice.index?{...part,query:option.id}:part)};
}

module.exports = {resolveRequest,review};
