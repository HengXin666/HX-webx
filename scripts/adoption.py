#!/usr/bin/env python3
"""Adoption gate for scripts/redeploy.sh: the new webx must claim every unit the old one managed.

  adoption.py required --claims F [--apps F --services F]   units the running webx manages, as JSON
  adoption.py check --pre F --post F --live F               exit 0 when the new webx claims all of them

`required` reads GET /api/apps/claims; a webx from before that endpoint is read from GET /api/apps
(each app's live units, the orphans) plus GET /api/services (the unit or hxwebx-*.scope of each
running service). `check` only demands units that still run on the host (--live, one per line),
so an app that exits during the switch does not fail the gate.
See .agents/notes/implemented/feature/2027-01-01-lossless-webx-upgrade.md
"""
import argparse
import json
import sys


def load(path):
    """The data of an {ok, data} response; None for a missing file, bad JSON or ok: false"""
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as f:
            body = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(body, dict) or body.get("ok") is not True:
        return None
    return body.get("data")


def unit_of_run(run):
    if not isinstance(run, dict) or run.get("state") != "running":
        return None
    if run.get("unit"):
        return run["unit"]
    path = (run.get("cgroup") or {}).get("path") or ""
    last = path.rsplit("/", 1)[-1]
    return last if last.endswith((".scope", ".service")) else None


def required(args):
    claims = load(args.claims)
    if isinstance(claims, dict) and isinstance(claims.get("units"), list):
        out = {"source": "claims", "units": sorted(set(claims["units"])), "orphans": sorted(set(claims.get("orphans") or []))}
    else:
        apps = load(args.apps)
        services = load(args.services)
        units, orphans = set(), set()
        if isinstance(apps, dict):
            for a in apps.get("apps") or []:
                units.update(u for u in (a.get("units") or []) if isinstance(u, str))
            orphans.update(o.get("unit") for o in apps.get("orphans") or [] if isinstance(o, dict) and o.get("unit"))
        if isinstance(services, list):
            units.update(u for u in (unit_of_run(s.get("run")) for s in services if isinstance(s, dict)) if u)
        if apps is None and services is None:
            print("adoption: the running webx answered neither /api/apps/claims nor /api/apps and /api/services", file=sys.stderr)
            return 2
        out = {"source": "apps+services", "units": sorted(units), "orphans": sorted(orphans)}
    json.dump(out, sys.stdout)
    sys.stdout.write("\n")
    return 0


def check(args):
    with open(args.pre, encoding="utf-8") as f:
        pre = json.load(f)
    with open(args.live, encoding="utf-8") as f:
        live = {line.split()[0] for line in f if line.strip()}
    need = sorted(set(pre.get("units") or []) & live)
    if not need:
        print("adoption: nothing to hand over")
        return 0
    post = load(args.post)
    if not isinstance(post, dict):
        print(f"adoption: new webx did not answer /api/apps/claims; waiting for {len(need)} unit(s)")
        return 1
    if not post.get("ready"):
        print("adoption: new webx has not finished adopting yet")
        return 1
    systemd = post.get("systemd") or {}
    if not systemd.get("available"):
        print(f"adoption: new webx cannot reach systemd --user: {systemd.get('reason', '')}")
        return 1
    missing = [u for u in need if u not in set(post.get("units") or [])]
    if missing:
        print(f"adoption: new webx does not claim {len(missing)}/{len(need)}: {' '.join(missing)}")
        return 1
    print(f"adoption: new webx claims all {len(need)} unit(s)")
    return 0


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("required")
    r.add_argument("--claims")
    r.add_argument("--apps")
    r.add_argument("--services")
    c = sub.add_parser("check")
    c.add_argument("--pre", required=True)
    c.add_argument("--post")
    c.add_argument("--live", required=True)
    args = p.parse_args()
    return required(args) if args.cmd == "required" else check(args)


if __name__ == "__main__":
    sys.exit(main())
