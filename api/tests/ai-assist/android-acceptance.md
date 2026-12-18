# Android AI Assist acceptance

Use a disposable Android emulator and the isolated workflow test database. Never point the fixture at a customer shop. The workflow app supplies a Cloud runtime descriptor and mounts the POS login controller. The register fixture binds the open till to the login device. This tests the native client and backend together. It does not certify production discovery, store signing or physical hardware.

Start each run from the POS root with a new empty evidence directory. The test requires the same MongoDB test binary as workflows.test.cjs.

```powershell
$env:ASSIST_ANDROID_PROOF = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))).FullName
$env:ASSIST_ANDROID_CHECKOUT = '1' # use '0' for the report scenario
Write-Output $env:ASSIST_ANDROID_PROOF
node --test --test-name-pattern="native Android AI Assist" api/tests/ai-assist/workflows.test.cjs
```

In another shell, use adb reverse on the test emulator to map tcp:5517 to the port in ready.json. Connect a fresh test install manually to 127.0.0.1:5517 and use the disposable mobileqa user defined in the test. Open AI Assist. Capture screenshots at each step. Signal the fixture by creating the named empty files in its directory within 20 minutes.

## Cash checkout

Ask “Create a sale for 5 Pepsi and 3 Coke. Apply a 10% discount and receive 500 cash.” Create `review` and wait for reviewed.json before touching payment. Compare with before.json. Confirm cash twice in quick succession, wait for the receipt and create `finish`. Inspect after.json and trace.jsonl. The expected net payment is 301.50 and change is 198.50. Check the stock, register and operator audit assertions.

## Payment report

Ask the question from ready.json. After the access refusal, create `grant`, wait for `granted`, repeat and save the CSV through Android. Read it back from storage. Create `change`, wait for `changed`, and retry the original export. Verify the 409 leaves the original file unchanged. Repeat the question and save again. Compare both files with the response rows and verify the only change is KWD 1.235 to 1.236. Create `finish`.

Remove the reverse mapping on the test emulator and clear both test environment variables before normal suite runs. Keep evidence outside Git.

## Access change during a payment report

Set `ASSIST_ANDROID_IDLE=1` instead of the checkout flag before starting the isolated fixture. Use the matching mobile build and a new evidence folder. Ask the question in ready.json, capture the payment breakdown, background the app and bring it back. Verify that the figures remain visible and the trace records a revision-only check.

Create the empty file `revoke` and start timing. Wait for `revoked`. Without touching the app, verify the report disappears and the Sell screen is visible. Save `cleared.json` with the measured `observedMs` and the list of visible English accessibility `labels` from the Android view hierarchy. Capture the screen. Reopen Assist, repeat the question, check the permission message and absence of figures and export controls, then create `finish`. Verify the test result and trace. Clear the idle flag after testing.

## Mobile web purchase budget

Use a fresh, empty directory and the same isolated MongoDB binary as above.
This scenario uses the mobile web bundle in Chromium. It does not require an emulator.
In the POS checkout, run the following in PowerShell.

```powershell
$env:ASSIST_ANDROID_PROOF = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))).FullName
$env:ASSIST_MOBILE_BUDGET = '1'
Write-Output $env:ASSIST_ANDROID_PROOF
node --test --test-name-pattern="mobile budget against isolated POS API" api/tests/ai-assist/workflows.test.cjs
```

Build the matching Mobile-App checkout with `npm run build:web` before starting the POS test.
Once ready.json appears, set MOBILE_BUDGET_DIR to the printed path in a second shell
in Mobile-App. Set POSNIC_PREVIEW_PORT to an unused port and BUDGET_WIDTH to 320, 390
or 768. Run `npm run test:e2e -- tests/e2e/assistBudget.spec.ts` within five minutes.
Use a fresh fixture per width. Unset ASSIST_MOBILE_BUDGET and ASSIST_ANDROID_PROOF
before running unrelated tests.

The test routes mobile API calls to the local fixture, signs in and edits the plan.
The API test checks for unchanged stock and order counts before allowing the approval
step. After approval, verified.json must contain only the two expected drafts at INR 160
and INR 180 and unchanged stock. Check both processes for success.
