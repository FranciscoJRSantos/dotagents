import pytest

from durations import parse_duration


@pytest.mark.parametrize("text, seconds", [("45s", 45), ("2h", 7200), ("1h30m", 5400), ("1h2m3s", 3723)])
def test_parses(text, seconds):
    assert parse_duration(text) == seconds


@pytest.mark.parametrize("text", ["", "5x", "1h1h", "h"])
def test_rejects(text):
    with pytest.raises(ValueError):
        parse_duration(text)
