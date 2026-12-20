'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { formats } = require('../src/helpers/receipt-design');
const { edit } = require('../src/services/receipt-layout');

test('receipt editor scopes edits and preserves Classic layouts across competing saves', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('layouts');
  const branches = db.collection('branches');
  const scope = { branchId: new ObjectId(), licenseId: new ObjectId() };
  const other = { _id: new ObjectId(), license: scope.licenseId, branch_name: 'Other' };
  await branches.insertMany([
    { _id: scope.branchId, license: scope.licenseId, branch_name: 'Test', country: 'US', unrelated: true },
    other,
  ]);
  const first = (await edit(db, scope, null)).data;
  assert.equal(first.autoPrint, false);
  const option = { revision: first.revision, autoPrintOnly: true };
  for (const autoPrint of [undefined, 'false', 'true', null, 1, {}])
    assert.equal((await edit(db, scope, { ...option, autoPrint })).status, 400);
  const enabled = (await edit(db, scope, { ...option, autoPrint: true })).data;
  assert.equal(enabled.autoPrint, true);
  assert.equal(enabled.presentation.receipt_designs, undefined);
  assert.equal(enabled.presentation.print_type, undefined);
  assert.equal((await edit(db, scope, { ...option, autoPrint: false })).status, 409);
  const { data } = await edit(db, scope, { ...option, revision: enabled.revision, autoPrint: false });
  assert.equal(data.autoPrint, false);
  assert.equal(data.presentation.unrelated, undefined);
  assert.equal((await edit(db, { ...scope, licenseId: new ObjectId() }, null)).status, 403);
  const layouts = {};
  const sizes = {};
  for (const format of Object.keys(formats)) {
    layouts[format] = {
      fontSize: 12,
      blocks: ['store', 'transaction', 'items', 'totals'].map(type => ({ id: type, type })),
    };
    sizes[format] = 12;
  }
  const input = {
    revision: data.revision, paper: '80', sizes, heading: 'Test',
    initial: { version: 1, defaultFormat: '80', layouts },
  };
  assert.equal((await edit(db, scope, { ...input, paper: 'other' })).status, 400);
  assert.equal((await edit(db, scope, { ...input, sizes: { ...sizes, a5: 200 } })).status, 400);
  assert.equal((await edit(db, { ...scope, branchId: other._id }, input)).status, 409);
  const results = await Promise.all(['A', 'B'].map(heading => edit(db, scope, { ...input, heading })));
  assert.equal(results.filter(r => r.status === 409).length, 1);
  const winner = results.find(r => r.data).data;
  assert.equal(winner.presentation.printall, false);
  assert.equal(winner.revision, (await edit(db, scope, null)).data.revision);
  const legacy = winner.presentation.receipt_designs;
  delete legacy.layouts.a5;
  delete legacy.layouts['112'];
  legacy.layouts.a4.blocks[0].extra = 'preserve';
  await branches.updateOne({ _id: scope.branchId }, { $set: { receipt_designs: legacy } });
  const fresh = (await edit(db, scope, null)).data;
  const saved = await edit(db, scope, { ...input, revision: fresh.revision, paper: 'a5',
    sizes: { ...sizes, a5: 16 }, initial: { invalid: true } });
  assert.equal(saved.data.presentation.print_type, 'a4');
  const row = await branches.findOne({ _id: scope.branchId });
  assert.equal(row.receipt_designs.layouts.a5.fontSize, 16);
  assert.deepEqual(row.receipt_designs.layouts.a4, legacy.layouts.a4);
  assert.deepEqual(row.receipt_designs.layouts.a5.blocks, legacy.layouts.a4.blocks);
  assert.equal(row.unrelated, true);
  assert.ok(row.updated_date instanceof Date);
  const original = row.receipt_designs.layouts.a5.blocks;
  Object.assign(original[0], { nameText: 'Custom', fssaiText: 'retained' });
  original.push({ id: 'kitchen', type: 'field', field: 'table' });
  original.push({ id: 'link', type: 'qr', text: 'Test branch', width: 35 });
  await branches.updateOne({ _id: scope.branchId }, { $set: { receipt_designs: row.receipt_designs } });
  const revision = (await edit(db, scope, null)).data.revision;
  const plan = original.map(({ id, type, field }) => ({ id, type, field }));
  const write = a5 => edit(db, scope, { ...input, revision, blocks: { a5 } });
  for (const patch of [{ showBranding: 'false' }, { brandingText: 'x'.repeat(201) }]) {
    assert.equal((await edit(db, scope, { ...input, revision, ...patch })).status, 400);
  }
  for (const invalid of [
    plan.map(b => b.type === 'store' ? { ...b, showName: 1 } : b),
    plan.map(b => b.type === 'store' ? { ...b, fssaiText: 'Test' } : b),
    plan.map(b => b.type === 'items' ? { ...b, hsn: true } : b),
    plan.map(b => b.type === 'transaction' ? { ...b, dateFormat: 'invalid' } : b),
    plan.map(b => b.type === 'totals' ? { ...b, taxDisplay: 'invalid' } : b),
    plan.map(b => b.type === 'qr' ? { ...b, reset: true } : b),
    plan.map(b => b.type === 'store' ? { ...b, reset: 'true' } : b),
    plan.filter(b => b.type !== 'items'), plan.filter(b => b.id !== 'kitchen'),
    [...plan].reverse(), [...plan, plan[0]],
    [...plan, { id: 'duplicate', type: 'store' }],
    [...plan, { id: 'table2', type: 'field', field: 'table' }],
    [...plan, { id: 'unknown', type: 'field', field: 'missing' }],
    [...plan, { id: 'payload', type: 'qr', text: 'other' }],
    [...plan, { id: 'payload', type: 'qr', qrContent: 'abc', contentLength: 8 }],
    [...plan, { id: 'payload', type: 'qr', qrContent: ' ', contentLength: 1 }],
    [...plan, { id: 'banner', type: 'image', src: 'data:image/png;base64,ZmFrZQ==' }],
    [...plan, { id: 'banner', type: 'image', src: 'https://example.invalid/file.png' }],
    [...plan, { id: 'note', type: 'text', text: 'x'.repeat(1001) }],
    [...plan, { id: 'line', type: 'divider', thickness: 9 }],
    [...plan, { id: 'note', type: 'text', bold: 'true' }],
    [...plan, ...Array.from({ length: 35 }, (_, i) => ({ id: 'note' + i, type: 'text' }))],
  ]) assert.equal((await write(invalid)).status, 400);
  assert.equal((await edit(db, scope, null)).data.revision, revision);
  const valid = plan.map(block => block.type === 'qr' ? { ...block, text: 'ignore', width: 55 } : block);
  valid[0].reset = true;
  valid.push({ id: 'note', type: 'text', text: 'hello', fontSize: 18, bold: true });
  const result = await write(valid);
  const updated = result.data.presentation.receipt_designs.layouts.a5.blocks;
  assert.equal(updated.find(b => b.id === 'link').text, 'Test branch');
  assert.equal(updated.find(b => b.id === 'link').width, 55);
  assert.equal(updated[0].extra, 'preserve');
  assert.equal(updated[0].nameText, undefined);
  assert.equal(updated[0].fssaiText, 'retained');
  assert.deepEqual(updated.find(b => b.id === 'kitchen'), original.find(b => b.id === 'kitchen'));
  assert.deepEqual(updated.at(-1),valid.at(-1));
  assert.equal((await write(valid)).status, 409);
  const text = 'தமிழ் / café';
  const pixels = await require('qrcode').toDataURL(text, { width: 384, margin: 4, errorCorrectionLevel: 'M' });
  const replacement = [...valid, { id: 'picture', type: 'image', src: pixels, width: 50 }];
  const changed = replacement.find(b => b.id === 'link');
  Object.assign(changed, { qrContent: text, contentLength: text.length, src: 'ignored' });
  const media = await edit(db, scope, {
    ...input, revision: result.data.revision, blocks: { a5: replacement },
  });
  const stored = media.data.presentation.receipt_designs.layouts.a5.blocks;
  assert.equal(stored.find(b => b.id === 'link').text, text);
  assert.ok(stored.find(b => b.id === 'link').src === pixels);
  assert.ok(stored.find(b => b.id === 'picture').src === pixels);
  const removed = await edit(db, scope, {
    ...input, revision: media.data.revision, blocks: { a5: valid.filter(b => b.id !== 'link') },
  });
  assert.equal(removed.data.presentation.receipt_designs.layouts.a5.blocks.some(b => ['qr', 'image'].includes(b.type)), false);
  const policy = { source: 'custom', order: 'sequential', quotes: ['Good morning', 'தமிழ்'], showQr: false };
  const savePolicy = quoteFooter => edit(db, scope, { ...input, revision: removed.data.revision, quoteFooter });
  for (const invalid of [
    null, [], { ...policy, source: 'unknown' }, { ...policy, order: 'unknown' },
    { ...policy, quotes: ['  '] }, { ...policy, quotes: ['x'.repeat(601)] },
    { ...policy, quotes: Array(201).fill('x') }, { ...policy, showQr: 'true' },
    { ...policy, qrSizeMm: 10 },
  ]) assert.equal((await savePolicy(invalid)).status, 400);
  const savedPolicy = await savePolicy({ ...policy, unexpected: 'ignored' });
  assert.deepEqual(savedPolicy.data.presentation.receipt_designs.quoteFooter, policy);
  assert.equal((await savePolicy({ ...policy, source: 'none' })).status, 409);
  const changedHeading = await edit(db, scope, { ...input, revision: savedPolicy.data.revision, heading: 'New' });
  assert.deepEqual(changedHeading.data.presentation.receipt_designs.quoteFooter, policy);
  const tamil = { ...policy, source: 'thirukkural', showQr: true, qrSizeMm: 26 };
  const next = await edit(db, scope, { ...input, revision: changedHeading.data.revision, quoteFooter: tamil });
  assert.deepEqual(next.data.presentation.receipt_designs.quoteFooter, tamil);
  const select = require('../src/helpers/receipt-quote').select;
  assert.equal(select(tamil, 'S-001').qr, next.data.sampleQuoteQr);
  const off = await edit(db, scope, { ...input, revision: next.data.revision, quoteFooter: { ...tamil, source: 'none' } });
  assert.deepEqual(off.data.presentation.receipt_designs.quoteFooter.quotes, policy.quotes);
  assert.equal(select(off.data.presentation.receipt_designs.quoteFooter, 'S-002'), null);
  await branches.updateOne({ _id: scope.branchId }, { $set: { printall: 'true', bill_print_copies: 3 } });
  const legacyPrint = (await edit(db, scope, null)).data;
  assert.equal(legacyPrint.autoPrint, true);
  assert.equal((await edit(db, scope, { ...input, revision: off.data.revision })).status, 409);
  const combined = await edit(db, scope, { ...input, revision: legacyPrint.revision, autoPrint: false });
  assert.equal(combined.data.autoPrint, false);
  assert.equal((await branches.findOne({ _id: scope.branchId })).bill_print_copies, 3);
  const request = { revision: combined.data.revision, optionsOnly: true, foodLicence: '00123456789012' };
  assert.equal(combined.data.canEditFoodLicence, false);
  assert.equal((await edit(db, scope, request)).status, 403);
  const target = { _id: scope.branchId };
  await branches.updateOne(target, { $set: { country: 'IN', branch_fssai_number: '11111111111111' } });
  const start = (await edit(db, scope, null)).data;
  assert.equal(start.canEditFoodLicence, true);
  request.revision = start.revision;
  for (const foodLicence of [true, {}, 'x'.repeat(21), 'a\nb', '<tag>'])
    assert.equal((await edit(db, scope, { ...request, foodLicence })).status, 400);
  const renewed = (await edit(db, scope, request)).data;
  assert.equal(renewed.presentation.branch_fssai_number, request.foodLicence);
  assert.deepEqual(renewed.presentation.receipt_designs, start.presentation.receipt_designs);
  assert.equal((await edit(db, scope, request)).status, 409);
  const cleared = await edit(db, scope, { ...request, revision: renewed.revision, foodLicence: '' });
  assert.equal(cleared.data.canEditFoodLicence, false);
  assert.equal((await edit(db, scope, { ...request, revision: cleared.data.revision })).status, 403);
  await branches.updateOne(target, { $set: { table_options: true } });
  assert.equal((await edit(db, scope, null)).status, 403);
  assert.deepEqual(await branches.findOne({ _id: other._id }), other);
});
