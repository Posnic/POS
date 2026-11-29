# Books accounting export (recovery implementation)

Status: selected-value serializer and read-only versioned HTTP routes implemented; real installed-POS integration and immutable payment capture remain pending. Existing POS write behavior is unchanged.

The `posnic.sale-source.v1` snapshot carries a typed source identity, explicit customer-reference identities and selected stored values. JSON field order is fixed by the allowlist; SHA-256 covers the exact source JSON. A string that resembles an ObjectId remains a string. Unknown top-level and nested fields are excluded. Invalid or unsupported selected values fail explicitly. The serializer does not fill missing currency, invent payment IDs, recalculate money or describe mutable records as immutable events.

Books verifies this envelope before it archives a source. A source revision proves selected values match that snapshot; it does not prove that a receipt was accepted or that the sale may be posted. Ordinary payment arrays lack durable event evidence and remain held for review. Immutable sale/return/payment capture and subsequent accounting-posting support remain separate unfinished requirements.

## Saved recovery approval intent

The native-only recovery approval store protects the exact service origin, fresh device identity, claim and reviewed backup hashes before submission. It uses an exclusive encrypted file, flushes that file before every submission, and refuses changed, partial or corrupt evidence. Read-only lookup uses the original request after a lost response; it cannot create another approval. A revoked server result remains revoked. Local authorization and unchanged held evidence are checked before and after the request. On reopening, the trusted host receives a copy of the protected original review and must reconstruct the proposal against independently checked evidence. The pairing sender exposes a read-only approval claim derived from its protected signed original; it verifies the full retained chain, returns no invitation secret and does not make a network request. A changed reconstruction cannot replace the saved request.

This is installation-local recovery evidence, excluded from business synchronization because replaying another installation's approval would transfer authority incorrectly. The Books service remains authoritative for approval status. The store does not clear a restore hold, enable transfer, post accounting or install a replacement profile. The recovery controller now provides review, save, submit and read-only check operations with strict inputs. It owns the intent path within the selected recovery case, revalidates the original/working/reconciled evidence and checks that the signed fresh claim belongs to a recovered branch. Save responses omit the protected proposal. A matching reconciled comparison now saves each workspace review in an immutable encrypted record tied to the source archive and manifest. Approval selects a review hash and reloads that record; the initial review is no longer supplied by an in-memory adapter. A damaged or mismatched saved record is refused, and the server still rechecks the original history during approval. The recovery controller now prepares a separate held replacement under the selected case, using a fresh protected identity and an immutable pairing original. It validates the selected shop and saved workspace review before preparation or explicit claim submission. Approval reads that signed original directly; no fresh-claim adapter is supplied. Reopening preserves the same identity and claim. Missing identity or damaged hold metadata refuses further preparation rather than rotating keys. The normal host refuses to start source dispatchers in this held replacement. These review records remain local recovery evidence, outside business-data synchronization. The desktop host now binds replacement and approval operations to its existing Books owner session and serializes them with other recovery work. Authenticated replacement/approval routes refresh POS owner and recovered-shop authority, require explicit confirmation and reject renderer paths, service tokens and unknown operations. These are internal routes, not navigable search destinations. Source UI now offers replacement preparation, saved-result inspection and explicit claim submission after a matching comparison. The selected branch locks after an attempt, passwords/invitations clear, and unknown replies require an explicit inspection; no automatic resubmission occurs. Search aliases open the recovery section without submitting. Native English/Arabic 390px fixture-response checks and owner/desktop search checks pass. Arabic rendering was inspected. Source approval controls now require a device review and separate confirmation, save the protected intent before submission and recover through a read-only saved-result check after an unknown reply. Native bilingual fixture checks cover initial review refusal, lost approval reply, cleared secrets and stale-success clearing after authority failure. Search opens the review section without submitting. Reopening the same backup now reloads its protected replacement selection and stored comparison review without a new invitation, identity, claim or approval. It checks the signed saved claim and restore hold before returning selection metadata; this is not a fresh server status. The UI restores the selection, preserves it through owner sign-in and requires an explicit prepared-request check before approval review/lookup. Choosing another backup clears the prior UI selection. Recovery review reads branch names from the authenticated database with exact branch/licence predicates and rechecks owner authority after lookup. Labels are display-only and do not enter signed evidence, local recovery scope or business synchronization. Missing names remain explicit. HTTP/query fixtures and bilingual UI checks pass. Actual installed database lookup, full process-restart acceptance, multi-branch activation and rebuilt/installed acceptance remain pending. Four focused local tests cover lost replies, changed origins/evidence, revoked authority and disk write/flush failures.

## Data and synchronization

This component reads the authorized installation's existing sale document. It writes no business collection, field, command journal, sync checkpoint or file. Existing sales replication is unchanged; no new Gateway/agent lane is introduced by the serializer. The origin till, another till and web installation can each expose only their locally available synchronized sale state. Different revisions after offline edits/reconnect must trigger Books review rather than replaying payments. End-to-end sync convergence and the future endpoint's tenant/branch isolation have not yet been verified. No deployment or live-client readiness is claimed.

## Verification

`node --test api/tests/accounting-source.test.cjs`: four checks for value preservation, deterministic revisions, typed source/customer IDs, private-field exclusion, tenant mismatch and unsupported shapes. The Books checkout's opt-in `pos-export-contract.test.js`, run with `BOOKS_TEST_POS_CHECKOUT` pointing at this checkout, verifies exact totals, customer identity, revision changes and review holds for missing currency/ordinary payment history. No customer data or installed POS was used.

## HTTP browse and scope

`GET /api/v1/accounting/sales` accepts only `limit` (1–25, default 25) and `cursor`. `GET /api/v1/accounting/sales/{kind}/{id}` distinguishes `objectId` from `string`. Both run behind the existing v1 protect/rate middleware and require sales read access plus a valid license/branch scope. Invalid branch selectors fail closed. Branch filtering follows existing v1 behavior, including legacy unassigned records. Query criteria and cursors never supply authorization. Every query reapplies the principal's scope; the cursor carries only a scope digest and typed position, not credentials.

The browse orders ObjectIds then string IDs, with binary identity ordering and a scope-bound cursor. It is a live browse, not an immutable collection snapshot or incremental change feed: concurrent inserts before the cursor require a fresh browse. Item refetch/revision checks detect changes to selected values. Unsupported ID types or unrepresentable evidence fail with 422 instead of silently producing usable accounting evidence. Responses are no-store and capped at 4 MiB. No mutation method is added. Public OpenAPI includes the routes and limitations.

Additional verification: Books' opt-in `pos-export-http.integration.js` runs these actual v1 routes with real MongoDB and actual token mint/resolve/revoke functions. Its test adapter supplies the disposable tenant database; it is not a full production protect/tenant-selection test. It covers mixed-ID pagination, same-looking IDs, scope-changing cursor refusal, inaccessible items, malformed branch scope, revoked/missing permissions, unsupported IDs, source mutation, long Unicode IDs, public spec and the existing sales read route. All pass. Books' cursor budget increases to 2048 characters to preserve the supported 256-character Unicode identity range. No user data was read. Existing full Jest v1 suite has not been run in this isolated checkout; local attribution checks pass.

## Full protect/tenant-context correction

A real HTTP test using `protect`, `attachDb` and request-scoped tenant context reproduced a 403 for a correctly minted scoped token: branch validation searched `users` with the token row's ID. Validation now rechecks the active `api_tokens` grant only when both the server-set scoped-token request marker and token principal marker are present. The branch must exist for the license and be in the stored token grant (an explicitly empty branch array keeps the existing all-branches token semantics). Normal user/API-key/JWT branch validation still queries `users`. No saved token, user field, sync lane or financial record is changed; the fix reads existing local credential grants and restores the intended scoped-token behavior across protected routes.

The same test exposed BSON license IDs reaching the export route. The route now scopes to canonical BSON/string representations of the authenticated license; exported license text stays compatible with Books. It never accepts a query-supplied license. Source identity remains typed, including string IDs that look like ObjectIds.

The real-protect integration passes with two disposable Mongo databases, branch overrides, legacy/BSON sale licenses, concurrent shop requests, cross-shop tokens and revocation. The test host chooses the two tenant contexts; production shard routing and installed POS still require acceptance. All 82 existing tests across seven v1/token/auth/tenant suites pass; three additional scoped-principal unit regressions pass; the four serializer checks and attribution check pass. API dependencies were installed from the existing lockfile with lifecycle scripts disabled. The generated `.connector-npm-cache` remains because automatic approval review rejected both cleanup attempts with `blocked by policy`; it is not source or a release artifact.

### Recovered connector compatibility — 28 November

The existing v1 list cursor now preserves string versus ObjectId identity with
`str:`/`oid:` prefixes inside its opaque base64url value. Date-first ordering is
unchanged; a string boundary includes later ObjectIds at the same timestamp.
Old untyped cursors remain accepted with their original string comparison
semantics. Restart an old traversal to obtain typed cursors; historical cursors
cannot distinguish a string key from an ObjectId with the same spelling.

Accounting exports exclude charge labels and payment references. Embedded
customer contacts become an explicit unsupported marker rather than leaking
contact details or preventing review of the remaining sale evidence.

Verification: 43 existing/relevant Jest unit tests, five exporter tests, and four
Books cross-repository contract/HTTP/auth integration tests passed, including the
full desktop/cloud connector contract with 27 scoped sales. Disposable databases
were removed by the owned runner. Installed POS and live sync remain unverified.
No persisted business fields or sync lanes changed; no release was built.

### Stored invoice payment balances

Export `partial_balance` and `payment_status` verbatim alongside `paid_amount`.
The ordinary invoice payment service writes `partial_balance`, not `paid_amount`;
omitting it hid saved evidence and could miss a revision change. Books compares
present balance aliases and refuses conflicting amounts. Neither a paid label nor
a reconciled cumulative balance is an immutable receipt. These are existing sale
fields on the existing sales lane; no write path or stored schema changed.

### Ordinary receipt capture recovery plan (not implemented)

The source audit found these distinct paths:

- `services/invoice-sync.js::recordPayment`: separate customer money-in insert,
  sale allocation insert/update, sale balance write, customer balance write,
  invoice note and mirror. There is no command identity or atomic admission
  spanning those effects in this checkout. A retry after a partial write can
  duplicate effects; current tests mock individual operations.
- `services/sale.service.js::processSalePayment`: appends a mutable payment and
  saves the sale. This is different from the invoice service and must not be
  mistaken for coverage of ordinary invoice receipts.
- `repositories/sale.repository.js`: customer settlement changes wallet allocation;
  existing credit consumption must not create another cash receipt.
- Captain allocations, payment corrections and return refund records have other
  identities and recovery paths. Their source snapshots remain review evidence,
  not permission to repost their financial effects.

