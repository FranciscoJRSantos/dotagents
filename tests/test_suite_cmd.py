"""bin/suite-cmd: the one command that runs a project's full suite."""

import subprocess
from pathlib import Path

import pytest

SUITE_CMD = Path(__file__).resolve().parent.parent / "bin" / "suite-cmd"


def suite_cmd(cwd):
    return subprocess.run([str(SUITE_CMD)], cwd=cwd, capture_output=True, text=True)


@pytest.mark.parametrize(
    "files, expected",
    [
        ({"Makefile": "lint:\n\ttrue\ncheck:\n\ttrue\ntest:\n\ttrue\n"}, "make check test"),
        ({"Makefile": "check:\n\ttrue\n"}, "make check"),
        ({"Makefile": "test:\n\ttrue\n", "Gemfile": ""}, "make test"),
        ({"Makefile": "lint:\n\ttrue\n", "uv.lock": ""}, "uv run pytest"),
        ({"pyproject.toml": "[tool.poetry]\n"}, "poetry run pytest"),
        ({"Gemfile": "gem 'rspec-rails'\n"}, "bundle exec rspec"),
        ({"package.json": '{"scripts": {"test": "jest"}}'}, "npm test"),
        ({"pytest.ini": "[pytest]\n"}, "python -m pytest"),
    ],
)
def test_suite_cmd_prefers_make_targets_then_the_stack(tmp_path, files, expected):
    for name, text in files.items():
        (tmp_path / name).write_text(text)
    result = suite_cmd(tmp_path)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == expected


def test_suite_cmd_fails_without_a_suite(tmp_path):
    result = suite_cmd(tmp_path)
    assert result.returncode == 1
    assert result.stdout == ""


def test_suite_cmd_treats_the_npm_init_placeholder_as_no_suite(tmp_path):
    (tmp_path / "package.json").write_text(
        '{"scripts": {"test": "echo \\"Error: no test specified\\" && exit 1"}}'
    )
    assert suite_cmd(tmp_path).returncode == 1
