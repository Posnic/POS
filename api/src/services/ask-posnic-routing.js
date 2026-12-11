'use strict';

const ai = require('./ai.service');
const reports = {
  total: 'Show total sales',
  customer: 'Total recorded sales for one named customer',
  average: 'Show average sales',
  receipt: 'Show average per sale',
  latest:
    'Retrieve the single most recent recorded sale, including its receipt details and item lines. Use for requests to see what was just sold or rung up. No customer, product or employee filters.',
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
// Anchor at the operator's request so a report about refunds remains a report.
function actionRequest(question) {
  const request = question
    .toLowerCase()
    .trim()
    .replace(
      /^(?:(?:please|can you|could you|would you|i(?:'d like| want| need)(?: you)?(?: to)?)\s+)*/,
      ''
    );
  return /^(?:add|create|apply|set|update|edit|change|delete|remove|cancel|sell|register|record|print|send|export|import|refund|return|reverse|correct|amend|reimburse|take back|give back)\b/.test(
    request
  );
}
function classifyGap(question, intent) {
  const text = question.toLowerCase().trim();
  if (guide.test(text)) return null;
  if (require('./ask-posnic-retrieval').privateCredentialQuestion(question)) return null;
  if (
    ['unknown', 'sales', 'recent_sales', 'receipt_help'].includes(intent) &&
    actionRequest(question)
  )
    return 'action';
  if (intent === 'receipt_help' && /\b(?:typical|usual|worth|value|size)\b/.test(text))
    return 'report';
  if (intent !== 'sales' && intent !== 'unknown') return null;
  if (!metricWords.test(text)) return intent === 'unknown' ? 'interpret' : null;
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
  latest: 'recent_sales',
  daily: 'daily_sales_average',
  items: 'top_items',
  peak: 'peak_sales_day',
  bill: 'largest_bill',
};
function actionPreview(plan, question) {
  const fields = plan?.arguments;
  if (
    !fields ||
    !Object.values(fields).every(
      (v) => typeof v === 'string' && v.trim() && question.toLowerCase().includes(v.toLowerCase())
    )
  )
    return null;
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
  if (!command) return null;
  return {
    answer: 'Review this command. Select it to edit or send it.',
    suggestions: [command],
    mode: 'model_action_preview',
  };
}
function toolSpec(name, description, properties, required) {
  return {
    toolSpec: {
      name,
      description,
      inputSchema: { json: { type: 'object', properties, required } },
    },
  };
}
const literal = { type: 'string', description: 'Copy the exact value supplied by the operator.' };
const providerTools = [
  toolSpec(
    'report',
    'Run a live report covering the complete question.',
    {
      report: { type: 'string', enum: Object.keys(reports) },
      period: { type: 'string', enum: periods },
      customerName: literal,
    },
    ['report']
  ),
  toolSpec(
    'add_customer',
    'Prepare a customer record for someone being added to the shop customer book.',
    { name: literal, phone: literal },
    ['name', 'phone']
  ),
  toolSpec(
    'discount_items',
    'Prepare a percentage discount across all items.',
    { percent: literal },
    ['percent']
  ),
  toolSpec(
    'cash_sale',
    'Prepare a cash sale for an item when cash is explicitly requested.',
    { item: literal, quantity: literal },
    ['item', 'quantity']
  ),
  toolSpec(
    'receipt_review',
    'Open an existing sale for return or edit in POS. Use current for a bill under discussion, latest only for the most recent sale. For multiple tasks or an ambiguous target choose clarify.',
    {
      operation: { type: 'string', enum: ['return', 'editor'] },
      target: { type: 'string', enum: ['current', 'latest'] },
    },
    ['operation', 'target']
  ),
  toolSpec(
    'outside_scope',
    'A standalone general-interest task unrelated to Posnic or operating the shop. Ambiguous POS questions use clarify.',
    {},
    []
  ),
  toolSpec('clarify', 'The request is ambiguous, unsupported, or asks for documentation.', {}, []),
];
function decodeTool(call) {
  if (!call || typeof call.input !== 'object' || !call.input) return null;
  if (call.name === 'outside_scope') return { outside_scope: true };
  if (call.name === 'receipt_review') return { command: 'receipt_review', arguments: call.input };
  if (call.name === 'report') return { ...call.input, period: call.input.period ?? null };
  const commands = { add_customer: 'customer', discount_items: 'discount', cash_sale: 'cash_sale' };
  return Object.hasOwn(commands, call.name)
    ? { command: commands[call.name], arguments: call.input }
    : null;
}
async function clarify(question, kind, context, ask = ai.ask) {
  const fallback =
    kind === 'action'
      ? {
          mode: 'clarification',
          answer: 'Which record should change, and what should its new value be?',
          suggestions: [],
        }
      : kind === 'interpret'
        ? { useKnowledge: true }
        : {
            answer:
              'I couldn’t match all the details in your question to a live report. I can check the outlet’s total sales, average bill, or best-selling items. Which would help?',
            suggestions: [],
            mode: 'clarification',
          };
  if (kind === 'report') fallback.suggestions = [reports.total, reports.receipt, reports.items];
  const commands = Array.isArray(context.commands) ? context.commands : [];
  const reportAllowed = context.reportAllowed !== false;
  try {
    const result = await ask(
      {
        feature: 'assist_report_routing',
        tools: providerTools.filter(({ toolSpec }) =>
          [...(reportAllowed ? ['report'] : []), 'outside_scope', 'clarify', ...commands].includes(
            toolSpec.name
          )
        ),
        system:
          'When tools are provided, choose the single tool that satisfies the current question. For clearly unrelated general-interest requests use outside_scope (JSON fallback {"outside_scope":true}). Keep ambiguous shop questions, follow-ups and unfamiliar POS features in scope. Use clarify for unsupported constraints. Intent and parameters only; the application handles approvals and operations. When tools are unavailable, interpret the shop operator’s request. For a requested action return {command,arguments}. For receipt review use receipt_review(operation,target), operation return or editor, target current or latest. Never reinterpret a cancellation, deletion or void as a refund. Commands are customer(name,phone), cash_sale(item,quantity) and discount(percent) for all items. Arguments must be strings copied verbatim from the request; cash_sale requires explicit cash. Do not interpret how-to questions as operations. For a report return JSON with report, period and optionally customerName, using only the supplied keys. For customer use the exact customer name copied from the question. Never use total for a customer-specific question. Select a report only if it answers the entire request without dropping a filter, comparison, named person, item, date, condition or grouping. Use null for an unsupported request. If no period was specified use null for period. Never give a number or perform an action.',
        prompt: JSON.stringify({
          question,
          accessMode: context.mode,
          hasCurrentReceipt: Boolean(context.currentReceipt),
          availableActionTools: context.commands,
          reports: reportAllowed ? reports : {},
          periods,
          lastReport: context.lastReport || null,
        }),
      },
      context
    );
    const parsed = result.status && ai.jsonFrom(result.data?.text);
    const plan = parsed?.toolUse ? decodeTool(parsed.toolUse) : parsed;
    if (kind === 'interpret' && plan?.outside_scope === true && !context.lastReport)
      return require('./ask-posnic-conversation').scopeReply();
    if (plan?.command === 'receipt_review') {
      const { operation, target } = plan.arguments || {};
      if (
        kind === 'report' ||
        !commands.includes('receipt_review') ||
        !['return', 'editor'].includes(operation) ||
        !['current', 'latest'].includes(target)
      )
        return fallback;
      // A model can propose a workflow, but cannot choose a different sale or turn a void into a refund.
      if (
        /\b(?:void|delete|cancel|except|excluding|instead|don't|do not)\b/i.test(question) ||
        (target === 'latest' &&
          !/\b(?:last|latest|most recent|just (?:sold|made|recorded|rang up))\b/i.test(question)) ||
        (target === 'current' && !/\b(?:it|this|that|same)\b/i.test(question))
      )
        return fallback;
      if (target === 'current' && !context.currentReceipt)
        return {
          answer: 'Which bill do you mean? Open it in Sales History or ask for the latest sale.',
          suggestions: ['Show my last sale'],
          mode: 'clarification',
        };
      return {
        receiptReview: {
          field: operation,
          ...(target === 'current' ? { id: context.currentReceipt } : {}),
        },
      };
    }
    if (plan?.command) {
      const required = {
        customer: 'add_customer',
        discount: 'discount_items',
        cash_sale: 'cash_sale',
      };
      if (!commands.includes(required[plan.command]) || kind === 'report') return fallback;
      const preview = actionPreview(plan, question);
      if (!preview) return fallback;
      if (kind === 'action') return { ...preview, proposedTool: required[plan.command] };
      return preview;
    }
    if (kind === 'action' || !reportAllowed) return fallback;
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
        ...(plan.report === 'latest'
          ? { recent: { count: '1', single: true, period: plan.period } }
          : {}),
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
