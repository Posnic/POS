'use strict';

// Complete daily report requests only. Consume multiword qualifiers as units
// so a single tender, a second date or a named entity cannot disappear.
const languages = [
  {
    locale: 'en',
    day: "today|yesterday|today's|yesterday's",
    // Bare sales already has an outlet-currency-aware report route.
    sales: 'sales value|sales amount|sales number|takings|ring up|pull in|brought in',
    total: 'total|in total',
    clock:
      'same as now|by this time|as of this time|up to this time|through this time|by now|by the same time|up to now',
    plainSales: 'sales|turnover|revenue',
    all: 'all payments added up|all payments included|counting every single payment',
    average: 'average',
    receipt: 'per docket|per receipt|per bill',
    filler:
      "what's|what is|what was|what did we|how much did we|the|our|from|for|come to|alright|let's see|how much have we|altogether|we've taken|so far|again",
  },
  {
    locale: 'pt',
    day: 'hoje|ontem',
    sales: 'vendas registradas|vendas|faturamos',
    inflow: 'tudo que entrou|tudo o que entrou|o que entrou|entradas',
    methods: 'por todos os meios|por todos os meios de pagamento|por todas as formas de pagamento',
    total: 'total',
    all: 'em todos os métodos de pagamento|em todas as formas de pagamento|somando todas as formas de pagamento',
    average: 'média',
    receipt: 'por cupom|por conta nos pedidos|por recibo|por venda',
    profit: 'lucro bruto',
    basis:
      'sem considerar despesas|sem contar despesas fixas|sem contar despesas|antes de tirar despesas',
    filler:
      'então|e|? só pra comparar|? só para comparar|só pra comparar|só para comparar|qual|foi|é|o|a|do|das|de|valor|quanto|tá|em|tive|tivemos|com|as|nas|hein|ah|me diz uma coisa|viu|inteiro|de novo|deu|nos|no',
  },
  {
    locale: 'es',
    day: 'hoy|ayer',
    sales: 'ventas registradas|ventas',
    total: 'total',
    all: 'en todos los métodos de pago|con todos los métodos de pago',
    average: 'promedio',
    receipt:
      'por ticket de venta|por ticket|por cuenta|por recibo|por comprobante|cada cuenta por comprobante',
    profit: 'ganancia bruta|utilidad bruta|beneficio bruto',
    basis:
      'sin incluir gastos generales|sin contar gastos|antes de gastos operativos|antes de restar gastos operativos',
    filler: 'a ver|hola|oye|cuál|es|el|monto|importe|valor|de|las|la|fue|en|cuánto|eh|y|foi|del',
  },
  {
    locale: 'hi',
    day: 'आज|कल',
    sales: 'बिक्री|सेल्स',
    total: 'कुल',
    fullDay: 'पूरे दिन में',
    all: 'सभी भुगतान विधियों के माध्यम से|सभी पेमेंट तरीकों में मिलाकर|सारे भुगतान तरीकों में मिलाकर|सभी पेमेंट मोड के ज़रिए',
    average: 'औसत|औसतन',
    receipt: 'प्रति रसीद|हर बिल|प्रति बिल',
    profit: 'सकल लाभ',
    earnings: 'कुल मुनाफा|कुल मुनाफ़ा|कमाया',
    basis: 'खर्च छोड़कर|ओवरहेड्स को छोड़कर|ऑपरेटिंग खर्च घटाने से पहले|कोई ऑपरेटिंग खर्च घटाए बिना',
    filler:
      'दर्ज|राशि|कितनी|कितना|क्या|है|था|थी|मूल्य|बिल|से|अर्जित|हुई|का|की|अमाउंट|रहा|बताओ न|में|रुपया|आया|पर|रही|के|हुआ|वैल्यू',
  },
  {
    locale: 'ta',
    day: 'இன்றைக்கு|இன்று|நேத்து|நேற்றைய தினம்|நேற்று',
    sales: 'விற்பனை|சேல்ஸ்|விற்பனையில்|சேல்ஸ்ல|விற்பனையும்',
    Cash: 'கேஷ்|ரொக்கம்|பணம்',
    Card: 'கார்டு|கார்டு மூலம்|கார்டின்|கார்ட்|அட்டை',
    UPI: 'யூபிஐ|யூபிஐன்|யுபிஐ|யூபிஐயின்',
    combine: 'சேர்த்து|மொத்தமாக சேர்த்து|கூட்டி',
    list: 'எல்லா|அனைத்து',
    total: 'மொத்தம்|மொத்தமா|மொத்த',
    all: 'அனைத்து பணம் செலுத்தும் முறைகளிலும்|எல்லா பேமெண்ட் முறைகளிலும் சேர்த்து|எல்லா பேமெண்ட் முறையிலும் சேர்த்து',
    average: 'சராசரி|சராசரியா',
    receipt: 'ஒவ்வொரு ரசீத்துக்கான|ஒரு ரசீதுக்கு|ஒரு பில்லுக்கு|ரசீதுக்கு',
    earnings: 'மொத்த இலாபம்|மொத்த லாபம்|மொத்த ப்ராப்ட்',
    basis:
      'மொத்த செலவுகளை கழிக்காமல்|மொத்த செலவுகள் கழிக்கப்படாமல்|ஆபரேட்டிங் செலவு கழிக்காமல்|செலவு கழிக்காம',
    filler:
      'பதிவு செய்யப்பட்ட|தொகை|எவ்வளவு|பில்|ஈட்டிய|மதிப்பு|எவ்ளோ|ரேக்கார்ட் ஆச்சு|வந்திருக்கு|இருந்து|கிடைச்ச|வால்யூ|போட்டிருக்கோம்|வந்திருந்து|என்ன|ஆச்சு|வந்துச்சு|ஒட்டுங்களுக்கு|வந்தது',
  },
];

