'use strict';
const { ObjectId } = require('mongodb');
const sharp = require('sharp');
const PDFDocument = require('pdfkit');
const media = require('../../../src/middleware/media');
const documents = require('../../../src/services/purchase-documents');
const store = require('../../../src/utils/image-store');
const license = new ObjectId();
const branch_id = new ObjectId();
const purchase = new ObjectId();
const response = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn(),
  set: jest.fn().mockReturnThis(),
  sendStatus: jest.fn(),
  attachment: jest.fn().mockReturnThis(),
  type: jest.fn().mockReturnThis(),
  send: jest.fn(),
});
function context() {
  const tables = {};
  return {
    user: { license, branch_id, usertype: 'owner' },
    body: {},
    params: { id: String(purchase) },
    db: {
      collection(name) {
        return (tables[name] ||= {
          findOne: jest.fn(),
          updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
          insertOne: jest.fn(),
        });
      },
    },
  };
}
async function image() {
  const buffer = await sharp({ create: { width: 20, height: 15, channels: 3, background: 'blue' } })
    .png()
    .withMetadata()
    .toBuffer();
  return { originalname: 'fixture.png', mimetype: 'image/png', buffer };
}
afterEach(() => jest.restoreAllMocks());

test.each([
  ['branch', 'write', false],
  ['branch', 'write', true],
  ['receiving', 'read', true],
  ['receiving', 'write', false],
])('%s %s grant %s', (resource, action, allowed) => {
  const next = jest.fn();
  const res = response();
  const user = { usertype: 'manager', access: { [resource]: { [action]: allowed } } };
  media.permission(resource, action)({ user }, res, next);
  expect(next).toHaveBeenCalledTimes(Number(allowed));
  if (!allowed) expect(res.status).toHaveBeenCalledWith(403);
});

test('logo is converted, scoped and confirmed for an authorized branch', async () => {
  const req = context();
  req.file = await image();
  req.db.collection('branches').findOne.mockResolvedValue({ _id: branch_id });
  const write = jest.spyOn(store, 'saveLocal').mockResolvedValue({});
  const next = jest.fn();
  await media.prepareLogo(req, response(), next);
  expect(next).toHaveBeenCalledWith();
  const [key, data] = write.mock.calls[0];
  expect(key.startsWith(String(license) + '/logos/')).toBe(true);
  expect(await sharp(data).metadata()).toMatchObject({ format: 'png', width: 20 });
  expect((await sharp(data).metadata()).exif).toBeUndefined();
  const assets = req.db.collection('branch_logo_assets');
  const url = store.urlFor(key);
  expect(assets.updateOne.mock.calls[0][0]).toEqual({ license, branch_id, url });
  req.body.setting_logo_value = url;
  const denied = response();
  await media.confirmLogo(req, denied, next);
  expect(denied.status).toHaveBeenCalledWith(403);
  assets.findOne.mockResolvedValue({ _id: new ObjectId() });
  await media.confirmLogo(req, response(), next);
  expect(assets.findOne.mock.calls[1][0]).toEqual({ license, branch_id, url });
  expect(next).toHaveBeenCalledTimes(2);
});

test.each(['receivings', 'purchase_orders'])(
  'private attachment lifecycle for %s',
  async (source) => {
    const req = context();
    req.file = await image();
    const collection = req.db.collection(source);
    collection.findOne.mockResolvedValue({ _id: purchase });
    const target = await documents.parent(req);
    const meta = await documents.save(req, target);
    expect(meta.privateDocument).toBe(true);
    expect(meta.url).toBeUndefined();
    const files = req.db.collection('purchase_documents');
    const doc = files.insertOne.mock.calls[0][0];
    expect(doc).toMatchObject({ license, branch_id, purchase, source });
    files.findOne.mockResolvedValue(doc);
    req.params.attId = meta.id;
    const res = response();
    await documents.download(req, res, jest.fn());
    expect(collection.findOne.mock.calls[1][0]).toEqual({
      license,
      branch_id,
      _id: purchase,
      'attachments.id': meta.id,
    });
    expect(files.findOne.mock.calls[0][0]).toEqual({
      license,
      branch_id,
      purchase,
      source,
      _id: doc._id,
    });
    expect(res.send).toHaveBeenCalledWith(doc.bytes);
    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({ 'Cache-Control': 'private, no-store' })
    );
    collection.findOne.mockResolvedValue(null);
    await documents.download(req, res, jest.fn());
    expect(res.sendStatus).toHaveBeenCalledWith(404);
    expect(files.findOne).toHaveBeenCalledTimes(1);
  }
);

test('two synthetic invoice pages produce a standalone PDF', async () => {
  const req = context();
  const pdf = new PDFDocument();
  const chunks = [];
  pdf.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve) => pdf.on('end', resolve));
  pdf.text('QA 1').addPage().text('QA 2').end();
  await done;
  req.file = {
    originalname: 'fixture.pdf',
    mimetype: 'application/pdf',
    buffer: Buffer.concat(chunks),
  };
  req.db.collection('receivings').findOne.mockResolvedValue({ _id: purchase });
  const meta = await documents.save(req, await documents.parent(req));
  expect(meta?.type).toBe('application/pdf');
  const data = req.db.collection('purchase_documents').insertOne.mock.calls[0][0].bytes;
  expect(data.toString('ascii', 0, 5)).toBe('%PDF-');
  expect(data.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(2);
}, 35000);
