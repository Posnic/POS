'use strict';
const { conversational, conversationalBody } = require('./ai-assist-request-prefix');

// A snapshot can answer a question about current levels, never a transition
// into low stock. Match the complete scope, including any trailing modifiers.
const germanThreshold =
  'unter (?:(?:dem|ihrem) (?:mindestbestand|meldebestand|bestellpunkt|nachbestellpunkt)|der (?:nachbestellgrenze|nachbestellmenge))';
// Match a complete question after a list request. An explicit present
// marker is required for verbs that otherwise describe a historical change.
const listRequest =
  /^(?:(?:can|could|would) you (?:please |just )?)?(?:run a check on|check|run|give|show|display|pull up|get|grab|fetch|list)(?: me)? (?:a (?:quick )?list of )?/;
const point =
  '(?:(?:their|the) )?(?:(?:reorder|restock) (?:points?|levels?|thresholds?)|minimum stock levels?)';
const presentOnly = [
  new RegExp(
    "^(?:(?:which|what) (?:items|products|goods) (?:we've|we have) (?:dipped|fallen|dropped) (?:under|below) " +
      point +
      "(?: on)?|(?:what's running low ?[\u2014\u2013-] ?)?(?:stuff|items|products) that(?:'s| have| has) (?:dipped|fallen|dropped) (?:under|below) " +
      point +
      ') (?:right now|currently)$'
  ),
  /^अभी (?:ऐसे )?कौन से (?:प्रोडक्ट|उत्पाद|सामान|आइटम) (?:ऐसे )?हैं जिनका स्टॉक रीऑर्डर (?:लेवल|पॉइंट) से (?:नीचे (?:चला गया है|है)|कम (?:हो गया है|है))$/u,
  /^(?:bhai,? )?(?:thoda )?(?:dekh ke )?(?:batao(?: na)?[ ,\u2014\u2013-]+)?kaun(?:-kaun)? (?:si|se) (?:cheezein|items|products) abhi (?:apne )?reorder (?:level|point) (?:ke|se) (?:neeche|niche) (?:(?:pahunch|chali|chale) (?:gayi|gaye) )?hain$/,
  /^abhi kaun (?:si|se) (?:cheezin|cheezein|items|products) (?:(?:apne|unke) )?reorder (?:level|point) se (?:neeche|niche) (?:(?:chali gayi|chale gaye) )?hain$/,
];
// Bind the whole subject, comparison and threshold independently. A bare
// product group is valid only after a list request. Unconsumed words may
// describe an outlet, an exclusion or a past event and must survive.
const strictLevel = /below|under|lower than/;
const inclusiveLevel =
  /at or below|at or under|no higher than|(?:below|under|running low) or (?:(?:right|exactly) )?at/;
