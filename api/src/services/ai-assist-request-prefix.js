'use strict';

// Remove only a closed set of conversational lead-ins from normalized
// text. Do not skip arbitrary clauses, negations, names or conditions.
// Callers must still validate the entire remaining request.
function strip(text) {
  return text
    .replace(/^(?:hey(?: there)?|hi|hello)[, ]+/u,'')
    .replace(/^just so (?:we(?:['’]re| are)|i(?:['’]m| am)) (?:clear|straight)[, :–—-]+/u,'')
    .replace(/^(?:(?:i|we)(?:['’]ll| will)? )?(?:just )?need (?:you|ya) to /u,'');
}
module.exports={strip};
