# Quotation and invoice visibility between tills

The issuing installation owns edits, sharing, deletion, booking and collection.
Keep the original document on that installation. A remote summary is read-only
and may be stale offline. Never use it as proof of payment, as an input to
sales reports or as authority to issue, collect, print or send a document.

## Data and recovery

* The API compares pages of 500 local documents with previously published
  summaries by type and immutable document ID. It runs after startup and
  repeats after each sweep. Deleted documents leave a higher revision with
  only identity, branch, licence, revision, sync date and a deletion marker.
  A restart repeats reconciliation from the beginning. There is no change
  stream or migration dependency. No demo data is published.
* The ordinary row also carries number, status, last change and total.
  An interrupted operation appears as processing. No line items, customer
  records, contact information, files, links, receipts or reservations travel
  in this collection. The existing sales path remains separate.
* The agent publishes only unacknowledged local revisions. A concurrent edit
  invalidates the acknowledgement. The Gateway verifies branch and licence
  against the tenant and binds incoming IDs to the issuing device. Cloud
  originals cannot be replaced by a till. A conflict requires investigation
  before reassigning a device. Never clear the ownership or revision as a retry.
* The branch-scoped batch feed uses server time with a two-minute overlap and
  a daily rescan. Older or duplicate revisions cannot replace newer copies.
  Generic recycle-bin entries cannot delete a summary. A local branch purge
  removes received copies and preserves issuer revision history.
* Readers must check current document permissions, licence and branch every
  time, omit deleted rows and present the source date. Search by number within
  the allowed rows. Never pass a summary ID to an editable document route.

## Integration order

Verify the Gateway first, then the separately distributed compatible agent,
then the API on the web and tills. Check the tenant's effective collection
list, including any override, for document_summaries on the batch lane.
Legacy agents must not be offered this lane. No private service is bundled
with the public app. Keep the UI closed until the receiving path is verified.
For rollback, hide remote summaries first and stop publication before reverting
transport. Preserve the original documents and summary revisions for recovery.

Run `node --test api/tests/document-summaries.integration.cjs tests/sync-classification.test.js`.
The HTTP transport test needs POSNIC_GATEWAY_ROOT pointing at a separate,
authorized development checkout. Without it the transport case skips.
Only synthetic databases and fixture device identities are used. This does
not verify installed agents, activation, release packaging or live devices.
