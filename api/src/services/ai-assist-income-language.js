'use strict';

// A stock cost can be an input to an earnings calculation. "Goods left on
// the shelf at cost" alone still refers to inventory, not retained income.
function incomeAfterCosts(text) {
  const costs = /\b(?:overheads?|expenses?|cogs|costs?|kharch\w*)\b|खर्च|लागत|செலவு/iu;
  const earnings =
    /\b(?:earnings?|earned|profit|income|takings|turnover|revenue|margin|munafa)\b|मुनाफ|कमाई|லாபம்/iu;
  const remainder = /\b(?:left|keep|kept|remain\w*|bacha)\b|बच/iu;
  const operating =
    /\b(?:overheads?|expenses?|(?:operating|running|shop|store|business) costs?|kharch\w*)\b|खर्च/iu;
  return (
    costs.test(text) && (earnings.test(text) || (remainder.test(text) && operating.test(text)))
  );
}
// Bind the requested measure to its operating-cost qualifier. A margin
// is a ratio even when the operator introduces it with "how much".
const spanishEarnings =
  /^¿?(?:(?:cuánto|cuál) (?:fue|es) |muestra )?(?:el margen de (?:beneficio|ganancia)|el beneficio|la ganancia)(?: (?:que dejaron|de) las ventas)? de (?:hoy|ayer),? (antes|después) de (?:deducir|restar|descontar) (?:los )?(?:costos|costes|gastos) (?:de funcionamiento|operativos|de operación)[?.!]*$/u;
function earningsRatio(text) {
  if (/\bmargen de (?:beneficio|ganancia)\b/iu.test(text)) return true;
  return /\b(?:margins?|(?:percentage|percent|proportion|share|fraction|ratio) of (?:our |the |my )?(?:revenue|takings|sales|turnover|each sale)|profit (?:percentage|percent|ratio))\b|प्रतिशत|சதவீத/iu.test(
    text
  );
}
// Keep the modifier bound to its cost type. A request can mention both
// "after product costs" and "before overheads" in either order.
const expenseQualifier =
  /\b(before|after|ahead of)\s+(?:(?:paying|covering|deducting|subtracting|taking out|any|all|the|our|my|other|recorded)\s+)*(?:(?:(?:usual |regular |routine )?(?:operating|business|shop|store|running|day to day|cash book|cashbook)|usual|regular|routine|other)\s+(?:costs?|expenses?|overheads?)|expenses?|overheads?)\b/gu;
const revenue = '(?:(?:our|the) )?(?:sales revenue|sales|revenue|turnover)';
const goods = '(?:the )?(?:cogs|product costs?)';
const expenses =
  '(?:the )?(?:(?:operating|business|running|shop|store) (?:costs?|expenses?|overheads?)|expenses?|overheads?)';
const directDeduction = new RegExp(
  '^' + revenue + ' (?:minus|less) ' + goods + '(?:,? (minus|less|and|before) ' + expenses + ')?$'
);
const reverseDeduction = new RegExp(
  '^(?:subtract|deduct) ' + goods + '(?: (and) ' + expenses + ')? from ' + revenue + '$'
);

