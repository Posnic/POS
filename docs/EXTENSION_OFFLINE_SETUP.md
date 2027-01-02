# Offline setup for Windows tills

When a branch changes license, review its assignments again and request a new kit. Shop and central dashboards show health only for the current license. After an upgrade, older reports without a license stay hidden until the till checks in again. Keep existing installations and data in place while waiting.

Use a kit for a standalone Windows till whose local database already has the intended license and branch. Central Posnic administrators alone set required policy. The operator supplies a kit through a controlled channel. A shop manager can check that kit and review requested access. A shop cannot issue a mandate or choose a signing key in the dashboard.

## Signed decisions on connected tills

A registered Windows till can receive a signed execution list during assignment sync and when confirming a queued assignment at startup. Central operations must enable this channel on the Gateway. The shop needs its normal pairing and no GitHub credentials. The local issuer key verifies the list independently of the catalogue. Each approved entry identifies the exact extension, version, ZIP and signed manifest. The manager still reviews permissions before first use. A signed withdrawal can disable execution even after the catalogue listing disappears.

The till keeps one complete list and its review history in a dedicated service-owned installation root. A configured POSNIC_EXTENSION_REVIEWS_FILE always takes precedence. Keep a single delivery mode per root. Pairing changes, moving between offline and paired modes, removing a previously covered extension or moving from an existing managed list may require operator review. Do not delete trust history. Use the managed review channel when the same root also runs packages outside the assigned set.

If the Gateway has no list, assignment delivery can continue. Existing verified decisions retain their original deadlines. Missing or expired execution approval prevents the worker from running. A disconnected till cannot see a new withdrawal until it reconnects. For immediate local intervention use Recovery to disable the extension and retain its data. Check branch assignments after reconnect and confirm the status before re-enabling anything.

## Execution approval on a fresh till

A kit can carry a separate Posnic execution approval for its exact ZIPs. The till checks the issuer, version, archive and manifest before accepting it. The branch policy key alone cannot authorize execution. The manager still reviews access. Without execution approval the package cannot run.

An explicit POSNIC_EXTENSION_REVIEWS_FILE remains authoritative even if it is missing or expired. Restore that file through central operations. Otherwise use one dedicated installation root for the same branch and license. The cached .kit-review.json is a complete list. Renew it before approval expiry with a freshly issued kit covering every prior extension ID. Use a centrally managed list for shared roots or a changed inventory. Offline tills cannot see new withdrawals immediately.

If a write is interrupted, preserve the kit, .kit-review.json, any .pending file and .review-history. Stop competing writers and escalate to the operator for recovery. Never clear history to accept an older approval.

## Renew or withdraw without resending private packages

For a standalone kit installation with a dedicated root, central operations can send a new signed v2 archive review envelope through the approved private channel. Use the exact existing set of extension IDs, versions, ZIP hashes and signed manifest digests. Keep execution approval for unchanged approved entries. Mark withdrawn entries blocked with their original digests and no execution field. The receiving till needs no replacement ZIP, repository token or signing key. A disconnected till learns about a withdrawal only after delivery.

1. Stop the local host. Confirm the intended installation root and branch. Keep any existing managed review file or paired installation on its normal update channel.
2. From the trusted POS maintenance checkout and the installation environment, run `node api/scripts/extensions.cjs refresh-kit-review "F:\PrivateDelivery\decisions.json"` using the actual absolute decision path. Check the returned approved count, blocked count and expiry against the central decision.
3. Restart the till and verify the withdrawn version stays disabled, normal billing works and retained data is available. Replace any old setup kit before provisioning again. A stale kit can report setup pending and cannot overwrite a newer decision. The review does not renew branch policy, entitlement or kit expiry.

A renewal can follow expiry. The maintenance command cannot restore a withdrawn version, add packages or change permissions. Return through approved provisioning for those changes. After interrupted storage writes, retain all evidence. If the cache rename completed and history still has the previous valid checkpoint, retry the identical signed file. Escalate pending files or damaged history to central operations.

## Review access after a change

A required assignment selects the release. A manager still has to review the signed permissions and external destinations for that branch. A new provider or additional permission requires fresh approval. Check the recipient and purpose before allowing access.

Saving or revoking access for the installed version also withdraws that branch's pending update approval. The access history records that the pending approval was superseded. If an update was already queued, the manager in the branch that queued it can cancel it before activation begins. Review the package again and confirm the current permissions. For shared updates, collect any missing branch approvals. If activation was interrupted, use Recovery instead of editing the queue or database.

## Install a signed ZIP when the catalogue is unavailable

On a configured local till, a manager can open **Extensions → Marketplace → Upload ZIP** even if browsing fails. The shortcut skips the automatic online update check. The local POS service must be running. In a hosted shop you still need a connection to that shop.