Implementation order: define a versioned command with caller-retained identity,
original typed sale/invoice/customer identities, original revision and exact
amount/currency; reserve the affected sale and customer before accepting money;
store immutable accepted evidence on the executing installation; apply and verify
idempotent sale/ledger/invoice projections; expose authenticated recovery and stop
states; release admission only after all effects are verified. Existing invoice,
wallet, edit, delete, return and correction paths must honor the same admission
before enabling a new command route. Preserve existing printed invoice totals.

Sync review: `sales` is branch-scoped in `api/src/sync/collections.json`, while
`transaction` and `payment` are currently excluded as unknown to the cloud.
That exclusion is a gap, not approval for a new financial feature. Execution
journals must stay with the accepting installation; a separately scoped immutable
read view or authoritative retrieval is needed for Books/cloud/other tills. Check
Gateway and the actually installed agent before deciding the transport. Do not
replicate commands to replay money on another installation.

Acceptance must inject failure after each effect and test same-command retries,
changed payload refusal, concurrent invoice/wallet collection, customer edits,
original-source mutation, branch/tenant separation, disconnect/reconnect, and
origin/cloud/other-till visibility. Run existing POS workflows and installed
POS plus Books together. Do not enable posting from the current snapshot export.

### Receipt command journal foundation

`services/receipt-command-journal.js` implements internal request persistence in
`books_receipt_commands`. It is deliberately not mounted or called by payment
services. Exact versioned inputs bind request/review IDs, typed sale/invoice/
customer references, original revision, AED minor amount and method. Journal keys
bind installation, tenant and branch; a same-spelling string/ObjectId is distinct.
Prepared commands can atomically accept or stop. Accepted commands can retain one
verified completion result. Repeated identical requests return stored evidence;
changed commands/results and invalid state changes are refused. No expiry removes
accepted work, no TTL discards deduplication evidence, and no financial projection
is performed by this module.

The future coordinator must reserve all affected writers before calling accept,
and verify all projections before complete. This helper does not enforce those
cross-document preconditions itself and must not be exposed directly as an API.
Source adoption, journal backup/recovery, UI, transport and coordinator integration
are still required. The collection is classified local-only because execution
belongs to the accepting installation. Shared immutable receipt reads remain a
separate requirement. More precisely, the existing `transaction` and `payment`
collections are in the manifest's **undecided** section, not an accepted local-only
design; the classification test explicitly reports this existing gap.

Real-Mongo Books opt-in integration verifies concurrent same/changed prepares,
accept/stop races, stopped terminal replay, missing request refusal, immutable
completion recovery, typed tenant/branch/installation separation, corrupted request
refusal, and absence of sale/transaction writes. It re-creates the service over the
same database; this is not a process-kill or installed recovery test. Five sync
classification tests pass. Full money movement remains disabled/unimplemented.

### Authenticated receipt identity recovery

Restored internal `books-receipt-runtime`, `books-receipt-context` and connector
settings authorization boundaries against the retained Books tests. Authority is
a once-attached host capability held in a WeakMap, never app.locals, request data
or a database copy. Every lookup rechecks valid protected identity and restart
state, with sanitized provider errors. Context requires matching typed tenant
license, authorized branch and explicit human `sale` permission; integration
tokens may only read with `sales.read`. Connector settings require branch write
permission and reject integration tokens.

The command journal now requires a trusted actor at construction and preserves
its original name and typed ID. Another actor can read a scoped record through
this internal helper but cannot prepare/reuse, accept, stop or complete it. A
later display-name correction for the same ID preserves the original evidence.
The route layer must still authenticate and authorize every read. No host
capability producer, routes, settings writes or financial coordinator is mounted.

Seven retained identity tests and the expanded real-Mongo command-journal test
pass. Original tests were redirected through BOOKS_TEST_POS_CHECKOUT; their
assertions remain intact. No business write or sync transport changed. Existing
full `pos-receipt-journal.integration.js` still needs the missing original journal
and projection coordinator and is not claimed passing.

### Restored per-sale sequence journal

`books-receipt-journal.js` restores the original coordinator-facing journal API:
prepare, accept, stop, outcome and projected. One standalone-Mongo document owns
the sale's sequence. Compare-and-swap on its revision prevents competing requests
from admitting another receipt while work is prepared/accepted. A next collection
requires the prior verified projected revision and exact balances. Reviews retain
typed scope, original source balances, cashier and request; accepted receipts
retain their UTC acceptance time, deterministic ID and exact resulting balances.
History validation checks review hashes, amounts, receipt derivation, active
command and transition-derived revision. Prepared requests can stop; accepted
money cannot be stopped or silently replaced.

The dedicated Books sequence test retains the journal-only portion of the
original full recovery test and adds a committed-but-lost acceptance reply. It
runs actual standalone MongoDB, not replica-set transactions. Original full test
is untouched and still requires the missing sale/invoice/customer coordinator.
Nine receipt/identity tests and five sync classification tests pass. No financial
writes, API enablement or installed-device acceptance is implied.

Use this per-sale API for the restored original coordinator. The earlier isolated
`receipt-command-journal` primitive is not the per-sale admission authority and
must not be wired as a parallel payment path. Consolidate it after its remaining
negative cases are covered by the restored coordinator. Both collections remain
local-only execution state. The sequence has an explicit 500-command review limit;
scalable archival and backup remain requirements, not implemented behavior.

### Sale reservation and projection component

`books-receipt-sale` now prepares original AED invoice-sale evidence, reserves a
reviewed sale, accepts through the journal, and applies an accepted receipt once.
Whole-document atomic predicates prevent overwriting a concurrent change. Sorted
canonical BSON evidence (excluding only the reservation itself) detects changes
outside the accounting export and survives Mongo field-order changes. Acceptance
and application verify original evidence; retries verify the stored applied
revision/digest. The original cashier is required, and known correction/refund/
Captain edit holds block admission.

The sale update preserves its total and original paid_amount, updates cumulative
partial_balance/pending/status, and adds customer-linked wallet consumption once.
It retains the reservation after application. Stopped unaccepted requests release
without money changes, including reserve/stop races. Finalization is intentionally
not implemented until customer/invoice effects can be verified.

Two standalone-Mongo suites pass sequence/race/recovery and sale reservation/
application, including a committed-but-lost sale reply and unexported-field
changes. Five sync classification tests pass. This component is unmounted; normal
POS writers do not yet all honor its `unreserved` predicate. Never enable it before
that integration. The new `books_receipt_lock` is authority-local execution state
embedded in a normally synced sale. Gateway/agent field handling and cross-device
admission must be resolved before rollout; the existing sales lane alone is not
approval to propagate a lock or replay its effects. No transport was changed or
verified here. Customer admission, durable customer/invoice effects, source
originals beyond the current export, backup and installed acceptance remain open.

### Invoice receipt projection component

`books-receipt-invoice` projects an accepted, already-applied sale receipt into
its original typed invoice. Sale reservation now retains the original invoice
identity, and `verifyApplied` validates the complete applied sale before any
invoice write. An authorized recovery caller can replay deterministic projections;
the note retains the original cashier, accepted time, amount, method and reference.
Printed invoice totals/items/terms and quote linkage are preserved. Sale total is
recorded separately. Whole-document predicates append one note and effect marker;
retries verify financial state and exact note rather than appending again.
Nonfinancial terms edits remain possible; altered financial/payment evidence is
refused. Same-spelling BSON/string invoice keys never select the other document.
Unpaid invoices without an existing payments array are supported.

The standalone sale suite now includes committed-but-lost invoice replies,
concurrent recovery by another authorized context, partial/full payments, original
cashier retention, terms preservation, changed-note refusal, hidden branches and
typed alias isolation. Both standalone sequence/sale suites pass, as do 33 existing
POS invoice repository/service unit tests. Existing POS invoice functions were
not changed. This remains unmounted: invoice admission before money acceptance,
customer effects, final verification/release, normal competing writes and sync
transport treatment are still required. No claim of full receipt completion.

### Invoice admission before acceptance

Sale acceptance now requires a matching reservation on the original typed invoice
and unchanged invoice financial evidence. Invoice reserve uses whole-document
atomic predicates, checks original paid/pending balances and links, and rechecks
journal stop state after acquiring the lock. Sale stop releases the invoice first,
then its sale reservation. Repeated/concurrent cleanup tolerates an already
released lock; stopped requests never change invoice money. Invoice projection
requires its original reservation and detects financial changes before writing.

Standalone tests cover the new ordering, refusal after a changed printed total,
unchanged original balances on refusal, invoice reserve/stop races and exact
restoration of stopped records. Both sequence/projection suites and five manifest
classification checks pass. Normal invoice writers still need common guards;
these components remain disabled and do not constitute a complete receipt feature.

Manifest review found `invoices` was previously unclassified. It is now explicitly
recorded as unresolved, with required shared-document transport and authority-local
lock separation. This records a rollout blocker, not sync completion. Gateway and
actual agent changes, original-document immutability, cross-device reads and
conflict/reconnect validation are still required. Do not claim the feature done
because a classification test now reports the missing policy visibly.

### Customer ledger admission and projection

`books-receipt-customer` now reserves the original customer and scoped financial
ledger before sale acceptance. It checks the customer balance against money-in
minus allocations and validates the original sale allocation. Unknown/malformed,
conflicting or oversized ledgers are held for review (10,000 rows / 512 KiB saved
financial baseline). Reservations bind the journal review; financial snapshots
retain typed IDs, not display names. Nonfinancial customer data is preserved.

Accepted recovery uses a deterministic money-in ID, updates or creates one sale
allocation, and records the verified customer effect. Expected original/interim/
final ledger states detect changes and permit retry after any committed write.
Customer credit balance stays unchanged because this receipt's incoming money is
allocated to its sale once. A walk-in with no customer requires no ledger effect.
Stopped requests release customer then invoice then sale; accepted work stays
reserved. There is no financial finalization or normal route enablement yet.

Standalone tests inject lost responses after incoming money, allocation and
customer effect writes, then recover concurrently. Existing and absent allocation
rows, corrupted prior ledger/customer balance and customer reserve/stop races pass.
Two standalone suites and five sync classification checks pass. Source-only:
normal customer/wallet/POS writers must still honor admission, and private sync
transport must separate local lock/effect state from required shared evidence.
The manifest's invoice/transaction/payment gaps remain blockers, not accepted sync.

### Verified completion and release recovery

Sale finalization now reads/verifies the invoice and customer effects before
storing their hashes and original result in the projected journal command. The
verification paths refuse missing effects without writing them. Completion then
releases customer, invoice and sale reservations in that order, with the sale
last. Committed-but-lost replies at journal completion and each release resume
from durable state. A repeat of an older completed receipt returns its original
outcome without touching a newer reservation on that sale.

The standalone journey now covers partial receipt → all effects → interrupted
completion/release → recovery → second collection → fully paid. Original invoice
total and notes survive, customer net credit remains correct and old completion
cannot release the second command. Nine receipt/identity tests plus five manifest
classification checks pass. These are local source tests with direct internal
contexts, not full protected HTTP, installed software or cross-device evidence.

Common legacy POS writer guards, normal authenticated routes, original full test
compatibility, backup/restore and Gateway/agent transport remain required before
activation. No receipt command is mounted or default-enabled by this change.

