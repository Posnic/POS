# Updates from POSNIC

Shop administrators open **Extensions** to see available updates automatically,
then choose **View updates**. **Install or update** also checks when opened and
provides **Check for updates** for an explicit retry.

Posnic checks your login and extension management permission again before
saving an installation approval, permission change or revocation. If your
session expires or your role changes during review, sign in again and check
the current permissions. Ask an authorized manager to repeat any unsaved
revocation. A rejected request leaves the previous permissions in place.
Installed versions and available versions appear together. **Update** downloads
the signed ZIP, verifies its catalogue hash, package signature, identity and host
capabilities, then queues activation on the next normal restart. No ZIP selection
or separate installer is needed. Finish open transactions before closing POSNIC.
Interrupted/invalid downloads leave the current version and shop data unchanged.

If a card or cash payment is still open at restart, Posnic holds the queued
version for that extension across the host. The previous version must still
pass verification to load. Check the original payment on the till and with
the provider, then reconcile it before restarting. Never repeat a charge to
clear a hold. A queued release still needs valid approval at the next start.

If the extension fails verification while a payment is open, keep it disabled.
A rollback can also wait for that payment. If the original checkout is
unavailable, stop attempts on that basket and escalate to an authorized manager
for reconciliation. Preserve the original transaction reference and till
records locally. Never delete the payment journal, edit stock to clear the
hold, reinstall unverified files or collect the same payment again.

POSNIC's existing Updates screen downloads application releases only after the
owner chooses Download. New/unset install-on-close preferences default off;
explicitly saved install-on-close settings remain honored after a manual download.
An installed extension no longer blocks every release: a fresh signed catalogue
must explicitly support its current version on the exact target POSNIC version.
All local shop profiles are checked, including inactive shops. The decision is
checked again before installation and after backup. Unknown,
expired or incompatible declarations prevent installation. Automatic app checks
and installation-on-close continue to follow existing saved preferences. This
does not silently opt users into extension installation.

## Publishing

Cloud-connected desktop profiles use their existing `posnic-cloud.json` device
identity to request `/v1/extension-releases/catalogue` from the authorized HTTPS
gateway. The server returns independently signed catalogues for entitled
extensions. Packages are stored under an extension-specific private S3 prefix
and streamed through the authenticated gateway. Device credentials are sent only
to that gateway's extension-release routes, never to S3, arbitrary signed URLs,
extension frames or the browser. Redirects are refused. An authentication or
network failure does not fall back to public delivery.

Gateway supplies the private **Publish private extension to S3** action and
publisher command. Its rollout requires private-prefix protection, publisher
configuration, customer entitlements and an approved signed package. These are
cloud control records, not business-data sync lanes. Each shop profile reads
its own credentials and caches its own verified catalogue. No other profile's
entitlements or credentials are reused. Installed extensions work offline;
failed checks leave the tools visible and show a retry message.

The separate unmounted private owner-library service is unchanged. This device
update channel does not grant owner/source-library access or download rights to
another customer's products.

For installations without a cloud connection, the default public HTTPS catalogue
is `https://raw.githubusercontent.com/Posnic/POS/main/updates/extensions-stable.json`.
Custom distributions can change `src/extension-update-channel.json` before
building the desktop distribution, or provision `POSNIC_EXTENSION_UPDATE_FEED`
on a managed host. Customers do not enter URLs or signing keys. The checked-in
channel must have its signed catalogue published before rollout.
Both Electron and the API receive the channel file in the package. Existing
extension publisher trust (`POSNIC_EXTENSIONS_PUBLIC_KEY[_FILE]`) verifies it.

The unsigned input is:

```json
{
  "schemaVersion": 1,
  "expiresAt": "2027-01-01T00:00:00Z",
  "extensions": [
    {
      "id": "example.deliveries",
      "version": "1.1.0",
      "posnicVersions": ">=1.9.4 <2",
      "url": "https://publisher.example/packages/deliveries-1.1.0.zip",
      "sha256": "<SHA-256 of the complete signed ZIP>"
    }
  ],
  "appReleases": [
    {
      "version": "1.9.5",
      "extensions": [{ "id": "example.deliveries", "versions": ">=1.1.0 <2" }]
    }
  ]
}
```

