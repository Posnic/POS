'use strict';

const verifyInference = require('./verify-inference.cjs');

// The signed-in app can answer locally even when the planner trial used a model.
// Count questions, not provider calls. Do not infer correctness from either.
module.exports = function appCoverage(questions, model) {
  if (!Array.isArray(questions) || !questions.length || typeof model !== 'string' || !model.trim())
    throw Error('Missing signed-in trial inputs');
  const ids = new Set();
  const prompts = new Set();
  for (const { id, question } of questions) {
    const key =
      typeof question === 'string' &&
      question
        .toLowerCase()
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]/gu, '');
    if (!/^B\d{3}$/.test(id) || !key || ids.has(id) || prompts.has(key))
      throw Error('Duplicate or invalid signed-in trial question');
    ids.add(id);
    prompts.add(key);
  }
  const counts = { questions: ids.size, liveResponses: 0, localResponses: 0, incomplete: 0 };
  return {
    record(response) {
      if (!ids.has(response.id)) throw Error('Repeated or unexpected signed-in trial result');
      verifyInference(response);
      if (response.calls.some((call) => call.model !== model))
        throw Error('Unexpected provider model for ' + response.id);
      ids.delete(response.id);
      if (
        response.status !== 200 ||
        typeof response.reply?.answer !== 'string' ||
        !response.reply.answer.trim()
      )
        counts.incomplete++;
      else if (response.calls.length) counts.liveResponses++;
      else counts.localResponses++;
    },
    summary() {
      if (ids.size) throw Error('Missing signed-in trial results');
      return { ...counts };
    },
  };
};