### Existing invoice write admission

The normal invoice repository now checks absence of a receipt reservation in the
actual edit, payment-note, delete, cancel and sale-mirror write predicates.
Cancellation also requires the document still be a draft. Mirroring compares the
read document atomically and returns a conflict if a newer balance or reservation
arrived; it no longer reports success for a failed update. Sharing metadata paths
are unchanged. No new persisted fields or sync lanes were introduced by this guard.

Real standalone-Mongo tests exercise all five repository operations, including
locks inserted between read and write, concurrent issue versus cancellation,
stale balance mirroring and unreserved successful behavior. Both this suite and
the full internal receipt journey pass; 33 existing invoice repository/service
unit tests pass. Repository database selection is injected into a disposable real
database; full application auth/installed behavior remains unverified.

This protects invoice records only. The ordinary invoice-payment service can
still reach sale/customer writes before its mirror, and wallet/edit/delete paths
still need the common admission protocol. Do not enable the new receipt route or
claim competing-writer protection complete until those changes and tests pass.

### Ordinary invoice-payment admission

The existing invoice-sync `recordPayment` path now atomically reserves its original
sale before any money write, then admits the original scoped customer. It refuses
Books or another ordinary collection's reservation. Failed customer admission
releases the untouched sale. Sale/customer financial writes retain the admission
ID predicate and check matchedCount. Successful invoice note and balance mirror
are required before customer then sale admission releases. Interrupted writes
retain original amount/method/reference/cashier/balance evidence and prevent a
blind second collection. Books sale/customer admission checks this legacy marker.

Real-Mongo tests exercise competing ordinary calls, Books reservations on sale or
customer, normal partial/full collection, money-in lost reply, retained holds and
Books refusal. Three integration suites and 33 existing invoice unit tests pass.
No live POS data or installed executable changed. The new legacy lock fields are
execution state on otherwise shared documents: transport exclusion/authoritative
coordination remain rollout requirements. Wallet/other customer and sale writers
still need admission. Recovery UI and deterministic resolution of interrupted
legacy effects are unfinished; do not release this source as client-ready.

### Stable ordinary-payment evidence

Ordinary payment admission now allocates the incoming ledger ObjectId before
writing money and retains it in the sale/customer admission. The money-in row
carries that ID and the admission UUID. Invoice notes receive the same UUID and
the original accepted date/cashier. Repository note writes atomically refuse a
second note with that identity; an exact existing note is returned as the saved
result. Changed amount/method/reference/note/date/cashier or duplicate identities
are refused. Calls without a command ID retain their existing append behavior.
Command-bearing calls require an explicit valid original Date.

Real-Mongo tests cover eight concurrent identical note submissions, changed
requests, missing original date and committed-but-lost note replies. The ordinary
payment interruption test checks the money row against its saved admission ID.
Three integration suites and 33 existing invoice unit tests pass. This establishes
identities for recovery; allocation/wallet replay and the complete legacy recovery
orchestration/UI are still unfinished. Existing unidentified payment history is
not backfilled or promoted to an immutable receipt. Sync remains unresolved for
invoice/transaction evidence; these fields are not a deployment claim.

### Ordinary allocation and wallet effect identity

The ordinary invoice service now uses `invoice-payment-effects` for allocation
and sale balance/wallet writes. Each atomic write includes a command-bound effect
marker and exact-document predicate. Replay checks the recorded amount and current
result before returning; changed commands, balances or stale originals fail.
Wallet input is saved in admission, and requested sale values/actor/time must
match the original admission. Decimal precision is checked before effect writes;
no rounding is introduced by replay. Effects have an explicit 1,000-entry review
limit; scalable archival remains required.

Real-Mongo tests lose allocation and wallet replies after commit, replay each
six times concurrently, and verify a single effect and unchanged amounts. Changed
replay amounts are refused. Existing normal partial/full invoice tests pass
(33 unit tests), alongside internal receipt integration. Unit mocks now retain
admission state rather than pretending every read sees an untouched sale.

These are projection primitives, not a completed legacy retry route. Durable
allocation creation, full source/ledger verification, orchestration, completion
recovery and UI still require implementation before client release. New effect
fields also need the outstanding authoritative sync design.

### Stable ledger-row creation

Ordinary admission allocates both money-in and potential new allocation ObjectIds
before writes. New rows retain the command UUID. `insertOriginal` treats a duplicate
ID as recovery only when the entire canonical BSON document matches the original;
changed values/scopes fail. The allocation lookup now includes customer and branch,
in addition to sale/license. Existing allocation updates retain their prior IDs.

Real-Mongo tests interrupt after allocation creation commits, then concurrently
replay both original row inserts. Exactly two rows remain; changed amounts and
customer identities are refused. Ordinary/internal receipt integration suites and
33 invoice unit tests pass. This closes row-creation identity, not the full legacy
recovery route: source/ledger validation, orchestration, verified completion and
UI still need to be connected. No historical backfill or sync acceptance.

### Ordinary payment recovery orchestration

An internal recoverPayment entry point resumes the original admission using its
BSON source snapshot, original cashier, timestamp, amount and stable row IDs.
Completion is retained before customer/sale lock release; lost completion and
release replies return the original result. Older result recovery leaves newer
admissions intact. Changed immutable sale data, tenant/branch, unknown commands
and a different cashier for unfinished work are refused. Admission refuses
malformed/1000-entry completion histories and source documents over 512 KiB before
writes. No route or recovery UI has been mounted.

Validation: 36 invoice unit tests; three real-Mongo integration suites covering
invoice guards, ordinary recovery and Books receipt projections. Ordinary recovery
covers ten committed-write interruptions, concurrent saved-result replays and
scope/source refusals, with two ledger rows and one invoice note retained. All
passed. This does not establish complete ledger concurrency protection: unrelated
wallet/ledger writers, full ledger baseline verification, authenticated recovery
UI, sync exclusion/authority and installed paired acceptance remain outstanding.
No installer or deployment was produced.

### Competing ordinary sale writes

Ordinary invoice collection now refuses active restaurant payment, correction,
return and unexpired edit reservations before acquiring payment admission. The
shared sale guard refuses Books and legacy invoice admissions. Existing model
saves, wallet updates, settlement and enabled edit-lease acquisition now include
atomic absence predicates for both admissions. Settlement reports a generic
payment/change conflict rather than incorrectly identifying every conflict as a
restaurant payment.

Validation: 182 sale/invoice unit tests pass. Real Mongo tests cover both admission
kinds, stale model saves, wallet refusal, reservations arriving between settlement
read/write, stale edit acquisition and normal unreserved wallet/edit behavior.
The existing ten-stage recovery regression passes in the same run. No extra data
fields or transport lanes were introduced. The five sync classification checks
pass but still report 12 undecided collections (including invoices, transaction,
payment); this is not cross-device acceptance. Other direct writers and customer
ledger coordination still require audit before connector activation.

### Reverse reservation checks

Restaurant payment preparation, restructure admission, transfer eligibility,
paid-bill correction admission, restaurant deletion admission and return/refund
admission now require both Books and ordinary invoice payment locks to be absent.
Books receipt admission also rejects a restaurant payment plan. These checks keep
new competing operations from acquiring an already reserved sale; existing own
operation recovery is retained.

Validation: 357 tests across captain payments, restructure locks, transfers and
sale repository pass using the owned scratch runner and existing Mongo binary.
New real-Mongo tests inject each receipt lock immediately before restaurant plan
admission and verify no plan/payment is acquired. Restructure reservation refuses
both locks. Books receipt integration rejects restaurant/legacy/correction/return
reservations and still completes its ordinary projection/recovery checks. Scratch
3COHGC/bd63vT removed and independently absent. Attribution/diff checks pass.

No sync schema or installer changes. Sale reservation coverage is improved, not
complete cross-device/customer-ledger coordination. Public connector activation,
full writer audit, ledger baseline checks, UI and installed acceptance remain open.

### Retained ordinary customer ledger

Invoice admission now retains a bounded financial ledger baseline (10000 rows,
512 KiB) scoped to the original customer/license/branch. Recovery verifies that
baseline before effects, before customer balance projection and before saving
completion. Only this command's deterministic money row and original/new sale
allocation transitions are allowed. Missing prior allocations for already-paid
sales, duplicate allocations, unrelated additions/deletions and changed financial
values fail closed. Balance comes from the verified rows, replacing an unchecked
aggregate over whatever happens to exist at retry time.

Validation: 36 invoice unit tests pass (ledger boundary mocked there). Real-Mongo
integration exercises the actual verifier, ten lost-write replies, changed/added/
deleted prior rows, and two successive partial payments plus recovery of the older
result without changing the newer balance. Owned Ph36jp/StbWdp/KqTgG0 roots removed
and independently absent. Attribution/diff checks pass.

This is detection and retained evidence, not atomic coordination of every customer
writer: a writer ignoring admission can still race between verification and a
write. Customer-wide writer integration, authoritative sync and authenticated UX
remain required before activation. Locks created without this baseline cannot be
silently upgraded into a recoverable payment. No installer/public release.

### Protect receipt rows from manual customer deletion

Customer transaction deletion now refuses invoice_id, legacy_invoice_payment_id
and books_receipt_id references even when sale_id is empty. Previously the empty
sale ID made receipt money rows look like removable manual wallet entries. Manual
row deletion uses an exact original-document predicate; a changed row returns
409 without recalculating the balance.

Validation: 141 customer-controller unit tests pass. Paired real-Mongo tests call
the actual controller, refuse recorded invoice/Books receipts, inject a receipt
reference after lookup but before deletion, and verify ordinary manual deletion.
Existing original-payment recovery checks also pass. Owned QmddAO removed and
independently absent. Attribution/diff checks pass. This is a server integrity
fix; the ledger UI still needs to hide the delete action for protected receipt
rows. Customer-wide admission and sync coordination remain incomplete. No new
persisted fields, installer or deployment.

### Customer receipt action state

The ledger renderer now shows Recorded payment and a correction hint for invoice/
Books receipt references, instead of the manual-entry delete action. English and
Arabic labels are supplied. Sale-linked rows retain a non-action link indicator;
manual entries have an accessible button with existing customer delete permission
attributes. Identifiers are encoded into the handler attribute through DOM APIs.

A bilingual narrow-screen mockup was prepared and inspected in Books before this
change. Two DOM renderer tests pass with actual language dictionaries, receipt
markers, manual action dispatch, accessible labels and markup-like identifiers.
Tests used the existing C:/Users/Kayal/POS/node_modules read-only via NODE_PATH;
no packages were installed in that checkout. Syntax, attribution and diff checks
pass. This changes an existing action state, not a navigable destination; no
universal-search destination or sync field was added. Full installed ledger visual
acceptance and customer-wide admission remain pending.

### Request identity and read-only invoice status

