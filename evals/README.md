# Evals

Local measurements that license subtractive workflow changes (decision D1): a change
that drops a step (test-first, a review pass) ships only if it does no worse here.

- `review-defects/` — 10 synthetic patches with one planted defect each plus 5 correct
  ones. `run.py <model>` reviews each with `@reviewer slice`; `score.py <dir>` reports
  recall and false positives from the reviews' Machine blocks.
- `build-ab/` — 6 synthetic tasks with hidden tests, 2 arms (`arms.yaml`) × 2 runs.
  `run.py` builds, `score.py` runs the hidden tests per arm.
- `lib/` — the shared runner (`run.py`), session metrics from `opencode.db`
  (`measure.py`), and `guard.py`, which refuses any arm on an `opencode-go` model whose
  workdir is outside `evals/`: company code never reaches those models.

Runs write to `evals/.runs/` (ignored). Small samples only show large effects; read a
tie as "no worse", not "better".
