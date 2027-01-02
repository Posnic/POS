'use strict';

// Called by the authenticated receipt endpoint after resolving the paired till.
async function enqueue(db, context, payload, jobId) {
  const jobs = db.collection('printjobs');
  const job = await jobs.findOneAndUpdate(
    { _id: jobId },
    {
      $setOnInsert: {
        branch_id: context.branchId,
        till_id: context.config.tillId || null,
        kind: 'bill',
        payload,
        label: 'AI Assist receipt',
        status: 'queued',
        attempts: 0,
        created_at: new Date(),
      },
    },
    { upsert: true, returnDocument: 'after', includeResultMetadata: false }
  );
  if (job.status === 'queued') {
    require('../helpers/print-pace').announceJob(context.branchId);
    require('../helpers/bill-notify').notifyBillRequested({
      branchId: context.branchId,
      count: 1,
    });
  }
  return job;
}
module.exports = { enqueue };
