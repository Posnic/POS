# Modern workspace preview

In the enabled review environment, choose **Themes → Layout → Modern** in the header
or Settings → Themes. Ctrl+K and Layout focuses the picker. Classic remains the default.
The choice stays local to this user, branch and device. It is independent of saved colours,
server theme settings and the separate checkout trial. Select Classic to undo it.

The shared signed-in route host uses one visible navigation tree and the original
authorized forms. The adapter changes their layout in place, retaining the live draft.
Payment, modal and scan activity can defer a change. Standalone documents and individual
page workflows still need separate review. No new runtime dependency or remote asset is required.

For a synthetic tour set POSNIC_WORKSPACE_PREVIEW=1 and run
`node frontend/modern/tests/authenticated.cjs --preview-check` with built local assets.
The preview exercises the header, navigation, Features filters, theme settings and rollback.

## Modern checkout experiment

Classic stays the default. Modern loads as a separate document from a clear New Sale screen.
The host owns permitted page data, shortcut resolution, pricing preview, commit and safe navigation.
Use the existing service for authoritative prices. The browser never calculates tax or discounts.
Keep sale writes behind the application's authenticated controller in any integrated host.
The component test connects directly to the service with a new disposable database.
The signed-in test starts the actual application against a separate disposable shop and signs in
through the built login page. It uses the existing item and customer APIs and POST /sales.
The frontend asset build copies the review entry and its local dependencies. Only a test or
development server with a designated POSNIC_MODERN_REVIEW_BRANCH can expose the review routes.
The fixture sets this to its disposable branch. Production and cloud hosts keep Classic.
The Sales command in universal search focuses the layout button. Selecting a result cannot
change the preference. Layout stays local to the user, branch and device. Both layouts use the same local shortcut profile.
Only the built-in key identifiers travel with the tab. Sale and stock records use the existing write and synchronization paths.
The preview shares the controller's branch context and the sale service. Fixtures exercise
eligible retail sales and branch-enabled tenders. No live settings or customer accounts are used.

Run from the repository root after installing the root and API lockfiles, Electron, Chromium and a test MongoDB binary.

    node --test frontend/modern/tests/foundation.test.mjs
    node frontend/modern/tests/run.cjs
    node frontend/modern/tests/run.cjs --electron

With the built login and dashboard in frontend/public, exercise the signed-in flow.

    node frontend/modern/tests/authenticated.cjs
    node frontend/modern/tests/authenticated.cjs --electron
    node frontend/modern/tests/authenticated.cjs --keyboard
    node frontend/modern/tests/authenticated.cjs --touch
    node frontend/modern/tests/authenticated.cjs --restricted
    node frontend/modern/tests/authenticated.cjs --retry
    node frontend/modern/tests/authenticated.cjs --recover
    node frontend/modern/tests/authenticated.cjs --guard
    node frontend/modern/tests/authenticated.cjs --profile
    node frontend/modern/tests/authenticated.cjs --fixed
    node frontend/modern/tests/authenticated.cjs --no-cash
    node frontend/modern/tests/authenticated.cjs --repeat
    node frontend/modern/tests/authenticated.cjs --email-settings
    node frontend/modern/tests/authenticated.cjs --compact
    node frontend/modern/tests/authenticated.cjs --compact --electron

The compact layout keeps product selection and the current total together. View cart opens the
same quantity, customer and payment controls used on wider tills. Back to products and F2
restore product search. The compact test changes viewport during checkout and checks the
cart after a direction change. It exercises a synthetic unload event without closing the till.

