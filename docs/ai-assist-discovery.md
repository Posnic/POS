# AI Assist capability discovery

## Find a report by topic

Ask “Which tax reports can I run?”, “Show me receivables reports” or
“What reports are available for payables?” to list reports for your current
role and outlet. Listing reports does not run them. Open Accounts compares
customer and supplier balances, so it can appear under both topics when
you have access to both sides.

When conversation history is enabled, follow a report list with “What
about payables?” to change topics, or “Actions instead” to switch to
actions in the same area. Assist checks current access again. After a
different task, ask the full question to start a new list.

For a new report, declare its category or add business areas to its
`topics` array in the report registry. Assist recognizes the full topic
name without an extra prompt rule. The directory filters the current
authorized catalog each time. A topic never grants access.

## Purchase budgets by supplier

Ask “Restock from Tea Supply within ₹150” or “Plan stock purchases within
₹350 from Tea Supply”. The calculation uses the current outlet's tracked
shortages, incoming stock and recorded item costs. It covers whole units
before tax and shipping. It does not compare competing supplier quotes.

Change the amount with “What about ₹200?”, switch with “Only from Coffee
Supply”, or return to the whole outlet with “All suppliers”. The named
supplier must match a single supplier ID among the eligible shortages.
If the name is ambiguous, check the item assignments before planning.
The 500-line review limit applies before filtering.

An authorised buyer can edit quantities, review the total and approve a
draft. The server checks the selected supplier, costs, shortages and budget
again at review and approval. A change requires a fresh plan. Saving a draft
does not send an order or receive stock.

## Recent receipts by payment method

Ask for the latest receipts with a single payment method, for example
“Show the last four cash sales” or “Latest two receipts paid by card”.
Card includes credit and debit cards. A method filter lists fully paid,
single-method receipts. Use the payment report for split collections.

A date follow-up keeps the selected method and count, including after an
empty result. “Card instead” changes the method within the same date range.
“All payment methods” removes that filter. A latest-list CSV request sends
the same outlet, time window, method and limit to the sales report endpoint
and compares the returned receipts before download.

## Approving a physical stock change

For a `physical_stock` review, display the reason, product, SKU, unit, outlet and
balances in the version 1 `stock_snapshot`. Quantities are integers in thousandths
of the stock unit. Damage and loss remove units. A count sets the new balance,
including zero. If `manager` is true, direct approval to Stock Counts.

Pass the original snapshot under `stock_snapshot` to
`POST /api/ask-posnic/physical-stock/:id/confirm`. Clients with an older
preview need to refresh and review again. Cancel with an empty JSON object
at `/cancel`. After a lost response or service interruption, retry only the
same ID and snapshot. Check the matching reference, complete state and
snapshot before showing success. A conflict calls for checking Stock Counts
before preparing a replacement. The API reconciles both balances and the
signed change with the outlet stock log, including on retries.

## Approving a branch transfer

Use the sending outlet and specify the quantity, product or SKU, and both outlet names.
The stock transfer response includes a version 1 `transfer_snapshot` with the reviewed
plan. Show both balances before confirmation. Send that snapshot unchanged in
`POST /api/ask-posnic/transfers/:id/confirm` as `{"transfer_snapshot": …}`.
Older clients must refresh and request a new preview. A missing or changed plan
cannot approve a transfer. Cancellation uses the same review ID with `/cancel`
and an empty object.

An authorised retry can return the original result with `replay: true`. Verify the
reference, both legs, quantity, product and unit before displaying a receipt.
If the outcome is uncertain, check both stock logs using the review ID before
requesting another transfer. Always use the operator's signed-in session.

## Open till monitoring

Ask “Which tills were left open?” to check the current outlet. The default threshold is 24 elapsed hours. “Show tills open for 12 hours” uses a shorter window. The check includes the exact threshold and lists missing, future or conflicting timestamps separately. Use the filters to inspect either group. A CSV includes the full snapshot. Run the report again if a drawer closed while you were reviewing it.

Choose **Open tills needing review** in AI Assist schedules to set a threshold from 1 to 168 whole hours. Enable alerts only to skip quiet runs. The separate **Cash register discrepancies** schedule checks completed closing counts and includes a current 24-hour open till check. Neither report closes a drawer, records a loss or changes a payment. Confirm shift handover and count the drawer before taking action.

## Checking an earnings export

Use **Download full CSV** on a gross profit, net profit or financial summary report over a secure connection. The API checks the signed-in user's current outlet, permissions, report period and figures again. The widget reconciles the amounts in each currency against the report and checks the complete file data against its original fingerprint. If costs or receipts changed, ask for a fresh report. A failed check saves no file.

## Damaged returns in earnings

For a reviewed damaged return, the original receipt cost of the non-resalable units reduces net profit on the return date. The same loss appears separately in the net earnings export. A normal restock incurs no such loss. Cash flow reflects the refund only. This is a reporting calculation over saved returns and creates no extra debit. Verify the original cost and posting status before relying on figures if Assist withholds net profit. Older records with no condition cannot establish damage.

