'use strict';

// Explicit opt-in only. 16 Titan requests and four Nova requests, no customer data.
if (process.env.ASSIST_LIVE_RUNTIME !== 'yes') throw Error('Set ASSIST_LIVE_RUNTIME=yes to run paid probes');
const provider = require('../../../src/services/bedrock-provider');
const { BedrockRuntimeClient } = require('@aws-sdk/client-bedrock-runtime');
const rates = require('../../../infra/ask-posnic-bedrock-pricing.json');
const probes = [
  ['receipts', 'Select a receipt printer and print a test receipt.', 'Why is the till printer silent?'],
  ['inventory', 'Review stock on hand and reorder levels for products.', 'What merchandise is running low?'],
  ['returns', 'Return sold goods and refund the customer from a paid invoice.', 'Can I give money back for a defective purchase?'],
  ['employees', 'Manage employee permissions and staff access.', 'Who can change cashier privileges?'],
];
const calls = [];
const region = provider.clientConfig().region;
async function measure(mode, input, invoke) {
  const row = { mode, input };
  calls.push(row);
  const start = performance.now();
  try {
    const result = await invoke();
    row.inputTokens = result.tokensIn;
    row.outputTokens = result.tokensOut;
    if (!Number.isSafeInteger(row.inputTokens) || row.inputTokens < 1 ||
        !Number.isSafeInteger(row.outputTokens) || row.outputTokens < 0) throw Error('usage');
    row.model = result.model;
    if (result.model === rates.model && region === rates.region) {
      row.estimatedUSD = (result.tokensIn * rates.in + result.tokensOut * rates.out) / 1e6;
    }
    if (result.text) row.answer = result.text;
    return result;
  } catch (error) {
    row.error = error.name;
    return null;
  } finally {
    row.ms = Math.round(performance.now() - start);
  }
}
function cosine(a, b) {
  const dot = (u, v) => u.reduce((s, n, i) => s + n * v[i], 0);
  return dot(a,b) / Math.sqrt(dot(a,a) * dot(b,b));
}
async function main() {
  const start = new Date().toISOString();
  const vectors = [];
  for (const input of probes.flatMap(([, doc, query]) => [doc, query])) {
    const pair = {};
    for (const mode of vectors.length % 2 ? ['shared','fresh'] : ['fresh','shared']) {
      const response = await measure(mode, input, async () => {
        if (mode === 'shared') return provider.embed(input);
        const client = new BedrockRuntimeClient(provider.clientConfig());
        try { return await provider.embed(input, client); } finally { client.destroy(); }
      });
      pair[mode] = response?.vector;
    }
    vectors.push(pair);
  }
  const similarity = vectors.map(({fresh,shared}) => fresh && shared ? cosine(fresh, shared) : null);
  const system = 'Use the routing tool to choose the closest help document for the user question.';
  const tools = [{ toolSpec: {
    name: 'select_help',
    description: probes.map(([key, doc]) => key + ' - ' + doc).join('\n'),
    inputSchema: { json: {
      type: 'object', required: ['topic'],
      properties: { topic: { type: 'string', enum: probes.map(p => p[0]) } },
    } },
  } }];
  const results = [];
  for (const [i, [expected, , prompt]] of probes.entries()) {
    const answer = await measure('nova', prompt, () => provider.ask({ prompt, system, tools, maxOutputTokens: 256 }));
    const query = vectors[2*i+1].shared;
    const docs = probes.map((_, j) => vectors[2*j].shared);
    const scores = query && docs.every(Boolean) ? docs.map(d => cosine(query,d)) : [];
    const nearest = probes[scores.indexOf(Math.max(...scores))]?.[0];
    let selected;
    try {
      const call = JSON.parse(answer?.text).toolUse;
      if (call.name === 'select_help') selected = call.input.topic;
    } catch { /* Missing tool output must fail the probe. */ }
    results.push({ expected, scores, nearest, retrieval: expected === nearest,
      selected, classification: selected === expected });
  }
  const timings = ['fresh','shared','nova'].map(mode => {
    const samples = calls.filter(r => r.mode === mode && !r.error).map(r => r.ms).sort((a,b) => a-b);
    const at = p => samples[Math.ceil(samples.length*p)-1] ?? null;
    return { mode, successes: samples.length, p50: at(.50), p95: at(.95), p99: at(.99) };
  });
  console.log(JSON.stringify({ start, region, system, tools, calls, similarity, results, timings,
    pricing: rates, note: 'Estimates only for matching Nova model and region. Titan unpriced.' }, null, 2));
  if (calls.some(c => c.error) || similarity.some(s => !(s > .999)) ||
      results.some(r => !r.retrieval || !r.classification)) process.exitCode = 1;
}
main().catch(error => { console.error(error.name); process.exitCode = 1; });
