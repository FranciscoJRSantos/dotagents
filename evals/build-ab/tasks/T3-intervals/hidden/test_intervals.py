import pytest

from intervals import merge


def test_merges_overlaps_and_sorts():
    assert merge([(6, 8), (1, 3), (2, 4)]) == [(1, 4), (6, 8)]


def test_touching_intervals_merge():
    assert merge([(1, 2), (3, 4)]) == [(1, 4)]


def test_empty():
    assert merge([]) == []


def test_rejects_reversed():
    with pytest.raises(ValueError):
        merge([(3, 1)])
