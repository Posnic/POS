# Keyboard checkout checks

Run these commands from the repository root against freshly built local frontend assets. Use the isolated test dependencies for MongoDB and Chrome. The sandbox creates its own temporary database and signs in as the synthetic shop owner. Never point this harness at a live database.

```sh
node frontend/modern/tests/sandbox.cjs --barcodes
node frontend/modern/tests/sandbox.cjs --minute --barcodes
node frontend/modern/tests/sandbox.cjs --minute --barcodes --large
node frontend/modern/tests/sandbox.cjs --large --scan-plan
```

The first command checks two sales. The next two measure 60 starts scheduled one second apart. A late sale can use the next interval, but each sale must finish and return focus to the empty scan field before the next starts. The clock starts after sign-in and setup. A sale comprises a 13-digit code at a requested 35 ms per key, Enter, a valid price, Shift+F9 for exact cash, confirmation and scan readiness. Printing and hardware are excluded. The large fixture adds 1,200 items. Without --barcodes the input is a three-letter search.

Record every run, including timeouts. The elapsed time includes pacing. Individual durations exclude pacing. Input includes browser automation and typing. Pricing ends when Save becomes available. Save includes the keyboard shortcut and response. Reset ends on an empty basket with scan focus. Confirm the output count, completedInMinute, p50, p95 and maximum. The test also checks request identities, saved records, totals, stock and movement counts. Compare like-for-like environments without concurrent builds. A passing sample does not guarantee sustained throughput.

Run the final command separately. It observes actual item reads for a single-match barcode through save on the disposable local MongoDB instance. It checks for indexed lookup and bounded reads. This fixture-specific limit does not apply to a free-text search or a shared barcode. The profiler runs only for this diagnostic and is switched off in a finally block. Keep synthetic diagnostics local.

## Scanner interval comparison

Run this separately from the original typing challenge.

```sh
node frontend/modern/tests/sandbox.cjs --minute --barcodes --large --scanner-interval
```

The original mode passes a 35 ms delay to Puppeteer for each character. Its total time also includes browser automation overhead. The comparison sends one digit at a time and waits out the remainder of 35 ms from the start of each dispatch. A late digit delays the following digit. Both use real keyboard events, Enter and Shift+F9. Both require confirmed responses, empty baskets, restored focus, unique sales and correct stock and totals. Compare inputMode and completedInMinute, including misses. Keep the two results separate. Neither measures a physical scanner or a human cashier.

## Continuous one-minute capacity

~~~sh
node frontend/modern/tests/sandbox.cjs --minute --barcodes --large --scanner-interval --continuous --custom-save --optional-team --shift-roundtrip --many-registers
~~~

Use the same flags without `--continuous` for the paced comparison. The custom key case assigns F10 to exact cash in the shortcut editor. In continuous mode the next barcode starts when the previous response, empty basket and scan focus have all been verified. Keep the same digit interval. The target is at least 60 completed sales before 60,000 ms.

Report `completedInMinute` as throughput. If a sale is underway at the cutoff, let it finish. Include that transaction in `count`, elapsed time, latency percentiles, `overOneSecond`, receipt, stock and register checks. The first product costs ₹40 and the second ₹60, so an odd count includes one more ₹40 sale. Record the final reconciliation even when the timed target is missed. This internal test excludes human handling time, physical hardware and printing.

## Investigating a slow save

Add `--sale-timing` to the continuous run to measure the local POST /sales request from arrival at the HTTP server through response finish. The `api` sample includes database, application and scheduling time. The rest of the Save interval (`outsideApi`) includes browser, automation and transport overhead. These measurements use the same Node clock and require the in-process local sandbox.

For database activity run the separate two-sale diagnostic.

~~~sh
node frontend/modern/tests/sandbox.cjs --shift-roundtrip --shift-sales --many-registers --large --barcodes --optional-team --custom-save --sale-timing
~~~