## Counter requests and list boundaries

A counted basket with an explicit cash tender can enter the usual sales review even without a leading verb. Each line needs a quantity. The catalog still resolves names, prices and availability in the signed-in outlet. Use the returned item picker for unresolved products. A review token is a proposal. Never treat it as a payment or a completed sale. The model's single-item tool rejects compound commands.

For a counted POS sale, an exact product or code takes precedence. If the quantity exceeds one and the plural has no match, a single matching English singular name may be used. This fallback does not change the unit of sale. Package quantities, ambiguous names and unmatched codes require explicit resolution. A spoken count with a Hindi or Tamil cash ending can be read as a quantity. Review the resulting lines before accepting payment.

Recent receipt lists support a count on either side of the recency phrase, compound nouns such as sales receipts, a leading or trailing reporting period, and explicit newest-first sorting. Unrecognized restrictions must not be stripped to produce an unfiltered lookup. A connector should render returned entries in order and preserve the branch, reporting window and limit when following up.

When a counted receipt request is unclear, Assist can return a clarification with `pending_receipts` containing the outlet branch and requested count. The widget accepts only three matching read prompts for the current outlet. Each submits the selected period to the authenticated ask route. Other filters do not apply to those shortcuts. A date-only follow-up can reuse the last unfiltered receipt count in the same outlet, including after an empty period. Switching outlets requires a new request. The branch and count for follow-ups come from retained server history.

### Opt-in evaluation

Run the workflow test with the name pattern `sealed checkout and receipt tasks` in a disposable test environment. Set `ASSIST_SEALED_TRIAL` to a private fresh directory containing only synthetic `sealed.json`, and `ASSIST_SEAL` to the previously recorded SHA-256 of that file. Use approved Bedrock access in the configured price region. The test sends real billable requests. Never supply production records or credentials in the dataset. Each batch has a JSON task array in `prompt` and a matching array of utterances in `words`. The harness compares ordered receipts and reviewed line amounts, checks business collection hashes and repeats checkout previews twice. It fails on any mismatch. Preserve the first run before debugging, retire its questions, and label any subsequent run as development replay. Review generated wording against labels separately. This test does not confirm checkout or establish production readiness.

Call `GET /api/ask-posnic/capabilities` with the signed-in operator's existing bearer token and selected `X-Branch-Id`. The result is private to that operator and outlet. Refresh after a session, outlet, role, plan, feature or approval-mode change. Never cache across sessions.

The success envelope contains `type: success` and a `data` object.

| Field | Meaning |
| --- | --- |
| version | Contract version, 1 by default 2 with report schemas, or 3 with operating contracts |
| mode | Effective approval mode for this session, one of read, ask or auto |
| reports | Planner report names, descriptions and corresponding POS intents |
| actions | Planner action names, JSON Schema parameters, risk, outlet scope, review and approval guidance |

Read-only sessions have an empty action array. Community sessions have no Cloud planner entries. Local product guidance can still be available. The directory describes the planner's vocabulary. It does not enumerate every POS route or guarantee that a particular invoice, period or product is eligible.

## Mapping operations to the POS API

Use the current [OpenAPI paths](openapi.json) and resolve operations by `operationId`. The published paths avoid collisions between record IDs and filter names. For example, `get_sales_id_edit` reads `/sales/records/{id}/edit`. Its `x-legacy-path` records the route used by older tills. Both paths share the same handler and middleware. Send one request to the published path. Never retry a write against its legacy alias.

The operation inventory describes available API routes. Only the signed-in session's capabilities authorize Assist actions. Never use GET to cancel a sale. The published cancellation operation is POST and requires the usual approval and outlet checks. Keep the operator's credentials in the application.

When adding a compatibility path, register the canonical path first and the older path second in the same Express route array. Regenerate the reference with `node api/scripts/generate-api-docs.js`, then run `node scripts/build-assist-directory.cjs` at the repository root. Test with `node --test --test-name-pattern="public Assist operation directory" api/tests/ai-assist/workflows.test.cjs` and run `npm run docs:lint` in the API directory.

## Report parameters

Use GET /api/ask-posnic/capabilities?version=2 for a JSON Schema in each report's parameters field.
Version 1 keeps its original response. All versions use the same session and permission checks.

For example, the employee report requires the report identifier and employeeName.
Copy the full username, including punctuation and domain when supplied. The customer
statement, history, recommendations, wallet and individual sales reports require customerName.
Omit optional fields when the operator gives no value. Only offer dates in the returned period
list. Rolling trend counts stay in the original question. Do not send planner objects as
commands. Submit the operator's question to the existing ask endpoint. The server validates
names, dates, permissions and the report's business rules again.

## Operating contracts for client developers

