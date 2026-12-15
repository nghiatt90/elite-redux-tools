"""Per-fight picker over candidate fixtures, scored on the real C engine.

    python3 -I tools/c-engine/cbridge_pick.py --fixtures A.json B.json [C.json ...]
        --out PICKED.json --report REPORT.json --workdir DIR
        [--games 10] [--first 1] [--procs 5] [--fights 0,3,5] [--config role]

All candidate fixtures must have the same number of fights, and fight i must
have the same trainer and kind in every candidate; otherwise the script exits
2 with a message naming the first mismatch.

For each selected fight, candidates are deduped by the fight JSON (first
occurrence wins). If only one distinct candidate remains it is copied and
recorded as evaluated false. Otherwise every distinct candidate k is run as

    python3 -I tools/c-engine/cbridge_batch.py <i> <config> <games> <first> <procs>

with CBRIDGE_FIXTURE set to that candidate fixture and CBRIDGE_OUT set to
<workdir>/f<i>_c<k>, stdout+stderr going to <workdir>/f<i>_c<k>.log. Wins are
records with result == "win"; clean is records with clean true. The picked
candidate has the most wins, then more clean games, then the lowest candidate
index.

The output fixture is the first --fixtures file with each selected fight
replaced by the picked candidate's fight and source suffixed with
"+cbridge_pick". The report is a list of
{fight, trainer, kind, evaluated, picked, scores: [{candidate, wins, clean}]}
where picked is an index into --fixtures.
"""
import argparse
import copy
import glob
import json
import os
import subprocess
import sys

BATCH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cbridge_batch.py")


def _fail(msg):
    print(msg, file=sys.stderr)
    raise SystemExit(2)


def validate(fixtures, paths):
    """Check equal fight counts and matching trainer/kind; return fight count."""
    if not fixtures:
        _fail("no fixtures given")
    base = fixtures[0].get("fights", [])
    n = len(base)
    for j, fx in enumerate(fixtures[1:], 1):
        fights_j = fx.get("fights", [])
        if len(fights_j) != n:
            _fail("fixture mismatch: %s has %d fights, %s has %d" % (
                paths[j], len(fights_j), paths[0], n))
    for i in range(n):
        a = base[i]
        for j in range(1, len(fixtures)):
            b = fixtures[j]["fights"][i]
            if a.get("trainer") != b.get("trainer") or a.get("kind") != b.get("kind"):
                _fail("fixture mismatch at fight %d: %s has trainer=%r kind=%r, %s has trainer=%r kind=%r" % (
                    i, paths[j], b.get("trainer"), b.get("kind"), paths[0], a.get("trainer"), a.get("kind")))
    return n


def _read_records(outdir, fight, config):
    pat = "f%d_%s_g*.json" % (fight, glob.escape(config))
    records = []
    for path in sorted(glob.glob(os.path.join(outdir, pat))):
        with open(path) as f:
            records.append(json.load(f))
    return records


def default_run_batch(fight, config, games, first, procs, fixture_path, outdir, log_path):
    """Run cbridge_batch.py for one fight and candidate; write its log."""
    os.makedirs(outdir, exist_ok=True)
    os.makedirs(os.path.dirname(os.path.abspath(log_path)), exist_ok=True)
    env = os.environ.copy()
    env["CBRIDGE_FIXTURE"] = os.path.abspath(fixture_path)
    env["CBRIDGE_OUT"] = os.path.abspath(outdir)
    cmd = ["python3", "-I", BATCH, str(fight), config, str(games), str(first), str(procs)]
    with open(log_path, "wb") as log:
        subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT, env=env, check=False)


def pick(fixtures, fights, games, first, procs, config, workdir, run_batch=default_run_batch):
    """Pick the best candidate per fight; return (output_fixture, report)."""
    paths = [str(p) for p in fixtures]
    loaded = []
    for p in paths:
        with open(p) as f:
            loaded.append(json.load(f))
    n = validate(loaded, paths)
    if fights is None:
        fights = list(range(n))
    else:
        fights = [int(x) for x in fights]
    for i in fights:
        if i < 0 or i >= n:
            _fail("fight index %d out of range 0..%d" % (i, n - 1))

    os.makedirs(workdir, exist_ok=True)
    out = copy.deepcopy(loaded[0])
    report = []
    for i in fights:
        trainer = loaded[0]["fights"][i].get("trainer")
        kind = loaded[0]["fights"][i].get("kind")
        seen = set()
        distinct = []
        for k, fx in enumerate(loaded):
            sig = json.dumps(fx["fights"][i], sort_keys=True)
            if sig in seen:
                continue
            seen.add(sig)
            distinct.append(k)

        scores = []
        if len(distinct) == 1:
            picked = distinct[0]
            evaluated = False
            wins = 0
            out["fights"][i] = copy.deepcopy(loaded[picked]["fights"][i])
        else:
            evaluated = True
            for k in distinct:
                outdir = os.path.join(workdir, "f%d_c%d" % (i, k))
                log_path = os.path.join(workdir, "f%d_c%d.log" % (i, k))
                os.makedirs(outdir, exist_ok=True)
                run_batch(i, config, games, first, procs, os.path.abspath(paths[k]), outdir, log_path)
                records = _read_records(outdir, i, config)
                w = sum(1 for r in records if r.get("result") == "win")
                c = sum(1 for r in records if r.get("clean") is True)
                scores.append({"candidate": k, "wins": w, "clean": c})
            best = min(scores, key=lambda s: (-s["wins"], -s["clean"], s["candidate"]))
            picked = best["candidate"]
            wins = best["wins"]
            out["fights"][i] = copy.deepcopy(loaded[picked]["fights"][i])

        report.append({"fight": i, "trainer": trainer, "kind": kind, "evaluated": evaluated,
                       "picked": picked, "scores": scores})
        print("f%d %s picked c%d wins %d/%d (%s)" % (
            i, trainer, picked, wins, games, ",".join(str(s["wins"]) for s in scores)))

    out["source"] = (out.get("source") or "") + "+cbridge_pick"
    return out, report


def main(argv=None, run_batch=default_run_batch):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--fixtures", nargs="+", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--report", required=True)
    ap.add_argument("--workdir", required=True)
    ap.add_argument("--games", type=int, default=10)
    ap.add_argument("--first", type=int, default=1)
    ap.add_argument("--procs", type=int, default=5)
    ap.add_argument("--fights", default=None, help="comma-separated fight indices (default: all)")
    ap.add_argument("--config", default="role")
    args = ap.parse_args(argv)

    fights = None
    if args.fights is not None:
        fights = [int(x) for x in args.fights.split(",") if x.strip() != ""]
    out, report = pick(args.fixtures, fights, args.games, args.first, args.procs,
                       args.config, args.workdir, run_batch=run_batch)
    for path, obj in ((args.out, out), (args.report, report)):
        parent = os.path.dirname(os.path.abspath(path))
        os.makedirs(parent, exist_ok=True)
        with open(path, "w") as f:
            json.dump(obj, f, indent=2)
    return out, report


if __name__ == "__main__":
    main()
