import re, unicodedata
def slugify(text):
    t = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    t = re.sub(r"[^a-z0-9]+", "-", t).strip("-")
    if len(t) > 40:
        t = t[:41]
        t = t[: t.rfind("-")] if "-" in t else t[:40]
    return t.strip("-")