// The same day and sales vocabulary can describe a single total or a
// breakdown. Keep grouping words out of the total and average grammars.
const breakdowns = {
  en: {
    group:
      'by payment method|by payment type|by payment mode|by method|by tender|by payment methods',
    split: 'split|break down|breakdown|broken down|break up|separate',
    plainSales: 'sales|turnover|revenue',
    paying: 'people been paying|customers been paying',
    filler:
      "can you|could you|please|show|show me|give me|how did|how do|how is|how was|how's|how have|how've|were|are|the|our|of|for|me",
  },
  es: {
    group: 'por forma de pago|por método de pago|por tipo de pago|por medio de pago',
    split: 'distribución|desglose|repartida|dividido|se reparten|se dividen|desglosa',
    plainSales: 'venta',
    filler: 'cuál|es|fue|cómo|quedó|la|las|de|el|del|muestra|muéstrame|oye|por favor',
  },
  pt: {
    group:
      'por forma de pagamento|por método de pagamento|por tipo de pagamento|por meio de pagamento',
    split: 'divisão|separar|dividir|dividido|divididas|detalhar',
    amount: 'valor',
    filler: 'como|foi|ficou|a|o|das|de|as|pode|por favor|mostre|mostrar',
  },
  hi: {
    group:
      'भुगतान विधि के अनुसार|भुगतान विधियों के अनुसार|पेमेंट के तरीके के हिसाब से|पेमेंट तरीकों में|भुगतान के तरीके से|भुगतान के तरीके के अनुसार',
    split: 'विभाजित करके|विभाजित|ब्रेकडाउन|बांटकर|बाँटकर|तोड़कर',
    filler: 'की|को|में|विभिन्न|कैसे|है|दिखाएं|दिखाओ|दिखाइए|अलग-अलग|बताओ',
  },
  ta: {
    group:
      'பணம் செலுத்தும் முறைகள் வாரியாக|பேமெண்ட் முறை வாரியா|பேமெண்ட் முறையில|கட்டண முறைப்படி|கட்டண முறை வாரியாக|தனித் தனியா|தனித்தனியாக',
    plainSales: 'விற்பனையை',
    Cash: 'கேஷ்|ரொக்கம்',
    Card: 'கார்டு|கார்ட்|அட்டை',
    UPI: 'யூபிஐ|யூபிஐலாம்|யுபிஐ',
    split: 'பிரித்துக்|பிரிச்சிருக்கு|பிரேக்டவுன்|பிரித்து',
    filler:
      'காட்ட முடியுமா|எப்படி|சொல்லு|காட்டுங்கள்|காட்டு|காட்டவும்|என|எவ்ளோ|ஆச்சு|எவ்வளவு|வந்தது',
  },
};

// Product comparisons need both the measure and its subject. A high
// quantity is not a high selling price, and zero sales is not zero stock.
// Only consume complete clauses, leaving unrecognised filters to the planner.
const products = {
  en: {
    product: "items|products|skus|things|item|product|one item's|what's|which items|which products",
    leader: 'the most|most|highest|best selling',
    sold: 'flying off the shelves|shifting|sold|selling|moved',
    units:
      'by unit count|by count|by quantity|by units sold|in terms of actual units sold|in units',
    none: "with no sales|with no takers|have not been sold|haven't been sold|haven't shifted|didn't sell|sold nothing",
    stock: 'currently in stock|in stock|on hand',
    filler:
      "so|out of everything we've moved|which|any|been|there|sitting|that are|that|even once|at all|got a list of|show me|list",
  },
  es: {
    product: 'productos|artículos|el artículo|el producto|producto|artículo',
    implied: 'qué se vendió más',
    leader: 'más vendido|se vendió más|se llevó más|se llevó',
    units:
      'por número de unidades|por cantidad de unidades|más unidades vendidas|más unidades|unidades|en unidades',
    none: 'no han tenido ventas|no han vendido nada|no se han vendido ni uno|no se han vendido|sin ventas',
    stock: 'en existencia|en existencias|en inventario|en stock',
    filler: 'qué|cuál|es|fue|pues|aún|aunque estén|que|hay|lista|los|muestra',
  },
  pt: {
    product: 'produtos|itens|produto|item',
    implied: 'qual tá mais vendido|qual foi o mais vendido',
    leader: 'mais vendido|mais vendeu',
    units: 'em quantidade de unidades|em quantidade|em unidades|em termos de quantidade',
    none: 'não tiveram nenhuma venda|não foram vendidos|não venderam nada|sem venda|sem vendas',
    noMovement: 'sem nenhuma saída',
    idle: 'tão parados aqui|estão parados aqui',
    stock: 'no estoque|em estoque|têm estoque',
    filler:
      'ei|qual|quais|foi|o|os|que|tá|hein|no final das contas|estão|mas|ainda|lista|liste|pode',
  },
  hi: {
    product: 'आइटम|आइटम्स|सामान|चीज|चीजों|चीज़ों|उत्पाद|वस्तु',
    leader: 'सबसे अधिक|सबसे ज्यादा|सबसे ज़्यादा',
    sold: 'बिका|बिकी|बिके|बिकने वाला|बिकने वाली',
    units: 'इकाइयों की संख्या के आधार पर|यूनिट में|यूनिट|यूनिट्स|इकाइयाँ|इकाइयों में',
    none: 'कोई बिक्री न होने वाले|बिके ही नहीं|एक भी बिक्री नहीं हुई|एक भी बिकी नहीं हुई|नहीं बिके',
    stock: 'स्टॉक में मौजूद|स्टॉक में',
    filler:
      'कौन सा|कौन-सा|कौन सी|कौन से|है|हैं|थी|था|थे|ऐसे|जो|जिन|की|सूची दिखाओ|अभी तक|उनकी लिस्ट बनाओ',
  },
  ta: {
    product: 'பொருள்|பொருளை|ஐட்டம்|ஐட்டங்க|பொருட்கள்|பொருள்கள்',
    leader: 'அதிக|அதிகபட்ச|மிகச் சிறப்பா',
    sold: 'விற்பனையான|விற்றோம்|விற்றிருக்கு|விற்பனையாக போச்சு|விற்பனை ஆன',
    units: 'அலகுகளில்|எண்ணிக்கையில்|யூனிட்|யூனிட்டுல|எத்தனை யூனிட் விற்றதுனால',
    none: 'விற்பனை இல்லாமல் இருக்கும்|ஒண்ணும் விற்காத|ஒரு கூட்டுக்கூட விற்காத|ஒரு பொருளும் விற்காத|விற்காத',
    stock: 'ஸ்டாக்|ஸ்டாக்ல|கையிருப்பில்',
    filler: 'எது|எந்த|எவை|என்ன|என்னென்ன|எல்லாம்|இருக்கிற|லிஸ்ட் பண்ணு',
  },
};

function productMeasure(roles, locale) {
  if (roles.has('implied'))
    return roles.size === 2 && roles.has('units') ? { intent: 'top_items', locale } : null;
  if (!roles.has('product')) return null;
  // A stock movement alone is not evidence of a sale.
  if (roles.has('noMovement') || roles.has('idle'))
    return roles.size === 3 && roles.has('idle') && roles.has('noMovement')
      ? { intent: 'no_sale_items', locale }
      : null;
  if (roles.has('none') && !roles.has('sold') && !roles.has('leader') && !roles.has('units'))
    return { intent: 'no_sale_items', locale };
  if (!roles.has('leader') || !roles.has('units') || roles.has('stock') || roles.has('none'))
    return null;
  if (!roles.has('sold') && !['es', 'pt'].includes(locale)) return null;
  return { intent: 'top_items', locale };
}

