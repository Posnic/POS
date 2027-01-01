'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { PassThrough } = require('node:stream');
const { context, fail } = require('../../utils/branch-access');
const { workbook, pdf } = require('./pack');

async function owner(req) {
  const { branchId, license } = await context(req);
  if (!req.user?._id) fail('Sign in again.', 403);
  return { branchId, license, userId: String(req.user._id) };
}

// Installation-local derived artifacts, never an authoritative business record.
// Each retry gets an independent generation so an interrupted writer cannot
// append to a new file or publish over it.
async function writePack(db, report, job) {
  const jobs = db.collection('tax_pack_jobs'),
    chunks = db.collection('tax_pack_parts');
  const stream = new PassThrough(),
    hash = createHash('sha256');
  const key = { _id: job._id, generation: job.generation };
  let parts = 0,
    bytes = 0;
  const write = async () => {
    let pending = [],
      size = 0;
    async function flush() {
      const data = Buffer.concat(pending);
      hash.update(data);
      bytes += size;
      await chunks.insertOne({
        generation: job.generation,
        part: parts++,
        data,
        expires: job.expires,
      });
      await jobs.updateOne(key, { $set: { bytes, updated: new Date() } });
      pending = [];
      size = 0;
    }
    for await (const chunk of stream) {
      pending.push(chunk);
      size += chunk.length;
      if (size >= 256 * 1024) await flush();
    }
    if (size) await flush();
  };
  try {
    await Promise.all([
      write(),
      Promise.resolve().then(() =>
        job.format === 'pdf' ? pdf(report, stream) : workbook(report, stream)
      ),
    ]);
    if (!bytes) throw new Error('Empty export');
    await jobs.updateOne(key, {
      $set: { state: 'ready', parts, bytes, sha256: hash.digest('hex'), updated: new Date() },
    });
  } catch {
    stream.destroy();
    await jobs.updateOne(key, { $set: { state: 'failed', updated: new Date() } });
  }
}

async function enqueue(req, report) {
  const { format, fingerprint } = req.body;
  if (!['xlsx', 'pdf'].includes(format) || fingerprint !== report.fingerprint)
    fail('Refresh the report before exporting.', 409);
  const scope = await owner(req);
  const jobs = req.db.collection('tax_pack_jobs'),
    chunks = req.db.collection('tax_pack_parts');
  await Promise.all([
    jobs.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    chunks.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    chunks.createIndex({ generation: 1, part: 1 }, { unique: true }),
  ]);
  const _id = createHash('sha256')
    .update(JSON.stringify([scope, format, fingerprint, report.review]))
    .digest('hex');
  const now = new Date();
  const job = {
    ...scope,
    _id,
    format,
    fingerprint,
    registrationWide: req.query.outlets === 'registration',
    reportScope: report.scope,
    generation: randomUUID(),
    state: 'preparing',
    updated: now,
    expires: new Date(+now + 86400000),
    cutoff: report.cutoff,
    totals: report.observedTotals,
    schemaVersion: report.schemaVersion,
  };
  const existing = await jobs.findOne({ _id, ...scope });
  let start = false;
  if (!existing) {
    try {
      await jobs.insertOne(job);
      start = true;
    } catch (e) {
      if (e.code !== 11000) throw e;
    }
  } else if (
    existing.expires <= now ||
    existing.state === 'failed' ||
    (existing.state === 'preparing' && now - existing.updated > 300000)
  ) {
    start =
      (
        await jobs.replaceOne(
          { _id, ...scope, generation: existing.generation, updated: existing.updated },
          job
        )
      ).modifiedCount === 1;
  }
  if (start) setImmediate(() => writePack(req.db, report, job).catch(() => {}));
  return { id: _id };
}

async function status(req) {
  const _id = req.query.job;
  if (typeof _id !== 'string' || !/^[a-f0-9]{64}$/.test(_id)) fail('Invalid export.');
  const job = await req.db
    .collection('tax_pack_jobs')
    .findOne({ _id, ...(await owner(req)), expires: { $gt: new Date() } });
  if (!job) fail('Export unavailable.', 404);
  const { scope } = await require('./scope').authorizedScope(req, job.registrationWide);
  if (JSON.stringify(scope) !== JSON.stringify(job.reportScope)) fail('Access changed.', 403);
  const { state, bytes, parts, sha256, format, fingerprint, cutoff, totals, schemaVersion } = job;
  if (req.query.part == null)
    return { state, bytes, parts, sha256, format, fingerprint, cutoff, totals, schemaVersion };
  const part = Number(req.query.part);
  if (state !== 'ready' || !Number.isSafeInteger(part) || part < 0 || part >= parts)
    fail('Part unavailable.', 404);
  const record = await req.db
    .collection('tax_pack_parts')
    .findOne({ generation: job.generation, part });
  if (!record) fail('Export expired.', 410);
  return {
    part,
    data: Buffer.from(Buffer.isBuffer(record.data) ? record.data : record.data.buffer).toString(
      'base64'
    ),
  };
}
module.exports = { enqueue, status, writePack };