Generate the envelope using `scripts/sign-extension-update-feed.cjs input.json
output.json` with `POSNIC_EXTENSION_FEED_SIGNING_KEY_FILE` pointing to the
publisher's existing private signing key. Publish immutable signed ZIPs first,
then the signed catalogue; set exact versions only after compatibility testing.
URLs must serve HTTPS directly without redirects. Downloads are bounded and
timeout after 60 seconds. Publish renewed catalogues before expiry. No private
key or customer data belongs in either the catalogue or release assets.

## Scope and rollout

Checks and requests require an authorized shop administrator. Only extensions
installed for that branch are listed or updateable. Activation reuses the existing
journal, previous version pointer and database migration path. Signed package
files, compatibility cache and update queue belong to this installation and are
not synced to another till; other tills independently check the same channel.
Existing business-data sync is unchanged and print/payment jobs are not replayed.

Old executables cannot gain this flow merely by publishing an extension. A first
compatible desktop release containing the updater is required. Legacy asset-only
updates remain guarded; these changes enable the full signed installer update path.
Publishing the feed and a tested signed desktop release are separate rollout steps.

## Verification

Local tests cover catalogue signatures, expiry, download size, HTTPS, package
hash failure, real signed ZIP staging, persisted activation requests, refusal of
duplicate queued updates, unchanged current pointers, per-shop UI changes,
compatibility rechecks, backup ordering and existing update preferences.
No production feed, customer restart or platform installer is exercised by these
tests. Do not describe the client rollout as complete before testing those.

## Retrying an extension checkout

For extensions with `payments.collect` on a compatible host, start a new
attempt by returning a single `payment.open` effect. Save its opaque
`checkoutKey` from the effect result in the order state during finalization.
Opening an attempt does not reserve stock or contact a terminal. In a
subsequent command, pass the saved key unchanged to `payment.prepare`.

- For transport retries keep the same command request key. For a new command
  recovering the same attempt, preserve the original checkout key and all
  payment details. Do not generate the key in the extension.
- Keys are scoped to the shop, branch and extension. Another operator or a
  change of method, customer, stock movement or lines conflicts with the
  original preparation. Use the authorized recovery flow to resolve it.
- A pending payment may already have reached the terminal. Reconcile its
  existing payment ID. Never start another attempt to clear uncertainty.
  A paid, cancelled or rejected attempt stays closed. Reuse the saved sale
  reference for a paid attempt without applying the order twice.
- Give each independent payment its own key, including separate partial
  purchases from one basket. Keep the order locked until the previous
  payment is resolved. Different keys do not deduplicate identical items.

Existing extensions without this field retain command-based identity. Older
hosts may ignore the field. Require a compatible host before relying on
cross-command retries. Do not introduce a key mid-attempt for an existing
unkeyed payment. This mechanism applies within a shared payment database
and does not coordinate disconnected tills with independent databases.

When a completed sale reaches another till, its sale ID blocks a new keyed
reservation. A sale arriving later can stop a pending confirmation or a new
terminal request. Keep the journal and reconcile any existing reservation
before releasing stock. Do not treat a synced sale as proof that a different
till's local payment was captured.

Checkout ownership is local to one database, shop, branch and extension.
A different installation must reject a copied key with
`extension_payment_origin_required`. Business backups preserve payment
evidence but exclude checkout ownership. Desktop hosts additionally bind
new checkout origins to the operating system machine identity and active
shop profile. The binding stays local. An unavailable identity, a different
machine or profile, or an unbound origin with unresolved keyed payments
holds keyed checkout for that scope. Do not delete the marker, retry with a
new order or switch to an unkeyed request. Reconcile outstanding attempts on
the original installation before migration. When all older keyed payments
are closed, opening a checkout binds the old origin without changing its
keys, preserving replay of paid orders. Use the supported business
backup and fresh installation procedure for a replacement till. A verified
capture may still go through authorized recovery without another dispatch.

This check does not identify two copies with the same operating system
identity and profile. Never operate raw database or disk clones as separate
tills. Standalone APIs without a desktop host use database-local ownership
and cannot adopt a desktop-bound origin. Legacy unkeyed commands keep their
existing behavior and do not gain cross-installation protection.