Choose an authorized signed ZIP up to 24 MB, then select **Verify package**. Check the extension ID, version, approval warning, permissions and requested destinations. A valid signature alone does not mean Posnic reviewed the release. A withdrawn release or an unavailable configured approval list blocks installation. Ask central operations to restore the signed list if needed. Keep the existing approval settings in place.

When satisfied, choose **Apply on next restart**, finish open sales, restart Posnic from the tray menu and check **Your extensions**. Uploading a ZIP does not assign it to other tills. For required and assigned packages on a standalone till, use the branch kit below.

### Leave a review unfinished

If you leave before choosing **Apply on next restart**, Posnic keeps the verified package files on the host. A normal restart skips a new package that is still awaiting its first approval. Cancelling a queued first installation also leaves it inactive. To continue, open the listing or choose the signed ZIP again, check the release decision and review access.

For support, the first staging record identifies the version, package digest and ZIP digest. It grants no permissions. Activation retires the record when the current version is written. An older folder with no reliable staging or assignment record still needs investigation if its active version is missing. Do not recreate the record manually or delete shop data.

## Prepare the till

1. Before disconnecting, record the expected license and branch. Get a fresh kit approved for exactly that shop and branch from central operations. Never use another shop's kit. The folder contains private signed software and identifiers. Keep it off public download services and out of the Windows installer.
2. Provision the host's existing POSNIC_EXTENSIONS_ROOT and POSNIC_EXTENSIONS_PUBLIC_KEY_FILE. Provision a separate trusted Ed25519 public key in POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE through the operator's trusted channel. Do not accept trust keys from the kit. Never install a private key on the till.
3. Copy the complete kit folder into a restricted local directory. Point POSNIC_EXTENSION_KIT_DIR at that absolute directory. Use a local folder with no links. Keep POSNIC_EXTENSION_POLICY_SYNC unset for standalone setup. Paired online policy takes precedence if enabled. Leave both controls unset on existing unmanaged hosts.
4. Start normally after setup review. Alternatively open Extensions → Install or update → Check offline setup kit on a configured standalone host. Check the product, version and access. A package with no matching permission grant waits for review. Choose Review required extension or Review assigned extension and apply only if the permissions are correct. Finish open sales before restarting from the tray.
5. Reopen Extensions after restart and verify the installed version. One activation fits in the host queue at a time. Repeat for outstanding packages. Optional policy preserves existing data and recommended products remain suggestions. Kits can carry both required releases and eligible shop assignments.

### Optional version lock for a group of extensions

Use **Save version lock** on the connected machine. Copy the exported `posnic-extensions.lock.json` unchanged to a restricted location outside the kit. Set `POSNIC_EXTENSION_LOCK_FILE` to its absolute path before starting Posnic. Leave the setting unset for independent installations.

The lock applies to listed extensions across branches on this till. Stage every listed approved ZIP before applying the first one. Each extension still needs its own branch permissions and Posnic approval. The lock supplies no credentials and the offline till does not need GitHub access.

Keep the file unchanged through restart. A missing or invalid configured file can block new installations. If a queued installation stops, restore the original file and approved package files, then restart. To change the selection, cancel the pending installation and review the new selection. Recovery can still restore a previously approved version.

## If Posnic rejects a kit

A withdrawn release stops the kit before any assignment is saved or package staged when the withdrawal is known during verification. Posnic checks both the ZIP and the signed package inside it. A different ZIP of the same withdrawn package cannot be used. Ask central Posnic administration for a corrected kit and choose **Check offline setup kit** again.

If the configured approval list cannot be verified, restore a current signed copy from the trusted source before trying again. Keep the review configuration in place. A standalone till can only check decisions it has received. These checks leave existing installations and sales data in place.

## Several assignments on the same till

The same branch can receive a required extension, a shop assignment and a recommendation together. Check the label beside each item. Required and assigned packages can download in the same check. A recommendation remains optional.

Review one package and apply it on restart. Reopen **Extensions → Install or update** and check the branch or offline kit again. The first package should show **installed**. The other package waits for its own approval. Review it and restart once more. Confirm both installed versions. If the till starts before any approval, neither waiting package should load or be reported as a failed installation.

## If a till assignment changes during setup

Review the branch and ZIP approval status before granting access. A central requirement or a shop assignment does not establish that Posnic reviewed the ZIP. An unavailable review list on an unconfigured offline till shows a warning. A blocked release stays blocked.

If a pending assignment shows **Offline kit expired**, obtain a fresh signed kit for the same branch from central Posnic administration. Connect it and select **Check offline setup kit** again. Review any pending access requests. An expired kit cannot authorize a new install. Existing installations stay in place. A package already waiting for restart must still pass the startup checks below.

