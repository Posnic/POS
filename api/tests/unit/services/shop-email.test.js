'use strict';
const axios = require('axios');
jest.mock('axios', () => ({ post: jest.fn() }));
const {
  resolve,
  settingsUpdate,
  publicConfig,
  read,
  save,
} = require('../../../src/services/shop-email');
const smtp = {
  email_provider: 'custom',
  email_method: 'smtp',
  email_encryption: 'starttls',
  email_smtp_host: 'smtp.example.com',
  email_smtp_port: '587',
  email_smtp_username: 'shop@example.com',
  email_smtp_password: 'secret',
  email_smtp_from: 'shop@example.com',
};
const mail = {
  from: 'Shop <shop@example.com>',
  to: 'Customer <customer@example.com>',
  subject: 'Receipt',
  text: 'Total 420',
  html: '<b>Total 420</b>',
  attachments: [
    { filename: 'bill.pdf', content: Buffer.from('%PDF-test'), contentType: 'application/pdf' },
  ],
};
beforeEach(() => jest.clearAllMocks());
test('explicit SMTP enforces TLS and bounded waits', () => {
  const t = resolve(smtp).transporter;
  expect(t.options).toMatchObject({
    port: 587,
    secure: false,
    requireTLS: true,
    socketTimeout: 30000,
    tls: { minVersion: 'TLSv1.2' },
  });
  t.close();
  expect(() => resolve({ ...smtp, email_smtp_port: '465' })).toThrow(/SSL/);
  expect(() => resolve({ ...smtp, email_smtp_password: '' })).toThrow(/password/);
  const tls = resolve({ ...smtp, email_smtp_port: '465', email_encryption: 'tls' }).transporter;
  expect(tls.options.secure).toBe(true);
  tls.close();
});
test('platform and unset preserve legacy fallback; unsupported API cannot fall through', () => {
  expect(resolve({})).toBeNull();
  expect(resolve({ ...smtp, email_method: 'platform' })).toBeNull();
  expect(() => resolve({ ...smtp, email_method: 'api', email_api_key: 'secret' })).toThrow(
    /does not support/
  );
});
test('credentials are write-only and blank preserves same-provider secrets', () => {
  const c = {
    ...smtp,
    email_api_key: 'key',
    email_oauth_client_secret: 'client-secret',
    email_oauth_refresh_token: 'token',
  };
  const pub = publicConfig(c);
  expect(JSON.stringify(pub)).not.toContain('client-secret');
  expect(pub.email_smtp_password).toBeUndefined();
  expect(pub.secrets_configured.email_api_key).toBe(true);
  expect(
    settingsUpdate({ email_provider: 'custom', email_api_key: '' }, smtp).email_api_key
  ).toBeUndefined();
  expect(settingsUpdate({ email_provider: 'brevo', email_api_key: '' }, smtp).email_api_key).toBe(
    ''
  );
  expect(
    settingsUpdate({ email_provider: 'custom' }, { email_smtp_host: 'old.example.com' })
      .email_smtp_password
  ).toBeUndefined();
});
test.each(['brevo', 'sendgrid', 'postmark', 'resend'])(
  '%s API sends PDF bytes and requires an acknowledgement',
  async (provider) => {
    const body = { messageId: 'brevo-id', MessageID: 'postmark-id', id: 'resend-id' };
    axios.post.mockResolvedValue({
      data: body,
      headers: { 'x-message-id': 'sendgrid-id' },
      status: 202,
    });
    const sender = resolve({
      ...smtp,
      email_method: 'api',
      email_provider: provider,
      email_api_key: 'key',
    }).transporter;
    const result = await sender.sendMail(mail);
    expect(result.accepted).toEqual(['customer@example.com']);
    expect(result.messageId).toBeTruthy();
    const [url, payload, options] = axios.post.mock.calls[0];
    expect(url.startsWith('https://')).toBe(true);
    expect(options).toMatchObject({ timeout: 30000, maxRedirects: 0 });
    expect(JSON.stringify(payload)).toContain(Buffer.from('%PDF-test').toString('base64'));
    expect(JSON.stringify(payload)).toContain('bill.pdf');
    expect(JSON.stringify(payload)).not.toContain('"key"');
    axios.post.mockResolvedValue({ data: {}, headers: {}, status: 200 });
    await expect(sender.sendMail(mail)).rejects.toThrow(/did not confirm/);
  }
);
test('API failure never leaks keys, redirects or retries', async () => {
  axios.post.mockRejectedValue({
    message: 'secret-token',
    config: { headers: { Authorization: 'secret-token' } },
    response: { status: 403 },
  });
  const sender = resolve({
    ...smtp,
    email_method: 'api',
    email_provider: 'brevo',
    email_api_key: 'secret-token',
  }).transporter;
  await expect(sender.sendMail(mail)).rejects.toThrow('HTTP 403');
  expect(axios.post).toHaveBeenCalledTimes(1);
  await expect(sender.sendMail({ ...mail, attachments: [{ path: 'C:/secret' }] })).rejects.toThrow(
    /file data/
  );
});
test('Microsoft requires OAuth and does not fall back to passwords', () => {
  expect(() => resolve({ ...smtp, email_provider: 'outlook' })).toThrow(/OAuth/);
});
test('email settings use existing local-only messaging authority and retain other channels', async () => {
  const BaseModel = require('../../../src/models/base.model');
  const { ObjectId } = require('mongodb');
  const branch = { _id: new ObjectId(), ...smtp };
  const updateOne = jest.fn().mockResolvedValue({});
  const findOne = jest.fn().mockResolvedValue({ email_config: smtp });
  const db = { collection: jest.fn().mockReturnValue({ findOne, updateOne }) };
  const dbSpy = jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
  const licenseSpy = jest.spyOn(BaseModel, 'license', 'get').mockReturnValue('tenant');
  try {
    expect(await read(branch)).toEqual(smtp);
    await save(branch, { ...smtp, email_smtp_password: '' });
    expect(db.collection).toHaveBeenCalledWith('messaging_settings');
    const [filter, update] = updateOne.mock.calls[0];
    expect(filter.license).toEqual({ $eq: 'tenant' });
    expect(String(filter.branch_id)).toBe(String(branch._id));
    expect(update.$set.email_config.email_smtp_password).toBe('secret');
    expect(update.$set.sms_config).toBeUndefined();
  } finally {
    dbSpy.mockRestore();
    licenseSpy.mockRestore();
  }
});

