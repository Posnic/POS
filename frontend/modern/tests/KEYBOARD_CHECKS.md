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

### Timing Save readiness

The benchmark watches the actual Save button for the enabled state after Enter. It checks immediately as well, in case pricing finished before the observer was installed. A 30-second timeout fails a stalled run. Hidden Electron windows can delay automation selector polling after the control is ready. Keep earlier selector-based runs separate when comparing latency. Neither method bypasses the button state, presses the key early, subtracts delays from wall time, or alters the application.

For diagnosis, compare Enter, lookup and price request timings, the enabled state and the automation response on the same clock. Record every miss. A scheduled one-start-per-second run measures whether checkout keeps pace with that workload. It does not measure maximum throughput or prove human or hardware performance.

## Branch cash denominations

Use the same local sandbox and a fresh database for each run. To save screenshots, set BOARD to a new private test output directory for that process.

```sh
node frontend/modern/tests/sandbox.cjs --denomination-editor
node frontend/modern/tests/sandbox.cjs --denomination-editor --retry-editor
node frontend/modern/tests/sandbox.cjs --denomination-access
node frontend/modern/tests/sandbox.cjs --denomination-access --no-customers
```

The owner opens Cash denominations in All with Ctrl+K and Enter. Focus lands on Add denomination with no write. In a sale, F9 opens payment. Expand Count denominations to reach the same settings in a separate window. The original basket stays open. The restricted cashier can count, but the search result and management action are hidden. A copied editor link must show a permission message and a way back. A dedicated outlet window cannot launch the separate editor.

The editor test saves 20 and 50. Pressing F9 in the preview starts at the largest denomination. Two 50s and three 20s give 160 received and 20 change on a sample sale of 140. Invalid counts must suppress the totals. The test checks duplicate rejection, editing the same record, reload, cancellation, and confirmed removal. The retry case simulates a single unavailable read and recovers with Enter. No example count or sale should be saved.

Repeat with two authorized tills and a separate branch before rollout. Confirm the same definitions appear after reconnect, a deleted value stays removed after stale retries, and an in-progress cash count stays local. Do not enable service-wide deletion propagation as a side effect of this check. Verify the installed agent separately.
