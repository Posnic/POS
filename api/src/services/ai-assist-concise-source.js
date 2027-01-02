'use strict';

const { rank } = require('./ask-posnic-retrieval');

// Never shorten an instruction by cutting it mid-rule. A long approved
// reply can introduce a topic or name a menu, but the reader must retain
// the complete published text, including conditions at the end.
function hostedReply(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const plain = (line) =>
    !/[|<>]|https?:\/\/|\]\(|^\s*#|^Relevant passages from the approved sources/i.test(line);
  const compact = lines.join('\n');
  if (lines.length <= 3 && compact.length <= 210 && lines.every(plain)) return { answer: compact };
  const intro = lines[0] || '';
  const overview =
    /^Menu: \S/i.test(intro) ||
    /^(?:a|an|the) [\p{L}\p{N} -]{1,60} (?:is|lists|contains|shows|displays|describes) [^.!?]+[.]$/iu.test(
      intro
    );
  const answer = [];
  if (
    overview &&
    plain(intro) &&
    intro.length <= 120 &&
    !/\b(?:must|should|may|can|cannot|if|unless|only|except|allowed|permitted|requires?)\b/i.test(
      intro
    )
  )
    answer.push(intro);
  const limits = lines.filter((line) =>
    /^(?:only |never |do not |don't |requires? |restricted to )/i.test(line)
  );
  if (
    answer.length === 1 &&
    limits.length === 1 &&
    limits[0] === lines.at(-1) &&
    !/\b(?:unless|except(?:ions?)?|however|instead|otherwise|but|if|depending)\b/i.test(text) &&
    plain(limits[0]) &&
    /[.!]$/.test(limits[0]) &&
    limits[0].length + answer.join('').length <= 138
  )
    answer.push(limits[0]);
  if (answer.length < 2) answer.push('Open the reference for full details.');
  return { answer: answer.join('\n'), reference_text: text };
}

// Shop references must be reloaded against their current published version.
function approvedReply(text) {
  return hostedReply(text).answer;
}

// Retrieval ranks chunks for evidence. A chunk can begin or end mid-rule,
// so only quote a complete short paragraph that answers the question alone.
function conciseSource(question, matches) {
  const first = matches[0];
  if (!first) return null;
  if (first.exact || first.manual) return { answer: approvedReply(first.text), match: first };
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
module.exports = { conciseSource, approvedReply, hostedReply };
