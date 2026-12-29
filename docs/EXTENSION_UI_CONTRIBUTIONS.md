# Extension UI contributions v1

Extensions declare presentation in their signed `extension.json`. This follows
the declarative contribution pattern documented by
[VS Code](https://code.visualstudio.com/api/references/contribution-points),
within POSNIC's existing authenticated extension page boundary.

```json
{
  "requiredCapabilities": ["namespace.commands.v1", "ui.contributions.v1"],
  "contributes": {
    "menu": "inventory",
    "page": { "header": "extension" }
  }
}
```

`menu` can be `sales`, `inventory` or `manage`. It places the extension's existing
namespaced page beside the corresponding host navigation. Unknown locations have
no effect. A package without a signed UI has no menu contribution. The legacy
`menu: "sales"` declaration remains supported.

The host always builds `#/extensions/<encoded-extension-id>` itself. Extensions
cannot replace `/sales`, register arbitrary host routes, supply remote menu URLs,
choose DOM selectors or inject executable menu handlers. Labels are inserted as
text. Internal tabs remain within the extension's isolated page; arbitrary
top-level routes and multiple contributed pages are not implemented by v1.

`page.header` defaults to `host`. Choosing `extension` lets the signed page render
its own heading, avoiding a duplicate host title. Other page keys and invalid
values are rejected by the verified loader. Normal host presentation is restored
when another extension page opens. Embedded sales workspace presentation retains
its existing separate contract.

The server lists only installations the current actor can read. Navigation is
removed before refreshing; responses from a previous branch or refresh are
discarded. Page and command requests continue through existing signature,
installation, actor and branch authorization. A navigation contribution grants
no database, network, stock, payment or staff permission.

Declare `ui.contributions.v1` when using the new menu locations or page settings.
Older hosts reject a package requiring that capability before activation. Ship
the host API and frontend support in a normal platform release before extensions
require it; installing an extension must not patch the frontend. This is a
generic platform capability, not a per-client POSNIC fork.

Data/sync: contributions are immutable signed package metadata, not mutable shop
business records. Existing installation grants control each tenant/branch.
Package distribution and capability verification must also occur on tills before
activating a package there. This change adds no sync collection and schedules no
business effects. Real till upgrade acceptance is still required separately.

Local coverage: menu placement, safe labels, disabled/unknown contributions,
branch-change races, revoked navigation, page reset, signed loading and rejection
by a host missing the capability. These checks do not establish independent
HKTVmall connector storage or deployment readiness.

## Basket finder details

For a signed extension with a view, add the following entries to its manifest.
Keep any other capabilities your extension needs.

```json
{
  "requiredCapabilities": ["sales.basket-details.v1"],
  "contributes": {
    "basketDetails": {
      "version": 1,
      "fields": ["barcode", "unit-price", "line-total"]
    }
  }
}
```

In Keyboard, Touch and Modern, open the line count or press Alt+J. Each
selection shows the requested details under the matches. A barcode is the
first catalog barcode for that item. If the row already shows that same
code, the detail does not repeat it. The host supplies the localized unit
price and the priced line total. Missing values are omitted. No extension
receives basket contents or runs a command to render these details.

Choose any nonempty subset. Unknown keys, unsupported versions and repeated
fields within one declaration fail validation. Several extensions can
request the same field. Posnic displays each field once in the order above.
This does not claim the Sales workspace or change Classic.

The till checks host support when opening Sales. Reopen Sales after loading
the first package. Each finder opening resolves current branch installations,
package digests, staff read permissions and enabled state. Changes take
effect on reopening the finder. A failed or late request leaves ordinary
basket search and checkout available. No new setting, record, sync lane or
navigation destination is introduced.

## Sale actions supplied by the till host

The internal `mountSale` option `keyboardActions` accepts trusted host adapters.
Keyboard, Touch and Modern share one More menu entry and one personal shortcut
per action. An example of a host adapter follows.

```js
const keyboardActions = [{
    target: 'sale.actions.v1',
    id: 'wrap',
    label: localizedWrappingLabel,
    invoke: ({ signal }) => openWrappingOptions({ signal })
}];
```

This example assumes the host supplies a translated label and an authorized
picker. Never load a function from extension JSON. The host must resolve
eligibility before mount and recheck permissions and availability on invocation.
This adapter does not register an installed package or grant access to a sale.

Use stable unique IDs matching `^[a-z][a-z0-9-]{0,48}$`. The first valid
entry wins. The existing `page:keyboard-sale.ext-wrap` shortcut stays scoped
to the user and branch. There is no default assignment. A pending action
blocks only its own button. Respect the checkout abort signal and release
resources on unmount. A rejected action shows a generic retry message.
Reopening the till without an action removes the command while preserving
the user's shortcut preference. Live package changes still need a host bridge.

Run `node frontend/modern/tests/sale-actions.cjs` from the repository root
to exercise the adapter in a synthetic browser session.

## Signed cashier guides

A shop can offer packing instructions without editing Sales. Add this
declaration to an approved package with a signed view. Keep the package's
other required capabilities. The host must support `sales.guide.v1` before
the package can be activated.

```json
{
  "displayName": "Packing",
  "requiredCapabilities": ["sales.guide.v1"],
  "contributes": {
    "saleGuide": {
      "version": 1,
      "translations": {
        "en": {
          "title": "Pack the order",
          "steps": ["Check the item count against the basket.", "Bag cold drinks separately."]
        },
        "de": {
          "title": "Bestellung verpacken",
          "steps": ["Artikelanzahl mit dem Warenkorb abgleichen.", "Kalte Getränke separat verpacken."]
        }
      }
    }
  }
}
```

Open **More → Help · Extensions** in Keyboard, Touch or Modern. An operator
can assign a key in Shortcuts. This contextual command opens one host dialog
for all eligible guides in extension ID order. Escape returns to the till.
The host treats titles and steps as plain text. Each article identifies its
source. No extension script runs and no basket data goes to an extension.

Use a language code such as `ta` or `pt-BR`. The host tries the operator's
locale, language and then the required English copy. Supply up to 80 locales,
an 80-character title and 1–12 steps of up to 240 characters each. Control
characters, extra properties and unsupported versions fail validation.
Only include public operating instructions suitable for authorized staff.
Never include secrets or customer records.

The till checks availability in the background at mount when the host has
a readable candidate. Discovery returns only availability and session scope.
Each opening rechecks branch installation, digest, staff access and enabled
state. Removal of the last guide hides the action on the next successful
lookup. Close a previously opened dialog to discard its snapshot. Reopen
Sales after first installation, reactivation or failed discovery. A request
failure leaves checkout available. There is no new route, payment command,
database collection or synchronization lane. Signed packages and installation
grants must already be available on each till. This does not change Classic's
sales workspace or introduce a marketplace.

Local fixture flags for `frontend/modern/tests/sandbox.cjs` are
`--basket-fields --sale-guides` and optionally `--basket-no-access`.
The fixtures generate temporary signed packages for a synthetic database.
