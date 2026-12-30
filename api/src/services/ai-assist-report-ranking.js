'use strict';

// These are discovery terms, never an authorization or dispatch map. Descriptions
// and names from the current authorized registry are indexed on every new shape.
const vocabulary = {
  stockHealth:
    'inventory stock health overview condition overall स्थिति सेहत इन्वेंटरी இருப்பு இன்வென்ட்டரி சுகாதார நிலை',
  stockValuation: 'valuation worth investment value capital tied up कीमत மதிப்பு',
  bill: 'largest highest biggest maximum single ticket sale receipt checkout transaction amount bada सबसे बड़ा பெரிய உயர்ந்த தொகையில் செக் அவுட்',
  peak: 'best strongest highest biggest busiest sales date day record din दिन நாள்',
  productRevenue:
    'top products items by sales value revenue turnover highest ingresos umsatz faturamento chiffre affaires வருவாய் राजस्व',
  items:
    'top products items highest most units sold quantities volume popular fastest sellers movers bestsellers बिक्री அதிகமாக பொருட்கள்',
  inboundDeliveries:
    'incoming inventory stock received arrivals delivered goods inward suppliers received receipt goods माल प्राप्त வரவு பெறப்பட்ட சப்ளையர்களிடமிருந்து',
  supplierBalances:
    'suppliers vendors payables outstanding owe owed balances pending unpaid bills invoices வெந்தர்களுக்கு விற்பனையாளர்களுக்கு சப்ளையர்களுக்கு செலுத்த பாக்கித்',
  lateSuppliers: 'delays late vendors overdue deliveries வெந்தர்கள் சப்ளையர்கள் தாமதமாக டெலிவர்',
  segments: 'repeat customers repeat purchases one time versus returning within calendar period',
  repeatBuyers: 'names list repeat buyers shoppers customers with multiple purchases',
  returningCustomers: 'regulars frequent shoppers multiple visits distinct days rolling window',
  salesByTender: 'tender split breakdown payment method mode mix',
  monthlyTrend:
    'monthly monthwise month over month trajectory timeline மாதம் மாதமாக மாதந்தோறும் மாதாந்திர மாதவாரியாக போக்கு போக்கை போக்கைக் मासिक महीने',
  dailyTrend:
    'daily daywise day to day trajectory timeline தினசரி பாதை நாள்தோறும் தோறும் தினமும் நாள் தினவாரியாக',
  negativeStock:
    'negative quantities below zero shortfall minus பூஜ்யம் பூஜ்ஜியம் பூஜ்யத்திற்கு பூஜ்ஜியத்திற்கு கீழே எதிர்மறை மைனஸ்',
  tax: 'tax gst payable due remit remittance input credit purchase credits filing duty liability कर टैक्स जीएसटी வரி டேக்ஸ் கிரெடிட்ஸ்',
  staffAttendance: 'attendance timekeeping punch in clock out worked timecard presence times',
  employee: 'individual named cashier operator salesperson seller',
  teamSales: 'staff team employees comparison sales breakdown revenue employee wise seller each',
  averageCustomerSpend:
    'average spend per distinct customer buyer shopper purchases per client valor por cliente',
  averageTransactionValue: 'average mean spend spent ticket size basket per bill checkout value',
  netProfit:
    'earnings after operating costs overhead expenses income COGS கழித்த செலவுகளும் செலவுகள் செலவுகளை பிறகு நிகர லாபம்',
  grossProfit: 'earnings before operating expenses profit cost goods पहले pehle மொத்த லாபம் முன்பு',
  categories:
    'departments groups products category breakdown பிரிவு பிரிவுகள் துறை வகை வாரியாக வாரியாகக்',
};
const stop = new Set(
  'the you can what show give list for tell please just this that has have with after from and why our how where was into are did all every any today yesterday last week month year now current period outlet shop about each daywise reporting report which would like the my of to by a is an in on or it me we do'.split(
    ' '
  )
);
function terms(text) {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{M}]+/gu) || [])
      .filter((word) => word.length > 1 && !stop.has(word))
      .map((word) => word.replace(/([a-z]{3,})s$/, '$1'))
  );
}
// A cost term can describe inventory valuation or an income calculation.
// Offer related earnings measures together so the model can resolve both
// the deduction basis and the unit without widening the allowed report set.
function earningsCandidates(text, keys) {
  if (!require('./ai-assist-income-language').incomeAfterCosts(text)) return [];
  const ratio = require('./ai-assist-income-language').earningsRatio(text);
  const gross = /\b(?:before|ahead of|gross|p[ae]hle)\b|पहले|முன்/iu.test(text);
  const profits = gross ? ['grossProfit', 'netProfit'] : ['netProfit', 'grossProfit'];
  const margins = gross ? ['grossMargin', 'netMargin'] : ['netMargin', 'grossMargin'];
  return (ratio ? [...margins, ...profits] : [...profits, ...margins]).filter((key) =>
    keys.includes(key)
  );
}
function rankReports(reports, question) {
  const keys = Object.keys(reports);
  if (keys.length < 15) return [];
  const tokens = terms(question);
  const frequency = new Map();
  const documents = keys.map((key) => {
    const names = terms(key.replace(/([a-z])([A-Z])/g, '$1 $2') + ' ' + (vocabulary[key] || ''));
    const words = new Set([...names, ...terms(reports[key])]);
    for (const w of words) frequency.set(w, (frequency.get(w) || 0) + 1);
    return { key, names, words };
  });
  const scores = documents
    .map(({ key, names, words }) => {
      let score = 0;
      for (const w of tokens)
        if (words.has(w)) {
          score += Math.log((keys.length + 1) / (frequency.get(w) + 1)) * (names.has(w) ? 1.6 : 1);
        }
      return { key, score };
    })
    .sort((a, b) => b.score - a.score);
  const related = earningsCandidates(question, keys);
  const metrics = require('./ai-assist-report-concepts').metricAlternatives(question, keys);
  const ranked =
    scores[0].score < 5
      ? []
      : scores.filter((r) => r.score >= scores[0].score * 0.28).map((r) => r.key);
  // Reserve space for literal matches, including new extension reports.
  const preferred = [...new Set([...related, ...metrics])].slice(0, 5);
  return [...new Set([...preferred, ...ranked, ...metrics])].slice(0, 8);
}

