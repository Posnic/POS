'use strict';

const SettingsRepository = require('../repositories/settings.repository');
const SettingModel = require('../models/setting.model');

const switches = ['module_ai_assist_enable', 'ask_posnic_enabled', 'ai_enabled'];

// First-run setup and inherited account defaults take precedence over the
// synchronized branch document. The legacy Features editor must see them too.
async function effective(context) {
  const result = await new SettingsRepository().resolveGroup('features', context);
  if (!result.status) throw new Error('Could not resolve outlet features.');
  const map = SettingModel.moduleToggleMap();
  const values = result.data.values;
  return Object.fromEntries(
    switches
      .filter((key) => values[key] !== undefined)
      .map((key) => [key, map[key].parse(values[key])])
  );
}

// Only call after the scoped branch update matched. Use its returned target,
// never an unchecked request id. Leave untouched account defaults inherited.
async function reconcile(context, input) {
  const submitted = switches.filter((key) => input[key] !== undefined);
  if (!submitted.length) return;
  const values = await effective(context);
  const map = SettingModel.moduleToggleMap();
  const changes = {};
  for (const key of submitted) {
    const value = map[key].parse(input[key]);
    if (values[key] !== value) changes[key] = value;
  }
  if (!Object.keys(changes).length) return;
  const result = await new SettingsRepository().saveGroup('features', changes, context);
  if (!result.status) throw new Error('Could not save outlet features.');
}

module.exports = { effective, reconcile };