Payment requests may supply a lowercase UUIDv4 commandId. Completion retains the
normalized original request and cashier identity; identical completed requests
return the original result, while changed values/cashiers fail. Newly recorded
cashiers use user ID, with legacy name matching retained only for old admissions.
The normal payment controller accepts exact completed replays even after the
invoice becomes paid; it still refuses new collections on a paid invoice.

GET /invoices/:id/payment-requests/:commandId uses existing authenticated invoice
read scope and returns absent, pending, saved or other_pending without running
recovery or releasing locks. Saved results report outstanding lock release.
This is an internal API, with no new navigation destination. No recovery POST or
client request persistence is connected yet.

Validation: 36 invoice unit tests and actual-controller real-Mongo integration
pass. Tests compare all four relevant collections before/after status at ten
interruption stages, verify replay/changed-input refusal, stable cashier IDs,
read permission/branch rejection, and exact replay of a fully paid invoice.
Owned CbMjxA/z8SV82 removed and independently absent. Attribution/diff checks pass.
The new request/cashier metadata is local command evidence; it must not be blindly
replicated. Existing sync authority gaps and installed acceptance remain open.

### Explicit continuation and local request retention

POST /invoices/:id/payment-requests/:commandId/recover requires invoice read/write
access, the original cashier, and only {confirmed:true}; replacement amounts or
other fields are refused. It loads the original request and continues its saved
effects. Saved results with outstanding release also expose whether this cashier
can finish release. Unknown or conflicting state remains held.

A browser request-store factory retains scoped request identity before submission,
requires Web Locks for same-origin tab coordination, and refuses corrupt/failed
storage. Only a matching saved result with no pending release can remove the
original; stale replies cannot remove a newer request. The factory is not yet
connected to invoice payment buttons or the page asset map.

Validation: 36 invoice unit tests, four request-store tests and actual-controller
Mongo tests pass (confirmation, permission/cashier, altered body and continuation).
The Books English/Arabic recovery mockup was checked at 390px and visually inspected
before implementation. Owned PTTrtq/9VkXP3 removed and independently absent.
Attribution/diff checks pass. Next: connect the reviewed screen and persistent
request store, then exercise the normal browser flow. Local request data is not
synced business data; existing server sync/customer coordination gaps remain.

### Connected invoice payment recovery UI

The invoice asset map loads the request store and recovery controller. Record now
persists the scoped original before POST; reopening an invoice restores unresolved
requests, freezes original fields and offers read-only checking. Absent requests
can be explicitly retried unchanged, pending requests explicitly continued, and
permission/unavailable states remain held. Saved confirmation removes local evidence
only after verified completion with no outstanding release. Replies for an account
or invoice the user has left are ignored. EN/AR labels accompany the flow.

Validation: 14 browser/store/existing invoice-print tests pass. Scenarios include
lost response/reload, original-value retry despite changed form fields, permission
holds, stale replies, storage failure, pending release and invalid amount refusal.
Electron Chromium executes the production store/controller with the actual payment
strip and fixture transport: Web Locks/local storage work, continuation requires a
click and saved confirmation clears the request. This is not a running full POS
server or installed paired acceptance. Owned wUGmIR removed and independently
absent. Existing POS dependencies were read-only via NODE_PATH for DOM tests.
Syntax/attribution/diff checks pass. No new navigation destination or synced fields.

Unresolved requests remain held if the server rejects their original values; a
server-confirmed stop/replacement protocol is still needed for that case. Customer
writer coordination, authoritative sync and installed paired acceptance remain open.

### Stop before replacement for issued invoices

An authenticated confirmed stop records the original request ID on the sale using
an exact-document compare. Admission checks those retained stop records and uses
the same document comparison: stop and payment admission cannot both win. Admitted
or completed requests cannot be stopped. Repeated stop/status returns the saved
outcome, including after a lost reply. History is bounded and never silently pruned.

The EN/AR recovery screen offers Stop only for an absent request on an issued
invoice. After checking a confirmed stopped outcome, Review a new payment clears
only that original local request and reopens the invoice; it never submits new
money. Late confirmations cannot clear newer requests. The mockup was extended
and checked before implementation.

Validation: 11 browser/store tests, 36 invoice unit tests and real-Mongo tests pass.
Mongo coverage includes both stop/admission race orders, lost stop reply, admitted
payment refusal, controller confirmation/permission checks and delayed payment
refusal. Owned M8NCzu/bec3Wv/gPCwkU cleaned and independently absent. Attribution/
diff checks pass. Local stop history must remain with its authoritative payment
installation; sync integration is still unresolved, so no deployment is claimed.

Limitation: a request rejected before invoice issuance has no sale to serialize
against. It remains held; invoice-level stop/admission coordination is still needed.
Customer-wide payment coordination and installed acceptance also remain open.

### Invoice-level issuance admission and draft request stopping

Issuance reserves the scoped original invoice before building/booking its sale.
Draft edits, cancellation, deletion and receipt admission refuse this reservation.
The marker moves from preparing to booking before the sale engine is called, then
to booked with its acknowledged sale ID. Preparation failures release only their
own preparing marker. Unknown engine outcomes remain held; retries do not book a
second sale. A booked result can verify its original scoped sale, repair the invoice
mirror and release admission without invoking the sale engine again.

Draft request stops now serialize with issuance on the invoice document. Payment
issuance checks its command ID against retained invoice stops; receipt collection
also checks them after later manual issuance. The existing EN/AR absent-request
stop/review flow applies to a draft when the server confirms eligibility. Invalid
request IDs are rejected before issuance. Status identifies issuance_pending.

Validation: 44 invoice unit tests and three paired Mongo integration suites pass.
Issuance integration uses actual Mongo/repositories and a fixture sale engine:
concurrent calls, preparation failure, unknown engine result, acknowledged mirror
recovery, mutation guards, both draft-stop/issuance race orders and delayed stopped
payment refusal. This does not prove the complete real stock/accounting engine's
restart behavior. Owned 9kimgv/wCZWnV cleaned and independently absent. Attribution/
diff checks pass. New issuance/stop metadata is authoritative local command state;
invoice sync remains unresolved and no installer or deployment was produced.

Remaining: recovery UI for issuance_pending and durable proof/recovery of unknown
sale-engine effects, all customer writers, authoritative sync and installed paired
acceptance. Earlier lack of any pre-issuance stop is superseded; an issuance that
has entered booking is still held rather than cancelled or silently restarted.

### Finish acknowledged issuance without collecting payment

The original request/cashier is retained on issuance admission. Recovery-only
issuance refuses new booking, wrong request/cashier and unacknowledged engine
outcomes. Its authenticated confirmed endpoint is connected to an EN/AR action:
finish the original mirror, then check the payment separately. It never submits
money automatically. The original draft payment values are also retained on the
invoice before issuance and verified on later issue/payment retries.

Validation: 44 invoice unit tests, 12 browser/store tests and two standalone-Mongo
suites pass. Actual controller/Mongo tests verify original request/cashier checks,
no ledger money from mirror completion, changed draft-value refusal, separate
subsequent collection and no second sale-engine invocation. Issuance uses a fixture
sale engine; full stock/accounting engine recovery is still not established. The
mockup's acknowledged/unknown issuance states pass EN/AR checks. itwMYV/NwQgDu
scratch removed and independently absent; attribution/diff checks pass.

Invoice request/issuance metadata is local command evidence. API filtering and
cross-device authority/sync require audit before activation; no installed or
production acceptance is claimed. Unknown engine outcomes remain held.


### Public API response boundary for local receipt evidence

General v1 list/detail/customer-update responses now exclude local payment locks,
effects, saved results, stop records and issuance request snapshots. Invoice
controller responses apply the same boundary without changing stored records,
business balances, custom fields or the dedicated recovery status/actions.
This is response filtering, not a replication or cross-device ownership protocol.

Validation: 55 unit tests and three standalone-Mongo integration suites pass.
HTTP checks cover both v1 aliases, customer update/create whitelist behavior,
permission refusal, invoice responses and unchanged stored evidence. Authentication
context and the issuance sale engine are fixtures; live authentication, real engine
restart and installed pairing remain unverified. Owned scratch IwQKPn was removed
and independently confirmed absent. Legacy API endpoints outside invoices/v1 and
Gateway/agent transport still require audit. No build or deployment was made.


### Legacy customer record boundary

Customer detail/list/search/tier and create/edit/preferences responses now remove
local receipt/issuance evidence without changing stored records. Ordinary customer
edits reject reserved recovery keys and dotted child paths before calling the
service. Receipt references on the separate ledger response remain available for
its protected-payment UI; this is not a global serialization filter.

Validation: 172 customer controller tests pass. Standalone Mongo HTTP integration
verifies customer read, all reserved-key and child-path refusals, ordinary name
editing, retained balances and unchanged stored recovery evidence. The first run
exposed an invalid fixture user ID; corrected to a valid BSON identity. Both failed
and passing scratch roots (wRzEIN/Uu8Zty) were removed and independently absent.
Authentication context remains a fixture. No stored schema or sync lane changed;
Gateway/agent authority, remaining legacy sales/ledger surfaces and coordinated
manual wallet writes remain open. No application was packaged or deployed.


### Legacy sale view response boundary

Sale detail (including wrapped/bare service responses and failed-result data),
return detail and recent-sale JSON-string responses exclude local recovery fields.
Amounts, line items, custom fields and the legacy recent-sale response format are
preserved. Stored records and internal repository recovery evidence remain intact.

192 sales-controller tests pass. The expanded standalone-Mongo HTTP suite passes
through actual sale detail/return controllers and repositories, checking preserved
amounts and unchanged stored evidence. Authentication remains a fixture; recent
sales is covered at the mocked-service controller boundary. Scratch 6LHP46 was
removed and independently absent. This changes transport presentation only; legacy
change feeds, other export/ledger paths and Gateway/agent ownership still require
audit. It does not establish installed paired acceptance or real stock recovery.


### Customer edits and deletion versus receipt admission

Ordinary repository updates now reject reserved recovery keys (including dotted
paths) and atomically require both Books and invoice payment reservations to be
absent. A nonmatching update is an error, not an apparent successful edit. Single
and bulk customer deletion refuse existing reservations and delete only exact
original customer snapshots, protecting a reservation acquired during backup.
Partial bulk deletion reports how many were deleted and says changed rows were kept.

460 customer repository/service/controller tests pass. Standalone Mongo integration
checks locked edit refusal, normal editing after explicit fixture release and both
delete race paths with a reservation inserted during backup. Stored balances and
locks survive refusal. The backup snapshot is intentionally retained after a race;
the normal-delete check explicitly removes that fixture backup before retry, so it
does not establish automatic backup-conflict recovery. That recovery remains open.
Scratch sGBlrG/60NOY1 removed and independently absent. No new persisted fields or
sync lanes; authoritative cross-device coordination remains unverified. Manual
wallet addition/deletion still needs durable original-request admission and UI
recovery. This guard does not complete that workflow or installed acceptance.


### Exact original customer backup retry

