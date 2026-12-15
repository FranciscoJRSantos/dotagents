def apply_discount(total_cents: int, percent: int) -> int:
    if not 0 <= percent <= 100:
        raise ValueError("percent must be between 0 and 100")
    return total_cents - total_cents * percent // 100


def best_code(codes: dict[str, int], requested: list[str]) -> int:
    valid = [codes[c] for c in requested if c in codes]
    return max(valid) if valid else 0
