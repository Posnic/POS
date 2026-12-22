"""Offline review of the Posnic acceptance bundle. Does not execute archived code."""
import argparse
import base64
import collections
import copy
import hashlib
import json
from pathlib import Path
import re
import zipfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(entries):
    data = dict(entries)
    require(len(data) == len(entries), "Repeated JSON key")
    return data


def digest(data):
    return hashlib.sha256(data).hexdigest()


def employee_receipts(before, after):
    """Recalculate the signed-in report fixture without the POS amount helpers."""
    from decimal import Decimal, ROUND_HALF_UP

    rows = after["valid"]
    home = rows[0]
    eligible = [r for r in rows if r["branch_id"] == home["branch_id"] and
                r["license"] == home["license"] and not r.get("training") and
                r["payment_status"] == "Paid" and r["user_id"] == home["user_id"]]
    values = [r["items_total"] if r["sale_process"] == "PartialReturn"
              else r["sales_total"] for r in eligible]
    total = sum(Decimal(str(v)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) for v in values)
    require(len(values) == 3 and total == Decimal("14.14"), "Receipt calculation")
    require(before["malformed"] == after["malformed"] and len(after["malformed"]) == 8 and
            len(before["checks"]) == len(after["checks"]) == 57, "Receipt coverage")
    prompts = [c["prompt"] for c in after["checks"]]
    group = prompts[1:8]
    require(len(set(group)) == 7 and prompts[1:55] == group * 7 + group[:5] and
            prompts[0] == prompts[55] == group[0] and prompts[-1] not in group, "Report coverage")
    for index, (old, new) in enumerate(zip(before["checks"], after["checks"])):
        require(old["prompt"] == new["prompt"] and old["status"] == 200, "Receipt baseline")
        if index in (0, 55):
            require(new["status"] == 200 and new["metrics"][0]["value"] == f"INR {total}" and
                    new["answer"].endswith(f"INR {total} across 3 bills."), "Receipt amount")
        else:
            require(new["status"] == 409 and "receipt totals" in new.get("message", "") and
                    not new.get("metrics") and not new.get("answer"), "Unverified employee total")


LAYOUT_PREFIX = "Retest/responsive/"
VIEWPORTS = {320:568, 375:667, 390:844, 414:896, 568:320, 844:390, 768:1024,
             1024:768, 1280:720, 1440:900, 1920:1080}


def responsive_matrix(read, raw):
    """Verify browser evidence separately from native-device and holdout credit."""
    def get(name):
        return read(LAYOUT_PREFIX + name + ".json")

    def screenshot(name, width, height):
        data = raw(LAYOUT_PREFIX + name + ".png")
        require(data.startswith(b"\x89PNG\r\n\x1a\n") and
                int.from_bytes(data[16:20], "big") == width and
                int.from_bytes(data[20:24], "big") == height, "Viewport capture")

    composer = get("composer/results")
    require(not composer["errors"] and composer["browser"].startswith("Chrome/"), "Composer browser")
    rows = composer["results"]
    phases = {(w, h, m, p) for w, h in VIEWPORTS.items() for m in ("compact", "expanded")
              for p in ("normal", "keyboard", "restored")}
    require(len(rows) == len(phases) and
            {(r["width"], r["height"], r["mode"], r["phase"]) for r in rows} == phases, "Keyboard coverage")
    for row in rows:
        require(all(row[k] is True for k in ("header", "field", "send", "focus", "draft")) and
                not row["overflow"] and row["top"] >= 0, "Composer reachability")
        if row["phase"] == "keyboard":
            require(0 < row["visible"] < row["height"], "Keyboard resize")
            screenshot(f"composer/{row['width']}-{row['mode']}", row["width"], row["visible"])
    files = get("documents/Attachment-workspace")
    require(len(files) == len(VIEWPORTS) and {r["width"]:r["height"] for r in files} == VIEWPORTS and
            {r["theme"] for r in files} == {"dark","light"}, "Document coverage")
    for r in files:
        require(not r["errors"] and all(r["checks"][k] for k in
                ("headerVisible","keyboard","retainedItem","removed","invalidImageRecovered","pdfControls")),
                "Document recovery")
        require([v["name"] for v in r["states"]] == ["scan","photo","draft","pdf"] and
                all(not v["overflow"] and not v["violations"] and v["panels"] == [v["selected"]]
                    for v in r["states"]), "Document panels")
        for step in ("scan","photo","draft","error","pdf"):
            screenshot(f"documents/Attachment-{r['width']}-{step}",r["width"],r["height"])
    for width, height in VIEWPORTS.items():
        for kind, last in (("customers","next"),("payments","second")):
            prefix = f"reports/Workspace-{kind}-{width}"
            report = get(prefix)
            require(report["expandedRestored"] and report["restored"]["focus"] and
                    report["restored"]["visible"], "Workspace focus")
            for state, shot in (("initial","open"),("changed",last)):
                card = report[state]
                require(card["viewport"] == [width,height] == [card["width"],card["height"]] and
                        card["modal"] and card["closeHit"] and not card["covered"] and
                        max(card["overflow"]) <= 1, "Report layout")
                screenshot(prefix + "-" + shot,width,height)
                audit = get(f"reports/Audit-{width}-space-{kind}-{shot}")
                require(audit["passes"] and not audit["violations"], "Workspace accessibility")
            steps = get(prefix + "-tab")
            require(len(steps) >= 3 and all(step["inside"] and step["visible"] for step in steps),
                    "Keyboard traversal")
            first, changed = report["initial"], report["changed"]
            if kind == "customers":
                require(first["pagerVisible"] and changed["firstResultVisible"] and
                        changed["range"].startswith("11") and changed["first"] != first["first"] and
                        report["restored"]["first"] == changed["first"], "Customer pagination")
                links = [step for step in steps if step["tag"] == "A"]
                require(len(links) == 10 and min(min(link["width"],link["height"]) for link in links) >= 44,
                        "Customer targets")
            else:
                require(first["currencyTabs"] == ["INR","KWD"] and first["tabOverflow"] == 0 and
                        "15.00 INR" in first["text"] and "1.235 KWD" in changed["text"] and
                        report["restored"]["text"] == first["text"], "Chart switching")
        for mode in (("mini","full") if width in (320,568,768,1440) else ("mini",)):
            key = f"till/Till-{width}-{height}-{mode}-"
            t = get(key + "records")
            require(t["viewport"]["width"] == width and t["viewport"]["height"] == height and
                    t["browser"] == composer["browser"], "Checkout viewport")
            for step in ("review","short","cash","receipt","denied","actions","editing","interrupted"):
                screenshot(key+step,width,height)
            for step in ("review","short","cash"):
                frame = t[step]
                require(not frame["panelOverflow"] and not frame["feedOverflow"] and
                        not frame["audit"]["violations"] and frame["disabled"] == (step == "short"),
                        "Checkout layout")
                for target in ("total","cash","action"):
                    box = frame["geometry"][target]
                    require(box["visible"] and box["inside"] and
                            (target == "total" or not t["viewport"]["hasTouch"] or box["height"] >= 44),
                            "Checkout hit target")
            require(t["denied"] == 403 and t["clearance"]["visible"] and t["printVisible"] and
                    all(t["races"][k] is True for k in
                        ("oldSuccess","oldFailure","wrongId","wrongBranch","missingId","outlet","closed")),
                    "Receipt isolation")
            pay = t["payment"]
            snapshot = pay["committed"]
            require(t["beforeConfirmation"]["bills"] == t["interruption"]["before"] == 0 and
                    snapshot == pay["replay"] and len(snapshot["sales"]) == 1 and
                    pay["retry"]["saleId"] == pay["receiptId"] == snapshot["sales"][0]["_id"],
                    "Payment replay")
            bill = snapshot["sales"][0]
            subtotal = 5*40 + 3*20
            total = subtotal - subtotal//10
            require(bill["sales_total"] == total and bill["cash_received"] == 250 and
                    bill["change_due"] == 250-total and bill["payment_status"] == "Paid" and
                    sorted((log["opening_balance"],log["closing_balance"]) for log in snapshot["logs"]) ==
                    [(10,5),(10,7)] and t["stock"] == [["BULK",10],["C3",7],["P5",5]], "Checkout reconciliation")
            require(digest(raw(LAYOUT_PREFIX + key + "invoice.pdf")) == t["pdf"]["hash"], "Invoice digest")


def chart_matrix(read, raw):
    prefix = "Retest/chart-matrix/"
    get = lambda name: read(prefix + name)
    log = raw(prefix + "browser.tap").decode()
    passed = re.findall(r"^ok \d+ - (.+)$", log, re.M)
    require(len(set(passed)) == len(passed) >= 28 and "# fail 0\n" in log
            and "# skipped 0\n" in log and "# cancelled 0\n" in log
            and not re.search("^not ok", log, re.M), "Incomplete browser run")
    matrix = get("matrix.json")
    types = {"Line", "Area", "Bar", "Horizontal bar", "Grouped bar", "Stacked bar",
             "Donut", "Pie", "Scatter", "Heatmap", "Calendar heatmap", "Waterfall",
             "Pareto", "Funnel", "Sparkline", "Forecast"}
    require(set(matrix) == types, "Chart coverage")
    for name, tests in matrix.items():
        require(len(tests) >= 2 and set(tests) <= set(passed), "Missing checks for " + name)
    for width in [320, 768, 1440]:
        suffix = "-" + str(width) + ".json"
        scale = get("Scale" + suffix)
        require(scale["width"] == width and not scale["errors"] and scale["scale"] == [
            ["-1.125", "25%", "0%"], ["0.000", "0%", "25%"], ["3.375", "75%", "25%"]
        ], "Signed scale")
        require({row["title"] for row in scale["checks"]} == {
            "Absent measure", "Unsafe measure", "Bad scatter", "Negative area",
            "Incorrect closing", "Ranking mismatch", "Negative distribution",
            "Inverted funnel", "Incomplete group"} and all(
                row["overflow"] <= 1 and row["table"] for row in scale["checks"]), "Chart failure cases")
        drill = get("Drill" + suffix)
        require({r["title"] for r in drill} == {"Donut", "Pie", "Comparison", "Conversion",
                "Stock", "Profit", "Opening", "Closing", "Rank", "Remainder", "Pages"}, "Chart kinds")
        for r in drill:
            for key in ["chartAudit", "tableAudit"]:
                require(r[key]["checks"] > 0 and not r[key]["violations"], "Chart accessibility")
            if r["index"] is None:
                require(r["result"] == [], "Invented drill-down")
                continue
            selected, = r["result"]
            source = r["view"]["rows"][r["index"]]
            require(selected["focus"] and selected["visible"] and selected["cells"][0] == source[0]
                    and float(selected["cells"][1].replace(",", "")) == source[1], "Chart source row")
        series = get("Period" + suffix)
        require("No recorded data" in series["gap"] and {s["mode"] for s in series["samples"]} ==
                {"chart", "area", "scatter", "expanded"}, "Missing period")
        for sample in series["samples"]:
            selected = sample["selected"]
            require(selected["focused"] and selected["visible"] and
                    selected["values"][0] == series["rows"][sample["position"]][0], "Trend drill-down")
        overlap = get("Overlap" + suffix)
        require(overlap["selected"] == ["2026-04-21", "75.00", "4"]
                and not overlap["audit"]["violations"], "Overlapping points")
    hours = get("Hours.json")
    require([r["width"] for r in hours] == [320,375,390,414,768,1024,1280,1440,1920] and
            all(not r["errors"] and r["csv"] and r["scans"] and
                all(not scan["violations"] for scan in r["scans"]) for r in hours), "Hourly heatmap")
    require(all(len(r['rejected']) == 7 for r in hours if r['width'] in [320,1280]), "Rejected hour data")
    for width in [320,768,1440]:
        readings = get(f"Inspect-{width}.json")
        require(len(readings) >= 3 and all("No recorded data" in item["absent"] and
                '0.00' in item["zero"] for item in readings), "Missing versus zero")
    require({r['name'] for r in get('PaymentGuard.json')} ==
            {'single','swapped','precise','negative','missing','zero','equal','small'}, "Payment breakdown")
    require(not get("Calendar-layouts.json")["errors"], "Calendar errors")


def reconcile(scores, rubric, names, tests):
    require(len(scores) == len(rubric) == 25, "Incomplete scorecard")
    total = credited = 0
    sources = set()
    for i, (entry, rule) in enumerate(zip(scores, rubric), 1):
        require(entry["id"] == rule["id"] == f"Q{i:02d}", "Dimension order")
        require(entry["name"] == rule["name"] and entry["target"] == rule["target"] == 10,
                "Changed dimension")
        require(len(entry["criteria"]) == len(rule["criteria"]), "Missing criterion")
        require(sum(c["weight"] for c in rule["criteria"]) == 10, "Bad weights")
        subtotal = 0
        for score, spec in zip(entry["criteria"], rule["criteria"]):
            require(all(score.get(k) == v for k, v in spec.items()), "Altered rubric")
            amount = score["awarded"]
            require(type(amount) is int and amount in (0, spec["weight"]), "Invalid credit")
            if not amount:
                continue
            files = score.get("artifacts", [])
            require(files and set(files) <= names, "Missing evidence")
            if spec.get("evidenceTest"):
                require("Test-summary.tap" in files and tests[spec["evidenceTest"]] == 1,
                        "Unconfirmed test")
            sources.update(files)
            subtotal += amount
            credited += 1
        require(entry["awarded"] == subtotal, "Dimension total")
        total += subtotal
    return total, credited, len(sources)


def history(case):
    require(case["before"] == case["after"], "Sales changed")
    rows = case["before"]
    require(len(rows) == 3 and len({v["customer_id"] for v in rows}) == 1, "Fixture scope")
    from datetime import datetime
    parse = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    login = parse(case["login"])
    fresh = case["fresh"]
    require(parse(fresh["scope"]["from"]) == login, "Session boundary")
    current = [r for r in rows if login <= parse(r["date"]) <= parse(fresh["scope"]["to"])]
    require(len(current) == 1, "Session inclusion")
    for group, payload in [(rows, case["result"]), (current, fresh)]:
        amount = sum(r["sales_total"] for r in group)
        require(payload["presentation"]["rows"][0][1:] == [1, len(group), f"INR {amount:.2f}"],
                "Session turnover")
    for mode in ["limited", "closed"]:
        require(len(case[mode]) == 3, "Missing history read")
        for saved in case[mode]:
            require(saved["intent"] == "restricted" and saved["metrics"] == [] and
                    set(saved) == {"answer", "intent", "metrics", "mode"}, "Restricted payload")


def reply_checks(read):
    prefix = "Retest/discovery-v3/"
    case = read(prefix+"case.json")
    require(case["requested"] == "archive" and case["injected"] == "restore" and
            case["tool"] == "withdraw_product" and case["status"] == 409 and
            case["result"]["type"] == "error" and case["result"]["data"] is None and
            case["result"]["code"] == "ASSIST_UNVERIFIED_REPLY", "Unverified action accepted")
    require(case["submissions"] == 1 and case["before"] == case["after"] and
            case["before"]["stock"] == 8 and len(case["before"]["counts"]) == 4, "Action replay or mutation")
    matrix = read(prefix+"matrix.json")
    tests = set(read(prefix+"services.json"))
    names = {item["name"] for item in matrix["actions"]}
    require(len(names) == len(matrix["actions"]) >= 26, "Missing action")
    for entry in matrix["actions"]:
        name = entry["name"]
        for suffix in ["dispatches once to the designated service", "withheld action has no effects",
                       "propagates failure without retry", "rejects incomplete replies",
                       "rejects unrelated replies and mixed approval controls before saving an answer"]:
            require(name+" "+suffix in tests, "Missing dispatch test")
        for variant in entry["outputSchema"]["oneOf"]:
            fields = variant["properties"]
            require("intent" in variant["required"] and fields["intent"]["const"] and all(
                fields.get(k) is False for k in ("invoice_review", "kitchen_review", "purchase_review",
                    "sale_review", "setting_review", "purchase_return_token", "receipt_print",
                    "restaurant_enable")), "Unexpected action control")
    profiles = read(prefix+"release.json")["profiles"]
    require(len(profiles) == 4 and profiles[-1]["mode"] == "read" and
            not profiles[-1]["actions"] and not profiles[1]["actions"], "Action grant drift")
    for profile in profiles:
        for kind in ("reports", "actions"):
            require(all(row in matrix[kind] for row in profile[kind]), "Contract drift")


DRAFT_PATH = 'Retest/draft-integrity/'


def draft_checks(read, raw):
    for fixture in ('api.json', 'replica.json'):
        cases = read(DRAFT_PATH+fixture)
        require([row['fault'] for row in cases] == ['missing', 'wrong outlet', 'wrong number', 'wrong id', 'none'],
                'Quotation scenario coverage')
        for row in cases:
            valid = row['fault'] == 'none'
            require(row['status'] == (200 if valid else 400) and
                    row['action'] == ('completed' if valid else 'needs_review') and
                    row['records'] == int(row['fault'] != 'missing') and
                    row['before'] == row['after'] and row['stock'] == row['before']['stock'] == 10 and
                    row['replay'] == 400, 'Quotation persistence')
    views = read(DRAFT_PATH+'drafts.json')
    labels = {'quotation':'Quotation saved.', 'return':'Supplier return recorded.', 'order':'Purchase order draft saved.'}
    expected = {(name, fault) for name in labels for fault in (
        'valid', 'empty', 'different draft', 'different type', 'pending', 'missing record', 'network',
        'mixed controls', 'read only')}
    expected.update(('order', fault) for fault in ('recovered', 'wrong recovery', 'duplicate records'))
    require(len(views) == len(expected) and {(v['name'], v['fault']) for v in views} == expected, 'Approval coverage')
    for v in views:
        name, fault, text = v['name'], v['fault'], v['text']
        require(v['attempts'] == int(fault not in ('mixed controls', 'read only')), 'Approval replay')
        if fault in ('valid', 'recovered'):
            require((labels[name] if fault == 'valid' else 'Purchase order drafts saved.') in text and
                    'Save not verified' not in text, 'Missing approval result')
        else:
            require(not any(label in text for label in [*labels.values(), 'Purchase order drafts saved.']) and
                    (fault == 'read only' or ('could not verify this review' if fault == 'mixed controls'
                     else 'Save not verified') in text), 'False approval success')
        expected_file = 'Draft-'+name+'-'+fault.replace(' ', '-')+'.png'
        require(v['file'] == expected_file and raw(DRAFT_PATH+expected_file).startswith(b'\x89PNG\r\n\x1a\n'),
                'Approval screenshot')


CATALOG_PATH = "Retest/catalog-access/"


def catalog_checks(read):
    """Reconcile signed replay results independently of the test's policy table."""
    get = lambda name: read(CATALOG_PATH + name + ".json")
    data = get("matrix")
    kinds = set(data["matrix"])
    sensitive = "cost category_prices margin_prices merge_items cost_prices clearance_coupon".split()
    coupons = "budget_coupon seasonal_coupon coupon_retire customer_coupon quantity_coupon weekend_coupon clearance_coupon".split()
    rules = {
        "none": [],
        "item": sensitive + "create price discount bundle archive restore variants barcodes categorise branch_share quantity_coupon weekend_coupon".split(),
        "setting": coupons + ["tax", "group_pricing", "loyalty_program"],
        "customer": "customer customer_group customer_contact group_pricing loyalty_program customer_coupon".split(),
        "category": ["category", "categorise", "weekend_coupon"],
        "branch": coupons, "financials": sensitive, "insights": sensitive,
        "receiving": ["cost_prices"], "sharing": ["branch_share"],
        "legacy destination": ["branch_share"],
        "sales": ["clearance_coupon"], "session": ["clearance_coupon"],
    }
    require(kinds == set().union(*rules.values()), "Catalog operations")
    rules.update(dict.fromkeys(["actions", "wrong outlet", "unknown operation"], kinds))
    require(len(data["results"]) == len(rules) and
            {r["missing"] for r in data["results"]} == set(rules), "Catalog profiles")
    for row in data["results"]:
        expected = {(kind, intent) for kind in rules[row["missing"]]
                    for intent in ("catalog_review", "catalog_saved")}
        require(row["checked"] == 2 * len(kinds) and len(row["hidden"]) == len(expected) and
                set(map(tuple, row["hidden"])) == expected, "Catalog access mismatch")

    for kind, denied in [
        ("branch_share", ["membership revoked", "outlet removed", "outlet outside company"]),
        ("quantity_coupon", ["item read revoked"]), ("merge_items", ["insights disabled"])
    ]:
        case = get(kind)
        review = case["review"]
        require(review["catalog_kind"] == kind and review["proposal"] and case["stock"] == [3, 3],
                "Catalog review stock")
        visible = ["initial"]
        types = ["catalog_review"]
        if kind == "branch_share":
            saved = case["saved"]
            require(review["destinationId"] == saved["destinationId"] != review["catalog_branch"] and
                    review["catalog_branch"] == saved["catalog_branch"], "Catalog destination")
            visible.append("membership restored")
            types.append("catalog_saved")
        expected = {(label, view): types if label in visible else ["restricted"] * len(types)
                    for label in visible + denied for view in ("detail", "list")}
        observed = {(r["label"], r["view"]): r["intents"] for r in case["results"]}
        require(len(case["results"]) == len(expected) and observed == expected, "Catalog replay")
    for kind in ("price", "discount"):
        case = get(kind)
        require(case["review"]["catalog_kind"] == case["result"]["catalog_kind"] == kind and
                case["result"]["intent"] == "catalog_saved" and
                case["rejected"]["type"] == case["replay"]["type"] == "error", "Catalog decision")
        require(case["before"] == dict(price=50, discount=0, quantity=20) and
                case["after"] == dict(price=75 if kind == "price" else 50,
                                      discount=10 if kind == "discount" else 0, quantity=20),
                "Catalog balances")


RECEIPT_PATH = "Retest/receipt-access/"


def receipt_access_checks(read):
    get = lambda name: read(RECEIPT_PATH + name + ".json")
    for intent in ("largest_bill", "top_bills", "recent_sales"):
        case = get(intent)
        original = case["original"]
        require(case["restored"] == original["intent"] == intent and
                "PRIVATE-A" in original["answer"] and "OTHER-STORE" not in json.dumps(original)
                and case["offered"] == ["bill", "latest", "total"], "Receipt scope")
        require([row["key"] for row in case["trials"]] == ["sales", "sale"], "Receipt role coverage")
        for row in case["trials"]:
            require(row["available"] == ["total"] and row["denied"]["type"] == "error"
                    and row["hidden"]["intent"] == "restricted" and not row["hidden"]["metrics"]
                    and "PRIVATE-" not in json.dumps(row) and "97.00" in row["aggregate"],
                    "Receipt access")
    # The fixture has five bills at the edges of March 15, March 16 and April 1.
    # Recalculate from UTC instants, independently of the server date parser.
    bills = [("2026-03-14T18:29:59.999Z", 100), ("2026-03-14T18:30:00.000Z", 15),
             ("2026-03-15T18:29:59.999Z", 21), ("2026-03-15T18:30:00.000Z", 40),
             ("2026-03-31T18:30:00.000Z", 300)]
    dates = get("dates")
    require(len(dates["results"]) == 4 and dates["invalid"]["type"] == "error", "Calendar coverage")
    for row, (start, end) in zip(dates["results"], [
            ("03-14", "03-15"), ("03-14", "03-15"), ("03-14", "03-16"), ("02-28", "03-31")]):
        lo, hi = "2026-" + start + "T18:30:00.000Z", "2026-" + end + "T18:29:59.999Z"
        entries = [value for at, value in bills if lo <= at <= hi]
        report = row["result"]
        scope = report["scope"]
        totals = report["sales_export"]["totals"]
        require(scope["from"] == lo and scope["to"] == hi and scope["timezone"] == "Asia/Kolkata"
                and totals == [dict(currency="INR", digits=2, bills=len(entries), amount=f"{sum(entries):.2f}")]
                and report["metrics"][0]["value"] == f"INR {sum(entries):.2f}", "Calendar reconciliation")
    export = get("export")
    require(export["original"]["sales_export"] and "sales_export" not in export["hidden"]
            and "sales_export" not in export["current"] and "EXPORT-A" in json.dumps(export["csv"])
            and export["denied"]["type"] == export["refused"]["type"] == "error", "CSV access")


HISTORY_PATH = "Retest/chat-drawer/"
HISTORY_SIZES = {320: 568, 375: 667, 390: 844, 414: 896, 568: 320, 768: 1024,
                 844: 390, 1024: 768, 1280: 720, 1440: 900, 1920: 1080}


def history_review(read, raw):
    for width, height in HISTORY_SIZES.items():
        prefix = HISTORY_PATH + "ChatDrawer-" + str(width) + "-"
        row = read(prefix + "result.json")
        require((row["width"], row["height"]) == (width, height)
                and row["expanded"] is (width in (414, 844, 1024, 1920)), "Drawer viewport")
        require(row["guard"] == dict(exposed=False, blocked=True, focused=True, behind=0)
                and row["requests"] == [] and row["errors"] == [], "Draft protection")
        require(row["records"] == 43 and row["question"] == "Which bill contains peppermint 6?"
                and row["bounds"][0] >= row["bounds"][1] and row["bounds"][2] > 50, "History search")
        audits = row["audits"]
        require(set(audits) == {"recent", "retry", "empty", "matches"}, "Drawer states")
        for stage, audit in audits.items():
            image = raw(prefix + stage + ".png")
            require(image.startswith(b"\x89PNG\r\n\x1a\n")
                    and int.from_bytes(image[16:20], "big") == width
                    and int.from_bytes(image[20:24], "big") == height, "Drawer capture")
            require(audit["passes"] and not audit["violations"], "Drawer accessibility")
            for check in audit["incomplete"]:
                require(stage == "empty" and check["id"] == "color-contrast" and check["nodes"]
                        and all('class="assist-history-hint"' in n[1] for n in check["nodes"]),
                        "Unresolved drawer scan")
        hint = row["hint"]
        require(hint["visible"] and all(hint["visible"]) and hint["contrast"] >= 4.5, "History hint")
    checks = read(HISTORY_PATH + "Access-check.json")
    require([c["width"] for c in checks] == [320, 667, 768, 1440], "Widget widths")
    for c in checks:
        require(not c["errors"] and len(c["states"]) == 8 and len(c["checks"]) == 14
                and all(c["checks"].values()) and all(not r["violations"] and not r["overflow"]
                for r in c["states"]), "Widget keyboard checks")
    tasks = read(HISTORY_PATH + "Model-tasks.json")
    require([c["width"] for c in tasks] == [320, 667, 768, 1440], "Picker widths")
    for c in tasks:
        require(not c["errors"] and len(c["tasks"]) == 5 and all(
            t["completed"] and t["steps"] for t in c["tasks"]) and len(c["reviews"]) == 3
            and all(r["visible"] and not r["overflow"] and not r["violations"] for r in c["reviews"]),
            "Picker usability")


CONSISTENCY = "Retest/consistency/"
FAULTS = (
    "Incorrect totals", "Missing test records", "Missing requirement references",
    "Missing screenshots", "Missing evidence files", "Broken report links",
    "Duplicate test IDs", "Unexplained skipped tests", "Contradictory statuses",
    "Mismatched screenshot scenarios", "Invalid score calculations",
)


def workflow_rows(tap):
    """Read only TAP events, never diagnostic output, identifiers or request bodies."""
    rows = []
    parent = 0
    child = 0
    for indent, status, number, title in re.findall(r"^( *)(not ok|ok) (\d+) - (.+)$", tap, re.M):
        number = int(number)
        if indent:
            child += 1
            identity = f"{parent+1}.{number}"
        else:
            parent += 1
            child = 0
            identity = str(number)
        require(number == (child or parent), FAULTS[6])
        require(not re.search(r"#\s*(skip|todo)\b", title, re.I), FAULTS[7])
        require(status == "ok", FAULTS[8])
        rows.append(dict(id=identity, title=title, status=status))
    require(rows and not child, FAULTS[1])
    for key in ("tests", "pass", "fail", "skipped", "cancelled", "todo"):
        value = re.findall(r"^# " + key + r" (\d+)$", tap, re.M)
        require(value == [str(len(rows) if key in ("tests", "pass") else 0)],
                FAULTS[7] if key in ("skipped", "cancelled", "todo") else FAULTS[0])
    return rows


def case_index(page):
    require(page.count('id="caseData">') == 1, FAULTS[3])
    cases = json.loads(page.split('id="caseData">', 1)[1].split('</script>', 1)[0],
                       object_pairs_hook=unique)
    result = []
    for case in cases:
        png = case.get("image", "")
        require(png.startswith("data:image/png;base64,"), FAULTS[3])
        image = base64.b64decode(png.split(",", 1)[1], validate=True)
        require(image.startswith(b"\x89PNG\r\n\x1a\n"), FAULTS[3])
        result.append(dict(id=case["id"], question=case["question"], answer=case["answer"],
                           intent=case["intent"], http=case["http"], sha256=digest(image),
                           width=int.from_bytes(image[16:20], "big"),
                           height=int.from_bytes(image[20:24], "big")))
    return result


