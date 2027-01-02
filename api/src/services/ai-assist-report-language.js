'use strict';

// Reuse the POS calendar units for both live requests and short follow-ups.
// Match complete words only. In particular, do not treat a product code
// containing a date word as the operator's selection.
const calendar = {
  yesterday: [
    'día anterior',
    'día de ayer',
    'dia anterior',
    'dia de ontem',
    'jour précédent',
    'journée précédente',
    'gestrigen tag',
    'vortag',
  ],
  today: [
    'día de hoy',
    'desde que empezó el día',
    'desde el inicio del día',
    'dia de hoje',
    'journée en cours',
    'depuis le début de la journée',
    'heutigen tag',
  ],
  week: ['esta semana', 'essa semana', 'cette semaine', 'diese woche', 'dieser woche'],
  last_week: [
    'semana passada',
    'semana pasada',
    'semana anterior',
    'semaine dernière',
    'semaine passée',
    'letzte woche',
    'letzter woche',
    'vergangene woche',
  ],
  month: ['este mês', 'esse mês', 'este mes', 'ce mois', 'diesen monat', 'diesem monat'],
  last_month: [
    'mês passado',
    'mes pasado',
    'mês anterior',
    'mes anterior',
    'mois dernier',
    'mois passé',
    'letzten monat',
    'letztem monat',
    'vergangenen monat',
  ],
  year: ['este ano', 'esse ano', 'este año', 'cette année', 'dieses jahr', 'diesem jahr'],
  last_year: [
    'ano passado',
    'año pasado',
    'ano anterior',
    'año anterior',
    'année dernière',
    'année passée',
    'letztes jahr',
    'letztem jahr',
    'vergangenes jahr',
  ],
};
const aliases = new Map(
  Object.entries(calendar).flatMap(([unit, names]) => names.map((name) => [name, unit]))
);
const calendarWords = new RegExp(
  '(?<![\\p{L}\\p{M}\\p{N}_-])(?:' +
    [...aliases.keys()].join('|').replaceAll(' ', '\\s+') +
    ')(?![\\p{L}\\p{M}\\p{N}_-])',
  'gu'
);
function periods(phrase) {
  const units = Array.from(phrase.matchAll(calendarWords), (match) =>
    aliases.get(match[0].replace(/\s+/g, ' '))
  );
  const subject = phrase
    .replace(/[’‘]/g, "'")
    .trim()
    .split(/[,\u2014\u2013-] *(?=(?:cash|card|upi)\b)/u, 1)[0]
    .trim()
    .replace(/[?!.]+$/, '');
  if (dayToDateSubject.test(subject)) units.push('today');
  return units;
}
function standalone(phrase) {
  return aliases.get(phrase.replace(/\s+/g, ' ').replace(/^(?:el|la|o|a|le|no|na|im) /, ''));
}

