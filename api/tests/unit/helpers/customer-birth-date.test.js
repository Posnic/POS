const { validateBirthDate } = require('../../../src/helpers/customer-birth-date');

describe('optional calendar birth date', () => {
  test.each([undefined, null, '', '2000-02-29', '1990-12-31'])(
    'accepts %p without converting it',
    (value) => {
      expect(validateBirthDate(value)).toBe(true);
    }
  );
  test.each([
    '2025-02-29',
    '2020-02-30',
    '2020-13-01',
    '0000-01-01',
    '12/01/2000',
    '2000-01-01T00:00:00Z',
    0,
    false,
    {},
    '9999-01-01',
  ])('rejects %p', (value) => {
    expect(() => validateBirthDate(value)).toThrow(/Date of birth/);
  });
});
