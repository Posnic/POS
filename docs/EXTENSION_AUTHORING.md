# Build a signed extension for Posnic

## Supported Posnic versions

Declare the supported host range in the signed `extension.json` when a release depends on particular Posnic versions. For example, `"posnicVersions": ">=1.10.0 <2"` allows Posnic 1.10.0 and later stable 1.x versions. Use a nonempty semantic version range of up to 256 characters. Each alternative separated by `||` must be nonempty. Keep the signed catalogue entry aligned with this range.

The desktop uses its running Posnic version. A standalone API uses its own package version. The package verifier enforces this restriction on archive inspection, staging, queueing, startup, recovery review and worker reload. Repository authorization and a published catalogue cannot expand it. Earlier signed packages without this field retain their existing manifest, API and capability checks. A host predating this check cannot enforce the new field, so keep older-host restrictions in the release channel as well.

After a POS upgrade or downgrade, the installation page checks the signed host range for the queued package and each selected companion. A mismatch pauses installation. Choose compatible versions for the entire selection. Cancel a queued incompatible update from the original branch if activation has not begun. A compatible current version can still load. When the current version itself is incompatible, use Recovery to stop the extension and review a compatible previously approved version. Recheck access, pending operations and branch data before enabling it. Do not edit signed files or activation pointers.

## Package limits and desktop dependencies

Use one signed ZIP with the root manifest and at most 250 signed files.
The upload limit is 24 MiB, the expanded file budget is 20 MiB and the
root manifest has a separate 128 KiB limit. Use ordinary files, consistent
directory spelling and paths that are valid on Windows. For example, use
one spelling for the parent of both `views/index.html` and `views/app.js`.
Avoid nested archives in runtime packages and source handovers. The reader
rejects common archive suffixes and file signatures even when renamed.
These checks do not establish that arbitrary binary content is safe.

A declared desktop connector is the one supported nested ZIP. Declare
`desktop.connectors.v1` and specify the exact dependency name, version,
`desktop/connector.zip` and `desktop/connector.json`. Keep its compressed
ZIP within 2 MiB and its separate signed manifest within 128 KiB. Every
inner file must match that manifest. Inner files count toward the shared
expanded budget and may not contain further archives. Package inspection
checks inventory and hashes. The desktop host independently verifies the
connector signer and checks the assigned build before installation.

For a new delivery, the host records the expected connector digest before
writing the ZIP. An unassigned delivery cannot be adopted as an independent
connector on restart. The supervisor checks the assigned ZIP in memory and
passes only verified members to staging. Leave independently provisioned
connectors on their existing update path. Before rollout check for older
deliveries without this marker and reissue incompatible packages.

## Run a disposable example

Use a development checkout with the root and API dependencies installed. From its root in PowerShell run

```powershell
$env:NODE_PATH = (Resolve-Path api/node_modules).Path
node --test tests/extension-accounting.test.cjs
```

The [test](../tests/extension-accounting.test.cjs) packages the [sample](../examples/extensions/accounting-fixture), creates an ephemeral signing key, verifies and stages a ZIP under the temporary directory, runs its worker and removes the temporary package. The key never becomes trusted by a shop. The test makes no accounting requests. Do not use this sample as a real bookkeeping system.

## Test the Windows renderer

Run the following command from the POS checkout with the root and API dependencies available to Node, Playwright installed and MONGOMS_SYSTEM_BINARY pointing to a local MongoDB executable. Use a disposable temporary directory. Set MONGOMS_RUNTIME_DOWNLOAD to false to avoid downloading MongoDB. The tests create their own synthetic shop and signed packages.

```sh
node --test --test-concurrency=1 tests/extension-github-journey.browser.test.cjs tests/extension-marketplace-install.browser.test.cjs
```

The default uses headless Chromium. To repeat the checks on Windows, set POSNIC_TEST_EXTENSION_ELECTRON for the test process to the absolute path of the trusted Electron executable matching the root package lock. Use the Electron runtime binary, never an installed customer application. Check that all six scenarios pass with zero skips and that each prints the locked Electron version.

The offscreen window loads Posnic’s desktop preload and checks sandboxing, context isolation and web security. Each run has a fresh profile. The test saves the ZIP to that profile and compares the bytes without a native chooser. GitHub and delivery services use fixtures. Restart checks invoke the package loader in process. The installed application, first-run wizard, tray restart, native save dialog, device pairing and deployed service need separate verification.

## Create your own package

