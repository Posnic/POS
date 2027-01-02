'use strict';

const { channelFilter, availableOn } = require('../utils/item-channels');
const moment = require('moment-timezone');

function activeCatalog(inventory = false) {
  return {
    del_status: { $nin: [1, '1', true] },
    is_deleted: { $ne: true },
    is_active: { $nin: [false, 0, 'false', '0'] },
    item_status: { $nin: ['instant', 'inactive', 'draft', 'deleted'] },
    ...(inventory ? { track_inventory: true } : {}),
  };
}

function sellableCatalog(channel) {
  return { ...activeCatalog(), ...channelFilter(channel) };
}

async function catalogMatches(cursor, limit, channel, timeZone, eligible) {
  if (!channel) return cursor.limit(limit).toArray();
  const now = moment().tz(timeZone || 'Asia/Kolkata');
  const minutes = now.hours() * 60 + now.minutes();
  const rows = [];
  try {
    for await (const item of cursor.batchSize(32).maxTimeMS(2000)) {
      if (availableOn(item, channel, minutes).available && (!eligible || eligible(item)))
        rows.push(item);
      if (rows.length === limit) break;
    }
  } finally {
    await cursor.close();
  }
  return rows;
}

function purchaseCost(item) {
  const value = item.company_price ?? item.cost_price ?? item.purchase_price;
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

module.exports = { purchaseCost, activeCatalog, sellableCatalog, catalogMatches };
