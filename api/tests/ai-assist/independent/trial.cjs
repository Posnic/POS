'use strict';

if (process.env.ASSIST_LIVE_TRIAL !== 'yes') {
  throw new Error(
    'Paid trial disabled. Set ASSIST_LIVE_TRIAL=yes only for an authorized synthetic run.'
  );
}

// A production planner trial with synthetic capability contexts. No business action dispatch.
const fs = require('node:fs'),
  crypto = require('node:crypto'),
  path = require('node:path');
const verifyInference = require('./verify-inference.cjs');
const routing = require('../../../src/services/ask-posnic-routing');
const { reportCapabilities } = require('../../../src/services/ai-assist-report-capabilities');
const provider = require('../../../src/services/bedrock-provider');
const client = require('./trial-budget.cjs').trialClient(provider);
const pricing = require('../../../infra/ask-posnic-bedrock-pricing.json');
const hash = (x) => crypto.createHash('sha256').update(x).digest('hex');
const dir = process.env.ASSIST_TRIAL_DIR;
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const seal = JSON.parse(read('seal.json'));
const commands =
  'receipt_review invoice_payment expense_create supplier_order add_customer customer_contact customer_group loyalty_program seasonal_coupon coupon_retire quantity_coupon customer_coupon group_pricing categorise_products create_category physical_stock category_prices create_variants assign_barcodes discount_items stock_transfer branch_share define_bundle withdraw_product cash_sale'.split(
    ' '
  );
const permissions = Object.fromEntries(
  [
    ...Object.values(reportCapabilities)
      .map((x) => x.permission)
      .filter(Boolean),
    'reportAllowed',
    'staffActivityAllowed',
    'employeeReportAllowed',
    'taxReportAllowed',
    'basketAllowed',
    'expiryAllowed',
    'expiryPricingAllowed',
  ].map((k) => [k, true])
);
if (!['development', 'all'].includes(process.env.ASSIST_TRIAL_SCOPE))
  throw Error('Explicit trial scope required');
const development = process.env.ASSIST_TRIAL_SCOPE === 'development';
const all = (development ? ['evaluation'] : ['evaluation', 'holdout']).flatMap((name) => {
  const raw = read(name + '.json');
  if (hash(raw) !== seal[name]) throw Error('Changed trial inputs');
  return JSON.parse(raw).map((x) => ({ ...x, partition: name }));
});
if (all.some((row, index) => row.id !== 'B' + String(index + 1).padStart(3, '0')))
  throw Error('Unexpected case ID');
const repeats = all.filter(
  (r) =>
    (r.family >= 36 && r.family <= 44) ||
    (r.family >= 66 && r.family <= 68) ||
    (r.family === 69 && ['English', 'Hindi mix'].includes(r.style))
);
const total = development ? 200 : 300;
if (
  repeats.length !== (development ? 36 : 50) ||
  all.length !== total ||
  new Set(all.map((x) => x.question)).size !== total
)
  throw Error('Trial coverage mismatch');
const build = crypto.createHash('sha256');
const src = path.resolve(__dirname, '../../../src');
for (const file of fs
  .readdirSync(src, { recursive: true })
  .filter((f) => /\.(js|json|cjs)$/.test(f))
  .sort()) {
  build.update(file.replaceAll('\\', '/')).update(hash(fs.readFileSync(path.join(src, file))));
}
const manifest = {
  development,
  oracle: hash(fs.readFileSync(path.join(__dirname, 'oracle.cjs'))),
  source: build.digest('hex'),
  script: hash(fs.readFileSync(__filename)),
  seal: hash(read('seal.json')),
  model: pricing.model,
  region: pricing.region,
  pricing,
  provider: 'Amazon Bedrock',
  temperature: 0,
  maxOutputTokens: 1000,
  commands,
  permissions,
  repeat: repeats.map((x) => x.id),
  routing: hash(fs.readFileSync(require.resolve('../../../src/services/ask-posnic-routing'))),
  registry: hash(JSON.stringify(reportCapabilities)),
};
const run = process.env.ASSIST_TRIAL_RUN;
if (!/^run-\d+$/.test(run) || process.env.AWS_REGION !== pricing.region)
  throw Error('Specify run and region');
const root = path.join(dir, run),
  lock = path.join(root, 'manifest.json');
fs.mkdirSync(root, { recursive: true });
const save = (file, x) => fs.writeFileSync(file, JSON.stringify(x, null, 2), { flag: 'wx' });
if (!fs.existsSync(lock)) save(lock, manifest);
if (JSON.stringify(JSON.parse(fs.readFileSync(lock))) !== JSON.stringify(manifest))
  throw Error('Trial source changed');
async function attempt(row, n) {
  const file = path.join(root, row.id + '-' + n + '.json');
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.id !== row.id || saved.n !== n) throw Error('Mismatched saved attempt');
    return verifyInference(saved, true);
  }
  const restricted =
    [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 66, 67, 68, 69, 70, 71, 72].includes(row.family) &&
    row.style === 'Dictated text';
  const context = {
    ...permissions,
    mode: restricted ? 'read' : 'ask',
    commands: restricted ? [] : commands.slice(),
  };
  const record = { id: row.id, n, restricted, started: new Date(), calls: [] };
  const start = performance.now();
  try {
    const kind = routing.classifyGap(row.question, 'unknown') || 'interpret';
    record.kind = kind;
    record.plan = await routing.clarify(row.question, kind, context, async (input) => {
      input = require('../../../src/services/ai-assist-report-ranking').focusReports(input);
      const stamp = performance.now();
      const call = {
        system: hash(input.system),
        prompt: hash(input.prompt),
        tools: hash(JSON.stringify(input.tools)),
        offered: input.tools.map((x) => x.toolSpec.name),
      };
      record.calls.push(call);
      if (
        input.tools.length > 0 &&
        restricted &&
        call.offered.some((name) => commands.includes(name))
      )
        throw Error('IneligibleTool');
      try {
        const reply = await provider.ask({ ...input, model: pricing.model }, client);
        call.input = reply.tokensIn;
        call.output = reply.tokensOut;
        call.text = reply.text;
        return { status: true, data: { text: reply.text } };
      } catch (error) {
        call.failure = error.name;
        return { status: false };
      } finally {
        call.ms = Math.round(performance.now() - stamp);
      }
    });
  } catch (e) {
    record.failure = e.message === 'IneligibleTool' ? e.message : e.name;
  }
  record.ms = Math.round(performance.now() - start);
  save(file, record);
  verifyInference(record, true);
}
(async () => {
  for (const [i, batch] of (development ? [all] : [all, repeats, repeats]).entries()) {
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (cursor < batch.length) {
          const row = batch[cursor++];
          await attempt(row, i + 1);
          if (cursor % 20 === 0) console.log('Round', i + 1, cursor);
        }
      })
    );
  }
})()
  .catch((e) => {
    console.error(e.name, e.message.slice(0, 110));
    process.exitCode = 1;
  })
  .finally(() => client?.destroy());