Request `GET /api/ask-posnic/capabilities?version=3` to build a tool picker. The response
contains the same report and action names as version 2 and an additional `enquiries` array. Match by the stable `id` such
as `report.total` or `action.cash_sale`. Use the category and description for display.
A new session must discover its own list. Do not share cached results by customer.

The read-only basket contracts are available in version 3. Request
`basket.price,basket.availability,basket.alternatives` to discover which
checks this operator can use. Stock checks and replacements require item
read access and AI Assist insights. Checkout estimates also require sales
read access. Pass the original question to the ask endpoint. The planner
copies the complete item list with quantities. A check never reserves stock
or creates a sale.

For a smaller tool context, fetch the version 1 list first. Prefix report names with
`report.` and action names with `action.`, then request the relevant schemas together.

```http
GET /api/ask-posnic/capabilities?version=3&ids=report.total,action.cash_sale
```

Send one comma-separated list of up to 12 unique, case-sensitive IDs. Results follow
catalog order. Match by ID across all three arrays. A missing or unavailable capability
is omitted even if it appeared earlier. If the operator switches to read-only mode,
this example can still return the sales total contract with an empty actions array.
An empty selection, duplicates, repeated query parameters or an earlier version with
`ids` returns HTTP 400. Omitting `ids` keeps full discovery.

- `parameters` rejects additional properties, including company and outlet overrides.
  It describes planner arguments. The public ask route still takes a question.
- `permissions` contains required server predicates. Report gates and action checks
  prefixed with `policy.` can each involve several permissions and business rules.
  Dependencies include workflow and feature checks. Clients cannot grant these.
- `executionHandler` and `verificationHandler` are diagnostic labels. Never turn
  these strings into URLs or invoke them as functions.
- Validate the candidate reply's data against `outputSchema`. A different report
  intent, clarification, or unrecognised response requires separate handling. Even
  a valid reply can be an empty result, a review or a refusal. For a write, confirm
  the authoritative POS record before showing success. Follow the returned approval,
  idempotency and reversal instructions.
- A report can include one `presentation` or an ordered list of `presentations`.
  Each version 1 table needs a title, column labels and rows of the same width.
  Keep checkout controls separate from reports. Reject any report carrying
  a cash review or split payment request, including a restored message.
  A table can include up to eight summary pairs in `stats`. Each pair has
  a nonblank label and a finite number or nonblank text value. Preserve zero.
  Use a boolean for `paginate`. A non-null `chartColumn` must identify an
  existing numeric series after the first column. Check the actual column
  count at runtime, since the schema only specifies the maximum index.
  Cells can be strings, finite numbers or null. Empty tables need a note. An
  empty list can accompany a text answer when no records matched. Check all
  sections before rendering. A valid headline alone cannot establish that the
  accompanying figures are usable. If the server returns HTTP 409 for an
  invalid table, withhold the figures and direct the operator to the POS report.
- `registered` identifies a planner entry. It does not certify release readiness.
  Components and user actions describe possible interactions. Render only controls
  supported by the current POS response.

### Adding a current-outlet report

Use `ai-assist-outlet-reports.js` for read-only snapshots without date ranges.
Declare a stable name, intent, category, permission gate, description, supported
components, a local matcher, a planner scope check and a trusted reader.
Reuse an existing gate when the permission model matches. A new permission
requires a corresponding server-side check in `plannerReports`. The reader
must independently check the active outlet and permissions. Never use an
execution handler string as an endpoint. The registry supplies discovery,
dispatch and the saved reply's outlet and permission checks.

For example, `report.countVariance` compares recorded opening and closing
quantities for up to 100 completed physical counts in the active outlet. It
reports shortage and surplus lines separately. A request for the last count
uses one operation. Unchanged lines, drafts, cancellations and damage entries
are excluded. Up to 500 differing lines appear in the table. Each quantity is
stored in thousandths, so subtract before converting to display units.
The report never adjusts stock. In a saved conversation, follow up with
“only shortages”, “the last 2 counts”, “show surpluses” or “clear filters”.
Each turn rechecks access and reads fresh records. Filters apply only after
a count report in the same conversation and outlet.

From `api`, run `node tests/ai-assist/outlet-contracts.cjs` to exercise schema
omissions, planner selections and rejected reader outputs. For signed browser
checks set `ASSIST_VARIANCE_WEB` to a private evidence folder and run
`node --test --test-name-pattern="count variance" tests/ai-assist/workflows.test.cjs`.

For a report with other scope requirements, register the input and permission gates in
`ai-assist-report-capabilities.js`, declare the category and review multi-outlet
scope in `ai-assist-capability-contract.js`, and exercise the scoped ask handler.
For an action, register the planner definition and bind its server policy and
executor in `ai-assist-action-dispatch.js`. Run
`node api/tests/ai-assist/capability-contracts.cjs` and the authenticated discovery
test in `workflows.test.cjs`. Regenerate OpenAPI if the wire contract changes.

