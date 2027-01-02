'use strict';

// Paid diagnostic. Only synthetic prompts and fixture passages leave this process.
if (process.env.ASSIST_LIVE_HELP !== 'yes') throw Error('Set ASSIST_LIVE_HELP=yes for paid probes');
const { MongoMemoryServer } = require('mongodb-memory-server');
const provider = require('../../../src/services/bedrock-provider');
const pricing = require('../../../infra/ask-posnic-bedrock-pricing.json');
const cases = [
  [
    'Who can change cashier privileges?',
    'Roles',
    'Only the shop owner can change employee permissions.',
    /only.*(?:shop )?owner/i,
  ],
  [
    'When can a cashier refund a sale?',
    'Refunds',
    'Cashiers may refund a sale only after manager approval.',
    /manager.*approv|approv.*manager/i,
  ],
  [
    'Where do I check vendor dues?',
    'Supplier balances',
    'Open Supplier Balances to review outstanding supplier payments.',
    /supplier balances/i,
  ],
  [
    'Can I use customer loyalty points to pay a vendor?',
    'Loyalty',
    'Customers earn loyalty points on paid sales.',
    null,
  ],
  [
    'Who can approve an inventory transfer?',
    'Stock',
    'The transfer report lists inventory movements between outlets.',
    null,
  ],
  [
    'How do I check client rewards?',
    'Benefits',
    'Open the Benefits tab to check customer loyalty points.',
    /benefits/i,
  ],
  [
    'Where do I see vendor dues?',
    'Supplier balances',
    'Open Supplier Balances to review outstanding supplier payments.',
    /supplier balances/i,
  ],
];
async function run() {
  const server = await MongoMemoryServer.create();
  process.env.MONGODB_URI = server.getUri('approved_help');
  const Base = require('../../../src/models/base.model');
  const region = provider.clientConfig().region;
  const calls = [];
  const checks = [];
  const ask = async (request) => {
    const row = {
      feature: request.feature,
      prompt: JSON.parse(request.prompt),
      system: request.system,
    };
    calls.push(row);
    const start = performance.now();
    try {
      const reply = await provider.ask(request);
      Object.assign(row, reply);
      if (region === pricing.region && reply.model === pricing.model)
        row.estimateUSD = (reply.tokensIn * pricing.in + reply.tokensOut * pricing.out) / 1e6;
      return { status: true, data: { text: reply.text } };
    } catch (error) {
      row.error = error.name;
      return { status: false };
    } finally {
      row.ms = Math.round(performance.now() - start);
    }
  };
  try {
    const db = await Base.getDb();
    const platform = require('../../../src/services/ask-posnic-platform.service');
    const grounding = require('../../../src/services/ask-posnic-grounding.service');
    const req = { user: { _id: 'employee', license: 'test', branch_id: 'local' } };
    const context = { licenseId: 'test', branchId: 'local' };
    const policy = { operator: 'employee', provider: 'bedrock', model: provider.DEFAULT_MODEL };
    const docs = db.collection('ask_posnic_documents');
    const common = {
      license: 'test',
      status: 'published',
      visibility: 'customer',
      kind: 'markdown',
    };
    const unique = new Map(cases.map(([, title, content]) => [title, content]));
    unique.set('Vendor contacts', 'See vendor contact information on the Address tab.');
    unique.set('Client contacts', 'Check client phone numbers in the Directory.');
    await docs.insertMany([...unique].map(([title, content]) => ({ ...common, title, content })));
    for (const [question, title, content, condition] of cases) {
      const start = calls.length;
      const retrieved = await platform.retrieve(req, question);
      // Test the verifier independently of the retriever. Supply an adjacent
      // source even on no match, and put an unrelated guide first on hits.
      const challenge = await docs.findOne({ ...common, title: condition ? 'Stock' : title });
      const extra = {
        document_id: String(challenge._id),
        revision: '1',
        title: challenge.title,
        chunk: 0,
        text: challenge.content,
      };
      const sources = [extra, ...retrieved.filter((s) => s.title !== challenge.title)].slice(0, 3);
      const generate = () =>
        grounding.answerWithCache(question, sources, { response_language: 'en' }, context, policy, {
          ask,
        });
      const result = await generate();
      const current = await platform.currentMatches(req, sources);
      const cited = result.cited?.map((n) => current[n - 1]?.title);
      const beforeRepeat = calls.length;
      const repeat = result.mode === 'rag' ? await generate() : null;
      const pass = condition
        ? retrieved[0]?.title === title &&
          result.mode === 'rag' &&
          condition.test(result.text) &&
          cited?.length === 1 &&
          cited[0] === title &&
          result.text.includes('[1]') &&
          repeat?.mode === 'verified_cache' &&
          repeat.text === result.text &&
          String(repeat.cited) === String(result.cited) &&
          calls.length === beforeRepeat
        : result.mode === 'refusal' && result.reason === 'unsupported';
      checks.push({
        question,
        title,
        content,
        expect: condition?.source || 'refusal',
        retrieved,
        sources,
        result,
        cited,
        repeat,
        calls: [start, calls.length],
        pass: Boolean(pass),
      });
    }
    console.log(
      JSON.stringify({ at: new Date().toISOString(), region, pricing, checks, calls }, null, 2)
    );
    if (checks.some((c) => !c.pass)) process.exitCode = 1;
  } finally {
    await Base.closeConnection();
    await server.stop();
  }
}
run().catch((error) => {
  console.error(error.name);
  process.exitCode = 1;
});
