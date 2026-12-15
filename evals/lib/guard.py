"""Refuse an eval run that would send non-synthetic code to an opencode-go model.

Company code never goes to opencode-go models. An eval arm on such a model may only
work in a directory under evals/ (synthetic tasks); arms on the company plane may run
anywhere.

The check is on the workdir path, not its contents: a symlink inside a synthetic
workdir pointing at real code would pass. The runners only copy fixtures from evals/,
so keep symlinks out of those fixtures.
"""

from pathlib import Path

EVALS = Path(__file__).resolve().parent.parent


class GuardError(RuntimeError):
    pass


def is_synthetic(workdir: Path) -> bool:
    return Path(workdir).resolve().is_relative_to(EVALS)


def check(arms: list[dict], workdirs: list[Path]) -> None:
    go_arms = [a["name"] for a in arms if a["model"].startswith("opencode-go/")]
    outside = [str(w) for w in workdirs if not is_synthetic(w)]
    if go_arms and outside:
        raise GuardError(
            f"arms {go_arms} use opencode-go models, but these workdirs are outside {EVALS}: {outside}. "
            "Use synthetic tasks, or run every arm on the company plane."
        )
