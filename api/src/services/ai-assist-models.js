'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const selection = new AsyncLocalStorage();

function premium(req) {
  if (
    !req.assistAccess?.cloud ||
    process.env.POSNIC_MANAGED_AI_PROVIDER !== 'bedrock' ||
    process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK !== '1'
  )
    return null;
  const model = process.env.POSNIC_ASSIST_PREMIUM_MODEL?.trim();
  if (!model) return null;
  try {
    const grants = JSON.parse(process.env.POSNIC_ASSIST_PREMIUM_LICENSES || '{}');
    const expires = grants[String(req.tenantContext.licenseId)];
    return typeof expires === 'string' && Date.parse(expires) > Date.now() ? model : null;
  } catch {
    return null;
  }
}

function options(req) {
  return {
    ...(req.assistAccess?.cloud && req.assistAccess.assignedModels?.length
      ? { assigned: req.assistAccess.assignedModels }
      : {}),
    ...(req.assistAccess?.cloud &&
    process.env.POSNIC_MANAGED_AI_PROVIDER === 'bedrock' &&
    process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK === '1' &&
    (!process.env.POSNIC_MANAGED_AI_MODEL ||
      process.env.POSNIC_MANAGED_AI_MODEL === require('./bedrock-provider').DEFAULT_MODEL)
      ? { standardEfforts: ['low', 'medium'] }
      : {}),
    premium: Boolean(premium(req)),
    premiumLabel: process.env.POSNIC_ASSIST_PREMIUM_LABEL?.trim() || 'Advanced',
    standardLabel:
      process.env.POSNIC_MANAGED_AI_PROVIDER === 'bedrock' &&
      process.env.POSNIC_AI_ASSIST_INCLUDED_BEDROCK === '1' &&
      (!process.env.POSNIC_MANAGED_AI_MODEL ||
        process.env.POSNIC_MANAGED_AI_MODEL === require('./bedrock-provider').DEFAULT_MODEL)
        ? 'Nova 2 Lite'
        : 'Standard',
  };
}

function authorize(req, res, next) {
  const choice = req.body?.assist_model;
  const effort = req.body?.assist_effort;
  if (effort !== undefined) {
    const available = options(req);
    const allowed =
      choice === undefined || choice === 'standard'
        ? available.standardEfforts
        : available.assigned?.find((model) => model.id === choice)?.efforts;
    if (!['low', 'medium', 'high'].includes(effort) || !allowed?.includes(effort))
      return res
        .status(400)
        .json({ type: 'error', message: 'Unsupported reasoning effort for this model.' });
  }
  if (choice === undefined || choice === 'standard')
    return effort ? selection.run({ effort }, next) : next();
  if (typeof choice === 'string' && /^shop-[a-f0-9]{32}$/.test(choice)) {
    return require('./ai-assist-shop-models')
      .selected(req, choice.slice(5))
      .then((shop) => selection.run({ shop }, next))
      .catch(next);
  }
  if (typeof choice === 'string' && /^[a-f0-9]{32}$/.test(choice)) {
    if (req.assistAccess?.cloud && req.assistAccess.assignedModels?.some((m) => m.id === choice))
      return selection.run({ profile: choice, effort }, next);
    return res
      .status(403)
      .json({ type: 'error', message: 'This model is unavailable for this shop.' });
  }
  if (choice !== 'premium')
    return res.status(400).json({ type: 'error', message: 'Choose an available AI Assist model.' });
  const model = premium(req);
  if (!model)
    return res.status(403).json({
      type: 'error',
      message: 'Contact Posnic Support to enable advanced models for this shop.',
    });
  return selection.run(model, next);
}

module.exports = {
  options,
  authorize,
  selectedModel: () =>
    typeof selection.getStore() === 'string' ? selection.getStore() : undefined,
  selectedEffort: () => selection.getStore()?.effort,
  selectedShop: () => selection.getStore()?.shop,
  selectedProfile: () => selection.getStore()?.profile,
};
