# Independent planner and signed-in trials

Use a new local directory outside version control for each dataset. These commands incur Bedrock charges. The author sees synthetic task descriptions without tool labels, routes, user records or credentials. Preserve the directory and its original seal. Never use holdout wording for debugging. Retire any exposed family before scoring another candidate on it.

Set ASSIST_EVIDENCE_ROOT to a private, durable test evidence directory outside the repository. Keep generated prompts, replies and full database snapshots private. Use a dedicated PowerShell process for live trials and close it after the run, including on errors. Never set the opt-in globally.

For a capped Nova-only run, set both `ASSIST_NOVA_LEDGER` (an existing absolute directory outside version control) and `ASSIST_NOVA_CENTS` (the approved whole-cent ceiling, at most 300) before the author step. Keep the same directory and amount across authoring, planning, signed-in testing and restarts. Verify the regional standard rates first. The ledger reserves the entire context window plus maximum output before each request and records usage in integer nanodollars. Failed requests keep their reservations. An exhausted budget can stop the run early. Preserve the ledger with the evidence. This guard covers only the three commands below. Omitting both variables retains the original uncapped workflow with a separate author model. A Nova-authored set needs separate independent scoring.

Run from the API directory using an authorized Bedrock profile and a local isolated MongoDB test binary.

```powershell
$env:ASSIST_LIVE_TRIAL = 'yes'
$env:AWS_REGION = 'ap-south-1'
$env:ASSIST_TRIAL_DIR = Join-Path $env:ASSIST_EVIDENCE_ROOT ('assist-' + [guid]::NewGuid())
node tests/ai-assist/independent/author.cjs
$env:ASSIST_TRIAL_RUN = 'run-1'
$env:ASSIST_TRIAL_SCOPE = 'all'
node tests/ai-assist/independent/trial.cjs
$env:ASSIST_HTTP_TRIAL = $env:ASSIST_TRIAL_DIR
node --test --test-name-pattern="sealed provider trial" tests/ai-assist/workflows.test.cjs
Remove-Item Env:ASSIST_HTTP_TRIAL, Env:ASSIST_LIVE_TRIAL
```

The planner captures 300 first attempts across 75 families and two additional attempts on 50 inputs. The application test sends all 300 through the real API in a temporary shop. It checks changes across 13 collections without approving any transaction. The trial uses the standard managed inference configuration. A provider call is counted only when attempted. A successful HTTP status does not prove a correct answer.

Use a new run ID with `ASSIST_TRIAL_SCOPE=development` for subsequent work on the 200 development requests. Only reuse a run ID to resume an interrupted run with the same source, pricing, oracle and dataset. The report must keep the first attempts distinct from development retests. The scorer in `oracle.cjs` measures the exact tool name or report key, including an explicit clarification for requests that cannot be performed in read mode. Check parameter accuracy, supported alternatives and persisted results separately.

A successful signed-in run writes `app-<run ID>/coverage.json` after checking the before and after snapshots. Each unique question counts once. The summary separates nonempty HTTP 200 replies with verified model usage from local replies and incomplete responses. Planner calls and extra provider calls within one request do not increase the question count. These totals measure coverage only. Check business correctness, independent sourcing and first attempts separately.

The baseline planner loads services that attempt to initialize the database at import. Run without a business database URI. Only the signed-in test needs a database. It creates its own temporary instance.

Run the offline verifier with node --test tests/ai-assist/independent/verify-inference.test.cjs. For a paired development run, use review-development.cjs with the same run ID and dataset. An optional ASSIST_BASELINE_RUN can refer to an earlier run of that dataset. Without it, prior scores stay empty. Each signed-in trial records its own app-<run ID> directory.

## Receipt corrections and provider costs

These are development regressions. Exclude them from the independent cohort.
From the API directory, run the isolated tests without provider charges.

```powershell
node --test --test-name-pattern="older refund clients|refund corrections retain" tests/ai-assist/workflows.test.cjs
npm test -- --runInBand 'ask-posnic-routing|ai-assist-return-selection'
```

The optional live test bills the configured AWS profile. Use a test profile
with Bedrock access, the local MongoDB test binary and no business database URI.

```powershell
$env:AWS_REGION = 'ap-south-1'
$env:RECEIPT_LIVE_EVIDENCE = Join-Path $env:ASSIST_EVIDENCE_ROOT ("receipt-review-" + [guid]::NewGuid() + ".json")
try {
  node --test --test-name-pattern="live receipt review" tests/ai-assist/workflows.test.cjs
  Get-Content -LiteralPath $env:RECEIPT_LIVE_EVIDENCE
} finally {
  Remove-Item Env:RECEIPT_LIVE_EVIDENCE
}
```

The test creates a paid synthetic sale, checks two full return previews, and
opens the editor. It asks a help question and refers back to the same ticket
after another checkout. The final turn must retain the original receipt, ask
for quantities and use one provider call below 2,000 input tokens. The sale
must be unchanged. Use allCalls for aggregate costs and exchanges for each
request. These arrays overlap. Do not add their totals together.
