'use strict';
const { isShopAdmin } = require('../utils/access-resolver');

const { names } = require('./ai-assist-languages');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const Base = require('../models/base.model');
const { ObjectId } = require('mongodb');

const definitions = {
  'receipt-auto-print': { title: 'Automatic receipt printing', field: 'printall' },
  'receipt-footer': { title: 'Receipt footer', field: 'footer_print' },
  'response-language': { title: 'Response language', field: 'response_language' },
};

function statusRoute(question) {
  const match =
    /^(?:(?:please|can you|could you)\s+)?(?:check|show(?: me)?|what(?: is|'s)|is)\s+(?:(?:the|my|our|current)\s+)*(receipt footer|(?:answer|response) language|auto(?:matic)?(?: receipt)?[- ]?print(?:ing)?)(?: (?:setting|status|on|off|enabled|disabled|now))?[?.!]*$/i.exec(
      question.trim()
    );
  if (!match) return null;
  if (/language/i.test(match[1])) return 'response-language';
  return /footer/i.test(match[1]) ? 'receipt-footer' : 'receipt-auto-print';
}

function display(route, value) {
  if (route === 'response-language')
    return Object.hasOwn(names, value) ? names[value] : 'Unknown language';
  if (route === 'receipt-auto-print') {
    if (value === true || value === 'true') return 'On';
    if (value === false || value === 'false') return 'Off';
    return value == null ? 'Not configured' : 'Check printer settings';
  }
  if (value == null || value === '') return 'No custom footer';
  if (typeof value !== 'string' || value.length > 120 || /[<>]/.test(value))
    return 'Open receipt settings to view formatted content';
  return value;
}

async function snapshot(req, route, prefs) {
  const { branch_id, license } = platform.scope(req);
  const { title, field } = definitions[route];
  const account = route === 'response-language';
  let value = prefs.response_language;
  if (!account) {
    const SettingsRepository = require('../repositories/settings.repository');
    const result = await new SettingsRepository().resolveGroup('preferences', {
      branchId: branch_id,
      licenseId: license,
    });
    if (!result.status || !result.data?.values)
      throw Object.assign(new Error('Could not verify current settings. Try again.'), {
        statusCode: 503,
      });
    value = result.data.values[field];
  }
  return {
    schema: 1,
    route,
    title,
    outlet: branch_id,
    scope: account ? 'Shop account' : 'This outlet',
    current: display(route, value),
  };
}

// Read an outlet setting only within a verified request. Never return a value
// loaded across a change of role, branch access, features or Assist preferences.
async function readStatus(req, route, prefs) {
  const verify = require('./ai-assist-verified-read').begin(req, prefs);
  await authorize(req, route, prefs, req.user, true);
  const state = await snapshot(req, route, prefs);
  await verify();
  return state;
}

async function prepareReview(req, review, prefs) {
  const verify = require('./ai-assist-verified-read').begin(req, prefs);
  await authorize(req, review.route, prefs);
  let current;
  if (!review.needsWording) {
    validate(review.route, review.payload);
    // A settings editor may propose a value without access to the old one.
    if (
      req.user.access?.setting?.read !== false &&
      platform.capabilityAllowed(prefs, 'insights', req.user)
    )
      current = await snapshot(req, review.route, prefs);
  }
  await verify();
  return current;
}

function parse(question) {
  const command = question
    .trim()
    .replace(/^(?:please\s+|(?:can|could) you\s+)/i, '')
    .replace(/[?.!]+$/, '');
  const setting =
    '(?:auto(?:matic)?(?: (?:receipt|bill))?[- ]?print(?:ing)?(?: (?:sales? )?(?:receipts?|bills?))?(?: (?:after|for|on) (?:each |every |a )?sales?)?|(?:automatically print|print) (?:sales? )?(?:receipts?|bills?) (?:automatically|after (?:each |every |a )?sale))';
  const toggle = new RegExp(
    '^(add|enable|disable|stop|start|turn on|turn off|switch on|switch off) (?:the )?' +
      setting +
      '$',
    'i'
  ).exec(command);
  const trailing = new RegExp(
    '^(?:turn |switch |set )?(?:the )?' + setting + ' (?:to )?(on|off)$',
    'i'
  ).exec(command);
  const directPrint =
    /^(?:automatically print (?:sales? )?(?:receipts?|bills?)|print (?:sales? )?(?:receipts?|bills?) automatically)(?: after (?:each |every |a )?sale)?$/i.test(
      command
    );
  if (toggle || trailing || directPrint)
    return {
      route: 'receipt-auto-print',
      payload: { enabled: !/(?:disable|stop|off)$/i.test(toggle ? toggle[1] : trailing?.[1]) },
    };
  const footer = question.match(
    /^(?:(?:please\s+)?(?:set|change|update) (?:the |my |our )?receipt footer(?:(?:\s+to\b|\s*:)\s*(.*))?|footer\s*:\s*(.*))$/i
  );
  if (footer) {
    const value = (footer[1] || footer[2] || '').trim();
    return value
      ? { route: 'receipt-footer', payload: { footer: value } }
      : { route: 'receipt-footer', needsWording: true };
  }
  const language = question.match(
    /^(?:set|change) (?:the )?(?:response|answer) language to ([a-z]+)[.!]?$/i
  );
  if (!language) return null;
  const name = language[1].toLowerCase();
  const code = Object.keys(names).find((key) => key === name || names[key].toLowerCase() === name);
  if (!code)
    throw Object.assign(
      new Error('Choose a response language: ' + Object.values(names).join(', ') + '.'),
      { statusCode: 400 }
    );
  return { route: 'response-language', payload: { language: code } };
}

async function quotedFooter(req, question, preferences) {
  const quoted = question.match(/^(?:"([^"]+)"|“([^”]+)”)$/u);
  const chat = req.body.conversation_id;
  if (
    !quoted ||
    !preferences.store_conversations ||
    typeof chat !== 'string' ||
    !/^[a-f\d]{24}$/i.test(chat)
  )
    return null;
  const db = await Base.getDb();
  const saved = await db
    .collection('ask_posnic_conversations')
    .findOne(
      { ...platform.scope(req), _id: new ObjectId(chat) },
      { projection: { messages: { $slice: -1 } } }
    );
  const previous = saved?.messages?.[0];
  if (previous?.role !== 'assistant' || previous.payload?.awaitingReceiptFooter !== true)
    return null;
  return { route: 'receipt-footer', payload: { footer: (quoted[1] || quoted[2]).trim() } };
}

async function authorize(req, route, preferences, user = req.user, readOnly = false) {
  if (!readOnly) await access.requireMode(req, 'settings');
  const owner = isShopAdmin(user);
  const write = user.access?.setting?.write;
  const allowed = route === 'response-language' ? owner : owner || write === true;
  if (
    !allowed ||
    write === false ||
    (readOnly && user.access?.setting?.read === false) ||
    !platform.capabilityAllowed(preferences, readOnly ? 'insights' : 'actions', user)
  )
    throw Object.assign(
      new Error(
        route === 'response-language'
          ? 'An authorized Cloud owner with settings access is required.'
          : 'Cloud and receipt-settings permission are required.'
      ),
      { statusCode: 403 }
    );
}

function validate(route, payload) {
  if (route === 'receipt-auto-print') {
    if (typeof payload?.enabled !== 'boolean')
      throw Object.assign(new Error('Choose on or off for receipt auto print.'), {
        statusCode: 400,
      });
    return;
  }
  if (route === 'receipt-footer') {
    const footer = payload?.footer;
    if (
      typeof footer !== 'string' ||
      !footer.trim() ||
      footer.length > 120 ||
      /[<>&]/.test(footer) ||
      Array.from(footer).some((char) => char.charCodeAt(0) < 32)
    )
      throw Object.assign(new Error('Use plain receipt text up to 120 characters.'), {
        statusCode: 400,
      });
    return;
  }
  if (typeof payload?.language !== 'string' || !Object.hasOwn(names, payload.language))
    throw Object.assign(new Error('Choose an available response language.'), { statusCode: 400 });
}

async function applyReviewed(req, route) {
  const { branch_id, license } = platform.scope(req);
  const unconfirmed = () => {
    throw Object.assign(new Error('Check the current setting before requesting another change.'), {
      statusCode: 409,
    });
  };
  const receipt = (value) => ({ schema: 1, route, outlet: branch_id, value });
  if (route === 'response-language') {
    const language = await platform.setResponseLanguage(req, req.body.language);
    if (language !== req.body.language) unconfirmed();
    await platform.audit(req, 'response_language_changed', { language });
    return { language, confirmation: receipt(language) };
  }

  const field = route === 'receipt-footer' ? 'footer_print' : 'printall';
  const expected = field === 'footer_print' ? req.body.footer.trim() : req.body.enabled;
  const SettingsRepository = require('../repositories/settings.repository');
  const settings = new SettingsRepository();
  const context = { branchId: branch_id, licenseId: license };
  const saved = await settings.saveGroup('preferences', { [field]: expected }, context, {
    level: 'branch',
  });
  if (!saved.status || saved.data?.level !== 'branch' || !saved.data.written.includes(field))
    unconfirmed();

  // An inherited default matching the requested value is not a verified outlet override.
  const current = await settings.resolveGroup('preferences', context);
  if (
    !current.status ||
    current.data?.source?.[field] !== 'branch' ||
    current.data.values?.[field] !== expected
  )
    unconfirmed();
  await platform.audit(req, 'receipt_setting_changed', { route, field });
  return { ...saved.data, confirmation: receipt(current.data.values[field]) };
}

module.exports = {
  parse,
  quotedFooter,
  authorize,
  validate,
  applyReviewed,
  readStatus,
  prepareReview,
  statusRoute,
  display,
};
