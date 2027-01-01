# Reviewing tax registers

Open **Reports → Tax Summary**. Select the inclusive invoice dates and run the report. The current outlet is the default. On a multi-outlet installation, select all branches to include accessible outlets of the same GST registration. A managed device stays local. A different currency or time zone requires a separate run. A missing registration uses a branch-only working view.

## Read the evidence

The new report uses the posted invoice date and each adjustment's own date. The upper boundary is local midnight following the last day. The older sales-by-rate table and its CSV remain separately available for comparison. That older query uses update dates. Its estimate of input credit no longer appears on this screen.

The overview shows **observed** amounts. An absent source, an unverified historical registration, an unavailable original, or an offline device that has not been accounted for can leave gaps. A successful read cannot prove all tills have synced. Until independent watermarks are available the local report keeps complete totals unavailable. Reconnect tills, reconcile documents and rerun. A changed evidence fingerprint requires fresh review.

| Register | Evidence and checks |
| --- | --- |
| Sales and purchases | One gross amount per document, recorded line quantities, net amounts, discounts and tax heads. Equal amounts on separate documents remain separate. |
| Returns and notes | Signed credit and debit entries link back to the invoice. A return can belong to a later period. The original is captured before first return where possible. Missing originals are flagged instead of treating the remaining quantity as a full sale. |
| Cash Book | Unclassified money out requires review. Linked payments and transfers remain visible separately. A legacy lump sum has no known tax breakdown. |
| Reconciliation | Compare printed invoice gross with signed net, tax and rounding. Investigate discrepancies and unavailable records. Keep payment and closing dates separate from invoice dates. |

Only a user with report write access can record a review. Recording a review with unresolved sources keeps the run at **Needs attention**. An export never grants credit, finalises a return, creates a government acknowledgement or files anything.

## Accountant files

Download Excel for the registers, line detail, exceptions and reconciliation. Decimal amounts and invoice identifiers are text for precision. The PDF is a summary and document working paper. Compare the evidence fingerprint in each file. A user may repeat the same export after reopening the screen to retrieve its completed file. An interrupted job can be retried after five minutes without progress. Files expire after one day. The client checks the byte count and SHA-256 before offering a file.

## Multilingual exports

The API carries the same Noto fonts, coverage manifest and licenses as the desktop client because the API can ship separately. PDF generation embeds subsets for supported scripts. If a character has no matching font, generation fails to protect the evidence. Use the workbook for those records. Check mixed-script names against the source, including the last characters and adjacent amounts.

## Storage and rollout

The issuing installation owns its local review and temporary exports. Export parts and review fingerprints stay on that installation. They are never sent as business transactions. Scoped source documents follow the existing sales, receivings and expenses lanes. New original-line evidence travels inside its parent document. An offline till sees only records it has received. Another till must run its own report. Check the deployed agent and gateway preserve the nested fields before relying on cross-device coverage.

Test only with synthetic records. Run the tax ledger and adapter Jest suites, the isolated REST smoke suite, and the tax-compliance and tax-volume integration tests. Inspect the workbook and PDF alongside invoices, returns and purchase records for the same period. Independent accountant approval and live sync completeness are separate release evidence.
