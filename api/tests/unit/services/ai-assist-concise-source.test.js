'use strict';

const { conciseSource } = require('../../../src/services/ai-assist-concise-source');
const question = 'What is a winter catalogue?';
const answer = 'A winter catalogue lists seasonal goods.';
const source = (text, extra = {}) => ({ text, chunk: 0, context: text, ...extra });
const brief = (...matches) => conciseSource(question, matches);

test('keeps a short source and its related permission intact', () => {
  const full = source(answer + '\n\nOnly managers can publish it.');
  expect(brief(full)).toEqual({ answer: full.text, match: full });
});
test('quotes the matching paragraph with the correct source even when it ranks second', () => {
  const m = source('Printing instructions. '.repeat(20) + '\n\n' + answer);
  expect(brief(source('Print a catalogue.'), m)).toEqual({ answer, match: m });
  expect(brief(m, source(answer))).toEqual({ answer, match: m });
});
test('never excerpts a clipped rule, conflicting instructions or an unrelated table', () => {
  expect(brief(source(answer, { chunk: 1 }))).toBeNull();
  expect(
    brief(source(answer, { context: answer + ' Additional requirements follow.' }))
  ).toBeNull();
  expect(brief(source(answer), source('A winter catalogue lists year-round goods.'))).toBeNull();
  expect(brief(source('Winter catalogue | Sales | Page 5.'))).toBeNull();
  expect(brief(source('Winter catalogue '.repeat(50) + '.'))).toBeNull();
  expect(
    brief(
      source(
        'Winter catalogue printing. '.repeat(20) +
          '\n\n' +
          answer +
          '\n\nPublishing requires permission.'
      )
    )
  ).toBeNull();
});
test('leaves explicitly approved FAQ and manual replies intact', () => {
  for (const kind of ['exact', 'manual']) {
    const m = source('Follow the printed guide.', { [kind]: true });
    expect(brief(m)).toEqual({ answer: m.text, match: m });
  }
});

test('long manual sections keep the menu and leave tables in the reference', () => {
  const { hostedReply } = require('../../../src/services/ai-assist-concise-source');
  const text = 'Menu: Reports → Sales\n\nSales by outlet\nDate | Quantity\n2025 | 123';
  const reply = hostedReply(text);
  expect(reply.answer).toBe('Menu: Reports → Sales\nOpen the reference for full details.');
  expect(reply.reference_text).toBe(text);
  expect(brief(source(text, { manual: true })).answer).toBe(reply.answer);
});
test('never isolate a restriction from its exception or quote a raw passage dump', () => {
  const { hostedReply } = require('../../../src/services/ai-assist-concise-source');
  for (const text of [
    'Relevant passages from the approved sources:\n\n[1] Sales | Qty',
    'Exceptions apply.\n\n' +
      'For example, see the front desk. '.repeat(9) +
      '\nOnly staff can use this.',
    'Receipt details\n\n' +
      'Notes about receipt layout. '.repeat(12) +
      '\nOnly supervisors may edit it.\nUnless the register is closed.',
    'A requirement. '.repeat(30) + '\nNever print unless approved.',
  ]) {
    expect(hostedReply(text)).toEqual({
      answer: 'Open the reference for full details.',
      reference_text: text,
    });
  }
});