const lexicons = languages
  .flatMap((base) => [
    base,
    { locale: base.locale, day: base.day, ...products[base.locale] },
    {
      locale: base.locale,
      day: base.day,
      sales: base.sales,
      total: base.total,
      ...breakdowns[base.locale],
    },
  ])
  .map(({ locale, ...language }) => {
    const words = new Map();
    const starts = new Set();
    let width = 0;
    for (const [role, phrases] of Object.entries(language)) {
      for (const phrase of phrases.normalize('NFC').split('|')) {
        width = Math.max(width, phrase.split(' ').length);
        if (role === 'day') starts.add(phrase.split(' ')[0]);
        words.set(phrase, role);
      }
    }
    return {
      words,
      width,
      starts,
      locale,
      breakdown: Boolean(language.group),
      product: Boolean(language.product),
    };
  });

function measureRoles(tokens, words, width) {
  const roles = new Set();
  let i = 0;
  while (i < tokens.length) {
    let end = Math.min(tokens.length, i + width);
    let role;
    while (end > i && !(role = words.get(tokens.slice(i, end).join(' ')))) end--;
    if (!role || roles.has(role)) break;
    if (role !== 'filler') roles.add(role);
    i = end;
  }
  return i === tokens.length ? roles : null;
}

const hindiProducts = lexicons.find((entry) => entry.product && entry.locale === 'hi');
function hindiRanking(text) {
  if (text.length > 240) return;
  const period = /^(इस|पिछले|पिछली) (हफ़्ते|हफ्ते|सप्ताह|महीने|माह|साल|वर्ष) (.+)$/u.exec(text);
  if (!period) return;
  const tokens = period[3].replace(/।$/u, '').split(' ');
  const roles = measureRoles(tokens, hindiProducts.words, hindiProducts.width);
  if (!roles || roles.has('day') || productMeasure(roles, 'hi')?.intent !== 'top_items') return;
  const unit = /^(?:साल|वर्ष)$/u.test(period[2])
    ? 'year'
    : /^(?:महीने|माह)$/u.test(period[2])
      ? 'month'
      : 'week';
  return { period: (period[1] === 'इस' ? '' : 'last_') + unit, rankingLocale: 'hi' };
}

function parseMeasure(question) {
  if (typeof question !== 'string' || !question || question.length > 240) return null;
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[?!।\s]+$/u, '')
    .replaceAll('?', ' ? ')
    .replace(/[¿,…\u2014]+|\.{3}/gu, ' ')
    .trim();
  // Only a complete daily request can use the manual two-method guide.
  const spoken = text.replace(/\s+/g, ' ').replace(/^(?:hey )?(?:just )?catching up /, '');
  if (
    /^how much did we (?:pull in|take in|collect|ring up) (?:in total|total|altogether) (?:today|yesterday) (?:from |for )?(?:both )?(?:cash|cards?|upi) *(?:and|&|\+) *(?:cash|cards?|upi)(?: both| together| combined)?$/.test(
      spoken
    )
  ) {
    const modes = require('./ask-posnic-scheduled-financials').tenderPair(spoken);
    if (modes) return { intent: 'payment_mix', locale: 'en', modes };
  }
  // A single method asks for its allocated share, including split tenders.
  // Keep explicit receipt totals, counts and employee filters on their own paths.
  const method =
    /^(?:what (?:are|were|was) (?:my |our )?|how much (?:did (?:i|we) make (?:in|from) |was (?:paid |taken )?(?:in|by) ))(cash|card|upi)(?: sales)? (today|yesterday)$/.exec(
      text
    );
  if (method)
    return {
      intent: 'payment_mix',
      locale: 'en',
      modes: [{ cash: 'Cash', card: 'Card', upi: 'UPI' }[method[1]]],
    };
  // A list ending with “other methods” explicitly requests the whole mix.
  const inclusive = text.replace(
    /\b(?:across|between) (?:cash|cards?|upi)(?:\s+(?:cash|cards?|upi))*\s+and other (?:payment )?methods$/u,
    'by payment method'
  );
  const tokens = (
    inclusive === text
      ? text
      : inclusive.replace(/\bcash split by payment method$/, 'sales split by payment method')
  ).split(/\s+/);
  for (const { words, width, starts, locale, breakdown, product } of lexicons) {
    if (!tokens.some((token) => starts.has(token))) continue;
    const roles = measureRoles(tokens, words, width);
    if (!roles?.delete('day')) continue;
    if (product) {
      const parsed = productMeasure(roles, locale);
      if (parsed) return parsed;
      continue;
    }
    if (breakdown) {
      // A named method alone is a filter, never a request for all tenders.
      const named = ['Cash', 'Card', 'UPI'].filter((k) => roles.has(k));
      if (named.length && (locale !== 'ta' || named.length < 2)) continue;
      if (
        roles.has('group') &&
        (roles.has('sales') ||
          roles.has('plainSales') ||
          (roles.has('split') &&
            (roles.has('paying') || roles.has('amount') || roles.has('total'))))
      )
        return { intent: 'payment_mix', locale, modes: named };
      continue;
    }
    if (
      roles.has('clock') &&
      tokens.includes('yesterday') &&
      roles.has('total') &&
      roles.size === 3 &&
      (roles.has('sales') || roles.has('plainSales'))
    )
      return { intent: 'recorded_total', locale, sameClock: true };
    if (
      roles.has('total') &&
      roles.has('methods') &&
      roles.size === 3 &&
      (roles.has('inflow') || roles.has('sales'))
    )
      return { intent: 'payment_mix', locale, modes: [] };
    const modes = [...roles].filter((key) => ['Cash', 'Card', 'UPI'].includes(key));
    if (
      modes.length >= 2 &&
      roles.has('combine') &&
      roles.has('sales') &&
      [...roles].every(
        (k) => modes.includes(k) || ['list', 'combine', 'sales', 'total'].includes(k)
      )
    )
      return { intent: 'payment_mix', locale, modes };
    if (
      roles.has('earnings') &&
      roles.has('basis') &&
      [...roles].every((k) => ['earnings', 'sales', 'basis'].includes(k))
    )
      return { intent: 'gross_profit', locale };
    if (roles.has('profit') && [...roles].every((k) => ['profit', 'sales', 'basis'].includes(k)))
      return { intent: 'gross_profit', locale };
    if (
      roles.has('average') &&
      roles.has('receipt') &&
      [...roles].every((k) => ['average', 'receipt', 'sales'].includes(k))
    )
      return { intent: 'receipt_average', locale };
    // A day and a total alone do not identify a business measure.
    if (
      roles.size === 1 &&
      roles.has('total') &&
      ((locale === 'es' && tokens.includes('cuánto')) ||
        (locale === 'pt' && tokens.includes('quanto')))
    )
      return { contextual: true, locale };
    if (roles.has('total') && roles.has('all') && roles.size === 2)
      return { intent: 'recorded_total', locale };
    if (
      roles.has('sales') &&
      (roles.has('total') ||
        roles.has('fullDay') ||
        roles.has('all') ||
        tokens.includes('faturamos')) &&
      [...roles].every((k) => ['sales', 'total', 'all', 'fullDay'].includes(k))
    )
      return { intent: 'recorded_total', locale };
  }
  return null;
}

