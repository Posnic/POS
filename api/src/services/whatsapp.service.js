const EventEmitter = require('events');
const path = require('path');
const fs = require('fs');

function lostBrowser(error) {
  return /detached frame|target closed|execution context was destroyed|session closed/i.test(
    error?.message || ''
  );
}

class WhatsAppService extends EventEmitter {
  constructor() {
    super();
    this.clients = new Map();
    this.initializations = new Map();
    this.closing = new Map();
    this.connectionTimers = new Map();
    this.qrCodes = new Map();
    this.loginPages = new WeakSet();
    this.connectionStatus = new Map();
    this.sessionPath = path.join(__dirname, '../../.wwebjs_auth');
    this.legacySessionPath = this.sessionPath;
    if (process.versions.electron) {
      // Installed resources are replaceable and can exceed Chromium's Windows
      // database path limit. Keep login databases in the writable app profile.
      const app = require('electron').app;
      this.sessionPath = path.join(app.getPath('userData'), '.wwebjs_auth');
    }

    if (!fs.existsSync(this.sessionPath)) {
      fs.mkdirSync(this.sessionPath, { recursive: true });
    }
  }

  /*
   * The session key, and the only place it is built.
   *
   * clientKey becomes a directory name: path.join(sessionPath,
   * `session-${clientKey}`), and logout() calls fs.rmSync on that path with
   * recursive and force. deviceId arrives from req.body, so a device id of
   * "../../.." resolved to somewhere outside the session folder and deleted
   * it - an authenticated request able to remove an arbitrary directory tree,
   * which is as bad as this application gets.
   *
   * An allowlist rather than stripping "..": stripping is a filter somebody
   * has to get exactly right, and "....//" defeats the obvious version. These
   * are ids we generate, so they can be required to look like ids.
   */
  _clientKey(deviceId, branchId) {
    const safe = (value, what) => {
      const text = String(value == null ? '' : value);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(text)) {
        throw new Error(`${what} is not a valid identifier`);
      }
      return text;
    };
    return `${safe(branchId, 'branch id')}_${safe(deviceId, 'device id')}`;
  }

  async initializeClient(deviceId, branchId) {
    let key;
    try {
      key = this._clientKey(deviceId, branchId);
    } catch (error) {
      return { status: false, message: error.message, connected: false };
    }
    if (this.initializations.has(key)) return this.initializations.get(key);
    const attempt = this._initializeClient(deviceId, branchId);
    this.initializations.set(key, attempt);
    try {
      return await attempt;
    } finally {
      this.initializations.delete(key);
    }
  }

  async _initializeClient(deviceId, branchId) {
    let client;
    try {
      const { Client, LocalAuth } = require('whatsapp-web.js');
      const qrcode = require('qrcode');

      const clientKey = this._clientKey(deviceId, branchId);
      while (this.closing.has(clientKey)) await this.closing.get(clientKey);
      if (this.legacySessionPath !== this.sessionPath) {
        const oldSession = path.join(this.legacySessionPath, `session-${clientKey}`);
        const newSession = path.join(this.sessionPath, `session-${clientKey}`);
        if (!fs.existsSync(newSession) && fs.existsSync(oldSession)) {
          // Preserve existing linked accounts; retain the original as backup.
          fs.cpSync(oldSession, newSession, { recursive: true, errorOnExist: true, force: false });
        }
      }

      if (this.clients.has(clientKey)) {
        const existingClient = this.clients.get(clientKey);
        try {
          const state = await existingClient.getState();
          if (state === 'CONNECTED') {
            return { status: true, message: 'Already connected', connected: true };
          }
        } catch (err) {
          console.warn(
            `[WHATSAPP INIT] Existing client state check failed for ${clientKey}, recreating:`,
            err?.message || err
          );
        }

        await this._retireClient(clientKey, existingClient);
      }

      // Ensure we don't have leftover QR/status from a prior attempt.
      this.qrCodes.delete(clientKey);
      this.connectionStatus.delete(clientKey);

      // A server process can inherit the deploying user's short-lived D-Bus
      // session. Chromium aborts when that session closes. Headless Linux
      // needs no desktop session; leave the parent process environment intact.
      const browserEnv = { ...process.env };
      if (process.platform === 'linux') delete browserEnv.DBUS_SESSION_BUS_ADDRESS;
      let puppeteer;
      try {
        puppeteer = require(
          require.resolve('puppeteer', {
            paths: [path.dirname(require.resolve('whatsapp-web.js'))],
          })
        );
      } catch (_) {
        // The connector can still use a system browser if Puppeteer is unavailable here.
      }
      const executablePath = await require('../utils/chrome-executable').chromeExecutable({
        env: browserEnv,
        puppeteer,
      });
      client = new Client({
        authTimeoutMs: 90000,
        webVersionCache: { type: 'none' },
        // Keep WhatsApp's native device label. Overriding it calls a private
        // browser-info module that can be null before QR setup (wwebjs 1.34.7).
        // Branding must never prevent authentication.
        authStrategy: new LocalAuth({
          clientId: clientKey,
          dataPath: this.sessionPath,
        }),
        puppeteer: {
          headless: true,
          executablePath,
          env: browserEnv,
          args:
            process.platform === 'linux'
              ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
              : [],
        },
      });
      this._recoverNavigationDuringInjection(client, clientKey);

      let rejectDeadline;
      const deadline = new Promise((_, reject) => {
        rejectDeadline = reject;
      });
      const clearDeadline = () => {
        clearTimeout(this.connectionTimers.get(clientKey));
        this.connectionTimers.delete(clientKey);
      };
      const armDeadline = () => {
        clearDeadline();
        const timer = setTimeout(() => {
          if (this.clients.get(clientKey) !== client) return;
          void this._retireClient(clientKey, client);
          this.connectionStatus.set(clientKey, 'auth_failed');
          rejectDeadline(new Error('WhatsApp connection timed out. Please try again.'));
        }, 120000);
        timer.unref?.();
        this.connectionTimers.set(clientKey, timer);
      };

      client.on('qr', async (qr) => {
        if (this.clients.get(clientKey) !== client) return;
        clearDeadline();
        console.log(`QR Code received for device: ${deviceId}`);
        this.connectionStatus.set(clientKey, 'qr_ready');
        this.qrCodes.set(clientKey, qr);
        this.emit('qr', { deviceId, clientKey, qrCode: qr });
      });

      client.on('ready', () => {
        if (this.clients.get(clientKey) !== client) return;
        clearDeadline();
        console.log(`WhatsApp ready for device: ${deviceId}`);
        this.connectionStatus.set(clientKey, 'connected');
        this.qrCodes.delete(clientKey);
        this.emit('ready', { deviceId, clientKey });
      });

      client.on('authenticated', () => {
        if (this.clients.get(clientKey) !== client) return;
        this.qrCodes.delete(clientKey);
        armDeadline();
        this.connectionStatus.set(clientKey, 'authenticated');
        this.emit('authenticated', { deviceId, clientKey });
      });

      client.on('auth_failure', (msg) => {
        if (this.clients.get(clientKey) !== client) return;
        console.error(`Auth failure for ${deviceId}:`, msg);
        this.connectionStatus.set(clientKey, 'auth_failed');
        this.qrCodes.delete(clientKey);
        this.emit('auth_failure', { deviceId, clientKey, error: msg });
      });

      client.on('disconnected', (reason) => {
        if (this.clients.get(clientKey) !== client) return;
        console.log(`Disconnected ${deviceId}:`, reason);
        this.connectionStatus.set(clientKey, 'disconnected');
        this.qrCodes.delete(clientKey);
        void this._retireClient(clientKey, client);
        rejectDeadline(new Error('WhatsApp disconnected while connecting. Please try again.'));
        this.emit('disconnected', { deviceId, clientKey, reason });
      });

      this.clients.set(clientKey, client);
      this.connectionStatus.set(clientKey, 'initializing');

      armDeadline();
      await Promise.race([client.initialize(), deadline]);
      return {
        status: true,
        message: 'Client initialized',
        connected: this.connectionStatus.get(clientKey) === 'connected',
      };
    } catch (error) {
      const message = String(error?.message || error);
      const busy =
        /browser is already running for|user data directory is already in use|profile appears to be in use/i.test(
          message
        );
      console.error(
        'Error initializing WhatsApp:',
        busy ? 'WhatsApp profile already in use' : error
      );
      try {
        const failedKey = this._clientKey(deviceId, branchId);
        const failedClient = this.clients.get(failedKey);
        if (failedClient === client && client) {
          await this._retireClient(failedKey, client);
          this.connectionStatus.set(failedKey, 'auth_failed');
        }
      } catch (_) {
        /* Invalid identifiers never create sessions. */
      }
      if (busy) {
        return {
          status: false,
          connected: false,
          message: process.versions.electron
            ? 'WhatsApp is already in use. Close any other copy of Posnic, then refresh the connection. If this continues, exit Posnic from the tray and reopen it.'
            : 'WhatsApp is already in use on the server. Refresh the connection in a moment. If this continues, contact support.',
        };
      }
      if (
        /failed to launch the browser|error while loading shared libraries|does not point to an installed browser/i.test(
          message
        )
      ) {
        return {
          status: false,
          message: process.versions.electron
            ? 'WhatsApp could not start the browser. Check your Chrome or Edge installation and try again.'
            : 'WhatsApp could not start the browser on the server. Please contact support.',
          connected: false,
        };
      }
      if (error?.name === 'TimeoutError' || /Waiting failed: .*ms exceeded/i.test(message)) {
        return {
          status: false,
          message:
            'WhatsApp Web took too long to finish linking. Refresh the status before retrying. If this continues, contact support.',
          connected: false,
        };
      }
      return { status: false, message, connected: false };
    }
  }

  _recoverNavigationDuringInjection(client, clientKey) {
    // WhatsApp can reload while its web client is being attached. Retry that
    // attachment in the same browser; never create another login/session.
    if (typeof client.inject !== 'function') return;
    const inject = client.inject.bind(client);
    let firstLoad = true;
    client.inject = async (...args) => {
      const initial = firstLoad;
      firstLoad = false;
      for (let attempt = 0; ; attempt++) {
        try {
          // Debug.VERSION can appear before WhatsApp's auth modules finish loading.
          // The upstream injector dereferences Socket immediately; wait for it
          // in this same browser rather than failing a first-time connection.
          if (client.pupPage?.waitForFunction) {
            const waitUntilReady = (timeout) =>
              client.pupPage.waitForFunction(
                () => {
                  try {
                    // Runs in WhatsApp's page, not in Node.
                    // eslint-disable-next-line no-undef
                    const page = window;
                    if (
                      page.location?.origin === 'https://web.whatsapp.com' &&
                      /^\/login\/?$/.test(page.location.pathname)
                    ) {
                      const images = page.document.querySelectorAll(
                        'canvas[role="img"][aria-label]'
                      );
                      const image = images[0];
                      return (
                        images.length === 1 &&
                        image.offsetWidth > 0 &&
                        image.offsetHeight > 0 &&
                        image.width === image.height &&
                        image.width >= 100 &&
                        image.width <= 1024
                      );
                    }
                    const loadWebModule = page.require?.bind(page);
                    return !!(loadWebModule && loadWebModule('WAWebSocketModel')?.Socket);
                  } catch (_) {
                    return false;
                  }
                },
                { timeout, polling: 250 }
              );
            // Only refresh a stalled first load, before the connector installs
            // navigation listeners. Never reload during pairing or after login.
            if (initial && attempt === 0 && typeof client.pupPage.reload === 'function') {
              try {
                await waitUntilReady(25000);
              } catch (error) {
                if (error.name !== 'TimeoutError') throw error;
                await client.pupPage.reload({ waitUntil: 'load', timeout: 20000 });
                await waitUntilReady(40000);
              }
            } else {
              await waitUntilReady(90000);
            }
          }
          // The standalone login page has its own visible QR and no app socket.
          // Let whatsapp-web.js install its navigation listener. It invokes
          // inject again when the phone approves and the main app loads.
          if (clientKey && this.clients.get(clientKey) !== client) return;
          if (clientKey) {
            const page = client.pupPage;
            if (/^https:\/\/web\.whatsapp\.com\/login\/?(?:[?#]|$)/.test(page?.url?.() || '')) {
              if (this.connectionStatus.get(clientKey) === 'initializing') {
                this.loginPages.add(client);
                this.connectionStatus.set(clientKey, 'qr_ready');
              }
              return;
            }
            if (this.loginPages.delete(client)) {
              this.connectionStatus.set(clientKey, 'initializing');
            }
          }
          return await inject(...args);
        } catch (error) {
          if (
            attempt >= 2 ||
            !/Execution context was destroyed/i.test(String(error?.message || error))
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    };
  }

  // A disconnect can arrive before Chromium releases the profile. Detach
  // listeners immediately, then serialize reconnects behind our own cleanup.
  _retireClient(key, client) {
    if (this.clients.get(key) !== client) return this.closing.get(key);
    this._safeCleanupClient(key);
    const closing = Promise.resolve()
      .then(() => this._closeFailedClient(client))
      .catch(() => console.warn('[WHATSAPP] Browser cleanup did not complete'))
      .finally(() => {
        if (this.closing.get(key) === closing) this.closing.delete(key);
      });
    this.closing.set(key, closing);
    return closing;
  }

  async _closeFailedClient(client) {
    // A lost DevTools connection can make destroy() skip a still-running
    // browser. Close only the process owned by this failed client, preserving
    // its authentication files and every other shop/browser session.
    const browser = client.pupBrowser;
    const child = browser?.process?.();
    await client.destroy().catch(() => {});
    if (child && child.exitCode === null && !child.killed) {
      try {
        await browser.close();
      } catch (_) {
        /* Lost DevTools connection. */
      }
      if (child.exitCode === null && !child.killed) child.kill();
    }
    // kill() only requests termination. Allow Chromium to release the profile
    // before launching its replacement, even when close() lost its connection.
    if (child?.exitCode === null && child.signalCode == null && child.once) {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          child.removeListener('exit', done);
          resolve();
        };
        const timer = setTimeout(done, 3000);
        child.once('exit', done);
      });
    }
  }

  getQRCode(deviceId, branchId) {
    const clientKey = this._clientKey(deviceId, branchId);
    const client = this.clients.get(clientKey);
    if (client && this.loginPages.has(client)) return this._loginImage(clientKey, client);
    return this.qrCodes.get(clientKey) || null;
  }

  // Render only the current official login image in the authorized settings
  // view. Never persist it or reuse an earlier image after a navigation.
  async _loginImage(key, client) {
    const current = () =>
      this.clients.get(key) === client &&
      this.loginPages.has(client) &&
      this.connectionStatus.get(key) === 'qr_ready';
    if (!current()) return null;
    try {
      const image = await client.pupPage.evaluate(() => {
        // eslint-disable-next-line no-undef
        const page = window;
        if (
          page.location.origin !== 'https://web.whatsapp.com' ||
          !/^\/login\/?$/.test(page.location.pathname)
        )
          return null;
        const matches = page.document.querySelectorAll('canvas[role="img"][aria-label]');
        if (matches.length !== 1) return null;
        const canvas = matches[0];
        if (
          !canvas.offsetWidth ||
          !canvas.offsetHeight ||
          canvas.width !== canvas.height ||
          canvas.width < 100 ||
          canvas.width > 1024
        )
          return null;
        return canvas.toDataURL('image/png');
      });
      return current() && image?.startsWith('data:image/png;base64,') ? image : null;
    } catch {
      // The page can disappear mid-read when the phone approves.
      return null;
    }
  }

  // A preview may check for a saved link, but must never start a browser or QR flow.
  canResume(deviceId, branchId) {
    const key = this._clientKey(deviceId, branchId);
    return !this.clients.has(key) && fs.existsSync(path.join(this.sessionPath, `session-${key}`));
  }

  getConnectionStatus(deviceId, branchId) {
    const clientKey = this._clientKey(deviceId, branchId);
    return this.connectionStatus.get(clientKey) || 'not_initialized';
  }

  async logout(deviceId, branchId) {
    const clientKey = this._clientKey(deviceId, branchId);
    const pending = this.closing.get(clientKey);
    const closing = Promise.resolve(pending)
      .then(() => this._logoutClient(clientKey))
      .finally(() => {
        if (this.closing.get(clientKey) === closing) this.closing.delete(clientKey);
      });
    this.closing.set(clientKey, closing);
    return closing;
  }

  async _logoutClient(clientKey) {
    const client = this.clients.get(clientKey);
    try {
      if (client) {
        // Explicit logout owns cleanup. Its disconnect event must not race it.
        this._safeCleanupClient(clientKey);
        // whatsapp-web.js / puppeteer can throw errors like
        // "Attempted to use detached Frame" or "Target closed" if the
        // underlying Chromium page is already gone. For a "Disconnect"
        // action in the UI, these are safe to ignore - the user simply
        // wants the session cleared.
        try {
          await client.logout();
        } catch (err) {
          console.warn(
            '[WHATSAPP LOGOUT] Error during client.logout(), ignoring:',
            err?.message || err
          );
        }

        try {
          await client.destroy();
        } catch (err) {
          console.warn(
            '[WHATSAPP LOGOUT] Error during client.destroy(), ignoring:',
            err?.message || err
          );
        }
      }
    } finally {
      this._safeCleanupClient(clientKey, true);
    }

    // From a UX perspective, clicking "Disconnect" should succeed even if
    // the client was already disconnected or its frame was detached. We
    // therefore return a success status as long as our cleanup completed.
    return { status: true, message: 'Logged out successfully' };
  }

  _safeCleanupClient(clientKey, unlink = false) {
    // Always clean up our in-memory maps regardless of errors so that
    // the system sees this device as disconnected.
    clearTimeout(this.connectionTimers.get(clientKey));
    this.connectionTimers.delete(clientKey);
    this.clients.delete(clientKey);
    this.qrCodes.delete(clientKey);
    this.connectionStatus.delete(clientKey);

    // Preserve authentication on transient disconnects and browser replacement.
    if (!unlink) return;

    // Also attempt to remove the on-disk session folder. Any failure
    // here is logged but not surfaced to the user.
    try {
      const sessionDir = path.join(this.sessionPath, `session-${clientKey}`);
      if (fs.existsSync(sessionDir)) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
      }
    } catch (err) {
      console.warn(
        '[WHATSAPP LOGOUT] Error removing session directory, ignoring:',
        err?.message || err
      );
    }
  }

  async sendMessage(deviceId, branchId, phoneNumber, message, document) {
    if (require('../config/demo-mode').isDemoMode()) {
      return { status: false, message: require('../config/demo-mode').DEMO_BLOCKED_MESSAGE };
    }
    return this._sendLinkedMessage(deviceId, branchId, phoneNumber, message, document, true);
  }

  async _sendLinkedMessage(deviceId, branchId, phoneNumber, message, document, canRecover) {
    const clientKey = this._clientKey(deviceId, branchId);
    let client = this.clients.get(clientKey);
    // A process restart loses the client map, not the phone's saved link.
    // Resume only an existing session; never start a new QR flow as a side
    // effect of sending a receipt. initializeClient deduplicates concurrent
    // recovery, and the message itself is still submitted only once below.
    if (!client && fs.existsSync(path.join(this.sessionPath, `session-${clientKey}`))) {
      await this.initializeClient(deviceId, branchId);
      client = this.clients.get(clientKey);
      if (client && !(await this._waitForReady(clientKey))) {
        return {
          status: false,
          message:
            'WhatsApp is still reconnecting or needs a fresh phone link. No message was sent.',
        };
      }
    }

    if (!client) {
      return {
        status: false,
        message:
          'WhatsApp is not connected. Please go to Settings → WhatsApp Connection and connect your WhatsApp first.',
      };
    }

    if (
      ['initializing', 'authenticated'].includes(this.connectionStatus.get(clientKey)) &&
      !(await this._waitForReady(clientKey))
    ) {
      return {
        status: false,
        message: 'WhatsApp is still reconnecting or needs a fresh phone link. No message was sent.',
      };
    }
    let submitting = false;
    try {
      const state = await client.getState();
      if (state !== 'CONNECTED') {
        return {
          status: false,
          message:
            'WhatsApp connection lost. Please reconnect from Settings → WhatsApp Connection.',
        };
      }

      // WhatsApp IDs require digits only, even when the UI accepts E.164 + notation.
      const digits = String(phoneNumber || '')
        .replace(/@c\.us$/, '')
        .replace(/[\s()+-]/g, '');
      if (!/^[1-9]\d{7,14}$/.test(digits)) {
        return { status: false, message: 'Enter a valid phone number including country code.' };
      }
      // Desktop runtimes can omit npm postinstall patches. Restore the SDK's
      // message lookup before sending, so a successful send returns its ID.
      if (client.pupPage) {
        await client.pupPage.evaluate(require('../utils/whatsapp-msgkey-compat'));
      }
      const recipient = await client.getNumberId(digits);
      if (!recipient?._serialized) {
        return {
          status: false,
          message: 'This number could not be found on WhatsApp. Check the country code and number.',
        };
      }
      let chatId = recipient._serialized;
      if (chatId.endsWith('@c.us')) {
        const addresses = await client.getContactLidAndPhone([chatId]);
        const matched = addresses.find((address) => address.pn === chatId);
        if (matched?.lid) chatId = matched.lid;
      }
      if (chatId !== recipient._serialized && typeof client.getChatById === 'function') {
        // A linked-device ID can be known before its chat has synced.
        // Fall back to the verified phone address if the LID chat has not
        // synced. A first message need not have an existing phone chat:
        // sendMessage creates it. Never retry an actual send.
        let chat;
        try {
          chat = await client.getChatById(chatId);
        } catch (error) {
          if (lostBrowser(error)) throw error;
          chat = null;
        }
        if (!chat && chatId !== recipient._serialized) {
          chatId = recipient._serialized;
        }
      }
      // Sending a receipt must not mark incoming customer messages as read.
      let content = message;
      const options = { sendSeen: false };
      if (document) {
        if (!Buffer.isBuffer(document.buffer) || !document.buffer.length) {
          return {
            status: false,
            message: 'The bill PDF could not be prepared. Nothing was sent.',
          };
        }
        const { MessageMedia } = require('whatsapp-web.js');
        content = new MessageMedia(
          'application/pdf',
          document.buffer.toString('base64'),
          document.filename
        );
        options.sendMediaAsDocument = true;
        options.caption = message;
      }
      if (this.clients.get(clientKey) !== client) {
        return { status: false, message: 'WhatsApp connection changed. No message was sent.' };
      }
      submitting = true;
      const sent = await client.sendMessage(chatId, content, options);
      const messageId = sent?.id?._serialized || sent?.id?.$1;
      if (typeof messageId !== 'string' || !messageId) {
        return {
          status: false,
          uncertain: true,
          message:
            'WhatsApp did not return a message reference. Delivery is unconfirmed; check the chat before retrying.',
        };
      }
      return {
        status: true,
        message: 'Message sent successfully',
        messageId,
      };
    } catch (error) {
      if (lostBrowser(error)) {
        // Only replace our own dead browser. A concurrent logout or new link
        // must never redirect a pending receipt to a different account.
        const owned = this.clients.get(clientKey) === client;
        if (owned) await this._retireClient(clientKey, client);
        if (submitting) {
          return {
            status: false,
            uncertain: true,
            message: 'WhatsApp disconnected while sending. Check the chat before retrying.',
          };
        }
        if (owned && canRecover && !this.clients.has(clientKey)) {
          return this._sendLinkedMessage(deviceId, branchId, phoneNumber, message, document, false);
        }
        return {
          status: false,
          message:
            'WhatsApp disconnected. Check the linked phone before retrying. No message was sent.',
        };
      }
      console.error('Error sending message:', error);
      const failure = /No LID|toUserLid/i.test(error.message || '')
        ? 'WhatsApp could not resolve this recipient. Confirm the full phone number and let the linked device finish syncing before retrying.'
        : 'WhatsApp could not confirm sending. Check Message history and the recipient before retrying.';
      return { status: false, message: failure };
    }
  }

  _waitForReady(clientKey, timeoutMs = 45000) {
    const status = this.connectionStatus.get(clientKey);
    if (status === 'connected') return Promise.resolve(true);
    if (!['initializing', 'authenticated'].includes(status)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const finish = (ok) => {
        clearTimeout(timer);
        this.off('ready', ready);
        this.off('qr', failed);
        this.off('auth_failure', failed);
        this.off('disconnected', failed);
        resolve(ok);
      };
      const ready = (event) => {
        if (event.clientKey === clientKey) finish(true);
      };
      const failed = (event) => {
        if (event.clientKey === clientKey) finish(false);
      };
      this.on('ready', ready);
      this.on('qr', failed);
      this.on('auth_failure', failed);
      this.on('disconnected', failed);
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }
}

module.exports = new WhatsAppService();
