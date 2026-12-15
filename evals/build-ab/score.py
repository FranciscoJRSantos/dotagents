#!/usr/bin/env python3
"""Score the build A/B: hidden-test pass rate per arm.

Usage: score.py [--json]

For each workdir under evals/.runs/build-ab/, copy the task's hidden tests in and run
them. A run passes when every hidden test passes. "No worse" is the bar: the cheaper
arm must not pass fewer tasks than the other.
"""

import json
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNS = HERE.parent / ".runs" / "build-ab"
NAME = re.compile(r"^(?P<task>T\d+-[a-z]+)-(?P<arm>.+)-(?P<run>\d+)$")


def hidden_pass(workdir: Path, task: str) -> bool:
    """True when at least one hidden test ran with nothing skipped, failed or errored.

    --noconftest and -o addopts= ignore any conftest.py or addopts an arm wrote into
    its workdir, and the JUnit report distinguishes "all skipped" from "passed".
    """
    target = workdir / "_hidden"
    shutil.rmtree(target, ignore_errors=True)
    shutil.copytree(HERE / "tasks" / task / "hidden", target)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "junit.xml"
            result = subprocess.run(
                [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--noconftest",
                 "-o", "addopts=", f"--junitxml={report}", "_hidden"],
                cwd=workdir, capture_output=True,
            )
            if result.returncode != 0 or not report.is_file():
                return False
            root = ET.parse(report).getroot()
            suites = [root] if root.tag == "testsuite" else list(root.iter("testsuite"))
            tests = sum(int(s.get("tests", 0)) for s in suites)
            bad = sum(int(s.get(k, 0)) for s in suites for k in ("failures", "errors", "skipped"))
            return tests > 0 and bad == 0
    finally:
        shutil.rmtree(target, ignore_errors=True)


def score(runs: Path = RUNS) -> dict:
    per_arm = defaultdict(lambda: {"runs": 0, "passed": 0})
    for work in sorted(p for p in runs.iterdir() if p.is_dir()) if runs.is_dir() else []:
        m = NAME.match(work.name)
        if not m:
            continue
        arm = per_arm[m["arm"]]
        arm["runs"] += 1
        arm["passed"] += hidden_pass(work, m["task"])
    return dict(per_arm)


def main(argv):
    result = score()
    if "--json" in argv:
        print(json.dumps(result, indent=2))
        return
    for arm, r in result.items():
        print(f"{arm}\t{r['passed']}/{r['runs']} runs pass every hidden test")


if __name__ == "__main__":
    main(sys.argv[1:])
