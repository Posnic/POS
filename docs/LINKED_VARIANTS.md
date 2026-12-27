# Linked variants

Use **Items → Linked variants** for grouped items. The standard item importer remains separate. Save pending edits first. In **Edit Item → Add combinations**, enter values for the new member. For a standalone product, describe the saved item's attributes and values too. It keeps its ID, history and stock.

## Preparing a file

Download the example or export existing variants. Use UTF-8 and preserve identifier columns as text in spreadsheets, especially leading zeros. Comma, semicolon and tab separators are supported. Quote fields containing separators or quotes and double embedded quotes. Use a decimal point without thousands separators.

The example download uses item_sku for the parent and sku for the child. The subitem worksheet instructions below cover generated codes. Older files can still identify groups by a member SKU. These rows use that older format.

    action,group_sku,product,sku,barcode,selling_price,stock,attr:Colour,attr:Size,attr:Fabric
    create,TS-01,Café shirt,TS-01,001230,24.50,8,青,S,Cotton
    create,TS-01,Café shirt,TS-02,001231,26,0,Red,XL,Linen

- **create** requires a product name, a unique SKU per row, a selling price and at least two members. Repeat one member's SKU as group_sku. The importer saves this member first. Keep the same group SKU for every row of that family in one file.
- **append** uses an existing member's SKU as group_sku. Use the same product name and attribute names. Give each addition a fresh SKU. New members track inventory and start at zero if stock is blank. Specify their own prices and barcode. Check taxes, photos and other settings separately.
- **update** uses an existing SKU and its group. Start with an export. Keep item_id, version, group_sku, sku, product and attributes intact. Edit barcode, selling_price, company_price (cost), mrp_price or stock. Blank cells preserve saved fields. Zero sets a numeric field to zero. Leave current_stock as exported and enter the new absolute quantity in stock. A changed balance requires a fresh export. SKU renaming, removal and clearing barcodes are outside this workflow.
- **link** retains a standalone item as the first member. It requires the original ID and SKU. Use Edit Item for this step.

Check the proposed mappings. Map custom columns to **Attribute** and name each one. Prefix attribute names with `attr:` for automatic recognition. Different families can use different columns. Leave unrelated attribute cells blank. Each family needs a consistent set of attributes. A slash surrounded by spaces separates legacy attributes and cannot appear within an attribute name or value.

## Converting a subitem worksheet

Save a copy of one sheet as CSV UTF-8. Format identifiers as text before entering them. Verify that leading zeros and long numbers have survived the conversion. Keep one heading row and one row per option. Blank separator rows are skipped and still count toward the original record numbers. An XLSX file cannot be imported directly.

1. Add **action**. For **create**, repeat the parent **Item_SKU** and give each option a distinct **SubItem_SKU**. Keep both headings even when cells are blank. A blank parent SKU groups rows by product name and category. Use explicit parent codes for similarly named products. Missing SKUs are generated during preview. Save the export for future updates. A parent barcode belongs only to the parent. It is never copied onto a child.
2. Check **Item_Name** maps to product, **SubItem_Name** to the Option attribute and **SubItem_barcode** to barcode. A missing barcode is allowed. Use **Selling_Price_SubItem**, **Cost_Price_SubItem** and **Stock_Count_SubItem** for selling price, cost and opening stock. Enter a confirmed cost on new subitems. Use zero only when intended. For ordinary CSV creation a mapped cost column also requires a value. Omitting the column in an ordinary file uses the shop's default zero cost.
3. Match **Category** to one active category in the selected branch. Create missing categories separately. Keep each family in one category and unit. **Sell_by_Unit_or_Fraction** maps to sale_mode. Unit sales use qty. For fraction, add a **unit** column and explicitly choose kg or g for weighed sales. Check that quantities, prices and costs use that same basis. No conversion is performed. Other fractional measures require separate review.
4. Review the preview before applying. To update, start from a fresh linked export. Category, sale mode and unit are checked against saved values. This workflow does not change them on existing items.

For **update**, include both SKU headings. A blank SubItem_SKU targets only the parent name or parent barcode. Supply only action, Item_SKU, an empty SubItem_SKU and the parent fields to change. The non-sellable parent has no stock or price. Its display name is exported as parent_name, separate from the original product name on each child. Both SKUs together target only that child. For stock changes, use the exported current_stock as the expected balance. Unknown parents, mismatched children and ambiguous rows block the batch. Use append with a known parent and a fresh child SKU for additions. Existing files without an Item_SKU column can still use group_sku.

## Preview, recovery and limits

Inspect changes before applying. Record numbers count the header as record 1. Resolve all issues and preview again. Repeating creation skips matching existing combinations and preserves later price and stock changes. Use update for intentional changes. Omitted rows are never deleted.

If a saved row shows pending history, choose **Finish pending history**. This records the original change without resetting stock. Preview again afterward. Protected selling prices must be reviewed in Edit prices.

Writes are sequential. If processing stops, earlier successful rows remain saved. Check the reported row and export again to confirm current values before retrying.

Use one active branch with item read and write permission. Shared items and automatic cross-branch sharing require separate review. Limits are 5,000 records per batch subject to the shop limit, 10 MB per CSV, 200 columns, 1 to 32 attributes per combination, 200 characters per field and ten integer plus five fractional digits. Split larger catalogues. For a large family, create the first members together and append later batches using the same group SKU.

## Deleted combinations

Deleted combinations stay deleted. When the first member was deleted and its saved parent identity is unique in this branch, export keeps Item_SKU, parent_name and Item_Barcode on the surviving options. The export uses a surviving member for group_sku. Use a fresh export for targeted child updates. Parent-only edits and create replay are blocked for that group. Use append with a fresh child SKU for a genuinely new combination.

Do not reuse a deleted parent code, even after the last option is removed. Conflicting parent records or missing identity evidence require review. Never recreate a group to recover a missing option.

## Design references

[WooCommerce's CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/) explains mapping and parent SKU links. Posnic stores parent metadata on the first member of a linked group. The importer can read a deleted member’s retained group identity without reactivating it.

[Shopify's product CSV guide](https://help.shopify.com/en/manual/products/import-export/using-csv) explains dependencies between option columns and variant identity. Here a conflicting identity stops preview. [Shopify's inventory CSV guide](https://help.shopify.com/en/manual/products/inventory/getting-started-with-inventory/inventory-csv) distinguishes expected and desired stock per location. This workflow checks the active branch and compares the saved quantity before applying an adjustment.
