'use strict';

// Converse sends native schemas alongside the user message. Only omit
// duplicated hints when this turn's authorized schemas supply those values.
function nativeReportPrompt(prompt, tools) {
  if (!tools?.length) return prompt;
  let body;
  try {
    body = JSON.parse(prompt);
  } catch {
    return prompt;
  }
  if (typeof body?.question !== 'string') return prompt;
  const specs = new Map(tools.map(({ toolSpec }) => [toolSpec?.name, toolSpec]));
  const properties = (name) => specs.get(name)?.inputSchema?.json?.properties;
  const covered = (values, options) =>
    Array.isArray(values) &&
    Array.isArray(options) &&
    values.every((value) => typeof value === 'string' && options.includes(value));
  const report = properties('report');
  if (covered(body.otherReportKeys, report?.report?.enum)) delete body.otherReportKeys;
  if (covered(body.periods, report?.period?.enum)) delete body.periods;
  if (covered(body.availableActionTools, [...specs.keys()])) delete body.availableActionTools;
  const expiry = body.expiryReport;
  if (
    expiry &&
    typeof expiry.description === 'string' &&
    expiry.description === specs.get('stock_expiry')?.description
  ) {
    delete expiry.description;
    if (covered(expiry.periods, properties('stock_expiry')?.period?.enum)) delete expiry.periods;
  }
  return JSON.stringify(body);
}

// The credit ledger assumes three characters per token. Bound text by UTF-8
// bytes instead, including the native tools that are separate from the prompt.
function managedInputAllowance({ prompt, system, tools, feature }) {
  const text = feature === 'assist_report_routing' ? nativeReportPrompt(prompt, tools) : prompt;
  const schema = tools?.length ? JSON.stringify({ tools, toolChoice: { any: {} } }) : '';
  return (
    128 +
    Buffer.byteLength(text) +
    Buffer.byteLength(String(system || '')) +
    Buffer.byteLength(schema)
  );
}

module.exports = { managedInputAllowance, nativeReportPrompt };
