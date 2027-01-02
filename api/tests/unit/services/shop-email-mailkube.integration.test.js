'use strict';

/*
 * Mailkube through the real mail pipeline.
 *
 * shop-email.test.js replaces axios with a mock, so the request it checks is
 * the one the test built by hand. Here axios is real: headers are merged,
 * the body is serialised and the timeout and redirect options travel as
 * configured. Only the network seam is stubbed, an adapter that records each
 * request and answers from a script. Nothing leaves the machine and every
 * key, address and PDF is synthetic.
 */

const axios = require('axios');
const { ObjectId } = require('mongodb');
const BaseModel = require('../../../src/models/base.model');

// Loading the runner builds models that connect to MongoDB on construction; no test here may reach one.
jest.mock('../../../src/models/base.model', () => {
  const Actual = jest.requireActual('../../../src/models/base.model');
  Actual.prototype.initializeDB = jest.fn(async () => {});
  return Actual;
});
jest.mock('../../../src/services/report-document.service', () => ({
  prepare: jest.fn(async () => ({
    buffer: Buffer.from('%PDF-test'),
    filename: 'summary.pdf',
    url: 'https://example.invalid/report.pdf',
  })),
  periodLabel: () => '1 Oct 2026 (UTC)',
}));

const {
  resolveShopTransport,
  resolveConfiguredShopTransport,
} = require('../../../src/utils/email');
const runner = require('../../../src/services/ask-posnic-runner.service');
const controller = require('../../../src/controllers/messaging.controller');
const schedules = require('../../../src/services/ask-posnic-schedule.service');

const key = 'mk_test_not_a_key';
const branch = { _id: new ObjectId(), branch_name: 'Synthetic outlet' };
const mkConfig = {
  email_provider: 'mailkube',
  email_method: 'api',
  email_api_key: key,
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
const ack = { status: 200, data: { id: 'mk-uuid', message_id: '<mk-uuid@msg.mailkube.com>' } };

let requests;
let answer;
let emailConfig;
let adapter;

beforeEach(() => {
  requests = [];
  answer = () => ack;
  emailConfig = mkConfig;
  adapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    requests.push({
      url: config.url,
      headers: config.headers.toJSON(),
      body: config.data ? JSON.parse(config.data) : undefined,
      timeout: config.timeout,
      maxRedirects: config.maxRedirects,
    });
    const reply = answer(config);
    if (reply instanceof Error) throw reply;
    const response = { statusText: '', headers: {}, config, ...reply };
    if (response.status >= 400)
      throw new axios.AxiosError('Request failed', 'ERR_BAD_REQUEST', config, null, response);
    return response;
  };
  jest.spyOn(BaseModel, 'getDb').mockResolvedValue({
    collection: () => ({ findOne: jest.fn(async () => ({ email_config: emailConfig })) }),
  });
  jest.spyOn(BaseModel, 'license', 'get').mockReturnValue('tenant');
});

afterEach(() => {
  axios.defaults.adapter = adapter;
  jest.restoreAllMocks();
});

const decodePdf = (attachment) => Buffer.from(attachment.content, 'base64').toString();

