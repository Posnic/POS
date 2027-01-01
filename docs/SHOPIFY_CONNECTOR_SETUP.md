# Shopify connector setup and limits

This is a contributor guide for [#85](https://github.com/Posnic/POS/issues/85)
under the [extension programme](https://github.com/Posnic/POS/issues/34).
Start with synthetic records. POSNIC can label a sale as Shopify, but a
channel label alone does not import an order. This guide adds no live
connection, authorization flow or marketplace listing.

## Choose the test environment

| Environment | What to do | Limit |
| --- | --- | --- |
| Community Edition, offline | Read synthetic product and order files locally. Preview the mapping and reconcile amounts without a Shopify account. | Live reads require network access. A local preview must leave sales and stock unchanged. |
| One merchant, future custom integration | For an authorized pilot, use a custom app installed for that merchant. Keep secrets in a separately managed connector. | Custom distribution is for one store or stores within the same Shopify Plus organization. A client credentials grant is restricted to an app and stores in the same organization. |
| Unrelated merchants, future public app | Plan for each merchant to install and authorize the public app. The proposed POSNIC Cloud service would handle OAuth, per-shop authorization and revocation. | Public distribution requires Shopify review. Neither a shared access token nor a local install authorizes other merchants. |

Shopify's old private apps are a legacy option. For new work, review
[distribution methods](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method)
before choosing one. Shopify does not allow changing that selection later.
Check [client credentials eligibility](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant)
separately. Custom distribution alone does not confer eligibility.

## Request only the reads being tested

Offline fixtures require **no scopes**. For an authorized GraphQL Admin API
pilot, start with one read capability at a time.

| Task | Candidate scope | Boundary |
| --- | --- | --- |
| Read [products](https://shopify.dev/docs/api/admin-graphql/latest/objects/Product) and variants | `read_products` | Keep stock quantities and location data outside this first catalogue check. |
| Read [orders](https://shopify.dev/docs/api/admin-graphql/latest/objects/Order) | `read_orders` | The default history window covers the last 60 days. Older orders require separate approval and `read_all_orders` in addition to the order scope. |
| Look up [customers](https://shopify.dev/docs/api/admin-graphql/latest/objects/Customer) separately | `read_customers` | Omit this scope for anonymous order previews. Request it only for an explicit customer lookup. |

Check the installation's granted [access scopes](https://shopify.dev/docs/api/usage/access-scopes)
and [protected customer data requirements](https://shopify.dev/docs/apps/launch/protected-customer-data)
before reading protected fields. An access error or a redacted field must
remain visible in the review. Never turn it into a new customer or a zero
amount. No write access is needed for these checks.

## Rehearse the mapping without a store

1. Use an isolated test directory and an in-memory adapter with no network
   calls. Create two fictional stores, each with product ID `P1`, variant
   `V1` and order `O1`. Use different SKUs in the two stores. Omit buyer
   details. Do not copy a merchant payload into a fixture.
2. Follow the [shared product mapping](https://github.com/Posnic/POS/issues/81).
   Keep the store and variant identities together. Confirm that the same
   product ID in the other store cannot update the first record. Leave an
   unmapped location for review.
3. For a synthetic order with tax excluded from line prices, start with
   EUR 100.00 before discount, subtract EUR 10.00, then add EUR 21.00 tax
   and EUR 5.00 shipping. Expect EUR 116.00. Keep a customer-facing USD
   127.60 total separately. Verify each currency using its own minor units.
   Do not add tax twice or infer an exchange rate from these examples.
4. Replay the same order. Expect a single preview for that store and order,
   with no second sale or stock movement. Remove the expected customer-facing
   total from the two-currency example and require review. Repeat with a
   missing scope and a disconnected provider. Confirm the local till still
   works and no failed read becomes a successful import.

The [multi-currency examples in PR #1493](https://github.com/Posnic/POS/pull/1493)
are proposed fixtures. They do not cover settlement, refunds or fulfillment.
Keep provider code outside the shared POS API and follow the
[isolated connector transport](EXTENSION_CONNECTOR_TRANSPORT.md) for any
future host integration. Keep shop domains, tokens and app secrets out of
commits, fixtures, logs and screenshots.
