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

## Gross margin rounding across currencies

Use only the scenario flag `ASSIST_ANDROID_MARGIN=1` alongside the evidence
directory. Ask the exact question from `ready.json` once. Leave an unsent
draft in the composer. Select INR, JPY and KWD in turn. Check both bars
and tap Below. Inspect the highlighted table row, then return to the chart
and check the draft. Capture the chart and selected row for each currency.

Each sale contains two items with revenue of 20,000 minor units each.
Costs of 19,799 and 20,201 give margins of +1.005% and −1.005%. Expect
1.01% and −1.01% after rounding. For Below, verify revenue and cost of
200.00 and 202.01 INR, 20,000 and 20,201 JPY, and 20.000 and 20.201 KWD.

Create `finish` after inspecting all three views. The fixture checks the
single request, all six response rows, export count, column metadata and
unchanged sales documents. Keep the UI evidence alongside `verified.json`,
`before.json` and `after.json`. The export count alone does not verify a
native file download.

### Android folder picker and CSV follow-up

For a separate run set both `ASSIST_ANDROID_MARGIN=1` and
`ASSIST_ANDROID_MARGIN_CSV=1`. Start with an empty local folder on the
test emulator. Keep the same conversation throughout.

1. Ask the question in `ready.json`. Save the full report to that folder,
   then copy its unmodified bytes into the evidence directory as `original.csv`.
2. Send `Download it as CSV`. From the new report, open the folder picker
   and cancel. Verify the original remains the only file. Retry and save
   to the same folder. Copy the second file as `repeat.csv`.
3. Create `change`. The test checks both files and all six reported rows
   before it increases the recorded cost on the isolated JPY receipt by
   one yen. Wait for `changed.json` before retrying the second report.
4. Check the changed-figures notice and verify that the folder still
   contains the same two files with unchanged bytes. Write `counts.json`
   with the observed file counts in order, starting before the first save
   and including cancellation, retry and stale attempt. Create `finish`.

The fixture checks the CSV header, byte order mark, line endings, values,
export request statuses and stored receipts. The folder picker test covers
local storage only. Do not send the files to a recipient.

## Cashier report after an outlet transfer

Use only the scenario flag `ASSIST_ANDROID_CASHIER=1`. The fixture grants
the test operator report, employee, sales and financial access before login.

1. Send the question from `ready.json`. Verify that the two local accounts
   are offered and the account at the other outlet is absent.
2. Select the username in `choice`. Check that yesterday’s cash report
   shows one INR 42.00 receipt. The card receipt, today’s receipt and the
   other employee’s cash receipt must stay out of the total.
3. Repeat the question. Enter a follow-up draft without sending it.
   Create `reassign` and wait for `changed.json` before selecting the
   same username. Verify the assignment warning, absence of new sales
   figures and preservation of the draft.
4. Create `finish`, verify the exit code, compare `before.json` and
   `after.json`, and inspect all four requests in `verified.json`.
   Remove the test reverse mapping.

## Stock movement selection after a SKU change

Run the isolated fixture with only the scenario flag
`ASSIST_ANDROID_MOVEMENT=1`. Use a fresh app installation. Map the
loopback port in `ready.json` to the same port on the disposable emulator
and connect the app to that URL.

1. Open AI Assist and send the question from `ready.json`. Capture the
   two Spring Tea choices and select MAY-2. Check the seven incoming units.
2. Send **Both directions**. Verify yesterday's two outgoing units and
   seven incoming units for the same product.
3. Repeat the initial question. Leave the picker open and create
   `reassign` in the evidence directory. Wait for `changed.json` before
   selecting MAY-2. The fixture has moved that code to a replacement product.
4. Verify the request to choose again and the absence of the replacement
   ledger. Create `finish` and check the test exit code and `verified.json`.
   The stock and ledger snapshots must match before and after each read.
   Remove only this run's reverse mapping.

## Duplicate product selection and approval

