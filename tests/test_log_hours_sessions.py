import importlib.util
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "sessions", Path(__file__).parent.parent / "skills/log-hours/sessions.py"
)
sessions = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sessions)


@pytest.mark.parametrize(
    "path",
    [
        "/home/u/dotme",
        "/home/u/dotme/dotagents",
        "/home/u/Documents/personal-projects/active/x",
    ],
)
def test_personal_sessions_never_reach_toggl(path, monkeypatch):
    monkeypatch.setenv("HOME", "/home/u")
    assert sessions.is_personal(sessions.label(path))


@pytest.mark.parametrize(
    "path",
    ["/home/u/Documents/projects/AIH", "/home/u/Documents/projects/AIH/dotmetrics"],
)
def test_company_sessions_are_kept(path, monkeypatch):
    monkeypatch.setenv("HOME", "/home/u")
    assert not sessions.is_personal(sessions.label(path))
