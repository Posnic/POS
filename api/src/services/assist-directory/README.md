# POS capability directory

AI Assist uses this directory for product discovery on the desktop and web. The compiled inventory ships with the API. Staff can continue publishing operator instructions and FAQs through Intranet → AI Assist → Knowledge.

## Register a change

1. Register the real screen in the POS router and add its menu entry. The build reads the menu, command palette and router patterns. A dynamic pattern describes a route shape. A module must implement the corresponding handler before the route will work.
2. Give form controls stable names and associated labels. Use native types and required attributes where applicable. The build records the form or template, field name, display label, control type and declared requirement. Conditional requirements and dynamically inserted controls need a workflow entry or published guide.
3. Add a workflow to `workflows.json` when the operator needs instructions. Supply a page hash, aliases and steps. Reference a form ID or view path for fields, and optionally a documented OpenAPI operation ID. The builder verifies each reference. For an example, see the customer form and sales report entries.
4. For signed extensions, declare destinations using the extension manifest's existing search contributions. Assist reads the same installation, package digest, lifecycle and operator permission checks as the Extensions page. Registered extension pages and create destinations appear when staff ask for available extensions.
5. Run `node scripts/build-assist-directory.cjs` from the checkout and commit the inventory. Run `node --test tests/assist-directory.test.js` to catch stale entries and broken references.

## What the directory describes

The inventory includes static menu destinations, router patterns, form and report controls, and documented API method/path/operation IDs. It contains no shop records or input values. The operator can ask which fields a customer form takes, how to filter a sales report, which reports exist, and how to contact support or report an issue. Contact support opens the same Help & feedback form as the POS footer.

Core navigation is a product reference. Availability in an individual shop depends on the installed features and current role. Registered operations are documentation. Each executable action still needs an explicit tool adapter, current operator authorization, outlet scope and the existing approval policy. The runtime uses the product API for changes.

The OpenAPI inventory describes documented operations. Request validation and response contracts remain with the corresponding API routes. Form input types describe the UI and do not establish a database schema.
