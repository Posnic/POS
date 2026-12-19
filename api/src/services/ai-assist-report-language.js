'use strict';

// Reuse the POS calendar units for both live requests and short follow-ups.
// Match complete words only. In particular, do not treat a product code
// containing a date word as the operator's selection.
const calendar = {
  week: ['esta semana','essa semana','cette semaine','diese woche','dieser woche'],
  last_week: ['semana passada','semana pasada','semana anterior','semaine dernière','semaine passée','letzte woche','letzter woche','vergangene woche'],
  month: ['este mês','esse mês','este mes','ce mois','diesen monat','diesem monat'],
  last_month: ['mês passado','mes pasado','mês anterior','mes anterior','mois dernier','mois passé','letzten monat','letztem monat','vergangenen monat'],
  year: ['este ano','esse ano','este año','cette année','dieses jahr','diesem jahr'],
  last_year: ['ano passado','año pasado','ano anterior','año anterior','année dernière','année passée','letztes jahr','letztem jahr','vergangenes jahr'],
};
const aliases = new Map(Object.entries(calendar).flatMap(([unit,names])=>names.map(name=>[name,unit])));
const calendarWords = new RegExp('(?<![\\p{L}\\p{M}\\p{N}_-])(?:'+[...aliases.keys()].join('|').replaceAll(' ','\\s+')+')(?![\\p{L}\\p{M}\\p{N}_-])','gu');
function periods(phrase) {
  return Array.from(phrase.matchAll(calendarWords), match=>aliases.get(match[0].replace(/\s+/g,' ')));
}
function standalone(phrase) {
  return aliases.get(phrase.replace(/\s+/g,' ').replace(/^(?:el|la|o|a|le|no|na|im) /,''));
}

