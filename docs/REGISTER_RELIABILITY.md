# Cash Register policy and release checklist

A shift belongs to one register in one outlet and tenant. Closing it says nothing about the branch, other tills or the business day. These are operating decisions, not a legal standard. Unchecked items below still need implementation or verification.

## At the counter

1. **Closed.** Check the signed-in branch and till. With Cash Register disabled, proceed to checkout without opening a shift. Otherwise choose Open and record starting cash once, including zero. Count denominations or enter the verified amount.
2. **Opening.** Wait for the server to confirm the session. If the connection drops, refresh the list and check who holds the register before trying again. Never enter a second float to repair an uncertain open.
3. **Open.** Use the verified session. To move a shift, stop the first device, confirm the same account, branch and till and choose Resume under Cash Register. Preserve the original float. The previous device must stop selling. Do not share credentials. Another cashier needs an authorized handoff under the shop's existing permissions.
4. **Recovering.** After a restart, update, lost storage, timeout or branch change, check the active session again. Retry reloads the report only. If it fails again, check the selected outlet, register and sale history. Preserve the error, time and version. Ask a manager to reconcile conflicting sessions. Never clear locks, reset the database or repeat an uncertain payment. Community can use its local server offline. Separate disconnected databases cannot guarantee a single writer. Keep one selling authority per till and reconcile before transferring or reconnecting.
5. **Closing.** Stop new payments. Resolve pending checkout, unpaid orders, kitchen tickets and transfers or document their handoff. A parked cart alone moves no cash. Count actual cash before comparing where blind count applies. Record reasons for discrepancies and obtain required manager approval. A missing count is unknown. Never enter zero as a substitute. Confirm once. On timeout check history before retrying. Reprint the saved close separately. Logout, midnight, updates and printer faults must leave the shift alone.

Only permitted roles may view financial reports or adjust a till. A manager override requires reconciliation, a recorded reason and an audit trail. Keep the original posting and record corrections against the drawer that moved. For an erroneous paid-in or paid-out, select the original movement, check its direction and amount, and enter a reversal reason. Verify both entries and the refreshed cash amount before continuing. After a lost response, inspect the movement list before making another entry. A drawer pulse, a print job and a committed sale have separate outcomes. If a pulse fails, verify the sale first and use authorized manual opening only.

## Reconciliation

Use integer minor units at the opening currency scale. Legacy records without a scale retain hundredths. Assign a closed shift once to its closing date, including overnight shifts. An open shift appears by opening date. Include the full final minute selected in the date picker. Use the outlet time zone for reporting and its rounding policy for the actual tender. For every payment include only cash received less change, plus paid-ins, less cash refunds and paid-outs. Include drops and expenses once when physical money leaves. Count collections when received. Keep card, UPI, transfer and custom tenders distinct. Variance equals counted minus expected.

Example in hundredths: 100 + (50 − 8) + 10 + 5 − 7 − 12 = 138. Counted 136.50 gives −1.50. The split also contributes 30 to card. Do not subtract change again from a net posting.

