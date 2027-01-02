'use strict';
const fs = require('node:fs');

module.exports = async function authorBatch(file, { model, system, prompt }, ask, client) {
  // Claim the batch before inference. Only the creator can write it. A
  // partial record from an interrupted run must fail validation on resume.
  let fd, raw;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    raw = fs.readFileSync(file, 'utf8');
  }
  if (fd !== undefined) {
    try {
      const batch = await ask({ model, system, prompt, maxOutputTokens: 3000 }, client);
      raw = JSON.stringify({ model, prompt, system, ...batch });
      fs.writeFileSync(fd, raw);
    } finally {
      fs.closeSync(fd);
    }
  }

  return raw;
};
