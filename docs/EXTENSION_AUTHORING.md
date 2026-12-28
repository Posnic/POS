# Build a signed extension for Posnic

## Run a disposable example

Use a development checkout with the root and API dependencies installed. From its root in PowerShell run

```powershell
$env:NODE_PATH = (Resolve-Path api/node_modules).Path
node --test tests/extension-accounting.test.cjs
```

The [test](../tests/extension-accounting.test.cjs) packages the [sample](../examples/extensions/accounting-fixture), creates an ephemeral signing key, verifies and stages a ZIP under the temporary directory, runs its worker and removes the temporary package. The key never becomes trusted by a shop. The test makes no accounting requests. Do not use this sample as a real bookkeeping system.

## Create your own package

1. Copy the three sample files to your own private project. Give the extension a permanent lowercase reverse-domain ID and a new semantic version for every change. Keep manifestVersion and apiVersion at 1. Declare the worker and initial state by relative path. Check [host capabilities](EXTENSION_HOST_IMPLEMENTATION.md) before targeting a host.
2. List every command with its required staff rights. Declare each access permission with a plain purpose and map it to commands or connector operations. Choose host-defined permission IDs in src/extension-access-policy.js. Request only the data you use. Even a required extension needs permission review. Test what happens when consent is withdrawn.
3. Accept one JSON message on standard input. For plan, read payload.command and payload.state. Return one JSON object with ok true and result containing state, effects and result. The inner result allows booleans and short reference IDs. Plan at most one supported host effect. Finalize receives state and effect results and returns the next state. Keep workers deterministic and stdout free of logging. Never ship secrets, private databases, installers, dependency trees or arbitrary install scripts. A worker process is not a security sandbox.
4. Use the [UI contribution contract](EXTENSION_UI_CONTRIBUTIONS.md) for screens. Put settings on the extension page. For actual remote operations use a separately provisioned [connector](EXTENSION_CONNECTOR_TRANSPORT.md) with explicit destinations and separate company consent. Keep credentials outside the ZIP.
5. Hash the exact bytes of every included file except manifest.json with SHA-256. Set manifest kind to extension: followed by the stable ID and match the package version. Sign AssetUpdater.signedPayload(manifest) using the authorized publisher's Ed25519 signing service. Keep signing keys off tills. Add manifest.json at the ZIP root. Reopen through the host verifier and reject modified, duplicate, unsigned or incompatible files. Use the test as an executable packaging recipe.
6. Retain the immutable ZIP and its digest. Follow [GitHub approval and dependency locking](EXTENSION_GITHUB.md) or [signed updates](EXTENSION_UPDATES.md). Publish only to the authorized audience. Repository access alone cannot approve a release. A hosted listing must explicitly opt in with marketplace set to true. Separate ZIP download requires allowDownload set to true.
7. Test initial install, denied access, offline restart, concurrent branches, queue cancellation, bad updates, disabled recovery, rollback and data retention on an isolated shop. Keep earlier verified versions. Do not write a migration that requires restoring unrelated shop data.

## Accounting fixture contract

The sample uses synthetic demo-prefixed identifiers and USD cents. Connect requires explicit consent, company, item and account. Preview accepts a settled sale or refund and reserves the refund against its original sale. Inspect the proposed document in the test state. Approve queues it. Flush offline leaves the queue intact. A simulated lost reply leaves an uncertain result. On replay the fixture checks its receipt ledger before writing. Disconnect suspends work. Switching company or changing mappings cannot post an existing job under different settings.

This is a sequential, branch-local simulator. It does not read real sales, implement OAuth, send Intuit payloads or coordinate multiple databases. Before any sandbox pilot, implement server-side authorization, encrypted per-company token handling and revocation, provider-specific mapping and validation, a durable shared outbox with atomic claims, remote reconciliation and an operator view of uncertain outcomes. Test concurrent tills, partial refunds, taxes, rounding and expired consent. Keep production endpoints disabled.
