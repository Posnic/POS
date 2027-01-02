# Zoho Books invoice review examples

These synthetic rows exercise the [accounting export boundary](../../../docs/ACCOUNTING_EXPORT_BOUNDARIES.md) for #151. They use simplified Posnic sale fields and proposed review columns. No import template, live connector, provider identifiers or customer records are included.

All money is in integer paise. Rates in these examples are illustrative percentages. Prices exclude tax. Each example rounds the individual tax components to whole paise before applying the recorded invoice adjustment. Payment rows stay separate from invoice lines.

| Sale | Expected review |
| --- | --- |
| DEMO-S1 | Two mugs cost 9,990 before a 1,000 line discount. Two tax components of 809 and a −8 adjustment give 10,600 paid in full. |
| DEMO-S2 | Tea costs 12,560 plus 628 tax and a +12 adjustment. The 5,000 payment leaves 8,200 due against the full invoice of 13,200. |
| DEMO-S3 | The expected 10,500 differs from the stated 10,501. Reject the row and leave the original adjustment intact. |

## Review before any import

- Maintainers should confirm outlet numbering, invoice dates and the mapping from the source customer ID to the destination contact. The display names in these examples are for review only.
- Accounting should confirm the item and tax mappings, inclusive or exclusive treatment, discount allocation, component rounding, adjustment account and financial period. The DEMO labels represent proposed mappings.
- Check each payment ID against the source invoice before applying a receipt. A partial payment changes the balance without reducing the invoice amount. Returns require separate credit-note review.

Run `node --test tests/zoho-books-invoices-fixture.test.js` from the repository root.
