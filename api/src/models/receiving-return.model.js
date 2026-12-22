const { ObjectId } = require('mongodb');
const moveTrackedPurchaseStock = require('../utils/move-tracked-purchase-stock');
const { stockBalance } = require('../helpers/selling-units');
const writeStockMovement = require('../utils/write-stock-movement');
const money = require('../utils/currency');
const BaseModel = require('./base.model');
const { quantity } = require('../services/business-stock-facts');

// Allocate each recorded amount in minor units. Repeated returns consume the
// remaining value, so the final return also consumes any rounding remainder.
function allocate(value, returned, units, currency) {
  const minor = money.toMinor(value, currency);
  if (minor < 0) throw new Error('The purchase line requires a valid recorded value.');
  const denominator = BigInt(units);
  const credit = Number((BigInt(minor) * BigInt(returned) + denominator / 2n) / denominator);
  return { retained: (minor - credit) / currency.factor, returned: credit / currency.factor };
}

const currencyProjection = { currencyCode:1, currency_code:1, currencySymbol:1, currency_symbol:1,
  currency:1, currency_type:1, currency_text:1, currency_digits:1, currencyDigits:1 };
const reviewProjection = { ...currencyProjection, items:1, receiving_status:1, stock_movement_pending:1, source_po_id:1,
  balance:1, due_amount:1, payment_status:1, receiving_id:1, receiving_number:1, supplier_id:1, supplier_name:1 };

