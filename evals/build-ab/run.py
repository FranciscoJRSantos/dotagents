#!/usr/bin/env python3
"""Run the build A/B: every task × arm × run in a fresh synthetic workdir.

Usage: run.py [TASK ...]   (default: every task in tasks/)

Each run copies tasks/<task>/starter to evals/.runs/build-ab/<task>-<arm>-<n>, runs the
arm's instructions plus the task prompt, and leaves the workdir for score.py. The hidden
tests and the reference solution are never copied into a workdir. Delete
evals/.runs/build-ab/ before a fresh A/B: score.py scores every workdir it finds.
"""

import sys
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "lib"))
from run import RUNS, check, fresh_workdir, run_arm  # noqa: E402


def main(argv):
    config = yaml.safe_load((HERE / "arms.yaml").read_text())
    tasks = [HERE / "tasks" / t for t in argv] or sorted(p for p in (HERE / "tasks").iterdir() if p.is_dir())
    unknown = [t.name for t in tasks if not (t / "starter").is_dir()]
    if unknown:
        sys.exit(f"unknown tasks: {unknown}\n{__doc__}")
    plan = [(t, arm, n) for t in tasks for arm in config["arms"] for n in range(1, config["runs"] + 1)]
    workdirs = {key: RUNS / "build-ab" / f"{key[0].name}-{key[1]['name']}-{key[2]}" for key in plan}
    check(config["arms"], list(workdirs.values()))
    for (task, arm, n), work in workdirs.items():
        work = fresh_workdir(task / "starter", f"build-ab/{work.name}")
        prompt = arm["instructions"].strip() + "\n\n" + (task / "prompt.md").read_text()
        code = run_arm(arm, work, prompt, work.parent / f"{work.name}.log")
        print(f"{work.name}: exit {code}", flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])