def consistency_matrix(read, raw, page, names, points):
    # Compare the rendered cases with the frozen capture set, not a manifest
    # generated from the same page. Retain the original run's claim boundaries.
    original = raw("Readiness.html")
    require(digest(original) == "7ab2d112dfb0d2f4ad35d5a1d9c47f72eb808f85940757b52557cd4e4afe1573",
            "Unexpected capture baseline")
    expected = case_index(original.decode())
    shots = read("Evidence-controls.json")["screenshots"]
    require(len(expected) == len(shots) == 100 and all(
        a["id"] == b["id"] == i and all(a[k] == b[k] for k in ("sha256", "width", "height"))
        for i, (a, b) in enumerate(zip(expected, shots), 1)), "Original capture mismatch")
    coverage = read("Requirement-coverage.json")["requirements"]
    required = [(x["Requirement ID"], x["Original instruction"]) for x in coverage]
    require([k for k, _ in required] == [f"{a}.{b}" for a in range(1, 11) for b in range(1, 21)],
            FAULTS[2])
    lookup = read("Requirement-index.json")
    pinned = lookup["records"]
    require(pinned and all(k in names and digest(raw(k)) == v for k, v in pinned.items()), FAULTS[4])
    output = read(CONSISTENCY + "run.json")
    dimensions = re.findall(r"(Q\d\d) &nbsp; [^<]+</span><b>(\d+) / 10</b>", page)
    require(dimensions == [(q["id"], str(q["awarded"])) for q in read("Retest/current-scores.json")]
            and f"Current provisional credit · {points} / 250" in page, "Rendered score mismatch")
    tap = raw(CONSISTENCY + "workflow.tap").decode().replace("\r", "")
    canonical = workflow_rows(tap)
    previous = read("Retest/workflow-results.json")
    titles = {row["title"] for row in canonical}
    require(len(titles) == len(canonical) and set(previous["passed"]) <= titles and
            len(previous["passed"]) == previous["summary"]["pass"] and
            re.fullmatch("[0-9a-f]{40}", output["revision"]), "Incomplete release replay")
    latest = canonical
    prefix = "Retest/composed-reports/"
    if any(k.startswith(prefix) for k in names) or 'id="proof90"' in page:
        latest = workflow_rows(raw(prefix + "workflow.tap").decode())
        latest_titles = {r["title"] for r in latest}
        require(len(latest_titles) == len(latest) and titles <= latest_titles and
                re.fullmatch("[0-9a-f]{40}", raw(prefix + "revision.txt").decode()),
                "Incomplete workflow replay")
    if any(k.startswith(OUTLET_REGISTRY) for k in names):
        updated = workflow_rows(raw(OUTLET_REGISTRY + "workflow.tap").decode())
        new_titles = {r["title"] for r in updated}
        require(len(new_titles) == len(updated) and {r["title"] for r in latest} < new_titles,
                "Lost workflow coverage")
        latest = updated
    if any(k.startswith(COUNT_CONTEXT) for k in names):
        replay = workflow_rows(raw(COUNT_CONTEXT + "workflow.tap").decode())
        titles = {r["title"] for r in replay}
        require(len(titles) == len(replay) == 674 and {r["title"] for r in latest} < titles
                and any(t.startswith("count context retains") for t in titles)
                and re.fullmatch("[0-9a-f]{40}", raw(COUNT_CONTEXT + "revision.txt").decode()),
                "Incomplete count context run")
        latest = replay
    if any(k.startswith(SCHEDULE_ACTIVITY) for k in names):
        replay = workflow_rows(raw(SCHEDULE_ACTIVITY + "workflow.tap").decode())
        titles = {row["title"] for row in replay}
        require(len(titles) == len(replay) == 675 and {row["title"] for row in latest} < titles and
                any(t.startswith("schedule activity shows only personal") for t in titles),
                "Incomplete schedule activity run")
        latest = replay
    if any(k.startswith(PAYER_METER) for k in names):
        replay = workflow_rows(raw(PAYER_METER + "workflow.tap").decode())
        titles = {row["title"] for row in replay}
        require(len(titles) == len(replay) == 676 and {row["title"] for row in latest} < titles and
                any(t.startswith("shop cap separates concurrent") for t in titles), "Incomplete meter run")
        latest = replay
    require(page.count(f'Latest workflow checks<b>{len(latest)} / {len(latest)}</b>') == 1,
            "Workflow headline")
    actual = dict(run=output, requirements=lookup["requirements"], cases=case_index(page),
                  available=names, anchors=set(re.findall(r"""[\s]id=["']([^"']+)""", page)),
                  links=set(re.findall(r"""href=["']([^"']+)""", page)),
                  scores=read("Retest/current-scores.json"))
    rubric = read("Rubric.json")
    tests = collections.Counter(re.findall(r"^ok \d+ - (.+)$",
        raw("Test-summary.tap").decode().replace("\r", ""), re.M))

    def check(record):
        run = record["run"]
        rows = run["records"]
        require(len(rows) == len(canonical), FAULTS[1])
        require(len(set(row["id"] for row in rows)) == len(rows), FAULTS[6])
        require(all(row["status"] not in ("skip", "todo", "cancelled") for row in rows), FAULTS[7])
        require(rows == canonical, FAULTS[8])
        require(run["summary"] == dict(tests=len(rows), passed=len(rows), failed=0, skipped=0),
                FAULTS[0])
        reqs = record["requirements"]
        require([(r["id"], r["request"]) for r in reqs] == required and
                all(r["links"] for r in reqs), FAULTS[2])
        files = record["available"]
        require(set(pinned) <= files and all(
            ref in files for r in reqs for ref in r["links"] if not ref.startswith("#")), FAULTS[4])
        links = record["links"]
        require(all(set(r["links"]) <= links for r in reqs) and all(
            ref[1:] in record["anchors"] if ref.startswith("#") else
            ref.startswith(("https:", "data:")) or ref in files for ref in links), FAULTS[5])
        require(len(record["cases"]) == len(expected) and
                all(c.get("sha256") for c in record["cases"]), FAULTS[3])
        require(record["cases"] == expected, FAULTS[9])
        try:
            verified = reconcile(record["scores"], rubric, files, tests)[0]
        except ValueError as error:
            raise ValueError(FAULTS[10]) from error
        require(verified == points, FAULTS[10])

    check(actual)
    results = []
    for i, reason in enumerate(FAULTS):
        sample = copy.deepcopy(actual)
        run = sample["run"]
        rows = run["records"]
        if i == 0:
            run["summary"]["passed"] += 1
        elif i == 1:
            rows.pop()
        elif i == 2:
            sample["requirements"][19]["links"] = []
        elif i == 3:
            sample["cases"][32].pop("sha256")
        elif i == 4:
            sample["available"].remove(sorted(pinned)[0])
        elif i == 5:
            sample["links"].add("#missing-workflow-reference")
        elif i == 6:
            rows[1]["id"] = rows[0]["id"]
        elif i == 7:
            rows[1]["status"] = "skip"
        elif i == 8:
            rows[2]["status"] = "not ok"
        elif i == 9:
            a, b = sample["cases"][:2]
            a["sha256"], b["sha256"] = b["sha256"], a["sha256"]
        elif i == 10:
            sample["scores"][0]["awarded"] += 1
        try:
            check(sample)
        except ValueError as error:
            require(str(error) == reason, "Wrong rejection reason: " + str(error))
            results.append(dict(condition=reason, normal="Passed", altered="Rejected"))
        else:
            raise ValueError("Missed evidence fault: " + reason)
    return dict(checks=results, workflows=len(canonical), requirements=len(coverage),
                records=len(pinned), captures=len(expected), revision=output["revision"])


def report_guard_checks(data, raw):
    prefix = "Retest/report-guard/"
    require(re.fullmatch("[a-f0-9]{40}", data["revision"]), "Missing report revision")
    attempts = data["attempts"]
    expected = {"non-finite", "missing amount", "object cell", "excess rows",
                "infinite value with history off"}
    require(len(attempts) == len(expected) and {x["failure"] for x in attempts} == expected,
            "Missing report failure")
    for row in attempts:
        reply = row["reply"]
        require(row["question"] == "Compare profit last month" and
                reply["type"] == "error" and reply["data"] is None and
                "Unverified totals" not in json.dumps(reply), "Exposed invalid report")
        require(row["before"] == row["after"] == 1, "Stored invalid report")
    require(data["recovered"].strip(), "No report after recovery")
    require(len(set(data["reports"])) == len(data["reports"]) >= 127, "Incomplete report matrix")
    limits = {"teamSales": 10000, "employeeLeader": 10000, "reconcileTenders": 1500,
              "supplierPerformance": 1000, "lateSuppliers": 1000, "stockValuation": 500}
    require(len(data["boundaries"]) == len(limits) and
            {r["name"]: r["limit"] for r in data["boundaries"]} == limits and
            all(r["rejected"] == r["limit"] + 1 for r in data["boundaries"]),
            "Report boundaries disagree")
    for width in (320, 390, 768, 1440):
        image = raw(prefix + f"EmptyOrders-{width}.png")
        require(image.startswith(b"\x89PNG\r\n\x1a\n") and
                0 < int.from_bytes(image[16:20], "big") <= width, "Missing report screenshot")
    for file, name in [("complete", "invalid comparison tables are withheld"),
                       ("presentation", "verified empty purchase order reports")]:
        tap = raw(prefix + file + ".txt").decode()
        require(re.search(r"^ok \d+ - " + name, tap, re.M) and
                all("# " + key + " 0" in tap.splitlines() for key in ("fail", "skipped", "cancelled")),
                "Unverified report test")


SEALED = "Retest/sealed-trial/"


def verify_sealed_trial(trial, raw, attempts):
    from datetime import datetime
    dataset = json.loads(raw)
    require(digest(raw) == trial["seal"] == "d88f871680b53b791f7c8da9d327c4a44d40fc12e987c1504befc6ea45a66985"
            and trial["build"] == dataset["build"] and dataset["created"] < trial["started"]
            and trial["mode"] == "ask", "Trial provenance")
    tasks = [t for b in dataset["batches"] for t in json.loads(b["prompt"])]
    require([t["id"] for t in tasks] == list(range(1, 101)) and
            len({q.strip().lower() for b in dataset["batches"] for q in b["words"]}) == 100, "Trial tasks")
    order = [(t["id"], p) for p in (1, 2, 3) for t in tasks if p == 1 or "basket" in t]
    require([(a["id"], a["pass"]) for a in attempts] == order, "Trial coverage")
    prices = {v["name"]: v["selling_price"] for v in trial["fixtures"]}
    require(prices == {k: i+10 for i, k in enumerate(sorted({l["product"] for t in tasks for l in t.get("basket", [])}))},
            "Trial catalog")
    start = int(datetime.fromisoformat(trial["started"].replace("Z", "+00:00")).timestamp()*1000)
    for a in attempts:
        task = tasks[a["id"]-1]
        if "basket" in task:
            lines = sorted([l["product"], l["qty"], prices[l["product"]], prices[l["product"]]*l["qty"]]
                           for l in task["basket"])
            expected = dict(lines=lines, currency="INR", total=sum(row[3] for row in lines), review=True, cash=True)
        else:
            first = int(task["period"] == "yesterday only")
            expected = [[f"TILL{i}", f"INR {40+i}.00"] for i in range(first, first+task["number"])]
        require(a["before"] == a["after"] and re.fullmatch("[a-f0-9]{64}", a["before"])
                and start <= a["started"] and a["ms"] >= 0, "Trial integrity")
        start = a["started"]
        require(a["expected"] == expected and a["ok"] is (200 <= a["status"] < 300 and a["actual"] == expected),
                "Trial outcome")
    require(any(c.get("input") for a in attempts for c in a["calls"]), "Trial provider")


PRICING_PAGES = "Retest/pricing-pages/"


def verify_pricing_pages(proof, raw, images):
    import csv
    from decimal import Decimal, ROUND_CEILING

    docs, report = proof["before"], proof["report"]
    require(len(docs) == 203 and docs == proof["after"] and report["bps"] == 2500 and
            report["intent"] == "margin_review" and proof["contract"]["operations"] == ["read"] and
            "Download filtered CSV" in proof["contract"]["userActions"], "Pricing scope")
    view = report["presentation"]
    ids, expected = [], []
    for i, doc in enumerate(docs):
        cost, price = Decimal(doc["company_price"]), Decimal(doc["selling_price"])
        require(doc["tax"] == 0 and doc["itemid"] == f"LEAF{i}", "Pricing fixture")
        ids.append(doc["_id"])
        minimum = (cost / Decimal("0.75")).quantize(Decimal(".01"), rounding=ROUND_CEILING)
        margin = f"{(price-cost)*100/price:.2f}%"
        held = minimum > doc.get("mrp_price", minimum)
        row = [doc["name"], doc["itemid"], str(cost), str(price), margin]
        expected.append(row + (["-", "-", "Above MRP"] if held else
                               [str(minimum), str(minimum-price), "Review increase"]))
    require(view["rows"] == expected[:50] and view["itemIds"] == ids[:50] and
            ids == sorted(set(ids)) and view["marginScenario"]["count"] == len(expected) and
            view["stats"] == [["Target margin", "25%"], ["Products checked", 203],
                              ["Suggested increases", 202], ["Check details", 1]], "Pricing calculation")
    fingerprints = []
    for offset in (0, 200):
        pairs = list(zip(ids, expected))[offset:offset+200]
        payload = json.dumps([view["columns"], pairs], ensure_ascii=False, separators=(",", ":")).encode()
        fingerprints.append(digest(payload))
    require(report["pageHashes"] == fingerprints, "Price fingerprints")
    require([r["width"] for r in proof["runs"]] == [320, 390, 768, 1440], "Price widths")
    for run in proof["runs"]:
        require(run["rejected"] == "Prices changed. Run the pricing review again." and
                len(run["shots"]) == 2, "Price download refusal")
        for shot, name, indexes in zip(run["shots"], ("review", "offers"), ([201], [20, 200, 202])):
            require(shot["skus"] == [docs[i]["itemid"] for i in indexes] and shot["overflow"] <= 1 and
                    shot["image"] == f'Margin-{run["width"]}-{name}.png' and digest(raw(shot["image"])) in images,
                    "Price filter")
        for key, rows in (("full", expected), ("csv", [expected[i] for i in (20, 200, 202)])):
            saved = list(csv.reader(run[key].lstrip("\ufeff").splitlines()))
            escaped = [["'-" if cell == "-" else cell for cell in row] for row in rows]
            require(saved == [view["columns"]] + escaped, "Pricing CSV")


VALUATION_PAGES = "Retest/valuation-pages/"


def verify_valuation_pages(run, width, raw, images):
    import csv
    from decimal import Decimal, ROUND_HALF_UP

    prefix = f"Val-{width}"
    pages, docs = run["pages"], run["docs"]
    require(run["width"] == width and run["question"] == "Show current stock valuation." and
            len(docs) == 203 and [len(p["rows"]) for p in pages] == [200, 3] and
            pages[0]["after"] == docs[199]["_id"] and pages[1]["after"] is None, "Valuation pages")
    columns = pages[0]["columns"]
    for page in pages:
        pairs = list(zip(page["itemIds"], page["rows"]))
        payload = json.dumps([columns, pairs], ensure_ascii=False, separators=(",", ":")).encode()
        require(columns == page["columns"] and len(page["itemIds"]) == len(page["rows"]) and
                digest(payload) == page["pageHash"], "Valuation fingerprint")
    ids = [doc["_id"] for doc in docs]
    require(ids == sorted(set(ids)) == pages[0]["itemIds"] + pages[1]["itemIds"], "Stock bindings")
    rows = pages[0]["rows"] + pages[1]["rows"]
    for i, (doc, row) in enumerate(zip(docs, rows)):
        def value(price):
            if price is None:
                return "—"
            return str((Decimal(doc["available_quantity"]) * Decimal(str(price))).quantize(
                Decimal(".01"), rounding=ROUND_HALF_UP))

        require(row[:2] == [doc["name"], f"BIN{i}"] and doc["itemid"] == row[1] and
                row[5:7] == [value(doc["company_price"]), value(None if doc["open_price"] else doc["selling_price"])],
                "Stock value arithmetic")
    for suffix, expected in [("", rows), ("-reserve", rows[-3:]), ("-filtered", rows[-1:])]:
        lines = raw(prefix + suffix + ".csv").decode("utf-8-sig").splitlines()
        require(list(csv.reader(lines)) == [columns] + expected, "Valuation CSV")
    require(run["matched"].splitlines() == ["Matched cost · INR 4.67 (2/3)", "Matched retail · INR 20.00 (2/3)"] and
            run["BIN201"].splitlines() == ["Matched cost · Unavailable", "Matched retail · INR 10.00 (1/1)"] and
            run["BIN202"].splitlines() == ["Matched cost · INR 0.00 (1/1)", "Matched retail · Unavailable"],
            "Missing valuation amounts")
    mismatch = run["inconsistent"]
    require(mismatch["original"] == rows[200][5] == "4.67" and mismatch["received"] == "900.00" and
            mismatch["rows"] == 0 and mismatch["status"] == run["stale"] and
            "Showing the original preview" in run["stale"] and
            run["invalidDownload"] == run["blocked"] == "Inventory changed. Run the valuation again before downloading." and
            run["downloads"] == ["stock_valuation.csv"] + ["stock_valuation_filtered.csv"] * 2,
            "Valuation rejection")
    for stage in ("", "-reserve", "-changed", "-inconsistent"):
        require(digest(raw(prefix + stage + ".png")) in images, "Valuation captures")


PAYER_METER = "Retest/payer-meter/"


def verify_meter(mixed, browser, raw, images):
    meter = mixed["meter"]
    require(mixed["admitted"] == 1 and mixed["attempts"] == 8 and mixed["shopMinor"] == 97.4 and
            mixed["recorded"] == dict(calls=11, input=100000, output=10000, managed=1540000000, gross=1637400000)
            and meter["managed_calls"] == 5 and meter["legacy_calls"] == 1 and meter["total"] == "0.97"
            and meter["features"] == [dict(feature="assist_report_routing", spent="0.97", calls=6, seconds=0)],
            "Shop cap reconciliation")
    require([r["width"] for r in browser] == [320, 390, 768, 1440], "Meter widths")
    for run in browser:
        require(run["hidden"] and len(run["stages"]) == 2, "Outlet changed")
        for state, stage in zip(("mixed", "managed"), run["stages"]):
            text = stage["text"]
            require(stage["visible"] and stage["overflow"] <= 1 and
                    stage["image"] == f'{state}-{run["width"]}.png' and digest(raw(stage["image"])) in images and
                    "Posnic-managed calls · 5" in text and
                    (("84%" in text and "INR 0.97" in text and "Older calls" in text) if state == "mixed" else
                     ("INR 0.00" in text and "0.97" not in text and "Older calls" not in text)), "Meter display")
    require(re.fullmatch("[0-9a-f]{40}", raw("revision.txt").decode()) and
            {"  expected: 97.4", "  actual: 1637.4"} <= set(raw("before.txt").decode().splitlines()),
            "Meter baseline")
    for suite, count in (("focus", 4), ("live", 1), ("empty", 1), ("full", 676)):
        require({f"# pass {count}", "# fail 0", "# skipped 0"} <= set(raw(suite + ".txt").decode().splitlines()),
                "Meter checks")


