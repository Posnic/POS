'use strict';

const { checkoutLanguage } = require('./ai-assist-languages');

// Keep the original product text, including SKU punctuation and numbers.
// Relative questions reuse the same outlet-scoped references as English.
const quantityQueries = {
  ta: /^(?<item>.+?) பொருளில் (?<qty>\d+(?:\.\d+)?) (?:கிடைக்குமா|இருக்கிறதா|இருக்கா)$/u,
  hi: /^(?:क्या )?(?<item>.+?) (?:उत्पाद|आइटम) की (?<qty>\d+(?:\.\d+)?) (?:इकाइयाँ|इकाइयां|इकाई) (?:उपलब्ध|स्टॉक में) (?:हैं|है)$/u,
  es: /^¿?(?:tenemos|hay) (?<qty>\d+(?:[.,]\d+)?) unidades? del (?<item>.+?) producto(?: en stock)?$/iu,
  fr: /^(?:avons-nous|a-t-on) (?<qty>\d+(?:[.,]\d+)?) unités? du (?<item>.+?) produit(?: en stock)?$/iu,
};

const languages = {
  ta: {
    low: 'குறைந்த கையிருப்பு',
    atAlert: (limit) => 'எச்சரிக்கை அளவான ' + limit + ' இல் உள்ளது.',
    belowAlert: (limit, gap) =>
      'எச்சரிக்கை அளவு ' + limit + ' · ' + (gap ?? '0.001 க்கும் குறைவான') + ' பற்றாக்குறை.',
    invalidQuantity: 'மூன்று தசம இடங்களுக்கு மிகாமல், பூஜ்ஜியத்தை விட அதிகமான அளவை உள்ளிடவும்.',
    requested: 'தேவை',
    short: (n) => n + ' குறைவு',
    tiny: '0.001 க்கும் குறைவான பற்றாக்குறை',
    identify: 'பொருளின் பெயர் அல்லது குறியீட்டைச் சொல்லவும்.',
    choose: (name) =>
      '“' + name + '” என்ற பெயரில் எந்தப் பொருளின் கையிருப்பைச் சரிபார்க்க வேண்டும்?',
    search: 'பொருள் கிடைக்கவில்லை. பெயர் அல்லது குறியீடு மூலம் தேடவும்.',
    unavailable:
      'தேர்ந்தெடுத்த பொருள் இந்தக் கடையில் கிடைக்கவில்லை. வேறு பொருளைத் தேர்ந்தெடுக்கவும்.',
    question: (item) => item + ' ஸ்டாக் எவ்வளவு?',
    queries: [
      /^(.+?) (?:எவ்வளவு (?:கையிருப்பில்|ஸ்டாக்கில்) (?:உள்ளது|இருக்கிறது|இருக்கு)|(?:ஸ்டாக்|கையிருப்பு) எவ்வளவு(?: உள்ளது| இருக்கு)?)$/u,
      /^(.+?) (?:கையிருப்பில்|ஸ்டாக்கில்) எவ்வளவு (?:உள்ளது|இருக்கிறது|இருக்கு)$/u,
    ],
    again: /^இப்போது எவ்வளவு (?:உள்ளது|இருக்கு|இருக்கிறது)$/u,
    title: 'தற்போதைய கையிருப்பு',
    columns: ['பொருள்', 'கையிருப்பு', 'நிலை'],
    states: [
      'கையிருப்பில் உள்ளது',
      'கையிருப்பில் இல்லை',
      'எதிர்மறை கையிருப்பு',
      'அளவு கண்காணிக்கப்படவில்லை',
      'அளவு தெரியவில்லை',
      'காலாவதியானது',
      'காலாவதி தேதியைச் சரிபார்க்கவும்',
    ],
  },
  hi: {
    low: 'कम स्टॉक',
    atAlert: (limit) => 'स्टॉक चेतावनी सीमा ' + limit + ' पर है।',
    belowAlert: (limit, gap) =>
      'चेतावनी सीमा ' + limit + ' · ' + (gap ?? '0.001 से कम') + ' की कमी।',
    invalidQuantity: 'शून्य से अधिक मात्रा दर्ज करें, दशमलव के बाद अधिकतम तीन अंक रखें।',
    requested: 'माँगी गई मात्रा',
    short: (n) => n + ' कम',
    tiny: '0.001 से कम की कमी',
    identify: 'उत्पाद का नाम या कोड बताएं।',
    choose: (name) => '“' + name + '” के लिए किस उत्पाद का स्टॉक देखना है?',
    search: 'उत्पाद नहीं मिला। नाम या कोड से खोजें।',
    unavailable: 'चुना हुआ उत्पाद इस दुकान में उपलब्ध नहीं है। कोई दूसरा उत्पाद चुनें।',
    question: (item) => item + ' का स्टॉक कितना है?',
    queries: [
      /^(.+?) (?:का कितना स्टॉक|का स्टॉक कितना|कितना स्टॉक में) (?:है|बचा है)$/u,
      /^(.+?) (?:की|का) कित(?:नी|ना) मात्रा स्टॉक में है$/u,
    ],
    again: /^अब कितना स्टॉक (?:बचा )?है$/u,
    title: 'मौजूदा स्टॉक',
    columns: ['उत्पाद', 'मात्रा', 'स्थिति'],
    states: [
      'स्टॉक में है',
      'स्टॉक खत्म है',
      'ऋणात्मक स्टॉक',
      'मात्रा की निगरानी नहीं होती',
      'मात्रा अज्ञात है',
      'समाप्ति तिथि बीत चुकी है',
      'समाप्ति तिथि जाँचें',
    ],
  },
  es: {
    low: 'Stock bajo',
    atAlert: (limit) => 'En el nivel de alerta de ' + limit.replace('.', ',') + '.',
    belowAlert: (limit, gap) =>
      (gap === null ? 'Menos de 0,001' : gap.replace('.', ',')) +
      ' por debajo del nivel de alerta de ' +
      limit.replace('.', ',') +
      '.',
    invalidQuantity: 'Introduce una cantidad positiva con hasta tres decimales.',
    requested: 'Solicitado',
    short: (n) => (n === '1' ? 'Falta ' : 'Faltan ') + n.replace('.', ','),
    tiny: 'Falta menos de 0,001',
    identify: 'Indica el nombre o el código del producto.',
    choose: (name) => '¿Qué producto de «' + name + '» quieres consultar?',
    search: 'No se encontró el producto. Busca por nombre o código.',
    unavailable: 'El producto seleccionado no está disponible en esta tienda. Elige otro producto.',
    question: (item) => '¿Cuánto stock queda de ' + item + '?',
    queries: [
      /^¿?cu[aá]nto stock (?:queda|hay|tenemos) de (.+)$/iu,
      /^¿?cu[aá]ntas unidades de (.+?) (?:quedan|hay en stock)$/iu,
    ],
    again: /^¿?cu[aá]nto (?:stock )?queda ahora$/iu,
    title: 'Existencias actuales',
    columns: ['Producto', 'Cantidad', 'Estado'],
    states: [
      'En stock',
      'Agotado',
      'Stock negativo',
      'Sin seguimiento de cantidad',
      'Cantidad desconocida',
      'Caducado',
      'Revisar fecha de caducidad',
    ],
  },
  fr: {
    low: 'Stock faible',
    atAlert: (limit) => 'Au seuil d’alerte de ' + limit.replace('.', ',') + '.',
    belowAlert: (limit, gap) =>
      (gap === null ? 'Moins de 0,001' : gap.replace('.', ',')) +
      ' sous le seuil d’alerte de ' +
      limit.replace('.', ',') +
      '.',
    invalidQuantity: 'Saisissez une quantité positive avec trois décimales au maximum.',
    requested: 'Demandé',
    short: (n) => 'Il manque ' + n.replace('.', ','),
    tiny: 'Il manque moins de 0,001',
    identify: 'Indiquez le nom ou le code du produit.',
    choose: (name) => 'Quel produit « ' + name + ' » souhaitez-vous vérifier ?',
    search: 'Produit introuvable. Recherchez par nom ou par code.',
    unavailable:
      'Le produit sélectionné est indisponible dans ce magasin. Choisissez un autre produit.',
    question: (item) => 'Quel est le stock de ' + item + ' ?',
    queries: [
      /^quel est le stock (?:actuel )?(?:de |d['’])(.+)$/iu,
      /^combien (?:de |d['’])(.+?) (?:reste-t-il|avons-nous) en stock$/iu,
    ],
    again: /^combien en reste-t-il$/iu,
    title: 'Stock actuel',
    columns: ['Produit', 'Quantité', 'État'],
    states: [
      'En stock',
      'Rupture de stock',
      'Stock négatif',
      'Quantité non suivie',
      'Quantité inconnue',
      'Date dépassée',
      'Vérifier la date de péremption',
    ],
  },
};

// Positions refer to the last displayed basket, never to catalog order.
// Keep numeric product names intact unless an explicit line marker is present.
const lineQueries = [
  [
    'en',
    /^(?:how (?:much|many) of (?:the )?(.+?) (?:is|are) (?:left|in stock|on hand|remaining)|(?:check |show )?stock (?:for|of) (?:the )?(.+))$/iu,
    ['first', 'second', 'third', 'fourth', 'fifth'],
    'last',
  ],
  [
    'ta',
    /^(.+?) பொருளின் (?:கையிருப்பு|ஸ்டாக்) எவ்வளவு$/u,
    ['முதல்', 'இரண்டாவது', 'மூன்றாவது', 'நான்காவது', 'ஐந்தாவது'],
    'கடைசி',
  ],
  [
    'hi',
    /^(.+?) (?:उत्पाद|आइटम) का (?:स्टॉक कितना|कितना स्टॉक) है$/u,
    ['पहले', 'दूसरे', 'तीसरे', 'चौथे', 'पाँचवें'],
    'आखिरी',
  ],
  [
    'es',
    /^¿?cu[aá]nto stock (?:queda|hay) del (.+?) producto$/iu,
    ['primer', 'segundo', 'tercer', 'cuarto', 'quinto'],
    'último',
  ],
  [
    'fr',
    /^quel est le stock du (.+?) produit$/iu,
    ['premier', 'deuxième', 'troisième', 'quatrième', 'cinquième'],
    'dernier',
  ],
];

function linePosition(language, ref, positions, last) {
  if (language === 'en') {
    const number =
      /^line (\d{1,3})$/.exec(ref) ||
      /^(\d{1,3})(?:st|nd|rd|th) (?:one|item|line|product)$/.exec(ref);
    if (number) return Number(number[1]);
    ref = /^(.+?) (?:one|item|line|product)$/.exec(ref)?.[1];
  }
  if (ref === last) return 'last';
  const index = positions.indexOf(ref);
  if (index >= 0) return index + 1;
}

function stockLine(input) {
  for (const [language, pattern, positions, last] of lineQueries) {
    const request = quantityQueries[language]?.exec(input)?.groups;
    if (request) {
      const position = linePosition(language, request.item.toLowerCase(), positions, last);
      if (position !== undefined)
        return { language, position, quantity: Number(request.qty.replace(',', '.')) };
    }
    const match = pattern.exec(input);
    if (!match) continue;
    const position = linePosition(language, (match[1] || match[2]).toLowerCase(), positions, last);
    if (position !== undefined) return { language, position };
  }
}

function requestedLine(counted) {
  if (!counted || !/^of /i.test(counted.name)) return;
  const ref = counted.name.toLowerCase().replace(/^of (?:the )?/, '');
  const [language, , positions, last] = lineQueries.find(([lang]) => lang === 'en');
  const position = linePosition(language, ref, positions, last);
  if (position !== undefined) return { language, position, quantity: counted.quantity };
}

function parse(text) {
  const input = text.replace(/\s+/g, ' ').replace(/।$/u, '').trim();
  const line = stockLine(input);
  if (line) return line;
  for (const [language, spec] of Object.entries(languages)) {
    if (spec.again.test(input)) return { language, again: true };
    for (const pattern of spec.queries) {
      const name = pattern.exec(input)?.[1].trim();
      if (
        name &&
        name.length <= 200 &&
        !/[,;]|நேற்று|கடந்த|கிளைகள|कल |पिछले|शाखाओं|\b(?:ayer|sucursales|tiendas|hier|magasins|yesterday|outlets|branches)\b/iu.test(
          name
        )
      )
        return { language, name };
    }
  }
}

const states = [
  'In stock',
  'Out of stock',
  'Negative stock',
  'Quantity not tracked',
  'Quantity unknown',
  'Expired',
  'Check expiry date',
];
function labels(req, prefs, detected) {
  const language = checkoutLanguage(req, prefs, detected);
  return Object.hasOwn(languages, language) ? languages[language] : null;
}

function localize(snapshot, req, prefs, detected, alert) {
  const spec = labels(req, prefs, detected);
  if (!spec) return snapshot;
  const { title, columns, states: translated } = spec;
  const rows = snapshot.presentation.rows.map(([name, qty, state]) => [
    name,
    qty,
    state
      .split(' · ')
      .map((part) => (part === 'Low stock' ? spec.low : translated[states.indexOf(part)] || part))
      .join(' · '),
  ]);
  let answer = rows.length === 1 ? rows[0].join(' · ') : title + ' · ' + rows.length;
  if (rows.length === 1 && alert) {
    const limit = String(alert.limit);
    answer +=
      '\n' + (alert.difference === 0 ? spec.atAlert(limit) : spec.belowAlert(limit, alert.gap));
  }
  return {
    ...snapshot,
    answer,
    summary: answer,
    presentation: { ...snapshot.presentation, title, columns, rows },
  };
}

// Keep the quantities numeric for the report and export renderers. Only a
// single referenced line has a common unit for both column headings.
function quantityReport(response, item, req, prefs, language) {
  const spec = labels(req, prefs, language);
  const view = response.presentation;
  const unit = typeof item.unit === 'string' ? item.unit.trim() : '';
  const suffix = unit ? ' (' + unit + ')' : '';
  if (spec) {
    const [name, onHand, status] = spec.columns;
    view.title = spec.title;
    view.columns = [name, spec.requested, onHand, status];
    const row = view.rows[0];
    const state = row[3];
    const short = /^Short by (\d+(?:\.\d+)?)$/.exec(state);
    row[3] = short
      ? spec.short(short[1])
      : state === 'Short by less than 0.001'
        ? spec.tiny
        : spec.states[states.indexOf(state === 'Available' ? 'In stock' : state)] || state;
    response.answer = response.summary = row[0] + ' · ' + row[3];
  }
  view.columns[1] += suffix;
  view.columns[2] += suffix;
}

module.exports = { parse, requestedLine, localize, labels, quantityReport };
