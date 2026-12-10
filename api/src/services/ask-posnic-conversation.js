'use strict';

const assistant = require('./ask-posnic.service');
// Only read-only reports can inherit context. Never repeat a write/action.
const REPORTS = new Set([
  'sales',
  'recorded_total',
  'customer_revenue',
  'employee_sales',
  'sales_averages',
  'daily_sales_average',
  'receipt_average',
  'profit',
  'tax',
  'tax_payable',
  'payment_mix',
  'top_items',
  'slow_items',
  'no_sale_items',
  'category_performance',
  'customer_segments',
  'promotion_performance',
  'outlet_comparison',
  'comparison',
  'hourly_sales',
  'daily_sales',
  'receivables',
  'low_stock',
]);
const periodOnly =
  /^(?:(?:and|what about|how about|show me|show|for|in)\s+)*(?:today|yesterday|(?:(?:this|last|previous)\s+)?(?:week|month|year))[?.!]*$/i;
const allTimeOnly =
  /^(?:not today[., ]+)?(?:and |what about |for )?(?:all[ -]time|lifetime)[?.!]*$/i;
const feedbackOnly =
  /^(?:(?:please|can you)\s+)?(?:explain(?: that)?(?: better| more| again)?|(?:tell me|give me) more(?: details)?|be more specific|that(?:'s| is) (?:wrong|not helpful)|(?:you(?:'re| are) )?(?:repeating|same answer)|try again)[?.!]*$/i;

const downloadOnly =
  /^(?:please\s+)?(?:download|export|save)(?:\s+(?:it|this|that|the|a|full|report|as|csv|file))+[.!?]*$/i;
function needsContext(question) {
  return (
    downloadOnly.test(question.trim()) ||
    allTimeOnly.test(question.trim()) ||
    periodOnly.test(question.trim()) ||
    feedbackOnly.test(question.trim())
  );
}

function resolve(question, previous) {
  if (downloadOnly.test(question.trim())) {
    if (
      previous?.scope &&
      ['top_items', 'category_performance', 'payment_mix'].includes(previous.intent)
    )
      return { intent: previous.intent, download: true };
    if (previous?.sales_export && ['recorded_total', 'recent_sales'].includes(previous.intent))
      return { intent: previous.intent, download: true };
    return {
      clarification: 'Which report and date range would you like to download?',
      suggestions: ['Download sales report for today', 'Export sales report for last week'],
    };
  }
  if (
    (periodOnly.test(question.trim()) || allTimeOnly.test(question.trim())) &&
    previous?.intent === 'stock_received'
  )
    return { intent: 'stock_received' };
  if (allTimeOnly.test(question.trim())) {
    if (
      [
        'employee_sales',
        'customer_revenue',
        'sales_averages',
        'daily_sales_average',
        'receipt_average',
      ].includes(previous?.intent)
    )
      return { intent: previous.intent };
    if (['sales', 'recorded_total'].includes(previous?.intent) || previous?.sales_summary)
      return { intent: 'recorded_total' };
    return {
      clarification: 'Which all-time figure would you like to see?',
      suggestions: ['All time total sales', 'Largest sale of all time'],
    };
  }
  if (periodOnly.test(question.trim())) {
    if (
      previous?.recent_sales?.periodList ||
      (previous?.sales_export && previous.intent === 'recent_sales')
    )
      return { intent: 'recent_sales' };
    if (previous && REPORTS.has(previous.intent)) {
      // These reports have no period filter; don't relabel current balances/stock.
      if (['receivables', 'low_stock'].includes(previous.intent))
        return {
          clarification:
            'That report shows the current position, so changing the date would be misleading. Would you like sales or profit for that period instead?',
          suggestions: [
            'Show sales ' + question.replace(/^(and|what about|how about)\s+/i, ''),
            'Show sales today',
          ],
        };
      // Comparison also needs its original metric, which a bare intent does not retain.
      if (previous.intent === 'comparison')
        return {
          clarification: 'Which figure would you like to compare for that period: sales or profit?',
          suggestions: ['Compare sales this month', 'Compare profit this month'],
        };
      return { intent: previous.intent, period: assistant.periodFrom(question) };
    }
    return {
      clarification:
        'Which report would you like for that period? Include sales, profit or stock in your question so I can use the right data.',
      suggestions: ['Show sales yesterday', 'Show profit this month', 'Show low stock'],
    };
  }
  if (feedbackOnly.test(question.trim())) {
    return {
      clarification:
        previous?.mode === 'rag' || previous?.intent === 'help'
          ? 'I have not established any additional detail beyond the sources already shown. Which step is unclear, and what screen or error do you see? I can search for that specific issue.'
          : 'Which part should I explain or check: the figure, the date range, or the underlying records? Tell me the specific issue so I can check the right report.',
      suggestions:
        previous && REPORTS.has(previous.intent)
          ? ['Show sales by day this month', 'Show payment mix today']
          : ['What can you do?', 'How do I return a sale?'],
    };
  }
  return {};
}

