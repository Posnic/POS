'use strict';

const { ObjectId } = require('mongodb');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const { purchaseProductScope } = require('./purchase-visibility');
const { policy } = require('../utils/currency');
const { checkedAmount } = require('./ai-assist-recorded-sales');
const { productProfit } = require('./ask-posnic-product-profit');

// Only a short substitution may inherit the immediately preceding report.
// Resolve a measure before treating a short reply as a new item name.
const namedMeasures = ['product_profit', 'product_margin', 'product_revenue'];
function substitution(text) {
  const metric =
    /^(?:(?:what about|how about|and|show me|show|what is|what was) )?(?:the |its )?(gross (?:profit )?margin|profit margin|margin|(?:gross )?profit|(?:sales )?revenue|sales|units sold|quantity sold|how many (?:did we sell|were sold))(?: (?:for )?(today|yesterday|(?:this|last) (?:week|month|year)))?[?!.]*$/i.exec(
      text.trim()
    );
  if (metric) {
    const units = /units|quantity|how many/i.test(metric[1]);
    const intent = /margin/i.test(metric[1])
      ? 'product_margin'
      : /profit/i.test(metric[1])
        ? 'product_profit'
        : 'product_revenue';
    return {
      measure: intent,
      units,
      period: metric[2]?.toLowerCase().replace('this ', '').replace(' ', '_'),
    };
  }
  const match =
    /^(?:(?:what|how) about |and |instead (?:use )?|for |(sku[: ]+))(.{1,120}?)\s*[?!]*$/i.exec(
      text.trim()
    );
  if (!match) return;
  const name = match[2].trim();
  if (!name) return;
  if (match[1]) return { sku: name };
  if (/^(?:sku[: ]+)/i.test(name)) return { sku: name.replace(/^sku[: ]+/i, '') };
  if (
    /\b(?:today|yesterday|tomorrow|weeks?|months?|days?|years?|branches|outlets|sales|revenue|profit|margin|cashiers?|inventory|stock|tax|payments?|discounts?|refunds?|customers?|expenses?|suppliers?|cash|all time)\b/i.test(
      name
    )
  )
    return;
  return { name };
}

function followup(selection, previous) {
  if (!selection || !previous) return;
  const scope = previous.scope;
  if (!scope?.branch_id || !scope.from || !scope.to) return;
  const named = namedMeasures.includes(previous.intent) && previous.profit_item_id;
  if (selection.measure) {
    const receipt = previous.intent === 'top_items' && previous.ranking_product;
    if (!named && !receipt) return;
    if (receipt && !previous.receipt_item_id)
      return {
        clarification:
          'I need one matching receipt item. Ask for the product by its unique item code.',
      };
    return {
      intent: selection.measure,
      period: selection.period || previous.period,
      sales_branch: scope.branch_id,
      profit_selection: {
        id: previous.profit_item_id || previous.receipt_item_id,
        units: selection.units,
      },
      ...(!selection.period && { product_period: scope }),
    };
  }
  if (named || (previous.intent === 'clarification' && previous.profit_choice)) {
    const product = selection.sku || selection.name;
    if (!require('./ai-assist-report-language').validReceiptProduct(product)) return;
    return {
      intent: named ? previous.intent : previous.profit_measure || 'product_profit',
      period: previous.period,
      sales_branch: scope.branch_id,
      profit_selection: {
        ...(selection.sku ? selection : { product }),
        units: previous.units_only,
      },
      product_period: scope,
    };
  }
  if (
    !(
      previous.intent === 'comparison' &&
      (scope.product_id || scope.product_ids) &&
      previous.comparison_metric === 'sales'
    ) &&
    !(previous.intent === 'clarification' && previous.product_choice)
  )
    return;
  return {
    intent: 'comparison',
    comparison_metric: 'sales',
    period: previous.period,
    sales_branch: scope.branch_id,
    product_selection: selection,
    product_period: scope,
  };
}

function movement(group, code) {
  const {
    units: [a, b],
    average: [before, after],
    digits,
  } = group;
  if (!a || !b)
    return !a ? 'No units sold in the earlier period.' : 'No units sold in the current period.';
  if (group.mixedUnits) return 'The recorded units differ, so quantities cannot be compared.';
  return (
    'Units ' +
    a +
    ' → ' +
    b +
    ' · Avg/unit ' +
    code +
    ' ' +
    before.toFixed(digits) +
    ' → ' +
    after.toFixed(digits) +
    '.'
  );
}