Payment attempts and terminal journals stay local. If a terminal reply is
lost, keep that checkout on the originating till. Do not retry on a different
till, even after reconnecting. A missing sale cannot prove the terminal did
not collect funds. Check the original till and provider before proceeding.
A sale arriving after a terminal request has left the till cannot cancel it.

## When the dashboard cannot load

Choose **Extension recovery** in the slow-start panel or open
`/api/extensions/v1/recovery` on the shop's own host. The page uses the
existing browser session. It needs a working API and database and loads no
dashboard scripts or extension files in the browser.

Check the host and branch on screen. If they differ from the affected shop
or branch, cancel and sign in to the correct branch. A user with extension
management rights can choose **Disable**, verify the extension ID and branch,
then choose **Confirm disable**. Refresh to check for **Disabled** before
returning to the dashboard. Settings, data and the lifecycle audit are retained.
A central requirement remains assigned.

A changed branch, user or package invalidates the confirmation. If an operation
is pending, resolve it first. Do not repeat a payment to clear a pending state.
Emergency recovery can stop a saved installation even if its package or host
configuration is missing. To restore service, use the regular Extensions page
and review a signed repair or an eligible previously approved version.

## Respond to an unsafe release

**Release restriction.** Limit executable JavaScript packages to trusted,
individually reviewed code. Each running package requires an explicit
[signed execution decision](EXTENSION_GITHUB.md#authorize-execution-separately)
for that version in addition to distribution approval. A package signature, clean scan or private
repository does not prove a worker is safe. The
[Node permission model](https://nodejs.org/api/permissions.html)
provides limited controls. Hostile-code isolation and outbound network
containment remain unverified. Do not approve untrusted workers.

**Central Posnic administrator**

1. Pause distribution and automatic promotion for the affected release. Record
   the UTC incident time, extension ID, version, archive SHA-256 and verified
   package digest. Include all delivery channels and any repackaged copies.
   Never send private archives or shop data to a public scanner.
2. Issue a replacement signed review list with the affected release blocked.
   Remove the execution field. Include the verified package digest as well as the ZIP hash. Remove
   conflicting approvals and preserve other withdrawals, unaffected releases
   and safe recovery versions. Keep a second person’s review of the affected
   versions and distribution scope in the incident record.
3. Deliver the signed list through the authorized channel to every entitled
   host. Confirm receipt per host. Track disconnected tills as outstanding.
   An offline device cannot learn about a new withdrawal until it receives
   updated evidence. Contact its operator through the approved support process
   for local containment. Never assume that removing a GitHub download
   disables installed copies.
4. If a signing key may be compromised, stop relying on new decisions signed
   by that key. Keep affected hosts in extension safe mode and escalate for
   independent trust-key replacement and revalidation before restarting.
   Changing the release list alone cannot restore trust in that case.

**Host operator**

1. Stop the affected extension in each branch using the recovery steps above.
   If normal recovery fails, start in extension safe mode. Preserve the queue,
   activation journal, backups and pending operation references. Do not
   delete an installation directory to force a fresh start.
2. Safe mode invalidates previously loaded workers. A worker reply arriving
   after runtime shutdown or a detected withdrawal is discarded. This does
   not cancel a previously submitted payment, refund or accounting request.
   Check the provider’s original transaction reference and local ledger
   before retrying. Escalate uncertain outcomes without resubmitting them.
3. Run the read-only preflight described below. Confirm that the withdrawn
   version cannot load, and that a different approved version is available
   before attempting recovery. Verify the branch, consent and compatibility
   again. Re-enable only after reconciling pending operations.
4. Compare sale counts, totals, tax, stock movements, refunds, receipts,
   accounting references and sync queues with the pre-incident checkpoint.
   Keep the detailed reconciliation local. Report only the affected version,
   sanitized status, UTC times and incident reference.

**Close the incident** only after every affected host is accounted for,
unresolved operations are reconciled, revoked copies remain inactive after
restart and reconnect, and a controlled pilot passes. Record unverified hosts
and failed checks explicitly. Keep wider rollout paused while any remain.

## Approving a shared host update

When several installations use the same host version, each affected branch
must independently review the same signed release. Open **Install or update**,
review the release, confirm the branch and permissions, and choose **Approve
for this branch**. The count includes other shops without identifying them.
Each manager needs their own access to the release. Approval at one shop
never grants another shop repository access.

The final approval queues the update. Choose **Withdraw branch approval**
to withdraw before activation. While waiting, reopen the same release to
withdraw. After queueing, the manager who queued it can cancel and other
approvers can withdraw from the installation screen. Withdrawing stops the
shared queue. Other valid approvals remain in place.

Activation requires all approvals to be less than 24 hours old when the
journal begins. Each binds the installed digest, new digest, branch set,
selected permissions, actor and revision. A changed branch set, expired
approval, incompatible policy, quarantine or withdrawn source blocks a new
activation. Cancel the stale queue and review again. Once the journal starts,
finish recovery before changing consent. A restart can resume the same
journal without renewing approvals midway through the write.

This flow covers up to 100 existing installations on the same version with
a signed access declaration. A new branch can join after the existing group
finishes updating. A branch that disabled an extension keeps that lifecycle
state. Mixed versions, archived installation records and
legacy packages require separate host maintenance. Do not force the pointer
or distribute a private package to another shop.

## Check recovery before approving an update

The access review warns when an installed version lacks a current approval for
its exact package digest. This includes the first upgrade from a legacy package
and shared updates where any affected branch lacks approval. The warning does
not name other shops. It appears before approval and does not queue the update.

If the warning appears, plan to disable the extension and retain its records if
the update fails. Arrange a compatible signed repair with the publisher before
rollout. Never use a legacy build to bypass permission review. Even without a
warning, recovery still needs compatible files, a valid signature, a permitted
source and fresh approval. Reconcile uncertain transactions before restarting.

## Restoring a shared release

1. Complete or reconcile pending work in each affected branch. In **Recovery**
   choose **Disable and retain data**. Use the independent emergency page if
   the dashboard cannot start. If the installation or branch state changed
   during confirmation, reload Recovery and verify the branch and version
   before trying again. A failed response can mean the stop was saved but
   its audit event still needs to be archived. Check the current state first.
   If disabled, leave it disabled. Repeating the stop with a fresh confirmation
   retries the pending audit without creating another transition. Never delete
   a pending payment or operation to force removal.
2. In each branch, select **Review previous version**. Confirm the branch,
   target version and access, then choose **Approve rollback for this branch**.
   A normal update approval cannot authorize this operation. The 24-hour
   review window and withdrawal controls also apply to rollback.
   Posnic checks saved data versions across the host before offering the
   previous package and checks them again at startup. If any declared
   version differs, leave the extension disabled and obtain a signed repair
   that supports the saved data. Do not edit a version number or restore an
   older database to force a rollback. Retain post-update sales and receipts.
   A matching version alone cannot verify compatibility of undeclared
   format changes. Rehearse the rollback on an isolated copy first.
3. After the last approval, restart the host. All branches must still be
   disabled. Posnic verifies the saved signed package, prior installation,
   permissions and source status. An unreadable current worker can be
   replaced using the recorded installation identity. A missing prior
   installation record, including on older hosts without this record,
   requires a signed repair instead.
4. Confirm the previous version in each branch. It stays disabled until a
   manager deliberately enables it. The replaced digest is quarantined per
   branch. A mandatory assignment remains in place. Central administrators
   should publish a corrected version before retrying delivery.

A new mandate for the same package does not clear a branch quarantine.
The branch cannot use a saved grant, approve the package again or re-enable
it. Managers can still revoke permissions and use Recovery to disable it.
A queued update that becomes quarantined requires review. Check the affected
branch before choosing a different approved release.

If interrupted after activation begins, resume the same journal on restart.
Each recorded branch transition includes the quarantine in the same database
write. Recovery preserves namespace data and does not undo sales or payments.

## Rehearse a desktop restore separately

1. Stop writes and keep the original till and its backup intact. Keep older
   exports private because they can contain device grants. On a host with
   extension data the exporter rereads collections to detect changes. This
   adds a second read and cannot guarantee an atomic snapshot. Retry during
   a quiet period if the check fails.
2. Use an isolated empty database with networking to providers and sync
   disabled. A populated extension backup requires an empty destination,
   even with Replace selected. Existing extension activity also blocks a
   restore from an older ordinary backup. Stop all writers throughout.
   A partial restore must be investigated and repeated in a fresh database.
3. Match sale IDs, amounts in minor units, tax, refunds, receipt references,
   stock changes, payment states and outstanding sync operations against
   the source. Account separately for changes after the backup. Never
   resubmit a payment with an uncertain result. Check its provider reference
   and reconcile it first. Preserve journal IDs when testing stock recovery.
4. Restored installations start disabled. Review pending work and quarantine
   history before obtaining current assignments and verified packages.
   Reauthorize access on the destination. Device grants, private pins and
   till delivery decisions do not transfer. Never run both copies as active
   tills. Keep the source available until reconciliation is independently
   verified.

### When restored records disagree with a pending command

A matching version, revision and package alone cannot establish that a command
belongs to the restored records. New commands also record a digest of the input
state. A completed command records the state after finalization, which can differ
from its proposed changes. A refused command must still match its original input.
Older backups without these digests rely on their original checks.

If recovery stays pending after the correct approved package has been restored,
stop retries for that operation. Preserve the source and restored copy separately.
Keep the restored till disconnected from sync and payment providers. Compare the
original operation ID, receipts, stock journal and subsequent sales with the
independent business records. Do not edit the journal, discard later records or
submit a replacement transaction to clear the warning.

For example, after a lost reply to a one-unit debit from five, reconcile to four
units and one stock movement. For a courier handover, verify the order revision
and collection record before recording another action. A handover alone does
not establish customer delivery.

A fresh approval can release a matching final receipt without repeating its
effect. It cannot resolve an unfinished plan on a disabled restored installation.
If evidence disagrees or the outcome remains uncertain, retain both copies for
operator reconciliation. Resume only after the records and permissions have
been independently verified.

## Before upgrading a host with existing extensions

From the candidate checkout, configure the actual extension root, publisher public key and absolute POSNIC_EXTENSION_REVIEWS_FILE for the intended audience. Supply the proposed signed list before upgrading. Run `node api/scripts/extensions.cjs preflight` against a stable read-only inventory. Do not start the updated host until the inventory matches the expected installation and every required version is accounted for. An empty inventory on a machine with extensions means the operator must check the configured root.

The command checks current and previous packages, pending work and the local approval list. It does not execute workers or contact a database. Exit code 0 means the scanned entries passed. Exit code 2 means the report contains a hold. Other errors mean the scan did not complete. Compare the inventory against existing assignments separately. This scan does not validate shop entitlement or runtime isolation.

- If a version needs approval, obtain the signed decision for those exact bytes. Refresh the complete list before expiry, retaining trusted current and recovery versions. A disconnected till needs a valid local list.
- For a withdrawn or damaged version, keep the extension stopped. Obtain an approved compatible repair and preserve pending transactions. Do not reapprove an unsafe release just to clear a hold.
- Resolve staged or queued work through the extension manager. If activation was interrupted, recover the same transaction with a currently approved version. Never remove the journal manually. If the target was withdrawn, keep extension safe mode active and escalate for assisted recovery.

## Marketplace listing and review

Set `marketplace` to true on the signed release only when the intended audience may discover it. Keep private releases on the authenticated channel. A public feed entry can declare `visibility` as `public`. Set `allowDownload` only when the shop may keep a ZIP. Offline kit rights remain separate.

Include a short `displayName`, `publisher`, `category`, `description`, `requirements`, `offline` limitations and a `support` contact. Use plain text without account details, credentials or private download links. Public feed publishers should copy `permissionIds` from the signed package access policy. The private publishing tool extracts those IDs from the verified package. Posnic supplies the labels. Details open without downloading any code. Always check the verified package's full permissions and destinations before applying.

A listing may request placement with `featured` set to true. The banner requires host compatibility and an independent signed approval matching the ID, version and ZIP SHA-256. A blocked digest takes precedence. A repository connection, publisher name or catalogue signature alone confers no approval. With no review list the shop sees an approval warning. A configured but unreadable or expired list stops browsing until refreshed.

Use **Extensions → Marketplace** to search by name, publisher or category. **Connect GitHub** opens repository authorization when configured. **Upload ZIP** opens local file review. Neither shortcut installs anything.

Open **Details** to check compatibility, publisher, hosting, visibility, permissions and the release decision. **Download ZIP** saves an allowed archive without scheduling installation. **Verify and review access** checks the package and focuses its permissions. Reopening the listing lets you return to that review without submitting it. Only the separate approval action requests activation. **Manage** opens an installed extension in Your extensions.

### When approval changes

Checking the package signature establishes who signed the contents. Posnic reviews the exact ZIP separately. The permission panel shows the decision for a marketplace package, manual upload, recommendation or signed update. Managers can inspect permissions for an unreviewed ZIP, but cannot approve it for installation. If the signed review list is missing, refresh it and verify the ZIP again. The host requires a current Posnic approval matching the exact ZIP, extension ID and version before accepting an archive grant. A publisher signature or a shop manager’s consent alone is insufficient. An explicitly blocked release cannot proceed. Private GitHub imports still require a positive decision for the repository and asset.

If the decision changes during a marketplace download, reopen the listing. If it changes after staging, review the ZIP again. A new approval records the ZIP hash and decision with the branch permission grant. Before starting activation, Posnic checks that the same archive was verified for the package and the decision still matches. On a shared host, one changed decision stops the switch for everyone.

When **Install or update** reports a changed or unverifiable approval, cancel the queue or withdraw the branch approval and repeat review. If an installation was interrupted after the switch began, follow the recovery prompt instead. Offline operation requires a valid local approval list. At startup the host skips any package without a matching approval. Protected requests and guarded operations check that decision again. Before invoking a worker the host also re-reads the verified directory and compares the manifest digest. A device must receive the updated signed list before it can enforce a new withdrawal. Completed operations are not reversed.

On a connection failure, retry or use an authorized local ZIP. Existing installations and emergency recovery remain separate.

### When installed files change during a command

The host checks the signed package and active version before calling a worker and again before accepting its reply. A missing or changed package, even one signed with the same version number, or an unfinished activation stops the command. Preserve pending records and inspect the installed version in Recovery. Restore the exact approved package or finish the interrupted activation before retrying.

New pending commands from signed installations also record the package digest. If the same version was repackaged, restore the original approved build before resuming the saved command. Older commands without this field retain the version check. Keep the original operation reference and pending record intact.

In **Extensions → Recovery** or the separate recovery page, find the affected extension and branch. Compare **Required version** and **Manifest SHA-256** with the approved entry’s `version` and `packageDigest` in the [offline inspection report](#before-upgrading-a-host-with-existing-extensions). The digest identifies the signed manifest. The ZIP checksum is a separate value. Recovery compares the command with the branch installation record, even when the package volume is offline. It cannot confirm the files on disk.

If either value differs, the original approval has expired or the package is unavailable, leave the transaction pending and contact the operator responsible for approved package recovery. A matching previous version does not permit switching with unfinished work. Never replace files, edit a pointer, clear a pending record or bypass a withdrawal to resume a transaction.

Discarding a reply cannot undo an operation already accepted by a payment or accounting provider. Check the original transaction reference and reconcile its status before repeating a sale, refund or accounting entry.

### Repair damaged files without changing the selected version

Use this offline procedure only for an existing installation with a damaged or missing **current** package directory. An operator needs the original signed ZIP, the manifest SHA-256 from Recovery or the original installation record, a current signed review list and access to the installation database. Keep the till offline from sales, stop its extension hosts and take a verified backup of the installation and database. Preserve outstanding payment references and pending work.

1. Confirm the extension ID, branch and exact manifest digest. Configure the same extension root, publisher key, signed decisions and installation database used by the stopped host. Run the offline inspection above. A damaged version may show `invalid-package`.
2. Run `node api/scripts/extensions.cjs repair-current <extension-id> <manifest-sha256> "<absolute-path-to-original.zip>"`. Keep the database connection in the existing protected configuration. Never pass credentials on the command line.
3. The command verifies the exact previous ZIP receipt, current execution approval, every participating branch grant, applicable source decisions, required versions and any pending command's pinned build. It refuses queued or interrupted upgrades, revoked access, quarantine, conflicting builds and unpinned pending commands. Private marketplace and private update receipts require entitlement review through the paired workflow. This offline command cannot renew that access.
4. A healthy matching directory returns `repaired: false`. A replacement returns `repaired: true`. The optional `retained` field names the damaged directory preserved under the extension’s `versions` folder. Treat it as restricted evidence. Do not execute or distribute it. The command never changes a version pointer, grants access, executes a worker or replays a transaction.
5. If interrupted, keep the host stopped. After correcting storage or approval issues, retry with the same original ZIP and digest. If replacement was interrupted after the damaged directory was moved, keep the existing `.damaged-*` directory. A missing directory can be restored from the same verified ZIP. Never clear a hold by editing a pointer, receipt or database entry.
6. Repeat preflight. Verify the current digest and all holds before restarting normally. Reconcile any external payment or refund using the original reference before resuming the pending operation. If the exact original build cannot be authorized, keep the extension stopped and escalate for assisted recovery.

### Recover a private package on a paired installation

Use the same stopped-host precautions and backup checks as above. The device must still be paired with Posnic. Use its protected cloud configuration, publisher key, current review list and installation database. No GitHub account is needed on the till.

1. In Recovery, record the extension ID and **Manifest SHA-256**. Keep the original transaction reference. If the operation has no saved package digest, keep it on hold for assisted recovery.
2. Run `node api/scripts/extensions.cjs repair-paired-current <extension-id> <manifest-sha256>` on the stopped host. Do not supply a ZIP path, repository URL, device token or download URL.
3. The command reads the signed catalogue through the paired device’s connection. It checks the selected version, original ZIP receipt, branch grants, host compatibility and approved source before downloading. A marketplace installation still requires a marketplace listing. An installed-only update may use its original private update listing.
   If the signed catalogue now advertises a newer version, the till uses the original approved ZIP receipt to request the earlier signed listing from the paired gateway. The earlier release must still be published, independently reviewed, valid and available to this shop. This lookup does not change the marketplace, install an update or require a shop GitHub account. Older gateways without this lookup cannot repair superseded releases.
4. After verifying and staging the signed archive, the command fetches the catalogue again and rechecks the pairing, branch permissions, approval and pending operations. It cannot replace the package with a newer release or use a cached listing after an outage. If the exact release is missing or access has changed, leave the extension stopped and ask the central administrator to review the entitlement and release status.
5. On success, follow the same preflight, restart and transaction reconciliation steps as for offline repair. The command never sends transaction details to the catalogue or writes a downloadable ZIP. Keep any retained damaged directory as restricted evidence.

### Recover an interrupted cash sale

1. Keep the affected extension disabled. In **Extensions → Recovery**, choose
   **Review cash sales**. This requires extension management and sales write
   permissions. A pending extension command can prevent recovery.
2. Match the branch, sale reference, time, currency and total to the original
   till records. Ask the cashier to verify the cash already received. If you
   cannot identify the sale or verify the amount, stop and reconcile it.
3. Select **Review cash sale**. Enter the cash already received and choose
   **Review amount**. For a previously authorized transaction, the recorded
   amount is fixed. Verify change due against any change already returned.
4. Tick the confirmation only after checking those records. Select **Record
   cash sale** or **Finish interrupted sale** once. If the connection fails,
   check the sales journal before continuing. Never collect payment again or
   return change twice.
5. Match the recorded sale to the original basket before enabling the extension.
   Do not check out the same basket again. Card and split payments need separate
   reconciliation. An empty list does not prove the sale was paid.

### Finish an interrupted external terminal sale

Use **Extensions → Recovery → Review terminal sales** for an installed,
disabled extension when the cashier already confirmed a successful external
terminal payment and Posnic saved the authorization before the interruption.
This action requires extension management and sales write permissions.

1. Match the branch, sale reference, time and card amount to the approved
   terminal receipt. If any detail is uncertain, stop and reconcile with the
   provider. An empty list is never evidence of success or failure.
2. For split payments, verify the original cash portion, cash received and any
   change already returned. Never collect another payment or give change twice.
3. Confirm the receipt check and choose **Finish interrupted sale** once.
   Posnic reuses the original sale, cashier, authorization and stock allocation.
   The manager cannot change the amounts or start a terminal request here.
4. Verify the saved sale and original basket before enabling the extension.
   After an uncertain response check the sales journal first. If the breakdown
   differs from the authorization, keep the extension disabled and escalate.
   Never edit the journal or change the amounts to make the total match.

The host endpoint `/extensions/v1/installation/terminal-recovery` excludes
unconfirmed payments, unsupported providers and pending extension commands.
GET uses the extension id and returns a branch-scoped review. POST accepts
only id, paymentId, confirmation and receiptVerified. The approval and audit
belong to the manager. Terminal references remain on the host.

### Recover a locally recorded Dojo capture

In **Review terminal sales**, **Dojo · Capture recorded locally** means the
host previously checked both the terminal session and payment intent and
recorded a matching capture. Recovery reads the local records only. It cannot
detect later refunds or reversals at the provider. Verify the receipt and any
subsequent adjustments before finishing the original sale. If uncertain, stop
and reconcile through the provider. Never retry the charge to clear a hold.

The host checks the original branch, merchant configuration, environment,
terminal, session, payment intent, reference, amount, currency and saved sale.
A local checksum helps detect inconsistent records. It provides no independent
proof against a database administrator who can rewrite both data and checksum.
Legacy captures without this marker need a fresh session and intent check via
the original provider flow before local recovery. If no confirmed capture was
recorded, a response was lost during payment creation, or records disagree,
leave the payment unresolved. The manager cannot override the hold.

### Recording a verified capture after a business backup restore

Keep the original till out of service and reconcile its latest sales, terminal
receipts, refunds and sync history first. A backup cannot show later changes.
If another copy may have recorded the sale, stop and reconcile it before
proceeding. Never initiate a second payment to test the restored installation.

The restore disables the installation and removes access grants. Use the
normal approval process to reinstall the exact signed version recorded in
the backup. Its package digest must match. A fresh host with no local version
file still checks outstanding payments across branches. If the release has
been withdrawn or the original package identity is missing, keep the hold
and escalate for reconciliation. Keep the extension disabled for the branch
during manager review. Defer upgrades until pending payments are resolved.

If a completed command and an unsettled card payment both appear in the
backup, Posnic can finish indexing the command receipt after fresh approval
of the exact package. This requires the saved command result and state digest
to agree and exactly one locally verified Dojo capture for that extension,
in the same shop and branch. Posnic checks the capture before and after
receipt indexing. It records the branch stop and clears the completed
command in one database update. The extension remains disabled. Review the
terminal receipt separately before recording the sale.

A planned command, multiple unresolved payments, a missing receipt or
changed capture evidence keeps the operation on hold. Preserve both copies
and reconcile the original transaction. Do not retry the charge, change
database records or enable the extension to clear the hold.

The restored database does not acquire the original checkout ownership. A manager can record the original sale only when
the saved capture and frozen sale agree and the receipt has been verified.
The recovery action neither contacts the terminal nor restores ownership.

If recovery reports a sale destination mismatch, keep checkout paused. Verify
that the payment journal and sale writer connect to the same shop database.
Matching database names alone are insufficient. The sale connection must see
the current manager's recovery record. After recording the sale, verify its
original sale ID, card total and stock balance before returning to service.

### Host recovery for cash payments (development)

The authenticated POS API exposes `GET /extensions/v1/installation/cash-recovery?id=…`
and a JSON POST to the same path without the query. Both require a current staff
session with extension management and sales write access. API keys cannot use
these routes. Recovery runs locally without loading the worker. Only inspect
the current branch and an installed, disabled extension with no command in flight.

GET returns up to 50 cash entries with a sale reference, time, currency, amount
in minor units and an actor-specific confirmation value. A review flag indicates
additional or unsupported records. Keep all results local. Do not log the response.
Confirm the original sale and physical cash with the cashier before proceeding.
POST requires the extension id, paymentId, confirmation, tenderMinor and explicit
cashReceived acknowledgement. An authorized interrupted sale must reuse its
recorded tender. Recheck the original sale after any uncertain response.
A missing entry alone never proves settlement.

The payment journal records the recovering manager separately from the original
sale owner. The host reuses the existing sale and stock reservation. A confirmed
sale does not clear a private extension's basket automatically. Before re-enabling
the extension, reconcile that basket against the saved sale to prevent a second
checkout. Unresolved commands require separate reconciliation.
For eligible terminal sales and recorded Dojo captures, use the terminal review above. This API does not cancel a payment or issue a refund.
