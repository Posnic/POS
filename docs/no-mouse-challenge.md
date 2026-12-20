# Keyboard checkout and entry guide

For every release, repeat the [timed checkout and auto-print procedure](DESKTOP_RELEASE_QA.md#4-timed-checkout).

Press Alt+M, type part of the action name, use Down or Up to choose and press Enter. Home and End jump within the list. Escape closes the guide. Actions depend on permissions and enabled modules. Alt+/ shows shortcuts and the Edit shortcuts button. Use Tab and Shift+Tab between fields. On the entry screens below F9 focuses the primary action for review. Press Enter separately to activate it.

| Entry | F2 | F3 | F4 | F6 | F7 | F9 |
| --- | --- | --- | --- | --- | --- | --- |
| Item | Name | Price | Quantity | Barcode | — | Save |
| Purchase order | Product | Supplier | Expected date | Notes | First quantity | Save order |
| Receive stock | Product | Supplier | Invoice reference | Status if editable | First quantity | Receive |
| Quotation | Product | Customer search | Customer name | Notes | First quantity | Save |
| Invoice | Product | Customer search | Customer name | Due date | First quantity | Save draft |
| Kitchen | Dish | Customer | Takeaway | New | Tables | Next, send or payment step |
| Add sidebar | First editable input | — | — | — | — | Save |

For table service use F7, arrows and Enter to select a table. Choose guests with Tab and Enter. Review Next, dish options, Send, Pay, Continue and Record payment independently. Check the table returns to available.

For the till use F2 to focus search, F3 to create a customer and F9 to open payment. With quantity prompting off, scan a unique barcode and press Enter. Once the item and total appear, Enter on empty search opens payment. Verify tender and amount before confirming with Enter. Wait for empty search and an empty cart before scanning again.

## Windows Electron test on an isolated local demo

Automated keyboard events at 20 ms intervals in a hidden Electron window with the built UI, local API and MongoDB. One item per cart, exact cash, no customer selection, receipt printer, drawer or live payments. Count only completed cycles back at empty search by 60 seconds. This measures software throughput. It excludes physical scanning, cash handling and human decision time.

| Run | Completed | Next cycle finished | Median scan to row | Row to tender | Confirm to ready | Sale API median / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First | 34 | 60.191 s | 412 ms | 392 ms | 917 ms | 36 / 63 ms |
| Recorded | 39 | 60.581 s | 394 ms | 324 ms | 797 ms | 35 / 47 ms |

Medians include the final cycle crossing the limit. All 40 recorded attempts persisted, and stock fell from 469 to 429. The longest interval includes payment completion, UI reset and refocus. Local requests for barcode lookup and shelf refresh peaked at 13 and 23 ms. The branch lookup ran 118 times for 40 attempts, median 12 ms, peak 20 ms. Calls can overlap. Profile duplicate branch reads and rendering before attempting to cache branch settings or skip validation.

Also exercised item, customer, supplier, expense, purchase order, receiving (+4), quotation, draft invoice and table orders through cash payment. Checked navigation for categories, variants, units, employees and branches without saving those records. No signed installer, external devices, cloud latency or exhaustive coverage of alternate tenders, roles or languages in this run.

## Design references

[W3C keyboard interface practices](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/) informed Tab between groups, arrow navigation within lists and separate activation. [Lightspeed Retail](https://x-series-support.lightspeedhq.com/hc/en-us/articles/25534134339867-Sell-screen-keyboard-shortcuts-on-desktop) provides a precedent for distinct search and payment commands. [Card, Moran and Newell](https://iiif.library.cmu.edu/file/Newell_box00072_fld05107_doc0001/Newell_box00072_fld05107_doc0001.pdf#page=1) informed the separation of input and system response. These bindings are Posnic choices.