## Unverified responses

An action response must match its selected operation. A receipt editor cannot stand in
for a return, and a proposal cannot carry unrelated approval or print controls.
The server checks references and direction in addition to the published schema.
An HTTP 409 with code `ASSIST_UNVERIFIED_REPLY` means the outcome is uncertain.
Do not show success, execute controls, or automatically resubmit the question.
Check the original POS record first. The failure does not imply a rollback.

## Safe client flow

1. Retrieve the directory. Show only tasks returned for this session. Handle empty lists and deny access on authentication or scope errors.
2. Send the operator's text as `question` to `POST /api/ask-posnic/ask`. Preserve `conversation_id` for follow-ups within that session. Model output must never supply an arbitrary endpoint or credentials.
3. Show the returned report, clarification or review. Use the existing POS confirmation flow. Recheck authorization at execution. A successful preview is not evidence of a completed payment or sale.
4. If a payment outcome is uncertain, check the original request in POS. Do not create a second request to resolve a timeout.

## Catalog search in sale and purchase drafts

Use the authenticated POST endpoints `/api/ask-posnic/cash-sales/search` and
`/api/ask-posnic/purchases/search` with a JSON body such as `{"query":"004201"}`.
The picker searches exact item IDs, SKU fields, primary and alternate barcodes,
short codes and PLUs before partial names and variants. The indexed lookup tries
the supplied spelling, uppercase and lowercase together. It preserves leading zeroes. A canonical integer can also match a legacy numeric
code. When an exact code matches, results are limited to eligible exact matches.
Each page has up to eight choices. When the response includes `next_after`,
send its value as `after` with the same query for the next page. Start over
when the query or outlet changes. A stale or unavailable cursor returns 409.
Results reflect current availability and are ordered by name and item ID. Never interpret a result as a completed sale
or automatically pick the first of several matches. Use the current outlet and
revalidate the selection and price through the normal draft and approval flow.

The Item model declares seven non-unique partial indexes for exact codes.
Verify their creation in each target database before relying on indexed latency.
Partial text matching can still scan the catalog. Index storage and write costs
vary with the proportion of products that have each field.

To reproduce the catalog benchmark from the API directory, set
`ASSIST_CATALOG_SCALE` to a private JSON output path and run
`node --test --test-name-pattern="outlet catalog scale" tests/ai-assist/workflows.test.cjs`.
The suite uses a disposable local database. It includes 32 operators, one and
four simultaneous requests, 100 through 100,000 products, real HTTP middleware
and database execution plans. Use `ASSIST_SCALE_BASELINE=1` only with the test
files copied onto the earlier revision without the code indexes. That flag
changes the assertions and sample count. It does not disable indexes.

## Verifying interrupted approvals

If a confirmation response is lost, the widget reads the action status with the current session. It never automatically repeats the confirmation. Check the returned action against the approved draft and the stored record before showing success. A missing or conflicting result requires review. Check the original record before starting another action.

For a supplier return, the receiving service records a server-supplied action ID with the final totals. Recovery checks the receipt, quantities and credit before acknowledging the action. For quotations and stock counts, recovery checks the stored lines against the reviewed lines. Keep these checks inside the authenticated POS service for future clients.

From `api`, set `ASSIST_REPLY_WEB` to a private evidence directory and run `node --test --test-name-pattern="approval readback" tests/ai-assist/workflows.test.cjs`. The browser test drops the successful response and checks that a double click produces one confirmation, one status read and one recorded effect.

## Supplier returns by receipt number

Use the signed-in Assist question endpoint to review a return. For example, “Return two filter coffee from purchase receipt #GRN-00320” looks up the recorded purchase ID or receipt number in the current outlet. Matching ignores case and preserves leading zeros. Ambiguous or missing numbers lead to Purchases. They never select the latest delivery automatically.

The approval covers the reviewed quantities, recorded line credits and any known balance allocation. Excess credit is separate from a cash refund. On confirmation, the normal POS return service records the movement. Assist checks the saved return lines and credit split before reporting completion. If confirmation is interrupted, check Purchases before creating another return.

For requirement 5.16, set `SUPPLIER_RETURN_WEB` to an existing output directory and `ASSIST_BROWSER_BIN` to Chrome. From `api`, run `node --test --test-name-pattern="supplier return|purchase return|returns on different purchase" tests/ai-assist/workflows.test.cjs`. The test uses isolated records, checks the report behind View return details and captures review, approval and saved states.

## Receipt printing and interrupted jobs

AI Assist checks the current receipt through the signed-in print endpoint and loads the sale again through the POS API. Only the POS receipt designer sends the job. A change to read-only mode during preparation stops pending dispatch. “Print requested” acknowledges the software handoff. Verify paper output at the printer. When some printers accepted a job, check those devices individually before requesting a new copy.