describe('Mailkube through the shop email pipeline', () => {
  test('a bill goes out through resolveShopTransport with its PDF', async () => {
    const { transporter, from } = resolveShopTransport({ ...branch, ...mkConfig });
    expect(from).toBe('shop@example.com');
    const result = await transporter.sendMail(mail);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.url).toBe('https://api.mailkube.com/mta/v1/emails');
    expect(request.headers).toMatchObject({
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    });
    expect(request.headers['User-Agent']).toMatch(/^Posnic\/\d+\.\d+\.\d+/);
    expect(request).toMatchObject({ timeout: 30000, maxRedirects: 0 });
    expect(request.body).toMatchObject({
      to: ['customer@example.com'],
      subject: 'Receipt',
      text: 'Total 420',
      html: '<b>Total 420</b>',
    });
    expect(request.body.attachments).toHaveLength(1);
    expect(request.body.attachments[0]).toMatchObject({
      filename: 'bill.pdf',
      content_type: 'application/pdf',
    });
    expect(decodePdf(request.body.attachments[0])).toBe('%PDF-test');
    expect(result).toMatchObject({ messageId: 'mk-uuid', accepted: ['customer@example.com'] });
  });

  test('a scheduled report goes out through deliver() with its PDF', async () => {
    const schedule = {
      _id: '64a000000000000000000001',
      report: 'sales',
      destination: 'owner@example.com',
      license: 'tenant',
      branch_id: String(branch._id),
      user_id: 'owner',
      running_claim: 'claim',
    };
    const report = { answer: 'Sales are 10.', metrics: [], branch, source: 'Sales report' };
    const receipt = await runner.deliver(schedule, report);
    expect(receipt).toEqual({ status: 'sent', provider: 'mailkube', reference: 'mk-uuid' });
    expect(requests).toHaveLength(1);
    expect(requests[0].body.to).toEqual(['owner@example.com']);
    expect(requests[0].body.attachments).toHaveLength(1);
    expect(requests[0].body.attachments[0]).toMatchObject({
      filename: 'summary.pdf',
      content_type: 'application/pdf',
    });
    expect(decodePdf(requests[0].body.attachments[0])).toBe('%PDF-test');
  });

  test('the schedule service accepts the Mailkube receipt of a due report', async () => {
    const dueId = '64f9a1c2e3b4d5e6f7000009';
    const row = {
      _id: dueId,
      report: 'sales',
      frequency: 'daily',
      hour: 8,
      timezone: 'UTC',
      destination: 'owner@example.com',
      next_run_at: new Date('2026-10-01T08:00:00Z'),
    };
    const collection = {
      find: jest.fn((filter) => ({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        // A due schedule, not an interrupted preparation
        toArray: jest.fn(async () => (filter.run_phase ? [] : [row])),
      })),
      findOneAndUpdate: jest.fn(async (filter, update) => ({ ...row, ...update.$set })),
      updateOne: jest.fn(async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 })),
      updateMany: jest.fn(async () => ({ acknowledged: true })),
    };
    jest.spyOn(BaseModel.prototype, 'getCollection').mockResolvedValue(collection);
    const deliver = (claim, report) =>
      runner.deliver({ ...claim, license: 'tenant', branch_id: String(branch._id) }, report);
    const result = await schedules.runDue(
      { licenseId: 'tenant', branchId: String(branch._id) },
      async () => ({ answer: 'Sales are 10.', metrics: [], branch, source: 'Sales report' }),
      deliver,
      new Date('2026-10-01T09:00:00Z')
    );
    expect(result).toEqual([{ id: dueId, status: 'sent' }]);
    expect(requests).toHaveLength(1);
    const final = collection.updateOne.mock.calls.find((call) => call[1].$set.last_status);
    expect(final[1].$set.last_status).toBe('sent');
  });

  test('a rejected key surfaces as HTTP 403 and leaks nowhere', async () => {
    answer = () => ({ status: 403, data: { error: 'invalid_api_key', detail: key } });
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      jest.spyOn(console, m).mockImplementation(() => {})
    );
    const { transporter } = resolveShopTransport({ ...branch, ...mkConfig });
    const failures = [
      await transporter.sendMail(mail).catch((e) => e),
      await runner
        .deliver(
          {
            _id: '64a000000000000000000001',
            report: 'sales',
            destination: 'owner@example.com',
            license: 'tenant',
            branch_id: String(branch._id),
            user_id: 'owner',
            running_claim: 'claim',
          },
          { answer: 'Sales are 10.', metrics: [], branch, source: 'Sales report' }
        )
        .catch((e) => e),
    ];
    for (const error of failures) {
      expect(error.message).toContain('HTTP 403');
      for (const text of [error.message, error.stack, String(error), JSON.stringify(error)])
        expect(text).not.toContain(key);
      expect(error.cause).toBeUndefined();
      expect(Object.values(error)).not.toContain(key);
    }
    expect(requests).toHaveLength(2);
    for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
  });

  test('the test-email endpoint answers its fixed 400 text and no key', async () => {
    answer = () => ({ status: 403, data: { error: 'invalid_api_key', detail: key } });
    jest.spyOn(BaseModel, 'getDb').mockResolvedValue({
      collection: (name) => ({
        findOne: jest.fn(async () =>
          name === 'branches' ? branch : { email_config: emailConfig }
        ),
      }),
    });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      jest.spyOn(console, m).mockImplementation(() => {})
    );
    await controller.testEmail(
      {
        user: { usertype: 'super_admin', branch_id: String(branch._id) },
        body: { to: 'owner@example.com' },
        headers: {},
        query: {},
        params: {},
      },
      res
    );
    expect(requests).toHaveLength(1);
    expect(res.status).toHaveBeenCalledWith(400);
    const sent = JSON.stringify(res.json.mock.calls);
    expect(sent).toContain('Could not confirm email submission');
    expect(sent).not.toContain(key);
    for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
  });

  test('a timeout is an uncertain submission and is not retried', async () => {
    answer = () => new axios.AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED');
    const { transporter } = resolveShopTransport({ ...branch, ...mkConfig });
    await expect(transporter.sendMail(mail)).rejects.toThrow(/could not be confirmed/);
    expect(requests).toHaveLength(1);
  });

  test('a 200 without an id is not an acceptance', async () => {
    answer = () => ({ status: 200, data: {} });
    const { transporter } = resolveShopTransport({ ...branch, ...mkConfig });
    await expect(transporter.sendMail(mail)).rejects.toThrow(/did not confirm/);
  });

  test.each([
    ['brevo', 'https://api.brevo.com/v3/smtp/email', 'api-key'],
    ['sendgrid', 'https://api.sendgrid.com/v3/mail/send', 'Authorization'],
    ['postmark', 'https://api.postmarkapp.com/email', 'X-Postmark-Server-Token'],
    ['resend', 'https://api.resend.com/emails', 'Authorization'],
  ])('%s keeps its endpoint and credential header and sets no User-Agent', async (p, url, name) => {
    answer = () => ({ status: 200, data: { id: 'neighbour-id' } });
    const { transporter } = resolveShopTransport({ ...branch, ...mkConfig, email_provider: p });
    await transporter.sendMail(mail);
    expect(requests[0].url).toBe(url);
    expect(requests[0].headers[name]).toContain(key);
    expect(requests[0].headers['User-Agent']).toBeUndefined();
  });

  test('SMTP still resolves to a nodemailer transport', () => {
    const { transporter } = resolveShopTransport({
      ...branch,
      email_provider: 'mailkube',
      email_method: 'smtp',
      email_smtp_host: 'smtp.example.invalid',
      email_smtp_port: '587',
      email_smtp_username: 'shop@example.com',
      email_smtp_password: 'secret',
      email_smtp_from: 'shop@example.com',
    });
    expect(typeof transporter.sendMail).toBe('function');
    expect(transporter.options.emailApi).toBeUndefined();
    expect(requests).toHaveLength(0);
    transporter.close();
  });

  test('a shop with no email settings stays on the platform path and sends nothing', async () => {
    emailConfig = {};
    // The platform transport announces its console fallback when no SMTP credentials are set.
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const resolved = await resolveConfiguredShopTransport(branch);
    expect(resolved.shopOwned).toBe(false);
    expect(resolved.transporter.options.emailApi).toBeUndefined();
    expect(requests).toHaveLength(0);
    if (resolved.transporter.close) resolved.transporter.close();
  });
});
