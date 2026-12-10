'use strict';

const { names } = require('./ai-assist-languages');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const Base = require('../models/base.model');
const { ObjectId } = require('mongodb');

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

async function authorize(req, route, preferences) {
  await access.requireMode(req, 'settings');
  const owner = ['admin', 'owner', 'super_admin'].includes(
    String(req.user.role || req.user.usertype).toLowerCase()
  );
  const write = req.user.access?.setting?.write;
  const allowed = route === 'response-language' ? owner : owner || write === true;
  if (!allowed || write === false || !platform.capabilityAllowed(preferences, 'actions', req.user))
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

module.exports = { parse, quotedFooter, authorize, validate };
