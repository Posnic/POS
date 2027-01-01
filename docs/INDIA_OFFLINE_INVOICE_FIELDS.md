# Offline B2B e-invoice working file

Open GST Readiness and expand Offline B2B e-invoice. Enter the exact bill number in the selected branch. Review the statutory details against the original tax invoice. Select the reporting window that applies. The file is a single JSON document for review. It does not register a sale, generate an IRN or QR code, contact an IRP or change a receipt. The business remains responsible for registration and reporting.

## Supported fields

| Area | Evidence and status | File |
| --- | --- | --- |
| Seller | Existing branch GSTIN, address, city, state and PIN. New seller snapshot at issue. Missing legal name or address details can be supplied for this draft. Missing historical GSTIN blocks export. | SellerDtls |
| Buyer | Existing customer GSTIN, address, state and type. New legal name, PIN and city capture where available. Confirm party details for this draft. The GSTIN is immutable. | BuyerDtls |
| Place of supply | Existing invoice place. Missing or conflicting place needs review. Only ordinary delivery to the registered buyer state is supported. | BuyerDtls.Pos |
| Document | Existing bill number and issue date in India local time. Existing return, cancellation or registration blocks export. | DocDtls |
| Goods | Existing saved description, quantity, unit, price, non-service HSN, discount and taxable amount. Unclear or unmapped unit, four-digit HSN, SAC or inclusive price is unsupported by this limited exporter. | ItemList |
| Tax | Existing GST rate, IGST, CGST and SGST. Require stored components and verify rate, allocation and arithmetic. No assumed zero for a missing head. | ItemList and ValDtls |
| Totals | Existing subtotal, discount, tax, final value and signed rounding. Line discounts are reflected once. Extra charges and unexplained differences block export. | ValDtls |

A consumer bill needs no action. A business invoice with an invalid registration, unsupported supply, missing evidence or mismatched tax cannot be downloaded. Correct party details in the review form. Monetary or GSTIN corrections require the appropriate business document process. Return notes, IRN corrections, services, reverse charge, RSP-based taxes, cess, shipping variants, exports, SEZ, marketplace supplies and deemed exports are outside this profile. Billing and printing never depend on successful export.

A check and a download each read one unique sale by licence, branch and number. Report and sales read permissions are both required. The second request checks the saved revision. The server accepts only named party fields. A changed sale requires a new check. The file omits local identifiers and review notes. Seller snapshots travel on the existing sales lane. Draft corrections are ephemeral, so they do not change another till.

## Sources and evidence

Reviewed 1 January 2027 against the [notified attributes](https://einvoice6.gst.gov.in/content/notified-e-invoice-schema/), [version 1.1 notification](https://einvoice6.gst.gov.in/content/wp-content/uploads/2022/07/notification-60-central-tax-english-2020.pdf) and [IRP validations and change notices](https://einvoice6.gst.gov.in/content/validation-rules/). The 30-day check uses India calendar dates, counts the invoice date as day one and defaults on. This is a conservative offline check. GSTIN status, registration applicability, HSN master validity and portal acceptance cannot be established offline.

The invented taxpayers and invoices in api/tests/fixtures/einvoice are for tests only. The full reference file is intra.json. Run the five e-invoice Jest suites and the isolated REST smoke suite. No live credential, submission, paid service or certification is involved.
