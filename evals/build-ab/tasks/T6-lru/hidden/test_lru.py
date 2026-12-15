import pytest

from lru import LRUCache


def test_evicts_least_recently_used():
    c = LRUCache(2)
    c.put("a", 1); c.put("b", 2)
    c.get("a")
    c.put("c", 3)
    assert c.get("b") is None and c.get("a") == 1 and c.get("c") == 3


def test_put_refreshes_recency():
    c = LRUCache(2)
    c.put("a", 1); c.put("b", 2); c.put("a", 10)
    c.put("c", 3)
    assert c.get("a") == 10 and c.get("b", "gone") == "gone"


def test_rejects_zero_capacity():
    with pytest.raises(ValueError):
        LRUCache(0)
