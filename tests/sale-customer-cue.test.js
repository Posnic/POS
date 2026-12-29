'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const picker = import('../frontend/modern/customer.mjs');
const person = Object.freeze({ id: 'a', name: 'Willow Lee', phone: '+1 202 555 0189' });

test('a unique customer or a repeated result for one ID needs no extra phone cue', async () => {
  const { customerPhoneCue } = await picker;
  assert.equal(customerPhoneCue(person), '');
  assert.equal(customerPhoneCue(person, [person, { ...person }]), '');
  assert.equal(customerPhoneCue(person, [person, { id: 'b', name: 'Leo' }]), '');
});

test('only four digits for a matching name, isolated from surrounding RTL text', async () => {
  const { customerPhoneCue } = await picker;
  const other = { id: 'b', name: ' willow  LEE ', phone: '2025550148' };
  assert.equal(customerPhoneCue(person, [person, other]), '\u2066•••• 0189\u2069');
  const arabic = { id: 'c', name: 'سارة', phone: '٠١٢٣٤٥٦٧٨٩' };
  assert.equal(customerPhoneCue(arabic, [{ id: 'd', name: 'سارة' }]), '\u2066•••• ٦٧٨٩\u2069');
});

test('no misleading distinction for shared endings or short numbers', async () => {
  const { customerPhoneCue } = await picker;
  const other = { id: 'b', name: person.name, phone: '5550189' };
  assert.equal(customerPhoneCue(person, [other]), '');
  assert.equal(customerPhoneCue(person, [{ ...other, phone: '٥٥٥٠١٨٩' }]), '');
  for (const phone of [null, '', '1234', 'call']) {
    assert.equal(customerPhoneCue({ ...person, phone }, [other]), '');
  }
  assert.equal(customerPhoneCue({ ...person, name: '' }), '\u2066•••• 0189\u2069');
});

test('page neighbours only affect the matching customer and never identify a shared phone', async () => {
  const { customerPhoneCue, customerMatch } = await picker;
  assert.equal(customerPhoneCue({ ...person, nameMatch: 'phone' }), '\u2066•••• 0189\u2069');
  assert.equal(customerPhoneCue({ ...person, nameMatch: 'check' }), '');
  assert.equal(customerMatch(person, [{ ...person, id: 'b' }]), 'check');
  assert.equal(customerMatch(person, [{ ...person, id: 'b', name: 'Another' }]), '');
  assert.equal(customerMatch({ ...person, phone: '' }, [{ ...person, id: 'b' }]), 'check');
});