// Keep manual instructions separate from live figures and from payment
// breakdowns. A tender total can differ from the value of recorded sales.
const directions = {
  en: [
    'Filter Sales History by date.',
    'Check total sales for this branch.',
    'Divide total sales by the number of bills.',
    'Subtract the cost of goods sold from sales.',
  ],
  es: [
    'Filtra Sales History por fecha.',
    'Consulta las ventas totales de esta sucursal.',
    'Divide las ventas entre el número de tickets.',
    'Resta el coste de los productos vendidos a las ventas.',
  ],
  pt: [
    'Filtre Sales History por data.',
    'Confira o total de vendas desta filial.',
    'Divida as vendas pelo número de cupons.',
    'Subtraia das vendas o custo dos produtos vendidos.',
  ],
  hi: [
    'Sales History में तारीख चुनें।',
    'इस शाखा की कुल बिक्री देखें।',
    'कुल बिक्री को बिलों की संख्या से भाग दें।',
    'बिक्री में से बिके माल की लागत घटाएँ।',
  ],
  ta: [
    'Sales History-ல் தேதியைத் தேர்ந்தெடுக்கவும்.',
    'இந்தக் கிளையின் மொத்த விற்பனையைப் பார்க்கவும்.',
    'மொத்த விற்பனையை பில்களின் எண்ணிக்கையால் வகுக்கவும்.',
    'விற்பனையிலிருந்து விற்ற பொருட்களின் அடக்க விலையைக் கழிக்கவும்.',
  ],
};

// “Do dia” names a daily report but does not identify the business date.
function paymentDayMissing(question) {
  return /^(?:(?:como (?:que )?se dividiu|como ficou|mostre|separe) )?(?:o pagamento|os pagamentos|as vendas) do dia (?:por (?:forma|tipo|método) de pagamento|entre (?:dinheiro|cartão|pix)(?: (?:dinheiro|cartão|pix))* e (?:tal|outros meios|outras formas))$/u.test(
    question
      .normalize('NFC')
      .toLowerCase()
      .replace(/,/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[?!. ]+$/u, '')
  );
}

function paymentSelection(question) {
  const parsed = parseMeasure(question);
  if (parsed?.intent === 'payment_mix') return parsed;
}

function sameClock(question) {
  return parseMeasure(question)?.sameClock === true;
}

function dailyMeasure(question) {
  return parseMeasure(question)?.intent || null;
}

function totalLocale(question) {
  if (!/cuánto|quanto/iu.test(question.normalize('NFC'))) return null;
  const parsed = parseMeasure(question);
  return parsed?.contextual ? parsed.locale : null;
}

