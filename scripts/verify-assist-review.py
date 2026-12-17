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

    if update in names:
        def altered_chart(key):
            data = read(key)
            if key.endswith("Scale-320.json"):
                data["scale"][1][1] = "100%"
            return data
        reject("Signed scale", lambda: chart_matrix(altered_chart, archive.read))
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