// A receipt amount and a coupon saving are different measures. Consume the
// complete request before selecting an unfiltered transaction average. A
// named cashier, tender, category, second period or discount stays with the
// planner. Never translate the original question or a person's name.
const transactionMean = [
  // An explicit receipt is the unit of measure, even when described as a
  // customer's bill. Distinct-customer spend has no receipt denominator.
  /^(?:(?:what's|what is|what was|show me|show) )?(?:the )?(?:average|mean|avg) (?:customer )?(?:bill|receipt|ticket|invoice)(?: size| value| amount)?(?: per (?:customer|buyer|shopper))?$/,
  /^(?:का |की )?(?:एक |हर )?(?:ग्राहक के )?(?:बिल|रसीद) (?:का|की) औसत(?: कितना (?:है|था))?$/u,
  /^(?:ka |ki )?(?:average|avg) (?:bill|receipt)(?: kitna (?:hai|tha))?(?: har customer ka)?$/u,
  /^(?:(?:what's|what is|show me|show) )?(?:the )?(?:average|mean|avg) ticket(?: size| value| amount)?(?:,? just the sale amounts)?$/,
  /^(?:qual (?:é|foi) |quanto (?:é|foi) |mostre |mostra )?(?:a |o )?(?:(?:média (?:do valor|dos valores)|valor médio) (?:por |dos? |das? )(?:cupons(?: fiscais)?|cupom(?: fiscal)?|recibos?|vendas?|transações|transação)|(?:ticket|tíquete) médio)$/,
  /^(?:cuál (?:es|fue) |muestra |muéstrame )?(?:el |la )?(?:(?:importe|valor|monto) (?:medio|promedio) (?:por |de los |de las )(?:tickets?|recibos?|ventas?|facturas?)|promedio del valor de cada cuenta de cliente|ticket (?:medio|promedio))$/,
  /^(?:quel (?:est|était) |quelle (?:est|était) |affiche )?(?:le |la )?(?:(?:montant moyen|valeur moyenne) (?:par |des |d'une? )(?:factures?|tickets?(?: de caisse)?|ventes?|transactions?|reçus?)|(?:ticket|panier) moyen)$/,
  /^(?:wie (?:hoch|groß) (?:ist|war) |zeige (?:mir )?)?(?:der |den )?(?:durchschnittliche[nr]? (?:bonwert|kassenbon|rechnungsbetrag)|durchschnittsbon)$/,
];
const customerMean = [
  /^(?:(?:what's|what is|what was|show|show me) )?(?:the )?(?:average|avg|mean) (?:sales|spend|spending|purchase value|revenue|amount spent) per (?:unique |distinct |identified )?(?:customer|buyer|shopper)$/,
  /^how much (?:did|does) (?:each|a) customer spend on average$/,
  /^(?:qual (?:é|foi) |mostre )?(?:a |o )?(?:média (?:do valor|de vendas)|valor médio|gasto médio) por cliente$/,
  /^(?:cuál (?:es|fue) |muestra )?(?:el |la )?(?:promedio (?:del valor|de ventas)|gasto medio|valor promedio) por cliente$/,
  /^(?:quel (?:est|était) )?(?:le )?(?:montant moyen|chiffre d'affaires moyen) par client$/,
];
function averageIntent(question) {
  const text=String(question || "").normalize('NFC').toLowerCase().replace(/[’‘]/g,"'").trim()
    .replace(/^[¿¡]/,'').replace(/[?!.]+$/,'').trim().replace(/\s+/gu,' ');
  // A trailing measure qualifier can follow the date in spoken requests.
  if (/^.+ ticket(?: size| value| amount)? (?:today|yesterday),? just the sale amounts$/.test(text))
    return averageIntent(text.replace(/,? just the sale amounts$/,''));
  const dates=[...text.matchAll(calendarWords),...text.matchAll(/\b(?:hoje|ontem|hoy|ayer|hier|aujourd'hui|heute|gestern|today|yesterday|aaj|(?:this|last) (?:week|month|year))\b|(?<![\p{L}\p{M}])आज(?![\p{L}\p{M}])/gu)];
  if (dates.length>1) return false;
  let body=text;
  if (dates.length===1) {
    const {index,0:token}=dates[0];
    if(index===0)body=text.slice(token.length).replace(/^,? /,'');
    else if(index+token.length===text.length)body=text.slice(0,index)
      .replace(/ (?:for|de|no|na|do|da|el|la|a|o|le|im|para|pour|en|del|du|des) $/,'').trim();
    else return false;
  }
  if (transactionMean.some(pattern=>pattern.test(body))) return 'receipt_average';
  if (customerMean.some(pattern=>pattern.test(body))) return 'customer_average';
}
function receiptAverage(question) {
  return averageIntent(question)==='receipt_average';
}
// An inclusive tender qualifier asks for a single sum. Consume the
// entire qualifier so exclusions, splits and named operators stay scoped.
function combinedSales(question) {
  const text=question.trim().toLowerCase().replace(/[’‘]/g,"'").replace(/\s+/g,' ').replace(/[.?!]+$/,'').trim();
  const inclusive=/,? (?:(?:encaissée?s? )?(?:par|avec) tous les (?:moyens|modes)(?: de paiement)?|tous (?:moyens|modes) de paiement confondus)$/.exec(text);
  if (inclusive) {
    const subject=text.slice(0,inclusive.index);
    return /^(?:(?:c'était combien|quel (?:est|était)|montre(?:-moi)?) )?(?:le )?(?:total des ventes|chiffre d'affaires|montant total des ventes) (?:hier|aujourd'hui)$/.test(subject);
  }
  const scope=/,? (?:(?:from|across|including|combining|with) )?(?:all (?:payment (?:methods|types|modes)|tenders)|every (?:payment (?:method|type|mode)|tender))(?: combined| included)?$/.exec(text);
  if (!scope) return false;
  const measure=text.slice(0,scope.index).replace(/(?: for)? (?:today|yesterday|(?:this|last) (?:week|month|year))(?: in total| total)?$/,'');
  return /^how much (?:did )?we (?:sell|take in|ring up)(?: in total)?$/.test(measure) ||
    /^(?:(?:what(?: is| was| were|['’]s)|show(?: me)?|give me) )?(?:the |our )?(?:total|combined|overall) (?:sales(?: amount)?|revenue|turnover)$/.test(measure);
}

// Match the complete subject and measure. Stock below reorder and stocked
// products without sales require different data and permissions.
function inventoryIntent(question) {
  const text=question.normalize('NFC').trim().toLowerCase().replace(/\s+/gu,' ').replace(/[?!.]+$/,'').trim();
  if (/^(?:(?:what|which)(?: of our)?|show(?: me)?(?: the)?|list(?: the)?) (?:items|products|skus) (?:(?:do )?we (?:have|got) |(?:are )?(?:still )?)in stock(?:,? (?:but |that |and )?)(?:didn['’]?t sell(?: any| at all)?|did not sell(?: any)?|had (?:zero|no) sales|sold (?:none|nothing)) (?:today|yesterday|(?:this|last) (?:week|month|year))$/.test(text)) return 'no_sale_items';
  if (/^(?:quais )?(?:produtos|itens) (?:estão )?em estoque,? (?:mas |que )?não (?:venderam (?:nada|nenhuma unidade)|tiveram vendas) (?:hoje|ontem)$/u.test(text)) return 'no_sale_items';
  if (/^(?:தற்போது |இப்போது )?(?:ரீஆர்டர் லெவலை|மறுஆர்டர் அளவை|மறு ஆர்டர் அளவை) விட (?:குறைவா|குறைவாக) (?:இருக்கிற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்) (?:எவை|என்ன)$/u.test(text)) return 'low_stock';
  if (/^(?:இன்று|இன்றைக்கு|இன்னைக்கு|நேற்று) (?:ஒண்ணும்|எதுவும்|ஒன்றும்) (?:விற்காத|விற்பனையாகாத),? (?:ஆனா |ஆனால் )?(?:ஸ்டாக்ல|இருப்பில்|கையிருப்பில்) (?:இருக்கிற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்) (?:எவை|என்ன)$/u.test(text)) return 'no_sale_items';
}
module.exports={periods,standalone,receiptAverage,averageIntent,inventoryIntent,combinedSales};
