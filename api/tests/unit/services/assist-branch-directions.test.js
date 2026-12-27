'use strict';

const { pageDirections } = require('../../../src/services/assist-directory');
const user = (read, write) => ({ usertype: 'employee', access: { branch: { read, write } } });

test.each([
  'Where do I change my time zone?',
  'How can I update the store address?',
  'How to set currency?',
  'How do we create a new outlet?',
])('branch guide follows access for %s', (question) => {
  expect(pageDirections(question, user(true, true))).toMatch(/^Open Branches/);
  expect(pageDirections(question, user(true, false))).toMatch(/^Ask a branch administrator/);
  expect(pageDirections(question, user(false, false))).toMatch(/^Ask your shop admin/);
});
test.each([
  'Change my timezone to UTC',
  'How do I edit a customer address?',
  'How do I change the currency for a supplier?',
  'Add a second branch',
  'How can I set a product price?',
])('does not redirect %s to branch settings', (question) => {
  expect(pageDirections(question, user(true, true)) || '').not.toMatch(/^Open Branches/);
});