The manager's approval follows the exact branch, release, policy revision and shop assignment revision. The till checks its locally recorded assignment again before activation, including kit expiration. If the assignment changes before restart, cancel the stale queue, refresh the assignments or kit and review the current release. Removing and reassigning the same ZIP also requires a fresh review. A withdrawn assignment stops future setup once received and leaves installed copies and sales data intact. Use Recovery to stop an installed copy.

A paired till reuses a staged package only when the branch assignment still points to the same ZIP, the local receipt matches, and the signed package and current withdrawal checks pass. A missing receipt means the till must fetch and verify the archive again. Standalone setup still verifies the supplied offline kit.

If Windows stops after saving the verified files but before displaying the permission review, the next assignment check can reuse the completed download for that same branch. It needs a current signed assignment, matching ZIP receipt and verified local files. The interrupted record cannot authorize installation. An emergency disable during transfer keeps the extension paused. A missing receipt or incomplete download requires a fresh transfer.

An offline till cannot learn about a remote change until it receives a new policy or kit. Previously recorded permissions that predate assignment tracking retain their existing compatibility checks.

## Restart with a queued assignment

A new desktop activation for an assigned package checks the current assignment before beginning a version switch. This happens before the background sync starts. The till checks the branch, policy and shop revisions, ZIP, catalogue signature and host compatibility. It uses one assignment request even when several branches share the queue.

After checking the source, Posnic rechecks the local license of each branch approving the switch. A mismatch pauses the queue before the activation journal is created. The working version stays in place. For a shared upgrade, a change at any approving branch pauses the switch for everyone. Check branch ownership before retrying. A shop cannot cancel another shop’s private queue.

- **Paired till**. Allow up to three seconds for the Gateway assignment request. If pairing or connectivity is unavailable, keep using the currently installed version. Reconnect and restart Posnic to retry. A routine offline launch with nothing queued needs no activation request.
- **Standalone till**. Keep the signed setup kit in place through restart. The till rechecks its signed policy, expiry, target and catalogue locally. If the kit is unavailable, restore it and restart. An updated assignment requires a new review.
- **Setup pending**. Finish setup and configure the extension source before restarting. Safe mode skips the queue.
- **Withdrawn or changed assignment**. Cancel the queued installation or withdraw the affected branch approval. Refresh the assignments and review the current version. Reconnecting alone never authorizes a changed assignment.

