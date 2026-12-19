'use strict';

const moment = require('moment-timezone');
const language = require('./ai-assist-receipt-language');
const days = new Map([
  ['today',0],['hoy',0],['hoje',0],
  ['yesterday',1],['ayer',1],['ontem',1],
]);
const normalize = text => text.normalize('NFC').trim().toLowerCase().replace(/\s+/gu,' ').replace(/[.!?]+$/u,'');
const clock = /(?:[01]?\d|2[0-3])(?::[0-5]\d|h(?:[0-5]\d)?)/;
const span = new RegExp('(?:between|entre(?: las)?|from|das) ('+clock.source+') (?:and|y|e|to|às) ('+clock.source+')|(?:before|antes de las|antes das) ('+clock.source+')','u');
const time = value => {
  const [hour,minute]=value.split(/[:h]/);
  return hour.padStart(2,'0')+':'+(minute || '00');
};

// Accept one complete time expression at the edge of a complete action.
// A missing date is a clarification, never permission to use the latest bill.
function parse(question) {
  const text=normalize(question);
  if(!span.test(text))return;
  const body=text.replace(/^(?:mira|desculpe(?: o movimento aqui)?(?:,? mas)?|por favor|please),? /u,'')
    .replace(/,? (?:please|por favor)$/u,'');
  const day=days.get(body.split(' ').at(-1));
  const request=day===undefined?body:body.slice(0,body.lastIndexOf(' '));
  const match=span.exec(request);
  if(!match)return;
  let action;
  if(match.index===0 && /^,? /.test(request.slice(match[0].length)))
    action=request.slice(match[0].length).replace(/^,? /,'');
  else if(match.index>0 && request[match.index-1]===' ' && match.index+match[0].length===request.length)
    action=request.slice(0,match.index-1);
  else return;
  const kind=language.operation(action);
  const full=/^(?:refund (?:the )?(?:latest|last|most recent) (?:receipt|bill|sale|transaction) in full|(?:prepare |process )?(?:a )?full refund (?:on|for) (?:the )?(?:last|latest|most recent) (?:receipt|bill|sale|transaction))$/.test(action);
  if(kind!=='refund' && !full)return;
  const start=match[1]?time(match[1]):'00:00',end=time(match[2]||match[3]);
  const locale=/^(?:antes das|das) | (?:e|às) /.test(match[0])?'pt':
    /^(?:antes de las|entre las) | y /.test(match[0])?'es':'en';
  return {field:'return',selectAll:true,window:{start,end,day,locale}};
}

function reply(question,previous) {
  const day=days.get(normalize(question));
  const pending=previous?.pending_receipt_window;
  if(day!==undefined && previous?.intent==='receipt_help' && pending)
    return {field:'return',selectAll:true,window:{...pending,day}};
}

async function constrain(req,db,filter,window,remember) {
  const {start,end,day,locale}=window;
  const valid=value=>typeof value==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  if(!valid(start)||!valid(end)||start>=end)
    return {answer:'Choose a start time before the end time on the same day, or enter the receipt number.'};
  const branch=await db.collection('branches').findOne({_id:filter.branch_id,license:filter.license},{projection:{time_zone:1}});
  const zone=branch?.time_zone||req.tenantContext.timeZone;
  if(!zone || !moment.tz.zone(zone))
    return {answer:'The outlet time zone is unavailable. Enter the receipt number to review this return.'};
  const outlet=String(filter.branch_id);
  if(window.outlet && (window.outlet!==outlet || window.zone!==zone))
    return {answer:'The outlet or time zone changed. Please specify the receipt and time again.'};
  if(day!==0 && day!==1) {
    if(!remember){
      const instructions={
        es:'El historial está desactivado. Incluye hoy o ayer al final de la solicitud completa. Ejemplo — Entre las '+start+' y '+end+', haz la devolución completa de todos los artículos del último comprobante ayer.',
        pt:'O histórico está desativado. Inclua hoje ou ontem no fim do pedido completo. Exemplo — Faça o estorno completo de todos os itens da venda mais recente das '+start+' às '+end+' ontem.',
        en:'Chat history is off. Include today or yesterday at the end of the full request. Example — Refund the latest receipt in full between '+start+' and '+end+' yesterday.',
      };
      return {answer:instructions[locale]||instructions.en};
    }
    const prompt={
      es:'¿Qué día busco desde las '+start+' hasta antes de las '+end+' ('+zone+')? Responde hoy o ayer.',
      pt:'Qual dia devo consultar das '+start+' até antes das '+end+' ('+zone+')? Responda hoje ou ontem.',
      en:'Which day should I check from '+start+' up to (excluding) '+end+' in '+zone+'? Reply today or yesterday.',
    };
    const choices={es:['Hoy','Ayer'],pt:['Hoje','Ontem'],en:['Today','Yesterday']};
    return {answer:prompt[locale]||prompt.en,suggestions:choices[locale]||choices.en,
      pending_receipt_window:{start,end,locale,outlet,zone}};
  }
  const date=moment.tz(zone).subtract(day,'days').startOf('day');
  // Intersect the staff session with the outlet day. Local wall time also
  // handles both occurrences of a repeated hour when daylight saving ends.
  const local={$dateToString:{date:'$date',timezone:zone,format:'%H:%M'}};
  filter.$and.push({date:{$gte:date.toDate(),$lt:date.clone().add(1,'day').toDate(),$lte:new Date()}},
    {$expr:{$and:[{$gte:[local,start]},{$lt:[local,end]}]}});
  return {label:date.format('YYYY-MM-DD')+' · '+start+'–'+end+' ('+zone+')'};
}

module.exports={parse,reply,constrain,isDay:question=>days.has(normalize(question))};
