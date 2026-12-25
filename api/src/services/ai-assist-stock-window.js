'use strict';

const moment = require('moment-timezone');

function minutes(input) {
  const m = /^(\d{1,2})(?::([0-5]\d))?(?:\s*([ap])\.?m\.?)?$/.exec(input);
  if (!m || (m[3] ? +m[1] < 1 || +m[1] > 12 : !m[2] || +m[1] > 23)) return null;
  const hour = m[3] ? (+m[1] % 12) + (m[3] === 'p' ? 12 : 0) : +m[1];
  return hour * 60 + Number(m[2] || 0);
}

// A trailing unit may qualify both clocks ("8 and 10 am", "10 und 14 Uhr").
// Never infer a meridiem across noon or roll an end time into the next day.
function bounds(parts) {
  if (parts.length !== 2) return;
  const [left, right] = parts;
  const unit = /(\s*[ap]\.?m\.?| uhr| horas?)$/u.exec(right)?.[1];
  const normalize = (value) =>
    value
      .replace(/^(\d{1,2})h(\d{2})?$/, (_, h, m) => h + ':' + (m || '00'))
      .replace(/^(\d{1,2})(?::(\d\d))? (?:uhr|horas?)$/, (_, h, m) => h + ':' + (m || '00'));
  const start = minutes(normalize(unit && /^\d{1,2}(?::\d\d)?$/.test(left) ? left + unit : left));
  const end = minutes(normalize(right));
  if (start !== null && end !== null && start < end) return { start, end };
}

// Consume the entire subject so extra product, staff or outlet filters never
// disappear while extracting a time. A missing clock is not midnight.
function parse(question) {
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/^(?:hey|hi)[, ]+/, '')
    .replace(/^just checking[, \u2014:-]+/, '');
  const spanishClock =
    /^¿?(?:qué|cuáles) (?:productos|artículos) en (?:stock|bodega) (?:no se vendieron|sin ventas|no se han vendido) (?:hoy )?desde (?:las? )?(\d{1,2}:\d{2})(?: de hoy)?$/u.exec(
      text
    );
  if (spanishClock) {
    const start = minutes(spanishClock[1]);
    return start === null
      ? { clarify: true, period: 'today' }
      : { start, end: undefined, period: 'today' };
  }
  const match = /^(.+?) (since|between|from) (.+)$/.exec(text);
  if (!match || !/\d|this morning|opening at/.test(match[3])) return;
  if (/^\d{4}-\d\d-\d\d\b/.test(match[3])) return;
  const days = text.match(/\b(?:today|yesterday)\b/g) || [];

  const subject = match[1].replace(/ (?:today|yesterday)$/, '');
  if (
    !/^(?:(?:please )?(?:show|list|find)(?: me)? )?(?:all )?unsold (?:stock|products|items|skus)$/.test(
      subject
    ) &&
    !/^(?:(?:which|what|list|show) (?:in-stock |stocked )?(?:items|products|skus)(?: in stock)?|anything(?: still)?(?: sitting)? on (?:the )?shelves) (?:with |had |have had )?(?:no sales|zero sales|zero units sold|haven't sold|didn't sell|did not sell)$/.test(
      subject
    ) &&
    require('./ai-assist-report-language').inventoryIntent(subject + ' today') !== 'no_sale_items'
  )
    return;
  const unclear = { clarify: true, period: days[0] || 'today' };
  if (days.length > 1 || (days[0] === 'yesterday' && /\bnow$/.test(text))) return unclear;
  let interval = match[3]
    .replace(/ (?:today|yesterday)$/, '')
    .replace(/^(?:we opened|opening) at /, '');
  if (match[2] === 'since') interval = interval.replace(/ (?:until|to|till) now$/, '');
  const times = interval.split(match[2] === 'between' ? / and / : / (?:until|to|till) /);
  const clock =
    times.length === 1 && match[2] === 'since'
      ? { start: minutes(times[0]), end: undefined }
      : bounds(times);
  if (!clock || clock.start === null) return unclear;
  return { period: days[0] || 'today', ...clock };
}

// Resolve local wall times on the requested date. Reject missing or repeated
// times at DST transitions rather than silently selecting a different hour.
function resolve(window, day, zone, now = Date.now(), allowPartial = false) {
  const date = moment.tz(day.start_date, zone).format('YYYY-MM-DD');
  const offsets = new Set([
    moment.tz(day.start_date, zone).utcOffset(),
    moment.tz(day.end_date, zone).utcOffset(),
  ]);
  function instant(minute) {
    const wall = Date.parse(date + 'T00:00:00Z') + minute * 60000;
    const matches = [...offsets]
      .map((offset) => wall - offset * 60000)
      .filter((ms) => ms + moment.tz(ms, zone).utcOffset() * 60000 === wall);
    return matches.length === 1 ? matches[0] : NaN;
  }
  const start = instant(window.start);
  if (window.sameClock) {
    // Resolve yesterday's local clock independently of the length of either day.
    const local = moment.tz(now, zone);
    if (date !== local.clone().subtract(1, 'day').format('YYYY-MM-DD')) return;
    const until = instant(local.hours() * 60 + local.minutes()) + local.seconds() * 1000;
    if (!(start < until && until <= now)) return;
    return { start_date: new Date(start), end_date: new Date(until - 1) };
  }
  const end =
    window.end === undefined ? Math.min(+new Date(day.end_date), now) : instant(window.end) - 1;
  // Only a valid interval already underway can yield a partial report.
  // Keep the requested end for day follow-ups, but cap the actual query and export.
  if (
    allowPartial &&
    start <= now &&
    now < end &&
    moment.tz(now, zone).format('YYYY-MM-DD') === date
  )
    return { start_date: new Date(start), end_date: new Date(now), partial: true };
  if (!(start <= end && end <= now)) return;
  return { start_date: new Date(start), end_date: new Date(end) };
}

