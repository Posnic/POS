'use strict';

const ItemService = require('./item.service');
const platform = require('./ask-posnic-platform.service');
const { allowed } = require('./ai-assist-operator');

function matches(question) {
  const words = question
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .trim()
    .split(/\s+/);
  if (!words.some((word) => ['inventory', 'stock'].includes(word))) return false;
  // Match an unqualified snapshot only. Keep named items, dates, movements and writes
  // available to the more specific workflows.
  return words.every((word) =>
    /^(?:inventory|stock|what|whats|wha|tis|is|s|the|our|my|this|shop|outlet|current|currently|now|right|today|please|show|me|give|us|list|check|how|much|do|we|have|on|hand|in|at|of|a|report|overview|summary|status|available|levels?)$/.test(
      word
    )
  );
}

async function answer(req, question, preferences) {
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
    options: { limit: 1 },
  });
  if (!result.status) throw new Error('Could not read current inventory.');
  const { total, low, out } = result.data.summary;
  return {
    intent: 'current_inventory',
    mode: 'direct',
    scope: { branch_id: String(branchId) },
    answer: total
      ? `Current inventory at this outlet: ${total} catalog item${total === 1 ? '' : 's'}. Low stock: ${low}. Out of stock: ${out}. Open Items to see quantities by product.`
      : 'The item catalog for this outlet is empty.',
    link: '#/items',
  };
}

module.exports = { matches, answer };
