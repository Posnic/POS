'use strict';

const moment = require('moment-timezone');
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const numbers = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

function parse(input) {
  const text = input
    .replace(/^(?:(?:uh|um|hey|please)[,\s\u2014]+)+/i, '')
    .replace(/^(?:can|could|would) (?:we|you) /i, '')
    .replace(/^do that thing[,\s\u2014]+wait[,\s\u2014]+no[,\s\u2014]+/i, '')
    .replace(
      /^(?:kya hum|hum) (.+) (?:offer|promotion) laga sakte hain\?\s*(\w+) se (?:shuru|start) karna hai$/i,
      'set up $1 starting $2'
    )
    .replace(/[?.,]\s*(?:yeah,\s*)?(?=starting )/i, ' ');
  const tamil =
    /^(?:அடுத்த )?(ஞாயிறு|திங்கள்?|செவ்வாய்|புதன்|வியாழன்|வெள்ளி|சனி)(?:கிழமை)?(?:ிலிருந்து|யிலிருந்து| முதல்)\s+['‘“"]?(\d+) வாங்கி (\d+) இலவசமாகப் பெறுங்கள்['’”"]? என்ற சலுகையை (எப்படி )?(?:செட் அப் செய்வது|உருவாக்கவும்)$/u.exec(
      text
    );
  if (tamil) {
    const weekday = ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'].indexOf(
      tamil[1].replace(/^திங்கள$/u, 'திங்கள்')
    );
    return {
      command: 'create buy ' + tamil[2] + ' get ' + tamil[3] + ' free',
      weekday,
      guide: !!tamil[4],
    };
  }
  const match =
    /^(.+?)\s+(?:starting|from|starting on)\s+(?:next\s+)?([a-z]+|\d{4}-\d{2}-\d{2})(?:\s+(?:through|until|to)\s+(\d{4}-\d{2}-\d{2}))?$/i.exec(
      text
    );
  if (!match) return null;
  const weekday = weekdays.indexOf(match[2].toLowerCase());
  if (weekday < 0 && !/^\d/.test(match[2])) return null;
  const command = match[1]
    .replace(/['‘“"](buy [a-z0-9]+ get [a-z0-9]+ free)['’”"]/i, '$1')
    .replace(/ deal$/i, ' offer')
    .replace(/\b(buy|get) ([a-z]+)\b/gi, (part, verb, word) => verb + ' ' + count(word));
  return { command, weekday, start: weekday < 0 ? match[2] : null, end: match[3] || null };
}

function nextDate(zone, weekday) {
  const today = moment.tz(zone);
  return today.add((weekday - today.day() + 7) % 7 || 7, 'days').format('YYYY-MM-DD');
}

function count(text) {
  const n = numbers.indexOf(text.toLowerCase());
  return n < 0 ? text : String(n);
}
module.exports = { parse, nextDate, count };