1. Copy all six sample files to your own private project. Give the extension a permanent lowercase reverse-domain ID and a new semantic version for every change. Keep manifestVersion and apiVersion at 1. Declare the worker and initial state by relative path. Check [host capabilities](EXTENSION_HOST_IMPLEMENTATION.md) before targeting a host.
2. List every command with its required staff rights. Declare each access permission with a plain purpose and map it to commands or connector operations. Choose host-defined permission IDs in src/extension-access-policy.js. Request only the data you use. Even a required extension needs permission review. Test what happens when consent is withdrawn.
3. Accept one JSON message on standard input. For plan, read payload.command and payload.state. Return one JSON object with ok true and result containing state, effects and result. The inner result allows booleans and short reference IDs. Plan at most one supported host effect. Finalize receives state and effect results and returns the next state. Keep workers deterministic and stdout free of logging. Never ship secrets, private databases, installers, dependency trees or arbitrary install scripts. A worker process is not a security sandbox.
4. Use the [UI contribution contract](EXTENSION_UI_CONTRIBUTIONS.md) for screens. Put settings on the extension page. For actual remote operations use a separately provisioned [connector](EXTENSION_CONNECTOR_TRANSPORT.md) with explicit destinations and separate company consent. Keep credentials outside the ZIP.
5. Hash the exact bytes of every included file except manifest.json with SHA-256. Set manifest kind to extension: followed by the stable ID and match the package version. Sign AssetUpdater.signedPayload(manifest) using the authorized publisher's Ed25519 signing service. Keep signing keys off tills. Add manifest.json at the ZIP root. Reopen through the host verifier and reject modified, duplicate, unsigned or incompatible files. Use the test as an executable packaging recipe.
6. Retain the immutable ZIP and its digest. Follow [GitHub approval and dependency locking](EXTENSION_GITHUB.md) or [signed updates](EXTENSION_UPDATES.md). Publish only to the authorized audience. Repository access alone cannot approve a release. A hosted listing must explicitly opt in with marketplace set to true. Separate ZIP download requires allowDownload set to true.
7. Test initial install, denied access, offline restart, concurrent branches, queue cancellation, bad updates, disabled recovery, rollback and data retention on an isolated shop. Keep earlier verified versions. Do not write a migration that requires restoring unrelated shop data.

### Packages without a page

Omit the optional `ui` entry for a package that needs no page. A manager with
read access to its module can still find its version and assignment under
**Extensions → Your extensions**. The package adds no navigation link.
Disable it to pause use. **Remove from shop** retains the data, and **Restore**
leaves the package disabled until the manager enables it. For a required
package, use **Recovery**. Only central Posnic administrators can change
the requirement.

## Accounting fixture contract

The sample uses synthetic demo-prefixed identifiers and USD cents. Connect requires explicit consent, company, item and account. Preview accepts a settled sale or refund and reserves the refund against its original sale. Inspect the proposed document in the practice page. Approve queues it. Flush offline leaves the queue intact. A simulated lost reply leaves an uncertain result. On replay the fixture checks its receipt ledger before writing. Disconnect suspends work. Switching company or changing mappings cannot post an existing job under different settings.

The practice page uses the host’s isolated extension frame. It needs both state.read and state.write in the signed policy. Host staff rights still determine who may create previews, approve exports or connect the company. A read-only user can inspect the queue and refresh. Never store tokens in this branch state.

1. Use a development setup with Chromium available to Playwright and a local MongoDB binary configured through MONGOMS_SYSTEM_BINARY. The integration test serves a temporary API on loopback and uses a disposable database.
2. In the practice page connect the demo company and preview the $25 paid sale. Check the demo item and account before choosing **Approve export**.
3. Try **Simulate offline**. Confirm the job stays queued. Choose **Simulate lost reply**, disconnect and reconnect. Use **Reconcile** to match the original receipt. Refunds require a confirmed sale and the original mappings.
4. Preview and approve a $5 refund. Choose **Simulate timeout before posting**. The original sale reserves $5 and no receipt is created. Choose **Reconcile**. Only a confirmed rejection by the simulator returns the export to review. Approve the same event again.
5. Have two sessions try to post that refund from the same revision. One write should commit. Refresh the other session. Expect $20 net, $20 available for further refunds and two posted receipts.
6. Preview a second $5 refund. Approve it, simulate a lost reply and reconcile from the second session. Expect three distinct receipts, $15 net and $15 still refundable. No second refund can start while the first remains uncertain. Revoking consent blocks further state reads.

### How the practice simulator resolves an uncertain export

