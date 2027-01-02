# Shopify fulfillment examples

These synthetic snapshots cover [issue #188](https://github.com/Posnic/POS/issues/188).
They reuse the two units on the [example order](orders.json). Run
`node --test tests/shopify-fulfillment-fixture.test.js` from the repository root.

The offline harness reads one normalized, single-line order. The fulfilled
quantity is cumulative. Each accepted snapshot replaces the displayed count.

| Snapshot | Status | Units | Expected Posnic display |
| --- | --- | --- | --- |
| F1 | null | 0 of 2 | Unfulfilled |
| F2 | partial | 1 of 2 | Partially fulfilled |
| F3 | fulfilled | 2 of 2 | Fulfilled |

A first delivery can already be complete. The partial update can also be
skipped. Replaying a snapshot leaves the count unchanged. Payment and refund
status remain separate from fulfillment.

Keep the previous display and flag the order for review in these cases.

- F2 to F1, F3 to F2 or F3 to F1 gives FULFILLMENT_REGRESSION. Check the
  original order before accepting a correction or a delayed delivery.
- F4 gives UNKNOWN_STATUS. A missing field also requires review. Only an
  explicit null represents an unfulfilled order in this example.
- F5 gives QUANTITY_MISMATCH. Verify the status and quantity against the
  ordered units. Reject fractional, negative or excessive counts.

No live API calls, shipping actions, sales, refunds or stock movements occur.
These examples do not model split locations or decide how to reverse a shipment.