Customer deletion now reuses an existing backup only after comparing the complete
original BSON data (excluding the two deletion metadata fields). A different
snapshot remains held; no backup is overwritten. Bulk duplicate-key recovery
verifies each existing original and saves missing rows before attempting deletion.
Unknown insert errors still stop the attempt; a later explicit retry verifies the
saved original. Original deletion cashier/timestamp are retained.

132 repository tests pass. Real Mongo checks cover a committed backup with lost
reply, unchanged retry, changed-balance refusal, mixed existing/missing bulk backups
and the earlier single/bulk receipt-admission race followed by successful retry
without manually removing backups. Scratch 2tvxRv removed and independently absent.
The prior limitation for an unchanged retained backup is closed. A genuinely
changed customer still requires review; full original-request recovery after the
customer deletion itself, manual wallet writes and cross-device authority remain
open. This adds no persisted schema or sync lane, and does not establish deployment.


### Manual wallet original-request engine (not mounted)

Prepared and verified an EN/AR 390px recovery mockup for manual wallet addition and
removal: saved-result checking, explicit unchanged continuation, changed-ledger
hold and unavailable-connection state. Design-only controls are labelled. Added
an unmounted original-request engine retaining request/cashier identity, a customer
reservation, full bounded original ledger evidence and deterministic entry IDs.
Completion saves the result and releases the reservation in one customer update.
Saved results are historical outcomes, not promises of the current wallet balance.

Real standalone-Mongo tests pass for committed insert/delete/completion reply
losses, exact retry, duplicate concurrent delivery, different cashier/request
refusal, existing receipt lock refusal, protected invoice-entry deletion and
unrelated-ledger-change hold. Status does not change the stored customer. Design
interaction checks and Arabic screenshot review pass. MvfJTV/46gaJY/X1tQSi scratch
removed and independently absent; retained screenshot is small.

This is NOT a connected or accepted feature. Before mounting: connect scoped
read/write-authorized API routes and original UI storage; add reciprocal admission
to all receipt/legacy wallet/customer writers; filter wallet_entry_lock and
wallet_entry_requests from ordinary responses and reject client writes; establish
authoritative local-only sync behavior. The engine currently supports two-decimal,
single-branch ledgers only, max 10,000 rows/512 KiB and 100 completed requests; history
archival and broader currency/branch support are outstanding. Uncoordinated writers
can still race ledger verification. No live legacy route uses this engine yet.


### Reciprocal wallet guards and ordinary response filtering

Invoice customer admission atomically excludes wallet_entry_lock; Books receipt
customer admission rejects any present wallet lock, including malformed/null
markers. Customer repository edits and single/bulk deletion also refuse that lock.
wallet_entry_lock and wallet_entry_requests are reserved API fields, so existing
v1/invoice/customer/sale response filters and customer edit-key validation include
them. Dedicated request-engine status still returns the original reviewed request.

348 unit tests and four standalone-Mongo suites pass. Invoice refusal releases its
sale admission without money; Books receipt refusal leaves customer admission
unclaimed. HTTP tests verify wallet fields are private and cannot be overwritten.
The first combined run found reused fixture directory names; the wallet suite now
owns a distinct directory. mmWwbx/O5LS3f scratch removed and independently absent.

The engine remains unmounted. Legacy wallet add/delete, other sale/customer ledger
writers, authorized API/UI connection and authoritative sync are still required.
These guards do not prove all writers are coordinated. No production schema change,
installer, external service activation or release was performed.


### Wallet request HTTP adapter (not registered in production)

Added a router factory requiring authentication middleware and an authenticated
request database. Business/branch come from server context, customer from the path;
branch membership and business consistency are checked. Reads require customer
read, additions require write, removals require delete. Owners/admins retain their
established authority; other roles need explicit effective customer permissions.
Recovery accepts only confirmed:true, checks the saved action permission, and
continues the original request without accepting replacement money fields.
Expected conflicts return 409; unknown outcomes return a generic 503 preserving
the request. No global/default database fallback or controller initialization.

Standalone Mongo plus actual Express tests pass for read/write/delete separation,
missing auth/database, wrong tenant/branch/cashier, confirmation/body validation,
readonly status, unchanged recovery and a lost insert reply through HTTP. Fixture
middleware supplies identity; live authentication/session lifecycle is unverified.
The first test exposed a controller-import database side effect; removed by using
the shared access resolver directly. NCtgd0/DUFpMW scratch removed and independently
absent. The adapter remains unregistered until browser storage/recovery, legacy
writer replacement and authority/sync acceptance are ready together.


### Browser wallet original storage and recovery component

Added a scoped localStorage/Web Locks store and EN/AR DOM recovery component.
Preparation persists before any send, concurrent tabs preserve one original,
reopening never posts, absent status permits only unchanged retry and pending
status permits confirmed original recovery. Completion verifies request ID, action,
normalized original details and entry identity before clearing local evidence.
Late results after account changes are ignored. Corrupt/unavailable storage holds
submission. Completed-result copy asks for a refreshed ledger rather than displaying
its historical balance as current. Server saved results now include the normalized
original request for that check.

10 wallet store/browser tests pass (jsdom/fixture transport, not installed UI).
Five existing invoice-store tests also passed with the new store. Actual Express/
Mongo recovery tests pass with the expanded result contract. Scratch nNGn3D was
removed and independently absent. Component files are not yet registered in the
normal customer page: the legacy wallet writer replacement and remaining shared
writer guards must ship together with route/UI integration. Live browser/Web Locks,
installed pairing, complete currency support and cross-device authority remain open.


### Wallet evidence validation and remaining writer audit

Wallet admission/status/recovery now reject malformed/null reservations, malformed
or duplicate completed request history and contradictory saved states. Soft-deleted
customers are excluded from the scoped query. Stored results must contain the same
normalized request/action and usable entry identity; uncertainty cannot be treated
as an absent request. Standalone Mongo checks pass for these refusals with unchanged
customer/ledger evidence, alongside HTTP recovery coverage. Scratch vQCztB removed
and independently absent.

The next writer integration is concrete, not a generic sync task:
- customers.controller transaction inserts a ledger row then separately aggregates
  and updates balance; deleteTransaction deletes then separately recalculates. Both
  must use durable original-request admission, not an unlocked preflight read.
- sale.service processSale writes partial-customer allocations after sale/register
  effects; admission must happen before those effects and persist across uncertain
  outcomes. Adding a late wallet-lock check would leave a partially committed sale.
- sale.repository salesPaymentCloseModel changes sale, allocation and wallet in
  separate writes; it needs original identities and customer admission before the
  first sale mutation, including batch outcomes.
- sale.repository deleteSales removes transaction rows and separately recalculates
  customer balances; cancellation recovery needs the same shared ownership rule.

The unmounted wallet route cannot be enabled merely because its own tests pass.
Normal-page integration remains paired with these writer changes and live authority
verification. No application build or release was made.


### Manual-entry compatibility and input validation

The live legacy manual-entry controller now validates customer ID, a finite positive
complete decimal amount, in/out type and a valid supplied date before database
access. It no longer accepts a numeric prefix from malformed text or inserts NaN
and invalid dates. Valid decimal amounts retain their value without imposing AED's
two-decimal limit on the general POS path.

194 controller tests pass, including preserved three/four-decimal inputs. Actual
Mongo HTTP checks prove invalid requests leave customer balances and ledger rows
unchanged. Scratch sbvOZt removed and independently absent. This is validation only,
not shared admission or recovery. Compatibility evidence confirms that connecting
the current two-decimal wallet engine to every legacy manual request would narrow
existing functionality; monetary precision must be reconciled before replacement.
No new persisted field or sync lane and no app release.


### Exact decimal compatibility for wallet recovery

Removed the unmounted engine/browser store's two-decimal restriction. Arithmetic
now sums the decimal values of stored finite JavaScript numbers using scaled
integers, without currency inference or rounding. Existing three/four-decimal and
small decimal originals survive storage/reload. Input strings that would lose
precision when converted to the existing numeric storage format are refused.
Expected totals are checked for exact representability before customer admission
or ledger mutation. Legacy balances that disagree with the exact ledger still hold
for review; no silent migration or balance rewrite is performed.

13 decimal/store/browser tests pass. Real Mongo checks verify .1+.2=.3,
four-decimal addition/removal and unrepresentable-total refusal with unchanged
customer/ledger. Real Chromium/HTTP/Mongo two-window/reload/lost-reply/removal test
now uses 25.1234 and passes with preserved balances 25.1234 -> 40.1234 -> 25.1234.
Auth remains a fixture. 80nyqh/qZ15UW scratch removed and independently absent.

The general decimal compatibility restriction is closed for finite numeric ledger
values within the storage range. Currency conversion, Decimal128 migration and
reconciliation of already drifted legacy balances are not implemented. The engine
is still unmounted pending legacy writer coordination and normal-page integration;
branch restrictions, history archival and sync authority remain open.


### Customer page adapter prepared (not registered)

Added an explicit page adapter around the real customer add-entry form and existing
manual-deletion confirmation. It fetches scoped customer identity before opening,
retains/fixes original values after an uncertain reply, refreshes current balance
from the server after completion and refuses stale customer/user/branch actions.
Invalid unsaved input remains editable. The original page functions can be restored
by uninstalling the adapter. It is not added to pages_css_js_map yet.

Three tests pass using actual customers.js and customer modal markup in jsdom.
Transport, autocomplete and phone widgets are fixtures. Tests cover four-decimal
form submission/lost reply/reopen, explicit saved-result check/current-ledger
refresh, manual deletion confirmation, changed customer/branch refusal and invalid
input. Store/recovery companion tests also passed during the work. No temporary
profile/database created by these DOM tests. Full live route/page registration,
legacy writer replacement and authority/sync acceptance remain open.

### Cumulative legacy settlement regression

Legacy settlement now retains prior allocation (40 + 65 = 105), validates the selected customer and pending amount, rejects ambiguous allocations, and compares original sale/allocation snapshots at writes. The paired Books real-Mongo payment-admission test and 338 POS repository/controller unit tests pass. This remains sequential settlement without durable customer-wide admission/recovery; wallet adapters remain unmounted and no installed or release acceptance is implied.

### Server wallet settlement preflight

The entire selected batch is checked before writes: scoped customer, no active or malformed reservation, unique sales, original allocations, exact customer/ledger agreement and enough credit. Cross-branch ledgers are held. Completion uses exact decimal balance and compares the original customer snapshot. Paired standalone-Mongo tests cover no-write refusals, decimal settlement and late customer change; 338 POS unit tests pass. The late-change test demonstrates remaining partial sale effects when customer completion is refused. Durable shared admission/recovery is still required; no wallet activation or release acceptance.

### Durable batch settlement coordinator (not activated)

customer-wallet-settlement retains a scoped original request, actor, customer/ledger/sale snapshots and deterministic effects in wallet_settlement_journal. It reserves customer and sales with wallet_entry_lock, records applying before financial writes, resumes exact effects, verifies balance and durably completes before releasing reservations. Historical results do not rewrite later records. Dedicated standalone-Mongo tests pass 14 committed-write lost replies, concurrent replay, original actor/request checks, exact decimal settlement and drift/result-corruption refusal.

