const mongoose = require('mongoose');
/* Registered through defineModel rather than mongoose.model, so the model
   resolves to the shop the request belongs to. */
const { defineModel } = require('../db/model-registry');

/*
 * A THING SOMEBODY WANTS PRINTED, AND WHICH MACHINE SHOULD PRINT IT.
 *
 * Owner: "there should be way to communicate the till via localhost or via
 * cloud. thats the whole point. make it happen. may be seperate collection for
 * print ? need solution that which till need to send for bill also there."
 *
 * WHY A COLLECTION AND NOT A FLAG ON THE SALE. The first version put
 * bill_requested_at on the sale itself, which works exactly as long as the
 * till and the sale live in the same database. On the shop's own Wi-Fi they
 * do. Pointed at the cloud they do not: the request is written to the cloud's
 * database and the till is looking at its own, so the paper never comes.
 *
 * A job carries everything the printer needs WITH IT. The till does not have
 * to own the sale, look it up, or wait for anything to sync down - it asks
 * "anything for me?", gets a document, and prints it. That one property is
 * what makes localhost and cloud the same code path instead of two.
 *
 * AND IT NAMES THE MACHINE. A shop with a counter till and a first-floor till
 * has two printers in two rooms; "print the bill" is not an instruction until
 * it says where. A job with no till named is for whoever gets to it first,
 * which is the right answer for the overwhelmingly common one-till shop.
 *
 * The claim is what stops two tills printing the same bill - see
 * claimPrintJobs, which moves a job to `printing` and hands it over in ONE
 * atomic update. A queue without that is a queue that duplicates under exactly
 * the conditions it exists for.
 */
const printJobSchema = new mongoose.Schema(
  {
    branch_id: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },

    /*
     * Which till should print this. Null means any till in the branch, which
     * is what a one-till shop wants and what an app that has never been told
     * about tills will send.
     */
    receipt_root: { type: mongoose.Schema.Types.ObjectId },
    receipt_copy: { type: Number },
    counter_id: { type: String, default: null },
    till_id: {
      type: String,
      trim: true,
      default: null,
    },

    /* 'bill' today. The kitchen ticket is the obvious second, and the reason
       this says `kind` rather than being called a bill queue. */
    kind: {
      type: String,
      enum: ['bill', 'kot', 'report'],
      default: 'bill',
      required: true,
    },

    /*
     * WHAT TO PRINT, carried rather than referenced.
     *
     * The whole reason the cloud case works. A reference would need the till
     * to hold the sale; a snapshot needs it to hold nothing at all.
     */
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },

    /* For a human reading a log or a support call: "table 4's bill". */
    label: {
      type: String,
      trim: true,
      default: '',
    },

    /*
     * needs_attention is the one that matters.
     *
     * A claim that expired while held does NOT go back to `queued`, because
     * "printed but never confirmed" and "never printed" look identical from
     * here - and retrying is how the same order reaches a kitchen twice. It
     * waits for a person to say which happened.
     *
     * `failed` is kept for rows written before that existed.
     */
    status: {
      type: String,
      /*
       * `shadow` is a row the queue wrote to WATCH, never to print. No till
       * claims it: claimPrintJobs matches `queued` only, and the till asks for
       * bills. It is a status of its own rather than a flag on `queued` so
       * that no future widening of that query can sweep a watching row into a
       * printer.
       */
      enum: ['shadow', 'queued', 'printing', 'needs_attention', 'done', 'failed'],
      default: 'queued',
      required: true,
      index: true,
    },

    /* Which till took it, so a job stuck in `printing` can be traced to a
       machine rather than to "the system". */
    claimed_by: { type: String, trim: true, default: '' },
    claimed_at: { type: Date, default: null },
    printed_at: { type: Date, default: null },

    /* A job that keeps failing must not be retried for ever - see
       reclaimStalePrintJobs. */
    attempts: { type: Number, default: 0 },
    last_error: { type: String, trim: true, default: '' },

    /* The sale this came from, when it came from one. Not required: a report
       has no sale, and the payload is what gets printed either way. */
    sale_id: { type: mongoose.Schema.Types.ObjectId, default: null },

    /*
     * WHAT THE TILL CALLS THIS EXACT TICKET.
     *
     * The name both sides now agree on - see src/kot-job-key.js. Without it a
     * row is "a print job for sale X" and the server cannot tell a second
     * ticket for an amended order from a duplicate of the first.
     *
     * Unique where present, so writing the same ticket twice is refused by the
     * database rather than by whoever remembered to check. Sparse because
     * every bill job ever queued has none, and partial so the index only
     * carries rows that have a key at all.
     */
    ticket_key: { type: String, trim: true, default: '' },

    created_at: { type: Date, default: Date.now, index: true },
  },
  { timestamps: false, strict: true }
);

/* The query the till makes every few seconds, and the one that decides whether
   this scales past one shop: branch + status + age. */
printJobSchema.index({ receipt_root: 1, receipt_copy: -1 }, { sparse: true });
printJobSchema.index({ branch_id: 1, status: 1, created_at: 1 });
// The last completed bill can be a reprint of an older sale.
printJobSchema.index(
  { branch_id: 1, printed_at: -1, _id: -1 },
  {
    partialFilterExpression: { kind: 'bill', status: 'done' },
  }
);

/*
 * One row per ticket, enforced by the database.
 *
 * A partial index rather than a sparse unique one: every bill job has
 * ticket_key '' and several of those must coexist, which a plain unique index
 * would refuse. This covers only the rows that actually name a ticket.
 */
printJobSchema.index(
  { branch_id: 1, ticket_key: 1 },
  { unique: true, partialFilterExpression: { ticket_key: { $type: 'string', $gt: '' } } }
);

/* Named explicitly, though this is exactly what mongoose already derives.
   Written down so tests/sync-classification.test.js can see it: a collection
   it cannot see is a collection nobody has had to make a decision about, and
   that test exists because a whole collection once shipped unlisted. */
printJobSchema.set('collection', 'printjobs');

const PrintJob = defineModel('PrintJob', printJobSchema);

module.exports = PrintJob;