Use a fresh test install with the matching Mobile revision. Start the same fixture
with `ASSIST_ANDROID_DUPLICATES=1` and `ASSIST_REFUND_REPLICA=1` in a fresh
process without other scenario flags. The replica set supports the atomic
inventory update. The fixture grants the test user dashboard financial access
for the merge review. Keep all evidence outside the repository.

1. Ask the question in `ready.json`, then send “Merge these”. Capture the
   report and the choices for both Arabica and Green tea.
2. Tap “Keep SKU TEA-B”. Verify that the review retires TEA-A from 4 to 0 and
   keeps TEA-B from 7 to 11. Capture the review, cancel, and create `cancelled`.
   Wait for `after-cancel.json`. All four balances must still be 2, 5, 4 and 7.
3. Repeat the two questions and the same choice. Capture the new review and
   create `review`. Wait for `reviewed.json` before pressing “Merge products”.
4. Capture the saved answer, create `finish` and inspect `verified.json` and
   the test exit status. Expect two distinct review IDs, one cancellation, one
   confirmation, unchanged Arabica stock, two balancing Green tea movements
   and one completion audit. Remove only this fixture's reverse mapping.

### Financial access changes during a merge conversation

For a separate run, add `ASSIST_ANDROID_MERGE_ACCESS=1` to the two duplicate
scenario flags above. Use a fresh evidence directory and isolated shop.

1. Ask the question in `ready.json` and send “Merge these”. Scroll to the four
   SKU choices and capture them. Leave the chat open without choosing a SKU.
2. Create `remove-financials`. Wait for `changed.json` and the next access
   check. Verify that the chat closes automatically. Capture the outlet screen.
3. Reopen AI Assist and select the original question from Chat history.
   Inspect the report through the last row. Its SKUs must remain readable
   without “Keep SKU” buttons or a merge approval control.
4. Start a new chat. Repeat both questions, checking each answer for the
   access notice and the absence of merge controls. Capture each report and
   its final rows. Create `finish`. Verify the successful test exit, unchanged
   balances, empty stock ledger, no review requests and zero completed actions.
   Remove the test port mapping when finished.

## Stock picker in the shop's reply language

Set `ASSIST_ANDROID_STOCK_PICKER=1` in a separate process with checkout off.
Use the isolated fixture and a fresh evidence folder. The Tamil reply
preference applies even when the operator enters an English question.

1. Ask “Check stock for Orange”. Capture the Tamil prompt and the two
   outlet sizes. The picker must show 250 ml and 500 ml without a sale
   quantity. The 750 ml size belongs to another outlet.
2. Create `deplete`. Wait for `depleted.json` before selecting 500 ml.
   Confirm that the reply shows zero stock in Tamil and capture the result.
3. Create `restock`. Wait for `restocked.json`, then ask “How much is left?”
   in the same chat. Capture the updated 500 ml result with four units.
4. Create `finish` and check the test exit, `verified.json` and snapshots.
   The fixture changes only 500 ml stock. The 250 ml count must stay at
   three, with no sale or ledger movement. Remove the test port mapping.

## Named basket replacements and cash checkout

Use `ASSIST_ANDROID_NAMED_BASKET=1` in a separate process with a fresh
evidence directory. Leave the other scenario flags unset. The checkout
fixture supplies an isolated register with a ₹100 opening float.

1. Ask the availability question from `ready.json`. Send “Use Apple Fizz
   instead”. Capture the clarification. Two different lines can use Apple
   Fizz, so the assistant must ask which one to replace.
2. Send “Replace Plum Fizz with Apple Fizz”. Check that Pear Fizz is still
   short by one. Then send “Use Lime Fizz instead of Pear Fizz”. Capture
   both results. The final quantities are 2 Lime Fizz, 5 Apple Fizz and 1 Bread.
3. Send “Sell them for cash”. Enter 200 and verify ₹187 total and ₹13 change.
   Capture the review and create `review`. Wait for `reviewed.json`. Verify
   it matches `before.json` before confirming once.
4. Capture the saved receipt and create `finish`. Check the test exit and
   `verified.json`. Expect one paid invoice, one ₹187 register payment, ₹287
   expected till cash, three stock movements and one matching checkout audit.
   In Pear, Apple, Lime, Bread, Plum order, expect 1, 1, 2, 9 and 0 units.
   Remove only this fixture's reverse mapping.

