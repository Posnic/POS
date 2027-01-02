# Shopify order and refund examples

These synthetic records exercise [#87](https://github.com/Posnic/POS/issues/87)
and [#136](https://github.com/Posnic/POS/issues/136) under
[#34](https://github.com/Posnic/POS/issues/34). Use the
[sale retry contract](../external-sales/README.md) and
[SDK](../../../connectors/sdk/external-sale-idempotency.js).
Run `node --test tests/shopify-orders-fixture.test.js tests/external-sale-idempotency.test.js`
from the repository root.

The fixture represents an already authenticated, normalized delivery.
It uses EUR cents and tax-exclusive prices. Two units at 5000 minus 1000
discount plus 2100 tax and 500 shipping give 11600. Store and order identify
the original purchase. Delivery IDs identify messages within a store.
A new delivery ID for the same paid order must resolve to the same receipt.

Only EUR orders enter this example. Every positive refund snapshot,
including a cancellation carrying a prior refund, must name EUR as its
refund currency. A missing or different currency returns `REVIEW_CURRENCY`
before recording a delivery or changing a balance. A corrected delivery
can reuse that ID. The inbox never converts between currencies.

Each expected tuple gives the action, original payment status and cumulative
refund status, in that order. A paid receipt remains paid in history even
when its full amount has been refunded. The 1600 partial refund and 11600
full refund are snapshots, so the second snapshot increases the refund by
10000. Repeated snapshots add nothing. A changed delivery, an unknown item
or a decreasing refund requires review. Cancellation before payment prevents
a delayed paid message from silently creating a sale. Cancellation after a
sale requires review against that receipt.

The in-memory inbox demonstrates classification only. It does not verify
webhooks, persist data across restarts, handle concurrent writes, call a
provider, settle money, fulfill orders or adjust stock.
