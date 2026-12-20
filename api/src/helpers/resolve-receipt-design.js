'use strict';
const design = require('./receipt-design');
const QRCode = require('qrcode');

// The preview and the persisted image must encode the same plain text.
// Generating pixels never fetches an address in the payload.
function receiptQr(text) {
  return QRCode.toDataURL(text, { width: 384, margin: 4, errorCorrectionLevel: 'M' });
}

async function populateQr(blocks) {
  const cache = new Map();
  for (const block of blocks) {
    if (block.type !== 'qr') continue;
    if (!cache.has(block.text)) cache.set(block.text, await receiptQr(block.text));
    block.src = cache.get(block.text);
  }
}

async function resolveReceiptDesign(value) {
  const result = design.normalize(value);
  await populateQr(Object.values(result.layouts).flatMap(layout => layout.blocks));
  return result;
}
module.exports = { resolveReceiptDesign, populateQr, receiptQr };
