from shop.cart import Cart, Item


def test_total():
    cart = Cart()
    cart.add(Item("a", 250, 2))
    assert cart.total_cents() == 500