test('Microsoft refreshes OAuth through a fixed endpoint and sends with the returned token', async () => {
  const nodemailer = require('nodemailer');
  const sendMail = jest
    .fn()
    .mockResolvedValue({ messageId: 'smtp-id', accepted: ['customer@example.com'] });
  const spy = jest.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail });
  axios.post.mockResolvedValue({ data: { access_token: 'fresh-access-token' } });
  try {
    const transport = resolve({
      ...smtp,
      email_provider: 'outlook',
      email_oauth_client_id: 'client',
      email_oauth_client_secret: 'client-secret',
      email_oauth_refresh_token: 'refresh',
    }).transporter;
    await transport.sendMail(mail);
    expect(axios.post.mock.calls[0][0]).toBe(
      'https://login.microsoftonline.com/common/oauth2/v2.0/token'
    );
    expect(spy.mock.calls[0][0].auth).toEqual({
      type: 'OAuth2',
      user: smtp.email_smtp_username,
      accessToken: 'fresh-access-token',
    });
    expect(sendMail).toHaveBeenCalledWith(mail);
  } finally {
    spy.mockRestore();
  }
});
test('test-email and email-settings reject staff and malformed recipients without accessing providers', async () => {
  const controller = require('../../../src/controllers/messaging.controller');
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.emailSettings({ user: { usertype: 'cashier' } }, res);
  expect(res.status).toHaveBeenCalledWith(403);
  res.status.mockClear();
  await controller.testEmail({ user: { usertype: 'cashier' }, body: { to: 'x@example.com' } }, res);
  expect(res.status).toHaveBeenCalledWith(403);
  res.status.mockClear();
  await controller.testEmail(
    { user: { usertype: 'super_admin' }, body: { to: 'one@example.com,two@example.com' } },
    res
  );
  expect(res.status).toHaveBeenCalledWith(400);
  expect(axios.post).not.toHaveBeenCalled();
});