## Cash checkout

Ask “Create a sale for 5 Pepsi and 3 Coke. Apply a 10% discount and receive 500 cash.” Create `review` and wait for reviewed.json before touching payment. Compare with before.json. Confirm cash twice in quick succession, wait for the receipt and create `finish`. Inspect after.json and trace.jsonl. The expected net payment is 301.50 and change is 198.50. Check the stock, register and operator audit assertions.

For Tamil checkout, set `ASSIST_ANDROID_TAMIL_CASH=1` alongside the checkout
flag before starting a fresh fixture. Send the exact question from
`ready.json`. Verify the Tamil payment prompt, defer payment and cancel.
Create `cancelled` and wait for `after-cancel.json`. Compare it with
`before.json` before sending the same question again. Follow the
`review` and `finish` steps above on this second draft. Check that the
trace shows two different reviews, one cancellation and one confirmation.
The paid receipt must match the second review. Expect stock of 95 and 77
and a register balance of 401.50 including the opening float of 100.

## Category export during a sale correction

Set `ASSIST_ANDROID_CATEGORY=1` and `ASSIST_ANDROID_CHECKOUT=0` before launching the fixture. Use an empty Android folder. Ask the question in ready.json and save the full CSV. Copy it back to the evidence directory as `original.csv`.

Start a second export. While the picker is open, create `change` and wait for `changed`. Confirm the same folder. Check that the app reports changed figures. Retry the old export once. Ask the question again and save to the same folder. Copy the new file back as `updated.csv` and verify the first file is unchanged.

Record the observed file counts in `counts.json` as an array covering the empty folder and each of the four attempts. Create `finish` and check the test result. Both successful exports must check the seven books twice, before and after picking a folder. Clear the category flag after testing.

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
or 768. Run `npm run test:e2e -- tests/e2e/assistBudget.spec.ts` within fifteen minutes.
Use a fresh fixture per width. Unset ASSIST_MOBILE_BUDGET and ASSIST_ANDROID_PROOF
before running unrelated tests.

The test routes mobile API calls to the local fixture, signs in and edits the plan.
The API test checks for unchanged stock and order counts before allowing the approval
step. After approval, verified.json must contain only the two expected drafts at INR 160
and INR 180 and unchanged stock. Check both processes for success.

### Native Android purchase budget

Use the same empty-directory setup and POS command above with
`$env:ASSIST_ANDROID_BUDGET = '1'` and `$env:ASSIST_MOBILE_BUDGET = '1'`.
This uses INR for keyboard entry. Use a dedicated test emulator with a matching
native Mobile-App build. Connect to the fixture using the port forwarding and
test account described above. Do not run the web test on this same fixture.

1. Send the exact question from ready.json. Capture the plan. Set Milk to 0,
   Tea to 4 and Coffee to 5. Check that ₹460 exceeds ₹350 and Review is disabled.
2. Select Fit to budget and check 0, 4, 3 and ₹340. Undo must restore 0, 4, 5.
   Apply again and select Review. Capture each state.
3. Verify the two supplier drafts at ₹160 and ₹180. Create an empty file
   named `preview` in the evidence directory. Wait for `checked` before saving.
4. Select Save purchase drafts once. Record the displayed order numbers.
   Create `finish` and compare both numbers with evidence.refs in verified.json.
   The test must pass. It checks persisted quantities, one shared approval and
   exactly one matching audit event with the correct operator, license and outlet.
   It compares product stock quantities and full records for payments, receivings,
   stock logs, inventory operations, expenses and sales at all three stages.
5. Remove the fixture port mapping and unset the three test environment variables.
   To interrupt a pending fixture, create `abort` in its evidence directory.

### Interrupted supplier batch on Android

Use a new native Android purchase budget fixture with the additional variable
`ASSIST_BUDGET_RECOVERY=partial`. The test temporarily rejects the second
supplier insert in the disposable database. Never use a shared database.