def verify_meter_load(record, live):
    batch, failures = (4, 0) if live else (8, 8)
    count = batch * 6
    attempts, calls = record["requests"], record["observations"]
    meter = record["billed"]
    require(record["live"] is live and record["peak"] == batch and len(calls) == len(attempts) == count and
            record["provider"] == dict(calls=count, succeeded=count-failures, failed=failures) and
            collections.Counter(r["wave"] for r in attempts) == {i: batch for i in range(6)} and
            all((r["intent"] == "help" and not r.get("receipt")) if not live and r["wave"] == 5 else
                (r["intent"] == "recent_sales" and r["receipt"] == "LOOKUP") for r in attempts) and
            meter["managed_calls"] == count and meter["legacy_calls"] == 0 and not meter["features"]
            and meter["total"] == "0.00", "Managed load")
    inputs, outputs = (sum(r[k] for r in calls) for k in ("input", "output"))
    cost = inputs * 35 + outputs * 295
    require(record["usage"] == dict(calls=count, input=inputs, output=outputs, currency="INR",
                                    estimateMicrominor=cost*88) and record["usd"] == cost / 100000000,
            "Provider estimate")
    for rows, field in ((attempts, "percentiles"), (calls, "providerPercentiles")):
        times = sorted(r["duration"] for r in rows)
        require(times[0] >= 0 and record[field] == [times[(count*q-1)//100] for q in (50, 95, 99)],
                "Meter latency")


SCHEDULE_ACTIVITY = "Retest/schedule-activity/"


def schedule_activity(data, filters, raw, images):
    require(data["questionHistory"] == "Show my scheduled report activity" and
            data["statuses"] == [dict(status="failed", at="2002-01-02T08:15:00.000Z"),
                                 dict(status="needs_review", at="2002-01-02T08:30:00.000Z")] and
            data["senderCalls"] == 1 and data["attempts"] == 2 and data["enabled"] is False,
            "Schedule lifecycle")
    from datetime import datetime, timedelta, timezone
    require({"# pass 1", "# fail 0", "# skipped 0"} <= set(raw("bench.txt").decode().splitlines()),
            "Schedule timing run")
    timings = json.loads(raw("timings.json"))
    samples = timings["samples"]
    require(len(samples) == 40 and all(type(v) in (int, float) and 0 < v < float("inf") for v in samples)
            and timings["percentiles"] == [sorted(samples)[i] for i in (19, 37, 39)]
            and timings["schedules"] == 40 and timings["events"] == 2000 and
            timings["question"] == data["questionHistory"], "Schedule measurements")
    start = datetime(2025, 1, 1, tzinfo=timezone.utc)
    expected = [[(start + timedelta(minutes=1999-i)).strftime("%Y-%m-%d %H:%M +00:00"),
                 f"Sales · daily #{1 + i//50}", "Preparation failed" if i % 2 else "Sent to provider"]
                for i in range(100)]
    require(timings["last"]["rows"] == expected and "Showing 100 of 2000." in timings["last"]["note"],
            "Schedule ordering")
    report = "Sales · daily #1"
    rows = [["2002-01-02 08:30 +00:00", report, "Delivery unconfirmed"],
            ["2002-01-02 08:15 +00:00", report, "Preparation failed"]]
    require(data["view"]["rows"] == rows and data["view"]["columns"] == ["Recorded", "Report", "Event"]
            and "does not confirm receipt" in data["view"]["note"], "Schedule events")
    pending, queued, sent = "Delivery unconfirmed", "Queued", "Sent to provider"
    require([(r["text"], [row[2] for row in r["presentation"]["rows"]]) for r in filters] == [
        ("Show my schedule history", [pending, queued, sent, "Run requested"]),
        ("Which scheduled reports failed?", [pending]), ("Show queued scheduled reports", [queued]),
        ("Which scheduled reports were sent?", [sent]), ("Show my schedule history today", []),
        ("Show weekly scheduled report history", []), ("Show scheduled profit report history", []),
        ("Which scheduled sales reports weren't sent?", [pending, queued])], "Schedule filters")
    require(not re.search(r"private|destination|last_error|reference|@", json.dumps([data, filters]), re.I),
            "Schedule field selection")
    require([c["width"] for c in data["captures"]] == [320, 390, 768, 1440], "Schedule widths")
    for capture in data["captures"]:
        width = capture["width"]
        require(capture["requests"] == ["Show my schedules", data["questionHistory"]] and
                [r["rows"] for r in capture["reports"]] == [[[report, "Paused", pending, "—"]], rows],
                "Schedule rendering")
        for evidence, stem in zip(capture["reports"], ["overview", "timeline"]):
            require(evidence["overflow"] <= 1 and evidence["image"] == f"{stem}-{width}.png" and
                    digest(raw(evidence["image"])) in images, "Schedule images")
        require(all(digest(raw(f"Manager-{width}-{stage}.png")) in images for stage in ("chat", "tab")),
                "Schedule navigation images")
        require(json.loads(raw(f"Manager-{width}.json")) == dict(
            question="Pause my daily sales email", width=width, activeTab="schedules", changed=False, errors=[]),
            "Schedule destination")
    require(re.fullmatch("[0-9a-f]{40}", raw("revision.txt").decode()) and
            {"# pass 7", "# fail 0", "# skipped 0"} <= set(raw("focus.txt").decode().splitlines()),
            "Schedule run")


UI_REPORTS = "Retest/report-components/"


def report_components(single, groups, guard, contracts, raw, images):
    composed_reports(groups, guard, contracts, raw, images)
    before = raw("before.txt").decode().splitlines()
    require(before[0].startswith("not ok 1 - report contract rejects incomplete") and
            any(line.strip() == "+   leak: true," for line in before), "UI baseline reproduction")
    expected = {(r["name"], r["intent"]) for r in contracts["reports"]}
    require(len(single["records"]) == len(expected) == 128 and
            {(r["name"], r["intent"]) for r in single["records"]} == expected and
            all(r["accepted"] == 2 and r["rejected"] == 24 for r in single["records"]),
            "UI registration coverage")
    view = single["valid"]["presentation"]
    require(view == dict(version=1, title="Value by product", columns=["Product", "Value"],
                         rows=[["Tea", 0], ["Rice", 2]]) and
            single["valid"]["breakdown"] == dict(version=1, title="Value by group",
                columns=["Group", "Value"], rows=[["Food", 2]], chartColumn=1),
            "Valuation fixture")
    require(single["invalid"] == [None] + [dict(view, **patch) for patch in [
        dict(version=2), dict(title=""), dict(rows=[["Tea"]]), dict(rows=[["Tea", {"amount": 4}]]),
        dict(rows="bad"), dict(columns=["Item"]), dict(rows=[["Tea", 4]] * 101), dict(chartColumn=3),
        dict(stats=[["Value"]]), dict(paginate=1), dict(note=3)]], "UI malformed inputs")
    require([r["width"] for r in single["runs"]] == [320, 390, 768, 1440], "UI report widths")
    for r in single["runs"]:
        failed = dict(withheld=36, leak=False, actions=0, cards=[], overflow=0)
        require(r["failed"] == failed and r["restored"] == r["history"] ==
                dict(failed, cards=["Value by group", "Value by product"]), "UI report recovery")
        for key, stem in [("rejected", "withheld"), ("refreshed", "refreshed")]:
            require(r[key] == f"{stem}-{r['width']}.png" and digest(raw(r[key])) in images,
                    "UI report screenshot")
    require(re.fullmatch("[a-f0-9]{40}", raw("revision.txt").decode()), "UI revision")
    for file, count, title in [
            ("api", 7, "invalid comparison tables are withheld"),
            ("groups", 1, "grouped components reconcile"),
            ("focus", 1, "report contract rejects incomplete"),
            ("presentation", 34, "report contract rejects incomplete")]:
        rows = workflow_rows(raw(file + ".tap").decode())
        require(len(rows) == count and any(row["title"].startswith(title) for row in rows), "UI test run")


COUNT_CONTEXT = "Retest/count-context/"


def count_context(data, raw, images):
    tea = ["2026-01-01", "Tea", 2, 1.75, -0.25]
    milk = ["2026-01-02", "Milk", 2, 3, 1]
    rice = ["2026-01-03", "Rice", 2, 0.5, -1.5]
    expected = [
        ("Show stock count discrepancies", "all", 100, [milk, tea]),
        ("Only shortages", "short", 100, [rice, tea]),
        ("What about the last count?", "short", 1, [rice]),
        ("Show surpluses", "over", 1, []),
        ("Last 2 counts", "over", 2, [milk]),
        ("Both", "all", 2, [rice, milk]),
        ("Clear filters", "all", 100, [rice, milk, tea]),
    ]
    require(data["denied"] == 403 and len(data["steps"]) == len(expected), "Count access")
    for step, (question, kind, limit, rows) in zip(data["steps"], expected):
        require(step["question"] == question and step["filter"] == dict(kind=kind, limit=limit)
                and step["rows"] == rows and f"· {len(rows)} matching " in step["answer"], "Count refinement")
    require([r["width"] for r in data["browserRuns"]] == [320, 390, 768, 1440], "Count widths")
    for run in data["browserRuns"]:
        require(len(run["captures"]) == 2, "Count captures")
        for capture, stem, rows in zip(run["captures"], ["filtered", "latest"], [[rice, tea], [rice]]):
            name = f"{stem}-{run['width']}.png"
            require(capture["rows"] == [list(map(str, row)) for row in rows] and capture["overflow"] <= 1
                    and capture["image"] == name and digest(raw(name)) in images, "Count rendering")


COMPONENTS = "Retest/component-matrix/"
# Component, successful path, control or failure path, representative capture.
UI_CASES = [
    ("Text", "presentation choices in signed widget at 320", "standalone general questions get the POS boundary", "Choice-320-0"),
    ("Formatted explanations", "sales instructions explain checkout directly", "grounded chat lists only verified sources", "Chat-320-guide"),
    ("KPI cards", "metric inspection keeps the table page", "stock valuation enforces amount precision", "Metric-320"),
    ("Metric groups", "dashboard sections select the requested table", "gross profit calculation reconciles every currency", "Sections-320-0"),
    ("Comparison cards", "presentation choices in signed widget", "profit checks reject matching errors", "Choice-320-2"),
    ("Sparklines", "metric inspection keeps the table page", "report and split-payment controls handle complete", "Spark-390-compact"),
    ("Interactive charts", "chart selections resolve exact source rows at 320", "chart safeguards and signed currency scales at 320", "Drill-320-Donut-chart"),
    ("Dashboards", "dashboard sections select the requested table", "dashboard rejects an interleaved checkout", "Sections-320-index"),
    ("Data tables", "table controls sort high precision", "report contract rejects incomplete primary", "Drill-320-Pages"),
    ("Editable tables", "filtered purchase review retains", "purchase budget withholds approval", "Plan-320-edited"),
    ("Product selection", "nested purchase picker preserves", "purchase item scope survives", "Nested-320-items"),
    ("Customer selection", "selected customer credit sale books", "customer sales retain identity", "Customer-invoice-selection"),
    ("Supplier selection", "supplier choices review a keyboard", "supplier choices retain priced lines", "Supplier-320-options"),
    ("Sales carts", "presentation choices in signed widget", "cash checkout carries catalog discounts", "Choice-320-4"),
    ("Payments", "split tender replaces stale reviews", "report and split-payment controls", "Presentation-split-form"),
    ("Receipts", "three-decimal cash checkout", "checkout recovery rejects mismatched receipts", "Till-320-568-mini-receipt"),
    ("Invoices", "chat collects a reviewed payment", "unfinished invoice collection refuses stale", "InvoiceMethod-320-review"),
    ("Returns", "return review through the signed-in refund API", "refund reviews preserve historical currency and reject stale", "SelectedReturn-320-review"),
    ("Quotations", "named quotation binds one scoped customer", "draft approvals withhold uncertain outcomes", "Draft-quotation-valid"),
    ("Purchase orders", "nested purchase picker preserves", "purchase budget verifies line amounts", "Nested-320-order"),
    ("Stock transfers", "approved branch transfer conserves", "stock transfer cards verify both branches", "transfer-320-preview"),
    ("Stock adjustments", "physical stock review applies", "adjustment cards withhold stale", "320-damage-preview"),
    ("Financial statements", "business reviews reconcile monthly", "profit checks reject matching errors", "Compare-320-0"),
    ("Expense forms", "Cash Book editor verifies a corrected debit", "Cash Book expense review enforces approval", "Edit-320-revised"),
    ("Promotions", "bundle retry browser recovers", "bundle offers apply only to the reviewed", "320-review"),
    ("Approval interfaces", "pending review checks the quoted amount", "draft approvals withhold uncertain outcomes", "Draft-order-missing-step"),
    ("Document review", "scan supplier invoice locally", "malformed catalog files report row errors", "Invoice-390-review"),
    ("Task timelines", "purchase recovery timeline verifies", "purchase recovery refuses changed financial rows", "Recovery-320-partial"),
    ("Execution progress", "workflow history recovers interrupted purchase", "purchase recovery withholds a remaining draft", "Recovery-320-saved"),
    ("Recommendations", "pricing recommendations reconcile", "pricing previews reconcile decimal increases", "Sort-320-pricing-high"),
    ("Alerts", "low stock alerts track", "expiry alerts suppress unchanged", "Schedule-390-stock-mode"),
    ("File downloads", "calendar reconciliation across DST", "sales CSV rejects malformed", "Opportunity-390-export"),
    ("Standing instructions", "standing instruction 10.1 checks", "owner schedule controls prevent replay", "ScheduleCap-320-review"),
    ("Workflow history", "workflow history recovers", "recent actions follow the access result", "History-320-list"),
]


def component_matrix(raw, page):
    def fetch(name):
        return raw(COMPONENTS + name)

    def data(name):
        return json.loads(fetch(name), object_pairs_hook=unique)

    def screen(name):
        image = fetch(name)
        require(image.startswith(b"\x89PNG\r\n\x1a\n") and image.endswith(b"IEND\xaeB\x60\x82"),
                "Missing component capture " + name)
        return image

    revision = fetch("revision.txt").decode()
    require(revision == "c8fb2d3f0c4e48cb2c89ad1118c0f0696cf73b2b" and revision in page,
            "Component revision")
    titles = set()
    for suite, minimum in [("final", 750), ("controls", 31), ("stock", 2), ("extra", 7)]:
        log = fetch(suite + ".tap").decode()
        passed = re.findall(r"^ok (\d+) - (.+)$", log, re.M)
        counts = re.findall(r"^# tests (\d+)$", log, re.M)
        require(len(counts) == 1, "Missing or duplicate test count")
        total = int(counts[0])
        require(total >= minimum and f"# pass {total}\n" in log and "not ok" not in log
                and all(f"# {key} 0\n" in log for key in ("fail", "skipped", "cancelled", "todo"))
                and [int(x) for x, _ in passed] == list(range(1, len(passed) + 1))
                and len(passed) >= minimum - (5 if suite == "final" else 0), suite + " component coverage")
        titles.update(title for _, title in passed)

    for suite in ("before", "all", "controls", "stock"):
        original = fetch("initial/" + suite + ".tap").decode()
        failed = re.findall(r"^not ok \d+ - (.+)$", original, re.M)
        require(len(failed) == 1 and failed[0] in titles, "Missing successful rerun " + suite)
    require(len(set(row[0] for row in UI_CASES)) == 34, "Incomplete component definitions")
    for label, normal, failure, capture in UI_CASES:
        require(label in page and normal in page and failure in page and normal != failure and
                all(any(t.startswith(prefix) for t in titles) for prefix in (normal, failure)),
                "Missing component test " + label)
        require(base64.b64encode(screen(capture + ".png")).decode() in page, label + " screenshot")

    for width in (320, 390, 768, 1440):
        choices = data(f"Choice-{width}.json")
        require(choices["width"] == width and [r["intent"] for r in choices["records"]] ==
                ["sales", "monthly_sales", "comparison", "purchase_budget", "cash_sale_action"],
                "Wrong response selection")
        for i, row in enumerate(choices["records"]):
            require(row["status"] == 200 and row["question"] and row["answer"] and
                    row["screen"] == f"Choice-{width}-{i}.png", "Unconfirmed presentation")
            screen(row["screen"])
        stages = data(f"History-{width}.json")["stages"]
        first = [[0, "Tea supplier", 2, 16]]
        require([r["stage"] for r in stages] == ["list", "review", "verified"] and
                [r["orders"] for r in stages] == [first, first, first + [[1, "Cup supplier", 3, 12]]] and
                all(r["stock"] == [10, 10] for r in stages), "Interrupted order side effects")
        for row in stages:
            screen(row["screen"])

    drafts = data("drafts.json")
    for kind in ("quotation", "order", "return"):
        faults = {"valid", "empty", "different draft", "different type", "pending", "missing record",
                  "network", "mixed controls", "read only"}
        if kind == "order":
            faults.update({"recovered", "wrong recovery", "missing step", "missing resume flag", "duplicate records"})
        require({r["fault"] for r in drafts if r["name"] == kind} == faults, "Missing draft checks")
    for row in drafts:
        blocked = row["fault"] in ("mixed controls", "read only")
        uncertain = not blocked and row["fault"] not in ("valid", "recovered")
        require(row["attempts"] == int(not blocked) and ("Save not verified" in row["text"]) == uncertain,
                "Unsafe approval response")
        screen(row["file"])
    move = data("balances.json")
    require(move["before"] == [100, 10] and move["rollback"] == {"balances": move["before"], "logs": []}
            and move["after"] == [50, 60] and sorted(move["replays"]) == [False, True]
            and move["entries"] == 2, "Transfer effects")


OUTLET_REGISTRY = "Retest/outlet-registry/"


def outlet_registry(bundle, raw, images):
    catalog, matrix, tests, profiles, count = bundle
    common = ("id name category description parameters outputSchema operations permissions subscription "
              "tenantScope outletScope risk access approval validation executionHandler verificationHandler "
              "idempotency reversal dependencies components userActions errors testReferences status").split()
    records = catalog["reports"] + catalog["actions"]
    by_id = {r["id"]: r for r in records}
    require(len(records) == len(by_id) == 154 and len(catalog["reports"]) == 128, "Registry size")
    for r in records:
        require(set(common) <= set(r) and all(r[k] for k in common if k != "dependencies") and
                isinstance(r["dependencies"], list) and r["status"] == "registered" and
                r["parameters"]["additionalProperties"] is False and
                r["id"] == ("report." if r["access"] == "read" else "action.") + r["name"],
                "Operating contract")
    require(tests["checks"] == [dict(id=r["id"], missing=common) for r in records], "Missing field checks")
    require([t["id"] for t in catalog["cases"]] == list(by_id) and all(
        t["omitted"] and t["rejected"] == ["branch_id", "company_id", "permissions", "approval", "endpoint", "token"]
        for t in catalog["cases"]), "Schema exclusions")
    omitted = []
    for key, kind in [("reports", "reports"), ("operations", "actions")]:
        require([r["key"] for r in matrix[key]] == [r["name"] for r in catalog[kind]], "Gate coverage")
        for row in matrix[key]:
            require(row["granted"] is True and row["omitted"] and
                    all(g["gate"] and g["offered"] is False for g in row["omitted"]), "Gate omission")
            omitted.extend(row["omitted"])
    require(len(omitted) == 212, "Gate total")
    observed = {count["optIn"]["id"]: count["optIn"]}
    require(count["optIn"]["id"] == "action.expense_create" and
            [(p["mode"], len(p["reports"]), len(p["actions"])) for p in profiles] ==
            [("ask", 81, 25), ("ask", 9, 0), ("ask", 128, 25), ("read", 81, 0)], "Discovery profiles")
    for profile in profiles:
        for r in profile["reports"] + profile["actions"]:
            require(r == by_id.get(r["id"]), "Wire contract")
            observed[r["id"]] = r
    require(observed == by_id and count["entry"] == by_id["report.countVariance"], "Published entries")
    require(tests["denials"] == ["unregistered", "revoked", "inherited", "not boolean", "wrong intent",
                                 "another outlet", "bad table", "mixed payment"] and
            [(p["offered"], p["selected"]) for p in tests["selections"]] ==
            [(True, "inventory_variance"), (False, None)] + [(True, None)] * 3, "Planner boundaries")
    source = count["counts"]
    require([(r["product"], r["actualOpening"], r["actualClosing"]) for r in source] ==
            [("Tea", 7250, 5500), ("Coffee", 1000, 3500), ("Cocoa", 1500, 1500), ("Milk", 2025, 0)],
            "Count fixture")
    rows = [[r["day"], r["product"], r["actualOpening"]/1000, r["actualClosing"]/1000,
             (r["actualClosing"] - r["actualOpening"])/1000] for r in reversed(source)
            if r["actualOpening"] != r["actualClosing"]]
    require([x["presentation"]["rows"] for x in count["results"]] ==
            [rows, rows, [r for r in rows if r[-1] < 0], [r for r in rows if r[-1] > 0], rows[:1]],
            "Count calculation")
    require(count["access"] == "restricted" and [r["reason"] for r in count["failures"]] ==
            ["duplicate", "incomplete", "fractional", "negative", "invalid date"], "Count refusals")
    rendered = [[str(v) if isinstance(v, str) else f"{v:g}" for v in r] for r in rows]
    require([r["width"] for r in count["browserRuns"]] == [320, 390, 768, 1440], "Count layouts")
    for run in count["browserRuns"]:
        require(run["rendered"] == rendered and run["filtered"] == [rendered[1]] and
                run["metrics"] == ["4", "2", "1"] and run["overflow"] <= 1 and
                run["requests"] == [["POST", count["results"][0]["question"]]] and
                run["destination"] == "#/inventorycounts", "Count interface")
        for key, stem in [("image", "counts"), ("filteredImage", "filtered")]:
            require(run[key] == f"{stem}-{run['width']}.png" and digest(raw(run[key])) in images,
                    "Count screenshots")
    require(len(workflow_rows(raw("workflow.tap").decode())) == 673 and
            re.fullmatch("[0-9a-f]{40}", raw("revision.txt").decode()), "Registry revision")


def composed_reports(groups, guard, contracts, raw, images):
    reports = contracts["reports"]
    require(len({r["id"] for r in reports}) == len(reports) >= 127, "Report contracts")
    for report in reports:
        props = report["outputSchema"]["properties"]
        view = props["presentation"]
        require(props["presentations"]["items"] == view and
                props["split_amounts"] == props["cash_review"] == {"type": "null"} and
                view["properties"]["stats"]["maxItems"] == 8 and
                view["properties"]["chartColumn"]["minimum"] == 1, "Report schema")
    failures = ["non-finite", "missing amount", "object cell", "excess rows", "invalid metric",
                "missing column", "hidden metrics", "invalid note", "invalid pagination",
                "checkout in report", "infinite value with history off"]
    require([a["failure"] for a in guard["attempts"]] == failures and
            "Net profit" in guard["recovered"], "Comparison recovery")
    for attempt in guard["attempts"]:
        reply = attempt["reply"]
        require(attempt["question"] == "Compare profit last month" and
                attempt["before"] == attempt["after"] == 1 and reply["type"] == "error" and
                reply["data"] is None and "Unverified totals" not in str(reply), "Comparison refusal")
    reasons = ["unsupported version", "missing title", "short row", "invalid column",
               "nested object", "unpaged overflow", "missing section", "invalid empty message",
               "missing metric", "blank metric", "hidden metric", "invalid chart source",
               "invalid pagination", "invalid note", "conflicting copies", "wrong container",
               "different supplier copies", "payment with reports", "cash review with reports",
               "payment with one report"]
    require([f["reason"] for f in groups["failures"]] == reasons and all(
        f["reply"]["answer"] == "Unverified amount" for f in groups["failures"]), "Composition inputs")
    chart, table, empty = groups["valid"]["presentations"]
    require(chart["rows"] == [["2026-12-01", 0], ["2026-12-02", 3]] and
            chart["stats"] == [["Transactions", 3], ["Quiet days", 0]] and
            table["rows"] == [[f"Pack {i}", i] for i in range(12)] and not empty["rows"] and
            groups["split"]["total"] == 42.5, "Composition sources")
    require([(r["theme"], r["width"]) for r in groups["runs"]] ==
            [(t, w) for t in ("light", "dark") for w in (320, 390, 768, 1440)], "Composition screens")
    for r in groups["runs"]:
        require(r["rejections"] == [dict(reason=reason, cards=0, forms=0, errors=i,
                leaked=False, overflow=0) for i, reason in enumerate(reasons, 1)] and
                r["history"] == dict(cards=3, forms=0, errors=1, leaked=False, overflow=0),
                "Composition refusal")
        require(r["days"] == [f"{d}\t{n}" for d, n in chart["rows"]] and
                r["metrics"] == ["3", "0"] and r["points"] == 2 and r["keyboard"]["focus"] and
                r["keyboard"]["scroll"] > 0 and r["filtered"] == ["Pack 11\t11"] and
                r["last"] == ["Pack 10\t10", "Pack 11\t11"], "Composition controls")
        require(r["payments"] == [dict(cash="20", card=f"{n}.50", enabled=2000+n*100+50 == 4250)
                                  for n in (21, 22, 23)] and
                r["submitted"] == [["Split 20.00 Cash and 22.50 Card", groups["split"]["review"]]],
                "Split review request")
        stages = ["rejected", "filtered", "restored", "overpayment", "history"]
        require([a["name"] for a in r["audits"]] == stages and
                all(a["version"] and a["passed"] and not a["violations"] and a["controls"]
                    for a in r["audits"]), "Composition scans")
        require(r["captures"] == [f"group-{r['theme']}-{r['width']}-{stage}.png" for stage in stages]
                and all(digest(raw(file)) in images for file in r["captures"]), "Composition screenshots")


def approval_readback(rows, raw):
    cases = {
        "sale_draft": ("Quotation saved.", dict(quotes=1)),
        "stock_count": ("Worksheet saved for 1 product.", dict(counts=1)),
        "purchase_return": ("Supplier return recorded.", dict(stock=-2, movements=1)),
    }
    require([(r["width"], r["type"]) for r in rows] ==
            [(w, kind) for w in (320, 390, 768, 1440) for kind in cases], "Recovery coverage")
    # The mismatch controls leave one quotation and one count in the isolated shop.
    state = dict(stock=20, quotes=1, counts=1, movements=0, sales=0, payments=0)
    for r in rows:
        message, delta = cases[r["type"]]
        require(r["before"] == state, "Recovery opening state")
        for key, amount in delta.items():
            state[key] += amount
        require(r["after"] == state, "Recovery effects")
        require(r["methods"] == ["POST", "GET"] and r["audit"] == 1, "Recovery replay")
        require(r["question"].strip() and r["success"] == message, "Recovery result")
        require(r["image"] == f"{r['type']}-{r['width']}.png" and
                raw(r["image"]).startswith(b"\x89PNG\r\n\x1a\n"), "Recovery capture")


def supplier_returns(rows, raw):
    require([r["width"] for r in rows] == [320, 390, 768, 1440], "Supplier screens")
    # Three units cost 1,000 minor units in total. Round once for two returned units.
    credit = (1000 * 2 + 1) // 3
    for r in rows:
        w = str(r["width"])
        require(r["question"].endswith("#grn-00" + w) and "RCV-" + w in r["answer"] and
                "GRN-00" + w in r["answer"], "Supplier selection")
        require(r["before"] == dict(stock=12, units=3, balance=3.15, due=3.15, returns=0, credit=0, logs=[]),
                "Initial supplier state")
        require(r["after"] == dict(stock=10, units=1, balance=0, due=0, returns=1, credit=credit / 100,
                                    logs=[[12, 10, "Return Receiving"]]), "Supplier stock and balance")
        require(r["rendered"] == ["1", "Filter coffee", "2", "6.67"], "Supplier details")
        require(r["applied"] == 3.15 and r["excess"] == (credit - 315) / 100 and
                r["reported"] == credit / 100, "Supplier credit")
        require(r["preview"]["rows"] == [["Filter coffee", 2, "6.67"]] and
                r["preview"]["stats"] == [["Total return credit", "6.67"], ["Applied to balance", "3.15"],
                                           ["Excess credit", "3.52"], ["Remaining due", "0.00"]], "Supplier preview")
        require(r["audit"] == "action_confirmed" and r["action"] == "purchase_return" and
                r["replay"] == 400 and r["othersUnchanged"] is True, "Supplier replay")
        for stage in ["review", "approve", "saved"]:
            require(raw(f"supplier-{w}-{stage}.png").startswith(b"\x89PNG\r\n\x1a\n"), "Supplier capture")


def receipt_dispatch(rows, raw):
    require([r["width"] for r in rows] == [320, 390, 768, 1440], "Print widths")
    for row in rows:
        require(row["question"] == "Reprint receipt REG-8742" and row["salesUnchanged"] is True, "Reprint integrity")
        require(row["targets"] == ["Counter", "Office"], "Duplicate dispatch")
        expected = []
        for confirmed in (False, True, True, True):
            expected.extend([{"method": "POST", "status": 200, "confirmed": confirmed}, {"method": "GET", "status": 200}])
        require(row["calls"] == expected, "Receipt authorizations")
        states = row["states"]
        require([s["name"] for s in states] == ["stopped", "offline", "requested", "partial"], "Dispatch sequence")
        for state, count, label, error in zip(states, [0, 1, 2, 2],
                ["Retry print", "Retry print", "Print requested", "Check printers"],
                ["Printing stopped", "offline", "", "1 of 2"]):
            require(state["cart"] == "cart-in-progress", "Checkout replaced")
            require(state["jobs"] == [{"receipt": "REG-8742", "rendered": True}] * count, "Printer requests")
            require(state["disabled"] is (count != 1) and label in state["text"] and
                    "REG-8742" in state["text"] and error in state.get("error", ""), "Print feedback")
            name = f"print-{row['width']}-{state['name']}.png"
            require(state["image"] == name and raw(name).startswith(b"\x89PNG\r\n\x1a\n"), "Dispatch capture")


def recovery_cards(rows, raw):
    require([row["width"] for row in rows] == [320, 390, 768, 1440], "Recovery widths")
    for row in rows:
        width = row["width"]
        expected = f"Thank you for visiting store {width}"
        require(row["methods"] == ["PATCH"], "Repeated setting change")
        require(row["footer"] == expected and row["question"] == "Set receipt footer to " + expected,
                "Setting persistence")
        states = row["states"]
        require([state["name"] for state in states] == ["proposed", "uncertain", "checked"], "Recovery sequence")
        for state, label, buttons in zip(states, ["Proposed", "Change unconfirmed", "Current value"],
                                         [["Apply change", "Edit request"], ["Check setting"], []]):
            require(label in state["text"] and expected in state["text"] and "This outlet" in state["text"],
                    "Setting value")
            require(state["overflow"] == 0 and state["violations"] == [], "Recovery layout")
            require([b["label"] for b in state["buttons"]] == buttons and
                    all(b["height"] >= 44 and b["visible"] for b in state["buttons"]), "Recovery controls")
            name = f"review-{width}-{state['name']}.png"
            require(state["image"] == name and raw(name).startswith(b"\x89PNG\r\n\x1a\n"), "Recovery capture")


def route_contracts(record):
    require(record["paths"] == 898 and record["operations"] == 1031, "Route inventory")
    expected = {
        "/customers/filter/tier/{tier}": "/customers/tier/{tier}",
        "/expenses/filter/category/{category}": "/expenses/category/{category}",
        "/expenses/filter/type/{type}": "/expenses/type/{type}",
        "/items/filter/category/{categoryId}": "/items/category/{categoryId}",
        "/items/history/prices/{id}": "/items/priceHistory/{id}",
        "/invoices/create/from-quote/{quoteId}": "/invoices/from-quote/{quoteId}",
        "/sales/business-decisions/lookup/operation/{operationId}": "/sales/business-decisions/operation/{operationId}",
        **{"/sales/records/{id}/"+name: "/sales/{id}/"+name for name in ("kotPrint", "approval", "invoiceLink", "edit")},
    }
    require(record["readbacks"] == [
        dict(template=path, receipt="TEST-42", total=2*50, otherOutlet=404, unchanged=True)
        for path in ("/sales/records/{id}/edit", "/sales/{id}/edit")
    ], "Sale edit parity")
    rows = record["results"]
    require(len(rows) == len(expected) and {row["path"]: row["old"] for row in rows} == expected,
            "Route compatibility")
    for row in rows:
        lookup = row["path"].startswith(("/customers/", "/items/", "/expenses/"))
        method = "get" if lookup or row["path"].endswith(("/edit", "/{operationId}")) else "post"
        operation = method + row["old"].replace("-", "_").replace("/", "_").replace("{", "").replace("}", "")
        require(row["method"] == method and row["operationId"] == operation, "Route identity")
        require(row["anonymous"] == 401 and row["signed"] == (200 if lookup else 404), "Route status")


def settings_readback(records, screens, raw, images):
    require([r["fault"] for r in records] == ["inherited", "wrong value", "unavailable", "none"],
            "Setting data cases")
    for row in records:
        confirmed = row["fault"] == "none"
        require(row["after"]["enabled"] is True and row["replay"] == 409 and
                row["after"]["events"] == row["before"]["events"] + int(confirmed) and
                (row["status"], row["result"]) == ((200, "success") if confirmed else (409, "error")),
                "Setting readback")
    require([r["fault"] for r in screens] == ["missing", "outlet", "route", "schema", "value", "none"],
            "Setting response cases")
    for i, row in enumerate(screens, 1):
        expected = "Setting saved." if row["fault"] == "none" else "Change unconfirmed."
        require(row["result"].startswith(expected) and row["stored"] == f"Welcome {i}" and
                row["question"].endswith(row["stored"]) and row["answer"].endswith(row["stored"]),
                "Setting response")
        require(row["image"] == f"footer-{row['fault']}.png" and
                hashlib.sha256(raw(row["image"])).hexdigest() in images, "Setting response image")


def setting_authority(record, remember):
    require(record["remember"] is remember and record["before"] == "Original"
            and record["route"] == "PATCH receipt-footer", "Settings baseline")
    rejected = [("missing proof", 400), ("superseded", 409), ("altered value", 409),
                ("different outlet", 400), ("different conversation", 409),
                ("different login", 409), ("different route", 409), ("expired", 409)]
    require(record["checks"] == [dict(reason=name, status=status, after="Original")
                                  for name, status in rejected], "Settings authorization")
    require(record["parallel"] == [200, 409, 409] and record["replay"] == 409 and
            record["after"] == "See you soon", "Settings replay")


def setting_screens(runs, raw, images):
    require([(r["width"], r["remember"]) for r in runs] ==
            [(320, False), (390, True), (768, False), (1440, True)], "Settings screens")
    for run in runs:
        require(run["before"] == "auto" and [(step["status"], step["actual"]) for step in run["steps"]]
                == [(409, "auto"), (200, "ta")], "Settings readback")
        require(run["captures"] == [f"language-{run['width']}-{n}.png" for n in ("expired", "review", "saved")]
                and all(hashlib.sha256(raw(file)).hexdigest() in images for file in run["captures"]), "Settings images")


def feature_authority(record, remember):
    before = dict(restaurant=False, kiosk=False, events=0)
    require(record["remember"] is remember and record["before"] == before, "Feature baseline")
    rejected = [
        ("missing approval", 400), ("superseded", 409), ("different token", 409),
        ("wrong conversation", 409), ("wrong outlet", 400), ("new login", 409),
        ("restricted employee", 403), ("authority removed during confirmation", 403),
        ("read only", 403), ("actions revoked", 403), ("history setting changed", 409),
        ("expired", 409),
    ]
    require(record["checks"] == [dict(reason=name, status=status, after=before)
                                  for name, status in rejected], "Feature authorization")
    require(record["parallel"] == [200, 409, 409] and record["replay"] == 409 and
            record["after"] == dict(restaurant=True, kiosk=False, events=1), "Feature replay")


def feature_screens(runs, raw, images):
    require([(r["width"], r["remember"]) for r in runs] ==
            [(320, False), (390, True), (768, False), (1440, True)], "Feature screens")
    for index, run in enumerate(runs):
        before = dict(restaurant=False, events=index)
        require(run["before"] == before, "Feature initial state")
        expired, enabled = run["steps"]
        require(expired["status"] == 409 and not expired["applied"] and expired["actual"] == before
                and "request a new review" in expired["answer"], "Feature stale response")
        require(enabled["status"] == 200 and enabled["applied"] == ["enable", True] and
                enabled["actual"] == dict(restaurant=True, events=index+1) and
                "Restaurant is on." in enabled["answer"], "Feature readback")
        require(expired["links"] + enabled["links"] == [dict(action=a, visible=True) for a in
                ["#/settings/modules", "Reuse question", "#/settings/tableorder", "#/kot"]], "Feature links")
        require(run["captures"] == [f"restaurant-{run['width']}-{n}.png" for n in ("expired", "review", "enabled")]
                and all(hashlib.sha256(raw(file)).hexdigest() in images for file in run["captures"]), "Feature images")


def contrast_ratio(sample):
    def rgba(css):
        require(css.startswith(("rgb(", "rgba(", "color(srgb ")), "Theme palette")
        values = [float(v) for v in re.findall(r"\d+(?:\.\d+)?", css)]
        require(len(values) in (3, 4), "Theme channels")
        scale = 1 if css.startswith("color(") else 255
        alpha = values[3] if len(values) == 4 else 1
        return [v / scale * alpha for v in values[:3]] + [alpha]

    def luminance(pixel):
        for css, opacity in sample["layers"]:
            base = rgba(css)
            pixel = [opacity * (x + y * (1 - pixel[3])) for x, y in zip(pixel, base)]
        require(abs(pixel[3] - 1) < 1e-6, "Theme background")
        def linear(v):
            return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
        return sum(k * linear(v) for k, v in zip((.2126, .7152, .0722), pixel))

    a = luminance(rgba(sample["ink"]))
    b = luminance([0, 0, 0, 0])
    ratio = (max(a, b) + .05) / (min(a, b) + .05)
    require(abs(ratio - sample["ratio"]) < 1e-6, "Theme ratio")
    return ratio


def theme_checks(data, baseline=False):
    require([(r["theme"], r["width"]) for r in data["runs"]] ==
            [(t, w) for t in ("light", "dark") for w in (320, 390, 768, 1440)], "Theme widths")
    failed = 0
    for run in data["runs"]:
        require([a["name"] for a in run["audits"]] ==
                ["rejected", "filtered", "restored", "overpayment", "history"], "Theme states")
        for audit in run["audits"]:
            require(not audit["violations"] and audit["passed"], "Theme violations")
            controls = ["placeholder", "border", "fill", "text"]
            if audit["name"] == "filtered":
                controls.extend(["border", "outline"])
            require([m["part"] for m in audit["controls"]] == controls, "Theme controls")
            targets = [node[0] for rule in audit["incomplete"] for node in rule["nodes"]]
            require(all(rule["id"] == "color-contrast" for rule in audit["incomplete"]) and
                    targets == [m["selector"] for m in audit["contrast"]], "Theme targets")
            for sample in audit["controls"] + audit["contrast"]:
                minimum = 3 if sample.get("part") in ("border", "fill", "outline") else 4.5
                failed += contrast_ratio(sample) < minimum
    require(failed > 0 if baseline else failed == 0, "Theme minimum")


def grouped_components(data, raw, images):
    reasons = ["unsupported version", "missing title", "short row", "invalid column",
               "nested object", "unpaged overflow", "missing section", "invalid empty message",
               "conflicting copies", "wrong container", "different supplier copies"]
    require([f["reason"] for f in data["failures"]] == reasons, "Grouped invalid inputs")
    require([r["width"] for r in data["runs"]] == [320, 390, 768, 1440], "Grouped screens")
    chart, table, empty = data["valid"]["presentations"]
    require(chart["rows"] == [["2026-12-01", 0], ["2026-12-02", 3]] and
            table["rows"] == [[f"Pack {i}", i] for i in range(12)] and not empty["rows"], "Grouped source")
    for run in data["runs"]:
        key = run["keyboard"]
        require(key["tabIndex"] == 0 and key["focus"] and key["scroll"] > 0, "Transcript keyboard")
        require([a["name"] for a in run["audits"]] ==
                ["rejected", "filtered", "restored", "overpayment", "history"] and
                all(a["version"] and a["passed"] and not a["violations"] and isinstance(a["incomplete"], list)
                    for a in run["audits"]) and
                "scrollable-region-focusable" in run["audits"][0]["passed"], "Grouped accessibility")
        require(run["rejections"] == [
            dict(reason=reason, cards=0, forms=0, errors=i, leaked=False, overflow=0)
            for i, reason in enumerate(reasons, 1)], "Grouped invalid state")
        require(run["days"] == [f"{d}\t{v}" for d, v in chart["rows"]] and
                run["last"] == ["Pack 10\t10", "Pack 11\t11"] and
                run["filtered"] == ["Pack 11\t11"], "Grouped data controls")
        require(run["payments"] == [dict(cash="20", card=f"{n}.50", enabled=n == 22)
                                    for n in (21, 22, 23)], "Grouped tender controls")
        require(run["history"] == dict(cards=3, forms=0, errors=1, leaked=False, overflow=0),
                "Grouped history")
        require(run["captures"] == [f"group-{run['width']}-{name}.png"
                                    for name in ("rejected", "filtered", "restored", "overpayment", "history")] and
                all(hashlib.sha256(raw(name)).hexdigest() in images for name in run["captures"]),
                "Grouped captures")
    for name, count in (("presentation", 33), ("full", 661)):
        lines = raw(name + ".txt").decode().splitlines()
        require(sum(line.startswith("ok ") for line in lines) == count and
                {f"# pass {count}", "# fail 0", "# cancelled 0", "# skipped 0"} <= set(lines),
                "Grouped test totals")


def product_page_checks(rows, read_bytes, images):
    require([row["width"] for row in rows] == [320, 390, 768, 1440], "Picker screen coverage")
    visible = [f"ZA-{i}" for i in range(19) if i != 7]
    for row in rows:
        require([step["name"] for step in row["steps"]] ==
                ["first", "second", "navigation", "back", "last", "review"], "Picker steps")
        first, second, nav, back, last, review = row["steps"]
        require(first["items"] + second["items"] + last["items"] == visible and
                nav["items"] == second["items"] and back["items"] == first["items"] and
                not review["items"], "Picker page order")
        require(row["sku"] == last["items"][-1] and row["qty"] == 2 and row["total"] == 2 * 50
                and "Total INR 100.00" in row["answer"], "Picker selected line")
        for step in row["steps"]:
            expected = {"first": ["Next"], "back": ["Next"], "last": ["Previous"], "review": []}
            require([c[0] for c in step["controls"]] == expected.get(step["name"], ["Previous", "Next"])
                    and all(w >= 44 and h >= 44 for _, w, h in step["controls"])
                    and step["overflow"] <= 1 and step["rows"] <= 1
                    and (step["name"] in ("first", "review") or step["focused"]), "Picker navigation")
            name = f"picker-{row['width']}-{step['name']}.png"
            require(step["image"] == name and hashlib.sha256(read_bytes(name)).hexdigest() in images,
                    "Picker screenshot")
    for run, count in (("web", 1), ("full", 661), ("current", 1), ("presentation", 32)):
        lines = read_bytes(run + ".txt").decode().splitlines()
        require(sum(line.startswith("ok ") for line in lines) == count and
                {f"# pass {count}", "# fail 0", "# cancelled 0", "# skipped 0"} <= set(lines),
                "Picker test results")


def catalog_scale_checks(record):
    import math
    fields = {"itemid", "sku", "barcode_id", "barcodes", "short_code", "item_code", "plu_code"}
    require(record["completed"] and record["operators"] == 32, "Incomplete picker run")
    require([s["size"] for s in record["stages"]] == [100, 1000, 10000, 100000],
            "Incomplete picker sizes")
    if not record["baseline"]:
        require(len(record["codeIndexes"]) == len(fields) and
                set(record["codeIndexes"]) == set(record["indexBytes"]) and
                all(size > 0 for size in record["indexBytes"].values()), "Missing picker indexes")
    for stage in record["stages"]:
        rows = stage["searches"]
        require(len(rows) == len(fields) and {r["key"] for r in rows} == fields,
                "Missing picker code")
        for entry in rows:
            if not record["baseline"]:
                require(entry["warm"]["rank"] == 1 and entry["warm"]["names"][0].startswith("Zinc "),
                        "Inexact picker result")
                require(entry["plans"] and all(
                    1 <= p["documents"] <= 10 and p["keys"] > 0 and p["indexes"]
                    for p in entry["plans"]), "Unindexed picker")
            require([run["concurrency"] for run in entry["runs"]] == [1, 4], "Missing picker load")
            for run in entry["runs"]:
                times = sorted(run["times"])
                require(len(times) == (4 if record["baseline"] else 32) and
                        all(math.isfinite(x) and x > 0 for x in times), "Picker timings")
                for p in (50, 95, 99):
                    require(times[math.ceil(len(times) * p / 100) - 1] == run["p" + str(p)],
                            "Picker percentile")


def verify(archive):
    names = archive.namelist()
    require(len(names) == len(set(k.casefold() for k in names)), "Duplicate path")
    require(all(k and not k.startswith("/") and "\\" not in k and ":" not in k and
                not set(k.split("/")) & {"", ".", ".."} for k in names), "Unsafe path")
    names = set(names)
    read = lambda k: json.loads(archive.read(k), object_pairs_hook=unique)
    manifest = "Retest/sha256.json"
    extra = read(manifest)
    base = read("Retest/rebuild/base-files.json")
    require(not set(extra).intersection(base) and manifest not in extra and manifest not in base
            and set(extra) | set(base) | {manifest} == names, "Archive coverage")
    for name, expected in {**base, **extra}.items():
        raw = archive.read(name)
        require(raw and digest(raw) == expected, "File mismatch: " + name)

    receipt = read("Retest/rebuild/Reconciliation.json")
    require(receipt["identicalFiles"] == len(base) and receipt["build"] == read("Build.json")
            and base["Readiness.html"] == receipt["htmlSha256"], "Base rebuild mismatch")
    tests = collections.Counter(re.findall(r"^ok \d+ - (.+)$",
        archive.read("Test-summary.tap").decode().replace("\r", ""), re.M))
    scores, rubric = read("Scores.json"), read("Rubric.json")
    points, credited, sources = reconcile(scores, rubric, set(base), tests)
    require((points, credited) == (receipt["points"], receipt["creditedCriteria"]), "Rebuild credit")
    # Keep the original sealed score and its reconstruction independently verifiable.
    update = "Retest/current-scores.json"
    if update in names:
        chart_matrix(read, archive.read)
        expected = copy.deepcopy(scores)
        dimension = expected[15]
        criterion = dimension["criteria"][1]
        require(criterion["awarded"] == 0 and criterion["weight"] == 4, "Chart baseline")
        criterion.update(awarded=4, artifacts=sorted(k for k in extra if k.startswith("Retest/chart-matrix/")))
        dimension["awarded"] += 4
        if any(k.startswith(LAYOUT_PREFIX) for k in extra):
            responsive_matrix(read, archive.read)
            dimension = expected[18]
            criterion = dimension["criteria"][1]
            require(dimension["id"] == "Q19" and criterion["awarded"] == 0 and
                    criterion["weight"] == 4, "Responsive baseline")
            criterion.update(awarded=4, artifacts=sorted(k for k in extra if k.startswith(LAYOUT_PREFIX)))
            dimension["awarded"] += 4
        if any(k.startswith(CONSISTENCY) for k in extra):
            dimension = expected[23]
            criterion = dimension["criteria"][1]
            require(dimension["id"] == "Q24" and criterion["awarded"] == 0 and
                    criterion["weight"] == 4, "Evidence baseline")
            criterion.update(awarded=4, artifacts=sorted(k for k in extra if k.startswith(CONSISTENCY)))
            dimension["awarded"] += 4
        if any(k.startswith(OUTLET_REGISTRY) for k in extra):
            dimension = expected[24]
            criterion = dimension["criteria"][1]
            require(dimension["id"] == "Q25" and criterion["awarded"] == 0 and
                    criterion["weight"] == 4, "Registry baseline")
            criterion.update(awarded=4, artifacts=sorted(k for k in extra if k.startswith(OUTLET_REGISTRY)))
            dimension["awarded"] += 4
        if any(k.startswith(COMPONENTS) for k in extra):
            component_matrix(archive.read, archive.read("Acceptance-review.html").decode())
            dimension = expected[16]
            criterion = dimension["criteria"][1]
            require(dimension["id"] == "Q17" and criterion["awarded"] == 0 and
                    criterion["weight"] == 4, "Component baseline")
            criterion.update(awarded=4, artifacts=sorted(k for k in extra if k.startswith(COMPONENTS)))
            dimension["awarded"] += 4
        current = read(update)
        require(current == expected, "Unsupported score change")
        points, credited, sources = reconcile(current, rubric, names, tests)
    requirements = read("Requirement-index.json")["requirements"]
    require([r["id"] for r in requirements] ==
            [f"{i}.{j}" for i in range(1, 11) for j in range(1, 21)], "Requirement IDs")
    page = archive.read("Acceptance-review.html").decode()
    require(f"Provisional credit<b>{points} / 250</b>" in page, "Published score")
    links = set(re.findall(r"""href=["']([^"']+)""", page))
    ids = set(re.findall(r"""[\s]id=["']([^"']+)""", page))
    require(all(set(r["links"]) <= links for r in requirements), "Requirement links")
    for ref in links:
        if ref.startswith("#"):
            require(ref[1:] in ids, "Missing anchor " + ref)
        elif not ref.startswith(("https:", "data:")):
            require(ref in names, "Missing attachment " + ref)
    images = {digest(base64.b64decode(m[1], validate=True)) for m in
              re.finditer(r"data:image/png;base64,([a-zA-Z0-9+/=]+)", page)}
    controls = read("Evidence-controls.json")
    shots = controls["screenshots"]
    require([s["id"] for s in shots] == list(range(1, 101)) and
            len({s["sha256"] for s in shots} & images) == 100, "Embedded captures")
    require(controls["controls"] == receipt["negativeControls"] and
            all(c["observed"] == "Rejected" for c in controls["controls"]), "Baseline controls")
    case = read("Retest/session-history/SegmentAfter.json")
    history(case)
    rejected = []

    def reject(reason, check):
        try:
            check()
        except ValueError as err:
            require(str(err) == reason, "Unexpected control failure")
            rejected.append(reason)
        else:
            raise ValueError("Accepted invalid control: " + reason)

    if any(k.startswith(CONSISTENCY) for k in names):
        require(CONSISTENCY + "verify_review.py" in extra, "Missing offline verifier")
        matrix = consistency_matrix(read, archive.read, page, names, points)
        require(read(CONSISTENCY + "matrix.json") == matrix, "Evidence control results")
        rejected.extend(row["condition"] for row in matrix["checks"])

    if any(k.startswith(HISTORY_PATH) for k in names):
        history_review(read, archive.read)

        def drawer_fault(mutate):
            def altered(key):
                data = read(key)
                if key == HISTORY_PATH + "ChatDrawer-320-result.json":
                    mutate(data)
                return data
            return lambda: history_review(altered, archive.read)

        reject("Draft protection", drawer_fault(lambda r: r["guard"].update(exposed=True)))
        reject("History search", drawer_fault(lambda r: r.update(records=20)))
        reject("Drawer accessibility", drawer_fault(lambda r: r["audits"]["retry"]["violations"].append("focus")))

    if any(k.startswith(RECEIPT_PATH) for k in names):
        receipt_access_checks(read)
        import csv
        for width in (320, 390, 768, 1440):
            prefix = RECEIPT_PATH + str(width)
            browser = read(prefix + ".json")
            limited, granted = browser["states"]
            require(browser["width"] == width and limited["granted"] is False and granted["granted"] is True
                    and limited["calls"] == [] and granted["calls"] == [200]
                    and all(not s["errors"] and not s["overflow"] and "55.00" in s["text"]
                            and ("Download full CSV" in s["text"]) == s["granted"] for s in browser["states"]),
                    "Receipt controls")
            rows = list(csv.DictReader(granted["csv"].lstrip("\ufeff").splitlines()))
            require(len(rows) == 1 and rows[0]["Receipt"] == "ACCESS-01" and rows[0]["Currency"] == "INR"
                    and rows[0]["Receipt total"] == "55", "Exported receipt")
            for stage in ("limited", "allowed", "allowed-download"):
                require(archive.read(prefix + "-" + stage + ".png").startswith(b"\x89PNG\r\n\x1a\n"), "Receipt screenshot")

        def receipt_fault(file, mutate):
            def altered(key):
                data = read(key)
                if key == RECEIPT_PATH + file + ".json":
                    mutate(data)
                return data
            return lambda: receipt_access_checks(altered)

        reject("Receipt access", receipt_fault("top_bills", lambda d: d["trials"][0]["available"].append("bill")))
        reject("Calendar reconciliation", receipt_fault("dates", lambda d: d["results"][0]["result"]["scope"].update(to="2026-03-16")))
        reject("CSV access", receipt_fault("export", lambda d: d["hidden"].update(sales_export={})))

    if any(k.startswith(CATALOG_PATH) for k in names):
        catalog_checks(read)

        def catalog_fault(file, mutate):
            def altered(key):
                data = read(key)
                if key == CATALOG_PATH + file + ".json":
                    mutate(data)
                return data
            return lambda: catalog_checks(altered)

        reject("Catalog access mismatch", catalog_fault("matrix", lambda d: d["results"][1]["hidden"].pop()))
        reject("Catalog replay", catalog_fault("branch_share", lambda d: d["results"][2].update(intents=["catalog_review"])))
        reject("Catalog balances", catalog_fault("price", lambda d: d["after"].update(quantity=19)))

    if DRAFT_PATH+'drafts.json' in names:
        draft_checks(read, archive.read)

        def altered_draft(file, index, **values):
            def altered(key):
                data = read(key)
                if key == DRAFT_PATH+file:
                    data[index].update(values)
                return data
            return lambda: draft_checks(altered, archive.read)

        reject('Quotation persistence', altered_draft('replica.json', 1, action='completed'))
        reject('Approval replay', altered_draft('drafts.json', 0, attempts=2))
        reject('False approval success', altered_draft('drafts.json', 1, text='Quotation saved.'))

    prefix = "Retest/discovery-v3/"
    if prefix+"case.json" in names:
        reply_checks(read)

        def fault(file, mutate):
            def altered(key):
                data = read(key)
                if key == prefix+file:
                    mutate(data)
                return data
            return lambda: reply_checks(altered)

        reject("Unverified action accepted", fault("case.json", lambda x: x.update(status=200)))
        reject("Action replay or mutation", fault("case.json", lambda x: x.update(submissions=2)))
        reject("Unexpected action control", fault("matrix.json", lambda x:
            x["actions"][0]["outputSchema"]["oneOf"][0]["properties"].update(receipt_print={})))
        reject("Action grant drift", fault("release.json", lambda x:
            x["profiles"][-1].update(actions=x["profiles"][0]["actions"])))

    if update in names:
        def altered_chart(key):
            data = read(key)
            if key.endswith("Scale-320.json"):
                data["scale"][1][1] = "100%"
            return data
        reject("Signed scale", lambda: chart_matrix(altered_chart, archive.read))
    if any(k.startswith(LAYOUT_PREFIX) for k in names):
        def hidden_send(key):
            data = read(key)
            if key.endswith("composer/results.json"):
                data["results"][1]["send"] = False
            return data
        reject("Composer reachability", lambda: responsive_matrix(hidden_send, archive.read))
        def stale_sale(key):
            data = read(key)
            if key.endswith("320-568-mini-records.json"):
                data["races"]["outlet"] = False
            return data
        reject("Receipt isolation", lambda: responsive_matrix(stale_sale, archive.read))
    if any(k.startswith(SEALED) for k in names) or 'id="proof98"' in page:
        trial = read(SEALED + "trial.json")
        seal = archive.read(SEALED + "sealed.json")
        log = archive.read(SEALED + "attempts.jsonl")
        require(digest(log) == "603b286e2afb17fecfab247dd7bdfb09d71783ee5c00f90992236764dcce6337" and digest(archive.read(SEALED + "trial.json")) ==
                "1d5173e34fd57716dc337dba3b3fee6126876091d280fdef0177209e4c1252f1", "Frozen trial")
        attempts = [json.loads(line) for line in log.splitlines()]
        verify_sealed_trial(trial, seal, attempts)
        rerun = archive.read(SEALED + "replay/attempts.jsonl")
        runinfo = read(SEALED + "replay/trial.json")
        require(digest(rerun) == "b236530b8ddfc297547a4fabf6ed164fc37dc1d385c18e82b4fb9398177acd8a" and
                digest(archive.read(SEALED + "replay/trial.json")) == "1c718f3c1a29f7f499150df6081a1ea548f5ca038ee435079637e85dcb1ac4f4" and
                runinfo["started"] > trial["started"] and len(runinfo["sources"]) == 4,
                "Replay provenance")
        replay = [json.loads(line) for line in rerun.splitlines()]
        verify_sealed_trial(runinfo, seal, replay)
        counter = "Retest/counter-language/"
        if any(k.startswith(counter) for k in names) or 'id="proof99"' in page:
            raw = archive.read(counter + "attempts.jsonl")
            info = read(counter + "trial.json")
            require(digest(raw) == "430ac6643fc9e68b74d58435b529e1c23b2cdcae4bf7f6871167061cb43d0927" and
                    digest(archive.read(counter + "trial.json")) == "baa41580937f4a6f22fe54fd5f028088a192f62368803130b7869c1f02030009" and
                    info["started"] > runinfo["started"] and len(info["sources"]) == 5,
                    "Counter replay provenance")
            current_runs = [json.loads(line) for line in raw.splitlines()]
            verify_sealed_trial(info, seal, current_runs)
            first = sum(a["ok"] for a in current_runs[:100])
            total = sum(a["ok"] for a in current_runs)
            steady = sum(all(a["ok"] for a in current_runs if a["id"] == i) for i in range(1, 101, 2))
            summary = f"{first}/100 first attempts · {total}/200 including repeats · {steady}/50 baskets matched three times"
            require(summary in page and archive.read(counter + "revision.txt").decode() in page, "Counter replay results")
            from html import escape
            prompts = [q for b in json.loads(seal)["batches"] for q in b["words"]]
            cards = re.findall(r'<article data-result="(\w+)"[^>]*><h3>Case (\d+) · (.*?)</h3>', page, re.S)
            require(len(cards) == 100, "Counter replay cards")
            for i, prompt in enumerate(prompts):
                label = (("Retained" if replay[i]["ok"] else "Improved") if current_runs[i]["ok"] else
                         ("Regression" if replay[i]["ok"] else "Unresolved"))
                require(cards[i] == (label, f"{i+1:03d}", escape(prompt)), "Counter replay label")
            require(b"232 passed, 232 total" in archive.read(counter + "unit.txt") and
                    workflow_rows(archive.read(counter + "workflow.tap").decode()) ==
                    workflow_rows(archive.read(SEALED + "workflow.tap").decode()), "Counter replay regressions")
        periods = "Retest/receipt-period/"
        if any(k.startswith(periods) for k in names) or 'id="proof100"' in page:
            def receipt_file(file):
                return archive.read(periods + file)

            info = read(periods + "trial.json")
            require(digest(receipt_file("attempts.jsonl")) == "a881200d23ac507ea56864fab982676a8a95e16a44b7047e6506d171c7a10cc1" and
                    digest(receipt_file("trial.json")) == "179f970ea4c2d62b83a44150ad58786e279df35f11e439426ea0e0d8435a5e3d" and
                    len(info["sources"]) == 6 and info["started"] > read(counter + "trial.json")["started"],
                    "Receipt replay provenance")
            attempts100 = [json.loads(line) for line in receipt_file("attempts.jsonl").splitlines()]
            verify_sealed_trial(info, seal, attempts100)
            summary = (f'{sum(a["ok"] for a in attempts100[:100])}/100 first attempts · '
                       f'{sum(a["ok"] for a in attempts100)}/200 including repeats.')
            require(summary in page and receipt_file("revision.txt").decode() in page and
                    receipt_file("navigation.html").decode() in page and page.count("<h3>Request 0") >= 99,
                    "Receipt replay page")
            require(workflow_rows(receipt_file("full.tap").decode()) ==
                    workflow_rows(archive.read(counter + "workflow.tap").decode()) and
                    b"232 passed, 232 total" in receipt_file("unit.txt") and
                    {"# pass 37", "# fail 0", "# skipped 0"} <= set(receipt_file("ui.tap").decode().splitlines()),
                    "Receipt replay checks")
            fixture = read(periods + "choices.json")
            controls = read(periods + "controls.json")
            options = ["today", "yesterday", "all time"]
            prompts = ["Show last 3 receipts from " + label for label in options]
            require(fixture["choice"]["suggestions"] == prompts and len(fixture["trail"]) == 3 and
                    fixture["choice"]["intent"] == "clarification", "Receipt periods")
            expected = [["TODAY"], ["Y5", "Y4", "Y3"], ["TODAY", "Y5", "Y4"]]
            for entry, prompt, ids in zip(fixture["trail"], prompts, expected):
                answer = entry["answer"]
                require(entry["prompt"] == prompt and answer["intent"] == "recent_sales" and
                        answer["conversation_id"] == fixture["choice"]["conversation_id"] and
                        answer["scope"]["branch_id"] == fixture["choice"]["pending_receipts"]["branch"] and
                        [r["receipt"] for r in answer["recent_sales"]["entries"]] == ids, "Receipt branch and order")
            widths = (320, 390, 768, 1440)
            require([(r["width"], r["prompt"]) for r in controls] ==
                    [(w, prompt) for w in widths for prompt in prompts], "Receipt viewport coverage")
            for row in controls:
                layout = row["layout"]
                require(layout["violations"] == [] and layout["overflow"] <= 1 and
                        [b[0].lower() for b in layout["buttons"]] == options and
                        all(b[1] >= 44 and b[2] >= 32 and b[3] != "0px" for b in layout["buttons"]),
                        "Receipt period controls")
            for width in widths:
                for state in ("period", "results"):
                    require(digest(receipt_file(f"Receipt-{state}-{width}.png")) in images, "Receipt screenshots")
        packs = "Retest/pack-units/"
        if any(k.startswith(packs) for k in names) or 'id="proof101"' in page:
            def pack_file(file):
                return archive.read(packs + file)

            info = read(packs + "trial.json")
            require(digest(pack_file("attempts.jsonl")) == "ab28d594c0bfb3efdb7a3278d53de872010c781b521edb3a3668abc9df375cf5" and
                    digest(pack_file("trial.json")) == "e30cdca1847032f6ef815283c36cf1eb61c7c2482bdb5f663e6e10c1ec1fcb74" and
                    len(info["sources"]) == 7 and info["started"] > read(periods + "trial.json")["started"],
                    "Selling unit replay provenance")
            attempts101 = [json.loads(line) for line in pack_file("attempts.jsonl").splitlines()]
            verify_sealed_trial(info, seal, attempts101)
            summary = (f'{sum(a["ok"] for a in attempts101[:100])}/100 first attempts · '
                       f'{sum(a["ok"] for a in attempts101)}/200 including repeats.')
            require(summary in page and pack_file("revision.txt").decode() in page and
                    page.count("<h3>Order 0") == 99,
                    "Selling unit replay page")
            rows101 = workflow_rows(pack_file("full.tap").decode())
            require(rows101[-1]["title"] == "selling units bind checkout to catalog and preserve basket on replacement" and
                    rows101[:-1] ==
                    workflow_rows(archive.read(periods + "full.tap").decode()) and
                    b"232 passed, 232 total" in pack_file("unit.txt") and
                    {"# pass 37", "# fail 0", "# skipped 0"} <= set(pack_file("ui.tap").decode().splitlines()),
                    "Selling unit replay checks")
            fixture = read(packs + "pack.json")
            review = fixture["review"]["receipt_summary"]
            picker = fixture["error"]["item_picker"]
            require([(l["unit"], l["qty"]) for l in review["lines"]] == [("carton", 2), ("pack", 4)] and
                    review["total"] == 2*50 + 4*5 and fixture["before"] == 0 and
                    picker["requestedUnit"] == "carton" and picker["quantity"] == 2 and
                    [(c["code"], c["unit"]) for c in picker["choices"]] == [("SODA", "bottle")], "Catalog units")
            initial, saved = fixture["initial"], fixture["saved"]
            require(saved == fixture["retried"] and all(initial[k] == [] for k in ("movements", "payments", "sales"))
                    and len(saved["sales"]) == 1, "Checkout retry")
            sale = saved["sales"][0]
            expected_total = 2*12 + 3*15
            require(sale["payment_status"] == "Paid" and sale["payment_mode"] == "Cash" and
                    sale["sales_total"] == expected_total and
                    saved["payments"] == [{"sales_id": sale["_id"], "register_amount": expected_total}] and
                    [(l["item_name"], l["item_quantity"]) for l in sale["items"]] == [("Soda", 2), ("Water", 3)],
                    "Replacement bill and register")
            require([[(v["itemid"], v["available_quantity"]) for v in state["stock"]] for state in (initial, saved)] ==
                    [[("SODA", 10), ("WATER", 10)], [("SODA", 8), ("WATER", 7)]] and
                    [(m["opening_balance"], m["closing_balance"]) for m in saved["movements"]] == [(10, 7), (10, 8)],
                    "Replacement stock")
            widths = (320, 390, 768, 1440)
            controls = read(packs + "controls.json")
            require([r["width"] for r in controls] == list(widths) and
                    all(r["overflow"] <= 1 and r["sent"] == "Sell 2 x " + picker["choices"][0]["id"] +
                        "\n3 x Water for cash" for r in controls), "Keyboard replacement")
            for width in widths:
                for state in ("Package", "Basket"):
                    require(digest(pack_file(f"{state}-{width}.png")) in images, "Basket screenshots")
        for payment_review, panel_id, ui_count in (("Retest/payment-review/", "proof102", 39),
                                                   ("Retest/receipt-rounding/", "proof103", 40)):
            if not any(k.startswith(payment_review) for k in names) and f'id="{panel_id}"' not in page:
                continue
            def checkout_file(file):
                return archive.read(payment_review + file)

            require(checkout_file("revision.txt").decode() in page and f'id="{panel_id}"' in page and
                    workflow_rows(checkout_file("full.tap").decode()) == rows101, "Checkout review revision")
            for suite, count in (("ui", ui_count), ("till", 15)):
                events = workflow_rows(checkout_file(suite + ".tap").decode())
                require(len(events) == count, "Checkout suite size")
                if suite == "ui":
                    require({"review priced items and resume a partially entered cash payment without submitting",
                             "cash previews use reconciled line totals and fall back to unit prices for incomplete amounts"}
                            <= {r["title"] for r in events}, "Receipt amount tests")
            if panel_id == "proof103":
                from decimal import Decimal, ROUND_HALF_UP
                require(b"476 passed, 476 total" in checkout_file("math.txt") and
                        b"1387 passed, 1387 total" in checkout_file("sales.txt"), "Sale arithmetic checks")
                require("signed receipt pricing separates rounding adjustments and blocks contradictory checkout figures"
                        in checkout_file("ui.tap").decode(), "Rounding UI check")
                fixture = read(payment_review + "rounded.json")
                require(fixture["stored"] == {"total":72,"tax":6.285,"rounding":-0.14}, "Stored mixed-tax sale")
                captures = read(payment_review + "rounding.json")
                require(len(captures) == 20, "Rounding screen count")
                screens = {(c["width"],c["name"]): c for c in captures}
                # Independently price the test products using exact decimal rates.
                cent = lambda x: x.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                snack = Decimal("19.95") * Decimal("1.10")
                cases = [("Down","review",[3*snack,Decimal("5.25")],"6.24"),
                         ("Updated","current",[3*snack,Decimal("6.30")],"6.29"),
                         ("Up","up",[2*snack],"3.99"),
                         ("Fractions","fractions",[Decimal("1.155"),Decimal("2.255")],"0.31")]
                for stage, source, parts, tax in cases:
                    summary = fixture[source]["receipt_summary"]
                    subtotal = cent(sum(parts))
                    total = subtotal.quantize(Decimal(1), rounding=ROUND_HALF_UP)
                    delta = subtotal - sum(map(cent, parts))
                    require(summary["pricing_version"] == 1 and
                            [Decimal(str(row["line_total"])) for row in summary["lines"]] == list(map(cent,parts)) and
                            [Decimal(str(summary[k])) for k in ("line_adjustment","rounding","total","tax")] ==
                            [delta,total-subtotal,total,Decimal(tax)], "Decimal pricing")
                    expected = ["Line rounding","−INR 0.01"] if delta else []
                    expected += ["Outlet rounding", ("+" if total>subtotal else "−")+f"INR {abs(total-subtotal):.2f}",
                                 "Tax :", "INR "+tax, "Total",f"INR {total:.2f}"]
                    for w in (320,390,768,1440):
                        row = screens[w,stage]
                        require(row["overflow"] <= 1 and row["values"] == expected and
                                digest(checkout_file(f"{stage}-{w}.png")) in images, "Displayed rounding")
                for w in (320,390,768,1440):
                    refused = screens[w,"Refused"]
                    require(refused["blocked"] == 9 and refused["recovered"] is True and
                            digest(checkout_file(f"Refused-{w}.png")) in images, "Refused pricing")
            else:
                keyboard = read(payment_review + "payment.json")
                require([r["width"] for r in keyboard] == [320, 390, 768, 1440], "Keyboard layouts")
                for r in keyboard:
                    require(r["violations"] == [] and r["exact"] == "69.00" and
                            r["state"] == dict(focus=True, visible=True, overflow=0, prices=["INR 24.00", "INR 45.00"],
                                               unit=["INR 12.00 each", "INR 15.00 each"]) and
                            r["resumed"] == dict(focused=True, visible=True, value="60", requests=1), "Cash focus and totals")
                    for stage in ("Items", "Short", "Exact"):
                        require(digest(checkout_file(f'{stage}-{r["width"]}.png')) in images, "Keyboard shots")
            for width, height in ((320,568),(375,667),(390,844),(414,896),(568,320),(844,390),
                                  (768,1024),(1024,768),(1280,720),(1440,900),(1920,1080)):
                for mode in (("mini","full") if width in (320,568,768,1440) else ("mini",)):
                    device = f"{width}-{height}-{mode}"
                    key = f"till/Till-{device}-"
                    run = read(payment_review + key + "records.json")
                    require(run["device"] == device and device in page and run["viewport"]["width"] == width and
                            run["viewport"]["height"] == height and run["beforeConfirmation"] == {
                                "bills": 0, "stock": [["BULK",10],["C3",10],["P5",10]]}, "Till context")
                    for stage in ("review","short","cash","receipt","actions","denied"):
                        img = checkout_file(key + stage + ".png")
                        require(digest(img) in images and int.from_bytes(img[16:20], "big") == width and
                                int.from_bytes(img[20:24], "big") == height, "Till screenshot")
                    for stage in ("review","short","cash"):
                        frame = run[stage]
                        require(frame["disabled"] == (stage == "short") and frame["audit"]["checks"] > 0 and
                                frame["audit"]["violations"] == [] and not frame["panelOverflow"] and
                                not frame["feedOverflow"] and all(frame["geometry"][n]["visible"] and
                                frame["geometry"][n]["inside"] for n in ("cash","total","action")), "Till geometry")
                    bill = run["receipt"]
                    gross = 5*40 + 3*20
                    net = gross - gross//10
                    require(run["denied"] == 403 and bill["id"] in page and bill["status"] == "Paid" and
                            [bill[k] for k in ("subtotal","discount","total","cash","change")] ==
                            [gross,gross//10,net,250,250-net] and run["stock"] == [["BULK",10],["C3",7],["P5",5]] and
                            digest(checkout_file(key + "invoice.pdf")) == run["pdf"]["hash"], "Till payment and stock")
        expense_root = "Retest/expense-editor/"
        if any(k.startswith(expense_root) for k in names) or 'id="proof104"' in page:
            def expense_evidence():
                def file(key):
                    return archive.read(expense_root + key)
                require(file("revision.txt").decode() in page and 'id="proof104"' in page, "Expense revision")
                require(workflow_rows(file("full.tap").decode()) == rows101, "Expense workflows")
                widths = (320, 390, 768, 1440)
                tests = workflow_rows(file("browser.tap").decode())
                require([t["title"] for t in tests] ==
                        [f"Cash Book editor verifies a corrected debit at {w}" for w in widths] +
                        [f"expense verification in Edge at {w}" for w in widths if w != 390] +
                        ["Cash Book expense review enforces approval, cancellation and exactly one debit on retry"],
                        "Expense tasks")
                for width in widths:
                    for edit in (True, False):
                        if not edit and width == 390:
                            continue
                        stem = ("Edit-" if edit else "ExpenseWeb-") + str(width)
                        data = read(expense_root + stem + ".json")
                        calls = data["calls"]
                        require(data["width"] == width and data["before"] == [] and len(data["after"]) == 1 and
                                calls[0]["question"] == data["question"] and data["question"] in page and
                                all(c["route"] == "ask-posnic/expenses/decision" for c in calls[1:]), "Expense scope")
                        row = data["after"][0]
                        require(row["type"] == "debit" and row["currencyCode"] == "INR" and row["_id"] in page and
                                row["_id"] == calls[-1]["response"]["expense_id"], "Expense ledger identity")
                        initial = calls[0]["response"]
                        if edit:
                            new = calls[1]["response"]
                            require([c["status"] for c in calls] == [200]*3 and
                                    [c["body"]["decision"] for c in calls[1:]] == ["revise","approve"] and
                                    initial["expense_review"] == calls[1]["body"]["review"] == new["review"] and
                                    new["expense_review"] != new["review"] and new["expense_review"] == calls[2]["body"]["review"] and
                                    initial["presentation"] == calls[1]["body"]["preview"] and
                                    initial["presentation"]["stats"] == [["Expense","electricity"],["Amount","INR 250.00"]] and
                                    new["presentation"] == calls[2]["body"]["preview"] and
                                    new["presentation"]["stats"] == [["Expense","Delivery"],["Amount","INR 48.75"]] and
                                    row["amount"] == 4875/100 and row["category"] == "Delivery", "Corrected expense")
                            stages = ("invalid","revised","posted")
                        else:
                            require([c["status"] for c in calls] == [200,409,200,200] and data["refused"] == [] and
                                    data["after"] == data["posted"] and row["amount"] == 5000 and
                                    calls[-1]["body"]["decision"] == "verify" and calls[-1]["response"]["verified"] and
                                    data["visible"] and data["href"] == "#/expenses", "Expense recovery")
                            stages = ("review","uncertain","verified")
                        for stage in stages:
                            require(digest(file(stem + "-" + stage + ".png")) in images, "Expense capture")
            expense_evidence()

        split_root = "Retest/equal-splits/"
        if 'id="proof105"' in page or any(k.startswith(split_root) for k in names):
            def verify_even_payments():
                from decimal import Decimal
                def raw(key):
                    return archive.read(split_root + key)
                require(raw("revision.txt").decode() in page and 'id="proof105"' in page and
                        workflow_rows(raw("full.tap").decode()) == rows101, "Equal split revision")
                devices = (320,390,768,1440)
                units = {"JPY":(0,98), "INR":(2,9001), "KWD":(3,29009), "CLF":(4,380005)}
                tests = workflow_rows(raw("browser.tap").decode())
                require(len(tests)==10 and [t["title"] for t in tests[2:]] ==
                        [f"{p}split review reconciles three tenders against a persisted bill at {w}"
                         for p in ("","even ") for w in devices], "Tender workflow runs")
                require(len(workflow_rows(raw("ui.tap").decode())) == 2 and
                        [t["title"] for t in workflow_rows(raw("currency.tap").decode())] ==
                        ["equal payment previews persist exact minor units and stock for "+code for code in units],
                        "Tender currency runs")
                def ledger(case, expected, count):
                    before, after = case["before"], case["after"]
                    sale, = after["sales"]
                    movement, = after["movements"]
                    require(before == {"stock":10,"sales":[],"movements":[]} and
                            movement["opening_balance"] == 10 and int(movement["count"]) == -count and
                            movement["closing_balance"] == after["stock"] == 10-count and
                            case["repeat"] == {"duplicate":True,"sales_id":sale["_id"]} and sale["_id"] in page and
                            sale["payment_status"] == "Paid" and sale["multi_payment"] == expected and
                            sale["sales_total"] == sum(expected.values()), "Tender, stock and retry")
                    return sale
                for code,(digits,amount) in units.items():
                    data = json.loads(raw(code+".json"),parse_float=Decimal)
                    expected = {k:Decimal((amount+2-i)//3).scaleb(-digits) for i,k in enumerate(("Card","Upi","Cash"))}
                    sale = ledger(data, expected, 1)
                    require(sale["currencyCode"] == code and sale["currencyDigits"] == digits and
                            data["reply"]["receipt_summary"]["allocation"] == expected and
                            data["route"] == "cash-sales/"+data["reply"]["cash_review"]+"/confirm" and
                            data["question"] in page, "Currency allocation")
                for w in devices:
                    for even in (False,True):
                        stem = ("Even-" if even else "TenderProof-")+str(w)
                        case = json.loads(raw(stem+".json"),parse_float=Decimal)
                        amounts = (2025,3489,3488) if even else (2025,3000,3975)
                        expected = {k:Decimal(n)/100 for k,n in zip(("Cash","Card","Upi"),amounts)}
                        sale = ledger(case,expected,2)
                        events = case["events"]
                        revision = events[-2]["response"]
                        require(case["width"] == w and events[-3]["question"] == "Split payment between cash, card and UPI." and
                                revision["receipt_summary"]["allocation"] == expected and
                                events[-1]["body"]["revision"] == revision["revision"] and
                                events[-1]["route"] == "ask-posnic/cash-sales/"+revision["cash_review"]+"/confirm" and
                                events[-1]["response"]["sales_id"] == sale["_id"], "Tender approval")
                        for stage in (["even"] if even else [])+["remaining","review","saved"]:
                            image = raw(stem+"-"+stage+".png")
                            require(digest(image) in images and int.from_bytes(image[16:20],"big")==w,"Tender image")
            verify_even_payments()

        cart_root = "Retest/cart-latency/"
        if 'id="proof106"' in page or any(k.startswith(cart_root) for k in names):
            def check_cart_scale():
                def raw(key):
                    return archive.read(cart_root + key)
                require(raw("revision.txt").decode() in page and 'id="proof106"' in page and
                        workflow_rows(raw("full.tap").decode()) == rows101, "Cart regression suite")
                require(len(workflow_rows(raw("combined.tap").decode())) == 5, "Cart and dashboard browsers")
                for width in (320,390,768,1440):
                    obj = read(cart_root + f"Dashboard-{width}.json")
                    require(obj["width"] == width and not obj["errors"] and len(obj["samples"]) == 25 and
                            len(obj["plans"]) == 4 and all(p["used"] and p["indexes"] and p["docs"] == 10500
                            and 10500 <= p["keys"] <= 10504 for p in obj["plans"]), "Weekly plans")
                    for k in ("apiMs", "renderMs"):
                        require(f'{sorted(s[k] for s in obj["samples"])[23]:.1f} ms' in page, "Weekly timings")
                for stage, size in [('before', 10000)] + [('final', n) for n in (100, 1000, 10000, 100000)]:
                    prefix = stage + "/Cart-" + str(size)
                    case = read(cart_root + prefix + ".json")
                    suite = "cart.tap" if stage == "before" else f"cart-{size}.tap"
                    require([t["title"] for t in workflow_rows(raw(suite).decode())] ==
                            ["cart price latency and availability under catalogue load"], prefix)
                    runs = case["runs"]
                    require(case["products"] == size and len(runs) == 30 and case["sales"] == 0 and
                            case["unchanged"] == len(case["names"]) == 10, prefix)
                    for i, row in enumerate(runs):
                        qty = 2 + i % 8
                        total = 135 + 10 * qty
                        require(row["qty"] == qty and row["total"] == total and row["text"] == f"INR {total:.2f}"
                                and row["cleared"] and row["status"] == 200 and row["requests"] == 1 and
                                row["route"] == "ask-posnic/cash-sales/calculate" and
                                row["finds"] == (10 if stage == "before" else 1) and
                                0 <= row["feedback"] <= row["elapsed"], prefix + " quote")
                    denied = case["denied"]
                    require(denied["status"] == 400 and not denied["text"] and denied["cleared"] and
                            case["restored"]["total"] == 167 and case["restored"]["status"] == 200, prefix)
                    times = sorted(row["elapsed"] for row in runs)
                    feedback = sorted(row["feedback"] for row in runs)[28]
                    if stage == "final":
                        require(case["highlight"] == {"focused": True, "name": "Drink Rice"} and
                                "line 6" in denied["label"] and feedback < 100 and times[28] < 300, prefix)
                    expected = "".join(f"<td>{n:.1f} ms</td>" for n in (feedback, times[14], times[28], times[29]))
                    require(expected in page.split(f'data-cart="{stage}-{size}"')[1].split("</tr>")[0], prefix)
                    for frame in ("Cart", "Rejected"):
                        require(digest(raw(f"{stage}/{frame}-{size}.png")) in images, prefix + " image")
            check_cart_scale()

        gross_root = "Retest/profit-basis/"
        if 'id="proof107"' in page or any(k.startswith(gross_root) for k in names):
            def check_gross_profit():
                from decimal import Decimal
                def raw(name):
                    return archive.read(gross_root + name)
                require('id="proof107"' in page and raw("revision.txt").decode() in page and
                        workflow_rows(raw("full.tap").decode()) == rows101, "Gross profit revision")
                for suite, title in [
                    ("presentation","gross profit calculation reconciles every currency before rendering a dashboard"),
                    ("screen","indexed weekly dashboard from signed-in chat to interactive tables"),
                    ("data","dashboard keeps payment, category, daily totals and gross profit on the same posted receipts per currency"),
                ]:
                    require(title in [t["title"] for t in workflow_rows(raw(suite+".tap").decode())], title)

                def check_basis(view, amounts, digits):
                    basis = view["profitBasis"]
                    sales, tax, cost = map(Decimal, amounts)
                    revenue = sales - tax
                    expected = [f"{n:.{digits}f}" for n in (sales,tax,revenue,cost,revenue-cost)]
                    require(view["currencyDigits"] == digits and basis["version"] == 1 and
                            [basis[k] for k in ("sales","tax","revenue","cogs")] == expected[:4] and
                            view["stats"][-1] == ["Gross profit",expected[-1]] and
                            view["stats"][0][1] == expected[0] and
                            sum(Decimal(str(row[1])) for row in view["rows"]) == sales, "Gross profit source")
                    return expected

                evidence = read(gross_root + "dashboard.json")
                require(digest(raw("loss.png")) in images, "KWD loss")
                for key in ("single","mixed","incomplete","loss"):
                    daily = [v for v in evidence[key]["presentations"] if v.get("timeAxis") == "day"]
                    require(len(daily) == (1 if key == "single" else 2), "Daily currency groups")
                    for view in daily:
                        if view["columns"][1] == "Sales (INR)":
                            check_basis(view, (200,10,60), 2)
                        else:
                            require(view["currency"] == "KWD", "Recorded currency")
                            if key == "incomplete":
                                require("profitBasis" not in view and "purchase cost" in view["warning"] and
                                        all(k!="Gross profit" for k,v in view["stats"]), "Missing purchase cost")
                            else:
                                check_basis(view, ("42.125",1,50 if key=="loss" else "12.101"), 3)
                for w in (320,390,768,1440):
                    stem = f"Dashboard-{w}"
                    obj = read(gross_root+stem+".json")
                    view = obj["reply"]["presentations"][0]
                    expected = check_basis(view, (2100*sum(range(50,71,5)),10500*5,10500*20), 2)
                    button = obj["samples"][0]["calculation"]
                    require(obj["width"] == w and not obj["errors"] and obj["size"] == 10500 and
                            view["stats"][1][1] == 10500 and button["visible"] and button["open"]=="true" and
                            button["overflow"]<=1 and [v.replace(",","") for v in button["values"]]==expected,
                            "Profit breakdown screen")
                    for suffix in ("","-profit"):
                        require(digest(raw(stem+suffix+".png")) in images, "Profit screenshot")
            check_gross_profit()

        effort_root = "Retest/model-effort/"
        if 'id="proof108"' in page or any(k.startswith(effort_root) for k in names):
            def check_model_effort():
                def raw(name):
                    return archive.read(effort_root + name)
                require('id="proof108"' in page and raw("revision.txt").decode() in page and
                        [t["title"] for t in workflow_rows(raw("route.tap").decode())] == [
                            "assigned inference isolates concurrent effort and projects only public catalog fields",
                            "paid model selection is licensed per Cloud shop and enforced on each request"
                        ], "Model picker API tests")
                route = read(effort_root + "route.json")
                require([route[k] for k in ("unsupported","malformed","revoked")] == [400,400,403] and
                        route["requests"] == [
                            {"profile":"a"*32,"effort":"high","period":"week"},
                            {"profile":"b"*32,"effort":"medium","period":"month"}
                        ], "Concurrent model selection")
                tasks = read(effort_root + "final/Model-tasks.json")
                require([(r["width"], r["height"]) for r in tasks] ==
                        [(320,568),(667,320),(768,1024),(1440,900)], "Model screen sizes")
                shop = ("shop-"+"b"*32, None)
                managed = ("a"*32, "medium")
                high = "1".zfill(32)
                for row in tasks:
                    require(not row["errors"] and len(row["tasks"]) == 9 and
                            len({task["name"] for task in row["tasks"]}) == 9 and
                            all(t["completed"] and t["steps"] for t in row["tasks"]), "Picker interactions")
                    require([(r["assist_model"],r.get("assist_effort")) for r in row["sent"]] ==
                            [shop, managed, ("standard","low"), managed, (high,"high"), (high,None), shop],
                            "Committed model requests")
                    require([r["name"] for r in row["reviews"]] == ["accounts","empty","effort","choose","high"] and
                            all(r["axe"] and r["passes"] and not r["violations"] and r["visible"] and
                                not r["overflow"] for r in row["reviews"]), "Picker accessibility")
                    for stage, state in [("before","accounts")] + [("final",r["name"]) for r in row["reviews"]]:
                        require(digest(raw(f'{stage}/Model-{row["width"]}-{state}.png')) in images, "Picker screenshot")
            check_model_effort()

        queue_root = "Retest/queued-models/"
        if 'id="proof109"' in page or any(k.startswith(queue_root) for k in names):
            def check_queue_routing():
                def raw(name):
                    return archive.read(queue_root + name)
                widths = (320, 390, 768, 1440)
                require('id="proof109"' in page and raw("revision.txt").decode() in page and
                        workflow_rows(raw("full.tap").decode()) == rows101, "Queued workflow revision")
                tests = workflow_rows(raw("queue.tap").decode())
                expected = [f"queued questions retain the chosen model and reasoning level at {w}" for w in widths]
                for w in (320, 768, 1440):
                    for task in ("queue", "approve"):
                        expected.append(f"suspension clears displayed records and pending work at {task} {w}")
                        item = read(queue_root + f"suspended/{task}-{w}.json")
                        require(all(item[k] for k in ("hidden","launcherFocused","feedEmpty","draftEmpty","titleEmpty"))
                                and item["queued"] == item["pending"] == item["before"] == item["after"] == 0 and
                                [r["status"] for r in item["requests"]] == [200,200,403], "Suspended queue")
                require(sorted(t["title"] for t in tests) == sorted(expected), "Queued browser suite")
                before = read(queue_root + "before/Queue-320.json")
                require([r["model"] for r in before] == ["standard"] * 3 and
                        digest(raw("before/Queue-320-waiting.png")) in images, "Queue baseline")
                for w in widths:
                    row = read(queue_root + f"Queue-{w}.json")
                    events = row["complete"]
                    require(row["width"] == w and not row["errors"] and row["paused"] == 5 and
                            row["waiting"]["models"] == ["Atlas Mini · high","Standard"] and
                            not any(row["waiting"]["overflow"]), "Waiting model labels")
                    require([e["question"] for e in events] == ["Show sales today","Show sales yesterday",
                            "Show sales this month","How many bills today?","Show sales last month","Show sales this year"]
                            and [e["status"] for e in events] == [200,200,200,200,403,200] and
                            [e["model"] for e in events] == ["standard","a"*32,"standard","standard","a"*32,"standard"]
                            and [e.get("effort") for e in events] == [None,"high",None,None,None,None]
                            and events[3]["answer"] == "0 bills recorded for today.", "Dispatch order and receipt count")
                    require([r["stage"] for r in row["scans"]] == ["waiting","edit","paused"] and
                            all(r["passes"] and not r["violations"] and not r["overflow"] and
                                digest(raw(f'Queue-{w}-{r["stage"]}.png')) in images for r in row["scans"]),
                            "Queued accessibility and screenshots")
            check_queue_routing()

        unit_root = "Retest/report-units/"
        if 'id="proof110"' in page or any(k.startswith(unit_root) for k in names):
            def check_report_units():
                import csv
                def raw(name):
                    return archive.read(unit_root + name)
                tests = workflow_rows(raw("presentation.tap").decode())
                require('id="proof110"' in page and raw("revision.txt").decode() in page and
                        workflow_rows(raw("full.tap").decode()) == rows101 and len(tests) == 39 and
                        any(t["title"] == "report units stay distinct in live replies, saved reports and CSV"
                            for t in tests), "Report unit revision")
                matrix = read(unit_root + "matrix.json")
                require(len({r["name"] for r in matrix["registry"]}) == len(matrix["registry"]) >= 128 and
                        all(r["accepted"] == 4 and r["rejected"] == 24 for r in matrix["registry"]) and
                        matrix["patches"] == [{"percentageColumn":1},{"currencyColumn":2},{"percentageColumn":4},
                            {"currencyColumn":4},{"currencyColumn":0},{"percentageColumn":-1},{"currencyColumn":"1"},
                            {"percentageColumn":1.5},{"currencyDigits":-1},{"currencyDigits":5},{"currencyDigits":"3"},
                            {"columns":["Category","  ","Share (%)","Units sold"]}], "Report unit matrix")
                original = read(unit_root + "before/rejected-320.json")
                require(original["downloads"] == 12 and original["leaked"] and original["withheld"] == 0 and
                        all(digest(raw("before/"+key+"-320.png")) in images for key in ("clipped","withheld")),
                        "Report unit baseline")
                expected = [["Currency","Category","Sales","Share (%)","Units sold"],
                            ["KWD","Tea","1.125","75","3"],["KWD","Rice","0.375","25","1"]]
                require(matrix["reply"]["presentation"]["rows"] == [["Tea",1.125,75,3],["Rice",0.375,25,1]],
                        "Category inputs")
                for w in (320,390,768,1440):
                    row = read(unit_root + f"units-{w}.json")
                    rejected = dict(withheld=12, leaked=False, cells=[], downloads=0, overflow=0)
                    cells = ["Tea","1.125","75%","3","Rice","0.375","25%","1"]
                    require(row["width"] == w and not row["errors"] and row["paneOverflow"] == 0 and
                            row["rejected"] == rejected and row["restored"] == row["history"] ==
                            dict(rejected, cells=cells, downloads=1) and
                            list(csv.reader(row["csv"].splitlines())) == expected and
                            all(digest(raw(f"{key}-{w}.png")) in images for key in ("withheld","correct")),
                            "Report unit display, replay and CSV")
            check_report_units()

        count_root = "Retest/count-context/"
        if 'id="proof111"' in page or any(k.startswith(count_root) for k in names):
            def check_count_context():
                def raw(name):
                    return archive.read(count_root + name)
                full = workflow_rows(raw("full.tap").decode())
                test = "receipt counts follow period and tender corrections without changing the measure"
                require('id="proof111"' in page and raw("revision.txt").decode() in page and
                        full[:-1] == rows101 and full[-1]["title"] == test and
                        [r["title"] for r in workflow_rows(raw("count.tap").decode())] == [test],
                        "Receipt count workflow revision")
                data = read(count_root + "count.json")
                old = read(count_root + "before/count.json")
                trace = data["trace"]
                require(len(trace) == 21 and data["history"] == [r["answer"] for r in trace[:8]] and
                        data["staff"].startswith("3 bills") and data["denial"] == "Your role cannot view sales totals."
                        and old[1]["question"] == trace[1]["question"] and "INR 80.00" in old[1]["answer"]
                        and len(data["before"]) == 8 and data["before"] == data["after"], "Receipt context and records")
                posted = [r for r in data["before"] if r["company"] and r["outlet"] and
                          not r["training"] and r["status"] == "Paid"]
                require(len(posted) == 4, "Eligible receipts")
                for i, event in enumerate(trace):
                    tender = "cash" if i in (2,3,11,12,13,14,18,19) else "card" if i in (4,5,15) else None
                    period = "custom" if i >= 17 else "today" if i in (0,3,4,8,15) else "all_time" if i == 7 else "yesterday"
                    require(event.get("tender") == tender and event["period"] == period, "Filter continuity")
                    receipts = [r for r in posted if (event["from"] or "") <= r["date"] <= event["to"]
                                and (not tender or r["method"].lower().endswith(tender))]
                    require(len(receipts) == [1,3,2,1,0,1,3,4,1,3,3,2,2,2,2,0,3,4,3,2,4][i], "Receipt window")
                    if i in (8,9,12):
                        for code in {r["currency"] for r in receipts}:
                            amount = sum(r["amount"] for r in receipts if r["currency"] == code)
                            require(code + (" %.3f" if code == "KWD" else " %.2f") % amount in event["answer"],
                                    "Revenue per currency")
                    else:
                        n = len(receipts)
                        require(event["metrics"] == [{"label":"Bills","value":str(n)}] and not event["exportable"]
                                and event["answer"].startswith(str(n) + (" bill" if n==1 else " bills") + " recorded for ")
                                and (not tender or tender+"-only" in event["answer"]), "Receipt count")
                for w in (320,390,768,1440):
                    browser = read(count_root + f"chat-{w}.json")
                    require(browser["replay"] == [trace[i]["answer"] for i in (0,1,2)] + [
                            "Receipts for yesterday (cash-only receipts) were recorded in 2 currencies.",
                            trace[13]["answer"]], "Saved receipt history")
                    require(browser["width"] == w and browser["sameChat"] and not browser["errors"] and
                            browser["overflow"] == 0 and digest(raw(f"chat-{w}.png")) in images and
                            browser["requests"] == [dict(question=trace[i]["question"], status=200,
                                answer=trace[i]["answer"]) for i in (0,1,2,12,13)], "Receipt chat replay")
            check_count_context()

        usage_root = "Retest/inference-meter/"
        if 'id="proof112"' in page or any(k.startswith(usage_root) for k in names):
            def check_provider_usage():
                from decimal import Decimal
                def raw(name):
                    return archive.read(usage_root + name)
                full = workflow_rows(raw("full.tap").decode())
                test = "Google usage reconciles model defaults, reasoning, incomplete statements and monthly limits"
                require('id="proof112"' in page and raw("revision.txt").decode() in page and
                        full[:-2] == rows101 and full[-2]["title"] ==
                        "receipt counts follow period and tender corrections without changing the measure" and
                        full[-1]["title"] == test and [r["title"] for r in workflow_rows(raw("meter.tap").decode())] == [test]
                        and [r["title"] for r in workflow_rows(raw("live.tap").decode())] ==
                        ["concurrent receipt lookups reconcile provider attempts, usage and empty replies"],
                        "Inference meter workflow revision")
                live = read(usage_root + "live.json")
                verify_meter_load(live, True)
                for kind, field in (("input","in"),("output","out")):
                    price = read(usage_root + kind + ".json")
                    offer, = price["terms"]["OnDemand"].values()
                    rate, = offer["priceDimensions"].values()
                    require(price["product"]["sku"] == live["pricing"][kind+"Sku"] and
                            price["product"]["attributes"]["regionCode"] == "ap-south-1" and
                            price["product"]["attributes"]["usagetype"] == live["pricing"][kind+"UsageType"] and
                            rate["unit"] == "1K tokens" and Decimal(rate["pricePerUnit"]["USD"])*1000 ==
                            Decimal(str(live["pricing"][field])), "Bedrock price lookup")
                require(live["usd"]/24 == live["usdPerCompletion"] and
                        f'data-rate="{live["usdPerCompletion"]}"' in page, "Per-request estimate")
                old = read(usage_root + "before/meter.json")["results"][0]
                data = read(usage_root + "meter.json")
                rows = data["results"]
                model = "gemini-3.1-flash-lite"
                require(old["metadata"] == rows[0]["metadata"] and not old["onlyAnswer"] and
                        old["usage"]["input"] + old["usage"]["output"] == 106 and
                        data["requests"] == [{"model":model,"max":4000}]*9 and len(rows) == 16,
                        "Google baseline and model")
                incoming = outgoing = 0
                for row in rows[:3]:
                    counts = row["metadata"]
                    incoming += counts["promptTokenCount"] + counts.get("toolUsePromptTokenCount",0)
                    outgoing += counts.get("candidatesTokenCount",0) + counts.get("thoughtsTokenCount",0)
                    cost = (incoming*25 + outgoing*150)*88
                    require(row["usage"]["micro"] == cost and row["usage"]["model"] == model and
                            row["usage"]["input"] == incoming and row["usage"]["output"] == outgoing,
                            "Google ledger accumulation")
                require([r["onlyAnswer"] for r in rows] == [True,True]+[False]*14 and
                        [r["ok"] for r in rows] == [True,True]+[False]*14 and
                        [r["sent"] for r in rows] == [1]*3+[1,0]*6+[0] and
                        all(r["usage"] is None for r in rows[3:-1]) and rows[-1]["usage"] == rows[2]["usage"] and
                        data["managedUsage"] == dict(price={"in":0.25,"out":1.5},held=54,released=0,
                            state="reconciled",micro=1496000,actual=1496000), "Provider budget and replay")
            check_provider_usage()

        balance_root = "Retest/return-balance/"
        if 'id="proof113"' in page or any(k.startswith(balance_root) for k in names):
            def check_return_balances():
                def raw(key):
                    return archive.read(balance_root + key)
                revision = raw("revision.txt").decode()
                require(re.fullmatch("[a-f0-9]{40}", revision) and revision in page and
                        'id="proof113"' in page, "Refund review revision")
                for suite, count in (("ui", 9), ("recovery", 34)):
                    results = raw(suite + ".tap").decode().splitlines()
                    require({f"# pass {count}", "# fail 0", "# skipped 0", "# cancelled 0"} <= set(results)
                            and not any(r.startswith("not ok ") for r in results), "Refund workflow suite")
                split = read(balance_root + "three.json")
                require(split["paid"] == 50 and split["coupon"] == 10 and
                        [(r["preview"], r["refunded"], r["cumulative"], r["remaining"]) for r in split["returns"]]
                        == [(16.67,16.67,16.67,33.33),(16.66,16.66,33.33,16.67),(16.67,16.67,50,0)]
                        and len({r["id"] for r in split["returns"]}) == 3, "Refund rounding")
                for width, fault in ((320,"offline"),(390,"lost"),(768,"unsent"),(1440,"mismatch")):
                    item = f"RefundIdentify-{width}"
                    key = f"RefundSteps-{width}"
                    for frame in (item, key+"-partial", key+"-remaining"):
                        require(digest(raw(frame+".png")) in images, "Missing return screenshot")
                    label = read(balance_root + item + ".json")
                    require(label["visibility"] == {"fullyVisible":True,"clickable":True}
                            and label["after"]["stock"] == [7,8] and label["after"]["refunded"] == 125
                            and label["selection"] == [{"key":label["products"][1],"quantity":1}], "SKU selection")
                    for folder in ("","recovery/"):
                        data = read(balance_root + folder + key + ".json")
                        require(data["width"] == width and data["history"] ==
                                [["Purchased","3"],["Returned","1"],["Available","2"]], "Return quantity breakdown")
                        for stage, stock, amounts in (("before",5,[]),("partial",6,[16.67]),("final",8,[16.67,33.33])):
                            require(data[stage] == dict(paid=50,stock=stock,refunded=sum(amounts),audit=amounts,
                                    returns=len(amounts),payments=len(amounts)), "Return reconciliation")
                        if folder:
                            checks = data["checks"]
                            require(data["fault"] == fault and checks[1]["op"] == "refund-status"
                                    and all(r["original"] for r in checks), "Refund recovery")
                            if fault == "unsent":
                                require(data["interrupted"] == data["before"] and checks[1]["state"] == "ready"
                                        and checks[-1]["op"] == "refund-confirm", "Unsent refund")
                            else:
                                require(checks[0]["returnId"] == checks[-1]["returnId"] and
                                        checks[-1]["state"] == "recorded", "Refund identity")
                        else:
                            require([r["amount"] for r in data["trace"] if r["route"].endswith("/refund-confirm")]
                                    == [16.67,33.33], "Refund confirmation amounts")
            check_return_balances()

        damage_root = "Retest/damaged-goods/"
        if 'id="proof114"' in page or any(k.startswith(damage_root) for k in names):
            def check_damage():
                for width in (320,375,390,414,568,844,768,1024,1280,1440,1920):
                    key=damage_root+f"keyboard/KeyRefund-{width}"
                    row=read(key+".json")
                    require(row["before"]==row["reviewed"] and row["after"]["stock"]==6 and
                            row["after"]["audit"]==[16.67] and row["width"]==width and
                            [s["stage"] for s in row["steps"]]==["review","error","partial","saved"] and
                            all(s["visible"] and s["focused"] and key+"-"+s["stage"]+".png" in names
                                for s in row["steps"]), "Keyboard return review")
                revision = archive.read(damage_root+"revision.txt").decode()
                require(re.fullmatch("[a-f0-9]{40}",revision) and revision in page and
                        'id="proof114"' in page, "Damage review identity")
                for env, count in (("release",40),("replica",15)):
                    root=damage_root+env+"/"
                    suite=archive.read(root+"ui.tap").decode().splitlines()
                    require({f"# pass {count}", "# fail 0", "# skipped 0", "# cancelled 0"} <= set(suite)
                            and not any(row.startswith("not ok ") for row in suite)
                            and sum(" - damaged return " in row for row in suite)==6, "Damaged return tests")
                    mixed=read(root+"mixed.json")
                    require(mixed["first"] and mixed["first"]==mixed["replay"] and mixed["payments"]==1
                            and mixed["stock"]==[7,8] and mixed["refunded"]==40 and
                            [(e["key"],e["damaged"],e["restock"]) for e in mixed["effects"]]==
                            [(mixed["audit"][0]["item_id"],True,0),(mixed["audit"][1]["item_id"],False,1)]
                            and mixed["audit"][0]["condition"]=="damaged" and
                            mixed["audit"][0]["restocked_quantity"]==0, "Mixed return stock and audit")
                    for width in (320,390,768,1440):
                        key=root+f"Damage-{width}"
                        report=read(key+".json")
                        trace=report["trace"]
                        require(report["width"]==width and report["prompt"] and
                                digest(archive.read(key+".png")) in images and
                                not read(root+f"Audit-{width}-damage.json")["violations"], "Damage screen")
                        require([e["route"].split("/")[-1] for e in trace]==
                                ["access","ask","refund-preview","refund-preview","refund-confirm"] and
                                all(e["status"]==200 for e in trace) and trace[1]["answer"] and not trace[2]["effects"]
                                and trace[3]["selection"]==[dict(key=trace[3]["effects"][0]["key"],quantity=2,condition="damaged")]
                                and trace[3]["effects"][0]["damaged"] and trace[3]["effects"][0]["restock"]==0
                                and trace[3]["amount"]==trace[4]["amount"]==33.33, "Damaged item authorization and amount")
                        require(report["before"]==dict(stock=5,paid=50,refunded=0,payments=0,returns=0,audit=[])
                                and report["after"]==dict(stock=5,paid=50,refunded=33.33,payments=1,returns=1,audit=[33.33]),
                                "Damaged item should not re-enter sellable stock")
            check_damage()

        mobile_damage_root = "Retest/mobile-damage/"
        if 'id="proof115"' in page or any(k.startswith(mobile_damage_root) for k in names):
            def check_mobile_damage():
                root = mobile_damage_root
                build = read(root+"build.json")
                require('id="proof115"' in page and all(re.fullmatch("[a-f0-9]{40}", build[k]) and
                        build[k] in page for k in ("api","mobile")) and
                        archive.read(root+"revision.txt").decode()==build["api"], "Mobile return revisions")
                for os, extension in (("web",".js"),("android",".hbc"),("ios",".hbc")):
                    files = build["bundles"][os]
                    require(files and all(f["size"]>0 and f["name"].endswith(extension) and
                            re.fullmatch("[a-f0-9]{64}",f["sha256"]) and f["sha256"] in page
                            for f in files), "Mobile build identity")
                log = archive.read(root+"mobile.log").decode().splitlines()
                require({"ℹ pass 223","ℹ fail 0","ℹ skipped 0","Attribution check passed."} <= set(log),
                        "Mobile return client suite")
                suite = archive.read(root+"candidate.tap").decode().splitlines()
                require({"# pass 15","# fail 0","# skipped 0","# cancelled 0"} <= set(suite) and
                        sum(" - handset damaged return " in line for line in suite)==3 and
                        any(" - mobile damaged return preserves" in line for line in suite), "Mobile API suite")
                for width in (320,390,768):
                    key=root+f"Damage-{width}"
                    data=read(key+".json")
                    require(data["width"]==width and not data["errors"] and
                            all(digest(archive.read(key+"-"+phase+".png")) in images
                                for phase in ("edit","review","saved")), "Mobile damage captures")
                    trace=data["trace"]
                    require([step["pathname"].split("/")[-1] for step in trace]==
                            ["access","ask","refund-preview","refund-preview","refund-confirm"] and
                            all(step["status"]==200 for step in trace) and trace[1]["question"] and trace[1]["answer"],
                            "Mobile damage operations")
                    preview=trace[3]
                    sku=preview["items"][0]["damaged_key"]
                    require(preview["selection"]==[dict(key=sku,quantity=2,condition="damaged")] and
                            preview["effects"]==[dict(key=sku,tracked=True,restock=0,damaged=True)] and
                            preview["items"][0]["quantity"]==2 and preview["amount"]==trace[4]["amount"]==33.33 and
                            data["before"]==dict(paid=50,stock=5,payments=0,returns=0,refunded=0,audit=[]) and
                            data["after"]==dict(paid=50,stock=5,payments=1,returns=1,refunded=33.33,audit=[33.33]),
                            "Mobile damage reconciliation")
            check_mobile_damage()

        loss_root = "Retest/return-loss/"
        if 'id="proof116"' in page or any(k.startswith(loss_root) for k in names):
            def check_damage_loss():
                rev = archive.read(loss_root+"revision.txt").decode()
                require('id="proof116"' in page and re.fullmatch("[a-f0-9]{40}",rev) and rev in page, "Loss revision")
                record = read(loss_root+"loss.json")
                require(record == read(loss_root+"replica.json"), "Return loss parity")
                expected = [(8,40,0,25.5,0),(8,20,7.25,5.5,1),(9,0,7.25,-7.25,2),
                            (9,0,7.25,-7.25,2),(9,0,0,0,2)]
                rows = record["snapshots"]
                require([(r["stock"],r["cash"],r["loss"],r["net"],r["refunds"]) for r in rows] == expected
                        and all(r["net"] == r["expected"] == r["cash"]-r["cost"]-r["loss"]
                                and r["answer"].endswith(f'{r["net"]:.2f}.') for r in rows), "Damage reconciliation")
                require("-7.25" in record["prior"] and "unavailable" in record["blocked"], "Return cost reliability")
                for name in ("api.tap","replica.tap"):
                    lines = archive.read(loss_root+name).decode().splitlines()
                    require("# pass 20" in lines and "# fail 0" in lines and "# skipped 0" in lines
                            and len([l for l in lines if l.startswith("ok ")]) == 20
                            and any("damaged return loss reconciles" in l for l in lines), "Return loss workflow checks")
            check_damage_loss()

        earnings_root = "Retest/earnings-check/"
        if 'id="proof117"' in page or any(k.startswith(earnings_root) for k in names):
            def check_earnings_exports():
                import csv
                rev = archive.read(earnings_root+"revision.txt").decode()
                require('id="proof117"' in page and re.fullmatch("[a-f0-9]{40}", rev) and rev in page, "Earnings revision")
                damaged = read(earnings_root+"damage.json")
                require([r["width"] for r in damaged]==[320,390,768,1440], "Damaged return widths")
                for sample in damaged:
                    rows = list(csv.reader(sample["csv"].splitlines()))
                    require(len(rows)==2 and rows[1][:10]==["INR","0"]+["0.00"]*5+["7.25","0.00","-7.25"]
                            and "7.25 at original cost" in sample["text"]
                            and archive.read(earnings_root+sample["image"]).startswith(b"\x89PNG"), "Damage CSV")
                records = read(earnings_root+"checks.json")
                require(len(records)==96 and len({r["image"] for r in records})==96, "Earnings captures")
                for r in records:
                    layout = r["layout"]
                    capture = archive.read(earnings_root+r["image"])
                    require(layout["overflow"]<=1 and not layout["violations"] and layout["checks"]>0 and
                            capture.startswith(b"\x89PNG\r\n\x1a\n"), "Earnings screenshot and layout")
                for width in (320,390,768,1440):
                    for intent in ("profit","financial_summary","gross_profit"):
                        group = [r for r in records if r["width"]==width and r["key"]==intent]
                        require(len(group)==8 and "Earnings changed" in group[-1]["status"], "Stale report rejection")
                        errors = group[-2]["rejected"]
                        faults = {"precision","gross","bills","duplicate","omitted","stale","changed tax"}
                        gross = intent=="gross_profit"
                        if not gross:
                            faults.update(["net","expenses"])
                        require(len(errors)==len(faults) and {e["fault"] for e in errors}==faults and
                                all(e["files"]==1 and not e["disabled"] and "could not be verified" in e["error"]
                                    for e in errors), "Invalid earnings export accepted")
                        rows = list(csv.reader(group[-1]["csv"].splitlines()))
                        expected = [["INR","2","55.00","25.00","130.00","73.00","57.00","8.75","48.25"],
                                    ["KWD","1","0.000","0.110","3.345","2.123","1.222","0.322","0.900"],
                                    ["USD","1","0.00","5.00","80.00","95.00","-15.00","0.00","-15.00"]]
                        require([r[:-3] for r in rows[1:]]==[r[:7] if gross else r for r in expected]
                                and rows[0][-4]==("Gross profit" if gross else "Net profit")
                                and all(r[-1]=="Asia/Kolkata" for r in rows[1:]), "Earnings CSV mismatch")
            check_earnings_exports()

        till_root = "Retest/open-tills/"
        if 'id="proof118"' in page or any(k.startswith(till_root) for k in names):
            def check_open_tills():
                import csv
                rev = archive.read(till_root+"revision.txt").decode()
                require('id="proof118"' in page and 'id="reviewTill118"' in page and
                        re.fullmatch("[a-f0-9]{40}",rev) and rev in page,"Till review revision")
                record = read(till_root+"report.json")
                rows = record["view"]["rows"]
                require([r[0] for r in rows]==["East","North","South","West"] and rows[1][2]=="Open 24h+" and
                        sum(r[2]=="Check records" for r in rows)==3 and record["threshold"]==12 and
                        record["custom"]==[["Open 12h+","1"],["Unverified","3"]],"Open till classifications")
                require([run["key"] for run in record["runs"]]==["stale_registers","register_variance"],"Monitor types")
                for run in record["runs"]:
                    require(run["events"]==["no_changes","sent","failed"] and len(run["deliveries"])==1 and
                            run["deliveries"][0]["bytes"]>0 and run["deliveries"][0]["tables"][-1]["rows"]==[rows[1]],
                            "Till delivery boundary")
                for key in ("captures","settings"):
                    require([s["width"] for s in record[key]]==[320,390,768,1440],"Till widths")
                for sample,setting in zip(record["captures"],record["settings"]):
                    state = setting["state"]
                    require(state["visible"] and state["enabled"] and state["alerts"] and state["overflow"]<=1,
                            "Till settings layout")
                    require([r[:3] for r in list(csv.reader(sample["csv"].splitlines()))[1:]]==rows and
                            "Register figures changed" in sample["error"],"Till CSV")
                    require([s["label"] for s in sample["stages"]]==["Open 24h+","Check records","All"],"Till filters")
                    for s in sample["stages"]:
                        require(s["rows"]==[r for r in rows if s["label"] in ("All",r[2])] and s["checks"]>0 and
                                not s["violations"] and s["overflow"]<=1,"Till filter results")
                    for item in [setting,*sample["stages"],sample]:
                        raw = archive.read(till_root+item["image"])
                        require(raw.startswith(b"\x89PNG") and int.from_bytes(raw[16:20],"big")==sample["width"] and
                                digest(raw) in images,"Till capture")
                for name in ("final","browser"):
                    log = archive.read(till_root+name+".tap").decode().splitlines()
                    require({"# skipped 0","# fail 0","# cancelled 0"}<=set(log) and
                            any("stale register review checks" in line for line in log) and
                            (name!="final" or "# pass 684" in log),"Till regression checks")
            check_open_tills()

        move_root = "Retest/transfer-check/"
        if 'id="proof119"' in page or any(k.startswith(move_root) for k in names):
            def check_transfer_cards():
                d = read(move_root + "transfer.json")
                ref = d["review"]["transfer_review"]
                snapshot = d["review"]["transfer_snapshot"]
                plan = snapshot["plan"]
                require('id="reviewMove119"' in page and 'id="proof119"' in page and
                        re.fullmatch("[a-f0-9]{40}",archive.read(move_root+"revision.txt").decode()) and
                        d["audit"]["_id"] == ref and d["audit"]["plan"] == plan and
                        snapshot["version"] == 1 and plan["quantity"] == 50 and plan["sku"] == "T-04" and
                        d["before"] == [100,10] and d["after"] == [50,60] and
                        d["rollback"] == dict(balances=d["before"],logs=[]), "Transfer plan and rollback")
                require(len(d["journal"]) == 2 and sorted(r["replay"] for r in d["results"]) == [False,True] and
                        all(r["reference"] == ref and r["cancelled"] is False and r["plan"] == plan for r in d["results"]) and
                        d["cancelled"]["cancelled"] is True and d["cancelled"]["reference"] ==
                        d["first"]["transfer_review"] != ref, "Transfer decisions")
                for i,side in enumerate(["source","destination"]):
                    leg = plan[side]
                    log = next(row for row in d["journal"] if row["branch_id"] == leg["branch"])
                    require(log["reference"] == ref and log["view_item_id"] == leg["item"] and
                            log["process"] == ["Transfer Out","Transfer In"][i] and
                            d["before"][i] == leg["before"] == int(log["opening_balance"]) and
                            d["after"][i] == leg["after"] == int(log["closing_balance"]) and
                            leg["after"]-leg["before"] == int(log["count"]), "Stock log reconciliation")
                labels = dict(cancel="Transfer cancelled",preview="Review stock transfer",recorded="Transfer recorded",
                              replay="Transfer already recorded",mismatch="Transfer status unverified",outlet="Outlet changed")
                cards = read(move_root+"cards.json")
                require([(c["width"],c["state"]) for c in cards] ==
                        [(w,k) for w in (320,390,768,1440) for k in labels], "Transfer browser coverage")
                for card in cards:
                    state, text = card["state"], card["text"]
                    raw = archive.read(move_root+f'transfer-{card["width"]}-{state}.png')
                    require(digest(raw) in images and text.startswith(labels[state]) and
                            ("Confirm transfer" in text) == (state == "preview") and
                            text.count("→") == (2 if state in ("preview","recorded","replay") else 0) and
                            (state not in ("recorded","replay","mismatch") or ref in text), "Transfer card")
                for name, title in [("web","stock transfer cards verify"),("transfer","approved branch transfer"),
                                    ("final","approved branch transfer")]:
                    log = archive.read(move_root+name+".tap").decode().splitlines()
                    require({"# fail 0","# skipped 0","# cancelled 0"} <= set(log) and
                            any(title in line for line in log) and
                            ("# pass 684" if name=="final" else "# pass 1") in log, "Transfer tests")
            check_transfer_cards()

        adjust_root = "Retest/adjustment-check/"
        if 'id="proof120"' in page or any(k.startswith(adjust_root) for k in names):
            def check_adjustment_cards():
                widths = (320,390,768,1440)
                require(all('id="'+k+'"' in page for k in ("proof120","reviewAdjust120","reviewCount120")) and
                        re.fullmatch("[a-f0-9]{40}",archive.read(adjust_root+"revision.txt").decode()),"Adjustment links")
                cases = read(adjust_root+"browser.json")
                expected = {"loss":[("preview",10,0),("result",10,0)],
                            "damage":[("preview",10,0),("interrupted",9.75,0),("result",9.75,1)],
                            "count":[("preview",9.75,1),("result",0,2)]}
                require([(c["width"],c["mode"]) for c in cases] == [(w,m) for w in widths for m in expected]
                        and len({c["review"]["stock_review"] for c in cases}) == 12, "Adjustment coverage")
                for c in cases:
                    w,mode,review,result = c["width"],c["mode"],c["review"],c["result"]
                    snap,ref = review["stock_snapshot"],review["stock_review"]
                    states,receipt = c["states"],result["receipt"]
                    require([(f["state"],f["balance"],f["logs"]) for f in states] == expected[mode] and
                            c["before"] == states[0]["balance"] and result["status"] == 200 and
                            snap["before"] == c["before"]*1000 and snap["version"] == 1 and
                            snap["sku"] == f"PACK-{w}" and snap["mode"] == mode and snap["unit"] == "kg" and
                            snap["quantity"] == dict(loss=2000,damage=250,count=0)[mode] and
                            snap["after"] == dict(loss=8000,damage=9750,count=0)[mode] and
                            ref == receipt["reference"] and result["endpoint"] == "/api/ask-posnic/physical-stock/"+ref+
                            ("/cancel" if mode=="loss" else "/confirm"),"Adjustment request")
                    for f in states:
                        require(f["image"] == f"{w}-{mode}-{f['state']}.png" and
                                digest(archive.read(adjust_root+f["image"])) in images,"Adjustment capture")
                    require(len(c["journal"]) == states[-1]["logs"] and "Confirm adjustment" in states[0]["text"],
                            "Adjustment journal size")
                    if mode=="loss":
                        require(receipt["state"]=="cancelled" and result["body"]=={} and "Cancelled" in states[-1]["text"],
                                "Loss cancellation")
                        continue
                    if mode=="damage":
                        fault = c["fault"]
                        require(fault["status"]==503 and fault["endpoint"]==result["endpoint"] and
                                fault["body"]==result["body"] and "Retry adjustment" in states[1]["text"] and
                                "Stock log verified" not in states[1]["text"], "Interrupted stock log")
                    log = c["journal"][-1]
                    require(receipt["state"]=="complete" and result["body"]=={"stock_snapshot":snap} and
                            receipt["stock_snapshot"]==snap and "Stock log verified" in states[-1]["text"] and
                            log["reference"]==ref and log["action"]==mode and log["view_item_id"]==snap["itemId"] and
                            log["branch_id"]==snap["branch"] and log["opening_balance"]==c["before"] and
                            log["closing_balance"]==states[-1]["balance"] and
                            float(log["count"])==log["closing_balance"]-log["opening_balance"],"Adjustment stock effect")
                faults = read(adjust_root+"faults.json")
                require([(f["width"],f["state"]) for f in faults]==[(w,m) for w in widths for m in ("manager","mismatch")],
                        "Adjustment refusal matrix")
                for f in faults:
                    require(digest(archive.read(adjust_root+f["image"])) in images and
                            ("manager must approve" if f["state"]=="manager" else "Status unverified") in f["text"] and
                            "Confirm adjustment" not in f["text"] and "Stock log verified" not in f["text"],"Review refusal")
                stock = read(adjust_root+"count.json")
                recovery = read(adjust_root+"count.json.recovery.json")
                require(stock["other"]==10 and recovery["balance"]==3.9 and recovery["interrupted"] is True and
                        recovery["managerReview"]["manager"] is True and len(recovery["journal"])==1 and
                        recovery["journal"][0]["reference"]==recovery["recovered"]["reference"] and
                        recovery["journal"][0]["count"]=="-0.2","Adjustment recovery")
                require([(j["action"],j["opening_balance"],j["closing_balance"]) for j in stock["journal"]] ==
                        [("damage",10,8),("loss",8,7),("count",7,5),("count",5,6),("count",6,0)] and
                        [j["reference"] for j in stock["journal"]] ==
                        [e["receipt"]["reference"] for e in stock["events"] if e.get("receipt",{}).get("state")=="complete"],
                        "Damage, loss and recount ledger")
                for file,total,title in [("count",4,"stock review keyboard"),("faults",1,"adjustment cards withhold"),
                                         ("final",684,"physical stock review applies damage")]:
                    log=archive.read(adjust_root+file+".tap").decode().splitlines()
                    require({"# fail 0","# skipped 0","# cancelled 0",f"# pass {total}"}<=set(log) and
                            any(title in line for line in log),"Adjustment regression")
            check_adjustment_cards()

        filter_root = "Retest/receipt-filters/"
        if 'id="proof121"' in page or any(k.startswith(filter_root) for k in names):
            def check_receipt_filters():
                require('id="reviewFilter121"' in page and 'data-view="proof121"' in page and
                        re.fullmatch("[a-f0-9]{40}", archive.read(filter_root+"revision.txt").decode()), "Receipt links")
                bench = read(filter_root+"bench.json")
                before = read(filter_root+"before.json")
                require(before["size"] == bench["size"] == 1000000 and bench["operators"] == 4 and
                        bench["accounting"] == {"requests":84,"answered":84,"providerCalls":0}, "Receipt workload")
                old = before["records"]["unpaid"]
                require(old["plan"]["docs"] == 800000 and old["first"]["ids"] == bench["records"]["unpaid"]["first"]["ids"],
                        "Invoice baseline")
                eligible = {"cash":[], "card":[], "upi":[], "unpaid":[]}
                for i in sorted(range(10000), key=lambda i:(i//2,-i)):
                    if i%5 and i%43 and (i%11 or i%23 == 0):
                        key = "unpaid" if i%23 == 0 else ("cash","card","upi","card","card","cash","upi")[i%7]
                        eligible[key].append(f"LOAD-{i}")
                for key,count in (("cash",4),("card",4),("upi",6),("unpaid",50)):
                    row = bench["records"][key]
                    require(row["limit"] == count and row["first"]["ids"] == eligible[key][:count] and
                            row["plan"]["indexed"] and 0 < row["plan"]["docs"] < 10000 and
                            len(row["samples"]) == 20 and min(row["samples"]) > 0, "Receipt lookup "+key)
                trace = read(filter_root+"trace.json")
                require([r["scope"].get("tender") for r in trace] ==
                        ["cash","cash","card","debit card",None,"upi","upi","upi","cash","card","card","card"] and
                        [r["ids"] for r in trace] == [[],["R-3","R-0"],["R-2","R-1"],["R-2"],["R-5","R-4"],
                        ["R-4"],[],["R-4"],["R-3","R-0"],["R-2","R-1"],[],["R-2","R-1"]], "Receipt follow-ups")
                cases = read(filter_root+"browser.json")
                require([c["width"] for c in cases] == [320,390,768,1440], "Receipt sizes")
                for c in cases:
                    require(c["success"]["payload"] == c["retry"]["payload"] and c["retry"]["payload"]["tender"] == "card"
                            and [r["receipt"] for r in c["retry"]["rows"]] == ["TILL-1"]
                            and [line.split(",")[0] for line in c["csv"].splitlines()[1:]] == ['"TILL-3"','"TILL-1"']
                            and "Run the sales report again" in c["message"], "Payment change during export")
                    for state in ("export","changed"):
                        require(digest(archive.read(filter_root+str(c["width"])+"-"+state+".png")) in images, "Receipt screenshot")
                for file,total in (("before",1),("bench",1),("focus",5),("final",685)):
                    lines = archive.read(filter_root+file+".tap").decode().splitlines()
                    require({"# fail 0","# skipped 0","# cancelled 0",f"# pass {total}"} <= set(lines), "Receipt tests "+file)
            check_receipt_filters()

        choice_root = "Retest/choices/"
        if 'id="proof131"' in page or any(k.startswith(choice_root) for k in names):
            def verify_choices():
                rev = archive.read(choice_root+"revision.txt").decode()
                log = archive.read(choice_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof131"' in page and
                        'data-view="proof131"' in page and "# pass 13\n" in log and "# fail 0\n" in log and
                        "not ok" not in log and "preserve periods, quantities and draft boundaries" in log, "Choice run")
                intents = ["sales","monthly_sales","comparison","purchase_budget","cash_sale_action"]
                expected = ["INR 100.00","INR 810.00","60.00 to 50.00","INR 300.00 of 350.00","5 × Pepsi @ 40.00\nTotal INR 200.00"]
                for width in (320,390,768,1440):
                    stem = f"Choice-{width}"
                    d = read(choice_root+stem+".json")
                    require(d["width"]==width and f"signed widget at {width}\n" in log and
                            d["stock"]==30 and d["bills"]==8 and len(d["records"])==5, "Choice state")
                    require([r[1] for r in d["records"][1]["rows"]]==[160,150,140,130,120,110],"Monthly totals")
                    for i,r in enumerate(d["records"]):
                        require(r["question"] and r["status"]==200 and r["intent"]==intents[i] and
                                expected[i] in r["answer"] and r["screen"]==f"{stem}-{i}.png" and
                                digest(archive.read(choice_root+r["screen"])) in images, "Choice response")
                        scan = read(choice_root+f"Audit-{width}-choice-{i}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(row["passed"] for row in scan["inView"]))), "Choice accessibility")
            verify_choices()

        purchase_items_root = "Retest/purchase-items/"
        if 'id="proof139"' in page or any(k.startswith(purchase_items_root) for k in names):
            def verify_purchase_items():
                rev=archive.read(purchase_items_root+"revision.txt").decode()
                log=archive.read(purchase_items_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof139"' in page and
                        'data-view="proof139"' in page and log.count("# fail 0\n")==2 and "not ok" not in log and
                        "# pass 5\n" in log and "# pass 14\n" in log and "purchase item scope survives" in log
                        and "paged picker follows" in log,"Scoped purchase tests")
                for width in (320,390,768,1440):
                    data=read(purchase_items_root+f"Nested-{width}.json")
                    search,order=data["trace"]
                    require(f"through item search at {width}\n" in log and
                            data["question"]=="Buy 3 x Spark @ 12.50 from Orchid" and
                            data["initial"]==["WEST-"+str(n) for n in [1,10,2,3,4,5,6,7]] and
                            search["route"]=="ask-posnic/purchases/search" and search["query"]=="WEST-9" and
                            search["supplier"]==order["supplier"] and order["supplier"]["name"]=="Orchid West Orders"
                            and order["currency"]=="INR" and order["route"]=="ask-posnic/ask"
                            and search["status"]==order["status"]==200,"Purchase search identity")
                    require(data["before"]==0 and "37.50" in data["review"] and "Spark 900 ml" in data["review"]
                            and data["saved"]==dict(supplier="Orchid West Orders",status="draft",qty=3,cost=12.5,
                                                     total=3*1250/100,item="Spark 900 ml"),"Purchase review amounts")
                    for key in ("items","match","order","saved"):
                        require(digest(archive.read(purchase_items_root+f"Nested-{width}-{key}.png")) in images,"Item screen")
                        scan=read(purchase_items_root+f"Audit-{width}-nested-{key}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(x["passed"] for x in scan["inView"]))),"Item picker accessibility")
            verify_purchase_items()

        vendor_root = "Retest/supplier-selection/"
        if 'id="proof138"' in page or any(k.startswith(vendor_root) for k in names):
            def verify_supplier_selection():
                rev=archive.read(vendor_root+"revision.txt").decode()
                log=archive.read(vendor_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof138"' in page and
                        'data-view="proof138"' in page and log.count("# fail 0\n")==2 and "not ok" not in log and
                        "# pass 6\n" in log and "# pass 10\n" in log and "supplier choices retain priced lines" in log
                        and "purchase recovery retains" in log, "Supplier choice checks")
                for width in (320,390,768,1440):
                    packet=read(vendor_root+f"Supplier-{width}.json")
                    events=packet["trace"]
                    require(f"recover a changed supplier at {width}\n" in log and
                            packet["names"]==["Orchid North","Orchid West"] and packet["current"]==["Orchid West"]
                            and [e.get("choice") for e in events]==[None,"Orchid North","Orchid West",None]
                            and all(e["status"]==200 for e in events)
                            and all(e["question"]==packet["question"]=="Buy 3 x FIZZ @ 12.50 from Orchid" and
                                    e["route"]=="ask-posnic/ask" for e in events[:3])
                            and "selection changed" in events[1]["answer"] and events[3]["route"]=="ask-posnic/actions/confirm",
                            "Supplier choice and explicit approval")
                    require(packet["initialStock"]==packet["finalStock"]==dict(units=10,movements=0,deliveries=0)
                            and packet["before"]==packet["pending"]==0 and packet["after"]==1
                            and "37.50" in packet["review"] and "Orchid West" in packet["review"]
                            and packet["saved"]==dict(supplier="Orchid West",status="draft",qty=3,cost=12.5,
                                                       total=3*1250/100,received=0),"Verified supplier order")
                    for key in ("options","changed","review","saved"):
                        require(digest(archive.read(vendor_root+f"Supplier-{width}-{key}.png")) in images,"Supplier screen")
                        scan=read(vendor_root+f"Audit-{width}-supplier-{key}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(x["passed"] for x in scan["inView"]))),"Supplier accessibility")
            verify_supplier_selection()

        section_root = "Retest/dashboard-sections/"
        if 'id="proof137"' in page or any(k.startswith(section_root) for k in names):
            def verify_dashboard_sections():
                rev=archive.read(section_root+"revision.txt").decode()
                log=archive.read(section_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof137"' in page and
                        'data-view="proof137"' in page and log.count("# fail 0\n")==2 and "not ok" not in log and
                        "dashboard rejects an interleaved checkout" in log and
                        "inventory health returns scoped stock rows" in log, "Dashboard checks")
                sections=["daily_sales","category_performance","payment_mix"]
                for width in (320,390,768,1440):
                    packet=read(section_root+f"Sections-{width}.json")
                    report=packet["report"]
                    views=report["presentations"]
                    schema=packet["discovery"]["outputSchema"]["properties"]
                    require(f"restore keyboard focus at {width}\n" in log and
                            schema["components"]["const"]==report["components"]==sections and
                            [v["section"] for v in views]==sections and
                            [v["title"] for v in views]==packet["names"],"Section order and focus")
                    require([r[1:] for r in views[0]["rows"]]==[[85,1],[65,1],[90,1]] and
                            views[0]["stats"][0][1]=="240.00" and
                            views[1]["rows"]==[["Beverages",175,72.92,2],["Groceries",65,27.08,1]] and
                            views[2]["rows"]==[["Card","65.00",27.08],["Cash","175.00",72.92]],
                            "Dashboard totals by day, category and tender")
                    for key in ("index",0,1,2):
                        require(digest(archive.read(section_root+f"Sections-{width}-{key}.png")) in images,"Section screen")
                        scan=read(section_root+f"Audit-{width}-sections-{key}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(x["passed"] for x in scan["inView"]))),"Section accessibility")
            verify_dashboard_sections()

        sort_root = "Retest/catalog-sort/"
        if 'id="proof136"' in page or any(k.startswith(sort_root) for k in names):
            def verify_catalog_sort():
                rev = archive.read(sort_root+"revision.txt").decode()
                log = archive.read(sort_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof136"' in page and
                        'data-view="proof136"' in page and "# pass 9\n" in log and "# pass 8\n" in log and
                        log.count("# fail 0\n")==2 and "not ok" not in log and
                        "column swaps" in log and "high precision amounts" in log and
                        "margin filters reconcile" in log, "Catalog sort tests")
                import csv, io
                for width in (320,390,768,1440):
                    stem=f"Sort-{width}"
                    d=read(sort_root+stem+".json")
                    require(len(d)==2 and f"CSV across pages at {width}\n" in log,"Sort coverage")
                    for report,kind,col in zip(d,["stock","pricing"],[5,6]):
                        require(report["kind"]==kind and report["column"]==col and report["question"] in page and
                                "sort order changed" in report["changed"] and "changed" in report["message"],"Sort scope")
                        rows=report["asc"]
                        require([r[1] for r in rows]==["SORT199","SORT202","SORT200","SORT201"] and
                                report["desc"]==[rows[i] for i in [2,1,0,3]] and report["top"]==rows[2],"Product order")
                        parsed=list(csv.reader(io.StringIO(report["csv"])))
                        require(len(parsed)==5 and [r[1] for r in parsed[1:]]==[r[1] for r in rows],"CSV order")
                        for index,cost in enumerate([2,11,100,None]):
                            expected="—" if kind=="stock" else "-"
                            if cost is not None:
                                cents=cost*200 if kind=="stock" else (cost*400+2)//3-100
                                expected=f"{cents/100:.2f}"
                            require(rows[index][col]==expected and parsed[index+1][col].lstrip("'")==expected,
                                    "Recalculated amount")
                        for stage in ["high","low"]:
                            require(digest(archive.read(sort_root+f"{stem}-{kind}-{stage}.png")) in images,"Sort screen")
                            scan=read(sort_root+f"Audit-{width}-sort-{kind}-{stage}.json")
                            require(scan["passes"] and not scan["violations"] and
                                    (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                     and all(x["passed"] for x in scan["inView"]))),"Sort accessibility")
            verify_catalog_sort()

        reopen_root = "Retest/draft-reopen/"
        if 'id="proof135"' in page or any(k.startswith(reopen_root) for k in names):
            def verify_reopened_drafts():
                rev = archive.read(reopen_root+"revision.txt").decode()
                log = archive.read(reopen_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof135"' in page and
                        'data-view="proof135"' in page and "# pass 19\n" in log and "# pass 23\n" in log and
                        log.count("# fail 0\n")==2 and "not ok" not in log and
                        "checks the quoted amount" in log and "rejects stale approval" in log and
                        "named quotation binds" in log and "stopped worker recovery" in log, "Reopen tests")
                for width in (320,390,768,1440):
                    stem = f"Reopen-{width}"
                    reviews = read(reopen_root+stem+".json")
                    require(f"real history controls at {width}\n" in log and len(reviews)==3,"Reopen width")
                    state = dict(orders=[],stock=[10,10],quotes=0,counts=0)
                    for row,kind in zip(reviews,["sale_draft","stock_count","purchase_order"]):
                        require(row["type"]==kind and row["before"]==state and row["quoteTotal"]==2*50 and
                                row["prompt"] in page and "Tea tin" in row["text"],"Reopen baseline")
                        def luminance(values):
                            require(len(values)==4 and values[3]==255 and
                                    all(type(x) is int and 0<=x<=255 for x in values),"Button channels")
                            channels=[x/255 for x in values[:3]]
                            return sum(k*(x/12.92 if x<=0.04045 else ((x+0.055)/1.055)**2.4)
                                       for k,x in zip([0.2126,0.7152,0.0722],channels))
                        hover=row["hover"]
                        low,high=sorted(luminance(hover[k]) for k in ["foreground","background"])
                        require(hover["hovered"] is True and hover["label"]==row["save"] and
                                (high+0.05)/(low+0.05)>=4.5,"Approval contrast")
                        if kind=="sale_draft":
                            state["quotes"]=1
                            require("100.00" in row["text"],"Quotation total")
                        elif kind=="stock_count":
                            state["counts"]=1
                            require(row["expectedStock"]==[10,10],"Count quantities")
                        else:
                            state["orders"]=[[0,"Tea supplier",2,2*8],[1,"Cup supplier",3,3*4]]
                            require("16.00" in row["text"] and "12.00" in row["text"] and
                                    digest(archive.read(reopen_root+stem+"-second.png")) in images,"Order review")
                        require(row["after"]==state and row["screen"]==f"{stem}-{kind}.png" and
                                digest(archive.read(reopen_root+row["screen"])) in images,"Reopen result")
                        scan = read(reopen_root+f"Audit-{width}-reopen-{kind}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(row["passed"] for row in scan["inView"]))), "Recovery accessibility")
            verify_reopened_drafts()

        history_root = "Retest/workflow-history/"
        if 'id="proof134"' in page or any(k.startswith(history_root) for k in names):
            def verify_workflow_history():
                rev = archive.read(history_root+"revision.txt").decode()
                log = archive.read(history_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof134"' in page and
                        'data-view="proof134"' in page and "# pass 13\n" in log and "# fail 0\n" in log and
                        "not ok" not in log and "changed financial rows" in log and "mismatched line arithmetic" in log and
                        "scopes and pages recent actions" in log and "public Assist operation directory" in log,
                        "Purchase recovery tests")
                for width in (320,390,768,1440):
                    stem = f"History-{width}"
                    d = read(history_root+stem+".json")
                    require(d["width"]==width and f"after reopening at {width}\n" in log and
                            d["question"]=="Buy 2 TEA-REC @ 8 and 3 CUP-REC @ 4","History request")
                    orders = [[0,"Tea supplier",2,2*8],[1,"Cup supplier",3,3*4]]
                    require(len(d["stages"])==3,"Recovery stage count")
                    for row,stage,count in zip(d["stages"],["list","review","verified"],[1,1,2]):
                        require(row["stage"]==stage and row["orders"]==orders[:count] and
                                row["stock"]==[10,10] and
                                row["screen"]==f"{stem}-{stage}.png" and
                                digest(archive.read(history_root+row["screen"])) in images,"Recovery step")
                        scan = read(history_root+f"Audit-{width}-history-{stage}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(row["passed"] for row in scan["inView"]))), "Recovery accessibility")
            verify_workflow_history()

        recovery_root = "Retest/purchase-recovery/"
        if 'id="proof133"' in page or any(k.startswith(recovery_root) for k in names):
            def verify_purchase_recovery():
                rev = archive.read(recovery_root+"revision.txt").decode()
                log = archive.read(recovery_root+"checks.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof133"' in page and
                        'data-view="proof133"' in page and "# pass 52\n" in log and "# fail 0\n" in log and
                        "not ok" not in log and "changed financial rows" in log and "mismatched line arithmetic" in log and
                        "stopped worker recovery cannot certify" in log and "retains a received supplier order" in log,
                        "Purchase recovery tests")
                for width in (320,390,768,1440):
                    stem = f"Recovery-{width}"
                    d = read(recovery_root+stem+".json")
                    require(d["width"]==width and f"both supplier steps at {width}\n" in log and
                            d["question"]=="Buy 2 TEA-REC @ 8 and 3 CUP-REC @ 4" and
                            d["before"]==dict(orders=[],stock=[10,10]) and
                            d["calls"]==[["confirm",400],["status",200],["resume",201],["confirm",200]] and
                            "Cup supplier" in d["remaining"] and "Tea supplier" not in d["remaining"] and
                            "12.00" in d["remaining"] and len(d["links"])==len(set(d["links"]))==2 and
                            all(re.fullmatch("#/purchaseorders/[a-f0-9]{24}",url) for url in d["links"]), "Recovery approval")
                    orders = [[0,"Tea supplier",2,2*8],[1,"Cup supplier",3,3*4]]
                    require(len(d["stages"])==4,"Recovery stage count")
                    for row,stage,count in zip(d["stages"],["ready","partial","review","saved"],[0,1,1,2]):
                        require(row["stage"]==stage and row["count"]==count and row["orders"]==orders[:count] and
                                row["stock"]==[10,10] and not row["overflow"] and
                                row["screen"]==f"{stem}-{stage}.png" and
                                digest(archive.read(recovery_root+row["screen"])) in images,"Recovery step")
                        scan = read(recovery_root+f"Audit-{width}-recovery-{stage}.json")
                        require(scan["passes"] and not scan["violations"] and
                                (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                                 and all(row["passed"] for row in scan["inView"]))), "Recovery accessibility")
            verify_purchase_recovery()

        def verify_budget_editor(budget_root, panel, passed):
            if f'id="{panel}"' not in page and not any(k.startswith(budget_root) for k in names):
                return
            rev = archive.read(budget_root+"revision.txt").decode()
            log = archive.read(budget_root+"checks.tap").decode()
            require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and f'id="{panel}"' in page and
                    f'data-view="{panel}"' in page and f"# pass {passed}\n" in log and "# fail 0\n" in log and
                    "not ok" not in log and "reject stale or excessive quantities" in log, "Budget run")
            if panel=="proof132":
                recovery = read(budget_root+"Recovery.json")
                require("approval on swapped amounts" in log and "currency precision and controls" in log and
                        recovery["before"]==recovery["after"]==dict(orders=0,stock=[0]*5) and
                        recovery["swapped"]==dict(original=[10000,20000],displayed=[20000,10000],total=30000) and
                        recovery["calls"]==[["ask-posnic/actions/draft",201]]*2, "Budget recovery")
                for state in ("Refused","Recovered"):
                    scan = read(budget_root+f"Audit-390-budget-{state.lower()}.json")
                    require(digest(archive.read(budget_root+state+".png")) in images and
                            scan["passes"] and not scan["violations"] and
                            (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                             and all(row["passed"] for row in scan["inView"]))), "Purchase recovery audit")
            for width in (320,390,768,1440):
                stem = f"Plan-{width}"
                d = read(budget_root+stem+".json")
                require(d["width"]==width and f"only approved quantities at {width}\n" in log and
                        len(set(d["products"]))==5 and "INR 300.00 of 350.00" in d["answer"] and
                        d["before"]==d["reviewed"]==dict(orders=0,stock=[0]*5) and
                        d["after"]==dict(orders=2,stock=[0]*5), "Budget state")
                calls = d["calls"]
                expected = [[2,3,0],[1,3,0]]
                require(calls==[dict(route="ask-posnic/actions/draft",status=201,quantities=q) for q in expected]+
                        [dict(route="ask-posnic/actions/confirm",status=200)], "Budget confirmations")
                require(d["actual"]==[[d["products"][index],qty,qty*price,1] for index,price,qty in
                        zip([3,0,1],[20,40,60],calls[1]["quantities"]) if qty] and
                        sum(line[2] for line in d["actual"])==140, "Budget saved amounts")
                stages = ["blocked","edited","review","saved"]
                require(d["screens"]==[stem+"-"+stage+".png" for stage in stages] and
                        all(digest(archive.read(budget_root+f)) in images for f in d["screens"]), "Budget captures")
                for stage in stages:
                    scan = read(budget_root+f"Audit-{width}-budget-{stage}.json")
                    require(scan["passes"] and not scan["violations"] and
                            (not scan["incomplete"] or (scan["incomplete"]==["color-contrast"] and scan["inView"]
                             and all(row["passed"] for row in scan["inView"]))), "Budget accessibility")
        verify_budget_editor("Retest/budget-editor/", "proof130", 10)
        verify_budget_editor("Retest/budget-checks/", "proof132", 9)

        handset_root = "Retest/mobile-delivery/"
        if 'id="proof129"' in page or any(k.startswith(handset_root) for k in names):
            def verify_mobile_deliveries():
                for file in ("mobile.txt","revision.txt"):
                    sha = archive.read(handset_root+file).decode()
                    require(re.fullmatch("[a-f0-9]{40}",sha) and sha in page,"Mobile receiving revision")
                bundles = read(handset_root+"bundles.json")
                require(set(bundles)=={"web","ios","android"} and all(
                    re.fullmatch("[a-f0-9]{64}",b["sha256"]) and b["size"]>0 for b in bundles.values()),
                    "Mobile receiving build records")
                checks = archive.read(handset_root+"mobile.txt.log").decode()
                tap = archive.read(handset_root+"signed.txt").decode()
                require("pass 224\n" in checks and "fail 0\n" in checks and "Attribution check passed" in checks and
                        "# pass 13\n" in tap and "# fail 0\n" in tap and "not ok" not in tap and
                        'data-view="proof129"' in page and 'id="proof129"' in page, "Mobile receiving tests")
                for mode in ("transport","missing","contradictory"):
                    key = handset_root+mode+"/"
                    for width in (320,390,667,768):
                        stem = f"GoodsMobile-{width}"
                        d = read(key+stem+".json")
                        require(d["fault"]==mode and d["width"]==width and not d["errors"] and
                                f"completion at {width} {mode}\n" in tap, "Mobile receiving case")
                        movements = [dict(operator=d["operator"],qty=q) for q in (3.5,6.5)]
                        for i,(stage,state) in enumerate(zip(("before","middle","after"),("Open","Partial","Received"))):
                            qty = sum(m["qty"] for m in movements[:i])
                            require(d[stage]==dict(state=state,total=125,qty=qty,stock=10+qty,movements=movements[:i]),
                                    "Mobile receiving balances")
                        actions = [e for e in d["calls"] if e["pathname"].endswith(("/confirm","/status"))]
                        require([e["pathname"] for e in actions]==["/api/ask-posnic/deliveries/"+r for r in
                                ("confirm","status")]*2 and all(e["status"]==200 for e in d["calls"]) and
                                [e["recorded"] for e in actions]==["Partial","Partial","Received","Received"] and
                                all(actions[n]["verified"] is True for n in (1,3)) and
                                [e["altered"] for e in actions]==[False,False,False,mode!="transport"] and
                                [e["lost"] for e in actions]==[width==667,False,mode=="transport" and width in (390,768),
                                                            mode=="transport" and width==768], "Mobile delivery requests")
                        uncertain = mode!="transport" or width==768
                        require(("Delivery complete" in d["final"])!=uncertain and ("uncertain" in d["final"])==uncertain
                                and "remaining items stay open" in d["partial"] and
                                d["screens"]==[stem+"-"+stage+".png" for stage in ("quantity","review","partial","final")]
                                and all(digest(archive.read(key+f)) in images for f in d["screens"]), "Mobile delivery outcome")
            verify_mobile_deliveries()

        delivery_root = "Retest/delivery-check/"
        if 'id="proof128"' in page or any(k.startswith(delivery_root) for k in names):
            def check_delivery_receipts():
                rev = archive.read(delivery_root+"revision.txt").decode()
                log = archive.read(delivery_root+"checked/web.tap").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof128"' in page and
                        'data-view="proof128"' in page and "# pass 14\n" in log and "# fail 0\n" in log and
                        "not ok" not in log, "Delivery run")
                for mode in ("normal","lost","unverified"):
                    key = delivery_root+mode+"/"
                    for width in (320,390,768,1440):
                        stem = f"GoodsWeb-{width}"
                        d = read(key+stem+".json")
                        missing = mode=="unverified"
                        require(d["mode"]==mode and d["width"]==width and
                                f"omitted SKU at {width} {mode}\n" in log and d["tea"]!=d["milk"] and
                                d["before"]==dict(stock=[10,10],received=[0,0],total=120,status="Open",movements=[]) and
                                d["after"]==dict(stock=[12.125,10],received=[2.125,0],total=120,status="Partial",
                                                 movements=[dict(product=d["tea"],user=d["owner"],qty=2.125)]),
                                "Delivery balances")
                        ev = d["events"]
                        require([e["route"] for e in ev]==["ask-posnic/deliveries/"+r for r in
                                ("review","review","review","confirm","status")] and all(e["status"]==200 for e in ev)
                                and ev[1]["altered"] is True and ev[2]["altered"] is False
                                and ev[1]["lines"]==ev[2]["lines"]==[dict(item_id=d["tea"],qty="2.125")]
                                and ev[3]["lost"] is (mode=="lost") and ev[4].get("verified") is (None if missing else True)
                                and ev[3]["receipt"]==ev[4]["receipt"]=="Partial", "Delivery requests")
                        require(("Partial delivery recorded" in d["result"])!=missing and
                                ("Unable to verify delivery" in d["result"])==missing and
                                "Confirm the quantities" not in d["result"] and "Open Purchases" in d["result"] and
                                d["screens"]==[stem+"-"+stage+".png" for stage in ("entry","review","unverified" if missing else "recorded")]
                                and all(digest(archive.read(key+f)) in images for f in d["screens"]), "Delivery outcome")
            check_delivery_receipts()

        meter_root = "Retest/domain-cost/"
        if 'id="proof127"' in page or any(k.startswith(meter_root) for k in names):
            def check_domain_cost():
                from decimal import Decimal
                rev = archive.read(meter_root+"revision.txt").decode()
                require(re.fullmatch("[a-f0-9]{40}",rev) and rev in page and 'id="proof127"' in page and
                        'data-view="proof127"' in page, "Cost sample revision")
                rates = read(meter_root+"rates.json")
                for run in ("live","sim"):
                    d = read(meter_root+run+".json")
                    live = run=="live"
                    n = 24 if live else 48
                    completed = 24 if live else 40
                    usage,domains = d["usage"],d["breakdown"]
                    require(d["live"]==live and d["peak"]>1 and len(d["observations"])==len(d["requests"])==
                            usage["calls"]==n and d["billed"]["managed_calls"]==n and
                            d["billed"]["total"]=="0.00" and d["provider"]["succeeded"]==completed,
                            "Meter population")
                    for series,dist in (("requests","percentiles"),("observations","providerPercentiles")):
                        times = sorted(x["duration"] for x in d[series])
                        require(d[dist]==[times[(n*q+99)//100-1] for q in (50,95,99)],"Latency nearest rank")
                    require(sum(r["receipt"]=="LOOKUP" and r["intent"]=="recent_sales" for r in d["requests"])==completed
                            and domains["requests"]["Sales"]["answered"]==domains["cost"]["Sales"]["calls"]==completed,
                            "Sales completions")
                    for k,v in (("calls","calls"),("tokens_in","input"),("tokens_out","output"),
                                ("cost_microminor","estimateMicrominor")):
                        require(sum(row[k] for row in domains["cost"].values())==usage[v],"Cost reconciliation")
                    for key in ("input","output"):
                        require(sum(r[key] for r in d["observations"])==usage[key],"Provider usage")
                    if not live:
                        require(domains["cost"]["Unclassified"]["calls"]==
                                domains["requests"]["Unclassified"]["unanswered"]==8,"Empty response cost")
                        continue
                    require(all(json.loads(x["choice"])["toolUse"]["input"]["report"]=="latest"
                                for x in d["observations"]), "Selected report")
                    total = Decimal(0)
                    for key,field in (("input","in"),("output","out")):
                        item=rates[key]
                        require(item["sku"]==d["pricing"][key+"Sku"] and item["unit"]=="1K tokens" and
                                item["effective"]==d["pricing"]["effectiveDate"] and item["version"]==d["pricing"]["version"]
                                and Decimal(item["cost"])*1000==Decimal(str(d["pricing"][field])), "AWS rates")
                        total+=Decimal(item["cost"])*usage[key]/1000
                    require(abs(Decimal(str(d["usd"]))-total)<Decimal("1e-12") and
                            abs(Decimal(str(d["usdPerCompletion"]))*completed-total)<Decimal("1e-12") and
                            f'USD {total:.7f}' in page and f'USD {total/completed:.8f}' in page,"Measured task cost")
                units=read(meter_root+"units.json")
                require(len(units)==29 and all(x["status"]=="passed" for x in units) and
                        any("cost attribution follows" in x["title"] for x in units),"Meter unit coverage")
                for key,n in (("live",1),("sim",1),("api",8)):
                    lines=archive.read(meter_root+key+".tap").decode().splitlines()
                    require({f"# pass {n}","# fail 0","# skipped 0","# cancelled 0"}<=set(lines),"Meter workflows")
            check_domain_cost()
        load_root = "Retest/parallel-calendar/"
        if 'id="proof126"' in page or any(k.startswith(load_root) for k in names):
            def check_parallel_calendar():
                from datetime import datetime, timezone
                revision = archive.read(load_root+"revision.txt").decode()
                require(re.fullmatch("[a-f0-9]{40}",revision) and revision in page and
                        'data-view="proof126"' in page and 'id="proof126"' in page, "Concurrent report revision")
                expected = {}
                end = datetime(2026,4,1,6,30,tzinfo=timezone.utc).timestamp()
                for i in range(100000):
                    n = 999999-i
                    day = datetime.fromtimestamp(end-(i//10)*300+19800,timezone.utc).date().isoformat()
                    if "2026-03-02"<=day<="2026-03-31" and n%20<13:
                        pair = expected.setdefault(day,[0,0])
                        pair[0] += (n%195+5)*2
                        pair[1] += 1
                days = sorted(expected)
                for run in ("before","after","verified"):
                    dataset = read(load_root+run+".json")
                    series = dataset["series"]
                    require(dataset["completed"] and dataset["operators"]==4 and
                            dataset["size"]==dataset["saleCountBefore"]==dataset["saleCountAfter"]==1000000 and
                            series["rows"]==[[d,*expected[d]] for d in days] and series["conversations"]==42 and
                            series["questions"]==["Show a sales calendar from "+days[-k]+" to "+days[-1] for k in (1,7,30)],
                            "Concurrent calendar fixture")
                    waves = series["waves"]
                    require([w["stage"] for w in waves]==["warm"]+["load"]*8+["invalid","restored"],"Report waves")
                    for wave in waves:
                        group = wave["requests"]
                        require(len(wave["database"])==4 and wave["peak"] in range(1,5) and
                                [r["n"] for r in group]==([30,7,30,1] if wave["stage"] in ("invalid","restored") else [30]*4),
                                "Report windows")
                        for request in group:
                            if wave["stage"]=="invalid" and request["n"]==30:
                                require(request["status"]==409 and "receipt" in request["message"] and
                                        "answer" not in request and "amount" not in request, "Invalid receipt handling")
                            else:
                                subset = days[-request["n"]:]
                                require(request["status"]==200 and request["answer"] and
                                        request["amount"]==sum(expected[d][0] for d in subset) and
                                        request["count"]==sum(expected[d][1] for d in subset), "Calendar totals")
                    require(all(w["peak"]==4 for w in waves[1:9]),"Concurrent queries")
                    for key,values in (("http",[r["elapsed"] for w in waves[1:9] for r in w["requests"]]),
                                       ("db",[t for w in waves[1:9] for t in w["database"]])):
                        ordered=sorted(values)
                        require(0<ordered[0]<=ordered[-1]<60000 and
                                f'data-times="{run}-{key}">{ordered[15]:.1f}</td><td>{ordered[30]:.1f}</td><td>{ordered[31]:.1f}</td>' in page,
                                "Concurrent timings")
                require(series["history"]=={"stored":[10,11,10,11],"unanswered":2} and
                        series["plan"]["totalDocsExamined"]==77760 and
                        series["plan"]["index"] in ("license_1_branch_id_1_date_-1","license_1_branch_id_1_date_-1__id_-1"),
                        "Outlet index and saved responses")
                for key,n in (("before",1),("after",1),("verified",1),("api",31)):
                    lines = archive.read(load_root+key+".tap").decode().splitlines()
                    require({f"# pass {n}","# fail 0","# skipped 0","# cancelled 0"}<=set(lines),"Concurrent regression")
            check_parallel_calendar()
        cal_root = "Retest/calendar-load/"
        if 'id="proof125"' in page or any(k.startswith(cal_root) for k in names):
            def check_calendar_load():
                from datetime import datetime, timezone
                rev = archive.read(cal_root+"revision.txt").decode()
                require('data-view="proof125"' in page and 'id="proof125"' in page and
                        re.fullmatch("[a-f0-9]{40}",rev) and rev in page, "Calendar revision")
                for run,size in (("before",100000),("after",100000),("million",1000000)):
                    data = read(cal_root+run+".json")
                    require(data["completed"] and data["size"]==data["saleCountBefore"]==
                            data["saleCountAfter"]==size and data["operators"]==4, "Calendar fixture")
                    totals = {}
                    # Ten receipts per five-minute slot. Compute the prior 30 days
                    # from the synthetic sequence and exclude out-of-scope records.
                    for n in range(size-1,-1,-1):
                        ms = data["now"]-((size-1-n)//10)*300000
                        if ms<data["start"]-30*86400000: break
                        if ms>=data["start"] or n%20>=13: continue
                        day = datetime.fromtimestamp(ms/1000+19800,timezone.utc).date().isoformat()
                        values = totals.setdefault(day,[0,0])
                        values[0] += (n%195+5)*2
                        values[1] += 1
                    c=data["calendar"]
                    require(len(totals)==30 and c["expected"]==[[k,*totals[k]] for k in sorted(totals)]
                            and c["question"]=="Show a sales calendar from "+min(totals)+" to "+max(totals),
                            "Calendar source reconciliation")
                    require([r["width"] for r in c["samples"]]==[w for w in (390,768,1440) for _ in range(8)],
                            "Calendar samples")
                    for r in c["samples"]:
                        amount,bills=totals[r["selected"]]
                        require(r["row"]==[r["selected"],f"{amount:,.2f}",str(bills)] and
                                r["discarded"]==int(run=="before") and r["database"] and
                                all(0<=r[k]<60000 for k in ("api","render","interactive","feedback","table")) and
                                r["heapAfter"]>0 and r["heapBefore"]>0, "Calendar drill down")
                        if run!="before":
                            require(r["headline"]==format(sum(x[0] for x in totals.values()),",.2f"), "Sales KPI")
                    for field in ("api","render","interactive","feedback","table"):
                        seq=sorted(r[field] for r in c["samples"])
                        require(re.search(f'data-sample="{run}-{field}">[^<]+</td><td>{seq[11]:.1f}</td><td>{seq[22]:.1f}</td><td>{seq[23]:.1f}</td>'.replace(".", r"\."), page),
                                "Calendar distribution")
                for w in (390,768,1440):
                    for state in ("overview","calendar","table"):
                        require(digest(archive.read(cal_root+str(w)+"-"+state+".png")) in images, "Calendar capture")
                for label,count in (("ui",40),("before",1),("after",1),("million",1)):
                    log = archive.read(cal_root+label+".tap").decode().splitlines()
                    require({f"# pass {count}","# fail 0","# skipped 0","# cancelled 0"} <= set(log),"Calendar tests")
            check_calendar_load()
        series_root = "Retest/series-contracts/"
        if 'id="proof124"' in page or any(k.startswith(series_root) for k in names):
            series_revision = archive.read(series_root+"revision.txt").decode()
            require('data-view="proof124"' in page and 'id="proof124"' in page and
                    re.fullmatch("[a-f0-9]{40}", series_revision) and series_revision in page,
                    "Sales report revision")
            series_reports = read(series_root+"reports.json")
            require(len(series_reports) == 3 and {r["intent"] for r in series_reports} ==
                    {"daily_sales","hourly_sales","weekday_sales"}, "Sales report coverage")
            for report in series_reports:
                fields = report["outputSchema"]["properties"]["presentation"]["properties"]
                require((fields["timeAxis"]["const"],fields["rows"]["maxItems"]) ==
                        {"daily_sales":("day",367),"hourly_sales":("hour",24),"weekday_sales":("weekday",7)}[report["intent"]]
                        and {"Table","Metrics","Chart"} <= set(report["components"]), "Sales report discovery")
            series_log = archive.read(series_root+"api.tap").decode().splitlines()
            require({"# pass 13","# fail 0","# skipped 0","# cancelled 0",
                     "ok 2 - sales series refuse inconsistent totals before saving the answer, including combined reports"}
                    <= set(series_log) and len([line for line in series_log if line.startswith("ok ")]) == 13,
                    "Sales report regression")
        avg_root = "Retest/average-bills/"
        if 'id="proof123"' in page or any(k.startswith(avg_root) for k in names):
            def check_average_bills():
                from decimal import Decimal, ROUND_HALF_UP
                require('data-view="proof123"' in page and 'id="proof123"' in page and
                        re.fullmatch("[a-f0-9]{40}", archive.read(avg_root+"revision.txt").decode()), "Bill trend identity")
                def rounded(amount, count, digits):
                    return str((Decimal(str(amount))/count).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))

                widths = [320, 390, 768, 1440]
                cases = read(avg_root+"verified.json")
                require([r["width"] for r in cases] == widths, "Bill trend viewport coverage")
                for case in cases:
                    source = case["input"]
                    require(source == [[105,120.01],[99.99],[60,80,90]] and case["status"] == 200 and
                            case["intent"] == "daily_sales" and case["question"] == "Show daily sales last month",
                            "Bill trend API fixture")
                    totals = [sum(Decimal(str(v)) for v in row) for row in source]
                    count = sum(map(len,source))
                    require(case["rows"] == [[day,float(total),len(row)] for day,total,row in zip(case["days"],totals,source)]
                            and case["selected"] == [case["days"][0],str(totals[0]),"2"]
                            and case["stats"][2] == ["Average bill",rounded(sum(totals),count,2)]
                            and case["target"]["visible"] and case["target"]["hit"] == "BUTTON", "Bill trend drill down")
                    for state in ("daily","source"):
                        require(digest(archive.read(avg_root+str(case["width"])+"-"+state+".png")) in images,
                                "Bill trend screenshots")
                series = read(avg_root+"averages.json")
                require([(r["width"],r["intent"]) for r in series] ==
                        [(w,axis) for w in widths for axis in ("daily_sales","hourly_sales")], "Bill trend axes")
                for case in series:
                    src = case["source"]
                    digits = dict(zip(widths,[0,2,3,4]))[case["width"]]
                    total = sum(Decimal(str(r["amount"])) for r in src)
                    require(len(src) == 3 and [r["transactions"] for r in src] == [2,1,3] and
                            case["headline"] == rounded(total,6,digits) and case["selected"] == src[0]["label"] and
                            case["samples"] == [r["label"]+" · "+rounded(r["amount"],r["transactions"],digits) for r in src],
                            "Bill trend minor-unit arithmetic")
                for key, count in (("api",2),("ui",40)):
                    log = archive.read(avg_root+key+".tap").decode().splitlines()
                    require({"# fail 0","# cancelled 0","# skipped 0",f"# pass {count}"} <= set(log),
                            "Bill trend regression suite")
            check_average_bills()

        for name, start, stop, step in (("Cash previews", 0, 100, 2), ("Receipts", 1, 100, 2), ("Combined", 0, 100, 1)):
            row = f"<tr><td>{name}</td>"
            for records in (attempts, replay):
                subset = records[start:stop:step]
                row += f'<td>{sum(a["ok"] for a in subset)}/{len(subset)}</td>'
            require(row + "</tr>" in page, "Trial score")
        require(b"154 passed, 154 total" in archive.read(SEALED + "unit.txt"), "Routing regressions")
        altered = copy.deepcopy(attempts)
        altered[0]["ok"] = not altered[0]["ok"]
        reject("Trial outcome", lambda: verify_sealed_trial(trial, seal, altered))
        require(workflow_rows(archive.read(SEALED + "workflow.tap").decode()) ==
                workflow_rows(archive.read(PRICING_PAGES + "workflow.tap").decode()), "Trial regression suite")
        require('id="proof98"' in page and page.count("<h3>Trial ") == 100 and
                archive.read(SEALED + "revision.txt").decode() in page, "Trial dashboard")
    if any(k.startswith(PRICING_PAGES) for k in names) or 'id="proof97"' in page:
        def price_file(file):
            return archive.read(PRICING_PAGES + file)

        pricing = read(PRICING_PAGES + "margins.json")
        verify_pricing_pages(pricing, price_file, images)
        require(re.fullmatch("[a-f0-9]{40}", price_file("revision.txt").decode()) and
                {"  expected: 0", "  actual: 1"} <= set(price_file("before.txt").decode().splitlines()),
                "Pricing baseline")
        for suite, count in (("contract", 3), ("presentation", 36), ("full", 676), ("price", 2), ("valuation", 7)):
            require({f"# pass {count}", "# fail 0", "# skipped 0"} <=
                    set(price_file(suite + ".txt").decode().splitlines()), "Price regression checks")
        require(workflow_rows(price_file("workflow.tap").decode()) ==
                workflow_rows(archive.read(VALUATION_PAGES + "workflow.tap").decode()), "Price workflow baseline")
        mixed = read(PRICING_PAGES + "prices.json")
        require(mixed["before"] == mixed["after"] and mixed["follow"]["bps"] == 3000 and
                [r[7] for r in mixed["result"]["presentation"]["rows"]] ==
                ["Review increase", "Review increase", "Above MRP", "Review tax basis", "Variable price", "Check cost"]
                and len(mixed["screens"]) == 16, "Price constraints")
        for shot in mixed["screens"]:
            require(not shot["layout"]["violations"] and shot["layout"]["overflow"] <= 1 and
                    digest(price_file(shot["image"])) in images, "Pricing accessibility")
        altered = copy.deepcopy(pricing)
        altered["runs"][0]["csv"] = altered["runs"][0]["full"]
        reject("Pricing CSV", lambda: verify_pricing_pages(altered, price_file, images))
        altered = copy.deepcopy(pricing)
        altered["after"][0]["selling_price"] += 1
        reject("Pricing scope", lambda: verify_pricing_pages(altered, price_file, images))
    if any(k.startswith(VALUATION_PAGES) for k in names) or 'id="proof96"' in page:
        def stock_file(file):
            return archive.read(VALUATION_PAGES + file)
        published = read(VALUATION_PAGES + "stock-contract.json")
        published_view = published["outputSchema"]["properties"]["presentation"]["then"]["properties"]
        require(published["id"] == "report.stockValuation" and published["operations"] == ["read"] and
                published["permissions"] == ["catalogCostReportAllowed"] and
                {"Metrics", "Table", "Chart"} <= set(published["components"]) and
                {"Download filtered CSV", "Download full CSV"} <= set(published["userActions"]) and
                published_view["itemIds"]["uniqueItems"] is True and
                published_view["valuation"]["properties"]["digits"] == dict(type="integer", minimum=0, maximum=4),
                "Stock capability")
        for suite, count in (("contract", 2), ("ui", 35), ("final", 676)):
            results = stock_file(suite + ".txt").decode().splitlines()
            require({f"# pass {count}", "# fail 0", "# skipped 0"} <= set(results), "Stock regression checks")
        require(workflow_rows(stock_file("workflow.tap").decode()) ==
                workflow_rows(archive.read(PAYER_METER + "workflow.tap").decode()) and
                {"  expected: 'stale'", "  actual: 'complete'"} <= set(stock_file("before.txt").decode().splitlines()),
                "Stock baseline")

        require(re.fullmatch("[0-9a-f]{40}", stock_file("revision.txt").decode()) and
                {"# pass 7", "# fail 0", "# skipped 0"} <= set(stock_file("valuation.txt").decode().splitlines())
                and "stock valuation enforces amount precision" in stock_file("contract.txt").decode(),
                "Stock validation checks")
        for width in (320, 390, 768, 1440):
            stock_run = read(VALUATION_PAGES + f"Val-{width}.json")
            verify_valuation_pages(stock_run, width, stock_file, images)
            if width == 390:
                from html import escape
                ledger = "".join("<tr>" + "".join("<td>" + escape(row[i]) + "</td>" for i in (1, 0, 3, 4, 5, 6))
                                 + "</tr>" for batch in stock_run["pages"] for row in batch["rows"])
                require(page.count('id="reviewStock96"') == 1 and '<tbody>' + ledger + '</tbody>' in page,
                        "Valuation product ledger")
        altered = copy.deepcopy(stock_run)
        altered["pages"][1]["rows"][0][5] = "900.00"
        reject("Valuation fingerprint", lambda: verify_valuation_pages(altered, width, stock_file, images))
        altered = copy.deepcopy(stock_run)
        altered["docs"][200]["available_quantity"] = 3
        reject("Stock value arithmetic", lambda: verify_valuation_pages(altered, width, stock_file, images))
        reject("Valuation rejection", lambda: verify_valuation_pages(dict(stock_run, downloads=[]), width, stock_file, images))
    if any(k.startswith(PAYER_METER) for k in names) or 'id="proof95"' in page:
        mixed = read(PAYER_METER + "mixed.json")
        browser = read(PAYER_METER + "browser.json")
        meter_raw = lambda k: archive.read(PAYER_METER + k)
        verify_meter(mixed, browser, meter_raw, images)
        reject("Shop cap reconciliation", lambda: verify_meter(dict(mixed, admitted=2), browser, meter_raw, images))
        for mode in ("live", "empty"):
            run = read(PAYER_METER + mode + ".json")
            verify_meter_load(run, mode == "live")
            reject("Provider estimate", lambda: verify_meter_load(dict(run, usd=0), mode == "live"))
    if any(k.startswith(SCHEDULE_ACTIVITY) for k in names) or 'id="proof94"' in page:
        timeline = read(SCHEDULE_ACTIVITY + "activity.json")
        filters = read(SCHEDULE_ACTIVITY + "filters.json")

        def verify_timeline(record, queries):
            schedule_activity(record, queries, lambda k: archive.read(SCHEDULE_ACTIVITY + k), images)

        verify_timeline(timeline, filters)
        reject("Schedule lifecycle", lambda: verify_timeline(dict(timeline, senderCalls=2), filters))
        reject("Schedule filters", lambda: verify_timeline(timeline, filters[:-1]))
        reject("Schedule field selection", lambda: verify_timeline(dict(timeline, destination="x"), filters))
        altered = copy.deepcopy(timeline)
        altered["captures"][0]["reports"][1]["rows"][0][2] = "Sent to provider"
        reject("Schedule rendering", lambda: verify_timeline(altered, filters))
    if any(k.startswith(UI_REPORTS) for k in names) or 'id="proof93"' in page:
        single = read(UI_REPORTS + "single.json")

        def check_ui(values):
            report_components(values, read(UI_REPORTS + "groups.json"), read(UI_REPORTS + "guard.json"),
                              read(OUTLET_REGISTRY + "contracts.json"), lambda k: archive.read(UI_REPORTS + k), images)

        check_ui(single)
        for reason, mutate in [
                ("UI registration coverage", lambda r: r["records"].pop()),
                ("UI malformed inputs", lambda r: r["invalid"].pop()),
                ("UI report recovery", lambda r: r["runs"][1]["history"].update(leak=True)),
                ("UI report recovery", lambda r: r["runs"][0]["failed"].update(actions=1))]:
            changed = copy.deepcopy(single)
            mutate(changed)
            reject(reason, lambda: check_ui(changed))
    if any(k.startswith(COUNT_CONTEXT) for k in names) or 'id="proof92"' in page:
        record = read(COUNT_CONTEXT + "context.json")

        def verify_count(values):
            count_context(values, lambda name: archive.read(COUNT_CONTEXT + name), images)

        verify_count(record)
        reject("Count access", lambda: verify_count(dict(record, denied=200)))
        changed = copy.deepcopy(record)
        changed["steps"][2]["filter"]["kind"] = "all"
        reject("Count refinement", lambda: verify_count(changed))
        changed = copy.deepcopy(record)
        changed["browserRuns"][0]["captures"][1]["rows"] = []
        reject("Count rendering", lambda: verify_count(changed))
    if any(k.startswith(OUTLET_REGISTRY) for k in names) or 'id="proof91"' in page:
        suite = [read(OUTLET_REGISTRY + f + ".json") for f in
                 ("contracts", "matrix", "extension", "profiles", "counts")]
        def verify_registry(values):
            outlet_registry(values, lambda name: archive.read(OUTLET_REGISTRY + name), images)
        verify_registry(suite)
        for reason, mutate in [
            ("Operating contract", lambda s: s[0]["reports"][0].pop("permissions")),
            ("Gate omission", lambda s: s[1]["operations"][0]["omitted"][0].update(offered=True)),
            ("Discovery profiles", lambda s: s[3][-1]["actions"].append(s[0]["actions"][0])),
            ("Count calculation", lambda s: s[4]["results"][0]["presentation"]["rows"][0].pop()),
            ("Count interface", lambda s: s[4]["browserRuns"][1].update(filtered=[])),
        ]:
            changed = copy.deepcopy(suite)
            mutate(changed)
            reject(reason, lambda: verify_registry(changed))
    prefix = "Retest/composed-reports/"
    if any(k.startswith(prefix) for k in names) or 'id="proof90"' in page:
        suite = [read(prefix + f + ".json") for f in ("groups", "guard", "contracts")]
        def verify_composition(values):
            composed_reports(*values, lambda name: archive.read(prefix + name), images)
        verify_composition(suite)
        for reason, mutate in [
            ("Comparison refusal", lambda s: s[1]["attempts"][0].update(after=2)),
            ("Composition refusal", lambda s: s[0]["runs"][0]["history"].update(forms=1)),
            ("Split review request", lambda s: s[0]["runs"][1]["payments"][2].update(enabled=True)),
            ("Composition controls", lambda s: s[0]["runs"][2].update(metrics=["3"])),
        ]:
            changed = copy.deepcopy(suite)
            mutate(changed)
            reject(reason, lambda: verify_composition(changed))
    prefix = "Retest/approval-readback/"
    if any(k.startswith(prefix) for k in names) or 'id="proof89"' in page:
        recovery = read(prefix + "readback.json")
        def recovery_image(name):
            return archive.read(prefix + name)
        approval_readback(recovery, recovery_image)
        changed = copy.deepcopy(recovery)
        changed[0]["methods"].insert(1, "POST")
        reject("Recovery replay", lambda: approval_readback(changed, recovery_image))
        changed = copy.deepcopy(recovery)
        changed[2]["after"]["stock"] -= 2
        reject("Recovery effects", lambda: approval_readback(changed, recovery_image))
    prefix = "Retest/supplier-returns/"
    if any(k.startswith(prefix) for k in names) or 'id="proof88"' in page:
        supplier = read(prefix + "supplier.json")
        def supplier_image(name):
            return archive.read(prefix + name)
        supplier_returns(supplier, supplier_image)
        changed = copy.deepcopy(supplier)
        changed[0]["reported"] = 6.66
        reject("Supplier credit", lambda: supplier_returns(changed, supplier_image))
        changed = copy.deepcopy(supplier)
        changed[1]["after"]["returns"] = 2
        reject("Supplier stock and balance", lambda: supplier_returns(changed, supplier_image))
    prefix = "Retest/receipt-dispatch/"
    if any(k.startswith(prefix) for k in names) or 'id="proof87"' in page:
        dispatch = read(prefix + "dispatch.json")
        def receipt_image(name):
            return archive.read(prefix + name)
        receipt_dispatch(dispatch, receipt_image)
        changed = copy.deepcopy(dispatch)
        changed[0]["targets"].append("Counter")
        reject("Duplicate dispatch", lambda: receipt_dispatch(changed, receipt_image))
        changed = copy.deepcopy(dispatch)
        changed[1]["states"][0]["jobs"] = changed[1]["states"][1]["jobs"]
        reject("Printer requests", lambda: receipt_dispatch(changed, receipt_image))
    prefix = "Retest/setting-recovery/"
    if any(k.startswith(prefix) for k in names) or 'id="proof86"' in page:
        recovery = read(prefix + "recovery.json")
        def capture(name):
            return archive.read(prefix + name)
        recovery_cards(recovery, capture)
        changed = copy.deepcopy(recovery)
        changed[0]["methods"].append("PATCH")
        reject("Repeated setting change", lambda: recovery_cards(changed, capture))
        changed = copy.deepcopy(recovery)
        changed[1]["states"][1]["buttons"][0]["visible"] = False
        reject("Recovery controls", lambda: recovery_cards(changed, capture))
    prefix = "Retest/route-contracts/"
    if any(k.startswith(prefix) for k in names) or 'id="proof85"' in page:
        routes = read(prefix + "routes.json")
        route_contracts(routes)
        changed = copy.deepcopy(routes)
        changed["results"][0]["anonymous"] = 200
        reject("Route status", lambda: route_contracts(changed))
        changed = copy.deepcopy(routes)
        changed["readbacks"][1]["otherOutlet"] = 200
        reject("Sale edit parity", lambda: route_contracts(changed))
        changed = copy.deepcopy(routes)
        changed["results"][1]["operationId"] = changed["results"][0]["operationId"]
        reject("Route identity", lambda: route_contracts(changed))
    prefix = "Retest/settings-readback/"
    if any(k.startswith(prefix) for k in names) or 'id="proof84"' in page:
        records = read(prefix + "readback.json")
        screens = read(prefix + "responses.json")
        def setting_file(name):
            return archive.read(prefix + name)
        settings_readback(records, screens, setting_file, images)
        changed = copy.deepcopy(records)
        changed[0]["status"] = 200
        reject("Setting readback", lambda: settings_readback(changed, screens, setting_file, images))
        changed = copy.deepcopy(screens)
        changed[1]["result"] = "Setting saved."
        reject("Setting response", lambda: settings_readback(records, changed, setting_file, images))
    prefix = "Retest/setting-approval/"
    if any(k.startswith(prefix) for k in names) or 'id="proof83"' in page:
        for remember in (False, True):
            record = read(prefix + f"settings-{str(remember).lower()}.json")
            setting_authority(record, remember)
        changed = copy.deepcopy(record)
        changed["parallel"][1] = 200
        reject("Settings replay", lambda: setting_authority(changed, True))
        changed = copy.deepcopy(record)
        changed["checks"][2]["after"] = "Changed"
        reject("Settings authorization", lambda: setting_authority(changed, True))
        screens = read(prefix + "screens.json")
        def setting_asset(name):
            return archive.read(prefix + name)
        setting_screens(screens, setting_asset, images)
        changed = copy.deepcopy(screens)
        changed[0]["steps"][0]["actual"] = "ta"
        reject("Settings readback", lambda: setting_screens(changed, setting_asset, images))
    prefix = "Retest/feature-approval/"
    if any(k.startswith(prefix) for k in names) or 'id="proof82"' in page:
        for remember in (False, True):
            record = read(prefix + f"activation-{str(remember).lower()}.json")
            feature_authority(record, remember)
        changed = copy.deepcopy(record)
        changed["parallel"][1] = 200
        reject("Feature replay", lambda: feature_authority(changed, True))
        changed = copy.deepcopy(record)
        changed["checks"][7]["after"]["restaurant"] = True
        reject("Feature authorization", lambda: feature_authority(changed, True))
        screens = read(prefix + "screens.json")
        def feature_asset(name):
            return archive.read(prefix + name)
        feature_screens(screens, feature_asset, images)
        changed = copy.deepcopy(screens)
        changed[0]["steps"][0]["applied"] = ["enable"]
        reject("Feature stale response", lambda: feature_screens(changed, feature_asset, images))
    prefix = "Retest/theme-contrast/"
    if any(k.startswith(prefix) for k in names) or 'id="proof81"' in page:
        for stage in ("before", "after"):
            state = read(prefix + stage + ".json")
            theme_checks(state, stage == "before")
            for run in state["runs"]:
                for file in run["captures"]:
                    require(hashlib.sha256(archive.read(prefix + stage + "/" + file)).hexdigest() in images,
                            "Theme screenshot")
        altered = copy.deepcopy(state)
        altered["runs"][0]["audits"][0]["controls"][0]["ratio"] = 21
        reject("Theme ratio", lambda: theme_checks(altered))
        altered = copy.deepcopy(state)
        altered["runs"][0]["audits"][0]["contrast"].pop()
        reject("Theme targets", lambda: theme_checks(altered))
    prefix = "Retest/grouped-components/"
    if any(k.startswith(prefix) for k in names) or 'id="proof80"' in page:
        groups = read(prefix + "groups.json")
        def group_file(name):
            return archive.read(prefix + name)
        grouped_components(groups, group_file, images)
        for reason, mutate in [
            ("Grouped invalid state", lambda r: r["rejections"][0].update(forms=1)),
            ("Grouped tender controls", lambda r: r["payments"][0].update(enabled=True)),
            ("Grouped history", lambda r: r["history"].update(leaked=True)),
            ("Grouped data controls", lambda r: r["last"].pop()),
            ("Transcript keyboard", lambda r: r["keyboard"].update(scroll=0)),
            ("Grouped accessibility", lambda r: r["audits"][0].update(violations=["focus"])),
        ]:
            altered = copy.deepcopy(groups)
            mutate(altered["runs"][0])
            reject(reason, lambda: grouped_components(altered, group_file, images))
    prefix = "Retest/product-pages/"
    if any(k.startswith(prefix) for k in names) or 'id="proof79"' in page:
        rows = read(prefix + "pages.json")
        def picker_file(name):
            return archive.read(prefix + name)
        product_page_checks(rows, picker_file, images)
        catalog_scale_checks(read(prefix + "current.json"))
        altered = copy.deepcopy(rows)
        altered[0]["sku"] = "ZA-17"
        reject("Picker selected line", lambda: product_page_checks(altered, picker_file, images))
        altered = copy.deepcopy(rows)
        altered[1]["steps"][1]["items"][0] = "ZA-7"
        reject("Picker page order", lambda: product_page_checks(altered, picker_file, images))
    prefix = "Retest/picker-scale/"
    if any(k.startswith(prefix) for k in names):
        old, current = (read(prefix + k + ".json") for k in ("old", "current"))
        require(old["baseline"] and not current["baseline"], "Mismatched catalog runs")
        for record in (old, current):
            catalog_scale_checks(record)
        altered = copy.deepcopy(current)
        altered["stages"][-1]["searches"][0]["runs"][1]["p95"] = 0
        reject("Picker percentile", lambda: catalog_scale_checks(altered))
        altered = copy.deepcopy(current)
        altered["stages"][-1]["searches"][0]["warm"]["rank"] = 0
        reject("Inexact picker result", lambda: catalog_scale_checks(altered))
    prefix = "Retest/report-guard/"
    if any(k.startswith(prefix) for k in names):
        guard = read(prefix + "checks.json")
        report_guard_checks(guard, archive.read)
        altered = copy.deepcopy(guard)
        altered["attempts"][0]["after"] += 1
        reject("Stored invalid report", lambda: report_guard_checks(altered, archive.read))
        altered = copy.deepcopy(guard)
        altered["attempts"][1]["reply"]["data"] = {"answer": "Unverified totals"}
        reject("Exposed invalid report", lambda: report_guard_checks(altered, archive.read))
    prefix = "Retest/receipt-validation/"
    if any(k.startswith(prefix) for k in names):
        before, after = (read(prefix + k + ".json") for k in ("expandedBefore", "expanded"))
        employee_receipts(before, after)
        altered = copy.deepcopy(after)
        altered["checks"][1]["status"] = 200
        reject("Unverified employee total", lambda: employee_receipts(before, altered))
        altered = copy.deepcopy(after)
        altered["valid"][0]["sales_total"] = "11.01"
        reject("Receipt calculation", lambda: employee_receipts(before, altered))
    changed = copy.deepcopy(scores)
    changed[0]["criteria"][0]["criterion"] += " (modified)"
    reject("Altered rubric", lambda: reconcile(changed, rubric, names, tests))
    reject("Unconfirmed test", lambda: reconcile(scores, rubric, names, collections.Counter()))
    reject("Missing evidence", lambda: reconcile(scores, rubric, names - {"Test-summary.tap"}, tests))
    for reason, patch in [
        ("Session turnover", lambda x: x["fresh"]["presentation"]["rows"][0].__setitem__(3, "INR 375.00")),
        ("Restricted payload", lambda x: x["limited"][0].update(presentation=x["result"]["presentation"])),
        ("Sales changed", lambda x: x["after"].pop()),
        ("Session boundary", lambda x: x["fresh"]["scope"].update({"from": x["before"][0]["date"]})),
    ]:
        altered = copy.deepcopy(case)
        patch(altered)
        reject(reason, lambda: history(altered))
    return dict(baseFiles=len(base), additionalFiles=len(extra), points=points,
                creditedCriteria=credited, creditedArtifacts=sources, distinctLinks=len(links),
                embeddedCaptures=len(shots), indexedRequirements=len(requirements),
                rejectedControls=rejected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--sha256", help="Trusted SHA-256 of the complete ZIP")
    args = parser.parse_args()
    if args.sha256:
        checksum = hashlib.sha256()
        with args.archive.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                checksum.update(block)
        require(checksum.hexdigest() == args.sha256.lower(), "Archive digest mismatch")
    with zipfile.ZipFile(args.archive) as bundle:
        print(json.dumps(verify(bundle), indent=2))