// Parse a complete outlet expression in either direction. The report
// service owns the date range and arithmetic. Only one period may modify
// the expression, so a comparison never collapses into a single total.
function salesDeductions(text) {
  if (!/\b(?:minus|less|subtract|deduct)\b/.test(text)) return;
  let periods = 0;
  const expression = text
    .replace(
      /\b(?:for )?(?:today|yesterday|(?:this|last) (?:week|month|year))(?:'s)?,?(?=\s|[.?!]*$)/g,
      () => {
        periods++;
        return '';
      }
    )
    .replace(/[.?!]+$/, '')
    .trim()
    .replace(/ +/g, ' ')
    .replace(/^(?:what(?:'s| is| was)|show(?: me)?|calculate) /, '');
  if (periods > 1) return;
  const match = directDeduction.exec(expression) || reverseDeduction.exec(expression);
  if (match) return match[1] && match[1] !== 'before' ? 'profit' : 'gross_profit';
}

function tamilProfitBasis(question) {
  // Spoken Tamil can place the date on either side of the deduction.
  // Bind only an unfiltered outlet amount with a single day.
  const tamil =
    /^(?:(இன்று|இன்றைக்கு|நேற்று) )?(?:மொத்த விற்பனையிலிருந்து )?(?:ஓவர்ஹெட்|(?:இயக்கச் )?செலவுகளை) (கழிப்பதற்கு முன்(?:பு)?|கழித்த பிறகு|கழிச்சுட்டு),? (?:(இன்று|இன்றைக்கு|நேற்று) )?(?:நாம சம்பாதிச்ச )?(?:லாபம்|இலாபம்) எவ்வளவு[?!.]*$/u.exec(
      question.normalize('NFC').trim().replace(/\s+/gu, ' ')
    );
  if (tamil && Boolean(tamil[1]) !== Boolean(tamil[3]))
    return tamil[2].startsWith('கழிப்பதற்கு') ? 'gross_profit' : 'profit';
}

function expenseBasis(question) {
  const salesProfit =
    /^(?:कोई |सभी )?(?:ऑपरेटिंग |परिचालन |दुकान के )?खर्च(?:े|ों)? (?:घटाए|निकाले|काटे) बिना,? (?:आज|कल) (?:की )?(?:सेल्स|बिक्री) (?:पर|में) (?:कुल )?(?:मुनाफ़?ा|लाभ) कितना (?:रहा|हुआ|है)[?!.।]*$/u;
  if (salesProfit.test(question.normalize('NFC').trim().replace(/\s+/gu, ' ')))
    return 'gross_profit';
  const tamil = tamilProfitBasis(question);
  if (tamil) return tamil;
  const qualifier = spanishEarnings.exec(
    question.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ')
  );
  if (qualifier) return qualifier[1] === 'antes' ? 'gross_profit' : 'profit';
  const french = question
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/gu, ' ')
    .trim();
  if (
    /^(?:alors,? )?(?:dis-moi,? )?quel bénéfice brut (?:on a fait|avons-nous réalisé) (?:aujourd'hui|hier) sur les ventes(?:,? (?:une fois les frais d'exploitation mis de côté|avant les frais d'exploitation))?[ ?.]*$/u.test(
      french
    )
  )
    return 'gross_profit';
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[-\s]+/gu, ' ')
    .replace(/\bhow much did (we|i|the shop) (?:really|actually) make\b/g, 'how much did $1 make')
    .replace(
      /\bafter (?:deducting |subtracting )?all costs(?= (?:today|yesterday|(?:this|last) (?:week|month|year))[?.!]*$|[?.!]*$)/,
      'after expenses'
    )
    // Only normalize exclusions of overheads. Product costs, tax and
    // specific expense categories cannot be substituted for all overheads.
    .replace(
      /\b(?:not counting|excluding|without deducting|before subtracting) (?=(?:the |our )?(?:expenses|overheads|(?:operating|running|shop|store) (?:costs|expenses))(?=[?!.]*$))/,
      'before '
    )
    // Bare plural bills at the end of an expense qualifier refer to
    // overheads. Leave numbered bills and customer bills to receipt lookup.
    .replace(
      /\b(?:before(?: paying| covering)?|not counting|excluding) (?:our |the )?(?:operating |shop |store )?bills(?=[?!.]*$)/,
      'before expenses'
    )
    // Keep the direction and the cost noun together for spoken clauses.
    .replace(
      /\b(before|after) (?:(?:we|i|you|they) (?:take|took|deduct|deducted|subtract|subtracted|pay|paid|account for|accounted for)|taking|accounting for|factoring in) (?=(?:(?:any|the|our|all|recorded|operating|business|store|shop|running) )*(?:expenses?|overheads?|costs?)\b)/g,
      '$1 '
    )
    .replace(
      /\b(?:(?:stock|inventory) costs?|cost of goods(?: sold)?|paying for (?:the )?(?:stock|merchandise))\b/g,
      'cogs'
    );
  // A trailing request for a ratio changes the unit, not the accounting
  // basis. Do not infer gross earnings for a net or filtered measure.
  if (
    /^(?:(?:what(?:'s| is| was)|show(?: me)?|calculate) )?(?:(?:today|yesterday|(?:this|last) (?:week|month|year))'s )?gross profit(?: from all sales)?(?:,? (?:not counting|before|excluding) (?:any |the )?(?:operating |running )?(?:costs|expenses|overheads))?,? (?:just |only |as )?(?:the |a )?(?:margin|profit margin)[.?!]*$/.test(
      text
    )
  )
    return 'gross_profit';
  const formula = salesDeductions(text);
  if (formula) return formula;
  if (
    !/\b(?:earn(?:ed|ings)?|made|how much did (?:we|i|the shop) make|profit|left|keep|kept|remain(?:ed|s)?|munafa|laabh)\b|मुनाफा|लाभ|कमाई|லாபம்|இலாபம்/u.test(
      text
    ) &&
    !earningsRatio(text)
  )
    return;
  // A combined amount across every item is an outlet measure, not a product ranking.
  if (
    /^(?:batao,? )?(?:aaj|kal) (?:ke|ki) sales (?:pe|par) (?:chhote bade )?(?:sab|sabhi|saare) (?:items|products) (?:mein|me) (?:mila kar|milakar|mila ke) (?:operating )?kharch[ae] se p[ae]hle kitna (?:gross profit|munafa) (?:hua|hai)[?.!]*$/.test(
      text
    )
  )
    return 'gross_profit';
  // A shop total cannot answer a filtered, hypothetical or scheduled request.
  if (
    /\b(?:net|gross|why|forecasts?|predict|next|tomorrow|employees?|cashiers?|customers?|suppliers?|categor(?:y|ies)|branch(?:es)?|items?|sku|by|excluding|without|products|product wise|stock|units|inventory|per|send|schedule|email|weekly|monthly|daily|how to|what if|would|could have|rent|wages|tax(?:es)?|except|only)\b|[%₹$]/u.test(
      text
    )
  )
    return;
  const qualifiers = new Set(Array.from(text.matchAll(expenseQualifier), (match) => match[1]));
  const before =
    qualifiers.has('before') ||
    qualifiers.has('ahead of') ||
    /\b(?:expenses?|overheads?|kharch[ae])\s+se\s+p[ae]hle\b|खर्च(?:ों|े|ा)? (?:निकालने |घटाने |काटने )?से पहले|செலவு(?:களு)?க்கு முன்/u.test(
      text
    );
  const after =
    qualifiers.has('after') ||
    /\b(?:expenses?|overheads?|kharch[ae])\s+ke\s+baad\b|खर्च(?:ों|े|ा)? (?:निकालने |घटाने |काटने )?के बाद|செலவு(?:களு)?க்குப்? பிறகு/u.test(
      text
    );
  if (
    (before && after) ||
    /\b(?:before and after|after and before) (?:operating |shop )?(?:expenses?|overheads?)\b/.test(
      text
    )
  )
    return 'financial_summary';
  if (before) return 'gross_profit';
  if (after) return 'profit';
  if (
    earningsRatio(text) &&
    /\bafter (?:the )?cogs\b/.test(text) &&
    !/\b(?:expenses?|overheads?|costs?|and|plus|minus|less)\b/.test(text)
  )
    return 'gross_profit';
}
// A basis-only reply can refine a report, but cannot supply a date,
// employee, product or payment filter of its own.
// Named measures only inherit a period after a paired earnings result.
function pairedMeasure(question) {
  const match =
    /^(?:(?:and|what about|how about|show me|show|just) )?(?:(?:the|only) )?(gross profit|net profit|(?:total |recorded )?sales)(?: only)?[?.!]*$/i.exec(
      question.trim()
    );
  if (!match) return null;
  return /^gross/i.test(match[1])
    ? 'gross_profit'
    : /^net/i.test(match[1])
      ? 'profit'
      : 'recorded_total';
}
function basisReply(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:and|but) )?(?:(?:what|how) about )?/, '')
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  if (
    /^(?:after|less|minus|after deducting|after subtracting) (?:all |the |our )?(?:costs and )?(?:operating |running |business )?(?:expenses|overheads)$/.test(
      text
    ) ||
    /^(?:how much|what) (?:did (?:we|i)|do (?:we|i)) (?:actually )?(?:keep|take home)$/.test(text)
  )
    return 'profit';
  if (
    /^(?:before|excluding|without|before deducting|before subtracting) (?:all |the |our )?(?:operating |running |business )?(?:expenses|overheads)$/.test(
      text
    )
  )
    return 'gross_profit';
  return null;
}
// A sold-cost total is neither an inventory valuation nor a product named "cost of goods".
function soldCost(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ');
  return /^(?:(?:please )?(?:what(?:'s| is| was)|(?:show|give|tell)(?: me)?|calculate|check|report) )?(?:(?:my|our|the) )?(?:total )?(?:value of )?(?:cogs|cost of (?:goods sold|sales|(?:the )?(?:products|items) sold)|(?:goods|items|products) sold at (?:purchase )?cost)(?: (?:for )?(?:today|yesterday|(?:this|last) (?:week|month|year)))?$/.test(
    text
  );
}

// A relative comparison inherits only the measure and calendar period.
// Never carry forward figures or drop a custom time or product restriction.
function periodComparison(question, previous) {
  let text = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^please /, '');
  if (
    !/^(?:compare|cogs|cost of|total cost|the cost|goods sold|items sold|products sold)\b/.test(
      text
    )
  )
    return;
  text = text
    .replace(
      /^compare (today|yesterday|(?:this|last) (?:week|month|year))(?:['’]s)? (cogs|cost of sales|cost of goods sold)\b/,
      'compare $2 $1'
    )
    .replace(
      /^compare (cogs|cost of sales|cost of goods sold) (?:with|against|to) yesterday$/,
      'compare $1 today with yesterday'
    )
    .replace(
      /^compare (cogs|cost of sales|cost of goods sold) (?:with|against|to) (?:last|previous) (week|month|year)$/,
      'compare $1 this $2 with last $2'
    );
  const relative = /^compare(?: it| that| this)? (?:with|to|against) (.+)$/.exec(text);
  const metric = previous?.intent === 'comparison' ? previous.comparison_metric : previous?.intent;
  const eligible = ['cost_of_goods_sold', 'gross_profit', 'profit', 'gross_margin', 'net_margin'];
  const calendar = /^(today|yesterday|(?:this|last|previous) (?:week|month|year))$/;
  const pair = /^(?:the )?(?:previous|prior) period$/;
  const normalize = (v) => v.replace(/^this /, '').replace(/^(?:previous|last) /, 'last_');
  const adjacent = (a, b) => {
    for (const [present, past] of [
      ['today', 'yesterday'],
      ['week', 'last_week'],
      ['month', 'last_month'],
      ['year', 'last_year'],
    ]) {
      if ((present === a && past === b) || (present === b && past === a)) return present;
    }
  };
  let current, target, measure;
  if (relative) {
    if (
      !eligible.includes(metric) ||
      !previous.scope?.branch_id ||
      previous.paired_sales ||
      previous.ranking_hours ||
      previous.sales_hours
    )
      return;
    if (!calendar.test(relative[1]) && !pair.test(relative[1])) return;
    current = previous.period;
    target = relative[1];
    measure = metric;
  } else {
    const match =
      /^(compare )?(.+?) (?:for )?(today|yesterday|(?:this|last|previous) (?:week|month|year))(?: (?:with|to|against|vs\.?|versus|and) (.+))?$/.exec(
        text
      );
    if (!match || (!match[1] && !match[4]) || !soldCost(match[2])) {
      if (
        /\b(?:compare|vs|versus)\b/.test(text) &&
        /\b(?:cogs|cost of (?:sales|goods sold)|(?:goods|items|products) sold at cost)\b/.test(
          text
        ) &&
        !/\b(?:profit|margin|minus|subtract|expenses?|less)\b/.test(text)
      )
        return {
          clarification:
            'I can compare the whole outlet’s cost of goods sold for adjacent days, weeks, months or years. Which periods should I use?',
          suggestions: [
            'Compare COGS today with yesterday',
            'Compare COGS this month with last month',
          ],
        };
      return;
    }
    current = normalize(match[3]);
    target = match[4] || 'previous period';
    measure = 'cost_of_goods_sold';
  }
  const period = pair.test(target) ? current : adjacent(current, normalize(target));
  if (
    ![
      'today',
      'yesterday',
      'week',
      'month',
      'year',
      'last_week',
      'last_month',
      'last_year',
    ].includes(period)
  )
    return {
      clarification:
        'Choose two adjacent periods of the same kind, such as today and yesterday or this month and last month.',
    };
  return {
    intent: 'comparison',
    comparison_metric: measure,
    period,
    ...(relative && { comparisonBranch: previous.scope.branch_id }),
  };
}

// These shorthand replies only select a measure from a pending earnings question.
function earningsSelection(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(/,? (?:please|pls)$/, '')
    .replace(/^(?:i (?:mean|meant)|please) /, '')
    .replace(/^(?:what(?:'s| is) left|what remains) (?=after |before )/, '');
  if (/^(?:just |the )?(?:net|profit)$/.test(text)) return 'profit';
  if (/^(?:just |the )?(?:revenue|turnover)$/.test(text)) return 'recorded_total';
  return basisReply(text) || pairedMeasure(text);
}

module.exports = {
  earningsSelection,
  pairedMeasure,
  periodComparison,
  soldCost,
  basisReply,
  incomeAfterCosts,
  earningsRatio,
  expenseBasis,
  tamilProfitBasis,
};
