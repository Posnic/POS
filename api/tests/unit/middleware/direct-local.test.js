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

describe('browser session headers with both handlers registered', () => {
  const http = require('node:http');
  const session = require('express-session');
  const browserSessions = require('../../../src/session/browser-sessions');
  const original = process.env;
  const options = {
    secret: [require('node:crypto').randomBytes(32).toString('hex')],
    proxy: true,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { maxAge: 86400000 },
  };
  beforeEach(() => {
    process.env = { ...original, NODE_ENV: 'production', POSNIC_DESKTOP: '0' };
  });
  afterEach(() => {
    process.env = original;
    tenant.isMultiTenant.mockReturnValue(false);
  });

  test.each([
    ['local', false, '', false, false, false, 'local'],
    ['TLS', true, '', false, false, false, 'secure'],
    ['proxy TLS', false, 'https', false, false, false, 'secure'],
    ['proxy HTTP', false, 'http', false, false, false, 'none'],
    ['remote HTTP', false, '', true, false, false, 'none'],
    ['remote TLS', true, '', true, false, false, 'secure'],
    ['hosted HTTP', false, '', false, true, false, 'none'],
    ['hosted TLS', true, '', false, true, false, 'secure'],
    ['Desktop HTTP', false, '', false, false, true, 'none'],
    ['Desktop TLS', true, '', false, false, true, 'secure'],
  ])('%s', async (_, tls, proxy, remote, hosted, desktop, expected) => {
    tenant.isMultiTenant.mockReturnValue(hosted);
    process.env.POSNIC_DESKTOP = desktop ? '1' : '0';
    const sessions = browserSessions(options, () => new session.MemoryStore());
    const req = new http.IncomingMessage({
      encrypted: tls,
      localPort: 3012,
      localAddress: '127.0.0.1',
      remoteAddress: remote ? '192.0.2.2' : '127.0.0.1',
    });
    req.method = 'GET';
    req.url = '/';
    req.secure = tls || proxy === 'https';
    req.headers = { host: '127.0.0.1:3012', ...(proxy ? { 'x-forwarded-proto': proxy } : {}) };
    const res = new http.ServerResponse(req);
    await new Promise((resolve, reject) => {
      sessions.middleware(req, res, (err) => (err ? reject(err) : resolve()));
    });
    req.session.fixture = true;
    res.writeHead(200);
    const header = String(res.getHeader('set-cookie') || '');
    const flags = header
      .split(';')
      .slice(1)
      .map((flag) => flag.trim());
    if (expected === 'none') {
      expect(Boolean(header)).toBe(false);
    } else {
      expect(flags).toContain('HttpOnly');
      expect(flags.includes('Secure')).toBe(expected === 'secure');
      expect(flags).toContain(expected === 'secure' ? 'SameSite=None' : 'SameSite=Strict');
      expect(header.startsWith(expected === 'secure' ? 'connect.sid=' : 'posnic.loopback=')).toBe(
        true
      );
    }
    await sessions.close();
  });

  test('closes both initialized standalone pools', async () => {
    const close = jest.fn();
    const sessions = browserSessions(options, () =>
      Object.assign(new session.MemoryStore(), { _baseStore: { close } })
    );
    await sessions.close();
    expect(close).toHaveBeenCalledTimes(2);
  });
});
