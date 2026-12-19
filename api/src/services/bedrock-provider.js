'use strict';

const {
  BedrockRuntimeClient,
  ConverseCommand,
  InvokeModelCommand,
} = require('@aws-sdk/client-bedrock-runtime');
const { fromIni } = require('@aws-sdk/credential-provider-ini');
const DEFAULT_MODEL = 'global.amazon.nova-2-lite-v1:0';
const EMBEDDING_MODEL = 'amazon.titan-embed-text-v2:0';
const EMBEDDING_DIMENSIONS = 256;

function clientConfig() {
  return {
    region: process.env.AWS_REGION || 'ap-south-1',
    maxAttempts: 1,
    ...(process.env.POSNIC_MANAGED_AI_AWS_PROFILE
      ? { credentials: fromIni({ profile: process.env.POSNIC_MANAGED_AI_AWS_PROFILE }) }
      : {}),
  };
}

async function embed(text, clientOverride) {
  // At most one conservative byte per token: even non-English text stays below
  // Titan's 8,192-token input limit. Never silently truncate an indexed passage.
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > 8000)
    throw new Error('Embedding text must contain between 1 and 8,000 UTF-8 bytes.');
  const runtime = clientOverride ? null : acquireRuntime();
  const client = clientOverride || runtime.client;
  try {
    const response = await client.send(
      new InvokeModelCommand({
        modelId: EMBEDDING_MODEL,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          inputText: text,
          dimensions: EMBEDDING_DIMENSIONS,
          normalize: true,
          embeddingTypes: ['float'],
        }),
      }),
      { abortSignal: AbortSignal.timeout(30000) }
    );
    const data = JSON.parse(Buffer.from(response.body).toString('utf8'));
    const vector = data.embedding;
    if (
      !Array.isArray(vector) ||
      vector.length !== EMBEDDING_DIMENSIONS ||
      !vector.every(Number.isFinite) ||
      !vector.some((value) => value !== 0) ||
      !Number.isInteger(data.inputTextTokenCount) ||
      data.inputTextTokenCount < 1 ||
      data.inputTextTokenCount > 8192
    )
      throw new Error('Invalid embedding response.');
    return { vector, tokensIn: data.inputTextTokenCount, tokensOut: 0, model: EMBEDDING_MODEL };
  } finally {
    releaseRuntime(runtime);
  }
}

// Reuse only the managed SDK transport. Requests, results and usage stay per call.
// Retire a previous region/profile after its last outstanding call completes.
let current;
function acquireRuntime() {
  const key = JSON.stringify([
    process.env.AWS_REGION || 'ap-south-1',
    process.env.POSNIC_MANAGED_AI_AWS_PROFILE || process.env.AWS_PROFILE || '',
    Boolean(process.env.POSNIC_MANAGED_AI_AWS_PROFILE),
  ]);
  if (current?.key !== key) {
    const previous = current;
    current = { key, client: new BedrockRuntimeClient(clientConfig()), active: 0 };
    if (previous && !previous.active) previous.client.destroy();
  }
  current.active++;
  return current;
}

function releaseRuntime(runtime) {
  if (runtime && --runtime.active === 0 && runtime !== current) runtime.client.destroy();
}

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
    Array.isArray(values) && Array.isArray(options) &&
    values.every((value) => typeof value === 'string' && options.includes(value));
  const report = properties('report');
  if (covered(body.otherReportKeys, report?.report?.enum)) delete body.otherReportKeys;
  if (covered(body.periods, report?.period?.enum)) delete body.periods;
  if (covered(body.availableActionTools, [...specs.keys()])) delete body.availableActionTools;
  const expiry = body.expiryReport;
  if (expiry && typeof expiry.description === 'string' &&
      expiry.description === specs.get('stock_expiry')?.description) {
    delete expiry.description;
    if (covered(expiry.periods, properties('stock_expiry')?.period?.enum)) delete expiry.periods;
  }
  return JSON.stringify(body);
}

async function ask(
  { prompt, system, images = [], tools, feature, effort, model = DEFAULT_MODEL, maxOutputTokens = 1000 },
  clientOverride = undefined
) {
  // SSO locally; a workload role or dedicated server profile in production.
  // Never copy SSO tokens into tenant settings or return credentials to clients.
  const content = images.map((image) => ({
    image: {
      format: image.mimeType.replace('image/', '').replace('jpg', 'jpeg'),
      source: { bytes: Buffer.from(image.data, 'base64') },
    },
  }));
  const text = feature === 'assist_report_routing' ? nativeReportPrompt(prompt, tools) : prompt;
  content.push({ text });
  const runtime = clientOverride ? null : acquireRuntime();
  const client = clientOverride || runtime.client;
  try {
    const result = await client.send(
      new ConverseCommand({
        modelId: model || DEFAULT_MODEL,
        messages: [{ role: 'user', content }],
        ...(system ? { system: [{ text: String(system).slice(0, 16000) }] } : {}),
        ...(tools?.length ? { toolConfig: { tools, toolChoice: { any: {} } } } : {}),
        ...(model === DEFAULT_MODEL && ['low', 'medium'].includes(effort)
          ? {
              additionalModelRequestFields: {
                reasoningConfig: { type: 'enabled', maxReasoningEffort: effort },
              },
            }
          : {}),
        inferenceConfig: {
          maxTokens:
            effort && model === DEFAULT_MODEL ? 4000 : Math.min(4000, Math.max(1, maxOutputTokens)),
          temperature: 0,
        },
      }),
      { abortSignal: AbortSignal.timeout(90000) }
    );
    const chosen =
      tools?.length && result.output?.message?.content?.find((part) => part.toolUse)?.toolUse;
    return {
      text: chosen
        ? JSON.stringify({ toolUse: { name: chosen.name, input: chosen.input } })
        : (result.output?.message?.content || [])
            .map((part) => part.text || '')
            .join('')
            .trim(),
      tokensIn: result.usage?.inputTokens,
      tokensOut: result.usage?.outputTokens,
      model: model || DEFAULT_MODEL,
    };
  } finally {
    releaseRuntime(runtime);
  }
}

module.exports = { ask, embed, clientConfig, DEFAULT_MODEL, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS };
