from dataclasses import dataclass, field


@dataclass
class Item:
    sku: str
    price_cents: int
    quantity: int


@dataclass
class Cart:
    items: list[Item] = field(default_factory=list)

    def add(self, item: Item) -> None:
        if item.quantity <= 0:
            raise ValueError("quantity must be positive")
        self.items.append(item)

    def total_cents(self) -> int:
        return sum(i.price_cents * i.quantity for i in self.items)

    def page(self, number: int, size: int = 10) -> list[Item]:
        start = number * size
        return self.items[start:start + size]
