# Receive stock workflow — 11 December 2026

The old new-purchase form could save an Ordered document while showing a stock-entry confirmation. Ordered intentionally does not increase stock. The new Receive stock action explicitly saves Received; Create purchase order keeps the existing separate order form. Low-stock reorder drafts retain their Open status.

The receiving screen prioritizes supplier, item quantity and unit cost. Invoice, payment and tax details remain available in an expandable section. Supplier is still required by the existing receiving API. Existing edit and supplier-return paths retain their status behavior. Failed saves preserve entered items; in-flight double clicks are blocked. The API adds the saved status to its response so the confirmation reflects the saved document.

## Local evidence

- Frontend flow, purchase history/navigation and universal search: 10 tests passed.
- Receiving model/controller: 317 tests passed.
- Isolated database business-stock suite: 15 tests passed, including immediate receipt, Open order without stock change, later receipt, edits, void and supplier return.
- Local repository check: all 7 checks passed; its desktop suite is explicitly skipped without built pages.
- Real form rendered at 1200px and 390px; neither viewport overflowed horizontally.

These are source and isolated-database checks, not an installed signed-desktop acceptance test or physical stock operation. No customer records were changed.

## Sync review and release limits

No database schema, collection or stock-movement algorithm changes. The receipt continues through the existing receiving command on the serving installation. Receivings, items and stocklogs retain their branch-scoped POS/Gateway lanes and agent configuration. The added receiving_status is response metadata, not a new persisted field. Existing IDs, stock movement idempotency, timestamps and attachment handling are unchanged. Other authorized devices should observe the resulting documents, not replay the receipt command.

No Gateway or agent change is required for this response/UI change. Live cloud-to-till, till-to-cloud, reconnect and second-till acceptance were not run; do not describe this as released or client-verified. Verify those paths with the intended installed version before release. API-first rollout is compatible with the UI fallback to its submitted status on older APIs.