[Square](https://squareup.com/help/gb/en/article/8344-start-and-end-a-cash-drawer-session) distinguishes ending a session from recording the physical count and tracks transfers. Posnic requires deliberate closure even after inactivity. [Shopify](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/cash-register-management/cash-tracking-reports-by-location) separates location and session discrepancies, rounded payments and exports. [Odoo](https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/use.html) distinguishes opening control from continuing an existing session.

## Release checks

Use synthetic outlets, isolated storage and a command sink. Keep redacted revision, timestamps, screenshots and saved rows for each run.

- [x] Run node --test tests/register-startup.test.js tests/register-report-loading.test.js for cached identity, disabled mode, failed requests, Retry, stale responses and close selection.
- [x] Run the API register repository Jest suite. Force an unmatched lock update, stale resume, unique index conflict and invalid split. Verify refusal without insertion or close.
- [x] Run node --test api/tests/business-register-close.integration.cjs against isolated standalone MongoDB. Inject a movement after read. Check 20 consecutive openings with competing requests, seeded journals and double closes. This covers persistence only.
- [x] Force a checkout reservation followed by a competing close, insert the invoice and recover before the original writer returns. Verify one tender row and rejection of late appends.
- [x] Run node --test tests/register-drawer.test.js with a synthetic printer sink, duplicate callbacks and disconnection. Classic payment completion uses the configured drawer printer independently of receipt printing. A missing confirmation is never automatically retried.
- [x] In isolated Windows Electron on the 7f1ce00cb register changes, reproduce and remove a second float prompt, restart with the existing session, interrupt a report and click Retry. Verify one posting across an original sale and replay.
- [x] Run 20 isolated Windows shifts through the register UI with renderer API checkout, persisted count and close. Check distinct IDs, 100 float, 42 cash, 142 expected, 140.50 counted and −1.50 with a reason. The automated checkout bypasses the cart controls.
- [x] Compare saved session and cumulative range cash, variance and card totals on standalone MongoDB using the 138 example.
- [x] Compare range CSV writer values for a split payment, cash difference and separate card amount. Verify cashier denial without approval and a paid counter sale refused without its configured session.
- [x] Run the isolated modern sandbox with --checkout, --checkout --upi, --compact-cash, --reopen and --checkout --upi --branch-reopen. Verify a pending order stays with its original outlet on a switch to a EUR branch, then saves one sale and one stock entry after offline reopening.
- [x] Race two cash reversals and competing paid-outs in standalone MongoDB. Check the preserved original, correction reason, replay suppression and refusal after close.
- [x] Run both business-register-close and business-return integration tests against isolated standalone MongoDB and with POSNIC_TEST_REPLICA=1 on a single-node replica set. Verify no rewrite of a prior closed shift and refusal to close during a split refund.
- [x] Exercise the 138 example on isolated Windows Electron through the register controls and renderer API. Check 50 received, 8 change, replay refusal on the older receipt refund, a separate 30 card balance and the reason on the saved close. Check the register history, reprint response and date range independently.
- [x] Verify a classic Quick Sale using the search, Pay and Save controls in isolated Electron. With 50 tendered against 42 the display showed 8 change, the journal recorded 42 and the sink received one command. An independent database check found the invoice omitted tender and change. After the fix, verify tender and change on the stored invoice in every cycle.
- [x] Check the same drawer sale ID through classic, modern and restarted desktop handlers with a sink. The host records the claim on disk before sending a command. A lost printer response must be investigated manually.
- [x] Repeat 20 isolated Windows Quick Sale cycles on afa688c42 using the actual search, Pay, count and close controls. Each cycle saved one invoice with 50 tendered and 8 change, one 42 posting, one test command, one distinct shift and a signed shortage of 1.50. Median elapsed time was 18.76 seconds.
- [ ] Verify configured register membership and server role checks, shared shifts, audited manager recovery, upgrade and lost responses across login, classic and modern checkout.
- [ ] Exercise actual paid, unpaid, partial, credit, split, KOT, park, edit, void, older refund, transfer, expense and collection writers against concurrent close. Interrupt before and after commit and restart. Verify exactly once after reconnect on desktop and cloud.
- [ ] Repeat 20 complete checkout cycles in the applications. Compare the example independently in the UI, journal, saved close, report, export and reprint. Check blind count and discrepancy authorization.
- [ ] Cover India, another country, UTC, DST and midnight, 0/2/3 decimals, RTL, localized labels, compact touch and keyboard, cashier, manager, owner, multiple tills and branches.
- [ ] Test automatic printing and drawer settings in all combinations, failed printer, reprint, retry and manual permission using a sink. Never operate a live drawer.
- [ ] Review the full diff and required CI, packaging and attribution. Verify the merged revision in Deploy develop, signed-in sandbox, isolated Windows Electron and BrowserStack Android/iOS. Close only owned sessions.
