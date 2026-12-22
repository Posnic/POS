'use strict';

const SettingsRepository = require('../repositories/settings.repository');

// Separate from ai_enabled: other modules may use AI without AI Assist.
async function enabled(context) {
  const result = await new SettingsRepository().resolveGroup('features', context);
  const value = result?.status && result.data?.values?.ask_posnic_enabled;
  // A scheduled delivery requires its original opt-in AND a currently enabled outlet.
  return (
    (value === true || value === 'true') &&
    require('../utils/ai-assist-switch')(result.data.values.module_ai_assist_enable)
  );
}

async function requireEnabled(req, res, next) {
  try {
    const scope = require('./ask-posnic-platform.service').scope(req);
    if (!(await enabled({ branchId: scope.branch_id, licenseId: scope.license })))
      return res.status(403).json({
        type: 'error',
        code: 'ASK_POSNIC_DISABLED',
        message: 'AI Assist is off. An owner can enable it in Settings → Features → AI Assist.',
        data: null,
      });
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { enabled, requireEnabled };
