import re
U = {"h": 3600, "m": 60, "s": 1}
def parse_duration(text):
    if not text or not re.fullmatch(r"(\d+[hms])+", text): raise ValueError(text)
    parts = re.findall(r"(\d+)([hms])", text); units = [u for _, u in parts]
    if len(set(units)) != len(units): raise ValueError(text)
    return sum(int(n) * U[u] for n, u in parts)
