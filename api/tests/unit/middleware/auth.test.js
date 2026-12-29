'use strict';
jest.mock('mongoose', () => ({ connection: { db: undefined } }));

jest.mock('jsonwebtoken', () => ({
  sign: jest.fn(() => 'signed-token'),
  verify: jest.fn(),
}));

jest.mock('util', () => ({
  promisify: jest.fn((fn) => fn),
}));

jest.mock('crypto', () => ({
  createHash: jest.fn(() => ({
    update: jest.fn().mockReturnThis(),
    digest: jest.fn(() => Buffer.alloc(32)),
  })),
  createCipheriv: jest.fn(() => ({
    update: jest.fn(() => 'enc'),
    final: jest.fn(() => 'done'),
  })),
  randomBytes: jest.fn(() => Buffer.from('a')),
}));

jest.mock('../../../src/utils/findUserByIdentifier', () => ({
  findUserByIdentifier: jest.fn(),
}));

jest.mock('../../../src/utils/appError', () => ({
  AppError: jest.fn().mockImplementation((message, statusCode) => ({ message, statusCode })),
}));

jest.mock('../../../src/services/token.service', () => ({}));

const jwt = require('jsonwebtoken');
const { findUserByIdentifier } = require('../../../src/utils/findUserByIdentifier');
const auth = require('../../../src/middleware/auth');

