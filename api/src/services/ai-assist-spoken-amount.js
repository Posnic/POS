'use strict';

const smallNumbers =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' '
  );
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

// One complete English number group. The report grammar limits hundreds
// independently from the cash grammar. Work on a copy of the caller's words.
function spokenGroup(tokens, maxHundreds = 9) {
  const words = tokens.slice();
  let hundreds = 0;
  if (words[1] === 'hundred') {
    const leading = words[0] === 'a' ? 1 : smallNumbers.indexOf(words[0]);
    if (leading < 1 || leading > maxHundreds) return NaN;
    hundreds = leading * 100;
    words.splice(0, 2);
    if (!words.length) return hundreds;
    if (words[0] === 'and') words.shift();
  }
  const first = words[0];
  if (words.length === 1) {
    if (first === 'a' && !hundreds) return 1;
    const small = smallNumbers.indexOf(first);
    if (small > 0) return hundreds + small;
  }
  const decade = tens.indexOf(first);
  if (decade < 0 || words.length > 2) return NaN;
  const ones = words.length === 2 ? smallNumbers.indexOf(words[1]) : 0;
  if (ones < 0 || ones > 9 || (words.length === 2 && !ones)) return NaN;
  return hundreds + (decade + 2) * 10 + ones;
}

function wholeAmount(text) {
  if (/^\d+$/.test(text)) return text;
  if (!/^[a-z]+(?:[ -][a-z]+)*$/.test(text) || text === 'a') return;
  const words = text.split(/[ -]/);
  // Read scales in descending order. Each group must fit below the
  // previous scale, so "one lakh one hundred thousand" is ambiguous.
  let total = 0;
  let ceiling = Infinity;
  for (const [name, multiplier] of [
    [/^crores?$/, 10000000],
    [/^la(?:kh|c)s?$/, 100000],
    [/^thousand$/, 1000],
  ]) {
    const index = words.findIndex((word) => name.test(word));
    if (index < 0) continue;
    const group = spokenGroup(words.slice(0, index));
    const value = group * multiplier;
    if (!Number.isInteger(value) || value >= ceiling) return;
    total += value;
    ceiling = multiplier;
    words.splice(0, index + 1);
    if (!words.length) return String(total);
    if (words[0] === 'and') words.shift();
  }
  if (words.length === 1 && words[0] === 'a') return;
  const units = spokenGroup(words);
  if (Number.isInteger(units)) return String(total + units);
}

// Only an explicit rupee unit permits a paise component. Preserve decimal
// text for the outlet's existing currency and precision checks.
function spokenAmount(raw) {
  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  const parts = text.split(/ rupees?\b/);
  if (parts.length > 2) return;
  const amount = wholeAmount(parts[0]);
  if (!amount) return;
  if (!parts[1]) return { amount, rupees: parts.length === 2 };
  const coins = /^ (?:and )?(.+) pais(?:a|e)$/.exec(parts[1]);
  if (!coins) return;
  const minor = wholeAmount(coins[1]);
  if (!minor || minor.length > 2) return;
  return { amount: amount + '.' + minor.padStart(2, '0'), rupees: true };
}

module.exports = { spokenGroup, spokenAmount };
