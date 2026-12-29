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
const originalOrigin = process.env.WEBPOS_ACCOUNT_ORIGIN;
beforeEach(() => {
  delete process.env.WEBPOS_ACCOUNT_ORIGIN;
  enableMultiTenant();
});
afterEach(() => {
  enableMultiTenant(false);
  if (originalOrigin === undefined) delete process.env.WEBPOS_ACCOUNT_ORIGIN;
  else process.env.WEBPOS_ACCOUNT_ORIGIN = originalOrigin;
});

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

test('only branded installations expose the configured HTTPS customer portal', async () => {
  const tenant = shop('Cedar', { accountOrigin: 'https://unrelated.example.test' });
  process.env.WEBPOS_ACCOUNT_ORIGIN = 'https://portal.example.test';
  expect(await get('/brand.json')).toEqual({ enabled: false });
  await runWithTenant(tenant, async () => {
    expect((await get('/public/brand.json')).accountOrigin).toBe('https://portal.example.test');
    for (const invalid of ['http://portal.example.test', 'https://user@portal.example.test', 'https://portal.example.test/path']) {
      process.env.WEBPOS_ACCOUNT_ORIGIN = invalid;
      expect((await get('/brand.json')).accountOrigin).toBeUndefined();
    }
  });
});