const comparison = new RegExp(
  ' (?:(' + inclusiveLevel.source + ')|(?:' + strictLevel.source + ')) ' + point + '$'
);
const noun = '(?:items|products|goods|skus)';
const listSubject = new RegExp('^(?:all )?' + noun + '(?: (?:that|which) are)?$');
const questionSubject = new RegExp(
  '^(?:(?:which|what) ' + noun + " (?:are|sit|remain)|what(?:'s| is))$"
);
function englishLevel(subject, requested) {
  const op = comparison.exec(requested);
  if (!op) return;
  const group = requested
    .slice(0, op.index)
    .replace(/ (?:currently|actually|already|now)$/, '')
    .replace(/ (?:sitting|running low and|standing)$/, '')
    .replace(/ (?:currently|right now)$/, '');
  if (!questionSubject.test(group) && !(subject !== requested && listSubject.test(group))) return;
  return { below: op[1] === undefined };
}
// Match an explicit current-time marker before accepting a change verb.
const currentLevel = [
  /^(?:अरे (?:भैया|भाई),? )?(?:बता (?:दो|दीजिए)(?: तो)? )?कौन(?:-कौन)? (?:सी चीज़ें|से (?:उत्पाद|आइटम|प्रोडक्ट)) (?:ऐसी )?हैं जिनका स्टॉक (?:अब|अभी) रीऑर्डर (?:लेवल|पॉइंट) से नीचे (?:चला गया है|है)$/u,
  /^abhi kaun ?(?:si|se) (?:cheezon|items|products) (?:ke|ka) stock (?:apne )?reorder (?:level|point) se (?:neeche|niche) (?:hai|hain)$/,
];
// Compose independent request, subject, comparison and time slots. A match
// must exhaust the input. Unknown names, dates and exclusions stay unresolved.
// Keep the comparator as data so equality is never inferred from a model label.
function thresholdGrammar({ request, subject, strict, inclusive, point, tail }) {
  const optional = (pattern) => (pattern ? '(?:(?:' + pattern.source + ') )?' : '');
  const ending = tail ? '(?: (?:' + tail.source + '))?' : '';
  const expressions = [strict, inclusive].map(
    (op) =>
      new RegExp(
        '^' +
          optional(request) +
          '(?:' +
          subject.source +
          ') (?:' +
          op.source +
          ') (?:' +
          point.source +
          ')' +
          ending +
          '$',
        'u'
      )
  );
  return (text) => {
    const index = expressions.findIndex((expression) => expression.test(text));
    if (index !== -1) return { below: index === 0 };
  };
}
const comparisons = [
  thresholdGrammar({
    request:
      /(?:(?:yo|hey|hi),? )?(?:(?:any chance you (?:can|could)|(?:can|could|would) you) (?:please )?)?(?:give|grab|show|shoot|pull up|fetch|get)(?: me)?(?: (?:a|the) (?:quick )?list of)?/,
    subject:
      /(?:what(?:'s| is)|(?:which |what |all )?(?:items|products|goods|skus|bits)(?: that are| are)?)(?: currently| right now)?(?: sitting| standing)?/,
    strict: strictLevel,
    inclusive: inclusiveLevel,
    point: new RegExp(point),
    tail: /right now|currently|now/,
  }),
  thresholdGrammar({
    request:
      /(?:oye,? )?¿?(?:me (?:das|pasas|muestras)|muéstrame|dame)(?: (?:el listado|la lista) de)?/,
    subject:
      /(?:los |¿?qué |¿?cuáles )?(?:productos|artículos)(?: que)?(?: están| andan| se encuentran)?(?: ahora| actualmente)?/,
    strict: /por debajo del|bajo el/,
    inclusive: /en o por debajo del|al nivel o por debajo del|en o bajo el/,
    point: /(?:nivel|punto) de (?:reorden|reposición|pedido)/,
    tail: /ahora|actualmente|en este momento/,
  }),
  thresholdGrammar({
    request:
      /(?:(?:hé|bonjour|salut),? )?(?:tu (?:peux|pourrais) me (?:donner|montrer|sortir)|montre-moi|donne-moi)/,
    subject: /(?:(?:la liste des|les|quels) )?(?:produits|articles)(?: qui sont| sont)?/,
    strict: /en dessous du|sous le/,
    inclusive: /au niveau ou en dessous du/,
    point: /(?:seuil|niveau) de réappro(?:visionnement)?/,
    tail: /maintenant|en ce moment|(?:là,? )?tout de suite/,
  }),
  thresholdGrammar({
    request: /na,?|zeige mir|sag mir,?/,
    subject:
      /(?:welche |alle )?(?:artikel|produkte|waren)(?: liegen| sind)?(?: gerade| aktuell| jetzt)?/,
    strict: /unter/,
    inclusive: /auf oder unter/,
    point: /(?:dem|ihrem) (?:nachbestelllevel|nachbestellpunkt|meldebestand|mindestbestand)/,
    tail: /liegen|sind/,
  }),
  thresholdGrammar({
    request: /(?:me )?(?:mostra|mostre|diz|diga)(?: aí)?/,
    subject: /(?:quais|os) (?:itens|produtos)(?: estão| tão)?(?: com estoque)?/,
    strict: /abaixo do/,
    inclusive: /no (?:nível|limite) ou abaixo do/,
    point: /(?:nível|ponto) de reposição/,
    tail: /agora|neste momento|atualmente/,
  }),
  // In these languages the threshold precedes the comparison.
  thresholdGrammar({
    request: /अभी|बताओ|बताइए/,
    subject:
      /कौन(?:-कौन)? (?:से|सी) (?:सामान|आइटम|उत्पाद|प्रोडक्ट|चीज़ों)(?: की मात्रा| का स्टॉक)?/,
    strict: /रीऑर्डर (?:लेवल|पॉइंट) से/,
    inclusive: /रीऑर्डर (?:लेवल|पॉइंट) (?:के बराबर|पर) या उससे/,
    point: /(?:कम|नीचे) (?:है|हैं)/,
  }),
  thresholdGrammar({
    request: /abhi|filhaal/,
    subject: /(?:jo |kaun se )?(?:items|products|cheezein)(?: ka stock)?/,
    strict: /reorder (?:level|point) se/,
    inclusive: /reorder (?:level|point) ke barabar ya usse/,
    point: /(?:neeche|niche|kam) (?:hai|hain)/,
    tail: /unki list (?:de do|dikhao|batao)/,
  }),
];
const thresholds = [
  /^¿?(?:(?:me )?(?:pasas|muestras|enseñas)|muéstrame) (?:los )?(?:productos|artículos) (?:que están )?por debajo del (?:punto|nivel) de (?:reorden|reposición|pedido)(?: ahora)?$/u,
  /^(?:अभी )?(?:स्टॉक में )?कौन(?:-कौन)? से (?:प्रोडक्ट|उत्पाद|आइटम|सामान) (?:कम पड़ रहे हैं,? )?(?:रीऑर्डर (?:लेवल|पॉइंट)|न्यूनतम स्टॉक) से (?:नीचे|कम)(?: हैं)?$/u,
  /^(?:அட(?:ேங்கப்பா)?,? )?(?:இப்போதைக்கு|தற்போது|இப்போது) (?:ரீ[- ]?ஆர்டர்|மறு ஆர்டர்) (?:லெவலை|அளவை) விட (?:குறைவா|குறைவாக) (?:இருக்கும்|இருக்கிற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்) (?:லிஸ்ட்|பட்டியல்) (?:பண்ணித் தர முடியுமா|போடுங்க|பண்ணுங்க|காட்டு)$/u,
  /^(?:தற்போது )?(?:ரீ-?ஆர்டர்|மறு ஆர்டர்) (?:லெவலை|அளவை) விட குறைவாக உள்ள பொருட்களை (?:பட்டியலிடுங்க|பட்டியலிடவும்|காட்டு)[?!.]*$/u,
  /^(?:(?:ei,? )?(?:me )?(?:mostra|diz|diga)(?: aí)? )?(?:quais (?:produtos|itens) estão|mostre (?:os produtos|os itens)) com (?:quantidade em )?estoque abaixo do (?:nível|ponto) de reposição(?: hoje| agora)?$/u,
  /^(?:(?:தற்போது|இப்போது) )?மீண்டும் ஆர்டர் செய்ய வேண்டிய அளவை விட(?:க்)? குறைவாக உள்ள (?:பொருட்களை|தயாரிப்புகளை) (?:பட்டியலிடு|காட்டு|காட்டுங்கள்)$/u,
  /^(?:welche (?:produkte|artikel|waren) sind|zeige (?:mir )?(?:alle )?(?:produkte|artikel|waren)) (?:(?:heute|jetzt|aktuell) )?(?:im bestand )?(?:unterhalb (?:ihres|des) (?:meldebestands|wiederbestellniveaus)|unter (?:ihrem|dem) meldebestand)$/,
  /^(?:(?:தற்போது|இப்போது) )?(?:ரீ-?ஆர்டர் (?:லெவலுக்கு|அளவுக்கு)|மறுஆர்டர் அளவுக்கு) கீழே (?:இருக்கற|இருக்கும்|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்) (?:எவை|என்ன)$/u,
  /^(?:தற்போது |இப்போது )?(?:மறுஆர்டர்|மறு ஆர்டர்|மீள்பதிவு) அளவுக்குக் கீழே உள்ள (?:பொருட்களின்|தயாரிப்புகளின்) பட்டியலை (?:கொடுக்க|கொடு|காட்டவும்|கொடுங்கள்)$/u,
  /^(?:இப்போது |இப்போ |தற்போது )?(?:ரீஆர்டர்|ரீ ஆர்டர்|மறு ஆர்டர்) (?:லெவலை|அளவை|மட்டத்தை) விட (?:குறைவா|குறைவாக|குறைவாய்) (?:இருக்கிற|இருக்கும்|உள்ள) (?:பொருட்களை|தயாரிப்புகளை|பொருள்களை) (?:பட்டியல் (?:போடு|போடுங்க|போடுங்கள்)|காட்டுங்க|காட்டுங்கள்|பட்டியலிடுங்கள்)$/u,
  /^quais (?:produtos|itens) estão (?:agora )?abaixo do nível (?:mínimo )?(?:de reposição|que (?:a gente costuma|costumamos) repor)$/u,
  /^(?:தற்போது |இப்போது |இப்போ )?(?:ரீ-?ஆர்டர் லெவலுக்கு|மறு ?ஆர்டர் (?:அளவுக்கு|மட்டத்துக்கு|நிலைக்கு)|மீண்டும் ஆர்டர் செய்ய வேண்டிய அளவுக்கு)(?:க்)? (?:கீழ|கீழே) (?:இருக்குற|இருக்கிற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்|ப்ரொடக்ட்ஸ்|ப்ராடக்ட்ஸ்|பொருட்களை|தயாரிப்புகளை)(?: எல்லாம்)?(?:(?:ப்)? பட்டியல் (?:போடு|போடுங்க|போடவும்)| லிஸ்ட் (?:பண்ணுங்க|செய்யவும்)|(?:ப்)? பட்டியலிடு(?:ங்கள்|ங்க)?| எவை| என்னென்ன)$/u,
  /^(?:தற்போது |இப்போது )?(?:(?:ரீ-?ஆர்டர் லெவலை|மறுஆர்டர் அளவை|மறு ஆர்டர் அளவை) விட (?:குறைவா|குறைவாக)|ரீ-?ஆர்டர் லெவலுக்கு (?:கீழ|கீழே)) (?:இருக்கிற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்|ப்ராடக்ட்ஸ்) (?:எவை|என்ன|எது)$/u,
  /^(?:(?:hé,? )?tu (?:peux|pourrais) me (?:sortir|montrer|donner)|montre-moi|donne-moi|(?:dis donc,? )?(?:tu as|t'as|tu aurais|t'aurais)(?: pas)?) la liste des (?:produits|articles)(?: qui sont| dont le niveau est)? (?:sous le|en dessous du) (?:niveau|seuil) de réappro(?:visionnement)?(?: maintenant| pour l'instant| pour le coup)?$/u,
  new RegExp(
    '^(?:zeig(?:e)? mir (?:einfach,? )?|(?:kannst|könntest) du mir sagen,? )?welche (?:artikel|produkte) (?:aktuell |jetzt )?' +
      germanThreshold +
      ' sind$'
  ),
  new RegExp(
    '^(?:was liegt|welche (?:artikel|produkte) (?:liegen|sind)) (?:(?:jetzt|aktuell|schon) )?' +
      germanThreshold +
      '$'
  ),
  new RegExp('^(?:zeig|zeige) mir,? was ' + germanThreshold + ' liegt$'),
  /^(?:quais (?:produtos|itens) (?:estão|estao)|(?:me )?mostra (?:o que|quais (?:produtos|itens)) (?:está|tá|estão)) abaixo do (?:ponto|nível) de reposição$/,
  /^(?:quels (?:articles|produits) sont|montre-moi ce qui (?:est|se trouve)) (?:sous le|en dessous du) seuil de réappro(?:visionnement)?$/,
  /^(?:a ver,? )?¿?qué (?:productos|artículos) (?:ya )?están por debajo del (?:nivel mínimo (?:de reabastecimiento|para reabastecer)|punto de reposición)(?: ahora)?$/,
  /^(?:dame|muéstrame) la lista de (?:productos|artículos) (?:que están )?por debajo del (?:nivel mínimo para reabastecer|punto de reposición)$/u,
  /^¿?(?:qué (?:productos|artículos) están|muéstrame (?:los )?(?:productos|artículos)) (?:por debajo de|bajo) (?:su |el )?(?:punto de (?:reposición|pedido)|nivel mínimo)$/,
];
const current = [
  /^(?:இப்போ |இப்போது |தற்போது )?எந்த (?:பொருள்கள்|பொருட்கள்|தயாரிப்புகள்) (?:ரீஆர்டர்|மறு ஆர்டர்) (?:லெவல்ல|நிலையில்) அல்லது (?:கீழே|கீழ்) (?:இருக்கு|உள்ளன)$/u,
  /^(?:இப்போ |இப்போது )?(?:ரீஆர்டர்|மறு ஆர்டர்) (?:லெவல்ல|நிலையில்) (?:இருக்குற|உள்ள) அல்லது (?:அதுக்குக்|அதற்கு) (?:கீழ|கீழே) (?:இருக்குற|உள்ள) (?:பொருட்கள்|தயாரிப்புகள்) எவை$/u,
  /^(?:necesito ver|muéstrame) los (?:productos|artículos) que están en su nivel mínimo o (?:ya )?bajaron del punto de (?:reorden|reposición)(?:, ¿están por ahí)?$/u,
  /^¿?qu[eé] (?:artículos|productos) están (?:en o por debajo de|al nivel o por debajo de) (?:su |el )?(?:nivel|punto) de (?:reorden|reposición)(?: ahora| en este momento)?$/u,
  /^(?:quais|(?:mostra|mostre|lista|liste)(?: aí)? os) (?:produtos|itens) (?:que )?(?:estão|tão) (?:com estoque )?(?:igual ou abaixo|no(?: nível)? ou abaixo) do (?:nível|ponto) de reposição(?: agora| neste momento)?$/u,
  /^(?:தற்போது |இப்போது )?(?:மறு ஆர்டர்|மறுஆர்டர்) (?:அளவை|நிலையை) (?:எட்டியுள்ள|அடைந்துள்ள) அல்லது அதற்கு கீழ் உள்ள (?:பொருட்கள்|தயாரிப்புகள்) எவை$/u,
  /^what(?: stock)?(?:'s| is) (?:running )?low (?:in|on) stock(?: right now| currently)? based on (?:our |the )?reorder (?:levels|points)$/,
  /^(?:தற்போது |இப்போது )?குறைந்த இருப்பு(?: உள்ள|ள்ள) (?:பொருட்கள்|தயாரிப்புகள்|பொருட்களை|தயாரிப்புகளை)(?:ப்)? (?:எவை|என்ன|பட்டியலிடு(?:ங்கள்|ங்க)?|காட்டு)$/u,
  /^(?:which|what) (?:items|products|goods) are (?:running )?low (?:on|in) stock$/,
  /^(?:show|list)(?: me)? (?:all )?low[ -]stock(?: (?:items|products))?$/,
];
const day = /(?<![\p{L}\p{M}])(?:today|heute|hoje|aujourd'hui|hoy|आज)(?![\p{L}\p{M}])/gu;
// Allow a conversational lead or a restatement of the same scope.
// Retain unknown context so a location, exclusion or time cannot disappear.
const opening =
  /^(?:(?:na,? )?was läuft (?:gerade )?knapp(?: bei uns| ein)?(?:[?.:] | ?[\u2013\u2014-] ?)|(?:what (?:needs restocking|is running low)|was braucht nachschub|(?:tá|está) faltando o qu[eê](?: aqui)? no estoque)(?:, (?:mano|amigo))?[.?] |(?:please|bitte|por favor|s'il te plaît),? )/;
const closing =
  /(?:, (?:bitte|hab (?:das |ich (?:grad |gerade )?)im blick|por favor|please|s'il te plaît)|,? là tout de suite| right now)$/;
// Two clauses can describe the same watchlist. Only reconcile a generic
// low-stock clause with a complete comparison. Keep any additional filter,
// conflicting comparison or time qualifier unresolved.
function restatedLevel(requested) {
  const parts = requested.split(/(?:\s*[\u2014\u2013:]\s*|[?.!] +)/);
  if (parts.length !== 2) return;
  const generic =
    /^(?:(?:just )?(?:want to|wanna) see )?what(?: stock)?(?:'s| is) (?:running )?low(?: on stock| in stock)?(?: right now| currently)?$/;
  const detail = generic.test(parts[0]) ? parts[1] : generic.test(parts[1]) ? parts[0] : null;
  if (!detail) return;
  const scope = new RegExp('^(?:hit|reached|at) ' + point + ' or (?:under|below)$');
  if (scope.test(detail)) return { below: false };
  const clause = detail.replace(/^anything /, "what's ").replace(closing, '');
  return englishLevel(clause, clause);
}
// Parse the whole request so a date, outlet, category or second condition
// cannot silently disappear. "No stock" includes negative balances.
function quantityPattern(subject, { zeroStock, negativeStock, depletedStock }, tail = '') {
  const parts = Object.entries({ zeroStock, negativeStock, depletedStock })
    .filter(([, pattern]) => pattern)
    .map(([key, pattern]) => '(?<' + key + '>' + pattern + ')');
  return new RegExp('^' + subject + '(?:' + parts.join('|') + ')' + tail + '$', 'u');
}
const tamilPresence = ' (?:உள்ள|இருக்கிற|இருக்கும்|இருக்குற|இருக்கற)';
// "Below zero" is strict. Do not include zero balances or accept a second
// condition, supplier, location, or historical date as part of this request.
function belowZero(text) {
  const spoken = text
    .replace(/, (?:um|uh), /g, ' ')
    .replace(/[?.,] i mean, (?:the )?tracked (?:ones|items|products)$/, '');
  return (
    /^(?:(?:can|could|would) you )?(?:show|list|find)(?: me)? (?:all |the )?(?:tracked )?(?:products|items|skus) (?:with |where (?:the )?)(?:stock|inventory)(?: (?:levels?|counts?|quantity))? (?:(?:is|are) )?(?:below|under) (?:zero|0)$/.test(
      spoken
    ) ||
    /^(?:क्या आप )?(?:सभी )?(?:प्रोडक्ट्स|आइटम्स|उत्पाद) दिखा सकते हैं जिनकी (?:इन्वेंटरी|मात्रा) (?:ज़ीरो|जीरो|शून्य|0) से (?:नीचे|कम) है$/u.test(
      text
    ) ||
    /^(?:இன்வென்டரி|ஸ்டாக்|கையிருப்பு) (?:ஜீரோவை|பூஜ்யத்தை|0) விட குறைவாக உள்ள (?:ப்ராடக்ட்ஸை|பொருட்களை) (?:காட்டுங்கள்|காட்டவும்)$/u.test(
      text
    )
  );
}
const quantityPatterns = [
  quantityPattern(
    '(?:ठीक )?(?:शून्य|जीरो|ज़ीरो|0) ',
    { zeroStock: '(?:यूनिट|इकाई|स्टॉक) वाले ट्रैक किए गए' },
    ' (?:आइटम्स|आइटम|उत्पाद) (?:की सूची (?:दिखाएं|दिखाएँ|दें)|दिखाओ)'
  ),
  quantityPattern(
    '(?:சரியாக )?(?:சுழி|பூஜ்யம்|பூஜ்ஜியம்|0) ',
    { zeroStock: '(?:யூனிட்|அலகுகள்|ஸ்டாக்)' + tamilPresence },
    ' (?:ட்ராக் செய்யப்பட்ட|கண்காணிக்கப்படும்) (?:பொருட்களின் பட்டியல்|பொருட்களை) (?:காட்டுங்கள்|காட்டு)'
  ),
  quantityPattern(
    '(?:what|which) (?:items|products|skus) (?:have|with) ',
    { zeroStock: '(?:exactly )?(?:zero|0) (?:stock|units)(?: left| on hand)?' },
    '(?: right now| now| today)?'
  ),
  quantityPattern(
    '(?:अभी |वर्तमान में )?',
    { zeroStock: '(?:ठीक )?(?:शून्य|जीरो|0) (?:स्टॉक|स्टाक)' },
    ' वाले (?:आइटम|उत्पाद|प्रोडक्ट्स) (?:कौन से हैं|दिखाओ|बताओ)'
  ),
  quantityPattern(
    '(?:(?:சருக்கு சரக்கா|ஒவ்வொன்றாக|பட்டியலாக) (?:சொல்லுங்க|காட்டுங்க),? )?' +
      '(?:இப்போதைக்கு |தற்போது |இப்போது |இப்போ )?(?:சரியாக )?(?:ஸ்டாக்|ஸ்டாக்கில்|ஸ்டாக்ல|ஹேண்ட்ல|கையிருப்பு|கையிருப்பில்|இருப்பில்) ',
    {
      zeroStock: '(?:சரியா(?:க)? )?(?:பூஜ்யம்|பூஜ்ஜியம்|0)' + tamilPresence,
      negativeStock:
        '(?:மைனஸில்|நெகட்டிவ்(?: குவாண்டிட்டி)?|(?:பூஜ்ய|பூஜ்ஜிய)த்துக்கு(?:க்)? கீழே)' +
        tamilPresence,
      depletedStock: 'இல்லாத',
    },
    ' (?:பொருட்கள்|பொருள்கள்|தயாரிப்புகள்|ஐட்டங்க|ஐட்டங்கள்) (?:எவை|என்ன|என்னென்ன)'
  ),
  ...[
    ['(?:बताइए )?(?:अभी )?किन (?:उत्पादों|आइटम्स|प्रोडक्ट्स|वस्तुओं) का स्टॉक ', ' है'],
    [
      '(?:अभी )?जिन(?:के|का) (?:हाथ में मात्रा|स्टॉक|स्टाक) ',
      ' है,? उन (?:आइटम्स|उत्पादों|वस्तुओं) की (?:लिस्ट|सूची) (?:दो|दें|दिखाओ)',
    ],
  ].map(([subject, tail]) =>
    quantityPattern(
      subject,
      {
        zeroStock: 'शून्य|जीरो|0',
        negativeStock: 'माइनस में|ऋणात्मक|(?:शून्य|जीरो|0) से कम',
        depletedStock: 'खत्म|ख़त्म',
      },
      tail
    )
  ),
  quantityPattern(
    '¿?qué (?:productos|artículos) ',
    {
      zeroStock:
        'tienen (?:(?:exactamente )?(?:cero|0) (?:unidades en stock|existencias)|stock cero)',
      negativeStock: 'tienen (?:existencias negativas|stock negativo)',
      depletedStock: 'están (?:agotados|sin stock)',
    },
    '(?: ahora| actualmente)?'
  ),
  quantityPattern(
    'quais (?:produtos|itens) ',
    {
      zeroStock:
        '(?:estão com|têm) (?:estoque (?:zerado|zero)|(?:exatamente )?(?:zero|0) no estoque)',
      negativeStock: '(?:estão com|têm) estoque negativo',
      depletedStock: 'estão (?:sem estoque|esgotados)',
    },
    '(?: agora| atualmente)?'
  ),
  quantityPattern(
    'quels (?:produits|articles) ',
    {
      zeroStock: 'ont un stock (?:nul|de (?:zéro|0))',
      negativeStock: 'ont un stock négatif',
      depletedStock: 'sont en rupture de stock',
    },
    '(?: actuellement)?'
  ),
  quantityPattern('welche (?:artikel|produkte) ', {
    zeroStock: 'haben (?:aktuell )?einen bestand von (?:null|0)',
    negativeStock: 'haben (?:aktuell )?einen negativen bestand',
    depletedStock: 'sind (?:aktuell )?ausverkauft',
  }),
];
// Count products, not units. Consume the whole stock condition before letting
// either the catalog or the watchlist use a current-outlet report.
function productCount(text) {
  if (typeof text !== 'string') return;
  const request = /^(?:how many|count(?: the)?|number of) (.+)$/.exec(text);
  if (!request) return;
  if (/^have (?:hit|reached) /.test(request[1]) && reachedAlert(request[1]))
    return { below: false };
  return productCondition(request[1], true);
}
// Lists and counts must consume the same complete stock predicate.
function reachedAlert(condition) {
  return /^(?:running low(?: in stock)?|low on stock|need (?:reordering|restocking|refilling)|running out|going to finish|about to run out|(?:almost|nearly) (?:out(?: of stock)?|sold out|finished)|(?:have )?(?:hit|reached) (?:their |the )?(?:reorder|restock|alert) (?:points?|levels?|thresholds?))$/.test(
    condition
  );
}

function productCondition(input, count = false) {
  let body = input
    .replace(/ (?:right now|now|currently|today)$/, '')
    .replace(/ (?:here|(?:at|in) this (?:outlet|branch|store))$/, '');
  if (count) body = body.replace(/ (?:do we have|are there)$/, '');
  const available = positiveWatchlist(body);
  if (available) return available;
  const match = /^(?:items|products|skus|goods) (.+)$/.exec(body);
  const condition = match
    ? match[1].replace(/^(?:(?:that|which) )?(?:are|have|with) (?:currently )?/, '')
    : body.replace(/ (?:items|products|skus|goods)$/, '');
  if (!match && condition === body) return;
  if (match && reachedAlert(condition)) return { below: false };
  if (
    /^(?:low[ -](?:stock|inventory)|low on stock|running low(?: on stock)?|running out of stock)$/.test(
      condition
    )
  )
    return { below: false };
  if (
    /^(?:out[ -]of[ -]stock|sold[ -]out|no stock(?: left)?)$/.test(condition) ||
    (match && /^(?:that )?(?:we have|we've got) no stock (?:left )?of$/.test(condition))
  )
    return { report: 'depletedStock' };
  const balance = condition
    .replace(/^a (?=(?:negative|zero|0) )/, '')
    .replace(/ (?:stock|inventory) (?:count|balance|level|quantity)$/, ' stock');
  if (/^negative (?:stock|inventory|quantit(?:y|ies)|balances?)$/.test(balance))
    return { report: 'negativeStock' };
  if (/^(?:exactly )?(?:zero|0) (?:stock|inventory|units(?: left| on hand)?)$/.test(balance))
    return { report: 'zeroStock' };
  if (match) {
    const comparison = 'which products are ' + condition;
    if (exactLevels.some((pattern) => pattern.test(comparison)))
      return { below: false, exact: true };
    return englishLevel(comparison, comparison);
  }
}
const countRequest = conversational(productCount, { report: true });
// Relative requests identify a report, never a set of cached rows. Only the
// immediately preceding answer in this user's outlet can supply the subject.
function refinement(question) {
  const text = conversationalBody(question).replace(/^(?:and|also) /, '');
  if (
    /^how (?:to|(?:do|can) (?:i|we)) (?:order more|restock|reorder)(?: (?:these|them|those|these items))?$/.test(
      text
    )
  )
    return { directions: true };
  if (/^(?:yes|yes please|yes, please|sure|ok|okay)$/.test(text)) return { offer: true };
  // Courtesy words may surround a request to display the last report. Only
  // strip them for a complete list request, never for edits or extra filters.
  const list = text
    .replace(/^(?:ok(?:ay)?|yes|sure),? /, '')
    .replace(/^(?:can|could|would) you /, '')
    .replace(/^please /, '')
    .replace(/,? please$/, '')
    .replace(/ (?:here(?: now)?|(?:right )?now)$/, '');
  if (
    /^(?:(?:which|what) (?:ones(?: are they)?|are they)|how many(?: are there)?)$/.test(list) ||
    /^(?:show me|show (?:me )?(?:them|those|these|(?:the |those |these )?(?:items|products|list))|list (?:them(?: all)?|those)|let me see(?: them)?)$/.test(
      list
    )
  )
    return { repeat: true, explicitList: true };
  if (/^(?:which|what) ones are (?:running )?low(?: (?:now|right now))?$/.test(text))
    return { repeat: true, explicitList: true, lowOnly: true };
  if (
    /^(?:show (?:me )?)?(?:only |just )(?:the )?(?:(?:ones|items|products) (?:that |which )?(?:are )?)?(?:ran out|have run out|sold out|out of stock)$/.test(
      text
    )
  )
    return { count: { report: 'depletedStock' }, subset: true };
  // Only refine the complete watchlist. A relative filter must never
  // silently expand an already filtered list into the whole catalog.
  const subset = text
    .replace(/^(?:only|just) (?=(?:those|ones|products|items) )/, '')
    .replace(/^any (?:that|which) are /, 'which ones are ')
    .replace(/^(?:only|just) (show|list)(?: me)? /, '$1 only ')
    .replace(/^(?:show|list)(?: me)? (?:only|just) (?:the )?/, '')
    .replace(
      /^(?:(?:how many|which)(?: of (?:them|those|these)| ones)? are |(?:those|ones|products|items)(?: that are| with)? )/,
      ''
    )
    .replace(/^(?:still|currently) /, '');
  if (/^how many are (?:out of stock|sold out)$/.test(text))
    return { count: { report: 'depletedStock' } };
  if (
    /^(?:hide|exclude|omit) (?:the )?(?:out[ -]of[ -]stock|sold[ -]out|zero and negative stock)(?: items| products)?$/.test(
      text
    ) ||
    (subset !== text && /^(?:in stock|stock left|positive stock|above zero)$/.test(subset))
  )
    return { count: { positive: true }, subset: true };
  if (subset !== text) {
    if (/^(?:out of stock|completely out|sold out)$/.test(subset))
      return { count: { report: 'depletedStock' }, subset: true };
    if (/^(?:below (?:zero|0)|negative)$/.test(subset))
      return { count: { report: 'negativeStock' }, subset: true };
    if (/^(?:exactly )?at (?:their|the) reorder points?$/.test(subset))
      return { count: { exact: true }, subset: true };
  }
  const condition = text.replace(/^(?:how many|which ones|what about) /, '');
  if (condition === text && !/^(?:below|under|(?:exactly )?at|negative|zero|out of) /.test(text))
    return;
  const reference =
    /^(?:are )?((?:at or )?(?:below|under)|(?:exactly |right )?at) (?:it|that|that level|that point)$/u.exec(
      condition
    );
  const detail = reference
    ? reference[1] + ' the reorder point'
    : condition.replace(/^(?:are )?at (?:zero|0)$/, 'zero stock');
  const count = productCount('how many products ' + detail);
  if (count) return { count, thresholdReference: !!reference };
}

function restockDirections(request, previous, branch) {
  if (!request?.directions || !previous) return false;
  return (
    (previous.intent === 'help' &&
      ['low', 'zero', 'negative', 'depleted'].includes(previous.stock_guide)) ||
    (previous.intent === 'low_stock' && previous.scope?.branch_id === branch) ||
    (['out_of_stock', 'negative_stock', 'zero_stock'].includes(previous.intent) &&
      previous.catalog_branch === branch)
  );
}

function resolveRefinement(request, previous, branch) {
  if (!previous || !request) return;
  const { reportCapabilities } = require('./ai-assist-report-capabilities');
  const low = reportCapabilities.lowStock.intent;
  if (request.offer) {
    if (previous.intent === 'clarification' && previous.low_stock_offer === branch)
      return { intent: low, stockComparison: { below: false } };
    return;
  }
  // The authenticated conversation store already scopes help turns to the
  // signed-in user and outlet. Resolve a report afresh, never reuse its rows.
  const guide = previous.intent === 'help' && previous.stock_guide === 'low';
  // A guide is not a list. Only an explicit request can open one.
  if (guide && !request.explicitList && !request.subset) return;
  if (guide && request.repeat) return { intent: low, stockComparison: { below: false } };
  const watchlist = previous.intent === low && previous.scope?.branch_id === branch;
  const balance =
    previous.catalog_branch === branch &&
    ['zeroStock', 'negativeStock', 'depletedStock'].some(
      (key) => reportCapabilities[key].intent === previous.intent
    );
  if (request.lowOnly && !watchlist) return;
  if (request.directions) return;
  if (request.subset && !guide && !(watchlist && previous.link === '#/lowstockitems')) return;
  if (!guide && !watchlist && !balance) return;
  if (request.repeat) {
    if (balance) return { intent: previous.intent };
    const link = previous.link;
    if (link === '#/lowstockitems/filter/positive')
      return { intent: low, stockComparison: { positive: true } };
    if (
      !['#/lowstockitems', '#/lowstockitems/filter/at', '#/lowstockitems/filter/below'].includes(
        link
      )
    )
      return;
    return {
      intent: low,
      stockComparison: { below: link.endsWith('/below'), exact: link.endsWith('/at') },
    };
  }
  if (request.thresholdReference && !watchlist && !guide) return;
  const count = request.count;
  return count.report
    ? { intent: reportCapabilities[count.report].intent }
    : { intent: low, stockComparison: count };
}

function unresolvedCount(question) {
  const text = conversationalBody(question);
  return (
    /\b(?:how many|count(?: the)?|number of) (?:items|products|goods|skus|(?:low|negative|zero|out[ -]of)[ -](?:stock|inventory) (?:items|products|goods|skus))\b/.test(
      text
    ) &&
    /\b(?:low[ -](?:stock|inventory)|running low|running out of stock|out[ -]of[ -]stock|sold[ -]out|(?:negative|zero|0) (?:stock|inventory)|(?:reorder|restock) (?:point|level|threshold)s?)\b/.test(
      text
    ) &&
    !countRequest(question)
  );
}
// A conversational subject can identify the whole outlet catalog. Keep
// names, locations, dates and extra conditions out of this grammar.
function catalogBalance(input) {
  const text = input
    .replace(listRequest, '')
    .replace(/ (?:please|pls)$/, '')
    .replace(/ (?:right now|now|currently)$/, '')
    .replace(/ (?:in|at) (?:my|this) (?:outlet|store|branch|shop)$/, '');
  const body = text.replace(/^(?:do we have |are there |is there )?(?:any |all |the )?/, '');
  if (
    /^(?:what (?:has run out|has finished|is completely finished)|what's (?:completely )?finished|(?:which|what) (?:items|products|goods) (?:are (?:completely )?finished|got finished|have run out))$/.test(
      body
    )
  )
    return { report: 'depletedStock' };
  if (
    /^(?:what all is running out|(?:what(?:'s|s| is)|wats) (?:running )?low|what(?:'s| is) getting over|(?:what|which) (?:items|products) are getting over)$/.test(
      body
    )
  )
    return { below: false };
  const bare = body.replace(/^(?:(?:what|which) |what's )?/, '');
  const stock =
    /^(?:stock|inventory) (?:is )?(?:below|less than|under) (?:zero|0)$|^(?:stock|inventory) in (?:minus|negative)$/.test(
      bare
    );
  if (stock) return { report: 'negativeStock' };
  if (/^(?:everything|anything) (?:that (?:is|has) )?(?:sold out|out of stock)$/.test(body))
    return { report: 'depletedStock' };
  if (/^(?:what have we|what (?:items|products|skus) have we) run out of$/.test(body))
    return { report: 'depletedStock' };
  if (
    /^(?:(?:stock low|low stock) list|(?:which|what) (?:items|products|skus) are low)$/.test(body)
  )
    return { below: false };
  const match =
    /^(?:what(?:'s| is)|anything|(?:what |which )?(?:products|items|goods|skus)) (?:(?:that |which )?(?:are|have|with|showing) )?(.+)$/.exec(
      body
    );
  if (!match && body === text) return;
  const condition = (match ? match[1] : body).replace(/^currently /, '');
  if (/^(?:getting low|running (?:low|short|out))(?: on stock)?$/.test(condition))
    return { below: false };
  if (/^(?:below|under) (?:the |their )?minimum stock(?: level)?$/.test(condition))
    return { below: true };
  if (
    /^(?:we (?:don't|do not) have in stock|completely sold out|no stock left|sold out|out of stock)$/.test(
      condition
    )
  )
    return { report: 'depletedStock' };
  if (/^(?:at )?(?:zero|0) (?:balance in stock|stock|inventory)$/.test(condition))
    return { report: 'zeroStock' };
  if (
    /^(?:(?:negative|minus) (?:stock|inventory|quantities)|(?:inventory|stock) (?:under|below|less than) (?:0|zero))$/.test(
      condition
    )
  )
    return { report: 'negativeStock' };
}

function quantityReport(question) {
  const count = countRequest(question);
  if (count) return count.report;
  const text = conversationalBody(question);
  if (belowZero(text)) return 'negativeStock';
  const balance = catalogBalance(text);
  if (balance?.report) return balance.report;
  const spoken = text.replace(/^(show|list|give|get)( me)?(?:\.{3}|…) /, '$1$2 ');
  const list = spoken.replace(listRequest, '');
  if (list !== spoken) {
    // The stock balance reports already exclude untracked products. Only
    // consume a tracking qualifier attached to a generic product noun.
    const subject = list
      .replace(/^(?:only |just |all )?(?:the )?/, '')
      .replace(/^tracked (?=(?:items|products|skus|goods) )/, '')
      .replace(
        /^((?:items|products|skus|goods) .+?),? tracked (?:items|products|skus|goods) only$/,
        '$1'
      );
    const result = productCondition(subject);
    if (result?.report) return result.report;
  }
  for (const pattern of quantityPatterns) {
    const match = pattern.exec(text);
    if (match) return Object.keys(match.groups).find((key) => match.groups[key] !== undefined);
  }
}
function zeroNow(question) {
  return quantityReport(question) === 'zeroStock';
}
const exactLevels = [
  new RegExp(
    '^(?:(?:which|what|all) )?(?:items|products|goods)(?: (?:that )?are)? (?:currently )?(?:(?:exactly |right )?at|with stock (?:exactly )?equal to) ' +
      point +
      '(?: now)?$'
  ),
  /^(?:(?:இப்போதைக்கு|தற்போது|இப்போது) )?(?:சரியாக )?(?:மறு ?ஆர்டர்|ரீ-? ?ஆர்டர்) (?:லெவல்ல|லெவலில்|நிலையில்|புள்ளியில்) (?:இருக்கிற|உள்ள|இருக்கும்) (?:பொருட்கள் எவை|தயாரிப்புகள் எவை|பொருட்களை(?:ப்)? (?:பட்டியலிடு|காட்டு))$/u,
  /^(?:अभी )?कौन से (?:उत्पाद|आइटम|प्रोडक्ट) (?:ठीक )?रीऑर्डर (?:पॉइंट|लेवल) पर हैं$/u,
  /^¿?qué (?:productos|artículos) están exactamente en (?:su|el) (?:punto|nivel) de (?:reorden|reposición|pedido)(?: ahora)?$/u,
  /^quais (?:itens|produtos) estão exatamente no (?:nível|ponto) de reposição(?: agora)?$/u,
];
// Minimum quantity may be followed by a comparison instead of preceded
// by it. Require the entire phrase so filters never silently disappear.
function minimumLevel(subject) {
  const pt =
    /^(?:(?:me )?(?:mostra|mostre|liste|diga) )?(?:quais|os) (?:itens|produtos)(?: estão| tão)?(?: com estoque)? (abaixo da|(?:exatamente )?na) quantidade mínima(?: de reposição)?( ou abaixo)?(?: agora| neste momento| atualmente)?$/u.exec(
      subject
    );
  if (pt) {
    if (pt[1] === 'abaixo da') return pt[2] ? undefined : { below: true };
    if (pt[2]) return pt[1] === 'na' ? { below: false } : undefined;
    return { below: false, exact: true };
  }
  const es =
    /^(?:¿?qué|los) (?:productos|artículos)(?: que)? (?:están|andan|se encuentran)(?: ya)? (en (?:su|el)|(?:en o )?por debajo (?:de su|del)) (?:nivel|punto) mínimo de (?:reabasto|reabastecimiento|reposición)(?: ahora|,? pues)?$/u.exec(
      subject
    );
  if (es)
    return es[1].startsWith('en o ')
      ? { below: false }
      : es[1].startsWith('en ')
        ? { below: false, exact: true }
        : { below: true };
}

function comparisonChoice(question) {
  // A negated level can mean a missing setting or a comparison. Ask
  // before selecting any rows, including when a provider is unavailable.
  const text = question
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/\s*[?!.]+$/u, '');
  if (
    /^(?:இப்போ |இப்போது |தற்போது )?(?:ரீ-? ?ஆர்டர்|மறு ?ஆர்டர்) (?:லெவல்ல|லெவலில்|நிலையில்) (?:இல்லா|இல்லாத) (?:ஐட்டங்க|ஐட்டங்கள்|பொருட்கள்)(?: எல்லாம்)? (?:என்ன|எவை)$/u.test(
      text
    )
  )
    return {
      mode: 'clarification',
      answer:
        'மறு ஆர்டர் அளவுக்குக் கீழே உள்ள பொருட்களா, அல்லது அந்த அளவிலும் அதற்குக் கீழேயும் உள்ள பொருட்களா?',
      suggestions: ['மறு ஆர்டர் அளவுக்குக் கீழே', 'மறு ஆர்டர் அளவில் அல்லது கீழே'],
    };
}

// Page lookup and live reporting share the same stock vocabulary. Only
// match whole conditions so a product, outlet or exception stays in scope.
function stockCondition(subject) {
  // Without a time horizon, show current reorder alerts. Never treat a
  // dated stock forecast or a completed stockout as the same question.
  if (
    /^(?:which|what) (?:items|products|skus|goods) are (?:about|going) to run out(?: of stock)?$/.test(
      subject
    ) ||
    /^what (?:are we|am i) (?:about|going) to run out of$/.test(subject) ||
    /^(?:what|(?:what|which) (?:items|products)) (?:do (?:i|we) need to|should (?:i|we)) (?:top up|refill)$/.test(
      subject
    ) ||
    /^do (?:i|we) need to (?:order|buy) more stock$/.test(subject)
  )
    return { below: false };
  const available = positiveWatchlist(subject);
  if (available) return available;
  const phrase = subject.replace(
    /^(?:which |what |the )?(?:items|products|goods|skus) (?:on the list )?(?:that )?(?:are )?(?:currently )?/,
    ''
  );
  if (
    /^(?:what(?:'s|s| is) (?:low (?:in|on) stock|running out)|(?:are we|am i) (?:running )?low on anything|what (?:are we|am i) (?:short of|(?:nearly|almost) out of)|what needs (?:topping up|refilling)|low sto(?:k|ck) (?:items|products|list))$/.test(
      subject
    )
  )
    return { below: false };
  if (phrase !== subject) {
    const comparison =
      /^(below|under|at or below|at or under|(?:exactly )?at) (?:(?:their|the) )?(?:minimum(?: stock(?: levels?)?)?|(?:reorder|restock) (?:points?|levels?|thresholds?)|(?:stock )?alert (?:levels?|thresholds?))$/.exec(
        phrase
      );
    if (comparison) {
      if (comparison[1].endsWith('at')) return { below: false, exact: true };
      return { below: !comparison[1].startsWith('at or ') };
    }
    if (reachedAlert(phrase)) return { below: false };
  }
  if (
    /^(?:low inventory|stock (?:is )?running low|what(?: is|'s|s| s)? (?:nearly|almost) (?:finished|sold out|out(?: of stock)?)|(?:reorder|restock) list|what needs (?:reordering|restocking))$/.test(
      subject
    )
  )
    return { below: false };
}

function snapshot(question) {
  if (/^what(?:['’]s| is) (?:running )?low(?: on stock)?[?!.]*$/i.test(question.trim()))
    return { below: false };
  const count = countRequest(question);
  if (count) return count.report ? undefined : count;
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .trim()
    .replace(/[.!?]+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/री[- ]ऑर्डर/gu, 'रीऑर्डर');
  const balance = catalogBalance(text);
  if (balance && !balance.report) return balance;
  const tamil =
    /^(?:மறு ?ஆர்டர்|ரீ-? ?ஆர்டர்) (அளவுக்குக் கீழே|அளவில் அல்லது கீழே)(?: உள்ள பொருட்கள்)?$/u.exec(
      text
    );
  if (tamil) return { below: tamil[1] === 'அளவுக்குக் கீழே' };
  const reorder =
    /^(?:अभी |वर्तमान में )?(?:अपने )?(?:नए आदेश के थ्रेशहोल्ड|रीऑर्डर (?:लेवल|पॉइंट)) (पर या उससे नीचे|पर या उसके नीचे|से नीचे|से कम) वाले (?:उत्पाद|आइटम|प्रोडक्ट्स) (?:कौन से हैं|दिखाओ|बताओ)$/u.exec(
      text
    );
  if (reorder) return { below: !reorder[1].includes('या') };
  const hindi =
    /^(?:अभी )?जिन (?:सामान|उत्पादों|आइटम्स|वस्तुओं|चीजों) (?:का|के) स्टॉक (?:कम हो रहे हैं और )?(?:रीऑर्डर (?:लेवल|पॉइंट)|दोबारा मंगाने की सीमा) (पर या (?:उससे )?नीचे|पर|से नीचे|से कम) (?:है|हैं),? उनकी (?:लिस्ट|सूची) (?:दो|दें|दिखाओ|दिखा दो|बताओ)$/u.exec(
      text
    );
  if (hindi)
    return hindi[1] === 'पर' ? { below: false, exact: true } : { below: !hindi[1].includes('या') };
  const dates = text.match(day) || [];
  if (dates.length > 1) return;
  const subject = text
    .replace(/ pour aujourd'hui$/u, '')
    .replace(day, '')
    .replace(/ +/g, ' ')
    .trim()
    .replace(opening, '')
    .replace(closing, '');
  const minimum = minimumLevel(subject) || stockCondition(subject.replace(listRequest, ''));
  if (minimum) return minimum;
  for (const parse of comparisons) {
    const resolved = parse(subject);
    if (resolved) return resolved;
  }
  if (
    /^what(?:'s| is) (?:running )?low in (?:my|our|this|the) (?:shop|store|outlet)$/.test(
      subject
    ) ||
    /^(?:what|which) (?:products|items|goods|skus) are (?:running low|running out of stock)$/.test(
      subject
    )
  )
    return { below: false };
  const requested = subject.replace(listRequest, '');
  if (exactLevels.some((pattern) => pattern.test(requested))) return { below: false, exact: true };
  const level = englishLevel(subject, requested) || restatedLevel(requested);
  if (level) return level;
  const pt = subject
    .replace(/^(?:ei,? )?(?:dá uma olhada(?: aí)?[: ,]+)?/u, '')
    .replace(/ neste momento$/u, '');
  if (pt !== subject && thresholds.some((pattern) => pattern.test(pt))) return { below: true };
  if (!dates.length && currentLevel.some((pattern) => pattern.test(text))) return { below: true };
  if (!dates.length && presentOnly.some((pattern) => pattern.test(text.replace(listRequest, ''))))
    return { below: true };
  if (
    thresholds.some(
      (pattern) => pattern.test(subject) || (requested !== subject && pattern.test(requested))
    )
  )
    return { below: true };
  if (current.some((pattern) => pattern.test(subject))) return { below: false };
}
// The controller must resolve the same comparison as report routing,
// including requests with a polite introduction.
const resolve = conversational(snapshot, { report: true });
// If a scoped threshold could not be parsed, a generic watchlist would
// silently drop filters or include products exactly at the reorder point.
function unresolvedThreshold(question) {
  const text = question.normalize('NFC').toLowerCase();
  return (
    /(?:reorder|restock) (?:point|level|threshold)|minimum stock level|réapprovisionnement|(?:nível|ponto) de reposição|meldebestand|mindestbestand|bestellpunkt|nachbestellgrenze|nachbestellmenge|nachbestelllevel|(?:punto|nivel) de (?:reorden|reposición|pedido)|(?:nivel|punto) mínimo de (?:reabasto|reabastecimiento|reposición)|quantidade mínima|री[- ]?ऑर्डर|दोबारा मंगाने की सीमा|மீண்டும் ஆர்டர்|மறு ?ஆர்டர்|ரீ-? ?ஆர்டர்/u.test(
      text
    ) && !resolve(question)
  );
}
module.exports = {
  stockCondition,
  comparisonChoice,
  refinement,
  resolveRefinement,
  restockDirections,
  unresolvedCount,
  quantityReport,
  zeroNow,
  snapshot: resolve,
  unresolvedThreshold,
};

function positiveWatchlist(body) {
  if (
    /^low[ -]stock (?:items|products|skus|goods) (?:(?:that )?are (?:still )?in stock|with (?:stock|units) left|with positive stock|(?:excluding|except) (?:sold out|out of stock)(?: items| products)?)$/.test(
      body
    )
  )
    return { positive: true };
}
