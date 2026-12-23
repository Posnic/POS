'use strict';

const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const { withBranchScope } = require('./branch-scope');
const messaging = require('../utils/messaging-access');
const { CHANNEL, SEGMENT_TYPE: type } = require('../constants/campaign.constants');

const channels = [CHANNEL.SMS, CHANNEL.WHATSAPP];

function allowed(user, channel) {
  return (
    messaging.allowed(user, 'send_bulk') &&
    channels.some(
      (value) =>
        (channel === undefined || channel === value) &&
        messaging.allowed(user, messaging.channelAction(value))
    )
  );
}

function requireChannel(user, channel) {
  if (!channels.includes(channel)) throw new Error('Choose SMS or WhatsApp.');
  if (!allowed(user, channel))
    throw Object.assign(new Error('Messaging permission required for this channel.'), {
      statusCode: 403,
    });
}

function invalid() {
  throw new Error('Choose a valid campaign audience. Review the selected outlet and try again.');
}

// The native campaign editor can default an empty selection to all customers.
// A review must preserve the exact audience through saving and recovery.
async function audience(req, segment) {
  if (!segment || typeof segment !== 'object' || Array.isArray(segment)) invalid();
  const kind = segment.type;
  const only = (...fields) => {
    if (Object.keys(segment).some((key) => key !== 'type' && !fields.includes(key))) invalid();
  };
  if (kind === type.ALL) {
    only();
    return { segment: { type: kind } };
  }
  if (kind === type.TIER) {
    only('tier');
    const tier = typeof segment.tier === 'string' && segment.tier.trim();
    if (!tier || tier.length > 120) invalid();
    return { segment: { type: kind, tier } };
  }
  if (kind === type.MIN_POINTS || kind === type.LAPSED) {
    const field = kind === type.MIN_POINTS ? 'min_points' : 'lapsed_days';
    only(field);
    const n = segment[field];
    if (!Number.isSafeInteger(n) || n < 1 || (kind === type.LAPSED && n > 100000000)) invalid();
    return { segment: { type: kind, [field]: n } };
  }
  if (kind !== type.CUSTOMERS && kind !== type.CATEGORY) invalid();
  const category = kind === type.CATEGORY;
  const field = category ? 'category_ids' : 'customer_ids';
  only(field, ...(category ? ['category_id'] : []));
  const values = segment[field] ?? (category ? [segment.category_id] : null);
  if (!Array.isArray(values) || !values.length || values.length > 2000) invalid();
  const ids = values.map((value) => {
    if (
      !(value instanceof ObjectId) &&
      (typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value))
    )
      invalid();
    return new ObjectId(String(value));
  });
  if (
    new Set(ids.map(String)).size !== ids.length ||
    (category &&
      Object.hasOwn(segment, 'category_id') &&
      String(segment.category_id) !== String(ids[0]))
  )
    invalid();
  const { licenseId, branchId } = req.tenantContext;
  if (!licenseId || !branchId) invalid();
  const query = withBranchScope(
    { license: licenseId, is_deleted: { $ne: true }, _id: { $in: ids } },
    branchId
  );
  const rows = await req.db
    .collection(category ? 'customer_category' : 'customers')
    .find(query, { projection: { name: 1 } })
    .toArray();
  const names = new Map(rows.map((row) => [String(row._id), row.name]));
  const audience_names = ids.map((id) => {
    const name = names.get(String(id));
    if (typeof name !== 'string' || !name.trim()) invalid();
    return name;
  });
  return {
    segment: { type: kind, [field]: ids, ...(category ? { category_id: ids[0] } : {}) },
    audience_names,
  };
}

async function prepare(req, input) {
  const channel = Object.hasOwn(input, 'channel') ? input.channel : CHANNEL.WHATSAPP;
  requireChannel(req.user, channel);
  const name = typeof input.name === 'string' && input.name.trim();
  const message = typeof input.message === 'string' && input.message.trim();
  if (!name || !message || name.length > 120 || message.length > 1000)
    throw new Error(
      'Enter a campaign name up to 120 characters and a message up to 1,000 characters.'
    );
  const choice = Object.hasOwn(input, 'segment') ? input.segment : { type: type.ALL };
  return { name, channel, message, ...(await audience(req, choice)) };
}

async function validate(req, payload) {
  requireChannel(req.user, payload.channel);
  const current = await audience(req, payload.segment);
  if (
    !isDeepStrictEqual(payload.audience_names, current.audience_names) ||
    !isDeepStrictEqual(payload.segment, current.segment)
  )
    throw new Error('The audience changed. Review the campaign again.');
}

function availableChannels(user) {
  return channels.filter((channel) => allowed(user, channel));
}

module.exports = { allowed, availableChannels, prepare, validate };
