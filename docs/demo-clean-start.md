# Leaving demo data

Switching Demo Data off asks for one confirmation. Confirming removes demo
products, including edited products, and every sale containing a demo product.
This includes mixed sales. Sales containing only the shop's own products remain.
The dashboard and Demo Data page use the same confirmation. Changing demo packs
retains its separate existing contract; it does not silently delete mixed sales.

The client sends `clear_related_sales: true` only after that confirmation.
Older clients retain their original, narrower cleanup contract. Both item and
sale deletion permissions are required. Request context determines the branch
and license, never client-supplied tenant identifiers.

Related sales use the existing sale-deletion path, one at a time: reverse tracked
stock, remove register references, reconcile partial-payment wallet transactions
and preserve deletion records. Restaurant payment guards remain enforced; an
unsettled/shared payment or unavailable payment journal can block cleanup.
An interrupted deletion retains a pending marker and stops rather than retrying
financial effects blindly. It requires reconciliation before another attempt.
Cleanup does not issue an external refund.

Demo products receive `del_status` tombstones. Seeded purchases, quotes and people
are removed with deletion records. Unused demo categories and units are removed;
ones referenced by real products remain. A shared demo product blocks cleanup
instead of deleting another branch's product. Failures are shown as failures,
not reclassified as success based on words such as “not found.”

## Synchronization

Items, sales, stocklogs, cashregister, customers, suppliers, receivings, categories,
unit and recycle_bin already have sync lanes. Quotes and transaction are still
listed as undecided in POS and absent from the inspected Gateway/agent maps.
Their cleanup is local only today. This is a release blocker for connected shops;
do not claim this draft provides a consistent cloud/till clean start. No new
collection or Gateway/agent configuration is introduced in this draft. Item deletions
carry updated timestamps; hard deletions use the existing recycle_bin tombstone
contract. Register and customer updates now carry timestamps in the strict cleanup
path. The sale's pending marker records an incomplete operation, not a command
for another till to execute. Run cleanup on the installation holding payment
journals. Do not replay cleanup on other tills as a substitute for synchronization.

Local integration verifies mixed and seeded sale removal, legacy string scope,
real-only sale/other-branch preservation, stock, wallet and register effects,
deletion records, repeat safety and an injected stock-write failure. Unit tests
cover permissions and explicit consent. Live cloud/till reconnection, a packaged
desktop flow and production cleanup have not been verified by these tests.

Run `node api/tests/demo-clean-start.integration.cjs` for the isolated MongoDB
fixture. It never connects to a customer database.
