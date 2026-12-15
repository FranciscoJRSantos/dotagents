"""bin/slice-report: the fixed line a slice-builder ends each phase with."""

import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "bin" / "slice-report"


def check(line, *args):
    return subprocess.run([str(SCRIPT), *args, line], capture_output=True, text=True)


@pytest.mark.parametrize(
    "line",
    [
        "DONE abc1234 | checks pass | ACs: AC1→test_x",
        "DONE 0123456789abcdef0123456789abcdef01234567 | checks pass | ACs: AC1→tests/test_a.py::test_b, AC2→spec/x_spec.rb:12",
        "READY | checks pass | ACs: AC1→test_x, AC3→manual",
        "READY | checks fail | ACs: AC1→test_x",
        "DONE abc1234 | checks pass | ACs: AC1->test_x",
        "READY | checks pass | ACs: AC10→tests/test_x.py::test_y[param-1, x], AC11→manual",
        "BLOCKED auth: run `glab auth login`",
        "BLOCKED rule4: needs a new table for audit events",
    ],
)
def test_accepts_well_formed_lines(line):
    result = check(line)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    "line",
    [
        "",
        "Done abc1234 | checks pass | ACs: AC1→test_x",
        "DONE | checks pass | ACs: AC1→test_x",
        "DONE xyz1234 | checks pass | ACs: AC1→test_x",
        "DONE abc1234 | checks ok | ACs: AC1→test_x",
        "DONE abc1234 | checks pass | ACs:",
        "DONE abc1234 | checks pass | ACs: AC1",
        "DONE abc1234 | checks pass | ACs: test_x",
        "READY abc1234 | checks pass | ACs: AC1→test_x",
        "BLOCKED",
        "slice done, all good",
    ],
)
def test_rejects_malformed_lines(line):
    result = check(line)
    assert result.returncode == 1
    assert result.stderr


def test_a_criterion_id_inside_a_test_name_is_not_a_mapping():
    result = check("READY | checks pass | ACs: AC1→AC2→test_foo", "--acs", "AC1 AC2")
    assert result.returncode == 1 and "AC2" in result.stderr


def test_every_expected_criterion_must_be_mapped():
    assert (
        check(
            "READY | checks pass | ACs: AC1→t1, AC2→t2", "--acs", "AC1 AC2"
        ).returncode
        == 0
    )
    result = check("READY | checks pass | ACs: AC1→t1", "--acs", "AC1 AC2")
    assert result.returncode == 1
    assert "AC2" in result.stderr


def test_blocked_lines_skip_the_criteria_check():
    assert check("BLOCKED auth: glab auth login", "--acs", "AC1").returncode == 0


def test_usage_error_exits_2():
    assert subprocess.run([str(SCRIPT)], capture_output=True).returncode == 2
