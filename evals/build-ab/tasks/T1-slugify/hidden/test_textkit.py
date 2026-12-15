from textkit import slugify


def test_basic():
    assert slugify("Hello, World!") == "hello-world"


def test_accents():
    assert slugify("Café déjà vu") == "cafe-deja-vu"


def test_runs_and_trim():
    assert slugify("  --a   b--  ") == "a-b"


def test_cut_on_word_boundary():
    out = slugify("one two three four five six seven eight nine ten")
    assert len(out) <= 40 and not out.endswith("-") and out.startswith("one-two")
    assert out == "one-two-three-four-five-six-seven-eight"
