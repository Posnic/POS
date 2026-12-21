# Keyboard checkout and entry guide

For every release, repeat the [timed checkout and auto-print procedure](DESKTOP_RELEASE_QA.md#4-timed-checkout).

## First sale without a mouse

**Exact cash, one item** â€” F2 â†’ barcode â†’ Enter â†’ check the cart â†’ F9 â†’ check Cash and the amount â†’ Enter once â†’ wait for the next sale.

1. Press **Alt+M**, type **New Sale**, select the result with the arrow keys and press **Enter**. Close any open print dialog first. If Escape leaves Print Labels open, tab to its close button and activate it.
2. Press **F2**. Type a name or SKU, select the matching item with the arrow keys and press **Enter**. For a unique barcode, scan or type the digits. If the scanner already sends Enter, skip the extra keystroke. Confirm the correct line appears.
3. Repeat for more items. **Alt+Y** selects the first editable quantity. Type the quantity or use Up/Down and press **Enter**. For another row, tab to its quantity and check the product before editing. If your till asks for quantity on each scan, answer that prompt first.
4. For a walk-in, skip customer selection. Otherwise use **Alt+C** to search by name or phone, or **F3** to add a customer. Use Tab and Shift+Tab to move between fields. Save and check the selected customer.
5. Check the total. **F9** opens payment. For exact cash, verify Cash and the tendered amount. For change, enter the cash received. For another method, tab to the payment options, choose the correct tender and complete its required steps. Only confirm once payment is received.
6. Press **Enter** once to confirm when the payment form is ready. Check change and the sale confirmation. With automatic printing enabled, let Posnic print the receipt. If **Next sale** has focus, press Enter. Wait for an empty cart and empty item search before scanning again.
7. If confirmation is slow, check Recent sales and the printer queue before retrying. Reprint an existing receipt if needed. Never ring up the sale again just to get another copy.

### Till reference

Press **F1** for on-screen key hints or **Alt+/** for the shortcut list and **Edit shortcuts**. These are defaults. Your profile, permissions, hardware and enabled features determine what is available.

| Task                               | Keys                                  |
| ---------------------------------- | ------------------------------------- |
| Add a catalogue item / quick sale  | F6 / Alt+Q                            |
| Customer details / edit cart row   | Alt+U / Alt+L then Enter              |
| Items / categories                 | Alt+1 / Alt+2                         |
| Hold / parked sales / recent sales | F4 / Alt+3 / Alt+4                    |
| Discount / charge / coupon         | Alt+5 / Alt+6 / Alt+7                 |
| Sale note / payment note           | Alt+8 / Alt+9                         |
| Save as quote / invoice            | Alt+S / Alt+I                         |
| Clear cart                         | F8 â€” check the cart before clearing |

### Make receipts and labels larger

In **Settings â†’ Core Settings â†’ Print**, match the paper width in **Printers & paper** and **Receipt Design**. Choose **Exact design** to preserve the HTML layout. Earlier Fast receipt builds use native printer lettering. If your Fast receipt help mentions designer sizes, you can also use Fast with the same font controls. Test one receipt before running a batch.

In **Receipt Design**, choose the paper size, change **Default text size** (8â€“18 px) and inspect **Block text size** for Items and Receipt details. Choose **Use default** for those blocks to follow the overall setting, or set individual sizes. Save designs, reopen and test the longest item name and largest total you expect. The 80 mm test used 16 px default, 14 px Items and 12 px Receipt details.

Labels have separate controls in **Items â†’ Print Labels**. Match the roll dimensions, adjust name, price and barcode text, then print one copy before a batch. The 50 Ã— 30 mm sample used a 16 px name, 26 px price and 12 px barcode text. Check the edges and scan a physical label before relying on it.

## Ten sales in ten seconds

Start with the empty item search focused. Use **F2** if focus is elsewhere.

1. Scan one barcode with an Enter suffix. Wait for the correct item, quantity and total.
2. With the search empty, press **Enter** to open payment. F9 also opens payment.
3. Check that Cash is selected and the exact amount was received. Press **Enter** once.
4. Wait for a confirmed sale. Press **Enter** only if **Next sale** has focus. Start the next scan when the cart is clear and search has focus again.

These are separate key presses at different stages. Never hold Enter down or configure a scanner to confirm payments.

### Measured Windows desktop run, 20 December 2026

Used an unsigned packaged Posnic 1.9.4 test app with the Fast receipt changes from [#1775](https://github.com/Posnic/POS/pull/1775), an isolated local shop and a POS-80C. One warm-up sale was excluded. The test sent keyboard events for a 13-digit barcode at scanner speed and checked the screen before moving on. Each sale was one $1 item for a walk-in, exact cash, quantity prompting off, one automatic copy, 80 mm paper and 16/14/12 px default, item and receipt-detail text. The Fast path preserves the design using ESC/POS raster graphics. This run did not use native text mode.

| Measurement                                                     |          Result |
| --------------------------------------------------------------- | --------------: |
| Tenth sale saved                                                |         7.315 s |
| Tenth empty cart ready for scanning                             |         7.496 s |
| Time between ready states, including the first cycle from start | 0.637â€“0.929 s |
| Unique sales / stock log entries                                |         10 / 10 |
| Jobs marked sent within 10 seconds                              |               6 |
| Jobs marked sent after the queue drained                        |  10 at 22.628 s |
| Windows completed-job counter                                   |     171 â†’ 181 |

The timer started before the first barcode. Mean stage times were 139 ms to add the item, 166 ms to show payment, 291 ms to confirm and obtain the sale ID, and 144 ms to return to search. These include UI work and test observation. Readiness checks between cycles also count towards elapsed time. The queue waited for earlier Windows jobs to clear. A sent timestamp measures software confirmation, not the time paper emerged. This short run excludes human decision time, handling cash and physical scanning. Do not extrapolate it to a sustained rate.

## One-minute challenge with automatic printing

Use an isolated training shop with sample stock, no real payments and no customer messages. Set one receipt per sale, turn off quantity prompting and use a unique barcode. Warm up with one sale, exclude it and record the initial printer count. Start the timer at the first F2. Repeat the exact-cash sequence above for 60 seconds. Count only unique saved sales back at an empty till by the cutoff. Finish checking any pending transaction separately. Reconcile sale IDs, stock movements, print jobs and paper copies separately.

**20 December 2026 â€” packaged Windows Posnic 1.9.4, source cb7570560, local demo, POS-80C, Exact design, larger 80 mm receipt.** Automated keyboard input in the app typed 13 digits per sale for a single $1 item. No mouse, physical scanner, customer entry or cash handling was timed.

| Observation                                        |      Result |
| -------------------------------------------------- | ----------: |
| Saved sales back at empty search within 60 seconds |          38 |
| Last completed cycle                               |    59.446 s |
| Stock movement log entries for the test item       |          38 |
| Receipt jobs marked sent by 60 seconds             |          36 |
| Receipt jobs marked sent by 63.683 seconds         |          38 |
| Windows completed-job counter after queue drained  | 121 â†’ 159 |

The next attempt crossed the cutoff before confirmation and was left unpaid. Median completed cycle time was 1.558 s. Median times were 520 ms from F2 to cart, 501 ms from cart to payment readiness, 347 ms from payment readiness to a new sale ID and 202 ms from there to an empty till. These include input and UI waits. Windows job counts cannot confirm physical output. This is one measured software run, not a cashier speed target.

## Other entry screens

Press Alt+M, type part of the action name, use Down or Up to choose and press Enter. Home and End jump within the list. Escape closes the guide. Actions depend on permissions and enabled modules. Alt+/ shows shortcuts and the Edit shortcuts button. Use Tab and Shift+Tab between fields. On the entry screens below F9 focuses the primary action for review. Press Enter separately to activate it.

| Entry          | F2                   | F3              | F4                | F6                 | F7             | F9                         |
| -------------- | -------------------- | --------------- | ----------------- | ------------------ | -------------- | -------------------------- |
| Item           | Name                 | Price           | Quantity          | Barcode            | â€”            | Save                       |
| Purchase order | Product              | Supplier        | Expected date     | Notes              | First quantity | Save order                 |
| Receive stock  | Product              | Supplier        | Invoice reference | Status if editable | First quantity | Receive                    |
| Quotation      | Product              | Customer search | Customer name     | Notes              | First quantity | Save                       |
| Invoice        | Product              | Customer search | Customer name     | Due date           | First quantity | Save draft                 |
| Kitchen        | Dish                 | Customer        | Takeaway          | New                | Tables         | Next, send or payment step |
| Add sidebar    | First editable input | â€”             | â€”               | â€”                | â€”            | Save                       |

For table service use F7, arrows and Enter to select a table. Choose guests with Tab and Enter. Review Next, dish options, Send, Pay, Continue and Record payment independently. Check the table returns to available.

## Windows Electron test on an isolated local demo

Automated keyboard events at 20 ms intervals in a hidden Electron window with the built UI, local API and MongoDB. One item per cart, exact cash, no customer selection, receipt printer, drawer or live payments. Count only completed cycles back at empty search by 60 seconds. This measures software throughput. It excludes physical scanning, cash handling and human decision time.

| Run      | Completed | Next cycle finished | Median scan to row | Row to tender | Confirm to ready | Sale API median / max |
| -------- | --------: | ------------------: | -----------------: | ------------: | ---------------: | --------------------: |
| First    |        34 |            60.191 s |             412 ms |        392 ms |           917 ms |            36 / 63 ms |
| Recorded |        39 |            60.581 s |             394 ms |        324 ms |           797 ms |            35 / 47 ms |

Medians include the final cycle crossing the limit. All 40 recorded attempts persisted, and stock fell from 469 to 429. The longest interval includes payment completion, UI reset and refocus. Local requests for barcode lookup and shelf refresh peaked at 13 and 23 ms. The branch lookup ran 118 times for 40 attempts, median 12 ms, peak 20 ms. Calls can overlap. Profile duplicate branch reads and rendering before attempting to cache branch settings or skip validation.

Also exercised item, customer, supplier, expense, purchase order, receiving (+4), quotation, draft invoice and table orders through cash payment. Checked navigation for categories, variants, units, employees and branches without saving those records. No signed installer, external devices, cloud latency or exhaustive coverage of alternate tenders, roles or languages in this run.

## Design references

[W3C keyboard interface practices](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/) informed Tab between groups, arrow navigation within lists and separate activation. [Lightspeed Retail](https://x-series-support.lightspeedhq.com/hc/en-us/articles/25534134339867-Sell-screen-keyboard-shortcuts-on-desktop) provides a precedent for distinct search and payment commands. [Card, Moran and Newell](https://iiif.library.cmu.edu/file/Newell_box00072_fld05107_doc0001/Newell_box00072_fld05107_doc0001.pdf#page=1) informed the separation of input and system response. These bindings are Posnic choices.
