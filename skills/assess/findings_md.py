"""Read and write @assess finding files (Markdown), check the triage, assign owners.

Usage:
  python3 -I findings_md.py check <findings.md>
  python3 -I findings_md.py parse <file.md>
  python3 -I findings_md.py claims <survey.md>...
  python3 -I findings_md.py build <run-dir> [--prev <findings.md>] [repo=path ...]
  python3 -I findings_md.py agree <findings.md> <ID>[=<note>]...

check  exits 1 and lists every finding still NEW or REJECTED without a reason;
       otherwise prints the triage summary.
parse  prints the finding records of a survey or findings file as JSON.
claims prints only {id, repo, claim, evidence} per finding: all the verifier sees.
build  parses surveys/*.md, applies verification.md, ranks, pre-fills owner
       from git history (repo=path pairs) and writes findings.md. With --prev it
       also tags each finding against the earlier run (see compare_runs.py),
       drops suppressed rejections and writes changes.md.
agree  marks the named ACCEPTED or EDITED findings AGREED, with an optional note.

A finding is a Markdown heading followed by a `- key: value` list holding `id`
(see finding-schema.md). In findings.md the `triage` field is the triage state:
NEW, ACCEPTED, REJECTED, EDITED or AGREED.
"""

import collections
import datetime
import glob
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import compare_runs as comparing  # noqa: E402
import rank as ranking  # noqa: E402

TRIAGE = ("NEW", "ACCEPTED", "REJECTED", "EDITED", "AGREED")
INT_FIELDS = ("impact", "interest", "effort", "confidence")
HEADING = re.compile(r"^(#{2,6})\s+(.*?)\s*$")
FIELD = re.compile(r"^-\s+([a-z0-9_]+):\s*(.*)$")
PROP_ORDER = (
    "id",
    "triage",
    "repo",
    "path",
    "lines",
    "kind",
    "tags",
    "rule",
    "impact",
    "interest",
    "effort",
    "confidence",
    "owner",
    "reason",
    "group",
    "top5",
    "change",
    "previously_rejected",
    "agreed",
    "note",
    "claim",
    "evidence",
    "proposal",
)


def frontmatter(text):
    """Return (fields, body) for the flat `key: scalar` frontmatter subset."""
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].rstrip("\r\n") != "---":
        return {}, text
    for i in range(1, len(lines)):
        if lines[i].rstrip("\r\n") == "---":
            fields = {}
            for raw in lines[1:i]:
                line = raw.rstrip("\r\n")
                if ":" not in line:
                    continue
                key, _, value = line.partition(":")
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                    value = value[1:-1]
                fields[key.strip()] = value
            return fields, "".join(lines[i + 1 :])
    return {}, text


def _blocks(path):
    """Yield (heading, fields) for each heading followed by a `- key: value` list."""
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    i = 0
    while i < len(lines):
        m = HEADING.match(lines[i])
        if not m:
            i += 1
            continue
        title = m.group(2)
        j = i + 1
        while j < len(lines) and not lines[j].strip():
            j += 1
        fields = {}
        while j < len(lines):
            fm = FIELD.match(lines[j])
            if not fm:
                break
            fields[fm.group(1).lower()] = fm.group(2).strip()
            j += 1
        if fields:
            yield title, fields
        i = max(j, i + 1)


def parse(path):
    findings = []
    for title, fields in _blocks(path):
        if "id" not in fields:
            continue
        f = {"title": title, **fields, "triage": fields.get("triage") or "NEW"}
        for k in INT_FIELDS:
            if k in f and re.fullmatch(r"-?\d+", f[k]):
                f[k] = int(f[k])
        f["tags"] = f.get("tags", "").split()
        findings.append(f)
    return findings


def validate(f):
    """Return a reason string when a finding is unusable for ranking, else ''."""
    for key in ("repo", "path", "kind", "impact", "interest", "effort"):
        if key not in f:
            return f"missing {key}"
    for key in ("impact", "interest", "effort"):
        if not isinstance(f[key], int) or not 1 <= f[key] <= 5:
            return f"{key}: must be an integer 1-5, got {f[key]!r}"
    return ""


def claims(paths):
    """The blind view the verifier gets: claim and evidence, nothing else."""
    return [
        {k: f.get(k, "") for k in ("id", "repo", "claim", "evidence")}
        for p in paths
        for f in parse(p)
    ]


def _one_line(value):
    return str(value).replace("\r", " ").replace("\n", " ")


