# Linked variants

Use **Items → Linked variants** for grouped items. The standard item importer remains separate. Save pending edits first. In **Edit Item → Add combinations**, enter values for the new member. For a standalone product, describe the saved item's attributes and values too. It keeps its ID, history and stock.

## Preparing a file

Download the example or export existing variants. Use UTF-8 and preserve identifier columns as text in spreadsheets, especially leading zeros. Comma, semicolon and tab separators are supported. Quote fields containing separators or quotes and double embedded quotes. Use a decimal point without thousands separators.

Each row represents one sellable combination. These rows create two shirts.

    action,group_sku,product,sku,barcode,selling_price,stock,attr:Colour,attr:Size,attr:Fabric
    create,TS-01,Café shirt,TS-01,001230,24.50,8,青,S,Cotton
    create,TS-01,Café shirt,TS-02,001231,26,0,Red,XL,Linen

- **create** requires a product name, a unique SKU per row, a selling price and at least two members. Repeat one member's SKU as group_sku. The importer saves this member first. Keep the same group SKU for every row of that family in one file.
- **append** uses an existing member's SKU as group_sku. Use the same product name and attribute names. Give each addition a fresh SKU. New members track inventory and start at zero if stock is blank. Specify their own prices and barcode. Check taxes, photos and other settings separately.
- **update** uses an existing SKU and its group. Start with an export. Keep item_id, version, group_sku, sku, product and attributes intact. Edit barcode, selling_price, company_price (cost), mrp_price or stock. Blank cells preserve saved fields. Zero sets a numeric field to zero. Leave current_stock as exported and enter the new absolute quantity in stock. A changed balance requires a fresh export. SKU renaming, removal and clearing barcodes are outside this workflow.
- **link** retains a standalone item as the first member. It requires the original ID and SKU. Use Edit Item for this step.

Check the proposed mappings. Map custom columns to **Attribute** and name each one. Prefix attribute names with `attr:` for automatic recognition. Different families can use different columns. Leave unrelated attribute cells blank. Each family needs a consistent set of attributes. A slash surrounded by spaces separates legacy attributes and cannot appear within an attribute name or value.

## Preview, recovery and limits

Inspect changes before applying. Record numbers count the header as record 1. Resolve all issues and preview again. Repeating creation skips matching existing combinations and preserves later price and stock changes. Use update for intentional changes. Omitted rows are never deleted.

If a saved row shows pending history, choose **Finish pending history**. This records the original change without resetting stock. Preview again afterward. Protected selling prices must be reviewed in Edit prices.

Writes are sequential. If processing stops, earlier successful rows remain saved. Check the reported row and export again to confirm current values before retrying.

Use one active branch with item read and write permission. Shared items and automatic cross-branch sharing require separate review. Limits are 5,000 records per batch subject to the shop limit, 10 MB per CSV, 200 columns, 1 to 32 attributes per combination, 200 characters per field and ten integer plus five fractional digits. Split larger catalogues. For a large family, create the first members together and append later batches using the same group SKU.

## Design references

[WooCommerce's CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/) explains mapping and parent SKU links. Posnic uses a sellable member SKU because its families have no separate parent item.

[Shopify's product CSV guide](https://help.shopify.com/en/manual/products/import-export/using-csv) explains dependencies between option columns and variant identity. Here a conflicting identity stops preview. [Shopify's inventory CSV guide](https://help.shopify.com/en/manual/products/inventory/getting-started-with-inventory/inventory-csv) distinguishes expected and desired stock per location. This workflow checks the active branch and compares the saved quantity before applying an adjustment.
