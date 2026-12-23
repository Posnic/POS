'use strict';
// Parsing uses the quantity helpers only. Keep their checkout dependencies offline.
jest.mock('../../../src/controllers/dashboard.controller', () => ({}));
jest.mock('../../../src/services/ask-posnic-sale-draft.service', () => ({}));
jest.mock('../../../src/services/ask-posnic-catalog', () => ({}));
const {
  literalGoods,
  resolve,
  correction,
  revise,
} = require('../../../src/services/ai-assist-return-selection');
const lines = ['Tea', 'Tea Gold', 'Soda', 'Chips'].map((item_name, i) => ({
  item_id: String(i + 1),
  item_name,
  item_quantity: 3,
}));
const codes = new Map([
  ['1', 'T-001'],
  ['2', 'T-002'],
]);
test.each(['and', 'plus', '&', 'और', 'aur', 'மற்றும்'])(
  'resolves both lines joined by %s or neither',
  (join) => {
    const goods = 'two Tea ' + join + ' one Soda';
    expect(review('Refund ' + goods, goods)).toEqual([
      { key: '1', quantity: 2 },
      { key: '3', quantity: 1 },
    ]);
    expect(review('Refund ' + goods, 'one Soda')).toEqual([]);
    expect(review('Refund ' + goods.replace('one', 'four'), goods.replace('one', 'four'))).toEqual(
      []
    );
  }
);
test('counted compound receipt name takes priority over its components', () => {
  const all = [...lines, { item_id: '5', item_name: 'Tea & Soda', item_quantity: 2 }];
  expect(resolve('two Tea & Soda', all, codes, 0).selection).toEqual([{ key: '5', quantity: 2 }]);
});
test('remaining quantities use only the matched receipt lines', () => {
  const cart = [...lines, { item_id: '5', item_name: 'Tea & Soda', item_quantity: 1.25 }];
  expect(resolve('all remaining Tea & Soda', cart, codes, 2)).toEqual({
    expected_return_count: 2,
    selection: [{ key: '5', quantity: 1.25 }],
  });
  expect(
    resolve('all the remaining SKU T-002 and two of the teas', cart, codes, 1).selection
  ).toEqual([
    { key: '2', quantity: 3 },
    { key: '1', quantity: 2 },
  ]);
  expect(resolve('the rest of the Soda', cart, codes, 1).selection).toEqual([
    { key: '3', quantity: 3 },
  ]);
  expect(review('refund all remaining Tea', 'Tea')).toEqual([]);
});
test.each([
  'all Tea and Soda',
  'all remaining Tea and one Milk',
  'all Tea plus one Tea',
  'four of the teas',
  'all remaining Tea except one',
])('keeps ambiguous or invalid request manual for %s', (goods) => {
  expect(resolve(goods, lines, codes, 1).selection).toEqual([]);
});
function review(prompt, goods) {
  return resolve(literalGoods(prompt, goods, lines, codes), lines, codes, 0).selection;
}
test.each([
  ['Refund just Tea Gold on my latest bill', 'Tea'],
  ['Take back Tea Gold', 'Gold'],
  ['Return 0.25 Tea', '25 Tea'],
  ['Refund two Tea', 'three Tea'],
  ['Take back two Tea and one Soda', 'two Tea'],
  ['Return one Tea, Chips', 'one Tea'],
  ['Refund three Soda and Tea', 'Tea'],
  ['Refund Tea unless opened', 'Tea'],
  ['Refund two Tea', ''],
  ['Refund one Tea', 'Tea and one Soda'],
  ['Last sale was wrong. Refund part of it', undefined],
  ['Please refund five Soda', 'five Soda'],
  ['Please refund two Tea and two Tea', 'two Tea and two Tea'],
  ['पिछले बिल से दो Tea और एक Soda वापस करो', 'दो Tea'],
  ['Return two Tea but only if approved', 'two Tea'],
])('manual choice required for %s with model extraction %s', (question, goods) => {
  expect(review(question, goods)).toEqual([]);
});
test.each([
  ['Refund two Tea on the last sale', 'Tea', '1', 2],
  ['Refund two Tea Gold', 'two Tea Gold', '2', 2],
  ['Refund 1.25 Tea from the last sale', '1.25 Tea', '1', 1.25],
  ['पिछले बिल से २ Tea वापस करो', 'Tea', '1', 2],
  ['கடைசி பில்லில் இரண்டு Chips திரும்பப் பெற வேண்டும்', 'இரண்டு Chips', '4', 2],
  ['Refund one SKU T-002', 'one SKU T-002', '2', 1],
])('keeps submitted units in %s', (question, goods, key, quantity) => {
  expect(review(question, goods)).toEqual([{ key, quantity }]);
});