Only the short diagnostic enables the temporary MongoDB profiler. It groups operations overlapping each response window by collection and operation. Other activity can overlap, operations can run concurrently, and millisecond readings are rounded. Avoid attributing a slow response to a collection from these counts alone. The diagnostic disables profiling before reading the aggregates and discards the synthetic database on shutdown.

## Ordinary scans with Sales Team enabled

Run a two-sale check first. The second command adds the timed register and barcode-only cases.

~~~sh
node frontend/modern/tests/sandbox.cjs --barcodes --optional-team --large
node frontend/modern/tests/sandbox.cjs --minute --barcodes --large --scanner-interval --shift-roundtrip --many-registers --optional-team --barcode-only
~~~

The synthetic branch has 14 sellers and optional attribution. Verify the initial roster is available before timing. During product sales there must be zero Sales Team requests, zero repeated page range announcements and no assigned seller. The saved unassigned credit still records the cashier. This measures browser requests, not all database reads during payment. The large catalogue without a timed or optional-team run still exercises paging separately.

## Open register and end-of-shift checks

Run these separately with the disposable shop. For a quick two-sale register check use the first command. Run the minute and invoice scenarios independently.

```sh
node frontend/modern/tests/sandbox.cjs --shift-sales --barcodes --shift-roundtrip --many-registers
node frontend/modern/tests/sandbox.cjs --minute --barcodes --large --scanner-interval --shift-roundtrip --many-registers
node frontend/modern/tests/sandbox.cjs --counter-invoices --invoice-draft --seller --invoice-issue --invoice-payment --shift-roundtrip --many-registers --issue-touch --upi
```

The minute run opens a drawer with INR 100 before starting the clock. Ordinary sales must make zero summary requests. After the timed run, Alt+G checks the register against the 60 stored sales and INR 3,100 expected cash. The fixture then simulates losing the device lock and checks refusal. This does not count as closing the register.

The invoice run checks that an unfinished basket and a failed refresh both hide Register Details. From an empty till, open the summary, use Shift+Tab from Back to sale and press Enter on Register Details. The existing register page handles denomination counts, differences and confirmation. Verify the drawer total includes only the cash portion of invoice payments. The test intercepts the print request at the report boundary.

## Interrupted invoice collections

Run the first case with keyboard input. Repeat with the Touch and Modern commands to check a switch to Classic during recovery. The last case starts in Classic.

~~~sh
node frontend/modern/tests/sandbox.cjs --counter-invoices --invoice-draft --invoice-issue --seller --invoice-payment --upi --invoice-reload
node frontend/modern/tests/sandbox.cjs --counter-invoices --invoice-draft --invoice-issue --issue-touch --seller --invoice-payment --upi --shift-roundtrip --shift-sales --invoice-reload --invoice-layout-switch
node frontend/modern/tests/sandbox.cjs --counter-invoices --invoice-draft --invoice-issue --issue-modern --seller --invoice-payment --upi --shift-roundtrip --shift-sales --invoice-reload --invoice-layout-switch
node frontend/modern/tests/sandbox.cjs --invoice-rounding --manual-rounding --shift-roundtrip --shift-sales --classic-keys --legacy-quote --quote-currency-retry --classic-quote-only --basket-quote-recovery --quote-charges --basket-quote-money --basket-quote-discount --basket-quote-tax --classic-issue-ui --invoice-widths --revise-packing --start-whole --classic-collect --lost-invoice-payment --invoice-layout-switch
~~~

Suppress the reply after a committed partial payment. Reopen the same invoice and check that the status action receives focus and there is no collection action. Verify the status request carries the original request ID without an amount or payment reference. The partial payment must have one receipt. After paying the rest, compare each drawer entry to its request, check the balance and verify that no lock remains. Escape from a bill opened through search returns to its list before closing. A direct issue dialog returns directly to scanning.

The pending record is local to this browser profile, server, branch, user and invoice. Never replicate the record or replay the payment. A different device, a different cashier and a cold restart with an installed desktop package require separate checks.
