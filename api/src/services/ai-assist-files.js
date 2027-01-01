'use strict';

const { ObjectId } = require('mongodb');
const { Readable } = require('node:stream');
const Excel = require('exceljs');
const unzip = require('unzipper');
const Base = require('../models/base.model');
const ItemService = require('./item.service');
const catalog = require('./ai-assist-catalog');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const prices = require('./ai-assist-price-import');
const { claimImport } = require('./ai-assist-import-journal');
const { activeCatalog } = require('./ask-posnic-catalog');

const fields =
  'name itemid barcode_id category_name supplier_name discount_amount discount_percentage hsncode hsndescription tax_name tax tax_type mrp_price company_price selling_price available_quantity unit sort_order'.split(
    ' '
  );
const limit = 768 * 1024;
function bytes(text) {
  if (typeof text !== 'string' || !text.length || text.length > Math.ceil(limit / 3) * 4)
    catalog.fail('Choose a file under 768 KB.');
  const buf = Buffer.from(text, 'base64');
  if (!buf.length || buf.length > limit) catalog.fail('The file is empty or too large.');
  return buf;
}
async function workbookRows(buffer, extension) {
  const book = new Excel.Workbook();
  if (extension === 'xlsx') {
    const zip = await unzip.Open.buffer(buffer);
    let size = 0;
    if (zip.files.length > 160) catalog.fail('Use a small workbook with one worksheet.');
    for (const entry of zip.files) {
      if (entry.uncompressedSize > 4e6 - size) catalog.fail('The expanded workbook exceeds 4 MB.');
      for await (const chunk of entry.stream()) {
        size += chunk.length;
        if (size > 4e6) catalog.fail('The expanded workbook exceeds 4 MB.');
      }
    }
    await book.xlsx.load(buffer);
  } else {
    await book.csv.read(Readable.from([buffer]), { map: (value) => value });
  }
  const sheet = book.worksheets[0];
  if (
    book.worksheets.length !== 1 ||
    !sheet ||
    sheet.rowCount < 2 ||
    (extension === 'xlsx' ? sheet.actualRowCount : sheet.rowCount) > 501 ||
    sheet.columnCount > fields.length + 1
  )
    catalog.fail('Use one worksheet with headers and up to 500 item rows.');
  // Match only explicit field names. "Price" could be cost, MRP or selling price.
  const aliases = new Map([
    ['sku', 'itemid'],
    ['item_id', 'itemid'],
    ['item_name', 'name'],
    ['barcode', 'barcode_id'],
  ]);
  const headers = sheet
    .getRow(1)
    .values.slice(1)
    .map((value) => {
      const key = String(value).trim().toLowerCase().replace(/\s+/g, '_');
      return aliases.get(key) || key;
    });
  const priceOnly =
    headers.length === 2 && headers.includes('itemid') && headers.includes('selling_price');
  const template = headers.includes('stock_locations') ? [...fields, 'stock_locations'] : fields;
  if (
    !priceOnly &&
    (template.some((f) => !headers.includes(f)) || headers.length !== template.length)
  )
    catalog.fail(
      'Use itemid and selling_price for a price update, or the Items template with optional stock_locations for a catalog import.'
    );
  const rows = [],
    sourceRows = [];
  sheet.eachRow({ includeEmpty: extension === 'csv' }, (source, i) => {
    if (i === 1) return;
    // A split decimal such as 65,50 must never become a review for 65.
    source.eachCell((cell, col) => {
      if (col > headers.length && String(cell.value).trim())
        catalog.fail('Row ' + i + ' has data beyond the headers. Check the column separators.');
    });
    const row = {};
    headers.forEach((key, col) => {
      const cell = sheet.getCell(i, col + 1);
      if (cell.value !== null && !['number', 'string'].includes(typeof cell.value))
        catalog.fail(
          'Row ' + i + ' contains a formula or unsupported cell. Paste values before uploading.'
        );
      if (extension === 'xlsx' && typeof cell.value === 'number') {
        if (
          ['itemid', 'barcode_id', 'hsncode'].includes(key) &&
          ((cell.numFmt && cell.numFmt !== 'General') ||
            !Number.isSafeInteger(cell.value) ||
            cell.value < 0 ||
            cell.value >= 1e15)
        )
          catalog.fail(
            'Store ' + key + ' in row ' + i + ' as text to preserve its displayed digits.'
          );
        if (cell.numFmt?.includes('%'))
          catalog.fail(
            'Row ' + i + ' uses a percentage format for ' + key + '. Enter a plain number instead.'
          );
      }
      row[key] = String(cell.value ?? '').trim();
    });
    if (extension === 'xlsx' && !Object.values(row).some(Boolean)) return;
    sourceRows.push(i);
    rows.push(row);
  });
  if (!rows.length) catalog.fail('Add at least one item row below the headers.');
  return { rows, priceOnly, sourceRows };
}
function context(req, validateOnly) {
  const s = platform.scope(req);
  return {
    branchId: s.branch_id,
    licenseId: s.license,
    user: req.user,
    userId: req.user._id,
    userName: req.user.username,
    branchName: req.tenantContext?.branchName,
    validateOnly,
  };
}
async function validate(req, rows, rowNumbers) {
  const result = await new ItemService().importItems(rows, {
    ...context(req, true),
    includeImportPreview: true,
  });
  if (!result.status)
    catalog.fail(
      [
        result.message,
        ...(result.data || [])
          .slice(0, 12)
          .map((e) => 'Row ' + (rowNumbers?.[e.row - 2] ?? e.row) + ' · ' + e.status),
      ].join('\n')
    );
  return result.data;
}
async function collections() {
  const db = await Base.getDb(),
    reviews = db.collection('assist_file_reviews');
  await reviews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await reviews.createIndex({ session: 1, kind: 1, state: 1, expires: 1 });
  return { db, reviews };
}
// Invoice photos are read on the device. Never accept stock or supplier
// balances from OCR. Receiving remains a separate, authorised operation.
function invoiceRows(products) {
  if (!Array.isArray(products) || !products.length || products.length > 100)
    catalog.fail('Review between 1 and 100 invoice products at a time.');
  return products.map((product, i) => {
    const field = (name, optional = false) => {
      const value = product?.[name];
      if (
        typeof value !== 'string' ||
        (!optional && !value.trim()) ||
        value.length > 120 ||
        value.split('').some((char) => char.charCodeAt(0) < 32)
      )
        catalog.fail('Check ' + name + ' on product ' + (i + 1) + '.');
      return value.trim();
    };
    const amount = (name) => {
      const value = field(name);
      if (!/^\d{1,9}(?:\.\d{1,4})?$/.test(value))
        catalog.fail('Check ' + name + ' on product ' + (i + 1) + '.');
      return value;
    };
    return {
      name: field('name'),
      itemid: field('itemid'),
      category_name: field('category_name'),
      supplier_name: field('supplier_name', true),
      unit: field('unit'),
      tax: amount('tax'),
      tax_type: field('tax_type'),
      mrp_price: amount('mrp_price'),
      company_price: amount('company_price'),
      selling_price: amount('selling_price'),
      discount_amount: '0',
      discount_percentage: '0',
      available_quantity: '0',
      sort_order: '1',
      barcode_id: '',
      hsncode: '',
      hsndescription: '',
      tax_name: '',
    };
  });
}
async function preview(req, res) {
  if (!req.assistAccess.cloud) catalog.fail('Attachments require Cloud.', 403);
  const { extension, data, target } = req.body || {};
  const invoice = extension === 'invoice';
  const buffer = invoice ? null : bytes(data);
  if (extension === 'pdf') {
    try {
      const doc = await require('./knowledge-document.service').extract({
        mimetype: 'application/pdf',
        buffer,
      });
      return res.json({
        type: 'success',
        data: {
          answer:
            doc.pages +
            (doc.pages === 1 ? ' page' : ' pages') +
            ' · Text preview\n' +
            doc.content.slice(0, 12000),
        },
      });
    } catch {
      catalog.fail('The PDF could not be read. Use a text PDF without password protection.');
    }
  }
  catalog.right(req, 'item', 'read');
  const { db, reviews } = await collections();
  let review, answer, changes, priceRows;
  if (invoice || extension === 'csv' || extension === 'xlsx') {
    let sheet;
    if (invoice) {
      await catalog.authorize(req, 'file');
      sheet = { rows: invoiceRows(req.body.products) };
    } else
      try {
        sheet = await workbookRows(buffer, extension);
      } catch (e) {
        if (e.statusCode) throw e;
        catalog.fail('The spreadsheet could not be read. Choose CSV or XLSX.');
      }
    let { rowNumbers } = req.body;
    if (
      rowNumbers !== undefined &&
      (extension !== 'csv' ||
        !Array.isArray(rowNumbers) ||
        rowNumbers.length !== sheet.rows.length ||
        rowNumbers.some(
          (n, i) =>
            !Number.isInteger(n) || n < 2 || n > 1048576 || (i > 0 && n <= rowNumbers[i - 1])
        ))
    )
      catalog.fail('Invalid worksheet row numbers.');
    if (extension === 'xlsx') rowNumbers = sheet.sourceRows;
    if (sheet.priceOnly) {
      const changes = await prices.preview(req, db, sheet.rows, rowNumbers);
      priceRows = changes.map(({ name, sku, before, after }, i) => ({
        row: rowNumbers?.[i] ?? i + 2,
        name,
        sku,
        before,
        after,
      }));
      review = { kind: 'prices', changes, ...(rowNumbers ? { rowNumbers } : {}) };
      answer = [
        'Review ' +
          changes.length +
          (changes.length === 1 ? ' selling price' : ' selling prices') +
          ' at this outlet.',
        ...changes.map((c) => c.sku + ' · ' + c.name + ' · ' + c.before + ' → ' + c.after),
      ].join('\n');
    } else {
      const rows = sheet.rows;
      if (invoice) rowNumbers = rows.map((_, index) => index + 1);
      const seen = new Map();
      for (const [index, item] of rows.entries()) {
        if (!item.itemid) continue;
        const number = rowNumbers?.[index] ?? index + 2;
        if (seen.has(item.itemid))
          catalog.fail(
            'Rows ' +
              seen.get(item.itemid) +
              ' and ' +
              number +
              ' repeat SKU ' +
              item.itemid +
              '. Keep one row per SKU.'
          );
        seen.set(item.itemid, number);
      }
      const { changes: previewRows, ...counts } = await validate(req, rows, rowNumbers);
      changes = previewRows.map((item) => ({
        ...item,
        row: rowNumbers?.[item.row - 2] ?? item.row,
      }));
      if (invoice && (counts.update || counts.create !== rows.length))
        catalog.fail(
          'Already in this outlet: ' +
            previewRows
              .filter((r) => r.action === 'update')
              .map((r) => r.sku)
              .join(', ') +
            '. Remove existing products before importing. Use Receiving to add stock.'
        );
      review = { kind: 'import', rows, counts, changes, ...(invoice ? { invoice: true } : {}) };
      answer = invoice
        ? 'Create ' +
          counts.create +
          (counts.create === 1 ? ' new product' : ' new products') +
          ' at zero stock? Record the delivery separately in Receiving.'
        : 'Validated ' +
          rows.length +
          ' rows. Create ' +
          counts.create +
          (counts.create === 1 ? ' item and update ' : ' items and update ') +
          counts.update +
          (counts.update === 1 ? ' existing item.' : ' existing items.') +
          ' Import applies prices and stock quantities at this outlet.';
    }
  } else if (extension === 'png') {
    await catalog.authorize(req, 'file');
    if (typeof target !== 'string' || !target.trim() || target.length > 200)
      catalog.fail('Enter the exact item name or SKU.');
    if (
      buffer.length < 33 ||
      !buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      buffer.readUInt32BE(16) * buffer.readUInt32BE(20) > 1600000
    )
      catalog.fail('Choose a smaller PNG or JPEG photo.');
    const matches = await db
      .collection('items')
      .find(
        {
          ...catalog.outlet(req),
          ...activeCatalog(),
          $or: [{ name: target.trim() }, { itemid: target.trim() }],
        },
        { projection: { name: 1, itemid: 1 } }
      )
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (matches.length !== 1)
      catalog.fail('Choose an exact item name or unique SKU in this outlet.');
    let normalized;
    try {
      const { PNG } = require('pngjs');
      normalized = PNG.sync.write(PNG.sync.read(buffer, { checkCRC: true }));
    } catch {
      catalog.fail('The photo could not be decoded. Select a valid image.');
    }
    review = {
      kind: 'photo',
      item: matches[0]._id,
      name: matches[0].name,
      itemSku: matches[0].itemid,
      data: normalized.toString('base64'),
    };
    answer =
      'Add this gallery photo to ' +
      matches[0].name +
      ' (SKU ' +
      matches[0].itemid +
      ')? Its current cover stays selected.';
  } else catalog.fail('Choose a supported file type.');
  const result = await reviews.insertOne({
    ...review,
    session: access.session(req),
    state: 'pending',
    expires: new Date(Date.now() + 600000),
  });
  return res.json({
    type: 'success',
    data: {
      answer,
      kind: review.kind,
      review: String(result.insertedId),
      ...(changes && { changes }),
      ...(priceRows && { priceRows }),
    },
  });
}
function unfinished(req) {
  return {
    session: access.session(req),
    kind: 'import',
    expires: { $gt: new Date() },
    'changes.0': { $exists: true },
    $or: [
      { state: { $in: ['interrupted', 'applied'] } },
      { state: 'executing', leaseUntil: { $type: 'date' } },
    ],
  };
}

