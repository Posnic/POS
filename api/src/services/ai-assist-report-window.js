'use strict';

const { calendarOnly, rollingWindows } = require('./ai-assist-largest-bill');

function splitWindow(question, subject = 'stock') {
  const cleaned = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  // Normalize only a complete pair of dates. Keep other uses of "and"
  // intact, particularly joint customer names.
  const between = / between (.+) and (.+)$/i.exec(cleaned);
  if (between && calendarOnly.test(between[1] + ' to ' + between[2]))
    return { text: cleaned.slice(0, between.index), when: between[1] + ' to ' + between[2] };
  // A trailing calendar clause can follow a multi-word name. Only
  // detach a complete date or rolling period recognized by the report parser.
  for (const marker of cleaned.matchAll(/ (?:on|from|during|in|over|for) (?:the )?/gi)) {
    const when = cleaned.slice(marker.index + marker[0].length);
    const text = cleaned.slice(0, marker.index);
    // The first "for" can introduce an item whose name resembles a date.
    if (
      subject === 'stock' &&
      /^ for /i.test(marker[0]) &&
      /\b(?:transfers?|movements?|history|ledger)$/i.test(text)
    )
      continue;
    if (calendarOnly.test(when))
      return { text, when: /^ from /i.test(marker[0]) ? 'from ' + when : when };
    if (/^(?:last|past|previous) /i.test(when) && rollingWindows(when)[0]?.[0] === when)
      return { text, when };
  }
  const suffix =
    /(?:^| )(today|yesterday|(?:this|last|previous) (?:week|month|year)|all time|(?:past|last|previous) \d+ (?:days?|weeks?)|\d{4}-\d{2}-\d{2}(?: to \d{4}-\d{2}-\d{2})?)$/i.exec(
      cleaned
    );
  return { text: suffix ? cleaned.slice(0, suffix.index) : cleaned, when: suffix?.[1] };
}

// Resolve a trailing report date separately from the customer identity.
// Use the same grammar for the initial request and a reply to “Which customer?”.
function splitCustomerWindow(text) {
  const { text: stem, when } = splitWindow(text, 'customer');
  if (!when) return { stem: text };
  return {
    stem: stem.replace(/\s+(?:for|during|in|on|over)(?: the)?$/i, ''),
    window: /^all time$/i.test(when) ? 'all time' : when,
  };
}

module.exports = { splitWindow, splitCustomerWindow };
