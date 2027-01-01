# Prepare a customer extension for review

Use a clean, stationary source folder that you control. This local developer tool supports a single JavaScript worker, optional JSON initial state and a flat HTML, CSS and JavaScript page. Use synthetic initial state. Never run it against an installed shop or a live data directory.

From a POS checkout with root and API dependencies installed, run this PowerShell example in a private workspace.

```powershell
$env:NODE_PATH = (Resolve-Path api/node_modules).Path
node scripts/prepare-extension-review.cjs examples/extensions/accounting-fixture ./practice.review.zip extension.json worker.cjs state.json index.html review.css review.js
```

List each file explicitly. The names must match the metadata. The tool writes a new unsigned review ZIP and prints its SHA-256 and the individual file hashes. It does not upload the ZIP, run the worker, grant access, sign the package or install it. It cannot detect secrets inside the chosen files or establish compatibility with every host. Desktop connector bundles require separate review.

Inspect the actual archive, including the worker and initial state. Remove credentials, real transactions, personal data and any code you lack permission to share. Regenerate into a new file after changes. Retain the report privately. If preparation failed, discard any incomplete output before using a fresh name.

Only share through an authorized private review channel. The reviewer must verify the archive digest independently, inspect the code and permissions, and match the file hashes to the final signed manifest. The signed ZIP will have a different archive hash. Any changed payload needs a new review. A shop must use the approved signed release in Extensions. A review copy is intentionally rejected there.