test.each([
  'Please prepare a refund for the last checkout in full',
  'The buyer wants money back for all items from the previous ticket.',
  'Process a reimbursement for the latest transaction in full',
])('full scope comes from the operator: %s', (question) => {
  const request = literalGoods(question, undefined, lines, codes);
  expect(resolve(request, lines, codes, 1)).toEqual({
    expected_return_count: 1,
    selection: lines.map((line) => ({ key: line.item_id, quantity: 3 })),
  });
  expect(resolve(request, [lines[0], lines[0]], codes, 1).selection).toEqual([]);
});
test.each([
  'Refund the last checkout in full except Tea',
  'Refund the last checkout',
  'Do not refund the previous ticket in full',
  'Refund one item on the last bill in full',
  'Refund the last receipt in full if paid by card',
  'Refund everything on the last bill except one Soda',
])('never infer all lines from incomplete scope: %s', (question) => {
  expect(
    resolve(literalGoods(question, 'everything', lines, codes), lines, codes, 0).selection
  ).toEqual([]);
});

describe('revising a partial return', () => {
  const prior = {
    selection: [{ key: '1', quantity: 1.25 }],
    expected_version: 'v1',
    expected_return_count: 1,
  };
  const edit = (text, previous = prior, items = lines) =>
    revise(correction(text), previous, items, codes, 1, 'v1').selection;
  test.each([
    ['make it two', 2],
    ['One more please', 2.25],
    ['Return one more tea', 2.25],
    ['Refund one fewer', 0.25],
    ['Change the quantity of SKU T-001 to 2.125', 2.125],
    ['Reduce that by 0.125', 1.125],
    ['make it दो', 2],
    ['make it இரண்டு', 2],
  ])('%s revises just the selected line', (text, quantity) => {
    expect(edit(text)).toEqual([{ key: '1', quantity }]);
    expect(prior.selection[0].quantity).toBe(1.25);
  });
  test.each([
    'make it 4',
    'one less Soda',
    'reduce it by 2',
    'make it 0',
    'make tea gold two',
    'set the quantity of tea to 2.0001',
    'change the quantity of tea to a few',
  ])('%s needs manual selection', (text) => {
    expect(edit(text)).toEqual([]);
  });
  test('an ambiguous pronoun or duplicate name cannot choose a line', () => {
    const two = { ...prior, selection: [...prior.selection, { key: '3', quantity: 1 }] };
    expect(edit('make it 2', two)).toEqual([]);
    expect(edit('one more soda', two)).toEqual([prior.selection[0], { key: '3', quantity: 2 }]);
    const literal = [...lines, { item_id: '5', item_name: 'One More Tea', item_quantity: 1 }];
    expect(edit('Return one more tea', prior, literal)).toEqual([]);
    const duplicate = [...lines, { item_id: '5', item_name: 'Tea', item_quantity: 3 }];
    expect(edit('one more tea', prior, duplicate)).toEqual([]);
    expect(edit('one more SKU T-001', prior, duplicate)).toEqual([{ key: '1', quantity: 2.25 }]);
  });
  test('a different receipt version or return count invalidates the edit', () => {
    expect(edit('make it 2', { ...prior, expected_version: 'v0' })).toEqual([]);
    expect(edit('make it 2', { ...prior, expected_return_count: 0 })).toEqual([]);
  });
});

test('refund replacements preserve the count and require a unique available line', () => {
  const prior = {
    expected_version: 'v1',
    expected_return_count: 1,
    selection: [
      { key: '1', quantity: 2 },
      { key: '4', quantity: 1 },
    ],
  };
  const edit = (text, items = lines) =>
    revise(correction(text), prior, items, codes, 1, 'v1').selection;
  expect(edit('Swap SKU T-001 for Soda')).toEqual([
    { key: '3', quantity: 2 },
    { key: '4', quantity: 1 },
  ]);
  for (const phrase of [
    'replace Soda with Tea',
    'swap Tea for four Soda',
    'swap Tea for Chips',
    'replace Tea with Tea',
    'refund Soda and Tea Gold instead of Tea',
    'replace Tea with everything except Chips',
  ])
    expect(edit(phrase)).toEqual([]);
  for (const name of ['Tea', 'Soda'])
    expect(
      edit('swap Tea for Soda', [...lines, { item_name: name, item_id: '9', item_quantity: 3 }])
    ).toEqual([]);
  expect(
    edit('return one Soda too', [
      ...lines,
      { item_name: 'Soda Too', item_id: '9', item_quantity: 1 },
    ])
  ).toEqual([]);
  expect(
    edit(
      'replace Tea with Soda',
      lines.map((l) => (l.item_name === 'Soda' ? { ...l, item_quantity: 1 } : l))
    )
  ).toEqual([]);
});

