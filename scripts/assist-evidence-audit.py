"""Reconcile isolated cash checkout and cancellation evidence without running archive code."""
import hashlib
import json
import re
import struct
import zlib

SUITES267 = ('checkout260', 'decisions261', 'contrast262')


def audit267(raw, suite):
    def check(ok, field):
        if not ok:
            raise ValueError(f'{suite}/{index}/{field}')

    def unique(pairs):
        obj = dict(pairs)
        check(len(obj) == len(pairs), 'duplicate key')
        return obj

    def equal(a, b):
        return json.dumps(a, sort_keys=True, allow_nan=False) == json.dumps(b, sort_keys=True, allow_nan=False)

    def identity(value):
        check(re.fullmatch('[a-f0-9]{24}', value) and value not in seen, 'identity')
        seen.add(value)

    index = 0
    seen = set()
    check(suite in SUITES267, 'suite')
    get = lambda name: raw('Retest/' + suite + '/' + name)
    source = get('inputs.json')
    digest = hashlib.sha256(source).hexdigest()
    plan = json.loads(source, object_pairs_hook=unique)
    records = get('records.jsonl').splitlines()
    check(len(records) == len(plan['cases']) == 100, 'count')
    paid = suite == 'checkout260'
    for index, (case, data) in enumerate(zip(plan['cases'], records), 1):
        row = json.loads(data, object_pairs_hook=unique)
        check(equal([case['id'], row['id']], [index, index]), 'sequence')
        check(row['seal'] == digest and row['build'] == plan['build'], 'source')
        identity(row['actor'])
        qty, price, cash = (case[k] for k in ('qty', 'price', 'cash'))
        total = qty * price
        check(total > 0 and (not paid or cash >= total), 'tender')
        check(len(row['events']) == 2, 'event count')
        ask, action = row['events']
        check(ask['status'] == action['status'] == 200 and ask['route'] == 'ask-posnic/ask', 'request')
        check(ask['question'] == case['question'], 'question')
        summary = ask['summary']
        check(len(summary['lines']) == 1, 'cart size')
        line = summary['lines'][0]
        identity(line['item_id'])
        check(equal(line, dict(item_id=line['item_id'], item_name=case['name'], qty=qty,
                               unit_price=price, line_total=total, line_tax=0)), 'line')
        expected = dict(customer='Walk-in', currency='INR', currencyDigits=2, total=total,
                        tax=0, rounding=0, line_adjustment=0)
        check(equal({k: summary[k] for k in expected}, expected), 'summary')
        check(ask['answer'].splitlines()[1:] == [
            f"{qty} × {case['name']} @ {price:.2f}", f"Total INR {total:.2f} including tax 0.00."
        ], 'answer')
        verb = 'confirm' if paid else 'cancel'
        match = re.fullmatch(r'ask-posnic/cash-sales/([a-f0-9]{24})/' + verb, action['route'])
        check(match, 'route')
        identity(match[1])
        initial = dict(audit=[], stock=50, bills=[], moves=[])
        check(equal(row['before'], initial) and equal(row['pending'], initial), 'preview')
        after = row['after']
        if paid:
            sale = action['sale']
            identity(sale)
            check(len(after['bills']) == len(after['moves']) == 1, 'posting count')
            bill, move = after['bills'][0], after['moves'][0]
            identity(move['_id'])
            check(re.fullmatch(f'INV-[A-Z0-9]+-{index:06d}', bill['sales_id']), 'invoice')
            check(equal(bill, dict(_id=sale, sales_id=bill['sales_id'], payment_status='Paid',
                                   cash_received=cash, change_due=cash-total, sales_total=total)), 'payment')
            check(equal(after['audit'], [[sale, total, 'Cash']]), 'audit')
            check(after['stock'] == 50-qty and equal(move, dict(_id=move['_id'], opening_balance=50,
                                                              closing_balance=50-qty)), 'inventory')
        else:
            check(action.get('cancelled') is True and 'sale' not in action and equal(after, initial), 'cancel')
        name = ('checkout-' if paid else 'decision-') + str(index) + '.png'
        check(row['file'] == name, 'capture')
        png = get(name)
        check(png.startswith(b'\x89PNG\r\n\x1a\n') and png[12:16] == b'IHDR', 'PNG')
        check(struct.unpack('>II', png[16:24]) == (case['width'], case['height']), 'viewport')
        offset = 8
        while offset < len(png):
            end = offset + 8 + int.from_bytes(png[offset:offset+4], 'big')
            check(end+4 <= len(png) and zlib.crc32(png[offset+4:end]) == int.from_bytes(png[end:end+4], 'big'), 'CRC')
            offset = end + 4
        check(png[-8:-4] == b'IEND', 'trailer')
    return index


if __name__ == '__main__':
    import sys
    import zipfile
    with zipfile.ZipFile(sys.argv[1]) as archive:
        for suite in SUITES267:
            print(suite, audit267(archive.read, suite))
