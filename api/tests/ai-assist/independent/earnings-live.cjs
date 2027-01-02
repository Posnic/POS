'use strict';

if (process.env.ASSIST_LIVE_TRIAL !== 'yes') {
  throw new Error(
    'Paid trial disabled. Set ASSIST_LIVE_TRIAL=yes only for an authorized synthetic run.'
  );
}

// Synthetic planner regression only. No customer data or business writes.
const fs = require('node:fs'),
  assert = require('node:assert/strict');
const routing = require('../../../src/services/ask-posnic-routing');
const { reportCapabilities } = require('../../../src/services/ai-assist-report-capabilities');
const { focusReports } = require('../../../src/services/ai-assist-report-ranking');
const provider = require('../../../src/services/bedrock-provider');
const price = require('../../../infra/ask-posnic-bedrock-pricing.json');
const cases = [
  [
    'What was left from last month’s takings after the merchandise cost, ahead of any overheads?',
    'gross_profit',
  ],
  [
    'Last month how much did the store keep once we covered both goods and running costs?',
    'profit',
  ],
  [
    'Last month, what proportion of revenue remained after stock cost but before overheads?',
    'gross_margin',
  ],
  [
    'For last month show the percentage of turnover left after all the operating costs.',
    'net_margin',
  ],
  ['Last month ka profit dukaan ke kharche se pehle dikhao', 'gross_profit'],
  ['Pichle mahine maal aur dukaan ka kharcha kaat kar kitna bacha?', 'profit'],
  ['पिछले महीने दुकान के खर्च घटाने से पहले की कमाई दिखाएं।', 'gross_profit'],
  ['पिछले महीने सामान की लागत और बाकी खर्च काटकर कितना मुनाफा बचा?', 'profit'],
  ['கடந்த மாதம் கடை செலவு கழிக்கும் முன் கிடைத்த லாபம் என்ன?', 'gross_profit'],
  ['கடந்த மாதம் எல்லா செலவுகளையும் கழித்த பின் எவ்வளவு லாபம் மீதம் இருந்தது?', 'profit'],
];
const context = {
  mode: 'read',
  commands: [],
  reportAllowed: true,
  ...Object.fromEntries(
    Object.values(reportCapabilities)
      .map((r) => r.permission)
      .filter(Boolean)
      .map((p) => [p, true])
  ),
};
async function run() {
  const file = process.env.ASSIST_EARNINGS_TRIAL;
  assert.ok(file && !fs.existsSync(file));
  assert.equal(process.env.AWS_REGION, price.region);
  const rows = [];
  for (const [question, expected] of cases) {
    const row = { question, expected, calls: [] };
    row.plan = await routing.clarify(question, 'interpret', context, async (raw) => {
      const input = focusReports(raw);
      const start = performance.now();
      const data = await provider.ask({ ...input, model: price.model });
      row.calls.push({
        model: data.model,
        answer: JSON.parse(data.text),
        input: data.tokensIn,
        output: data.tokensOut,
        ms: Math.round(performance.now() - start),
      });
      return { status: true, data: { text: data.text } };
    });
    row.correct = row.plan?.tool?.intent === expected && row.plan.tool.period === 'last month';
    rows.push(row);
    fs.writeFileSync(file, JSON.stringify({ price, rows }, null, 2));
    console.log(rows.length, expected, row.plan?.tool?.intent, row.plan?.tool?.period);
  }
  assert.equal(rows.filter((r) => r.correct).length, cases.length);
}
module.exports = cases;
if (require.main === module)
  run().then(
    () => process.exit(0),
    (e) => {
      console.error(e.name, e.code);
      process.exit(1);
    }
  );