describe('middleware/auth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = 'secret';
    process.env.JWT_EXPIRES_IN = '24h';
    process.env.JWT_COOKIE_EXPIRES_IN = '1';
  });

  test('createSendToken sets cookie and response', () => {
    const res = { cookie: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    auth.createSendToken({ _id: 'u1', password: 'x' }, 200, res);
    expect(jwt.sign).toHaveBeenCalled();
    expect(res.cookie).toHaveBeenCalledWith('jwt', 'signed-token', expect.any(Object));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'success' }));
  });

  test('only the configured shop receives the inbox hint on a shared server', async () => {
    const { runWithTenant } = require('../../../src/db/tenant-context');
    const previous = process.env.POSNIC_COUNTER_MESSAGES_DB;
    process.env.POSNIC_COUNTER_MESSAGES_DB = 'posnic_t_north';
    try {
      const id = '507f1f77bcf86cd799439011';
      jwt.verify.mockResolvedValue({ id, iat: 1 });
      for (const databaseName of ['posnic_t_north', 'posnic_t_south']) {
        const db = { databaseName, collection: () => ({ findOne: async () => ({ _id: id }) }) };
        findUserByIdentifier.mockResolvedValue({
          _id: id,
          branch_id: id,
          license: id,
          changedPasswordAfter: () => false,
        });
        const res = { set: jest.fn() };
        const next = jest.fn();
        const req = { headers: { authorization: 'Bearer token' }, cookies: {} };
        await runWithTenant({ db, connection: { db } }, () => auth.auth(req, res, next));
        expect(next).toHaveBeenCalledWith();
        expect(req.tenantContext.validated).toBe(true);
        if (databaseName === 'posnic_t_north')
          expect(res.set).toHaveBeenCalledWith('X-Posnic-Counters', '1');
        else expect(res.set).not.toHaveBeenCalledWith('X-Posnic-Counters', '1');
      }
    } finally {
      if (previous === undefined) delete process.env.POSNIC_COUNTER_MESSAGES_DB;
      else process.env.POSNIC_COUNTER_MESSAGES_DB = previous;
    }
  });

  test('auth attaches user on success', async () => {
    jwt.verify.mockResolvedValue({ id: 'u1', iat: 1 });
    findUserByIdentifier.mockResolvedValue({ changedPasswordAfter: jest.fn(() => false) });
    const next = jest.fn();

    await auth.auth({ headers: { authorization: 'Bearer token' }, cookies: {} }, {}, next);

    expect(findUserByIdentifier).toHaveBeenCalledWith('u1');
    expect(next).toHaveBeenCalled();
  });

  /*
   * Only a BAD TOKEN may 401 here. This middleware guards users/verify - the
   * session heartbeat - and its catch used to stamp EVERY failure "Invalid
   * token": the owner's demo-data install loaded the database enough that one
   * heartbeat's user lookup threw, the client saw 401, and it did the only
   * correct thing with a 401 - signed him out, mid-install.
   */
  test('a database failure is NOT a 401 - an outage must never sign people out', async () => {
    jwt.verify.mockResolvedValue({ id: 'u1', iat: 1 });
    const dbDown = new Error('pool timed out');
    findUserByIdentifier.mockRejectedValue(dbDown);
    const next = jest.fn();

    await auth.auth({ headers: { authorization: 'Bearer token' }, cookies: {} }, {}, next);

    expect(next).toHaveBeenCalledWith(dbDown);
    const forwarded = next.mock.calls[0][0];
    expect(forwarded.statusCode).toBeUndefined();
    expect(String(forwarded.message)).not.toMatch(/invalid token/i);
  });

  test('a genuinely bad token IS a 401', async () => {
    const bad = new Error('jwt malformed');
    bad.name = 'JsonWebTokenError';
    jwt.verify.mockRejectedValue(bad);
    const next = jest.fn();

    await auth.auth({ headers: { authorization: 'Bearer nonsense' }, cookies: {} }, {}, next);

    const forwarded = next.mock.calls[0][0];
    expect(String(forwarded.message)).toMatch(/invalid token or user not found/i);
  });

  test('an expired token IS a 401 too', async () => {
    const expired = new Error('jwt expired');
    expired.name = 'TokenExpiredError';
    jwt.verify.mockRejectedValue(expired);
    const next = jest.fn();

    await auth.auth({ headers: { authorization: 'Bearer old' }, cookies: {} }, {}, next);

    const forwarded = next.mock.calls[0][0];
    expect(String(forwarded.message)).toMatch(/invalid token or user not found/i);
  });

  /*
   * The cookie outlives its token by six days. Left in place, the browser
   * keeps sending it, every read is a 401, and the login page cannot get past
   * the CSRF token bound to it. So a dead cookie is cleared as it is refused,
   * and only the cookie: a bad Bearer header says nothing about the cookie.
   */
  test('an expired COOKIE is cleared as it is refused, by both guards', async () => {
    const expired = new Error('jwt expired');
    expired.name = 'TokenExpiredError';
    jwt.verify.mockRejectedValue(expired);
    const res = { clearCookie: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    await auth.auth({ headers: {}, cookies: { jwt: 'old' } }, res, jest.fn());
    expect(res.clearCookie).toHaveBeenCalledWith('jwt', expect.any(Object));

    const res2 = { clearCookie: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    await auth.protect({ headers: {}, cookies: { jwt: 'old' }, session: {} }, res2, jest.fn());
    expect(res2.status).toHaveBeenCalledWith(401);
    expect(res2.clearCookie).toHaveBeenCalledWith('jwt', expect.any(Object));
  });

  test('a bad Bearer header does not clear the cookie beside it', async () => {
    const bad = new Error('jwt malformed');
    bad.name = 'JsonWebTokenError';
    jwt.verify.mockRejectedValue(bad);
    const res = { clearCookie: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    await auth.auth(
      { headers: { authorization: 'Bearer nonsense' }, cookies: { jwt: 'fine' } },
      res,
      jest.fn()
    );
    expect(res.clearCookie).not.toHaveBeenCalled();
  });
});

test.each(['protect', 'optionalProtect'])(
  '%s preserves bearer device identity when a cookie session is also present',
  async (method) => {
    jest.clearAllMocks();
    const user = { id: 'token-user', changedPasswordAfter: jest.fn(() => false) };
    jwt.verify.mockResolvedValue({ id: 'token-user', device_id: 'phone-123', iat: 1 });
    findUserByIdentifier.mockResolvedValue(user);
    const req = {
      headers: { authorization: 'Bearer device-token' },
      session: { userId: 'cookie-user' },
      cookies: {},
    };
    const next = jest.fn();
    await auth[method](req, { locals: {} }, next);
    expect(jwt.verify).toHaveBeenCalled();
    expect(findUserByIdentifier).toHaveBeenCalledWith('token-user');
    expect(findUserByIdentifier).not.toHaveBeenCalledWith('cookie-user');
    expect(req.handsetDevice).toBe('phone-123');
    expect(req.user).toBe(user);
    expect(next).toHaveBeenCalledWith();
  }
);
