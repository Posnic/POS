# Using AI Assist from a POS client

Fetch [the OpenAPI reference](./openapi.json) from the same POS installation to discover its version's route inventory. Use the shop's HTTPS origin plus `/api` as the Cloud API root. A desktop integration should use its running installation's API address. The OpenAPI file's sample localhost address is installation-specific. Some operations list only a method and path. Use a documented request contract or open the POS form when inputs are unknown.

## Connect as the operator

Send the current operator's POS JWT in the HTTP Authorization header using the Bearer scheme. Keep it in the calling application. The credential for the shop's AI provider is used separately by the POS server. The model receives the relevant prompt and retrieved content. It does not need the POS JWT or provider credential in its prompt.

Paired Mobile POS clients send `X-Posnic-Assist-Scope` on every AI Assist request, including status lookups. Join the bootstrap shop's `id`, `branchId` and `staffId` with literal dots in that order. The server compares the value with the authenticated context before dispatch. The header grants no permissions. On HTTP 403 with `ASSIST_PAIRING_CHANGED`, reconnect to the original account and outlet and check the pending receipt before attempting another payment. Older clients can omit the header and still require their normal signed session. Deploy the API and its CORS configuration before upgrading paired clients.

### When access changes

| Response | What the client should do |
| --- | --- |
| HTTP 401 | Stop the operation and sign in again. Verify any pending transaction before retrying. |
| HTTP 403 with `ASSIST_OPERATOR_INACTIVE` | Stop submitting requests. Ask the shop administrator to check the employee account. |
| HTTP 403 with `ASSIST_PAIRING_CHANGED` | Reconnect to the original shop, outlet and employee. Check the original operation's status before resubmitting. |
| Other HTTP 403 | Show the returned permission message. Refresh access and available capabilities before offering another action. |

The current POS account type determines role access. A legacy role applies only when the account lacks a current type. The server checks employee status again after model provider calls and before authorising scheduled reports. Discard stale setup forms when access changes.

New AI Assist write routes require write mode by default. Register exceptions for an exact method and path only after checking the operation's effects. Keep module permissions, outlet checks and approval validation in the service. The same rules apply to future connectors.

### Start a conversation

1. Call `GET /ask-posnic/access` relative to the API root. Read the edition, Cloud entitlement, access mode, and visible model choices from `data`.
2. For a shop-connected model, use the exact `id` from `data.models.shop`. Staff-assigned models appear in `data.models.assigned`. Send the selected ID as `assist_model`. Use `standard` for the included model.
3. Send a JSON question to `POST /ask-posnic/ask`. The question is limited to 1,000 characters. Carry the returned `data.conversation_id` into the next question when present.

```json
{"question":"How do I import items from a CSV?","assist_model":"standard"}
```

AI Assist retrieves published Posnic guidance and approved shop knowledge within the operator's scope. Exact guide matches can be answered directly. When it generates a grounded answer, it supplies relevant passages to the selected provider. Selecting a shop model preserves the same knowledge access and action permissions. The public reference contains product contracts. Customer records, private staff documents and conversations stay behind their existing access controls.

For document-assisted drafts, send the same selection as `assist_model` to `POST /ask-posnic/actions/format-document-text` along with `type` (`sale_draft` or `purchase_order`) and up to 6,000 characters of locally extracted item text. Review the proposed lines before recording the transaction.

## Review and recover a quotation

For walk-in or named quotations, give a quantity before each product. For example, “Create a quotation for 2 x Tea and 3 x Coffee” prepares two lines. The chat response includes the approval token in `sale_review` and the displayed draft in `quotation_review`. Check the draft ID, outlet, expiry, type and payload against the review before showing approval. Only the API validates the signature. Never log the approval token.

After a lost confirmation response, look up `GET /ask-posnic/actions/{id}` using the original sign-in and outlet. A saved quotation is a draft for checkout. It does not receive payment or move stock. A mismatch in line taxes, amounts, customer or pricing terms requires review even when the grand total still balances. A campaign or supplier message must also match its approved draft and remain unsent. Do not submit a second approval to resolve an uncertain result.

The shop must still allow the action and the operator must retain the corresponding module permission. On HTTP 403, remove the recovery controls and refresh the list. Keep the original action ID for a later status check.

In read-only mode, the status endpoint verifies saved records without changing the draft or offering another approval. It can restore a missing audit entry for a verified completion. A verified record can therefore appear complete while its entry in Recent actions still says it needs review. A subsequent status check with write access can reconcile the entry. An unconfirmed draft can still have status `pending` after expiry. Use `review_blocked` to explain why approval is unavailable. `expired` takes precedence over `read_only`. Only offer to reopen or resume when the latest response explicitly sets `reopenable` or `resumable` to true.

## Browse knowledge sources

Use `GET /ask-posnic/documents?library=shop` for the shop's own sources and `GET /ask-posnic/documents?library=shared` for imported Posnic guides. Both use the signed-in shop. The shared list covers guides already imported into this shop. It does not query the Intranet directly.

When a help question matches several FAQ titles after normalization, AI Assist prefers a published shop answer over an imported guide. Within each library the most recent publication wins, with the highest document ID breaking ties. Only customer-visible sources qualify. Retiring an answer lets the next eligible FAQ take its place on the next lookup.

To read a shop citation, send its `revision`, `chunk` and `source_version` to `GET /ask-posnic/documents/{id}` under the current sign-in. A 404 means the cited source is unavailable or changed, even if a replacement kept the same revision. A 403 means Help is unavailable to this user. Display the returned page sections when present, otherwise display the article text. Hosted and historical citations without a source version are labels only. The source version cannot authorize publication.