def write(findings, path):
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = ["---", "title: Findings", f"created: {now}", "---", ""]
    for f in findings:
        out.append(f"## {_one_line(f['title'])}")
        out.append("")
        for key in PROP_ORDER:
            value = f.get(key)
            if key == "triage" and not value:
                value = "NEW"
            if value is None or value is False or value == "" or value == []:
                continue
            if value is True:
                value = "yes"
            if key == "tags" and isinstance(value, list):
                value = " ".join(value)
            out.append(f"- {key}: {_one_line(value)}")
        out.append("")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out))


def check(path):
    errors = []
    for f in parse(path):
        if f["triage"] == "NEW":
            errors.append(f"{f['id']}: still NEW — accept, edit or reject it")
        elif f["triage"] == "REJECTED" and not f.get("reason"):
            errors.append(f"{f['id']}: REJECTED without a reason — add a reason")
    return errors


def summary(path):
    return dict(collections.Counter(f["triage"] for f in parse(path)))


def owners(repo, paths):
    """Most frequent author across the git history of the given paths ('' if none)."""
    proc = subprocess.run(
        ["git", "-C", str(repo), "log", "--format=%an", "--", *paths],
        capture_output=True,
        text=True,
    )
    names = [n for n in proc.stdout.splitlines() if n]
    if proc.returncode != 0 or not names:
        return ""
    counts = collections.Counter(names)
    return sorted(counts, key=lambda n: (-counts[n], n))[0]


def apply_verification(findings, path):
    """Merge verification.md verdicts into findings and bucket them."""
    verdicts = {}
    for title, fields in _blocks(path):
        raw = fields.get("confidence")
        if raw is None or not re.fullmatch(r"-?\d+", raw.strip()):
            continue
        verdicts[title.strip()] = fields
    buckets = {"kept": [], "open": [], "dropped": [], "fine": []}
    for f in findings:
        merged = dict(f)
        v = verdicts.get(f["id"])
        if v is None:
            buckets["dropped"].append(merged)
            continue
        merged["confidence"] = int(v["confidence"])
        merged["verdict"] = v.get("verdict", "")
        buckets[ranking.bucket(merged)].append(merged)
    return buckets


def created(path):
    with open(path, encoding="utf-8") as fh:
        fields, _ = frontmatter(fh.read())
    return fields.get("created", "1970-01-01T00:00:00Z")


def mark_agreed(path, notes):
    """Move the named ACCEPTED/EDITED findings to AGREED; notes maps id -> note."""
    known = {f["id"]: f for f in parse(path)}
    bad = sorted(
        i
        for i in notes
        if i not in known or known[i]["triage"] not in ("ACCEPTED", "EDITED")
    )
    if bad:
        raise ValueError(
            f"cannot mark as AGREED (unknown, or not ACCEPTED/EDITED): {', '.join(bad)}"
        )
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    out, marked, i = [], [], 0
    while i < len(lines):
        if HEADING.match(lines[i]):
            end = i + 1
            while end < len(lines) and not HEADING.match(lines[end]):
                end += 1
            block = lines[i:end]
            fid = triage_at = note_at = None
            for idx, line in enumerate(block):
                fm = FIELD.match(line)
                if not fm:
                    continue
                key = fm.group(1).lower()
                if key == "id":
                    fid = fm.group(2).strip()
                elif key == "triage":
                    triage_at = idx
                elif key == "note":
                    note_at = idx
            if fid in notes:
                if triage_at is None:
                    block.insert(1, "- triage: AGREED")
                    triage_at = 1
                else:
                    block[triage_at] = "- triage: AGREED"
                if notes[fid]:
                    if note_at is None:
                        block.insert(triage_at + 1, f"- note: {notes[fid]}")
                    else:
                        block[note_at] = f"- note: {notes[fid]}"
                out.extend(block)
                marked.append(fid)
                i = end
                continue
            out.extend(block)
            i = end
            continue
        out.append(lines[i])
        i += 1
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")
    return marked


