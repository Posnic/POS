'use strict';

// Public discovery and provider prompts share one vocabulary. The POS checks
// the current user and resolves the requested lines again on every read.
const operations = {
  price: 'Estimate the checkout total including tax',
  availability: 'Check the requested quantities on hand',
  alternatives: 'Find in-stock replacements from the same product family',
};

function available(grants) {
  if (grants.basketAllowed !== true) return [];
  return Object.keys(operations).filter(
    (name) => name !== 'price' || grants.basketPriceAllowed === true
  );
}

function fields(enquiries) {
  return {
    enquiry: { type: 'string', enum: enquiries },
    items: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' },
  };
}

function description(enquiries) {
  return (
    enquiries.map((name) => operations[name]).join('. ') +
    '. For a prospective basket at the current outlet, copy the complete item list and quantities verbatim. Historical sales, price changes, discounts and purchase costs require other operations.'
  );
}

function entry(name) {
  return {
    id: 'basket.' + name,
    name,
    category: 'Basket',
    description: operations[name],
    access: 'read',
    outletScope: 'current',
    permissions: name === 'price' ? ['basketAllowed', 'basketPriceAllowed'] : ['basketAllowed'],
    parameters: {
      type: 'object',
      properties: fields([name]),
      required: ['enquiry', 'items'],
      additionalProperties: false,
    },
  };
}

module.exports = { available, fields, description, entry };
