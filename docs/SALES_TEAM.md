# Sales Team

Enable **Sales Team** in Features for the selected branch. Existing branches default to off. Manage → Sales Team contains People & badges, Incentive plans, Checkout rules and Monthly report. Configuration and compensation require both branch and user write access. Standard counter staff with sales write access can select an active person without seeing plans.

## Counter workflow

- Add a person with a unique short code. An optional account link lets the same person sell and bill. The link grants no access. A no-login seller can be selected in Workforce roster planning. Clock-in, payroll, register and sale tip ownership still use existing user records.
- Use **Download QR** to save a PNG badge with a QR, name and short code. Use **More → Print badge** for direct printing. Replacing a QR or changing active status invalidates the previous QR on updated installations. A copied badge identifies a claim only. It cannot sign in or approve payments.
- In Classic or Modern retail checkout, select a name, type a code or scan the badge. The branch can leave selection optional, suggest the eligible signed-in employee or require an explicit choice. A parked cart retains its seller. Use Classic to correct a parked assignment before settlement if needed.
- The owner can review monthly results by name or code and export the matching summary. Expand a row for invoices, cashier and linked returns. The signed-in operator remains the original cashier even when someone else receives credit. Historical invoices without Sales Team attribution are excluded.

## Estimate policy

One person receives the whole bill. Plans are assigned to selected people for a calendar month in the branch timezone. The last saved plan for an effective month wins. It carries forward until superseded. A manual amount applies only to its specified month. Backdating changes historical estimates. No pay is posted and there is no permanent payroll close.

The six editable starter plans cover a sales percentage, per bill, per unit, a monthly target, progressive slabs and a commission with a target bonus. Choosing a starter fills in the plan name, method and figures. It leaves selected people and the month intact. Review the amounts in the branch currency before saving. No starter applies automatically.

Use **Export PDF** for a monthly summary or **Export CSV** for spreadsheet analysis. Both use the selected month and salesperson filter, with returns and estimated incentives. Expand a row on screen for the underlying bills.

Estimates use two-decimal currency, posted merchandise including sales on credit, recorded costs and discounted amounts excluding taxes. Bill discounts are apportioned by line. Item incentives use sold units, including fractional units. Category and product rules match one exact saved name or SKU, respectively, or its stable ID. A flat slab uses one reached rate. Progressive slabs apply each rate only to its band. Threshold bonuses use net sales. A full return reverses bill credit. A later return recalculates the change in the original month's entitlement and records the difference in the return month. Deleted invoices disappear from the live calculation. Resolve unmatched returns before relying on estimates.

## Synchronization and rollout

- Existing branch settings carry the feature flag. A version-checked settings document per license and branch stores people, account links, badge versions, checkout rule and dated plan history. A paired desktop reads the synced copy and edits are directed to the cloud. The sales lane carries the selected identity and original line facts preserved on the first return. Replaying a document does not post a payment or add a new credit.
- POS and Gateway manifests were compared against Gateway revision 40d9390. Branches and settings use the global batch lanes, sales uses the branch realtime lane. No new transport collection or private component is packaged. The API scopes the directory and reports by authenticated license and branch. Workforce stretches remain on the originating scheduler. Local hints can be absent on a different till.
- Upgrade API and frontend together before enabling. Keep optional mode through rollout. Modern retains its existing review-only gate. An offline till can use stale settings until synchronization, including a replaced badge. Reconnect and compare the owner report with every participating till before using it for incentives. Verify actual agent propagation, duplicate delivery, QR scanner and printer at the target shop. No live deployment is implied.
- Local tests use a disposable shop. Run `node --test tests/sales-team.test.js` and, after building frontend assets, `node frontend/modern/tests/sales-team.cjs`. The database copy test checks document replay and isolation without exercising the real transport.
