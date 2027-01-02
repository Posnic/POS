# Drawer and profit correction

## Behavior

The desktop dispatches automatic drawer opening after a new sale or parked/KOT checkout succeeds, independently of receipt printing and layout. The selected drawer printer is used. Failed saves, ordinary edits, returns, receipt reprints and copies do not dispatch another automatic command. Automatic behavior remains opt-in via Hardware Manager. A manual Open cash drawer button is available on New Sale and in universal search for staff with sales write permission on a compatible desktop.

A local claim is written before each automatic submission. Duplicate responses and restarts cannot repeat an attempted command. An ambiguous spool failure is not retried automatically: the cashier gets a warning and can use the manual button. Claims are local hardware state, never business data or sync messages. A command being accepted does not prove the drawer moved.

Dashboard profit and Reports > Inventory now share saved bill totals, recorded tax and historical cost. Item allocations account for bill-level discounts/rounding/charges. Stored line costs are not multiplied twice. Older unit-cost rows are recognized only when the weighted total reconciles to recorded header cost. Today's catalogue cost is never used to rewrite past margins. Both reports use the business sale date. The dashboard profit-card label explicitly says net sales excluding tax. Cash flow continues to use tax-inclusive totals.

## Verification

- 7 drawer regression tests: auto-print-independent dispatch, duplicate/restart claims, disabled automatic behavior, manual action, missing setup and uncertain submission.
- Disposable local MongoDB: 11 financial scenarios including tax, mixed tax, discounts, quantity, old unit costs, zero cost/revenue, rounding, a charge on a free item and partial return. The actual revised dashboard and inventory methods execute against these fixtures. No customer database was accessed.
- 56 existing dashboard tests; 190 sales controller/item family tests; 100 receipt tests passed.
- Real Windows spool capture: automatic drawer-only command = one pulse, two receipt copies = zero pulses, duplicate/restart = no new command, manual command = one pulse.
- Lint completed with existing-file warnings and no errors. Attribution check passed.

Commands:

    node --test tests/cash-drawer-actions.test.js
    POSNIC_TEST_MONGOD=<local mongod binary> node --test tests/report-profit-mongo.test.js
    POSNIC_CAPTURE_PRINTER=<file-backed queue> POSNIC_CAPTURE_FILE=<local port file> node tests/tools/capture-drawer-actions.cjs

Environment variables above use shell-appropriate syntax (PowerShell: $env:NAME = 'value'). Capture tests require an explicitly selected diagnostic file-backed queue. They must not target a customer's printer.

## Sync and rollout

No business records are rewritten and no schema fields or collection lanes are added. Reporting reads the existing sales records scoped by the existing tenant/branch/date match; cloud and authorized tills calculate consistently once their API/frontend versions are updated and the same sales have synced. Offline reports use available local sales. Missing/stale sync data is not repaired by this change. The gateway and agent need no new collection definitions. Drawer claims remain local and must not be replicated or replayed on another till.

Ship desktop, preload and frontend together for the new independent-drawer behavior. An older bridge retains its legacy print-linked behavior as a compatibility fallback. No release, signing or deployment has been performed here. Full packaged UI acceptance and physical drawer motion remain unverified; no drawer is connected to the test machine. A release still requires normal signed package and platform acceptance. Rollback is code-only, without a data migration; retain local drawer claims to avoid resending commands after re-upgrade.
