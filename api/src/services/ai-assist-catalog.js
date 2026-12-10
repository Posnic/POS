'use strict';

const { ObjectId } = require('mongodb');
const Base = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const ItemService = require('./item.service');
const ItemRepository = require('../repositories/item.repository');
const { activeCatalog } = require('./ask-posnic-catalog');
const { currencyCode } = require('../utils/currency-label');
const knownCurrencies = new Set(Intl.supportedValuesOf('currency'));
const aliases = new Map([
  ['RS', 'INR'],
  ['RS.', 'INR'],
  ['RUPEE', 'INR'],
  ['RUPEES', 'INR'],
  ['INDIAN RUPEE', 'INR'],
  ['INDIAN RUPEES', 'INR'],
  ['₹', 'INR'],
  ['€', 'EUR'],
  ['£', 'GBP'],
]);

function parse(question) {
  const text = question
    .trim()
    .replace(/^(?:(?:can|could|would) you |please )+(?=(?:add|create|edit|update|change) )/i, '')
    .replace(/[?]$/, '');
  const customer = text.match(
    /^(?:add|create|register)\s+(?:(?:a|the)\s+)?(?:new\s+)?customer\b\s*(.*)$/i
  );
  if (customer) {
    const details = customer[1].trim();
    const phone = details.match(/(?:^|[\s,:])(\+?\d[\d ()-]*\d)(?=$|[\s,])/);
    const name = details
      .replace(phone?.[0] || '', ' ')
      .replace(
        /(?:^|[\s,])(?:with\s+)?(?:phone(?: number)?|mobile(?: number)?|named|called|name)\b\s*[:=]?\s*/gi,
        ' '
      )
      .trim()
      .replace(/^[,:\s]+|[,:\s]+$/g, '');
    const number = phone?.[1].replace(/[ ()-]/g, '') || '';
    const valid = require('../constants/customers.constants');
    if (!phone && name.length <= valid.FIELD_LIMITS.NAME_MAX && /^[\p{L}\p{M} .'’-]+$/u.test(name))
      return { kind: 'customer', incomplete: true, name };
    if (
      !valid.VALIDATION_PATTERNS.PHONE.test(number) ||
      !name ||
      name.length > valid.FIELD_LIMITS.NAME_MAX ||
      !/^[\p{L}\p{M} .'’-]+$/u.test(name)
    )
      return { kind: 'customer', incomplete: true };
    return { kind: 'customer', name, phone: number };
  }
  const tax =
    text.match(
      /^(?:please )?(?:add|create) (?:a )?tax(?: rate)? (.{3,20}?) (?:at |of )?(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)[.!]?$/i
    ) ||
    text.match(
      /^(?:please )?(?:add|create) (?:a )?(.{3,20}?) tax(?: rate)? (?:at |of )?(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)[.!]?$/i
    );
  if (tax) return { kind: 'tax', name: tax[1].trim(), amount: Number(tax[2]) };
  const inclusive = text.match(
    /\s+(?:including|inclusive of|inclusive|with)\s+(?:(\d+(?:\.\d+)?)\s*%\s*)?(?:tax|gst)(?:\s+(\d+(?:\.\d+)?)\s*%)?[.!]?$/i
  );
  const itemText = inclusive ? text.slice(0, inclusive.index) : text;
  const match = itemText.match(
    /^(?:please )?(add|create|edit|update|change) (?:(?:(?:a new|an|the|new) )?item (?:called |named )?)?([^<>\r\n]{1,200}?) (?:price )?(?:(?:at|to|for) )?(?:((?:indian )?rupees?|rs\.?|[a-z]{3}|[$₹€£])\s*(\d{1,8}(?:\.\d{1,2})?)|(\d{1,8}(?:\.\d{1,2})?)\s*((?:indian )?rupees?|rs\.?|[a-z]{3}|[$₹€£]))(?: item)?[.!]?$/i
  );
  if (!match) return null;
  const token = (match[3] || match[6]).toUpperCase();
  const currency = aliases.get(token) || token;
  if (currency !== '$' && !knownCurrencies.has(currency)) return null;
  const kind = /^(add|create)$/i.test(match[1]) ? 'create' : 'price';
  if (inclusive && kind !== 'create') return null;
  const name = match[2].trim();
  if (
    kind === 'create' &&
    (/\b(?:to|on) (?:(?:my|the|this|current|a|an) )*(?:cart|basket|bill|sale|order|invoice|ticket|table|kot)\b/i.test(
      name
    ) ||
      /^(?:a |an )?(?:sale|order|invoice|ticket|kot) (?:of|for|with)\b/i.test(name))
  )
    return null;
  const sku = kind === 'price' && name.match(/^sku\s+(.+)$/i);
  return {
    kind,
    name,
    ...(inclusive ? { inclusive: true, taxChoice: inclusive[1] || inclusive[2] || null } : {}),
    ...(sku ? { sku: sku[1].trim() } : {}),
    amount: Number(match[4] || match[5]),
    currency,
  };
}

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}
function outlet(req) {
  const s = platform.scope(req);
  return { license: new ObjectId(s.license), branch_id: new ObjectId(s.branch_id) };
}
function hasRight(req, module, verb) {
  const permission = req.user?.access?.[module]?.[verb];
  const owner = ['owner', 'admin', 'super_admin'].includes(
    String(req.user.usertype || req.user.role).toLowerCase()
  );
  return permission !== false && (owner || permission === true);
}
function right(req, module, verb) {
  if (!hasRight(req, module, verb)) fail('Your POS role does not have this permission.', 403);
}

async function authorize(req, kind) {
  const tax = kind === 'tax';
  await access.requireMode(req, tax ? 'settings' : 'write');
  right(req, tax ? 'setting' : kind === 'customer' ? 'customer' : 'item', 'write');
  const prefs = await platform.getPreferences(req);
  if (!platform.capabilityAllowed(prefs, 'actions', req.user))
    fail('Actions are disabled for your role.', 403);
}

async function lookup(db, req, op) {
  const scope = outlet(req);
  const branch = await db
    .collection('branches')
    .findOne(
      { _id: scope.branch_id, license: scope.license },
      { projection: { currency: 1, branch_name: 1 } }
    );
  if (!branch) fail('The current outlet is unavailable.');
  if (op.kind === 'customer') return { branch: branch.branch_name };
  if (op.kind === 'tax') {
    const existing = await db
      .collection('grouptax')
      .findOne(
        { ...scope, name: op.name },
        { projection: { rate: 1 }, collation: { locale: 'en', strength: 2 } }
      );
    if (existing)
      fail(
        op.name +
          ' already exists at ' +
          branch.branch_name +
          ' at ' +
          existing.rate +
          '%. Open Tax settings to review it.'
      );
    return { branch: branch.branch_name };
  }
  const currency =
    currencyCode(branch.currency) || aliases.get(String(branch.currency).toUpperCase());
  const requested = op.currency || 'INR'; // Existing reviews were denominated in rupees.
  if (!knownCurrencies.has(currency)) fail('Set the outlet currency before entering a price.');
  if (requested !== currency) {
    const symbol = new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
    })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value;
    if (requested !== '$' || symbol !== '$')
      fail('This outlet uses ' + currency + '. Request a new price in ' + currency + '.');
  }
  const selector = op.sku ? { itemid: op.sku } : { name: op.name };
  const cursor = db.collection('items').find(
    {
      ...scope,
      ...(op.kind === 'price' ? activeCatalog() : {}),
      ...selector,
      is_deleted: { $ne: true },
    },
    { projection: { name: 1, itemid: 1, selling_price: 1, company_price: 1, mrp_price: 1 } }
  );
  const matches = await cursor
    .collation(op.sku ? { locale: 'simple' } : { locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (op.kind === 'create' && matches.length > 1)
    fail('Multiple items match. Open Items and choose the correct SKU.');
  if (op.kind === 'price') {
    if (matches.length !== 1) {
      if (op.sku)
        fail(
          matches.length
            ? 'Multiple active items share that SKU. Review the catalog before changing the price.'
            : 'No active item with that exact SKU exists in this outlet.'
        );
      fail(
        matches.length
          ? 'Multiple items match. Use “Edit SKU <item code> to ' +
              currency +
              ' ' +
              op.amount +
              '”.'
          : 'No item with that exact name exists in this outlet.'
      );
    }
    const violation = new ItemRepository()._priceRuleViolation(
      matches[0],
      'selling_price',
      op.amount
    );
    if (violation)
      fail(
        'The selling price ' +
          (violation.rule === 'exceeds_mrp' ? 'exceeds MRP' : 'is below cost') +
          ' (' +
          currency +
          ' ' +
          violation.limit +
          ').'
      );
  }
  const item = matches[0];
  if (op.kind === 'create' && item) {
    item.active = Boolean(
      await db
        .collection('items')
        .findOne(
          { ...scope, _id: item._id, is_deleted: { $ne: true }, ...activeCatalog() },
          { projection: { _id: 1 } }
        )
    );
  }
  return { branch: branch.branch_name, currency, item };
}

function existingItem(req, item, branch, currency, op, conversation_id) {
  right(req, 'item', 'read');
  const price = item.selling_price;
  const answer =
    item.name +
    ' already exists in ' +
    branch +
    '.' +
    (price == null ? '' : ' Its selling price is ' + currency + ' ' + price + '.') +
    (item.active === false
      ? ' This item is outside the active catalog. Open Items and check its status.'
      : price == null || Number(price) !== op.amount
        ? ' To change it, ask “Edit ' + item.name + ' to ' + currency + ' ' + op.amount + '”.'
        : '');
  return { intent: 'catalog_existing', answer, conversation_id, itemId: String(item._id) };
}

async function itemTax(db, req, choice) {
  const filter = {
    ...outlet(req),
    is_deleted: { $ne: true },
    del_status: { $nin: [1, '1', true] },
  };
  if (choice) {
    const value = String(choice).trim().replace(/\s*%$/, '');
    if (/^\d+(?:\.\d+)?$/.test(value)) filter.rate = { $in: [Number(value), value] };
    else filter.name = value;
  }
  return db
    .collection('grouptax')
    .find(filter, { projection: { name: 1, rate: 1 } })
    .collation({ locale: 'en', strength: 2 })
    .sort({ name: 1 })
    .limit(choice ? 2 : 6)
    .toArray();
}
async function propose(req, question, op) {
  await authorize(req, op.kind);
  if (op.kind === 'tax' && (op.amount > 100 || String(op.amount).length > 5))
    fail('Enter a valid tax percentage between 0 and 100.');
  const db = await Base.getDb();
  const { branch, item, currency } = await lookup(db, req, op);
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  if (op.kind === 'create' && item) {
    const data = existingItem(req, item, branch, currency, op, conversation_id);
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  if (op.inclusive) {
    const rates = await itemTax(db, req, op.taxChoice);
    if (!op.taxChoice || rates.length !== 1) {
      const available = op.taxChoice ? await itemTax(db, req, null) : rates;
      const options = available.map((row) => row.name + ' (' + row.rate + '%)');
      const data = {
        intent: 'catalog_review',
        catalog_kind: 'create',
        conversation_id,
        pendingItemTax: op,
        ...(conversation_id
          ? { suggestions: available.slice(0, 3).map((row) => 'Tax ' + row.name) }
          : {}),
        answer:
          'Create ' +
          op.name +
          ' at ' +
          currency +
          ' ' +
          op.amount +
          ' including tax. ' +
          (op.taxChoice ? 'That rate did not identify a single outlet tax. ' : '') +
          'Which configured tax should I use?' +
          (options.length
            ? ' ' + options.join(', ') + '.'
            : ' Set up a tax rate for this outlet first.'),
      };
      if (!conversation_id)
        data.answer += ' Repeat the item request with the rate, for example “including 5% tax”.';
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      return data;
    }
    op = {
      ...op,
      taxId: String(rates[0]._id),
      taxRate: Number(rates[0].rate),
      taxName: rates[0].name,
    };
  }
  if (op.incomplete) {
    const data = {
      intent: 'catalog_review',
      catalog_kind: 'customer',
      conversation_id,
      ...(op.name ? { pendingCustomerName: op.name } : {}),
      answer: op.name
        ? 'What phone number should I use for ' + op.name + '?'
        : 'Enter the customer’s name and phone together, for example “Add customer Maya Rao, phone 2025550146”.',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  const proposals = db.collection('assist_proposals');
  await proposals.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const { insertedId } = await proposals.insertOne({
    session: access.session(req),
    op: currency ? { ...op, currency } : op,
    itemId: item?._id,
    previous: item?.selling_price,
    ...(op.sku ? { reviewedName: item.name } : {}),
    state: 'pending',
    conversation_id,
    expires: new Date(Date.now() + 600000),
  });
  if (['create', 'customer'].includes(op.kind) && (await access.get(req)) === 'auto') {
    const saved = await applyReview(req, String(insertedId), true);
    if (saved)
      return {
        ...saved,
        intent: saved.intent === 'catalog_existing' ? 'catalog_existing' : 'catalog_created',
        conversation_id,
      };
  }
  const summary =
    op.kind === 'customer'
      ? 'Add customer ' + op.name + ' with phone ' + op.phone
      : op.kind === 'tax'
        ? 'Create ' + op.name + ' tax at ' + op.amount + '%'
        : op.kind === 'create'
          ? 'Create ' +
            op.name +
            ' at ' +
            currency +
            ' ' +
            op.amount +
            (op.inclusive ? ' including ' + op.taxName + ' (' + op.taxRate + '%)' : '') +
            ' with zero opening stock'
          : 'Change ' +
            item.name +
            (op.sku ? ' (SKU ' + item.itemid + ')' : '') +
            ' from ' +
            currency +
            ' ' +
            item.selling_price +
            ' to ' +
            currency +
            ' ' +
            op.amount;
  const data = {
    intent: 'catalog_review',
    catalog_kind: op.kind,
    answer: summary + ' in ' + branch + '?',
    conversation_id,
    proposal: String(insertedId),
  };
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  return data;
}

function discountEligible(req) {
  return {
    ...outlet(req),
    ...activeCatalog(),
    is_deleted: { $ne: true },
    discount_amount: { $in: [null, 0, '0'] },
    discount_percentage: { $in: [null, 0, '0'] },
  };
}
async function reviewDiscount(req, rate, conversation_id) {
  await authorize(req, 'discount');
  right(req, 'item', 'read');
  const db = await Base.getDb();
  const items = await db
    .collection('items')
    .find(discountEligible(req), { projection: { _id: 1 } })
    .limit(10001)
    .toArray();
  if (items.length > 10000)
    fail('This outlet has more than 10,000 eligible items. Review a smaller group in Items.');
  const data = { intent: 'catalog_review', catalog_kind: 'discount', conversation_id };
  if (!items.length)
    return {
      ...data,
      answer: 'There are no active items without an existing discount for the ' + rate + '% offer.',
    };
  const proposals = db.collection('assist_proposals');
  await proposals.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const row = await proposals.insertOne({
    session: access.session(req),
    op: { kind: 'discount', rate },
    ids: items.map((item) => item._id),
    state: 'pending',
    conversation_id,
    expires: new Date(Date.now() + 600000),
  });
  return {
    ...data,
    proposal: String(row.insertedId),
    answer:
      'Set a ' +
      rate +
      '% default discount on ' +
      items.length +
      ' active items at this outlet for future sales? Items with existing discounts are excluded.',
  };
}
async function confirm(req, res) {
  const data = await applyReview(req, req.params.id, false);
  return res.json({ type: 'success', data });
}

async function applyReview(req, id, automatic) {
  if (!ObjectId.isValid(id)) fail('Invalid review.');
  const db = await Base.getDb(),
    rows = db.collection('assist_proposals');
  const filter = {
    _id: new ObjectId(id),
    session: access.session(req),
    expires: { $gt: new Date() },
  };
  const row = await rows.findOne(filter);
  if (!row) fail('This review expired. Ask again.');
  const op = row.op;
  await authorize(req, op.kind);
  if (
    automatic &&
    (!['customer', 'create'].includes(op.kind) || (await access.get(req)) !== 'auto')
  )
    return null;
  if (row.state === 'done') {
    if (row.result?.intent === 'catalog_existing') right(req, 'item', 'read');
    return row.result;
  }
  const scope = outlet(req);
  if (op.kind === 'create') {
    // Two operators can review the same new name before either confirmation.
    await rows.createIndex(
      { license: 1, branch_id: 1, 'op.name': 1 },
      {
        name: 'assist_item_creation_in_progress',
        unique: true,
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          state: 'executing',
          'op.kind': 'create',
          license: { $type: 'objectId' },
        },
      }
    );
  }
  if (op.kind === 'tax') {
    await rows.createIndex(
      { license: 1, branch_id: 1, 'op.kind': 1, 'op.name': 1 },
      {
        name: 'assist_tax_creation_in_progress',
        unique: true,
        collation: { locale: 'en', strength: 2 },
        partialFilterExpression: {
          state: 'executing',
          'op.kind': 'tax',
          license: { $type: 'objectId' },
        },
      }
    );
  }
  if (op.kind === 'customer') {
    await rows.createIndex(
      { license: 1, 'op.phone': 1 },
      {
        unique: true,
        name: 'assist_customer_creation_in_progress',
        partialFilterExpression: { state: 'executing', 'op.kind': 'customer' },
      }
    );
  }
  let claim;
  try {
    claim = await rows.updateOne(
      { ...filter, state: 'pending' },
      { $set: { state: 'executing', ...scope } }
    );
  } catch (error) {
    if (op.kind === 'customer' && error.code === 11000)
      fail('Another operator is adding a customer with this phone number.', 409);
    if (op.kind === 'tax' && error.code === 11000)
      fail('Another operator is saving this tax. Check Tax settings before trying again.', 409);
    if (op.kind === 'create' && error.code === 11000)
      fail('Another operator is saving that item. Ask again to view the result.', 409);
    throw error;
  }
  if (!claim.modifiedCount)
    fail('This review has already been used. Check the saved record before trying again.');
  if (op.kind === 'discount') {
    const updated = await db
      .collection('items')
      .updateMany(
        { ...discountEligible(req), _id: { $in: row.ids } },
        { $set: { discount_percentage: op.rate, discount_amount: 0, updated_date: new Date() } }
      );
    const skipped = row.ids.length - updated.modifiedCount;
    const data = {
      intent: 'catalog_saved',
      catalog_kind: 'discount',
      answer:
        'Applied ' +
        op.rate +
        '% to ' +
        updated.modifiedCount +
        ' items.' +
        (skipped ? ' Skipped ' + skipped + ' items that changed after review.' : ''),
    };
    await rows.updateOne(filter, { $set: { state: 'done', result: data } });
    await platform.audit(req, 'assist_action_completed', {
      proposal: id,
      kind: 'discount',
      rate: op.rate,
      items: updated.modifiedCount,
    });
    await platform.saveMessage(req, row.conversation_id, 'assistant', data);
    return data;
  }
  let current;
  try {
    current = await lookup(db, req, op);
  } catch (error) {
    // No write has started. Release the name when a reviewed price or outlet is stale.
    await rows.updateOne({ ...filter, state: 'executing' }, { $set: { state: 'invalidated' } });
    throw error;
  }
  const { item, branch } = current;
  if (op.kind === 'create' && item) {
    if (!hasRight(req, 'item', 'read')) {
      await rows.updateOne(filter, { $set: { state: 'superseded' } });
      right(req, 'item', 'read');
    }
    const data = existingItem(req, item, branch, current.currency, op, row.conversation_id);
    await rows.updateOne(filter, { $set: { state: 'done', result: data } });
    await platform.saveMessage(req, row.conversation_id, 'assistant', data);
    return data;
  }
  let result, itemId, customerId;
  if (op.kind === 'customer') {
    const CustomerService = require('./customer.service');
    const { DEFAULTS } = require('../constants/customers.constants');
    result = await new CustomerService().createCustomer({
      name: op.name,
      phone: op.phone,
      branch_id: scope.branch_id,
      branch_name: branch,
      country: DEFAULTS.COUNTRY,
      gst: DEFAULTS.GST,
      balance: DEFAULTS.BALANCE,
      created_by_id: req.user._id,
      updated_by_id: req.user._id,
      created_by: req.user.username,
      updated_by: req.user.username,
      date: new Date(),
    });
    if (!result.status) {
      await rows.updateOne(filter, { $set: { state: 'invalidated' } });
      fail(result.message || 'Customer could not be saved.');
    }
    customerId = String(result.data._id);
  } else if (op.kind === 'tax') {
    const model = require('../controllers/settings.controller').createModelWithContext(req);
    result = await model.addTaxModel({ tax_name: op.name, tax_value: String(op.amount) });
  } else if (op.kind === 'create') {
    if (op.inclusive) {
      const currentTax = await db.collection('grouptax').findOne({
        ...scope,
        _id: new ObjectId(op.taxId),
        is_deleted: { $ne: true },
        del_status: { $nin: [1, '1', true] },
      });
      if (!currentTax || Number(currentTax.rate) !== op.taxRate || currentTax.name !== op.taxName) {
        await rows.updateOne(filter, { $set: { state: 'invalidated' } });
        fail('The reviewed tax changed. Request a fresh item review.');
      }
    }
    result = await new ItemService().addItem({
      data: {
        name: op.name,
        selling_price: op.amount,
        ...(op.inclusive
          ? {
              tax: op.taxRate,
              tax_name: op.taxName,
              tax_id: op.taxId,
              tax_type: 'inclusive',
              tax_method: 'default',
            }
          : {}),
      },
      branchId: scope.branch_id,
      licenseId: scope.license,
      user: req.user,
    });
    itemId = result.data?.id;
  } else {
    if (
      !item._id.equals(row.itemId) ||
      item.selling_price !== row.previous ||
      (row.reviewedName !== undefined && item.name !== row.reviewedName)
    )
      fail('The item changed. Request a fresh review.');
    result = await new ItemService().quickPatch(
      item._id,
      { selling_price: op.amount },
      req.tenantContext,
      {
        ...scope,
        ...activeCatalog(),
        is_deleted: { $ne: true },
        name: item.name,
        itemid: item.itemid ?? null,
        selling_price: row.previous,
        company_price: item.company_price ?? null,
        mrp_price: item.mrp_price ?? null,
      }
    );
    itemId = String(item._id);
  }
  if (result.status !== true) fail(result.message || 'The change could not be saved.');
  const data = {
    intent: 'catalog_saved',
    catalog_kind: op.kind,
    answer:
      op.kind === 'tax'
        ? op.name + ' tax created at ' + op.amount + '% in ' + branch + '.'
        : op.name + (op.kind === 'price' ? ' updated.' : ' created.'),
    ...(customerId && hasRight(req, 'customer', 'read') ? { customerId } : {}),
    ...(itemId ? { itemId } : {}),
    ...(op.kind === 'tax' && hasRight(req, 'setting', 'read') ? { taxId: result.data } : {}),
  };
  const audit = { proposal: id, kind: op.kind, itemId, automatic };
  if (op.kind === 'price') {
    audit.previous_price = row.previous;
    audit.selling_price = op.amount;
    try {
      await new ItemRepository().logItemChanges(
        { ...item, branch_id: scope.branch_id },
        { selling_price: row.previous },
        { selling_price: op.amount },
        { userName: req.user.username, userId: req.user._id },
        'Edit'
      );
    } catch {
      data.answer += ' The price was saved, but its item history entry could not be recorded.';
      audit.history_missing = true;
    }
  }
  await rows.updateOne(filter, { $set: { state: 'done', result: data } });
  await platform.audit(req, 'assist_action_completed', audit);
  await platform.saveMessage(req, row.conversation_id, 'assistant', data);
  return data;
}

async function details(req, res) {
  if (!req.assistAccess.cloud) fail('Viewing shop data requires Cloud.', 403);
  right(req, 'item', 'read');
  if (!ObjectId.isValid(req.params.id)) fail('Invalid item.');
  const db = await Base.getDb();
  const item = await db
    .collection('items')
    .findOne(
      { ...outlet(req), _id: new ObjectId(req.params.id), is_deleted: { $ne: true } },
      { projection: { name: 1, itemid: 1, selling_price: 1, available_quantity: 1, tax: 1 } }
    );
  if (!item) fail('Item unavailable in this outlet.');
  return res.json({ type: 'success', data: item });
}

async function taxDetails(req, res) {
  if (!req.assistAccess.cloud) fail('Viewing shop data requires Cloud.', 403);
  right(req, 'setting', 'read');
  if (!ObjectId.isValid(req.params.id)) fail('Invalid tax rate.');
  const db = await Base.getDb();
  const tax = await db.collection('grouptax').findOne(
    {
      ...outlet(req),
      _id: new ObjectId(req.params.id),
      tax_group: 'no',
      is_deleted: { $ne: true },
    },
    { projection: { name: 1, rate: 1, branch_name: 1 } }
  );
  if (!tax) fail('Tax rate unavailable in this outlet.', 404);
  return res.json({ type: 'success', data: tax });
}

function canReadHistory(req, payload) {
  if (payload?.catalog_kind === 'customer') return hasRight(req, 'customer', 'read');
  if (payload?.catalog_kind === 'tax') return hasRight(req, 'setting', 'read');
  if (payload?.itemId || ['create', 'price', 'discount'].includes(payload?.catalog_kind))
    return hasRight(req, 'item', 'read');
  // Earlier proposals shared one intent for both settings and item changes.
  if (payload?.intent === 'catalog_review')
    return hasRight(req, 'setting', 'read') && hasRight(req, 'item', 'read');
  return null;
}

module.exports = {
  parse,
  propose,
  confirm,
  details,
  taxDetails,
  authorize,
  right,
  outlet,
  fail,
  canReadHistory,
  reviewDiscount,
};
