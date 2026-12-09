'use strict';

const ai = require('./ai.service');
const reports = {
  total: 'Show total sales',
  average: 'Show average sales',
  receipt: 'Show average per sale',
  daily: 'Show average daily sales',
  items: 'Show top products',
  peak: 'Show the highest sales day',
  bill: 'Show the largest bill',
};
const periods = [
  'today',
  'yesterday',
  'this week',
  'last week',
  'this month',
  'last month',
  'this year',
  'last year',
];
const metricWords =
  /\b(?:sales?|sold|selling|revenue|takings|turnover|grossed|moved|bestseller|receipts?|transactions?)\b/i;
const guide =
  /\b(?:how (?:do|can|should) (?:i|we)|how to|where (?:is|can|do)|help me|explain|guide|steps)\b/i;
function classifyGap(question, intent) {
  const text = question.toLowerCase().trim();
  if (guide.test(text)) return null;
  if (
    intent === 'unknown' &&
    /^(?:(?:please|can you|could you|would you)\s+)*(?:add|create|apply|set|update|edit|change|delete|remove|cancel|sell|register|record|print|send|export|import|refund)\b/.test(
      text
    )
  )
    return 'action';
  if (intent !== 'sales' && intent !== 'unknown') return null;
  if (!metricWords.test(text)) return null;
  // Only a complete unqualified sales request may use the outlet-wide summary.
  const bare = text
    .replace(/\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year))\b/g, '')
    .replace(/[?!.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const metric = bare
    .replace(/^(?:please )?(?:show(?: me)?|give me|what (?:are|were)|how are|how many)\s+/, '')
    .replace(/^(?:our|my|the)\s+/, '')
    .replace(/\s+for$/, '');
  if (
    intent === 'sales' &&
    (/^(?:total )?(?:sales?(?: total| summary| report)?|revenue|takings|transactions?)$/.test(
      metric
    ) ||
      /^(?:what did we sell|how much did (?:we|i) sell)$/.test(bare))
  )
    return null;
  return 'report';
}

async function clarify(question, kind, context, ask = ai.ask) {
  if (kind === 'action')
    return {
      answer:
        'I couldn’t match that request to an action. Which record should change, and what should its new value be?',
      suggestions: [],
      mode: 'clarification',
    };
  const fallback = {
    answer:
      'I couldn’t match all the details in your question to a live report. I can check the outlet’s total sales, average bill, or best-selling items. Which would help?',
    suggestions: [],
    mode: 'clarification',
  };
  fallback.suggestions = [reports.total, reports.receipt, reports.items];
  try {
    const result = await ask(
      {
        feature: 'assist_report_routing',
        system:
          'Interpret the shop operator’s request. Return JSON with exactly report and period, using only the supplied keys. Select a report only if it answers the entire request without dropping a filter, comparison, named person, item, date, condition or grouping. Use null for an unsupported request. If no period was specified use null for period. Never give a number or perform an action.',
        prompt: JSON.stringify({ question, reports, periods }),
      },
      context
    );
    const plan = result.status && ai.jsonFrom(result.data?.text);
    if (
      !plan ||
      !Object.hasOwn(reports, plan.report) ||
      !(plan.period === null || periods.includes(plan.period))
    )
      return fallback;
    const prompt = [reports[plan.report], plan.period].filter(Boolean).join(' ');
    return {
      answer: 'Is this the report you meant?',
      suggestions: [prompt],
      mode: 'report_suggestion',
    };
  } catch {
    return fallback;
  }
}
module.exports = { classifyGap, clarify };
