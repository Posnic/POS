'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname, '../api');
const { createRequire } = require('node:module');
const api = createRequire(path.join(dir, 'package.json'));
const { spawn } = require('node:child_process');
const net = require('node:net');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (text) => process.stdout.write(text + '\n');
async function freePort(port) {
  const socket = net.createServer();
  await new Promise((resolve, reject) =>
    socket.once('error', reject).listen(+port, '127.0.0.1', () => socket.close(resolve)),
  );
}
async function startShop(port) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: 'ignore',
  });
  child.on('error', () => {});
  for (let n = 0; n < 90 && child.exitCode === null; n++) {
    await pause(500);
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/public/login.html', {
        redirect: 'error',
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok && (await res.text()).includes('login_button') && child.exitCode === null) {
        log('Posnic is running locally. Keep this terminal open.');
        return true;
      }
    } catch {}
  }
  if (child.exitCode === null) child.kill();
  return false;
}
async function openWizard({ folder = dir, port = 4319, start = startShop, requireSaved = false } = {}) {
  const core = require('./setup-database');
  const { Notice, check, hex } = core;
  // Refuse a completed installation before binding, including programmatic launches.
  // Unlock and commit still recheck for changes made while the page is open.
  core.config(folder);
  const template = fs.readFileSync(path.join(__dirname, 'setup.html'), 'utf8');
  const code = hex(12);
  let token = '',
    attempts = 0,
    tries = 0,
    busy = false,
    completed = false,
    selected,
    account,
    cfg;
  let deadline = Date.now() + 15 * 60 * 1000;
  let phase = 'Ready';
  async function action(name, body) {
    if (name === 'unlock') {
      check(
        !token && attempts++ < 5 && body.code === code,
        'Check the local setup code. Restart after five failed attempts.',
      );
      cfg = core.config(folder);
      check(!requireSaved || cfg.original !== null, 'Existing configuration missing. Stop and restore it.');
      try {
        await freePort(cfg.port);
      } catch {
        throw new Notice('The application port is busy. Stop the existing server before setup.');
      }
      const saved = cfg.env.MONGODB_URI && core.address(cfg.env.MONGODB_URI).target;
      token = hex(32);
      return { session: token, saved, languages: Object.keys(core.languages) };
    }
    if (name === 'test') {
      selected = account = null;
      const target = core.targetOf(body, cfg);
      const existing = await core.connect(target, async (db) => {
        const list = await db.admin().listDatabases({ nameOnly: true, authorizedDatabases: true });
        const present = list.databases.some((r) => r.name === target.db);
        check(
          present || (!requireSaved && body.mode !== 'existing'),
          'Database not found. Check its name or choose Create new.',
        );
        check(
          !present || body.mode !== 'new',
          'That database already exists. Select Connect to existing to inspect it.',
        );
        const detected = await core.inspect(db);
        check(
          !detected ||
            cfg.original !== null ||
            (detected.branch.source_setup_version &&
              !(await db.collection('sales').countDocuments()) &&
              !(await db.collection('purchases').countDocuments())),
          'Preserve the shop and restore its original private server configuration before reconnecting.',
        );
        return detected;
      });
      selected = { target, existing };
      return { target: target.target, existing: !!existing };
    }
    check(selected, 'Test the database connection first.');
    const { target, existing } = selected;
    if (name === 'owner') {
      account = null;
      const { email, name: owner, password } = body;
      check(
        typeof email === 'string' &&
          email.length <= 50 &&
          api('validator').isEmail(email) &&
          typeof password === 'string' &&
          password.length > 0 &&
          password.length <= 256,
        'Enter a valid email and password.',
      );
      if (existing) {
        check(++tries <= 5, 'Restart setup to try again.');
        await core.connect(target, (db) => core.authenticate(db, existing.owner, email, password));
        account = { email };
      } else {
        check(
          typeof owner === 'string' &&
            owner.trim() &&
            owner.length <= 60 &&
            !/[<>\x00-\x1f]/.test(owner) &&
            password.trim() === password &&
            password.length >= 12 &&
            password.length <= 20 &&
            Buffer.byteLength(password) <= 54,
          'Enter an owner name and a password of 12–20 characters without outer spaces.',
        );
        account = {
          name: owner.trim(),
          email: email.toLowerCase(),
          hash: await api('bcryptjs').hash(Buffer.from(password).toString('base64'), 10),
        };
      }
      return {};
    }
    check(name === 'install' && account, 'Complete the previous steps before installation.');
    if (!existing) core.details(body);
    check(
      core.read(cfg.file) === cfg.original,
      'Configuration changed. Restart setup and review the database.',
    );
    phase = 'Checking database again';
    await core.connect(target, async (db, client) => {
      if (requireSaved) {
        const list = await db.admin().listDatabases({ nameOnly: true, authorizedDatabases: true });
        check(list.databases.some(row => row.name === target.db), 'Configured database disappeared. Stop and review.');
      }
      const current = await core.inspect(db);
      if (existing) {
        check(
          current &&
            current.owner._id.equals(existing.owner._id) &&
            current.owner.password === existing.owner.password &&
            current.branch._id.equals(existing.branch._id) &&
            current.owner.license.equals(existing.owner.license),
          'Shop identity changed. Test the connection and sign in again.',
        );
      } else {
        check(!current, 'An existing shop was found. Test the connection again.');
        phase = 'Creating the administrator and branch';
        await core.provision(db, client, account, body);
      }
    });
    phase = 'Saving configuration';
    core.save(cfg, target.uri);
    completed = true;
    phase = 'Starting Posnic';
    // Configuration is committed. A launch failure must never invite another install.
    let ready = false;
    try {
      ready = await start(cfg.port);
    } catch {
      phase = 'Configuration saved. Start the existing service.';
    }
    return { port: Number(cfg.port), ready };
  }
  const server = http.createServer(async (req, res) => {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const nonce = hex(16);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src data:; style-src 'nonce-" +
        nonce +
        "'; script-src 'nonce-" +
        nonce +
        "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.headers.host !== origin.slice(7) || Date.now() > deadline)
      return reply(403, { message: 'Restart setup in the terminal.' });
    if (req.method === 'GET' && req.url === '/' && !completed) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        template
          .replace('<style>', '<style nonce="' + nonce + '">')
          .replace('<script>', '<script nonce="' + nonce + '">'),
      );
      return;
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json'
    )
      return reply(403, {});
    const route = /^\/setup\/(unlock|test|owner|install|progress)$/.exec(req.url)?.[1];
    if (!route || (route !== 'unlock' && (!token || req.headers['x-setup'] !== token)))
      return reply(403, { message: 'Restart setup in the terminal.' });
    if (route === 'progress') return reply(200, { phase });
    if (busy || completed)
      return reply(409, { message: 'Setup is in progress or has already completed.' });
    busy = true;
    try {
      let text = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        text += part;
        check(text.length <= 8192, 'Request too large.');
      }
      const result = await action(route, JSON.parse(text));
      reply(200, result);
      if (completed) {
        token = '';
        selected = account = cfg = null;
        server.close();
      }
    } catch (e) {
      reply(400, {
        message:
          e instanceof Notice
            ? e.message
            : 'Setup stopped. Keep the database and configuration. Check access, available space and service status before retrying.',
      });
    } finally {
      busy = false;
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  const expiry = setInterval(() => {
    if (Date.now() > deadline && !busy) server.close();
  }, 5000);
  server.once('close', () => clearInterval(expiry));
  return { server, code };
}
module.exports = { openWizard };
async function main() {
  if (!process.stdout.isTTY) throw Error();
  if (process.platform === 'win32') {
    log('Use Linux or WSL with a private Linux filesystem for source setup.');
    process.exitCode = 1;
    return;
  }
  process.umask(0o077);
  if (!fs.existsSync(path.join(dir, 'node_modules/mongodb/package.json'))) {
    log('Install API dependencies with npm --prefix api ci, then retry.');
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(path.join(dir, '../frontend/public/login.html'))) {
    log('Build the frontend first with cd frontend && npm ci && npx gulp build.');
    process.exitCode = 1;
    return;
  }
  // Setup is a separate process. Never forward service traces or request values.
  for (const key of ['log', 'warn', 'error', 'info', 'debug']) console[key] = () => {};
  const { config, Notice } = require('./setup-database');
  try {
    config(dir);
  } catch (e) {
    log(e instanceof Notice ? e.message : 'Check private api/.env permissions.');
    process.exitCode = 1;
    return;
  }
  const managed = process.argv.includes('--installer');
  let saved = false;
  const { server, code } = await openWizard(
    managed
      ? {
          requireSaved: process.argv.includes('--existing-service'),
          start: async () => {
            saved = true;
            return 'managed';
          },
        }
      : {},
  );
  log('Open http://127.0.0.1:4319 on this machine or through your private SSH tunnel.');
  log('Single-use setup code (expires in 15 minutes): ' + code);
  server.on('close', () => {
    if (managed && !saved) process.exitCode = 1;
  });
}
if (require.main === module)
  main().catch(() => {
    log(
      'Setup unavailable. Use a private interactive terminal and check dependencies and local port 4319.',
    );
    process.exitCode = 1;
  });