Run the browser check from `api` with `ASSIST_PRINT_WEB` set to an existing evidence directory and `ASSIST_BROWSER_BIN` pointing to Chrome. Run `node --test --test-name-pattern="receipt dispatch|receipt printing scopes|sale view and invoice" tests/ai-assist/workflows.test.cjs`. This uses disposable records and a simulated desktop print bridge. No physical print is sent.

## Checking a setting after an interrupted save

Use the authenticated Assist question endpoint with “Check receipt footer”, “Is auto print on?” or “Show the current response language”. A `setting_status` response reports the effective value and scope. It grants no approval. If the connection drops after submission, check the current value before requesting a fresh review. A matching value confirms current state only. It cannot identify who made a change. The receipt settings apply to the current outlet and the response language applies across the account.

## Settings approvals

For response language, receipt footer and automatic receipt printing, show the returned question before offering Apply change. Only on confirmation, PATCH the allowlisted route from `setting_review` with its exact payload and the three fields of `setting_approval` at the top level. Use the original login and outlet. Keep this proof in memory only. Exclude it from transcripts, connector responses to models, logs and analytics.

Only show success when the PATCH response includes `data.confirmation` with numeric `schema` 1, the same `route`, the reviewed `outlet` and exact typed `value`. For example, disabling automatic printing returns the boolean `false`. A missing or mismatched confirmation can follow a committed write. Check the effective setting before submitting another request. Run the `setting readback` tests to exercise this case.

A new proposal for the same setting replaces the prior one for this login. The server checks the value, operator, outlet, conversation, current access and five-minute expiry, then claims the approval once. History can be disabled. If the request fails or delivery is uncertain, check the current setting before requesting a fresh approval. Never retry the same credential. Run the workflow tests matching `setting approval` with `ASSIST_SETTING_PROOF` and `ASSIST_SETTING_WEB` pointing to a private evidence directory for API and browser checks.

## Restaurant activation

An authorised Cloud operator can request activation through chat. A review includes the active outlet, conversation and a single-use `restaurant_review` value. Show the change and require explicit approval. Submit that value as `review_token` with `review_outlet` and `conversation_id` to `POST /api/ask-posnic/restaurant/enable` under the same login. Keep the value out of prompts, logs and saved history.

The latest review expires after five minutes even with chat history disabled. After an expired review, interrupted request or change of access, check Features before requesting a fresh review. The response must confirm the same `enabled_outlet` before enabling local navigation. To repeat the browser checks set `ASSIST_FEATURE_WEB` to a private output folder and run the workflow tests matching `Restaurant activation`.

## AI usage and shop limits

The outlet's monthly limit covers use of its own key. Managed calls share
the same feature ledger. Each write increments gross and attributed usage
atomically, with separate counters for managed calls, time and precise cost.
The budget check subtracts only that managed portion. A historical row's
last payer cannot identify who paid for each call. Unattributed usage
continues to count until the monthly window rolls over.

The authenticated `GET /api/items/aiSpend` response keeps `total` as the
rounded recorded estimate. The `budget` object reports the UTC month and
amounts in the outlet currency. Its `counted` amount includes `recorded`,
active `pending` reservations, `unconfirmed_voice` and optional
`unconfirmed_requests` (zero when absent). A timeout or inconsistent
token statement from a capped text or embedding call leaves its reservation
counted once for the month. The unconfirmed amount is an estimate. Check
the provider account before repeating a request. A definite rejection
releases the reservation. The current `remaining` amount
is null without a limit. Even a positive balance may be too small for the
next request's reservation. Check `exhausted` before displaying a full meter.
The provider's invoice determines actual charges.

If `unavailable` is true, hide old figures and offer a retry. Do not interpret
empty features as a zero balance in this state. Discard stale responses after
an outlet change or newer refresh.

From api, run `node --test --test-name-pattern="monthly AI spend under|monthly budget retries|shop cap separates|AI usage meter renders|silent voice recovery|concurrent capped shop" tests/ai-assist/workflows.test.cjs`
with ASSIST_PAYER_DIR set to an empty evidence directory and ASSIST_BROWSER_BIN
pointing to Chrome. The benchmark records local HTTP durations at concurrency
four under pending, unavailable and released conditions. The browser replays
test responses and a managed-only compatibility fixture.
The optional concurrent receipt test writes ASSIST_LOAD_PROOF. It uses controlled
responses unless ASSIST_LOAD_PROVIDER is bedrock, which incurs provider charges.

## Schedule activity

On Cloud, owners with settings access can ask “Show my schedules” for the
current state and next run. “Show my schedule history” lists recorded events
across their own schedules in the active outlet. Use “Which scheduled reports
failed?” to review preparation issues and unconfirmed deliveries. “Which
scheduled reports were sent?” lists provider submissions. It cannot establish
whether a recipient received or read a message.

