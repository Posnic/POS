'use strict';

// Vary the introductory wording only. Keep quantities, qualifiers, roles,
// negation and the order of every word describing the operation.
function proceduralTitles(question) {
  const match = question.trim().match(/^(?:how (?:do|can) (?:i|we)|how to)\s+(.+?)[?!.]*$/i);
  if (!match) return [];
  return ['How do I', 'How can I', 'How do we', 'How can we', 'How to'].map(
    (prefix) => prefix + ' ' + match[1]
  );
}

module.exports = { proceduralTitles };
