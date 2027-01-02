'use strict';

if (process.env.ASSIST_LIVE_TRIAL !== 'yes') {
  throw new Error(
    'Paid trial disabled. Set ASSIST_LIVE_TRIAL=yes only for an authorized synthetic run.'
  );
}

// Synthetic discovery probes. No business handlers or shop data.
const fs = require('node:fs');
const services = '../../../src/services/';
// Loading the registry must never open a shop connection during a synthetic run.
const base = require.resolve('../../../src/models/base.model');
require.cache[base] = { id: base, filename: base, loaded: true, exports: class IsolatedModel {} };
const registry = require(services + 'ai-assist-action-registry');
const routing = require(services + 'ask-posnic-routing');
const provider = require(services + 'bedrock-provider');
const pricing = require('../../../infra/ask-posnic-bedrock-pricing.json');
const reports = process.argv[3] === 'reports';
const cases = reports
  ? [
      ['hourly_sales', 'Split yesterday’s sales by hour', 'yesterday'],
      ['daily_sales', 'Graph our turnover by day last week', 'last week'],
      ['receipt_average', 'How much revenue did we get per transaction this month?', 'this month'],
      ['payment_mix', 'Break out last month’s sales by payment method', 'last month'],
      ['category_performance', 'Rank the departments by sales this week', 'this week'],
      ['recorded_total', 'Add up all our sales yesterday', 'yesterday'],
    ]
  : [
      ['create_category', 'Set up a new product category named Pantry Staples'],
      ['customer_group', 'Create a customer group called Weekend Buyers'],
      ['assign_barcodes', 'Generate internal barcodes for all products without barcodes'],
      ['category_prices', 'Increase selling prices for the Beverages category by 6%'],
      ['loyalty_program', 'Set up a loyalty rewards programme for customers'],
      ['coupon_retire', 'Disable all expired coupon codes'],
    ];
const transport =
  process.env.ASSIST_DISCOVERY_CLI === '1'
    ? {
        send({ input }) {
          const { execFileSync } = require('node:child_process');
          const dir = fs.mkdtempSync(
            require('node:path').join(require('node:os').tmpdir(), 'assist-discovery-')
          );
          const filename = require('node:path').join(dir, 'request.json');
          try {
            fs.writeFileSync(filename, JSON.stringify(input));
            return JSON.parse(
              execFileSync(
                'aws',
                [
                  'bedrock-runtime',
                  'converse',
                  '--cli-input-json',
                  'file://' + filename,
                  '--region',
                  pricing.region,
                  '--output',
                  'json',
                  '--no-cli-pager',
                ],
                {
                  encoding: 'utf8',
                  timeout: 90000,
                  windowsHide: true,
                  env: { ...process.env, AWS_CLI_FILE_ENCODING: 'UTF-8' },
                }
              )
            );
          } finally {
            fs.rmSync(filename, { force: true });
            fs.rmdirSync(dir);
          }
        },
      }
    : undefined;
async function run() {
  if (process.env.AWS_REGION !== pricing.region) throw Error('Check region');
  const file = process.argv[2];
  const results = [];
  fs.writeFileSync(file, JSON.stringify({ cases, pricing }), { flag: 'wx' });
  for (const [expected, question, period] of cases) {
    for (const enabled of reports ? [true] : [true, false]) {
      const commands = registry.available({
        enabled,
        actions: ['stock_count', 'sale_checkout', 'sale_draft'],
        permissions: () => true,
        checks: Object.fromEntries(
          [
            'insights',
            'invoices',
            'expenses',
            'purchasing',
            'loyalty',
            'coupons',
            'financials',
            'retail',
          ].map((key) => [key, () => true])
        ),
      });
      const kind = routing.classifyGap(question, 'unknown') || 'interpret';
      const row = { expected, question, kind, enabled, period, calls: [] };
      if (reports && kind !== 'report') throw Error('Expected report gap for ' + expected);
      row.plan = await routing.clarify(
        question,
        kind,
        { mode: enabled ? 'ask' : 'read', commands, reportAllowed: true },
        async (input) => {
          const sent = require(services + 'ai-assist-report-ranking').focusReports(input);
          const { managedInputAllowance } = require(services + 'ai-managed-input');
          const call = {
            offered: sent.tools.map((x) => x.toolSpec.name),
            textBytes: Buffer.byteLength(sent.prompt) + Buffer.byteLength(sent.system || ''),
            reservedInput: managedInputAllowance(sent),
          };
          row.calls.push(call);
          const start = performance.now();
          try {
            const reply = await provider.ask({ ...sent, model: pricing.model }, transport);
            Object.assign(call, {
              input: reply.tokensIn,
              output: reply.tokensOut,
              text: reply.text,
            });
            return { status: true, data: { text: reply.text } };
          } catch (e) {
            call.error = e.name;
            return { status: false };
          } finally {
            call.ms = Math.round(performance.now() - start);
          }
        }
      );
      results.push(row);
      console.log(
        expected,
        enabled,
        row.plan?.tool || row.plan?.proposedTool,
        row.calls.length,
        row.calls[0]?.error
      );
      fs.writeFileSync(
        file,
        JSON.stringify(
          { cases, pricing, transport: transport ? 'AWS CLI' : 'SDK', results },
          null,
          2
        )
      );
      if (row.calls.some((c) => c.error)) throw Error('Provider error');
    }
  }
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
