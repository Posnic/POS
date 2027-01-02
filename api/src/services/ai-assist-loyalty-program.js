'use strict';

const platform = require('./ask-posnic-platform.service');
const { DEFAULT_CONFIG } = require('../constants/loyalty.constants');
const LoyaltyService = require('./loyalty.service');

function parse(text) {
  const input = text
    .replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, '')
    .replace(/[.!?]$/, '');
  const match =
    /^(?:create|start|set up|add|launch|enable|introduce)\s+(?:(?:a|the|new|customer)\s+)*(?:loyalty(?: rewards?)?|rewards?|points)(?:\s+(?:programme?|scheme|system))?(?:\s*[:,.-]?\s*(?:with|earning|earn|give|award)\s+(\d+)\s+points?\s+(?:per|for (?:every|each))\s+(\d+(?:\.\d{1,2})?)(?:\s+spent)?)?$/i.exec(
      input
    );
  if (!match) return null;
  return {
    kind: 'loyalty_program',
    points: Number(match[1] ?? DEFAULT_CONFIG.earn_points),
    spend: Number(match[2] ?? DEFAULT_CONFIG.earn_amount),
  };
}

async function review(req, db, op) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  if (!require('../controllers/loyalty.controller')._customerAccess(req, 'write'))
    fail('Customer write access is required for rewards.', 403);
  if (
    !Number.isSafeInteger(op.points) ||
    op.points < 1 ||
    !Number.isFinite(op.spend) ||
    op.spend <= 0 ||
    op.spend > Number.MAX_SAFE_INTEGER / 100
  )
    fail('Use a positive spend and whole points.', 400);
  const existing = await db.collection('loyalty_config').findOne(scope);
  if (existing)
    return {
      changes: [],
      reason:
        'This outlet already has ' +
        (existing.enabled ? 'an active' : 'a disabled') +
        ' rewards programme. Review its existing rules in Loyalty before changing them.',
    };
  const b = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license });
  if (!b || !b.currency)
    fail('Check the outlet currency before creating a rewards programme.', 409);
  const config = {
    ...DEFAULT_CONFIG,
    enabled: true,
    currency: b.currency,
    earn_points: op.points,
    earn_amount: op.spend,
  };
  const maximum = Math.max(...config.tiers.map((t) => t.multiplier));
  if ((maximum * op.points * config.redeem_value) / config.redeem_points >= op.spend)
    fail('Rewards would cover the full spend at the highest tier. Lower the earn rate.', 400);
  return { branch: b.branch_name || b.name || String(scope.branch_id), changes: [config] };
}

function preview(op, plan) {
  if (!plan.changes.length) return { answer: plan.reason };
  const c = plan.changes[0];
  const unit = c.currency + ' ';
  return {
    answer: 'Start a rewards programme at ' + plan.branch + '?',
    presentation: {
      version: 1,
      title: 'Loyalty rewards',
      columns: ['Rule', 'Proposed value'],
      rows: [
        ['Base rate', c.earn_points + ' pt per ' + unit + c.earn_amount],
        ['Redemption', c.redeem_points + ' pt = ' + unit + c.redeem_value],
        ['Bill limit', c.max_redeem_percent + '%'],
        ['Point expiry', c.expiry_months ? c.expiry_months + ' months' : 'Never'],
        ...c.tiers.map((t) => [t.name, t.threshold + ' lifetime pts · ×' + t.multiplier]),
      ],
      note: 'Points round down. No minimum spend or redemption. Referrals are off. This does not credit past purchases.',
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
  if (!claim.modifiedCount) fail('This rewards review is no longer pending.', 409);
  const executing = { _id: row._id, session: filter.session, state: 'executing' };
  const config = row.plan.changes[0];
  let saved;
  try {
    const fresh = await review(req, db, row.op);
    if (JSON.stringify(fresh) !== JSON.stringify(row.plan))
      fail('The outlet or rewards rules changed. Request a fresh review.', 409);
    saved = await new LoyaltyService().saveConfig(scope.branch_id, config, {
      userName: req.user.username,
      branchName: row.plan.branch,
      currency: config.currency,
      createOnly: true,
      license: scope.license,
    });
    if (
      !saved?._id ||
      !(await db.collection('loyalty_config').findOne({ ...scope, ...config, _id: saved._id }))
    )
      fail('Check the current Loyalty settings before trying again.', 409);
  } catch (error) {
    await proposals.updateOne(executing, { $set: { state: 'invalidated' } });
    if (error.code === 11000)
      fail('Rewards already exist. Review Loyalty before changing them.', 409);
    throw error;
  }
  const data = {
    intent: 'catalog_saved',
    catalog_kind: row.op.kind,
    catalog_branch: String(scope.branch_id),
    programId: String(saved._id),
    answer:
      'Rewards are active at ' +
      row.plan.branch +
      '. The base rate is ' +
      config.earn_points +
      ' pt per ' +
      config.currency +
      ' ' +
      config.earn_amount +
      '.',
  };
  const done = await proposals.updateOne(executing, { $set: { state: 'done', result: data } });
  if (!done.modifiedCount) fail('Check your saved Loyalty settings.', 409);
  await platform.audit(req, 'assist_action_completed', {
    proposal: String(row._id),
    kind: row.op.kind,
    programId: data.programId,
  });
  await platform.saveMessage(req, row.conversation_id, 'assistant', data);
  return data;
}
module.exports = { parse, review, preview, confirm };