async function recoverySummary(req) {
  if (!req.assistAccess?.cloud || req.assistAccess.mode === 'read') return {};
  const reviews = (await Base.getDb()).collection('assist_file_reviews');
  const rows = await reviews
    .find(unfinished(req), {
      projection: {
        _id: 1,
        expires: 1,
        state: 1,
        invoice: 1,
        'counts.create': 1,
        'counts.update': 1,
        changes: { $slice: 1 },
      },
    })
    .sort({ expires: -1 })
    .limit(10)
    .toArray();
  if (!rows.length) return {};
  try {
    await catalog.authorize(req, 'file');
  } catch (error) {
    if (error.statusCode === 403) return {};
    throw error;
  }
  return {
    recoverableImports: rows.map((r) => ({
      review: String(r._id),
      invoice: !!r.invoice,
      expires: r.expires,
      count: r.counts.create + r.counts.update,
      name: r.changes[0].name,
      audit: r.state === 'applied',
    })),
  };
}

async function recover(req, res) {
  await catalog.authorize(req, 'file');
  if (!ObjectId.isValid(req.params.id)) catalog.fail('Invalid review.');
  const reviews = (await Base.getDb()).collection('assist_file_reviews');
  const row = await reviews.findOne(
    { ...unfinished(req), _id: new ObjectId(req.params.id) },
    { projection: { invoice: 1, changes: 1, state: 1, leaseUntil: 1 } }
  );
  if (!row) catalog.fail('Review unavailable or expired. Check Items before importing again.', 409);
  if (row.state === 'executing' && row.leaseUntil > new Date())
    catalog.fail('This import may still be running. Check again in a minute.', 409);
  const audit = row.state === 'applied';
  res.set('Cache-Control', 'no-store');
  return res.json({
    type: 'success',
    data: {
      kind: 'import',
      review: String(row._id),
      invoice: !!row.invoice,
      changes: row.changes,
      recovery: audit ? 'audit' : 'rows',
      answer: audit
        ? 'Products were saved. Finish the audit without importing them again.'
        : 'Review the original changes. Resume to verify saved rows and finish the import.',
    },
  });
}

