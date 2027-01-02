'use strict';

const moment = require('moment-timezone');
const language = require('./ai-assist-receipt-language');
const days = new Map([
  ['today', 0],
  ['hoy', 0],
  ['hoje', 0],
  ['heute', 0],
  ["aujourd'hui", 0],
  ['aujourd’hui', 0],
  ['yesterday', 1],
  ['ayer', 1],
  ['ontem', 1],
  ['gestern', 1],
  ['hier', 1],
]);
const normalize = (text) =>
  text
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[.!?]+$/u, '');
const clock = /(?:[01]?\d|2[0-3])(?:h(?:[0-5]\d)?|(?::[0-5]\d)?(?: ?[ap]\.?m\.?)?)/;
// Each qualifier must follow a receipt reference. The remaining action
// still has to match a complete operation in the receipt language registry.
const receiptDays = [
  /\b(receipt|ticket|bill|invoice|sale|checkout|transaction) from (today|yesterday)\b/u,
  /\b((?:recibo|comprobante|ticket|venta|factura)(?: más reciente)?) de (hoy|ayer)\b/u,
  /\b((?:recibo|comprobante|ticket)(?: de venta)?) (?:emitido|registrado) (hoy|ayer)\b/u,
  /\b((?:recibo|comprovante|cupom(?: fiscal)?|venda)(?: mais recente)?) de (hoje|ontem)\b/u,
  /\b(verkaufsbeleg|kassenbon|bon|beleg|verkauf) von (heute|gestern)\b/u,
  /\b(reçu|ticket(?: de caisse)?|vente) (?:d['’](aujourd['’]hui|hier))\b/u,
];
const span = new RegExp(
  '(?:between|zwischen|entre(?: las)?|from|das) (' +
    clock.source +
    ') (?:and|und|y|e|et|to|às) (' +
    clock.source +
    ')(?: uhr| de la (?:mañana|tarde))?|(?:before|avant|antes de las|antes das) (' +
    clock.source +
    ')',
  'u'
);
const meridiem = (value) => value?.match(/([ap])\.?m\.?$/)?.[1];
const time = (value, half) => {
  const [hour, minute] = value.replace(/ ?[ap]\.?m\.?$/, '').split(/[:h]/);
  if (half) {
    if (Number(hour) < 1 || Number(hour) > 12) return null;
    return (
      String((Number(hour) % 12) + (half === 'p' ? 12 : 0)).padStart(2, '0') +
      ':' +
      (minute || '00')
    );
  }
  return hour.padStart(2, '0') + ':' + (minute || '00');
};

