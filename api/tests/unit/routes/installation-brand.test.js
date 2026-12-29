'use strict';
const { enableMultiTenant, runWithTenant } = require('../../../src/db/tenant-context');
const { installBrandRoutes } = require('../../../src/routes/installation-brand');

const routes = new Map();
installBrandRoutes({ get: (path, handler) => routes.set(path, handler) });
function shop(name, logos) {
  const findOne = jest.fn().mockResolvedValue({ enabled: true, name, ...logos });
  return { db: { collection: () => ({ findOne }) }, findOne };
}
async function get(path) {
  const res = {
    set: jest.fn(), json: data => data, type: () => res,
    status: status => ({ end: () => status }), send: data => data,
  };
  const result = await routes.get(path)({}, res);
  expect(res.set).toHaveBeenCalledWith('cache-control', 'no-store');
  return result;
}
beforeEach(() => enableMultiTenant());
afterEach(() => enableMultiTenant(false));

test('two concurrent shops keep their own name and login logo on both mounts', async () => {
  const a = shop('Cedar', { loginLogo: Buffer.from('a'), logo: Buffer.from('other') });
  const b = shop('Maple', { logo: Buffer.from('b') });
  await Promise.all([[a, 'Cedar', 'a'], [b, 'Maple', 'b']].map(([tenant, name, image]) =>
    runWithTenant(tenant, async () => {
      for (const prefix of ['', '/public']) {
        expect(await get(prefix + '/brand.json')).toEqual({ enabled: true, name });
        expect(await get(prefix + '/brand-login.png')).toEqual(Buffer.from(image));
      }
      expect(tenant.findOne).toHaveBeenCalledTimes(1);
    })
  ));
});

test('no context or no logo never reuses the previous shop image', async () => {
  await runWithTenant(shop('Named', { logo: Buffer.from('logo') }), async () => {
    expect(await get('/brand-login.png')).toEqual(Buffer.from('logo'));
  });
  expect(await get('/brand.json')).toEqual({ enabled: false });
  expect(await get('/brand-login.png')).toBe(404);
  await runWithTenant(shop('No image'), async () => {
    expect(await get('/brand-login.png')).toBe(404);
  });
});
