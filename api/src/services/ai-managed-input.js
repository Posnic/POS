'use strict';

// The credit ledger assumes three characters per token. Bound text by UTF-8
// bytes instead, including the native tools that are separate from the prompt.
function managedInputAllowance({ prompt, system, tools }) {
  const schema = tools?.length ? JSON.stringify({ tools, toolChoice: { any: {} } }) : '';
  return 128 + Buffer.byteLength(prompt) + Buffer.byteLength(String(system || '')) +
    Buffer.byteLength(schema);
}

module.exports = { managedInputAllowance };
