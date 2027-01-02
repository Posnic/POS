'use strict';

const SettingModel = require('../models/setting.model');
const platform = require('./ask-posnic-platform.service');

function parse(text) {
  const input = text.replace(/^(?:(?:please|can you|could you)\s+)+/i, '').replace(/[.!?]$/, '');
  const wholesale =
    /^(?:set up|create|add|set|configure|make) wholesale (?:pricing|price list|discount)(?: at| with| to)? (\d{1,3}(?:\.\d{1,2})?) *(?:%|percent)(?: off| discount)?$/i.exec(
      input
    );
  if (wholesale)
    return { kind: 'group_pricing', target: 'Wholesale', percent: Number(wholesale[1]) };
  const setup =
    /^(?:set up|create|add|set|configure|make|apply)\s+(?:an?\s+)?(?:(?:individual|personalised|personalized|custom)\s+)?(?:customer|client|member)(?:[- ]specific)?\s+(?:pricing|price list|discount)(?:\s+for\s+(.+))?$/i.exec(
      input
    );
  if (setup && (!setup[1] || /^[\p{L}\p{M} .'-]{1,100}$/u.test(setup[1]))) {
    return { kind: 'group_pricing', individual: true, setup: true, target: setup[1]?.trim() || '' };
  }
  const person =
    /^(?:give|offer|set up|create|set)\s+(?:ongoing |permanent )?(?:pricing for )?(?:customer|client|member)\s+(.+?)\s+(?:at |with |to )?(?:a )?(\d+(?:\.\d{1,2})?)\s*%\s*(?:discount|off)$/i.exec(
      input
    );
  const forPerson =
    /^(?:apply|set|add|create|offer)\s+(?:a )?(?:permanent |ongoing )?(\d+(?:\.\d{1,2})?)\s*%\s*(?:discount|off)\s+(?:for|to)\s+(?:customer|client|member)\s+(.+)$/i.exec(
      input
    );
  if (person || forPerson) {
    const target = (person?.[1] || forPerson[2]).trim();
    if (
      target.length > 100 ||
      /[%\n]|\b(?:today|tomorrow|once|only|until|except|all|every|group|category|sale|cart|invoice|week|month|coupon|if|above|below|on|and|customers|members|clients)\b/i.test(
        target
      )
    )
      return null;
    return {
      kind: 'group_pricing',
      individual: true,
      target,
      percent: Number(person?.[2] || forPerson[1]),
    };
  }
  const give =
    /^(?:give|offer)\s+(.+?)\s+(?:customers|members|clients)\s+(?:a\s+)?(\d+(?:\.\d{1,2})?)\s*%\s*(?:discount|off)$/i.exec(
      input
    );
  const apply =
    /^(?:apply|set|add|create|offer|give)\s+(?:a\s+)?(\d+(?:\.\d{1,2})?)\s*%\s*(?:discount|off)\s+(?:for|to)\s+(.+?)\s+(?:customers|members|clients)$/i.exec(
      input
    );
  const list =
    /^(?:set up|create|add|set)\s+(?:a\s+)?(.+?)\s+(?:pricing|price list)\s+(?:at|with|to)\s+(?:a\s+)?(\d+(?:\.\d{1,2})?)\s*%\s*(?:discount|off)$/i.exec(
      input
    );
  if (!give && !apply && !list) return null;
  const [, target, rate] = give || list || [null, apply[2], apply[1]];
  if (
    target.length > 100 ||
    /[%\n]|\b(?:this sale|today|only|until|except|all|every)\b/i.test(target)
  )
    return null;
  return { kind: 'group_pricing', target: target.trim(), percent: Number(rate) };
}

// A percentage alone belongs to Wholesale only immediately after its setup.
// Leave one-off, item-specific and date-limited offers to other workflows.
async function followWholesale(req, question) {
  if (
    !req.body.conversation_id ||
    (!req.assistAccess.cloud && req.assistAccess.state !== 'community') ||
    req.body.checkout_draft ||
    req.body.cart_review ||
    question.length > 180
  )
    return;
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!]+$/, '')
    .replace(/ (?:please|pls)$/i, '');
  const groupFirst =
    /^(?:(?:give them|make it|set it to|apply|use) |(?:for )?([\p{L}\p{M}\d .'-]{1,100}?)(?: customers| members| group)?[,]? )?(\d{1,3}(?:\.\d{1,2})?) *(?:%|percent)(?: off| discount)?$/iu.exec(
      text
    );
  const rateFirst =
    /^(\d{1,3}(?:\.\d{1,2})?) *(?:%|percent)(?: off| discount)? for ([\p{L}\p{M}\d .'-]{1,100}?)(?: customers| members| group)?$/iu.exec(
      text
    );
  if (!groupFirst && !rateFirst) return;
  const target = (groupFirst?.[1] || rateFirst?.[2] || 'Wholesale').trim();
  if (
    !/\p{L}/u.test(target) ||
    /\b(?:only|except|today|now|until|week|month|year|tomorrow|if|when|over|above|below|not|no|never|cancel|don't|remove|and|or|on|all|each|customer|member|sale|invoice|bill|tax|gst|vat|item|product|coupon|cart|add|change|set|discount|off)\b/i.test(
      target
    )
  )
    return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!req.assistAccess.cloud) {
    if (last?.intent === 'help' && last.wholesaleGuide === String(req.tenantContext.branchId))
      return { kind: 'group_pricing', manualOnly: true };
    return;
  }
  if (
    last?.intent !== 'catalog_setup' ||
    last.catalog_kind !== 'group_pricing' ||
    last.wholesaleSetup !== true ||
    last.catalog_branch !== String(req.tenantContext.branchId)
  )
    return;
  return { kind: 'group_pricing', target, percent: Number(groupFirst?.[2] || rateFirst[1]) };
}

async function matchCustomers(db, scope, target) {
  const lookup = /^\+?\d{7,15}$/.test(target) ? { phone: target } : { name: target };
  return db
    .collection('customers')
    .find(
      {
        ...scope,
        ...lookup,
        ...(await require('./demo-data').filter({
          branchId: scope.branch_id,
          licenseId: scope.license,
        })),
        is_deleted: { $ne: true },
        del_status: { $nin: [true, 1, '1'] },
        status: { $nin: ['inactive', 'disabled', 'deleted'] },
        is_active: { $ne: false },
      },
      { projection: { name: 1, category_id: 1 } }
    )
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
}

async function review(req, db, op) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  if (op.setup)
    return {
      changes: [],
      reason:
        'Which customer should receive an ongoing discount? Enter their exact name or phone number and a percentage. You can review the price list before saving.',
    };
  if (!(op.percent > 0 && op.percent < 100))
    fail('Choose a discount above 0% and below 100%.', 400);
  if (op.individual) {
    const matches = await matchCustomers(db, scope, op.target);
    if (matches.length !== 1)
      return {
        changes: [],
        reason: matches.length
          ? 'Several customers match. Use a unique phone number to identify the customer.'
          : 'No active customer matches in this outlet. Check the full name or phone number.',
      };
    const customer = matches[0],
      customer_id = String(customer._id);
    const existing = await db.collection('price_lists').findOne({ ...scope, customer_id });
    if (existing)
      return {
        changes: [],
        reason:
          'This customer already has individual pricing. Edit the list in Marketing → Customer Pricing.',
      };
    const group =
      customer.category_id &&
      (await db
        .collection('price_lists')
        .findOne({ ...scope, customer_category_id: String(customer.category_id) }));
    const branch = await db
      .collection('branches')
      .findOne({ _id: scope.branch_id, license: scope.license });
    if (!branch) fail('Check the current outlet before setting prices.', 409);
    return {
      branch: branch.branch_name || branch.name || String(scope.branch_id),
      replaces: group
        ? {
            digest: require('node:crypto')
              .createHash('sha256')
              .update(JSON.stringify(group))
              .digest('hex'),
            id: String(group._id),
            percent: group.percent_off,
            overrides: group.item_overrides?.length || 0,
          }
        : null,
      changes: [
        { customer_id, customer_name: customer.name, percent_off: op.percent, item_overrides: [] },
      ],
    };
  }
  const groups = await db
    .collection('customer_category')
    .find(
      {
        ...scope,
        name: op.target,
        is_deleted: { $ne: true },
        del_status: { $nin: [true, 1, '1'] },
      },
      { projection: { name: 1 } }
    )
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (groups.length !== 1)
    return {
      changes: [],
      reason: groups.length
        ? 'Multiple customer groups match. Check the category in Customers before setting prices.'
        : 'No matching customer category in this outlet. Check its name in Customers first.',
    };
  const { name, _id } = groups[0];
  if (op.groupId && String(_id) !== op.groupId)
    fail('This group was replaced. Review the new group before setting prices.', 409);
  const existing = await db
    .collection('price_lists')
    .findOne({ ...scope, customer_category_id: { $in: [String(_id), _id] } });
  if (existing)
    return {
      changes: [],
      reason:
        name +
        ' already has a price list. Open Marketing → Customer Pricing to review its discounts and item prices.',
    };
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license });
  if (!branch) fail('Check the current outlet before setting prices.', 409);
  return {
    branch: branch.branch_name || branch.name || String(scope.branch_id),
    changes: [
      {
        customer_category_name: name,
        customer_category_id: String(_id),
        percent_off: op.percent,
        item_overrides: [],
      },
    ],
  };
}

