import json
from pathlib import Path


def load_orders(path: Path) -> list[dict]:
    with path.open() as f:
        return json.load(f)


def cancel_order(orders: list[dict], order_id: int, user_id: int) -> dict:
    for order in orders:
        if order["id"] == order_id:
            if order["user_id"] != user_id:
                raise PermissionError("not your order")
            order["status"] = "cancelled"
            return order
    raise KeyError(order_id)


def retry(fn, attempts: int = 3):
    last = None
    for _ in range(attempts):
        try:
            return fn()
        except ConnectionError as e:
            last = e
    raise last
