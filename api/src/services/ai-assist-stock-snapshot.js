'use strict';

// A snapshot can answer a question about current levels, never a transition
// into low stock. Match the complete scope, including any trailing modifiers.
const germanThreshold='unter (?:(?:dem|ihrem) (?:mindestbestand|meldebestand|bestellpunkt)|der (?:nachbestellgrenze|nachbestellmenge))';
const thresholds = [
  /^(?:which|what) (?:products|items|goods) (?:are|sit) (?:currently )?(?:under|below) (?:their|the) (?:reorder (?:points?|levels?)|minimum stock levels?)$/,
  /^(?:show|list)(?: me)? (?:all )?(?:items|products) (?:under|below) (?:their|the) (?:reorder (?:points?|levels?)|minimum stock levels?)$/,
  new RegExp('^(?:was liegt|welche (?:artikel|produkte) (?:liegen|sind)) '+germanThreshold+'$'),
  new RegExp('^(?:zeig|zeige) mir,? was '+germanThreshold+' liegt$'),
  /^(?:quais (?:produtos|itens) (?:estão|estao)|(?:me )?mostra (?:o que|quais (?:produtos|itens)) (?:está|tá|estão)) abaixo do (?:ponto|nível) de reposição$/,
  /^(?:quels (?:articles|produits) sont|montre-moi ce qui (?:est|se trouve)) (?:sous le|en dessous du) seuil de réappro(?:visionnement)?$/,
  /^¿?(?:qué (?:productos|artículos) están|muéstrame (?:los )?(?:productos|artículos)) (?:por debajo de|bajo) (?:su |el )?(?:punto de (?:reposición|pedido)|nivel mínimo)$/,
  /^(?:कौन से|कौन-कौन से) (?:सामान|उत्पाद|आइटम) (?:रीऑर्डर (?:लेवल|पॉइंट)|न्यूनतम स्टॉक) से (?:कम|नीचे) हैं$/,
];
const current = [
  /^(?:which|what) (?:items|products|goods) are (?:running )?low (?:on|in) stock$/,
  /^(?:show|list)(?: me)? (?:all )?low[ -]stock(?: (?:items|products))?$/,
];
const day=/(?<![\p{L}\p{M}])(?:today|heute|hoje|aujourd'hui|hoy|आज)(?![\p{L}\p{M}])/gu;
// Allow a conversational lead or a restatement of the same scope.
// Retain unknown context so a location, exclusion or time cannot disappear.
const opening=/^(?:(?:what (?:needs restocking|is running low)|was braucht nachschub|(?:tá|está) faltando o qu[eê](?: aqui)? no estoque)(?:, (?:mano|amigo))?[.?] |(?:please|bitte|por favor|s'il te plaît),? )/;
const closing=/(?:, (?:bitte|hab (?:das |ich (?:grad |gerade )?)im blick|por favor|please|s'il te plaît)|,? là tout de suite| right now)$/;
function snapshot(question) {
  const text=question.normalize('NFC').toLowerCase().replace(/[’‘]/gu,"'").trim()
    .replace(/[.!?]+$/u,'').replace(/\s+/gu,' ').trim();
  const dates=text.match(day) || [];
  if(dates.length>1)return;
  const subject=text.replace(day,'').replace(/ +/g,' ').trim()
    .replace(opening,'').replace(closing,'');
  if(thresholds.some(pattern=>pattern.test(subject)))return {below:true};
  if(current.some(pattern=>pattern.test(subject)))return {below:false};
}
module.exports={snapshot};