1. With the soft keyboard open, verify that the complete question and Send
   control are visible above it. Tap Send without dismissing the keyboard.
   Follow the purchase budget steps through the first approval.
2. Expect the first supplier's saved order number, the other supplier's
   outstanding amount and a Review remaining button. Capture this state.
   Create `interrupted` and wait for `restored`.
3. Select Review remaining. Confirm that only one draft is offered for
   approval. Capture the review, create `reviewed` and wait for
   `approvedCheck`. The fixture checks that review made no additional order.
4. Save once. Capture the two distinct order numbers and confirm the approval
   button has disappeared. Create `finish`. Compare the order numbers with
   verified.json and check that the fixture passed.
5. Verify the first order remained unchanged in every field, both supplier
   steps exist once, the approval audit covers the second order and the
   recovery audit identifies the first. Clear the additional variable and
   remove the port mapping.

For mobile web set the same variable in both processes. Use `lost` instead
of `partial` in both processes to discard the first confirmation response
and the following status response at the browser boundary. The server must
see one confirmation and two reads.

### Mobile web recovery after closing the app

Set `ASSIST_BUDGET_RECOVERY=restart` in both mobile web purchase budget
processes. The browser closes after a partial save. A new isolated context
signs in to the fixture as the original operator. The web preview intentionally
keeps credentials in memory only. No chat state or approval token is copied.

Open Chat history and select Unfinished purchase orders. Check the saved
reference and review Coffee Supply. Cancel the review, signal `dismissed`
and wait for `dismissChecked`. This dismisses the review without deleting
the saved order. Ask "Show my unfinished purchase orders" and reopen the
remaining draft. Continue the reviewed and approvedCheck sequence. Compare
the two approval previews with the scoped audit entries. The API must see
two sign-ins, two recovery reviews and one successful confirmation. Both
reviews cover step 1 only. The first order and all six checked collections
must remain unchanged. A web session replacement does not establish native
process restart behavior.

### Android process restart during a supplier batch

Use the Android purchase budget setup with `ASSIST_BUDGET_RECOVERY=restart`.
Choose a dedicated disposable AVD. The helper stops and relaunches the
test app without clearing its data. Use the same Android debug bridge port
and serial for the entire test.

1. Follow the interrupted supplier batch steps through `restored`. Keep
   the loopback reverse mapping active. Leave the app on the partial result.
2. From the POS root run the following command, substituting your emulator
   identifiers. Wait for `restartChecked` before opening any purchase.

   ```powershell
   python api/tests/ai-assist/android-purchase-restart.py $env:ASSIST_ANDROID_PROOF --serial emulator-5596 --test-avd Assist209 --port 5037
   ```

3. The helper checks that the original process disappeared and a different
   process cold-started. The fixture checks the new bootstrap, unchanged
   records and absence of order actions before review. Do not sign in again.
4. Open AI Assist, Chat history, Unfinished purchase orders. Review the
   interrupted batch. Check that only Coffee Supply is offered. Cancel and
   create `dismissed`. Wait for `dismissChecked`.
5. Close Chat history and send "Show my unfinished purchase orders".
   Review the remaining supplier. Follow the `reviewed`, `approvedCheck`
   and `finish` sequence. Verify both references and the final audit. The
   native run requires one successful login. The web run requires two.
   Capture each stage. Remove the reverse mapping when finished.

### Android order status timeout and stale reply

Set `ASSIST_STALE_READ=1` alongside the native restart flags above. Use
the isolated database only. Complete the restart and cancellation steps.
After the second approval, the fixture verifies the real completed order
status on three reads and changes only the first two replies to the client.

1. Check the timeout screen. The first verified order number must stay
   visible. The second number and approval controls must be absent.
2. Refresh the individual order. The test now delivers an earlier state
   with zero receipts. Expect an unconfirmed save notice and the first
   verified number. No approval or preparation control may appear.
3. Refresh the same order again. Check both numbers against the records.
   Capture all three states before signalling `finish`. Compare the
   delivered statuses (504, 200, 200) with the three completed responses
   in `evidence.retryReads`. The final trace must contain no additional
   confirmation or resume request.
