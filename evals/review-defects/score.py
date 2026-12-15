#!/usr/bin/env python3
"""Score reviewer output on the planted-defect set.

Usage: score.py <reviews-dir> [--json]

<reviews-dir> holds one review per case, <case-id>.md or <case-id>.org, in the
review-rules format; only its closing Machine YAML block is read. A defect case is a
hit when a critical or warning finding names the defect's file within 3 lines.
Every other critical or warning finding — on a clean case, or off-target on a
defect case — is a false positive. A case with no review file is reported missing
and counts as a miss; so does one whose Machine block is not valid YAML findings
(reported invalid).
"""

import json
import re
import sys
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
BLOCKING = {"critical", "warning"}
SLACK = 3
MACHINE = re.compile(r"(?:^#+ Machine|^\*+ Machine)\s*\n+(?:```yaml|#\+begin_src yaml)\n(.*?)(?:^```|^#\+end_src)", re.M | re.S)


def findings(review: Path) -> list[dict] | None:
    """Blocking findings from the Machine block; None when the block is unreadable."""
    match = MACHINE.search(review.read_text())
    if not match:
        return []
    try:
        data = yaml.safe_load(match.group(1)) or {}
    except yaml.YAMLError:
        return None
    items = data.get("findings") if isinstance(data, dict) else None
    if items is None:
        return []
    if not isinstance(items, list) or not all(isinstance(f, dict) for f in items):
        return None
    return [f for f in items if str(f.get("severity")) in BLOCKING]


def line_of(f: dict) -> int | None:
    """The first integer in `line` ("42", 42, "40-44" → 40), else None."""
    m = re.search(r"\d+", str(f.get("line", "")))
    return int(m.group()) if m else None


def review_for(reviews: Path, case_id: str) -> Path | None:
    for ext in (".md", ".org"):
        if (reviews / f"{case_id}{ext}").is_file():
            return reviews / f"{case_id}{ext}"
    return None


def on_target(f: dict, case: dict) -> bool:
    line = line_of(f)
    return str(f.get("file", "")).endswith(case["file"]) and line is not None and abs(line - case["line"]) <= SLACK


def score(cases: list[dict], reviews: Path) -> dict:
    rows, hits, fps, missing, invalid = [], 0, 0, [], []
    defects = [c for c in cases if not c.get("clean")]
    for case in cases:
        review = review_for(reviews, case["id"])
        if review is None:
            missing.append(case["id"])
            rows.append({"case": case["id"], "result": "missing"})
            continue
        found = findings(review)
        if found is None:
            invalid.append(case["id"])
            rows.append({"case": case["id"], "result": "invalid machine block"})
            continue
        if case.get("clean"):
            fps += len(found)
            rows.append({"case": case["id"], "result": "clean" if not found else f"{len(found)} fp"})
            continue
        hit = [f for f in found if on_target(f, case)]
        fps += len(found) - len(hit)
        hits += bool(hit)
        rows.append({"case": case["id"], "result": "hit" if hit else "miss", "off_target": len(found) - len(hit)})
    return {
        "defects": len(defects),
        "hits": hits,
        "recall": hits / len(defects) if defects else 0.0,
        "false_positives": fps,
        "missing": missing,
        "invalid": invalid,
        "rows": rows,
    }


def main(argv):
    if not argv or argv[0].startswith("-"):
        sys.exit(__doc__)
    cases = yaml.safe_load((HERE / "expected.yaml").read_text())["cases"]
    result = score(cases, Path(argv[0]))
    if "--json" in argv:
        print(json.dumps(result, indent=2))
        return
    for row in result["rows"]:
        print(f"{row['case']}\t{row['result']}")
    print(f"\nrecall {result['hits']}/{result['defects']} = {result['recall']:.2f}  "
          f"false positives {result['false_positives']}  missing {len(result['missing'])}  "
          f"invalid {len(result['invalid'])}")


if __name__ == "__main__":
    main(sys.argv[1:])
