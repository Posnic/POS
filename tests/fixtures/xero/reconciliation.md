# Xero invoice and payment review examples

These offline examples cover #322 and #362. They describe columns for CSV review only. The JSON groups each source sale with its expected rows so the test can compare them. No API request, webhook, provider account or production data is involved.

## Review the invoice rows

Use the synthetic customer ID as the contact key. Copy the display name and leave missing email blank. Reject an absent contact key or empty name. The item code, quantity and tax-exclusive unit amount come from the sale line. Amounts use integer cents. The two illustrative rates map to local DEMO labels. An unmapped rate stops the entire export of that sale.

TEST-A contains two teas at 500 each and one cup at 250. The separate tax amounts of 50 and 25 bring its total to 1,325. TEST-B totals 1,050. Only these two examples have export records. A real organization would have to confirm its own contact keys, tax labels, accounts and rounding rules.

## Review later events

Read the events in file order. Require a known external invoice ID and the same source reference, currency and full amount. An unknown ID, crossed reference, different currency or amount mismatch leaves the invoice open. This example does not allocate partial payments.

P5 matches EXT-A once. Its exact replay is a duplicate. P6 cannot settle the same invoice again, and reusing P5 on EXT-B is a conflict. P7 can still settle EXT-B. All state lives in the test process. Running the test again starts with two unpaid examples.

Run `node --test tests/xero-reconciliation-fixture.test.js` locally. No live Xero support or certification is implied.