// A receipt amount and a coupon saving are different measures. Consume the
// complete request before selecting an unfiltered transaction average. A
// named cashier, tender, category, second period or discount stays with the
// planner. Never translate the original question or a person's name.
const transactionMean = [
  /^how much (?:are|were) we averaging (?:per|for each) (?:receipt|transaction|bill|sale|checkout|ticket)$/,
  /^(?:har (?:ek )?(?:customer|buyer|grahak) ne )?(?:average|avg|ausat) kitna kharch(?:a)? kiya(?: hai| tha)? (?:bill|receipt|transaction|invoice) ke hisa{1,2}b se$/,
  /^how much (?:are (?:people|customers|shoppers) spending|do (?:people|customers|shoppers) spend) on average (?:per|for each) (?:bill|sale|receipt|transaction|checkout)$/,
  /^(?:(?:what's|what is|what was|show me|show) )?(?:the )?(?:average|mean|avg) (?:amount spent|spend|amount|value|sales|revenue) (?:per|for each) (?:sale|checkout|transaction|invoice|ticket|bill|receipt)$/,
  /^(?:एक |हर )?औसत (?:बिल|रसीद) (?:में|पर) कितन[ाी] (?:खर्च|राशि|पैसा) (?:आया|था|हुआ|है|थी)$/u,
  // An explicit receipt is the unit of measure, even when described as a
  // customer's bill. Distinct-customer spend has no receipt denominator.
  /^(?:(?:what's|what is|what was|show me|show) )?(?:the )?(?:average|mean|avg) (?:customer )?(?:bill|receipt|ticket|invoice)(?: size| value| amount)?(?: per (?:customer|buyer|shopper))?$/,
  /^(?:का |की )?(?:एक |हर )?(?:ग्राहक के )?(?:बिल|रसीद) (?:का|की) औसत(?: कितना (?:है|था))?$/u,
  /^(?:ka |ki )?(?:average|avg) (?:bill|receipt)(?: kitna (?:hai|tha))?(?: har customer ka)?$/u,
  /^(?:(?:what's|what is|show me|show) )?(?:the )?(?:average|mean|avg) ticket(?: size| value| amount)?(?:,? just the sale amounts)?$/,
  /^(?:qual (?:é|foi) |quanto (?:é|foi) |mostre |mostra )?(?:a |o )?(?:(?:média(?: do valor| dos valores)?|valor médio) (?:por |dos? |das? )(?:cupons(?: fiscais)?|cupom(?: fiscal)?|recibos?|vendas?|transações|transação)|(?:ticket|tíquete) médio)$/,
  /^(?:(?:cuál|cuánto) (?:es|fue) |muestra |muéstrame )?(?:el |la )?(?:promedio por (?:tickets?|recibos?|ventas?|facturas?)|(?:importe|valor|monto) (?:medio|promedio) (?:por |de los |de las )(?:tickets?|recibos?|ventas?|facturas?)|promedio del valor de cada cuenta de cliente|ticket (?:medio|promedio))$/,
  /^(?:quel (?:est|était) |quelle (?:est|était) |affiche )?(?:le |la )?(?:(?:montant moyen|valeur moyenne) (?:par |des |d'une? )(?:factures?|tickets?(?: de caisse)?|ventes?|transactions?|reçus?)|moyenne des (?:tickets|ventes|reçus) par transaction|(?:ticket|panier) moyen)$/,
  /^(?:wie (?:hoch|groß) (?:ist|war) |zeige (?:mir )?)?(?:der |den )?(?:durchschnittliche[nr]? (?:bonwert|kassenbon|rechnungsbetrag)|durchschnittsbon)$/,
];
const customerMean = [
  /^(?:(?:what's|what is|what was|show|show me) )?(?:the )?(?:average|avg|mean) (?:sales|spend|spending|purchase value|revenue|amount spent) per (?:unique |distinct |identified )?(?:customer|buyer|shopper)$/,
  /^how much (?:did|does) (?:each|a) (?:unique |distinct |identified )?(?:customer|shopper|buyer) spend on average$/,
  /^(?:qual (?:é|foi) |mostre )?(?:a |o )?(?:média (?:do valor|de vendas)|valor médio|gasto médio) por cliente$/,
  /^(?:cuál (?:es|fue) |muestra )?(?:el |la )?(?:promedio (?:del valor|de ventas)|gasto medio|valor promedio) por cliente$/,
  /^(?:quel (?:est|était) )?(?:le )?(?:montant moyen|chiffre d'affaires moyen) par client$/,
];
// Include guests only when the question already identifies a receipt
// denominator. Never remove a name, payment restriction or date here.
const allBuyers = [
  /,? (?:including|counting) (?:both )?(?:walk[- ]ins and (?:regulars|regular customers)|(?:regulars|regular customers) and walk[- ]ins)$/,
  /,? वॉक[- ]इन और (?:नामांकित|पंजीकृत) ग्राहक (?:सब |सभी )?मिलाकर$/u,
  /,? (?:incluindo|contando|considerando) (?:todo mundo que passou(?: no caixa| na loja| aqui)?|todos os clientes(?: que (?:passaram(?: no caixa| na loja| aqui)?|entraram na loja))?|clientes que (?:só )?passaram (?:na loja|no caixa))$/u,
  /,? (?:including|counting) (?:all customers(?: and walk-ins)?|(?:all )?walk-ins|every walk[- ]in and (?:sale|transaction|receipt|bill)(?: so far)?|customers who (?:just )?walked in)$/u,
];
// Read only an explicit output unit. Prices, product names and tender
// filters are not requests to convert the outlet's reporting currency.
const currencyNames = new Map([
  ['rupees', 'INR'],
  ['indian rupees', 'INR'],
  ['₹', 'INR'],
  ['us dollars', 'USD'],
  ['euros', 'EUR'],
  ['€', 'EUR'],
  ['pounds sterling', 'GBP'],
  ['£', 'GBP'],
  ['dollars', 'ambiguous'],
  ['$', 'ambiguous'],
  ['pounds', 'ambiguous'],
]);
const isoCurrencies = new Set(Intl.supportedValuesOf?.('currency') || ['INR', 'USD', 'EUR', 'GBP']);
function reportCurrencies(question) {
  const text = question.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (
    !/\b(?:sales?|revenue|turnover|average|profit|earnings|expenses?|tax|totals?|takings|bills?|salesperson|payments?|income|valuation)\b/iu.test(
      text
    )
  )
    return { units: [], subject: text };
  const units = new Set();
  let subject = text;
  for (const match of text.matchAll(
    /(?:\b(?:in|into|to|as|and|or) |[,/] *)(indian rupees|us dollars|pounds sterling|rupees|dollars|euros|pounds|[a-z]{3}|[$₹£€])(?=[\s,.!?/]|$)/giu
  )) {
    if (!units.size && /^(?:and |or |[,/])/i.test(match[0])) continue;
    const name = match[1].toLowerCase();
    // ALL and TOP are also ISO codes. Keep ordinary report qualifiers.
    if (/^(?:all|top)$/u.test(name) && /^ +[a-z]/i.test(text.slice(match.index + match[0].length)))
      continue;
    const value = currencyNames.get(name) || name.toUpperCase();
    if (
      !currencyNames.has(name) &&
      ![
        'inr',
        'usd',
        'eur',
        'gbp',
        'aud',
        'cad',
        'nzd',
        'sgd',
        'kwd',
        'aed',
        'jpy',
        'chf',
        'cny',
      ].includes(name) &&
      match[1] !== value
    )
      continue;
    if (value !== 'ambiguous' && !isoCurrencies.has(value)) continue;
    units.add(value);
    if (/^in /i.test(match[0]) && /^[?.!]*$/.test(text.slice(match.index + match[0].length)))
      subject = text.slice(0, match.index).replace(/,? +$/, '');
  }
  return { units: [...units], subject };
}

function averageIntent(question) {
  const text = String(question || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/^[¿¡]/, '')
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/\s+/gu, ' ');
  // Keep the calendar unit. Only absorb progress wording attached to it.
  const scoped = text
    .replace(/^(?:so|well|all right), /, '')
    .replace(/\bso far (today|this (?:week|month|year))\b/g, '$1')
    .replace(/, (?:che|por favor|hein)$/u, '')
    .replace(/ (?:hoy )?hasta ahora$/u, ' hoy')
    .replace(/\b(today|this (?:week|month|year)) so far\b/g, '$1')
    .replace(/\baaj ab tak\b/g, 'aaj');
  // The explicit denominator distinguishes a purchase average from
  // lifetime or period spending per identified customer.
  if (
    /^wie (?:viel|viel geld) hat (?:der durchschnittskunde|ein kunde im durchschnitt|ein durchschnittlicher kunde) (?:heute|gestern) (?:pro|je) (?:einkauf|bon|transaktion) (?:bezahlt|ausgegeben)$/.test(
      scoped
    )
  )
    return 'receipt_average';
  for (const suffix of allBuyers) {
    const match = suffix.exec(scoped);
    if (!match) continue;
    // In Portuguese, a purchase is a sale only from the customer's perspective.
    const measure = scoped.slice(0, match.index);
    const unit = /clientes/u.test(match[0])
      ? measure.replace(/\bpor compra\b/u, 'por venda')
      : measure;
    return averageMeasure(unit) === 'receipt_average' ? 'receipt_average' : undefined;
  }
  return averageMeasure(scoped);
}
function averageMeasure(text) {
  text = text.replace(/, end to end$/, '');
  // Require an explicit bill unit and a single day. Leave tender and buyer
  // qualifiers intact for the more specific reports.
  if (
    /^(?:आज|बीते कल) (?:का |की )?औसत (?:बिल|रसीद|लेनदेन) (?:खर्च|राशि|मूल्य|भुगतान)(?: (?:क्या|कितना|कितनी) (?:है|था|थी))?।?$/u.test(
      text
    ) ||
    /^(?:இன்று|நேற்று) சராசரி (?:பில்|ரசீது|பரிவர்த்தனை) (?:தொகை|மதிப்பு)(?: (?:எவ்வளவு|என்ன))?$/u.test(
      text
    )
  )
    return 'receipt_average';
  // The denominator is the bill even when the speaker mentions a buyer.
  if (
    /^(?:आज|बीते कल) (?:का |की )?(?:हर|प्रति|प्रत्येक) (?:बिल|रसीद|लेनदेन)(?: पर)? (?:ग्राहक का )?औसत (?:खर्च|भुगतान|मूल्य)(?: ग्राहक का)? (?:क्या|कितना) (?:है|था)।?$/u.test(
      text
    )
  )
    return 'receipt_average';
  // A frequency word can modify the transaction, not the time window.
  if (
    /^(?:हर|प्रति|प्रत्येक) (?:लेनदेन|बिल|रसीद)(?: के अनुसार)? (?:आज|बीते कल) (?:का|की) औसत (?:रसीद|बिल|बिक्री) (?:कुल|राशि|मूल्य) (?:क्या|कितना|कितनी) (?:है|था|थी)$/u.test(
      text
    )
  )
    return 'receipt_average';
  // A trailing measure qualifier can follow the date in spoken requests.
  if (/^.+ ticket(?: size| value| amount)? (?:today|yesterday),? just the sale amounts$/.test(text))
    return averageIntent(text.replace(/,? just the sale amounts$/, ''));
  const dates = [
    ...text.matchAll(calendarWords),
    ...text.matchAll(
      /\b(?:hoje|ontem|hoy|ayer|hier|aujourd'hui|heute|gestern|today|yesterday|aaj|(?:this|last) (?:week|month|year))\b|(?<![\p{L}\p{M}])आज(?![\p{L}\p{M}])/gu
    ),
  ];
  if (dates.length > 1) return false;
  let body = text;
  if (dates.length === 1) {
    const { index, 0: token } = dates[0];
    if (index === 0) body = text.slice(token.length).replace(/^,? /, '');
    else if (index + token.length === text.length)
      body = text
        .slice(0, index)
        .replace(/ (?:for|de|no|na|do|da|el|la|a|o|le|im|para|pour|en|del|du|des) $/, '')
        .trim();
    else return false;
  }
  // Only a purchase explicitly made by shoppers is a checkout. Resolve
  // the complete unit after removing the date, before testing buyer spend.
  const checkoutMeasure = body
    .replace(/^(?:y )?(?:el )?promedio por cuenta en las ventas$/u, 'promedio por venta')
    .replace(/média por conta nos pedidos$/u, 'média por recibo')
    .replace(/ (per|for each) (?:customer|buyer|shopper) purchase$/u, ' $1 transaction')
    .replace(/ por compra (?:dos|de todos os) clientes$/u, ' por venda')
    .replace(/ por compra (?:de los|de todos los) clientes$/u, ' por venta')
    .replace(/ par achat (?:des|de tous les) clients$/u, ' par vente');
  if (transactionMean.some((pattern) => pattern.test(checkoutMeasure))) return 'receipt_average';
  // In "per buyer across receipts" the receipts are the source. Keep
  // the buyer as denominator, and leave any filtered subset to the planner.
  const buyerMeasure = body.replace(
    / (?:on|across) (?:all )?(?:their )?(?:receipts|bills|invoices|transactions|purchases)$/,
    ''
  );
  if (customerMean.some((pattern) => pattern.test(buyerMeasure))) return 'customer_average';
}
function receiptAverage(question) {
  return averageIntent(question) === 'receipt_average';
}
// A completed register movement supplies tense for "kal". A forecast,
// open-ended register balance or individual payment method must not do so.
function recordedRegisterTotal(question) {
  const text = question
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[?!.]+$/, '');
  if (
    /^(?:kal|aaj) (?:(?:pura|poora|pure|poore) din (?:mein |me )?)?kitn[ae] total bech diya (?:sab|sabhi|saare) (?:payment )?(?:methods?|modes?) se$/.test(
      text
    )
  )
    return true;
  // "gaye" is past tense. Keep the time, till and inclusive tender
  // qualifiers together so a cash balance never becomes a sales total.
  if (
    /^(?:kal|aaj) (?:(?:pure|poore) din (?:mein|me|ka|ki) )?kitn[ae] total (?:paise|rupaye) (?:register|till) (?:mein|me) (?:gaye|aaye),? (?:sab|sabhi|saare) (?:tariko|tareekon|tarikon|payment methods) se$/.test(
      text
    )
  )
    return true;
  return /^(?:kal|aaj) (?:(?:pura|poora|pure|poore) din (?:me|mein) )?kitna total (?:register|till) (?:mein|me) (?:gaya|aaya|aya) (?:sab|sabhi|saare) (?:tarah ke )?payments? (?:mein|me|milakar)$/.test(
    text
  );
}

// An inclusive tender qualifier asks for a single sum. Consume the
// entire qualifier so exclusions, splits and named operators stay scoped.
// Trading hours and calendar dates need not coincide. Bind the requested
// measure before offering a full-day alternative, never discard other filters.
// A calendar report cannot represent a partial business day. Distinguish
// a requested time interval from grouping an entire day by hour.
function clockFilter(text) {
  return /(?<![\p{L}\p{N}])(?:[01]?\d|2[0-3])(?::[0-5]\d|h(?:[0-5]\d)?|\s*[ap]\.?m\.?)(?![\p{L}\p{N}])|(?:^|\s)(?:entre|zwischen|between|from|de|das|von)\s+(?:[01]?\d|2[0-3])\s+(?:e|y|und|and|to|at[eé]|às|bis)\s+(?:[01]?\d|2[0-3])\s+(?:horas?|uhr|heures?|[ap]\.?m\.?)(?!\p{L})/iu.test(
    text
  );
}

// Parse clock bounds separately from the requested measure. Keep only complete
// product-ranking subjects, so revenue, channel and employee qualifiers cannot
// silently become a ranking of all products by units.
// Move a leading time clause behind its subject only when both endpoints
// are present. Leave the rest of the request intact for scope validation.
function clockLast(text) {
  const lead =
    /^((?:between|from|entre|de|das|zwischen) (?:las |as )?\d[^,]{0,40}), *¿?(.+)$/u.exec(text);
  const ordered = lead ? lead[2] + ' ' + lead[1] : text;
  return ordered.replace(/ entre (?:las|as) (?=\d)/, ' entre ');
}

function rankingHours(question) {
  if (!/\d/.test(question)) return;
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/^(?:hey|hi|oye|mira|also)[, ]+/, '')
    .replace(
      /^(?:just checking|hier ist ganz schön was los|dá uma olhada(?: aí)?(?:, por favor)?|por favor)[,: \u2014\u2013-]+/,
      ''
    )
    .replace(
      /^(?:haben sie kurz zeit\?|ah,? nesse (?:horário movimentado|movimento todo),|just (?:had )?a quick (?:one|question)[,:\u2014\u2013-]) */,
      ''
    )
    .replace(/^dites-moi,? /, '')
    .replace(/^¿/, '');
  const match =
    /^(.+?) (between|from|entre|das|zwischen|de) (?=\d)(.+?)(?: (today|yesterday|hoje|ontem|hoy|ayer|heute|gestern|hier|aujourd'hui))?$/u.exec(
      clockLast(text)
    );
  if (!match) return;
  const [, phrase, operator, interval, after] = match;
  // A French day qualifier can introduce the measure before the clock range.
  const daily = /^parmi toutes les ventes (de la journée|d'hier|d'aujourd'hui), (.+)$/.exec(phrase);
  const before = / (today|yesterday|hoje|ontem|hoy|ayer|heute|gestern|hier|aujourd'hui)$/u.exec(
    phrase
  );
  if (daily && (before || after)) return;
  const subject = daily ? daily[2] : before ? phrase.slice(0, before.index) : phrase;
  const period = /^(?:yesterday|ontem|ayer|gestern|hier)$/.test(
    after || before?.[1] || (daily?.[1] === "d'hier" ? 'hier' : '')
  )
    ? 'yesterday'
    : 'today';
  const scope = quantityLeaderScope(subject + ' ' + period);
  let locale;
  if (
    /^(?:lequel de (?:vos|nos) (?:articles|produits)|quel (?:produit|article)) a eu le plus d'unités (?:écoulées|vendues)$/.test(
      subject
    )
  )
    locale = 'fr';
  else if (daily) return;
  else if (
    scope ||
    unitsLeader(subject + ' ' + period) ||
    /^(?:(?:please )?(?:show|list)(?: me)? (?:the )?)?(?:top|best[- ]selling) (?:items|products|skus)(?: by (?:units|quantity))?$/.test(
      subject
    ) ||
    /^(?:what|which (?:product|item|sku)) sold (?:the )?most(?: units)?$/.test(subject)
  )
    locale = 'en';
  else if (
    /^(?:qual (?:foi )?o (?:produto|item) que mais (?:saiu|vendeu)|qual (?:produto|item) (?:foi )?mais vendido)$/.test(
      subject
    )
  )
    locale = 'pt';
  else if (
    /^(?:qué (?:producto|artículo) (?:se vendió más|fue el más vendido)|productos más vendidos|cuál (?:es|fue) el (?:producto|artículo) que más unidades (?:movió|vendió))$/.test(
      subject
    )
  )
    locale = 'es';
  else if (
    /^(?:quel (?:produit|article) (?:s'est le plus vendu|a été le plus vendu)|produits les plus vendus)$/.test(
      subject
    )
  )
    locale = 'fr';
  else if (
    /^was (?:war|ist)$/.test(subject) &&
    / (?:das meistverkaufte produkt|der meistverkaufte artikel)$/.test(interval)
  )
    locale = 'de';
  else if (
    /^welche[rs] (?:produkt|artikel) (?:wurde|kam)$/.test(subject) &&
    / (?:am häufigsten raus|am meisten verkauft)$/.test(interval)
  )
    locale = 'de';
  else return;
  const range =
    locale !== 'de'
      ? interval
      : interval.replace(
          / (?:am häufigsten raus|am meisten verkauft|das meistverkaufte produkt|der meistverkaufte artikel)$/,
          ''
        );
  if (!/(?:\d|[ap]\.?m\.?|h|uhr|horas?)$/.test(range)) return;
  const parts = range.split(
    operator === 'between'
      ? / and /
      : operator === 'from'
        ? / (?:to|until) /
        : operator === 'zwischen'
          ? / und /
          : operator === 'entre'
            ? / (?:e|et|y) /
            : / (?:às|a|à) /
  );
  const times = require('./ai-assist-stock-window').bounds(parts);
  if (!times || (before && after)) return { clarify: true, period, locale };
  return { ...times, period, category: scope?.category, locale };
}

// Parse the measure and both endpoints together. A named opening time
// is not midnight and bare clock numbers have no reliable meridiem.
function salesHours(question) {
  if (!/\d/.test(question)) {
    if (/yesterday/i.test(question) && require('./ai-assist-daily-measure').sameClock(question))
      return { intent: 'recorded_total', period: 'yesterday', start: 0, sameClock: true };
    return;
  }
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/gu, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .replace(/^(?:hey|hi|oye|mira|dites-moi)[, ]+/, '')
    .replace(/^(?:just wondering|quick q(?:uestion)?|just checking)[,: \u2014\u2013-]+/, '')
    .replace(/^¿/, '');
  const ordered = clockLast(text).replace(
    /(bénéfice brut(?: des ventes)?) (?:d'|de )(aujourd'hui|hier)(?:,? hors frais)? (?=entre |de )/,
    '$1 $2 '
  );
  const range =
    /^(.+?),? (today|yesterday|hoy|ayer|hier|aujourd'hui|ce matin|hoje|ontem),? (between|from|entre|das|de) (\d.+)$/.exec(
      ordered
    );
  if (!range) return;
  const [, subject, date, operator, interval] = range;
  let intent;
  if (
    /^(?:(?:what (?:is|was)|show(?: me)?|give me) )?(?:the |our )?(?:total (?:sales|take|takings|turnover|revenue)|sales total)(?: (?:from|across|including) all (?:payments|payment methods|tenders))?(?: for)?$/.test(
      subject
    ) ||
    /^(?:(?:cuál (?:fue|es)|muestra) )?(?:el )?(?:total de ventas|ventas totales)(?: de)?$/.test(
      subject
    ) ||
    /^(?:(?:quel (?:est|était)|montre) )?(?:le )?total des ventes$/.test(subject) ||
    /^(?:(?:qual (?:foi|é)|mostre) )?(?:o )?total (?:das|de) vendas$/.test(subject)
  )
    intent = 'recorded_total';
  else if (
    /^(?:(?:quel (?:est|était)|montre) )?(?:le )?(?:montant moyen par (?:ticket|transaction)|ticket moyen)$/.test(
      subject
    ) ||
    /^(?:(?:cuál (?:fue|es)|muestra) )?(?:el )?(?:ticket medio|promedio por (?:ticket|venta))$/.test(
      subject
    ) ||
    /^(?:(?:qual (?:foi|é)|mostre) )?(?:o )?(?:valor médio por (?:cupom|venda)|ticket médio)$/.test(
      subject
    ) ||
    /^(?:(?:what (?:is|was)|show(?: me)?) )?(?:the |our )?average (?:bill|sale|receipt|ticket)(?: amount)?$/.test(
      subject
    )
  )
    intent = 'receipt_average';
  else if (
    /^(?:(?:what (?:was|is)|calculate|show(?: me)?) )?(?:our |the )?gross profit(?: on sales)?(?: for)?$/.test(
      subject
    ) ||
    /^(?:(?:quel (?:est|était|a été)(?: exactement)?|montre) )?(?:le )?bénéfice brut(?: des ventes)?$/.test(
      subject
    ) ||
    /^(?:(?:cuál (?:fue|es)|muestra) )?(?:el beneficio bruto|la ganancia bruta)(?: de ventas)?$/.test(
      subject
    ) ||
    /^(?:(?:qual (?:foi|é)|mostre) )?(?:o )?lucro bruto(?: das vendas)?$/.test(subject)
  )
    intent = 'gross_profit';
  else return;
  const period = /^(?:yesterday|ayer|hier|ontem)$/.test(date) ? 'yesterday' : 'today';
  const parts = interval.split(
    operator === 'between'
      ? / and /
      : operator === 'from'
        ? / (?:to|until|till) /
        : operator === 'entre'
          ? / (?:y|e|et) /
          : / (?:à|às|a) /
  );
  // Unsupported filters must not become a resumable, unfiltered request.
  if (
    parts.length !== 2 ||
    !parts.every((t) => /^\d{1,2}(?::\d\d|h(?:\d\d)?)?(?: ?[ap]\.?m\.?| horas?)?$/.test(t))
  )
    return;
  const bounds = require('./ai-assist-stock-window').bounds(parts);
  if (date === 'ce matin' && (!bounds || bounds.end > 720)) return;
  if (!bounds) return { intent, period, clarify: true };
  return { intent, period, ...bounds };
}

function receiptHours(question) {
  const text = question
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/^(?:hey|hi)[, ]+/, '')
    .replace(/^(?:just wondering|quick q(?:uestion)?|just checking)[,: \u2014\u2013-]+/, '')
    .replace(/^(?:can|could|would) you (?:please )?(?:tell me |show me )?/, '');
  const range =
    /^(.+?) (today|yesterday),? (?:(?:counting|including) (?:every (?:transaction|sale|receipt)|all (?:transactions|sales|receipts)) )?(between|from|since) (.+)$/.exec(
      text
    );
  if (!range) return;
  const [, subject, period, operator, interval] = range;
  const measure = subject
    .replace(/^(?:what(?:'s| is| was)?|how much(?:'s| is| was)?|show(?: me)?) (?:the |our )?/, '')
    .replace(/^(?:the |our )?/, '')
    .replace(/ (?:has )?been(?: runnin[g']?)?$/, '');
  if (
    !/^(?:average|mean|avg) (?:sale|transaction|bill|receipt|ticket|checkout|invoice)(?: amount| value| size| total)?(?: per (?:sale|transaction|bill|receipt))?$/.test(
      measure
    )
  )
    return;
  const parts =
    operator === 'since'
      ? [interval]
      : interval.split(operator === 'between' ? / and / : / (?:to|until|till) /);
  if (
    parts.length === (operator === 'since' ? 1 : 2) &&
    /^(?:opening|open|(?:when )?(?:we|the (?:store|shop|outlet)) opened)$/.test(parts[0]) &&
    (parts.length === 1 || /^(?:now|closing|close)$/.test(parts[1]))
  )
    return { period, opening: true, closing: parts[1] === 'close' || parts[1] === 'closing' };
  if (!parts.every((t) => /^\d{1,2}(?::\d\d)?(?:\s*[ap]\.?m\.?)?$/.test(t))) return;
  const clock = require('./ai-assist-stock-window');
  const bounds = operator === 'since' ? clock.reply(interval) : clock.bounds(parts);
  return bounds ? { ...bounds, period } : { period, clarify: true };
}

function tradingWindow(question) {
  if (salesHours(question)) return;
  const average = receiptHours(question);
  if (average?.opening || average?.clarify)
    return {
      key: 'averageTransactionValue',
      period: average.period,
      locale: 'en',
      invalidHours: !!average.clarify || !!average.closing,
    };
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[.!?।]+$/u, '')
    .trim();
  const stock = require('./ai-assist-stock-window');
  const morning = stock.morning(text);
  if (morning) return morning;
  const request = stock.parse(text);
  if (request?.clarify)
    return { key: 'unsold', period: request.period, locale: 'en', morning: true };
  const ranking = rankingHours(text);
  if (ranking?.clarify)
    return { key: 'items', period: ranking.period, locale: ranking.locale, invalidHours: true };
  const hours =
    /,? (?:from (?:start|open(?:ing)?|when we opened)(?: this morning)? (?:until|to|till) (?:now|closing|close|when we closed)|since (?:we opened|opening)(?: this morning)?)$/.exec(
      text
    );
  if (hours) {
    const subject = text.slice(0, hours.index);
    const dates = subject.match(/\b(?:today|yesterday)\b/g);
    if (dates?.length === 1 && combinedSales(subject))
      return { key: 'total', period: dates[0], locale: 'en' };
  }
  if (
    / depuis l'ouverture (?:aujourd'hui|hier|ce matin)$/.test(text) &&
    inventoryIntent(
      text.replace(" depuis l'ouverture ", ' ').replace(/ ce matin$/, " aujourd'hui")
    ) === 'no_sale_items'
  )
    return { key: 'unsold', period: text.endsWith('hier') ? 'yesterday' : 'today', locale: 'fr' };
  // The Hindi day word can also mean tomorrow. A supplied clock time
  // must not be treated as an unrelated week or month by the planner.
  if (
    /^(?:कल|आज) (?:पूरे दिन )?की कुल बिक्री(?: राशि)? (?:सभी|सारे) (?:भुगतान )?(?:तरीकों|विधियों) से (?:बताओ|दिखाओ|बताएं|दिखाएं),? (?:रात |शाम |सुबह )?\d{1,2}(?::\d{2})? बजे तक(?: का)?$/u.test(
      text
    )
  )
    return { key: 'total', period: text.startsWith('कल') ? 'yesterday' : 'today', locale: 'hi' };
}
function openEndedSales(question) {
  return /\baaj tak\b/i.test(question) && combinedSales(question.replace(/\baaj tak\b/i, 'aaj'));
}
// Examples following an explicit all-methods scope are not filters.
// Accept only tender names and an optional open-ended closing phrase.
// Keep exclusions, comparisons, dates and unsupported terms intact.
const tenderExamples =
  /,? (?:including|such as|like) (?:cash|(?:credit |debit )?card|upi)(?:(?:, |,? and )(?:cash|(?:credit |debit )?card|upi))*(?:,? (?:and|or) (?:anything else(?: rung up)?|all other (?:methods|tenders)))?$/;
// A list of payment examples only has universal scope when it explicitly
// includes other methods. Keep a closed list or any trailing filter intact.
const inclusiveExamples =
  /^(?:cash|(?:debit |credit )?card|upi)(?:, (?:cash|(?:debit |credit )?card|upi)){0,4},? or (?:whatever|anything else|any other (?:payment )?method|all other (?:methods|tenders))(?:, | *[\u2014\u2013-] *)(.+)$/;
const dailySum =
  /^(?:(?:(?:what's|what is|what was|show(?: me)?|give me) )?(?:the |our )?(?:full|total|overall) (?:sales(?: amount| haul)?|take|takings|revenue|turnover)|how much did (?:we|the register) (?:take in|pull in|collect|ring up) (?:altogether|overall|in total)) (?:for )?(?:today|yesterday)(?:,? straight up)?$/;
const dayToDateSubject =
  /^(?:so,? )?(?:(?:uh|um),? )?(?:(?:what's|what does|how does) )?(?:the )?day's (?:total|sales|take|takings)(?: look like)? so far$/;
function combinedSales(question) {
  // With all tenders combined the requested measure is a monetary total.
  // Quantity-only requests have no payment scope and must stay separate.
  if (
    /^(?:आज|कल) (?:कुल )?कितना बिका,? (?:सभी|सारे) (?:तरह के )?(?:पेमेंट|भुगतान)(?: तरीकों)? (?:को )?मिलाकर[।?!.]*$/u.test(
      question.trim().replace(/\s+/gu, ' ')
    )
  )
    return true;
  const spoken = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.?!।]+$/u, '')
    .trim();
  // A combined-tender total is one number even when no sales noun is spoken.
  const tillTotal = 'kitn[ai] total (?:bana|hua|hui|raha)';
  if (
    new RegExp(
      '^(?:aaj ' +
        tillTotal +
        '|' +
        tillTotal +
        ' aaj),? (?:sab|sabhi|saare) payment (?:methods|modes) (?:(?:mein|me|ko) )?(?:mila ke|mila kar|milakar)$'
    ).test(spoken)
  )
    return true;
  if (
    /^(?:नमस्ते,? )?(?:आज|कल) (?:की|का) (?:सभी|सारे) (?:(?:पेमेंट|भुगतान) )?(?:तरीकों|माध्यमों|विधियों) से हुई कुल बिक्री(?: राशि)? (?:बताओ|बताएं|बताइए|दिखाओ|दिखाइए)$/u.test(
      spoken
    )
  )
    return true;
  if (
    /^(?:aaj|kal) (?:kitni|kitna) total sales hui(?: hai| thi)?,? (?:(?:sab|sabhi|saare) (?:products|items) aur )?(?:sab|sabhi|saare) payment (?:methods|modes) (?:ko )?(?:mila ke|mila kar|milakar)(?:,? (?:in rupees |inr )?mein batao)?$/.test(
      spoken
    )
  )
    return true;
  if (
    /^(?:आज|कल) (?:का|की) कुल बिक्री(?: राशि| अमाउंट)?,? (?:सभी|सारे) (?:(?:पेमेंट|भुगतान) )?(?:तरीकों|माध्यमों|विधियों) (?:सहित|को मिलाकर) (?:बताओ|बताएं|दिखाओ|दिखाएं)$/u.test(
      spoken
    )
  )
    return true;
  if (
    /^(?:(?:bhaiya|bhai),? )?(?:aaj|kal) (?:ka|ke|ki) total (?:recorded )?sales(?: amount)? kitna (?:raha|hua|hai),? (?:sab|sabhi|saare) payment (?:methods|modes) (?:mila ke|mila kar|milakar)$/.test(
      spoken
    )
  )
    return true;
  if (
    /^(?:आज|कल) (?:का|की) कुल बिक्री(?: राशि)?,? (?:सभी|सारे) (?:(?:भुगतान|पेमेंट) )?(?:तरीकों|विधियों|माध्यमों) (?:में|से),? (?:क्या|कितनी) (?:रही|थी|हुई)[।?!.]*$/u.test(
      question.trim()
    )
  )
    return true;
  const text = question
    .trim()
    .toLowerCase()
    .replace(/^(?:all right|alright|okay|ok|so), +/, '')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[.?!]+$/, '')
    .trim();
  if (
    /^(?:आज|कल) (?:का|की) कुल बिक्री(?: राशि)? (?:सभी|सारे) (?:(?:भुगतान|पेमेंट) )?(?:तरीकों|विधियों|माध्यमों) (?:से जोड़कर|को जोड़कर|को मिलाकर) (?:बताओ|बताएं|दिखाओ|दिखाएं)।?$/u.test(
      text
    )
  )
    return true;
  if (
    /^(?:आज|कल) की कुल बिक्री(?: राशि)? (?:बताओ|बताएं|दिखाओ|दिखाएं),? (?:सभी|सारे) (?:भुगतान )?(?:तरीकों|विधियों|माध्यमों) (?:को मिलाकर|सहित)।?$/u.test(
      text
    )
  )
    return true;
  if (
    /^(?:आज|कल) (?:सभी|सारे) (?:भुगतान )?(?:विधियों|तरीकों|माध्यमों) (?:द्वारा|से) (?:दर्ज की गई )?कुल बिक्री(?: राशि)? कितनी (?:थी|है|हुई)।?$/u.test(
      text
    )
  )
    return true;
  const hindiScope =
    /,? (?:सभी|सारे) (?:(?:भुगतान|पेमेंट) )?(?:तरीकों|विधियों|माध्यमों) (?:सहित|को मिलाकर)।?$/u.exec(
      text
    );
  if (
    hindiScope &&
    /^(?:आज|कल) (?:कुल कितनी बिक्री|कुल बिक्री कितनी|कितनी कुल बिक्री) (?:हुई(?: थी| है)?|थी|है)$/u.test(
      text.slice(0, hindiScope.index)
    )
  )
    return true;
  // The universal quantifier scopes the tenders. A breakdown, exclusion,
  // comparison or named subset must not be silently reduced to a scalar.
  if (
    /^(?:आज|कल) (?:पूरे दिन (?:में )?)?(?:सभी|सारे) (?:पेमेंट|भुगतान) (?:तरीकों|माध्यमों|विधियों) से (?:हुई )?कुल बिक्री(?: राशि)? (?:कितनी|क्या) (?:है|रही|थी)।?$/u.test(
      text
    )
  )
    return true;
  // Require an explicit all-methods ending and consume the entire
  // subject so a date, exclusion or outlet qualifier cannot be lost.
  // Cash plus cashless covers every method. A closed list such as cash
  // plus card does not, unless the speaker explicitly includes all sales.
  if (
    /^(?:hey,? )?how much (?:cash and cashless|cashless and cash)(?: payments?| sales| stuff)? did we (?:take in|bring in|collect|receive) (?:altogether|in total|overall) (?:today|yesterday)$/.test(
      text
    ) ||
    /^kitn[ai] total (?:cash register|register|till) (?:mein|me) (?:aaya|hua) (?:aaj|today|yesterday) (?:sab|sabhi|saare) payments? (?:ke saath )?(?:mila ke|mila kar|milakar)$/.test(
      text
    )
  )
    return true;
  const inclusiveTail = text.match(
    /^(.+?)(?:, | *[\u2014\u2013-] *)(?:cash|cards?|upi)(?:(?:, |,? and )(?:cash|cards?|upi)){0,3}(?: both)?(?:, |,? and )(?:everything(?: else| rolled in| included)?|the whole lot|all sales added up|all (?:other )?(?:payments?|payment (?:methods|types|modes)|methods|tenders|ways)(?: added up| included| combined)?)$/
  );
  if (inclusiveTail) {
    // Normalize spoken framing only on the amount clause, after proving
    // the entire trailing list is inclusive. Preserve date and actor.
    const subject = inclusiveTail[1]
      .replace(/today so far$/, 'today')
      .replace(
        /^how much (?:did we make|we made) (today|yesterday) (?:altogether|overall|in total)$/,
        'total sales $1'
      )
      .replace(/^how much have we taken in /, 'how much did we take in ')
      .replace(/^(?:(?:yo|hey|so),? )?(?:(?:uh|um),? )?/, '')
      .replace(/^(?:what'd|what did) (we|the register) /, 'how much did $1 ')
      .replace(
        /^(how much did (?:we|the register) (?:take in|pull in|collect|ring up)) total /,
        '$1 in total '
      );
    if (dailySum.test(subject) || dayToDateSubject.test(subject)) return true;
  }
  if (
    /^kitn[ai] total (?:bika|biki|hua|hui) (?:aaj|today|yesterday) (?:sab|sabhi|saare) payment (?:methods|modes) (?:mein|me|milakar)$/.test(
      text
    )
  )
    return true;
  const exampleList = inclusiveExamples.exec(text);
  if (exampleList && dailySum.test(exampleList[1])) return true;
  if (recordedRegisterTotal(text)) return true;
  if (
    /^(?:mal kurz gefragt[, \u2014\u2013:-]+)?wie sieht (?:denn )?(?:der |unser )?gesamtumsatz (?:für )?(?:heute|gestern) aus,? (?:also )?(?:alles )?(?:inklusive |insgesamt )?(?:aus|mit|bei) allen (?:zahlungsarten|zahlungsmethoden|zahlungsweisen)(?: bis jetzt)?$/.test(
      text
    )
  )
    return true;
  if (
    /^(?:आज|कल) की कुल बिक्री(?: राशि)?,? (?:सभी|सारे) (?:भुगतान )?(?:तरीकों|विधियों|माध्यमों) (?:में जोड़कर|को मिलाकर) (?:बताएं|बताओ|दिखाओ)।?$/u.test(
      text
    )
  )
    return true;
  // Explicitly inclusive totals can list examples after the requested day.
  if (
    /^how much (?:have we sold|did we sell) (?:today|yesterday|(?:last|this) (?:week|month|year)) (?:altogether|in total|overall)$/.test(
      text
    )
  )
    return true;
  if (
    /^how much (?:have we (?:made|collected|taken in)|did we (?:make|collect|take in)) (?:today|yesterday) (?:altogether|in total|overall),? including (?:cash|card|upi) and (?:cash|card|upi)$/.test(
      text
    )
  )
    return true;
  // Require an inclusive aggregate and a closed list of tenders. A split,
  // exclusion or payment-only qualifier must keep its own scope.
  if (
    /^(?:(?:what's|what is|what was|show me) )?(?:the )?total (?:take|takings|revenue|sales|money (?:we've|we have) taken in) (?:for )?(?:today(?: so far)?|yesterday),? (?:cash|card|upi) and (?:cash|card|upi) (?:included|both,? all sales added up)$/.test(
      text
    )
  )
    return true;
  // A final list introduced as included examples cannot narrow an explicit
  // all-sales total. Keep named subsets and separate breakdowns untouched.
  if (
    /^(?:(?:what's|what is|what was|show me|give me) )?(?:the )?(?:total|overall) (?:take|revenue|amount|takings) (?:from|for|of) all (?:sales|transactions|bills) (?:today|yesterday),? (?:cash|(?:credit |debit )?card|upi)(?:, (?:cash|(?:credit |debit )?card|upi))*,? and (?:cash|(?:credit |debit )?card|upi) included$/.test(
      text
    )
  )
    return true;
  // Colloquial Tamil can put the inclusive tender scope after the question.
  if (
    /^(?:wie hoch (?:ist|war) (?:der |unser )?|zeige (?:mir )?den )?(?:gesamtumsatz|gesamten umsatz|gesamte umsatz) (?:heute|gestern) (?:bei|mit|über) (?:allen|alle) (?:zahlungsarten|zahlungsmethoden|zahlungsweisen)(?: hinweg)?$/.test(
      text
    )
  )
    return true;
  if (
    /^(?:இன்று|இன்றைக்கு|இன்னைக்கு|நேற்று|நேத்து) (?:கடையில் )?(?:அனைத்து|எல்லா) (?:பேமெண்ட்|கட்டண) (?:முறையிலும்|முறைகளிலும்) (?:வந்த |பதிவான )?மொத்த (?:சேல்ஸ்|விற்பனை)(?: தொகை)? (?:எவ்வளவு|என்ன|காட்டு)$/u.test(
      text
    )
  )
    return true;
  if (
    /^(?:இன்று|இன்றைக்கு|இன்னைக்கு|நேற்று|நேத்து) (?:முழுக்க )?(?:எல்லா|அனைத்து) (?:பேமெண்ட்|கட்டண) (?:டைப்புலயும்|வகைகளையும்|முறைகளையும்) சேர்த்து மொத்த (?:சேல்ஸ்|விற்பனை)(?: தொகை)? (?:எவ்வளவு|என்ன|காட்டு)$/u.test(
      text
    )
  )
    return true;
  const tamilScope =
    /,? (?:எல்லா|அனைத்து) (?:பேமெண்ட்|கட்டண|பணம் செலுத்தும்) (?:முறையிலும்|முறைகளிலும்|முறைகளையும் சேர்த்து)$/u.exec(
      text
    );
  if (tamilScope) {
    const measure = text.slice(0, tamilScope.index);
    return /^(?:நேத்து|நேற்று|இன்று|இன்னைக்கு|இன்றைக்கு)(?: முழுக்க)? (?:எந்த அளவுக்கு|எவ்வளவு|எவ்வளவு மொத்த) விற்பனை (?:நடந்திருக்கு|ஆச்சு|நடந்தது|ஆகியிருக்கு)$/u.test(
      measure
    );
  }
  if (
    /^(?:இன்று|இன்றைக்கு|நேற்று) (?:பல்வேறு|அனைத்து|எல்லா) (?:பணம் செலுத்தும்|கட்டண|பண) (?:முறைகளி|வழிகளி)(?:ல்|லும்) (?:பதிவான |பதிவாகிய |பதிவு செய்யப்பட்ட )?மொத்த விற்பனை(?:த் தொகை| தொகை)?(?:யை)? (?:எவ்வளவு|என்ன|காட்டு|தெரிவிக்கவும்|அறிவிக்கவும்|காண்பிக்கவும்)$/u.test(
      text
    )
  )
    return true;
  if (
    /^(?:आज|कल) की (?:सभी|सारी) (?:भुगतान )?(?:विधियों|तरीकों) को मिलाकर कुल बिक्री(?: राशि)? (?:बताएं|दिखाएं|कितनी हुई|कितनी थी)।?$/u.test(
      text
    )
  )
    return true;
  // Require a sale verb, a single calendar day and all tenders together.
  const allMethods =
    /,? (?:sab|sabhi|saare|sare) (?:(?:payment )?(?:methods|modes)|payment ke (?:tareeke|tarike))(?: (?:mein|me|ko|se|ke saath))? (?:mila (?:ke|kar)|include (?:karke|kar ke)|ke saath)$/.exec(
      text
    );
  if (allMethods) {
    const measure = text.slice(0, allMethods.index);
    if (/^(?:kitna |kitni )?total (?:record|register) (?:kiya|hua) hai aaj$/.test(measure))
      return true;
    if (/^(?:kitn[ai] )?total (?:becha|bechi|bika|biki|sales hui) hai aaj$/.test(measure))
      return true;
    if (
      /^(?:kya|kitn[ai]) (?:tha|thi) (?:kal|aaj) (?:ka|ki) total (?:sales|bikri|bikh?ne (?:ka|ke) (?:paise|rupaye))$/.test(
        measure
      )
    )
      return true;
    const days = measure.match(/\b(?:aaj|kal)\b/g);
    if (days?.length !== 1) return false;
    const body = measure.replace(
      /^(?:kal|aaj) (?:(?:pure|poore) din (?:mein|me|ka|ki) )?| (?:kal|aaj)$/,
      ''
    );
    if (/^(?:total )?kitn[ai] (?:becha|bechi)(?: humne)?$/.test(body)) return true;
    return /^(?:kitn[ai] )?(?:(?:total|overall) )?(?:bika|biki|bikaa|bikh? gay[ai]|bikri hui|sales hui|sales hua|turnover hua)(?: tha| thi)?$/.test(
      body
    );
  }
  const inclusive =
    /,? (?:(?:encaissée?s? )?(?:par|avec) tous les (?:moyens|modes)(?: de paiement)?|tous (?:moyens|modes) de paiement confondus)$/.exec(
      text
    );
  if (inclusive) {
    const subject = text.slice(0, inclusive.index);
    return /^(?:(?:c'était combien|quel (?:est|était)|montre(?:-moi)?) )?(?:le )?(?:total des ventes|chiffre d'affaires|montant total des ventes) (?:hier|aujourd'hui)$/.test(
      subject
    );
  }
  const pagamentos =
    /,? (?:em|com|incluindo|somando) (?:todos os (?:tipos de pagamento|meios de pagamento|métodos(?: de pagamento)?)|todas as formas de pagamento)$/.exec(
      text
    );
  if (pagamentos) {
    const subject = text.slice(0, pagamentos.index);
    return /^(?:(?:qual|quanto) (?:foi|é) |mostre )?(?:o )?(?:total (?:de|das) vendas|faturamento total|valor total das vendas) (?:de )?(?:hoje|ontem)$/.test(
      subject
    );
  }
  if (
    /^(?:(?:oye|mira),? )?¿?(?:me das|dame|muéstrame) el total de ventas de hoy,? con todo lo (?:vendido|que se ha vendido) hasta ahora sumado$/.test(
      text
    )
  )
    return true;
  // A leading all-tender clause can also qualify a single amount in Spanish.
  if (
    /^(?:(?:a ver|oye|mira),? )?(?:entre|con) tod(?:as las formas|os los (?:métodos|medios)) de pago,? ¿?cuánto (?:llevamos|tenemos|sumamos) en ventas(?: totales)? (?:hoy(?: hasta ahora)?|ayer)$/.test(
      text
    )
  )
    return true;
  // Voice dictation can split a trailing all-method qualifier into
  // another sentence. Preserve the anchored amount and tender checks.
  // Only consume a second clause that restates a single amount. Leave
  // payment splits, exceptions and additional periods for separate routing.
  const restatement =
    /[.?!\u2014\u2013] (?:i |we )?(?:just |only )?(?:want|need) (?:the |one )?(?:full|total|combined|overall) (?:amount|sum|figure|total)(?: rung (?:up|through)| collected)?( so far)?$/;
  const tail = restatement.exec(text);
  const amount = tail && (!tail[1] || /\btoday\b/.test(text)) ? text.slice(0, tail.index) : text;
  const inclusiveText = require('./ai-assist-request-prefix')
    .strip(amount)
    .replace(tenderExamples, '')
    .replace(/, (?:straight up|please|thanks)$/, '')
    .replace(/,? so far$/, (suffix) => (/\btoday\b/.test(amount) ? '' : suffix))
    .replace(/[.?!] (?=(?:all|every) (?:payment |tender))/, ', ')
    // Move a final period next to the amount so the two-period guard still applies.
    .replace(
      / (from|across|with) (all payment (?:methods|types|modes) combined) for (today|yesterday|(?:this|last) (?:week|month|year))$/,
      ' for $3 $1 $2'
    )
    .replace(/^(?:hey|hi)[, ]+/, '')
    .replace(
      /^(?:(?:just|mind|would you mind) checkin(?:g|['’])?|just wondering|quick question|just a quick one)[,: \u2014\u2013-]+/,
      ''
    )
    .replace(/^(?:can|could|would) you (?:quickly |please )?check /, '');
  // A statement of inclusion modifies one total. A request for individual
  // tender amounts, or a list limited to specific methods, stays separate.
  // Summing every transaction is an aggregation, even if a speaker also
  // states that tender type is irrelevant. Keep subsets and splits intact.
  const scope =
    /,? (?:(?:when (?:we|you) (?:add up|sum) (?:every(?: single)? transaction|all transactions),? )?(?:no matter|regardless of) (?:the )?(?:payment (?:method|type|mode)|tender type))$/.exec(
      inclusiveText
    ) ||
    /,? (?:(?:from|for|using|across|inclusive of|including|counting|combining|covering|with) )?(?:all (?:payments|payment (?:methods|types|modes)|tenders)|every (?:payment (?:method|type|mode)|tender))(?: used| combined| included)?(?:, (?:in total|total|overall))?$/.exec(
      inclusiveText
    ) ||
    /,? (?:no matter|regardless of) how (?:our )?(?:customers|buyers|people|shoppers|they) (?:paid|pay|have paid)$/.exec(
      inclusiveText
    );
  if (!scope) return false;
  // A possessive date occupies the same slot as a trailing period.
  // Reject two periods rather than erasing a comparison.
  const subject = inclusiveText
    .slice(0, scope.index)
    .replace(/^(can|could|would) u /, '$1 you ')
    .replace(/\b(today|yesterday)s (?=(?:total|overall|combined) )/, "$1's ")
    .replace(
      /^(?:(?:i|we) (?:would (?:kindly )?like to (?:request|see|know)(?:,? if possible,?)?|want to know)|(?:can|could|would) you (?:please )?(?:(?:show|give|tell) (?:us|me)|let (?:us|me) know)|please) /,
      ''
    )
    .replace(
      /^(?:(?:can|could|would) you )?(?:please )?(?:pull up|bring up|grab|fetch|display|provide|get|show|report|tell)(?: for)?(?: me| us)? /,
      ''
    )
    .replace(/ so far today$/, ' today');
  if (
    (subject.match(/\b(?:today|yesterday|(?:this|last) (?:week|month|year))\b/g) || []).length > 1
  )
    return false;
  const measure = subject
    .replace(
      /\b(?:today|yesterday|(?:this|last) (?:week|month|year))'s (?=(?:total|combined|overall) )/,
      ''
    )
    .replace(
      /(?: for| from)? (?:today|yesterday|(?:this|last) (?:week|month|year))(?: in total| total| overall| altogether| so far)?$/,
      ''
    )
    .replace(
      /\b(total|overall|combined) (?:amount|money|sum) (?:we (?:took in|collected|received)|we(?:'ve| have) (?:taken in|collected|received))$/,
      '$1 takings'
    )
    .replace(/ (?:we )?recorded$/, '')
    .replace(
      /\b(total|overall|combined) (?:amount|value|sum) (?:of|(?:(?:we(?:'ve| have)? )?recorded )?in) (?:the |all )?(?:recorded )?(sales|revenue|turnover)$/,
      '$1 $2'
    );
  return (
    /^how much(?: in total| altogether| overall)? (?:(?:did )?we (?:sell|take in|ring up|make|collect|receive)|have we (?:sold|taken in|rung up|made|collected|received))(?: in total| total| overall| altogether)?$/.test(
      measure
    ) ||
    /^(?:(?:what(?: is| was| were|['’]?s)|show(?: me)?|give me) )?(?:the |our )?(?:(?:total|combined|overall) (?:sales(?: amount| figure| value)?|revenue|turnover|take|takings|cash in)|(?:(?:overall|combined) )?(?:sales|revenue|turnover) total)$/.test(
      measure
    )
  );
}

// A recorded zero is a property of a sale line, not a catalog tax rule.
function zeroTaxSales(question) {
  const subject = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please )?(?:(?:show|list|find|give)(?: me)?|which|what|are|were|have|did) /, '')
    .replace(/^(?:any |all )?(?:of )?(?:my |our |the )?/, '')
    .replace(
      / (?:for |in )?(?:today|yesterday|(?:this|last|previous) (?:week|month|year)|last \d+ days?)$/,
      ''
    );
  const goods = '(?:products?|items?|skus?)';
  const zero =
    '(?:(?:tax|gst|vat)[ -]free|without (?:any )?(?:tax|gst|vat)|with (?:no|zero|0%?) (?:tax|gst|vat))';
  return new RegExp(
    '^(?:' +
      goods +
      ' (?:(?:were |are |been )?sold|sell) ' +
      zero +
      '|' +
      zero +
      ' ' +
      goods +
      ' (?:sales|sold)|' +
      goods +
      ' sales ' +
      zero +
      ')$'
  ).test(subject);
}

// An amount, a share of total profit and a return on cost can all rank
// different products first. Only revenue-based ratios use the margin report.
function negativeMarginRequest(text) {
  if (
    !/\b(?:products?|items?|skus?)\b/.test(text) ||
    !/\bmargins?\b/.test(text) ||
    !/\b(?:negative|below|under|less than)\b/.test(text) ||
    /\b(?:how to|why|change|set|adjust|monitor|schedule|send|notify|alert)\b/.test(text)
  )
    return;
  // Consume the whole request so a net, category or nonzero threshold
  // cannot silently become an unfiltered ranking.
  const subject = text
    .replace(/[?.!]+$/, '')
    .replace(
      /^(?:please )?(?:(?:show|list|find|give)(?: me)?|which|what|are there)(?: all| any| the)? /,
      ''
    )
    .replace(
      / (?:for |in )?(?:today|yesterday|(?:this|last|previous) (?:week|month|year)|last \d+ days?)$/,
      ''
    );
  const name = '(?:products?|items?|skus?)';
  const margin = '(?:gross (?:profit )?|profit )?margins?';
  const filter =
    '(?:negative[ -]' +
    margin +
    '|' +
    margin +
    ' (?:below|under|less than) (?:zero|0)(?:%| percent)?)';
  const match = new RegExp(
    '^(?:' + filter + ' ' + name + '|' + name + ' (?:with|have|had|showing) (?:a )?' + filter + ')$'
  );
  return match.test(subject) ? 'negative_product_margin' : 'clarify';
}

function productProfitRatio(question) {
  const text = question
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\bproduct costs?\b/g, 'cogs');
  const filtered = negativeMarginRequest(text.trim());
  if (filtered) return filtered;
  if (
    !/\b(?:products?|items?|skus?)\b/.test(text) ||
    !/\b(?:margins?|profits?|profitability)\b/.test(text) ||
    !/%|\b(?:margins?|percent(?:age)?s?|ratios?|rates?|divided by|profit to (?:revenue|sales))\b/.test(
      text
    ) ||
    !/\b(?:highest|largest|best|top|lowest|least|worst|rank(?:ed|ing)?|sort|by|per|each)\b/.test(
      text
    ) ||
    /\b(?:how to|why|forecast|increase|decrease|adjust|change|set|target|pricing|prices?|reprice|charge|raise|lower|recommend|schedule|send|email)\b/.test(
      text
    )
  )
    return;
  if (
    /\b(?:costs?|cogs|markup|mark-up|net|share|contribut\w*|lowest|least|worst|excluding|except|categories|category|suppliers?|employees?|customers?|discounts?|compare|versus|vs)\b/.test(
      text
    ) ||
    /(?:%|\bpercent(?:age)?|\bratio) (?:of|to|on) (?!(?:(?:its|their|each product's) )?(?:sales|revenue|turnover)\b)/.test(
      text
    ) ||
    /\b(?:above|below|over|under|greater than|less than|at least)\s*\d/.test(text)
  )
    return 'clarify';
  if (
    /\bmargins?\b|\b(?:gross )?profits?\s*(?:as\s+)?(?:a\s+)?(?:%|percent(?:age)?s?\b|ratios?\b|rates?\b)|\b(?:gross )?profit\s+(?:to|divided by)\s+(?:sales|revenue)\b/.test(
      text
    )
  )
    return 'product_margin';
  return 'clarify';
}

// Match the complete subject and measure. Stock below reorder and stocked
// products without sales require different data and permissions.
// Require a product as the subject and units as the ranking measure.
// A maximum receipt amount and a ranking by revenue use different reports.
function revenueRanking(question) {
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/, '');
  const period = /\b(?:today|yesterday|(?:this|last) (?:week|month|year))\b/g;
  if ((text.match(period) || []).length > 1) return false;
  const subject = text
    .replace(/^(?:today|yesterday|(?:this|last) (?:week|month|year)),? /, '')
    .replace(/ (?:for )?(?:today|yesterday|(?:this|last) (?:week|month|year))$/, '');
  const measure = '(?:revenue|sales revenue|sales value|turnover|sales amount)(?: before tax)?';
  const products = '(?:items?|products?|skus?)';
  return new RegExp(
    '^(?:(?:which|what) ' +
      products +
      ' (?:generat(?:e|es|ed)|brought in|made|had|has|earned|contributed) (?:the )?(?:most|highest|largest) ' +
      measure +
      '|(?:show(?: me)? |list |rank |sort )?(?:the )?(?:top |leading )?' +
      products +
      ' by ' +
      measure +
      '|(?:show(?: me)? |list )?' +
      measure +
      ' by ' +
      products +
      ')$'
  ).test(subject);
}
// Unquoted promotion subjects belong to coupon reporting. A quoted catalog
// name can still contain the same words without changing the report type.
function promotionSubject(term) {
  return /^(?:the |my |our )?(?:coupons?|promos?|promotions?|offers?|campaigns?)\b|\b(?:coupons?|promos?|promotions?|offers?|campaigns?)$/i.test(
    term
  );
}
// Use the same date vocabulary as the quantity ranking. A named product
// is a receipt filter, never a request for the entire outlet's turnover.
function namedMeasure(question) {
  if (/\b(?:today|yesterday|(?:this|last) (?:week|month|year))[?.!]*$/i.test(question.trim())) {
    question = question
      .trim()
      .replace(/ for the (last (?:week|month|year))(?=[?.!]*$)/i, ' $1')
      .replace(/^how much ((?:gross )?profit (?:on|for|from) )/i, '$1')
      .replace(
        /^what(?:['’]s| is| was) (?:my|our) ((?:gross )?(?:profit )?(?:margin|profit) (?:on|for) )/i,
        '$1'
      );
  }
  const profit = namedProfit(question);
  if (profit) return { ...profit, intent: 'product_profit' };
  const text = question
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/u, '')
    .replace(/^please /i, '');
  const dated = /^(.+?) (?:for )?(today|yesterday|(?:this|last) (?:week|month|year))$/i.exec(text);
  // "Revenue for Alice" can identify a customer. Require an item qualifier for revenue.
  const match =
    /^(?:show (?:me )?|what (?:was|is) (?:the )?)?(?:(?:gross (?:profit )?|profit )?margin (?:on|for) (?:(?:item|product) )?(.+)|(?:sales|revenue) (?:for|from) (?:item|product) (.+))$/i.exec(
      dated?.[1] || text
    );
  if (!match) return;
  if (match[1] && promotionSubject(match[1])) return;
  const subject = receiptSubject(match[1] || match[2], dated);
  if (subject) return { ...subject, intent: match[1] ? 'product_margin' : 'product_revenue' };
}
function namedProfit(question) {
  const text = question
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/u, '')
    .trim()
    .replace(/^please /i, '');
  const dated = /^(.+?) (?:for )?(today|yesterday|(?:this|last) (?:week|month|year))$/i.exec(text);
  const match =
    /^(?:(?:how much (?:gross profit )?did (?:we|i) (?:make|earn)|(?:show (?:me )?|what (?:was|is) (?:the )?)?(?:gross )?profit) (?:on|from|for) (.+)|how much (?:gross )?profit did (.+) (?:make|earn))$/i.exec(
      dated?.[1] || text
    );
  if (!match) return;
  const term = match[1] || match[2];
  if (promotionSubject(term)) return;
  if (/\b(?:net|margin|sku|skus|overall|each|per|discounts?|expenses?)\b/i.test(term)) return;
  return receiptSubject(term, dated);
}
function receiptProduct(question) {
  const text = question
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/u, '')
    .trim()
    .replace(/^(?:please |(?:could|can) you )+/i, '');
  const dated = /^(.+?) (?:for )?(today|yesterday|(?:this|last) (?:week|month|year))$/i.exec(text);
  // For an undated quantity request, let the existing report preference
  // choose the period. Never treat a trailing date or filter as a name.
  const subject = dated ? dated[1] : text;
  const match =
    /^(?:(?:how many|number of) (?:units of |pieces of )?(.+?) (?:did (?:we|you) sell|have (?:we|you) sold|(?:were |have been )?sold)|did (?:we|you) sell (?:any )?(.+)|(?:have (?:we|you) sold|did anyone buy) (?:any )?(.+)|(?:units sold (?:of|for)|quantity sold (?:of|for)) (.+)|(.+?) sold)$/i.exec(
      subject
    );
  if (!match) return;
  const term = match
    .slice(1)
    .find(Boolean)
    .replace(/ (?:units|pieces)$/i, '');
  return receiptSubject(term, dated);
}
function receiptSubject(term, dated) {
  const quoted = /^["“](.+?)["”]$/.exec(term);
  const product = quoted?.[1] || term;
  if (!validReceiptProduct(product)) return;
  if (
    !quoted &&
    (/\b(?:all|any|bottles? of|boxes? of|packs? of|anything|nothing|everything|items?|products?|units?|pieces?|categories|customers?|bills?|receipts?|invoices?|sales?|transactions?|orders?|stock|cash|card|credit|online|branch|outlet|in|on|profit|revenue|returns?|refunds?|most|least|best|worst|only|total|today|yesterday|tomorrow|tonight|week|month|year|last|this|previous|since|during|before|after|i|we|have|did|sold|by|except|excluding|from|at|between|versus|vs|for|and|or|with)\b/i.test(
      product
    ) ||
      /^(?:how|what|which|who|when|where|why|show|list|find|compare|top|bottom|number|did|was|were|are|is)\b/i.test(
        product
      ))
  )
    return;
  return { product, period: dated?.[2].toLowerCase().replace('this ', '').replace(' ', '_') };
}
function validReceiptProduct(value) {
  return (
    typeof value === 'string' &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+.'()_/-]{0,159}$/u.test(value) &&
    value === value.trim()
  );
}
function salesActivity(question) {
  const text = question
    .trim()
    .replace(/[?!.]+$/u, '')
    .trim()
    .replace(/\s+/gu, ' ');
  return /^(?:(?:(?:do|did) we have |(?:have we made|did we make|were there|are there) )?any sales|did we sell anything|have we sold anything) (?:for )?(?:today|yesterday|(?:last|this) (?:week|month|year))$/i.test(
    text
  );
}

// Keep an unresolved request for units out of outlet-wide turnover.
function unresolvedQuantity(question) {
  return (
    !salesActivity(question) &&
    (/\bhow (?:many|much) .+? (?:did (?:we|you|i) sell|(?:were |have been )?sold)\b/i.test(
      question
    ) ||
      /^(?:did (?:we|you) sell|have (?:we|you) sold) (?!anything\b|today\b|yesterday\b).+/i.test(
        question.trim()
      ))
  );
}

// A narrower product class cannot be recovered from the outlet's top five.
// Keep it separate from a generic item noun before selecting a ranking.
function quantityLeaderScope(question) {
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/u, '');
  if (/^(?:इस|पिछले|पिछली) /u.test(text))
    return require('./ai-assist-daily-measure').hindiRanking(text);
  const tamil =
    /^(இன்று|நேற்று|இந்த வாரம்|கடந்த வாரம்|இந்த மாதம்|கடந்த மாதம்) (?:மிக )?அதிகம் (?:விற்கப்பட்ட|விற்ற|விற்பனையான) (?:பொருட்கள்|பொருள்கள்|தயாரிப்புகள்|ஐட்டங்கள்) (?:என்ன|எவை|யாவை)$/u.exec(
      text
    );
  if (tamil)
    return {
      period: {
        இன்று: 'today',
        நேற்று: 'yesterday',
        'இந்த வாரம்': 'week',
        'கடந்த வாரம்': 'last_week',
        'இந்த மாதம்': 'month',
        'கடந்த மாதம்': 'last_month',
      }[tamil[1]],
      rankingLocale: 'ta',
    };
  // Consume the entire utterance, including exactly one period. Never
  // silently discard a named product, branch, value metric or comparison.
  const spoken = text
    .replace(/^(?:okay|ok|yes),? /, '')
    .replace(/^(?:please |(?:can|could) you (?:tell|show) me |show me )/, '')
    .replace(/,? (?:yes|please)$/, '')
    .replace(/[?,] by /, ' by ');
  const time = /^(today|yesterday|(?:this|last) (?:week|month|year)) (.+)$/.exec(spoken);
  const end = !time && /^(.+) (today|yesterday|(?:this|last) (?:week|month|year))$/.exec(spoken);
  const subject = time?.[2] || end?.[1];
  if (
    subject &&
    /^(?:(?:the )?(?:highest|top|best)[ -]selling (?:items|products|skus)|what sold (?:the )?most|(?:which|what) (?:products?|items?|skus?) (?:(?:sold|moved) (?:the )?most|(?:is|are) selling fast))(?: by (?:qty|quantity|units(?: sold)?))?$/.test(
      subject
    )
  ) {
    return {
      rankingLocale: 'en',
      period: (time?.[1] || end[2]).replace('this ', '').replace(' ', '_'),
    };
  }
  const named =
    /^(?:(?:please )?show (?:me )?(?:the )?)?(?:best[- ]selling|top) (?:items|products)(?: by (?:units|quantity))? (?:in|for) (?:the )?category (?:["“]([^"“”]{1,80})["”]|([\p{L}\p{N}&+'-]+(?: [\p{L}\p{N}&+'-]+){0,5})) (today|yesterday|(?:this|last) (?:week|month|year))$/u.exec(
      text
    );
  if (named) {
    const category = named[1] || named[2];
    if (
      named[2] &&
      /\b(?:for|from|except|excluding|at|by|only|today|yesterday|last|this|with|versus|vs)\b/u.test(
        category
      )
    )
      return;
    if (validRankingCategory(category))
      return { category, period: named[3].replace('this ', '').replace(' ', '_') };
  }
  const match =
    /^(இன்று|இன்னைக்கு|நேற்று|நேத்து) எந்த ([\p{L}\p{M}]+(?: [\p{L}\p{M}]+){0,3}?) (?:மிக |மிகவும் )?(?:அதிக|அதிகமான) (?:எண்ணிக்கையில்|அளவில்) (?:விற்பனையாச்சு|விற்பனையானது|விற்றது|விற்பனை ஆனது)$/u.exec(
      text
    );
  if (!match) return;
  return {
    period: /^(?:இன்று|இன்னைக்கு)$/u.test(match[1]) ? 'today' : 'yesterday',
    category: /^(?:பொருள்(?:தான்)?|தயாரிப்பு(?:தான்)?|சரக்கு|ஐட்டம்|ப்ராடக்ட்|item|product)$/u.test(
      match[2]
    )
      ? undefined
      : match[2],
  };
}
function validRankingCategory(value) {
  return (
    typeof value === 'string' &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+'.()-]{0,79}$/u.test(value) &&
    value === value.trim()
  );
}
// These cues can veto a proposed ranking but cannot select a report on
// their own. Preserve qualifiers, including unsupported product filters.
function conflictsWithRanking(question, keys) {
  const relevant = keys.filter((key) => ['items', 'slow', 'unsold'].includes(key));
  if (!relevant.length) return false;
  const text = question.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ');
  const highest =
    /(?<![\p{L}\p{M}])(?:(?:most|highest|greatest|largest) (?:number of )?(?:units?|pieces)|best[- ]selling|(?:más|mais) unidades|le plus d['’]unités|meisten stück|सबसे (?:ज़्यादा|ज्यादा|अधिक) (?:यूनिट|पीस))(?![\p{L}\p{M}])/u.test(
      text
    );
  const lowest =
    /(?<![\p{L}\p{M}])(?:(?:fewest|least|lowest|smallest) (?:number of )?(?:units?|pieces)|slow[- ]moving|menos unidades|le moins d['’]unités|wenigsten stück|सबसे कम (?:यूनिट|पीस))(?![\p{L}\p{M}])/u.test(
      text
    );
  return (highest && !relevant.includes('items')) || (lowest && !relevant.includes('slow'));
}

function unitsLeader(question) {
  if (quantityLeaderScope(question)) return true;
  const spanish = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/u, '');
  if (
    /^(?:(?:oye|dime|mira),? )?¿?(?:qué|cuál) (?:producto|artículo) (?:vendió|ha vendido|movió) (?:el mayor número de|más) (?:unidades|piezas) (?:hoy(?: hasta ahora)?|hasta ahora hoy|ayer)$/u.test(
      spanish
    )
  )
    return true;
  const normalized = question
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.।]+$/u, '');
  if (
    /^(?:இன்று|இன்றைக்கு|இன்னைக்கு|நேற்று|நேத்து) எந்த (?:பொருள்|ஐட்டம்|தயாரிப்பு) (?:கூடுதல்|கூடுதலா|அதிகமா|அதிகமாக) (?:யூனிட்|யூனிட்ல|யூனிட்டுல|யூனிட்களில்|பீஸ்|பீஸ்கள்|அலகுகள்) (?:போச்சு|விற்றது|விற்பனையானது|வித்தது)$/u.test(
      normalized
    )
  )
    return true;
  if (
    /^आज (?:कौन ?सा (?:सामान|उत्पाद|आइटम) सबसे (?:ज़्यादा|ज्यादा|अधिक) (?:यूनिट|पीस)(?: में)?|सबसे (?:ज़्यादा|ज्यादा|अधिक) (?:यूनिट|पीस) कौन ?सा (?:सामान|उत्पाद|आइटम)) (?:बिका|निकल गया)(?:,? (?:भैया|जी))?$/u.test(
      normalized
    )
  )
    return true;
  const text = question
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '');
  return /^(?:which|what) (?:item|product|sku) (?:had|has|achieved|recorded) (?:the )?(?:highest|greatest|largest) (?:number of (?:unit sales|units sold)|sales volume in units|unit sales)(?: (?:today|yesterday|(?:this|last) (?:week|month|year)))?$/.test(
    text
  );
}
// Compose a complete stock question. Keep explicit time, product and
// quantity constraints intact instead of reducing any mention of movement
// to a ranking. A stock phrase alone never establishes zero sales.
const unsoldStock = new RegExp(
  [
    /^(?:(?:hey|hi)[, ]+)?(?:(?:uh|um|just checking)[, ]+)?/,
    /(?:what(?:['’]?s| is) (?:still )?(?:sitting )?|(?:(?:what|which)(?: of our)?|show(?: me)?(?: the)?|list(?: the)?) (?:items|products|skus) (?:(?:do )?we (?:have|got) |we['’]ve got |(?:are )?(?:still )?(?:sitting )?))/,
    /(?:on hand|in stock|on the (?:shelf|shelves))(?: right now)?,? (?:but |that |and |which )?/,
    /(?:ain['’]?t (?:sold|moved) (?:nothin['’g]?|a single unit|anything)|(?:didn['’]?t|did not|haven['’]?t|have not|hasn['’]?t|has not) (?:sell|move|shift|sold|moved|shifted)(?: at all| any(?: units?)?| a single unit| even one unit| one thing)|(?:didn['’]?t|did not) sell|had (?:zero|no) sales|sold (?:none|nothing|zero units))/,
    / (?:today|yesterday|(?:this|last) (?:week|month|year))$/,
  ]
    .map((part) => part.source)
    .join(''),
  'u'
);

// A zero-sales request has three parts: stocked products, no sales and
// one calendar period. Accept either date position, consuming the entire
// request to avoid dropping qualifiers or collapsing two dates into one.
function noSalesQuery(day, stock, measure) {
  const subject = '(?:' + stock.source + ') (?:' + measure.source + ')';
  const period = '(?:' + day.source + ')';
  return new RegExp('^(?:' + period + ',? ' + subject + '|' + subject + ' ' + period + ')$', 'u');
}
const zeroSalesQueries = [
  noSalesQuery(
    /today|yesterday|(?:this|last) (?:week|month|year)/,
    /(?:(?:which|what|list|show me) (?:products|items|skus) (?:in stock|on hand)|what(?:['’]s| is) sitting (?:there untouched|in stock|on hand))(?: and| that| but)?/,
    /(?:sold|have sold) (?:0|zero) units|(?:had|recorded) (?:0|zero|no) sales|(?:hasn['’]t|has not|haven['’]t|have not) (?:moved|sold|shifted) (?:a single unit|any units|even one unit)/
  ),
  noSalesQuery(
    /hoy|ayer|desde que empezó el día|desde el inicio del día/,
    /¿?(?:(?:podrías|puedes) (?:indicarme|decirme|mostrarme) )?(?:cuáles de los|qué|cuáles) (?:artículos|productos) (?:disponibles |que tenemos )?en (?:stock|inventario|existencias?)/,
    /(?:registraron|tienen|tuvieron|han registrado) (?:cero|0) (?:unidades vendidas|ventas)|no (?:vendieron|han vendido) (?:ni una|una sola|ninguna) unidad/
  ),
  noSalesQuery(
    /aujourd['’]hui|hier/,
    /(?:quels|liste les|affiche les) (?:articles|produits) (?:disponibles )?en (?:stock|magasin)/,
    /(?:ont enregistré|ont eu|affichent) (?:zéro|0|aucune) (?:ventes?|unités? vendues?)/
  ),
  noSalesQuery(
    /hoje|ontem/,
    /(?:quais|liste os|mostre os) (?:produtos|itens) (?:disponíveis )?em estoque/,
    /(?:tiveram|registraram|têm) (?:zero|0|nenhuma) (?:vendas?|unidades? vendidas?)/
  ),
];

// Present-tense replenishment questions use the outlet's current watchlist.
// Consume the entire request to keep forecasts, changes over time, purchase
// instructions and store-specific qualifiers out of this snapshot.
const restockQuestions = [
  /^(?:what needs|(?:which|what) (?:items|products|goods) need) (?:replenishing|restocking|to be (?:replenished|restocked))(?: today| right now| now)?$/,
  /^(?:was braucht|welche (?:artikel|produkte|waren) brauchen) (?:heute |jetzt |aktuell )?nachschub$/,
  /^(?:(?:tá|está) faltando repor o qu[eê]|(?:quais (?:itens|produtos)|o que) (?:precisamos|devemos) repor)(?: aqui)?(?: no estoque)?(?: hoje| agora)?$/,
  /^¿?qué (?:productos|artículos) (?:necesitamos|debemos) reponer(?: hoy| ahora)?$/,
  /^quels (?:articles|produits) faut-il réapprovisionner(?: aujourd['’]hui| maintenant)?$/,
  /^(?:आज |अभी )?कौन से (?:सामान|उत्पाद|आइटम) का स्टॉक (?:फिर से )?भरना है$/,
  /^(?:இன்று |இப்போது )?எந்த (?:பொருட்களின்|தயாரிப்புகளின்) இருப்பை (?:மீண்டும் )?நிரப்ப வேண்டும்$/,
];
function inventoryIntent(question) {
  if (require('./ask-posnic-commerce-insights.service').unsoldHistory(question))
    return 'no_sale_items';
  const current = question
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/[?.!]+$/, '');
  if (
    /^(?:any|which|what) (?:items|products|goods) (?:that )?(?:haven't|have not) (?:shifted|sold|moved)(?: at all)? (?:today|yesterday)$/.test(
      current
    ) ||
    /^(?:lista|liste|mostre) os (?:itens|produtos) que (?:estão|tão) parados(?: aqui)? (?:hoje|ontem),? sem nenhuma saída$/u.test(
      current
    )
  )
    return 'no_sale_items';
  if (require('./ai-assist-stock-snapshot').snapshot(question)) return 'low_stock';
  // Keep availability and an exact zero sold quantity in the same clause.
  const inventoryText = question
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/u, '');
  const restockText = inventoryText.trim().toLowerCase();
  // Read negated sales and available stock together. Without both, zero
  // movement and an empty shelf would be indistinguishable.
  const shelf = restockText
    .replace(/^(?:(?:arre|arey) )?(?:bhai|bhaiya)[, ]+/, '')
    .replace(/^batao(?: na)? /, '');
  if (
    /^aaj (?:ek|koi|kitni) bhi (?:unit|piece) (?:na|nahi) (?:bechi|biki) (?:hui )?(?:kya|kaun si|kaun se) (?:cheezein|items|products) (?:abhi bhi |abhi )?(?:dukaan|dukan|stock) mein (?:padi |pade )?hain$/.test(
      shelf
    )
  )
    return 'no_sale_items';
  if (restockQuestions.some((pattern) => pattern.test(restockText))) return 'low_stock';
  if (
    /^(?:இன்று|நேற்று) (?:பூஜ்யம்|பூஜ்ஜியம்|0) (?:அலகுகள்|யூனிட்கள்) (?:விற்பனையான|விற்ற) (?:ஸ்டாக்கில்|கையிருப்பில்) உள்ள (?:பொருட்கள்|தயாரிப்புகள்) (?:எவை|என்னென்ன)$/u.test(
      inventoryText
    )
  )
    return 'no_sale_items';
  if (
    /^welche (?:artikel|produkte|waren) (?:im lager|auf lager|im bestand) (?:hatten|haben) (?:heute|gestern) (?:keine|null|0) (?:verkäufe|verkaufseinheiten|verkauften einheiten)(?: erzielt| verzeichnet)?[?!.]*$/u.test(
      inventoryText.toLowerCase()
    )
  )
    return 'no_sale_items';
  // A zero-sales predicate excludes slow movers with any posted units.
  const stockQuery = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/^(?:na,? )?wie sieht(?:['’]s| es) aus[, :\u2014\u2013-]+/u, '');
  if (
    /^(?:(?:kannst|könntest) du (?:mal )?(?:kurz )?(?:schauen|prüfen),? )?welche (?:lagerartikel|produkte auf lager) (?:heute|gestern) (?:auf|bei) (?:null|0) verkaufseinheiten stehen[?!.]*$/u.test(
      stockQuery
    )
  )
    return 'no_sale_items';
  if (
    /^welche (?:lagerartikel|lagerprodukte|(?:artikel|produkte) auf lager) hatten (?:heute|gestern) (?:null|0|keine) verkäufe[?!.]*$/u.test(
      stockQuery
    )
  )
    return 'no_sale_items';
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/, '')
    .trim();
  if (
    /^welche (?:von den |der )?(?:sachen|artikel|artikeln|produkte|produkten|waren),? die wir (?:grad |gerade )?auf lager haben,? sind (?:heute|gestern) (?:noch )?nicht (?:rausgegangen|verkauft worden)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  if (
    /^¿?(?:qué|cuáles) (?:productos|artículos) en (?:stock|bodega) (?:no se vendieron|sin ventas|no se han vendido) (?:hoy|ayer)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  // Explicit zero units take precedence over the vague movement adjective.
  if (
    /^what(?:'s| is) not moving (?:today|yesterday)[?.!] (?:got|show me|give me) a list of (?:things|items|products) with (?:zero|no) sales[?.!]*$/iu.test(
      text
    )
  )
    return 'no_sale_items';
  if (unsoldStock.test(text) || zeroSalesQueries.some((query) => query.test(text)))
    return 'no_sale_items';
  if (
    /^(?:quels|liste les|affiche les) (?:articles|produits) (?:en stock|disponibles en (?:magasin|stock)) (?:n'ont (?:eu |enregistré )?aucune vente|ne se sont pas vendus|sans vente) (?:aujourd['’]hui|hier|cette semaine|ce mois|depuis le début de la journée)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  if (
    /^quais (?:itens|produtos) (?:estão sem vendas?|não tiveram vendas) (?:hoje|ontem),? mas (?:ainda )?(?:têm estoque|estão em estoque)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  if (
    /^(?:quais )?(?:produtos|itens) (?:(?:que )?(?:estão|temos|a gente tem) )?em estoque,? (?:mas |que )?não (?:(?:venderam|saíram) (?:nada|nenhuma unidade|nem uma unidade|uma única unidade)|tiveram vendas) (?:hoje|ontem)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  if (
    /^(?:आज|बीते कल) (?:अब तक )?(?:ऐसी |ऐसे )?कौन (?:सी|से) (?:चीजें|उत्पाद|आइटम|प्रोडक्ट्स) हैं जो स्टॉक में हैं (?:लेकिन|और|पर) (?:एक भी |बिल्कुल )?नहीं (?:बिकी|बिके|बिके हैं|बिकी हैं)।?$/u.test(
      text
    )
  )
    return 'no_sale_items';
  if (
    /^(?:இன்று|இன்றைக்கு|இன்னைக்கு|நேற்று|நேத்து) எந்த (?:ப்ரொடக்ட்ல|பொருள்|பொருளில்|ஐட்டம்) (?:ஒரு|ஒன்று) (?:யூனிட்|பீஸ்) கூட (?:விற்கப்படல|விற்கப்படவில்லை|விக்கல|விற்கவில்லை)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  // German negation modifies the sale, while the relative clause
  // qualifies available stock. Slow sales and zero sales are distinct.
  if (
    /^(?:welche|welche der) (?:produkte|artikel|waren),? (?:die (?:vorrätig|auf lager|verfügbar) sind|die wir auf lager haben),? wurden (?:heute|gestern|diese woche|diesen monat) (?:gar nicht|überhaupt nicht|kein einziges mal|nicht einmal) verkauft$/u.test(
      text
    )
  )
    return 'no_sale_items';
  // Zero units sold describes movement. The products are still in stock.
  if (
    /^(?:आज|बीते कल) (?:अब तक )?(?:जीरो|ज़ीरो|शून्य|0) (?:यूनिट|इकाई) (?:बिके|बिकने) वाले (?:स्टॉक|भंडार) में (?:मौजूद )?(?:प्रोडक्ट्स|उत्पाद|आइटम) (?:कौन से हैं|दिखाओ|बताओ)$/u.test(
      text
    )
  )
    return 'no_sale_items';
  if (
    /^(?:இன்று|இன்றைக்கு|இன்னைக்கு|நேற்று) (?:ஒண்ணும்|எதுவும்|ஒன்றும்|ஒண்ணு கூட|ஒன்று கூட) (?:விற்காத|விற்பனையாகாத),? (?:ஆனா |ஆனால் )?(?:ஸ்டாக்ல|இருப்பில்|கையிருப்பில்) (?:இருக்கிற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்|ப்ராடக்ட்ஸ்) (?:எவை|என்ன|எது)$/u.test(
      text
    )
  )
    return 'no_sale_items';
}
const { conversational } = require('./ai-assist-request-prefix');
module.exports = {
  reportCurrencies,
  salesHours,
  receiptHours,
  rankingHours,
  clockFilter,
  validRankingCategory,
  receiptProduct,
  namedProfit,
  namedMeasure,
  validReceiptProduct,
  salesActivity,
  unresolvedQuantity,
  quantityLeaderScope,
  zeroTaxSales,
  productProfitRatio,
  revenueRanking,
  tradingWindow,
  periods,
  standalone,
  openEndedSales,
  recordedRegisterTotal,
  receiptAverage: conversational(receiptAverage, { report: true }),
  averageIntent: conversational(averageIntent, { report: true }),
  conflictsWithRanking,
  unitsLeader: conversational(unitsLeader, { report: true }),
  inventoryIntent: conversational(inventoryIntent, { report: true }),
  combinedSales: conversational(combinedSales, { report: true }),
};
