# Receipt designer

Open **Core Settings → Print → Receipt Design** or search for **receipt designer**. Search for **receipt font size** to focus the size control. Each paper format has its own saved
layout: 58 mm, 80 mm and 112 mm thermal, A4, A5 and US Letter. Switching the editor tab
does not change the default receipt format. Each format card has **Set as default**.
The blue outline marks the format being edited; a green check and **Default**
label mark the default for receipts. Choose the default, then **Save designs**
to apply the change. Undo restores the previous choice before saving.

In the isolated Modern checkout, open **Receipts → Receipt Design →
Your layout**. Choose a block by position, move it or change its formatting.
Adding a block appends it to this paper only. Use Undo to recover a removal.
Switch papers to check the other formats before saving. For **QR code**,
enter the content and choose **Preview**. Check the content and choose
**Apply**. Editing the text clears the old preview. For **Image**, select a
PNG, JPEG or WebP up to 5 MB. Check the picture and choose **Apply**.
To replace either, select the block and choose **Edit**. Cancel keeps the
previous block. Apply changes the draft. **Save designs** updates the branch.

Choose **Store details** for receipt-only contact information. Clear an
override to use branch details or untick Show to hide a line. Under
**Receipt details**, choose date and time formats or clear the custom
label to restore the default. Under **Items**, set the row number label
and, for fixed thermal columns, the maximum name length. Under **Totals**,
choose a breakdown, one tax total or hide both subtotal and tax lines.
The amount due stays the same. The example uses a 5% tax when tax is
enabled. The IGST preview choice applies only to the sample.

**Branding** sets the footer across all six paper sizes. Turn it off to
hide it without losing the text. In Classic, search for **receipt date
format**, **receipt store name**, **receipt tax display** or **receipt
footer text** to go directly to those controls.

In either editor, open **Receipt quotes**. The library starts **Off**.
Choose **My quotes** and separate entries with a blank line. Each entry
can span multiple lines. The limit is 200 entries and 600 stored characters
per entry. Angle brackets take four stored characters each. **Thirukkural**
offers 1,330 Tamil couplets and an optional QR for the meaning. Choose
18, 22 or 26 mm and check a physical sample on your own paper before use.

The preview uses the first entry. **In bill-number order** uses the numeric
end of the receipt number. Gaps can skip entries, and offline registers
follow their own sequences. **Random** chooses consistently for the same
number. Save designs to apply the choice to new sales. Reprints use the
quote saved with that sale. Switching the library off keeps the custom
list. Search for **my receipt quotes** in Classic to reach the list or
the library selector when the list is hidden. Search leaves settings intact.

In Classic, searching for **receipt blocks**, **add receipt text**,
**receipt separator**, **add receipt QR code** or **add receipt image**
focuses the matching control.
Pressing Enter in search leaves the layout unchanged.

Add text, sale fields, QR codes, images, the branch logo, receipt barcodes or
dividers from the left. Select a block to edit its content and alignment.
Drag its handle to reorder it, or use Move up / Move down. Undo restores recent
edits. Items and totals are required, and totals must follow the items.

**Default text size** sets the base font for the paper format being edited,
measured in CSS pixels. Select any text-bearing block (including sale fields,
store details, items and totals) to choose its **Block text size** and **Bold text**.
**Use default** follows the format's default size. Headings and totals retain
their built-in emphasis. Other blocks and other paper formats are unaffected.
These controls change text, not the paper.

Select a divider to choose solid, dashed or dotted lines, 1–4 px thickness,
15–100% of the printable width, and left, centre or right alignment. Existing
dividers keep their full-width, 1 px dashed appearance until edited.

Thermal designs have a printable width of 48 mm on a 58 mm roll and
72 mm on an 80 mm roll and 104 mm on a 112 mm roll. Sheet designs have 12 mm margins and a wider item table.
Item names wrap instead of being cut off.

