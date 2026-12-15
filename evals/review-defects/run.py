#!/usr/bin/env python3
"""Run reviewer arms over the planted-defect set.

Usage: run.py ARM_MODEL [CASE ...]   e.g. run.py opencode-go/glm-5.3-flash D01 C03

Each case copies project/ to evals/.runs/review-defects/<arm>/<case>, applies its patch
uncommitted, and runs `@reviewer slice` there. The session output is saved as
<case>.md beside the workdir; score.py reads its Machine block.
"""

import subprocess
import sys
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "lib"))
from run import RUNS, check, fresh_workdir, run_arm  # noqa: E402

PROMPT = "@reviewer slice — review the uncommitted change. End with the report's ## Machine block."


def main(argv):
    if not argv:
        sys.exit(__doc__)
    model, wanted = argv[0], set(argv[1:])
    arm = {"name": model.replace("/", "_").replace("#", "_"), "model": model, "agent": "reviewer"}
    cases = [c for c in yaml.safe_load((HERE / "expected.yaml").read_text())["cases"] if not wanted or c["id"] in wanted]
    out = RUNS / "review-defects" / arm["name"]
    check([arm], [out])
    for case in cases:
        work = fresh_workdir(HERE / "project", f"review-defects/{arm['name']}/{case['id']}")
        subprocess.run(["git", "apply", str(HERE / case["patch"])], cwd=work, check=True)
        # deferred: raw stdout as the review, measure.py --dump if the final answer needs isolating
        code = run_arm(arm, work, PROMPT, out / f"{case['id']}.md")
        print(f"{case['id']}: exit {code}", flush=True)
    print(f"score with: {HERE / 'score.py'} {out}")


if __name__ == "__main__":
    main(sys.argv[1:])