The view uses the account time zone with UTC as a fallback. Each schedule
retains up to 50 events. A response shows at most 100 matching rows, newest
first for activity. A number beside a report identifies it within the current
snapshot. Earlier failures can remain after a successful retry. The manager
opens the Schedules tab for review. Viewing or filtering never requests a
new run, retries delivery or changes approval.

To reproduce with isolated records, set `ASSIST_ACTIVITY_WEB` and
`ASSIST_MANAGER_WEB` to an existing private output directory and run from
`api` with Chrome available.

```
node --test --test-name-pattern="schedule activity shows|a recurring report requires approval|managing saved reports|chat opens the saved schedules" tests/ai-assist/workflows.test.cjs
```

Set `ASSIST_ACTIVITY_BENCH` to a private output folder and run the workflow
matching `schedule activity orders` for a separate loopback benchmark. It
includes the first request and measures 40 sequential authenticated API
calls through JSON decoding. It checks all 100 returned events on each call.
The p50, p95 and p99 figures use nearest ranks. No external provider runs.

## Pricing review and downloads

The margin review is a read-only scenario for the active outlet. The target
in `bps` is in basis points. For example, 2500 means a gross margin of 25%.
The detailed table carries `marginScenario` with currency, decimal precision,
a full-report note and the combined count of suggestions and items needing
review. Products already meeting the target do not enter that count.

The initial table contains at most 50 products. Load all products before
downloading a filtered selection. Search works with either status filter.
An item above its MRP stays in Needs review with no proposed increase.
The full CSV includes both groups regardless of the current filter.

Each signed-in `reports/catalog` request rechecks permissions. Margin and
valuation pages return aligned item IDs. Compare the ordered rows with the
fingerprints from the original response before displaying more rows or
downloading files. A changed target, missing page or changed price requires
a fresh review. Older pricing chats without scenario metadata require a new
review before download. Use HTTPS or localhost for the browser hash check.

From api, set `REC_WEB` and `MARGIN_PROOF` to separate JSON paths in a private
test folder and run
`node --test --test-name-pattern="margin filters reconcile|pricing recommendations reconcile" tests/ai-assist/workflows.test.cjs`.
Set `AXE_CORE_PATH` to the local axe-core browser bundle for the accessibility checks.

## Interactive report validation

The widget checks each versioned report before showing the answer, summary
or actions. This applies to a single table, grouped tables and the category
breakdown of a stock valuation, including when history is opened. If any
section is invalid, rerun the report. An outstanding order report may still
offer the fixed Purchase Orders destination. No rejected rows are used to
build links or exports.

The version 3 capability response describes `stockValuation` metadata,
page fingerprints and row bindings in the report's output schema. Consumers
must also compare counts, currencies and decimal scale with the actual rows.

Stock valuation previews use one unique item ID per row and the outlet's
declared precision (zero to four decimal places). An em dash means unavailable.
Zero is a measured value. The browser checks each 200-item page against the
original SHA-256 fingerprint over the column labels and ordered ID/row pairs,
checks the continuation key and matches the ranked preview by ID. Search and
both CSV paths discard an incomplete or changed snapshot. Use HTTPS or
localhost for Web Crypto. This consistency check cannot replace authentication
or the API's outlet and financial permission checks.

Set `VAL_DETAIL_DIR` to a private output directory and run
`node --test --test-name-pattern="full valuation search" tests/ai-assist/workflows.test.cjs`
from api. The test exercises 203 synthetic products, changes a price in the
test outlet and independently simulates an inconsistent second page on load
and export. The presentation suite also checks malformed preview responses.


Run the following from `api` with Chrome available. Set `ASSIST_BROWSER_BIN`
to the installed executable if needed. Set `ASSIST_SINGLE_WEB` to an existing
private output folder for captures at 320, 390, 768 and 1440 pixels.

```
node --test --test-name-pattern="report contract rejects incomplete" tests/ai-assist/presentation.test.cjs
```

The registry test exercises shared envelope validation for each report.
Domain calculations and approval flows require their own workflow tests.

## Cash checkout and selling units

For POS cash previews, the catalog resolves exact product names before using a selling unit to narrow a search. A count can precede the product or follow it in spoken form. Repeated name and number pairs support counter shorthand. A lone numeric suffix stays in the product name.

If the outlet has the product but cannot supply the requested unit, the clarification response can include `item_picker.requestedUnit` and a `unit` on each choice. Display both. A replacement keeps the numeric count and all other lines. Never infer a conversion ratio. Submit the selected ID for a new preview, display `receipt_summary.lines[].unit` when present and confirm only the reviewed basket. A changed catalog unit invalidates confirmation. Retry the same review ID if the outcome is uncertain.

## Receipt pricing

For `pricing_version: 1`, each `line_total` already includes line tax and line discounts. Sum the displayed lines in minor currency units, add the signed `line_adjustment`, subtract `discount_value` if present and add signed outlet `rounding`. The result must equal `total`. Tax is informational and must never be added again. A rounded total may differ from the sum of displayed lines even when whole-unit rounding is disabled.

