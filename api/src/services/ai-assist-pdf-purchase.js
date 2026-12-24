'use strict';
const { ObjectId } = require('mongodb');
const { parse, matchItem } = require('./ask-posnic-sale-draft.service');
const { activeCatalog } = require('./ask-posnic-catalog');

async function prepare(model, input) {
  const rows = parse(input.lines_text),
    items = await model.getCollection('items'),
    orders = new Map(),
    seen = new Set();
  for (const row of rows) {
    const price = row.query.match(/^(.+?)\s+@\s*(\d{1,8}(?:\.\d{1,2})?)$/);
    if (!price)
      throw Error('Include a unit cost on every purchase line, for example 2 x LIME-300 @ 45.');
    const item = await matchItem(model, items, price[1]),
      supplier = String(item.supplier_id || '');
    if (!ObjectId.isValid(supplier) || !item.supplier_name)
      throw Error('Set a catalog supplier for ' + item.name + ' before preparing this order.');
    if (seen.has(String(item._id)))
      throw Error('Combine duplicate lines for ' + item.name + ' before reviewing.');
    seen.add(String(item._id));
    if (!orders.has(supplier))
      orders.set(supplier, { supplier_id: supplier, supplier_name: item.supplier_name, items: [] });
    orders.get(supplier).items.push({
      item_id: String(item._id),
      item_name: item.name,
      barcode_id: String(item.itemid || ''),
      qty_ordered: row.qty,
      unit_cost: Number(price[2]),
    });
  }
  return { source: input.source === 'document' ? 'document' : 'pdf', orders: [...orders.values()] };
}
async function validate(model, payload) {
  if (
    payload.review_currency &&
    payload.review_currency !==
      (await require('./ai-assist-inventory-chat').purchaseCurrency(model))
  )
    throw Error('The outlet currency changed. Review purchase costs again.');
  if (payload.requested_supplier) {
    const supplier = await require('./ai-assist-inventory-chat').orderSupplier(
      model,
      payload.requested_supplier
    );
    if (
      supplier.name !== payload.requested_supplier.name ||
      payload.orders.some((order) => order.supplier_id !== supplier.id)
    )
      throw Error('The requested supplier changed. Prepare a new purchase order.');
  }
  const items = await model.getCollection('items');
  for (const order of payload.orders)
    for (const line of order.items) {
      const item = await items.findOne(
        model.getContextMatch({ _id: new ObjectId(line.item_id), ...activeCatalog() })
      );
      if (
        !item ||
        item.name !== line.item_name ||
        String(item.itemid || '') !== line.barcode_id ||
        String(item.supplier_id) !== order.supplier_id ||
        item.supplier_name !== order.supplier_name
      )
        throw Error('The catalog item or supplier changed. Review the item lines again.');
    }
}
module.exports = { prepare, validate };