async function confirm(req, res) {
  const preferences = await catalog.authorize(req, 'file');
  const verifyAccess = require('./ai-assist-verified-read').beforeWrite(req, preferences);
  const { db, reviews } = await collections();
  if (!ObjectId.isValid(req.params.id)) catalog.fail('Invalid review.');
  const filter = {
    _id: new ObjectId(req.params.id),
    session: access.session(req),
    expires: { $gt: new Date() },
  };
  const row = await reviews.findOne(filter);
  if (!row) catalog.fail('Review expired. Select the file again.');
  if (!['prices', 'import', 'photo'].includes(row.kind)) catalog.fail('Unsupported file review.');
  const staleReview = (message) =>
    res.status(400).json({
      type: 'error',
      code: row.kind === 'import' ? 'stale_catalog_review' : 'stale_price_review',
      // An earlier attempt may have stored a financial limit under a prior grant.
      message:
        row.kind === 'prices' && !catalog.canReadCost(req)
          ? 'No prices were updated. Review the file again against the current catalog.'
          : message,
    });
  if (row.state === 'stale' || row.state === 'done') await verifyAccess();
  if (row.state === 'stale') return staleReview(row.answer);
  if (row.state === 'done') return res.json({ type: 'success', data: { answer: row.answer } });
  if (row.kind === 'prices' || row.kind === 'import') {
    // On a standalone database the catalogue cannot roll back. Persist
    // the receipt before auditing so a retry only finishes the audit.
    async function finishImport(applied) {
      const key = { _id: row._id, session: filter.session, kind: 'import' };
      try {
        await platform.auditFileImport(req, row._id);
        const saved = await reviews.updateOne(
          { ...key, state: 'applied' },
          { $set: { state: 'done' }, $unset: { changes: '' } }
        );
        if (!saved.modifiedCount && !(await reviews.findOne({ ...key, state: 'done' })))
          catalog.fail('Check the imported products in Items.', 409);
      } catch (error) {
        if (error.statusCode) throw error;
        return { state: 'audit_pending' };
      }
      return { state: 'done', answer: applied.answer };
    }
    // Do not send an HTTP response from a callback that the driver can retry.
    const execute = (applyImport) =>
      prices.withPriceTransaction(db, async (options) => {
        // Import validation and transaction retries can outlive the original grants.
        await verifyAccess();
        const standalone = applyImport && !options.session;
        const journal = standalone ? await claimImport(reviews, filter) : null;
        const claim = standalone
          ? journal
          : await reviews.updateOne(
              { ...filter, state: 'pending', expires: { $gt: new Date() } },
              { $set: { state: 'executing' } },
              options
            );
        if (standalone ? !journal : !claim.modifiedCount) {
          const prior = await reviews.findOne(filter, options);
          if (['done', 'stale'].includes(prior?.state)) return prior;
          if (applyImport && prior?.state === 'applied') return prior;
          catalog.fail('This review is already being processed. Check the item list.', 409);
        }
        const claimed = journal?.owner || {
          _id: row._id,
          session: filter.session,
          state: 'executing',
        };
        let answer;
        if (applyImport) {
          let imported;
          try {
            imported = await applyImport(options.session, journal);
          } catch (error) {
            if (!journal) throw error;
            // If this update also fails, the next attempt can reclaim the expired
            // lease. A new owner must never be reset by the previous process.
            await reviews
              .updateOne(claimed, {
                $set: { state: 'interrupted' },
                $unset: { run: '', leaseUntil: '' },
              })
              .catch(() => {});
            return { state: 'interrupted' };
          }
          if (imported.code === 'stale_catalog_review' || (journal && !imported.status)) {
            if (journal?.writes.length) {
              imported.message =
                'The catalog changed after this import started. Check saved items before reviewing the remaining rows.';
            }
            await reviews.updateOne(
              claimed,
              { $set: { state: 'stale', answer: imported.message } },
              options
            );
            return { state: 'stale', answer: imported.message };
          }
          if (!imported.status) catalog.fail(imported.message);
          if (imported.data?.length !== row.rows.length)
            catalog.fail(
              'Could not verify all imported products. Check Items before retrying.',
              409
            );
          answer = imported.message || 'Import complete.';
        } else {
          try {
            await prices.recheck(req, db, row.changes, row.rowNumbers, options);
          } catch (error) {
            if (error.statusCode === 400) {
              const answer =
                error.message +
                '\nNo prices were updated. Review the file again against the current catalog.';
              await reviews.updateOne(claimed, { $set: { state: 'stale', answer } }, options);
              return { state: 'stale', answer };
            }
            if (!options.session) await reviews.updateOne(claimed, { $set: { state: 'pending' } });
            throw error;
          }
          answer = await prices.apply(req, db, row.changes, false, options.session);
        }
        const state = applyImport && !options.session ? 'applied' : 'done';
        const saved = await reviews.updateOne(
          claimed,
          {
            $set: { state, answer },
            $unset: {
              ...(state === 'done' && applyImport ? { changes: '' } : {}),
              rows: '',
              writes: '',
              history: '',
              run: '',
              leaseUntil: '',
            },
          },
          options
        );
        if (!saved.modifiedCount) catalog.fail('Unable to verify this approval. Check Items.', 409);
        if (state === 'applied') return { state, answer };
        await platform.audit(
          req,
          'assist_file_applied',
          { kind: row.kind, review: req.params.id },
          options.session
        );
        return { state: 'done', answer };
      });
    let result =
      row.kind === 'import'
        ? await new ItemService().withReviewedImport(
            row.rows,
            {
              ...context(req, false),
              expectedCatalog: row.counts.fingerprint,
            },
            execute
          )
        : await execute();
    if (result.state === 'applied') result = await finishImport(result);
    if (result.state === 'interrupted')
      return res.status(503).json({
        type: 'error',
        code: 'import_interrupted',
        message:
          'Import interrupted. Resume this approval to check saved rows and finish the remaining products.',
      });
    if (result.state === 'audit_pending')
      return res.status(503).json({
        type: 'error',
        code: 'import_audit_pending',
        message: 'Products were saved. Finish the audit without importing them again.',
      });
    if (result.state === 'stale') return staleReview(result.answer);
    return res.json({ type: 'success', data: { answer: result.answer } });
  }
  await verifyAccess();
  if (
    !(
      await reviews.updateOne(
        { ...filter, state: 'pending', expires: { $gt: new Date() } },
        { $set: { state: 'executing' } }
      )
    ).modifiedCount
  )
    catalog.fail('This review was already submitted. Check the item list.');
  await require('./reviewed-item-changes').appendPhoto(req, row);
  const answer = 'Photo added to ' + row.name + '.';
  await reviews.updateOne(filter, {
    $set: { state: 'done', answer },
    $unset: { rows: '', data: '' },
  });
  await platform.audit(req, 'assist_file_applied', { kind: row.kind, review: req.params.id });
  return res.json({ type: 'success', data: { answer } });
}
module.exports = { preview, confirm, recover, recoverySummary };
