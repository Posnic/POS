'use strict';

jest.mock('../../../src/utils/email', () => ({ resolveShopTransport: jest.fn() }));
const { resolveShopTransport } = require('../../../src/utils/email');
const { canEmail, deliver } = require('../../../src/services/document-email');

const to = 'cashier@example.test';
const pdf = Buffer.from('%PDF-1.4 synthetic');
const branch = { branch_name: 'Test Bakery' };
const sendMail = jest.fn();
async function run(fields = {}) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn(body => body) };
  const body = await deliver(res, branch, branch.branch_name, {
    filename: 'INV-100', title: 'Invoice INV-100', to, pdf_base64: pdf.toString('base64'), ...fields,
  });
  return { status: res.status.mock.calls[0]?.[0] || 200, body };
}

beforeEach(() => {
  jest.resetAllMocks();
  resolveShopTransport.mockReturnValue({ from: 'shop@example.test', transporter: { sendMail } });
});

test('sending requires both explicit branch write and the shop email permission', () => {
  const granted = (write, send_email) => canEmail({ access: { branch: { write }, messaging: { send_email } } });
  expect(canEmail(null)).toBe(false);
  expect(granted(false, true)).toBe(false);
  expect(granted(true, false)).toBe(false);
  expect(granted(true, 'true')).toBe(false);
  expect(granted(true, true)).toBe(true);
});

test.each([{ to: '' }, { to: 'a,b@example.test' }, { to: [to] }, { pdf_base64: 'invalid' }])(
  'invalid recipient or missing PDF cannot reach the mail service %#',
  async fields => {
    expect((await run(fields)).status).toBe(400);
    expect(resolveShopTransport).not.toHaveBeenCalled();
  }
);

test('development transport is never offered the document', async () => {
  resolveShopTransport.mockReturnValue({ transporter: { options: { jsonTransport: true }, sendMail } });
  expect((await run()).status).toBe(503);
  expect(sendMail).not.toHaveBeenCalled();
});

test.each([{}, { messageId: 'only' }, { accepted: ['wrong@example.test'] }, { accepted: [to], rejected: [to] }])(
  'no positive acknowledgement or wrong recipient needs review %#',
  async info => {
    sendMail.mockResolvedValue(info);
    expect((await run()).status).toBe(502);
    expect(sendMail).toHaveBeenCalledTimes(1);
  }
);

test('provider errors are not echoed or automatically retried', async () => {
  sendMail.mockRejectedValue(new Error('private provider details'));
  const result = await run();
  expect(result.status).toBe(502);
  expect(JSON.stringify(result)).not.toContain('private provider details');
  expect(sendMail).toHaveBeenCalledTimes(1);
});

test('exact PDF, branch and confirmed recipient are preserved', async () => {
  sendMail.mockResolvedValue({ accepted: [to], messageId: 'test' });
  expect((await run()).body.data).toEqual({ to, messageId: 'test' });
  expect(resolveShopTransport).toHaveBeenCalledWith(branch, { documentEmail: true });
  expect(sendMail.mock.calls[0][0]).toMatchObject({
    to, subject: 'Invoice INV-100 - Test Bakery', attachments: [{ filename: 'INV-100.pdf', content: pdf }],
  });
});
