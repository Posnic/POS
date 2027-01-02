# Xero sales invoice export boundary

For [#150](https://github.com/Posnic/POS/issues/150) under [#34](https://github.com/Posnic/POS/issues/34).

## What the first export would do

An authorised operator selects one outlet, one destination organisation and a
business date range. Prepare a **local CSV for review**, with one row per sale
line and a shared reference per completed sale. Show the operator the invoice
count, totals by currency and rejected references before saving. This proposal
makes no network requests, changes no sale or payment status and implies no
Xero certification. The CSV is a review worksheet, not a ready-to-upload file.

Use the original sale as the source even when Posnic also displays an invoice.
Scope the export key to shop, outlet, destination and immutable sale ID. A
retry of unchanged data retains its reference. Flag a changed snapshot for
review instead of creating a second invoice or overwriting the first. Two
outlets can issue the same receipt number.

## Review each sale as a unit

| Xero object           | Proposed mapping and checks                                                                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sales invoice         | One receivable invoice (`ACCREC`) per sale. Carry the sale reference, business date, agreed due date, currency and exclusive line amounts. Keep any later Xero `InvoiceID` separate from the source reference.                                                              |
| Contact               | Resolve the stable customer key to one approved `ContactID` in the chosen organisation. Show the display name for checking. Never match by name alone, update a contact or invent a walk-in customer.                                                                       |
| Item and invoice line | Map SKU to an approved untracked `ItemCode` and sales `AccountCode`. Include description, quantity and tax-exclusive unit amount. Do not create items or change stock.                                                                                                      |
| Tax rate              | Resolve the source tax category and rate to an approved organisation-specific `TaxType`. Check each tax amount and the invoice total against the sale. A percentage alone cannot identify a tax code.                                                                       |
| Payment               | Keep payment evidence separate. A later reconciliation would compare the mapped invoice ID, source reference, currency, amount, payment date and receiving account, then retain the external `PaymentID` for replay checks. Do not post a payment or mark the invoice paid. |

For the first worksheet, accept only positive whole quantities, a single
two-decimal currency matching the destination base currency, and exclusive
prices with one mapped tax per line. Use integer minor units for checks.
Require the sum of line net amounts plus line tax to equal the source total.
Convert to decimal amounts only for display. Hold the **entire sale** if a
mapping is missing or ambiguous, the totals differ, or any line is unsupported.
Report a reason for each rejected reference and continue with unrelated sales.

Leave discounts, inclusive or compound taxes, rounding adjustments, currency
conversion, tracked inventory, voids, returns, credit notes and split or
partial payment allocation for separate review. No automatic import,
approval, emailing, settlement or background synchronisation is proposed.

## Consent and data handling

The worksheet needs **no OAuth scopes**. Check export permission and outlet
access, show the destination and included fields, and require confirmation
before saving. Treat spreadsheet cells from user text as literal text.
Restrict the file to the intended reviewer and remove it after review.

Any later API work needs a separate decision and explicit Xero authorisation
for the selected organisation. Verify the connection and organisation before
each operation. Stop on revocation, missing access or a changed destination.
Request only the scopes needed for an approved operation.

- Confirm existing contacts with `accounting.contacts.read` and items, accounts
  and tax rates with `accounting.settings.read`.
- Use `accounting.invoices.read` for invoice lookup. Only a separately approved
  draft writer would need `accounting.invoices`.
- Payment lookup would need `accounting.payments.read`. Exclude payment writes,
  contact and settings writes, and `offline_access` from this design.

Keep credentials in protected storage. Exclude tokens, consent codes, tenant
IDs, customer names and contact details, bank details, raw payloads and CSV
rows from logs, screenshots and support reports. Use counts, short-lived
correlation IDs and reason codes. Omit unnecessary personal fields from the
worksheet, including email, phone and address.

## One synthetic acceptance case

Reuse [TEST-A](../../tests/fixtures/xero/reconciliation.json) with a fake
outlet, destination, account and approved mappings for C-A, TEA and CUP.
Two teas at 500 cents and one cup at 250 give 1,250 cents net. Add 50 and
25 cents tax. Expect two rows for one USD 13.25 invoice. Repeat the export
and expect the same reference. Remove the CUP tax mapping and expect zero
rows for that sale. The DEMO labels are synthetic, never tenant tax codes.

The [existing offline examples](../../tests/fixtures/xero/reconciliation.md)
cover contact and tax validation and simulated payment replay. Run
`node --test tests/xero-reconciliation-fixture.test.js` from the repository
root. The proposed worksheet, destination mappings and consent flow remain
future work.

## Xero references

[Invoices](https://developer.xero.com/documentation/api/accounting/invoices),
[Contacts](https://developer.xero.com/documentation/api/accounting/contacts),
[Items](https://developer.xero.com/documentation/api/accounting/items),
[Tax rates](https://developer.xero.com/documentation/api/accounting/taxrates),
[Payments](https://developer.xero.com/documentation/api/accounting/payments)
and [OAuth scopes](https://developer.xero.com/documentation/guides/oauth2/scopes/).