function preview(op, plan) {
  if (!plan.changes.length)
    return { answer: plan.reason, ...(op.setup ? { pricingSetup: { target: op.target } } : {}) };
  if (op.individual) {
    const rule = plan.changes[0];
    return {
      answer: 'Create ongoing pricing for ' + rule.customer_name + ' at ' + plan.branch + '?',
      presentation: {
        version: 1,
        title: 'Individual customer pricing',
        columns: ['Customer', 'Discount'],
        rows: [[rule.customer_name, op.percent + '%']],
        note:
          (plan.replaces
            ? 'This replaces the group rate (' +
              plan.replaces.percent +
              '% off)' +
              (plan.replaces.overrides
                ? ' and ' +
                  plan.replaces.overrides +
                  ' group item ' +
                  (plan.replaces.overrides === 1 ? 'price' : 'prices')
                : '') +
              ' for this customer. '
            : 'Individual pricing takes priority over group prices. ') +
          'Future eligible sales only. Existing bills and other customers stay unchanged. Additional checkout discounts may apply.',
      },
    };
  }
  const name = plan.changes[0].customer_category_name;
  return {
    answer: 'Create ongoing pricing for ' + name + ' at ' + plan.branch + '?',
    presentation: {
      version: 1,
      title: 'Customer pricing',
      columns: ['Customer group', 'Discount'],
      rows: [[name, op.percent + '%']],
      note: 'Applies to future eligible sales at this outlet. Additional checkout discounts can still apply. Existing receipts stay unchanged.',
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
  if (!claim.modifiedCount) fail('This price list review is no longer pending.', 409);
  const executing = { _id: row._id, session: filter.session, state: 'executing' };
  const rule = row.plan.changes[0];
  let saved;
  try {
    const current = await review(req, db, row.op);
    if (JSON.stringify(current) !== JSON.stringify(row.plan))
      fail('Pricing or the group changed. Request a new review.', 409);
    const model = new SettingModel();
    model.setContext({ branchId: scope.branch_id, licenseId: scope.license, user: req.user });
    saved = await model.savePriceListModel(rule, { createOnly: true });
    if (
      !saved.status ||
      !saved.data ||
      !(await db.collection('price_lists').findOne({ ...scope, ...rule, _id: saved.data }))
    )
      fail('Could not verify the price list. Check Customer Pricing before trying again.', 409);
  } catch (error) {
    await proposals.updateOne(executing, { $set: { state: 'invalidated' } });
    throw error;
  }
  const data = {
    intent: 'catalog_saved',
    catalog_kind: row.op.kind,
    catalog_branch: String(scope.branch_id),
    priceListId: String(saved.data),
    answer:
      'Created ' +
      rule.percent_off +
      '% pricing discount for ' +
      (rule.customer_name || rule.customer_category_name) +
      ' at ' +
      row.plan.branch +
      '.',
  };
  const completed = await proposals.updateOne(executing, { $set: { state: 'done', result: data } });
  if (!completed.modifiedCount) fail('Check the price list in Customer Pricing.', 409);
  await platform.audit(req, 'assist_action_completed', {
    proposal: String(row._id),
    kind: row.op.kind,
    priceListId: data.priceListId,
  });
  await platform.saveMessage(req, row.conversation_id, 'assistant', data);
  return data;
}
module.exports = { parse, followWholesale, review, preview, confirm, matchCustomers };
