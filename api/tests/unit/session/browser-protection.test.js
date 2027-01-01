'use strict';

const { randomBytes } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const jwt = require('jsonwebtoken');
const browserSessions = require('../../../src/session/browser-sessions');
const { HEADER, RESPONSE_HEADER } = require('../../../src/middleware/csrf');

describe('browser session protection before application handlers', () => {
  const original = process.env;
  let server, root, sessions, writes;

  beforeEach(async () => {
    process.env = {
      ...original,
      NODE_ENV: 'production',
      POSNIC_DESKTOP: '0',
      JWT_SECRET: randomBytes(32).toString('hex'),
      CSRF_SECRET: randomBytes(32).toString('hex'),
    };
    sessions = browserSessions(
      {
        secret: [randomBytes(32).toString('hex')],
        proxy: true,
        resave: false,
        saveUninitialized: false,
        rolling: true,
        cookie: { maxAge: 60000 },
      },
      () => new session.MemoryStore()
    );
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(sessions.middleware);
    writes = 0;
    app.get('/start', (req, res) => {
      req.session.userId = 'synthetic';
      res.sendStatus(204);
    });
    app.get('/names', (req, res) => res.json(Object.keys(req.cookies)));
    app.get('/read', (_req, res) => res.sendStatus(204));
    app.post('/save', (_req, res) => {
      writes++;
      res.sendStatus(204);
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    root = 'http://127.0.0.1:' + server.address().port;
  });

  afterEach(async () => {
    process.env = original;
    await new Promise((resolve) => server.close(resolve));
    await sessions.close();
  });

  test.each(['local', 'hosted', 'jwt'])(
    '%s requires the reflected token on writes',
    async (kind) => {
      const headers = kind === 'local' ? {} : { 'x-forwarded-proto': 'https' };
      if (kind === 'jwt') {
        headers.cookie = 'jwt=' + jwt.sign({ id: 'synthetic' }, process.env.JWT_SECRET);
      } else {
        const start = await fetch(root + '/start', { headers });
        headers.cookie = start.headers.get('set-cookie').split(';')[0];
        expect(headers.cookie.split('=')[0]).toBe(
          kind === 'local' ? 'posnic.loopback' : 'connect.sid'
        );
      }
      headers.cookie += '; preference=light';
      const names = await fetch(root + '/names', { headers });
      expect(await names.json()).toEqual(kind === 'jwt' ? ['jwt'] : []);
      const read = await fetch(root + '/read', { headers });
      expect(read.status).toBe(204);
      const token = read.headers.get(RESPONSE_HEADER);
      expect(token).toBeTruthy();
      const save = () => fetch(root + '/save', { method: 'POST', headers });
      const denied = await save();
      expect(denied.status).toBe(403);
      expect((await denied.json()).code).toBe('CSRF_TOKEN_MISMATCH');
      expect(writes).toBe(0);
      headers[HEADER] = token;
      expect((await save()).status).toBe(204);
      expect(writes).toBe(1);
    }
  );
});
