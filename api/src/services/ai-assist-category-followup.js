'use strict';

const ranking = require('./ai-assist-product-ranking');
const { validRankingCategory } = require('./ai-assist-report-language');

function parse(question) {
  const text = question
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^please /i, '');
  const items =
    /^(?:(?:which|what) (?:items|products) (?:sold|did we sell)(?: the most)?|what (?:sold|did we sell)|(?:show|list)(?: me)? (?:the )?(?:top |best[- ]selling )?(?:products|items)(?: sold)?) (?:in|from|for|under) (.+)$/i.exec(
      text
    );
  if (items) {
    const period = / (today|yesterday|(?:this|last) (?:week|month|year))$/i.exec(items[1]);
    return {
      items: true,
      selector: period ? items[1].slice(0, period.index) : items[1],
      period: period?.[1],
    };
  }
  const units = /^how many units did (.+) sell$/i.exec(text);
  const amount =
    /^how much (?:did (.+) (?:make|sell|bring in|generate)|was (?:sold )?in (.+))$/i.exec(text);
  const only = /^(?:just|only) (.+)$/i.exec(text);
  if (units || amount || only)
    return {
      selector: units?.[1] || amount?.[1] || amount?.[2] || only[1],
      units: !!units,
      only: !!only,
    };
  if (/^(?:which|what) (?:one|category) sold (?:the )?most units$/i.test(text))
    return { leader: true };
}

function choose(request, rows) {
  const raw = request.selector?.toLowerCase();
  const selector = raw
    ?.replace(/^the /, '')
    .replace(/^category /, '')
    .replace(/ category$/, '');
  if (request.leader) {
    const best = rows.reduce((max, row) => Math.max(max, row[4]), -Infinity);
    return rows.filter((row) => row[4] === best);
  }
  const exact = rows.filter((row) => row[1].toLowerCase() === raw);
  if (exact.length) return exact;
  const named = rows.filter((row) => row[1].toLowerCase() === selector);
  if (named.length) return named;
  if (/^(?:top|leading|best[- ]selling)$/.test(selector))
    return rows.filter((row) => row[2] === rows[0][2]);
  const index = [
    'first',
    'second',
    'third',
    'fourth',
    'fifth',
    'sixth',
    'seventh',
    'eighth',
    'ninth',
    'tenth',
  ].indexOf(selector);
  const number = /^#?([1-9]\d{0,2})(?:st|nd|rd|th)?$/.exec(selector);
  return [rows[number ? Number(number[1]) - 1 : index]].filter(Boolean);
}

async function resolve(req, request, previous) {
  if (!request || previous?.intent !== 'category_performance') return;
  const { scope, ranking_export: report, period } = previous;
  const clarify = (clarification) => ({ intent: 'category_performance', clarification });
  if (!report || !scope) return clarify('Run sales by category again to select a category.');
  const verified = await ranking.verifiedExport(req, {
    intent: previous.intent,
    report_branch: scope.branch_id,
    from: scope.from,
    to: scope.to,
    check: report.check,
  });
  if (verified.status) return { status: verified.status, message: verified.message };
  const { rows } = verified.data;
  if (new Set(rows.map((row) => row[0])).size !== 1 || rows.some((row) => row[5]))
    return clarify('Choose a complete category report in one currency first.');
  const matches = choose(request, rows);
  if (!matches.length) {
    if (request.only || (!request.items && !/\bcategory\b/i.test(request.selector))) return;
    return clarify('Which category from the report do you mean? Use its name or row number.');
  }
  if (matches.length > 1 && !request.leader)
    return clarify('More than one category matches. Which row number do you mean?');
  const [currency, name, sales, share, units] = matches[0];
  if (request.items) {
    if (
      rows.filter((row) => row[1].toLowerCase() === name.toLowerCase()).length !== 1 ||
      !validRankingCategory(name) ||
      /^(?:Uncategorized|Unnamed category)$| \((?:name only|\d+)\)$/i.test(name)
    )
      return clarify('The receipt category has no unique name. Choose another category.');
    return {
      intent: 'top_items',
      categorySelection: name,
      period: request.period ? require('./ask-posnic.service').periodFrom(request.period) : period,
      ...(!request.period ? { productWindow: scope } : {}),
    };
  }
  const summary = request.leader
    ? matches.length > 1
      ? matches.length + ' categories tied at ' + units + ' units each.'
      : name + ' sold the most units (' + units + ').'
    : request.units
      ? name + ' sold ' + units + (units === 1 ? ' unit.' : ' units.')
      : name +
        ' · ' +
        currency +
        ' ' +
        sales +
        ' · ' +
        units +
        (units === 1 ? ' unit' : ' units') +
        (typeof share === 'number' ? ' · ' + share + '% of sales.' : '.');
  return { intent: 'category_performance', period, categorySummary: summary };
}
module.exports = { parse, resolve };
