# Desktop release acceptance

Run this for every Posnic desktop release, including hotfixes. Start with a
[blank record](#release-record) in the private release ticket. The release
owner assigns a tester and a paper reviewer. Keep the release in draft while
required results are missing, failed or unexplained. This is an operator
checklist. GitHub does not enforce the manual steps.

## 1. Identify and isolate the build

1. Freeze the version and full source commit. Record each delivered file's
   SHA-256, OS, architecture, build and verification run. Follow
   [Verify a release](VERIFY_RELEASE.md) and [native package verification](PACKAGED_STARTUP_CHECK.md).
   Recheck replaced files and repeat affected tests against the new bytes.
2. Use disposable machines or snapshots with synthetic shops. Give each run
   its own OS user, app profile, database, ports, sync destination and print
   queue. Disable live payments, customer messaging, production sync and
   drawer pulses. Verify the shop, version and printer in Posnic before checkout.
   Stop if a running instance redirects to an existing shop.
3. In a prepared checkout with locked development dependencies installed,
   run these quick checks from the repository root. Also run the full suite
   in the isolated build environment and the required native jobs.

   ```sh
   git rev-parse HEAD
   node --test tests/checkout-print-return.test.js tests/escpos-receipt.test.js
   npm test
   ```

4. Separate source checks, unsigned rehearsal, final package execution and
   physical confirmation in the record. Never substitute an earlier build.

## 2. Choose how to drive the application

| Target | How to run it | What to verify separately |
| --- | --- | --- |
| Packaged Electron | Launch the candidate executable in a dedicated VM. If a compatible Electron test harness is available, select the actual till window by title and process, wait for its UI, send window-scoped keys and capture that window only. | Visible focus, native dialogs, device access and paper |
| Windows native UI | On a shared workstation use the approved Window Relay session below. In a disposable VM use scoped UI Automation where controls are exposed. | Installer prompts and controls that require foreground input |
| Browser | Use Playwright in a clean test profile against the matching test deployment. Repeat critical paths visibly. | Browser results cover the web UI only |
| Linux | Use a dedicated graphical VM. Xvfb can host automated rendering where supported. | Desktop launcher, confinement, permissions and real print driver |
| macOS | Run each architecture on its matching Mac with an isolated account. | First-open checks, native menus and print dialog |
| Companion apps when affected | Run the matching Android emulator or iOS simulator with test accounts, then repeat changed device flows on hardware. | Pairing, camera, notifications and cross-device sync |

**Shared Windows workstation.** Open Window Relay in the internal browser
at `http://localhost:55555/`. Under Open windows verify the test title and
process ID. Prefer an existing dedicated window. Use Launch app only when
safe to take focus. Use App controls or the selected preview, check the
result after each action, and verify ownership of each dialog. Stop if
another session is active, targeting is uncertain or focus is stolen.
Use Stop sharing on your own session when done. Never fall back to global
keystrokes, mouse actions or monitor capture on a shared desktop.

**Background runs.** A hidden Electron window can still save sales and
print. Use only a test harness that owns the isolated app. Confirm its
executable path, UI build, shop and first rendered frame. Wait on visible
state in the app DOM or accessible controls with bounded timeouts. Drive
the same controls as a cashier. Save scoped screenshots and timings at
each transition. If a hidden window stalls, run visibly in the VM. Record
the mode. There is no universal hidden mode or one-command hardware test.
Calling the sale API, injecting database rows or sending printer bytes
directly cannot establish that the checkout flow works.

## 3. Install and use each package

Record a separate result for every row. For each file use a clean snapshot,
launch from its normal entry point, complete onboarding, open the register,
make a paid sale, exit completely, reopen, sign out and sign back in.
Find the same sale in history and check stock. Capture the version and ID.

| File | Additional check |
| --- | --- |
| Windows x64 installer | Install, launch from Start, verify signature and update |
| Windows x64 portable EXE | Launch without an installed copy and relaunch after exit |
| Linux x64 AppImage | Launch as the regular test user |
| Linux x64 DEB | Install and launch from the desktop menu |
| Linux x64 Snap | Launch through the installed confined launcher |
| macOS Intel DMG | Copy to Applications, open and render a receipt |
| macOS Intel ZIP | Extract, open and render a receipt |
| macOS Apple Silicon DMG | Repeat on native arm64 |
| macOS Apple Silicon ZIP | Repeat on native arm64 |

On each supported upgrade path, start with the previous public version.
Create a known shop, save a backup, restore it to another disposable profile
and compare stock, receipts, balances and settings. Apply the candidate
through the supported update path. Repeat the comparison and a new sale.
Rehearse [rollback](RELEASE_RUNBOOK.md#rolling-back) on a snapshot.
Avoid opening migrated data with an older binary unless compatibility is proven.

## 4. Timed checkout

Use the [keyboard guide](no-mouse-challenge.md). Check bindings with Alt+/.
Prepare a fixed-price item with a unique barcode and enough stock. Disable
quantity prompting, select exact cash and use one copy. Warm up once,
record the starting stock, last receipt ID and empty queue, then reset the timer.

1. Open New Sale. F2 focuses search. Type the barcode and press Enter once.
   Wait for the correct row, quantity and total.
2. Press F9 or Enter on empty search with the cart populated. Check the
   tender, cash amount and change. Press Enter once to confirm. On a timeout,
   check history before any retry.
3. Record the paid receipt ID. If the completion card remains, activate
   New sale. Wait for an empty cart and focused search before repeating.
4. Run ten cycles against a ten-second target, then a separate 60-second
   challenge. Repeat with printing off and with automatic Fast printing on.
   Compare Exact design under the same conditions. Use a virtual queue for
   volume unless physical runs have been authorized. Keep measured and
   warm-up jobs separate. Repeat one visible cycle with a real keyboard.
5. Count cycles ready for the next scan by the deadline. Report late
   completions separately. Record scan-to-row, row-to-tender, confirm-to-ready,
   sale API duration, queue depth at cutoff and time until drained. Compare
   median and slowest times with the previous release on the same machine.
   Report the ten-second target as a benchmark, never a guaranteed paper rate.

Reconcile unique paid IDs, cash entries, total paid, units deducted, print jobs
and paper by ID. With one copy enabled each paid sale should yield one receipt.
Investigate missing, duplicate or stuck jobs even when checkout was fast.
After a restart verify completed sales persist and printed jobs stay complete.

## 5. Exercise receipts and labels from Posnic

Use USD, two decimals and 7.25% inclusive tax for these independent carts.
For A create ten distinct products priced at $2.15 times their index from
1 through 10. For B use indices 1 through 14 and one $1,075.00 product.
Use one unit each unless specified. Verify invoice-level rounding.

| Cart | Lines / units | Net before discount | Tax | Due |
| --- | --- | ---: | ---: | ---: |
| A | 10 / 10 | 110.26 | 7.99 | 118.25 |
| B | 15 / 15 | 1212.82 | 87.93 | 1300.75 |
| C, B with $10 post-tax discount | 15 / 15 | 1212.82 | 87.93 | 1290.75 |
| D, A plus 2 × $100 exclusive at 7.25% and 3 × $20 zero-rated | 12 / 15 | 370.26 | 22.49 | 392.75 |

For C include two 200-character product names, one unbroken, accented text,
`Gift wrap <silver> & "gold"` and a 500-character note ending in `END NOTE!`.
Review escaping, wrapping and intentional truncation. Check four paid IDs,
four payments, 55 units and four auto receipts for one pass through A–D.

- In Posnic select the intended printer and save. Test system default and
  named HTML, PDF driver, ESC/POS Fast and Exact design where offered.
  Record actual output mode including any image fallback. Compare the same
  basket across modes. Mark deliberate reprints separately.
- Check 58 and 80 mm layouts and A4 preview. Try default and larger type
  (16 px overall, 14 px items, 12 px details where available). Inspect
  currency spacing, decimal alignment, totals, cash, margins, cuts and
  final line. Capture driver, paper width, orientation and scaling.
- From label printing select real fixture items. Print 50 × 30 mm and a
  larger layout. Check centered placement, offsets, portrait and rotated
  text. Scan a barcode and QR code back. Also print name and price only
  without SKU or barcode, crossed-out MRP 300 with price 250, and a
  no-MRP offer of 10% off 100 showing 90 with custom seasonal text.
- On a dedicated test queue simulate offline, inspect failure status,
  reconnect and verify a single recovery. Check the drawer with auto-print
  on and off only on authorized test hardware. Confirm disabled stays off.

Record who read each physical sample and which sale or label it matched.
PDF, preview and spool acceptance alone leave the paper check open.

## 6. Finish the regression round

- Change quantities with prompting on and off, test discounts by amount
  and percent, park and resume, cancel and refund. Check stock and reports.
  Create a customer during checkout with configured phone and birthday
  fields. Verify saved values, permissions and remapped shortcuts.
- Create an item, receive a purchase by barcode and supplier invoice number,
  then sell it. Verify stock movements. Exercise quotes, invoices and
  restaurant table, kitchen ticket and settlement when enabled.
- In isolated shops check a second launch, occupied port, clean restart,
  offline sale and reconnect. Verify exactly one synced sale and matching
  stock. Check expired trials pause sync and authorized renewal resumes it.
- For changed integrations use test accounts. Check QR generation, linking,
  saved settings, templates, automatic receipt and history with an approved
  test recipient only. Keep QR codes and personal data out of evidence.
- Replay each fixed defect on the candidate. Record the original failure,
  expected result and observed result. Investigate any regression before
  sign-off. Preserve failed evidence and link reruns to the original case.

## Release record

Copy into the private release ticket. Use PASS, FAIL, BLOCKED or NOT RUN.
Explain any inapplicable case. A blank field never counts as a pass.

```text
Version / source SHA / prior version / tester / date
Per file × 9 — OS, arch, filename, SHA-256, verification run, signature where applicable
Per file — install, onboarding, sale ID, restart, login, stock, evidence
Upgrade / backup restore / rollback by supported path
Test shop alias / fixture / visible or background / human or automated
Timing by mode — 10 cycles, ready at 60 s, late, median, max, queue drain
Reconciliation — IDs, paid total, stock delta, jobs at cutoff, final jobs, paper
Printer / driver / paper / layout / label scans / reviewer / evidence
Feature regressions / sync / integrations / issue links and reruns
Open blockers / owner / next action / release decision and approver
```

Retain sanitized evidence privately. Close only test processes and release
your own test session. Return to the [release runbook](RELEASE_RUNBOOK.md)
for the separate publication decision.
