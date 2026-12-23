"""Cold-start proof for the isolated Android purchase fixture. Run after restored."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import time

PACKAGE = "com.posnic.mobile"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    parser.add_argument("--port", type=int, default=5037)
    parser.add_argument("--test-avd", required=True)
    args = parser.parse_args()
    root = args.evidence.resolve(strict=True)

    def shell(*command):
        result = subprocess.run(
            [args.adb, "-P", str(args.port), "-s", args.serial, "shell", *command],
            text=True, capture_output=True, timeout=45, check=False,
        )
        if result.returncode and not (
            command == ("pidof", PACKAGE) and result.returncode == 1 and not result.stderr
        ):
            raise RuntimeError("Android command failed: " + command[0])
        return result.stdout.strip()

    if not args.test_avd or shell("getprop", "ro.boot.qemu.avd_name") != args.test_avd:
        raise RuntimeError("Use only the named disposable test emulator")
    if shell("getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("Expected an emulator")
    ready = json.loads((root / "ready.json").read_text(encoding="utf-8"))
    if not re.fullmatch(r"http://127[.]0[.]0[.]1:[0-9]+", ready["url"]):
        raise RuntimeError("Expected the loopback purchase fixture")
    if not (root / "restored").exists() or any(
        (root / name).exists() for name in ("process.json", "finish", "abort", "dismissed")
    ):
        raise RuntimeError("Expected a fresh interrupted purchase")
    trace = root / "trace.jsonl"
    baseline = trace.stat().st_size
    old = int(shell("pidof", PACKAGE))
    shell("am", "force-stop", PACKAGE)
    if shell("pidof", PACKAGE):
        raise RuntimeError("App is still running")
    launch = shell("am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
    if not re.search(r"(?m)^LaunchState: COLD\s*$", launch):
        raise RuntimeError("Cold launch was not confirmed")
    new = int(shell("pidof", PACKAGE))
    if new == old:
        raise RuntimeError("Android reused the previous process ID")
    record = dict(oldPid=old, newPid=new, stopped=True, launchState="COLD")
    with (root / "process.json").open("x", encoding="utf-8") as output:
        json.dump(record, output)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        lines = trace.read_bytes()[baseline:].splitlines(keepends=True)
        events = [json.loads(line) for line in lines if line.endswith(b"\n")]
        if any(e["route"] == "/mobile/v1/bootstrap" and e["status"] == 200 for e in events):
            (root / "relaunched").touch(exist_ok=False)
            break
        time.sleep(0.25)
    else:
        raise RuntimeError("No successful bootstrap after launch")
    for _ in range(80):
        if (root / "restartChecked").exists():
            print(json.dumps(record))
            return
        time.sleep(0.25)
    raise RuntimeError("Fixture did not verify unchanged records")


if __name__ == "__main__":
    main()
