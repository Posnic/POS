'use strict';

const directLocal = require('../../../src/middleware/direct-local');
const tenant = require('../../../src/db/tenant-context');
jest.mock('../../../src/db/tenant-context', () => ({ isMultiTenant: jest.fn(() => false) }));

describe('direct HTTP bootstrap for self-hosted browsers', () => {
  const original = process.env;
  beforeEach(() => {
    process.env = { ...original, NODE_ENV: 'production', POSNIC_DESKTOP: '0' };
  });
  afterEach(() => {
    process.env = original;
  });

  const socket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 3012 };
  const headers = { host: '127.0.0.1:3012' };
  const local = { socket, headers };

  test.each(['127.0.0.1:3012', 'localhost:3012', '[::1]:3012'])(
    'permits direct loopback %s',
    (host) => {
      expect(directLocal({ socket, headers: { host } })).toBe(true);
    }
  );
  test.each([
    { secure: true },
    { socket: { ...socket, encrypted: true } },
    { socket: { ...socket, localAddress: '10.0.0.1' } },
    { socket: { ...socket, remoteAddress: '10.0.0.2' } },
    { headers: { host: 'shop.example' } },
    { headers: { host: '127.0.0.1:5000' } },
    ...['via', 'forwarded', 'x-forwarded-for', 'x-forwarded-proto'].map((key) => ({
      headers: { ...headers, [key]: 'https' },
    })),
  ])('retains normal protections for %j', (changes) => {
    expect(directLocal({ ...local, ...changes })).toBe(false);
  });
  test('retains hosted, Desktop and development behavior', () => {
    tenant.isMultiTenant.mockReturnValueOnce(true);
    expect(directLocal(local)).toBe(false);
    process.env.POSNIC_DESKTOP = '1';
    expect(directLocal(local)).toBe(false);
    process.env.POSNIC_DESKTOP = '0';
    process.env.NODE_ENV = 'development';
    expect(directLocal(local)).toBe(false);
  });
});
