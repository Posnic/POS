'use strict';

// Opt-in counts for the synthetic workflow suite. No request text, reply text,
// conversation IDs, customer records or credentials are written to disk.
const { createHash } = require('node:crypto');
const fingerprint = (value) => createHash('sha256').update(value).digest('hex');

function normalize(question) {
  return question
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\b[a-f0-9]{24}\b|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g, ' ')
    .replace(/[^\p{L}\p{M}]+/gu, ' ')
    .trim();
}

function coverage() {
  const first = new Set(),
    follow = new Set(),
    substantive = new Set();
  const cases = new Set(),
    intents = new Map();
  let requests = 0,
    followups = 0,
    answered = 0,
    generic = 0;
  function record(title, body, response, status) {
    if (typeof body?.question !== 'string' || !body.question.trim()) return;
    requests++;
    const normalized = normalize(body.question);
    const key = fingerprint(normalized);
    if (body.conversation_id || body.cart_review || body.checkout_draft) {
      followups++;
      if (normalized) follow.add(key);
      return;
    }
    if (!normalized) return;
    first.add(key);
    if (status !== 200 || typeof response?.answer !== 'string' || !response.answer.trim()) return;
    answered++;
    if (
      !response.intent ||
      ['unknown', 'help'].includes(response.intent) ||
      response.mode === 'clarification' ||
      /Which POS task or screen|Relevant passages from|do not have permission|ask your (?:shop )?(?:manager|admin)/i.test(
        response.answer
      )
    ) {
      generic++;
      return;
    }
    if (normalized.split(' ').length < 3) return;
    cases.add(fingerprint(title));
    substantive.add(key);
    const intent = /^[a-z_]{1,64}$/.test(response.intent) ? response.intent : 'other';
    if (!intents.has(intent)) intents.set(intent, new Set());
    intents.get(intent).add(key);
  }
  function summary() {
    return {
      requests,
      followups,
      firstRequests: requests - followups,
      distinctFirst: first.size,
      distinctFollowups: follow.size,
      answeredFirst: answered,
      helpOrClarification: generic,
      distinctSubstantiveFirst: substantive.size,
      workflowTitles: cases.size,
      distinctWithinIntent: Object.fromEntries(
        [...intents]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([intent, keys]) => [intent, keys.size])
      ),
    };
  }
  return { record, summary };
}
module.exports = coverage;
