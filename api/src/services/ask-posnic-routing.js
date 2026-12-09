'use strict';

const ai = require('./ai.service');
const reports = {
  total: 'Show total sales',
  customer: 'Total recorded sales for one named customer',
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
  if (!metricWords.test(text))
    return intent === 'unknown' && /^(?:what|which|when|who|how many|how much)\b/.test(text)
      ? 'interpret'
      : null;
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

// A name is data for the customer lookup. It never becomes a database expression.
function namedRevenue(question) {
  const period =
    '(?:today|yesterday|this (?:week|month|year)|last (?:week|month|year)|all[ -]time)';
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(new RegExp('\\s+(?:for )?' + period + '$', 'i'), '');
  const match = text.match(
    /^(?:how much (?:revenue|business|money) did (.+?) (?:bring in|generate|spend)|how much did (.+?) spend|(?:show |what (?:are|were) )?(?:total )?(?:sales|revenue) (?:for|from) (?:customer )?(.+?))$/i
  );
  const name = match?.slice(1).find(Boolean)?.trim();
  return name &&
    /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(name) &&
    !/\b(?:except|excluding|including|between|since|and|during|from|today|yesterday|week|month|year|all time)\b/i.test(
      name
    )
    ? name
    : null;
}
const toolsByReport = {
  total: 'recorded_total',
  customer: 'customer_revenue',
  average: 'sales_averages',
  receipt: 'receipt_average',
  daily: 'daily_sales_average',
  items: 'top_items',
  peak: 'peak_sales_day',
  bill: 'largest_bill',
};
async function clarify(question, kind, context, ask = ai.ask) {
  if (kind === 'action') {
    const fallback = {
      answer: 'Which record should change, and what should its new value be?',
      suggestions: [],
      mode: 'clarification',
    };
    try {
      const result = await ask(
        {
          feature: 'assist_report_routing',
          system:
            'Interpret an operational request as a single supported POS command. Return JSON fields command and arguments. Supported commands: customer(name,phone), discount(percent) for ALL items, cash_sale(item,quantity). Every argument must be a string copied verbatim from the request. Only choose cash_sale if the user explicitly specified cash. Return null for unsupported operations, extra constraints, multiple tasks, and missing information. Do not invent values or confirm payment.',
          prompt: JSON.stringify({ question }),
        },
        context
      );
      const plan = result.status && ai.jsonFrom(result.data?.text);
      const fields = plan?.arguments;
      if (
        !fields ||
        !Object.values(fields).every(
          (v) =>
            typeof v === 'string' && v.trim() && question.toLowerCase().includes(v.toLowerCase())
        )
      )
        return fallback;
      let command;
      if (
        plan.command === 'customer' &&
        /^[+]?\d{10,15}$/.test(fields.phone || '') &&
        fields.name?.length <= 100
      )
        command = 'Add customer ' + fields.name + ' ' + fields.phone;
      if (
        plan.command === 'discount' &&
        /^\d+(?:\.\d+)?$/.test(fields.percent || '') &&
        Number(fields.percent) > 0 &&
        Number(fields.percent) <= 100 &&
        /%|percent/i.test(question) &&
        /\b(all|every|each)\b/i.test(question)
      )
        command = 'Apply ' + fields.percent + '% discount to all items';
      if (
        plan.command === 'cash_sale' &&
        /\bcash\b/i.test(question) &&
        /^[1-9]\d{0,3}$/.test(fields.quantity || '') &&
        fields.item?.length <= 120
      )
        command = 'Sell ' + fields.quantity + ' x ' + fields.item + ' for cash';
      if (!command) return fallback;
      return {
        answer: 'Review this command. Select it to edit or send it.',
        suggestions: [command],
        mode: 'model_action_preview',
      };
    } catch {
      return fallback;
    }
  }
  const fallback =
    kind === 'interpret'
      ? { useKnowledge: true }
      : {
          answer:
            'I couldn’t match all the details in your question to a live report. I can check the outlet’s total sales, average bill, or best-selling items. Which would help?',
          suggestions: [],
          mode: 'clarification',
        };
  if (!fallback.useKnowledge)
    fallback.suggestions = [reports.total, reports.receipt, reports.items];
  try {
    const result = await ask(
      {
        feature: 'assist_report_routing',
        system:
          'Interpret the shop operator’s request. Return JSON with report, period and optionally customerName, using only the supplied keys. For customer use the exact customer name copied from the question. Never use total for a customer-specific question. Select a report only if it answers the entire request without dropping a filter, comparison, named person, item, date, condition or grouping. Use null for an unsupported request. If no period was specified use null for period. Never give a number or perform an action.',
        prompt: JSON.stringify({
          question,
          reports,
          periods,
          lastReport: context.lastReport || null,
        }),
      },
      context
    );
    const plan = result.status && ai.jsonFrom(result.data?.text);
    if (
      !plan ||
      typeof plan.report !== 'string' ||
      Object.keys(plan).some((key) => !['report', 'period', 'customerName'].includes(key)) ||
      !Object.hasOwn(reports, plan.report) ||
      !(plan.period === null || periods.includes(plan.period))
    )
      return fallback;
    if (
      plan.report === 'customer' &&
      (typeof plan.customerName !== 'string' ||
        !plan.customerName.trim() ||
        plan.customerName.length > 100 ||
        !question.toLowerCase().includes(plan.customerName.toLowerCase()))
    )
      return fallback;
    if (plan.report !== 'customer' && plan.customerName != null) return fallback;

    return {
      tool: {
        intent: toolsByReport[plan.report],
        period: plan.period,
        customerName: plan.customerName,
      },
    };
  } catch {
    return fallback;
  }
}
module.exports = { classifyGap, clarify, namedRevenue };
