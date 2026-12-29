# Isolated connector transport

Capabilities: `connector.requests.v1` and `connector.context.v1`. These generic
host contracts allow a separately supervised connector to serve a signed UI.
Provider SDKs, polling, documents and business workflow handlers belong in the
connector repository, not in POSNIC routes or its shared API process.

A signed package declares `connectorOperations`, mapping operation names to
`read`, `write`, or `manage` permissions. Every operation also requires `read`.
The frame calls `connector` with `{operation, payload}`. The generic host route
is `POST /extensions/v1/:extensionId/connector`.

The existing staff authentication, branch authorization, package digest approval
and lifecycle checks run before transport. No extension code is loaded by this
transport. The host sends a signed JSON envelope to a separately supervised
process. It does not send browser cookies, POS login tokens, Mongo credentials,
filesystem paths or database handles.

An operator provisions `POSNIC_EXTENSION_CONNECTORS_FILE`, an absolute path to
a private JSON array. Each entry contains `enabled`, `extensionId`, `license`,
`branchId`, `packageDigest`, `endpoint`, and `secretFile`. There must be exactly
one matching enabled entry. The endpoint must be
`http://127.0.0.1:<port>/v1/requests`; redirects, other hosts, credentials, query
parameters and other paths are rejected. `secretFile` contains 32–256 random
bytes. Neither configuration nor secret belongs in a package or source control.

Requests contain protocol version 1, a fresh request ID, issuance time, package
identity, trusted scope, staff identity and permissions, operation and payload.
`x-posnic-signature` is HMAC-SHA256 over the exact request body. The connector
must verify signature, expiry, scope, package and durable replay protection
before dispatch. Responses correlate the request ID and wrap the result.

The host bounds requests to 768 KiB, responses to 4 MiB, and the complete HTTP
exchange to 15 seconds. It never retries. Provider command journals remain
responsible for uncertain writes and readback; a transport timeout does not
establish whether a provider accepted a command.

## State and synchronization

Transport is stateless. Operator connection grants and secrets are host-local
execution configuration, not till business data, and must not be replicated.
Each request rechecks the configured binding. Removing a grant blocks subsequent
requests; it cannot cancel an already dispatched external action.

The transport itself does not grant access back into POSNIC. An operator may
provision a dedicated API user with only `extensions.read`, and bind its ID as
`connectorReaderId` on one installation approval. That identity can only call
`GET /extensions/v1/:extensionId/connector-context`. The endpoint supports bounded
`state`, `products`, `parcels` and staff `authorization` reads. Other extension
routes reject reader API keys. Every read checks installation digest, branch, lifecycle,
reader activation and permission. The authorization resource rereads the actual
staff identity so a connector cannot rely on stale browser permissions.

After updating or rolling back, stop the old connector and preserve its journals.
Confirm the active branch, signed package digest and approved reader ID. Rebind
the operator-managed transport and connector to that same digest before resuming.
Check the reader with a state request, then check a declared operation with a
current staff identity. Resume only one importer after reconciling pending work.

Updated connectors send `X-Posnic-Package-Digest` on all context reads. On staff
authorization requests they also send `X-Posnic-Operation` with the declared
operation name. POS checks the active package, installation consent and current
staff permissions. A mismatch stops the callback. These values describe the
request and never replace the dedicated reader credential. Older clients without
headers retain their existing checks. Upgrade both sides before relying on
the additional checks and ensure the proxy preserves both headers.

Connectors must use their own database credentials, restricted to their own
storage, and an OS service account without access to POSNIC source or secrets.
Installing a ZIP does not provision arbitrary server code or database access.
Connector deployment remains an operator action; an uploaded signed UI can only
request operations that its manifest declares and its operator grant permits.

Cloud data has one authoritative connector. Tills require an authenticated cloud
connection for connector operations. A local host with no connector grant fails
closed; it must not start its own importer or replay partner writes. This contract
does not itself implement offline caching or prove cross-till rollout.

Upgrade requirements: preserve the versioned capabilities, separately installed
package root, operator grants and connector service. Incompatible packages are
rejected rather than silently run against a different API. Test ordinary core
upgrades with the same installed extension and data; source separation alone is
not sufficient acceptance evidence.

Local checks: `node --test tests/extension-connector.test.cjs` covers operation
permissions, scope/package bindings, disabled/duplicate grants, destination
restrictions, HMAC envelopes, response bounds and no automatic retries.

## External sales capability (opt-in)

`sales.external-posting.v1` exposes `POST /extensions/v1/:extensionId/external-sales`
to a separately approved API writer. The installation's `externalSales` grant
must explicitly bind `enabled`, `writerId`, `activatedAt`, `currency` and
`provider`. The writer must differ from `connectorReaderId`, remain active and
have `extensions.read` and `sales.write`. It cannot use namespace commands or
read connector context. Browser staff sessions cannot call this posting route.

