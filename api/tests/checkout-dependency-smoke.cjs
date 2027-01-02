'use strict';

// Run with node --test after npm ci. Exercise the real parser and request
// serializer offline, outside Jest's mocked transports and HTML converter.
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('the API can convert a branded email to plain text without delivery', async () => {
  const { Email } = require('../src/utils/email');
  const message = new Email(
    { name: 'Tea&Coffee', email: 'cashier@example.invalid' },
    'https://example.invalid/dashboard'
  );
  let captured;
  message.newTransport = () => ({
    async sendMail(mail) {
      captured = mail;
      return {};
    },
  });
  await message.sendWelcome();
  assert.match(captured.html, /Tea&amp;Coffee/);
  assert.match(captured.text, /Tea&Coffee/);
  assert.match(captured.text, /example\.invalid\/dashboard/);
  assert.doesNotMatch(captured.text, /<table|<p[ >]/i);
});

test('the API HTTP client serializes multilingual JSON without contacting a provider', async () => {
  const axios = require('axios');
  const body = { reference: 'கடை ١٢', amount: '40.00' };
  const response = await axios.post('https://example.invalid/receipt', body, {
    maxRedirects: 0,
    adapter: async (config) => {
      assert.equal(config.maxRedirects, 0);
      assert.deepEqual(JSON.parse(config.data), body);
      return { data: '{"accepted":true}', status: 200, headers: {}, config };
    },
  });
  assert.deepEqual(response.data, { accepted: true });
});
