'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const coverage = require('./scenario-coverage.cjs');

test('opening requests collapse punctuation, case, amounts and synthetic identifiers across tests', () => {
  const c = coverage();
  for (const [i, question] of [
    'How much for 2 mugs?',
    'HOW MUCH for 5 MUGS!',
    'How much for 3 mugs 6b352e3701b5d29d564c01f8',
    'How much for 1 mugs 11111111-1111-1111-1111-111111111111',
  ].entries())
    c.record(
      'workflow ' + i,
      { question },
      { intent: 'price', answer: 'Private fixture answer' },
      200
    );
  const s = c.summary();
  assert.equal(s.requests, 4);
  assert.equal(s.distinctFirst, 1);
  assert.equal(s.distinctSubstantiveFirst, 1);
  assert.equal(s.workflowTitles, 4);
  assert.deepEqual(s.distinctWithinIntent, { price: 1 });
  assert.doesNotMatch(JSON.stringify(s), /mugs|fixture|11111111|6b352e37|workflow /i);
});

test('follow-ups, help, short questions and denied requests stay out of the substantive total', () => {
  const c = coverage();
  const prompt = { question: 'How much did I sell?' };
  const reply = { intent: 'sales', answer: 'Sales for today' };
  for (const field of ['conversation_id', 'cart_review', 'checkout_draft'])
    c.record('sales', { ...prompt, [field]: 'synthetic' }, reply, 200);
  c.record('sales', prompt, reply, 403);
  c.record('sales', prompt, { ...reply, mode: 'clarification' }, 200);
  c.record('sales', prompt, { ...reply, intent: 'help' }, 200);
  c.record('sales', prompt, { ...reply, answer: 'You do not have permission' }, 200);
  c.record('sales', { question: 'Today' }, reply, 200);
  assert.equal(c.summary().followups, 3);
  assert.equal(c.summary().distinctFollowups, 1);
  assert.equal(c.summary().distinctSubstantiveFirst, 0);
  c.record('sales', { question: 'आज कितनी बिक्री हुई?' }, reply, 200);
  assert.equal(c.summary().distinctSubstantiveFirst, 1);
});
