"""Collect the raw facts for @standup: Jira, GitLab and agent sessions.

Usage: python3 -I collect.py [--date YYYY-MM-DD] [--group GITLAB_GROUP]

Prints plain-text sections for the model to summarise, plus a ready-made review
table. Every source failure is printed as "ERROR: ..." inside its section so the
brief can report it instead of looking like a quiet day.
"""

import argparse
import datetime
import json
import os
import subprocess
import sys
import zoneinfo

TZ = zoneinfo.ZoneInfo("Europe/Lisbon")
MAX_TEAM_MRS = 25
TEAM_MR_MAX_IDLE_DAYS = 30  # older team MRs are abandoned, not review candidates


def run_json(cmd):
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError((out.stderr or out.stdout).strip()[:300])
    return json.loads(out.stdout or "null")


def glab(path, paginate=False):
    return run_json(["glab", "api", *(["--paginate"] if paginate else []), path])


def jira(jql, limit=50):
    return (
        run_json(
            [
                "acli",
                "jira",
                "workitem",
                "search",
                "--jql",
                jql,
                "--fields",
                "key,summary,status,priority",
                "--json",
                "--limit",
                str(limit),
            ]
        )
        or []
    )


def open_blockers(key):
    """'is blocked by' links of one issue whose blocking issue is not Done yet."""
    issue = run_json(
        ["acli", "jira", "workitem", "view", key, "--fields", "issuelinks", "--json"]
    )
    for link in issue["fields"].get("issuelinks") or []:
        other = link.get("inwardIssue")
        if not other or link["type"]["inward"] != "is blocked by":
            continue
        status = other["fields"]["status"]
        if status.get("statusCategory", {}).get("key") != "done":
            yield f"{other['key']} [{status['name']}] {other['fields']['summary']}"


def previous_workday(day):
    back = 3 if day.weekday() == 0 else 2 if day.weekday() == 6 else 1
    return day - datetime.timedelta(days=back)


def drop_scratch_sessions(text):
    """Remove sessions.py project blocks run from temp dirs; they are agent smoke tests, not work."""
    blocks = text.split("\n## ")
    keep = [
        b
        for b in blocks[1:]
        if not b.startswith("tmp-") and "scratchpad" not in b.split("\n", 1)[0]
    ]
    return "\n## ".join([blocks[0], *keep]).strip()


def section(title, fn):
    print(f"\n## {title}")
    try:
        fn()
    except Exception as exc:  # noqa: BLE001 - every source failure must surface, never abort the brief
        print(f"ERROR: {exc}")