| Evidence for the same company and event | Result |
|---|---|
| One matching receipt, including the amount, currency, document type, item, account and original sale reference | Mark it posted without another write. |
| No receipt and a separate confirmation that the simulator never accepted the export | Return the original event to preview and require new manager approval. |
| No receipt with an unknown outcome, conflicting details or duplicate receipts | Leave the job on hold. Do not submit another export. |

The simulator can distinguish non-acceptance because it controls both sides of the exercise. Do not infer non-acceptance from a timeout or an empty search in a real provider.

### Rehearse exports from independent till databases

The practice page shares a single branch database across browser sessions. A separate command-line exercise runs the signed worker against **three independent till databases** and a fourth database for a shared queue and simulated provider receipts. They use one temporary MongoDB process. The companion lives in `examples/extensions/accounting-practice-outbox.cjs` outside the signed ZIP. It is limited to 100 practice events per shop and company. The browser page and installed tills do not call this companion.

With the root and API dependencies available, point `MONGOMS_SYSTEM_BINARY` to a local MongoDB executable and use a disposable test directory. Run from the POS checkout.

```powershell
$env:MONGOMS_RUNTIME_DOWNLOAD = "false"
node --test --test-name-pattern="independent till" tests/extension-accounting.test.cjs
```

The test creates the databases, runs the worker and checks these outcomes.

| Situation | Expected outcome |
|---|---|
| A company reconnects while another till is matching a sale or competing to claim a refund. | Stop the old attempt even when the mapping is identical. Keep the sale queued locally and leave the new refund unclaimed. Start a fresh replay to match the existing receipt or claim the refund. |
| A company disconnects, reconnects with the same mapping, or a till disconnects after reservation. | Recheck the connection before sending. Release only this unsent reservation. Leave earlier uncertain exports intact. |
| A refund or its original sale is no longer settled at the final check. | Stop before sending. Reconcile the changed source before trying again. |
| Two tills approve the same $25 sale. One loses its reply. | One provider receipt. Both tills can reconcile it after reconnecting to the original company and mapping. |
| A $5 refund loses its reply. Another till requests a new refund. | The new refund waits until the original $5 receipt is matched. |
| Two separate $15 refunds compete for the remaining $20. | Only one succeeds. Total refunds are $20 and the sale has $5 remaining. |
| A second till posts the same sale after the first till reads the journal. | Read the journal again and reconcile the existing claim. If the receipt still has no claim, stop for review. |
| The shared company disconnects while a till looks up a posted receipt. | Keep the local export queued. Reconnect to the original company and reconcile the same receipt. |
| Settlement changes, a provider amount changes or a refund gets a different receipt ID during readback. | Keep the till queued. Compare the original event with the provider record before acknowledging it. Never send a replacement. |
| The original sale is no longer settled or an earlier refund’s account mapping changes. | Stop before reserving another refund. Check the original sale and every earlier credit against their saved requests and provider receipts. |
| A writer stops after claiming an event and no receipt is visible. | Keep the event uncertain. An empty lookup never authorizes a second write. |
| A till disconnects before it records a successful provider response. | Reject the stale local revision. Reconnect and acknowledge the original receipt. |
| A refund reply is lost and the sale or an earlier credit is no longer settled. | Report a conflict. Keep the refund queued until the original evidence matches again. Reconcile the existing receipt without sending another refund. |
| An event changes amount or a provider returns mismatched or duplicate receipts. | Hold the event for review without posting again. |

The simulator checks the current till revision, company connection revision and settlement evidence again before dispatch. Only the writer that knows it has made no attempt can release its reservation. A crash or any failure once dispatch begins leaves the outcome uncertain until reconciled. A disconnect after the final check cannot recall a request already in flight. This exercise uses synthetic records and does not establish live provider behavior.

Every till must supply the same stable event identity for the same business transaction. The shared journal reserves the event and refund balance together before the simulated provider write. The receipt collection allows duplicates so the test can detect accidental extra writes. A local acknowledgement uses the till revision captured before dispatch.

### Run the local QuickBooks connector exercise

The independent till command above also builds a separate signed practice variant, `1.3.0-connector.2`. The normal accounting ZIP keeps its existing permissions. The variant declares `practice.export` and `practice.reconcile`, requires manager access and adds `reports.export` to the review. The connector implementation is in `examples/extensions/accounting-practice-connector.cjs`. Leave it outside the ZIP.

The test launches an isolated child process on loopback. Posnic signs each request for the selected shop, branch, manager and package. The export payload accepts a synthetic event ID only. The supervisor supplies the till and settlement callbacks, which check current branch consent. The child uses a separate practice database and rejects repeated request IDs even after a restart.

