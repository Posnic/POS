'use strict';

const samples = require('../../utils/trade-samples.json');
const { DEMO_PACK_LABELS } = require('../../utils/demoData');

// Use explicit UI keys. Global replacement would also rename completed sales,
// sales tax, document types and stock movements.
function tradeWording(type, original = false) {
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
      ? [original ? 'Item or service' : 'Product or service', 'Products & services']
      : parts
        ? ['Part', 'Parts']
        : ['Product', 'Products'];
  const noun = singular.toLowerCase();
  const find =
    services && !original ? 'Find product or service' : 'Find ' + noun + ', SKU or barcode';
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
  // Preserve the original starter definition for recognizing untouched v1 shops.
  if (!original) {
    const list = food ? 'Menu & supplies' : plural;
    const search = food ? 'Search menu & supplies' : 'Search ' + list.toLowerCase();
    const cart = food ? 'Menu items' : services ? 'Product / service' : plural;
    Object.assign(labels, {
      sold_items: cart,
      items: plural,
      item: singular,
      item_title: services ? 'Product / service' : singular,
      item_settings: list + ' settings',
      itemdetail_title: list,
      items_title: list,
      item_master_title: list,
      inline_search_items: search,
      search_items: search,
      search_item_records: find,
      search_items_by_name_or_code: 'Find ' + noun + ' by name or code',
      item_details: singular + ' details',
      enter_item_name: 'Enter ' + noun + ' name',
      enter_the_item_name_first: 'Enter the ' + noun + ' name first',
      no_items_match_this_filter: 'No ' + plural.toLowerCase() + ' match this filter.',
      no_items_yet_press_new_to_add_the_first:
        'No ' + plural.toLowerCase() + ' yet. Select New to add the first.',
      no_items_in_cart_please_add_an_item_first: 'Add at least one ' + noun + ' to continue.',
      sale_empty: food
        ? 'Your order is empty'
        : services
          ? 'Add a product or service to start'
          : parts
            ? 'Add a part to start'
            : 'Add a product to start',
    });
    if (food)
      Object.assign(labels, { recentsale_title: 'Recent orders', parked_title: 'Held orders' });
    if (services) {
      const person = trade === 'clinic_medical' ? 'Patient' : 'Client';
      const who = person.toLowerCase();
      Object.assign(labels, {
        newcustomer_title: person,
        customerdetails_title: person + ' list',
        walk_in_customer: 'Walk-in ' + who,
        choose_customer_2: 'Choose ' + who,
        inline_search_customers: 'Search ' + who + 's',
        find_an_existing_customer: 'Find an existing ' + who,
        customer_phone: person + ' phone',
        customer_phone_2: person + ' phone',
        customer_options: person + ' options',
        customer_category_title: person + ' category',
        customercategory_title: person + ' categories',
        new_customer_category: 'New ' + who + ' category',
        add_new_customer_details: 'Add new ' + who + ' details',
        new_customer_details: 'New ' + who + ' details',
        add_customer_with_more_details: 'Add ' + who + ' with more details',
        enter_a_customer_name: 'Enter a ' + who + ' name.',
        enter_a_customer_phone: 'Enter a ' + who + ' phone number',
        select_a_customer_below: 'Select a ' + who + ' below.',
        no_customers_found_choose_add_new_customer:
          'No ' + who + 's found. Choose New ' + who + '.',
        no_customers_match_this_filter: 'No ' + who + 's match this filter.',
        no_customers_yet_press_new_to_add_the_firs:
          'No ' + who + 's yet. Select New to add the first.',
      });
    }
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
// Only expand an exact, untouched starter. Never republish, mutate a saved
// revision, or bring back labels an owner removed from a later revision.
let starters;
function expandedStarter(profile, revision) {
  if (
    !revision ||
    revision.locale !== 'en' ||
    revision.rules?.length ||
    profile.revisions.length !== 1 ||
    revision.overrides['posnic.lang_sold_items']
  )
    return revision?.overrides;
  if (!starters) {
    starters = new Map();
    for (const trade of [
      ...Object.keys(samples),
      'cafe',
      'coffee',
      'restaurant',
      'bakery',
      'icecream',
      'retail',
      'supermarket',
      'textile',
      'electronics',
      'electrical',
      'hardware',
      'convenience_store',
      'fashion_boutique',
    ]) {
      const original = tradeWording(trade, true);
      starters.set(original.name, { original, trade });
    }
  }
  const candidate = starters.get(revision.name);
  if (!candidate) return revision.overrides;
  const entries = Object.entries(candidate.original.overrides);
  if (
    entries.length !== Object.keys(revision.overrides).length ||
    !entries.every(([k, v]) => revision.overrides[k] === v)
  )
    return revision.overrides;
  return tradeWording(candidate.trade).overrides;
}
module.exports = { tradeWording, expandedStarter };