def print_issues(issues):
    if not issues:
        print("(none)")
    for i in issues:
        f = i["fields"]
        print(f"- {i['key']} [{f['status']['name']}] {f['summary']}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", help="brief date, default today (Europe/Lisbon)")
    ap.add_argument(
        "--group", default="ai-healthcare", help="GitLab group for team reviews"
    )
    args = ap.parse_args()

    today = (
        datetime.date.fromisoformat(args.date)
        if args.date
        else datetime.datetime.now(TZ).date()
    )
    since = previous_workday(today)
    back = (today - since).days
    days = [since + datetime.timedelta(days=n) for n in range(back)]
    print(
        f"# Standup facts for {today} (yesterday range {since} .. {today - datetime.timedelta(days=1)})"
    )

    me = glab("user")["username"]
    now = datetime.datetime.now(datetime.timezone.utc)
    projects = {}

    def project_path(pid):
        if pid not in projects:
            projects[pid] = glab(f"projects/{pid}")["path_with_namespace"]
        return projects[pid]

    section(
        "Jira: status changes and updates yesterday",
        lambda: print_issues(
            jira(
                f"status CHANGED BY currentUser() DURING (startOfDay(-{back}), startOfDay()) "
                f"OR (assignee = currentUser() AND updated >= startOfDay(-{back}) AND updated < startOfDay()) "
                f"OR (reporter = currentUser() AND created >= startOfDay(-{back}) AND created < startOfDay())"
            )
        ),
    )

    def gitlab_events():
        after = since - datetime.timedelta(days=1)
        events = glab(
            f"events?after={after}&before={today}&per_page=100",
            paginate=True,
        )
        if not events:
            print("(none)")
        for e in events:
            where = project_path(e["project_id"]) if e.get("project_id") else "?"
            push = e.get("push_data") or {}
            what = push.get("commit_title") or e.get("target_title") or ""
            ref = f" {push['ref']}" if push.get("ref") else ""
            print(
                f"- {e['created_at'][:16]} {where} {e['action_name']} "
                f"{e.get('target_type') or ''}{ref}: {what}"
            )

    section("GitLab: my activity yesterday", gitlab_events)

    def sessions():
        here = os.path.dirname(os.path.realpath(__file__))
        candidates = [
            os.path.join(here, "..", "log-hours", "sessions.py"),
            os.path.expanduser("~/.config/opencode/skills/log-hours/sessions.py"),
            os.path.expanduser("~/.claude/skills/log-hours/sessions.py"),
        ]
        script = next((c for c in candidates if os.path.exists(c)), None)
        if not script:
            raise RuntimeError("log-hours/sessions.py not found")
        for day in days:
            print(f"### {day}")
            out = subprocess.run(
                [sys.executable, "-I", script, str(day)],
                capture_output=True,
                text=True,
                timeout=120,
            )
            print(drop_scratch_sessions(out.stdout.strip()) or out.stderr.strip())

    section("Agent sessions (OpenCode, Claude Code) yesterday", sessions)

    section(
        "Jira: my open work",
        lambda: print_issues(
            jira(
                "assignee = currentUser() AND statusCategory != Done AND "
                '(statusCategory = "In Progress" OR sprint in openSprints()) '
                "ORDER BY priority DESC, updated DESC",
                limit=15,
            )
        ),
    )

    def blockers():
        mine = "assignee = currentUser() AND statusCategory != Done AND "
        found = [
            f"- {i['key']} [{i['fields']['status']['name']}] {i['fields']['summary']}"
            " (blocked status or flagged)"
            for i in jira(mine + "(status = Blocked OR flagged is not EMPTY)")
        ]
        for i in jira(mine + 'issueLinkType = "is blocked by"'):
            for blocker in open_blockers(i["key"]):
                found.append(
                    f"- {i['key']} {i['fields']['summary']} waits on {blocker}"
                )
        print("\n".join(found) or "(none)")

    section("Jira: blockers (final, already filtered)", blockers)

    def my_mrs():
        mrs = glab("merge_requests?scope=created_by_me&state=opened&per_page=50")
        if not mrs:
            print("(none)")
        for m in mrs:
            flags = []
            if m.get("draft"):
                flags.append("draft")
            if not m.get("blocking_discussions_resolved", True):
                flags.append("unresolved threads")
            if m.get("has_conflicts"):
                flags.append("conflicts")
            flags.append(f"merge status: {m.get('detailed_merge_status')}")
            print(f"- {m['references']['full']} {m['title']} ({', '.join(flags)})")

    section("GitLab: my open MRs", my_mrs)

    def reviews():
        requested = glab(
            f"merge_requests?scope=all&state=opened&reviewer_username={me}&per_page=50"
        )
        team = glab(
            f"groups/{args.group}/merge_requests?state=opened&wip=no"
            f"&not[author_username]={me}&updated_after={today - datetime.timedelta(days=TEAM_MR_MAX_IDLE_DAYS)}"
            "&order_by=updated_at&sort=asc&per_page=100",
            paginate=True,
        )
        rows, seen = [], set()
        for why, mrs in (("requested", requested), ("team", team)):
            for m in mrs:
                if m["id"] in seen or m["author"]["username"] == me:
                    continue
                seen.add(m["id"])
                if why == "team" and sum(r[4] == "team" for r in rows) >= MAX_TEAM_MRS:
                    continue
                base = f"projects/{m['project_id']}/merge_requests/{m['iid']}"
                approvals = glab(f"{base}/approvals")
                # deferred: drops MRs I approved even if commits landed since, compare approval vs last commit time if that matters
                if any(
                    a["user"]["username"] == me
                    for a in approvals.get("approved_by", [])
                ):
                    continue
                size = glab(base).get("changes_count") or "?"
                age = (
                    now
                    - datetime.datetime.fromisoformat(
                        m["created_at"].replace("Z", "+00:00")
                    )
                ).days
                rows.append(
                    (
                        m["references"]["full"],
                        m["title"][:60],
                        m["author"]["username"],
                        age,
                        why,
                        size,
                    )
                )
        if not rows:
            print("(none)")
            return
        print("| MR | Title | Author | Age (d) | Why | Files |")
        print("|---|---|---|---|---|---|")
        for r in rows:
            print("| " + " | ".join(str(c) for c in r) + " |")

    section("GitLab: reviews I could do (table is final, copy as-is)", reviews)


if __name__ == "__main__":
    main()