Keep pricing fields read-only. When amounts conflict, show the operator a warning and request a fresh review before confirmation. Never post a browser-calculated replacement amount. Older unversioned responses may omit line amounts and show only unit prices.

## Google usage and budgets

An empty model name on the native Google adapter selects `gemini-3.1-flash-lite`.
Explicit model IDs stay unchanged. Check [model availability](https://ai.google.dev/gemini-api/docs/deprecations) before selecting a legacy ID.

The spending meter uses [standard text and image prices](https://ai.google.dev/gemini-api/docs/pricing) checked on 18 December 2026.
The estimated USD costs per million input and output tokens are $0.25 and $1.50 for 3.1 Flash-Lite, and $0.10 and $0.40 for 2.5 Flash-Lite.
Other Google models use the existing fallback estimate. Actual billing depends on the provider account and discounts.

Prompt tokens include cached inputs. Tool prompt tokens are additional input.
Reasoning and candidate tokens both count as output. Only answer text goes to the shop.
When a capped response has incomplete or inconsistent usage, its reservation remains pending.
A valid usage statement still counts when there is no usable answer.
See [GenerateContent usage fields](https://ai.google.dev/api/generate-content#UsageMetadata).

## Follow up on receipt volume

Ask “How many bills today?” and then “And yesterday?” to change the date.
“Only cash” keeps that date and counts paid cash-only receipts. “Card instead” changes the payment filter.
“All payment methods” clears it. “How much?” shows revenue separately for each currency.
“Just the count” returns to the number of receipts in the same window.

These follow-ups depend on retained conversation history. Each turn checks current access and runs a new query.
A count combines receipt numbers across currencies and has no revenue download.

## Declare report units

Use a nonblank heading for every column. Column zero identifies the row.
The optional `chartColumn`, `percentageColumn` and `currencyColumn` fields use integer indices starting at one for the remaining columns.
A chart may plot either amounts or percentages. A single column cannot represent both.
Supply `currencyDigits` from zero to four when assigning a currency column.

An invalid section withholds the report and its download, including on replay.
Correct the producer and request a fresh report. The CSV stores shares as numbers under a percentage heading and preserves currency precision.

## Queue a question while AI Assist is busy

Each waiting question keeps its model and reasoning level. Changing the picker affects new questions.
Edit the text in the queue and save, or press Escape to discard the edit. Remove a question to skip it.
Waiting time measures the current request. It is not a completion estimate.

A saved selection never grants access. If model access is withdrawn, the server rejects the request.
Check the remaining questions before resuming. Suspending the employee clears the draft and pending work.

For receipt volume, ask “How many bills today?” or “Count receipts for last week”.
Counts combine posted receipts across currencies in the permitted outlet and period without adding money across currencies.

## Choose a model and reasoning level

Search the model menu by name, provider or account. The account description
distinguishes shop models from models managed by Posnic. Selecting a result
uses the last supported level for that model. To choose both together, use
**Effort** on a search result, or focus the result and press Right Arrow.
Only levels supported by the selected model are shown. Choose **Default**
to omit the effort parameter. Use Escape or the back button to return to the
filtered results without changing your selection.

Preferences belong to the current user and outlet in this tab. They do not
grant access. The API checks the current assignment and allowed effort on
every request. When browser storage is unavailable, choices can still be
used until the page reloads.

## Gross profit in business performance

Choose **Show profit calculation** beneath the daily sales figures. The calculation
uses the recorded sales less their tax, then subtracts the recorded cost of the
goods sold. Operating expenses are excluded. A negative result represents a loss.
Missing purchase costs leave the calculation unavailable for that currency.
Check the affected receipts and run the report again.

The read-only daily presentation includes `profitBasis` version 1 when the cost
is reliable. The fields `sales`, `tax`, `revenue` and `cogs` are decimal strings
at the recorded currency precision. Both the API and widget reconcile the basis
to daily amounts, receipt counts and gross profit before showing the result.
Older profit cards without a basis require a fresh report.

## Repricing selected items

For an existing cash sale review, send each selected line in `lines_text` as
`2 x @item:<24 hex digits>` with the current review ID and revision. Keep typed
names and SKUs as text until resolved. The server loads the selected IDs together
under the current company, outlet and selling channel and prices them again.
Repeated IDs merge in first appearance order. The selection never authorizes
a sale or reserves inventory.

On an unavailable selected product, `POST /ask-posnic/cash-sales/calculate`
and `POST /ask-posnic/cash-sales/preview` can return `unavailable_line` in the
error envelope. This is a one-based position in the submitted lines, from 1
through 30. Discard stale responses after edits. Clear the previous total and
offer to focus that line so the cashier can correct it before continuing.

## Split payments

An operator can specify each amount or ask to split a sale evenly across enabled methods. The outlet total is divided in minor units. Leftover units go to the first methods in the requested order. A sale too small to fund every method requires a different selection. Repeated aliases for the same payment method are rejected.

In the split editor, **Split evenly** fills empty amounts. If a cashier has entered part of the payment, the button divides only the balance among the remaining empty rows. Review the amounts before confirming. The server checks pricing, currency, payment methods and the receipt revision again. Editing the basket keeps the reviewed amounts and requires reconciliation if the total changes.

## Cash Book expense corrections

Use `POST /ask-posnic/expenses/decision` in the current signed-in outlet. For a correction, submit `decision: "revise"`, the pending `review`, its complete unchanged `preview`, and the new `category` and decimal `amount` as strings. The API applies the same currency, category, access and expiry checks as the original expense. Only a pending review can be replaced.

Use the returned `expense_review` and `presentation` for a fresh operator approval. The previous review is superseded. A correction never posts a debit. If the replacement cannot be verified, check Cash Book and request a fresh review. After an uncertain approval, use `verify` with the approved review and its exact preview. Never submit a replacement to resolve an uncertain posting.

## Future connector

An MCP adapter can use this catalog for discovery after delegated authorization is implemented. The parameters describe planner input, not a generic execution API. The adapter must keep credentials outside prompts, validate inputs on the server, respect signed reviews, and independently verify mutations. External MCP and OAuth access are not enabled by this endpoint.

### Refund balances in AI Assist

The signed-in receipt refund preview supplies each open line's current
`quantity` and, when the line can be reconciled, `purchased` and `returned`.
The native sale service derives these figures from remaining quantities and
return records using the same line keys and three-decimal precision used for
over-return checks. Fully returned lines are excluded from selection. Older
servers can omit history. Never infer zero prior returns from a missing field.

Use the opaque line key for selection. After a partial return, request a fresh
preview before the next confirmation. The server retains authority over the
amount, receipt version, approval and allowed quantities. Display balances
are informational and must never be submitted as authority for a refund.

### Damaged goods in web and mobile refund reviews

For a damaged return from the latest sale, AI Assist starts with zero units
selected. Choose the returned quantities and review each line's condition.
For a mixed-condition SKU, return the damaged quantity first and start a new
review for the sellable units. Separate damaged goods physically. This flow
does not create a disposal order or a separate loss journal.

The existing receipt refund preview accepts `condition: "damaged"` on selected
lines. Omit the field for ordinary returns. Check `can_mark_damaged` before
offering the option. On a quantity-only chooser, `stock_effects` is empty.
A priced review includes the line key, tracking flag, damage flag and planned
restock in inventory units. Require a fresh preview after edits. A damaged
return needs item write access in addition to normal refund authority.
The mobile app advertises `client.refund_conditions: true` together with
`client.surface: "mobile"` on the question and refund previews. Older mobile
clients should use the web review. The capability flag only describes the UI.
The server checks permissions independently and binds mobile reviews to the
register. Use `damage_requested` to initialise the selection, send only
positive quantities, and verify each `items[].damaged_key` and quantity
against the selection. The same markers appear in the recovery summary.
A mismatched preview must never offer confirmation.

Confirmation uses the server-held review. Damaged units are excluded from
restocking and marked in the saved return and refund audit. A changed tracking
policy invalidates the reviewed effect. Reconcile uncertain responses through
refund status before retrying the same confirmation.

## Resolve ambiguous stock and price enquiries

When `POST /api/ask-posnic/ask` returns `data.basket_picker`, show the choices by name and code. To search beyond the initial suggestions, send `{"query":"Mango"}` to `POST /api/ask-posnic/reports/item-options` with the current session. Read `data.choices`. For another page send the same query with `after` set to `data.next_after`. Stop when the cursor is absent. Reset pagination when the search changes.

Copy the picker’s lines. Replace only the zero-based `line` with `<quantity> x @item:<id>` using the chosen ID. Send the visible question, conversation ID and `basket_selection` to the ask endpoint. Pass the original `enquiry` (stock, availability, alternatives or price) and the updated `lines` joined with newlines. Handle another picker if another line needs clarification. The server rechecks access and reads the current catalog. Selection cannot authorize checkout or reserve inventory.

## Check a replacement without changing stock

A live `item_availability` answer can include `replacements.basket` (ordered product IDs and quantities) and `replacements.options` in the order shown in the alternatives table. Each option identifies the requested product (`original`), proposed product (`id`), names (`from`, `to`) and quantity (`qty`). Present the requested quantity and both product names before asking the user to choose. Pack sizes can differ.

Replace only the selected original ID in a copy of the basket. Submit the resulting lines through `basket_selection` with `enquiry` set to `availability`. With stored conversations, the user can also say “Use the second alternative” immediately after the list. The server checks current stock again. It preserves the selected product identity if the ranking changes. A missing or inactive item needs a fresh choice.

This step does not reserve inventory, create a sale or accept payment. A separate sale request uses the normal role checks and checkout review. Show the updated total before confirming payment.
