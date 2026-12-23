"""Compare real POS percentage checkout headers with an independent decimal oracle.

Run with Python 3 from a checkout with API dependencies installed. Output is
JSON suitable for offline review. No database or network is required.
"""
from decimal import Decimal, ROUND_HALF_UP
from itertools import product
import json
from pathlib import Path
import subprocess

API = Path(__file__).resolve().parents[1] / 'api'
NODE = """
const {calculateSaleHeader} = require('./src/services/sale-header');
const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const actual = input.map(([digits, gross, rate, coupon, loyalty, charge, roundOff]) => {
  const header = calculateSaleHeader({
    extra_discount_type:'percent', extra_discount:rate,
    coupon_discount_value:coupon, loyalty_redeem_value:loyalty
  }, Number(gross), {branchSettings:{currencyDigits:digits}, outletCharge:charge, roundOff});
  return [header.beforeManualDiscountForDoc, header.salesExtraDiscount,
    header.couponDiscountValue, header.loyaltyRedeemValue, header.roundOffForDoc,
    header.salesTotalForDoc, header.itemsTotalForDoc];
});
process.stdout.write(JSON.stringify(actual));
"""


def cases():
    amounts = (1, 5, 9, 10, 15, 50, 99, 100, 101, 105, 555, 999, 1003, 1035,
               1150, 1606, 9999, 10000, 1234567, 99999999)
    rates = ('0', '0.01', '0.25', '1', '5', '10', '12.5', '15', '25', '33.33',
             '50', '75', '99.99', '100')
    for digits, units, rate, stacked, rounding in product(
            range(5), amounts, rates, (False, True), (False, True)):
        unit = Decimal(1).scaleb(-digits)
        gross = units * unit
        coupon, loyalty, charge = (7 * unit, 4 * unit, 3 * unit) if stacked else (0, 0, 0)
        yield [digits, str(gross), rate, str(coupon), str(loyalty), str(charge), rounding]


def expected(row):
    digits, gross, rate, coupon, loyalty, charge, rounding = row
    unit = Decimal(1).scaleb(-digits)
    gross = Decimal(gross)
    net = (gross * (1 - Decimal(rate) / 100)).quantize(unit, rounding=ROUND_HALF_UP)
    coupon = min(net, Decimal(coupon))
    loyalty = min(net - coupon, Decimal(loyalty))
    due = net - coupon - loyalty + Decimal(charge)
    total = due.quantize(Decimal(1), rounding=ROUND_HALF_UP) if rounding else due
    return [gross, gross - net, coupon, loyalty, total - due, total, total]


def main():
    rows = list(cases())
    raw = subprocess.run(['node', '-e', NODE], cwd=API, input=json.dumps(rows),
                         text=True, stdout=subprocess.PIPE, check=True)
    actual = json.loads(raw.stdout, parse_float=Decimal, parse_int=Decimal)
    if len(actual) != len(rows):
        raise ValueError('Result count differs from case count')
    results = []
    for row, received in zip(rows, actual):
        target = expected(row)
        results.append({'input': row, 'expected': list(map(str, target)),
                        'actual': list(map(str, received)), 'passed': received == target})
    failed = sum(not r['passed'] for r in results)
    print(json.dumps({'inputs': ['digits', 'subtotal', 'percent', 'coupon', 'loyalty',
                                'charge', 'roundOff'],
                      'outputs': ['subtotal', 'discount', 'coupon', 'loyalty',
                                  'rounding', 'total', 'itemsTotal'],
                      'cases': len(rows), 'failed': failed, 'results': results}))
    if failed:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