function scopeReply() {
  return {
    mode: 'scope_boundary',
    answer:
      'That question is outside Posnic AI Assist’s scope. I can help with checkout, inventory, reports, and using Posnic.',
    suggestions: ['How do I make a sale?', 'How do I import items?'],
  };
}

function outsideScope(question) {
  // Match complete, independent questions. Product names and POS follow-ups can contain the same words.
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .trim();
  if (
    /\b(?:posnic|receipt|register|payment|checkout|sale|sales|shop|outlet|inventory|item|customer|supplier|employee|stock|report|invoice|product|file|attachment|document)\b/.test(
      text
    )
  )
    return false;
  return (
    /^(?:who (?:is|was)|who’s|who's|name) (?:the )?(?:current |former )?(?:president|prime minister|king|queen) of [\p{L}\s.]{2,60}$/u.test(
      text
    ) ||
    /^(?:what(?: is|'s|’s) (?:the )?(?:capital|population) of [\p{L}\s]{2,60}|(?:what(?: is|'s|’s) (?:the )?weather|weather forecast)(?: (?:like |forecast )?(?:in |for )?[\p{L}\s,]{1,60})?)$/u.test(
      text
    ) ||
    /^(?:please )?(?:write|tell|compose) (?:me )?(?:a|an) (?:poem|joke|bedtime story|song)(?: about [\p{L}\s]{1,80})?$/u.test(
      text
    )
  );
}

function fallback(question, reason) {
  if (/^\s*(?:hi|hello|hey|good morning|good evening)[!.?\s]*$/i.test(question))
    return {
      answer:
        'Hello! I can check your shop reports, help with Posnic, and prepare supported actions for you to review. What would you like to do?',
      suggestions: ['Show sales today', 'Show low stock', 'What can you do?'],
    };
  if (/\b(?:delete|remove|cancel|refund|pay|send|email|export|change|update)\b/i.test(question))
    return {
      answer:
        'I have not changed or sent anything. Tell me which record or workflow you mean. I can explain the steps or show the supported actions for you to review.',
      suggestions: ['What can you do?', 'How do I return a sale?'],
    };
  if (/\b(?:stock|product|item|inventory)\b/i.test(question))
    return {
      answer:
        'Do you want low-stock items, best-selling products, or help changing an item? Choose one, or include the product name and what you want to check.',
      suggestions: [
        'Show low stock',
        'Show top products this month',
        'Show unsold items this month',
      ],
    };
  if (/\b(?:sale|sales|report|profit|payment)\b/i.test(question))
    return {
      answer:
        'Which figure should I check, and for which period? I can show sales, profit, payment mix and product performance from your shop reports.',
      suggestions: ['Show sales today', 'Show profit this month', 'Show payment mix today'],
    };
  return {
    answer:
      reason === 'unsupported'
        ? 'The sources I found do not answer this specific question. Tell me the Posnic screen, the step you are trying, and any error message so I can narrow the search.'
        : 'I can help with Posnic and your shop’s operations. Which POS task or screen are you asking about?',
    suggestions: ['What can you do?', 'How do I return a sale?', 'Show sales today'],
  };
}

module.exports = { needsContext, resolve, fallback, outsideScope, scopeReply };