The strict input contains `eventId` (64 hex), `sourceReference`, `provider`,
`currency`, canonical UTC `recognizedAt`, `totalMinor`, and `lines` with
`productId`, integer `quantity`, `unitPriceMinor`, `discountMinor`, `taxMinor`
and `totalMinor`. Initial support is tax-free sales only. The host checks scoped
products, snapshots catalogue cost and validates currency against the branch.
It does not infer provider completion or alter inventory/registers.

The sales record is the atomic receipt: deterministic tenant/branch/extension/
event identity, exact payload hash, duplicate reconciliation and conflict on
changed bodies. Returns `{posted, eventId, saleId, payloadHash}`. Settlement and
fees remain unreconciled; customer-paid marketplace tender is not bank receipt.
Ordinary edits, refunds and deletes must not mutate this record. Dated
adjustments are a separate contract and are not implemented here.

`namespace.clock.v1` supplies `context.serverTime` to the signed command worker.
It is generated by the host while preparing a new command; receipt replay does
not rerun the command. Extensions can use it for activation boundaries without
trusting browser clocks or accepting caller-supplied backdates.

The existing sales sync lane carries posted documents to authorized tills.
Gateway and agent external-sale guards must ship before writer activation:
cloud-owned records cannot be overwritten or deleted by local replicas. Keep
credentials, execution journals and schedules cloud-only. Verify the actual
bundled agent as well as logical two-till tests before claiming deployment.

Local checks: `tests/extension-external-sales.test.cjs`, the Gateway's
`tests/external-sales-sync.test.cjs`, and dashboard model tests cover scoped
posting, concurrency, cost snapshots, revocation, till reconnect and provisional
profit. Deployment and provider workflow acceptance remain separate checks.

### Delivery timeouts and order replay

A failed response to a dispatched write or management operation carries
`error.outcomeUnknown: true` alongside the transport error code. The message
asks staff to check the outcome first. A timeout, an uncorrelated response or
an unreadable acknowledgement can all follow a successful booking.

1. Before sending a booking, the connector should save a durable operation ID
   for that provider, order and branch. Keep it across reconnects. The per-call
   transport request ID changes on each request.
2. On an unknown outcome, stop booking attempts. Look up the original booking
   through a read operation. If the provider confirms the booking, record the
   existing reference and reconcile the original operation.
3. If the lookup is inconclusive, leave the delivery unresolved for review.
   Do not dispatch another driver based on a missing reply.

The shared host performs no automatic retry. Its synthetic test covers an
accepted request followed by the actual 15-second timeout and a separate
readback. Durable booking deduplication across connector restarts and staff
retries must also be verified in the private connector.

External sales require string event IDs, product IDs and currency codes.
Keep the same event ID on every retry. A reused event ID with changed order
details returns a conflict. Only the successful inserter requests immediate
sales synchronization. A missed notification relies on periodic sync.
Stock operations have a separate journal. Never infer a second deduction
from an external sale receipt. If the customer credit entry belongs to a
different sale, shop, branch or customer, or its type or original total
differs, the importer returns `external_sale_credit_conflict`. Stop and
reconcile the ledger without overwriting repayments or issuing a new event ID.

## Desktop credentials

The Desktop host validates the installed package and the separately signed native bundle. The paired gateway supplies the device credential after branch and background-access checks. Electron safeStorage encrypts the installation settings before the local API writes extension_desktop_grants. This collection stays on the issuing device. The process registers a temporary loopback endpoint and reconstructs the child configuration in memory only. Unavailable OS protection or missing consent leaves setup inactive. Restart the desktop after installation or a consent change.

After signed setup and a successful encrypted database read-back, Desktop archives the matching previous device configuration and grant in encrypted local storage, removes its transport entry and replaces the old secret and config with non-secret markers. A failed or interrupted migration never falls back to file authentication. Disabled profiles stay disabled. Ambiguous bindings or shared secret paths require manual review. The web host uses independently provisioned extension_transport_grants.

## Optional shared shipping label reservations

The connector can coordinate concurrent submissions when every participating till runs a compatible host. Enable only after upgrading and verifying all tills. Older hosts ignore the ticket. Keep this disabled for mixed versions.

Return a printTicket with a shipping-label document containing orderId, trackingId and html. Pass the returned document unchanged to the document method. The host keeps the original operation and ticket and gives the frame a temporary reference. Printing sends printPhase reserve and ticket back through that operation. The connector must check current shipment identity, serialize submissions in shared storage and return string fields id and token. After a confirmed submission, cancellation or browser print dialog closure, the host sends printPhase finish and claim to the same operation and expects settled to be true. Save PDF does not reserve a printer. Existing unticketed documents retain the original path.

A claim protects against concurrent submissions by cooperating clients. It does not establish physical output. A closed application, uncertain spooler response or failed callback may leave an outstanding claim. Check the queue and audit the shipment before operator recovery. Do not expire claims solely by age. Require a fresh preview for an intentional reprint.
