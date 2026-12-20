'use strict';

const moment = require('moment-timezone');

function minutes(input) {
  const m=/^(\d{1,2})(?::([0-5]\d))?(?:\s*([ap])\.?m\.?)?$/.exec(input);
  if (!m || (m[3] ? +m[1]<1 || +m[1]>12 : !m[2] || +m[1]>23)) return null;
  const hour=m[3] ? +m[1]%12 + (m[3]==='p'?12:0) : +m[1];
  return hour*60+Number(m[2]||0);
}

// Consume the entire subject so extra product, staff or outlet filters never
// disappear while extracting a time. A missing clock is not midnight.
function parse(question) {
  const text=question.normalize('NFC').trim().toLowerCase().replace(/’/g,"'").replace(/\s+/g,' ')
    .replace(/[?!.]+$/,'').trim().replace(/^(?:hey|hi)[, ]+/,'').replace(/^just checking[, —:-]+/,'');
  const match=/^(.+?) (since|between|from) (.+)$/.exec(text);
  if(!match || !/\d|this morning|opening at/.test(match[3]))return;
  if (/^\d{4}-\d\d-\d\d\b/.test(match[3]))return;
  const days=text.match(/\b(?:today|yesterday)\b/g)||[];

  const subject=match[1].replace(/ (?:today|yesterday)$/,'');
  if(!/^(?:(?:please )?(?:show|list|find)(?: me)? )?(?:all )?unsold (?:stock|products|items|skus)$/.test(subject) &&
     !/^(?:(?:which|what|list|show) (?:in-stock |stocked )?(?:items|products|skus)(?: in stock)?|anything(?: still)?(?: sitting)? on (?:the )?shelves) (?:with |had |have had )?(?:no sales|zero sales|zero units sold|haven't sold|didn't sell|did not sell)$/.test(subject) &&
     require('./ai-assist-report-language').inventoryIntent(subject+' today')!=='no_sale_items')return;
  const unclear={clarify:true,period:days[0]||'today'};
  if (days.length>1 || days[0]==='yesterday' && /\bnow$/.test(text))return unclear;
  let interval=match[3].replace(/ (?:today|yesterday)$/,'').replace(/^(?:we opened|opening) at /,'');
  if(match[2]==='since')interval=interval.replace(/ (?:until|to|till) now$/,'');
  const times=interval.split(match[2]==='between'?/ and /:/ (?:until|to|till) /);
  const [start,end]=times.map(minutes);
  if(start===null || end===null || times.length>2 || (end===undefined && match[2]!=='since') ||
     (end!==undefined && end<=start))return unclear;
  return {period:days[0]||'today',start,end};
}

// Resolve local wall times on the requested date. Reject missing or repeated
// times at DST transitions rather than silently selecting a different hour.
function resolve(window,day,zone,now=Date.now()) {
  const date=moment.tz(day.start_date,zone).format('YYYY-MM-DD');
  const offsets=new Set([moment.tz(day.start_date,zone).utcOffset(),moment.tz(day.end_date,zone).utcOffset()]);
  function instant(minute) {
    const wall=Date.parse(date+'T00:00:00Z')+minute*60000;
    const matches=[...offsets].map(offset=>wall-offset*60000)
      .filter(ms=>ms+moment.tz(ms,zone).utcOffset()*60000===wall);
    return matches.length===1?matches[0]:NaN;
  }
  const start=instant(window.start);
  const end=window.end===undefined?Math.min(+new Date(day.end_date),now):instant(window.end)-1;
  if(!(start<=end && end<=now))return;
  return {start_date:new Date(start),end_date:new Date(end)};
}

function label(range,zone) {
  const until=+new Date(range.end_date)+1;
  const clock=ms=>moment.tz(ms,zone).format('HH:mm:ss.SSS').replace(/\.000$/,'').replace(/:00$/,'');
  const finish=moment.tz(until,zone).isSame(range.start_date,'day')?clock(until):'midnight next day';
  return moment.tz(range.start_date,zone).format('D MMM YYYY')+' from '+clock(range.start_date)+
    ' until '+finish+' (exclusive, '+zone+')';
}

function reply(question) {
  const text=question.trim().toLowerCase().replace(/^(?:since|from|desde|depuis|à partir de|a partir das) /,'');
  const start=minutes(text);
  if(start!==null)return {period:'today',start};
}

function morning(text) {
  const languages={
    es:/^(?:oye,? )?(?:entre lo que (?:aún )?tenemos en stock,? ¿?cuáles|¿?qué productos en stock) no (?:han vendido nada|se han vendido) desde esta mañana(?: hasta ahora)?$/,
    fr:/^(?:dites-moi,? )?(?:parmi les (?:produits|articles) en stock,? lesquels|quels (?:produits|articles) en stock) n'ont (?:pas eu de vente|eu aucune vente) depuis ce matin jusqu'à maintenant$/,
    pt:/^(?:ah,? )?(?:nesse movimento todo,? )?(?:me diz uma coisa[: ,]+)?quais (?:produtos|itens) (?:que temos )?em estoque não (?:saíram|venderam) (?:nem uma unidade|nada) desde (?:hoje de manhã|esta manhã)(?: até agora)?$/,
  };
  for(const [locale,pattern] of Object.entries(languages)){
    if(pattern.test(text))return {key:'unsold',period:'today',locale,morning:true};
  }
}
module.exports={parse,resolve,label,reply,morning};
