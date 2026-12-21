"""Aggregate per-game C-engine records from cbridge_batch.py into one score file.

  python3 -I tools/c-engine/cbridge_score.py <records dir> <config> <out score.json>
      [--fixture PATH] [--need 10] [--pass 0.7]

Reads every f<F>_<config>_g<NN>.json in <records dir>, groups by fight index, and
computes per-fight clean games, clean wins, win rate, a 95% Wilson interval, level,
wall time and pass/fail against --need clean games and --pass win rate. With
--fixture every fixture fight appears in the output (missing ones get games 0,
pass false and missing true). cbridge.py is not imported (it loads fixtures at
import time), and cbridge_batch.py imports cbridge at import time, so wilson() is
copied verbatim from cbridge_batch.py instead of importing it.
"""
import argparse
import json
import math
import os
import re
import sys


def wilson(w, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    p = w / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (max(0.0, (c - h) / d), (c + h) / d)


def _record_files(records_dir, config):
    pat = re.compile(r"^f(\d+)_" + re.escape(config) + r"_g(\d+)\.json$")
    out = []
    for name in sorted(os.listdir(records_dir)):
        m = pat.match(name)
        if m:
            out.append((int(m.group(2)), name))
    return [os.path.join(records_dir, name) for _, name in sorted(out)]


def _stage_counts(records_dir, config):
    pat = re.compile(r"^f(\d+)_" + re.escape(config) + r"_g(\d+)_s(\d+)\.json$")
    counts = {}
    for name in sorted(os.listdir(records_dir)):
        m = pat.match(name)
        if m:
            idx = int(m.group(1))
            counts[idx] = counts.get(idx, 0) + 1
    return counts


def score(records_dir, config, fixture=None, need=10, pass_rate=0.7):
    by_fight = {}
    for path in _record_files(records_dir, config):
        with open(path) as f:
            rec = json.load(f)
        by_fight.setdefault(int(rec["fight"]), []).append(rec)

    fixture_fights = None
    if fixture is not None:
        with open(fixture) as f:
            fixture_fights = json.load(f)["fights"]

    indices = set(by_fight)
    if fixture_fights is not None:
        indices.update(range(len(fixture_fights)))
    stage_counts = _stage_counts(records_dir, config)

    fights = []
    for idx in sorted(indices):
        recs = by_fight.get(idx, [])
        clean_recs = [r for r in recs if r.get("clean") is True]
        wins = sum(1 for r in clean_recs if r.get("result") == "win")
        clean = len(clean_recs)
        win_rate = wins / clean if clean else 0
        lo, hi = wilson(wins, clean)
        if fixture_fights is not None and idx < len(fixture_fights):
            meta = fixture_fights[idx]
            trainer = meta.get("trainer")
            kind = meta.get("kind")
        elif recs:
            trainer = recs[0].get("trainer")
            kind = recs[0].get("kind")
        else:
            trainer = None
            kind = None
        entry = dict(
            fight=idx,
            trainer=trainer,
            kind=kind,
            games=len(recs),
            clean=clean,
            wins=wins,
            win_rate=win_rate,
            wilson=[lo, hi],
            level=recs[0].get("level") if recs else None,
            wall=sum(r.get("wall", 0) or 0 for r in recs),
            **{"pass": clean >= need and win_rate >= pass_rate},
        )
        if not recs and fixture_fights is not None:
            entry["missing"] = True
            entry["partial_stages"] = stage_counts.get(idx, 0)
        fights.append(entry)

    missing = [f["fight"] for f in fights if f.get("missing") is True]
    out = dict(
        config=config,
        need=need,
        pass_rate=pass_rate,
        fights=fights,
        passed=sum(1 for f in fights if f["pass"]),
        total=len(fights),
        wall_seconds=sum(f["wall"] for f in fights),
        missing=missing,
        played=len(fights) - len(missing),
    )
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("records_dir")
    ap.add_argument("config")
    ap.add_argument("out")
    ap.add_argument("--fixture", default=None)
    ap.add_argument("--need", type=int, default=10)
    ap.add_argument("--pass", dest="pass_rate", type=float, default=0.7)
    args = ap.parse_args(argv)

    out = score(args.records_dir, args.config, args.fixture, args.need, args.pass_rate)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(out, f, indent=2)
    for f_ in out["fights"]:
        if f_.get("missing"):
            status = "MISSING"
            if f_.get("partial_stages", 0) > 0:
                status += " stages=%d" % f_["partial_stages"]
        elif f_["pass"]:
            status = "PASS"
        else:
            status = "fail"
        print("f%d %s-%s %d/%d (%d) lo=%.2f %s" % (
            f_["fight"], f_["trainer"], f_["kind"], f_["wins"], f_["clean"], f_["games"],
            f_["wilson"][0], status))
    if out["missing"]:
        print("passed %d/%d (played %d, missing: %s)" % (
            out["passed"], out["total"], out["played"],
            " ".join("f%d" % i for i in out["missing"])))
    else:
        print("passed %d/%d (played %d)" % (out["passed"], out["total"], out["played"]))
    return out


if __name__ == "__main__":
    main()
