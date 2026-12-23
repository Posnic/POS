'use strict';

const samples = require('../../utils/trade-samples.json');
const { DEMO_PACK_LABELS } = require('../../utils/demoData');

// Use explicit UI keys. Global replacement would also rename completed sales,
// sales tax, document types and stock movements.
function tradeWording(type) {
  const trade = String(type || '')
    .trim()
    .toLowerCase();
  const food = [
    'cafe',
    'coffee',
    'restaurant',
    'food_truck',
    'bar_pub',
    'bakery',
    'icecream',
  ].includes(trade);
  const services = ['salon_spa', 'service_repair', 'clinic_medical'].includes(trade);
  const parts = trade === 'auto_parts';
  const retail =
    [
      'retail',
      'supermarket',
      'textile',
      'electronics',
      'electrical',
      'hardware',
      'convenience_store',
      'fashion_boutique',
    ].includes(trade) || Object.hasOwn(samples, trade);
  if (!food && !retail) return null;
  const [singular, plural] = food
    ? ['Menu item', 'Menu items']
    : services
      ? ['Item or service', 'Products & services']
      : parts
        ? ['Part', 'Parts']
        : ['Product', 'Products'];
  const noun = singular.toLowerCase();
  const find = 'Find ' + noun + ', SKU or barcode';
  const labels = {
    itemcut_title: food ? 'Menu' : plural,
    itemdetail_title: plural,
    items_title: plural,
    newitem_title: singular,
    item_master_title: plural,
    itemname_title: singular + ' name',
    item_name: singular + ' name',
    additem_title: 'Add ' + noun,
    add_item: 'Add ' + noun,
    create_item: 'Create ' + noun,
    new_item: 'New ' + noun,
    find_item_name_sku_or_barcode: find,
    find_item_name_sku_or_barcode_2: find,
  };
  if (food)
    Object.assign(labels, {
      printsale: 'Order',
      newsale_title: 'Order',
      addnewsale_title: 'New order',
      new_sale: 'New order',
      hold_sale: 'Hold order',
      saledescription_title: 'Order note',
      sale_empty: 'No items in this order',
      sale_summary_2: 'ORDER SUMMARY',
    });
  if (services) {
    const person = trade === 'clinic_medical' ? 'Patient' : 'Client';
    Object.assign(labels, {
      new_customer: 'New ' + person.toLowerCase(),
      customer_name_phone: person + ' name / phone',
      customer_details: person + ' details',
      customer_name: person + ' name',
      customers_title: person + 's',
      customer_title: person + 's',
    });
  }
  const name = DEMO_PACK_LABELS[trade] || trade.replace(/_/g, ' ');
  return {
    name: name[0].toUpperCase() + name.slice(1) + ' labels',
    locale: 'en',
    overrides: Object.fromEntries(
      Object.entries(labels).map(([key, value]) => ['posnic.lang_' + key, value])
    ),
  };
}
module.exports = { tradeWording };