// Resolve only a complete choice immediately after the daily-total prompt.
// Regenerate the two read-only requests locally, never execute a stored label.
function totalChoice(text) {
  const choice = text
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/u, '')
    .trim();
  if (
    /^(?:(?:show(?: me)?|give me|compare) )?both(?: of them| please| side by side)?$|^(?:ambos|ambas|los dos|las dos|os dois|as duas)$/u.test(
      choice
    )
  )
    return 3;
  if (/^(?:yes|yes please|subtract (?:it|them|product costs)|deduct (?:it|them))$/.test(choice))
    return 'deduct';
  if (/^(?:no|no thanks|do not subtract|don't subtract)$/.test(choice)) return 'keep';
  if (/^(?:first|the first one|1)$/.test(choice)) return 'first';
  if (/^(?:second|the second one|2)$/.test(choice)) return 'second';
  if (
    /^(?:primera|la primera|primeira|a primeira|sales|total sales|ventas|las ventas|total de ventas|vendas|as vendas|total de vendas)$/u.test(
      choice
    )
  )
    return 1;
  if (
    /^(?:segunda|la segunda|a segunda|gross profit|ganancia bruta|utilidad bruta|beneficio bruto|lucro bruto)$/u.test(
      choice
    )
  )
    return 2;
  return null;
}

function resolveTotalChoice(choice, previous, branch) {
  const pair = previous?.pending_earnings_pair;
  if (
    pair &&
    pair.branch === branch &&
    previous.suggestions?.length === 2 &&
    [
      'today',
      'yesterday',
      'week',
      'last_week',
      'month',
      'last_month',
      'year',
      'last_year',
    ].includes(pair.period)
  ) {
    const costs = pair.basis === 'gross' && previous.intent === 'clarification';
    const net = pair.basis === 'net' && previous.intent === 'earnings_choice';
    if (!costs && !net) return null;
    const gross = net && choice === 'gross_profit';
    const both = choice === 3;
    const profit =
      both ||
      gross ||
      (net && choice === 'profit') ||
      (costs && (choice === 2 || choice === 'deduct')) ||
      choice === (costs ? 'first' : 'second');
    const sales =
      choice === 1 ||
      (net && choice === 'recorded_total') ||
      (costs && choice === 'keep') ||
      choice === (costs ? 'second' : 'first');
    if (!profit && !sales) return null;
    const period = pair.period;
    const when = ['week', 'month', 'year'].includes(period)
      ? 'this ' + period
      : period.replace('_', ' ');
    const measure = profit ? (costs || gross ? 'gross profit' : 'net profit') : 'total sales';
    return {
      intent: profit ? (costs || gross ? 'gross_profit' : 'profit') : 'recorded_total',
      period,
      receiptBranch: branch,
      label: 'Show ' + measure + ' ' + when,
      ...(both ? { includeSales: 'en' } : {}),
    };
  }
  if (choice === 'first') choice = 1;
  if (choice === 'second') choice = 2;
  const pending = previous?.pending_daily_total;
  if (
    previous?.intent !== 'clarification' ||
    !pending ||
    pending.branch !== branch ||
    !['es', 'pt', 'en'].includes(pending.locale) ||
    !['today', 'yesterday'].includes(pending.period) ||
    ![1, 2, 3].includes(choice)
  )
    return null;
  const { suggestions } = totalFollowup(pending.locale, null, pending.period);
  if (
    previous.suggestions?.length !== 2 ||
    !suggestions.every((label, i) => previous.suggestions[i] === label)
  )
    return null;
  return {
    intent: choice === 1 ? 'recorded_total' : 'gross_profit',
    label: suggestions[choice === 3 ? 1 : choice - 1],
    ...(choice === 3 ? { includeSales: pending.locale } : {}),
    period: pending.period,
    receiptBranch: branch,
  };
}

function dailySalesScope(previous) {
  const scope = previous?.scope;
  return ['sales', 'recorded_total'].includes(previous?.intent) &&
    previous.sales_export &&
    !previous.sales_export.tender &&
    scope?.branch_id &&
    scope.from &&
    scope.to &&
    !scope.tender &&
    !scope.measure &&
    ['today', 'yesterday'].includes(previous.period) &&
    scope.period_label === previous.period
    ? scope
    : null;
}

function totalFollowup(language, previous, period, preference) {
  const scope = dailySalesScope(previous);
  if (scope) return { intent: 'recorded_total', period, receiptBranch: scope.branch_id };
  const locale = !preference || preference === 'auto' ? language : preference;
  const yesterday = period === 'yesterday';
  if (locale === 'es') {
    const day = yesterday ? 'ayer' : 'hoy';
    return {
      totalSelection: { locale, period },
      clarification: `¿Qué total quieres consultar para ${day}?`,
      suggestions: [`Total de ventas ${day}`, `Ganancia bruta ${day}`],
    };
  }
  if (locale === 'pt') {
    const day = yesterday ? 'ontem' : 'hoje';
    return {
      totalSelection: { locale, period },
      clarification: `Qual total você quer consultar para ${day}?`,
      suggestions: [`Total de vendas de ${day}`, `Lucro bruto de ${day}`],
    };
  }
  return {
    totalSelection: { locale: 'en', period },
    clarification: `Which total do you want for ${period}?`,
    suggestions: [`Total sales ${period}`, `Gross profit ${period}`],
  };
}

// The receipt grammar also accepts spoken dates and alternative bill names.
// Use its complete-match check for wording only, never to change the date range.
function receiptLanguage(question) {
  if (typeof question !== 'string' || question.length > 240) return null;
  const text = question.normalize('NFC').toLowerCase();
  const locale = /^(?:आज|बीते कल) /u.test(text.trim())
    ? 'hi'
    : /^(?:இன்று|நேற்று) /u.test(text.trim())
      ? 'ta'
      : null;
  if (
    locale &&
    require('./ai-assist-report-language').averageIntent(question) === 'receipt_average'
  )
    return { intent: 'receipt_average', locale };
  const spanish = /\b(?:hoy|ayer|hasta ahora)\b/u.test(text);
  const portuguese = /\b(?:hoje|ontem)\b/u.test(text);
  if (spanish === portuguese || !require('./ai-assist-report-language').receiptAverage(question))
    return null;
  return { intent: 'receipt_average', locale: spanish ? 'es' : 'pt' };
}

function responseLocale(question, intent, preference, periodFollowup = false) {
  if (intent === 'top_items') {
    const ranking = require('./ai-assist-report-language').quantityLeaderScope(question);
    // A period-only reply inherits its metric from the branch-scoped conversation.
    const locale =
      ranking?.rankingLocale ||
      (periodFollowup && /\p{Script=Tamil}/u.test(question) ? 'ta' : null) ||
      (periodFollowup && /\p{Script=Devanagari}/u.test(question) ? 'hi' : null);
    // Spoken daily questions are rewritten as English rankings. Keep their original detailed answer.
    if (locale && !(locale === 'en' && ['today', 'yesterday'].includes(ranking.period)))
      return !preference || preference === 'auto'
        ? locale
        : Object.hasOwn(directions, preference)
          ? preference
          : 'en';
  }
  if (
    (intent === 'profit' || intent === 'gross_profit') &&
    require('./ai-assist-income-language').tamilProfitBasis(question) === intent
  )
    return !preference || preference === 'auto'
      ? 'ta'
      : Object.hasOwn(directions, preference)
        ? preference
        : 'en';
  const parsed =
    parseMeasure(question) || (intent === 'receipt_average' && receiptLanguage(question));
  if (!parsed || (parsed.contextual ? intent !== 'recorded_total' : parsed.intent !== intent))
    return null;
  if (!preference || preference === 'auto') return parsed.locale;
  return Object.hasOwn(directions, preference) ? preference : 'en';
}

// Summarise the verified rows only. Keep the export columns and full
// eligible count, even when the presentation is limited to one page.
const productLabels = {
  en: {
    week: 'This week',
    last_week: 'Last week',
    month: 'This month',
    last_month: 'Last month',
    year: 'This year',
    last_year: 'Last year',
    today: 'Today',
    yesterday: 'Yesterday',
    top: 'Best sellers by units',
    none: 'In-stock products with no sales',
    empty: 'No sales recorded',
    compare: 'Compare the quantities sold for each product.',
    check: 'Compare the sold items with current stock in Inventory → Items.',
  },
  es: {
    week: 'Esta semana',
    last_week: 'La semana pasada',
    month: 'Este mes',
    last_month: 'El mes pasado',
    year: 'Este año',
    last_year: 'El año pasado',
    today: 'Hoy',
    yesterday: 'Ayer',
    top: 'Más vendidos por unidades',
    none: 'Productos en stock sin ventas',
    empty: 'Sin ventas registradas',
    compare: 'Compara las unidades vendidas de cada producto.',
    check: 'Compara los artículos vendidos con las existencias en Inventory → Items.',
  },
  pt: {
    week: 'Esta semana',
    last_week: 'Semana passada',
    month: 'Este mês',
    last_month: 'Mês passado',
    year: 'Este ano',
    last_year: 'Ano passado',
    today: 'Hoje',
    yesterday: 'Ontem',
    top: 'Mais vendidos por unidades',
    none: 'Produtos em estoque sem vendas',
    empty: 'Nenhuma venda registrada',
    compare: 'Compare as unidades vendidas de cada produto.',
    check: 'Compare os itens vendidos com o estoque em Inventory → Items.',
  },
  hi: {
    week: 'इस सप्ताह',
    last_week: 'पिछले सप्ताह',
    month: 'इस महीने',
    last_month: 'पिछले महीने',
    year: 'इस साल',
    last_year: 'पिछले साल',
    today: 'आज',
    yesterday: 'कल',
    top: 'मात्रा के अनुसार सबसे ज़्यादा बिके उत्पाद',
    none: 'स्टॉक में मौजूद बिना बिक्री वाले उत्पाद',
    empty: 'कोई बिक्री दर्ज नहीं हुई',
    compare: 'हर उत्पाद की बिकी हुई मात्रा की तुलना करें।',
    check: 'बिके हुए सामान की तुलना Inventory → Items में मौजूदा स्टॉक से करें।',
  },
  ta: {
    week: 'இந்த வாரம்',
    last_week: 'கடந்த வாரம்',
    month: 'இந்த மாதம்',
    last_month: 'கடந்த மாதம்',
    year: 'இந்த ஆண்டு',
    last_year: 'கடந்த ஆண்டு',
    today: 'இன்று',
    yesterday: 'நேற்று',
    top: 'அளவின்படி அதிகம் விற்ற பொருட்கள்',
    none: 'விற்பனையாகாத கையிருப்புப் பொருட்கள்',
    empty: 'விற்பனை பதிவாகவில்லை',
    compare: 'ஒவ்வொரு பொருளின் விற்ற அளவையும் ஒப்பிடுங்கள்.',
    check: 'விற்ற பொருட்களை Inventory → Items இல் உள்ள இருப்புடன் ஒப்பிடுங்கள்.',
  },
};
function summarizeProducts(answer, question, intent, period, preference, periodFollowup = false) {
  if (!['top_items', 'no_sale_items'].includes(intent)) return;
  const history =
    intent === 'no_sale_items' && period === 'all_time' && /\p{Script=Devanagari}/u.test(question);
  if (!history && intent !== 'top_items' && !['today', 'yesterday'].includes(period)) return;
  const lang = history
    ? preference && preference !== 'auto'
      ? preference
      : 'hi'
    : responseLocale(question, intent, preference, periodFollowup);
  const copy = productLabels[lang];
  const table = answer.presentation;
  if (!copy || !table?.rows || (!history && !Object.hasOwn(copy, period))) return;
  if (intent === 'top_items') {
    const first = table.rows[0];
    table.title = copy.top;
    if (first && table.rows[1]?.[1] === first[1]) {
      answer.answer = copy[period] + ' · ' + copy.top + ' · ' + first[1];
      return;
    }
    answer.answer =
      copy[period] + ' · ' + (first ? copy.top + '\n' + first[0] + ' × ' + first[1] : copy.empty);
  } else {
    const count = table.stats?.[0]?.[1];
    if (!Number.isSafeInteger(count)) return;
    if (history && lang !== 'hi') return;
    table.title = copy.none;
    answer.answer =
      (history ? 'पूरे उपलब्ध इतिहास में' : copy[period]) + ' · ' + copy.none + ' · ' + count;
  }
}

function manualMeasure(question, intent, preference, rankingPeriod) {
  if (
    intent === 'recorded_total' &&
    require('./ask-posnic.service').receiptCountRequest(question, true)
  )
    return 'Open Sales History and choose the date.\nCount bills marked Paid, including split bills once.';
  if (intent === 'top_items' || intent === 'no_sale_items') {
    const lang =
      responseLocale(question, intent, preference, Boolean(rankingPeriod)) ||
      (rankingPeriod && (Object.hasOwn(productLabels, preference) ? preference : 'en'));
    if (!lang) return null;
    const label =
      rankingPeriod &&
      Object.hasOwn(productLabels[lang], rankingPeriod) &&
      productLabels[lang][rankingPeriod];
    return (
      (label ? label + ' · ' : '') +
      directions[lang][0] +
      '\n' +
      productLabels[lang][intent === 'top_items' ? 'compare' : 'check']
    );
  }
  const selection = intent === 'payment_mix' && paymentSelection(question);
  if (selection) {
    const lang = responseLocale(question, intent, preference);
    if (lang === 'es')
      return 'Abre Payment Report y elige la fecha.\nConsulta las ventas por forma de pago.';
    if (lang === 'hi')
      return 'Payment Report में तारीख चुनें।\nभुगतान के तरीके के अनुसार बिक्री देखें।';
    if (selection.modes.length === 1 && lang === 'en')
      return (
        'Open Payment Report and choose the date.\nCheck the ' +
        selection.modes[0] +
        ' amount, including split payments.'
      );
    if (!selection.modes.length) {
      if (lang === 'ta')
        return 'Payment Report-ல் தேதியைத் தேர்ந்தெடுக்கவும்.\nகட்டண முறைப்படி விற்பனையைப் பாருங்கள்.';
      if (lang === 'en')
        return 'Open Payment Report and choose the date.\nCheck the sales amount for each payment method.';
    }
    if (lang === 'ta')
      return 'Payment Report-ல் தேதியைத் தேர்ந்தெடுக்கவும்.\nதேவையான கட்டண முறைகளின் தொகைகளைக் கூட்டவும்.';
    if (lang === 'pt')
      return 'Abra Payment Report e escolha a data.\nConfira as vendas por forma de pagamento.';
    return 'Open Payment Report and choose the date.\nAdd the amounts for the requested payment methods.';
  }
  if (intent === 'recorded_total' && sameClock(question))
    return 'Filter Sales History to yesterday.\nSum sales from midnight up to the current outlet time.';
  if (intent === 'profit' && responseLocale(question, intent, preference) === 'ta')
    return directions.ta[0] + '\nமொத்த லாபத்திலிருந்து இயக்கச் செலவுகளைக் கழிக்கவும்.';
  const index = ['recorded_total', 'receipt_average', 'gross_profit'].indexOf(intent) + 1;
  const locale = responseLocale(question, intent, preference);
  if (!index || !locale) return null;
  const guide = directions[locale];
  return guide[0] + '\n' + guide[index];
}

// Expand shorthand only when every word belongs to one daily report.
// Never rewrite a partial sentence, a product name or an unrecognized filter.
const shortDays = new Map([
  ['tdy', 'today'],
  ['tday', 'today'],
  ['today', 'today'],
  ['yday', 'yesterday'],
  ['yest', 'yesterday'],
  ['yesterday', 'yesterday'],
]);
const spokenDays = new Map([
  ...shortDays,
  ['aaj', 'today'],
  ['indru', 'today'],
  ['innaiku', 'today'],
  ['innaikku', 'today'],
  ['netru', 'yesterday'],
]);
// Keep the reporting period separate from the grouping. Only translate a
// complete request so product, employee and outlet filters cannot disappear.
const salesWindows = [
  ['today', /^(?:आज|இன்றைய|இன்று) /u],
  ['yesterday', /^(?:बीते दिन|நேற்று|நேற்றைய) /u],
  ['this week', /^(?:इस (?:सप्ताह|हफ़्ते|हफ्ते)|இந்த வார(?:ம்|த்தில்|த்தின்)) /u],
  ['this month', /^(?:इस महीने|இந்த மாத(?:ம்|த்தில்|த்தின்)) /u],
  ['this year', /^(?:इस (?:साल|वर्ष)|இந்த (?:வருட|ஆண்ட)(?:ம்|ு|த்தில்|ின்|ில்)) /u],
];
const salesGroups = [
  [
    'hourly sales',
    /^(?:(?:प्रति घंटे|हर घंटे|घंटेवार)(?: की)? (?:बिक्री|सेल्स)|(?:ஒரு மணி நேரத்திற்கு|மணிநேர|மணி நேர வாரியாக) விற்பனை(?:யை)?)$/u,
  ],
  [
    'daily sales',
    /^(?:(?:दिन दर दिन|रोज़ाना|दैनिक) बिक्री(?: की)?(?: प्रवृत्ति)?|(?:நாளுக்கு நாள்|தினசரி) விற்பனை(?:யை| போக்கு| பாதை)?)$/u,
  ],
  [
    'monthly sales',
    /^(?:(?:महीने दर महीने|मासिक|हर महीने)(?: की)? बिक्री(?: की)?(?: प्रवृत्ति)?|(?:மாதத்திற்கு மாத|மாதாந்திர|மாத வாரியாக) விற்பனை(?:யை| போக்கு)?)$/u,
  ],
  [
    'sales by payment method',
    /^(?:बिक्री को (?:टेंडर प्रकार|भुगतान विधि|भुगतान के तरीके) (?:द्वारा|के अनुसार)(?: विभाजित)?|விற்பனையை (?:டெண்டர் வகையால்|கட்டண முறைப்படி|பணம் செலுத்தும் முறையால்)(?: பிரித்து| பிரிக்க)?)$/u,
  ],
  [
    'sales by category',
    /^(?:बिक्री को (?:आइटम डिपार्टमेंट|श्रेणी) (?:द्वारा|के अनुसार)(?: समूहबद्ध)?|விற்பனையை (?:பொருள் துறையால்|வகை வாரியாக)(?: குழுப்பமாக| தொகுத்து)?)$/u,
  ],
  [
    'which day had the highest total sales',
    /^(?:किस दिन सबसे (?:ज़्यादा|ज्यादा|अधिक) (?:कुल )?बिक्री हुई|அதிக (?:தொகை )?விற்பனை நாள் எது)$/u,
  ],
  [
    'largest single checkout amount',
    /^(?:सबसे बड़ी (?:सिंगल चेकआउट राशि|बिल राशि)|(?:பெரிய|அதிக) (?:தனிப்பட்ட செக்அவுட் தொகை|பில் தொகை)(?:யை)?)$/u,
  ],
];
function groupedSales(text) {
  const phrase = text.replace(/।$/u, '').replace(/^(?:कृपया|தயவுசெய்து) /u, '');
  for (const [window, prefix] of salesWindows) {
    if (!prefix.test(phrase)) continue;
    const subject = phrase
      .replace(prefix, '')
      .replace(/^(?:की|के) /u, '')
      .replace(
        / (?:दिखाएं|दिखाएँ|बताएं|बताएँ|क्या (?:है|थी)|कर सकते हैं|காட்டுங்கள்|(?:எடுத்து )?கொடுங்க(?:ள்)?|என்ன|(?:காட்ட )?முடியுமா)$/u,
        ''
      );
    for (const [group, pattern] of salesGroups) {
      if (!pattern.test(subject)) continue;
      return { question: group + ' ' + window };
    }
  }
  // Ignore a spoken restart only before the report, never between its filters.
  const request = text
    .replace(
      /^(?:(?:uh|um|okay|ok)[, ]+)?(?:let me (?:see|confirm|check)[.,… ]+|never mind[.,… ]+actually[, ]+)/,
      ''
    )
    .replace(/(?: for me|, (?:yes|yeah)[, ]+that['’]s right)$/, '');
  const english =
    /^(?:(?:can|could|would) you )?(?:break down |show )?(today|yesterday|this (?:week|month|year))['’]s sales (?:grouped )?by (tender type|payment method|item department|category)$/.exec(
      request
    );
  if (english)
    return {
      question:
        'sales by ' +
        (/tender|payment/.test(english[2]) ? 'payment method' : 'category') +
        ' ' +
        english[1],
    };
  const hourly = /^sales per hour (?:for )?(today|yesterday|this (?:week|month|year))$/.exec(
    request
  );
  if (hourly) return { question: 'hourly sales ' + hourly[1] };
}
// Resolve the amount only when product cost, the expense boundary and the
// reporting window are explicit. Leave named products and outlets untouched.
function earningsAfterCost(text) {
  const phrase = text.normalize('NFC').replace(/।$/u, '');
  for (const [window, prefix] of salesWindows) {
    if (!prefix.test(phrase)) continue;
    const subject = phrase.replace(prefix, '');
    const hi =
      /^(?:प्रोडक्ट|उत्पाद|सामान) की लागत के बाद (?:लेकिन |पर )?(?:दुकान के )?खर्चों से पहले कितना (?:पैसा कमाया गया|मुनाफ़?ा हुआ|लाभ हुआ)$/u.test(
        subject
      );
    if (hi) return { question: 'Show gross profit ' + window };
    const ta =
      /^(?:பொருள்|பொருட்களின்) (?:விலைக்கு|செலவுக்கு) (?:பிறகு|பின்) (?:ஆனால் |மற்றும் )?(?:கடை )?செலவுகளுக்கு( முன்(?:பு)?|ப்? பிறகு| பின்) (?:எவ்வளவு (?:வருமானம்|லாபம்) கிடைத்தது|(?:வருமானம்|லாபம்) எவ்வளவு)$/u.exec(
        subject
      );
    if (ta)
      return {
        question:
          (ta[1].trim().startsWith('முன்') ? 'Show gross profit ' : 'Show net profit ') + window,
      };
  }
  const en =
    /^(?:let['’]s see[,…. ]+)?(?:the )?(?:money earned|earnings|profit) after (?:product costs?|cost of goods) (?:but )?before (?:shop )?(?:expenses|overheads) (?:for )?(today|yesterday|this (?:week|month|year))(?:[\u2014, -]+how much is that)?(?:[?., ]+i mean,? gross profit(?: before overheads)?)?$/.exec(
      phrase
    );
  if (en) return { question: 'Show gross profit ' + en[1] };
}

function counterReport(question) {
  if (typeof question !== 'string' || question.length > 180) return null;
  const text = question
    .toLowerCase()
    .replace(/[.?!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:pls|plz|please) /, '')
    .replace(/,? (?:pls|plz|please)$/, '')
    .replace(/^(?:show|give|tell)(?: me)? /, '');
  const earnings = earningsAfterCost(text);
  if (earnings)
    return {
      ...earnings,
      earningsLocale: /\p{Script=Tamil}/u.test(text)
        ? 'ta'
        : /\p{Script=Devanagari}/u.test(text)
          ? 'hi'
          : 'en',
    };
  if (question.length > 110) return null;
  const assessment = text.replace(/^(?:okay, so )?i need, like, /, '').replace(/, you know$/, '');
  if (
    /^(?:an? )?(?:overall )?(?:health assessment of (?:our |my |the )?(?:current )?(?:stock|inventory)|assessment of how healthy (?:our |my |the )?(?:inventory|stock) is(?: right now)?)$/.test(
      assessment
    ) ||
    /^(?:हमारे |हमारी )?(?:मौजूदा |वर्तमान )?(?:इन्वेंटरी|स्टॉक) (?:की|का) (?:एक )?(?:सामान्य |समग्र )?स्वास्थ्य मूल्यांकन (?:दें|करें)।?$/u.test(
      text
    ) ||
    /^(?:நமது |எங்கள் )?(?:தற்போதைய )?(?:இன்வென்டரியின்|கையிருப்பின்) (?:ஒரு )?(?:ஒட்டுமொட்டு |ஒட்டுமொத்த )?ஆரோக்கிய மதிப்பீட்டை (?:கொடுங்கள்|காட்டுங்கள்)$/u.test(
      text
    )
  )
    return { question: 'Show inventory health today' };
  const grouped = groupedSales(text);
  if (grouped) return grouped;
  if (/^(?:and |now )?by (?:cashiers?|employees?|staff)$/.test(text)) return { group: true };
  if (/^how much (?:higher|lower) (?:are|were) (?:our )?sales today than yesterday$/.test(text))
    return { question: 'Compare sales today vs yesterday' };
  const low =
    /^(?:(how (?:do i |can i |to )|where? (?:do i |can i |to ))(?:see|check|find|view)) (?:my |the )?low sto(?:k|ck)(?: items?)?$/.exec(
      text
    );
  if (low?.[1]) return { question: 'How to find low stock?' };
  if (/^(?:list )?(?:my |the )?low stok(?: items?)?$/.test(text))
    return { question: 'What items do I need to restock today?' };
  if (/^what(?: is|['’]s) today['’]?s sales?$/.test(text))
    return { question: 'Show total sales today', salesDay: 'today' };
  const words = text.split(' ');
  // Remove only one complete day token. Match the remaining measure in full
  // so an item, employee, exclusion or second payment never gets dropped.
  const units =
    /^(?:how many (?:units|items|products) did we sell|total units sold) (today|yesterday)(?: in units)?$/.exec(
      text
    );
  if (units && (!/ (?:items|products) /.test(text) || text.endsWith(' in units')))
    return { question: 'Show total sales ' + units[1], units: true, salesDay: units[1] };
  const dated = text
    .replace(
      /^(?:total )?sales (today|yesterday) ((?:paid )?(?:by|via|in|with) (?:cash|card|upi))$/,
      'sales $2 $1'
    )
    .replace(/ today so far$/, ' so far today');
  const tokens = dated.split(' ');
  const before = spokenDays.get(tokens[0]);
  const after = spokenDays.get(tokens.at(-1));
  if (!!before !== !!after) {
    const day = before || after;
    const measure = tokens.slice(before ? 1 : 0, after ? -1 : undefined).join(' ');
    if (/^how much did (?:my|our|the|this) (?:shop|store|branch|outlet) sell$/.test(measure))
      return { question: 'Show total sales ' + day, salesDay: day };
    const payments = /^how much did (?:our )?customers pay (?:by|in|with) (cash|card|upi)$/.exec(
      measure
    );
    if (payments)
      return { question: 'How much did we collect by ' + payments[1] + ' ' + day + '?' };
    if (/^what sold the most(?: units)?$/.test(measure))
      return { question: 'Best selling items ' + day, salesDay: day, bestSelling: true };
    if (/^how much (?:gst|tax|vat) was collected on sales$/.test(measure))
      return { question: 'Show tax collected ' + day };
    const tender = /^(?:total )?sales (?:paid )?(?:by|via|in|with) (cash|card|upi)$/.exec(measure);
    if (tender) return { question: 'Show total ' + tender[1] + ' sales ' + day };
    const local = measure
      .replace(/\b(?:evlo|evvalavu|evvalo|kitn[ai])\b/g, 'how much')
      .replace(/\b(?:bikri|sale)\b/g, 'sales')
      .replace(/ (?:hua|hui|hai)$/, '');
    if (
      (before && /^(?:today|yesterday) (?:total )?sales$/.test(text)) ||
      /^(?:(?:total )?sales how much|(?:total )?how much (?:total )?sales|how much (?:(?:have )?we sold|did we sell))$/.test(
        local
      ) ||
      (day === 'today' && /^how much (?:(?:have )?we sold|did we sell) so far$/.test(local))
    )
      return { question: 'Show total sales ' + day, salesDay: day };
  }
  const first = shortDays.get(words[0].replace(/['’]s$/, ''));
  const last = shortDays.get(words.at(-1));
  if (!!first === !!last) return null;
  const period = first || last;
  const metric = words.slice(first ? 1 : 0, last ? -1 : undefined).join(' ');
  if (!/\b(?:tdy|tday|yday|yest|totl|ttl|sls|pls|plz|avg|cnt)\b/i.test(question)) return null;
  if (/^(?:(?:total|totl|ttl) (?:sales|sls)|(?:sales|sls)(?: (?:total|totl|ttl))?)$/.test(metric))
    return { question: 'Show total sales ' + period, salesDay: period };
  if (/^(?:avg|average) (?:bill|ticket)(?: value)?$/.test(metric))
    return { question: 'Show average bill ' + period };
  if (/^(?:(?:bill|receipt) (?:count|cnt)|how many (?:bills|receipts))$/.test(metric))
    return { question: 'How many bills ' + period + '?' };
  if (/^(?:sales|sls) by (?:cashier|employee|staff)$/.test(metric))
    return { question: 'Show sales by employee ' + period, employeeDay: period };
  return null;
}

function cashierBreakdown(previous, branch) {
  const scope = dailySalesScope(previous);
  if (!scope?.timezone || scope.branch_id !== String(branch)) return null;
  // A conversation reopened after midnight must not move an old total to a new day.
  const moment = require('moment-timezone');
  if (!moment.tz.zone(scope.timezone)) return null;
  const day = moment
    .tz(scope.timezone)
    .subtract(previous.period === 'yesterday' ? 1 : 0, 'days')
    .startOf('day');
  const end = +new Date(scope.to);
  if (+new Date(scope.from) !== day.valueOf() || !Number.isFinite(end)) return null;
  if (
    previous.period === 'yesterday'
      ? end !== day.endOf('day').valueOf()
      : end < day.valueOf() || end > Date.now()
  )
    return null;
  return 'Show sales by employee ' + previous.period;
}

module.exports = {
  hindiRanking,
  counterReport,
  cashierBreakdown,
  summarizeProducts,
  sameClock,
  paymentDayMissing,
  paymentSelection,
  dailyMeasure,
  manualMeasure,
  responseLocale,
  totalLocale,
  totalChoice,
  resolveTotalChoice,
  totalFollowup,
};
