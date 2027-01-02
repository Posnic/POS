# Shopify order prices and tax

Run `node --test tests/shopify-tax-prices-fixture.test.js` for
[issue #242](https://github.com/Posnic/POS/issues/242).
All orders are synthetic. The normalized amounts are EUR cents. Each discount
applies once to the whole line in the same price basis as the unit price.

| Order                       | Listed amount | Discount |  Net | Tax lines  | Total |
| --------------------------- | ------------: | -------: | ---: | ---------- | ----: |
| Exclusive                   |       3 × 333 |        8 |  991 | A 50, B 50 |  1091 |
| Inclusive                   |          1100 |        9 |  991 | A 50, B 50 |  1091 |
| Inclusive with untaxed item | 2 × 600 + 300 |      120 | 1200 | C 180      |  1380 |

In the exclusive example, add tax to the discounted amount. In the inclusive
example, subtract the recorded tax to recover net. The third example keeps
the untaxed item separate and applies the discount only to the taxed line.

The examples use additive rates and half-up rounding on each component.
Two 5% components on 991 each round from 49.55 to 50. Applying 10% once
would give 99. The one-cent difference in `roundingMinor` explains the
reported tax and is already included in the total. A shifted cent between
components must fail reconciliation even when the grand total matches.

The fixture assumes explicit amounts and excludes shipping, refunds and
currency conversion. It makes no provider calls or accounting entries.
