'use strict';

const CategoryService = require('./customer-category.service');
const platform = require('./ask-posnic-platform.service');
const { FIELD_LIMITS } = require('../constants/customer-category.constants');

function parse(text) {
  const input = text
    .replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, '')
    .replace(/[.!?]$/, '');
  const request = /^(?:create|add|make|set up|start)\s+(?:(?:a|the|new|special)\s+)*(.+)$/i.exec(
    input
  );
  if (!request) return null;
  const pricing = /\s+(?:with|at)\s+(?:a\s+)?(\d+(?:\.\d{1,2})?)\s*%\s*(?:discount|off)$/i.exec(
    request[1]
  );
  if (pricing) request[1] = request[1].slice(0, pricing.index);
  const prefix =
    /^(?:customer (?:pricing )?(?:category|group)|pricing group)\s+(?:(?:named|called|for)\s+)?(.+?)(?:\s+(?:customers|clients))?$/i.exec(
      request[1]
    );
  const suffix = /^(.+?)\s+(?:customer (?:pricing )?(?:category|group)|pricing group)$/i.exec(
    request[1]
  );
  const name = (prefix || suffix)?.[1].trim();
  if (
    !name ||
    /[%\n]|\b(?:with|and then|except|only|discount|all outlets|across|assign|move|including)\b/i.test(
      name
    )
  )
    return null;
  return {
    kind: 'customer_group',
    name,
    ...(pricing ? { requestedRate: Number(pricing[1]) } : {}),
  };
}

async function follow(req, question) {
  const rate =
    /^(?:(?:give them|set it to|make it|apply|set|use|give this group)\s+)?(\d+(?:\.\d{1,2})?)\s*%(?:\s*(?:off|discount))?[.!?]?$/i.exec(
      question.trim()
    );
  if (!rate || !req.body.conversation_id) return null;
  const previous = await platform.previousAnswer(req, req.body.conversation_id);
  if (
    previous?.intent !== 'catalog_saved' ||
    previous.catalog_kind !== 'customer_group' ||
    previous.catalog_branch !== String(req.tenantContext.branchId) ||
    !previous.groupId
  )
    return null;
  return {
    kind: 'group_pricing',
    target: previous.groupName,
    groupId: previous.groupId,
    percent: Number(rate[1]),
  };
}

async function review(req, db, op) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const { allowed } = require('./ai-assist-operator');
  const pricingAllowed =
    allowed(req.user, 'setting', 'read') && allowed(req.user, 'setting', 'write');
  if (op.requestedRate != null && !pricingAllowed)
    fail('Settings access is required to set up a group with pricing.', 403);
  if (op.requestedRate != null && !(op.requestedRate > 0 && op.requestedRate < 100))
    fail('Choose a discount above 0% and below 100%.', 400);
  if (
    op.name.length < FIELD_LIMITS.NAME_MIN ||
    op.name.length > FIELD_LIMITS.NAME_MAX ||
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’_-]*$/u.test(op.name)
  )
    fail(
      'Enter one customer group name using letters, numbers, spaces, apostrophes, & or hyphens.',
      400
    );
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license });
  if (!branch) fail('Check the active outlet before creating a group.', 409);
  const existing = await db
    .collection('customer_category')
    .findOne(
      { ...scope, name: op.name, is_deleted: { $ne: true } },
      { collation: { locale: 'en', strength: 2 } }
    );
  if (existing)
    return {
      changes: [],
      reason:
        existing.name +
        ' already exists here. To review pricing, specify the group and discount percentage.',
    };
  return {
    pricingAllowed,
    branch: branch.branch_name || branch.name || String(scope.branch_id),
    changes: [{ name: op.name }],
  };
}

function preview(op, plan) {
  if (!plan.changes.length) return { answer: plan.reason };
  return {
    answer: 'Create a customer group at ' + plan.branch + '?',
    presentation: {
      version: 1,
      title: 'New customer group',
      columns: ['Group', 'Members', 'Pricing'],
      rows: [[op.name, '0', 'Standard']],
      note: !plan.pricingAllowed
        ? 'This creates an empty category. A settings administrator can set its pricing.'
        : op.requestedRate
          ? 'Only the group will be created. Review the ' +
            op.requestedRate +
            '% discount separately before applying it.'
          : 'This creates an empty category. You can set its discount separately. No customers or prices will change.',
    },
  };
}

async function confirm(req, db, filter, row) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const proposals = db.collection('assist_proposals');
  const claim = await proposals.updateOne(
    { ...filter, state: 'pending' },
    { $set: { state: 'executing' } }
  );
  if (!claim.modifiedCount) fail('This group review is no longer pending.', 409);
  const executing = { _id: row._id, session: filter.session, state: 'executing' };
  const name = row.op.name;
  let groupId;
  try {
    const current = await review(req, db, row.op);
    if (JSON.stringify(current) !== JSON.stringify(row.plan))
      fail('The outlet or group changed. Request a fresh review.', 409);
    const saved = await new CategoryService().createCustomerCategory(
      {
        ...scope,
        name,
        description: '',
        branch_name: row.plan.branch,
        created_by: req.user.username,
        created_by_id: req.user._id,
      },
      { reviewed: true }
    );
    if (
      !saved.status ||
      !saved.data?._id ||
      !(await db.collection('customer_category').findOne({
        ...scope,
        name,
        _id: saved.data._id,
        is_deleted: false,
      }))
    )
      fail('Could not verify the new group. Check Customer Categories before trying again.', 409);
    groupId = String(saved.data._id);
  } catch (error) {
    await proposals.updateOne(executing, { $set: { state: 'invalidated' } });
    throw error;
  }
  const data = {
    intent: 'catalog_saved',
    catalog_kind: row.op.kind,
    catalog_branch: String(scope.branch_id),
    groupId,
    groupName: name,
    requestedRate: row.op.requestedRate,
    answer:
      'Created ' +
      name +
      ' at ' +
      row.plan.branch +
      '. Standard prices still apply. ' +
      (!row.plan.pricingAllowed
        ? 'A settings administrator can configure its pricing.'
        : row.op.requestedRate
          ? 'Review the ' + row.op.requestedRate + '% discount to enable it.'
          : 'What percentage discount should this group receive?'),
  };
  const done = await proposals.updateOne(executing, { $set: { state: 'done', result: data } });
  if (!done.modifiedCount) fail('Check the saved group in Customer Categories.', 409);
  await platform.audit(req, 'assist_action_completed', {
    proposal: String(row._id),
    kind: row.op.kind,
    groupId,
  });
  await platform.saveMessage(req, row.conversation_id, 'assistant', data);
  return data;
}
module.exports = { parse, follow, review, preview, confirm };