// Accept one complete time expression at the edge of a complete action.
// A missing date is a clarification, never permission to use the latest bill.
const choice = /^(?:Review|Choisir) · [1-5] · [\p{L}\p{N}./_-]{1,64}$/u;
function wholeReceiptDay(text) {
  const en =
    /^(?:refund (?:everything|all (?:the )?items) (?:on|from)|(?:prepare |process |issue )?(?:a )?full (?:refund|return) (?:on|for)) (?:the (?:bill|receipt|invoice|sale) from (today|yesterday)|(today|yesterday)['’]s (?:bill|receipt|invoice|sale))$/.exec(
      text
    ) ||
    /^refund (?:the (?:receipt|bill|invoice|sale) from (today|yesterday)|(today|yesterday)['’]s (?:bill|receipt|invoice|sale)) in full$/.exec(
      text
    );
  const fr =
    /^(?:rembourse(?:z)?(?:-moi)? (?:tout le|l['’]intégralité du)|préparez? (?:un|le) remboursement (?:complet|total|intégral) du) (?:ticket(?: de caisse)?|reçu) (de ce jour|d['’]aujourd['’]hui|d['’]hier)(?:,? s['’]i?l (?:te|vous) plaît)?(?:,? tout (?:ce |c['’])?qu['’]y a dessus)?$/u.exec(
      text
    );
  if (!en && !fr) return;
  const day = en ? days.get(en[1] || en[2]) : Number(fr[1].endsWith('hier'));
  return {
    field: 'return',
    window: { calendar: true, day, locale: fr ? 'fr' : 'en', findOne: true },
  };
}

function parse(question) {
  const text = normalize(question);
  if (!span.test(text)) {
    // Keep a receipt's transaction date separate from a command deadline.
    // Read the full calendar day using the same report as a clock window.
    // "As of" sets an upper bound. An earlier sale remains eligible
    // even if the outlet has not recorded a transaction on that day.
    const asOf = /^(.+?),? as of (today|yesterday)(?:['’]s date)?$/u.exec(text);
    if (asOf && language.operation(asOf[1].replace(/,$/, '')) === 'view')
      return {
        field: 'view',
        window: { calendar: true, asOf: true, day: days.get(asOf[2]), locale: 'en' },
      };
    // "For me" is a courtesy. Only a possessive scopes the seller.
    const first =
      /^(?:(?:can|could|would) you )?(?:please )?(?:show(?: me)?|display|find|pull up|open|view) (?:(my|the|our) )?(?:(today|yesterday)['’]s )?(?:first|earliest|oldest) (?:sales? )?(?:receipt|bill|sale|transaction|invoice)(?: (?:of |from |for )?(today|yesterday))?(?: for me)?$/.exec(
        text
      );
    if (first && Boolean(first[2]) !== Boolean(first[3]))
      return {
        field: 'view',
        earliest: true,
        mine: first[1] === 'my',
        window: { calendar: true, day: days.get(first[2] || first[3]), locale: 'en' },
      };
    const datedView =
      /^(?:(?:can|could|would) you (?:please )?)?(?:show(?: me)?|display|pull up|bring up) (?:the )?(?:(?:full|complete) (?:details|breakdown) (?:of|for) (?:the )?)?(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|sale|bill|transaction|invoice)(?: with (?:all )?(?:(?:its|the) )?(?:details|(?:items|products|lines) and (?:totals?|amounts?)))? (?:from|we (?:rang up|processed|recorded)) (today|yesterday)(?:['’]s (?:last|latest|most recent|newest) (?:transaction|sale|receipt|bill|invoice))?$/.exec(
        text
      );
    if (datedView)
      return {
        field: 'view',
        window: { calendar: true, day: days.get(datedView[1]), locale: 'en' },
      };
    // A repeated reference can qualify the first with a calendar day.
    // Require a complete view operation, never a write or another filter.
    const restated =
      /^(.+?)\s*(?:[\u2014\u2013]|,)\s*(?:just |only )?(?:the )?(?:latest|last|most recent) one (?:that )?(?:came in|was recorded|was issued) (today|yesterday)$/.exec(
        text
      );
    if (restated && language.operation(restated[1]) === 'view')
      return {
        field: 'view',
        window: { calendar: true, day: days.get(restated[2]), locale: 'en' },
      };
    const tamilSale = /^(இன்று|நேற்று) (?:விற்பனையான|பதிவான) (.+)$/u.exec(text);
    if (tamilSale && language.operation(tamilSale[2]) === 'refund')
      return {
        field: 'return',
        window: { calendar: true, day: tamilSale[1] === 'இன்று' ? 0 : 1, locale: 'ta' },
      };
    // Only a second read referring to the same latest sale can supply
    // the missing day. Keep any other clause for clarification.
    const repeatedDay =
      /^(.+?)[?.!] (?:i )?(?:just )?(?:need|want) to see (?:the )?(?:full |complete )?(?:breakdown|details) (?:of|from) (today|yesterday)['’]s (?:latest|last|most recent) (?:transaction|sale|receipt|bill)$/u.exec(
        text
      );
    if (
      repeatedDay &&
      language.operation(repeatedDay[1]) === 'view' &&
      /(?:last|latest|most recent|newest) (?:sales? )?(?:bill|transaction|receipt|invoice) with /.test(
        repeatedDay[1]
      )
    )
      return {
        field: 'view',
        window: { calendar: true, day: days.get(repeatedDay[2]), locale: 'en' },
      };
    // Keep today's receipt scope even when the outlet hasn't traded yet.
    const spokenToday =
      /^(?:(?:arre|arey) bhai,? )?aaj (?:ke|ki|ka) ((?:latest|last|aakhri) .+)$/u.exec(text);
    if (spokenToday && language.operation(spokenToday[1]) === 'refund')
      return { field: 'return', window: { calendar: true, day: 0, locale: 'hi' } };
    if (
      /^(?:अरे (?:भई|भैया|भाई),? )?आज (?:का|की) सबसे (?:ताज़ा|ताजा|नया|नई) (?:सेल्स )?(?:रसीद|बिल) दिखा (?:दो|दे)(?: ना)?,? (?:सारी|पूरी) डिटेल्स के साथ।?$/u.test(
        text
      )
    )
      return { field: 'view', window: { calendar: true, day: 0, locale: 'hi' } };
    const hindiReturn = /^(?:अरे (?:भैया|भाई),? )?आज (?:के|का) (.+)$/u.exec(text);
    if (
      hindiReturn &&
      language.operation(hindiReturn[1]) === 'refund' &&
      /^(?:सबसे|आखिरी|अंतिम) /u.test(hindiReturn[1])
    )
      return { field: 'return', window: { calendar: true, day: 0, locale: 'hi' } };
    const hindiDay = /^(?:आज की तारीख में|आज का|आज की) (.+)$/u.exec(text);
    if (
      hindiDay &&
      language.operation(hindiDay[1]) === 'editor' &&
      /(?:बिल|रसीद|इनवॉइस)/u.test(hindiDay[1])
    )
      return { field: 'editor', window: { calendar: true, day: 0, locale: 'hi' } };
    const ownedDay =
      /\b(today|yesterday)['’]s (?=(?:last|latest|most recent|newest) (?:sales? )?(?:bill|receipt|sale|transaction|invoice)\b)/u.exec(
        text
      );
    if (ownedDay) {
      const action = text.replace(ownedDay[0], 'the ');
      const kind = language.operation(action);
      const field = { view: 'view', editor: 'editor', refund: 'return' }[kind];
      if (field)
        return { field, window: { calendar: true, day: days.get(ownedDay[1]), locale: 'en' } };
      return;
    }
    const whole = wholeReceiptDay(text);
    if (whole) return whole;
    // Bind an explicit provenance phrase to the receipt noun. A bare
    // "today" after a command may instead be a deadline for a refund.
    let date;
    for (const pattern of receiptDays) {
      date = pattern.exec(text);
      if (date) break;
    }
    if (!date) {
      // Aaj ke ... or ... aaj ke sale ka binds the day to the sale.
      // Keep ambiguous "kal" and instructions to process a refund today
      // out of this path. The entire remaining action must still match.
      const prefix = /^aaj (?:ki|ka|ke) /u;
      const suffix = / aaj (?:ki|ka|ke) (?:sale|bill|receipt|invoice) (?:ki|ka|ke)$/u;
      if (prefix.test(text) === suffix.test(text)) return;
      const kind = language.operation(text.replace(prefix, '').replace(suffix, ''));
      if (kind !== 'editor' && kind !== 'refund') return;
      return {
        field: kind === 'editor' ? 'editor' : 'return',
        window: { day: 0, calendar: true, locale: 'hi' },
      };
    }
    const action = text.replace(date[0], date[1]);
    if (receiptDays.some((pattern) => pattern.test(action))) return;
    const kind = language.operation(action);
    if (kind !== 'editor' && kind !== 'refund') return;
    const locale = ['hoy', 'ayer'].includes(date[2])
      ? 'es'
      : ['hoje', 'ontem'].includes(date[2])
        ? 'pt'
        : ['heute', 'gestern'].includes(date[2])
          ? 'de'
          : ['today', 'yesterday'].includes(date[2])
            ? 'en'
            : 'fr';
    // "Recibo" is shared by Portuguese and Spanish. A mismatched day
    // qualifier needs clarification before considering any selection.
    if (locale === 'es' && /\b(?:faça|uma|um|devolução|estorno|todos os|do último)\b/u.test(text))
      return;
    if (locale === 'pt' && /\b(?:haz|una|un|devolución|todos los|del último)\b/u.test(text)) return;
    const window = { day: days.get(date[2]), calendar: true, locale };
    // A calendar-qualified reference alone cannot select any goods.
    return { field: kind === 'editor' ? 'editor' : 'return', window };
  }
  const body = text
    .replace(
      /^(?:kurz mal was:|mira|desculpe(?: o movimento aqui)?(?:,? mas)?|por favor|please),? /u,
      ''
    )
    .replace(/,? (?:please|por favor)$/u, '');
  let day = days.get(body.split(' ').at(-1));
  const request = day === undefined ? body : body.slice(0, body.lastIndexOf(' '));
  // Only consume a second clause when it requests receipt details. A
  // processing deadline is not a filter on the original sale date.
  const details =
    /,? and (?:pull up|show(?: me)?|display|open) (?:its |the )?details(?:,? please)?$/;
  const processing =
    /(?:,? please)?[.?!] (?:it|the refund) (?:needs to|must|should) be (?:processed|issued|completed)$/;
  const match = span.exec(request);
  if (!match) return;
  // An unqualified single hour can also be a quantity or a date.
  if (match[3] && /^\d+$/.test(match[3])) return;
  let action;
  if (match.index === 0 && /^,? /.test(request.slice(match[0].length)))
    action = request.slice(match[0].length).replace(/^,? /, '');
  else if (
    match.index > 0 &&
    request[match.index - 1] === ' ' &&
    match.index + match[0].length === request.length
  )
    action = request.slice(0, match.index - 1).replace(/,$/, '');
  else if (
    match.index > 0 &&
    request[match.index - 1] === ' ' &&
    details.test(request.slice(match.index + match[0].length)) &&
    / (?:came in|came through|was recorded|was made) $/.test(request.slice(0, match.index))
  )
    action = request.slice(0, match.index - 1);
  else return;
  // Allow a single day next to the action, e.g. "last sale yesterday between ...".
  const words = action.split(' ');
  if (day === undefined && days.has(words.at(-1))) {
    day = days.get(words.pop());
    action = words.join(' ');
  } else if (day === undefined && days.has(words[0].replace(/,$/, ''))) {
    day = days.get(words.shift().replace(/,$/, ''));
    action = words.join(' ');
  }
  // Remove conversational framing only at the edges. Keep the full subject
  // so a customer, item or payment qualifier cannot silently disappear.
  action = action
    .replace(
      /^(?:hey[, ]+)?(?:just (?:had )?a quick (?:one|question)|just a sec(?:ond)?)[,:\u2014\u2013-] */,
      ''
    )
    .replace(/(?: real quick)?[?.,]+ (?:like,? )?the one (?:that )?came through$/, '');
  const deadline = processing.test(action);
  if (deadline) action = action.replace(processing, '');
  const kind = language.operation(action);
  const lookup =
    /^(?:(?:show(?: me)?|pull up|get|display) (?:the )?)?(?:last|latest|most recent) (?:sale|transaction|receipt|bill|invoice)(?: details)?$/.test(
      action
    );
  const spanishFull =
    /^(?:antes de que llegue (?:el cliente|la clienta), )?(?:necesito que (?:prepares|hagas|proceses)|prepara|haz|procesa) (?:(?:una|la) devolución (?:completa|total)|(?:un|el) reembolso (?:completo|total)) (?:de todo lo (?:que se compró|comprado) en |de )la (?:última venta|venta más reciente)(?:,? justo)?$/.test(
      action
    );
  const englishFull =
    /^(?:(?:can|could|would) you (?:please )?)?(?:start|prepare|process|issue) (?:a |the )?full (?:refund|return) (?:for (?:everything|all (?:the )?items) (?:on|from)|on|for) (?:the )?(?:last|latest|most recent) (?:receipt|bill|sale|transaction|invoice)$/.test(
      action
    );
  const full =
    spanishFull ||
    englishFull ||
    /^(?:refund (?:the )?(?:latest|last|most recent) (?:receipt|bill|sale|transaction) in full|(?:prepare |process )?(?:a )?full refund (?:on|for) (?:the )?(?:last|latest|most recent) (?:receipt|bill|sale|transaction))$/.test(
      action
    );
  // A definite article does not request the newest of multiple receipts.
  const viewRequest =
    /^(?:(?:can|could|would) you (?:please )?)?(?:show(?: me)?|check|find|display|pull up|get|open)(?: (?:the )?details (?:of|for))? (?:the|a|an) (?:(last|latest|most recent) )?(?:sale|receipt|bill|transaction|invoice)(?: info| details)?(?: (?:that )?(?:came in|came through|was (?:made|recorded)))?$/.exec(
      action
    );
  if (deadline && !full && kind !== 'refund') return;
  if (details.test(request) && !viewRequest) return;
  const findOne = !!viewRequest && !viewRequest[1];
  if (!lookup && !viewRequest && kind !== 'view' && kind !== 'editor' && kind !== 'refund' && !full)
    return;
  const period = match[0].endsWith(' de la mañana')
    ? 'a'
    : match[0].endsWith(' de la tarde')
      ? 'p'
      : undefined;
  const first = meridiem(match[1]),
    last = meridiem(match[2] || match[3]) || period;
  if (period && (meridiem(match[2]) || first)) return;
  const start = match[1] ? time(match[1], first || last) : '00:00',
    end = time(match[2] || match[3], last || first);
  const locale = /^avant | et /.test(match[0])
    ? 'fr'
    : /^zwischen /.test(match[0])
      ? 'de'
      : /^(?:antes das|das) | (?:e|às) /.test(match[0])
        ? 'pt'
        : /^(?:antes de las|entre las) | y /.test(match[0])
          ? 'es'
          : 'en';
  const window = { start, end, day, locale };
  if (deadline) window.confirmSaleTime = true;
  if (findOne) window.findOne = true;
  const unclear = (value) => /^(?:[1-9]|1[01])(?::|$)/.test(value);
  if (locale === 'en' && !first && !last && unclear(match[1]) && unclear(match[2]))
    window.ambiguous = true;
  if (kind === 'editor') return { field: 'editor', window };
  return lookup || viewRequest || kind === 'view'
    ? { field: 'view', window }
    : { field: 'return', selectAll: true, window };
}

const halfReply = /^(?:(today|yesterday) )?(am|pm|morning|afternoon)$/;
function reply(question, previous) {
  if (choice.test(question.trim())) {
    const pending = previous?.pending_dated_return;
    const option = pending?.options?.find((o) => o.label === question.trim());
    if (previous?.intent !== 'receipt_help' || !option || !/^[a-f0-9]{24}$/i.test(option.id))
      return { field: 'return', staleChoice: true };
    const { day, locale, outlet, zone, date } = pending;
    return {
      field: 'return',
      id: option.id,
      window: {
        calendar: true,
        day,
        locale,
        outlet,
        zone,
        chosenDate: date,
        chosenNumber: option.number,
      },
    };
  }
  const pending = previous?.pending_receipt_window;
  if (previous?.intent !== 'receipt_help' || !pending) return;
  const { field, ...bounds } = pending;
  const text = normalize(question);
  if (bounds.confirmSaleTime) {
    if (field !== 'return' || text !== 'sale time') return;
    delete bounds.confirmSaleTime;
    return { field, selectAll: true, window: bounds };
  }
  const half = halfReply.exec(text);
  if (half && !bounds.ambiguous) return;
  const day = days.get(half ? half[1] : text);
  if (day === undefined && !half) return;
  if (day !== undefined) bounds.day = day;
  if (half) {
    const period = ['morning', 'am'].includes(half[2]) ? 'a' : 'p';
    bounds.start = time(bounds.start, period);
    bounds.end = time(bounds.end, period);
    delete bounds.ambiguous;
  }
  if (field === 'view' || field === 'editor') return { field, window: bounds };
  if (field === 'return') return { field, selectAll: true, window: bounds };
}

async function constrain(req, db, filter, window, remember, field = 'return', reportZone) {
  const { start, end, day, locale } = window;
  const valid = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  const calendar =
    window.calendar === true &&
    (field === 'editor' || field === 'return' || field === 'view') &&
    (day === 0 || day === 1) &&
    start === undefined &&
    end === undefined;
  if (!calendar && (!valid(start) || !valid(end) || start >= end))
    return {
      answer:
        'Choose a start time before the end time on the same day, or enter the receipt number.',
    };
  const branch = await db
    .collection('branches')
    .findOne({ _id: filter.branch_id, license: filter.license }, { projection: { time_zone: 1 } });
  // A read-only lookup can use the same clock as Sales History. Never
  // apply a dashboard default to a return or an edit.
  const zone = branch?.time_zone || req.tenantContext.timeZone || (field === 'view' && reportZone);
  if (!zone || !moment.tz.zone(zone))
    return {
      answer: 'The outlet time zone is unavailable. Enter the receipt number to identify the sale.',
    };
  const outlet = String(filter.branch_id);
  if (window.outlet && (window.outlet !== outlet || window.zone !== zone))
    return {
      answer: 'The outlet or time zone changed. Please specify the receipt and time again.',
    };
  const pending = {
    field,
    start,
    end,
    locale,
    outlet,
    zone,
    ...(window.findOne ? { findOne: true } : {}),
  };
  if (window.confirmSaleTime) {
    const answer =
      'I can’t schedule refunds. Nothing has been refunded. Is this when the original sale happened?';
    if (!remember) return { answer: answer + ' Include the receipt number to review a return.' };
    return {
      answer,
      suggestions: ['Sale time'],
      pending_receipt_window: {
        ...pending,
        day,
        confirmSaleTime: true,
        ...(window.ambiguous ? { ambiguous: true } : {}),
      },
    };
  }
  if (window.ambiguous) {
    if (!remember)
      return {
        answer:
          'Include the day and use 24-hour times in the full request, for example 02:15 for morning or 14:15 for afternoon.',
      };
    const known = day === 0 || day === 1;
    return {
      answer:
        'Was ' +
        start +
        ' - ' +
        end +
        ' AM or PM in ' +
        zone +
        '?' +
        (known ? '' : ' Include today or yesterday.'),
      suggestions: known ? ['AM', 'PM'] : ['Today AM', 'Today PM', 'Yesterday AM', 'Yesterday PM'],
      pending_receipt_window: { ...pending, ambiguous: true, day },
    };
  }
  if (day !== 0 && day !== 1) {
    if (!remember) {
      if (field === 'editor')
        return {
          answer:
            'Chat history is off. Include today or yesterday in the full edit request, or give the receipt number.',
        };
      if (window.findOne)
        return {
          answer:
            'Chat history is off. Include today or yesterday in the original receipt request.',
        };
      const instructions =
        field === 'view'
          ? {
              es:
                'El historial está desactivado. Ejemplo - Muestra el último recibo entre las ' +
                start +
                ' y ' +
                end +
                ' ayer.',
              pt: 'O histórico está desativado. Inclua hoje ou ontem no fim do pedido completo.',
              fr: 'L’historique est désactivé. Ajoutez aujourd’hui ou hier à la fin de votre demande.',
              de: 'Der Chatverlauf ist ausgeschaltet. Ergänze heute oder gestern am Ende deiner Anfrage.',
              en:
                'Chat history is off. Example - Show the latest receipt between ' +
                start +
                ' and ' +
                end +
                ' yesterday.',
            }
          : {
              es:
                'El historial está desactivado. Incluye hoy o ayer al final de la solicitud completa. Ejemplo - Entre las ' +
                start +
                ' y ' +
                end +
                ', haz la devolución completa de todos los artículos del último comprobante ayer.',
              pt:
                'O histórico está desativado. Inclua hoje ou ontem no fim do pedido completo. Exemplo - Faça o estorno completo de todos os itens da venda mais recente das ' +
                start +
                ' às ' +
                end +
                ' ontem.',
              en:
                'Chat history is off. Include today or yesterday at the end of the full request. Example - Refund the latest receipt in full between ' +
                start +
                ' and ' +
                end +
                ' yesterday.',
            };
      return { answer: instructions[locale] || instructions.en };
    }
    const prompt = {
      fr:
        'Quel jour dois-je consulter entre ' +
        start +
        ' et ' +
        end +
        ' (' +
        zone +
        ') ? Aujourd’hui ou hier ?',
      de:
        'Für welchen Tag soll ich zwischen ' +
        start +
        ' und ' +
        end +
        ' Uhr (' +
        zone +
        ') suchen? Heute oder gestern?',
      es:
        '¿Qué día busco desde las ' +
        start +
        ' hasta antes de las ' +
        end +
        ' (' +
        zone +
        ')? Responde hoy o ayer.',
      pt:
        'Qual dia devo consultar das ' +
        start +
        ' até antes das ' +
        end +
        ' (' +
        zone +
        ')? Responda hoje ou ontem.',
      en:
        'Which day should I check from ' +
        start +
        ' up to (excluding) ' +
        end +
        ' in ' +
        zone +
        '? Reply today or yesterday.',
    };
    const choices = {
      fr: ['Aujourd’hui', 'Hier'],
      de: ['Heute', 'Gestern'],
      es: ['Hoy', 'Ayer'],
      pt: ['Hoje', 'Ontem'],
      en: ['Today', 'Yesterday'],
    };
    return {
      answer: prompt[locale] || prompt.en,
      suggestions: choices[locale] || choices.en,
      pending_receipt_window: pending,
    };
  }
  const date = moment.tz(zone).subtract(day, 'days').startOf('day');
  const dayFilter = {
    date: {
      $gte: date.toDate(),
      $lt: date.clone().add(1, 'day').startOf('day').toDate(),
      $lte: new Date(),
    },
  };
  if (calendar) {
    filter.$and.push(dayFilter);
    const localDate = date.format('YYYY-MM-DD');
    if (window.chosenDate && window.chosenDate !== localDate)
      return {
        answer: 'The outlet day changed. Please choose the receipt again in Sales History.',
      };
    const label = localDate + ' (' + zone + ')';
    if (field === 'view') {
      const end_date = new Date(Math.min(+dayFilter.date.$lte, +dayFilter.date.$lt - 1));
      if (window.asOf) {
        const through = 'Through ' + label;
        return {
          label: through,
          range: { start_date: null, end_date, period: 'custom', label: through },
        };
      }
      const start_date = dayFilter.date.$gte;
      return { label, range: { start_date, end_date, period: 'custom', label } };
    }
    return { label, calendarDay: day, date: localDate, outlet, zone };
  }
  const label = date.format('YYYY-MM-DD') + ' · ' + start + ' - ' + end + ' (' + zone + ')';
  if (field === 'view') {
    // The sales report accepts inclusive instants. Only convert wall times
    // when the outlet day has a single UTC offset and no skipped hour.
    if (date.clone().add(1, 'day').startOf('day').diff(date, 'minutes') !== 1440)
      return { answer: 'The outlet clock changes on this day. Please provide the receipt number.' };
    const instant = (t) =>
      date
        .clone()
        .hour(Number(t.slice(0, 2)))
        .minute(Number(t.slice(3)));
    const start_date = instant(start).toDate();
    const end_date = new Date(Math.min(Date.now(), +instant(end) - 1));
    if (start_date > end_date)
      return { answer: 'This time range has not started yet at the outlet.' };
    return { label, range: { start_date, end_date, period: 'custom', label } };
  }
  // Intersect the staff session with the outlet day. Local wall time also
  // handles both occurrences of a repeated hour when daylight saving ends.
  const local = { $dateToString: { date: '$date', timezone: zone, format: '%H:%M' } };
  filter.$and.push(dayFilter, {
    $expr: { $and: [{ $gte: [local, start] }, { $lt: [local, end] }] },
  });
  return { label };
}

module.exports = {
  parse,
  reply,
  constrain,
  isReply: (question) =>
    choice.test(question.trim()) ||
    normalize(question) === 'sale time' ||
    days.has(normalize(question)) ||
    halfReply.test(normalize(question)),
};