These checks apply to new assignment approvals. They do not initiate a download or provider operation. Separately, every activation, including a resumed switch, requires a current signed release decision. Provide the complete local review list alongside offline provisioning. See [the pre-upgrade inventory check](EXTENSION_UPDATES.md#before-upgrading-a-host-with-existing-extensions).

### Check the source before another restart

If **Install or update** shows **Installation paused**, confirm the package name and version. A manager for the branch that queued a single-branch installation can choose **Check connection** on a paired till or **Check signed kit** after reconnecting its offline kit. Shared updates and safe mode do not offer this check.

The check reads the current assignment and signed catalogue. It leaves the queue and active extensions unchanged. **Pending restart** means the assignment matched at the time of the check. Finish open sales and choose **Restart App** from the Posnic tray menu. Startup verifies the assignment again. If the source disappears a second time, the package stays queued. If the assignment changed, reopen Extensions and review the current assignment before proceeding.

## Review or dismiss a recommendation

Open **Extensions → Install or update** on the paired till. A recommendation is optional. Receiving, dismissing or restoring it does not download the package, create an installation or grant access.

- **Review recommendation** fetches the current signed catalogue and checks the exact recommended release. A changed, withdrawn or incompatible release cannot be substituted. Inspect the requested permissions before choosing **Apply on next restart**.
- **Dismiss this version** hides that release for this branch on this installation. Reconnecting or refreshing the same release keeps it hidden. A different release can appear separately. Open **Dismissed recommendations** and choose **Show again** to undo the dismissal.
- Required and shop-assigned releases have their own review controls. Dismissing an earlier suggestion cannot suppress either. Already installed versions and newer installations are omitted from the signed recommendations list.
- A standalone kit does not include a ZIP solely because it was recommended. It can carry the suggestion for later review. Use an authorized connected source or separately approved signed package to install it.

## Assign an optional release to linked tills

In the hosted shop, switch to the intended branch and open **Extensions → Marketplace**. Select **Assign to branch tills** and check the exact version and branch before confirming. This targets every eligible linked till in that branch, including future registrations. Each till checks the assignment during setup or its next policy check. Assignment does not approve new permissions or sign in to a provider. Central Posnic requirements always take priority.

For selected paired tills, open **Choose specific tills**, browse or search by part of a name, select up to 100 tills and choose **Review selected tills**. Check the branch, version, names and short identifiers before confirming. Arrow keys move between results, Enter selects and Escape closes the list without changing the selection. Clear the selection to return to branch-wide delivery. A re-registered machine has a different identifier and needs a new assignment.

A branch kit cannot identify a particular paired till. It leaves a selection for specific tills pending and excludes its ZIP and the selected till identifiers. When pairing finishes, use **Check connection**. Only selected registrations can receive that shop assignment. The manager must still approve access. A replacement registration needs a new selection.

Use matching updated versions of the exporter and till before preparing a new kit. Older kits cannot distinguish a stop from a pending selection. If a till already recorded a stop at that revision, review the branch selection and confirm a new shop revision. Do not reset its assignment history. After pairing, use a fresh online check instead of replaying the earlier branch kit.

Changing the marketplace search or category keeps your unfinished access review and selected tills on this page. Use **Clear filters** to find the listing again. **Cancel** on the assignment confirmation returns you to your selection without sending it. Choose **Review selection** to continue or **Clear** inside the till list to start over. Leaving the marketplace discards these unsaved choices. Only **Confirm assignment** submits the selected tills.

The list shows registrations that checked in during the last 30 days. Open **Till status** for the last report on this assignment. A report older than 24 hours is marked **Last reported**. Awaiting report means there is no matching report to show. These states describe delivery. They do not certify that an external account or connector is working.

### What a paired till reports

When paired policy sync is enabled, the till sends its license and branch identifiers, extension ID, policy revision, applicable shop assignment revision, delivery state and, when available, an installed connector's process state to the configured Posnic gateway. The connection uses device authentication. The report body excludes the authentication token, business records, package contents and provider error text. These checks support delivery and recovery. They do not provide remote control of the till.

Shop managers see the latest matching report for a currently linked till and current assignment. The dashboard excludes reports aged 30 days or more, future timestamps, unsupported states and reports for other branches or licenses. A missing or invalid report leaves the status at **Awaiting report**. Verify the till clock and assignment before trying again. The display limit does not delete stored records. Confirm storage retention and deletion on the gateway separately before deployment.

A selected-till assignment is only delivered through paired policy checks. Branch-wide offline kits cannot identify a particular machine and exclude these optional ZIPs. Use a branch-wide assignment for a standalone kit only when every eligible till may receive that package.

Choose **Stop future delivery** to withdraw an optional assignment. This keeps installed copies and saved records. Cancel already queued work separately on the till. To change versions, stop the old assignment and select the new release. A disconnected till needs a fresh kit to learn about the change. A release must be entitled and explicitly cleared for offline distribution before it can be included.

Operators must opt in with POSNIC_EXTENSION_ASSIGN_TILLS=1 on the hosted API and private delivery service. Keep it off on the till. Paired Windows hosts use POSNIC_EXTENSION_POLICY_SYNC=1 and their provisioned cloud configuration. Startup normally makes one automatic cloud check. A managed till waits for the current device assignment and a matching local branch. If assigned branches arrive separately, the till checks each newly available group. While waiting for local records, it checks the database after 5 seconds and doubles the delay up to one minute. These local checks do not contact the gateway or block checkout.

A signed review can require all assigned branches to be present. When the first check cannot verify the complete inventory, the next branch arrival triggers a check of the full available set. Each branch still needs its own consent. If a required package was unavailable at an earlier outlet, the next outlet arrival also rechecks that assignment against the current policy. Successful assignments at the first outlet are left alone. This retry uses the next outlet's scheduled startup check and does not create a polling timer. No additional cloud requests are scheduled solely because a local record is missing. If no further outlets are expected and a download is still pending, use **Check branch assignments** to retry. An optional POSNIC_EXTENSION_SYNC_MINUTES value of 15 through 1440 schedules checks after each prior one ends. Leave it unset until network, storage and operating costs have been approved. Safe mode skips these checks.

Managed tills confirm local branch readiness again before each scheduled check. If the replica is out of date, the till waits locally, starting at 5 seconds and doubling up to one minute. Once ready, it resumes the pending check. A network failure waits for the next configured interval or a manager retry. Reconnecting does not grant permissions or restart the till.

If a single response contains more than one assignment for the same shop, branch and extension, the till skips all copies for that combination. It keeps the previous verified policy and package pin, makes no download for those rows and sends no success report for them. Other extensions and branches continue normally. Resolve conflicting entries centrally, then choose **Check branch assignments** or wait for the next configured check.

## Reconnect after an offline start

On a paired Windows till, sign in as a manager, choose the branch and open **Extensions → Install or update → Check branch assignments**. This runs one delivery check for the selected branch. It does not turn on scheduled checks. If another check is running, wait for it to finish. If the connection is unavailable, reconnect the till and try again.

Review required and shop-assigned packages separately. The till reuses an unchanged verified package. It still needs permission approval for new access. Finish open sales before restarting. After startup, check the branch again to confirm the installed status. If you see a queued package, follow the displayed restart or recovery instructions first. Safe mode pauses these checks. Disconnected kit installations use **Check offline setup kit** instead.

### When only some packages arrive

On a paired till, a failed transfer or unreadable archive leaves the requested version **unavailable**. The till records the assignment and sends its status when the reporting service is reachable. Other assignments can still reach **needs approval**. A recommendation stays optional. No permission is granted for the failed download.

A required or shop-assigned release can become unavailable while waiting for approval. Posnic checks the package itself as well as the ZIP file, so repacking the same withdrawn version does not restore it. The requirement stays in place. Once an administrator restores approval, choose **Check branch assignments** to verify any saved copy and review permissions again. A withdrawn recommendation cannot be selected.

Check the connection, then choose **Check branch assignments**. The till retries the failed transfer and reuses unchanged packages after verifying their files and download receipts. If a replacement archive fails verification, the previous working version remains installed. Confirm the running version under **Installed**. If the failure repeats, have the publisher check the signed archive.

For a standalone till, **Check offline setup kit** validates the entire kit before changing an assignment. A damaged kit must be replaced even when the till already has a copy of the extension. An unchanged verified kit can reuse the staged package while it waits for approval. Review and restart for each outstanding activation.

### Check an installed assignment

In **Extensions → Installed**, managers can compare the running version with the version assigned to this branch. The assignment shows the last recorded delivery result. A failed update can leave the previous version running. Choose **Review assignments** to inspect delivery details before retrying. If the policy is unavailable, check again before making changes.

Only central Posnic administrators can make an extension mandatory. Required extensions have no ordinary Disable or Remove action. If one disrupts sales, finish any open sale if possible, then choose **Open recovery** and **Disable and retain data**. This emergency action remains available while an update is queued or the installer cannot read its signing key. It preserves the assignment and any previously approved queue entry. Review pending work under **Install or update** before restarting.

## Recovery and limits

If the dashboard fails but the shop API still responds, open `/api/extensions/v1/recovery` on your own shop host. Sign in as a manager with extension access, check the branch and version, and choose **Disable** followed by **Confirm disable**. Refresh if the branch or installation changed. This emergency stop uses the saved branch record without opening the package folder or signing key. It retains existing data. For an extension never opened in this branch, initial data is created only when a verified version is enabled. Other branches keep their settings.

**Unfinished operation** means an extension still has work recorded against the branch. Recovery withholds changes for that extension until the work is resolved. Check the original sale, payment or export and reconcile its outcome. Do not start a duplicate transaction or clear saved work manually. If the result is uncertain, leave the record intact and contact support. After resolution choose **Refresh status** in Extensions or **Refresh** on the independent recovery page. A queued installation alone does not prevent emergency disablement.

The host checks an independent central signature, license, branch, revision, expiry, signed publisher catalogue, approved offline distribution flag, compatibility, ZIP hash, package signature and declared access. The signed inventory is checked before importing any entry. Processing is per package. A storage fault can leave a partially staged kit. Check the assignments and retry with intact files. Rechecking the same kit does not create a second installation.

The kit includes at most 20 assignments, 24 MiB per ZIP, 64 MiB combined ZIP bytes and a 1 MiB index. Validity is at most seven days, shortened by catalogue or entitlement expiry. Renew expired kits to complete a pending install. Expiration does not disable an already installed release. A disconnected till cannot know about newer server changes until it receives a new kit or reconnects.

If a tool fails, use Recovery → Disable and retain data. If the app cannot open normally, choose Restart without extensions on the startup error page or in the tray, or start the closed app with --disable-posnic-extensions. After two interrupted startups with an active or queued extension, the next launch automatically pauses extensions. Cancel unwanted queued changes and review Recovery before selecting Exit extension safe mode in the tray. Offline setup is skipped in safe mode. Obtain a corrected, newly approved release. A policy change cannot bypass quarantine. Never restore the entire shop database over newer sales to repair an extension.

## Pilot evidence

The local browser and isolated database test exercised a synthetic kit from a separate issuer through import, permission review, activation via the restart handler, emergency disable and reimport. The actual installed Windows setup and offline sale still require verification. Do not roll out to customer tills based on these tests.

## Reading a till report

Disabling or removing a managed extension on this till stops its local connector and cancels automatic restarts. Withdrawing background access also stops it. Existing branch data stays in place. To resume, restore the approved package and its permissions, enable the extension, finish open sales and restart Posnic. Check the connector status before retrying any work. Reconcile unfinished orders first to avoid duplicates.

If setup reports `extension_desktop_name_conflict` in `extension-desktop-status.json`, two installed extensions claim one connector name or an independent connector already uses it. An independent connector keeps its configuration. When two extensions conflict, neither receives a new grant. Check which package belongs on this till. Resolve outstanding work before removing an obsolete package, or obtain a corrected signed dependency from its publisher. Disabling alone keeps the name reserved. Finish open sales and restart Posnic. A removed package can keep its saved records without reserving the name. Never delete credentials or edit the status file to resolve a conflict.

On the Windows till, open **Extensions → Your extensions** as a manager to check a local connector. Reopen the tab to refresh the reading, even when the till is offline. A package can be installed and enabled while the connector is stopped. **Open recovery** is available for a stopped process, a failure or a version mismatch. For setup required, check the signed dependency, branch assignment and desktop authorization. Never launch a second importer to clear a warning. A running process alone does not confirm that orders were imported or printed.

For a linked Windows till with policy sync enabled, an installed extension with a declared desktop connector can report its process state separately. Check **Marketplace → Till status** for assigned shop tills or **Extension policies** for a central policy revision. A report describes the most recent observation. After 24 hours the screens mark it as historical. With no polling interval, the first report can remain unchanged until the next startup.

- **Running** means the supervisor observed a child process for the requested version with the current desktop grant. Confirm the actual import, posting and printing separately.
- **Restarting**, **failed** or **stopped** describe the process lifecycle. Check local diagnostics before retrying. Avoid starting a second importer.
- If a new desktop connector fails twice before it becomes healthy, the next start blocks that signed build on this till. Reopening Posnic or reinstalling the same build does not clear the block. The extension may still show **Installed** while its connector reports **Failed**. Use Recovery to restore a compatible approved extension or install a corrected signed release. Verify the connector and reconcile pending work before resuming imports or printing. The block is local to this connector build and survives offline restarts.
- In Integrations, **Stopping** means the till is waiting for the managed connector to exit. If **Stop unconfirmed** appears, choose **Retry stop**. Do not reconnect or switch shops while the process may still be active. If retry fails, check the process on the till and reconcile any outstanding work before restarting. The supervisor blocks a replacement while it tracks a live child, and a failed stop interrupts local setup reset. A confirmed exit cannot cancel requests already sent to an external service.
- When a paired or offline review is saved, the till rechecks running extension connectors. A background check also runs every 15 seconds while the host is awake to detect expiration or changes to the managed approval file. The timer also checks the local branch, installed package digest, lifecycle, background permission and the encrypted local authorization record. Restoring a database with an older or missing authorization retires the running session. A connector request must use the same shop database and pass these checks before receiving credentials. A denied check or a local access check that takes over five seconds retires that session and requests a stop. These checks use the local database and files, so loss of internet alone does not trigger this timeout. If the database was unavailable, restore local access, check pending work and restart the till to provision a fresh session. A disconnected till cannot learn of a new withdrawal until it receives one. If the release loses approval, the till revokes its local session, requests a process stop and prevents restart with the old grant. Check the actual process before assuming external work has stopped. Keep pending orders and reconcile outstanding requests, delivery and printing before enabling a corrected version.
- When setup cannot renew access, a leftover desktop connector ZIP cannot replace the active version or reset its failure count. Reconnect and restart Posnic to prepare the signed dependency again. Disabling the connector while its ZIP is being unpacked cancels that update before it changes the active files.
- **Version mismatch** means the running or locally available connector differs from the version requested by the extension. Windows blocks a new start if an interrupted update or automatic rollback leaves a different version on disk. Other connectors can still start. Check the signed package, repair the affected extension or restore a matching approved version through Recovery. Restart Posnic and confirm the connector reports **Running** before resuming its workflow.
- **Setup required**, **disabled** or **unknown** indicate missing setup, a disabled connector or an unavailable observation. Verify branch selection, access and provisioning. Reporting cannot enable a connector or change permissions.

The added field carries a fixed state label. No credentials, endpoints, connector settings or process logs are attached. Earlier clients and packages without a desktop connector continue to show only installation status.

## Selling while extensions are paused

If startup fails, choose **Restart without extensions**. After two interrupted launches with pending extension work, the Windows startup guard also pauses extensions automatically. Check the pause notice before using the core till. Extension pages and their background jobs remain unavailable. A pending package stays queued. The recovery launch skips package and signing key reads in the loader.

If Posnic says it cannot read the installation queue, leave the queue file and package folders in place. Keep extensions paused and ask the installation administrator to verify the host storage and reconcile the pending request with the activation journal. Do not delete the queue or copy one from another till. A manager can still choose **Recovery → Disable and retain data** for a tool with no unfinished operation. Resume normal startup only after the administrator confirms the installation is safe.

For an interrupted sale, look up the bill and check payment status before trying again. A retry of the same cash sale must keep the original billing transaction ID. Starting a fresh sale creates a different ID. Confirm any uncertain terminal payment separately.

Before enabling extensions again, resolve any missing signing key through a trusted Posnic installation and review the pending update. Keep the original sales database. A missing key never authorizes an unsigned package.

### Full local marketplace check

Run `npm run test:extensions` from the POS root in a trusted checkout with root and API development dependencies installed. Use an isolated test environment with no production configuration. Install the matching Chromium build for your local Playwright package beforehand. Set these variables for the test process only.

| Variable | Value |
| --- | --- |
| `MONGOMS_SYSTEM_BINARY` | Absolute path to the local mongod executable used for disposable databases |
| `POSNIC_TEST_EXTENSION_ELECTRON` | Absolute path to the Electron executable for the offscreen renderer |
| `PLAYWRIGHT_MODULE` | Path to a local Playwright or playwright-core package if playwright is not installed in this checkout |

The command discovers extension tests in the root tests directory, native Node and integration suites in api/tests, connector supervision and startup recovery. It runs at most two test files concurrently and disables MongoDB binary downloads. The runner reports which checkout it exercises. It opens the keyboard sale page when present. On branches without that page, it exercises the desktop pending-order dialog. Set `POSNIC_TEST_RECOVERY_CHECKOUT=1` to require the keyboard page and fail if it is missing. Use `npm run test:extensions -- --checkout-only` for a focused rerun after a checkout change. This focused run leaves the full suite pending. Missing prerequisites, failed tests, skips and unfinished tests fail the command. The regular `npm test` and hosted workflows are unchanged.

Review the result alongside the installed Windows, deployed develop and applicable physical device checks. Provider responses use fixtures. Passing this command does not verify real GitHub authorization, private release availability, an Intuit sandbox company or the private administration and delivery repositories.

### Local regression check

Run `node --test tests/extension-startup-safety.test.cjs api/tests/extension-safe-sale.integration.cjs` from the POS root with API dependencies and an isolated MongoDB test binary. The test checks a paused loader, an unchanged interrupted request, a signed-in cashier, one paid sale after a duplicate submission and a single stock deduction. Repeat on an installed Windows till before rollout.

The cash sale test also submits a sale before the offline kit records a mandatory release as quarantined. After restarting the loader, it retries the same transaction. Check for one paid bill, one stock log, unchanged installation records and an empty activation queue.

Set `POSNIC_TEST_RECOVERY_CHECKOUT=journal` and supply `PLAYWRIGHT_MODULE` to exercise the desktop pending-order dialog in a local browser harness. The test drops the first response after the sales API saves the bill, reloads the journal from browser storage and retries the stored order through the dialog. It uses a synthetic cashier and a test transport adapter.

On branches containing `frontend/modern/keyboard-sale.html`, set `POSNIC_TEST_RECOVERY_CHECKOUT=1` to add keyboard checkout in a fresh test process. Supply `PLAYWRIGHT_MODULE` for local Chromium and optionally `POSNIC_TEST_EXTENSION_ELECTRON` for the isolated offscreen renderer. After the non-demo API check, the test enables demo mode for the keyboard sales page only in that process. It drops a successful cash response, checks the pending order and focused retry button, resubmits the same transaction, and reloads the till. Expect one additional paid bill, one stock movement and no pending order after reload. This test uses a synthetic cashier session and does not run a packaged Windows installation.

## Local checkout endurance check

Use the isolated test prerequisites above with a disposable temporary directory. Run `node --test tests/accounting-extension-endurance.cjs` for a six-cycle smoke check. For the eight-hour run set POSNIC_SOAK_MODE to `eight-hours` for the test process only. Do not run multiple copies. Save the SOAK summaries and final Node test result. A partial log is not a pass.

The full run schedules 480 paired cycles a minute apart. Each submits and retries a synthetic cash sale through the local sales API with extensions disabled, then repeats with the signed practice extension loaded. The order alternates. The simulator checks offline delivery every third cycle and a lost provider response every fifth cycle. The test compares stored sales, stock quantity, movement count and practice receipts. It uses no real provider, customer database or payment device.

The initial checkout POST must finish within 10 seconds, with p95 under two seconds in each group and an enabled p95 increase of at most 500 ms. Reject a two-minute sampling gap, any unposted job after reconciliation, duplicate or missing receipt, unexpected fetch or incorrect stock. The runner checks host process memory, CPU and handle growth and disposable database size against the limits printed at launch. These measurements cover the test process and the local practice workflow. They do not certify whole-machine resources, installed desktop latency or live provider performance.

### Checkout and return comparison

Set POSNIC_SOAK_MODE to `comparison` for the same test command in an isolated process. Each of 20 rounds uses four states. Safe mode skips the extension. Normal startup loads it. A damaged worker file in the disposable installation must fail verification while billing remains available. Restoring the original signed bytes and restarting the loader must enable the extension again. The database stays in place.

Check each $90 cash sale and $45 partial refund against stock, the printed receipt data, refund permissions and audit, and the business report calculation. Replay checkout, reject a stale return and check local sync markers across loader restarts. The test substitutes a local acknowledgement and disables sync notifications. It tests the practice accounting worker with simulated lost responses. No Gateway, cloud delivery or Intuit connection is exercised.

Compare initial checkout and authorized refund request times, report calculation time and local queue inspection time using the checkout limits above. Queue timing starts after receipt retrieval and measures the local check only. The test retains practice accounting state in memory. A passing comparison still requires separate verification of full process recovery, real devices, end-to-end sync and customer workflows.

### Stock recovery after process interruption

Run `node --test api/tests/extension-stock-restart.integration.cjs` with a local MongoDB executable configured through MONGOMS_SYSTEM_BINARY and a disposable test directory. The test exits a synthetic writer after the item changes but before the priority marker is written. It restarts MongoDB on the same data, retries the original operation, then reverses it with another dropped reply. The expected inventory sequence is 10, 9, 9, 10, 10. The test restarts MongoDB again after acknowledgement and verifies that the queue remains empty.

Extension stock writes and command decisions request MongoDB journal acknowledgement. On an uncertain outcome, replay the original operation ID and payload against its saved receipt. Never create a replacement debit or restore an older database to clear a stuck marker.

For the local sync helper, retain the marker snapshot from before reading and sending stock. After confirmed delivery, pass that snapshot to outbox.resolve. Bare IDs still acknowledge immutable events such as sales. Inventory requires the matching marker ID and revision. A stale acknowledgement leaves the current quantity queued for a fresh read and delivery. Do not reread a revision merely to acknowledge an older send. The separate sync agent and Gateway require their own end-to-end verification.

### Delayed inventory updates

When the till clock trails a previously synchronized item, an extension stock
change advances the item timestamp by at least one millisecond beyond that
item’s last version. This keeps an accepted change visible to the regular sync
scan and other tills. Replaying the same operation preserves its original time.

For a two-till rehearsal, compare the saved item quantity on each till and the
Gateway after a debit, delayed acknowledgement, reversal and replay. Check the
actual item values even when the priority queue is empty. Keep execution receipts
local. This scenario covers sequential changes with delayed delivery. Two
independent offline changes to the same starting balance require separate
movement reconciliation.

### Review pending stock after reconnecting

This workflow is for the isolated desktop stock trial. Keep the trial disabled
for customers. A manager with extension management and item read access can open
**Extensions → Recovery → Review stock sync** on the affected till, even when
the originating extension has been removed. Verify the branch name first.
The quantities shown are local balances. They can differ from cloud stock.

1. Compare the original sales and receipts with the shop records. Do not create
   another sale, take payment again or change the quantity to clear a warning.
2. For an upload failure, restore the connection. **Request sync** asks the
   local queue to send the existing item. It requires item write access and
   priority sync. A queued request does not confirm receipt. If the request
   times out, refresh before taking any other action.
3. Choose **Refresh stock**. An item stays pending until a matching confirmation
   returns to this till. Review subsequent pages and compare actual balances
   across the tills and the shop. An empty list covers only pending extension
   movements on this branch and till. It cannot confirm unrelated sales or
   identify every legacy edit.
4. For **Stock needs review**, preserve the local database and queue. Escalate
   to the shop administrator with the branch, item and time. Reconcile physical
   stock, authorized adjustments and the original sales. If a genuine delivery
   resolves a shortfall, record it through the ordinary receiving workflow and
   let sync retry. Never delete receipts or force a checkpoint. Conflicting
   restored histories require a separate reviewed reconciliation.

### Interrupted extension payments

If the terminal accepted a request but the till lost its reply, keep the original payment open for reconciliation. Check the original terminal transaction and the shop’s sale history. Never initiate another charge, switch tenders or cancel the reservation to clear an uncertain state. An unresolved intent or terminal session does not prove that money moved or that the transaction failed. Escalate unmatched records for reconciliation.

After restart, a verified capture can complete the original authorized sale. Check the sale ID, amount, tender breakdown and stock against the original receipt. If a split payment was already inserted, reuse the same confirmation. Any different split requires investigation even if the total matches. A disabled extension cannot initiate a fresh terminal request through recovery.

For an isolated local rehearsal, run `node --test --test-name-pattern="database restart" api/tests/extension-payments.integration.cjs` with the test prerequisites above. The synthetic provider keeps its counters while a disposable MongoDB instance stops and reopens the same data. Expect unresolved replies to stay locked, one paid sale after a verified capture, and one unchanged split sale after concurrent replays. A separate assertion checks journal acknowledgement on the actual database commands for payment, provider and sale writes. The test does not model physical disk failure or confirm real terminal settlement.