Each page returns up to eight source summaries in `data`, ordered by descending document ID. When `next` contains an ID, pass it as `before` on the next request. Stop at `next: null`. Keep a separate cursor history for each library. To filter titles, add a URL-encoded `search` value of up to 120 characters. Search ignores case and treats punctuation literally. Reset both cursor histories when the search or signed-in context changes.

For example, `GET /ask-posnic/documents?library=shop&search=Tea%20%5B500%5D` finds shop titles containing “Tea [500]”. The legacy request without query parameters still returns at most 200 recently updated sources across both libraries.

Staff need Help access and see published customer-facing sources only. Open a source with `GET /ask-posnic/documents/{id}`. An administrator can review drafts and internal sources with `?review=1` even when Help is disabled. A 403 means the client should clear the affected list and refresh access. A 404 means the requested source is unavailable. Uploads create drafts and recheck permissions after extraction.

### Review a publication change

Request `GET /ask-posnic/documents/{id}?review=1` as an administrator. Display the returned text, status and revision. After an explicit decision, send `PATCH /ask-posnic/documents/{id}/status` with the desired `status` and the unchanged `review_version` from the review response. The version identifies the displayed source even if an import reuses a revision label. Every status change requires this value. Clients that omit it receive HTTP 428 and must open the review before submitting a decision. Malformed values return HTTP 400. A successful decision consumes the version.

On HTTP 409, reopen the source and ask for a fresh decision. Do not retry the old decision against a new version. Keep the current library page and search when refreshing the row. Source responses use `Cache-Control: private, no-store`.

## Manage shop models

A Cloud shop administrator with branch write permission can manage the shop’s connections in AI Assist settings. Keep the included model and centrally assigned models separate. The controls below apply to customer-owned connections.

1. Read `data.models` from `GET /ask-posnic/access`. Use `canConfigure` to decide whether to display management controls. Use `configured` for settings, including hidden entries, and `shop` for choices available in chat.
2. Load choices with `POST /ask-posnic/shop-models/catalog`. Supply `provider` and, for OpenAI or Anthropic, the API key in `key`. OpenRouter has a public catalog. For `compatible`, supply the key and a server-approved `endpoint`. Keep keys out of URLs, chat, logs and browser storage.
3. Connect with `POST /ask-posnic/shop-models` using the provider, selected `model`, key and applicable endpoint. OpenRouter also supports an authorization `code` and PKCE `verifier` instead of the manual key. The connection test can incur a provider charge. Optional `maxTokens` accepts 32–4000 and `timeout` accepts 5–90 seconds.
4. Use the 32-character suffix after `shop-` in the model ID for `PATCH /ask-posnic/shop-models/{id}`. Send one `action` of `show`, `hide`, `default` or `included`. Hiding the default restores the included model for new chats.
5. After explicit confirmation, `DELETE /ask-posnic/shop-models/{id}` disconnects the credential for this shop. Disconnecting clears its visibility and default preference. Reconnecting the same model makes it visible again. Select it as default separately if needed. A missing or inaccessible model returns 404. On a conflict or lost response, reload access before deciding whether to retry.

## Review a retail cash sale

1. With Cloud action access and sale write permission, call `POST /ask-posnic/cash-sales/preview` with JSON such as `{"lines_text":"1 x DEMO-COKE-300"}`, using an actual sellable SKU for this outlet.
2. Present the returned `data.receipt_summary` and ask whether the operator received the cash. Retain `data.cash_review` and `data.revision`. A refusal or cancellation ends the operation before payment.
3. On confirmation, call `POST /ask-posnic/cash-sales/{cash_review}/confirm` with the returned revision in the JSON body. Use the server's saved receipt details for subsequent viewing or printing. For an expired or stale review that has never been submitted, start a fresh preview. If payment may have been submitted, check the existing receipt first.

### Interrupted checkout and stock history

For a split payment, use the exact method names from `receipt_summary.split_choices`. Send the review back to `POST /ask-posnic/cash-sales/preview`, for example `{"review_id":"<cash_review>","revision":0,"split_payments":[{"method":"Cash","amount":"30.50"},{"method":"Card","amount":"59.50"}]}` for a 90.00 bill. Compare the returned allocation and total before showing the next revision for approval. If a cart edit returns `split_draft` or the status is `payment_required`, the previous amounts are unconfirmed. Rebalance them or select a permitted single method. Confirm the reviewed split with only the new revision, omitting `cash_received`. Never submit the payment amounts again during recovery.

If the reply is lost, keep the original review ID and revision. Call `POST /ask-posnic/cash-sales/{cash_review}/status` with the original revision. A `processing` result means the outcome is still pending. A `recorded` result supplies the verified receipt. Never start a second checkout or take another payment to resolve a missing reply.

If confirmation returns `CHECKOUT_VERIFY_STOCK` or status returns `verify_stock`, show the saved bill number when provided. Only offer **Restore stock history** when `can_repair_stock` is true. After the operator chooses it, call `POST /ask-posnic/cash-sales/{cash_review}/repair-stock` with the original revision, for example `{"revision":0}`. For an interrupted hold, also include `"hold":true`. Keep the same authenticated operator and outlet. The server verifies the original bill and retries only its missing movement records. No payment, product or quantity fields are accepted.

