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
    sheet.rowCount > 501 ||
    sheet.columnCount > fields.length
  )
    catalog.fail('Use one worksheet with headers and up to 500 item rows.');
  const headers = sheet
    .getRow(1)
    .values.slice(1)
    .map((h) =>
      String(h)
        .replace(/^\uFEFF/, '')
        .trim()
        .toLowerCase()
    );
  const priceOnly =
    headers.length === 2 && headers.includes('itemid') && headers.includes('selling_price');
  if (!priceOnly && (fields.some((f) => !headers.includes(f)) || headers.length !== fields.length))
    catalog.fail(
      'Use itemid and selling_price for a price update, or the 18-column Items template for a catalog import.'
    );
  const rows = [];
  for (let i = 2; i <= sheet.rowCount; i++) {
    const row = {};
    headers.forEach((key, col) => {
      const cell = sheet.getCell(i, col + 1);
      if (cell.value !== null && !['number', 'string'].includes(typeof cell.value))
        catalog.fail(
          'Row ' + i + ' contains a formula or unsupported cell. Paste values before uploading.'
        );
      row[key] = String(cell.value ?? '').trim();
    });
    rows.push(row);
  }
  return { rows, priceOnly };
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
  const result = await new ItemService().importItems(rows, context(req, true));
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
  return { db, reviews };
}
async function preview(req, res) {
  if (!req.assistAccess.cloud) catalog.fail('Attachments require Cloud.', 403);
  const { extension, data, target } = req.body || {};
  const buffer = bytes(data);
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
  let review, answer;
  if (extension === 'csv' || extension === 'xlsx') {
    let sheet;
    try {
      sheet = await workbookRows(buffer, extension);
    } catch (e) {
      if (e.statusCode) throw e;
      catalog.fail('The spreadsheet could not be read. Choose CSV or XLSX.');
    }
    const { rowNumbers } = req.body;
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
    if (sheet.priceOnly) {
      const changes = await prices.preview(req, db, sheet.rows, rowNumbers);
      review = { kind: 'prices', changes, ...(rowNumbers ? { rowNumbers } : {}) };
      answer = [
        'Review ' + changes.length + ' selling prices at this outlet.',
        ...changes.map((c) => c.sku + ' · ' + c.name + ' · ' + c.before + ' → ' + c.after),
      ].join('\n');
    } else {
      const rows = sheet.rows,
        counts = await validate(req, rows, rowNumbers);
      review = { kind: 'import', rows, counts };
      answer =
        'Validated ' +
        rows.length +
        ' rows. Create ' +
        counts.create +
        ' items and update ' +
        counts.update +
        ' existing items. Import applies prices and stock quantities at this outlet.';
    }
  } else if (extension === 'png') {
    await catalog.authorize(req, 'photo');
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
    data: { answer, kind: review.kind, review: String(result.insertedId) },
  });
}
async function confirm(req, res) {
  await catalog.authorize(req, 'file');
  const { db, reviews } = await collections();
  if (!ObjectId.isValid(req.params.id)) catalog.fail('Invalid review.');
  const filter = {
    _id: new ObjectId(req.params.id),
    session: access.session(req),
    expires: { $gt: new Date() },
  };
  const row = await reviews.findOne(filter);
  if (!row) catalog.fail('Review expired. Select the file again.');
  const stalePriceReview = (message) =>
    res.status(400).json({ type: 'error', code: 'stale_price_review', message });
  if (row.state === 'stale') return stalePriceReview(row.answer);
  if (row.state === 'done') return res.json({ type: 'success', data: { answer: row.answer } });
  if (
    !(await reviews.updateOne({ ...filter, state: 'pending' }, { $set: { state: 'executing' } }))
      .modifiedCount
  )
    catalog.fail('This review was already submitted. Check the item list.');
  let answer;
  if (row.kind === 'prices') {
    try {
      await prices.recheck(req, db, row.changes, row.rowNumbers);
    } catch (error) {
      // Only the read-only recheck has run, so a temporary database failure can be retried.
      const claimed = { ...filter, state: 'executing' };
      if (error.statusCode === 400) {
        const answer =
          error.message +
          '\nNo prices were updated. Review the file again against the current catalog.';
        await reviews.updateOne(claimed, { $set: { state: 'stale', answer } });
        return stalePriceReview(answer);
      }
      await reviews.updateOne(claimed, { $set: { state: 'pending' } });
      throw error;
    }
    answer = await prices.apply(req, db, row.changes);
  } else if (row.kind === 'import') {
    const result = await new ItemService().importItems(row.rows, {
      ...context(req, false),
      expectedCatalog: row.counts.fingerprint,
    });
    if (result.status !== true) catalog.fail(result.message);
    answer = result.message || 'Import complete.';
  } else {
    const match = { ...catalog.outlet(req), ...activeCatalog(), _id: row.item, name: row.name };
    if (Object.hasOwn(row, 'itemSku')) match.itemid = row.itemSku;
    if (!(await db.collection('items').findOne(match, { projection: { _id: 1 } })))
      catalog.fail('The item changed or is no longer available. Review the photo again.');
    const result = await new ItemService().uploadItemImages([
      {
        name: 'photo.png',
        data: row.data,
        size: Buffer.byteLength(row.data, 'base64'),
        cover: 'no',
      },
    ]);
    if (!result.status) catalog.fail(result.message);
    const update = await db
      .collection('items')
      .updateOne(match, {
        $push: { multi_image: result.data[0] },
        $set: {
          updated_date: new Date(),
          updated_by: req.user.username,
          updated_by_id: req.user._id,
        },
      });
    if (!update.matchedCount) catalog.fail('The item changed during upload. Check its gallery.');
    answer = 'Photo added to ' + row.name + '.';
  }
  await reviews.updateOne(filter, {
    $set: { state: 'done', answer },
    $unset: { rows: '', data: '' },
  });
  await platform.audit(req, 'assist_file_applied', { kind: row.kind, review: req.params.id });
  return res.json({ type: 'success', data: { answer } });
}
module.exports = { preview, confirm };