// Keep every permitted tool and key accessible. A compact shortlist gives the
// model local context without sending a second copy of the entire catalogue.
function metricHints(question, reports) {
  const hints = [];
  if (reports.tax && /ஜிஎஸ்டி|கெஎஸ்டி/u.test(question) && /கிரெடிட்/u.test(question))
    hints.push(
      'Tamil spoken GST and credit terms can describe the tax payable report. இந்த மாதம் means this month. Do not file or pay.'
    );

  if (reports.grossProfit && reports.netProfit) {
    const basis = require('./ai-assist-income-language').expenseBasis(question);
    if (basis === 'gross_profit' || basis === 'profit')
      hints.push(
        'Operating expense basis: ' +
          (basis === 'gross_profit' ? 'before shop expenses' : 'after shop expenses') +
          '. Separate this from the cost of goods.'
      );
  }
  if (
    reports.monthlyTrend &&
    /மாதம் மாதமாக|மாதந்தோறும்|மாத வாரியாக|மாதாந்திர|महीने दर महीने|मासिक/u.test(question)
  )
    hints.push(
      'Monthly series. Use monthlyTrend for monthly turnover. இந்த ஆண்டு means this year.'
    );
  if (reports.segments && /\brepeat(?:ed)?\b/i.test(question))
    hints.push(
      'Count repeat customers (how many, kitne, count) with segments. Named lists and distinct visit days are different metrics.'
    );
  if (/\biss? mahine\b/i.test(question)) hints.push('Is mahine means this month.');
  if (/\bis hafte\b/i.test(question)) hints.push('Is hafte means this week.');
  if (/\bippothu\b|தற்போது/iu.test(question))
    hints.push('Current snapshot reports take no period. For activity so far today use today.');
  return hints.join(' ');
}
function focusReports(input) {
  const report = input.tools?.find((t) => t?.toolSpec?.name === 'report');
  if (!report) return input;
  let request;
  try {
    request = JSON.parse(input.prompt);
  } catch {
    return input;
  }
  if (
    !request ||
    typeof request.question !== 'string' ||
    !request.reports ||
    typeof request.reports !== 'object' ||
    !Object.values(request.reports).every((value) => typeof value === 'string')
  )
    return input;
  const { question, reports, lastReport } = request;
  if (!reports || lastReport || !question) return input;
  const hints = metricHints(question, reports);
  if (hints) input = { ...input, system: input.system + ' ' + hints };
  const candidates = rankReports(reports, question);
  if (!candidates.length) return input;
  const short = Object.fromEntries(candidates.map((key) => [key, reports[key]]));
  const remaining = Object.keys(reports).filter((key) => !candidates.includes(key));
  // Include metric definitions only when they apply to an offered candidate.
  const distinctions = [
    [
      'unsold',
      'Zero sales means no units sold during the period, even if stock remains. A low but positive sales count differs from zero.',
    ],
    [
      'slow',
      'Rank the fewest units sold only when the user asks about slow sales, not a strict absence of sales.',
    ],
    ['zeroStock', 'A zero inventory balance is a current quantity, not a measure of sales.'],
    ['lowStock', 'A reorder point is a threshold for available quantity, not a price.'],
    ['total', 'A single sales amount across all forms of payment is one total.'],
    ['salesByTender', 'Group by payment method only for a split, individual amounts or shares.'],
    [
      'teamSales',
      'A comparison of sales across employees or cashiers means teamSales. A single employee lookup needs an explicit person name.',
    ],
    [
      'items',
      'Rank products by total units sold with items. Use stock velocity only for rates per day or movement speed.',
    ],
    [
      'bill',
      'Receipt and checkout spending is customer spend. A largest checkout is a single bill, not a shop expense.',
    ],
    [
      'averageCustomerSpend',
      'Use distinct buyers only for spend per customer across purchases. Average bill size, even a customer’s bill, uses averageTransactionValue.',
    ],
    ['averageTransactionValue', 'Mean spend per receipt is a sales average.'],
    [
      'grossMargin',
      'Profit as a share of revenue is a margin. Use gross margin before overheads, net margin after overheads.',
    ],
    [
      'grossProfit',
      'Deducting product costs before shop expenses (expenses se pehle) gives gross profit.',
    ],
    [
      'netProfit',
      'Remaining earnings after both goods and running costs (खर्च काटकर, kharcha kaat kar, செலவுகளைக் கழித்த பிறகு) are net profit. Stock valuation is unsold goods, not earnings.',
    ],
    [
      'dailyTrend',
      'Day by day (நாள் தோறும்) means a chronological daily series, not grouped weekdays.',
    ],
    [
      'negativeStock',
      'Tracked balances below zero (பூஜ்யத்திற்கு கீழே) concern quantities, not dates.',
    ],
    ['categories', 'Department or category sales (துறை வாரியாக) require one grouped sales report.'],
  ]
    .filter(([key]) => candidates.includes(key))
    .map(([, text]) => text)
    .join(' ');
  const guidance =
    'Prefer one report when possible. Distinguish single-sided balances from a comparison of both sides. Use segments for repeat purchase counts over a calendar period and returningCustomers for regular shoppers by separate visit days. Consider the closest reports first. Use the precise metric requested, including when dictated or in another language. If no single tool fits, clarify. A receipt lookup cannot return goods or edit a bill. If an operation is unavailable, clarify instead of substituting a different action.';
  return {
    ...input,
    prompt: JSON.stringify({ ...request, reports: short, otherReportKeys: remaining }),
    tools: input.tools.map((t) =>
      t !== report
        ? t
        : {
            toolSpec: {
              ...report.toolSpec,
              description:
                'Read one business metric. ' +
                candidates
                  .map((key) => key + ' = ' + reports[key].slice(0, 110))
                  .join(' ')
                  .slice(0, 760),
            },
          }
    ),
    system: input.system + ' ' + guidance + ' ' + distinctions,
  };
}
// Native tools carry the complete list. Trim only whole duplicate descriptions,
// never the question, prior context, filters or schemas. Leave an oversized
// non-catalogue request for the service to refuse before inference.
function fitNativeReports(input, limit) {
  if (!input.prompt || input.prompt.length <= limit) return input;
  const spec = input.tools?.find((t) => t?.toolSpec?.name === 'report')?.toolSpec;
  const allowed = spec?.inputSchema?.json?.properties?.report?.enum;
  if (!Array.isArray(allowed)) return input;
  let body;
  try {
    body = JSON.parse(input.prompt);
  } catch {
    return input;
  }
  const descriptions = body?.reports;
  if (
    typeof body?.question !== 'string' ||
    !descriptions ||
    typeof descriptions !== 'object' ||
    Array.isArray(descriptions) ||
    !Object.entries(descriptions).every(
      ([key, value]) => allowed.includes(key) && typeof value === 'string'
    )
  )
    return input;
  const request = { ...body };
  fitDescriptions(request, body, descriptions, limit);
  return { ...input, prompt: JSON.stringify(request) };
}
function fitDescriptions(request, body, descriptions, limit) {
  // Preserve every legal key in the schema. Spend remaining space on the
  // previously selected report and relevant definitions before other text.
  const ranked = rankReports(descriptions, body.question);
  const keys = new Set([...ranked, ...Object.keys(descriptions)]);
  const { reportCapabilities } = require('./ai-assist-report-capabilities');
  const prior = body.lastReport?.intent;
  const ordered = prior
    ? [...keys].sort(
        (a, b) =>
          Number(reportCapabilities[b]?.intent === prior) -
          Number(reportCapabilities[a]?.intent === prior)
      )
    : [...keys];
  request.reports = {};
  let room = limit - JSON.stringify(request).length;
  for (const key of ordered) {
    const length = JSON.stringify({ [key]: descriptions[key] }).length - 1;
    if (length <= room) {
      request.reports[key] = descriptions[key];
      room -= length;
    }
  }
}