The test loses a reply after a $25 practice sale, restarts the child, rejects the repeated transport request and reconciles the sale through a new request. A $5 refund waits during a company disconnect. After reconnecting, two refund attempts leave a single refund receipt. The final report contains two matched transactions.

This test calls the host transport directly. Its supervisor, grants, event feed and provider are fixtures. The standard browser sample still runs locally without the connector. Do not use the test harness with live records or Intuit credentials.

### Check the signed page through the connector

Run `node --test --test-name-pattern="signed accounting frame" tests/extension-accounting.test.cjs` with the same local database and Playwright configuration. The test signs the connector variant with the connector controls enabled in its review script. It opens the Extensions module, loads the signed frame and uses the host connector API with a synthetic manager session. The separate connector process uses a disposable grant. A read-only staff request must be denied.

Choose **Connect demo company**, preview the $25 sale, choose **Approve export**, then **Export through connector**. Preview the $5 refund on that sale and repeat the approval and export. Choose **Reconcile receipts**. Expect two matched receipts, $20 net and zero pending. Changing the simulated refund total must identify a conflict without changing either local receipt. The test feed contains only this sale and refund.

A report requires the till’s current company, item and deposit account to match the shared journal. Disconnecting the till or switching the company or mapping stops reconciliation. Even a reconnect to the same company during a scan invalidates the old report. Choose **Refresh**, confirm the company and mapping, then choose **Reconcile receipts** again. The two receipts should still match without resending either transaction.

The normal sample at version 1.2.2 keeps its simulator controls and permissions. Neither exercise connects to Intuit. Live authorization, provider records, a production supervisor and installed desktop verification remain separate.

### Check settlement before sending a practice receipt

The signed frame test uses `examples/extensions/accounting-practice-settlement.cjs` in the supervisor. Keep it outside the ZIP. It reads only synthetic branch details and `practice_pos_receipts` in the disposable `practice` database. The supervisor binds one sale and one return to known demo event IDs. The extension cannot choose a collection, shop, receipt, amount or provider account.

Run the signed frame test above. An unpaid bill must leave the queue untouched. After payment, the connector can send the original $25 receipt. A subsequent $5 return leaves $20 on the bill. Match the return snapshot to the refund transaction by ID, date and amount. Send one refund only after reconciliation finishes. Missing, repeated or inconsistent records stop export. A full $25 return cannot reuse approval for $5.

The exercise covers non-taxable USD receipts in America/New_York. It checks the outlet date, license and branch and rejects training, deleted and void records. Multiple returns, other currencies, taxes, real sale access and live Intuit credentials are outside this exercise. The other practice tests use in-memory settlement events to simulate faults independently.

### Check QuickBooks Online practice documents

Run `node --test tests/extension-quickbooks.test.cjs` from the POS root. This offline check uses synthetic US, USD, non-taxable, single-line sales and refunds. The companion in `examples/extensions/quickbooks-practice.cjs` has no HTTP client. Use the independent till exercise above to test its integration with the shared practice queue.

| Source evidence | Practice document | Readback check |
|---|---|---|
| Settled $19.99 sale | SalesReceipt with one line of 19.99 | Item, account, amount, quantity, unit price, date, currency and zero tax must match. |
| Settled $0.01 refund | RefundReceipt with a positive line of 0.01 | Confirm the original sale and remaining balance in the shared journal. A changed provider receipt ID stops replay. |
| Missing event, altered amount, unknown tax or unsupported currency | No new claim | Resolve the difference before attempting another export. |

The example reads a separate synthetic event feed. It checks the company, shop, transaction identity, date, settlement, currency, amount and mapping labels. Item and account IDs come from the fixture. Each claim stores the complete proposed request. A later change to the mapped QuickBooks ID prevents acknowledgement. The simulated provider returns a separate response with an assigned receipt ID. The journal saves that ID after matching the returned document. A missing readback leaves the claim uncertain.

### Read-only company reconciliation

The practice and QuickBooks sandbox supervisors request MongoDB majority acknowledgement with journaling for every company journal change. A sale or refund waits for the reservation acknowledgement before provider dispatch. If the acknowledgement is missing, inspect the same event in the journal and reconcile its original document number. Leave a claim with no visible receipt pending. Never delete a reservation or issue a replacement event to force a retry. A saved claim can survive even when the client never received its acknowledgement.

