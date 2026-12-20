'use strict';

const BaseModel = require('../models/base.model');
const receivings = require('../controllers/receivings.controller');
const platform = require('./ask-posnic-platform.service');
const { periodFrom } = require('./ask-posnic.service');
const { reportWindow } = require('./ai-assist-largest-bill');
const { branchTimezone } = require('../utils/date-preference');

function receivedPeriod(question) {
  const text=question.normalize('NFC').toLowerCase().trim().replace(/[?.!]+$/u,'').trim();
  // A completed delivery requires a historical window, never a forecast.
  const dates=[
    /^what (?:items |goods |stock |products )?(?:arrived|came in|was delivered) from (?:our |the )?suppliers (today|yesterday)$/,
    /^quais (?:itens|produtos) (?:chegaram|vieram) dos fornecedores (hoje|ontem)$/u,
    /^¿?qué (?:productos|artículos) (?:llegaron|vinieron) (hoy|ayer) de (?:los )?proveedores$/u,
    /^(இன்றைக்கு|இன்று|நேற்று) (?:சப்ளையர்ஸிடம இருந்து|சப்ளையர்களிடமிருந்து) (?:எந்த|என்ன) (?:ஐட்டங்கள்|பொருட்கள்) (?:வந்திருக்கு|வந்தன)$/u,
  ];
  for(const pattern of dates){
    const day=pattern.exec(text)?.[1];
    if(day)return ['yesterday','ontem','ayer','நேற்று'].includes(day)?'yesterday':'today';
  }
  const received=/^¿?qué (?:artículos|productos) (?:fueron recibidos|recibimos|se recibieron)(?: de (?:los )?proveedores)? (hoy|ayer)$/u.exec(text);
  if(received)return received[1]==='ayer'?'yesterday':'today';
}

function matches(question) {
  if (receivedPeriod(question)) return true;
  if (/\b(?:how (?:to|do|can|should)|returns?|refunds?|cash|payment|money|email)\b/i.test(question))
    return false;
  if (
    /^(?:please )?(?:add|mark|create|save|record|edit|update|delete|cancel|receive)\b/i.test(
      question.trim()
    )
  )
    return false;
  return (
    /\b(?:items?|stock|goods|inventory|products?|deliveries|shipments?)\b/i.test(question) &&
    /\b(?:received|arrive(?:d)?|delivered|came in)\b/i.test(question)
  );
}

function canRead(req) {
  return receivings.checkPermission('receiving', 'read', req.user);
}

async function answer(req, question, preferences) {
  if (!canRead(req) || !platform.capabilityAllowed(preferences, 'insights', req.user))
    throw Object.assign(new Error('Receiving read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const db = await BaseModel.getDb();
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const range = reportWindow(question, receivedPeriod(question) || periodFrom(question), branchTimezone(branch), branch);
  const date = { $lte: range.end_date };
  if (range.start_date) date.$gte = range.start_date;
  const rows = await db
    .collection('stocklogs')
    .aggregate([
      {
        $match: {
          license: licenseId,
          branch_id: branchId,
          date,
          is_deleted: { $ne: true },
          action: 'Add',
          process: { $in: ['Add Receiving', 'Receive Purchase'] },
        },
      },
      {
        $set: {
          quantity: { $convert: { input: '$item_quantity', to: 'double', onError: 0, onNull: 0 } },
        },
      },
      { $match: { quantity: { $gt: 0 } } },
      { $sort: { date: 1, _id: 1 } },
      {
        $group: {
          _id: { $ifNull: [{ $toString: '$view_item_id' }, { name: '$item_name' }] },
          name: { $last: '$item_name' },
          quantity: { $sum: '$quantity' },
        },
      },
      { $sort: { quantity: -1, name: 1, _id: 1 } },
      { $limit: 51 },
    ])
    .toArray();
  const tableRows=rows.slice(0,50).map(row=>[row.name || 'Unnamed item',Number(row.quantity.toFixed(3))]);
  const coverage=branch.stock_management === true ? '' : '\nStock management is currently off. Check Receivings for purchase documents.';
  const summary=(rows.length ? 'Stock received for '+range.label+' (tracked items).'
    : 'No incoming items appear in the stock movement log for '+range.label+'.')+coverage;
  const answer=tableRows.length ? [summary,...tableRows.map(([name,quantity])=>'• '+name+' × '+quantity)].join('\n') : summary;
  return {
    intent: 'stock_received',
    mode: 'direct',
    period: range.period,
    scope: { branch_id: String(branchId) },
    answer:rows.length>50 ? answer+'\nShowing the first 50 items.' : answer,
    ...(tableRows.length ? {
      summary,
      presentation:{version:1,title:'Supplier deliveries',columns:['Item','Units received'],rows:tableRows,
        ...(rows.length>50 ? {note:'Showing the first 50 items by units received.'} : {})}
    } : {}),
    link: '#/receivings',
  };
}

module.exports = { matches, canRead, answer };