function reviewRevision(receipt) {
  const values = Object.keys(reviewProjection).map(field => receipt[field] ?? null);
  return require('node:crypto').createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function lineGross(line) {
  return line.total_amount ?? Number(line.item_price) * Number(line.item_quantity) * (1 + Number(line.tax || 0) / 100);
}

/**
 * PHP: returnReceivingOrder()
 * Process return of receiving items
 * @param {Object} data - Return data including id, items, items_return
 * @returns {Promise<Object>}
 */
async function returnReceivingOrder(data, reviewedRevision, actionId) {
  const progress = {};
  try {
    if (!data || !data.id) {
      return {
        status: false,
        data: null,
        message: 'Return receiving value is null',
      };
    }

    return await writeStockMovement(options => applyReturn(data, options, reviewedRevision, actionId, progress));
  } catch (error) {
    console.error('Error in returnReceivingOrder:', error);
    return {
      status: false,
      data: null,
      message: progress.pending
        ? 'Purchase return interrupted. Check the receipt, stock log and supplier credit before retrying.'
        : error.message || 'Failed to process return receiving',
    };
  }
}

// Sum the same minor-unit amounts used by the supplier payment ledger.
// Subtotals and taxes are computed from unit costs and rounded once per group.
function lineTotals(lines, currency) {
  let gross = 0, subtotal = 0, tax = 0;
  for (const line of lines) {
    gross += money.toMinor(line.total_amount ?? 0, currency);
    const amount = Number(line.item_price ?? 0) * Number(line.item_quantity ?? 0);
    subtotal += amount;
    tax += (amount / 100) * Number(line.tax ?? 0);
  }
  return {
    gross: money.fromMinor(gross, currency),
    subtotal: money.fromMinor(money.toMinor(subtotal, currency), currency),
    tax: money.fromMinor(money.toMinor(tax, currency), currency),
  };
}

function returnTotals(items, history, currency) {
  const retained = lineTotals(items, currency);
  const returned = lineTotals(history.flatMap(event => event.returnArray?.returnValue ?? []), currency);
  return {
    tax: retained.tax, items_subtotal: retained.subtotal, items_total: retained.gross,
    return_tax: returned.tax, items_return_subtotal: returned.subtotal, items_return_total: returned.gross,
  };
}

// An explicit outlet list takes precedence over the product's home branch.
// Apply the same selection to the review, the receipt and the stock update.
function productScope(license, branch) {
  const outlets = [new ObjectId(String(branch)), String(branch)];
  return {
    license: new ObjectId(String(license)),
    $or: [
      { 'branch_access.branch_id': { $in: outlets } },
      { 'branch_access.0': { $exists: false }, branch_id: { $in: outlets } },
    ],
  };
}

async function applyReturn(data, options, reviewedRevision, actionId, progress) {
  const baseModel = new BaseModel('receivings');
  const collection = await baseModel.getCollection('receivings');
  const itemsCollection = await baseModel.getCollection('items');
  const taxCollection = await baseModel.getCollection('grouptax');

  const license = BaseModel.license;
  const loggedUser = BaseModel.loggedUser;
  const loggedUserName = BaseModel.loggedUserName || '';
  const currentBranch = BaseModel.currentBranch;
  const currentBranchName = BaseModel.currentBranchName || '';

  const receivingId = new ObjectId(data.id);
  const returnItems = data.items_return;
  if (!Array.isArray(returnItems) || !returnItems.length)
    throw new Error('Select at least one purchase line to return.');
  const itemsReturn = [];
  const receiptFilter = { _id: receivingId, license: new ObjectId(license), branch_id: new ObjectId(currentBranch) };
  const receipt = await collection.findOne(receiptFilter, { projection: { ...reviewProjection, items_return: 1 }, ...options });
  if (!receipt) throw new Error('Choose a purchase receipt in the current outlet.');
  if (reviewedRevision && reviewRevision(receipt) !== reviewedRevision)
    throw new Error('This purchase changed after review. Review the latest quantities and amounts again.');
  if (receipt.stock_movement_pending)
    throw new Error('This purchase has an unfinished stock movement. Check the receipt, stock log and supplier credit.');
  if (!['Received','Partial','PartialReturn'].includes(receipt.receiving_status))
    throw new Error('Only goods on a received or partially received purchase can be returned.');
  const originals = new Map();
  for (const line of receipt.items || []) {
    const key = String(line.item_id);
    originals.set(key, originals.has(key) ? null : line);
  }
  const currency = money.snapshot(receipt);
  const amounts = new Map();
  const catalogItems = new Map();
  const outlet = productScope(license, currentBranch);
  for (const item of returnItems) {
    const key = String(item.item_id);
    const line = originals.get(key);
    if (!line || line.item_price == null || String(line.item_price).trim() === '' ||
        !Number.isFinite(Number(line.item_price)))
      throw new Error('The return requires a matching receipt line with a recorded unit cost.');
    const returned = quantity(item.return_quantity);
    const delivered = line.qty_received ?? (receipt.receiving_status === 'Partial' ? 0 : line.item_quantity);
    if (returned > quantity(delivered))
      throw new Error('Return quantity exceeds the units delivered on this purchase line.');
    if (catalogItems.has(key) || returned <= 0 || quantity(line.item_quantity) - returned !== quantity(item.item_quantity))
      throw new Error('Return quantities have changed. Reopen the purchase receipt and review the remaining units.');
    const units = quantity(line.item_quantity);
    const gross = lineGross(line);
    amounts.set(key, {
      gross: allocate(gross, returned, units, currency),
      igst: allocate(line.igst_tax ?? 0, returned, units, currency),
      cgst: allocate(line.cgst_tax ?? 0, returned, units, currency),
      sgst: allocate(line.sgst_tax ?? 0, returned, units, currency),
    });
    const itemDoc = await itemsCollection.findOne({...outlet, _id:new ObjectId(key)},options);
    if (!itemDoc) throw new Error('A selected purchase item is unavailable at this outlet. Review the catalog before returning stock.');
    catalogItems.set(key,itemDoc);
  }

  // Standalone databases cannot roll back a failed final totals calculation.
  // Validate the projected lines, including prior returns, before touching stock.
  const changes = new Map(returnItems.map(item => [String(item.item_id), item]));
  const projected = [], credits = [];
  for (const line of receipt.items) {
    const key = String(line.item_id);
    const change = changes.get(key);
    if (!change) {
      projected.push(line);
      continue;
    }
    const { retained, returned } = amounts.get(key).gross;
    if (Number(change.item_quantity) > 0)
      projected.push({ ...line, item_quantity: change.item_quantity, total_amount: retained });
    credits.push({ ...line, item_quantity: change.return_quantity, total_amount: returned });
  }
  try {
    returnTotals(projected, [...(receipt.items_return || []), {returnArray:{returnValue:credits}}], currency);
  } catch {
    throw new Error('Check the purchase amounts and previous return credits. No stock was changed.');
  }

  // Get branch to check stock_management setting (PHP line 562)
  const branchesCollection = await baseModel.getCollection('branches');
  const branchDoc = await branchesCollection.findOne({
    _id: new ObjectId(currentBranch),
  },options);

  const stockManagement = branchDoc?.stock_management === true;
  const stockLogStatus = branchDoc?.stock_management_log !== false;

  console.log('[RETURN RECEIVING DEBUG] Stock log context:', {
    stockManagement: stockManagement,
    stockLogStatus: stockLogStatus,
    returnItemCount: returnItems.length,
  });

  // An assignment can change while the remaining lines are being read.
  // Recheck the complete selection outside the transaction snapshot before
  // the first receipt write, including on standalone installations.
  const selected = Array.from(catalogItems.values(), product => product._id);
  if (await itemsCollection.countDocuments({ ...outlet, _id: { $in: selected } }) !== selected.length)
    throw new Error('Product access changed. Check the outlet before returning stock.');

  // Claim the receipt with the first line change. On standalone MongoDB a
  // later failure leaves this claim in place for manual reconciliation.
  const returnObjId = new ObjectId();
  const movement = { token: returnObjId, action: 'return', at: new Date() };
  for (const item of returnItems) {
    const original = originals.get(String(item.item_id));
    const amount = amounts.get(String(item.item_id));
    const returnPrefixId =
      'RFP' +
      new Date().toISOString().slice(0, 10).replace(/-/g, '') +
      Math.floor(Math.random() * 10000);

    const itemDoc = catalogItems.get(String(item.item_id));

    const taxRate = Number(original.tax ?? 0);

    // Update or remove item from receiving based on remaining quantity
    const first = item === returnItems[0];
    const lineFilter = {
      ...receiptFilter,
      receiving_status: receipt.receiving_status,
      items: { $elemMatch: original },
    };
    if (first) {
      lineFilter.stock_movement_pending = { $exists: false };
      lineFilter.$and = [...Object.keys(reviewProjection), 'items_return'].map(field => ({ [field]: receipt[field] ?? null }));
    }
    let changed;
    if (parseFloat(item.item_quantity) > 0) {
      changed = await collection.updateOne(
        lineFilter,
        {
          $set: {
            ...(first && { stock_movement_pending: movement }),
            'items.$.item_quantity': parseFloat(item.item_quantity),
            ...(original.qty_received != null && {
              'items.$.qty_received': (quantity(original.qty_received) - quantity(item.return_quantity)) / 1000,
            }),
            'items.$.total_amount': amount.gross.retained,
            'items.$.igst_tax': amount.igst.retained,
            'items.$.cgst_tax': amount.cgst.retained,
            'items.$.sgst_tax': amount.sgst.retained,
          },
        }, options
      );
    } else {
      changed = await collection.updateOne(
        lineFilter,
        { ...(first && { $set: { stock_movement_pending: movement } }), $pull: { items: { item_id: original.item_id } } }, options
      );
    }

    if (changed.modifiedCount !== 1)
      throw new Error('This purchase receipt changed during the return. Reopen it to review the current quantities.');

    if (first) {
      receiptFilter['stock_movement_pending.token'] = returnObjId;
      progress.pending = !options.session;
    }

    // Update inventory - reduce quantity
    const returnQuantity = parseFloat(item.return_quantity || 0);

    console.log('[RETURN RECEIVING DEBUG] Item check:', {
      item_id: item.item_id,
      track_inventory: itemDoc?.track_inventory,
      track_inventory_type: typeof itemDoc?.track_inventory,
    });

    if (itemDoc.track_inventory === true || itemDoc.track_inventory === 'true') {
      const before = await moveTrackedPurchaseStock(itemsCollection,item.item_id,license,-returnQuantity,options,outlet);
      if (!before) throw new Error('Stock tracking changed during the return. Review the receipt and stock log.');
      const openingBalance = Number(before.available_quantity || 0);
      const newQuantity = stockBalance(openingBalance, -returnQuantity);

      // Create stock log for RETURN Receiving (PHP line 562-564)
      // Only if stock_management is enabled
      if (stockManagement) {
        console.log('[RETURN RECEIVING DEBUG] Creating stock log for item:', item.item_id);

        const stockLogData = {
          stocklog: stockLogStatus,
          branch_id: new ObjectId(currentBranch),
          view_item_id: new ObjectId(item.item_id),
          item_barcode_id: itemDoc.barcode_id || '',
          item_name: item.item_name || itemDoc.name || '',
          item_quantity: returnQuantity,
          process: 'Return Receiving',
          reference: data.id,
          opening_balance: openingBalance,
          closing_balance: newQuantity,
          count: '-' + returnQuantity,
          date: new Date(),
          action: 'Subtract',
          changed_by_userid: new ObjectId(loggedUser),
          changed_by: loggedUserName,
          license: new ObjectId(license),
          created_date: new Date(),
          updated_date: new Date(),
        };

        const stockLogsCollection = await baseModel.getCollection('stocklogs');
        await stockLogsCollection.insertOne(stockLogData,options);
        console.log('[RETURN RECEIVING] Stock log created successfully');
      } else {
        console.log('[RETURN RECEIVING DEBUG] Stock management disabled, skipping stock log');
      }

    }

    // Get or create tax
    let taxFields, itemTax, taxName;
    const taxDoc = await taxCollection.findOne({
      branch_id: new ObjectId(currentBranch),
      rate: taxRate,
      license: new ObjectId(license),
    },options);

    if (taxDoc) {
      taxFields = taxDoc.tax_fields || [];
      itemTax = taxDoc.rate;
      taxName = taxDoc.name;
    } else {
      const newTaxData = {
        branch_id: new ObjectId(currentBranch),
        branch_name: currentBranchName,
        name: `${taxRate}% Tax`,
        rate: taxRate,
        tax_fields: [],
        tax_group: 'no',
        created_date: new Date(),
        created_by: loggedUserName,
        created_by_id: new ObjectId(loggedUser),
        updated_date: new Date(),
        updated_by: loggedUserName,
        updated_by_id: new ObjectId(loggedUser),
        license: new ObjectId(license),
      };

      const insertResult = await taxCollection.insertOne(newTaxData,options);
      const taxArrayData = {
        tax_id: insertResult.insertedId,
        tax_name: `${taxRate}% Tax`,
        tax_value: taxRate,
      };

      await taxCollection.updateOne(
        { _id: insertResult.insertedId, license: new ObjectId(license) },
        { $push: { tax_fields: taxArrayData } }, options
      );

      taxFields = [taxArrayData];
      itemTax = taxRate;
      taxName = `${taxRate}% Tax`;
    }

    itemsReturn.push({
      item_name: original.item_name || itemDoc.name,
      item_sku: itemDoc.itemid,
      item_price: Number(original.item_price),
      item_quantity: parseFloat(returnQuantity),
      ...(receipt.source_po_id && { reduces_received_balance: true }),
      item_unit: original.item_unit || item.item_unit || 'qty',
      item_id: item.item_id,
      total_amount: amount.gross.returned,
      tax: parseFloat(itemTax),
      tax_type: 'exclusive',
      tax_name: taxName,
      igst_tax: amount.igst.returned,
      cgst_tax: amount.cgst.returned,
      sgst_tax: amount.sgst.returned,
      return_id: returnPrefixId,
      return_date: new Date(),
      tax_fields: taxFields,
    });
  }

  // Create return record
  const itemsReturnData = {
    returnArray: {
      returnObjId: returnObjId,
      returnId:
        'RFP' +
        new Date().toISOString().slice(0, 10).replace(/-/g, '') +
        Math.floor(Math.random() * 10000),
      returnDate: new Date(),
      returnValue: itemsReturn,
    },
  };

  // Reduce outstanding amounts when the receipt explicitly tracks them. Keep
  // payment history intact even when the goods returned exceed the amount due.
  const dueFields = trackedDues(receipt);
  const paidInFull = String(receipt.payment_status || '').toLowerCase() === 'paid';
  if (dueFields.length || paidInFull) {
    const credit = itemsReturn.reduce((sum, line) => sum + money.toMinor(line.total_amount, currency), 0) / currency.factor;
    const due = dueFields.length ? { $max: [0, { $toDouble: '$'+dueFields[0] }] } : 0;
    const applied = { $min: [credit, due] };
    const event = { $mergeObjects: [
      { $literal: itemsReturnData.returnArray },
      { applied_to_balance: applied, excess_credit: { $round: [{ $subtract: [credit, applied] }, currency.currencyDigits] } },
    ] };
    const update = { items_return: { $concatArrays: [{ $ifNull: ['$items_return', []] }, [{ returnArray: event }]] } };
    for (const field of dueFields) {
      const outstanding = { $toDouble: '$'+field };
      const deduction = { $min: [credit, { $max: [0, outstanding] }] };
      update[field] = { $round: [{ $subtract: [outstanding, deduction] }, currency.currencyDigits] };
    }
    await collection.updateOne(receiptFilter, [{ $set: update }], options);
  } else {
    await collection.updateOne(receiptFilter, { $push: { items_return: itemsReturnData } }, options);
  }

  // Recalculate totals
  const receivingDoc = await collection.findOne(receiptFilter,options);

  if (!receivingDoc) throw new Error('Could not verify the pending return.');
  const updateData = {
    receiving_status: (receivingDoc.items || []).some(line => Number(line.item_quantity) > 0) ? 'PartialReturn' : 'FullReturn',
    ...returnTotals(receivingDoc.items || [], receivingDoc.items_return || [], currency),
    updated_date: new Date(),
  };

  // Mark the exact event only with the final totals write. A similar manual
  // return or an interrupted calculation cannot prove an Assist approval.
  if (actionId) updateData['items_return.$.returnArray.assist_action_id'] = String(actionId);
  const final = await collection.updateOne(
    { ...receiptFilter, 'items_return.returnArray.returnObjId': returnObjId },
    { $set: updateData, $unset: { stock_movement_pending: '' } }, options);
  if (final.matchedCount !== 1) throw new Error('Could not verify the return event.');
  progress.pending = false;

  return {
    status: true,
    data: {
      print: false,
      receiving_id: returnObjId.toString(),
    },
    message: 'Return receiving updated successfully',
  };
}

function trackedDues(receipt) {
  return ['balance', 'due_amount'].filter(key => receipt[key] != null &&
    String(receipt[key]).trim() !== '' && Number.isFinite(Number(receipt[key])));
}

// Only project completion for the exact quantities and credit approved in chat.
function matchesReview(receipt, returnId, payload) {
  const matches = (receipt?.items_return || []).filter(r=>String(r.returnArray?.returnObjId) === returnId);
  if (matches.length !== 1 || !payload.expected) return false;
  const event = matches[0].returnArray;
  const lines = event.returnValue;
  if (!Array.isArray(lines) || lines.length !== payload.lines.length || !lines.length) return false;
  const currency = money.snapshot(receipt);
  if (payload.expected.unit !== undefined && payload.expected.unit !== (currency.currencyCode || currency.currencySymbol)) return false;
  if (currency.currencyDigits !== payload.expected.digits) return false;
  const byItem = new Map(lines.map(line=>[String(line.item_id),line]));
  if (byItem.size !== lines.length) return false;
  for (const [i, approved] of payload.lines.entries()) {
    const saved = byItem.get(approved.item_id);
    if (!saved || saved.total_amount == null ||
        quantity(saved.item_quantity) !== quantity(approved.return_quantity) ||
        money.toMinor(saved.total_amount,currency) !== payload.expected.credits[i]) return false;
    byItem.delete(approved.item_id);
  }
  const split = payload.expected.split;
  return split == null ? event.applied_to_balance == null && event.excess_credit == null :
    event.applied_to_balance != null && event.excess_credit != null &&
    money.toMinor(event.applied_to_balance,currency) === split.applied &&
    money.toMinor(event.excess_credit,currency) === split.excess;
}

module.exports = { productScope, currencyProjection, matchesReview, dueFields:trackedDues, returnReceivingOrder, reviewProjection, reviewRevision, allocate, lineGross };