describe('Mailkube email API', () => {
  const key = 'mk_test_not_a_key';
  const config = { ...smtp, email_method: 'api', email_provider: 'mailkube', email_api_key: key };
  const accepted = {
    data: { id: 'mk-uuid', message_id: '<mk-uuid@msg.mailkube.com>' },
    headers: {},
    status: 200,
  };
  const sender = () => resolve(config).transporter;
  let version;
  beforeEach(() => {
    version = process.env.POSNIC_APP_VERSION;
  });
  afterEach(() => {
    if (version === undefined) delete process.env.POSNIC_APP_VERSION;
    else process.env.POSNIC_APP_VERSION = version;
  });

  test('resolves to an API transport and leaves SMTP alone', () => {
    expect(require('../../../src/services/shop-email').API_PROVIDERS).toContain('mailkube');
    expect(sender().options.emailApi).toBe('mailkube');
    expect(() => resolve({ ...config, email_api_key: '' })).toThrow('Add your email API key');
    const viaSmtp = resolve({ ...smtp, email_provider: 'mailkube' }).transporter;
    expect(viaSmtp.options).toMatchObject({ port: 587, requireTLS: true });
    viaSmtp.close();
  });

  test('posts the message to the Mailkube endpoint with the key and a Posnic User-Agent', async () => {
    axios.post.mockResolvedValue(accepted);
    await sender().sendMail(mail);
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, payload, options] = axios.post.mock.calls[0];
    expect(url).toBe('https://api.mailkube.com/mta/v1/emails');
    expect(options.headers.Authorization).toBe(`Bearer ${key}`);
    expect(options.headers['User-Agent']).toMatch(/^Posnic\/\d+\.\d+\.\d+/);
    expect(options).toMatchObject({ timeout: 30000, maxRedirects: 0 });
    expect(payload).toMatchObject({
      from: 'Shop <shop@example.com>',
      to: ['customer@example.com'],
      subject: 'Receipt',
      html: '<b>Total 420</b>',
      text: 'Total 420',
    });
  });

  test('sends PDF attachments as base64 with their content type', async () => {
    axios.post.mockResolvedValue(accepted);
    const text = { filename: 'note.txt', content: 'h\u00e9llo', encoding: 'utf8' };
    await sender().sendMail({ ...mail, attachments: [...mail.attachments, text] });
    const { attachments } = axios.post.mock.calls[0][1];
    expect(attachments).toEqual([
      {
        filename: 'bill.pdf',
        content: Buffer.from('%PDF-test').toString('base64'),
        content_type: 'application/pdf',
      },
      {
        filename: 'note.txt',
        content: Buffer.from('h\u00e9llo').toString('base64'),
        content_type: 'application/octet-stream',
      },
    ]);
    expect(Buffer.from(attachments[0].content, 'base64').toString()).toBe('%PDF-test');
    for (const attachment of [{ path: 'C:/secret' }, { href: 'https://example.com/a.pdf' }, {}]) {
      await expect(sender().sendMail({ ...mail, attachments: [attachment] })).rejects.toThrow(
        'Email attachments must contain file data.'
      );
    }
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test('returns the id Mailkube accepted the message under', async () => {
    axios.post.mockResolvedValue(accepted);
    await expect(sender().sendMail(mail)).resolves.toEqual({
      messageId: 'mk-uuid',
      accepted: ['customer@example.com'],
      rejected: [],
    });
  });

  test('an answer without an id, or no answer at all, is not an acceptance', async () => {
    axios.post.mockResolvedValue({ data: {}, headers: {}, status: 200 });
    await expect(sender().sendMail(mail)).rejects.toThrow(/did not confirm/);
    axios.post.mockRejectedValue({ message: 'timeout of 30000ms exceeded', code: 'ECONNABORTED' });
    await expect(sender().sendMail(mail)).rejects.toThrow(/could not be confirmed/);
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  test('a rejected key surfaces as HTTP 403 without the key, and is not retried', async () => {
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      jest.spyOn(console, m).mockImplementation(() => {})
    );
    axios.post.mockRejectedValue({
      message: `Request failed with ${key}`,
      config: { headers: { Authorization: `Bearer ${key}` } },
      response: { status: 403, data: { error: 'invalid_api_key', detail: key } },
    });
    try {
      const error = await sender()
        .sendMail(mail)
        .catch((e) => e);
      expect(error.message).toContain('HTTP 403');
      for (const text of [error.message, error.stack, String(error), JSON.stringify(error)])
        expect(text).not.toContain(key);
      expect(error.cause).toBeUndefined();
      expect(axios.post).toHaveBeenCalledTimes(1);
      for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
    } finally {
      logs.forEach((spy) => spy.mockRestore());
    }
  });

  test('identifies Posnic by its app version', async () => {
    axios.post.mockResolvedValue(accepted);
    process.env.POSNIC_APP_VERSION = '9.8.7';
    await sender().sendMail(mail);
    expect(axios.post.mock.calls[0][2].headers['User-Agent']).toBe('Posnic/9.8.7');
    delete process.env.POSNIC_APP_VERSION;
    await sender().sendMail(mail);
    expect(axios.post.mock.calls[1][2].headers['User-Agent']).toMatch(/^Posnic\/\d+\.\d+\.\d+/);
  });

  test('sends a bare Posnic User-Agent when the version is unknown', async () => {
    let isolated, isolatedAxios;
    jest.isolateModules(() => {
      jest.doMock('../../../src/utils/runtime-info', () => ({ resolveAppVersion: () => null }));
      isolatedAxios = require('axios');
      isolated = require('../../../src/services/shop-email');
    });
    jest.dontMock('../../../src/utils/runtime-info');
    isolatedAxios.post.mockResolvedValue(accepted);
    await isolated.resolve(config).transporter.sendMail(mail);
    expect(isolatedAxios.post.mock.calls[0][2].headers['User-Agent']).toBe('Posnic');
  });

  test('the key stays write-only and a provider change clears the old one', () => {
    expect(
      settingsUpdate({ email_provider: 'mailkube', email_api_key: '' }, smtp).email_api_key
    ).toBe('');
    const pub = publicConfig(config);
    expect(JSON.stringify(pub)).not.toContain(key);
    expect(pub.secrets_configured.email_api_key).toBe(true);
  });
});
