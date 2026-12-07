# Desktop document printing

Settings → Print → Printer Settings organizes receipts, invoices, quotations,
reports, product labels and installed extension documents by document type.
Existing receipt design and automatic-print options remain in their owning Print
sections. Hardware-specific controls remain in Hardware Manager and the driver.
Only implemented output methods are offered; PDF documents are not sent as raw
ESC/POS text. Receipt text and raster modes retain their existing implementation.

## Persistence and synchronization

The authoritative routing settings are `preferences.json` in the active desktop
profile's userData directory. They survive restarts and switching away and back.
They are intentionally local: other tills have different printer queues, paper
and drivers. Web clients retain their browser print dialog. These settings and
print jobs must not enter the business-data sync collections, and this change
requires no Gateway or sync-agent schema changes.

`document_print_profiles.documents` stores namespaced extension destinations and
the report/product-label destinations. Existing receipt/invoice/quotation fields
remain compatible. An older settings save retains the document destinations.
An absent named printer fails explicitly; PDF saving needs no physical printer.
The save dialog being cancelled is not reported as a printing failure.

## Extension contract

Verified manifests may declare `contributes.printProfiles`:

```json
[
  {
    "id": "shipping-label",
    "label": "Shipping labels",
    "paperSize": "100x150",
    "methods": ["html", "pdf", "save-pdf"]
  }
]
```

The authorized installed-extension list supplies these declarations. They vanish
when access is removed or the extension is disabled. Print document responses use
`printPurpose` matching the declared ID. The host supplies the extension identity;
the extension cannot choose another extension's profile. Keys are namespaced as
`extension.id:shipping-label`. No marketplace IDs or names are hardcoded in core.
Package signatures and existing host-action permission checks remain required.

For rollout, update the desktop/API host and the signed extension manifest plus
its connector document-purpose fields together. Do not edit installed signed
packages in place. Old packages retain their previous preview path.

## Verification

Run document-print-settings, desktop-pdf-print, printer-targets, extension UI and
document tests, shelf-label suites, universal-search and browser settings tests.
`tests/electron-document-output-proof.cjs` uses actual Electron rendering and the
PDF save handler with a test save destination, never a physical printer.
`tests/electron-shipping-label-proof.cjs` checks label geometry through the HTML
print path while intercepting physical submission. Physical printer output still
requires verification on the customer's actual devices.