With a cached MongoDB binary configured in MONGOMS_SYSTEM_BINARY, run `node --test --test-name-pattern="database restart before provider visibility|unacknowledged reservation" tests/extension-quickbooks.test.cjs`. The local test reopens the same isolated WiredTiger database after each simulated lost reply and checks the write concerns on captured database commands. Provider access remains synthetic. An orderly database restart cannot establish behavior under power loss or storage failure.

Call `await outbox.reconcile()` on the connected practice companion to compare journal claims, settled events and simulated provider documents. The report covers one shop and company. Before returning it, the companion rereads the settled events it used, the provider receipts and the journal revision. If a comparison detects a change, run reconciliation again. A changed receipt can invalidate the balance for later refunds. A failed scan never authorizes another export. These comparisons detect changes between reads and do not lock the external provider. The practice scan stops above 200 provider records. It never writes a receipt, acknowledges a till or retries an export.

| Status | What to do |
|---|---|
| matched | The shared journal recorded the verified receipt. A till may still need to refresh. |
| awaiting-acknowledgement | A matching receipt exists after an interrupted reply. Replay the same approved event to record the receipt. |
| uncertain | A claim has no receipt yet. Wait for evidence before deciding whether it was sent. |
| missing | A previously confirmed receipt is absent. Investigate the provider history. |
| duplicate or orphan | Compare the provider records with the journal before any further action. |
| conflict | Check the settled event, mapping, receipt ID and returned document. |

When the QuickBooks sandbox supervisor reconciles with a till, every local job marked posted must have exactly one local receipt. The receipt ID and document must agree with the shared journal and provider. Missing, duplicate or changed local evidence produces a conflict and stops dependent refunds. Keep the original event and investigate the discrepancy before retrying. A job recorded only on another till can still match at company level. A queued job with no local receipt may still need acknowledgement. A journal-only scan cannot confirm a till's saved receipt.

For each shop and company, one provider receipt ID can identify only one event of the same receipt type. If two events share an ID, the audit flags both as duplicate. Replay leaves the pending event queued until the duplicate is resolved. Another company can use the same ID independently.

Before sending another refund, the companion rechecks the sale and all earlier refunds for that sale after reserving the amount. The sandbox supervisor checks the provider receipts again after waiting for export access. A confirmed partial refund counts against the balance even when its till has not received the acknowledgement. Reconcile the original event on that till without issuing a replacement refund. If a prior credit changed, it releases only the new unsent reservation. This exercise uses fixtures throughout.