// Providers without native tool calling need the same per-turn contract.
// Keep runtime values (including an operator name in a schema enum) in the
// user message. Never put them in system instructions or rebuild permissions.
function textPlannerRequest(input, limit) {
  if (!input.tools?.length) return input;
  let body;
  try {
    body = JSON.parse(input.prompt);
  } catch {
    return input;
  }
  if (typeof body?.question !== 'string') return input;
  const tools = {};
  for (const { toolSpec } of input.tools) {
    const { name, description, inputSchema } = toolSpec;
    tools[name] = { description, input: inputSchema.json };
  }
  const request = { ...body, tools };
  // These enumerations are present in the exact schema above. Context,
  // including the previous report and its filters, must remain verbatim.
  if (tools.report?.input.properties.period?.enum) delete request.periods;
  const descriptions = body.reports;
  let prompt = JSON.stringify(request);
  if (prompt.length > limit && descriptions && tools.report?.input.properties.report?.enum) {
    fitDescriptions(request, body, descriptions, limit);
    prompt = JSON.stringify(request);
  }
  const system =
    (input.system || '') +
    ' Tools are provided in the tools object. Ignore fallback formats for requests without tools. Select the most specific operation matching the requested outcome. ' +
    (tools.invoice_payment
      ? 'A request to record a tender against a bill is a payment review. For invoice_payment always include method when the operator names the tender. '
      : '') +
    (tools.report ? 'For ranked products distinguish unit sales from sales value. ' : '') +
    ' Use the exact tool name and its input schema. Respond with one JSON object {"toolUse":{"name":"...","input":{...}}}. Do not combine calls. Include every supplied field even when optional in the schema. Never invent missing values. For ambiguity choose clarify. Output JSON only, without explanations.';
  return { ...input, prompt, system };
}
module.exports = { rankReports, focusReports, fitNativeReports, textPlannerRequest };