def write_changes(run_dir, prev, tagged, suppressed):
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    by_change = collections.defaultdict(list)
    for f in tagged:
        by_change[f["change"]].append(f)
    out = [
        "---",
        "title: Changes since the last run",
        f"created: {now}",
        f"previous: {prev}",
        "---",
        "",
        "## Summary",
    ]
    for tag in ("NEW", "WORSENED", "PERSISTING", "RESOLVED"):
        out.append(f"- {tag}: {len(by_change[tag])}")
    out.append(f"- Suppressed earlier rejections: {suppressed}")
    for tag in ("NEW", "WORSENED", "PERSISTING", "RESOLVED"):
        out += ["", f"## {tag}"]
        for f in by_change[tag]:
            flags = (" (agreed, not done)" if f.get("agreed") else "") + (
                " (rejected earlier, file changed)"
                if f.get("previously_rejected")
                else ""
            )
            out.append(f"- {f['id']} {f['title']} ({f['repo']}){flags}")
        if not by_change[tag]:
            out.append("- none")
    with open(os.path.join(run_dir, "changes.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def build(run_dir, repo_paths, prev=None):
    parsed = []
    for survey in sorted(glob.glob(os.path.join(run_dir, "surveys", "*.md"))):
        parsed.extend(parse(survey))
    ids = collections.Counter(f["id"] for f in parsed)
    dupes = sorted(i for i, n in ids.items() if n > 1)
    if dupes:
        raise ValueError(f"duplicate finding ids across surveys: {', '.join(dupes)}")
    findings, malformed = [], []
    for f in parsed:
        reason = validate(f)
        if reason:
            malformed.append(f"{f['id']}: {reason}")
        else:
            findings.append(f)
    buckets = apply_verification(findings, os.path.join(run_dir, "verification.md"))
    ranked = ranking.rank(buckets["kept"])
    top_ids = {f["id"] for f in ranked["top5"]}
    ordered = []
    for group in ("quick_wins", "strategic", "track", "accepted"):
        for f in ranked[group]:
            f = dict(f, group=group.replace("_", "-"), triage="NEW")
            if f["id"] in top_ids:
                f["top5"] = "yes"
            repo = repo_paths.get(f["repo"])
            if repo and "owner" not in f:
                f["owner"] = owners(repo, [f["path"]])
            ordered.append(f)
    resolved = suppressed = 0
    warnings = []
    if prev:
        if not repo_paths:
            warnings.append(
                "no repo=path pairs: file-change detection skipped, earlier rejections stay suppressed"
            )
        since = created(prev)
        changed = set()
        for repo, repo_path in repo_paths.items():
            changed |= {(repo, p) for p in comparing.changed_files(repo_path, since)}
        tagged = comparing.compare(parse(prev), ordered, changed)
        current = [f for f in tagged if f["change"] != "RESOLVED"]
        resolved = len(tagged) - len(current)
        suppressed = len(ordered) - len(current)
        ordered = current
        write_changes(run_dir, prev, tagged, suppressed)
    out = os.path.join(run_dir, "findings.md")
    write(ordered, out)
    if buckets["open"] or buckets["fine"]:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write("\n## Open questions\n")
            fh.writelines(
                f"- {f['id']} {f['title']} — confidence {f['confidence']}\n"
                for f in buckets["open"]
            )
            fh.write("\n## Looks bad but is fine\n")
            fh.writelines(f"- {f['id']} {f['title']}\n" for f in buckets["fine"])
    return {k: len(v) for k, v in buckets.items()} | {
        "ranked": len(ordered),
        "resolved": resolved,
        "suppressed": suppressed,
        "malformed": malformed,
        "warnings": warnings,
        "nothing_material": ranked["nothing_material"],
    }


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "check" and len(sys.argv) == 3:
        errs = check(sys.argv[2])
        if errs:
            print("\n".join(errs))
            sys.exit(1)
        print(json.dumps(summary(sys.argv[2])))
    elif cmd == "parse" and len(sys.argv) == 3:
        print(json.dumps(parse(sys.argv[2])))
    elif cmd == "claims" and len(sys.argv) >= 3:
        print(json.dumps(claims(sys.argv[2:])))
    elif cmd == "build" and len(sys.argv) >= 3:
        rest = sys.argv[3:]
        prev = None
        if "--prev" in rest:
            at = rest.index("--prev")
            if at + 1 >= len(rest):
                sys.exit(f"findings_md: --prev needs a path\n{__doc__}")
            prev = rest[at + 1]
            rest = rest[:at] + rest[at + 2 :]
        repo_paths = {}
        for arg in rest:
            if "=" not in arg:
                sys.exit(f"findings_md: expected repo=path, got {arg!r}\n{__doc__}")
            repo, path = arg.split("=", 1)
            repo_paths[repo] = path
        print(json.dumps(build(sys.argv[2], repo_paths, prev=prev)))
    elif cmd == "agree" and len(sys.argv) >= 4:
        notes = {k: v for k, _, v in (a.partition("=") for a in sys.argv[3:])}
        try:
            print(json.dumps(mark_agreed(sys.argv[2], notes)))
        except ValueError as err:
            sys.exit(str(err))
    else:
        sys.exit(__doc__)