The desktop layout uses the existing preload window bridge and the host's macOS control
selectors. Only the title strip drags, with interactive controls explicitly excluded as in
[Electron's window interaction guidance](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions).
The Electron compact fixture uses the real preload with in-memory preference, theme, shop
and window handlers. It checks requests and state transitions without moving a real window.
Native window behavior, traffic lights and OS prompts require separate installed-client tests.

The keyboard and touch modes cover the cart through confirmation after login. Touch uses simulated taps and typed input. Append --electron to each automated mode to repeat in an offscreen Electron window.

For an interactive Chrome review, run the following and close the test window when finished.

    node frontend/modern/tests/authenticated.cjs --preview

A fresh Chrome window signs in to Test Bakery, opens Classic New Sale,
then selects Modern. Wait for the product tiles. Resize the window to
review the narrow cart. Invoices and Quotes are enabled only in this
disposable shop. Open each empty list and press Escape to return.
Use sample data only. Avoid sending documents or printing on real devices.
Closing the preview discards the local shop. No existing shop is required.

Run authenticated.cjs --preview-check to exercise the same startup headlessly.
Set POSNIC_TEST_RETURN to modern for two separate refunds or classic to
switch layouts and return both units in one step. Set CHECK_SAMPLE_BANNER=1
with --keyboard to verify the signed-in sample count on the Classic page.

Search for Croissant and press Enter. Increase the quantity to two.
Use Alt+C to find Test customer, apply 10%, then press F9. Back out once before confirming.
Classic is available when the draft is clear. The retry test simulates losing a successful
reply and checks that the same submission identity returns the original sale.
The fixture uses default shortcut bindings and a test currency. It does not package Electron,
send receipts, print, exercise peripherals or connect to another till.

Set PROOF to an existing local evidence directory to capture screenshots.
Use a separate Node process for each run because the test sets the model context.

## Matched walk-in comparison

Set PROOF to a fresh local directory outside the repository. Run the cases sequentially on
the same machine. Use either width (1024 or 1366) for either client. Append smoke for one
repetition after warm-up while checking the environment.

    node frontend/modern/tests/throughput.cjs classic chrome 1366
    node frontend/modern/tests/throughput.cjs modern chrome 1366
    node frontend/modern/tests/throughput.cjs modern electron 1024
    node frontend/modern/tests/throughput.cjs classic electron 1024

Each shop starts with 250 units per item and a saved Classic tender preference. Both layouts
use the same search click, three typed letters at 140 ms per key, Enter, F9 and exact cash.
Classic additionally requires New Sale after confirmation. The clock stops for each order
when the cart is empty and focus is back in product search. A final order crossing the
60-second boundary is reconciled but excluded from the count and latency percentiles.
The JSON includes all requests made by fetch or XHR, HTTP errors, per-cycle timings and
nearest-rank median and p95. The timed request log includes the last unfinished-at-cutoff
cycle. Use the per-cycle request counts for completed orders. Screenshots are taken during
warm-up only. These runs measure automated throughput in a local shop. They cannot establish
human preference, scanner performance or installed desktop startup time.

## Data boundaries

Layout stays local to the cashier, shop and device because different tills can use different
layouts. The existing theme state is independent. The preview writes no business data.
Only the application sale controller commits on the issuing installation. Sales, items,
customers and stocklogs already have branch lanes in api/src/sync/collections.json.
The test introduces no new replicated collection or gateway/agent contract. Reconnection,
other-till visibility, offline recovery and device-specific print handling remain unverified.

## Design choices

Native modules keep the first experiment independent of the dashboard lifecycle, with no runtime dependency,
external fonts or additional licensing. Measure packaged startup and older supported engines before rollout.
The layout uses the theme manager and shared variables. Layout selection has its own scoped local storage.
The shell must check draft and tender state before changing layout, keep the current view if storage fails,
and fall back to Classic if a required workflow is unavailable.

The product grid keeps frequent items in reach, following [Square's item grid](https://api.squareup.com/help/gb/en/article/8334-set-up-item-grid).
Keep the customer and order discount with the cart so their scope is visible during review,
as in [Shopify POS](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/process-sales-transaction).
Check focus visibility and target size against [WCAG 2.2](https://www.w3.org/TR/WCAG22/).

## Navigation contract

Keep the original sales/new route and sales write gate. The existing item field maps to product search,
customer selection moves to the top of the cart, quantity stays with each line, and payment opens a separate review.
All other commands remain in Classic pending parity. Treat Features as a list of switches,
Extensions as the installation and update surface, and Settings as the owning configuration routes.
The registry is a candidate adapter for existing command and extension sources. It stores no settings values.
Only authorized descriptors may enter menus and search. Re-evaluate eligibility at activation and enforce access on the server.
Test scope changes, unregistration, alias conflicts, deep links, return focus and translated labels before integration.


## New Sale shortcuts

Open Keys or use Alt+/ to view the five actions available on the review till. F1 hints
follow visible controls. Escape dismisses hints before it closes a dialog. During payment
only the available Back shortcut is shown. No help or editing gesture submits a sale.
Alt+Y targets the first quantity. Up and Down use the existing line controls and Enter
returns to product search. The guide lets a cashier remap or reset a supported shortcut.
The Classic universal search result Keyboard shortcuts still opens the full editor.

The shared till-keys module reads the existing user and branch profile on this device.
It checks reserved keys and assignments beyond the current page without showing
restricted page names. These choices do not create business records or new sync lanes.
The desktop and web asset build includes the same local scripts. Refresh Classic before
opening Modern after upgrading an earlier review tab. Roll back by disabling the review
entry after resolving open payments. The stored key assignments remain usable in Classic.

The guide follows [modal focus guidance](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
and [remappable character keys](https://www.w3.org/WAI/WCAG22/Understanding/character-key-shortcuts.html).
[Store Commerce](https://learn.microsoft.com/en-us/dynamics365/commerce/get-started/whats-new-commerce-10-0-49)
also exposes configurable transaction keys. Posnic retains its own shortcut assignments.

## Barcode checkout

On a clear review till, enter at least seven digits and press Enter for an exact barcode.
Select Barcode for short or alphanumeric codes and submit with Find or Enter. Switch
Barcode off for normal search. This transient switch does not change the shop's search
preferences. Scanners that act like keyboards should send Enter. Camera support and
scanners without a terminator still require their own checks.

Use the existing branch catalog lookup with type barcode. Keep leading zeroes and
alternate codes. A single match adds one unit. For a shared code the operator chooses
the actual product or cancels. [Shopify POS also requires a choice for shared codes](https://help.shopify.com/en/manual/sell-in-person/hardware/barcode-printer/retail-barcode-labels).
Queue subsequent submitted codes while a lookup runs and block payment and layout
changes until resolution. A lookup only reads the catalog. Inventory hints are snapshots
for the current standard unit. The sales service still validates and reserves stock when
the sale is committed. No new replicated records or payment path are introduced.

Run the following against the built assets with a fresh PROOF directory per batch.
Append --electron for the offscreen desktop client. The desktop comparison enables the
existing device autofocus option in both disposable shops. Classic mobile safe mode has
no persistent autofocus. Use F2 there after choosing a product.

    node frontend/modern/tests/authenticated.cjs --barcode
    node frontend/modern/tests/authenticated.cjs --barcode-classic
    node frontend/modern/tests/authenticated.cjs --barcode-touch-classic

### Camera and device focus

On supported secure web hosts the existing camera action (default Alt+B)
opens a single-product scanner. A button press or shortcut is required.
Video stays on the device. One distinct decoded value follows the same
exact barcode lookup as manual input. Several codes ask for reframing.
Cancel, page departure and teardown release the stream. Keyboard entry
remains available after permission or detection failures. Electron blocks
camera access by policy and omits this action. No new runtime package,
route, camera permission, synced field or store is required.

The layout handoff reads the existing device addSale preference. A snapshot
in this tab for the signed-in user and branch lets Modern restore focus
without mounting Classic. Explicit false keeps focus in Products on entry
and after adding items. F2 still focuses search. Missing or unavailable
preferences retain the original Modern search focus. Switching back leaves
the device record intact. Device choices and camera frames do not sync.
The existing keyboard settings destination remains in universal search.

    node frontend/modern/tests/authenticated.cjs --camera
    node frontend/modern/tests/authenticated.cjs --focus-off

Repeat with --electron. The web fixture uses a canvas stream and stubbed
detector. Check physical recognition, orientation, permissions and device
performance separately. Design references include the
[Loyverse scanner workflow](https://help.loyverse.com/help/barcodes-scanning-built-device),
[BarcodeDetector availability](https://developer.mozilla.org/en-US/docs/Web/API/BarcodeDetector)
and [media track cleanup](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/stop).

### Returning to Classic

When the dashboard mounts, its CSS already controls the Select2 container
and inline search widths. The dashboard initializer skips duplicate
measurements, including when moving a filter into a report dialog or
loading deferred report panes. Its selection adapter extends the bundled
Select2 adapter for that field. It does not change plugin prototypes or
initialize widgets on the Modern page. Keep the stylesheet rules and the
adapter in sync when upgrading Select2. No preference, business data,
permission, register assignment or sync behavior changes.

Run tests/dashboard-selects.test.js and the authenticated --branch-reference
and --wallet-debt-collect cases in Chrome and Electron. PROFILE_HANDOFF=1
records aggregate CPU samples. Measure elapsed time from the Classic
button click returning to visibility of the sale item input. Record the
original bill, payment, balance and stock after collection too.

### Payment method removal in Classic

Run authenticated.cjs --branch-reference with CHECK_METHOD_REMOVAL=owner or
CHECK_METHOD_REMOVAL=limited, with --electron for the desktop host. Enter
Core Settings from Modern checkout, then Payments and Payment Modes. The
owner test cancels with Escape, simulates a failed removal by occupying the
synthetic recycle-bin ID, then clears only that fixture and confirms again
by touch. The limited editor can write branch settings but cannot remove
methods. Check the missing control, API refusal and unchanged records.

A payment-method removal requires branch delete access and its own fresh
confirmation. It records the deletion before removing the method. The
existing payment_method and recycle_bin lanes carry changes. Applying
removals on peers requires compatible Gateway and agent versions with
delete propagation enabled for the tenant. This change does not enable it.

### Receipt lookup recovery

Run authenticated.cjs with --wallet-debt-balance-split-part in Chrome or
--electron --wallet-debt-balance-split-part-touch for the narrow receipt list.
The test simulates a page-two outage after the authorized query. Retry must
return to page two with the same filters. Editing the filters starts on page
one. The receipt-picker unit tests cover late responses after a new search,
a focus change or closing and reopening. Use --hold-paid-discount-sync with
the isolated Gateway fixture for a revision arriving on another till.
Retry state stays in the open dialog and never changes the sale.

Run node frontend/modern/tests/offline-language.cjs after building assets.
A disposable Chrome profile visits the built web worker, warms the Tamil
and Arabic labels and disconnects its fixture server. The language index
must remain available with the dictionaries. API reads must still fail
offline. This tests an existing page and does not establish offline web
navigation. Electron reads its own bundled language files.

Use CHECK_RECEIPT_LANGUAGE=1 with --wallet-debt-balance-split-touch-ta
or --wallet-debt-balance-split-touch-ar to check the empty cart, receipt
browser, missing number, return lookup, Escape and subsequent payment.

The New Sale header shows the shop or register on its own line at 480px
and below. The keyboard and information icons open the same guide and
design story. The Classic control still observes the cart and payment
guards. CHECK_HEADER=1 with --wallet-split, --wallet-debt-balance-split-touch-ar
or --wallet-debt-balance-split-touch-ta checks the 320px editor, keyboard
navigation, conflict warning, focus return and header through 1024px.
Use --profile and --coupon-buyer to check real overrides and reset.
The shortcut profile remains device, branch and user scoped.

Active wording is extracted into languages/_english.json. Keep earlier
till keys in api/src/catalogs/wording-legacy.json until compatibility
review. The catalog generator preserves these in server lookups while
giving current wording priority. Run node scripts/build-wording-catalog.js
--check after extraction and regeneration. No extra sync collection is
needed for bundled labels. Shop wording continues through existing APIs.

A saved receipt uses the sale's original wording for the selected language.
Missing labels use the installed language pack, then English. The current
cashier's profile still applies to design previews and legacy receipts without
snapshots. Cash, Card and Wallet are included in new document snapshots.
Keep custom methods and rows with a printed reference verbatim.
The default greeting is created only when the branch has no footer or the
operator explicitly resets a template. Non-English defaults reuse the receipt
thank-you label. English keeps its existing greeting. Stored text and blank
footers remain literal and switching language never edits the design. The existing
sales sync path carries the snapshot. Never rewrite earlier sales or replay a
refund to update its wording. Run CHECK_DECIMAL_PACK=return in Tamil and
Arabic to verify the refund block at 58 mm, 80 mm and A4.

For product search recovery, run authenticated.cjs with CHECK_SEARCH_GUIDE=1
and --wallet-split for keyboard or --wallet-debt-balance-split-touch-ar
or --wallet-debt-balance-split-touch-ta for narrow touch. The fixture
checks a real empty search and simulates a failed response after an
authorized lookup. Retry keeps the term and never adds an item. All items
returns to the current shelf page. CHECK_SEARCH_THEMES=1 also measures
contrast and target bounds for each live preset and a custom palette.
These are local recovery controls within New Sale, with no new commands,
permissions or stored values. The cart prompt uses spare vertical space.

For Modern product search, CHECK_PENDING_SEARCH=1 with --wallet-debt-collect
holds a real single match after Enter. Escape clears the search. Moving
focus away and back or simulating window blur keeps the match available
without adding it. A fresh Enter adds it once. CHECK_PENDING_SEARCH=direct
keeps focus throughout and verifies that the original Enter still works.
Both paths continue through payment and stock reconciliation.

With --wallet-debt-collect, CHECK_DAY_END=1 delays the first Classic
report script after switching layouts. Return to New Sale before it
arrives and check that checkout keeps focus on the sale route. Reopen
Day-End and compare branch Today, Yesterday and Today again against the
fixture sale and tenders. Uses the existing serving-period timezone and
branch list with the signed-in user's permissions. No additional writes
or settings. Rolling back these assets restores eager desktop report
initialization and browser-local defaults.

CHECK_CATEGORY_SCALE=1 inserts 120 synthetic customer categories before
returning to Classic. Run with CHECK_HANDOFF_SEARCH=1 to measure the
first product result. The fixture types directly into the focused field,
records typing and response times before stopping any profiler, then
holds a real response until Escape. A cancelled lookup must stay closed.
Run node tests/tools/billing-search-keyboard-proof.cjs from the repository
root for clearing, replacement, blur and keyboard selection checks.
The fixture opens the customer panel, expands
Category, searches a quoted multilingual name, selects with Enter and
refreshes the list. CHECK_CATEGORY_NARROW=1 runs the panel at 360 pixels
and restores the original viewport. Combine with CHECK_SHELF_RACE=1 to
verify the desktop rail and both cart actions after resizing. The drawer
state is local to the page. No branch preference or sale record is
written by the category check.

Classic New Sale reads device print destinations at startup. Opening
Settings still fetches the branch and mounts the receipt designer and
printer controls. This keeps hidden forms and queue enumeration out of
the switch back to Classic. Direct Settings links remain unchanged.

Use CHECK_HANDOFF_SEARCH=1 with --wallet-debt-collect to check initial
focus, look up Croissant and clear the lookup before collecting payment.
Click-to-result includes six simulated keystrokes at 100 ms intervals.
Use the same profiling and typing options for baseline and retest.
Add CHECK_HANDOFF_BRANCH=1 to delay the real startup shop response until
the first search matches. A second branch has a similarly named product.
Check the selectable item ID before and after applying settings, the active
shop, keyboard focus, and the query. Exclude this run from speed comparisons.
Add CHECK_HANDOFF_PICK=1 to CHECK_HANDOFF_SEARCH=1 to cancel a lookup,
select Sourdough in each layout, then release the earlier response. Verify
one line at 85, remove it and type Danish in Classic without another click.
CHECK_TOUCH_STORAGE=1 exercises touch safe mode and F2 after removal.
Combine with CHECK_HANDOFF_WIDGETS=1 to keep coarse-pointer emulation
active after startup. Check the accessible Theme control, keyboard dismissal,
tap to open and close, and swipe to Custom colours at 1024 × 768 and 1024 × 600.
The device suppresses hover tooltips. On fine pointers leave CHECK_TOUCH_STORAGE
unset and add CHECK_DRAWER_THEMES=1 to verify focus and hover hints with
every registered palette and a custom RTL theme.

Use CHECK_THEME_KEYS=1 with CHECK_HANDOFF_SEARCH=1, CHECK_HANDOFF_WIDGETS=1
and CHECK_HANDOFF_ITEMS=1 for branch settings write access. Use
CHECK_THEME_KEYS=restricted for a cashier without that access. The keyboard
test uses shipped Ukrainian, Tamil and Arabic picker labels at 1024 × 600,
visits each visible option and dismisses without changing the saved theme.
After payment, Ctrl+K and Custom colours must open the existing Themes
settings for a writer and return no Themes result for the restricted user.

With CHECK_HANDOFF_WIDGETS=1 and CHECK_HANDOFF_ITEMS=1, also verify
that checkout leaves the legacy item dropdowns and icon palette unmounted.
F6 uses the current Add Item editor. The legacy form owns its Select2
controls and initializes them with the existing lookup loaders on leaving
checkout. CHECK_HANDOFF_ITEMS=restricted checks F6 denial. Add
CHECK_HANDOFF_RECEIVING=1 to the writer case to reload Receive stock
after collection, check the controls and look up a product without saving.
Use CHECK_HANDOFF_PRINT=1 with the writer case to open settings/print and
settings/printers after collection. In Electron the test uses the preload,
synthetic print profiles and thermal preview bytes. It checks the queue
read count across the switch and verifies both saved printers in Settings.
Use --receipt-design to check navigation from search and reprinting.

With CHECK_SHELF_RACE=1 the same fixture scans an item and holds the
Categories response until Parked renders. It then releases the response,
checks for leftover spinners, returns to Items, verifies the original line
and removes it before opening the existing bill. Run tests/sale-shelf-races.test.js
for offline, stock refresh and pagination interruptions.

Add CHECK_DOCUMENT_DATE=1 to the shelf scenario to pick an earlier sale
date, run the minute clock, verify the draft keeps its date and remove the
last item to check the next sale starts at the shop time. The calendar must
fit inside the viewport. tests/document-date-clock.test.js uses the shipped
calendar and timezone scripts for midnight, lock, receiving and expense cases.
PROFILE_STYLES=1 with PROFILE_HANDOFF=1 aggregates the slowest style
recalculations in the isolated fixture. Tracing adds overhead to the timing.

Classic printer settings keep edits separate from active device preferences.
Refreshing queues, adding a destination and updating extension profiles must
leave live jobs on the last saved configuration. Run
tests/print-settings.browser.test.cjs to exercise this during a draft.

### Selling units

For configured products the shelf and scan queue open the same chooser.
Cancel before selecting to leave the basket unchanged. One available unit
can be chosen at a time. If a barcode matches several products, resolve the
product first. The chooser shows the conversion and how many whole packs
fit in the remaining stock. The
[Lightspeed packaging example](https://x-series-support.lightspeedhq.com/hc/en-us/articles/25534211107611-Dividing-product-quantities-using-product-relationships)
illustrates the need to distinguish a single, pack and case. Posnic uses
its own product and base inventory with a stable line ID per chosen unit.

Only the item, quantity, unit name and line identity are passed from each
draft line into preview pricing. Use the authorized catalog and shared
selling-units and sale services for conversion and price. The display
balance is a snapshot. The sale service owns reservations. The Live-Order
save hook retains existing line identities for later edits. Legacy records
without IDs stay unchanged. The sales, stocklogs and items collections
use their existing branch sync lanes. The confirmation journal stays on
the originating device. Verify actual transport and downstream document
and return handling before rollout.

    node frontend/modern/tests/authenticated.cjs --units-classic
    node frontend/modern/tests/authenticated.cjs --units
    node frontend/modern/tests/authenticated.cjs --units-touch

Use --electron for desktop. The touch fixture intentionally loses one
successful confirmation and retries the same journal entry. These cases
cover whole sales counts. Fractional entry and scale input remain separate.

If stock changes during review, Modern compares all lines for the same
product in base units. It highlights the smallest single reduction that covers
the shortage. When one step is insufficient, the largest step comes first.
The cashier decides what to change. The next suggested line and totals update
after each edit. The available count follows the stock display preference.

Converted quantities, combined reservations and fractional stock movements
use nine decimal places. The guarded database deduction tolerates binary
noise below a fractional boundary, capped at 0.000000000001 base units.
The smallest stock step is 0.000000001. No existing records are rewritten
on upgrade. A held reservation and its replay use the same closing quantity.

For a disposable shop, set CHECK_PACK_STOCK to 1 or 7 to sell loose pieces
during review. Separately set CHECK_DECIMAL_PACK to together or separate
to bill 100 g and 200 g against 0.3 kg. Both modes use the normal sale API.
Use POSNIC_TEST_UNIT_LANG=ta with --units or ar with --units-touch --electron.
The ordinary touch case continues to test lost-response recovery.

Set CHECK_DECIMAL_PACK=return with either Modern runner to change the catalog
after checkout and refund one original pack at a time. Confirm the unit on
each quantity control and at review. Reject half a pack, go back and check
the selection, then verify stock movements from zero to 0.1 to 0.3 kg and
the two refunds in all three receipt previews. Set PROOF to a fresh local
evidence directory. The browser runner intercepts the print dialog. The
offscreen Electron runner renders the real Save PDF path, replacing the
destination with a test sink. It checks one page, four product references,
the refund amounts and the final zero balance. The 58 mm and 80 mm paper
settings use 48 mm and 72 mm print heads. A4 retains its sheet dimensions.
These checks do not confirm physical output. Run each client with
POSNIC_TEST_UNIT_LANG=ta and ar to check the quantity heading in both scripts.

Fractional restocks use the
same nine-decimal stock precision as deductions. The atomic item update,
inventory outbox and branch stock history use the existing sync paths.
Other tills receive the saved sale and must never replay the refund.

### Measured products

Use the catalog's existing item_weight_machine_based flag for both search
and exact scans. The cashier enters measured kg or explicitly uses the
enabled desktop scale. A requested amount gives a target estimate. Changing
the weight or an unstable reading invalidates the quote. A different actual
amount requires a deliberate acceptance. Edit a cart line via its weight
button or the configured quantity shortcut. Remove is separate so a small
portion cannot turn into one whole unit when decreasing the quantity.

The [Square weighed checkout example](https://squareup.com/help/us/en/article/6694-sell-items-by-weight)
informed the manual and connected options. Posnic keeps its current kg,
grams and tonnes conversions and three-decimal quantity limit. Only priced
line previews from the sale service enable acceptance. Inventory is tracked
in base units. The existing device bridge scopes stable monitoring to the
open dialog and the branch setting must already be enabled. No configuration
or automatic scale entry is enabled by this change. No weighing samples
are stored or replicated. The same branch item, sale and stock log paths
carry the catalog flag and final decimal quantity. The order journal remains
device-local. Verify physical scale calibration, actual transport and
downstream receipts and returns separately.

    node frontend/modern/tests/authenticated.cjs --weight-classic
    node frontend/modern/tests/authenticated.cjs --weight
    node frontend/modern/tests/authenticated.cjs --weight-touch
    node frontend/modern/tests/authenticated.cjs --weight-retry
    node frontend/modern/tests/authenticated.cjs --electron --weight-scale

The first three also run with --electron. The scale case uses simulated
events through the production preload in a disposable host. The retry case
injects a single pricing failure before any cash is taken.

## When stock changes during payment

The sales service still owns stock checks and conditional deductions. Modern
retail checkout requests a structured stock response with modern_stock_review.
This flag belongs to the local submission payload. It is absent from the saved
sale. Classic keeps the existing quantity array. Deploy the API before enabling
the updated client. An older API leaves the request pending for reconciliation.

Only a matching first attempt with a verified shortage can return to editing.
The journal records the refusal before the cart can change. Recovery after a
lost response must use the same key. A replay marker stays in the local
journal across tabs and restarts. It describes a request in flight on this
installation, so other tills must never receive or execute it. An older
client cannot interpret attempt_refused as a definitive not_saved.

The cashier sees the affected item, remaining base stock and a reminder to
check any cash received. Focus returns to decrease or remove. Review stays
unavailable until the shortage is resolved. Prices are reviewed again with
a new request ID. Do not charge twice. If the outcome is uncertain, keep the
original request and reconcile it before any further sale for that order.

With CHECK_VARIANT_STOCK=1 run the signed-in variant tests below to use the
last three units in a competing cash sale while review is open. Verify no
intermediate payment or stock movement and complete the replacement sale.
The existing branch sales, items and stocklogs lanes are unchanged.

## Product families in New Sale

Browse the same 48 shelf positions per request as Classic. The existing
branch-filtered shelf response now includes the saved variant axis. No
extra per-product requests, settings, routes or replicated fields. Search
and exact barcode matches keep individual SKU identities. Choose a family
with Enter or tap. Mouse hover previews the options without taking focus
from search. Escape dismisses the preview. A second axis appears only for
unambiguous pairs. Duplicate pairs stay in a flat list with their SKU and availability.
The first axis scrolls separately so a long colour list keeps sizes in reach.
Press Enter on a colour to focus its first available size. Press Enter again to select it.
The selected child follows the existing unit, weight, stock and cash paths.

[Loyverse variant selection](https://help.loyverse.com/help/how-use-variants-items)
informed the family-to-option sequence. The
[W3C guidance on hover content](https://www.w3.org/WAI/WCAG21/Understanding/content-on-hover-or-focus)
informed dismissal, pointer travel and explicit activation. Classic now
registers its existing delegated handlers when the first family renders,
so keyboard access works before a click.

    node frontend/modern/tests/authenticated.cjs --variant-classic
    node frontend/modern/tests/authenticated.cjs --variant
    node frontend/modern/tests/authenticated.cjs --variant-touch

Repeat with --electron for the offscreen desktop host. Set
POSNIC_TEST_VARIANT_LANG to ta with --variant or ar with --variant-touch to
add 20 sparse options, reload the language and verify the translated picker.
Axis titles, product names and option labels are entered by the shop.
Reconcile the selected item and its stock movement independently of its siblings.
Existing sales, items and stocklogs remain branch scoped. No new sync
lane or journal behavior. Resolve pending orders before turning off the
review flag to return to Classic. Revert the Classic listener registration
and catalog projection separately if necessary.

## Optional quantity entry

New Sale reads the signed-in branch’s existing `sales_ask_quantity` on
entry. Only boolean true enables it. Keep the control in the sales
settings page. No new routes, preference storage, feature switch or
search destinations. Reopen the register after changing branch settings.
A manual shelf, family or search selection prompts after any unit choice.
An exact scan adds one and weighed items still require the weight flow.

Type a quantity then use Enter or Classic’s Tab shortcut to add it. Esc
cancels. The cart keeps the single-step controls beside the editable
amount, informed by [Loyverse’s ticket controls](https://help.loyverse.com/help/make-sales).
With the prompt enabled, Alt+Y opens the first line for replacement.
Tab moves between controls when editing. The
[W3C dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
informed the initial focus, cancellation and focus restoration.

The review endpoint checks the branch again, limits fractional input to
three decimal places, and uses the existing unit conversion and sale
service. All lines share the product’s base stock. Branch settings stay
in the existing branches collection. Items, sales and stocklogs retain
branch scope. No new sync transport, stored field or cross-device replay.
Test actual offline restarts and other tills separately. To roll back,
settle pending payments then disable the review flag. The original
quantity setting and saved sales remain in place.

    node frontend/modern/tests/authenticated.cjs --quantity-classic
    node frontend/modern/tests/authenticated.cjs --quantity
    node frontend/modern/tests/authenticated.cjs --quantity-touch
    node frontend/modern/tests/run.cjs --quantity

Run each with --electron for the offscreen desktop equivalent.

## Customer creation in retail checkout

Use Alt+C to find a customer. Add customer opens from the picker or the
configured F3 binding, also listed in the shortcut guide. Both sales and
customer write permissions are required. The existing Classic command
“Add customer to current sale” stays on #/sales/customers/new. New Sale
in the Modern review remains one page. Opening a command never submits
the form. A cancelled selection leaves the cart and previous customer
intact. Try the empty search to return to Walk-in.

The [Loyverse customer flow](https://help.loyverse.com/help/sign-loyverses)
informed the search-to-create path. [W3C form feedback guidance](https://www.w3.org/WAI/tutorials/forms/notifications/)
informed the focused field, inline error and correction path. The branch
owns the same checkout field list in both layouts. An empty list means
name only. Null uses the default fields. The Classic default-customer
lookup now reads this policy from branches, matching the settings writer.

Immediate creation uses the review-only adapter, which checks branch and
permissions, filters fields and delegates to the existing customer validator
and controller. A lost reply offers lookup. Do not automatically resend an
uncertain customer write. The separate “Save with this sale” choice is
explicit. Edit the attached draft from the cart. Preview and submission
recheck permission, field policy and matching customers. Modern marks a
new-only request so a matching name found later cannot silently change the
buyer. Select a saved customer or correct the highlighted field. Intentional
phone sharing requires the explicit immediate form. A confirmed refusal
before any sale write permits correction. An uncertain result still requires
recovery with the original request ID. Keep the matching API until pending
requests clear. Identity checks see records available locally and cannot
guarantee uniqueness across simultaneously disconnected tills.
Birth date and city require an immediate customer save. Birth date stays
date-only on the customer record. Never put it into the sales journal.
Full catalog customer editing, tax identities, groups and referral controls
remain in Classic during this review.

Existing branches settings and branch-scoped customers and sales use their
current sync paths. No new collection, stored field or queue. Verify actual
cross-till delivery and conflict recovery separately. Resolve pending sales
before turning off review mode. Existing customer records remain saved.
An immediate customer save persists even when the sale is abandoned.

    node frontend/modern/tests/authenticated.cjs --customer-classic
    node frontend/modern/tests/authenticated.cjs --customer-create
    node frontend/modern/tests/authenticated.cjs --customer-touch
    node frontend/modern/tests/authenticated.cjs --customer-defer
    node frontend/modern/tests/authenticated.cjs --customer-defer-phone-touch
    node frontend/modern/tests/authenticated.cjs --electron --customer-defer-race
    node frontend/modern/tests/authenticated.cjs --customer-defer-name-race
    node frontend/modern/tests/authenticated.cjs --customer-name
    node frontend/modern/tests/authenticated.cjs --customer-lost
    node frontend/modern/tests/authenticated.cjs --customer-denied
    node frontend/modern/tests/run.cjs --customer

Repeat with --electron for the disposable desktop host.

## Sale and payment notes

Open Sale note in the cart or Payment note in payment review. Use Save changes to
apply a note, Escape to keep the previous value or Remove to discard it. The
sale note can appear on receipts. Keep sensitive details out of both fields.

Back retains both notes. Emptying the cart clears them. Holding an order retains
the sale note. Remove the payment note before holding and both notes before
saving an invoice or quotation. The cashier must choose what to discard.
Existing sales_description and payment_description travel on the sale through
the normal journal and branch sales sync. The API can normalize tag-like text.
Preview and Classic sale note printing treat the text literally.

Run tests/run.cjs with --notes for theme coverage. With CHECK_CART_NOTES=1,
run tests/authenticated.cjs with --keyboard, --touch --electron, --retry or
--hold-settle-touch --electron against the disposable shop.

## Order discounts and local manager approval

New Sale keeps the discount with the cart. Enter an amount or use the percent
button or suffix. Removing a typed percent sign returns to an amount unless
the cashier explicitly selected percentage mode. Clearing the field resets
the mode. Item and order discounts accept local decimal digits and separators.
The order total becomes unavailable immediately during an edit. A 160 ms
pause before pricing numeric input lets a cashier finish typing a percentage.
A longer pause may still preview the intermediate amount. A percent suffix
or a mode button requests pricing immediately. Only the latest server reply
can enable review. Run authenticated.cjs --tip-zero to test a delayed reply,
F9 during recalculation and a fully discounted sale with a collected tip.

The optional discount note uses the same discount_description
as Classic. Clearing the discount clears the note. The cash review displays it
separately from the amount due. This follows the existing Classic note behavior.
There is no new required-reason preference.

The API preview evaluates the cashier's discount_apply permission and
discount_max_percent against the priced subtotal. The sale controller checks
the same rule again at submission. The preview cannot grant approval.
When required, the primary action and F9 open local approval for the displayed
discount. Managers can use the existing PIN or card verification service.
Cancel keeps the basket. Approval returns to review without taking payment.
Repricing the cart discards approval. No PIN, card identifier or approval token
belongs in a saved draft. Keep authorization in memory for the current quote.
A failed confirmation still follows the existing order journal and sale key.

The [Square discount guide](https://squareup.com/help/us/en/article/3955-create-and-manage-discounts)
informed the explicit choice of amount or percentage and the separate
authorization step. Posnic's server determines policy and amounts.

Existing sales carry the note and amounts at branch scope. Existing user
permissions and audit events keep their current ownership. No sync configuration
changes. Cross-register delivery, branch-specific compliance, external business
decisions, hardware readers and interrupted approval recovery after restart
need separate verification. Use Classic for remote business approvals.

    node frontend/modern/tests/authenticated.cjs --discount-cap
    node frontend/modern/tests/authenticated.cjs --discount-pin
    node frontend/modern/tests/authenticated.cjs --discount-card
    node frontend/modern/tests/run.cjs --discount

Repeat with --electron. The simulated decline in these tests is a fixture
response. The subsequent approval goes through the actual service.

## Per-unit discounts

Classic opens the complete line editor from the row or its pencil. Modern
keeps sale-only discount editing on the cart line when the branch's existing
Quick Edit setting permits it. No catalog write, price override, tax editing
or new shortcut is introduced. The [Shopify POS line discount guide](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/discount-management/applying-discounts)
illustrates why quantity matters. The label says per unit and the preview
uses Posnic’s own tax and rounding engine.

The dialog uses the checkout language and saved wording for the item
discount, amount, percentage, reset, validation and save controls. Test
with POSNIC_TEST_LINE_LANG=ar or ta and --line-touch at 320 pixels or
--line-fixed with a keyboard. The --line-tax fixture replaces a catalog
discount with zero, reopens it, restores the catalog price and checks
the final sale. A reset takes effect only after applying the change.

The service receives both existing inline values for an override. A zero
pair clears the discount on this sale. Omitting both restores catalog
rules, including any selling-unit factor. Quantity changes keep an explicit
choice on that cart line. Existing sales and stock records retain branch
scope. The branch setting and catalog are read only. No additional sync lanes
or replicated approval credentials are needed. Cross-till recovery, other
tax configurations and actual devices still require separate verification.

For manual fixed discounts, the existing cap estimate counted the amount
once even on a multi-unit line. Both the Classic guard and server now count
all sold units. The legacy minimum of one for missing and fractional
quantities is conservative. Percent limits retain the existing maximum
percentage rule. A capped cashier may therefore see an approval prompt on
a multi-unit sale that previously went through without one. The final
controller check remains authoritative. Classic also initializes focus on
the dialog's shown event to avoid a delayed price selection while typing.

    node frontend/modern/tests/authenticated.cjs --line-classic
    node frontend/modern/tests/authenticated.cjs --line-fixed
    node frontend/modern/tests/authenticated.cjs --line-touch
    node frontend/modern/tests/authenticated.cjs --line-tax
    node frontend/modern/tests/authenticated.cjs --line-cap
    node frontend/modern/tests/authenticated.cjs --line-off
    node frontend/modern/tests/run.cjs --line

Repeat with --electron for the isolated desktop host. The tax case exercises
catalog restore, a per-unit override, an order percentage and whole currency
rounding. The cap case cancels before payment.

## Additional charges

Classic’s Add charge entry, tax toggle and remove link live together in the
Modern cart’s Add charge dialog. The existing custom_charges_enable branch
preference must be explicitly true. There is no automatic fee. The cashier
can add, edit or remove named amounts, preview the order total, apply the
list or cancel it. Enter adds the current charge. Escape cancels the dialog.
Choose Save changes to keep the list on the cart. Charge and tip amounts
accept the checkout locale’s digits and decimal separator, including Arabic
keyboard digits in Arabic. Enter amounts without grouping separators. The
shop precision and the two-decimal API limit both apply.
The list is cleared when the cart is emptied. Charge names and taxes are
itemized at cash review. The [Square service charge guide](https://squareup.com/help/us/en/article/7625-get-started-with-service-charges)
informed the separation between an optional charge and its tax.

The editor gets the active branch’s current tax label, rate and calculated
amounts together from the authenticated preview. The normalizer is shared
with sale submission. Only preview can ask it to derive charge tax without a
submitted snapshot. A fresh quote before the first charge-bearing payment
catches changed totals. An uncertain payment retries its existing journal
entry without repricing. The final sale service still validates the snapshot.

Sales store the existing charges, source and tax snapshot at branch scope.
No new setting or collection is added. The branches and grouptax collections
are global in the sync manifest. A default tax still has to match the
register branch and license. Stock and sales retain their existing branch
lanes. Physical receipts, offline restart, another till, different national
tax regimes, outlet rules and historical edits need their own checks.

    node frontend/modern/tests/authenticated.cjs --charge-classic
    node frontend/modern/tests/authenticated.cjs --charge-fixed

For the narrow translated editor, run the fixed or touch case with
`POSNIC_TEST_CHARGE_LANG` set to `ar` or `ta` in that test process.
The fixed case also checks an interrupted preview and retry.

    node frontend/modern/tests/authenticated.cjs --charge-fixed --electron
    node frontend/modern/tests/authenticated.cjs --charge-touch
    node frontend/modern/tests/authenticated.cjs --charge-net
    node frontend/modern/tests/authenticated.cjs --charge-off
    node frontend/modern/tests/authenticated.cjs --charge-foreign
    node frontend/modern/tests/authenticated.cjs --charge-restricted
    node frontend/modern/tests/authenticated.cjs --charge-stale
    node frontend/modern/tests/authenticated.cjs --charge-lost
    node frontend/modern/tests/run.cjs --charges

Repeat with --electron. The fixed case injects a lost pricing response.
The stale case changes the test shop’s rate during review. The lost case
changes it after the test shop saves the sale but drops the response.

### Coupon baseline for New Sale

Run the Classic controls against a disposable shop before comparing a
Modern coupon entry. Repeat each with --electron.

    node frontend/modern/tests/authenticated.cjs --coupon-classic
    node frontend/modern/tests/authenticated.cjs --coupon-stale
    node frontend/modern/tests/authenticated.cjs --coupon-lost

One active branch code reduces 40 to 36. The saved sale carries the
validated code and discount. Reconciliation reads them back to record
one redemption against the sale. The basis is the sum of priced lines
before bill-level reductions, charges and rounding. Retry identity covers
the submitted code. The server resolves a committed sale before checking
the offer again, even when that sale used the last available redemption.
A disabled offer must return the cashier to review without taking payment, spending the code or moving
stock. The cashier can cancel payment, clear the code and review 40.

The issuing API owns offers, usage limits and reversals. Only its
connected clients share this ledger. An independent till cannot infer
availability from a synchronized sale, including after reconnect.
The existing branch sales lane carries the receipt data. Never spend a
coupon again when importing a sale. No new Gateway or agent lane is
required for this decision. Never reconstruct old missing redemptions
from the difference between a subtotal and the amount paid.

### Modern coupon review

Classic’s coupon field maps to Coupon beside Add charge in the cart.
Check previews the savings and amount due. Apply discount attaches the
validated code. The coupon control uses the stored checkout language and
isolates the code and amounts for mixed-direction text. Resizing while the
dialog is open keeps the cart reachable when the dialog closes.
The control uses the existing marketing switch and sales write permission.
Only an explicit true enables it here. Classic retains its older default.
The [Square coupon example](https://js.squareup.com/help/us/en/article/5522-apply-rewards-to-purchases)
illustrates checking an offer in the basket. The register shows both the
discount and cash due before applying. A new check uses the shop’s own
pricing after quantity, customer or discount changes. The expected discount
is a comparison value in the local request journal, never pricing authority.

Alt+7 opens Coupon code, following the shared, editable shortcut profile.
F1 shows its current binding when the action is available. Personal offers
can open the existing customer picker without clearing the typed code.
Changing the customer checks the price again. The cashier still explicitly
applies the offer and confirms payment. A rejected check on the cart leaves
payment unavailable until the customer or offer is corrected.

Classic may have a real database ID for its shared Walk-in Customer.
The issuing API checks customer-bound and per-customer offers against a
saved, non-deleted customer in the current license and branch. The existing
walk-in name rule excludes the shared placeholder. A saved customer is
required before applying a personal offer, including when a new contact
would otherwise be created at payment. Other coupons still allow walk-ins.
No new customer settings, records or sync lanes are introduced by validation.

    node frontend/modern/tests/authenticated.cjs --coupon-buyer-classic
    node frontend/modern/tests/authenticated.cjs --coupon-buyer
    node frontend/modern/tests/authenticated.cjs --coupon-buyer-touch
    node frontend/modern/tests/authenticated.cjs --coupon-bound
    node frontend/modern/tests/run.cjs --coupon --customer
    node frontend/modern/tests/authenticated.cjs --coupon-modern
    node frontend/modern/tests/authenticated.cjs --coupon-touch
    node frontend/modern/tests/authenticated.cjs --coupon-off
    node frontend/modern/tests/authenticated.cjs --coupon-retry
    node frontend/modern/tests/authenticated.cjs --coupon-changed
    node frontend/modern/tests/authenticated.cjs --coupon-disabled
    node frontend/modern/tests/authenticated.cjs --coupon-offline
    node frontend/modern/tests/authenticated.cjs --coupon-race
    node frontend/modern/tests/run.cjs --coupon

Repeat with --electron. For isolated issuer tests run

    node frontend/modern/tests/coupon-tills.cjs
    node frontend/modern/tests/coupon-tills.cjs --workers
    node frontend/modern/tests/coupon-tills.cjs --interrupt
    node frontend/modern/tests/coupon-reservations.cjs

The workers test sends two reviewed payments to separate API processes
sharing an isolated issuing database. The interruption test stops one
worker after the sale and before redemption, then retries the same sale
after restart. The offline test disconnects before the last price check.
No payment should be submitted until the cashier reconnects and confirms.

Classic, Modern and online checkout queue by license and code locally.
Across workers the issuing API conditionally reserves the coupon before
final validation. Quotes stay read-only. An unbound reservation expires
after two minutes. Binding the sale ID removes the expiry. The next checkout
can finish a matching sale using its license, branch, ID, code and discount.
The reservation token identifies one ledger row and guards one counter
increment. Recovery never resubmits payment, inventory changes or printing.
A conflicting or uncertain insert without matching proof keeps the code
blocked for investigation. Check the original sale before retrying.

Reservation state stays on the issuing installation with its local coupon
ledger. Sales and inventory retain their existing branch sync paths. No
Gateway or agent changes are needed for this local coordination. It cannot
enforce a shared limit between independently disconnected issuers.

For rollout or source rollback, drain checkout, reconcile bound reservations
and update all issuer workers together. Switching to Classic leaves the
shared API behavior in place. Keep broader rollout gated on mixed online
and till traffic, sale edits, interrupted reversals, refunds and independent
offline use.

### Completing a sale with nothing due

A fully discounted sale still needs an explicit checkout. F9 reviews the
sale. Back keeps the basket. Complete sale confirms that no money is due.
A charge or a changed offer can restore a positive balance, in which case
the cashier reviews the revised amount before confirming cash. The cash
review gate, manager approval and all other existing permissions still
apply. A sale at zero remains a paid sale with zero collected and pending.

[No-cost checkout](https://docs.stripe.com/payments/checkout/no-cost-orders)
and [POS discount scopes](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/discount-management/overview)
informed the distinction between completing an order and collecting cash.
Posnic continues to use the existing sale header calculation. Order discounts
precede the coupon, which is capped at the remaining merchandise value.
Charges and their taxes are then added to the payable total.

In Classic, the coupon label and discount row follow the remaining amount
when the cashier changes a fixed or percentage order discount. Clearing
the order discount restores the validated offer. The discount row includes
line savings and available bill savings, with the order discount shown
separately. The signed-in Classic delivery test checks both amounts and
the editor images before opening payment. No new sync fields are needed.

A zero total can hide changed item prices. The API returns a comparison
value for the server-priced lines, header and charges. The client checks
again before the first submission and the issuer compares again before
allocating a bill number. A mismatch returns the cart for review. The
catalog page refreshes without moving focus. Unit prices in the cart
come from the scoped quote. An uncertain response retries the same journal
entry, including its original comparison value. Never take money on a retry.

Deploy compatible API support before using this view. The comparison value
stays in the local request journal and is excluded from the sale document.
Existing branch sales, stock and issuer redemption paths stay in place.
Modern submits the existing cash tender with amount zero for validation.
Classic may omit the split-payment object. Check physical drawer, register,
receipt, returns and downstream reporting before broader use.

    node frontend/modern/tests/authenticated.cjs --coupon-zero-classic
    node frontend/modern/tests/authenticated.cjs --coupon-zero-charge-classic
    node frontend/modern/tests/authenticated.cjs --coupon-zero
    node frontend/modern/tests/authenticated.cjs --coupon-zero-touch
    node frontend/modern/tests/authenticated.cjs --coupon-zero-charge
    node frontend/modern/tests/authenticated.cjs --coupon-zero-changed
    node frontend/modern/tests/authenticated.cjs --coupon-zero-retry
    node frontend/modern/tests/authenticated.cjs --line-zero
    node frontend/modern/tests/authenticated.cjs --line-zero-order
    node frontend/modern/tests/authenticated.cjs --line-zero-cap
    node frontend/modern/tests/authenticated.cjs --line-zero-reprice
    node frontend/modern/tests/authenticated.cjs --line-zero-submit
    node frontend/modern/tests/run.cjs --zero-due

Repeat with --electron for the desktop harness.

## Staff tips in Classic

The New Sale tip field sits beside the coupon. Workforce must be enabled
and the branch must explicitly opt in to tips. Record a staff tip without
changing the bill, or select Add to bill to collect the tip after tax,
discounts and rounding. Keep tips separate from billed sales. For an item
at 40 and a tip of 5, the sale and its merchandise payment remain 40.
The payment breakdown records 45 cash only when the cashier collects it.
A new fully paid sale including a tip requires an explicit tender breakdown.
The seller report supports both current and historical seller ID formats.

Run each case with and without the additional flag `--electron`.

    node frontend/modern/tests/authenticated.cjs --tip-record-classic
    node frontend/modern/tests/authenticated.cjs --tip-collect-classic
    node frontend/modern/tests/authenticated.cjs --tip-off-classic
    node frontend/modern/tests/authenticated.cjs --tip-parent-off-classic

The issuing branch owns the saved sale. Its existing sales sync stream
carries tip_amount and tip_in_total on that document. Other authorized
tills should display the same breakdown after reconnect without collecting
or declaring the tip again. No extra command or collection is needed.
Previously discarded amounts cannot be inferred from the merchandise total.
Verify Gateway and agent transport, payroll, register close, refunds and
printed receipts before rollout. Upgrade the API before the clients.
Retain the compatible schema and resolve open payments before any fallback.
Live tender previews include the tip in the payable already. For saved
sales, the receipt projection adds a collected tip once, keeping taxable
sales and separate staff tips unchanged. The signed tests reload the
saved sale and send two sets of 58 mm, 80 mm and A4 documents to an
isolated test printer. This checks the rendered output and log amount.
Physical printer output is still unverified.

### Modern cash checkout with staff tips

Classic New Sale's tip field maps to **Add tip** beside the bill actions
after adding an item. The existing Sales write route and search entry
stay unchanged. The branch must allow shifts and explicitly enable tips.
Tab to the button, type a local amount or choose a preset. Escape cancels.
A direct tip is the default. Only **Add to bill** changes the cash due.
F9 opens review. A direct tip appears outside the bill arithmetic.
The cart and approval summary distinguish an already paid tip from a tip
still to collect. Before review and again before a new payment, Modern
checks the server's payable against the merchandise total and collection
choice in exact cents. An inconsistent amount cannot enable a payment.
A lost payment response still uses the original journal entry.

Set POSNIC_TEST_TIP_LANG to ar or ta for --tip-touch or --tip-record.
The --tip-collect test exercises inconsistent quotes at both review and
confirmation and verifies that correction results in one paid sale.

Deploy the matching quote and sale service before enabling this client.
Both paths use the same calculation after pricing. An incompatible quote
stops checkout. The existing sale keeps merchandise revenue separate
from the tip and cash collected. No new sync collection or setting is
required. The authoritative shop and branch sale carries the tip fields
through the existing sales lane. Other authorized tills should see the
same sale without replaying a payment or printing again. Cross-device
delivery, mixed tenders and payroll remain unverified. Resolve any
uncertain submission using the same request before switching to Classic.
For rollback restore the previous frontend bundle with a compatible API.

After building assets, use an isolated test database and run
`node frontend/modern/tests/authenticated.cjs --tip-collect` or substitute
`--tip-record`, `--tip-touch`, `--tip-tax`, `--tip-coupon`, `--tip-zero`,
`--tip-retry`, `--tip-offline`, `--tip-off`, `--tip-parent-off` or
`--tip-disabled`. Run `node frontend/modern/tests/run.cjs --tips --coupon`
for themes. Add `--electron` for desktop.

### Classic loyalty baseline for New Sale

Before changing the editor, verify the actual saved sale, customer and
ledger together. In the isolated checkout fixture, run
`node frontend/modern/tests/authenticated.cjs --loyalty-redeem-classic`.
Repeat with `--loyalty-earn-classic` and `--loyalty-off-classic`, then
with `--electron` for each. Each starts at 20 points. The test shop earns
one point per 10 paid and redeems one point per currency unit. Spending
five on a 40 item leaves 35 due and 18 points after earning three.
Earning alone leaves 24 points. An unset programme leaves 20.

The sale schema must retain both validated redemption fields. The
existing post-sale hook reloads them to post the debit. Reject a debit
if the priced bill cannot apply its full value. Historical records
without these fields cannot establish how many points were requested.
Do not infer a debit from the difference between subtotal and cash.

This baseline covers one branch on a single API. The existing sales
and customer collections are branch scoped. The ledger and programme
configuration remain unresolved for independent installations. Replicating
a sale must never run its spend or earn hooks again. Concurrent requests,
interrupted ledger updates, reversals and cross-till authority need separate
verification before enabling Modern redemption. If rolling back the API,
stop redemption first and retain both fields and all ledger entries.

### Two checkouts using one points balance

Classic now includes the approved value with the requested points. The API
recalculates the value from the branch rules, the accessible customer and
the priced bill after coupon and manual discounts. A changed amount or an
unavailable balance stops the sale. Cancel payment and clear points to
refresh the balance before reviewing cash again. Deploy the API and Classic
assets together. An older client cannot confirm a changed conversion rate.

Run `node frontend/modern/tests/loyalty-tills.cjs --workers` for simultaneous
Classic checkouts using separate API processes on one isolated database.
Use `--stale` and `--rate` separately to change the balance or conversion
rate during review. Both require explicit removal and a new confirmation.

The issuing API owns `loyalty_checkouts`. It serializes redemption by
customer ID on that database, including a customer shared with another
authorized branch. An expired, unbound claim can be replaced. After binding
the exact sale ID, the claim keeps the original award and ledger IDs.
Retry the **same** saved request on the issuing database. The API verifies
the stored sale, updates the balance and lifetime counters together, then
fills missing ledger entries. The last redemption sale ID travels with the
customer balance on its existing lane. Missing IDs on older customers are
treated as an initial balance. The local claim never goes to the Gateway
or agent. Do not replay payment, stock or points on another installation.

Exercise the four interruption points with separate runs of
`node frontend/modern/tests/loyalty-tills.cjs` using `--after-sale`,
`--after-wallet`, `--after-debit` and `--after-earn`. The fixture changes
the earn rate before retrying. Check for one paid sale, one stock movement,
the original debit and award, and no remaining claim. Classic shows the
posted amounts on completion and reports a pending adjustment separately.

Do not clear bound claims on a timer. If the insert is uncertain, a legacy
claim lacks a posting plan, or the wallet or sale no longer matches, reconcile
before allowing another spend. Disable redemption and reconcile pending
claims before rolling back the API. Keep older writers offline. Standalone
earn failures, referrals, reversals, lost retries and conflicting writes
on independent databases still need verification. Loyalty configuration
and ledger replication remain unresolved. Keep redemption inside the isolated review until these checks pass.

### Modern cash sale with loyalty

Classic's points panel moves below the selected customer in Modern. Add
merchandise and select an existing customer. Check the saving, apply points,
then review the line and cash due. Change customers to clear the offer.
No new route, preference, package, global shortcut or search destination.
The Modern session remains isolated by branch, permission and review flag.
Use Classic for all other workflows. A downgrade must preserve the journal
and leave no outstanding payment or redemption before switching writers.

The preview returns a balance only for customer readers in the selected
branch with loyalty enabled. The shared sale service prices the request on
the remaining merchandise. Preview has no claim or ledger writes. Confirm
rechecks the selected value. An uncertain response retains the original
request. If posting already finished, the matching sale, customer marker
and scoped ledger supply the receipt without rerunning referral or award
hooks. The balance shown is the balance after that sale.

Run `node frontend/modern/tests/authenticated.cjs --loyalty-modern` and
repeat with `--loyalty-earn`, `--loyalty-off`, `--loyalty-retry` and
`--loyalty-changed`. Add `--electron` to each for desktop. Use
`--loyalty-touch` for the smaller web view. The separate
`node frontend/modern/tests/run.cjs --points` check uses a synthetic balance
for visual testing. It exercises each live theme without submitting a sale.

### Wallet payment on a new retail sale

Classic's Use wallet checkbox maps to a payment choice in Modern's cash
review, after choosing a saved customer. Selecting it allocates up to the
total. Removing it or returning to the cart restores cash. Nothing is
selected automatically. A wallet payment is a tender, never an order
discount, loyalty redemption or customer debt. No new navigation destination
or shortcut. The existing payment action and journal remain authoritative.

The branch-scoped preview requires sales write and customer read access.
It offers the cached balance only for accounts with partial payments
enabled. The issuing API verifies the available amount against incoming
less outgoing customer transactions, checks the reviewed total and split,
then reserves funds before stock. The sale includes the Wallet allocation
in its method breakdown. One linked outgoing entry records the debit and
any unpaid remainder. The customer balance carries the latest wallet sale
ID so an interrupted retry can recognize the original debit. Previous
customers need no initial marker. Retry only the original request.

The issuing installation owns wallet_checkouts. These reservations and
their tokens must stay local. Unbound reviews can expire, but after binding
to a sale the reservation must remain until its outcome is known. Customer
and sale records use existing lanes. The transaction ledger still lacks
a verified cross-installation authority. Do not enable across independent
installations. Copying a reservation or replaying the debit on sync could
spend money twice. No Gateway or agent changes in this review.

Deploy neither side in isolation. An older client without an explicit
wallet amount cannot authorize a debit. Before rollback stop wallet use,
reconcile pending sales, wallet claims and transaction rows, then revert
API and clients together. No release approval is implied. Test concurrent
manual withdrawals and cancellations, offline reconciliation, registers,
receipts, tips on the bill and correction flows before rollout.

Use `node frontend/modern/tests/authenticated.cjs` with `--wallet-full`,
`--wallet-part`, `--wallet-retry`, `--wallet-touch`, `--wallet-stale` or
`--wallet-race`. Classic cases use `--wallet-full-classic`,
`--wallet-part-classic`, `--wallet-credit-classic`, `--wallet-multi-classic`
and `--wallet-full-multi-classic`. Add `--electron` for desktop.
`node frontend/modern/tests/run.cjs --wallet` checks a synthetic split
in every live preset and a custom RTL layout.

### Credit checks on new sales

An explicit partial or unpaid request for a saved customer uses the
server-priced amount pending after duplicate lookup. An unavailable
credit check stops a new debt before stock reservation. A paid bill
does not need a ledger read for credit. The local checkout queue covers
one API worker per license and customer, including shared customers.
It does not coordinate other processes, offline tills or manual ledger
changes. There are no new persisted fields or sync lanes. Sales, customers,
branch credit settings and the transaction ledger retain their existing
distribution. Cross-installation enforcement remains unverified.

Run the authenticated fixture with `--wallet-limit-classic` to submit
a stale total on a cash-only partial sale for a wallet customer. Confirm
that 20 due against a limit of 19 leaves no sale or stock movement.
`--wallet-credit-classic` checks the inclusive boundary with 15 from the
wallet, 5 cash and 20 due. Before rolling back the API, stop accepting
new credit and reconcile outstanding submissions against ledger entries.
Changing layouts alone does not change the API check.

### Pay later in Modern New Sale

For a saved branch customer who accepts partial payments, a cashier with
customer read access can choose Review payment options, then Pay later.
Enter cash taken today, including zero. A selected wallet contributes
separately. The confirmation shows the remaining debt. Pay in full and
Back cancel the staged credit amount. Walk-ins, accounts without partial
payments and tips collected on the bill stay out of this flow. Cash
availability remains a prerequisite for this review slice.

The existing sale request carries the reviewed balance in `credit_due`.
The local request journal retains the exact tender for a retry. It must
never sync as a new payment. The API checks the current customer, payment
breakdown, credit limit and server price. Only the existing sale, scoped
transaction ledger, stock and any explicit wallet debit are authoritative.
A retry with a missing ledger entry stays unresolved for reconciliation.
Do not recreate debt for a previously settled bill. Keep client and API
together. Before rollback reconcile pending submissions and stop new credit
sales. Independent tills, disconnected sales, manual changes, reversals,
registers and receipts still need reconciliation tests.

Use the authenticated harness with `--wallet-debt`, `--wallet-debt-unpaid`,
`--wallet-debt-touch`, `--wallet-debt-limit` or `--wallet-debt-retry`.
Run `node frontend/modern/tests/run.cjs --debt` for synthetic dialog
theme checks. Add `--electron` to each command for the desktop host.

### Classic hold baseline for the Modern adapter

F4 on New Sale sends a hold to the existing sales service. A held bill
reserves inventory. It is unpaid, has the full amount still due and has
collected zero. It does not post a customer debt. Parked opens the
existing sale by document ID. F2 and F9 use the cashier's configured keys
only after the matching hold loads. The checkout edits that sale. It
must not create a second sale or reserve the same quantity twice.

Run the authenticated harness with `--hold-classic` and
`--hold-credit-classic`, adding `--electron` for the desktop host.
These cases settle the original quantity. They do not prove changed
quantity, cleared holds, concurrent resume, cancellation or offline
recovery. Existing holds are not rewritten. Sales and inventory keep
their existing scopes and lanes. No new setting or collection. Verify
the originating till, another authorized till and reconnection before
rollout. An unresolved hold must never retry through a normal sale POST.

### Modern hold and interrupted response

In the designated review branch, F4 or Hold opens the stock reservation
review. Back and Escape keep the cart. Confirmation uses a fresh journal
identity, separate from the sale's cash request. The issuing API checks
the reviewed amount before reservation. Expired reviews require another
confirmation. The existing journal and Classic recovery panel resend
`hold_request: true` to `sales/hold`. The sale endpoint rejects this
marker. An unknown outcome keeps the original request until confirmed
or explicitly rejected as not saved. Do not retry an unresolved hold
through older clients. Reconcile pending holds before API rollback.

Parked uses the existing branch-scoped list of up to 20 recent holds.
The button is disabled while the cart or customer is active. Users with
sales read and write access can review the saved lines and collect exact
cash on eligible unpaid retail holds. Edit in Classic opens the existing
hold route. The layout preference remains unchanged. Native cancellation,
re-holding and full list search remain open. Apply coupons, points, staff tips and approval-required discounts
at settlement. Customers staged for creation must be saved separately
before holding. The request
identity stays on the existing sale and pending retries stay device-local.

Test using `--hold-modern`, `--hold-retry`, `--hold-reload` or
`--hold-touch` with the authenticated harness. The reload case deliberately
loses a successful reply, reopens the till and retries through Classic.
Use `node frontend/modern/tests/run.cjs --hold` for theme checks.

### Collect cash on a parked sale

Both preview endpoints enforce the isolated shop and branch context.
The server reconstructs the edit from the stored sale. The sale service
checks pricing and rejects unreviewed quantity or total changes. Its conditional save
requires the entire reviewed sale plus the exact edit lease when acquired.
The existing sales record gains an optional hold_settlement_id identifying
the actor, request, reviewed revision, sale and amount. It allows recovery
without changing the original hold key or deducting stock again. Keep this
field on the existing sales sync lane. No new collection or replay worker.
Independent offline tills can still conflict. Delivery and reconciliation
on those installations need verification before rollout.

Classic recovery posts unresolved settlements to the same preview endpoint.
Keep it available until pending requests are reconciled. Switching back to
Classic leaves existing bills and their receipts intact.

Run the authenticated harness with --hold-settle, --hold-change,
--hold-change-write, --hold-settle-touch, --hold-settle-retry and
--hold-settle-reload. Use run.cjs --resume for theme checks.

### Quantity changes through Edit in Classic

The existing hold reserves its stock when parked. Editing the on-screen
quantity leaves that reservation alone until the cashier updates the sale.
F4 is unavailable on the resumed route. The sale service compares the old
and new sums in base units per product. For a tracked product without
negative stock, the existing atomic inventory deduction must accept the
increase before payment can be recorded. A shortage keeps the original
sale unpaid. Reduce the quantity and review the new total before paying.
Reductions return stock after the sale update.

The existing inventory repository and sales outbox keep their sync roles.
No new fields or collections are required. A lost database acknowledgement
during save needs reconciliation before releasing stock. Do not assume an
unknown result means a failed sale. Cross-installation conflicts and crash
recovery during stock movement remain open.

Run the authenticated harness with --hold-increase-classic,
--hold-decrease-classic and --hold-short-classic. The last case simulates
another counter taking stock while the payment dialog is open.

### Change quantities in Modern

Parked → Resume sale → Change quantities opens the saved lines for editing.
Use the locale's decimal separator. The existing quantity rules allow up
to three decimal places and require whole numbers for whole units.
Cancel returns to the previous review. Discard changes restores the original
hold. Other changes still use Edit in Classic on the original review.

The held review accepts a quantity per existing line and the original
revision. The trusted sale service prices an Edit without acquiring a lease
or writing stock. The review checks available stock plus the quantity already
reserved. Confirmation rechecks the revision, priced lines, header and amount,
then uses the shared stock guard. If stock runs short, the editor reopens.
Check any cash already received before confirming a corrected total.

The request journal is device-local and stores reviewed quantities and
pricing identity alongside the sale revision. The existing receipt field
binds all of them to the original request. No new sync fields. Keep the
current review API and recovery routes available until all payments have
been reconciled. Unchanged settlements remain compatible with earlier
requests. A Classic rollback requires resolving pending edited bills first.

Authenticated cases include --hold-settle-edit, --hold-settle-edit-down,
--hold-settle-edit-touch, --hold-settle-edit-short, --hold-settle-edit-retry
and --hold-settle-edit-reload. Theme and keyboard checks use --resume.

### Clear the parked list

Modern follows Classic's sales write permission. On an empty cart open
Parked, then Clear list. The list shows the most recent 20 holds. Review
shows the branch and total number of visible holds, including older rows.
Keep list has initial focus. Clearing hides holds from Parked and Recent
sales for the branch. It does not release stock, reverse payments, void
bills or delete sales. There is no undo in either layout.

The server reviews visible IDs and update timestamps in the signed-in
branch. Confirmation checks that revision, cashier and tenant before
writing visibility markers for the matched IDs. A change detected before
writing requires another review. Arrivals after the check are outside
the write set. The client refreshes after an uncertain result without
replaying the command. A partial batch failure can leave some holds hidden.
Review the remaining count before another confirmation.

Markers retain the existing per-sale ID and branch and tenant metadata in
the settings sync lane. No additional sync collection or business field.
Switching layouts leaves these shared markers intact. Deploy the API
support before enabling the Modern action. Resolve pending requests and
disable the preview before rolling back the API.

Use --hold-clear-classic, --hold-clear, --hold-clear-touch and
--hold-clear-lost in the authenticated harness. Run run.cjs --clear-list
for theme checks and api/tests/bharat-sync.integration.cjs with an
authorized companion checkout for isolated two-till sync verification.

### Protecting parked stock during deletion

Generic sale cancellation and bulk hard deletion now return a conflict for
a parked sale. Deselect the hold before deleting unrelated sales. The
repository checks the selection before taking leases, posting change logs,
creating backups or changing balances. The separate synthetic clean-start
protocol is unchanged. Keep the API guard when switching layouts.

For a new hold, the API records hold_initial_reservations on the sale for
each item successfully reserved before insertion. Quantities are in base
stock units and combined by item ID. Untracked products, negative-stock
deductions made after insertion and older sales have no such evidence.
Editing and settlement preserve the original record. Do not backfill it
from current product flags or optional stock logs. It cannot establish
the remaining balance after edits or authorize a stock reversal.

Existing branch-scoped sales sync carries the record to other tills as
history only. It never instructs a receiver to change inventory. No new
collection, worker or client setting is required. Roll out server support
before relying on the record. An older server can omit it and lacks the
guard. Run --hold-delete-guard with the authenticated harness, then
--hold-settle-edit to check payment and the retained original reservation.
### Cancel an unchanged parked sale

In Modern, open New Sale → Parked → the saved sale → Cancel hold.
Keep hold has initial focus. Escape returns to the reviewed sale. This
action belongs to a reviewed record and has no independent search route.
It requires sales read, write and delete rights and permission to void.
Clear Parked still only hides rows. Generic deletion stays blocked.

On the originating API, an unchanged unpaid retail hold with a matching
saved command and fully reserved tracked lines can return stock. Legacy
holds, edits, unsupported lines and replicas without proof do not offer
this action. Keep the updated API during layout rollback. Resolve pending
cancellations in Modern before switching back. A sale in recovery stays
visible despite list clearance and cannot be settled. After an interruption the recovery
button still says Cancel hold and return stock. The first request may
have failed before reaching the server. Only explicit confirmation may
start or retry the release against the same reviewed revision. A completed sale stays in history as a cancelled
hold without recording a payment or refund.

The sale claims the reviewed revision before any item changes. Each
increment stores a local cancel_hold_ receipt on that item. Keep these
receipts for late replies and retries. They grow with cancelled holds.
Stock logs reuse the operation ID. Existing sales, items and stock log
sync carry outcomes only. Keep the agent and Gateway receipt exclusions
in place. No new transport or command replay is needed. This does not
arbitrate concurrent offline writes from independent databases.

Run the authenticated harness with POSNIC_TEST_CANCEL_HOLD set to 1,
interrupt, lost, race or paid and --hold-delete-guard. Use --hold-modern
for the restricted cashier. To test a closed shift, use
POSNIC_TEST_CANCEL_HOLD=interrupt with --hold-settle-edit-shift. This
fixture opens the first shift at login, interrupts the response after the
item write, simulates closing and replacing the shift in the isolated
database and reloads the till. Only a previously claimed cancellation
can continue this way. The cashier needs an active authorized shift on
the issuing API. The prior shift must be closed with one unpaid zero row.
The recovery leaves both drawers and the original sale assignment alone.
Another installation can show the pending status but cannot replay the
release. Run bharat-sync.integration.cjs for that boundary.

The --resume theme suite exercises confirmation
and keyboard return without sending a cancellation.

### Interrupted deduction before parking

A Modern hold has a stable request key. Retry it on the originating API,
including through the Classic pending-order panel. When a tracked item's
stock write succeeds but its acknowledgement is lost, retry reads the
original quantity and closing balance from the item. The same request
can finish parking even if that was the last unit. Only one caller can
start the sale insert. A shortage on a later item releases earlier
deductions once. Back returns to the cart after a confirmed refusal.

The branch and cashier are part of the request identity. The local
sale_hold_commands collection stores the payload fingerprint, item plan,
sale ID and progress. The temporary hold_ entry in the existing
extension_stock_effects map is written atomically with the quantity.
The agent and Gateway omit this map on outbound writes and preserve
local values on inbound updates. Both receipts and commands stay on the
originating installation. Successful holds clear temporary item receipts
and retain a compact saved command with the reviewed sale fingerprint
when eligible for cancellation. Stock and
completed sales continue on their normal sync lanes. No new agent or
Gateway lane is needed.

If a later item runs out or the insert is definitively rejected, each
restoration marks its item receipt in the same write as the increment.
Retry the same hold on the originating installation to complete an
interrupted release. This also works from the Classic pending-order panel
after reload. Review the cart again even if the item is now available.
A completed refusal retains its local request fingerprint, scope, reason
and identifiers to prevent delayed requests from reopening the hold.
Its item plan and temporary item receipts are removed. No automatic
expiry is safe while the original key can still be replayed.

Deploy only with the existing local item receipt protections. Reconcile
pending holds before API rollback. A missing receipt after claiming an
item, a legacy release without a recorded count or an insert with no
provable outcome needs review. Do not clear local commands to retry or use another installation
to finish the hold. Legacy unkeyed holds, post-insert negative stock,
disconnected concurrent writes and cancellation remain separate concerns.

Run api/tests/hold-reservation.integration.cjs with node --test. For the
authenticated fixture set POSNIC_TEST_HOLD_ACK=stock with --hold-retry or
--electron --hold-reload. Separately set POSNIC_TEST_HOLD_SHORT=1 with
--hold-modern to exhaust stock while the review is open. Use
POSNIC_TEST_HOLD_ACK=release with --hold-retry or --hold-reload to lose
the first restoration reply, restock the second item and retry.

### Lost confirmation while parking

For a new ordinary hold the API allocates the sale ID before insertion.
When the write result is uncertain it checks the primary for that ID in
the same branch and license, with the recorded reservation and submission
identity if present. A match continues normal stock logging and register
processing. It does not put reserved items back on the shelf. A confirmed
insert rejection can release the attempted reservation. An inconclusive
read returns HTTP 503 so Modern retains the original request key.

Check Parked, stock and the register before entering another sale. A
missing document after a connection failure cannot prove that the write
was rejected. If no hold ever appears, the separate stock deduction may
need reconciliation. A process crash between writes or a failed read
followed by a replay can also leave a missing stock log. Do not infer a
release amount from these records or cancel the hold by deleting it.

Keep this API change when switching layouts. Existing sales and stock
sync carry the same branch data. No new command or replicated field is
needed. With POSNIC_TEST_HOLD_ACK=lost run the authenticated harness with
--hold-delete-guard, --hold-classic or --electron --hold-reload. The last
case additionally loses the HTTP response after successful reconciliation.

### Concurrent edits on parked sales

When two tills use the same API database, an edit priced against an unpaid
hold must still match its revision, total and change history at save time.
Even a same-total item swap can invalidate a pending stock adjustment.
A confirmed stale write releases only the extra reservation for that
attempt. Reopen the bill and check the payment before trying again.
Modern settlement also retains its full reviewed snapshot check.

The existing sales sync lane carries the advancing updated_date, even if
the business date did not change. No new collection or remote stock
command is involved. Update all writing APIs before relying on this guard.
Switching to Classic retains the server check. An older API loses it.
Disconnected concurrent edits still require reconciliation. The original
reservation alone remains insufficient to authorize cancellation.

### Tracking changes on parked sales

New Sale > Parked checks each explicit inventory tracking flag against the
current branch catalog. When a product is unavailable or tracking differs,
the original amount is labelled Parked total. Check any cash received with
the cashier. A manager should review the product and reservation before
restoring the correct setting. Reopen the hold and review quantities again.

The shared sale service checks saved flags during pricing and checks each
changed product again before saving stock deltas. A definite tracking
conflict leaves the sale unpaid. Unknown payment outcomes still use the
original retry key. Missing flags on older lines and hydration defaults
do not establish the original policy. There is no historical backfill.

Deploy the API before relying on either layout. Existing sales and item
records remain branch scoped. No new write lane, client preference or
stock replay is involved. An offline till only knows its local catalog.
These checks cannot serialize edits on disconnected devices or replace
stock reconciliation after conflicting writes. Run the authenticated
--hold-settle-edit-tracking case in Chrome and Electron for recovery.

### Verified register sessions in Modern

On an isolated review branch, open or resume the shift explicitly during
normal login. New Sale can then switch to Modern. The header shows the till
and shop, and cash review repeats the till name. On compact screens the till
takes priority. Cash Register setup, close and reporting remain in Classic.

The context endpoint checks the requested shift against the authenticated
cashier, branch, shop, device and open status. It never claims a device.
The client binds a sale, hold or settlement to the same session in the
existing local order journal. Pricing uses read-only register validation.
The normal sale service checks ownership again before changing stock or
collecting a payment. A transferred shift refuses a new settlement. Resume shift offers a
separate confirmation. Back and Escape preserve the other device's lock.
Resume here uses the existing register open audit and requires the exact
open shift, branch, cashier and shop. A closed or replaced shift cannot
create a second opening float. Review and confirm payment separately.
The register-resume API is internal to this contextual recovery action.
There is no new navigation destination. A completed payment can return
its original receipt on a retry.
Only an explicit refusal for the matching attempt permits a new payment
identity. Never collect again to repair a missing register entry.

A branch with registers disabled ignores a cached drawer. With registers
enabled and no verified shift, stay in Classic. No new store, sync lane,
menu or shortcut is introduced. Both layouts use the same branch-scoped
sales and cashregister records. Keep the updated API during UI rollback
until all pending sale and hold confirmations have been reconciled.

Use --hold-shift-cash, --hold-shift-transfer, --hold-settle-edit-shift,
--hold-settle-edit-shift-touch, --hold-settle-edit-shift-stale,
--hold-settle-edit-shift-resume and --hold-settle-edit-shift-retry in
the authenticated harness. Register-enabled Classic cases still open and
resume through login. Run run.cjs --resume for long labels, focus and themes.
For a one-minute synthetic shift, set PROOF to a fresh output folder and
run `node frontend/modern/tests/throughput.cjs classic chrome 1366 register`
and repeat with modern. Use electron and 1024 for the desktop comparison.
The audit includes warmup and any sale finishing beyond the minute.

After a confirmed sale, both layouts show the sale total and the receipt
number returned by the API, including after a successful retry. The number
has its own left-to-right line. Do not substitute a database ID if it is
absent. Only an outstanding sale preselects a number in Take payment.
The confirmation is transient and adds no storage or sync behavior.

## Drawer and automatic receipts

The Sales header drawer control is available on a configured desktop
with manual opening enabled and permission for no-sale opening. Modern
rechecks the cashier, branch, register and grant before the manual IPC.
Classic and its command palette now respect that same POS action grant.
The existing hardware manager rechecks the device configuration.

After confirmed retail checkout or settlement of a parked sale, pass the
stable sale ID to the desktop drawer service. Its existing claim file is
written before the command, independently of printing. This follows the
existing device option for every completed sale, including noncash tenders.
Parking, collecting another installment, or reprinting does not trigger it.
Automatic opening stays off unless explicitly configured. An uncertain
pulse must be checked at the till. Never repeat a payment for a hardware
problem.

Only the existing true printall setting requests automatic output. For a
permitted saved receipt, the shared designer handles the configured copies,
paper and destinations. An interrupted duplicate response requires checking
the printer and using the manual copy action if needed. A failed batch
does not automatically resend earlier copies. The host's drawer claims,
printer configuration and commands stay device-local. The API returns the
existing receipt number, print preference and duplicate indicator when
settling a hold. No additional business fields, sync lanes or replay across
tills. Roll out matching review API first. Resolve pending sales and check
the devices before switching back to Classic.

The Electron fixture uses a real preload and the local drawer claim service
with a fake pulse adapter and test printer targets. Run --electron with
--compact, --retry, --touch, --hold-settle-touch, --discount-cap,
--hold-shift-split-card, --wallet-split and --wallet-debt-balance-split-touch-ar.
Use --touch in Chrome for the browser auto-print dialog simulation.

## Edit the branch receipt in Modern

From an empty New sale, choose Receipts and then Receipt Design. This
entry also requires branch write permission in addition to the preview
permissions below. Classic Core Settings > Print > Receipt Design and
header search for receipt font size or receipt heading remain available.
Classic Full screen and Preview zoom map to the editor header and sample
preview selector. These are temporary view choices. Entering or exiting full
screen keeps the current form and sandbox mounted. Escape exits full screen
before the existing discard flow. Full-screen mode uses the app viewport
without requesting OS window privileges. The sample uses the completed
receipt renderer so payment visibility matches a printed test.

Whole-receipt mode measures a restricted copy of the sample geometry in
an inert shadow tree. Only known elements, layout properties and local
images are used. The renderer supplies the CSS separately. A size observer
refits the paper as images load. The visible document keeps its scriptless
opaque sandbox. Leaving whole-receipt mode removes the measuring tree.
Zoom, focus and text-edit grouping are local and require no sync changes.
Saved-sale zoom uses the same options except whole-receipt mode.
Open Your layout to choose an existing block in receipt order or add text,
a divider, an available sale field, a logo, a receipt barcode or a signature.
Move blocks with Move up and Move down. Required blocks cannot be removed,
and totals must follow the items. Edit text, alignment, field width, item
layout, separators, payment visibility and per-block typography where
available. Undo also recovers a removed block. Classic search supports
receipt blocks, add receipt text and receipt separator without inserting
anything. Choose QR code or Image to preview media before adding it to the draft.
Reopening the block lets you review or replace it. The local shop API generates
the QR preview only on request. Changing the text invalidates the preview.
Images are decoded locally, flattened onto white and resized to a maximum
edge of 768 pixels using the same helper as Classic. The editor sends changed
image data only at save. The branch stores inline image data and QR text
with server-generated pixels. There is no separate file to copy on sync.
Store details and Receipt details edit the current paper's branch overrides,
receipt label and date and time formats. Totals controls printed tax detail.
Branding applies the same footer to all papers. Preview tax and interstate
selection are synthetic and stay out of the sale. Classic and Modern use
the same sample builder and receipt renderer. Saved changes remain in
branches.receipt_designs under the existing branch revision check and
sync scope. No new collection or sync agent is required. A second till
needs the updated renderer to honor sheet date and time settings.
Classic Core Settings > Print > Receipt quotes maps to Modern Receipts >
Receipt Design > Receipt quotes. The library defaults off. The editor uses
the local API's bundled first QR for a sample. Saving a policy in Modern
requires no external request. Classic retains its verified library installer.
Both clients read the same branch receipt_designs.quoteFooter. The shop API
validates the policy with the shared design schema. The existing sale path
stores receipt_quote with text and optional inline QR. Sale edits and
reprints keep this snapshot independently of later library choices.
The branch and sales lanes carry these existing fields. There is no shared
counter, new collection, QR file transfer or replay of a payment. Apply
the API update before the UI. Verify the branch and sale snapshots on
another authorized till after reconnection before rollout.
Modern Receipt Design > Reset template and Print sample map to the Classic
editor actions of the same names. The shared reset helper retains hidden
restaurant fields and inaccessible regional keys. Required blocks keep
their stable identifiers. The API accepts an explicit reset flag only on
existing required blocks and validates subsequent edits before updating the
branch. Undo and Cancel stay local. No new sync lane or migration is needed.
Use the updated API before enabling the client so reset flags are honored.

Print sample uses one copy of the edited paper with the shared sample marker.
The isolated output dialog rechecks branch write and reprint permissions,
the branch revision and the current device routes at submission. Browser
print dialogs and desktop jobs are local. Samples do not enter receipt
history or the sale flow. No printer action is replicated or retried
automatically. Preview replacement waits 120 ms after a text edit. Save
and sample output read the current draft directly.

Switching the preview paper leaves the branch default intact. Set as default
chooses the format for new previews. Text size applies to the selected paper
unless a block has its own size. Document title applies to all six papers.
Check the labelled sample, undo mistakes or explicitly save. Escape asks
before discarding edits. Printer assignments remain local to each device.

The review API reads a limited projection of the authorized branch and
saves receipt_designs, print_type and updated_date on that same branch,
as in Classic. A first save imports the shared renderer defaults. Later
saves apply order and changed properties only to the selected layouts
and materialize missing A5 and 112 mm layouts. The server retains unknown
properties, hidden restaurant fields and existing QR and image data on
retained blocks. Receipt text, item headings and document titles show
stored angle bracket entities as literal brackets, escaped on HTML output.
A version check and conditional Mongo update protect the reviewed settings
on that installation. A rejected or uncertain write requires reloading to
check the current value. There is no automatic retry or offline write queue.
A Classic client or another offline installation can still save independently.
The existing branches sync lane carries the resulting settings. No additional
collection, agent or Gateway changes are required for this editor. Delivery
after reconnect, concurrent offline resolution, hardware and packaged builds
remain separate verification steps.

Run the isolated authenticated cases with --receipt-editor,
--receipt-editor-limited and --receipt-design, adding --electron for the
desktop harness. Run api/tests/receipt-layout.integration.cjs with node --test
for competing saves and branch scope.

## Preview a saved sale

Use Receipt preview on the last confirmation before starting the next cart.
The isolated review API requires the current outlet and register, sales
read and write access, and the existing POS reprint permission. It reads a
live Add or Edit snapshot in the current license and branch. It does not
look up deleted sales. Close with Escape to return to the preview button.

The receipt is the latest projection of the saved record. The preview
loads the shared Classic receipt designer, payment summary, label and
barcode helpers from the local build on demand. For branches without
designer layouts it uses the designer's migration defaults. Legacy custom
HTML, external images and physical printer output still require separate
checks. A failed read can be retried without sending another payment.
Closing clears preview data. Classic remains available for printing and
receipt management.

### Print a copy or save a local PDF

Reopen access and fetch the saved document again before sending. Changes
to the displayed receipt or selected output stop submission for review.
The browser uses the shared asset waiter, receipt designer and print dialog.
Closing the dialog cannot establish paper delivery. Desktop offers matching
sales targets with configured copies and an explicit single-file PDF route.
Select one destination per request. Never send a sheet to the roll printer
by substitution. Check the printer before retrying an interrupted job.
Zoom only changes the screen. No automatic retry, payment, stock movement,
drawer pulse, preference write or customer delivery belongs to this action.

The existing desktop printer bridge owns submission and local receipt logs.
Output, device profiles and PDF files remain local. Do not sync or replay
them on another till. No new shared collection or sale fields. The fixture
uses real Electron preload calls to isolated test queues and generates an
A4 document using Chromium. It does not exercise physical delivery, the OS
file picker, or a packaged installation. Run the Windows spooler, document
settings, receipt layout, browser asset and desktop PDF suites as well.

Verify with authenticated.cjs modes --keyboard, --compact, --electron
--retry, --wallet-debt-balance-split-touch-ar and --discount-cap.
Deploy the matching review API first. Older clients ignore its capability.
Without that capability the optional preview stays hidden.

## Take payment on an issued retail receipt

From a clear New Sale, use Take payment to look up the full receipt number.
The original till must have the customer debit and, for a register sale, the
same open drawer. Both sales read and write access are required. The current
review supports two-decimal branches and eligible retail receipts. The
amount starts at the unpaid balance. Enter only the amount received now.
Other payment methods records payments already taken when the branch has
enabled them. It never starts a terminal transaction. Check the cash portion
and the remaining balance, then confirm once.

A ₹40 bill with ₹12 paid has ₹28 outstanding. Enter ₹10.10 and allocate
₹6.25 to Card. This records ₹3.85 more cash and leaves ₹17.90. Another
₹7.89 cash leaves ₹10.01. Paying that remainder closes the same bill with
₹33.75 cash and ₹6.25 card. No additional stock movement should appear.

The API must support the partial review before the amount field appears.
The receipt revision binds the sale, debit, drawer entry and device. A
partial confirmation uses the amount received as the journal total and a
distinct revision so an earlier API cannot interpret it as full settlement.
Keep the updated API through a UI rollback until pending entries have been
reconciled. For a missing confirmation, check the same payment or reload
into Classic recovery. Never collect again to repair a ledger or drawer.

Each confirmed intermediate payment appends one balance_installments entry
to the original sale, with its amount, remaining balance, methods, timestamp
and opaque request and receipt references. Missing history means no recorded
installments. Final collection retains balance_collection_id. Retrying an
older receipt cannot restore an earlier debit. Neither field triggers a
payment when received through sync. The existing branch sales lane carries
the receipt and the cashregister lane carries the updated drawer. Keep
transaction rows and the pending order journal at the issuing installation.
No new Gateway or agent lane is required.

Use the authenticated harness with --wallet-debt-balance-split-part,
--wallet-debt-balance-split-part-touch, --wallet-debt-balance-split-part-retry
and --wallet-debt-balance-split-part-reload. For desktop add --electron.
The isolated sync integration checks receipt history and outstanding totals
before and after reconnect, repeated pulls and final settlement.

## Sales Team at checkout

The current branch must explicitly enable Sales Team. Existing Manage → Sales
Team links and permissions stay in Classic. Modern places Seller below Customer
in the cart. Type a short code there, select a person or scan a PNSELL1 badge
in item search. The shared picker queries the authorized branch directory.
No roster, incentive or access configuration is copied into the cart.

The reviewed seller travels with the sale or hold command and the existing
order journal. The sale API resolves it again. After success the next cart
uses the branch default. Held review shows the saved name and verifies that
the code still belongs to the same active person at settlement. If the rule
now requires a seller, correct an unassigned hold in Classic. Later balance
collections preserve the original seller even after deactivation.

Ship the API and the matching web assets together. Sales Team uses the
existing settings and sales sync lanes documented in docs/SALES_TEAM.md.
Never replay a payment or replicate a local journal to assign credit.
Return to Classic after pending confirmations are resolved. Use the isolated
sales-team.cjs browser test and authenticated.cjs with --hold-settle-edit-seller,
--wallet-debt-balance-split-seller-touch or --wallet-debt-balance-split-seller-retry.

### Automatic receipt compatibility

Modern reads the branch receipt opt-in at checkout startup. Existing customer
lookup and immediate creation retain a selected number only for that opt-in.
Deferred creation still uses the customer fields configured for checkout.
The sale service remains responsible for first-commit eligibility. Before PDF
generation the API verifies the paid sale, live branch policy, customer access
and current number. It also checks for another active customer using the same
international number in this tenant, including legacy punctuation. This runs
outside the payment response. A nonunique license and phone index is built
on first use per database. A failed index build falls back to the same query.
The query bounds the first possible separator without changing stored phone
numbers. Shops with many identically formatted legacy prefixes may still
scan many keys. Manual PDF preview is independent.

Run node --test api/tests/unit/services/receipt-contact.integration.cjs with
POSNIC_CONTACT_BENCH=1 for a local 100,000-contact comparison of the previous
query and current implementation. It measures the first call separately,
then 20 warm reads. The dataset uses 10% spaced international numbers.
Indexes are local database infrastructure. No sync field, backfill or new
Gateway or agent lane is required. Existing sync updates and tombstones are
checked at read time. Never queue contact scans or sends for other tills.

Use the paired API first. Existing customers and sales carry the number via
their existing sync lanes. There is no new replicated command. Never replay
messages on sync, receipt reprint, layout change or saved-answer recovery.
An interrupted send has no automatic retry here. Check message history before
manual follow-up. Reconcile any pending sale before returning to Classic.

For an isolated verification set POSNIC_TEST_RECEIPT to on, off, disabled,
shared or duplicate when running modern/tests/authenticated.cjs --keyboard.
Use on with --electron --retry or --customer-touch for recovery and entry.
The fixture replaces messaging settings and transmission with local test
functions before enabling the synthetic shop. It captures PDF bytes in memory.
No live provider, link publication or physical delivery is tested.

### Manual WhatsApp receipt

Open a saved sale's Receipt preview, then WhatsApp Receipt. Classic keeps its
receipt action. This is an action within the reviewed sale, with no global
send command or new setting. The Modern offer requires branch whatsapp_receipt,
messaging enabled, an enabled sender, sales read/write, receipt reprinting and
the explicit send_whatsapp grant or existing installation owner authority.
Automatic receipts remain a separate preference. Enter an international number
and review the message, including any edits after expanding a template.
A linked phone uses the invoice PDF attachment. Cloud and connector senders
require a shareable invoice link. Preview paper size does not change that PDF.
The server rechecks scope, shift, snapshot and delivery mode before preparation.
A changed receipt needs a fresh review. A lost reply never triggers a resend.
Check the dispatching server's message history before any manual follow-up.

Use the paired API before the web assets. Old API responses omit the action.
Returning to Classic discards the ephemeral draft. No DB migration. Existing
sales and branch flags keep their sync lanes. Templates are read from the
connected API. Sender secrets, message history and connector commands stay
with that authority. No new queued work on a second till or on reconnect.
Live provider delivery and independent offline template availability remain
unverified. Run authenticated.cjs with POSNIC_TEST_SHARE set to on, off,
restricted, changed, queued or lost. These isolated runs use local PDFs and a
test sender only. Do not combine this mode with POSNIC_TEST_RECEIPT.

### Returns from the sale confirmation

After a confirmed cash payment, **Return items** opens the saved receipt in
the active branch. Choose quantities, review the amount, then record the
refund. The server checks the receipt again under the existing return lock.
A cashier without direct refund permission must request manager approval.
A lost response offers a history check. Checking history never submits
another refund. Review unresolved inventory or register markers separately.

Classic Sales history retains the existing return route. All search phrases
“return items”, “return sale”, “record card refund” and “cash refund” take permitted users to Sales
history to choose the original bill. The contextual Modern action has no
standalone URL. From an empty Modern cart choose **Returns** and enter the
full receipt number, with or without #. A missing or ambiguous match stays
in lookup. Only a unique receipt in the active branch can open review.
For a split or unpaid receipt the dialog can show recorded payment amounts
and the balance due. It reconciles them with the sale total before display.
Unknown methods are grouped under Other payment methods. References and
account details stay out of this view. A receipt with a different currency
or precision must be checked in Sales history. Review never collects money,
updates a ledger or initiates a provider reversal. Electronic refunds and
complex tender settlement still need further work.

For a new, fully paid manual Card or Cash and Card sale, **Return items** can record
a refund already completed separately. Check the amount against the terminal
before confirming. If the response is lost, check history and the terminal
before taking any further action. The app never sends a provider instruction.
Manager approval controls the POS record only. The server requires enabled
manual Card support, its original sale marker and an unchanged quote.
Legacy card labels, corrected sales and other combinations do not qualify.

The original sale retains manual_card_amount and the returned lines and
refund history retain manual_refund_method for card movements. A card-only
refund reduces only Card on the register. On a mixed
receipt the cashier selects how much to return as cash within the original
tender balances. If exactly one allocation is possible, review shows it
directly. Verify the card portion separately before recording. Back retains
the cash choice and resets verification. Each mixed refund stores refund_allocation
on both the return and its transaction. Later shifts post negative tender
movements to the current drawer and leave earlier shifts unchanged.
The original payment split stays on the sale. A card receipt without a manual
marker remains read-only. A register review flag requires reconciliation.
Run --hold-shift-split or --electron --hold-shift-split-touch to exercise
the complete two-refund sequence. Set POSNIC_TEST_RETURN to manager for
declined approval and retry, or lost for interrupted confirmation.

Existing branch sales, cashregister, stocklogs and items sync
carries the result. Classic rollback keeps those facts. Do not replay a
terminal transaction on another till. Run authenticated.cjs with
--hold-shift-split-card for the browser or add --electron for touch.

### Wallet returns

From **Return items** or **Returns**, open a paid Wallet or Cash and Wallet
receipt on its issuing API. All search includes “wallet refund” under Sales
history with its existing access checks. Customer read permission, the
original debit, the customer's current balance and matching local ledger
are required alongside the existing sale and refund permissions. A change
since review requires a new quote. The cashier sees the amount going back
to each method. Card plus Wallet, unpaid receipts, corrections and missing
issuer records remain read-only. There is no automatic credit on lookup.

Check wallet again reads the receipt and issuing ledger only. A pending
wallet transaction prevents another refund. An abandoned checkout review
can be replaced after its two-minute deadline only if it still carries
the original review token and request and has no sale, return or start
marker. The next confirmed operation acquires it atomically. Opening or
refreshing the screen leaves the old review untouched. Test with
POSNIC_TEST_RETURN=expired and --wallet-full or --electron --wallet-touch.

The issuer reserves the customer in wallet_checkouts. Each confirmed
return uses its return ID as the local transaction ID. A balance change
during the credit leaves the new balance untouched and flags the return
for reconciliation. If interrupted, check the receipt, return ID, ledger,
customer balance, stock and drawer on the issuing API. Retain the claim
until reconciled. Do not submit a second credit, delete the journal or
replay the movement on a replica. Switching back to Classic keeps the
receipt and ledger. Resolve pending claims before rolling back the API.

The existing branch sales, customers, cashregister, items and stocklogs
lanes carry the resulting facts. A till with a synced balance but without
the original debit cannot issue a return. The issuer owns transaction
and wallet_checkouts locally. No Gateway or agent change is required.
Use authenticated.cjs --wallet-full with POSNIC_TEST_RETURN=changed,
--wallet-part with replica, or --electron --wallet-touch with lost.

### Review payment and paid-bill corrections

Classic Sale Details shows the payment correction history and paid-bill
edits. In Modern open a saved receipt and expand Payment correction history
(or Audit history when it includes paid-bill changes). The newest entry is
first. The operator, branch time with zone, reason and recorded amounts
are for staff. The printable receipt keeps the final split. Sales History
is searchable by payment correction history with sales read, sales write
and receipt permissions. Search alone never changes the record.

The receipt endpoint uses its authorized snapshot and projects completed
entries only. Reading this panel never calls the recovery service, changes
the drawer, creates a correction or sends a print job. Missing currency is
marked with an asterisk. Missing or invalid time zones use UTC. Older
records without correction entries have no panel. Quantity corrections
and retained activity logs are separate workflows.

For a paid retail receipt on the current open register, choose Correct
payment, enter the amounts already received, select a reason, review the
split and confirm. This changes the receipt and drawer breakdown only.
It cannot collect, refund or reconcile a provider transaction. Sales read,
write and reprint access, the existing payment correction opt-in and
enabled manual split methods are required. Linked or returned bills and
inconsistent drawers need separate review. After a connection failure,
retry the same correction before starting another.

If the screen has restarted, open Receipts on the original register as the
same cashier. On a narrow screen open View cart first. If an unfinished
payment correction is blocking the current drawer, Receipts offers the
next eligible receipt by number. Choose Review correction to open that
receipt, then check the proposed split. You can also find a receipt by
number or browse history. Ctrl+K phrases such as "pending receipt
correction" use the existing Sales History destination.

The shortcut checks the current shift only while Receipts is open.
Loading the hint cannot acquire or clear a lock. The API checks the
device, license, branch, open shift, user, sales read and write, and
receipt reprint permission. It looks up only linked register sale IDs
in batches, and returns no cashier names, amounts, job tokens or reasons.
A missing or mismatched journal prompts a check on the original till.
Closing the receipt refreshes the hint. A second interrupted correction
can then be reviewed separately. The recorded and proposed split
are read-only. Cancel leaves recovery pending. Finish completes the
original change without printing or collecting again. A busy job shows
a retry time. Check the register if its entry differs from the sale.
Pending details cannot be printed or shared in Modern.

The issuing database keeps a per-license marker in
`payment_correction_origins` outside sync. Both Classic and Modern verify
it before resuming drawer or stock changes. This distinguishes separate
installations, including a remote copy of the unfinished sale. It cannot
distinguish a full database clone that includes the local marker. Never
operate two copies of an installation as independent tills. Before
upgrading, reconcile pending jobs on their original database. Legacy
jobs without proof require manual reconciliation. Do not manufacture a
marker, clear a lock or rerun a payment. Deploy compatible Gateway and
agent guards before using this API with sync. Keep the recovery checks
in place when switching back to Classic.

Use CHECK_SPLIT_CORRECTION=drawer for the drawer shortcut, including
a lock without proof of ownership. Set CHECK_DRAWER_PERMISSIONS=1 to
exercise live permission changes during that test. POSNIC_TEST_HOLD_LANG=ta
or ar exercises translated instructions and amounts in an isolated shop.
Use CHECK_SPLIT_CORRECTION=restart for an interrupted write and renderer
reload. Run authenticated.cjs with CHECK_SPLIT_CORRECTION=1 and --hold-paid-edit
for keyboard coverage. Use CHECK_SPLIT_CORRECTION=lost with --electron
--hold-paid-edit-touch for a lost acknowledgement and retry.

Run authenticated.cjs with CHECK_RECEIPT_AUDIT=1 and --hold-paid-edit
or --electron --hold-paid-edit-touch for a cash bill corrected and
replayed using the Classic API. Check payment allocation, one drawer row,
unchanged stock, private note exclusion, Escape, narrow RTL and themes.
The existing branch sales lane carries the stored history. The two-till
fixture checks a historical correction after an enabled method is removed.
This does not verify replication of work in progress or authorize recovery
on a replica.

### Correct retail quantities

In Modern, open a saved receipt from the sale confirmation or **Cart >
Receipts > Browse receipts**. Choose **Correct quantities** for an eligible
direct cash bill in the active branch and original shift. Enter changed
quantities, review the server total, verify the cash difference and explicitly
confirm. Review and Cancel leave the original bill untouched. After a lost
reply, close the warning and reconcile the refreshed bill and drawer before
handling any more cash. There is no automatic refund, payment or print.
Search for “correct quantities”, “correct paid bill” or “change receipt
quantity” with sales read, write and receipt access to open Sales History.
Search cannot choose or change a bill.

The editor submits quantities and review references. The API reconstructs
the saved lines and buyer and compares the exact snapshot at save. Keep
customer, seller, cashier, date and receipt identifiers. Use the existing
sale process for calculation, inventory, change log and register projection.
For eligible discounted bills, retain the original line rates, order discount
and reason. Reducing quantity may push a fixed discount above the cashier's
limit. Review the revised percentage and obtain manager approval before
confirming the cash adjustment. Changing quantity requires a new review.
In Classic, canceling approval keeps the current edit open. Saving returns
to Sales History. Neither flow should register an unchanged walk-in as a buyer.

Use --hold-paid-discount, --hold-paid-discount-touch, --hold-paid-discount-line,
--hold-paid-discount-percent and --hold-paid-discount-switch for regression.
The activity feed uses the existing activitylogs lane with its branch field.
Update Gateway and the separately delivered agent together before relying
on outlet-specific activity sync. Reconcile previously cached activity and
checkpoints separately. Never replicate manager credentials or replay cash.
Split tenders, adjusted prices, linked balances, loyalty entries, returns and
restaurant orders need their own review paths. Install matching
API and web assets. Earlier APIs omit the edit offer. Run authenticated.cjs
with --hold-paid-edit, --hold-paid-edit-touch and --hold-paid-edit-lost.

For full retail editing,
open **Classic > Sales History > Edit** with sales write access. On a
loaded paid Add or Edit bill F2 focuses item search and F9 opens the visible
Pay control. These follow the existing till mappings. F4 and Clear stay
unavailable as shortcuts. Review the original recorded total and signed
difference before Update. Verify the actual payment separately. Use the
return workflow for a real refund.

Classic sends the original revision and total when available. The API
checks them before repricing and compares the original revision, amount
and change history again at save. It groups quantity changes in base units
and reserves increases before saving when negative stock is disabled.
A rejected save releases those reservations on definite failure. Explicit
tracking conflicts leave the bill unchanged. A stale request needs a fresh
review. Legacy clients lack the first check. Captain corrections, balance
collections and returns have their own paths.

No new business fields or sync lanes. Deploy compatible API support on
every writer before relying on these checks. Existing sale, item and
register snapshots replicate independently. Never apply change history
as a second stock or payment command. A lost acknowledgement or interrupted
post-save stock or register update needs reconciliation. No guarantee of
atomicity between disconnected writers. Keep server protections on layout
rollback. Run authenticated.cjs with --hold-paid-short-classic and
--hold-paid-tracking-classic on web and Electron.

### Payment receipts and finding a previous bill

After **Take payment**, use **Receipt preview** to review the updated
bill. It shows all payments to date and the current balance. Collection
does not trigger a second print, drawer pulse, stock change or new sale.
After reload, use **Cart > Receipts** and enter or scan the complete
number, optionally starting with #. Escape or Cancel abandons the lookup.
The receipt is previewed first. Print, PDF and sharing stay explicit.
If the full number is unknown, choose **Browse receipts**. A partial
number from the previous dialog carries over. Combine the receipt number,
customer name and sale date, then choose Search. Clear filters returns
to the newest sales. Escape from a selected receipt restores the focused
row. If a synced correction changed the bill between listing and opening,
closing the preview refreshes that page and its paid totals using the current
filters. Search again to fetch changes that arrived after the preview opened.
A disconnected till reads the last local copy. Another shift cannot use this
receipt to correct the first till's cash payment.

For a two-till regression, set POSNIC_GATEWAY_ROOT to a separate authorized
Gateway checkout with its agent and Gateway dependencies installed locally.
Run `node frontend/modern/tests/authenticated.cjs --hold-paid-discount-sync`
with the local assets built. It starts Chrome and hidden Electron with two
disposable databases, pauses the sales transfer, then pulls and replays the
correction through a loopback Gateway. It never starts an installed agent.

Set CHECK_HISTORICAL_SYNC=wall and run the same fixture with TZ=UTC
to submit the Classic minute format for a Kathmandu branch. The test injects
the date at the transport boundary. This does not test a Modern date editor.
CHECK_HISTORICAL_SYNC=1 instead exercises an explicit offset. Both runs
advance the sales and stocklogs checkpoints before the historical write,
verify the initial receipt, correct it, reconnect and replay both pulls.

The agent orders branch sales and stocklogs by updated_date and ID. New
receipts and stock movements use write time for that checkpoint. The business
date still belongs to the transaction. Report filters use the sale date first,
with legacy timestamps only when that date is absent. Deploy matching POS API
and report changes together across writers and readers. The existing Gateway
and agent lanes suffice. This change does not recover earlier missed records.
Reconcile by branch and stable ID before a separately reviewed repair. Never
replay a payment or stock command to recover a missing replica.

The cart and customer selection stay intact. All search maps “find
receipt”, “browse receipts”, “find receipt by customer”, “reprint receipt”
and “payment receipt” to Sales History with reprint access.

This is a read-only picker within New Sale. Classic Sales History remains
the full list and general editing destination. The picker uses the existing
sales list query with receipt_picker=true. It intersects outlet, session,
visibility and sale process before counting or paging. Ten records per
page are sorted by business date and ID in either direction. Dates use
the branch time zone, with the server default or UTC shown when needed.
The first count includes matching unpaid bills. Paid sales counts and
amounts use the existing filtered summary across all pages, grouped by
currency and precision. Use the saved bill currency first. If it is missing,
use the server pricing snapshots only when every line records the same
currency code and precision. Incomplete or conflicting lines keep the
unknown-currency asterisk. Never substitute the current branch currency
in history totals. The picker omits contact details, line items and notes. Opening
a row requests the current receipt by ID with the original access checks.
No new export, mutation, route or synced record is introduced.

Use a compatible API before enabling the browser assets. Older responses
without the receipt metadata fail closed. Exact lookup stays available.
Switching layouts discards these temporary filters. Run the authenticated
--wallet-debt-balance-split-part-touch and --wallet-debt-balance-split-part-retry
fixtures for filtered browsing, preview and focus restoration. Use
--discount-cap for the restricted operator.

The Modern checkout still requires the designated retail branch and
checkout access. Number lookup checks the same read and reprint rights
as direct receipt preview. It rejects ambiguous numbers and excludes
deleted bills, other branches and parked orders. Printing rechecks the
resolved ID and document. There is no new stored preference or sync lane.
The existing sales lane supplies the bill. An offline till can display
only its latest local copy until it reconnects.

Run authenticated.cjs --wallet-debt-balance-split-part or --electron
--wallet-debt-balance-split-part-touch for the end-to-end sequence.
--discount-cap checks denial by ID and number.

### Take payment from a saved receipt

The Classic Sales History payment path maps to Cart > Receipts > Browse
receipts > Take payment. Search terms include "collect receipt balance"
and "take payment from receipt". Direct Take payment still accepts a bill
number without browsing. Opening either path only requests a review.

The preview requires receipt access and collection permission. It checks
the original register, supported sale and outstanding balance before
offering payment. Review must resolve the same bill number and ID.
The server checks the ledger and drawer again before accepting a collection.
A recorded currency must match the branch and both must use two decimal
places. Older bills without a recorded code retain the branch convention.
Cancel to return to the preview. After confirmation the receipt reloads
and the filtered list refreshes on close. If a response is lost, use
Check same payment to reconcile the original command before continuing.

Use the existing branch sale, ledger and register sync paths. Payment
methods require a compatible Gateway and agent with the payment_method
batch lane. No new stored fields or replay of collection commands.
Install the API first. Older servers omit the preview action.

In an isolated authenticated fixture, set POSNIC_TEST_LINKED_PAYMENT=1
and run node frontend/modern/tests/authenticated.cjs with
--wallet-debt-balance-split-part-touch. For a lost confirmation use
POSNIC_TEST_LINKED_PAYMENT=lost with --electron --wallet-debt-balance-split-part.
These checks include stale ledger rejection, canceling an invalid amount,
reopening and reconciling the original bill.

### Exchange pricing and return credit

The Modern checkout adapter can request a read-only cash exchange review.
Pass the selected return ID, revision and lines alongside a separate New
Sale draft using refundClient.previewExchange. The server prices current
products and applies the existing return rules to the original receipt.
It compares the two amounts in branch minor units. The response identifies
the original bill, replacement total, credit, amount to collect or return,
approval requirement and review revision. A missing review on an older
server is an error. Discard the response on a branch or shift change.

### Linked cash, manual card and wallet exchanges

The internal modern/exchange-confirm API accepts a reviewed replacement
basket and the original selection on an open register. It requires sales
read and write access, discount approval when applicable and the same
refund permission or manager approval as a return. From an eligible paid
receipt, choose Return items, set the quantity and choose Exchange items.
Alternatively open Returns and enter the receipt number. The exchange
basket is separate from New Sale. Search by name or code, add replacements,
check quantities and any amount discount, then review the difference.
Cancel before confirmation to keep the original sale unchanged. The
classic Sales History search index includes exchange items and swap an item.

New Sale and exchanges share the selling unit picker and weight dialog.
The exchange tracks one line per product and unit, using the combined base
stock for all units of a product. Select a weight to correct it or remove
the line. Re-selecting a measured item edits the current weight. Pricing
uses the selected receipt and its original customer when present.
The existing sale unit snapshot and stock log carry the conversion through
the same branch sync lanes. No new stored fields or device preferences.

For the mixed-unit regression use POSNIC_TEST_EXCHANGE_UI=1 and
POSNIC_TEST_EXCHANGE_UNITS=1 with the collect scenario below. A box of
six and one loose piece use all seven available pieces. Correct 0.25 kg
to 0.5 kg before confirming. Check ₹402.50 less ₹36 credit and the three
recorded unit conversions. For the simulated desktop scale add
POSNIC_TEST_EXCHANGE_SCALE=1 with --electron --compact and manager card
approval. Let 0.305 kg expire, request a new reading and edit to 0.5 kg.

A registered buyer stays on the replacement. Check the name on the
exchange before confirming. A walk-in remains a walk-in. The API requires
customer read access for a registered buyer and checks the live record
in the original shop and branch. The server supplies the new receipt's
customer fields. Contact details stay out of the exchange request and
pending command. A change after pricing invalidates confirmation. A
missing or inaccessible customer cannot become a walk-in by retrying.

For receipts with a verified original award, Modern reviews the points
restored, deducted and earned on the replacement. Active referral or
cashback rules, linked adjustments or cashback, missing original earning
terms and coupons still need separate review. Switching layouts preserves
the recorded buyer. Keep compatible API and clients together. Existing branch sales
carry the customer ID and receipt snapshot. No contact or points command
is sent to another installation.

Run authenticated.cjs with POSNIC_TEST_EXCHANGE_CUSTOMER=1 and
--hold-shift-change or --electron --hold-shift-split-card to exercise
the account and rewards checks before the exchange.

On an explicitly enabled manual Card method, a paid card-only sale with
a matching manual_card_amount can be exchanged on the same tender. Record
only two completed external transactions, a refund for the full selected
credit and a payment for the full replacement price. Verify each amount,
even on a zero net difference. Do not enter a single net terminal movement
here. Posnic makes no provider call. Changing the basket clears both checks.
If recording is interrupted, check both terminal records before proceeding.
Backing out cannot reverse money already moved externally.

The original return retains manual_refund_method and the new sale uses
the existing manual tender writer. Both amounts reach the register's Card
tally. The cash float stays unchanged. The existing branch sales, register,
stock, stock log and audit paths remain authoritative. The terminal
acknowledgements and credit in the local submission journal support status
lookup only. Do not replay the command on a second device.

Run authenticated.cjs --hold-shift-split-card with POSNIC_TEST_CARD_EXCHANGE
set to collect, refund or even. Add --electron with POSNIC_TEST_RETURN=manager
for the approval and touch checks. POSNIC_TEST_EXCHANGE_LOST=1 exercises a
lost reply and the even scenario reloads before status lookup.

For a verified cash and manual card receipt, enter the refund cash within
the remaining original tender limits. Choose the replacement cash separately.
The remainder of each amount is card. Verify only positive terminal amounts.
An ₹80 return (₹15.25 cash) and ₹70 replacement (₹40 cash) mean collect
₹24.75 cash and verify a ₹64.75 card refund and ₹30 card payment. Check
both directions on recovery. Existing refund_allocation and multi_payment
travel with branch sales. Use compatible API and clients together and check
pending commands on the originating till before rollback. Run authenticated.cjs
with POSNIC_TEST_SPLIT_EXCHANGE=1 and --hold-shift-split for web or
--electron --hold-shift-split-touch for the simulated drawer.

For a Wallet or Cash and Wallet receipt, the original issuing database
must verify the ledger and the operator needs customer read access. Keep
the original customer on the replacement. Check the refund cash first.
Leave the wallet option clear to pay cash for the new item. Select it to
use up to the original wallet's available balance after the credit. This
includes any existing balance. Check both changes before confirming.
A ₹40 wallet refund with ₹20 already available can pay ₹60 toward a ₹70
item. Collect ₹10 cash. The wallet balance decreases by ₹20.

The server rechecks identity, amounts, register and balance. The issuer
hands the credit reservation directly to the replacement debit without
unlocking the account. A failed insert can leave a bound claim. Reconcile
the original return, replacement ID, both ledger movements and inventory
on the issuing API before proceeding. Never release a bound claim based
on elapsed time. Use the same status request on interrupted responses.
Both layouts require compatible assets and API for recovery. Keep the
issuer API when reverting the layout. Branch sales and customer records
sync as before. Wallet claims, ledger movements and exchange commands stay
local. Other tills can read linked receipts without repeating transactions.

Run authenticated.cjs with POSNIC_TEST_EXCHANGE_SETTLE=wallet and
--wallet-full, --wallet-part or --electron --wallet-touch. Set
POSNIC_TEST_WALLET_PAYMENT=cash for a cash replacement or less to spend
less than the credit. Use POSNIC_TEST_RETURN=manager and
POSNIC_TEST_EXCHANGE_LOST=1 to test a denied PIN and restart after commit.

Provider-controlled card payments, credit, referral, cashback, charge
and coupon exchanges require separate settlement decisions. An interrupted confirmation is
checked through modern/exchange-status. The original register can reopen
the pending review after a reload. Classic pending submissions also check
status without reissuing a command. Neither path stores approval tokens.
Verify any cash already handed over before acting on a recovered receipt.
After an Electron restart, the existing Modern preference can resume one
pending exchange on its original active drawer, with sales access and an
empty Classic register. Classic still blocks changing layouts for pending
payments, active writes, changed drafts and ambiguous submissions.
For the restart regression run the interrupted exchange with
POSNIC_TEST_EXCHANGE_RELOAD=1, POSNIC_TEST_EXCHANGE_RESTART=1,
POSNIC_TEST_EXCHANGE_UI=1 and --electron --keyboard. This restarts the
client against the same isolated local API.

Open either saved bill in Receipts to see Original receipt or Replacement
receipt. The existing reprint check and current outlet filter apply to
both reads. Only show a number and link when the sale and matching return
agree on IDs, completion markers and the cash difference. Recheck the
reverse link on entry. When a sync batch is incomplete, do not infer a
match from a printed number. Retry after the other bill arrives. Closing
the preview returns to the original filtered page. No link controls are
added to the printed or shared document.

Saved bills use the shared receipt designer in Modern and Classic. Keep
the unit from each saved selling line, including returned items. On rolls
without a separate unit column, distinguish different selling units below
the product name in fixed columns, or beside the count in compact mode.
Where the layout asks for a total quantity, group by the recorded unit.
Do not convert using today's catalogue or add a box to a weight. Historical
lines with no unit stay separate from named groups. The number of lines,
prices, tax and payment totals are unchanged. The mixed-unit authenticated
test checks 58, 80 and 112 mm plus A4 and the web fixture also switches to
Classic for reprint using simulated output targets.

The normal sale writer checks live prices and reserves replacement stock.
Before inserting the sale it uses the refund writer to restore only the
selected original units. The return and sale point to each other. A ₹36
return and ₹60 replacement move the drawer by ₹24. Keep both documents
and their original values. Direct quantity edits cannot detach an exchange.

Use a fresh idempotencyKey for a new decision and the identical request for
recovery. Only the originating API owns sale_exchange_commands. It keeps
request identity and outcome locally without approval credentials. A lost
acknowledgement can be checked against both receipt links and completion
markers. An incomplete pair requires review of the receipts, stock and
drawer before further action. There is no automatic reversal or retry of
a partially written exchange. Never create a standalone sale to recover it.

The existing branch sales lane carries items_return[].returnArray.exchange
and exchange_origin. Stock, stock logs and cash register rows retain their
existing lanes. Replicas receive records independently and must never retry
a command when a linked receipt is missing. Install the API before exposing
the action. Keep the API checks on layout rollback. Separate offline writers
cannot arbitrate concurrent refunds on independent databases.

For isolated authenticated checks set POSNIC_TEST_EXCHANGE_REVIEW=1,
POSNIC_TEST_RECEIPT_RETURN=1 and POSNIC_TEST_EXCHANGE_LOST=1. Set
POSNIC_TEST_EXCHANGE_SETTLE to collect or refund with POSNIC_TEST_RETURN=shift
or even with POSNIC_TEST_RETURN=manager. Use --keyboard for the web runner
and --electron --compact for the offscreen desktop runner. The test uses
the existing return screen to select the item and then calls the API.

### Return from receipt

From Cart > Receipts > Browse receipts, use the customer, number or date
filters to select a sale. **Return items** in the preview opens the existing
return review by sale ID. It requires receipt access as well as return
review access. **Correct quantities** is for correcting the original bill.
Returns record a separate refund against that bill. Review the quantity,
tender and manager decision before confirming. Canceling leaves the preview
open. After a submission, closing the return review reloads the receipt.
Closing the receipt updates the filtered list and the paid total. If the
confirmation was lost, check the recorded refund and tender before acting.
A receipt opened from inside the return dialog cannot start another return.

All search maps “return from receipt” and “refund from receipt” to Sales
History with sales read, write and receipt permission. It never submits a
return. The existing direct Returns lookup and Classic routes remain.
The shared writer checks the branch, tender, bill state and pricing again
when saving the refund. A concurrent change requires a fresh review even
when the other writer did not change the timestamp. This protection covers
tills using the same authoritative database. Independent offline databases
cannot coordinate through the local lock. Preserve the API guard on Classic
rollback. The branch sale and stock sync paths carry the recorded outcome.
Keep replacement items out of the refund payload. The server validates
retained quantities against the original receipt. Exercise these checks
with node --test api/tests/business-return.integration.cjs.

The same return endpoint, approval, inventory, register and sync rules apply.
No new stored fields or payment commands. For local tests set
`POSNIC_TEST_RECEIPT_RETURN=1` alongside `POSNIC_TEST_RETURN=manager` for
`authenticated.cjs --keyboard`, `card` for `--electron --compact`, or `lost`
for `--electron --keyboard`.

### Reprints after returns

After a return, open **Returns** by receipt number and choose **Receipt
preview** in the refund history. The previous sale confirmation also
opens the saved receipt. All search includes “reprint returned sale” on
Sales history. The original sale, individual returns, recorded tender
allocations and total after returns appear together. A return marked for
review stays visibly flagged. Reprints require the existing sale read
and reprint permissions. Printing rechecks the current document. Modern
sharing stays unavailable for these receipts.

The first return records return_receipt_origin on the same sales document
as the return. It retains original items and pricing inputs, limited to
512 KiB and skipped on documents already 14 MiB or larger. The existing
branch sales lane transports this information. No new job or payment
runs on other tills. The live remaining lines stay separate for further
returns. Older or inconsistent records without a usable original remain
available for history review. Modern reprint and the invoice PDF service
decline to generate an inconsistent copy. Switching layouts preserves
the stored facts. Older software may only display the remaining items.

Run authenticated.cjs with POSNIC_TEST_RETURN=modern and --keyboard or
--electron --compact. The fixture compares both returns on 58 mm, 80 mm
and A4, checks the browser print dialog or Electron PDF submission, and
generates server PDFs from the same isolated sale.

### Register effects

Cash refunds reduce both net sales and cash in the verified open drawer.
A refund from a different shift adds a negative movement linked to its
receipt and refund. It leaves the previous session unchanged and does not
count as a new sale. Deploy compatible register readers everywhere before
enabling those writes. An older reader may ignore a negative movement.
Keep compatible readers during rollback. Reconcile any flagged drawer
against the saved return before closing it.

Use the matched API and assets. The Modern action depends on the review
capability in the session. Reverting layout keeps the same saved returns.
No added sync lane. The original installation writes the sale, stock movement
and register through the shared writer. Other authorized tills receive these
facts through existing lanes. Never replicate approval credentials or replay
the refund on reconnect. Simultaneous offline returns remain unverified.

Run authenticated.cjs with POSNIC_TEST_RETURN set to modern, manager, card,
lost, reload, restart, shift, previous or classic in isolated local fixtures.
Use --keyboard for Chrome and --electron --compact for the touch viewport.
Manager and card scenarios first simulate a declined response, then use a
local fixture manager.

For restart, use --electron --keyboard. The test closes the Electron host
after a lost refund confirmation and launches a second process with the
same temporary profile. Reopen New Sale, choose Modern checkout and use
Returns to check the saved receipt before deciding whether any action is
needed. The synthetic local API stays running. This covers a desktop client
restart only. It does not simulate a database crash or a power cut.

## Cart quotations in the isolated Modern review

Classic Save Quote maps to Cart > Save quotation. The action saves the current
priced cart once, then shows the number, lines and total. Escape returns to
product search. The standalone New quotation editor remains available in Classic.
All search opens that editor without submitting the form. Return to Classic
with an empty cart to edit, share, print or convert an existing quote.

The API requires an explicit quotes_enable flag, a two-decimal shop, sales
read and write access and the same branch and register as pricing. The save
endpoint repeats authorized sale preview and compares the reviewed document
revision before using QuoteRepository. The quote has the existing open status,
branch defaults and seven-day validity. A cart with an unrepresentable unit,
a deferred customer, a taxed charge, a manager override, points, a tip or a
coupon stays intact. No promotion redemption, hold, stock movement, drawer,
invoice, print or sale-journal action runs when saving a quotation.

A scoped request ID and pricing revision identify one document. Only those
opaque values go into the tab's session storage. On lost acknowledgement,
Retry uses the identical attempt. A reload checks for that document without
resubmitting the cart. This does not restore an unsaved cart after tab closure.
Closing the tab loses the recovery marker. Check Quotes before starting over.
Rollback uses the existing Classic preference. Keep the matching API available
until pending confirmations have been checked.

The existing quotes collection stays on the originating installation.
Cross-till visibility, conflict resolution, removal and offline conversion
require further work. Do not
replicate issue or payment commands. The shared service integration remains
open. This is an isolated review workflow only.

### Document numbers on a single installation

Classic and Modern use the same quote and invoice repositories. Each reserves
its numbers in the existing local counters collection, keyed by kind, outlet
and license. The first reservation reads prior numbers. Changing the invoice
prefix continues the sequence. If a restore leaves an occupied number ahead
of the counter, the allocator checks that candidate and advances past the
existing range. Prior duplicates stay intact. Use the document ID for links.
Deleting a draft or abandoning a reservation can leave a gap.

Keep counters with their local database in backups. Do not sync counters or
replay a save, issue or payment on another installation. Upgrade all writers
on the same database together. Older allocation code cannot coordinate
concurrent writers. Switching back to Classic on the updated API keeps the
same allocator. No Gateway or agent changes apply to these local sequences.
Independent tills can still use the same visible number. A shared document
workflow needs a separate decision about numbering before rollout.

### Find an existing quotation

Classic Quotes maps to Cart > Quotes in Modern checkout. Header search in
Classic opens the quote list for “saved quotes” and the existing entry form
for “save quotation”. “Convert quote to invoice” opens the list for authorized
writers. Search never submits a document. Find a number or buyer,
filter by status and local creation date, and sort by date, amount or validity.
Search runs before paging through the shared quotation list adapter. Arrow
keys move between results and the search field. Enter reads the selected ID,
Escape returns to the same result or closes the list, and F1 shows KeyTips.

Use the selected record ID even when the printed numbers match. The details
show the saved amounts without recalculating a historical offer. Staff without
customer read permission can search by quote number only. The API checks the
cashier, quotation setting, active register and outlet on every request and
omits buyer names from their response. No bank settings, contact details,
costs or signing links are part of the read model. Hidden samples remain
excluded from number search and direct reads. When both modules are enabled, open a
quote and review its validity, prices and total before selecting Create draft
invoice. Use Classic for editing, issuing, exporting or recording payment.

Only the quote ID and reviewed revision are submitted with the register.
The shared Classic conversion uses stored prices. Retries on one database
recover an untouched draft from the same snapshot. A changed quote or draft
requires review. Reload after a timeout reads the link without resubmitting.
There is no new collection or sync channel. Independent databases still need
conflict handling before cross-till use. Switching to Classic retains all
saved quotes and invoices.

The list indexes now include a stable ID tie-breaker for equal dates or
amounts. Existing indexes and records are retained. This read path uses the
same local database and does not replicate quote records. Remote visibility,
independent till numbering, edits and reconnection remain separate work.

### Review an invoice from its quote

Classic Quotes > More > Open invoice maps to Cart > Quotes > Linked invoice.
Header search for “view linked invoice” opens Quotes when both lists are
available. Modern requests the current invoice from the stored quote link,
checks the reverse reference and keeps the original quote separate. Escape
returns to the quote, then to the selected row. A missing link needs review.
A draft has no amount due. Issued amounts reflect the last saved invoice
snapshot. Use Classic for payments and refresh from sale.

Classic keeps permanent deletion for standalone drafts. Use More > Cancel
invoice for linked drafts. Cancellation retains the reason and the reference
on both documents. It does not reopen the quote. Older broken references
need reconciliation. These operations use the existing local records only.
No new sync channel, cross-installation conflict resolution or repair job is
included. Concurrent issuance before the first sale has been mirrored still
requires verification.

### Interrupted invoice issue

Classic Invoices > Issue invoice takes a conditional reservation on a
draft before building the sale. The invoice's local issue_pending value
is the proposed MongoDB sale ID. The core sale service accepts that ID
only from the internal booking callback. A competing issue, edit,
deletion or cancellation cannot change a reserved draft. The customer's
existing checkout queue and credit limit apply on this worker. Earlier
validation refusals release their reservation.

If the sale was saved before the invoice refreshed, reopen the invoice
and choose Check sale status. This only looks for a saved sale in the
same shop and branch. A single matching sale restores the link and
clears the reservation without repeating item, stock or payment writes.
A quote still links to its invoice after the sale converts the quote.
Check sale status also works for a reservation left by an interrupted
request. If there is no matching sale or there are conflicting records,
keep the reservation and reconcile locally. Do not repeat payment or
clear a pending ID based on elapsed time. There is no automated repair
of incomplete stock or customer postings.

The issue reservation is a local execution guard. Do not replicate or
replay it on other installations. No change to Gateway, agent or sync
lanes. Sale and transaction records use existing paths. Separate invoice
delivery, cross-worker credit coordination and payment interruption
recovery still need verification. Keep the shared API guard in place
on Classic rollback. A server rollback requires review of pending
reservations before accepting new issues.

### Find an invoice during checkout

Classic Invoices maps to Cart > Invoices. Header search for “saved invoices”,
“find invoice”, “overdue invoices” and “outstanding invoices” opens the
invoice list. Quotes remains an independent setting. As with saved quotes,
the review checkout requires the active cashier, branch, shift and
two-decimal currency. The list also checks invoice enablement and sales
read access. Without customer read permission only invoice numbers can be
searched and no buyer name is sent to the browser.

Use Owed and Overdue to toggle a filter. Counts and outstanding balances
cover all matching rows before pagination. A draft, pending issue or
cancellation is never a receivable. Date filters use local creation days.
Sort by creation, due date, total or outstanding balance. Escape returns
from an invoice to the selected row and from the list to the active cart.
The displayed balance comes from the local invoice snapshot. Use Classic
for refreshing from the sale or editing.
The new read path has no writes to business records, new sync channel or
export. The creation-date index includes a stable ID tie-breaker. Existing
indexes are retained. Other tills need separate delivery verification.

### Interrupted invoice collection

In Classic, reopen the invoice and use Check payment status. Never collect
the same money again while confirmation is pending. This resumes the original
manual receipt with its original amount, reference and operator. A conflicting
sale or ledger requires reconciliation on the originating installation.
Modern flags the invoice, excludes uncertain amounts from owed and overdue
totals and offers the same recovery for authorized cashiers. Ctrl+K accepts
check invoice payment and record invoice payment. Search only opens the list.

### Record a payment against an issued invoice

Open Cart > Invoices, select an issued invoice with a balance and choose
Record payment. Enter the amount already received, select a method and
optionally add a reference. Review the balance after payment. Back to editing
keeps the values. Escape returns to the list without submitting. Confirm only
once the money is received. The six labels match Classic manual receipts.
They do not initiate a transfer, process a card, open a drawer or start a
new sale. Issue a draft before recording payment. The linked quote view
stays read-only.

The Modern endpoint rechecks active scope, permissions, invoice visibility
and the reviewed amount before calling the same local receipt service as
Classic. A lost response offers Check payment status with the same request
ID and no new amount. A pending receipt can also be resumed from the invoice
after reopening it. Keep the originating server and its recovery data
available across layout changes. No new sync lanes. The documented independent
till limitations above still apply.

For fixture verification run frontend/modern/tests/authenticated.cjs with
--invoices, --invoices-limited and --electron --invoices-touch separately.

The issuing installation reserves one local receipt on the branch invoice.
The sale carries an opaque last receipt ID on its existing sales lane.
Transaction rows and the pending operation stay local. Never replay a tender
on another till. Legacy requests without a stable request ID cannot reliably
identify a repeated submission after a lost reply. Keep this API available
when switching layouts and resolve pending receipts before server rollback.
Independent offline writers, Gateway delivery of invoice history and conflict
resolution across tills still require separate verification.

Run node --test api/tests/invoice-payment.integration.cjs and run
frontend/modern/tests/authenticated.cjs with --document-payment-classic,
with and without --electron, against the disposable fixture.

### Issue a draft invoice during checkout

Cart > Invoices > draft > Issue invoice opens a separate confirmation.
Cancel returns to the draft. Search All for issue invoice to open the
list. The quote link remains a read-only view. Only an authorized cashier
on the review branch can confirm. Modern sends the reviewed timestamp
and total. Stock and credit checks use the shared sale engine. Customer
lookup now checks the license, deletion flag and existing branch sharing
rules before preparing any instant items, including in Classic.

If pricing or rounding produces a different total, review the source
invoice in Classic. If credit is refused, review the customer account.
These refusals leave the draft available and allocate no sale number.
A confirmed booking creates an unpaid sale and updates tracked stock
once. Check sale status only looks for the reserved sale and refreshes
the local invoice. Neither that check nor reopening the invoice creates
another sale. A pending claim without a matching sale needs reconciliation
on the issuing installation. Keep the same API on layout rollback.

Existing sales and stock lanes remain authoritative for their records.
Bill numbering, reservations and recovery stay on the originating server.
Independent offline writers and delivery of invoice history across tills
remain unverified. No new sync collection or replay of a booking elsewhere.
Run frontend/modern/tests/authenticated.cjs with --invoices-issue and
--electron --invoices-issue-touch against the disposable shop. The Classic
regression is --document-issue-classic in each client.

### Transfer a priced cart into a draft invoice

Classic Save as invoice maps to Cart > Save invoice. The active profile
supplies Alt+I for invoice review and Alt+S for Save quotation by default.
Search All for save invoice, save as invoice or create draft invoice to
open the existing New invoice editor. Selecting a search result never
submits the cart. The Invoices and Quotes switches are independent.

Cancel keeps the cart. Save draft rechecks prices, permissions, customer
and shift. As in Classic, a confirmed transfer clears the cart. View
invoice opens the returned document ID even when an old number is reused.
The shop's invoice terms and due date defaults apply. No sale, tender or
stock movement is posted until a separate workflow. Sale-only adjustments,
unsupported selling units and unrepresentable totals block saving.

The server derives a stable invoice ID from the scope, submission ID and
reviewed price revision, separately from quotation IDs. The review tab
stores only the request key and revision in session storage, scoped to
cashier, branch and register. In-session retry uses that same identity.
Reload looks up the document without submitting items. Check Invoices on
the originating installation if confirmation remains unavailable. This
is not cart persistence across a closed tab or offline restart. No new
sync lane or changes to the sale journal. Classic can reopen the local
invoice. Cross-installation invoice delivery remains unverified.

Use authenticated.cjs with --invoices-cart-buyer, --invoices-cart-reload
and --electron --invoices-cart-touch. Repeat the reload case in Electron.
The test creates a same-number historical fixture after checking that
only one draft was saved, then checks exact document navigation.

### Edit invoice details and due dates

Cart > Invoices > draft > Edit invoice details changes the due date,
customer reference, terms and printed notes. Search All for edit invoice
or invoice due date to open the list. The Modern editor requires sales
write and customer read access because these fields can identify a buyer.
Use Classic for item, customer, pricing and layout edits. The quote-linked
view remains read-only. Escape offers to keep or discard changed fields.
After a conflict, copy needed text and discard to load the current draft.

Modern updates just those four fields. Both Classic editors now pass the
reviewed update timestamp, so a newer draft or a booking blocks the save.
Older clients without that timestamp must reload the updated frontend
before editing an existing timestamped invoice. An identical Modern retry
after lost confirmation can acknowledge the stored values without another
write. There is no new journal, sync collection or field. Switch layouts
after resolving unsaved changes. Use the issuing installation for edits.
Independent offline edits and invoice replication remain unverified.

The existing due_date stores a calendar label. New defaults use the
branch calendar plus configured credit days, encoded at UTC midnight.
Existing values keep their UTC calendar label, matching the Classic date
input. No historical records are rewritten. An unpaid or partial invoice
is overdue only after that date ends at the branch. The list, summary,
filter, PDF date and invoice details use the same calendar convention.
The configured branch time zone falls back to the POS date preference.

Run node --test api/tests/invoice-edit.integration.cjs plus the authenticated
invoice issue and Classic regression modes above and --invoices-limited.

### Invoice line discount precision

Both layouts issue through invoice-booking. Keep the computed flat discount
for the whole line, including the documented gross cap. Divide by quantity
without rounding the unit share. The sale engine extends that share and
still refuses mismatched totals. Numeric shares can be smaller than 0.000001
and must bypass formatted-text parsing. The authenticated invoice issue
modes check 3 × 40 less 10, a refused credit limit, one sale for 110 after
interruption and exactly three units removed from stock. Existing branch
sales carry the same fields. No historical rewrite or new sync lane.
Invoice replication and cross-till reconciliation remain unverified.

### Edit invoice items

Use Cart → Invoices → draft → Edit invoice items. The invoice search
destination also accepts “invoice quantity” and “edit invoice items”.
Edit quantities (up to three decimal places) and line descriptions.
Review changes shows the previous and proposed totals, with server line
discounts, tax and adjustments. Any input invalidates that review.
Saving updates the draft only. Issue remains a separate action.

The invoice-edit handler requires the same branch, register, sales write
and customer read access as editing details. It evaluates the discount
policy again for the proposed lines. Product identity, unit price, tax,
charges and discount definitions come from the stored draft. An unexplained
legacy tax or total requires review in Classic. The conditional update
matches the reviewed timestamp, draft state and absence of booking or
collection. An interrupted reply can acknowledge matching stored values
without rewriting the invoice. No inventory, bill number or receivable
moves before issue.

This uses the authoritative installation's existing invoices, with no new
fields or lanes. Concurrency checks cover editors using the same database.
Independent offline copies and reconciliation after reconnect remain open.
Switch back to Classic after saving or discarding. See Custom invoice lines below.

### Add and remove draft invoice products

In Edit invoice items, search the New Sale catalogue. Down arrow or Enter
focuses the first match, Enter on a product selects it. Selecting an existing
product focuses its quantity or restores its removed row. Remove and Restore
item are reversible until save. The review lists removals and the resulting
total. Search All also recognizes “add invoice item” and “remove invoice item”.

Retained items keep their original prices and discounts. Both review and
save query branch-authorized products for additions and reuse the sale
preview and cart document conversion. If a price changes, review again.
A product that becomes unavailable cannot be added. Documents lack a
selling-unit snapshot, so weighed and alternate-unit additions remain
unavailable here. Existing drafts can keep their original items. The
editor refuses an empty draft and caps additions at 100 total lines.

A retry checks the submitted rows against the saved draft before applying
positional removals or looking up new prices. This needs no new persisted
fields. No stock changes until issue. The authenticated issue test checks
three croissants less 10 plus one roll repriced to 61 for 171 total.
The removed pastry stays in stock. Later pricing and charge steps change
the final payable before issue. The same invoice sync limits apply.

Run node --test api/tests/invoice-edit.integration.cjs and authenticated
--invoices-issue, --electron --invoices-issue-touch and --invoices-limited.


### Authorized draft invoice prices and discounts

From Edit invoice items open Price and discount on an item or Invoice
discount for the whole document. The header search terms “edit invoice
price” and “invoice discount” lead to Invoices. Price applies per unit,
flat line discount applies once across the quantity, and invoice discount
applies after line discounts. Clear the amount to remove a discount.
Use Review changes before Save changes. Issuing is still separate.

Modern checks branch quick edit, POS price override, discount access and
the operator's cap. The API rechecks on review and save. A changed
catalogue price is verified with the sale preview. Outlet, price list and
tax rules still apply. Both layouts check authority at booking, including
Classic collection that issues a draft. A denied operator must have an
authorized operator review the invoice. No approval or credential persists.
The cap check uses extended reductions and gross merchandise value in
minor units, with the largest explicit percentage also checked.

Only an explicitly changed product price gets the server-written draft
item flag counter_price_override. It records intent, never permission.
Missing means ordinary pricing, with no migration. A full Classic save can
retain that intent for the same product and price only. At booking only
the corresponding sale input object can receive the counter override.
A reverted API may reject the custom price, so return to the catalogue
price before downgrading or retain the compatible API. Ordinary layout
rollback uses the same API. Sales already retain the pricing snapshot.

The authoritative API stores invoices. No new replication lane or payment
replay is introduced. Invoices are not replicated by the existing branch
sales lane. Offline copies, other tills, Gateway and agent delivery remain
unverified and are required before rollout. The existing branch sales
scope still owns issued sale snapshots. Run the authenticated invoice
issue modes plus --invoices-issue-cap and the sale-discount-cap tests.


### Invoice charges and deductions

With Custom charges enabled in the branch, open Invoices → Edit invoice
items → Charges and deductions. All search accepts “invoice charges” and
“invoice deductions”. Entries are optional and default to none. A positive
fee is added, a deduction reduces the bill. Percentages use the same
post-discount amount before fees. Review uses document math on the server
and the same reviewed revision as the item changes. Remove is reversible
before saving. Names are required, each amount must be positive, percentage
entries stop at 100 and changes cannot exceed 20 entries. Deductions require
discount access and count toward the approval cap. Disabling the feature
hides the editor without removing existing adjustments.

Both Classic and Modern issue ordinary fees through the sale charge list.
Untaxed invoice fees now keep their names and amounts without creating
instant catalogue products or increasing merchandise counts. The sale
header includes them once. Deductions join the document discount with
their names and amounts in discount_description. Original definitions
remain on the invoice. Historical documents where deductions exceed the
merchandise subtotal retain the older instant-item representation since
the sale engine discounts merchandise before fees. Modern refuses new
edits that would require that fallback. No historical migration.

The existing branch sale snapshot carries charges and discount_description.
The authoritative invoice retains charges, sign, type, value and computed
amount. No new fields, lanes, stock commands or payment replay. Separate
installation reconciliation, Gateway delivery and physical printing remain
unverified. Use Classic with the same API after save or discard. Run the
issue tests above. The 166 example adds 10% Freight and deducts 2.60
Rebate for a reviewed amount of 180 before adding custom lines.

### Custom invoice lines

Open Cart → Invoices → Edit invoice items → + Custom line. Search terms
include “custom invoice line” and “invoice item tax”. Modern requires
Quick Sale enabled in the branch and the operator's quick_sale permission.
Enter the name, unit price and quantity. When tax is enabled, select a
branch tax and indicate whether the price includes tax. Review before
saving. A changed rate requires a fresh review. To use Classic, finish
or discard the edit first. Both layouts use the same API to issue.

The issue fixture adds Setup at 20 plus 10% tax and Gift wrap at 22
including 10% tax. Each contributes 2 tax. The adjusted base is 210,
freight is 21 and the rebate stays 2.60. The unpaid sale is 228.40.
Only the four units of merchandise affect stock.

Issue stages non-stock items through pricing and credit checks. An
unchanged retry after interrupted insertion reuses the same scoped item
identifiers. This is not a transaction across collections. Abandoning or
changing a draft after insertion can leave an unused item. Prior orphan
records are untouched. The authoritative API stores the existing invoice
fields and writes the existing items and sales collections. No new sync
lane or migration. Separate till delivery, catalogue sharing, offline
conflicts and reconnect still need verification.

### Invoice contact details

Cart → Invoices → select a draft → Edit invoice details. All search accepts
“invoice contact”, “invoice email”, “invoice address” and “invoice phone”.
The operator needs invoice write and customer read access. Phone, email and
address are optional overrides for the selected document. Blank overrides
use the customer record at sale booking. The editor preserves the account,
name, tax registration, prices and credit assignment. It sends only changed
contact fields so older drafts can retain their existing contact formatting.
No message is sent by this editor.

Save checks the reviewed draft revision. A retry can confirm matching data
after a lost response. Resolve a conflicting edit by reopening the draft.
Save or discard before returning to Classic on the same API. Existing
invoice fields remain on the authoritative installation. Booking copies
the contact snapshot to the existing branch sales record without updating
the customer's contact profile. No new fields, migration or sync lanes.
Separate till propagation, offline conflicts and delivery remain unverified.
Run the invoice issue, restricted invoice and invoice edit tests above.

### Change invoice customer

Use Cart → Invoices → draft → Change invoice customer. All search includes
“change invoice customer” and “change invoice buyer”. Requires customer
read and invoice write. Search by name or phone. Enter moves to the first
match. Select a different customer in the current branch. Review the
replacement contact and tax snapshot, product prices and total before
saving. Search and review make no writes. Selecting a different customer
discards the prior review. To retain the current account and change only
delivery information, use Edit invoice details.

The server reloads the draft and customer for each review and save. It
reprices catalogue products together with the selected account through
the sale preview. This replaces the previous account's product discounts
and counter overrides. Custom lines, invoice discounts and charge rules
stay. Percentage charges follow the new base. The draft remains unchanged
if the branch, pricing, revision, discount limit or credit check fails.
Review again if prices or buyer details changed. A lost response can be
retried against the saved snapshot. The sale checks credit again at issue.
Changing a draft transfers no debt and creates no sale, payment or stock
movement. Issued invoices cannot be reassigned here.

Customer tax IDs use gst_number with gstin as a legacy fallback on new
cart documents and account changes. No historical rewrite. The existing
invoice remains authoritative. Customer records are read only. The
existing branch sales snapshot records the chosen account at issue.
Use the same API when switching to Classic after save or discard. Test
with --invoices-issue, --electron --invoices-issue-touch,
--invoices-limited and --invoices-issue-cap, plus invoice-edit integration
and cart-quotation tests. Shared cross-branch selections, independent
offline writers, sync propagation and fiscal review remain unverified.

### Cancel a draft and recover an earlier booking

Cart → Invoices → draft → Cancel invoice. Search terms include “cancel
invoice” and “cancel draft invoice”. Write access is required. Check
the invoice number and amount, then keep the draft or confirm with an
optional reason of up to 200 characters. Keep draft receives focus.
Escape returns to the document. Cancelled drafts stay in history and
retain the quote link. The reason is shown in Modern to customer readers.
If confirmation is lost, Reload reads the invoice without replaying the
command. Stale drafts require a new review.

An older sale may reference an invoice before the invoice reflects the
sale. Classic and Modern now check for a linked sale before draft edits,
cancellation and deletion. Modern offers Check sale status on opening
such a draft. It uses the existing booking recovery path. A pending
receipt or a nonzero paid amount blocks cancellation, deletion and new
issue reservations. The current reservation protects concurrent issue
on one authoritative database. This check cannot serialize disconnected
installations or other writers that bypass reservations.

The cancellation changes the existing invoice status, reason, timestamps
and operator only. It leaves quotes, payments, sales and stock untouched.
No new storage or sync lane. After checking status the same API supports
Classic rollback. Independent till delivery and offline conflicts still
require verification. Run quote-link integration, invoice repository
and Modern controller tests, plus --document-classic, --invoices-issue
and --electron --invoices-issue-touch in the authenticated harness.

### Invoice PDF preview, download and print

Cart → Invoices → open an invoice → Preview invoice PDF. Search terms
include “print invoice”, “invoice pdf” and “download invoice”. The
preview and file require invoice and customer read access. The API
returns printable fields on demand after rechecking branch, status,
visibility and the reviewed document revision. Pending issue and receipt
states have no PDF action. Modern checks again before output and asks
for a fresh review on conflict. The PDF shows document total and, when
different, sale total before paid and balance. No sale, message, receipt
job, stock movement or drawer command is created by opening the preview.

Classic and Modern share core/document-pdf.js. Classic retains its
existing entry points and loads the same renderer with the sales bundle.
Modern loads it on demand with the local jsPDF build and PDF.js viewer.
The preview draws the generated bytes one page at a time with zoom,
page controls and extracted text for assistive technology. Chrome uses
the browser print dialog with a separate print document. Electron uses
the configured invoice destination through the existing PDF bridge.
A print acknowledgement cannot establish physical output.

The embedded browser PDF viewer was unreliable in the offscreen till.
Use the same pinned Apache-2.0 pdfjs-dist version already used in the API.
The frontend build ships the two browser modules (about 1.47 MB combined
uncompressed) and license. Native build dependencies stay out of the
browser module list. The worker and modules are local and loaded on
request. Install frontend dependencies before rebuilding. This read-only
flow adds no sync fields or lanes. Obtain the latest invoice from its
authoritative API. No local draft cache or print replay on reconnect.
Close the preview to return to Classic. Test with --invoices-paper in
both hosts, --invoices-limited and --document-issue-classic. Verify
regional fonts and long documents before rollout.

Classic and Modern use the same offline PDF writer. For lines outside
the built-in Western font, the browser shapes text using installed fonts
at roughly 305 dpi. The PDF stores the image and Unicode ActualText.
The preview uses the page text directly for its accessible name. This
avoids downloading fonts or adding another shaping library. Confirm
glyph coverage on each target OS and test PDF reader support for search,
copy and assistive technology. This is not a tagged PDF implementation.

Run --invoices-paper on both hosts with the synthetic database. Check
all 34 item codes once, an oversized Tamil description across page breaks,
Arabic text, last note, keyboard and touch paging, zoom scroll reset,
and the print handoff. PROOF captures the preview and simulated printer
bytes for independent comparison. No new stored data or sync behavior.

### Invoice messages

Cart → Invoices → select a record → Preview invoice message. Search
for “invoice message” or “copy invoice message” to open the invoice list.
The preview is read-only and uses the same buyer visibility and reviewed
revision as PDF output. Copy checks that revision again. A changed invoice
clears the text. Retry a failed read, or select the text manually when the
clipboard is unavailable. Esc returns focus to the preview action.

Classic Share → WhatsApp uses the same plain-text formatter with its
existing optional document link. A cancelled invoice shows its number
and cancellation status without a payment request. Drafts show a proforma
total. Issued invoices distinguish sale rounding, money received and the
open balance. No contact details, internal reasons, bank details or notes
are added to the text. A linked PDF can contain more detail.

Modern copies locally without uploading, recording a share, messaging a
recipient or queueing anything on reconnect. No new sync fields. Classic
remains available for email, hosted links and WhatsApp. Test with
--invoices-paper, --invoices-limited and --document-issue-classic using
only synthetic records, an intercepted clipboard and simulated link and
WhatsApp handoffs. No external service credentials are required.

### Email an invoice PDF

Classic Share → Email maps to Cart → Invoices → select an invoice →
Preview invoice PDF → Email PDF. Search for “email invoice PDF” or
“send invoice by email” to reach the invoice list. Open the document,
review its PDF, check or change the recipient for this copy and choose
Review email. Back and Escape allow corrections. Only Send submits.
The branch and buyer records keep their saved addresses.

Modern requires the invoice feature, sale and customer access, the active
register where applicable, branch write and messaging.send_email. The
Classic report email endpoint now checks that same email grant as well
as branch write. Review affected staff roles before rollout. No grants
are assigned automatically. An older API does not advertise this action.
Classic remains available via the layout switch.

The server reads the invoice again under current branch visibility,
checks its reviewed revision and derives the document name. The client
provides the exact PDF bytes viewed. This does not certify client-rendered
content. The shared mailer uses the shop's configured transport and
requires a positive recipient acknowledgement. Provider acceptance does
not establish inbox delivery. An uncertain result disables Send for
that preview. Verify with the recipient before reopening. No offline
queue, receipt trigger, sale write, synced field or replay on another
till. No durable delivery history or cross-session duplicate protection.

Verify --invoices-paper, --document-issue-classic and --invoices-limited
with intercepted test transports only. Test branch and messaging grants,
wrong recipients, cancelled review, double activation, changed balances,
unconfigured email and uncertain provider responses. No customer email
or provider credentials are required.

### Invoice PDF links and WhatsApp drafts

Classic Share → Copy link maps to Invoices → Preview invoice PDF →
Create PDF link. Search for “share invoice”, “copy invoice link” or
“WhatsApp invoice”. Review the privacy warning before publishing. A hosted
copy contains the reviewed PDF including printed buyer details. Anyone with
the URL can view that copy subject to the storage policy. The URL does not
track future edits. Earlier published copies remain available under the
existing retention policy. No automatic revocation is implied.

Modern shows the link action for eligible documents when a storage bucket
and supported public URL are configured. The server checks the active
branch, write access, buyer visibility and reviewed document revision.
Use Copy link for the address alone or Copy message for the short summary
and URL. Reopening the link in that preview reuses it. Preview invoice
message remains a separate text-only path that does not upload a PDF.
Open WhatsApp is available in Modern with the messaging grant. Choose
the recipient in WhatsApp. The till cannot confirm that the draft was sent.
Use Copy message if the external app does not open.

Both layouts conditionally record share.key, url, rev, at, first sent_date
and updated_date on the authoritative invoice. The database rejects an
outdated upload after payment, editing or a competing link update. On a
confirmed conflict only the uncommitted upload is removed. A lost response
or storage cleanup failure needs reconciliation before retry. Link creation
does not change amounts, invoice status, payments, inventory or the cart.
No offline replay. Other sessions on that API see the new revision after
refresh. Independent installations do not have verified invoice sync.
No new agent or Gateway lane. The PDF remains in configured object storage.

Deploy the API changes before enabling this UI. Return to Classic by closing
the preview and switching layouts. Run the invoice link integration test
and --invoices-paper, --invoices-limited and --document-issue-classic with
isolated fixtures. Real storage availability, retention, device clipboard,
WhatsApp delivery and separate installation sync need independent checks.

### Refresh an issued invoice and inspect its sale

Classic Refresh from sale maps to Cart > Invoices > select invoice >
Linked sale. Search for refresh invoice or linked invoice sale. The invoice and sale
must refer to each other in the current shop and branch. An identified
difference shows the previous balance and current sale separately. Payment
and document sharing wait for the refresh. A permitted cashier can open the
original receipt, close it and continue without printing or touching the cart.
An issued invoice can owe money before the first partial tender. The shared
receipt shows its saved credits and amount due when both are present.

Both layouts reread the authoritative sale. Refresh uses the existing invoice
snapshot and quote conversion path. A conflicting invoice update, pending
receipt or issue in progress prevents the reviewed write. After uncertainty
reload the document before acting. Refresh cannot settle a sale or post a
ledger entry. Independent database replication remains unverified. Deploy the
API before enabling the controls. Close the panel to switch back to Classic.
Run api/tests/invoice-refresh.integration.cjs and the authenticated --invoices,
--invoices-limited, --electron --invoices-touch and --document-issue-classic
flows. Receipt coverage lives in tests/receipt-designer.test.js.

### Permanently remove a standalone draft

Classic Invoices > More > Delete invoice maps to Cart > Invoices > select a
draft > Delete draft. Search delete draft invoice to find Invoices. Search
opens the list without deleting. Review the buyer, number and total. Keep draft
has focus. Escape returns to the draft. Cancel invoice preserves a history
entry. Permanent deletion leaves previously shared copies outside the app
untouched. Reload the list after an uncertain response before deciding what
to do. Close the panel to switch layouts.

Both layouts require sales read, write and delete permission. A configured
sales matrix must grant delete. The API checks the shop, branch, visibility,
reviewed timestamp, payment and issue state, and quote and sale links.
A booking reservation or intervening edit prevents deletion. Use a matched
API and frontend update. Older Classic clients without a reviewed timestamp
must reload the updated client. No new collection or replication lane.
The issuing database owns the draft. The existing hard delete does not
create a cross-installation tombstone. Keep independent invoice replication
out of rollout until delete propagation and offline conflicts are verified.

Exercise invoice-delete.integration.cjs and the authenticated --invoices,
--electron --invoices-touch, --invoices-limited, --document-issue-classic
and --invoices-issue flows with isolated records only.

### Edit quote details

Classic Quotes > preview > Save changes maps to Cart > Quotes > select the
buyer and quotation > Edit quote details. Search quote validity or quotation
terms. The list remains searchable by number when the user cannot see the
customer. The Modern editor requires sales read/write and customer read.
Open, draft and sent quotations without a linked invoice or sale are eligible.
Check the number and buyer because two older quotes can have the same number.

The document editor shares date, text, focus and unsaved-change controls
with invoices. Valid till includes that day in the branch timezone. Creation
timestamps remain instants. Terms and printed notes apply to that quotation.
Saving sends changed fields only. The server keeps customer records, money,
markup, items, tax and inventory unchanged. Classic inline edits use the
same reviewed update path, including existing contact and layout controls.
Classic full edits also supply the reviewed timestamp. Older tabs must
reload before editing a timestamped document. Keep edits available to copy
on conflict, then discard and reload before saving again.

Deploy API and matching assets together. This updates existing quote fields
on the current shop and branch database. Independent installation delivery,
reconnection and offline conflicts still require verification. Close the
editor and list before switching back to Classic. Modern quote line editing,
contact, bank details, layout, status changes, sales conversion and document
delivery remain separate workflows.

Run quote-details.integration.cjs, tests/quotation-markup.test.js with TZ set
to America/Los_Angeles, and authenticated --quotation-list,
--electron --quotation-list-touch, --quotation-list-limited,
--quotation-list-invoice, --document-classic and --invoices-issue flows.

### Quote contact and payment instructions

Classic Quotes → preview → Bill to or Payment details → Save changes maps
to Modern Cart → Quotes → select a quotation → Quote contact or Payment
instructions. Search for quote address or quote bank details to find Quotes.
Quotation access, sales read and write, and customer visibility are required.
Only open, draft and sent quotes without a conversion link can be edited.

The shared document form requests one section on demand and submits only
changed fields against the reviewed version. Reload and review a changed
quote before editing again. Contact edits affect the document and any new
draft made from it. The customer account, prices and branch defaults stay
unchanged. An explicit blank payment instruction stays blank on conversion.
Older quotes missing a field still inherit that branch default. No payment
is taken. Save or discard edits and close Quotes before switching to Classic.

The branch database owns these existing fields. No additional local cache,
command replay or sync lane was added. Independent till replication of
quotes and invoices still needs verification.

### Review quotation items before saving

Classic Quotes → Edit → Items maps to Modern Cart → Quotes → select an
editable quote → Edit quote items. Search for edit quote items, quotation
markup, quote discount or quotation charges. The editor loads pricing
options only when opened, with the same document visibility as Quote contact.

Use the quote's existing pricing mode. In markup mode the operator edits
the base and percentage where permitted. Markup replaces line and document
discounts. In discount mode, a quote discount comes after line discounts.
Percentage charges use the discounted subtotal. Branch settings and current
operator authority govern overrides, discounts, charges and custom items.
Products requiring a unit or scale still need New Sale. Use Pricing for this quote to
change the pricing mode or the printed breakdown.

The shared document-lines service recalculates taxes, adjustments and totals
on review and confirmation. The repository updates only a matching open,
draft or sent quote and leaves the active cart, contact, layout and payment
instructions intact. Review differing legacy totals in Classic. If a response
is lost, reopen the saved quote before making another change. Close or
discard pending changes before switching layouts. These edits stay on the
existing branch document with no new sync lane or replay journal. Separate
installations and disconnected edits still need replication testing.

### Custom quotation taxes

Classic Quotes → Edit → Custom line maps to Modern Cart → Quotes →
Edit quote items → Custom line. New custom quote lines start with no tax.
Choosing a rate includes it in the price by default, as in Classic. Select
Tax added to charge on top. New invoice lines keep their existing default.
Saved lines retain their own mode. Modern offers the tax picker when
branch tax settings and custom-line permissions allow it.

Both views keep the agreed label, rate and inclusion mode on the document.
Retired rates disappear from active suggestions. Reopening a quote after
a rate changes shows the historical selection separately. Modern previews
a replacement before saving. Discard to keep the signed-off amounts. This
changes neither the branch tax configuration nor stock. Existing quotation
and invoice sync limitations still apply.

Run the authenticated document-classic and quotation-list-invoice fixtures
on Chrome and Electron (quotation-list-invoice-touch for Electron). The
shared quotation-tax fixture checks the saved line breakdown in both
documents, including after a rate change. The invoice-issue fixtures
exercise the shared editor with invoice-specific controls.

### Pricing and the customer copy

Classic Quotes → Edit → Quotation pricing maps to Modern Cart → Quotes →
select an editable quote → Pricing for this quote. Search for saved quote
pricing or edit quote pricing. Quotation pricing also finds the setting
for future quotes. Existing sales write, customer visibility, branch quick
edit and price override rules apply. Changing a discounted quote requires
discount authority. Only open, draft or sent quotes without a linked sale
or invoice can change.

Changing mode clears both line and document discounts or resets markup
to zero, starting from the stored base. The review shows prior prices
and totals alongside the recalculated quote. Taxes and percentage charges
follow the new amounts. Save changes confirms the exact review. Cancel
or discard before saving to leave the quote unchanged. After a conflict
or uncertain reply reopen the current quote before proceeding.

Use Preview quotation PDF to inspect the customer copy. The shared local
PDF tools load on demand and use the quotation printer profile. Buyer
access is required. Base prices, percentages and increases only appear
in the printed projection after explicit opt-in on a markup quote.
Changing only this preference leaves all stored prices and lines intact.
The app checks the document again before downloading or submitting a
print. Close the preview and list before switching to Classic.

These are existing quote fields on the current branch database. Keep
printer settings and print jobs local. No new sync lanes or automatic
print retries. Independent till replication is still unverified. Local
tests use a browser print frame and an isolated Electron print queue.
Physical output and installed clients require separate verification.

### Quotation layout

Classic quotation preview drag controls map to Modern Cart → Quotes →
select an editable quotation → Quotation layout. Search for “reorder
quote sections” to find saved quotes. Use the up and down buttons with
touch or the keyboard. Reset restores only the group order. Payment and
bank details stay together. Add up to ten sections with a heading, text
or both. Undo a removal before saving or discard to leave the quote
unchanged. Check Preview quotation PDF for the customer copy.

The Modern editor reads just the order and blocks on demand through the
existing quote permission and revision checks. It submits only changed
groups of fields. The branch database owns layout and custom_blocks.
A second client on that server must reopen the quote before saving over
a newer revision. Classic full edits preserve omitted fields, including
on the converted invoice. Reopen in Classic after closing the editor.
No change to sync transport, agent configuration or payment journals.
Independent installations and offline replication still need verification.

### Quotation decisions

Classic Quotes → More → Mark accepted, Mark declined and Cancel quote
map to Modern Cart → Quotes → select a quote → the same three actions.
Search for “accept quote”, “decline quote” or “cancel quotation” to open
the list. Opening a result never changes a quote. Review the buyer, total,
date and effect. Go back or press Escape to leave the document untouched.
Acceptance locks prices and permits conversion. Decline records the
customer's decision. Cancellation withdraws the offer. Neither closed
state permits conversion. None of these commands collects money or
changes stock. An expired quote retains its original state and date.

The Modern command requires an editable, visible quote, a reviewed
revision, an enabled module, sales read/write and customer read access.
Classic sends its displayed status and timestamp. Legacy callers retain
the previous contract. The shared repository compares the status and
timestamp in the write and excludes already linked documents. On an
uncertain reply, reload to see what was recorded. Do not automatically
replay a decision. Older declineed_date values remain readable.

Status and decision dates belong to the quote in the current branch
database. Clients on the same server see the change on reload. Quote
replication between installations is still missing. No new agent lane,
migration, print, email, or offline replay. Install the API before the
matching assets. Close the quotation before switching back to Classic.

### Permanent quotation deletion

Classic Quotes → More → Delete quote maps to Modern Cart → Quotes →
select an editable quotation → Delete quote. Search "delete quotation"
to find the list. Review the customer and total as well as the number.
Keep quote and Escape leave it unchanged. Cancel quote retains a record.
Delete permanently removes this branch's quotation. Copies already sent
to customers and shared files remain. The command sends no messages.

The API rechecks sales read, write and delete access, the reviewed
revision, branch, visibility, editable state, timestamp and document links.
Modern also requires customer read access. Classic and Modern require
the matching API. Old clients without a revision must reopen the document
in an updated client. Roll back the matching assets and API together.
Sales and invoices can carry reverse links even if a previous conversion
did not finish. Lookups use sparse indexes on source_quote_id. Index
creation is best effort and scoped per database. The cross-collection
checks cannot by themselves reserve a future sale on another register.

After a lost reply, refresh the list and inspect the matching document.
No deletion is queued offline or automatically retried. Other clients
on the same branch database see the removal on reload. Independent
installations still lack quote replication and deletion tombstones.
No new agent, Gateway or shared-data lane is included.

### Quotation sale recovery

Classic Quotes → Convert to sale uses the standard New Sale checkout for
catalogue lines. A partial load with custom rows carries no quotation link.
A full load submits the reviewed revision with the existing submission key.
The server checks branch, availability, validity day and priced lines. A
current quote also requires matching unit prices and total. Ordinary sale
approval and price permissions still apply. A lapsed quote uses current
pricing. Editing an existing sale cannot replace its source this way.

Before stock or wallet reservation the API claims the quote with the future
sale ID. A known refusal can release the claim. If the insert outcome is
uncertain, do not charge again or expire the claim on a timer. In Classic
Quotes or Modern Cart → Quotes, open the document and choose Check sale
status. This can finish a link only for the exact saved sale in the same
shop and branch. It never resubmits payment or adjusts stock. If the match
is absent, reconcile the sale, payment and stock before manual intervention.

Modern Cart → Quotes → Convert to sale opens the same payment review as
New Sale. Search “sale from quote” or “quotation checkout” to open the
list. Finish or hold any ongoing basket first. Back returns to the selected
document. No draft sale, stock or payment is written during preview.
The server reloads the branch document by ID and reviewed revision, including
the selected customer account. A contact without an account stays a walk-in.
Customer read and sale write access are required. Custom and mixed documents
stay out of direct checkout. Catalogue quantities refer to base units. When
a product also sells by the box or by weight, the current base unit appears
in the approval and payment summaries. A quote does not snapshot alternate
pack sizes. Never treat a quoted piece as a box, even at the same price.
Missing base units, conflicting unit metadata and prices the operator cannot
honour require separate review.

For a required seller, choose the seller or scan the badge, then return to
Convert to sale. A manager can review the seller alongside the buyer, items
and discount. Cancelling approval returns to the same action. Cashier, seller
and approver remain separate. Manual card amounts record payment already
taken. Recover a lost response using Retry same sale. A receipt preview
requires the usual receipt permission and never submits another payment.
The quotation continues to use the existing sale, attribution, audit and
stock records. This UI adds no stored settings or replication commands.

The current document must match the priced tax and line totals as well as
the amount due. For expired offers the old total appears beside Expired,
and the actual tender uses current prices without quote adjustments. Review
runs again before submission. If the response is lost, retry uses the same
saved request and ID. It never rebuilds a new payment from the quotation.

Use matching API and assets together. Clients without a revision cannot
submit a linked sale. Retain the API guard when switching layouts and
resolve pending quotes before reverting to older server code. Both clients
must use the authoritative branch database for coordination. The existing
sales lane carries the sale document with source_quote_id and
quote_price_honoured. Do not propagate sale_pending as a command or assume
that a second independent database sees the reservation. No new sync lane.

### Sharing a saved quotation

Classic Quotes → Share maps to two choices under Modern Cart → Quotes.
Preview · Message shows text for copying or opening WhatsApp. It includes
the shop, quote number, amounts and applicable validity day. It omits
contact fields, private notes, bank details and hidden pricing fields.
Opening WhatsApp is a handoff to the operator. It never marks delivery.
Preview quotation PDF → Email PDF or Create PDF link works on the same
rendered bytes as print and download. The recipient confirmation and
public link warning are separate explicit actions. Search for copy quote
message, copy quotation link, WhatsApp quotation or email quote PDF.

Modern reads require the original shop and branch and buyer access.
Recheck sales document eligibility, the current register, the reviewed
paper revision and the relevant messaging permission before the action.
Email also needs branch write. Keep the message dialog available on first
open without a network round trip. Load the rendering library only after
a successful read. A failed read cannot copy stale text.

Only provider acceptance can trigger the open/draft → sent email update.
A newer edit wins if it races the acceptance. Check status after reopening
and avoid resending an unconfirmed job. Link creation stores the hosted
snapshot and marks an open or draft sent in one guarded write. This is the
existing quotation status convention. It cannot establish recipient access
or inbox delivery. A definite conflict removes only the unpublished object.
An uncertain write keeps the object for reconciliation. Earlier links still
refer to their original PDF and are not revoked by editing the quotation.

Use matching API and assets including Classic, which now supplies its
reviewed revision for link creation and sent status. Older clients without
that revision must reload. Switching layouts does not undo external actions.
Existing quote share metadata and timestamps stay on the authoritative
branch database. File hosting is separate. No new replication lane or
delivery job, and no mail or upload replay on reconnect. Other independent
installations cannot assume they see the latest link.

### Earned points on returns

For a new earn-only sale, the issuing API records the earning terms and ledger
reference on the sale. The shared return path compares the points due on the
retained spend before and after the refund. This preserves tier, rounding and
minimum spend across multiple returns and subsequent program changes. For
example, a 120 sale earning one point per 10 with a minimum of 50 loses 4, 8
and 0 points on three returns of 40. Modern shows the deduction before posting.
No new setting or navigation destination is required.

The issuer checks the original ledger and customer before allowing a stamped
return. The existing sales and customers sync lanes share the receipt facts,
review state and balance. Ledger entries and checkout reservations stay local.
A missing original ledger, conflicting posting or inconsistent history requires
review on the issuer. After a saved refund, never resubmit the refund to repair
points. A retry of the same reversal must use the original return ID and plan.
Reconcile unresolved claims before rollback. Keep API and clients compatible
across all tills. Concurrent disconnected writes to the same loyalty account
remain unverified. Older unstamped receipts preserve prior behavior.
See the separate exchange procedure below for linked bills.

For a newly stamped redemption, the server freezes the original debit,
award and tier when binding the checkout. A return restores the fraction of
points corresponding to the cumulative gross value returned, rounded once
to whole points, less any points already restored. The existing refund
allocation still controls cash. For three items at 40 each with 5 points
spent at one per currency unit, the refund amounts are 38.33, 38.33 and
38.34. Restore 2, 1 and 2 points respectively. Separately remove the
earnings no longer due on retained spend. Both movements use one customer
update and separate, retryable ledger rows per refund. The sale snapshot is
excluded from normal model projections. Only the scoped issuer can post.
The existing sales and customer lanes carry updated timestamps and balances.

Run with POSNIC_TEST_RETURN=modern and POSNIC_TEST_REDEEM_RETURN=partial
using `node frontend/modern/tests/authenticated.cjs --loyalty-modern` or
`node frontend/modern/tests/authenticated.cjs --electron --loyalty-touch`.
Set POSNIC_TEST_REDEEM_RETURN=1 to exercise a single full return instead.

For synthetic coverage set POSNIC_TEST_RETURN=modern and
POSNIC_TEST_LOYALTY_RETURN=1 and run
`node frontend/modern/tests/authenticated.cjs --hold-shift-change`.
Repeat with `--electron --hold-shift-change-touch`. The test changes the rate,
simulates an absent ledger, checks preview and duplicate confirmation, then
checks all three refunds, history, the customer, stock and drawer.

### Finish an interrupted points update

Open Returns on the original till and find the receipt, or choose Check
points immediately after the refund. Review the recorded amount, reference
and points. Finish points update resumes the saved adjustment. It never
submits another refund, changes inventory or posts to the register. When a
reply is lost, Check points reads history. Verify any remaining stock,
wallet or register warnings separately.

This is a contextual action inside Returns, with no new navigable page or
setting. The API requires the current branch, active register where enabled,
sales read/write, customer visibility and refund authority or approval. It
recomputes from the original terms, matches the latest unlocked refund and
requires the issuer ledger. A partially written ledger needs its matching
local reservation. An already complete ledger only needs the receipt marker
cleared. An inconsistent history or unresolved lock requires review. Never
clear a local claim manually to force a retry.

The existing sales lane carries the pending marker and recovery actor and
date. Customers carry the balance. Other devices cannot reconstruct or
execute an issuer command from these fields. No new sync lane. Upgrade API
and clients together and reconcile claims on the issuing till before rollback.

In the isolated redemption tests above, also set
`POSNIC_TEST_POINTS_RECOVERY=1` to interrupt the second reversal insert,
retry while unavailable, restore writes and confirm twice. Check for one
refund, the original stock movement count and a reconciled account.

### Points on a linked exchange

Open the original receipt on the issuing till. Select the items, choose
Exchange items and review the replacement. The return uses the original
terms and the same allocation as a standalone return. The new bill earns
under current rules at the tier after removing the returned earnings. The
replacement amount, customer, points and original receipt are rechecked
on confirmation. The API never accepts a client-provided points plan.

The issuer reserves the customer before saving the return. Only when both
receipts, stock and register projections are confirmed does it post one
account change and the individually identified ledger movements. The
replacement has its own earning snapshot for later returns. If a ledger
write stops, use Finish points update. Checking status is read-only.
Retry only the saved points step. Never repeat the exchange, payment or
terminal action. An interruption before both receipts are confirmed still
needs manual reconciliation at the issuer.

The existing local exchange command and checkout reservation retain the
retry plan. The sales lane shares the linked receipt facts and points,
and customers share the updated balance. A second till cannot execute the
issuer's journal. Reconcile pending claims before rollback. Never remove
a reservation manually to force another payment. Keep compatible API and
client versions together during rollout.

For isolated tests set POSNIC_TEST_RETURN=modern and
POSNIC_TEST_LOYALTY_RETURN=1. Use POSNIC_TEST_EXCHANGE_POINTS=redeem with
`node frontend/modern/tests/authenticated.cjs --hold-shift-change`, retry
with `--electron --hold-shift-change-touch` and the value retry, or use
the value earn with `--hold-shift-split-card` for a manual card example.

### Wallet and points together

A change to available wallet funds clears the cashier's payment choice.
Check the updated amount and choose the tender again. The replacement
basket stays open. After a lost reply, check the net cash movement and
wallet before handling money. If only points remain pending, verify the
movements and finish that step on the issuing till. No new sync lane is
required. Wallet and points execution records stay on the issuer.

For synthetic tests set POSNIC_TEST_EXCHANGE_SETTLE=wallet and
POSNIC_TEST_RETURN=modern. Set both POSNIC_WALLET_POINTS and
POSNIC_TEST_WALLET_PAYMENT to changed for a balance change at confirmation
or early for a change before review. Run
`node frontend/modern/tests/authenticated.cjs --wallet-full`.
Use interrupt with `--electron --wallet-touch` to exercise ledger recovery
in the isolated test database.

### An interrupted exchange

Check exchange reads the original request. Verify the receipt numbers
before acting. Proposed amounts are not evidence that cash changed hands.

* If a return exists but completion is unverified, keep the request open.
  Ask a manager to reconcile the issuing till's receipts, drawer, stock and
  any wallet, points or terminal entries. Never submit another exchange
  to repair this one. The sale writer releases replacement stock after a
  confirmed validation rejection for that exact missing document. An
  ambiguous write still needs investigation.
* Keep return only requires positive proof of a replacement rejection,
  restored reservations, a fully recorded return, an open matching drawer
  and no replacement. A manager checks the cash actually handed over,
  returned inventory and absence of replacement goods, then approves that
  specific return by PIN or card. The full refund is already recorded.
  Do not hand over cash twice. Cancel if any part is uncertain.
* The issuer atomically archives the proposed link as exchange_resolution
  on the original return with the approving user, cashier and timestamp.
  The existing branch sales lane shares the outcome. Only the issuing
  journal holds the cash_review and returned states. The request is never
  re-executed at another till. Classic can recognize an already completed
  resolution by checking the original request. Keep compatible API and UI
  versions on the issuing device until reconciliation is complete.
* A wallet refund also requires an issuer ledger matching the customer
  balance, original payment, credits, and any reserved replacement debit.
  Check the wallet credit and cash separately. Approval cancels only the
  unused debit reservation. It never credits the wallet again.
* For loyalty, verify the original points removed and redeemed points
  restored. No points are earned on an abandoned replacement. The issuer
  saves the manager decision before posting. After an interruption use
  Check exchange, then Finish account update. The same ledger identifiers
  and tier snapshot survive retries. Only the original claims are released.
  Existing customers and sales lanes carry the corrected account and
  receipt. No execution journal or account reservation travels to a peer.
* For a stamped manual card or cash and card sale, compare the original
  refund and the failed replacement separately. Check the actual cash paid
  back, the original terminal refund, evidence that the replacement card
  payment was voided or reversed, and that no replacement cash was kept.
  Only amounts present on this exchange require a check. Posnic cannot
  verify terminal records or send a reversal here. Stop on any discrepancy.
  A manager verifies the amounts and the returned stock before approving.
  The receipt stores the attested amounts in exchange_resolution.terminal_review.
  The sales lane carries that record. No terminal credentials or approval
  tokens travel with it. A reload requires fresh checks until approved.
* Provider-controlled transactions and unverified writes still need
  reconciliation. Never delete claims to release a blocked exchange.
* Finish linking receipts is available only after the issuing API has
  checkpointed both writers and the register and verified the pair. The
  action updates receipt links and the local journal only. Check exchange
  stays read-only. A missing checkpoint cannot be inferred from a pair
  of receipt numbers. Loyalty exchanges keep their own points checkpoint.
* The existing sales lane shares completion markers. A replica must wait
  for both sides and must never run the local command. Keep pending work
  on its issuing API with the same user, till and register. Finish before
  rollback. Older clients cannot finish the new linking state.

For isolated Mongo fixtures use POSNIC_TEST_RETURN=shift,
POSNIC_TEST_RECEIPT_RETURN=1, POSNIC_TEST_EXCHANGE_REVIEW=1,
POSNIC_TEST_EXCHANGE_UI=1, POSNIC_TEST_EXCHANGE_SETTLE=refund and
POSNIC_TEST_EXCHANGE_STOP=insert or link. Run
`node frontend/modern/tests/authenticated.cjs --keyboard` or replace
`--keyboard` with `--electron --compact`. These tests temporarily set a
validation rule in the disposable sales collection. Set
POSNIC_TEST_KEEP_LOST=1 with insert to lose the manager response. To verify
wallet and points recovery, use the wallet fixture above with both
payment and points set to rejected and run --wallet-part or --wallet-full.
Use --electron --wallet-touch to interrupt the original points reversal
after account approval. For wallet without points set POSNIC_REJECT_WALLET=1
and omit POSNIC_WALLET_POINTS. For redeemed points, use the redeem fixture
above with POSNIC_TEST_EXCHANGE_STOP=insert.

For isolated manual card tests set POSNIC_TEST_EXCHANGE_STOP=insert and
POSNIC_TEST_RETURN=modern. Use POSNIC_TEST_CARD_EXCHANGE=refund with
--hold-shift-split-card or POSNIC_TEST_SPLIT_EXCHANGE=1 with
--hold-shift-split. Run the latter with --electron --hold-shift-split-touch
and POSNIC_TEST_KEEP_LOST=1 to exercise status after a lost response.
All terminal checks use synthetic amounts and operator confirmations.

### Reviewing the sale date

F9 opens payment review with Now selected. With a known branch time zone
and sale date editing allowed, open Sale date and time, choose a minute
on the shop clock and apply it. Escape discards edits. Now returns to
server time. Leaving payment review discards the override. Quotations,
held bills and changes to existing receipts do not use this control.

The request fingerprint covers the chosen zone and minute. The API checks
the current branch policy and zone after replay lookup and before writes.
Future, skipped or repeated local minutes are rejected. No override means
the regular sale clock remains in effect. No new persisted field or sync
lane is required. Existing sales and stocklogs carry business dates and
separate revision times. Deploy compatible API support before enabling the
client. Resolve pending submissions before rolling back the client first.

For a synthetic two-till run, set TZ=UTC, CHECK_HISTORICAL_SYNC=modern,
POSNIC_GATEWAY_ROOT to the separate Gateway checkout and PROOF to an empty
local directory. Run node frontend/modern/tests/authenticated.cjs
--hold-paid-discount-sync with and without --electron. The browser test
uses touch emulation at 320 pixels. Both use the actual payment form and
a disconnected Electron reader. The native operating system picker and
physical touch still need device checks.

For a policy change during payment, add CHECK_DATE_POLICY=1 to the
CHECK_HISTORICAL_SYNC=modern run. A synthetic branch turns off date
editing after review. Only a matching, definite refusal unlocks the draft.
Now removes the override and returns to payment review. Confirm separately.
Reload the checkout session to pick up a re-enabled or changed branch zone.
Use CHECK_DATE_POLICY=gap instead to enter the missing 02:30 minute on
10 March 2024 in America/New_York. Cancelling the editor must leave the
payment blocked until the cashier chooses a valid time or Now. Both tests
continue through receipt correction, reconnect and replay.

### Sale confirmation after a lost response

When a sale is already saved, repeat the original request with the same key.
Classic and Modern use the same API warning. A retry reads only the original
shop, branch and drawer, even after the shift closes. A missing, unreadable
or ambiguous register link calls for review. Keep the receipt number and
change visible. Never collect a second payment or insert another register row
on replay. Link presence alone does not validate an existing row's amounts.

Deploy the API before the assets and keep the API check during a return to
Classic. The warning is derived at response time. It adds no persisted field,
command, sync lane or change to till authority. An offline till checks its
local drawer. Reconcile incomplete records at the originating register.

With isolated test data, set CHECK_SALE_CONFIRMATION to closed, linked or
linked-closed and run node frontend/modern/tests/authenticated.cjs --hold-paid-edit
or use --electron --hold-paid-edit-touch. The fixture drops the successful
reply, compares requests and checks the saved bill, stock and register.

### Cash settlement of a parked bill

A hold can already have a zero-value register row. When an exact settlement
request is recognized again, check its original scoped drawer even after a
shift transfer. The one matching row must show the confirmed amount, Cash
and the same single cash allocation. This also applies if another request
won the save race. A stale, ambiguous or unavailable row requires review on
the originating till. Returns or corrections after payment can also change
the row, so inspect history before reconciling it. Never recollect or rewrite
the drawer on retry. No new sync data or register command is created.

For the isolated authenticated fixture, use --hold-settle-edit-shift-retry
with CHECK_SALE_CONFIRMATION=stale-hold to close the synthetic shift after
saving the paid sale and before updating its drawer row. Without that variable
the same retry checks a transferred shift with a correct cash entry. Use
--hold-settle-edit-shift-touch to check ordinary touch settlement. Roll out
the API check before the wording update. Retain it during layout rollback.

### Recover a payment after the original shift closes

On reload, a pending submission for the current server, branch and cashier
routes to Classic recovery before checking whether a new Modern sale can
start. A single exchange keeps its existing register and capability check.
Classic still enforces its normal register selection and sale permissions.
Open Pending submissions from the New Sale header or, when that header is
blocked, directly inside Register Selection. Review the original order and
retry only that request. The picker does not open or take over a drawer.

After confirmation the request leaves the retry list. When the API flags a
drawer or customer balance, check the receipt shown in the dialog. Do not
collect again. Closing the dialog clears the displayed results. The original
server still owns reconciliation. A warning is not a repair command.

These views use the existing device journal. Replaying the journal on
another installation could repeat financial effects, so it stays local.
There is no new synced record, route, shortcut, setting or permission.
Keep Classic recovery available until a standalone Modern equivalent covers
this flow. Install the settlement replay checks first, then update the web
and desktop assets together. A layout rollback keeps the shared dialog.

For an isolated run set CHECK_SALE_CONFIRMATION=stale-hold and use
node frontend/modern/tests/authenticated.cjs --hold-settle-edit-shift-reload
with or without --electron. The fixture closes the original register between
saving a paid hold and updating its drawer row, then loses the reply.

### Parked sale review and retry

Choose a parked bill, review quantities, then confirm the revised total
only after receiving cash. A preview does not reserve additional stock.
If confirmation is lost, Sale total replaces Cash due and Retry same sale
is the only payment action. Reuse the original request. The editor, cash
prompt and discard action stay unavailable while the outcome is uncertain.

Clear list hides every eligible hold for the branch, including records beyond
the visible page. It leaves the stock reservation intact. Cancel hold is a
separate permission-checked command that releases stock. Keep the list on
a revision conflict and check the refreshed list after a lost response.

This is a presentation change. No new data, sync lane, setting, shortcut,
route or permission is required. Existing scoped sale, stock and clearance
records still synchronize. Retry identities stay on the originating device.
Keep the guarded API on rollback to Classic. Test both dialogs with run.cjs
--resume and --clear-list. Use POSNIC_TEST_HOLD_LANG=ta or ar with the
authenticated harness for --hold-settle-edit-shift-retry, --hold-clear
and --hold-clear-touch. The branch list review labels are
available in every pack. Other hold wording still needs translation.

### Interrupted Modern hold edits

A cashier changing a held quantity reviews the new total before taking
cash. An interrupted stock deduction can leave the original bill unpaid
and the extra units already reserved. Retry only the same checkout on
the original till. Never collect the displayed amount a second time.

The local hold_edit_pending field binds the reviewed sale to the payment
request. The sale and item writes compare the original tenant, outlet
and sale identity. A matching item receipt under extension_stock_effects
proves whether the extra units were deducted. Only the original attempt
can resume after a lost reply or expiry of the five-minute edit lease.
A different request cannot settle, cancel or clear the pending sale.
A confirmed rejection restores only the quantities with matching local
receipts. The conditional sale write replaces the reservation with the
remaining paid work. A retry checks the original settlement, reuses its
stock log IDs and compares the exact unpaid register row before updating
it. A closed or changed drawer requires review. A reduction returns units
after payment and records its opening quantity atomically on the item.

The sale clears hold_edit_pending after processing the stock logs and
drawer. Until then hold_projection_locks on these rows prevent a sync
checkpoint from advancing past unfinished work. A small local record in
sale_hold_commands lets the same request resume lock removal even if the
writer exits after clearing the sale marker. Each shift releases only
that sale's lock. Sync across collections is eventually consistent.
A paid sale can arrive before its drawer and stock logs. Retry on the
originating till to finish outstanding writes before reconciliation.

Update the Gateway and installed agent before enabling this POS version.
Both ends must defer pending sales and protect the local lock against
replacement. Stock balances may sync while reserved. Execution receipts
stay local, and the existing sales, items, stocklogs and cashregister
lanes carry outcomes. Switching layouts does not resolve a pending edit.
Finish the original attempt before rolling back. Do not remove receipts
or locks as a cleanup step. A missing journal, simultaneous disconnected
payments or loss of the originating till still need reconciliation.
If only the browser entry is missing, a new Modern checkout can recover
the minimal retry request from an unfinished hold on the original API.
This requires the same signed-in cashier, device, license and outlet,
read and write access and an available checkout context. It does not
recover an erased device identity or a completed and cleared command.
Older interrupted requests without recovery metadata need manual review.

The server keeps the request ID, sale and shift references, reviewed
revision, pricing fingerprint and quantities, total, attempt time and
item labels only during the local operation. Neither approval secrets
nor a full client cart are copied. Opening checkout never sends payment.
Modern restores absent journal entries and opens Classic for Pending
submissions. Review the sale number and amount and retry without taking
cash again. The payment service still verifies the original request.
The local pending field and cleanup record remain excluded from sync.
A partial index limits discovery to unfinished operations.

To exercise lost local storage set POSNIC_TEST_LOST_HOLD=1 with crash,
afterSale, afterLog, afterDrawer or afterUnlock in the shift fixture.
The test removes just the synthetic submission, keeps the device identity
and verifies that discovery cannot cross the cashier or branch boundary.

Run the authenticated --hold-settle-edit-shift fixture with
POSNIC_TEST_EDIT_ACK set to reserve, save, crash, afterSale, afterLog,
afterDrawer or afterUnlock. The last four stop the payment writer after
the named write and retry the original request. The crash case uses
a disposable writer and advances its test lease after exit. Set
POSNIC_GATEWAY_ROOT to a separate test checkout for the offline-peer
checks. Use --hold-settle-edit-down with POSNIC_TEST_EDIT_ACK=release
for the lost stock return reply.

### Hide parked sales in Classic and Modern

Classic asks GET /sales/parked/review for the current branch, count and
revision using sales write permission. Modern keeps its existing review
endpoint. Both layouts show the full count even when the page displays only
20 rows. POST /sales/parked/clear requires confirmed=true and the reviewed
revision. On a 409 refresh and review again. If the response is lost, check
the refreshed list before trying again. Never retry automatically.

Install the guarded API before refreshing web and desktop assets. Older
Classic clients cannot clear the list until refreshed. Keep the guard and
matching Classic assets when switching back from Modern. The UI change
adds no navigation destination, shortcut, preference or storage. Hiding
continues to sync via branch-scoped settings markers. Other authorized
tills should see the same exclusions after reconnecting. No inventory,
sale or payment commands are replayed. Run the authenticated harness with
--hold-clear-classic to race a new hold against the confirmation.

Clearance markers are immutable and use the existing settings lane. Each
500-row write gets its own timestamp so an intervening settings upload
does not leave later batches behind the checkpoint. The operation can
partially complete. After interruption, reopen the list and confirm the
remaining branch count. Never replay a previous confirmation.

Roll out the Gateway marker filter before the updated POS API. Normal
preferences remain shared. Only the matching branch and tenant should see
a clearance marker. No new agent lane is needed. Existing copies on other
devices are not purged by this change. Reconcile previously missed markers
with the authority before any manual repair. Keep both guards when switching
back to Classic. Test with POSNIC_TEST_CLEAR_BATCH=interrupt and the
--hold-clear, --hold-clear-touch and --hold-clear-classic scenarios.
