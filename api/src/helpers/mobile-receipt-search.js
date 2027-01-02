'use strict';

// Resolve only a full phone receipt from the two Sales History search modes.
// The journal also covers older bills where the receipt note replaced the reference.
module.exports = async function mobileReceiptSearch(db, filter, branchIds) {
  if (!db || !filter.license || !branchIds.length) return;
  const direct = filter.sales_id;
  const alternatives = Array.isArray(filter.$or) ? filter.$or : [];
  const term = direct || alternatives.find((entry) => entry?.sales_id)?.sales_id;
  let value = term?.$regex;
  if (typeof value !== 'string') return;
  if (value.startsWith('(?=.*') && value.endsWith(')')) value = value.slice(5, -1);
  else if (value.startsWith('^') && value.endsWith('$')) value = value.slice(1, -1);
  if (!/^M-[a-f0-9]{8}-[0-9]{1,16}$/i.test(value)) return;

  const rows = await db
    .collection('mobile_sales')
    .find(
      {
        license: filter.license,
        branchId: { $in: branchIds },
        'sale.receipt': { $regex: '^' + value + '$', $options: 'i' },
        serverId: { $type: 'objectId' },
      },
      { projection: { _id: 0, serverId: 1 } }
    )
    .toArray();
  if (!rows.length) return;
  const match = { _id: { $in: rows.map((row) => row.serverId) } };
  // Retain every other constraint, including a session or branch $or.
  if (direct) {
    delete filter.sales_id;
    filter.$and = [...(filter.$and || []), { $or: [{ sales_id: direct }, match] }];
  } else {
    filter.$or = [...alternatives, match];
  }
};
