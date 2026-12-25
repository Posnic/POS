'use strict';
const recovery = require('../../../src/utils/password-recovery');
const directory = require('../../../src/utils/staff-directory');
const user = { _id: 'qa', license: 'test', email: 'qa@example.test', authVersion: 1 };
test('each request issues an independent time-limited confirmation bound to the account', () => {
  const first = recovery.issue(user);
  const next = recovery.issue(user);
  expect(first.token === next.token).toBe(false);
  expect(JSON.stringify(first.record).includes(first.token)).toBe(false);
  const account = { ...user, passwordRecovery: next.record };
  expect(recovery.current(account, first.token)).toBe(false);
  expect(recovery.current(account, next.token)).toBe(true);
  for (const key of ['_id', 'license', 'email', 'authVersion']) {
    expect(recovery.current({ ...account, [key]: 'changed' }, next.token)).toBe(false);
  }
  expect(recovery.consume(account, next.token)).toMatchObject({
    _id: 'qa',
    authVersion: 1,
    license: 'test',
  });
});
test('directory returns display fields only and treats punctuation literally', () => {
  const staff = { usertype: 'manager' };
  expect(directory.row(staff, { ...user, username: 'QA' })).toEqual({ _id: 'qa', username: 'QA' });
  expect(directory.filters({ term: 'A.B' }, staff).$or[0].$and[0].username.$regex).toBe('A\\.B');
  expect(() => directory.filters({ term: ['QA'] }, staff)).toThrow();
  expect(() => directory.filters({ unlisted: true }, staff)).toThrow();
});