If history remains unavailable, keep the warning visible. A retry must use the same review. For a changed bill, an expired review or a stock deduction that cannot be verified, compare Sales History and the item movements with an authorised manager. Never compensate by entering another sale.

Restaurant orders use the restaurant ticket preview and confirmation operations, then the outlet's payment workflow. Community users can ask how to perform these tasks. Cloud actions require the applicable POS permission, feature, outlet and approval mode. Stop on a permission denial. Use the supported POS operations for writes and the local print interface for device actions.

External AI clients need an authenticated POS integration capable of calling these endpoints. Reading this guide does not connect a personal ChatGPT, Claude or Gemini account to a shop.

## Hold a sale and resume it later

When the reviewed cart includes `receipt_summary.can_hold: true`, choose **Hold sale**
or type “park this sale”. Confirm the reservation with **Confirm hold**. **Back to
checkout** keeps the cart and restores the payment controls. Holding reduces
available stock for tracked products. The sale stays unpaid and excluded from
recorded sales until the operator finishes checkout.

1. Show the reservation warning and obtain explicit approval. Send only the
   reviewed revision to `POST /ask-posnic/cash-sales/{cash_review}/hold`. This
   action uses the same signed-in session and outlet as the review.
2. If the response is lost, retry that same hold with the same revision. Never
   switch to the payment endpoint as a retry. If the review has expired or the
   request returns HTTP 409, check **New Sale → Parked** and **Sales History**
   before starting another sale.
3. Choose **Resume sale** on the card or in chat history. The link opens
   `#/sales/{sales_id}/hold` with the returned document ID. Verify the cart and
   take payment on the POS screen.

When the outlet uses registers, open a register on this device before
holding or completing the sale. The register that takes payment receives the
sale. An earlier shift can close while the cart remains on hold. If payment
is interrupted, check Sales History before retrying. Register close checks
the saved payment and asks for refreshed totals before closing. An interrupted
reservation with no saved payment can take two minutes to clear on close.

If the customer changes the basket on the sale screen, the POS reserves only
the additional stock needed. It releases removed quantities after payment
is saved. If another till takes the last unit, the original cart stays on hold.
Refresh the cart and check availability before resubmitting. If the network
disconnects during payment, check the original sale before creating another
one. With no register, retry the same sale to reconcile a pending edit.

