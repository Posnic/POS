# Purchase rates and correction windows

Core Settings has optional day limits on the owning module pages:

| Page | Setting | Effect |
| --- | --- | --- |
| Receiving | Purchase correction limit | Restricts edits and voids of older purchases. Cloud administrators retain access; desktop administrators follow the limit. Existing receiving permissions and branch scope still apply. |
| Inventory | Spoilage correction limit | Restricts editing drafts and undoing stock deductions. The details view explains when correction is locked. |
| Sale | Sales return limit | Refuses returns after the window, before stock or refund writes. |

Blank disables a limit; zero allows the original business day only. Whole numbers
from 0 to 3650 are accepted. Days are calendar days in the branch timezone, with
the last allowed day included. The original `created_date` (or legacy `date`)
anchors the window, never `updated_date`. Editing the business date cannot extend
an existing record's window. Missing or invalid dates are refused when a limit is
enabled. These controls are discoverable through universal search.

Purchase lines retain the entered rate, and saving uses that rate for totals.
The existing inline cost-update action remains unchanged for compatibility.
Clients that omit a rate retain the catalogue fallback. A status update uses the same stock writer as
the purchase form; cancellation uses the existing void path. Changing a label
alone cannot receive or cancel stock.

## Synchronization

The branch document is authoritative for `purchase_edit_days`,
`spoilage_edit_days` and `sales_return_days`. Saving updates `updated_date` and
preserves omitted controls. The existing POS, Gateway and agent `branches` lane
carries these fields; there is no new collection or executable command to replay.
Purchase records and stock continue through the existing `receivings`, `items`
and `stocklogs` lanes. Spoilage command journals remain local and their read-only
`spoilage_entries` snapshots retain the existing sharing behavior.

Both API and desktop code must be updated before relying on enforcement on all
devices. An offline device follows its last synchronized branch policy until it
reconnects. Local integration tests do not establish that a customer's offline
device has received an update.

New purchases allocate an atomic installation-local counter and include the till
identity used by the existing document-number formatter. Restoring a database
seeds the counter from its saved purchase sequences. The counter and pairing
metadata stay local; the resulting number travels with the purchase.

The companion Gateway change recovers legacy duplicate purchase numbers without
merging documents or replaying stock. It keeps the immutable purchase ID and
financial lines, assigns a deterministic replacement reference, records the old
reference in `receiving_number_conflict`, and advances the timestamp so the
originating till receives the correction. Deploy Gateway before the new POS API
and installer. Unrelated unique-index errors remain failures. Reconnect, retry,
concurrent uploads, late edits and branch rejection are tested against MongoDB.

## Verification

Regression coverage exercises purchase create/edit/repeated save/void, entered
rates without catalogue mutation, scoped status transitions, staff cutoffs,
cloud-admin exceptions, desktop enforcement, settings round trips and sync
watermarks, spoilage deduction/reversal and return stock changes. Cutoff tests
cover branch midnight, inclusive boundaries, invalid input and immutable dates.
The UI tests cover settings discovery, spoilage actions and existing stock forms.

The existing scoped price API is documented in `PRICE_UPDATES_API.md`. Connecting
an external rate-finalization or item-master application additionally requires
its endpoint/repository, identity mapping and authentication contract. A working
POS API alone is not evidence that that external application is connected.

## Supplier invoice reference

Purchase entry includes an optional Supplier invoice number (up to 100 characters), distinct from the generated purchase number. It preserves leading zeros and appears on the purchase detail document. Older clients omitting it preserve the saved value; an explicit blank clears it. The field uses the existing branch-scoped receivings sync document and its update timestamp, without a new collection or stock replay. Live cross-device verification remains part of rollout.

Existing inline catalogue-cost updates are retained for compatibility. The purchase writer saves the submitted transaction rate; it does not independently modify catalogue cost.