A4, A5 and US Letter use an invoice composition: adjacent logo, store and receipt
details form a header with the invoice number and date on the right. Adjacent
customer fields form a Bill to section. The full-width table has separate item,
quantity, unit price and amount columns. Totals sit on the right, with following
text, sale fields and small QR/image blocks beside them on the left. Images wider
than 40% of the page and dividers remain full-width blocks. Image percentages
still refer to the printable paper width. Terms and the signature share a footer.
A5 uses smaller header spacing, logo limits and table padding to fit its page.
Thermal formats retain their compact, stacked receipt layout.

The renderer groups adjacent blocks without changing their saved order or
content. Moving a divider or another block between sections breaks that grouping.
Existing saved sheet designs gain this presentation without a settings reset.

The preview uses clearly labelled sample sale data. Text entered in a QR block
is encoded exactly, including links or payment references. QR generation uses
the shop's API and never opens the supplied link. Images accept PNG, JPEG and
WebP files up to 5 MB and are resized before saving. The store logo comes from
Branches / Outlet. Dynamic fields with no value are omitted. Restaurant fields
are offered and printed only while Restaurant is enabled.

Save designs stores all six layouts for the current branch. The initial
layouts import the existing logo, customer settings, header, footer and QR.
Existing receipt templates remain active until the designs are first saved.
For an existing four-format design, A5 starts with a copy of the A4 content
and an 11 px font on a 148 × 210 mm sheet. Editing it does not change A4. For designs without a 112 mm layout, the editor starts with an independent copy of the 80 mm layout.
The saved designer applies to sale receipts and their pre-payment preview;
returns, purchase documents and queued floor bills retain their existing paths.

Use **Full screen** to expand the editor inside the app. In Modern, Escape
returns to the regular editor and focuses the full-screen button. A second
Escape asks before discarding changes. **Fit whole receipt** shows the
entire sample, including the footer. Use **Fit width** or choose 100%,
125%, 150% or 200% to read small details in Modern. Scroll within the
preview at higher magnification. Preview zoom does not change printed size.
The sample shows the payment method when that option is on. In Modern,
Undo restores the text from before you started editing the current field.
In Classic, search for **receipt preview zoom** or **receipt designer full
screen** to focus the corresponding control.

**Reset template** restores the standard layout and type size for the paper
you are editing. Custom text, QR codes and pictures on that paper are removed
from the draft. Hidden restaurant fields and unavailable regional overrides
are kept. The branch details, other papers, default format, heading, branding
and quote library stay unchanged. Cancel keeps the draft. After confirming,
use **Undo** to recover it before saving.

**Print sample** uses the current paper and unsaved draft. Check the
destination and paper, then confirm. Modern requests one copy. The printout
is marked **SAMPLE - Not a sale** and uses the example number SAMPLE-001.
It creates no sale, drawer pulse or stock movement. On desktop, a matching
sales queue or a PDF file can be selected. In the browser, check the paper
and copies in the system dialog. Closing the dialog does not confirm paper
output. Check the printer before retrying any failure.

Classic header searches **reset receipt template** and **print sample
receipt** focus those actions without performing them.

Printers are selected per computer in Hardware Manager. Match the printer's
paper to the chosen receipt format. Browser printing also requires selecting
the matching paper in the print dialog. Designed desktop receipts use the HTML
print path so block order, Unicode text and images remain consistent with the
preview. Browser and Electron use the same thermal page fitter after images
and fonts load: an explicit printable width and content height, no page margins,
and 1 mm padding above and below the receipt. Thermal rows and blocks use
compact spacing; empty text blocks do not consume paper. Invoice spacing is
unchanged. In a browser print dialog, select the matching roll, 100% scale,
no margins and no headers/footers. A driver's feed/cut settings and the
printer's physical cutter clearance can still add paper beyond the document.
Thermal print jobs use the head's printable width (72 mm for an 80 mm roll,
48 mm for a 58 mm roll), at 100% scale. The driver supplies the unprintable
sides of the roll. Sending the full roll width to a 576-dot POS-80C head was
confirmed to generate a 640-dot raster and crop the last characters on the
right. Preview still shows the physical roll around its printable area.

