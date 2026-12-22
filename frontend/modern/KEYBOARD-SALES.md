# Keyboard Sales

In Modern checkout choose **Keyboard sales** at 960 CSS pixels or wider.
**Product grid** returns to the shelf with the same live basket. Below that
width the grid takes over temporarily. **More actions** includes Classic.
The original Classic exit guard still requires the operator to finish or
park an open sale. A local choice lives alongside the signed-in branch and
user shortcut profile. It neither changes theme settings nor syncs device
layout to another till.

F2 focuses scan. With a query, ↑ and ↓ move through results and Enter adds
the focused result. With the search field empty, ↑ and ↓ select a basket
line. Type the new quantity on a selected line and press Enter, or use
Alt+Y to open the quantity editor. Esc cancels. Numbers typed in search
still scan product codes. + and → increase by one. − and ← decrease by
one, including removing the last unit. Weighted items use their weight
editor. Numeric keypad + and − work too. Use Alt+5 for order discount and Alt+8 for sale note when
available. F9 opens the full payment review including the enabled methods.
Under Cash received expand Count denominations, Tab through counts and
press Enter to focus confirmation. Check change and press Enter to confirm.
Only the tender allocation goes to the existing sale service. Counts are
temporary arithmetic for this payment, never a drawer reconciliation.

Shift+F9 submits exact cash. F7 requests printing for the saved sale when
receipts are supported. Existing automatic printing still applies.
Review and approval guards take priority. Use Alt+/ and Edit shortcuts for
remapping. A programmable keyboard needs to emit supported key chords that
the OS and browser deliver. Existing bindings take precedence over proposed
defaults. Do not map a scanner terminator to payment.

## Host actions

A trusted host adapter may pass a filtered list to mountSale through
keyboardActions. For example, a host that already verified and authorized
an optional gift wrap command can supply this contribution.

```js
const keyboardActions = [{
    target: 'sale.actions.v1',
    id: 'gift-wrap',
    label: labels.giftWrap,
    invoke: ({signal}) => approvedCommands.openGiftWrap({signal})
}];
```

Use a stable unique lowercase ID of up to 49 letters, digits or hyphens,
starting with a letter. The first matching ID wins. Host order determines
menu order. The operator can assign a key in the standard shortcut editor.
The host owns localization, applicability, verification and permission
checks. Recheck authorization at invocation and inside the service. Never
load function text from a manifest. No cart, payment or device capability
is passed to the callback. Handle cancellation via the signal. A pending
action disables its own button and leaves the till available.

This is a host integration point tested with an isolated example.
There is no new signed manifest key, extension discovery, hot registration,
arbitrary field injection or financial override in this change. Changing
the set currently requires a safe remount after checkout.

## Local verification

Run `node frontend/modern/tests/keyboard.cjs` with optional `--electron`
or `--minute`. The isolated sale service records synthetic transactions.
The receipt stub reports a disconnected printer. The minute test measures
automation and verifies totals, stock movement count, receipt request IDs
and focus. It never sends a physical print job. To include real login and
seller assignment with existing Classic assets run
`node frontend/modern/tests/sales-team.cjs --keyboard`. That case serves
the current Modern source directly and is separate from package QA.
