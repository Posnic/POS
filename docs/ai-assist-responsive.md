# Reproduce AI Assist browser acceptance

Run from a clean POS checkout with the API and frontend dependencies installed. Use a local Chrome binary, MongoDB for mongodb-memory-server and a local axe-core distribution. The evidence run used Chrome 159, MongoDB 8.2.6 and axe-core 4.10.3 on Windows. Set ASSIST_BROWSER_BIN, MONGOMS_SYSTEM_BINARY and AXE_CORE_PATH to those files before running the commands below. Use a new PowerShell session with no other test flags.

The harness starts a loopback API with temporary signing keys and disposable MongoDB data. It records simulated shop activity. It does not require customer credentials or live provider access. Printing stops at the POS print adapter. Keep the output outside the repository.

~~~powershell
$dest = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
foreach ($folder in 'till','reports','documents','composer') {
    New-Item -ItemType Directory -Path (Join-Path $dest $folder) | Out-Null
}
$env:ASSIST_AXE_PATH = $env:AXE_CORE_PATH
$env:ASSIST_TILL_DIR = Join-Path $dest 'till'
$env:ASSIST_TILL_INTERRUPT = '1'
node --test --test-reporter=tap --test-name-pattern='viewport checkout reconciles' api/tests/ai-assist/workflows.test.cjs
if ($LASTEXITCODE) { throw 'Checkout failed' }
Remove-Item Env:ASSIST_TILL_DIR
$env:REPORT_SPACE = Join-Path $dest 'reports'
$env:SHARE_UI = $env:CUSTOMER_UI = $env:REPORT_SPACE
$env:REPORT_ALL_SIZES = '1'
node --test --test-reporter=tap --test-name-pattern='ranked customers reconcile|payment chart retains' api/tests/ai-assist/workflows.test.cjs
if ($LASTEXITCODE) { throw 'Report workspace failed' }
$env:ASSIST_EVIDENCE_DIR = Join-Path $dest 'documents'
node api/tests/ai-assist/attachment-workspace.cjs
if ($LASTEXITCODE) { throw 'Attachment review failed' }
$env:ASSIST_LAYOUT_DIR = Join-Path $dest 'composer'
node --test api/tests/ai-assist/composer-layout.test.cjs
if ($LASTEXITCODE) { throw 'Composer failed' }
Write-Output $dest
~~~

Expect 15 checkouts, 22 report workspaces, 11 document reviews and 66 composer states. The report suite checks a paginated customer table and payment charts in two currencies. The attachment suite covers both theme palettes, keyboard navigation, invalid image recovery and PDF controls. The composer test simulates a reduced visual viewport. These results cover the web widget in Chrome. Native keyboards, physical devices, installed desktop builds and independent holdouts require separate verification.

To audit a delivered evidence archive, run the following command with an independently obtained digest.

~~~text
python scripts/verify-assist-review.py Acceptance-review.zip --sha256 EXPECTED_SHA256
~~~

The verifier checks the sealed baseline separately and recomputes provisional credit. Older bundles without the responsive matrix retain their earlier score.

## Check receipt amounts and keyboard navigation

Use a fresh PowerShell session with the three executable and script paths above. Run these commands at the repository root. The first test generates the synthetic receipt and register records. The second replays its API responses in the widget at four widths. The signed-in viewport checkout suite above exercises submission separately.

~~~powershell
$dest = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $dest | Out-Null
$env:ASSIST_PACK_PROOF = Join-Path $dest 'pack.json'
$env:ASSIST_CAPTURE_DIR = $dest
try {
    node --test --test-name-pattern='selling units bind' api/tests/ai-assist/workflows.test.cjs
    if ($LASTEXITCODE) { throw 'Receipt fixture failed' }
    node --test --test-name-pattern='selling unit warnings|review priced items|cash previews use' api/tests/ai-assist/presentation.test.cjs
    if ($LASTEXITCODE) { throw 'Receipt controls failed' }
} finally {
    Remove-Item Env:ASSIST_PACK_PROOF, Env:ASSIST_CAPTURE_DIR
}
~~~

Inspect payment.json and the Items, Short and Exact screenshots. The table should show ₹24 and ₹45 with unit prices beneath them. Review items must keep the table in view after the next paint. Tab to Back to payment and press Enter. The amount field must regain focus with ₹60 still entered and ₹9 remaining. Choosing Exact cash should set ₹69. Neither navigation step may submit a sale. The automated accessibility scan covers the checkout card. Independent usability review remains separate.

## Run the mobile task audit

Use a fresh shell with Chromium, axe-core and MongoDB paths configured as above.
Set ASSIST_HANDSET_ROOT to the Mobile-App checkout with dependencies installed.
Build the Expo web client there with npm run build:web. Return to the POS root
and run the following in PowerShell. Use synthetic records only.

~~~powershell
$dest = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $dest | Out-Null
$env:ASSIST_HANDSET_PROOF = $dest
$env:ASSIST_TASK_AUDIT = $dest
$env:SUPPLIER_RETURN_HANDSET = $dest
$env:QUOTE_HANDSET = $dest
$pattern = 'mobile refund quantity|handset damaged return|mobile tender selection|mobile catalog price revision|mobile supplier payment selects|mobile purchase review|mobile model picker|mobile supplier return verifies|mobile quotation checks|mobile report explorer|mobile refund recovery|mobile payment mismatch|mobile checkout weekday'
node --test --test-reporter=tap --test-name-pattern=$pattern api/tests/ai-assist/workflows.test.cjs
~~~

Check the test count (46 at introduction) and 52 task JSON files. Two tests
each exercise four widths. Keep each run in a new directory. A failing
workflow, reported WCAG violation, page exception or document overflow above
one pixel fails the audit. Review incomplete axe checks separately, including
contrast. Check screenshot clipping inside scroll containers manually.

Each task records elapsed milliseconds after opening Assist, click and field
change events, API paths and status, and checks at screenshot time. Timing
includes automation, screenshot captures and earlier scans. The final capture
can precede the last assertion. A failed request can be an intentional fault.
Compare each task with its workflow assertions and TAP result. These measurements
do not establish human completion rates, native accessibility or provider speed.

### Contrast follow-up and dialog focus

The opt-in handset task audit uses the Chromium build from Playwright with
screenshot styles enabled. Run its controls with the same environment.

~~~powershell
node --test api/tests/ai-assist/handset-contrast.test.cjs
~~~

The scanner treats icon fonts and text over SVG charts as incomplete in
some layouts. For each incomplete contrast target the audit records the
original selector and its reason, then checks the rendered background.
Black and white text-fill probes identify pixels where a glyph paints.
A transparent probe samples the underlying background without changing the
layout. The test compares the computed opaque sRGB foreground to every
sampled background using relative luminance. It applies a minimum ratio of
3 for Feather icons and 4.5 for text and placeholders, without rounding.
When a target has no painted pixels, the probe scrolls it into view and
then restores all previous scroll positions. The archived screenshot
always shows the original state before probing.

Inspect each screen's samples alongside its review array. An index refers to
the corresponding color-contrast target. A fail result fails the workflow.
Disabled controls, no-visible-ink and review results are never counted as
passes. The probe does not establish native contrast, real screen-reader
behavior, font legibility or overall WCAG conformance.

The model picker tests check search focus, isolation of the background
shop, and focus restoration on Escape and Done. Changing the effort or
closing a draft must preserve the existing request and model scope.
