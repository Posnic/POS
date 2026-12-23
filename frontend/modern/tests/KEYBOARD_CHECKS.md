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
