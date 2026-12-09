'use strict';

function topic(question) {
  return String(question)
    .trim()
    .replace(/^how\s+(?:does|do)\s+(.+?)\s+work[?.!\s]*$/i, '$1')
    .replace(/[?.!]+$/, '');
}

function procedure(source) {
  if (typeof source?.content !== 'string') return '';
  const [menu, ...sections] = source.content.split(/\n\s*\n/);
  if (!menu.startsWith('Menu: ') || !sections.length) return '';
  const words = (value) =>
    String(value)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [];
  const title = new Set(words(source.title));
  const score = (section) =>
    words(section.split('\n', 1)[0]).filter((word) => title.has(word)).length;
  const best = sections.reduce((a, b) => (score(b) > score(a) ? b : a));
  return menu + '\n\n' + best;
}

module.exports = { topic, procedure };