function label(range, zone, partial = false) {
  if (partial) {
    const start = moment.tz(range.start_date, zone).format('D MMM YYYY [from] HH:mm');
    const cutoff = moment.tz(range.end_date, zone).format('HH:mm:ss');
    return start + ' through ' + cutoff + ' (' + zone + ') · Partial results so far';
  }
  const until = +new Date(range.end_date) + 1;
  const clock = (ms) =>
    moment
      .tz(ms, zone)
      .format('HH:mm:ss.SSS')
      .replace(/\.000$/, '')
      .replace(/:00$/, '');
  const finish = moment.tz(until, zone).isSame(range.start_date, 'day')
    ? clock(until)
    : 'midnight next day';
  return (
    moment.tz(range.start_date, zone).format('D MMM YYYY') +
    ' from ' +
    clock(range.start_date) +
    ' until ' +
    finish +
    ' (exclusive, ' +
    zone +
    ')'
  );
}

function rangeReply(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/^(?:from|between|entre(?: las| as)?|de|das) /, '');
  if (!/^\d/.test(text)) return;
  return bounds(text.split(/ (?:to|and|until|y|et|e|à|às|a|-) /));
}

function reply(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/^(?:since|from|desde|depuis|à partir de|a partir das) /, '');
  const start = minutes(text);
  if (start !== null) return { period: 'today', start };
}

function morning(text) {
  // Opening is a local clock boundary when paired with "now". An
  // unqualified "since opening" may instead refer to the shop's lifetime.
  const shelf = text.replace(/^(?:hey[, ]+)?(?:just checking|quick question)[, \u2014:-]+/, '');
  const opening =
    / (?:between (?:opening|when we opened) and now|from (?:opening|when we opened) (?:to|until|till) now|since (?:opening|we opened) this morning)$/.exec(
      shelf
    );
  if (opening) {
    const subject = shelf.slice(0, opening.index);
    if (
      /^(?:what's|what is|anything) (?:still )?(?:sitting )?on (?:the )?(?:shelf|shelves) (?:that )?(?:didn't move|hasn't moved|didn't sell|hasn't sold|with no sales)(?: at all)?$/.test(
        subject
      ) ||
      /^(?:show|list|find) (?:me )?(?:all )?unsold (?:stock|items|products)$/.test(subject)
    )
      return { key: 'unsold', period: 'today', locale: 'en', morning: true, opening: true };
  }
  // Match only current-day opening requests. Neither the earliest sale
  // nor the first till session establishes the outlet's opening time.
  const spanish = shelf.replace(/^(?:oye|oiga|dime),? /, '').replace(/^¿/, '');
  const start =
    / desde (?:que (?:abrimos|abrió la tienda) hoy|la apertura de hoy|hoy al abrir)(?: hasta ahora)?$/.exec(
      spanish
    );
  if (start) {
    const subject = spanish.slice(0, start.index);
    const stock =
      /^(?:cuáles de los que tenemos|qué (?:artículos|productos)(?: que tenemos)?) (?:en (?:bodega|stock|existencias)|disponibles) /;
    const movement =
      /^no (?:han vendido ni una unidad|(?:han salido|se han vendido|se vendieron)(?: ni (?:uno|una unidad))?)$/;
    if (stock.test(subject) && movement.test(subject.replace(stock, '')))
      return { key: 'unsold', period: 'today', locale: 'es', morning: true, opening: true };
  }
  const languages = {
    es: /^(?:oye,? )?(?:entre lo que (?:aún )?tenemos en stock,? ¿?cuáles|¿?qué productos en stock) no (?:han vendido nada|se han vendido) desde esta mañana(?: hasta ahora)?$/,
    fr: /^(?:dites-moi,? )?(?:parmi les (?:produits|articles) en stock,? lesquels|quels (?:produits|articles) en stock) n'ont (?:pas eu de vente|eu aucune vente) depuis ce matin jusqu'à maintenant$/,
    pt: /^(?:ah,? )?(?:nesse movimento todo,? )?(?:me diz uma coisa[: ,]+)?quais (?:produtos|itens) (?:que temos )?em estoque não (?:saíram|venderam) (?:nem uma unidade|nada) desde (?:hoje de manhã|esta manhã)(?: até agora)?$/,
  };
  for (const [locale, pattern] of Object.entries(languages)) {
    if (pattern.test(text)) return { key: 'unsold', period: 'today', locale, morning: true };
  }
}
module.exports = { rangeReply, bounds, parse, resolve, label, reply, morning };