For named bundles, see [Create and recover a product bundle](#create-and-recover-a-product-bundle). Use the native sale screen for payment combinations unavailable in chat. Restaurant orders use the kitchen ticket workflow.

## Replenishment

Use `POST /ask-posnic/ask` with a question such as
"Plan replenishment within a budget of INR 50000" to request a read-only
allocation. The `purchase_budget` result contains quantities, purchase costs
and a remaining allowance in the outlet currency. Send a revised limit in the
same conversation to refresh the plan. The allocation excludes taxes and
shipping. It is independent of the low-stock schedule.

For recurring checks, ask "Prepare purchase orders when stock is low every
Friday at 5 pm". Review the returned `schedule_setup` and timezone before
posting the reviewed fields to `POST /ask-posnic/schedules` with a stable
`request_id` per save. Reuse that ID only when retrying the same request.
For `report: replenishment` omit the destination. The API uses the current
owner's email. The PDF reflects stock at the scheduled check.

For an up-to-date operator review, call `POST /ask-posnic/actions/draft` with
`{"type":"purchase_order","payload":{"source":"low_stock"}}`.
Display the returned orders, costs and items missing a supplier. Only after
explicit approval, post the returned token to `/ask-posnic/actions/confirm`.
A successful response identifies the saved drafts. If inventory or pricing
changed, get a fresh review before requesting approval again.

## Compare staff shifts and estimate commissions

Use the existing question endpoint with the operator's outlet selected. Both reports require access to employee records, financial reports and outlet-wide sales. Check the response on every turn, since access or branch assignments may change.

| Question | Response |
| --- | --- |
| Compare performance across shifts last month | Each seller's clock times, bill count, sales and average bill by currency |
| Calculate employee sales commissions last month | A request for the percentage to apply |
| Use 2.5% | An estimate for each seller and currency over the same period |
| Today | The same rate applied to today's posted sales |

For follow-ups, pass the returned `conversation_id` with the next question. Render `answer` even when no table is returned. Show the column headings, rows and note from `presentation` when present. Keep every row available through pagination and search. A missing estimate can indicate an unresolved refund or an invalid rate.

The shift report matches the recorded seller and sale timestamp to a timecard. Clock-in is inclusive and clock-out is exclusive. A bill outside a shift or in two overlapping shifts is excluded and counted in the summary. The commission report uses the seller independently of timecards. It includes credit sales and applicable tax, uses the remaining sale value after partial returns, and excludes cancelled and fully returned receipts. It rounds once per seller and currency. This estimate does not change payroll or record a payment.

## Review staff activity

Ask for staff attendance, employee activity, sensitive operations, repeated price overrides or the operational audit. Attendance uses shifts starting in the period. Only completed timecards contribute worked minutes. The other reports read the current outlet's audit log. Narrow the date range if more than 500 records match.

Three or more price overrides by the same employee on a local calendar day trigger a review flag. Confirm the circumstances with the employee and check the original receipts before drawing conclusions. A missing approver alone does not show a permission violation.

## Check after-hours sales and denied requests

Ask “Find unusual transactions outside normal business hours last month”. Reply in the same conversation with the outlet’s normal opening hours, such as “9 am to 6 pm” or “18:00 to 02:00”. The first minute of trading is open and the closing minute is closed. A date-only follow-up reuses the interval.

If the till follows the current online ordering schedule, reply “Use online ordering hours”. This can include a lunch closure or different hours on different days. Confirm the schedule still represents the period under review. The report does not reconstruct past schedules.

“Show denied requests today” lists recorded HTTP 403 responses for authenticated operators after outlet validation. The server stores the module, method, response status, time and scoped IDs for these events. The report resolves employee names against the current outlet directory. For a busy period it counts every matching record and lists the latest 500. Search and pagination cover those displayed records. Name a month and year to narrow the period. A follow-up such as “What about September 2026?” keeps the report and switches months. It excludes sign-in failures and cannot establish that an unauthorised operation succeeded. Audit writes run after the response and can fail independently. Treat missing records as a reason to check other evidence before drawing conclusions.

## Review promotions

Ask “Was coupon CLEAR profitable?” or “Was my last promotion profitable?” for a completed coupon with recorded start and end dates at the selected outlet. The latest report chooses the most recent end date. If several offers ended together, include a code. “And before and after?” reuses the selected coupon ID. The reports require full sales and financial visibility. Operators limited to a till session cannot open them.

The report joins non-voided redemptions to posted bills in the same outlet and period. It uses the amount remaining after returns, subtracts tax and deducts recorded cost of goods once. It shows separate currencies. An unmatched receipt or a missing cost prevents a reliable gross profit calculation. The result describes whole bills on which the coupon was used. It cannot establish incremental sales or net campaign profit after advertising and overhead.

“Compare sales before and after a promotion” shows sales excluding tax for the entire outlet in three equal calendar windows. An incomplete window stays pending. A change in turnover can also reflect seasonality, a holiday or other offers.

“Which promotions performed poorly last month?” lists gross losses, break-even results, missing costs and positive results by code and currency. It also identifies dated coupons whose full schedule fell inside the period without recorded uses. The default period is this month. Narrow the dates for more than 50 groups or 10,000 redemptions.

## Group sales

Ask for sales by customer, employee, branch or category. Switch a calendar report with “Now by employee” or “By customer instead”. The customer view includes walk-ins and keeps currencies separate. It excludes inaccessible accounts, so its total can differ from outlet sales. For more than 500 customer and currency groups, choose a shorter period.

## Prepare customer quotations

“Prepare a quote for 2 x QT1 and 3 QT2 for Mina Rao” uses exact customer names and catalog matches. Check the quantities and total before choosing **Approve quotation**. The server rechecks customer visibility and identity, sales permission and item details. Approval saves a draft without recording a payment, sale or stock movement.

## Record a supplier payment already made

This workflow records a payment on an existing purchase. It does not move money. The operator needs supplier payment approval enabled, financial and receiving access, and permission to write purchases in the current outlet.

1. Ask “Show pending supplier payments” or “Record a supplier payment of 45.50 for purchase GR-120”. Only offer the action on a row marked eligible in `paymentRows`. Use the corresponding `orderIds` entry and the report scope signature.
2. Send `id`, `signature`, `amount` as a decimal string and `reference` to `POST /ask-posnic/supplier-payments/review`. The amount is the new payment alone. The reference identifies the existing transfer or receipt.
3. Check the supplier, invoice, currency, reference, previous paid amount, new amount, cumulative paid total and remaining balance against the selected row. Display them before confirmation. Editing invalidates the preview. Keep the signed review token in memory only.
4. On approval, send only `token` to `POST /ask-posnic/supplier-payments/confirm` within five minutes. Compare numeric `paid` and `due` with the approved totals.
5. If the response is lost or inconsistent, submit the same token to `POST /ask-posnic/supplier-payments/status` once. This read-only lookup requires the original operator, outlet, active permissions and latest matching payment event. Require `verified: true` and both expected totals. A matching reference alone is insufficient.
6. For an uncertain result, open the purchase, inspect payment history and refresh balances. Never create a new payment or reference as an automatic retry.

## Receive goods against an open purchase

In AI Assist settings, allow **Receive approved deliveries** for the shop. Staff need Cloud access, an action-enabled role, item and purchase read access, purchase write permission and a tracked outlet. The action always requires a separate confirmation. A supplier invoice must already exist in Purchases. A purchase order on its own does not move stock.

1. Ask “Receive a delivery from Town Supply”. The `purchase_receive` response lists up to 25 recent open purchases for the outlet. Check the supplier and purchase reference. With conversation storage enabled, send a follow-up such as “only from Town Supply” with the returned `conversation_id`. The server checks current permissions and searches open purchases again. History keeps a summary without selectable rows or signatures. Use Purchases for new invoices, untracked goods, returned purchases or ambiguous lines.
2. Send the selected `id` and `signature` to `POST /ask-posnic/deliveries/review`. Render the returned `pending` items with blank quantity inputs. Each `remaining` value is the maximum receivable quantity.
3. Submit the same fields to the review endpoint with `lines` containing the selected `item_id` and a positive decimal string `qty` with up to three fractional digits. Omit goods that did not arrive. Review does not change stock.
4. Show the returned supplier, purchase reference, item names, SKUs and quantities. Discard the token on edit or cancellation. After explicit approval send only the returned `token` to `POST /ask-posnic/deliveries/confirm` within five minutes. Keep tokens out of chat, logs and provider calls.
5. Check `receiving_status`. Expect `Received` only when every pending line was fully received. Otherwise expect `Partial`.
6. If the response is lost or inconsistent, send the original review token once to `POST /ask-posnic/deliveries/status` as `{"token":"<review token>"}`. This lookup makes no stock changes. It requires the original operator, outlet, active permissions and an unexpired review. Accept success only when `data.verified` is true and `data.receiving_status` matches the expected result. The server checks the latest delivery marker, supplier, purchase reference, totals, currency, status and every line against the expected receipt. It also checks that the event has exactly one matching stock movement per selected item with the correct operator, reference, quantity and balance change.
7. If the review expired, another delivery replaced it, or verification fails, keep the outcome uncertain. Check Purchases and the stock log before starting another review. Never automatically resubmit confirmation.

When a purchase changes during approval, refresh the purchase and compare its supplier, total and outstanding quantities with the physical delivery. A 409 conflict can also indicate another operator already received the goods. If a permission was withdrawn, a shop administrator must review access before the operator can resume. A new review requires fresh confirmation.

## GST reports by date

Ask “Generate a GST report for February 2024”, then “What about March 2024?”
or “February 29, 2024”. The window uses the outlet time zone. For numeric
ranges, use ISO dates such as “2024-02-01 to 2024-02-29”. The statement
uses recorded sales tax and eligible purchase credits. It does not file or pay tax.

When the report has tax entries, download the full CSV from the report card.
On mobile, clear the table search before exporting the entire statement.
Web and mobile recheck the figures using `POST /ask-posnic/reports/tax`.
Send the report's original `scope.branch_id` as `report_branch`, its `scope.from`,
`scope.to`, `period` and `tax_export` as `check`. The period for a specific date
window is `custom`. Keep the original ISO timestamps, including milliseconds.
A 403 means the session cannot export that outlet report. A 409 means the
figures changed. Request a new report and review it before downloading.

## Business health

Ask “Generate a business health report last month” to compare the active outlet with the preceding month. Stock valuation and outstanding customer and supplier balances are current snapshots, even for historical reports. Check any exclusions before using the totals. A follow-up such as “This month” keeps the same report and outlet.

Ask “Perform a business health check every month” and use **Review schedule** to check the delivery time before saving. Scheduled reports compare completed periods and go to the current account email. The service rechecks access, stock and visible balances before delivery.

## Compare supplier terms

Ask “Find suppliers with the best purchasing terms” or “Compare vendor payment terms last month”. The report compares the latest received price for each supplier within each product, unit, tax basis and currency. A date range filters receipts. Payment terms always come from the current supplier profile. Update **Payment terms** in the supplier editor. The available options are immediate payment and 7, 15, 30, 45, 60 or 90 days. Invoice due dates remain separate.

The `supplier_terms` response uses the supplier price export. Send `intent`, `period`, `scope.signature` as `signature` and `scope.branch_id` as `report_branch` to `POST /ask-posnic/reports/supplier-prices`. Rerun the report if its signature has changed. Only compare offers with matching units and tax treatment. Confirm current pricing, freight, credit limits and payment dates before placing an order.

## Invoice collections

Ask “Record payment of 35.75 against invoice INV-237”. If the method is missing, the reply lists payment methods. Send the chosen method as the next question in the same conversation. Confirm only after receiving the customer's money. This records a collection in Posnic. It does not initiate a bank transfer or charge a card.

For an `invoice_payment_review`, display the invoice number, currency, method, amount and balance change. The `collection` object carries the request, invoice and outlet IDs. Its `amount` and `due` are integers in hundredths under the invoice service's two-decimal convention. Check that its amounts and method match the displayed row. Reject incomplete or mismatched reviews.

The signed review binds the customer, invoice number, source sale, currency, precision and recorded totals. Changes require a new review. Treat a rejected review as unconfirmed and check the invoice before collecting again. Older tokens without these checks must be replaced by asking for a new review. AI Assist declines amounts that cannot be settled exactly in both the recorded currency and the two-decimal invoice ledger.

Submit `POST /ask-posnic/invoices/payment` with the signed `invoice_payment_review` as `token` and the unchanged `collection` object. Use the original signed-in account and outlet. Keep the token out of logs, provider requests and saved transcripts. The review expires after ten minutes. Dismissing an unsubmitted review sends no payment request.

The reply's `payment_receipt` must match the request ID, invoice ID and branch ID. The response amount and balance use major currency units. Multiply each by 100 and round to check against the review amount and the difference between due and amount. After an interrupted response, retry with the same token and collection. An `already` result refers to the original posting. If the review has expired or the balance changed, inspect the invoice and payment history before considering another collection.

## Catalogue review confirmations

For a structured `catalog_review` with `review_details`, check the outlet and submit the proposal ID as both the route ID and the `review_id` field in `POST /ask-posnic/reviews/:id/confirm`. A mismatch returns HTTP 409 before execution. Verify `confirmed_review`, `catalog_branch`, the action kind and any required item or category identifier before showing success. Retry an interrupted confirmation using the original proposal.

Deploy the API before clients that verify payment receipts or catalogue confirmations. Older clients can still submit their original request bodies. Updated clients need the matching API to verify results.

## Duplicate products

Ask “Find duplicate products” to compare active names in this outlet. Matching ignores case and extra spaces. Check the codes, then ask “Merge SKU TEA-A into SKU TEA-B”. The second SKU stays active. Check the before and after balances and choose **Merge products** only if both rows describe the same physical product.

Use the returned proposal with `POST /ask-posnic/reviews/:id/confirm`. The approval expires after ten minutes. This operation requires item read/write, financial visibility, enabled actions, and a transactional database. It supports simple matching outlet stock records with whole, nonnegative quantities. Different prices, barcodes, shared products and source records with linked sales, purchases or movement history need separate review. The service retires the source, records both movements and preserves the source identifier. Reuse the same approval when recovering a lost response.

## Linked summary trends

A summary metric whose label matches a numeric time-series column shows a sparkline for 3 to 64 consecutive periods. The card keeps its total while the date and selected value appear below. Hover, touch or use the arrow keys on either metric to inspect the same period across the report. Switching between the line, area, scatter plot and table preserves the selection. Partial periods, gaps, missing values, forecasts and all-zero series omit the small graphic. The table and CSV retain the reported values.

## Returning to checkout after a question

During cash review, asking for a report hides the payment controls. Choose **Back to checkout** or type “resume checkout” to check the bill and tender again. Replying “Yes” to the report cannot confirm the sale. If the item editor is open, review or cancel those edits first. The message stays in the composer until you send it again.

This pause is local to the active chat. It does not reserve inventory or extend the server review expiry. Confirmation still uses the original review and revision, subject to current outlet permissions and stock checks.

## Review a saved report from chat

An authenticated Cloud owner with settings access can ask “Show my schedules”
or “Stop my daily sales email”. The `schedule_management` reply counts the
owner's enabled and paused reports at the current outlet. It omits recipients.
The request alone never pauses a report or queues an email.

Check `schedule_owner.user_id` and `schedule_owner.branch_id` against the
active session before showing controls. Reload the owner's reports with
`GET /ask-posnic/schedules?mine=1`. Let the owner choose the report and
confirm the action. Send `revision` from that row's `updated_at` in the JSON
body of `POST /ask-posnic/schedules/:id/pause`, `/resume`, `/run` or
`DELETE /ask-posnic/schedules/:id`. Refresh after each change. A run request
only queues the report. Check delivery history before claiming it was sent.

## Stockout watch delivery

Use the schedules API with `report=stockout_alert` and `frequency=watch`.
The server tracks the last confirmed ledger time and movement ID. Keep the
schedule ID and send the current revision when editing. A settings edit for
the same active watch preserves outstanding movements. Changing the channel
or recipient starts a new interval, as does resuming after a deliberate pause.

The worker checks up to 500 stockouts per page and rechecks the result under
current permissions before delivery, even when empty. A changed page is
retried. Shared product balances cannot establish local replenishment.
An empty check advances silently. A queued message advances only when the
connector confirms delivery. For an uncertain result, verify the provider
receipt before recovery. A completed delivery commits only its prepared
page. A rejected delivery leaves it available for retry. Review leaves the
watch paused until the operator resumes it.

## Scheduled branch reviews

Ask “Review branch performance every week” to prepare a schedule for your account email. For each decline, the PDF compares the current bill count at the prior unrounded average with prior sales. It rounds that hypothetical total once to currency precision and attributes the balance of the change to average bill size. This is a breakdown of the change, not a finding about cause. Each currency stays separate.

The worker reads both completed periods again before delivery. Changes to the set of assigned outlets or to reported figures stop the pending delivery. Preparation retries keep the original period and use the latest authorized figures.

## Comparing profit components

The reconciliation table opens with exact amounts. Select Compare to see the previous and current periods together. Both series share the same scale and zero line. Focus or select a component to inspect the change and its effect on profit. An increase in expenses reduces profit. The CSV retains the two date ranges, currency, values and signed impact. Invalid or incomplete numeric series stay in table view.

## Quote conversion

Ask “Show quote conversion this month” or “How many quotes did we convert last week?” The `quote_funnel` report groups quotes by their creation date in the active outlet. With no date it uses this month. Follow up with another period in the same chat. The report needs Cloud, insights, financial visibility and outlet-wide sales read access. Session-limited users cannot view it, including earlier results.

The denominator includes drafts and declined or cancelled quotes. The second stage includes direct sales and linked draft invoices. Posted sales require a matching receipt in the outlet. The final stage checks full payment and any linked invoice and recorded invoice payment sequence. The report includes later outcomes for the selected quotes. Inconsistent links or payments trigger a warning. The review is limited to 5,000 quotes, with no partial results above that limit.

Bars show each count as a share of all quotes. Selecting a stage also shows its share of the preceding stage. Table and CSV use the original denominator. Open Quotations navigates to the main quotation list.

## Inventory ageing

Ask “Show inventory ageing by stock value” in the authenticated chat. The `stock_ageing` report requires Cloud, insights, financial visibility, item read and stock log access. History checks the current outlet and permissions again. The report is read-only.

The chart estimates current cost by receipt age using FIFO. Web and mobile reconcile the six cost bands with the included total, the oldest band and the unknown-age subtotal at outlet currency precision. A single product may contribute to several bands. Zero-cost stock retains its table. If the bands disagree with the totals, the clients withhold the figures and export until the user runs a fresh report. Each tracked product's on-hand balance is assigned to the newest recorded increases first. Receipt dates use outlet calendar days. Acquisition dates cannot be inferred from an expiry date, a transfer, an opening quantity or a stock count. Those units stay in Unknown age. Purchase reversals stop the reconstruction of earlier layers. A broken balance chain puts the affected balance in Unknown age.

Amounts use current catalog costs. Each product is rounded once to the currency precision, then residual minor units go to the bands with the largest remainders. A product can appear in several bands. Negative or invalid quantities, missing costs and shared balances are excluded with a warning. A review with stock logging enabled supports up to 5,000 tracked products and 50,000 movements. Larger requests stop without showing a partial total. The CSV contains all six displayed bands.

## Weekly sales

Ask “Show weekly sales for the last three weeks” through the authenticated chat API. The `weekly_sales` report defaults to eight completed Monday–Sunday weeks in the outlet time zone. A count can range from 1 to 52. Use the conversation ID for a follow-up such as “What about the last two weeks?”

For a rolling count, “Include this week” keeps the count and replaces the earliest week with the partial current week. “Exclude the current week” returns to completed weeks. The chart offers Line, Area and Table views when adjacent nonnegative points have a visible area. Missing dates interrupt the fill.

Eligible sales series also provide `scatterColumn` for the horizontal transaction count against the amount in `chartColumn`. The widget offers Scatter for three or more periods with varying whole, nonnegative counts. Both axes include zero. Tap a point to see its period, sales and bill count. The previous and next controls step through periods even when points overlap. Switching from a time series or scatter plot to Table opens the page containing the selected source row. A forecast or a missing date has no matching record and leaves the table unselected. Weekly and monthly series containing partial periods omit this option, as do projections.

Each series uses one currency. Week starting dates identify the buckets. A week with no recorded receipts shows zero bills inside a series. A report with no receipts has no chart or CSV. Partial weeks, including weeks clipped by session permissions, are excluded from peak and change comparisons. Sales History opens the existing receipt list.

## Create and recover a product bundle

Ask AI Assist to create a named bundle with quantities and an optional percentage discount.
Review the resolved items before confirming. Creating a bundle leaves stock unchanged.
For `POST /reviews/:id/confirm` under the AI Assist API, send `review_id` from
`proposal`, `catalog_branch` and the entire returned `presentation` as `bundle_review`.
Use the same body on retry. Verify the returned `confirmed_review`, `catalog_branch`,
`catalog_kind: "bundle"` and `intent: "catalog_saved"` before showing success.
Update web and mobile clients alongside the API. Older clients sending an empty
approval body receive HTTP 409 and must refresh before approving.
If confirmation is interrupted, retry the same review. When no definition is saved,
the service resolves the products again and creates the bundle only if they match.
A late original request cannot overwrite the retry. Recovery checks
the saved proposal ID, shop, outlet, creator, name, components and discount before
returning success. A conflicting record requires inspection. Do not create a second
proposal to retry a lost response.

For checkout, ask to sell the named bundle for cash. Check the component quantities
and discount on the receipt before confirming payment. If the set of bundles affected
by a withdrawal or restoration changed since preview, request a fresh review.

## Withdraw and restore a product

Use “Stop selling SKU TEA-R” to withdraw a line and “Put SKU TEA-R back on sale” to offer it again. The operator needs item read and write access. Both actions require a review of the exact product at the selected outlet. Choose the specific variant SKU for a product family. Use Recycle Bin for deleted records.

The `withdraw_product` and `restore_product` tools prepare `archive` and `restore` reviews. Confirmation uses the existing product availability service. Send the original `availability_review` object with `review_id` from the proposal and `catalog_branch`. Keep these values unchanged on retry. The server checks them against the stored proposal before saving or replaying a result. Legacy clients that send an empty body still use the server’s saved proposal. Verify that the returned `itemId` matches the reviewed item. Check `confirmed_review`, `catalog_branch`, `catalog_kind` and the boolean `available_for_sale` against the requested change. Retry an uncertain confirmation with the same proposal ID. After a conflict, check Product availability before starting a new request.

## Merge duplicate products

Ask “Find and merge duplicate products” to list candidates. To preview a specific pair, ask “Merge SKU TEA-A into SKU TEA-B”. When the duplicate report lists just two products, say “Merge them” and choose the SKU to keep, or reply “Keep SKU TEA-B”. The choice opens a preview. If the records have changed, review the updated list. For more than two matches, name both SKUs explicitly. In the explicit command the first SKU will be retired. The second keeps its identity and receives the combined balance. The operator must review both before and after quantities. Only simple, matching outlet products are eligible. The source must have no linked records.

An open inventory adjustment, physical count or transfer involving either product blocks the review. Resolve that work first, then request a fresh preview. The server repeats these checks inside the confirmation transaction. A standalone database cannot commit this operation.

For `merge_items`, submit `review_id` from `proposal`, `catalog_branch` and `merge_rows` from `presentation.rows` exactly as reviewed. Keep the same body on retry. The server rejects missing or changed values even on replay. Older clients must update before approving a merge.

For a confirmed merge, match `confirmed_review` and `catalog_branch` to the preview. Require two verified balances in source and destination order with no skipped rows. If the reply is missing or inconsistent, retry the same review to retrieve its result. Do not create a second merge. Earlier results without a review identity require manual verification in Items.

## Daily sales discounts

Ask “Show daily discounts from 2025-05-01 to 2025-05-03” through the authenticated chat API. The `daily_discounts` report uses original sale dates in the active outlet’s time zone. Use the conversation ID to change periods. The maximum range is 93 days. The current session restricts the range for operators with session filtering.

Each daily row shows the net recorded line and bill discounts and a count of distinct discounted bills. A partially returned sale contributes its remaining discount. Fully returned bills, coupons and redeemed loyalty value are excluded. Never treat a raw percentage as an amount. A period with no discounts has no chart or CSV. Incomplete amounts and conflicting currencies or precision also suppress the totals, with an explanation.

## Daily sales refunds

Ask “Show daily refunds from 2025-05-01 to 2025-05-03” through the existing authenticated chat API. The `daily_refunds` report groups POS returns by local return date, even when the original sale is older. Pass the conversation ID to ask for another period. Daily reports support up to 93 days. A session restriction clips the date range. The scope includes the outlet, timezone and timestamp bounds.

Each presentation row contains the local date, recorded amount and number of return events. A partial return counts once. Dates without returns show zero inside a populated series. For an empty period or inconsistent records, display the answer without a chart or download. Do not interpret an unavailable amount as zero. Use the stated currency and precision. The report does not confirm settlement with a payment processor.

## Review and verify a Cash Book expense

Display the complete `presentation` returned with `expense_review` before requesting approval.
Submit `POST /ask-posnic/expenses/decision` with the signed-in operator’s credentials and the same outlet.

| Decision | Body fields | Result |
| --- | --- | --- |
| `approve` | `review` from `expense_review`, `decision`, and the displayed `presentation` as `preview` | Records a debit or returns the matching daily posting. |
| `verify` | Same review and preview, with `decision` set to `verify` | Checks the existing debit and audits the check. Cannot create a debit. |
| `cancel` | `review` and `decision` | Cancels a pending review. |

Clients must send the original preview for approval and verification. A missing or changed preview returns HTTP 409.
Upgrade the widget and API together. After an incomplete acknowledgement, use `verify` and check the returned review ID, expense ID, `verified: true` and `already: true`.
If verification fails or the review expires, inspect Cash Book before initiating another expense.
The review expires after ten minutes and requires the original operator, permissions, outlet, posting date and currency.

## Review and record a return on mobile

1. Ask for a return by receipt number or ask “Return my latest sale”. When the response has `intent: "sale_return"`, use its `receipt_context` as the sale ID. Show the receipt number and quantities before asking for approval.
2. Send `POST /ask-posnic/receipts/{id}/refund-preview` with `{"client":{"surface":"mobile"}}`. The quote covers all remaining items. Use the returned currency, currency precision and amount. A preview creates no refund or stock movement.
3. For a partial return, repeat the preview with the same client field, the quote’s `expected_return_count` and a `selection` array of objects containing `key` and `quantity`. Copy each key from `available`. Omit zero quantities. Any edit invalidates the previous confirmation in the UI. Present the new `items` and `return_amount`.
4. A missing `review_id` means preview only. If `register_required` is true, resume the register on this device and refresh. Where registers are enabled, the operator needs a single open register for this device that contains the original sale. Handle other drawers through POS Sales History. The shop must allow `sale_refund`, and the operator must have refund permission and write access.
5. After explicit confirmation, send only `{"review_id":"<current review ID>"}` to `POST /ask-posnic/receipts/{id}/refund-confirm`. Use the returned `return_id` and amount to display the recorded return. Before submitting, save only the sale ID, review ID and approved amount in the operator’s scoped checkout journal. If the reply is lost, reopen Assist to call `POST /ask-posnic/receipts/{id}/refund-status` with the same review ID. This read-only check returns the original summary. For `recorded`, show the recorded result and clear the matching journal entry. For `processing`, refresh without confirming. For `ready`, allow an explicit retry of that same review and amount. A duplicate result refers to the original return. Mobile web retains the journal only within the running app. After expiry or loss of the review, check Sales History before attempting another return. A POS return record alone does not prove that funds reached a cardholder.

## Invoice an existing order

Ask “Convert sales order ORD-250 to invoice” using a completed receipt number. Check the payment status, amount, tax and items before choosing **Issue invoice**. Held orders require checkout first. For orders with discounts, extra charges, partial payments or returns, review the original in Sales History.

Deploy the API before updating clients. For quote and booked order approvals send `{token: invoice_review, conversion}` to `POST /ask-posnic/quotes/invoice`. Render the supplied conversion rows, source number, tax and total. Keep the original object intact for approval. The API binds this preview to the signed review and rechecks the persisted links. Verify the returned `conversion_receipt` against the reviewed source, outlet and amounts before opening the invoice. For an uncertain response retry the same approval. On a stale review fetch a new preview for approval. Older clients can omit the conversion object. New quotation approvals also bind the source document, including the customer and line identities. A change to the source requires a fresh review even when the displayed total and timestamp are unchanged. When a saved invoice has different line names, quantities or unit prices, the API refuses to confirm the previous approval. Check the existing invoice before retrying.

Use the signed `invoice_review` token with `POST /ask-posnic/quotes/invoice`. Keep it out of logs and provider calls. Approval requires invoice visibility, sales write and checkout access in this outlet. The invoice links to the booked sale and mirrors its payment status. Never submit the sale or payment again. A changed total needs a fresh review. A repeated approval returns the linked invoice. Invoice numbering reserves a branch sequence and can skip a number after rollback.

### Latest receipt lookup

The sales schema declares a compound index on license, branch_id, date descending and _id descending. Verify that the index has finished building in each target database before relying on the measured latency. Follow the normal index rollout process where automatic schema indexing is disabled. Keep the existing date index for range reports.

The receipt query filters eligible rows first, then orders by date and document ID before calculating display amounts. Tender, employee, collection and unpaid filters retain their original ordering. For a local check set ASSIST_RECEIPT_SCALE to an output JSON path and ASSIST_SCALE_SIZE to 1000, 100000 or 1000000. Run `node --test --test-name-pattern="indexed receipt scale" api/tests/ai-assist/workflows.test.cjs` from the repository root. The fixture uses a disposable database and does not call a provider.