Custom designs currently use the HTML/Windows-driver path in Electron, not raw
ESC/POS. The existing raw ESC/POS receipt and floor-bill paths are separate;
they do not yet reproduce the custom designer's blocks and styling.

Changes go through a pull request targeting `develop`, then verification on
[the development sandbox](https://develop.posnic.io). Promotion to `main` is a
separate step after that verification.

### Quantity and unit columns

Unit follows Quantity in column-style roll receipts and A4/A5 tables. Amount is
always the final column, aligned to the totals at the right. When total quantity
is enabled, the table footer places it in the Quantity column; sheet formats no
longer duplicate it as a separate text block. Compact/detailed roll layouts keep
quantity within the item description and place the optional Unit before Amount.

This is shared web/desktop presentation only. Existing design flags, saved units,
quantities and financial values are unchanged; no data migration or sync lane is
needed. Regression checks cover all paper sizes with optional units, HSN and row
numbers. Physical print verification remains separate from renderer tests.

## Automatic receipt printing in Modern

In Receipts → Receipt Design, Auto Print applies to the active branch. Use Save designs to confirm or Undo to revert. Classic keeps the same checkbox in Settings → Print. Searching for “auto print after sale” focuses the checkbox without changing it. An operator who can only reprint receipts cannot change this setting.

The existing branch field `printall` defaults to off. A checked box requests output after a confirmed sale using the existing till configuration. Saving the preference sends no job. Restaurant bill copies and per-printer copies remain independent. The retail editor stays unavailable in table mode.

Update the API before the frontend. The editor shows this option only when the API reports its current state. A preference-only save updates the boolean and branch timestamp without creating a layout. A combined design save checks the same branch revision and commits both changes together. A stale draft must be reviewed and reloaded. Older clients can continue to read the same branch field. Returning to Classic preserves an explicit choice.

The existing branches sync lane carries this setting. An offline till uses its local copy until synchronization. Till printer profiles and print commands remain local. No Gateway or agent schema change is needed.

## Select a section from a Modern sample

Click or tap a section on the sample to open Your layout with that block focused. For a narrow divider, an empty field or a keyboard-only workflow, activate Select a block and use the ordered list. Choosing a block leaves the draft, undo history and saved layout unchanged. In Classic, search for “edit receipt section” to reach the first block.

The sample stays in a scriptless, opaque frame. The outer preview handles scrolling. It maps pointer coordinates to the same inert geometry used for whole-page fitting, then resolves a block only against the current paper’s visible options. This keeps receipt scripts, event handlers and arbitrary attributes out of the editor. No selection is stored, sent to the printer or synchronized. Printing and saved-sale previews use their existing render paths.

## Branch food licence and restaurant copies

For an Indian retail branch with a saved FSSAI number, Modern Receipts → Receipt Design shows **Branch FSSAI licence number**. This is the existing branch default. Store details can override it on one paper. Save designs checks the branch revision and updates the default without replacing layouts when only the number changes. Leading zeros are preserved. A marked sample is available before saving.

Removing the number requires confirmation. It hides FSSAI on retail receipts and reprints and removes the control from this editor after save. This editor cannot enroll a new food business. It does not erase individual paper overrides or rewrite the sale. Classic uses the same branch value. Install the API first. Earlier API versions do not advertise editing support.

Search **branch FSSAI** for the branch default or **receipt FSSAI** for the selected paper. For restaurants, **guest bill copies** opens the existing Classic floor bill setting. An explicit handset count takes precedence over the shop default of one and the existing limit is three. It does not select a counter printer or change its copy count. Restaurant checkout remains separate from the retail review.

Search uses branch eligibility flags from the signed-in search session. No licence value is included in those flags. The branch document uses the existing branches sync lane. A disconnected till uses its current local settings until sync resumes. A change does not queue a reprint or synchronize printer commands.
