'use strict';

const ItemService = require('./item.service');
const platform = require('./ask-posnic-platform.service');
const { allowed } = require('./ai-assist-operator');

// Only an unqualified outlet snapshot. Named items, movement periods,
// valuation, stock cover and low-stock lists have their own workflows.
function matches(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .replace(/^(?:please |can you |could you )+/, '')
    .replace(/^wha tis /, 'what is ')
    .replace(/ (?:right now|now|currently)$/, '');
  return (
    /^(?:(?:show(?: me)?|check|give me|can i see|what(?:['’]?s| is)) )?(?:(?:the|our|my|this outlet['’]s) )?(?:current )?(?:inventory(?: levels?| summary| status| report)?|stock (?:levels?|summary|status|report|positions?|on hand))$/.test(
      text
    ) ||
    /^count (?:(?:my|our|the) )?(?:items|products|skus)$/.test(text) ||
    /^how many(?: (?:different|distinct|unique))?(?: (?:catalog|catalogue))? (?:items|products|skus) (?:do (?:i|we) have|are there)(?: (?:in (?:my|our|the) (?:catalog|catalogue)|at this (?:outlet|branch)))?$/.test(
      text
    )
  );
}

async function refinement(req, preferences, question) {
  if (!preferences.store_conversations || !req.body.conversation_id) return;
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?!.,]+$/, '')
    .trim()
    .replace(/^(?:and |please )+/, '');
  const match =
    /^(?:(?:which|what) ones (?:are )?|what about (?:the )?|how many (?:items |products |skus )?are |(?:list|show)(?: me)? (?:the )?)(?:still |running )?(low(?: on stock)?|out of stock|sold out|in stock)(?: ones| items| products)?$/.exec(
      text
    );
  if (!match) return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (prior?.intent !== 'help' || prior.inventoryBranch !== String(req.tenantContext.branchId))
    return;
  return match[1] === 'in stock' ? 'in' : match[1].startsWith('low') ? 'low' : 'out';
}

async function answer(req, preferences, level) {
  if (
    !allowed(req.user, 'item', 'read') ||
    !platform.capabilityAllowed(preferences, 'insights', req.user)
  )
    throw Object.assign(new Error('Item read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const result = await new ItemService().getAllItems({
    branchId,
    licenseId,
    includeSummary: true,
    ...(level ? { filters: { stockLevel: level } } : {}),
    options: level ? { limit: 3, sort: { name: 1, _id: 1 } } : { limit: 1 },
  });
  if (!result.status || !result.data?.summary) throw new Error('Could not read current inventory.');
  const { total, low, out } = result.data.summary;
  if (level) {
    const label = { in: 'in stock', out: 'out of stock', low: 'low on stock' }[level];
    const names = result.data.list.map(
      (row) =>
        String(row.name || row.itemid)
          .replace(/\s+/g, ' ')
          .trim() +
        ' (' +
        row.available_quantity +
        ')'
    );
    return {
      intent: 'current_inventory',
      mode: 'direct',
      scope: { branch_id: String(branchId) },
      link: '#/items',
      answer:
        total +
        ' ' +
        (total === 1 ? 'item' : 'items') +
        ' ' +
        label +
        ' at this outlet.' +
        (names.length
          ? '\n' +
            names.join(' · ') +
            (total > names.length ? ' · +' + (total - names.length) + ' more' : '')
          : ''),
    };
  }
  return {
    intent: 'current_inventory',
    mode: 'direct',
    scope: { branch_id: String(branchId) },
    link: '#/items',
    answer: total
      ? total +
        ' catalog item' +
        (total === 1 ? '' : 's') +
        ' at this outlet.\n' +
        low +
        ' low on stock · ' +
        out +
        ' out of stock.'
      : 'The item catalog for this outlet is empty.',
  };
}
function guide(user, level) {
  if (!allowed(user, 'item', 'read')) return 'Ask your shop admin for access to Items.';
  const filter = { low: 'Low stock', out: 'Out of stock', in: 'In stock' }[level];
  return (
    'Open Inventory → Items for this branch.\n' +
    (filter
      ? 'Open filters and choose “' + filter + '” under Stock level.'
      : 'Check the low-stock and out-of-stock counts above the list.')
  );
}
module.exports = { matches, answer, refinement, guide };
