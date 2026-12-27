'use strict';
const { productGuide } = require('../../../src/services/assist-directory');
const owner = { user: { usertype: 'super_admin' } };
const question = 'Where can I see my cloud plan?';
const cloud = { POSNIC_CLOUD: '1' };

test.each([cloud, { POSNIC_DESKTOP: '1', POSNIC_SYNC_PAIRED: '1' }])(
  'installation owners can find the connected account',
  (env) => {
    expect(productGuide(owner, question, env).tool).toBe('cloud_account');
  }
);
test.each([{}, { POSNIC_DESKTOP: '1' }, { ...cloud, WHITE_LABEL_NAME: 'Demo' }])(
  'no account shortcut for local or branded installs',
  (env) => {
    expect(productGuide(owner, question, env).tool).toBeUndefined();
  }
);
test.each(['owner', 'admin', 'cashier', undefined])(
  'role %s is not an installation owner',
  (usertype) => {
    const result = productGuide({ user: { usertype } }, question, cloud);
    expect(result.tool).toBeUndefined();
    expect(result.answer).toMatch(/installation owner/);
  }
);
test('native clients get instructions without web-only buttons', () => {
  const mobile = { ...owner, body: { client: { surface: 'mobile' } } };
  expect(productGuide(mobile, question, cloud).tool).toBeUndefined();
  expect(productGuide(mobile, 'Show app version').answer).toContain('device settings');
});
test.each([
  'Cancel my cloud plan',
  'Show customer subscription details',
  'Get the app version and change my plan',
  'Show version history',
  'Show my customer account',
  'Where can I see my cloud plan password?',
])('does not consume another workflow %s', (q) => {
  expect(productGuide(owner, q, cloud)).toBeUndefined();
});