This engine is not connected to the live settlement endpoint. Invoice-linked sales are held before writes; original invoice/quote mirrors, stopping unaccepted requests, remaining legacy sale-writer guards, UI/route integration, sync/backup ownership and installed acceptance are still required. The journal is local execution evidence, not authority for replay on another device.

### Stop before reservation begins

A prepared request now atomically chooses stopped or reserving before any record reservation. Stop is original-actor scoped and replay-safe, including a lost acknowledgement. It permits replacement only when stopped; reserving/applying/completed requests require original recovery. Controlled real-Mongo race tests cover both winners, stopped replay and fresh replacement, alongside all 15 write-interruption checkpoints. This does not release partial reservations or activate the coordinator; invoice/quote integration and remaining writer/UI/sync work remain open.

### Settlement document mirrors (source only)

The coordinator now captures invoice and quotation originals, including direct quotation links, and reserves/applies/releases their deterministic mirrors with the batch. It preserves printed totals, lines, terms and payment notes while tracking the sale total separately. Missing/cancelled/reserved documents, differing payment mirrors and conflicting links are refused before writes. Already converted matching quotations retain their conversion date.

Dedicated real-Mongo tests pass all 21 linked-document write interruptions plus the 15 ordinary checkpoints; retained 104.85 printed/105 sale totals, replay, direct quotation history and changed-document holds are verified. Live legacy writer guards, route/UI integration and sync/backup ownership are still required before activation. No production or installed acceptance is implied.

### Ordinary document writer admission

Invoice repository edits, payment mirrors/notes, cancellation, sharing and deletion now refuse wallet_entry_lock. Quotation edits/share/delete and transitions do likewise; transitions compare the scoped original and check matchedCount so late reservations cannot be reported as successful conversions. Real Mongo tests exercise 15 operations unreserved and reserved with object/null evidence, plus reservation between quote read/write. 72 invoice/quote repository tests pass. Direct issuance and remaining sale/customer writers, authenticated integration and ownership review remain open; the settlement coordinator is not activated.

### Sale/payment reservation guards

Ordinary sale saves, wallet updates and legacy settlement, restaurant payment/restructure/transfer, paid-bill correction and deletion admission now refuse wallet_entry_lock. Books receipt reservation/mutability and ordinary invoice payment admission/status/stop do likewise, including null lock evidence. Nine POS suites pass 496 regression tests; two paired real-Mongo receipt suites pass held and late-admission cases; 14 paid-edit integration cases include no-change correction/deletion under wallet ownership. Remaining direct customer-ledger writers and activation/authority work remain open.

### Legacy manual wallet reservation checks

Manual add/delete reject unavailable or reserved customers (wallet, Books receipt and invoice receipt, including null locks). Balance completion compares the original customer; conflicts after a ledger effect return 409 and preserve the concurrent customer change. Real HTTP/standalone-Mongo tests verify ordinary add, held add/delete no-writes and both late-change paths. 194 controller tests pass. These legacy paths remain sequential and still need stable request/recovery integration before the wallet package is activated.

### Settlement HTTP boundary (not registered)

The explicit router factory requires authentication middleware, authenticated req.db, scoped business/branch/customer/cashier and effective customer read/write permissions. Mutations require confirmation; recovery/stop accept no replacement payload. Expected conflicts are 409; uncertain storage outcomes are sanitized 503 retaining the original request. Real HTTP/Mongo checks cover permission/scope denial, confirmation, actor ownership, replay, stop and lost committed-allocation acknowledgement recovery. Authentication is a fixture; live registration and production login acceptance remain open.

### Settlement browser original storage

The bilingual recovery mockup is verified in the paired Books checkout (native Chromium, 390/960 widths, gold/green/dark, stop confirmation/race; screenshots visually inspected). The new browser store retains scoped UUID/selected sales before sending, serializes tabs through Web Locks, preserves exact numeric inputs and blocks replacement until verified saved/replaceable-stopped results. Four Node tests pass using simulated storage/locks, including reload, scope isolation, stale results, corruption/quota/silent failure and decimal inputs. Native browser persistence and component/page wiring remain required before activation.

### Settlement recovery component

Added the EN/AR DOM component around the retained browser request and HTTP adapter contract. Reopening is read-only; pending phases gate continuation, only prepared permits a second explicit stop confirmation, and reservation races keep the original. Matching saved/stopped results release storage; ledger refresh is a separate action and displays historical balance as such. Late account/branch replies and changed originals are ignored/held. Five jsdom tests pass with fixture transport/locks: lost reply/reopen, Arabic original-only continuation, stop/race, stopped refresh/absent retry and changed evidence/scope/storage. Native browser/HTTP acceptance and customer-page registration remain open.

### Native settlement browser verification — 29 November

The paired Books verifier now passes actual Chromium two-window Web Locks/localStorage and reload against this store/component/HTTP adapter and isolated standalone Mongo. Lost browser and committed-allocation replies recover without duplicate charges, Arabic continuation uses the retained request, and prepared stopping requires confirmation without moving money. Exact allocation/balance and released reservations are checked. Authentication remains a fixture; production login, customer-page registration and installed acceptance remain open.

### Customer settlement page adapter

An explicit installer now connects scoped customer/sale reads, literal sale labels, manual selection and the reviewed recovery component to the actual customer settlement hooks. Uncertain originals freeze selection; reopening sends nothing; saved/stopped outcomes require explicit current-ledger refresh. Late account/branch/customer replies are ignored. Two tests use actual customers.js/modal markup with fixture transport/plugins; 11 combined settlement browser tests pass. The adapter is not registered in pages_css_js_map. Production authentication, remaining direct writer coordination and installed acceptance remain open.

### Recovery when the sale list is unavailable

The customer-page adapter now opens retained recovery immediately after the authenticated customer lookup, before fetching the current sale list. It reveals the recovery panel and clears stale selections/balance display, so a failed sale-list request cannot hide original-result checking or show an old balance as current. A third actual-modal jsdom test covers a previously hidden panel, failed list fetch and successful explicit saved-result check without another submission. All three page tests pass. Customer lookup, transport and login remain subject to the existing acceptance limits.

### Quotation response privacy

Ordinary quotation success responses now use the existing local-accounting-field filter, matching invoices. Actual HTTP/Mongo single/list checks verify local reservation/effect metadata is omitted while literal terms, customer custom fields and stored BSON originals remain unchanged. This does not alter recovery API responses or establish replication authority.

### Settlement sync ownership audit — 29 November

Classified wallet_settlement_journal as local-only: original cashier requests, financial snapshots, admission phases, stopped tombstones and replay results remain with the accepting installation. Other devices must query an authenticated read-only owner endpoint; they must not execute copied commands. All six classification tests pass after the previously missing journal entry was added.

Read-only inspection of Gateway checkout cloud-owner-gateway-20261126 at 7cec05e found sales/customers in sync scope and apps/sync-agent/src/local-item-receipts.js publicDocument exclusions only for users/items. Its replaceSyncedDocument falls through to whole-document replacement for other collections; Gateway routes/sync.js also delegates incoming writes to that replacement boundary. No wallet/Books/invoice payment-field handling was found in those inspected files. This is source evidence for that checkout, not installed-agent or deployed-Gateway verification. No changes were made there.

Before activation: coordinated Gateway/agent filtering must prevent exporting local execution evidence; inbound updates must not erase or overwrite an owned financial original; competing cloud/till commands need a verified owner protocol; journal backup/restore must retain identity without enabling replay under a second authority. Verify outbound/inbound/reconnect/duplicate/branch cases plus stopped/completed and partially applied requests. Collection classification alone does not satisfy those requirements.

### Settlement installation binding — 29 November 2026

The unmounted batch-settlement engine now requires a protected installation
identifier, stores it in each original journal and reservation, and checks it for
status, retry and stop. A copied journal cannot be resumed by a different host
identity. The HTTP adapter obtains identity only from the existing host-injected
Books runtime and refuses integration tokens; request data cannot select it.
Unavailable/restart-required runtime refuses access without financial writes.

Real standalone-Mongo interruption tests pass with foreign-host status/retry/stop
refusal and HTTP restart/token checks. Native Electron recovery still passes with
actual HTTP/Mongo, two windows, lost responses, Arabic continuation and explicit
stop. Identity and user authentication are fixture-injected in those tests.
This does not establish distributed financial authority: browser request scope,
authenticated owner discovery, copied-history adoption, every legacy writer and
installed pairing remain activation requirements. Pre-binding unmounted fixture
journals are not automatically trusted or assigned to a new host.

### Browser settlement authority — 29 November 2026

The unmounted settlement page now reads an authenticated installation context and
binds its original browser request to that authority. The storage slot remains the
same per business/branch/cashier/customer so a changed authority or legacy unbound
record holds the original rather than creating a second request in another slot.
Every HTTP action supplies the expected authority; mismatch is refused before
journal lookup or writes. Every result includes the actual authority, and the view
rejects a foreign or unbound result, including absent results and terminal replies.

Fourteen store/component/page tests pass, plus the real-Mongo interruption/HTTP
suite and native Electron HTTP recovery. Native identity/authentication remain
fixtures. Shared payment authority, authenticated owner discovery, cross-origin
request recovery, copied-history adoption and installed acceptance are still open.

### Manual wallet installation binding — 29 November 2026

Manual add/remove recovery now requires protected host authority in its engine,
active reservation and completed history. Another installation cannot read or
resume the same original, whether pending or completed. HTTP context comes from
the host runtime; scoped tokens, unavailable authority and mismatched expected
identity are refused. Browser storage holds foreign/legacy originals in the same
slot; every response, including absent, must match authority before recovery or
cleanup. The existing customer form loads authenticated identity before enabling
entry. Routes and page installer remain unregistered.

Sixteen store/component/page tests pass, plus real-Mongo interrupted add/remove
and HTTP ownership checks and native Electron HTTP recovery. Native authentication
and host identity use fixtures. This is recovery ownership, not a cross-device
spending authority: shared writer admission, owner discovery, cross-origin recovery,
backup adoption and installed POS/Books acceptance remain open.

### Partial-sale deletion wallet preflight — 29 November 2026

Sale deletion admission now checks the original scoped customer for partial sales
before acquiring sale admission or changing wallet allocations. Missing/deleted
customers and present wallet/Books/invoice payment reservations, including null,
refuse deletion. Fifteen real-Mongo correction/deletion checks and 146 existing
sale-repository regressions pass. This is a pre-existing reservation check only;
a reservation racing later deletion still requires shared customer admission and
durable deletion recovery. Do not use this result to activate wallet routes.

### Desktop protected identity provider — 29 November 2026

Desktop startup now passes a lazy, read-only identity provider to the API runtime.
The provider persists an explicitly prepared random authority using Electron OS
safeStorage encryption, exclusive creation and file flush. Missing identity is not
created during startup. Corrupt/unreadable evidence is never regenerated. A changed
identity after first use requires restart. Plaintext-only storage backends are
refused. API restart in the same process retains the original attached provider.
The provider is included beside main.js through the package allowlist.

