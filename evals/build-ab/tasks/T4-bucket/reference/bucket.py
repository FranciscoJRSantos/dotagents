class TokenBucket:
    def __init__(self, capacity, refill_per_second, clock):
        self.c, self.r, self.clock = capacity, refill_per_second, clock
        self.tokens, self.t = float(capacity), clock()
    def allow(self):
        now = self.clock(); self.tokens = min(self.c, self.tokens + (now - self.t) * self.r); self.t = now
        if self.tokens >= 1: self.tokens -= 1; return True
        return False
