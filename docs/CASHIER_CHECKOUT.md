# Cashier checkout and discount approvals

## At the till

1. Choose the correct branch, sign in, and open a register if required. Select the customer before checking their price. Confirm the selling unit, quantity, tax and payable amount.
2. Add a product with a saved discount. A cashier who can sell should be able to accept the calculated total without entering a manager PIN. A higher printed MRP alone has no bearing on staff permission.
3. Enter any discretionary discount separately. Check the amount before asking a manager to approve the bill. A manager should review the items, total and reason, then enter their own PIN or swipe their own card. Keep credentials private.
4. Cancel to return to the tender. If a price or eligibility changed, refresh the item and review the new bill with the customer. After a connection failure check Sales History and pending orders before trying again. Do not collect payment twice.
5. In Add Employee, verify Cashier / POS Operator, select only the assigned branches and registers and save. Reopen and confirm the role. Use Custom for explicit exceptions. If role data is unavailable, reload the employee form and check access to Roles. Existing staff retain their assignments.

## Access decisions

The table assumes sale write access, a valid session and register, and eligible products. Ordinary checkout never grants access to reports, voids, returns, drawer actions or employee maintenance.

| Effective access | Catalog price | Manual discount | Counter price override |
| --- | --- | --- | --- |
| Owner, admin, store manager defaults | Sell | Within configured limit | Permitted where pricing policy allows |
| Shift supervisor default | Sell | Up to 20%, then approval | Approval |
| Cashier / POS Operator | Sell | Approval | Approval |
| Custom without grants, with sales write | Sell | Approval | Approval |
| Custom with discount grant and positive cap | Sell | Through cap inclusive, then approval | Separate grant |
| Inventory-only or no sales write | No checkout | No checkout | No checkout |
| Legacy account without POS matrix | Existing checkout rules | Compatibility behavior retained | Existing pricing restrictions |

A zero cap means uncapped **only** if the discount action is granted. Local approval and remote Business approval have different eligibility checks. Business approval remains limited to supported bills. A coupon, points redemption or a campaign must still satisfy its own eligibility, budget, stacking and time restrictions. A cashier cannot make an arbitrary price eligible by giving it a promotion name.

## Examples before separate tax

| Price and action | Result | Reason |
| --- | --- | --- |
| MRP 1,000 and selling price 900 | 900 | No discount action |
| Selling price 1,000 with catalog 10% or 100 off | 900 each, 1,800 for two | Product rule |
| Full-price 1,000 with 10% entered at the till | 900 | Manual 10% |
| Catalog 10% replaced by 19% on 1,000 | 810 | Additional 90 on 900 is 10% |
| Two units at 900 plus 180 off the bill | 1,620 | Additional 10% |
| A manual 10% reduction followed by a further 10% bill discount | 810 on 1,000 | Combined reduction of 19% |

The checkout API resolves unit, branch catalog, customer price list, outlet, currency and tax. It computes the eligible and submitted lines through the same tax engine and tests the incremental reduction before saving. A replacement fixed amount takes precedence over percentage aliases. A cap covers the deepest manual line, the extra discount and their combined bill impact. A held order requires evaluation when charged. The local discount approval is bound to the submitting cashier, branch and basket including the request identity. After upgrading, obtain a fresh approval for any pending legacy PIN. Price changes, coupon redemption, loyalty and remote decisions have separate controls.

## Product references and limits

- [Shopify POS permissions](https://help.shopify.com/en/manual/your-account/users/roles/permissions/pos-permissions) distinguish a staff member entering a custom discount from applying discount codes. Shopify offers distinct permission choices. Posnic uses its effective POS grants, caps and manager approval paths.
- [Square discount setup](https://squareup.com/help/us/en/article/3955-create-and-manage-discounts) describes quantity, schedule, customer-group and category rules, as well as manual discounts. In Posnic only a rule actually resolved by checkout can establish eligibility. These examples do not add new campaign types.
- [Dynamics 365 Commerce pricing operations](https://learn.microsoft.com/en-us/dynamics365/commerce/pos-pricing-functions) separate price changes, system discounts, manual reductions and repricing. Posnic evaluates its own item and sale fields. It does not adopt Dynamics transaction locks.
- [Dynamics margin checks in preview](https://learn.microsoft.com/en-us/dynamics365/supply-chain/unified-pricing-management/upm-pos-margin-check) evaluate manual reductions and overrides against configurable margin thresholds. A Posnic discount cap is a percentage of eligible price. It does not measure profit margin or introduce a new margin policy.

## Regression checklist

Use isolated synthetic shops on deployed web and Windows. Record build, role, branch, register state, currency, tax setup and actual outcome for every row.

- [ ] Create, reset, explicitly select Custom, save, reopen and sign in again. Test delayed and unavailable roles, API users, invitations and existing staff. Verify grants after sync.
- [ ] Repeat the examples for each permitted role and verify restricted staff cannot submit directly. Test below, at and above each cap, legacy grants, changed requests and cancelled approval with keyboard and touch.
- [ ] Check tax-inclusive and tax-exclusive lines in 0-, 2- and 3-decimal currencies, including a non-English and an RTL interface. Repeat in an Indian GST, other GST, VAT and unconfigured shop.
- [ ] Test customer prices, quantity and scheduled offers, expired rules, restricted promotions, coupons, loyalty and incompatible combinations where supported. Recheck when changing customer, quantity, unit or branch.
- [ ] Park and resume, cancel, edit, return, switch cashier, restart, retry offline and reconnect. Verify no reused authorization or duplicate tender. Test required and optional registers, cash and split tender.
- [ ] Reconcile displayed total, receipt, paid amount, inventory, history and audit. Compare classic, keyboard and mobile checkout where supported.