The request ID is stable for the shop, company and event. The example keeps this ID outside the transaction body and uses a separate short document number. See Intuit’s [request ID guidance](https://static.developer.intuit.com/output_html/qbo/docs/learn/learn-basic-field-definitions.html). The [SalesReceipt reference](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/SalesReceipt) describes the restriction on linking refunds through the API. Posnic retains the original sale reference locally and omits LinkedTxn. The [RefundReceipt reference](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/RefundReceipt) explains the refund account and line requirements.

This exercise assumes synthetic item and account IDs, a non-taxable item and a known USD currency. It cannot validate company settings, posting dates, tax behavior, exchange rates, or whether Intuit preserves every field. A local pass is insufficient evidence for enabling real exports.

### Rehearse a refund during a storage or provider failure

Use isolated synthetic records, a local MongoDB test binary and simulated providers. Set `MONGOMS_SYSTEM_BINARY` to the binary path and `MONGOMS_RUNTIME_DOWNLOAD=false`. Inject storage failures in the database adapter. Never fill a shared disk.

1. **Cash refund recovery.** Run the login and both refund cases together so the handset has an authenticated session.

   ```sh
   node --test --test-name-pattern="real password login|authenticated handset only reconciles a committed cash refund|handset receipts flag an interrupted damaged cash refund" api/tests/mobile-pos.integration.cjs
   ```

   Require three passes. Check that a damaged return prompts review without offering another payout and that a committed refund reconciles only once after a lost reply. A login pass alone provides no refund evidence.

2. **QuickBooks receipt recovery.** Run `node --test --test-name-pattern="pending refund survives" tests/extension-quickbooks.test.cjs`. Require one pass. The accounting fixture rejects the receipt ID write and returns HTTP 503 while two tills retry. Verify that the reservation and source record survive. After recovery both tills must match the same sale and refund references with one provider write per event.

3. **Payment provider recovery.** Record this result separately for each payment connector in scope. Simulate an accepted refund, a lost reply, an unavailable lookup and an interrupted completion write. Confirm the original claim stays pending until reconciled, with one provider refund and one stock return where applicable. If the connector fixture is absent on the candidate, record the check as pending. Cash and accounting tests cannot verify a processor refund.

During recovery keep the original refund reference and export journal. Resolve the payment outcome with the original provider before exporting. If accounting evidence is unavailable or inconsistent, leave the claim pending and reconcile it before considering another submission. An accounting receipt alone cannot establish that money was returned.

### QuickBooks sandbox transport

If a settlement changes during a receipt lookup, leave the original claim in the journal. Check the sale and any earlier refunds against the provider before resuming. Reconnecting the same company does not clear a pending claim. Retry the original event only after resolving the discrepancy. The connector checks for the existing receipt before acknowledging the till. A changed settlement also invalidates a reconciliation in progress. Run the report again after the records agree.

The optional supervisor module `examples/extensions/quickbooks-sandbox.cjs` exports `sandboxOutbox({ db, shop, company, realmId, readEvent, authorization, checkAccess, fetcher })`. Keep it outside the signed ZIP. The existing practice page and local simulator have no authority to submit sandbox transactions. Live use requires separate Intuit sandbox consent and a reviewed supervisor connection. No live connection is configured by this example.

Run `node --test tests/extension-quickbooks.test.cjs` with `MONGOMS_SYSTEM_BINARY` pointing to a local MongoDB test binary. The transport case uses synthetic responses and skips without that binary. It exercises an interrupted sale from one till, a second till finding the receipt and simultaneous refund submissions. Confirm exactly one POST per event. Keep the existing practice tests for settlement, partial refunds and disconnect behavior.

- Supply a supervisor-owned `checkAccess` callback bound to the current operation, actor, company, branch and verified package. Only an explicit boolean `true` allows a provider request. The connector checks again after settlement and journal reads, immediately before obtaining the dispatch token. An OAuth token alone does not authorize export.
- After revocation, leave queued jobs intact. Discard stale approvals and review the current permission revision. If no write was attempted, release only the unsent reservation. If a reply was lost, keep the claim across restarts and reconcile the receipt after renewed consent. Never clear the journal to force another send.
- Use a dedicated `quickbooks_sandbox` database. Both tills must share its `sandbox_export_journal`. Use one stable shop and company alias per sandbox realm. Do not rename aliases, switch the realm or reset the journal to retry unresolved work.
- Supply a synchronous supervisor callback returning the current in-memory grant with environment `sandbox`, shop, company, numeric realm ID as a string in `realmId`, access token in `accessToken` and expiry in Unix milliseconds in `expiresAt`. Keep tokens out of package settings, logs, fixtures and the database. The supervisor handles refresh and revocation. The adapter checks the grant before each call and again after receiving the response.
- The injected test fetcher replaces HTTP. Without that override, the transport uses the fixed Intuit sandbox endpoint. The example supports only reviewed, settled synthetic USD receipts with one non-taxable line. Verify document numbering and mappings against the sandbox before enabling the adapter.
- A missing or ambiguous response after a write leaves the claim unresolved. Replaying looks up its document number and checks receipt identity and amounts before acknowledgement. It never repeats the POST. If the receipt stays absent, investigate in the sandbox. The read-only report checks journal claims only and cannot detect unrelated orphan documents.

Reference material includes Intuit’s [request identifiers](https://static.developer.intuit.com/output_html/qbo/docs/learn/learn-basic-field-definitions.html), [queries](https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries), [sales receipts](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/salesreceipt) and [refund receipts](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/refundreceipt).

### Building and supervising the private sandbox pilot

Use `buildSandboxArchive(privateKey)` from `examples/extensions/quickbooks-sandbox-package.cjs` with an isolated test signer. The returned ZIP contains the signed manifest, metadata, initial state, worker, page, script and stylesheet. It must stay private. The module builds `example.quickbooks-sandbox` independently from `example.accounting`. Inspect the permission to send synthetic receipts to Intuit before approving this digest. The sandbox manifest excludes the simulator’s flush command. Signing or loading this package does not grant Intuit access.

The separate supervisor calls `listenSandbox({ db, binding, secret, till, readEvent, sandbox })` from `examples/extensions/accounting-practice-connector.cjs`. Use the dedicated sandbox database. Keep the random 32-byte connector secret in protected supervisor storage. Bind the current extension ID, verified package digest, license, branchId, userId, shop, company and realmId. Provision the returned loopback port through the normal scoped connector mechanism. Reject unverified packages and unapproved branches before starting the service.

- The supervisor supplies `sandbox.authorization()` with the matching grant and binding fields, and `sandbox.assertAccess(binding, operation)` which must confirm current permissions and return true. In tests provide `sandbox.fetcher` to intercept Intuit calls. Never take those values from the package.
- The manager commands are `sandbox.export` with just a synthetic event ID and `sandbox.reconcile` with an empty payload. Authenticate every request and keep the replay collection across restarts. The supervisor reads settlement evidence and the till’s approved queue independently. Only its trusted acknowledgement adapter may mark the receipt posted after verification.
- **Disconnect this till** clears the local mapping. It preserves the queue and leaves Intuit consent unchanged. To disconnect the shared company, stop new claims, disconnect the shared journal and revoke the provider grant through the supervisor. Reconcile uncertain writes before resuming.
- Run `node --test tests/extension-quickbooks.test.cjs` with the MongoDB setting above and `PLAYWRIGHT_MODULE` pointing to a local Playwright installation to include the rendered workflow. The test uploads the signed sandbox ZIP through the dashboard, checks the matching test release approval and permissions, processes the restart queue with the installed package loader and opens the signed frame. Use sandbox mapping, preview and approve the $25 sale, export it, then preview and approve the $5 refund. Reconcile receipts and confirm two matches, $20 net and zero pending. A second isolated till replays the same events. The dashboard shell, login, settlement records and provider responses are synthetic. The extension routes, signed frame messaging, loopback connector and namespace writes run locally. No live OAuth or permanent signing keys are needed.

Before dispatch the sandbox supervisor checks the till revision, approved job,
settlement evidence, shared connection and outstanding reservation again after
waiting for access. A disconnect followed by a reconnect is a new decision.
A confirmed pre-dispatch denial releases only that attempt's unsent reservation.
If the provider might have received a write, keep the reservation. Reconcile
by the original document number and verify the receipt before acknowledging
the local event. A missing query result is inconclusive. Never clear the claim
or submit a replacement sale or refund to resolve an uncertain result.

#### Authorizing one sandbox company

For a manager using the private supervisor in a browser, use the two HTTP handlers returned by `oauth.browserRoutes(resolveManager, '/settings')`. With a registered callback of `https://supervisor.example.test/quickbooks/callback`, mount them as follows on the authenticated supervisor only.

```js
const routes = oauth.browserRoutes(resolveManager, '/settings');
app.post('/quickbooks/callback/start', routes.start);
app.get('/quickbooks/callback', routes.callback);
```

Use an authenticated same-origin POST to start the flow. Serve both endpoints over HTTPS and preserve the registered Host and original request path. Keep the callback query out of proxy and application logs. Supply a server-side `resolveManager(req)` that returns `{ sessionId, binding }` from the current authenticated manager session and approved installation, or returns null when unavailable. Never derive the binding or session ID from a query parameter. Use the same OAuth instance throughout the round trip. The callback needs the original session on the navigation back from Intuit.

The handlers redirect to the fixed local settings path with a `quickbooks=connected` or `quickbooks=retry` hint. Determine actual access from the grant and the current permission check. The hint cannot authorize an export. Redirects carry no callback codes, tokens or error details. The handlers set no-store and no-referrer. No public POS route is registered automatically.

The supervisor can create one `sandboxOAuth({ binding, clientId, clientSecret, redirectUri, assertAccess })` instance from `examples/extensions/quickbooks-sandbox-oauth.cjs`. Use only development credentials from protected server storage. Register an exact HTTPS callback without a query or fragment. Configure the expected sandbox realm in advance. Intuit shares authorization endpoints across environments, so the supervisor must provision the correct credentials. Accounting requests stay on the sandbox host. See [Intuit’s setup guide](https://static.developer.intuit.com/output_html/qbo/docs/develop/authentication-and-authorization/oauth-2.0.html) and [sandbox discovery document](https://developer.api.intuit.com/.well-known/openid_sandbox_configuration).

1. Authenticate the manager and resolve the current shop, branch, package digest, company and staff account on the server. The supplied access check must require both current release approval and till permissions. Bind one supervisor instance to that identity. Keep the session identifier private.
2. Redirect the manager to the URL returned by `await oauth.begin(sessionId)`. Pass an opaque, high-entropy server session identifier. Only the accounting permission is requested. On the registered callback, use the trusted configured origin and the original request path and query. Call `await oauth.complete(sessionId, callbackUrl)` in the same session. Exclude callback queries and credentials from logs, remove the query by redirecting immediately and set a no-referrer policy. The state expires after five minutes. Each validated callback is consumed once.
3. Supply `sandbox: { authorization: oauth.authorization, assertAccess: oauth.assertAccess }` to the listener. The supervisor checks access before refresh, shares one rotation among concurrent requests and keeps the newest refresh token private. The default in-memory version requires a new authorization after restart. For persistent consent use the encrypted store below. Never run multiple independent refreshers for the same grant.
4. On an authenticated company disconnect, stop new exports, disconnect the shared journal and call `await oauth.disconnect()`. Local access closes immediately. If remote revocation fails, retry disconnect and verify revocation with Intuit before reconnecting. A till disconnect only clears the local mapping.

Use `node --test tests/extension-quickbooks-oauth.test.cjs` for offline authorization cases. Tests inject synthetic Intuit responses. Deploying the authenticated callback, provisioning the supervisor key and verifying live authorization remain separate release gates.

#### Retaining sandbox consent across supervisor restarts

For the persistent pilot call `await openSandboxOAuth(options, { db, key })` from the same supervisor module. Use the same options as the memory-only version. Supply a dedicated 32-byte random key as a Buffer from protected supervisor storage, separate from MongoDB, transport keys and the ZIP. Use the isolated `quickbooks_sandbox` database with journaled writes. Never put the key in an extension setting, browser, log, test screenshot or shared journal.

The encrypted record in `sandbox_oauth_grants` binds one client and realm to the exact callback, shop, branch, staff account, company, extension and digest. After opening, call the live access check before reading a token. The listener does this for every operation. If the key, binding or callback changes, disconnect using the previous configuration before provisioning the replacement. If the original key is lost, revoke the app in Intuit and verify revocation before resetting the supervisor. Keep a single supervisor for the realm.

Each write checks the previous record version. Before a refresh leaves the supervisor, the stored grant moves to a state that permits only revocation. An interrupted refresh requires a disconnect and a new authorization. A failed disconnect can be retried after restart. If the provider accepted a rotation and its response was lost, verify revocation with Intuit because the last known token may already be obsolete. An interrupted initial exchange reserves the record for five minutes. Browser consent sessions never survive restart.

Run `node --test tests/extension-quickbooks-vault.test.cjs` with the local MongoDB binary configured. The test uses random keys, synthetic grants and isolated data. Deployment still requires protected key provisioning and live recovery checks.

#### Recovering a sandbox export after authorization changes

If the supervisor detects expired authorization or lost access before sending a sale or refund, it releases only its own unsent reservation. The approved event stays queued on the till. Restore access and retry that same event. Existing receipts and earlier refund claims remain intact.

Once the supervisor attempts a POST, a timeout or lost response leaves the claim in place. Reconcile using the original document number. An empty lookup does not permit another POST. A later matching receipt can confirm the original export from either till.

#### Recording a verified receipt on the till

Pilot version `1.0.0-pilot.3` changes the package digest. Review the new package and grant access before testing it. The supervisor creates `sandboxTill({ db, journalDb, descriptor, binding, currentActor })` from `examples/extensions/quickbooks-sandbox-till.cjs`. Use a separate synthetic `quickbooks_till_*` database per till and the shared `quickbooks_sandbox` journal. Supply a verified descriptor and resolve the bound staff member’s current permissions from trusted POS records on every check. Include `till.assertAccess(owner, operation)` in the supervisor’s approval check. Keep the central release approval check in place.

After provider readback, the adapter checks the connected company, mapping, connection revision, queued document and verified journal receipt. It submits the acknowledgement through the POS namespace executor with the expected till revision. The worker accepts proof only from trusted host context. A page command cannot supply it. If the local write fails, restore access or refresh the till and replay the same event to reconcile the existing receipt. Never create a replacement sale to clear a pending acknowledgement.

The deployed supervisor, live OAuth lifecycle, provider-specific mapping and installed desktop workflow still require validation before enabling this pilot.

After restoring the shared journal, reconcile each till with the same sandbox company before resuming exports. An `orphan` means a receipt or posted job on that till has no corresponding journal claim. Pause exports for that company across all tills, compare the original settlement, provider receipt and journal backup, then restore verified records and repeat reconciliation. Never resend a payment to rebuild the journal. A single till cannot detect a missing posting known only to another offline till.

### Before the QuickBooks Online sandbox

The exercise uses synthetic records only. A real connector still needs a supervised shared service, authenticated till and company binding, Intuit authorization and revocation, protected token storage, verified source events, provider-specific mappings, remote receipt matching, and checks for tax, rounding and expired consent. Keep production endpoints disabled.
