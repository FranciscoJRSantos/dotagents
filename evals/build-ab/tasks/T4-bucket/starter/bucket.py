class TokenBucket:
    def __init__(self, capacity: int, refill_per_second: float, clock):
        raise NotImplementedError

    def allow(self) -> bool:
        raise NotImplementedError