async function catalogLookup(req, model) {
  if (
    !moduleAccessAllowed(req.user, 'item', 'read') ||
    !moduleAccessAllowed(req.user, 'sales', 'read')
  )
    throw Object.assign(new Error('Item and sales access are required.'), { statusCode: 403 });
  const filter = await purchaseProductScope(req.tenantContext);
  const items = await model.getCollection('items');
  const lookup = async (key) =>
    items
      .find(
        {
          $and: [filter, key],
          deleted: { $ne: true },
          is_deleted: { $ne: true },
          training: { $ne: true },
          is_training: { $ne: true },
        },
        { projection: { name: 1, itemid: 1 } }
      )
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
  return lookup;
}
// A bare revenue subject can be an item or a customer. Never use an
// inaccessible record to disambiguate, or choose an arbitrary matching row.
function bareRevenue(question) {
  return (
    /^(?:show |what (?:are|were) )?(?:total )?revenue (?:for|from) (?!customer\b|item\b|product\b)/i.test(
      question.trim()
    ) && !/\ball[ -]time\b/i.test(question)
  );
}
async function revenueSubject(req, model, name) {
  const lookup = await catalogLookup(req, model);
  const matches = await lookup({ $or: [{ name }, { itemid: name }] });
  if (!matches.length) return;
  const receipts = require('./ai-assist-largest-bill');
  if (receipts.canReadCustomerRevenue(req)) {
    const customers = await model.getCollection('customers');
    const match = await customers.findOne(
      await receipts.customerFilter(req.tenantContext, { name }),
      { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } }
    );
    if (match) return { ambiguous: true };
  }
  return { product: name };
}