A native Electron test using actual Windows encryption passes explicit preparation,
reopening, changed-file hold, corruption retention and unavailable-backend refusal.
Twelve startup-auth/resource-layout regressions pass. No installer was built and no
user identity file was created. Explicit first-time setup UX, copied-profile/backup
adoption policy, server edition key storage and installed startup acceptance remain
open. This provider alone does not enable payment routes or shared spending.

### Explicit installation preparation API — 29 November 2026

GET/POST /books-installation (and /api/books-installation) is mounted through
existing protect middleware and global CSRF handling. Branch-write context and
matching tenant/branch are required; integration tokens are refused. GET inspects
without creating files. POST accepts only confirmed:true and prepares the protected
identity idempotently. Replies are no-store and sanitized; replaced/corrupt files
stay held. The host capability supplies preparation and inspection directly,
without accepting identity/path/encryption options from HTTP.

Native actual-OS-encryption HTTP checks pass permission/confirmation refusals,
no-write status, saved-state retry, restart and corruption. Seven existing receipt
runtime/context checks and four resource-layout checks pass. HTTP authentication
in the native test is injected; full protect/CSRF and installed setup are not yet
accepted. A bilingual consent/recovery mockup has passed native mobile checks;
production screen wiring remains open. No payment routes or Books business are
enabled by installation preparation.

### Desktop installation setup panel — 29 November 2026

Desktop Settings > Integrations now loads the reviewed English/Arabic setup panel
through the normal asset map. It checks status on opening, requires explicit
consent before preparation, and offers read-only checking after uncertain replies.
It does not reset identity, enable payments or claim a business is connected.
Account/branch changes ignore stale results; reopening replaces the old component.
The existing token/webhook/connector controls remain in place. The web POS panel
is hidden because its protected server identity provider is not yet implemented.

Three DOM checks pass consent/lost response, Arabic refusal states and stale-view
handling. The actual component also passes native Electron + real HTTP + Windows
encryption: lost committed POST reply, Arabic read-only recovery, exactly one POST.
Transport identity/authentication are fixtures. Full logged-in shell, CSRF and
installed-app acceptance remain required; no build/deployment was made.

### Settings handler integration verification — 29 November 2026

Two additional DOM checks load the actual Settings HTML, complete settings.js,
actual jQuery validation library and the setup component, then invoke the normal
Integrations tab handler. Desktop consent/error/reopen and branch-switch refusal
pass; token and webhook reads continue. Web mode retains the existing integration
controls without offering desktop preparation. Non-setup reference transports and
unrelated timezone/phone/date helpers are fixtures. This is real handler wiring,
not an installed full-shell or visual acceptance claim.

### First-preparation original-record inventory — 29 November 2026

Desktop first preparation now audits the complete accessible local Mongo instance
before creating a protected identity. It requires full database enumeration (not
an authorized-databases subset), then checks execution journals, connector settings,
local accounting evidence and recycled originals across business databases. Existing
records, malformed inventory, denied reads or timeouts hold preparation without
replacing the identity. An already prepared identity is re-read without attempting
adoption or re-running first-time inventory.

Actual standalone-Mongo checks pass ordinary records, twelve original-evidence
cases in another shop, no-write refusal and unavailable inventory. This restores
a recovered acceptance requirement missed by the initial identity-provider wiring.
The inventory is read-only, not an atomic exclusion against concurrent restore or
legacy writes; installed database privileges and concurrent adoption remain open.
No public application was deployed, and no customer inventory was scanned.

## Outbound Books pairing credential (internal)

src/books-pairing-identity.js creates a separate Ed25519 key and installation UUID only through explicit prepare. Electron safeStorage must be available and must not use basic_text. The encrypted file is local to the supplied profile directory, never a business collection, and is not part of collection-based backup-manager exports or database sync. Keep it outside cloud-shop transfer bundles when wiring the sender. No private Gateway code is included.

Only the public identity and a purpose-bound pairing signature leave the helper. A claim signs the exact HTTPS issuer, workspace, invitation digest, command, claim ID, installation, licence and branch. Raw private key and invitation secret are not returned. This is proposed-key possession, not proof of shop ownership or accounting authority; the normal authenticated POS settings route must supply the authorized shop/branch and require owner confirmation before sender wiring.

Unreadable, corrupt, replaced or removed prepared keys are not silently recreated in the same process. A fresh installation/key must go through a new owner-approved pairing. The helper is not wired into main/settings or network delivery yet. Unit tests cover protection refusal, stable reopen, deterministic original signatures and tampering; a separate Books native Electron check verifies Windows safeStorage and compatibility with its claim verifier. No installer changed.

### Retained outbound claim sender (internal)

src/books-pairing-sender.js accepts a trusted host-supplied HTTPS origin and shop/branch scope. It writes an encrypted immutable original before sending, signs with the protected identity, forbids redirects/browser credentials, applies a timeout and caps reply bytes. An explicit retry sends the same retained proof. A matching claimed response is stored separately and returns awaiting_owner, never connected. Reopen alone does not transmit. Changed invitations, corrupt originals and mismatched replies cannot replace the saved request. The module has no clear/replace action yet; reconciliation after owner confirmation, cancellation or expiry is still required before enabling the settings flow.

The request/result files remain local profile credentials and must not enter business sync, export or cloud-shop transfer bundles. No database fields or existing POS money writes changed. Unit tests cover lost replies, reopen, same-body retry, mismatched branch, no resend after saved result and corrupt-file refusal. Books integration also exercises this public sender against its real pairing HTTP endpoint using an explicit loopback transport adapter; this is not production TLS or installed sender acceptance.

The retained sender now has explicit check(): it sends the same original proof to the status endpoint and validates the workspace/command/claim hash, known state, connection identity and server timestamp. It can report awaiting_submission, awaiting_owner, approved, cancelled, expired or revoked without replacing the original or resubmitting a claim. These current answers are not cached as transfer authority; inspect() remains the saved claim outcome. Unknown/mismatched replies preserve all files. Replacement/acknowledgment after terminal status is still unwired.

### POS authentication and host boundary

/books-pairing (also /api/books-pairing) is mounted behind normal POS authentication. GET inspects local state; prepare/submit/check POST actions require explicit confirmation. The runtime derives database, native licence ObjectId and branch from validated tenant context, requires integration-management permission, rejects API-token principals, and refuses caller-selected scope. A WeakMap holds the host capability; app.locals cannot substitute it. src/server.js accepts an optional booksPairingHost; existing main startup supplies none, so pairing remains unavailable until explicit composition/settings integration.

src/books-pairing-host.js binds one exact HTTPS origin and protected identity. Pending requests are separated by a hash of database/licence/branch, outside business storage. Invitation origin must match before key preparation. Native safeStorage checks verify host preparation, issuer refusal and separate-shop state. HTTP route tests use injected authentication context to inspect the boundary; the separate normal POS startup/login/wallet regression passes without a pairing host. No source transfer or public build enabled.

### Development pairing settings (29 November 2026)

Settings > Integrations now contains an English/Arabic Books cloud invitation screen and permission-filtered universal search destination. Development Electron can explicitly opt in through BOOKS_PAIRING_ORIGIN (exact HTTPS Books origin). Packaged applications do not enable this host. Saving requires consent; sending and checking are separate explicit actions. Reopening reads the protected original locally without sending. Shop, branch and device fingerprint support owner comparison. Pair approval does not enable source transfer.

The UI persists no new browser or business-collection fields. Identity and original command remain protected installation-local files scoped by database/license/branch; they must not replicate to other tills. Another till prepares its own invitation. Owner approval/revocation remains authoritative in Books. Transfer-bundle exclusions, production composition and installed paired acceptance remain open.

Local checks: pairing UI recovery and branch isolation, actual Settings token/webhook coexistence and web exclusion, universal search navigation/permissions, protected runtime API routes, and Electron native identity/host verification passed. This is source verification, not released or installed acceptance.

Closed invitation recovery: the explicit replacement control sends the original command ID. The host obtains a fresh authenticated status and only retires cancelled, expired or revoked invitations. An encrypted append-only marker points to the next generation; original requests/results remain untouched. Old command retries cannot retire a new invitation, and previously retired commands cannot be prepared again. Missing/unconfirmed replies preserve the current request; corrupt retained history refuses further actions. These files remain installation-local and are not a shared business-data sync lane. Seven focused POS checks and the real local Books pairing integration passed, including refusal while approved and replacement after revocation. Source tests do not establish installed or live acceptance.

Signed source envelope (29 November): the protected pairing identity can sign one bounded accounting-source record for an exact HTTPS issuer, connection, workspace, shop and branch. This is a separate signature domain from invitation claims. It refuses mismatched source scope and retains the original source JSON bytes. No renderer signing API, background dispatcher or transfer control is enabled by this helper. Local Books HTTP/Mongo tests verified signatures from this POS source, concurrent identical receipts, changed-command-content rejection, wrong-branch rejection and denial after revocation. Windows Electron safeStorage signed and verified both claim and source envelopes. The source envelope itself is transient; persistent POS sending/recovery and installed acceptance remain pending. Existing sync ownership is unchanged.

Durable source sending (29 November): books-source-queue persists the exact signed envelope under Windows protection before transport. Re-enqueue of a connection/source/revision returns the same command; delivery retries reuse the original bytes and validate all receipt scope, command, revision and source-key fields. Saved receipts avoid repeat sends. Corrupt originals or receipts fail closed. Host queueing requires a fresh approved pairing; the receiving server rechecks access and revocation for actual delivery. These host operations are internal: no scheduler or renderer transfer action is enabled yet.

The queue is installation-local execution evidence, excluded from business sync. It retains original and receipt files and stops admitting new originals at 1,000 records or a conservative 64 MiB size estimate. It never deletes pending evidence to free space. A supported history/retention workflow remains necessary before production. Real local Books HTTP tests cover committed-but-lost replies, restart and receipt recovery with one incoming source. Focused tests cover duplicate delivery, altered replies, revoked responses, encrypted files and corruption; native Windows safeStorage queue reopen passed.

Normal authenticated pairing API now exposes source reads, explicit queueing, queue inspection and explicit delivery to the trusted host. Queue admission accepts only typed sale identity and reviewed revision, not renderer-provided source JSON. The existing accounting exporter supplies the saved source from the selected tenant/branch and refuses a changed revision. These actions require branch settings write and sales read, validated native tenant context and a normal user session; scoped API tokens are refused. Queue host capabilities remain inaccessible through app.locals. The shared readSale extraction preserves the existing v1 accounting item response.

Local verification: actual Mongo/HTTP route tests cover native/string identities, foreign-branch exclusion, private-field redaction, changed revision, browser source injection, confirmation, permission/token denial and scoped delivery. They use a recording host capability, not live cloud delivery. The existing real POS v1/Books sales contract and six source/route regressions pass. Normal operator controls and automatic scheduling still need implementation; no source transfer is scheduled by these endpoints. No new business-data persistence or sync lane is introduced.

