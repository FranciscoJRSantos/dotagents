"""Run one eval arm headlessly in a fresh `opencode run` session.

Shared by the review-defects and build-ab runners. Each call is one session with the
arm's model, started in its own working directory so measure.py can attribute it; the
model the session actually used is read back from opencode.db and checked against the
arm's requested model.
Generalised from graphify-eval's run.py.
"""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from guard import check  # noqa: E402  (also re-exported for the suite runners)

RUNS = Path(__file__).resolve().parent.parent / ".runs"
MODEL_DB = Path.home() / ".local/share/opencode/opencode.db"


def normalize_model(spec: str) -> tuple[str, str, str | None]:
    """'provider/model#variant' -> (provider, model, variant or None)."""
    provider, rest = spec.split("/", 1)
    model, _, variant = rest.partition("#")
    return provider, model, variant or None


def model_matches(requested: str, actual: dict | None) -> bool:
    if not actual:
        return False
    provider, model, variant = normalize_model(requested)
    if actual.get("providerID") != provider or actual.get("id") != model:
        return False
    return variant is None or actual.get("variant") == variant


def session_model(workdir: Path, db: Path | None = None) -> dict | None:
    """The model recorded for the newest root session started in workdir."""
    db = db or MODEL_DB
    if not db.is_file():
        return None
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        row = con.execute(
            "select model from session_v2 where directory = ? and parent_id is null"
            " order by time_created desc limit 1",
            (str(workdir),),
        ).fetchone()
    finally:
        con.close()
    if not row or not row[0]:
        return None
    return json.loads(row[0])


def fresh_workdir(src: Path, name: str) -> Path:
    """Copy src to evals/.runs/<name> as a one-commit git repo."""
    work = RUNS / name
    if work.exists():
        shutil.rmtree(work)
    shutil.copytree(src, work)
    # A local identity, so the agent's own commits work on a machine without a global one.
    for args in (["init", "-q"], ["config", "user.email", "eval@example.com"], ["config", "user.name", "eval"],
                 ["add", "."], ["commit", "-q", "-m", "base"]):
        subprocess.run(["git", *args], cwd=work, check=True, capture_output=True)
    return work


def run_arm(arm: dict, workdir: Path, prompt: str, log: Path, timeout: int = 1800) -> int:
    """Run the prompt in workdir with the arm's model; stdout and stderr go to log.

    Returns the exit code, -1 on timeout, -2 when the session actually ran on a
    different model than the arm requested (checked in opencode.db, so an agent's
    pinned model cannot silently override --model), or -3 when no session was found.
    The synthetic-only guard runs here, where every session starts, so no runner can
    skip it.
    """
    check([arm], [workdir])
    started = int(time.time() * 1000)
    cmd = ["opencode", "run", "--model", arm["model"], "--archived", "--auto"]
    if arm.get("agent"):
        cmd += ["--agent", arm["agent"]]
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("w") as out:
        try:
            proc = subprocess.run(
                [*cmd, prompt],
                cwd=workdir,
                # opencode run takes its directory from $PWD, not the process cwd
                env={**os.environ, "PWD": str(workdir)},
                stdout=out,
                stderr=subprocess.STDOUT,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            out.write(f"\nTIMEOUT after {timeout}s\n")
            return -1
    actual = session_model(workdir)
    if actual is None:
        with log.open("a") as out:
            out.write("\nMODEL CHECK FAILED: no OpenCode session recorded for this workdir\n")
        return -3
    if not model_matches(arm["model"], actual):
        with log.open("a") as out:
            out.write(f"\nMODEL MISMATCH: requested {arm['model']}, session ran {actual}\n")
        return -2
    return proc.returncode
