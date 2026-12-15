from bucket import TokenBucket


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


def test_starts_full_then_limits():
    clock = Clock()
    b = TokenBucket(2, 1.0, clock)
    assert [b.allow(), b.allow(), b.allow()] == [True, True, False]


def test_refills_over_time_up_to_capacity():
    clock = Clock()
    b = TokenBucket(2, 1.0, clock)
    b.allow(); b.allow()
    clock.now = 10.0
    assert [b.allow(), b.allow(), b.allow()] == [True, True, False]


def test_partial_refill():
    clock = Clock()
    b = TokenBucket(1, 2.0, clock)
    assert b.allow()
    clock.now = 0.25
    assert not b.allow()
    clock.now = 0.5
    assert b.allow()