Transfer queue controls: Settings > Integrations now includes Books transfers for desktop users with branch write and sales read. The bilingual panel reads the protected queue, shows pending/confirmed counts and one retained original at a time, exposes request details, and requires fresh consent to send. Success requires rereading the exact saved receipt; an unknown outcome clears send controls until the queue is reread. Reopening does not transmit. Branch/account changes and revoked access fence the view. Universal search points to the exact section with matching permissions.

Source-executed UI tests cover consent, lost reply, explicit receipt confirmation, scope changes, duplicate/corrupt rows, detached Arabic responses and actual settings/search integration. Existing API token/webhook controls still load. These are DOM/fixture checks, not installed or visual acceptance. Source selection from the normal sales workflow and automatic scheduling remain pending; this panel can only send already-queued originals. No new persistence/sync fields were added.

Normal sale selection: the sale-detail document now offers Books sale review for authorized desktop users. The existing detail route explicitly loads an ObjectId sale; the action therefore requests that typed export without guessing a legacy string identity. Opening the document does not read/send Books data. Review loads the current exporter revision; consent queues only its identity/revision and the backend rechecks it. A lost reply clears confirmation and directs the user to the retained transfer queue. Queueing and sending stay separate; no journal is created. The new destination is indexed in universal search only for the currently open sale and required permissions. Existing legacy-string source support remains available at the typed API boundary, not through this native-ID detail action.

A stale-detail guard now ignores old success/error responses after selecting another sale. Eight focused DOM/search checks pass, including actual renderSaleDoc mounting, unchanged print controls, consent, scoped queue payload, lost reply, sale switching and late response refusal. These are source/fixture checks; visual and installed end-to-end acceptance remain open. Automatic scheduling is not enabled. No new data collection or sync lane is introduced.

Native visual follow-up: Electron at 390px now verifies the English review-to-queue and Arabic explicit-send/recovery flow with a fixture transport. Render inspection exposed cramped consent spacing, left-aligned RTL and raw queue IDs. Controls now align with language direction, space/wrap their consent labels, show the sale number and original saved amount on review, and show the retained sale number in the queue. The number is derived from the immutable protected source, adding no persisted field or sync lane. Eight focused queue/DOM regressions pass. This proves native rendering and scripted interaction, not installed POS-to-cloud delivery.

Automatic retained-source worker: books-source-dispatcher starts stopped, processes at most five pending originals for one approved connection per pass, and rereads trusted opt-in/approval before each delivery. Default cadence is one minute; failures back off to fifteen minutes without clearing originals. Concurrent passes share one in-flight operation. Stop prevents subsequent sends and waits for an already-started delivery; restarting while stop is draining is refused. New pairing/consent revisions halt the old pass. The host factory rereads consent after the remote approval check, so a disable during that await cannot authorize a send.

Five scheduler tests and the composed local Books journey pass: no delivery without opt-in, actual signed receipt after opt-in, bounded batches, no overlap, failure retention, changed consent and stop races. The worker persists no new state and uses installation-local queue evidence. It is not started in main/server composition. Persistent opt-in UI/storage, trusted startup supervision and automatic capture of new/changed sales remain open; this is a worker for already-queued originals only.


### Persisted automatic-send consent

The protected desktop host now defaults its dispatcher to an encrypted consent store scoped to the POS database, licence, branch and approved Books connection. Enabling requires a fresh remote approval check; disabling is local. Expected-revision checks reject stale edits. Retrying an earlier enable returns its original result alongside the current disabled state, without enabling again. Complete staged writes recover only with the unchanged command; unreadable/partial staging holds all automatic delivery and is retained.

Consent belongs to this installation and is deliberately excluded from business-data synchronization: another till must opt in independently and a replacement connection cannot inherit approval. No Gateway/agent collection change is needed. The store assumes the desktop application's single userData writer, retains up to 1,000 changes, and refuses further changes at that bound. Support recovery for corrupt staging and history-capacity management remain open. The worker sends only previously queued originals; settings UI, startup supervision and automatic capture remain pending. Authenticated GET/POST /books-pairing/source-consent exposes the stored setting, requiring branch-write and sales-read access and normal validated tenant scope. POST requires exact confirmed, commandId, connectionId, enabled and expectedRevision fields; the client cannot select the database or branch. Route tests cover malformed requests, permission/token denial and scope derivation; the composed local journey uses these endpoints for enable, disable and historical retry.

Verification: store/worker tests, the local POS-to-Books journey using persisted consent (including disable/reopen/historical retry and revoked enable refusal), and native Windows safeStorage encryption/reopen/corrupt-evidence refusal. This does not establish installed paired or production acceptance.


### Automatic-transfer setting controls

Settings > Integrations now loads English/Arabic automatic-transfer controls under branch-write and sales-read permission, with an exact universal-search destination and Arabic label. Enabling requires reviewing the approved connection and fresh consent. Disabling does not require a remote connection lookup. The screen reports the saved preference, not worker activity: application startup supervision is still pending.

An unchanged command is saved to localStorage before POST, scoped to the current user/branch on this origin. Lost replies retain it; reopening reads the saved server state, while an unconfirmed original can be explicitly retried. Unreadable storage holds changes; failed persistence prevents transmission. This browser recovery record is local-only and is not accounting data or a sync lane. It does not replace the OS-protected host consent history. Superseded requests that cannot be confirmed/replayed remain held; broader support recovery remains pending.

Three focused control tests plus existing Settings/search tests pass, including revoked permission, changed scope, corrupt/full storage, detached replies, saved and unsaved lost responses. Native Electron at 390px verifies English/Arabic rendering, explicit consent, reopening and local disable with fixture transport. This is not a worker-start or installed paired test.


### Desktop transfer worker lifecycle

The development desktop composition now resumes workers after successful API startup and drains them in the existing connector shutdown step. The host discovers enabled settings from bounded, OS-protected consent files and verifies their shop-directory hash. Corrupt, mismatched or unreadable originals are retained and held. No consent is created during discovery. One installation-owned supervisor serializes each shop's start/stop changes, avoids duplicate workers, and cannot restart after shutdown. Changing consent through the host reconciles its worker; disabling waits for an in-flight pass to stop. The dispatcher still rechecks stored consent and remote approval before each original and uses existing timeout/backoff rules.

Verification: three supervisor/discovery tests, existing consent/dispatcher tests, composed local API enable/disable and separate-host resume, and native Windows protected-scope discovery. Main-process wiring passes syntax checks; full Electron startup/shutdown and installed paired acceptance are not proven by these host tests. The packaged host remains disabled. Automatic capture of new/changed sales and production composition remain pending. Worker state is process-local; encrypted approval and original source/receipt files remain authoritative and are not replicated as shared business data.


### Reset and isolated-profile boundaries

Fresh-setup reset now drains the Books supervisor before stopping the API/database. The protected books-pairing directory is included in the existing verified recovery manifest and removed from active data only after verification; failed verification preserves the originals. This prevents a fresh shop from resuming the previous shop's approval/queue. File-copy integrity is tested; independent recovery-profile OS-key decryption is not claimed.

An explicit POSNIC_USER_DATA path now retains isolated mode even for the original shop profile. Database setup uses that profile for writable state and does not fall back to repository credential files. Default profile behavior is unchanged. Twelve setup/recovery/path tests pass, plus real Electron construction of the database manager verifying isolated database/log/credential paths without starting a database. Full POS startup remains pending; the recovered POS checkout currently lacks its local Electron and bundled MongoDB binary.


Isolated startup connection checks now refuse system-service fallback and the unrelated default MongoDB port. Only the configured loopback port is eligible, stored credentials must match it, and the normal setup fast path cannot bypass verification. Failed connect/read clients are closed. Three focused setup tests and existing path/loopback regressions pass using injected Mongo clients; no real database launch is implied. Ordinary non-isolated service behavior is unchanged.


### Configured source-main session

The full-main verifier now supports `--configure`: it fills the actual quick-setup form for a disposable UAE shop (AED, Asia/Dubai), saves the issued recovery codes inside owned scratch, submits the normal login form, opens Settings > Integrations and verifies the authenticated automatic-transfer preference is off. The actual Books supervisor starts and stops with the application. Recovery codes, passwords, database files and logs are removed with scratch. This is real local setup/login/authorization, not mocked authentication; live Books pairing and installed-package acceptance remain open.

The recovered checkout needed `npm ci --prefix frontend --ignore-scripts --no-audit --no-fund` and the normal `npm run prepare:frontend` before login could load. Build output is local only; existing Sass deprecation warnings remain. Release workflows, package targets and Windows handoff/signature gates were inspected; no release workflow, signing or publication was invoked.

The setup audit also prevents isolated installation from editing a machine-wide MongoDB config or borrowing repository credentials after failed authentication, and closes the first failed authentication client. Two refusal/resource-cleanup tests pass. Ordinary standalone setup retains its prior fallback behavior.


### Authenticated process restart — 30 November

The paired full-main test now launches two separate POS processes using the same isolated profile. The second requires a new Books owner login and reads the original saved replacement approval without preparing, saving or submitting again. Exact source evidence remains unchanged, with one recovery approval audit and zero journals; replacement dispatchers remain restore-held. Installed acceptance and activation are still pending.

This exposed an isolated setup bug: installation detection read the password-free persisted MongoDB URI directly, overwriting the authenticated connection. Detection now uses credentials-store and refuses unreadable saved credentials instead of treating them as a fresh installation. Startup no longer logs the database URI. Four focused restart tests and nineteen existing credential/isolation tests pass; the full two-process run passes. All owned scratch was removed and independently checked. Credentials remain installation-local, excluded from business synchronization; no shared collection or schema changes.


### Recovery coverage acknowledgement — 30 November

The owner can review the intended POS business data, newer/offline work and all included branches through bilingual source controls. The native recovery controller reconstructs original backup, checked reconciled manifest and scopes; the saved acknowledgement is encrypted, fsynced and immutable under its original command. Changed evidence, branches, corrupt/partial files and revoked access are refused. The owner must check saved results after an uncertain save. This local decision cannot establish completeness, authorize a replacement or remove a restore hold. It is security/recovery evidence, intentionally excluded from business synchronization.

The authenticated coverage endpoint refreshes owner and shop authorization and refuses renderer paths, tokens and unsupported operations. Focused protection/HTTP tests, real native HTTPS host-reconstruction checks and bilingual source UI lost-reply/reopen checks pass. English/Arabic search phrases target the existing read-only recovery destination with owner/desktop permissions. The Arabic 390px layout was inspected. Rebuilt source-main coverage acceptance now passes (48b2dfc86a300a61): normal checklist confirmation, deliberately lost successful reply, original-result lookup with one save, and a new process recovering the same confirmation after fresh Books owner login without replay. Protected evidence and restore holds remain intact; exact source evidence and zero journals are verified. Both processes exit, and owned build/run scratch is independently absent. Multi-branch replacement activation and installed acceptance remain pending; no application was published.
