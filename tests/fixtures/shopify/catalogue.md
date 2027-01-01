# Offline Shopify catalogue preview

Run `node --test tests/shopify-catalogue-fixture.test.js` from the repository
root. This synthetic input is a local projection for [#86](https://github.com/Posnic/POS/issues/86)
and [#135](https://github.com/Posnic/POS/issues/135) under [#34](https://github.com/Posnic/POS/issues/34).
It exercises a proposal for [#81](https://github.com/Posnic/POS/issues/81).
It does not load the POS API, fetch a provider response, grant access or write inventory.

## Mapping examples

Each input represents one store. The preview key combines store, product,
variant and location IDs. Inventory levels join variants by inventory item ID.
The SKU is a check for ambiguity within a store, never the cross-store key.

- P1 is a notebook with one unnamed variant. Keep barcode `000123` as text
  and price `4.50` as decimal text in EUR. L1 shows eight available. L2 shows
  zero. L3 has five but no assigned branch, so those five remain under review.
- P2 is a draft. Blue and red appear as separate inactive previews, with
  distinct variant IDs, prices and SKUs. The red variant has no barcode.
  Unsupported metadata such as `unsupportedTheme` stays out of the preview.

Each source location must resolve to exactly one branch in this store.
The branch names are synthetic aliases. A future importer must resolve an
authorized branch and validate currency, price and active status before
converting to the [item model](../../../api/src/models/item.model.js).
The preview's active flag corresponds to `is_active`. The available quantity
is a snapshot, never an adjustment or a replacement for on-hand quantity.

A missing or ambiguous location, unknown or ambiguous inventory item,
blank or duplicate SKU, or invalid available quantity requires review.
Zero is valid. Never sum multiple locations or choose one by position.
Resolving multi-location conflicts is a separate task. This exercise does
not cover concurrency, stock writes, remote authentication or live sync.