async function namedReport(req, model, selection, range, period, intent) {
  const lookup = await catalogLookup(req, model);
  const product = selection.product;
  const matches = selection.id
    ? await lookup({ _id: new ObjectId(selection.id) })
    : selection.sku
      ? await lookup({ itemid: selection.sku })
      : await lookup({ $or: [{ name: product }, { itemid: product }] });
  if (matches.length !== 1)
    return {
      answer: matches.length
        ? 'More than one item matches. Ask again with its unique item code.'
        : 'I couldn’t find that item at this outlet. Check the name or item code.',
      intent: 'clarification',
      profit_choice: true,
      profit_measure: intent,
      units_only: !!selection.units,
    };
  const item = matches[0];
  const report = await productProfit(
    model,
    range,
    period,
    intent,
    null,
    [String(item._id)],
    item.name || item.itemid || product,
    selection.units
  );
  return {
    ...report,
    profit_item_id: String(item._id),
    ...(selection.units && { units_only: true }),
  };
}
async function compareProduct(req, model, selection, previous, current, explain) {
  const lookup = await catalogLookup(req, model);
  const search = (name) => lookup({ $or: [{ name }, { itemid: name }] });
  const pairError = {
    intent: 'clarification',
    answer: 'Reply with SKU followed by two different codes separated by “and”.',
  };
  // Try the entire catalog label before splitting "Bread and Butter".
  // Re-resolve every saved ID against the current outlet and item visibility.
  const exact = selection.ids
    ? []
    : selection.id
      ? await lookup({ _id: new ObjectId(selection.id) })
      : selection.sku
        ? await lookup({ itemid: selection.sku })
        : await search(selection.name);
  if (exact.length > 1)
    return {
      intent: 'clarification',
      answer: 'More than one item matches. Reply with SKU followed by its code.',
    };
  let found = exact;
  if (!found.length) {
    const parts =
      selection.ids ||
      selection.sku?.split(/\s+and\s+/i) ||
      selection.name?.split(/\s+(?:and|vs\.?|versus|against|&)\s+/i);
    if (!parts || parts.length === 1)
      return {
        intent: 'clarification',
        answer:
          'I couldn’t find that item at this outlet. Check the name or SKU and repeat the comparison.',
      };
    if (parts.length !== 2) return pairError;
    const matches = await Promise.all(
      parts.map((value) =>
        selection.ids
          ? lookup({ _id: new ObjectId(value) })
          : selection.sku
            ? lookup({ itemid: value })
            : search(value)
      )
    );
    if (matches.some((rows) => rows.length !== 1)) return pairError;
    found = matches.flat();
  }
  const ids = found.map((row) => String(row._id));
  if (new Set(ids).size !== ids.length) return pairError;
  const names = found.map((row) => row.name || row.itemid);
  if (names.length === 2 && names[0] === names[1])
    for (let i = 0; i < 2; i++) names[i] += ' (' + found[i].itemid + ')';
  const name = names.join(' and ');
  const currencies = new Map();
  for (const [index, range] of [previous, current].entries()) {
    const { groups, outlet } = await productProfit(
      model,
      range,
      null,
      'product_revenue',
      null,
      ids
    );
    for await (const row of groups) {
      const code = row._id.code;
      const digits = policy({
        currencyCode: code,
        currencyDigits:
          row.digits ?? (code === outlet.currencyCode ? outlet.currencyDigits : undefined),
      }).currencyDigits;
      const groupsForCode = currencies.get(code) || new Map();
      const group = groupsForCode.get(row._id.id) || {
        digits,
        values: [0, 0],
        units: [0, 0],
        average: [0, 0],
        unit: row.firstUnit,
      };
      if (
        !row.complete ||
        !Number.isFinite(Number(row.units)) ||
        Number(row.units) <= 0 ||
        (groupsForCode.size && groupsForCode.values().next().value.digits !== digits) ||
        group.digits !== digits ||
        typeof code !== 'string' ||
        !/^([A-Z]{3}|\p{Sc})$/u.test(code)
      )
        throw Object.assign(
          new Error('Check product amounts, returns and currency precision before comparing.'),
          { statusCode: 409 }
        );
      group.units[index] = Number(row.units);
      if (explain) group.average[index] = checkedAmount(row.average, digits);
      group.mixedUnits = group.unit !== row.firstUnit;
      group.values[index] = checkedAmount(row.revenue, digits);
      groupsForCode.set(row._id.id, group);
      currencies.set(code, groupsForCode);
    }
  }
  const views = [],
    answers = [];
  for (const [code, byId] of currencies) {
    const first = byId.values().next().value;
    const {
      digits,
      values: [a, b],
    } = first;
    if (ids.length === 2) {
      const rows = ids.map((id, i) => [names[i], ...(byId.get(id)?.values || [0, 0])]);
      const explanations = [];
      for (const [i, [label, old, now]] of rows.entries()) {
        const group = byId.get(ids[i]);
        if (explain) {
          const detail = group ? movement(group, code) : 'No units sold.';
          const sameQuantity = group && !group.mixedUnits && group.units[0] === group.units[1];
          if (sameQuantity && group.average[0] !== group.average[1]) {
            const direction = group.average[0] < group.average[1] ? 'more' : 'less';
            answers.push(label + ' · Same units, ' + direction + ' per unit.');
          } else answers.push(label + ' · ' + detail);
          explanations.push(label + ' · ' + detail);
        } else
          answers.push(
            label +
              ' before tax · ' +
              code +
              ' ' +
              old.toFixed(digits) +
              ' → ' +
              now.toFixed(digits) +
              '.'
          );
      }
      views.push({
        version: 1,
        title: 'Revenue before tax · ' + code,
        columns: ['Item', 'Previous', 'Current'],
        rows,
        chartColumn: 2,
        currencyColumns: [1, 2],
        currencyDigits: digits,
        ...(explain ? { note: explanations.join(' ') } : {}),
      });
      continue;
    }
    const title = name + ' · Revenue before tax';
    answers.push(
      name + ' before tax · ' + code + ' ' + a.toFixed(digits) + ' → ' + b.toFixed(digits) + '.'
    );
    if (explain) answers.push(movement(first, code));
    views.push({
      version: 1,
      title,
      columns: ['Period', 'Revenue (' + code + ')'],
      rows: [
        ['Previous period', a],
        ['Current period', b],
      ],
      chartColumn: 1,
      currencyColumn: 1,
      currencyDigits: digits,
    });
  }
  return {
    ...(ids.length === 1 ? { productId: ids[0] } : { productIds: ids }),
    source: 'Product revenue before tax',
    answer: answers.join('\n') || 'No recorded sales for ' + name + ' in either period.',
    ...(views.length === 1
      ? { presentation: views[0] }
      : views.length
        ? { presentations: views }
        : {}),
  };
}
// The report note retains both full timestamps and the outlet time zone.
// Only share a year or cut-off time when the two ranges actually agree.
function shortDates(start, end, from, to) {
  if (
    !start.isSame(end, 'month') ||
    !from.isSame(to, 'month') ||
    end.format('HH:mm') !== to.format('HH:mm')
  )
    return;
  const span = (a, b, year) =>
    (a.isSame(b, 'day') ? '' : a.format('D') + '–') + b.format(year ? 'D MMM YYYY' : 'D MMM');
  return (
    span(start, end, !end.isSame(to, 'year')) +
    ' → ' +
    span(from, to, true) +
    (to.isSame(to.clone().endOf('day')) ? '' : ' · ' + to.format('HH:mm'))
  );
}
module.exports = {
  bareRevenue,
  revenueSubject,
  namedMeasures,
  namedReport,
  compareProduct,
  substitution,
  followup,
  shortDates,
};
