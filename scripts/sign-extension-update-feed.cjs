'use strict';
// Publisher tool: sign locally, then upload the output to the configured HTTPS channel.
const fs = require('node:fs'), crypto = require('node:crypto');
const [input, output] = process.argv.slice(2);
if (!input || !output || !process.env.POSNIC_EXTENSION_FEED_SIGNING_KEY_FILE) throw Error('Usage: node scripts/sign-extension-update-feed.cjs catalogue.json signed-catalogue.json (set POSNIC_EXTENSION_FEED_SIGNING_KEY_FILE)');
const privateKey = fs.readFileSync(process.env.POSNIC_EXTENSION_FEED_SIGNING_KEY_FILE);
const payload = JSON.stringify(JSON.parse(fs.readFileSync(input, 'utf8')));
const envelope = {payload,signature:crypto.sign(null,Buffer.from(payload),privateKey).toString('base64')};
require('../src/extension-update-feed').verify(envelope,crypto.createPublicKey(privateKey));
fs.writeFileSync(output,JSON.stringify(envelope)+'\n');
