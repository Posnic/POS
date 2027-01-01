# Private GitHub extension sources

This optional manager workflow is off until the host sets a GitHub App client ID. It never requires a GitHub CLI login. The existing local package and update channels remain available independently.

## First connection and repository selection

Set `POSNIC_EXTENSIONS_GITHUB_CLIENT_ID` to the public client ID. To show **Set up repository access on GitHub**, also set `POSNIC_EXTENSIONS_GITHUB_APP_SLUG` to the same app’s public slug from its GitHub URL. Use only the slug, such as `posnic-example`, without a URL, owner or credentials. Restart the host. For Basket Review and HKTVmall, configure both values. Existing hosts with only the client ID retain their previous device flow without the installation checks below. Verify that the app shown at both steps matches the one registered by your organization.

With the slug configured, Posnic checks the repository identity before listing releases, before downloading and again before staging. For private repositories it reads [GitHub’s installation permissions](https://docs.github.com/en/rest/apps/installations#list-app-installations-accessible-to-the-user-access-token) for the repository owner. The app must match the configured slug, be active, use **Only select repositories** and have exactly read-only Contents and Metadata. Posnic also checks [the repositories accessible under that installation](https://docs.github.com/en/rest/apps/installations#list-repositories-accessible-to-the-user-access-token). The repository ID, owner ID, private visibility and full name must match. Each check reads up to ten pages of 100 installations and ten pages of 100 repositories, stopping as soon as it finds a match. If the target cannot be confirmed within those limits, access is blocked. No account or repository list is sent to the shop. Removing a repository after preview prevents staging even when the installation and its permissions remain unchanged.

If the app was reinstalled, the repository was replaced or its visibility changed, reconnect before retrying. If access is too broad, have the organization owner correct it on GitHub. Public repositories can still be browsed without an installation on the publisher’s account. Private pilot releases still require private visibility and exact locks. A successful access check never marks a release as Posnic approved.

Under **Extensions → Install or update → Connect a GitHub repository**, follow the setup link if access is missing. On GitHub choose **Only select repositories**, select the intended repositories and verify read-only Contents and required metadata. Request the organization owner’s approval if needed. Follow [GitHub’s installation guide](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party) for account and organization options. Return to Posnic, enter the repository URL and choose **Connect with GitHub**. Installation grants the app access to selected repositories. Device authorization connects the current user. Posnic checks the specific release independently before offering installation.

## Check an installed GitHub extension

Open **Extensions → Install or update → Connect a GitHub repository**. A manager can choose **Check updates for** beside an installed extension. Posnic fills the repository URL from this branch’s release record. Selecting the shortcut makes no request to GitHub. Choose **Connect with GitHub** and authorize again. Editing the URL switches back to manual installation. Any manifest or lock still limits the releases you see.

Only a newer approved release for the selected extension offers **Verify and review access**. A matching version or older release remains visible for comparison. Use **Recovery** for rollback. If the installed package changes during the check, reopen Extensions. A missing shortcut can mean the installed package has no matching GitHub release record, the extension was removed or the host has no GitHub App configured.

On a shared host, Posnic checks every participating branch’s approval before suggesting a restart. If a private release loses approval, a saved release reference disappears or a branch approval expires, the update needs review. The other shops see the hold without seeing the repository or branch that caused it. Keep the current version running while the affected manager reviews the release. Posnic checks again after startup preparation and before switching versions.

## If GitHub access changes

If **Check authorization** shows a wait time and the code is still visible, wait and check again. Once Posnic confirms authorization, the code and **Open GitHub** link disappear. If the release list is delayed, choose **Refresh releases** after the indicated wait. You can use the same active connection. This step does not download or install an extension.

If GitHub temporarily limits requests, wait the number of seconds shown before trying again. For an active connection Posnic uses the later of GitHub’s retry time and the reset time for an exhausted quota. It waits 60 seconds when neither gives a future time. Checking early shows the remaining wait without contacting GitHub. Disconnect still works. If the authorization expires during the wait, reconnect after the wait ends. Posnic does not automatically retry downloads.

Choose **Open GitHub** to open the device authorization page. The link goes to https://github.com/login/device and includes no repository name or code. Confirm the app and read-only access on GitHub, then return to Posnic and choose **Check authorization**. If the browser does not open, type that address directly into your browser. Keep the code private. GitHub access alone does not approve a release for installation.

A GitHub connection belongs to one Posnic manager login, shop and branch. A separate login needs its own authorization, even for the same manager. Posnic rechecks access during release lookup and staging, before saving the release source and before returning that review. If the login loses access, sign in and connect again. Signing out does not instantly revoke GitHub authorization. An unused connection can remain in server memory until expiry. Files already staged or a source already saved do not grant permission to activate an extension.

When the one-time code expires, Posnic clears the code and link automatically. Signing in and refreshing releases do not extend the original session deadline. When a connected session expires, Posnic removes the release list and open permission review, keeps your repository URL and manifest, and prompts you to reconnect. A delayed download response cannot reopen the expired review. Choose **Connect with GitHub** again. A delayed response from the expired attempt cannot fill the new prompt. If another tab is already requesting a code for the same manager and branch, wait for that request to finish and use one tab.

If you choose **Check authorization** too soon, the device code stays visible. Wait the indicated time before checking again. Enter the code only on GitHub. If you decline or the connection expires, choose **Connect with GitHub** to start again.

If GitHub cannot provide the repository or release, Posnic clears the release list and unlocks the form. Check the HTTPS address, the app’s selected repositories and whether the release is still published. Reconnect and review the exact version again. A failed download leaves the installed extension and its data in place. A temporary request limit keeps the connection available until it expires. Wait before retrying.

If access changes while reviewing an update, Posnic clears the GitHub code and release list. The repository URL and version lock remain in the form. If the focused button disappears, keyboard focus returns to **Connect with GitHub**. Check the GitHub installation, reconnect and review the release again. A rejected download leaves the installed version, its permissions and shop records intact.

GitHub access lets you read a release. Posnic approval and branch permission review still apply.

## Review changes before applying

The access panel compares the selected release with the verified package and active approval for this branch. Look for new permissions, previously disabled permissions, changes to required status or purpose, and added or removed external destinations. A previously granted permission that the release drops appears under **No longer requested**. Optional permissions start unchecked each time. Select the ones this branch still needs.

If the previous approval cannot be verified, review the full list. A comparison describes declared access only. It does not approve or apply a release, and it does not compare the extension’s code. Other branches review their own access separately.

## When approval changes before restart

If **Installation paused** appears, check the queued version and the installed version shown for this branch. Posnic rechecks release approval before activation. An unavailable or withdrawn approval leaves the update unapplied. Cancel the queued installation or withdraw this branch’s approval for a shared update. Review the release again after the publisher resolves the issue and Posnic approves it.

If an installed update breaks a workflow, finish open sales, choose **Recovery → Disable and retain data**, then **Review previous version** when available. Review the prior version’s access before restoring on restart. The restored extension remains disabled. Check the saved records and resolve the cause before enabling it again.

## After a rollback

A Posnic approval applies to the release. Each branch also keeps its own record of packages replaced during recovery. If a published update or GitHub asset matches the branch’s saved receipt for a rolled-back package, the screen explains why the release is unavailable. A repair request cannot reinstall it. Select a corrected release and review its access separately.

A repackaged ZIP may have an unfamiliar file fingerprint. In that case Posnic must download and verify it before comparing its signed contents with the branch’s rollback record. If they match, Posnic stops before staging. A rollback in one branch does not revoke the publisher’s approval in other shops.

### Marketplace and linked tills after rollback

Check the **Installed version** separately from the release number on the listing. A release may still be approved by Posnic while this branch has rolled it back. Posnic hides new installation and till assignment actions for known matches. Manual ZIP verification also checks the signed package against the branch record. A repacked ZIP may need to be read before Posnic identifies it. For an extension with a rollback history, new till assignments may require downloading and verifying the package before the assignment can be saved.

Rollback does not cancel previously saved delivery instructions. To stop an existing shop assignment, open the affected branch’s Marketplace and choose **Stop future delivery**, then **Confirm stop**. Check the status of each linked till separately. Central policies stay in effect. **Download ZIP** can remain available where the publisher permits it. Downloading a copy does not remove a branch restriction.

## When GitHub connects but the list is empty

A successful connection can have no installable files. Posnic checks up to 20 recent releases. A repository with no visible published releases, including a drafts-only repository, needs a published release before browsing can work. Refresh after publication. A branch or a source archive is insufficient.

If only prereleases are visible, a private pilot needs its approved version lock. Disconnect, add the lock and reconnect. If a stable release has no eligible ZIP, ask the publisher to attach the signed extension ZIP within the 24 MB limit. Repository access never grants Posnic approval. An empty refresh clears prior selections.

Posnic checks publication status when listing files, resolving a locked tag and verifying the selected ZIP after download. A stable release must explicitly report both draft and prerelease as false. A private pilot must report draft as false and prerelease as true. Incomplete status, missing files or a changed digest stops installation. Refresh the release list after the publisher corrects it. Keep the installed version in place.

Removing GitHub access stops future imports through that connection. A previously submitted review copy or a centrally published package has its own approval record. To stop distribution, withdraw the release in central administration and coordinate emergency disable for installed copies.

## Configure a pilot

1. Register a GitHub App with device flow enabled. Limit it to read-only Contents plus required repository metadata. Have the repository owner install it on selected repositories only. Set the public client ID in `POSNIC_EXTENSIONS_GITHUB_CLIENT_ID`. Keep private keys and access tokens out of the client, configuration files and URLs.
2. Prepare a signed approval list outside the app. Set `POSNIC_EXTENSION_REVIEWS_FILE` to its absolute local path. Use an audience-specific list kept outside public assets. Private product names and repository metadata must stay private. Refresh before expiry.
3. Use Extensions → Install or update → Connect a GitHub repository. Enter the repository URL. Confirm the app identity, permissions and code at GitHub's device authorization page. Check authorization and refresh releases as needed.
4. Check the tag, ZIP and Posnic verdict. Only approved matches offer verification. Review permissions and explicitly apply on restart. Check the resulting installed version. If multiple branches use a shared pointer, coordinate the upgrade with the host operator.

After downloading a ZIP, Posnic checks every selected release in this repository before staging. It makes one authenticated GitHub request per distinct tag, checking the downloaded ZIP’s tag last. Each release must remain published with the expected stable or pilot status. Each selected file must still be uploaded with the same asset ID, name and SHA-256 and a valid size. The downloaded ZIP must also match the reported byte count. If a dependency changes, refresh the release list and review the whole selection again. This check reads metadata for the other packages without downloading or activating them. A missing release or lost repository access requires reconnecting. The previous installation and its data stay in place. This check applies to new GitHub downloads, including lockfile replay. Already installed extensions can still run offline.

**Disconnect** stays available while checking authorization, listing releases and downloading a package. When the host receives the request, it cancels pending GitHub transfers and clears the local connection. Late replies cannot reopen a review. Files already verified may remain staged. Disconnect does not undo an installation or cancel a restart you already approved. Use **Install or update** to cancel a queued change and GitHub settings to revoke repository access.

The connection is scoped to the application instance, database, license, branch and manager. It expires within 15 minutes. Use consistent routing for the short authorization flow. No refresh token is stored. Device flow requires GitHub access through the host. A server without a configured GitHub App does not render this section.

## Version selection

For an unlocked manifest, Posnic also shows warnings for recent ZIPs with the requested filename when approval is missing, blocked or unavailable. A tag and filename alone cannot establish the extension identity or version. Only an approved match offers **Verify and review access**. If any dependency in this repository lacks a unique approved match, no package from that selection can be staged. Choose **Refresh releases** after Posnic updates its review. Exact locks still use only the pinned tag and asset.

Before downloading and again before staging, Posnic rechecks approval and branch rollback history for the resolved packages in the selected repository. If one loses approval or matches a known rollback, refresh the list and choose a reviewed replacement for that dependency. Other repositories are checked separately. Each package still needs its own permission review.

For a stable package such as 1.2.0, Posnic accepts release tags such as `releases/pos+v1.2.0`. Use the original spelling and case in approval records and lockfiles. The tag can contain up to 100 letters, digits, periods, underscores, plus signs, hyphens and forward slashes. Empty segments and segments consisting of a single or double period are rejected. Do not URL-encode the tag yourself. The host encodes it when looking up the exact release. A valid tag alone does not grant approval.

Paste an optional manifest into the repository form. Exact versions, caret and tilde ranges for stable releases are supported. Only entries for the selected repository are resolved. For each it selects the highest matching approved version available among up to 50 ZIPs in the 20 most recent releases. Drafts and prereleases are ignored. No code is executed from a repository checkout.

```json
{
  "schemaVersion": 1,
  "extensions": {
    "example.orders": {
      "repository": "https://github.com/example/orders",
      "asset": "orders.zip",
      "version": "^1.0.0"
    }
  }
}
```

List each extension once at the top level. Nested and circular dependency declarations are unsupported. A stable version range can request discovery, but a saved lock must include every pin. Posnic rejects incomplete pins and conflicting locks before requesting a GitHub code. Two extension IDs cannot share a repository asset ID, a file at the same repository tag, an archive hash or a signed manifest digest. If a lock conflicts, verify each extension separately and save a fresh repository lock. Keep the installed versions in place during review.

After verification use **Save version lock**. Each file pins one release including version, tag, asset ID, ZIP SHA-256 and verified package digest. Paste its JSON to repeat selection. A missing, changed or ambiguous release fails without substituting a new one. A lock is private metadata. It grants neither download rights nor activation approval. Keep it out of public source control. There are no automatic repository updates or install scripts.

For multiple packages, open **Connect a GitHub repository** directly and paste the manifest. Posnic resolves each requested range before comparing it with the branch’s installed release. If the selected release matches the loaded package, local source pin and current approval, use **Save version lock** to recover its exact lock without downloading the ZIP again. A newer approved match still requires review. Select **Verify and review access** for each remaining package in that repository. Once every package has been verified, **Save repository lock** downloads one `posnic-extensions.lock.json` containing all those exact releases. Other repositories require separate authorization and separate locks. A refresh or disconnect clears the selection. Save before applying the first package. The download grants no permissions and queues no installation. Each extension still needs its own review and restart. The update shortcut for an installed extension only covers that extension.

A withdrawn version can be **Blocked** while its branch setting is still on. In **Your extensions**, filter by **Blocked**, open **Recovery** and select **Disable and retain data** to keep the branch setting off even if approval later returns. Check any running desktop connector separately.

When another package in the selection is already installed, Posnic checks its branch installation, exact source pin, loaded package and execution approval again during verification. If the installation changes or approval is lost, Posnic clears the stale selection. Choose **Refresh releases** to review the new list using the current GitHub connection. A previously downloaded lock describes an earlier selection and still requires current approval when used.

For new GitHub requests, verify every package in the selected repository before applying the first one. Each branch approval records a fingerprint of the target, the versions reused from the current installation and the other releases selected from that repository. Other repositories remain separate. If Posnic asks you to wait after repeated requests, keep the page open, wait one minute and try again.

Posnic pauses the selection if a companion release is withdrawn, lacks a matching verification record for this branch, or has unfinished work. Resolve uncertain payments using the original transaction before retrying. Never repeat a charge to clear a hold. At startup Posnic also verifies the staged files and checks compatibility with saved extension data across branches. Before switching the target version, Posnic checks the branch records, source pins, current versions, signed files, permissions and release decisions again. A changed selection holds the installation. Check the affected packages in **Your extensions** and **Recovery**. If the change was intentional, cancel the pending request and review a fresh selection. Keep withdrawn or damaged versions disabled. No rollback of shop records is required.

### After an interrupted repository upgrade

If startup switched the version on disk and stopped before saving branch approval, a later withdrawal can block the retry. On an unmanaged installation, Posnic can restore the last active version after an interrupted GitHub update if no branch has saved the new approval. For a shared installation, every participating branch must still have its original record and permissions. Posnic checks the previous signed package, each branch’s GitHub selection or ZIP receipt, required versions, unfinished work and saved data compatibility. If a branch has a central assignment or the recovery journal lacks the original installation fingerprint, automatic restoration is unavailable. The pending request remains available for review. Check the installed version and cancel the pending request if the proposed update should no longer proceed.

If even one branch already saved the new approval, Posnic retains the recovery journal. It can resume on a normal restart when the exact selection is valid again. While approval is missing, keep the affected package stopped. Use safe mode to inspect other extensions. Never remove the journal manually, repeat a payment, or restore an older sales database to retry a package update.

Each package still activates separately. A successful check does not authorize other packages to run. Review each remaining release separately. If a later installation fails, check the installed versions and use Recovery for any version you need to restore. Earlier approvals retain their original scope. The repository lock cannot switch all packages in one transaction or enforce ongoing dependencies after startup.

### Reuse a saved version lock

1. Open **Extensions → Install or update → Connect a GitHub repository**. For an existing installation, choose **Check updates** for that extension. For a new installation, enter the repository URL.
2. Paste the contents of `posnic-extensions.lock.json` into the optional manifest field. Authorize the selected repository through GitHub.
3. Check the version and Posnic approval status. Choose **Verify and review access**. Confirm the requested permissions before queuing the change. A saved lock cannot authorize a downgrade or restore a quarantined package. Use **Recovery** for a rollback.

To continue after a restart, reopen **Connect a GitHub repository**, paste the saved lock and authorize the same repository. Posnic checks current release approval and compares each exact lock with the branch installation, saved release record and loaded package. **Already installed in this branch** means this release needs no further download or install. Review the remaining packages one at a time. A withdrawn release still shows a warning. Existing access, disabled status and shop data stay unchanged when you check a lock.

An exact lock uses [GitHub’s published release lookup by tag](https://docs.github.com/en/rest/releases/releases#get-a-release-by-tag-name). This works with read-only Contents access. Posnic looks up each distinct locked tag once per refresh, even when that release has left the recent list or its ZIP is beyond the first 50 eligible files. A plain version or range without a lock still searches recent releases. A mixed manifest resolves both groups for the selected repository. Each package requires separate review.

A missing tag, changed asset, expired approval or failed lookup stops selection. Posnic never substitutes the latest version. Check repository access and the publisher’s approved release, then refresh. If the release was withdrawn, keep the working installation and wait for a reviewed replacement. The lock contains no ZIP or login credentials. For a new till without a connection, use a signed offline kit.

### Private release candidates and pilots

Normal browsing and version ranges exclude prereleases. A private pilot can use an exact version ending in `-rc.N` or `-pilot.N`, where N is a nonnegative integer. Each pilot requires its own full lock, including the publisher-verified package digest. Never rename a pilot as a stable release to make it appear in the catalogue.

1. For an authorized private pilot, review the exact signed ZIP against the already published private GitHub prerelease. Reject drafts. Keep client code and the private release details out of public repositories. The normal offline review command validates the ZIP and records its package digest.
2. On the trusted review host, export one lock from the signed approval list. Replace the placeholders with the approved extension ID and the complete lowercase ZIP digest. Use a new, private output path.

   ```sh
   node scripts/export-extension-pilot-lock.cjs signed-reviews.json <extension-id> <zip-sha256> posnic-extensions.lock.json
   ```

3. Give the authorized manager only the matching private lock through the restricted operator channel. The manager enters the repository URL, supplies the full lock in the manifest field and connects through GitHub. Confirm the **Private prerelease** notice, exact version, Posnic approval and requested access before applying. Keep the existing release in place if any check fails.
4. A newer pilot needs a newly reviewed lock. On a till with a pilot installed, choose **Check updates for** beside the installed version. The lock field receives focus. Paste the new lock before connecting, or leave the field blank to look for stable releases. The catalogue result above this form covers only catalogue updates. The host checks the exact repository name and private visibility when listing the pilot, before downloading it and again before staging. It rejects a changed release flag, a withdrawn approval and a mismatched file. The lock grants no GitHub or shop permissions. A private repository becoming public requires separate investigation of any exposure.

The export command works offline with the host trust key. It never uploads files, creates a release, changes visibility or installs a package.

## Publisher review

A GitHub grant only authorizes reading releases. Posnic approval uses a separate signed statement. The signed envelope has a UTF-8 JSON string in `payload` and its base64 Ed25519 signature in `signature`. The example below illustrates the issuer input. Replace the sample expiry with a UTC time within 30 days of signing. Replace placeholders in an authorized review environment. The signing key remains with the publisher.

```json
{
  "kind": "posnic-extension-reviews-v2",
  "expiresAt": "<UTC expiry within 30 days>",
  "releases": [
    {
      "repository": "example/orders",
      "tag": "v1.0.1",
      "asset": "orders.zip",
      "assetId": 12,
      "sha256": "<64 lowercase hex characters>",
      "id": "example.orders",
      "version": "1.0.1",
      "status": "approved"
    }
  ]
}
```

Use a lowercase repository identifier. Approval is tied to the exact reviewed archive. Set status to `blocked` for a withdrawal. Missing, expired or invalid review data cannot authorize an import. Never reuse an approved version for different bytes. The manager sees explicit unreviewed, unavailable or blocked warnings. The API verifies the downloaded digest and package against host trust before staging. The signed access policy and current shop revision remain required. The local pin is checked again at approval and queued startup. Existing offline installations do not need a live GitHub connection.

In **Your extensions**, managers see a warning when the signed list withdraws an installed package. A loaded worker loses permission to handle protected calls as soon as the host reads the withdrawal. Open **Recovery** and choose **Disable and retain data** to stop it. A withdrawn version cannot be enabled again while blocked. Install an approved replacement. If the host cannot verify its configured review list, restore the signed list before enabling a disabled version. A missing list prevents worker startup on updated hosts.

When you choose **Review previous version**, Posnic checks the saved package and its ZIP receipts against the current signed withdrawal list before asking for permissions. This includes packages uploaded directly without a GitHub connection. If the backup was withdrawn, leave the extension disabled and choose an approved repair. Your records stay in place. Posnic checks again when scheduling and applying a restore.

### Authorize execution separately

The example above approves distribution only. Keep the execution field absent
for packages awaiting a runtime decision. A branch manager can inspect a
staged ZIP, but cannot turn that decision into execution permission.

Only the central reviewer may add `"execution": "trusted-node-v1"` to an
approved v2 entry after independently reviewing the exact code, dependencies,
data permissions, destinations, failure handling and intended audience.
Treat this decision as trusting code to run on the host. Node permission
controls have limited scope. Untrusted third-party workers must remain
unauthorized until isolation is demonstrated. Record the reviewer and evidence
outside the package. A declaration in the ZIP, a GitHub grant, a mandatory
assignment or a shop approval cannot supply this decision.

Use the same execution decision for every delivery of a package. To revoke
execution alone, remove the field from all copies and issue a new signed
list. To stop distribution too, block the release as described below.
Preserve independent shop consent and license checks in both cases.

### Upgrade review lists before rollout

1. Inventory current, previous and queued versions on each host. Keep existing
   withdrawals. Do not automatically translate older approvals into trust.
2. Prepare v2 decisions for each eligible version on a controlled machine.
   The issuer always writes a v2 envelope. Older inputs cannot authorize
   execution. The updated host reads legacy v1 withdrawals and distribution
   decisions but ignores any execution field in v1.
3. Test the host update and its complete signed list together in isolation.
   Older hosts cannot verify v2 lists. Avoid replacing a shared v1 file under
   a mixed fleet. Use separate restricted delivery per compatible host cohort.
4. Run `node api/scripts/extensions.cjs preflight` with the candidate host and
   list against a stable inventory. Resolve `extension_execution_review_required`
   for both active and recovery versions before rollout. Keep untrusted
   packages disabled. Verify an offline restart and an ordinary sale.
5. Retain the previous installation and evidence for recovery. Never downgrade
   review enforcement to re-enable a refused package.

### Keep offline decisions current

The issuer sets `issuedAt` in UTC when signing. Use one synchronized signing
clock per audience. Each replacement must have a later issuance time. Two
different payloads with the same issuance time conflict. The host rejects
future-dated lists, validity periods over 30 days and a list at or beyond its
expiry. Reissue earlier v2 files lacking an issuance time before rollout.
The 30-day cap is a Posnic policy choice. Set a shorter period when the
deployment can reliably refresh more frequently.

Store the current signed list locally and deliver a complete refresh before
expiry. Include all withdrawals. When offline, the host cannot learn about a
new withdrawal until the replacement arrives. After expiry, keep extensions
stopped and continue ordinary billing. Never adjust the clock to restore a
package. Correct the system time from an authorized source and refresh the list.

After a normal host check, the service-owned installation root retains
`.review-history/current.json` independently of the replaceable review file.
It contains the issuance time, last recorded observation and signed payload
digest. Only the service should be able to write it. The host rejects older
lists, a downgrade to v1 and clocks earlier than the recorded observation.
It records a new decision or observed expiry immediately and refreshes the
time checkpoint at most once per minute otherwise. Read-only preflight does
not advance the checkpoint. These checks cannot detect every small clock
change or protect against a privileged rollback of the entire machine.
A new till needs a trusted clock and an independently current initial list.

If the history is damaged or a write is interrupted, retain the directory
and any `pending.json` file. Keep extension safe mode on and resolve storage
or permission issues. Do not delete history to clear a warning. Escalate to
central support for controlled recovery with the latest verified decision and
withdrawals. Reconcile pending transactions before enabling workers.
Test recovery on an isolated copy before changing the affected host.

The design uses expiration and rollback checks described by
[The Update Framework specification](https://theupdateframework.github.io/specification/latest/).
It does not implement the full framework.

### Repair an interrupted approval checkpoint

This operator procedure applies to a stopped host with a damaged or missing
checkpoint inside its existing history directory, or an unfinished checkpoint.
It cannot reset healthy history or recreate an absent directory. Do not use it
for a signing key incident or a full-machine restore. Escalate those separately.

1. Keep extension execution stopped. Resolve disk and access problems. Confirm
   the host clock with an independent trusted source. Preserve the installation,
   history, queue and pending transactions. Stop the API and all other writers
   before maintenance. The commands require the local installation root and
   take its runtime lock. No database connection is needed.
2. From the POS repository run
   `node api/scripts/extensions.cjs request-history-repair`. Send only the
   resulting `historyRecovery` code through the authenticated support channel
   after authorization. Never send the local request file, archive, shop data
   or credentials. A new request replaces the previous code. A request must
   be used within 24 hours, with a response issued after the request.
3. A central Posnic reviewer must independently verify the operator, host,
   audience and incident. The code alone proves none of them. Use the current
   authoritative release inventory and retain every applicable withdrawal.
   Add the code as the top-level `historyRecovery` string in the v2 issuer
   input and follow the signing procedure below. The list must be newer than
   both readable checkpoints. Deliver this response only to the affected
   host. Never place it in the shared feed.
4. Replace the local file configured by `POSNIC_EXTENSION_REVIEWS_FILE`
   atomically. Run `node api/scripts/extensions.cjs repair-history`. The
   host checks the bundled review key, signature, time, code and local
   evidence before consuming the request. It retains the prior evidence in
   the protected history directory. If interrupted, keep the evidence, check
   the host state and request a fresh decision if history remains damaged.
   Never edit checkpoint timestamps or manually clear a pending file.
5. Run `node api/scripts/extensions.cjs preflight` and investigate all holds,
   including withdrawn active or previous versions. Repair does not activate
   packages, undo payments, restore data or grant consent. Verify ordinary
   checkout and reconcile pending operations before restoring extension use.
   For subsequent regular renewals omit the recovery field and issue a newer
   complete list. Retain incident evidence under the approved local policy.

### Approve packages that have no GitHub release

For a direct ZIP or a Posnic-hosted package, a central reviewer can issue an archive decision without a repository or GitHub asset. Use an entry in the same signed releases list with source set to `archive`, the extension id, version, ZIP sha256 and status. Omit repository, tag, asset and assetId. The issuer reads the authorized ZIP locally, verifies its signature, metadata and access declaration and adds the manifest digest. This action does not upload or publish the ZIP, approve a repository, grant distribution rights or give a shop permission to execute it. Never transfer a customer package for review without explicit authorization.

### Issue an approval or withdrawal

Use a controlled publisher machine with the POS and API dependencies installed. A central reviewer must first inspect the exact archive, access request, license, audience and release identity. The signing tool checks the supplied decision and bytes. It cannot decide whether a release deserves approval.

1. Prepare a complete audience-specific JSON document as above. Include the numeric GitHub asset ID and the exact ZIP hash. Include outstanding withdrawals when refreshing the list. For an approved entry put the signed archive in a private folder named by the lowercase SHA-256 followed by .zip. Use one file per approval.
2. Supply the absolute path to the protected signing key through POSNIC_EXTENSION_REVIEW_SIGNING_KEY_FILE on the publisher machine only. It must match the existing Posnic extension trust key. Do not use a GitHub App key, access token or device-policy key.
3. Run `node scripts/sign-extension-reviews.cjs decisions.json private-archives signed-reviews.json` with a new output filename. The tool checks the archive hash, signature, immutable product ID, eligible version and declared access. It adds the verified manifest digest to each approval. A duplicate or conflicting decision fails. The command does not upload anything.
4. For a withdrawal retain the original identifiers, archive hash and packageDigest from the previous signed entry. Remove the execution field and change status to blocked. No archive is required for withdrawal. Distribute the complete signed list through the existing restricted operator channel. Verify its audience and replace the configured file atomically. Disconnected tills learn of changes only after receiving that file.
5. A host configured with an expired or invalid review file refuses new staging and activation until a valid list is restored. On restart, only versions with a current matching decision load. Protected API calls and worker dispatch also recheck approval. Keep the complete approval list available locally for offline use. Cancel the pending queue if a withdrawal prevents restart activation. Approval of a GitHub release also requires the original source pin. Removing the app configuration does not remove the pin.

Newly staged ZIPs record their archive hash against the verified manifest digest under the local extension directory. A blocked archive is checked again when queued and on restart. For older packages without a local receipt or for repackaged ZIPs, include packageDigest to block that signed package across channels. Previously installed software is not remotely disabled by this mechanism.

## Recovery and limits

On the desktop startup error screen or in the tray, choose **Restart without extensions**. You can also launch the closed application with `--disable-posnic-extensions`. This skips queued installation, extension registration and connector startup. Review or cancel the queued change before restarting normally. Safe mode does not clear a failed migration or modify sales. Existing operator rollback checks still apply.

If two launches end during extension startup before a stable interface, the next launch pauses extensions for this profile. The startup check begins immediately before the extension loader runs when an active version, an activation journal or a queued request exists. A responsive login page, dashboard or setup wizard clears the attempt after 30 seconds, or on a clean quit after it loads. Two interruptions do not identify a specific faulty extension. The app keeps existing packages and records intact.

In **Extensions**, inspect the queue before leaving safe mode. Cancel an unwanted request. Use **Recovery** to disable an affected tool. Finish open operations before repair. After review, choose **Exit extension safe mode** in the tray. A plain restart does not clear an automatic pause. Check storage if the startup marker is unreadable. The automatic pause applies to the desktop profile. Individual extension disablement applies to the selected branch.

Managers can open **Recovery** to disable a damaged tool without deleting its data. If the current files are unreadable, disable the affected installation before recovery. Posnic checks the recorded version and digest and requires a verified, previously approved target. Shared installations require all affected branches to stop and approve the same restoration. See [update warnings and recovery](EXTENSION_UPDATES.md#check-recovery-before-approving-an-update). **Review previous version** requires a prior shop approval, a compatible saved package and a new explicit access decision. Restoration on restart quarantines the replaced digest. A disabled tool remains disabled during repair. Without a verified predecessor, leave it disabled and obtain a corrected build. This workflow does not replay orders or reverse finished payments.

The GitHub review mechanism covers this import channel. A universal revocation service, independent publisher administration and automated device provisioning are separate work. Test the signed package, authorization and restart in isolation before rollout.

[GitHub device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Release asset API](https://docs.github.com/en/rest/releases/assets)
