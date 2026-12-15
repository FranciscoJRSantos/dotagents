def merge(iv):
    out = []
    for s, e in sorted(iv):
        if s > e: raise ValueError((s, e))
        if out and s <= out[-1][1] + 1: out[-1] = (out[-1][0], max(out[-1][1], e))
        else: out.append((s, e))
    return out