describe('relative quantities on receipt lines', () => {
  const cart = [{ item_id: '1', item_name: 'Notebook', item_quantity: 12 }];
  test.each([
    ['half the notebooks', 6],
    ['a third of the notebooks', 4],
    ['a quarter of SKU T-001', 3],
    ['all but two notebooks', 10],
    ['two of the twelve notebooks', 2],
    ['1 of 12 notebooks', 1],
  ])('%s uses the remaining count', (goods, quantity) => {
    expect(resolve(goods, cart, codes, 1)).toEqual({
      expected_return_count: 1,
      selection: [{ key: '1', quantity }],
    });
  });
  test.each([
    'two of the eleven notebooks',
    'all but twelve notebooks',
    'all but 13 notebooks',
    'half the notebooks except one',
    'half of everything',
    'half of SKU T-002',
    'one of the two notebooks',
  ])('%s requires manual selection', (goods) => {
    expect(resolve(goods, cart, codes, 1).selection).toEqual([]);
  });
  test('does not assume the scope of all or round indivisible quantities', () => {
    expect(resolve('all but two notebooks', [...cart, lines[2]], codes, 1).selection).toEqual([]);
    expect(resolve('half the teas', lines, codes, 1).selection).toEqual([]);
    expect(resolve('half the teas and one soda', lines, codes, 1).selection).toEqual([]);
  });
});

describe('receipt language and matching', () => {
  const { parse } = require('../../../src/services/ai-assist-receipt-request');
  test.each([
    ['Last receipt, return one, not both', 'Bag', 2, 1],
    ['Last receipt, return one, not both', 'Bag', 3, 0],
    ['Full refund on the previous bill except for two bags', 'Bag', 5, 3],
    ['Last sale se sirf teen bags wapas lo', 'Bag', 5, 3],
    ['De la última venta devuelve solo uno de los dos cuadernos', 'Cuaderno', 2, 1],
    ['De la última venta devuelve solo uno de los dos cuadernos', 'Notebook', 2, 0],
    ['கடைசி பில்லில் இரண்டு பேனா ஒன்றை மட்டும் திரும்ப எடுக்க வேண்டும்', 'பேனா', 2, 1],
    ['கடைசி பில்லில் இரண்டு பேனா ஒன்றை மட்டும் திரும்ப எடுக்க வேண்டும்', 'Pencil', 2, 0],
  ])('%s with %s', (question, name, count, quantity) => {
    const ref = parse(question);
    expect(ref.field).toBe('return');
    const result = resolve(
      ref.requested,
      [{ item_id: '1', item_name: name, item_quantity: count }],
      codes,
      0
    );
    expect(result.selection).toEqual(quantity ? [{ key: '1', quantity }] : []);
  });
});

describe('return scope from an empty picker', () => {
  const draft = { selection: [], expected_version: 'v1', expected_return_count: 0 };
  const choose = (text, prior = draft, items = lines) =>
    revise(correction(text), prior, items, codes, 0, 'v1').selection;
  test('all means every available line unless a receipt label conflicts', () => {
    expect(choose('All of them')).toEqual(
      lines.map((line) => ({ key: line.item_id, quantity: 3 }))
    );
    expect(
      choose('All', draft, [...lines, { item_id: '5', item_name: 'All', item_quantity: 1 }])
    ).toEqual([]);
    expect(choose('Everything except missing product')).toEqual([]);
  });
  test.each([
    { expected_version: 'old' },
    { expected_version: undefined },
    { expected_return_count: 1 },
    { damage: true },
  ])('requires a fresh manual selection for %j', (patch) => {
    expect(choose('Return all remaining items', { ...draft, ...patch })).toEqual([]);
  });
  test.each(['Do not refund everything', 'All of them if paid', 'Return all items from yesterday'])(
    'does not discard qualifiers in %s',
    (text) => expect(correction(text)?.operation).not.toBe('scope')
  );
});
