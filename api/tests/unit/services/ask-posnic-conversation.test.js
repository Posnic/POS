'use strict';

const conversation = require('../../../src/services/ask-posnic-conversation');
const assistant = require('../../../src/services/ask-posnic.service');

const repeatReport={intent:'customer_segments',period:'last_month',scope:{from:'2026-04-01',to:'2026-04-30',branch_id:'branch',timezone:'Asia/Kolkata'}};
test.each([
  ['Who bought on different days?', 'separate'],
  ['Same-day buyers only', 'same'],
  ['List all repeat customers', 'all'],
])('customer drill-down %s requires a qualifying report', (q,group)=>{
  expect(conversation.needsContext(q)).toBe(true);
  expect(conversation.resolve(q,repeatReport)).toMatchObject({
    intent:group==='separate'?'returning_customers':'repeat_buyers',
    period:'last_month',repeatGroup:group,repeatScope:repeatReport.scope
  });
  for(const previous of [undefined,{...repeatReport,intent:'profit'},{...repeatReport,scope:{}}])
    expect(conversation.resolve(q,previous).repeatGroup).toBeUndefined();
});
test.each(['Delete those who came back on separate days','Send a reminder to same day buyers','Show buyers from another outlet on different days','Same day only with cash'])('a customer filter must not swallow extra instructions in %s',q=>{
  expect(conversation.resolve(q,repeatReport).repeatGroup).toBeUndefined();
});
test.each([
  ['What about yesterday?', 'yesterday'],
  ['And last month', 'last_month'],
  ['This week', 'week'],
  ['How about last year?', 'last_year'],
])('a report follow-up %s preserves the subject and changes the period', (question, period) => {
  expect(conversation.needsContext(question)).toBe(true);
  expect(conversation.resolve(question, { intent: 'profit' })).toEqual({
    intent: 'profit',
    period,
  });
});

test.each([null, { intent: 'sale_checkout_action' }, { intent: 'help' }])(
  'does not infer a report or repeat a write from %p',
  (previous) => {
    const result = conversation.resolve('What about yesterday?', previous);
    expect(result.intent).toBeUndefined();
    expect(result.clarification).toContain('Which report');
  }
);

test.each(['low_stock', 'receivables'])(
  'never falsely applies historical dates to %s',
  (intent) => {
    expect(conversation.resolve('Yesterday', { intent }).clarification).toContain(
      'current position'
    );
  }
);

test('a request to improve a source answer asks for a specific missing detail', () => {
  const response = conversation.resolve('Explain better', { intent: 'help', answer: 'old answer' });
  expect(response.clarification).toContain('Which step is unclear');
  expect(response.clarification).not.toContain('old answer');
});

test('greetings and missing product guidance get different, usable next steps', () => {
  expect(conversation.fallback('hello').answer).toContain('Hello!');
  expect(conversation.fallback('inventory by supplier').suggestions).toContain('Show low stock');
  expect(conversation.fallback('terminal broken', 'unsupported').answer).toContain('screen');
});

test.each([
  ['How much did we sell yesterday?', 'sales'],
  ['How much profit this month?', 'profit'],
  ['How do I create a sale?', 'unknown'],
  ['Delete all sales', 'unknown'],
  ['Can you refund this sale?', 'unknown'],
  ['Create a sale with 2 Coke', 'sale_checkout_action'],
])('routes %s to %s', (question, intent) => {
  expect(assistant.intentFrom(question)).toBe(intent);
});

test.each(['Sirf aaj ka cash', 'आज का और कल का', 'Solo hoy para Ana', 'Just today and yesterday',
  'இன்று மட்டும் டீ', 'Only today except Tea', 'Just today at the other outlet', 'Sirf kal ka'])(
  'date clarification keeps additional qualifiers and ambiguous dates unresolved in %s', question => {
    const pending = {intent:'clarification', pending_calendar:'unsold'};
    expect(conversation.resolve(question, pending).intent).not.toBe('no_sale_items');
  }
);

test.each([
  ['sirf beete kal ka','yesterday'], ['बस बीते कल का','yesterday'],
  ['Solo ayer','yesterday'], ['Nur gestern','yesterday'], ['நேற்று மட்டும்','yesterday'],
  ['கடந்த வாரம் மட்டும்','last_week'], ['Just last week, please','last_week'],
])('conversation retains the unsold report for %s', (question, period) => {
  expect(conversation.needsContext(question)).toBe(true);
  expect(conversation.resolve(question, {intent:'clarification', pending_calendar:'unsold'}))
    .toMatchObject({intent:'no_sale_items', period});
});
