# Modern checkout experiment

This entry point is isolated from the shipped dashboard. Classic remains the only shipped layout.
The host owns permitted page data, shortcut resolution, pricing preview, commit and safe navigation.
Use the existing service for authoritative prices. The browser never calculates tax or discounts.
Keep sale writes behind the application's authenticated controller in any integrated host.
The test adapter connects directly to the service with a new disposable database.
It cannot demonstrate HTTP authorization, printing, synchronization or installed-app parity.

Run from the repository root after installing the root and API lockfiles, Electron, Chromium and a test MongoDB binary.

    node --test frontend/modern/tests/foundation.test.mjs
    node frontend/modern/tests/run.cjs
    node frontend/modern/tests/run.cjs --electron

Set PROOF to an existing local evidence directory to capture screenshots.
Use a separate Node process for each run because the test sets the model context.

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
