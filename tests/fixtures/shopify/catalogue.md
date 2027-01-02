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

## Variant conflicts

For [#343](https://github.com/Posnic/POS/issues/343), the Blue option maps to
Pencil case / Blue, SKU PC-B, barcode 000124 and selling price 7.20.
Compare trimmed SKUs without regard to case across this store. Hold all
duplicate SKUs. Within each branch, hold every otherwise eligible row with
a shared barcode. Compare barcode strings exactly, preserving leading zeros.
A null barcode cannot cause a collision.

The optional local input represents existing items visible in each branch
of this shop. Hold any match by SKU, primary barcode or alternate barcode
for review. A match does not prove ownership. Never update a local product
based on one of these values. This example only returns a preview.

## Optional product images

[Media examples](media.json) for [#412](https://github.com/Posnic/POS/issues/412)
use the same synthetic P1 and P2 keys. These are selected fields from
[Product](https://shopify.dev/docs/api/admin-graphql/latest/objects/Product),
with a complete gallery for each example. No image is downloaded or saved.

For P1, preview the ready featured image first, then other ready images in
gallery order. Count each media ID once. The result is front, then back.
When the featured item is a video, the gallery gives back, then front.
Ignore video, external video, 3D models and unknown types even if a preview
is present. Skip processing, failed and missing images. See
[MediaContentType](https://shopify.dev/docs/api/admin-graphql/latest/enums/MediaContentType)
and [MediaImage](https://shopify.dev/docs/api/admin-graphql/latest/objects/MediaImage).

P2 has no media. Both variants still appear. Image references are a separate
preview and never change the item, price, barcode, branch or quantity.
