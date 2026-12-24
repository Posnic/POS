'use strict';

function toolSpec(name, description, properties, required) {
  return {
    toolSpec: {
      name,
      description,
      inputSchema: { json: { type: 'object', properties, required } },
    },
  };
}
const literal = { type: 'string', description: 'Copy the exact value supplied by the operator.' };

// Discovery only. Execution still requires a validated preview and the POS handler's
// current permissions, outlet, approval and transaction checks.
function definitions(operation, targets, discovery = false) {
  return [
    {
      group: 'commercial',
      action: 'campaign',
      permissions: ['branch.write'],
      checks: ['campaignMessaging'],
      tool: toolSpec(
        'campaign',
        'Open the form to draft a customer marketing message. The operator chooses audience and channel. Never send, schedule or create a coupon.',
        {},
        []
      ),
    },
    {
      group: 'operations',
      action: 'supplier_message',
      permissions: ['receiving.write'],
      checks: [],
      tool: toolSpec(
        'supplier_message',
        'Open the form to draft an availability or delivery enquiry for an existing purchase order. The operator chooses the order. Never contact the supplier.',
        {},
        []
      ),
    },
    {
      group: 'commercial',
      permissions: ['setting.read', 'setting.write', 'branch.write'],
      checks: ['coupons'],
      catalogKind: 'coupon_retire',
      tool: toolSpec(
        'coupon_retire',
        'Review disabling all expired coupon codes in this outlet. Never for one specific code or deletion.',
        {},
        []
      ),
    },
    {
      group: 'commercial',
      permissions: ['setting.read', 'setting.write', 'branch.write', 'item.read'],
      checks: ['coupons'],
      catalogKind: 'quantity_coupon',
      tool: toolSpec(
        'quantity_coupon',
        'Create a buy N get M free promotion or a percentage off N or more units. Copy digits exactly.',
        { minimum: literal, free: literal, percent: literal },
        ['minimum']
      ),
    },
    {
      group: 'commercial',
      permissions: ['setting.read', 'setting.write', 'branch.write'],
      checks: ['coupons'],
      catalogKind: 'seasonal_coupon',
      tool: toolSpec(
        'seasonal_coupon',
        'Schedule a coupon for a date range. Copy code, percentage digits, start and end dates in YYYY-MM-DD exactly. No product restrictions.',
        { code: literal, percent: literal, start: literal, end: literal },
        ['code', 'percent', 'start', 'end']
      ),
    },
    {
      group: 'commercial',
      permissions: ['setting.read', 'setting.write', 'branch.write', 'customer.read'],
      checks: ['coupons'],
      catalogKind: 'customer_coupon',
      tool: toolSpec(
        'customer_coupon',
        'Create a one-time percentage discount coupon for a named customer. Copy exact code, percentage digits and customer name.',
        { code: literal, percent: literal, customer: literal },
        ['code', 'percent', 'customer']
      ),
    },
    {
      group: 'commercial',
      permissions: ['setting.read', 'setting.write', 'customer.read', 'customer.write'],
      checks: ['loyalty'],
      catalogKind: 'loyalty_program',
      tool: toolSpec(
        'loyalty_program',
        'Review a new customer loyalty rewards programme at default rates. Never for points balances, individual credits, employees or custom rates.',
        {},
        []
      ),
    },
    {
      group: 'commercial',
      permissions: ['customer.write', 'customer.read'],
      checks: [],
      catalogKind: 'customer_group',
      tool: toolSpec(
        'customer_group',
        'Create an empty customer group, client tier or customer category for future pricing. Copy the group name exactly. Exclude item categories, assigning customers and discounts.',
        { name: literal },
        ['name']
      ),
    },
    {
      group: 'commercial',
      permissions: ['setting.read', 'setting.write', 'customer.read'],
      checks: [],
      catalogKind: 'group_pricing',
      tool: toolSpec(
        'group_pricing',
        'Review a new ongoing percentage discount price list for one named customer group. Copy the exact group name into target and percentage digits into percent. Exclude temporary, conditional, bill or product discounts.',
        { target: literal, percent: literal },
        ['target', 'percent']
      ),
    },
    {
      group: 'commercial',
      permissions: ['customer.write', 'customer.read'],
      checks: [],
      catalogKind: 'customer_contact',
      tool: toolSpec(
        'customer_contact',
        'Prepare a change to an existing customer phone or email. Copy the exact full name or current phone into target and the new contact detail into value. Ask for missing details.',
        { target: literal, field: { type: 'string', enum: ['phone', 'email'] }, value: literal },
        ['target', 'field', 'value']
      ),
    },
    {
      group: 'commercial',
      permissions: ['customer.write'],
      checks: [],
      explicitOnly: true,
      alias: 'customer',
      tool: toolSpec(
        'add_customer',
        'Prepare a customer record for someone being added to the shop customer book.',
        { name: literal, phone: literal },
        ['name', 'phone']
      ),
    },
    {
      group: 'commercial',
      permissions: ['item.read', 'item.write'],
      checks: [],
      explicitOnly: true,
      alias: 'discount',
      tool: toolSpec(
        'discount_items',
        'Prepare a percentage discount across all items.',
        { percent: literal },
        ['percent']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      catalogKind: 'variants',
      tool: toolSpec(
        'create_variants',
        'Review new size or colour variants of an existing item. Copy the product name or SKU and each complete option list exactly as written, including commas. Omit missing lists. Never invent values or alter stock or prices.',
        { product: literal, sizes: literal, colours: literal },
        ['product']
      ),
    },
    {
      group: 'operations',
      permissions: ['category.read', 'item.read', 'item.write'],
      checks: [],
      catalogKind: 'categorise',
      tool: toolSpec(
        'categorise_products',
        'Review automatic classification of all uncategorised products using existing categories at this outlet. Never reclassify assigned items or target a subset.',
        {},
        []
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      catalogKind: 'barcodes',
      tool: toolSpec(
        'assign_barcodes',
        'Review internal barcode generation for every product without any code in the current outlet. Never use for a subset, replacement or printing.',
        {},
        []
      ),
    },
    {
      group: 'operations',
      permissions: ['category.read', 'category.write'],
      checks: [],
      catalogKind: 'category',
      tool: toolSpec(
        'create_category',
        'Review a new product category or item group. Copy the exact new name only. Exclude customer groups, discounts, assignments and multiple categories.',
        { name: literal },
        ['name']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: ['financials', 'insights'],
      catalogKind: 'category_prices',
      tool: toolSpec(
        'category_prices',
        'Prepare a review of a percentage increase or decrease to selling prices for one entire category. Copy the category name verbatim and the percentage digits without the percent sign. Never use for costs, promotions, individual items or exceptions.',
        { category: literal, percent: literal },
        ['category', 'percent']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      catalogKind: 'restore',
      tool: toolSpec(
        'restore_product',
        'Review putting one withdrawn product or SKU back on sale in this outlet. Never restore deleted records, inventory quantities, returns or backups. Copy the exact product name or SKU.',
        { product: literal },
        ['product']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      catalogKind: 'archive',
      tool: toolSpec(
        'withdraw_product',
        'Prepare to stop offering a single named product or SKU for sale at this outlet. This reversible availability change preserves stock and receipts. Use for retiring a line or taking it off the till. Clarify deletion requests, conditional instructions and requests with multiple products.',
        { product: literal },
        ['product']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      catalogKind: 'bundle',
      tool: toolSpec(
        'define_bundle',
        'Define a reusable named product bundle for this outlet. Copy the exact bundle name and the entire contiguous list of component products and quantities. Uses current component prices. Clarify if special terms are requested or the name or composition is missing.',
        { name: literal, contents: literal },
        ['name', 'contents']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      action: 'stock_count',
      tool: toolSpec(
        'physical_stock',
        'Prepare a review of an explicit physical stock count, loss or damaged product at the current outlet. Copy goods verbatim starting with the quantity followed by product name or SKU. Copy the reason word verbatim (broken, damaged, lost, counted, physical count or stocktake). Never use for questions, sales or returns.',
        { goods: literal, reason: literal },
        ['goods', 'reason']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      tool: toolSpec(
        'stock_transfer',
        'Prepare one stock movement between two assigned branches for explicit operator approval. Copy goods verbatim including the numeric quantity, unit and product or SKU, followed by source after from and destination after to. Clarify missing or conditional instructions. Never transfer money.',
        { goods: literal, source: literal, destination: literal },
        ['goods', 'source', 'destination']
      ),
    },
    {
      group: 'operations',
      permissions: ['item.read', 'item.write'],
      checks: [],
      catalogKind: 'branch_share',
      tool: toolSpec(
        'branch_share',
        'Copy one existing catalogue product definition and prices to one named destination outlet. No stock moves. Use only for an explicit request to share or list the product at another outlet. Clarify requests with conditions, multiple targets, or missing identities.',
        { item: literal, destination: literal },
        ['item', 'destination']
      ),
    },
    {
      group: 'operations',
      permissions: [],
      checks: ['purchasing'],
      tool: toolSpec(
        'supplier_order',
        'Start a new purchase order for one named vendor when products and quantities are still needed. Copy the supplier name verbatim. Lookups of past orders, issuing existing orders, and requests with item lines use other capabilities.',
        { supplier: literal },
        ['supplier']
      ),
    },
    {
      group: 'operations',
      permissions: [],
      checks: ['expenses'],
      tool: toolSpec(
        'expense_create',
        'Prepare one Cash Book expense already incurred today. Copy the expense category and numeric amount exactly from the request. Never send money, include supplier invoices or schedule future charges.',
        { category: literal, amount: literal },
        ['category', 'amount']
      ),
    },
    {
      group: 'operations',
      permissions: ['sales.write'],
      checks: ['invoices'],
      action: 'sale_checkout',
      tool: toolSpec(
        'invoice_payment',
        'Review a payment received from a customer against a specific outstanding invoice. Copy its invoice number and received amount. Include method only when explicitly stated. Omit it otherwise so the cashier can choose. Ask for clarification when the instruction has other amounts, adjustments or conditions.',
        {
          invoice: literal,
          amount: literal,
          method: {
            type: 'string',
            description:
              'Required whenever cash, card, UPI, cheque or bank transfer is mentioned. Copy that payment method verbatim. Otherwise omit.',
          },
        },
        ['invoice', 'amount']
      ),
    },
    {
      group: 'operations',
      permissions: ['sales.write'],
      checks: ['retail'],
      action: 'sale_draft',
      explicitOnly: true,
      tool: toolSpec(
        'cash_sale',
        'Prepare a cash sale for an item when cash is explicitly requested.',
        { item: literal, quantity: literal },
        ['item', 'quantity']
      ),
    },
    {
      group: 'operations',
      permissions: ['sales.read', 'sales.write'],
      checks: ['insights'],
      tool: toolSpec(
        'receipt_review',
        'Prepare an existing checkout for a refund, reimbursement or correction in POS. A full reimbursement returns every eligible line. Requires explicit intent to change or return a sale. Viewing a receipt is a read-only report, never an editor request. Use current for a bill under discussion, latest only for the most recent sale. For multiple tasks or an ambiguous target choose clarify.',
        {
          operation: { type: 'string', enum: operation ? [operation] : ['return', 'editor'] },
          target: { type: 'string', enum: targets?.size ? [...targets] : ['current', 'latest'] },
          ...(operation === 'return' || (discovery && operation === undefined)
            ? {
                goods: {
                  type: 'string',
                  description:
                    'Copy the entire requested list of products, SKUs and quantities verbatim from the original question. Include every quantity exactly as written, in the original language. Omit for unspecified items.',
                },
              }
            : {}),
        },
        ['operation', 'target']
      ),
    },
  ];
}
const entries = definitions();
const byName = new Map(entries.map((entry) => [entry.tool.toolSpec.name, entry]));
const byCommand = new Map(
  entries.map(({ alias, tool }) => [alias || tool.toolSpec.name, tool.toolSpec.name])
);
if (byCommand.size !== entries.length || byName.size !== entries.length)
  throw new Error('Duplicate planner action');
const catalogKinds = Object.freeze(
  Object.fromEntries(
    entries.filter((e) => e.catalogKind).map((e) => [e.tool.toolSpec.name, e.catalogKind])
  )
);

const dispatcher = require('./ai-assist-action-dispatch');
const bound = new Map(entries.map((entry) => [entry.tool.toolSpec.name, dispatcher.bind(entry)]));

async function dispatch(name, offered, ctx) {
  const action = bound.get(name);
  if (!action || !Array.isArray(offered) || !offered.includes(name)) return null;
  if (name !== 'receipt_review' && (typeof ctx.command !== 'string' || !ctx.command.trim()))
    return null;
  return (await action.execute(ctx)) ?? null;
}

function available({ enabled, actions, permissions, checks } = {}) {
  if (enabled !== true || typeof permissions !== 'function' || !checks) return [];
  return entries
    .filter(
      (entry) =>
        (!entry.action || (Array.isArray(actions) && actions.includes(entry.action))) &&
        entry.permissions.every((key) => permissions(...key.split('.')) === true) &&
        entry.checks.every(
          (key) =>
            Object.hasOwn(checks, key) &&
            typeof checks[key] === 'function' &&
            checks[key]() === true
        )
    )
    .map((entry) => entry.tool.toolSpec.name);
}

function tools(operation, targets) {
  const groups = { commercial: [], operations: [] };
  for (const entry of definitions(operation, targets)) groups[entry.group].push(entry.tool);
  return groups;
}

function decode({ name, input }, schema) {
  const entry = byName.get(name);
  if (!entry || !schema || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (name === 'receipt_review' && input.operation !== 'return' && Object.hasOwn(input, 'goods'))
    return null;
  if (schema.required.some((key) => !Object.hasOwn(input, key))) return null;
  for (const [key, value] of Object.entries(input)) {
    const field = schema.properties[key];
    if (
      !Object.hasOwn(schema.properties, key) ||
      typeof value !== field.type ||
      !value.trim() ||
      (field.enum && !field.enum.includes(value))
    )
      return null;
  }
  return { command: entry.alias || name, arguments: input };
}

module.exports = {
  toolSpec,
  literal,
  available,
  tools,
  decode,
  catalogKinds,
  dispatch,
  toolName: (command) => byCommand.get(command),
  explicitOnly: (name) => byName.get(name)?.explicitOnly === true,
  manifest: (operation, targets) =>
    definitions(operation, targets, true).map(({ tool, ...policy }) => {
      const { name, inputSchema } = tool.toolSpec;
      // General discovery covers both operations. A request-specific editor
      // schema must never accept a selection of goods to return.
      if (name === 'receipt_review' && operation === undefined) {
        inputSchema.json.if = { required: ['goods'] };
        inputSchema.json.then = { properties: { operation: { const: 'return' } } };
      }
      return structuredClone({
        ...bound.get(name).contract,
        ...policy,
        ...tool.toolSpec,
        command: policy.alias || name,
      });
    }),
};
