# External Sale Fixtures & Idempotency Guide

Parent: #34 | Issue: #399

## Proposed order import contract

This proposal for [#72](https://github.com/Posnic/POS/issues/72) under
[#34](https://github.com/Posnic/POS/issues/34) describes the behavior an
importer must provide. The [SDK helper](../../../connectors/sdk/external-sale-idempotency.js)
builds envelopes and classifies retries. It does not persist a sale, move
stock or provide a public endpoint. Review the contract before implementing
a writer. A marketplace reporting entry with no stock effect cannot stand
in for a stock-managed POS sale.

### Identify the order before posting

Authenticate the installation and verify the merchant, branch and write
permission on every attempt, including replays. Keep the original branch
binding. A changed mapping needs review before routing any retry elsewhere.
Within the merchant, reserve the SDK key for one logical order revision.
`externalOrderId` is the stable provider order ID, independent of the
delivery ID, request timestamp, attempt number or POS bill number.
Keep the provider, store, order ID, version and original normalized payload
with the pending delivery. Preserve line order, currency and decimal precision.
Reject unmapped items, invalid totals and unsupported identifiers before posting.

### Decide what can be posted

| Source state | Expected behavior |
| --- | --- |
| Paid | Verify the payment reference, amount and currency. Record confirmed external payment once, without a new charge or till cash entry. |
| Unpaid or pending | Keep the order pending until payment is confirmed or a separately authorized credit workflow accepts the balance. |
| Cash on delivery | Keep collection outstanding. A dispatch notice alone cannot count as cash received. Link a confirmed collection once. |
| Cancelled | Before posting, stop the import. After posting, retain the bill and route a linked reversal for review. |
| Partially or fully refunded | Deduplicate each refund by its source ID. Reconcile against the original payment and prior refunds. Restock only confirmed returns through the return workflow. |
| Partially fulfilled | Track quantities by line and fulfillment ID separately from payment. Do not reimport the entire order for each shipment. Hold unsupported splits for review. |

For a stock-managed sale, commit the bill, import receipt and one stock
movement per applicable line together. Reduce stock only at that commit.
Subsequent fulfillment cannot debit it again. If another system owns stock,
use a separately approved reporting path with no local stock change.
Conflicting or unknown stock ownership requires review.

### Recover after a failure

Run `node --test tests/external-sale-idempotency.test.js` from the repository
root to exercise the envelope examples below. Database guarantees require
separate integration tests.

1. In `first-import.json`, two units at 250 plus one at 180 and 34 tax
   total INR 714. The SDK key is `posnic:extsale:shopify:store_blr_central:SYNTH-ORD-8801:v1`.
   Concurrent first deliveries must converge on one durable receipt.
2. If validation fails or a transaction rolls back, leave no posted bill or
   stock change. For a timeout with unknown outcome, retain the outbox entry
   and retry the same key and payload, as in `duplicate-retry.json`. A
   committed receipt returns its sale ID. An unresolved partial write stays
   under review until reconciled.
3. For `changed-payload.json`, stop automatic retries. Reconcile the change
   against the existing sale before approving any linked adjustment.

This directory contains synthetic fixtures demonstrating stable idempotency key generation, duplicate retry handling, and conflict detection for external ecommerce order imports (Shopify, WooCommerce, Magento, custom carts).

## Fixtures

- `first-import.json`: Standard initial external sale payload (`SYNTH-ORD-8801`).
- `duplicate-retry.json`: Exact duplicate retry after a transient network failure or timeout. Uses the same logical order and payload with `attempt: 2`.
- `changed-payload.json`: Same external order ID (`SYNTH-ORD-8801`) where the customer modified quantities or discounts on the ecommerce store without bumping the logical order version.
- `unrelated-order.json`: Different synthetic order (`SYNTH-ORD-9902`) demonstrating identity isolation.

## Connector Guidelines for Conflict and Manual Review

When importing sales into Posnic, connectors MUST follow these rules:

1. **Exact Duplicate Retries (`DUPLICATE_RETRY`):**
   - The importer must return the existing sale identifier without creating a duplicate record or adjusting inventory a second time.
   - Mark the outbox delivery as succeeded only after confirming the matching committed receipt.

2. **Payload Mutated Conflicts (`PAYLOAD_MUTATED_CONFLICT`):**
   - Occurs when an incoming request presents the same `(provider, store, externalOrderId, version)` but the payload checksum does not match the stored sale.
   - **Connector Action:**
     - **DO NOT** silently overwrite the existing POS sale. Overwriting could corrupt billing numbers, cash drawer reconciliations, or completed tax filings.
     - **DO NOT** continuously retry without modifications; this will fail predictably.
     - Place the import into a `NEEDS_MANUAL_REVIEW` / `CONFLICT` queue.
     - A reviewed adjustment may use a distinct revision key (`...:v2`) linked to the original sale. Never increment the version merely to get a retry accepted. The SDK treats a new version as a new import.

3. **Synthetic Order IDs:**
   - All fixtures and connector integration tests must use synthetic identifiers (`SYNTH-ORD-*`, `SYNTH-SKU-*`). Live production credentials and actual customer data must never be committed.
