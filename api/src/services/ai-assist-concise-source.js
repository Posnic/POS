'use strict';

const { rank, excerptAnswer } = require('./ask-posnic-retrieval');

// Retrieval ranks chunks for evidence. A chunk can begin or end mid-rule,
// so only quote a complete short paragraph that answers the question alone.
function conciseSource(question, matches) {
  const first = matches[0];
  if (!first) return null;
  if (first.exact || first.manual) return { answer: excerptAnswer(matches), match: first };
  const options = new Map();
  for (const match of matches) {
    const text = match.text;
    if (!text) continue;
    // Keep adjacent sentences together when the entire source fits.
    const whole =
      match.chunk === 0 &&
      (!match.context || match.context === text) &&
      text.trim().length <= 210 &&
      text.trim().split('\n').length <= 3;
    const parts = whole ? [text] : text.split(/\n\s*\n/);
    for (const [i, block] of parts.entries()) {
      const answer = block.trim();
      if (
        !answer ||
        answer.length > 210 ||
        answer.split('\n').length > 3 ||
        /[|<>]|https?:\/\/|\]\(|^\s*#/im.test(answer) ||
        !/[.!?。！？।]$/u.test(answer)
      )
        continue;
      if (
        (i === 0 && match.chunk !== 0) ||
        (i === parts.length - 1 &&
          (text.length >= 1200 || (match.context && !match.context.endsWith(text))))
      )
        continue;
      // Never trim off a separate condition or exception to shorten the reply.
      const rest = (match.context || text).replace(answer, '');
      if (
        /\b(?:only|unless|except|never|not|must|cannot|can't|don't|requires?|required|if|however|before|after|without|restrictions?|limits?|permission|approval|exceptions?|instead|otherwise|depends?|may|might|should)\b/i.test(
          rest
        )
      )
        continue;
      const [evidence] = rank([{ _id: 'paragraph', title: '', content: answer }], question, 1);
      if (evidence?.coverage !== 1) continue;
      if (!options.has(answer)) options.set(answer, match);
    }
  }
  if (options.size !== 1) return null;
  const [[answer, match]] = options;
  return { answer, match };
}
module.exports = { conciseSource };
