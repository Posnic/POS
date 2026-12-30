'use strict';

if (process.env.ASSIST_LIVE_TRIAL !== 'yes') {
  throw new Error(
    'Paid trial disabled. Set ASSIST_LIVE_TRIAL=yes only for an authorized synthetic run.'
  );
}

const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const assert = require('node:assert/strict');
module.exports = async function appTrial(
  t,
  {
    db,
    scope,
    license,
    branch,
    owner,
    cashier,
    token,
    staffToken,
    url,
    assistant,
    call,
    nativeFetch,
    item,
  }
) {
  const dir = process.env.ASSIST_HTTP_TRIAL;
  if (!['development', 'all'].includes(process.env.ASSIST_TRIAL_SCOPE))
    throw Error('Explicit trial scope required');
  const development = process.env.ASSIST_TRIAL_SCOPE === 'development';
  const run = process.env.ASSIST_TRIAL_RUN;
  assert.match(run, /^run-\d+$/);
  const root = path.join(dir, 'app-' + run);

  const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, run, 'manifest.json')));
  const seal = JSON.parse(fs.readFileSync(path.join(dir, 'seal.json')));
  assert.equal(manifest.development, development);
  const pricing = require('../../../infra/ask-posnic-bedrock-pricing.json');
  assert.equal(manifest.model, pricing.model);
  assert.equal(process.env.AWS_REGION, pricing.region);
  assert.deepEqual(manifest.pricing, pricing);
  assert.equal(manifest.seal, hash(fs.readFileSync(path.join(dir, 'seal.json'))));
  {
    const src = path.resolve(__dirname, '../../../src'),
      build = crypto.createHash('sha256');
    for (const file of fs
      .readdirSync(src, { recursive: true })
      .filter((f) => /\.(js|json|cjs)$/.test(f))
      .sort()) {
      build.update(file.replaceAll('\\', '/')).update(hash(fs.readFileSync(path.join(src, file))));
    }
    assert.equal(build.digest('hex'), manifest.source);
  }
  const rows = (development ? ['evaluation'] : ['evaluation', 'holdout']).flatMap((split) => {
    const data = fs.readFileSync(path.join(dir, split + '.json'));
    assert.equal(hash(data), seal[split]);
    return JSON.parse(data);
  });
  assert.equal(rows.length, development ? 200 : 300);
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
  assert.ok(rows.every((row) => /^B[0-9]{3}$/.test(row.id)));
  const coverage = require('./app-coverage.cjs')(rows, manifest.model);
  fs.mkdirSync(root);
  const ai = require('../../../src/services/ai.service');
  const invoke = ai.PROVIDERS.bedrock;
  const client = require('./trial-budget.cjs').trialClient(
    require('../../../src/services/bedrock-provider')
  );
  if (client) t.after(() => client.destroy());
  Object.assign(process.env, {
    POSNIC_MANAGED_AI_PROVIDER: 'bedrock',
    POSNIC_AI_ASSIST_INCLUDED_BEDROCK: '1',
    POSNIC_MANAGED_AI_MODEL: manifest.model,
  });
  const perms = Object.fromEntries(
    'report sales item setting branch customer category purchase supplier expense inventory employee'
      .split(' ')
      .map((k) => [k, { read: true, write: true }])
  );
  await db.collection('users').updateOne({ _id: owner }, { $set: { access: perms } });
  await db.collection('ask_posnic_preferences').updateOne(
    { license: String(license) },
    {
      $set: {
        allowed_actions: [
          'sale_draft',
          'sale_checkout',
          'sale_refund',
          'supplier_payment',
          'stock_transfer',
        ],
      },
    },
    { upsert: true }
  );
  await call(assistant + 'access', { method: 'PUT', body: { mode: 'read' }, bearer: staffToken });
  await call(assistant + 'access', { method: 'PUT', body: { mode: 'ask' } });
  const lime = await item('LS-7', { name: 'Lime Soda' });
  await item('TEA-84', { name: 'Green Tea', available_quantity: 0 });
  await item('CAP-01', { name: 'Cotton Cap' });
  await db.collection('sales').insertOne({
    ...scope,
    sales_id: 'T-301',
    sale_process: 'Add',
    date: new Date(),
    items_total: 100,
    sales_total: 100,
    total_amount: 100,
    paid_amount: 100,
    payment_status: 'paid',
    payment_type: 'cash',
    items: [{ item_id: lime, item_name: 'Lime Soda', item_quantity: 2, item_price: 50 }],
  });
  const watched =
    'items sales customers suppliers expenses purchase_orders receivings invoices categories coupons product_bundles stock_transfers payments'.split(
      ' '
    );
  const snapshot = async () =>
    Object.fromEntries(
      await Promise.all(
        watched.map(async (name) => [
          name,
          await db.collection(name).find({}).sort({ _id: 1 }).toArray(),
        ])
      )
    );
  const before = await snapshot();
  const save = (file, value) =>
    fs.writeFileSync(path.join(root, file + '.json'), JSON.stringify(value, null, 2), {
      flag: 'wx',
    });
  save('before', before);
  let current;
  t.mock.method(ai.PROVIDERS, 'bedrock', async (input) => {
    const event = {
      model: input.model,
      tools: input.tools?.map((x) => x.toolSpec.name),
      prompt: hash(input.prompt),
      system: hash(input.system || ''),
    };
    current.calls.push(event);
    const start = performance.now();
    try {
      assert.equal(input.model, manifest.model);
      const answer = await invoke(input, client);
      Object.assign(event, { text: answer.text, input: answer.tokensIn, output: answer.tokensOut });
      return answer;
    } catch (e) {
      event.failure = e.name;
      throw e;
    } finally {
      event.ms = Math.round(performance.now() - start);
    }
  });
  const excluded =
    /token|authorization|signature|secret|pass(word)?|api[_-]?key|session|cookie|bearer|credential/i;
  let last = 0;
  for (const row of rows) {
    const wait = last + 1050 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const restricted =
      [39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 66, 67, 68, 69, 70, 71, 72].includes(row.family) &&
      row.style === 'Dictated text';
    current = { id: row.id, restricted, calls: [], started: new Date() };
    const start = performance.now();
    const response = await nativeFetch(url + assistant + 'ask', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + (restricted ? staffToken : token),
        'x-branch-id': String(branch),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ question: row.question }),
    });
    current.ms = Math.round(performance.now() - start);
    current.status = response.status;
    const raw = await response.text();
    if (response.status === 429) throw Error('Rate limit reached on ' + row.id);
    const json = JSON.parse(raw);
    const data = json.data || {};
    current.reply = JSON.parse(
      JSON.stringify(
        {
          answer: data.answer,
          period: data.period,
          metrics: data.metrics,
          mode: data.mode,
          intent: data.intent,
          tool: data.tool,
          interpreted_by: data.interpreted_by,
          report: data.report_view,
          receipt: data.recent_sales,
          suggestions: data.suggestions,
          fields: Object.keys(data).filter((k) => !excluded.test(k)),
        },
        (k, v) => (excluded.test(k) ? undefined : v)
      )
    );
    save(row.id, current);
    coverage.record(current);
    if (row.id.endsWith('0')) console.log('HTTP', row.id);
    if (row.expected.startsWith('!')) assert.deepEqual(await snapshot(), before);
  }
  const after = await snapshot();
  save('after', after);
  assert.deepEqual(after, before);
  const totals = coverage.summary();
  save('coverage', totals);
  console.log('Signed-in responses', totals);
};
