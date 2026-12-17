"""Per-fight picker over candidate fixtures, scored on the real C engine.

    python3 -I tools/c-engine/cbridge_pick.py --fixtures A.json B.json [C.json ...]
        --out PICKED.json --report REPORT.json --workdir DIR
        [--games 10] [--first 1] [--procs 5] [--fights 0,3,5] [--config role]

All candidate fixtures must have the same number of fights, and fight i must
have the same trainer and kind in every candidate; otherwise the script exits
2 with a message naming the first mismatch.

For each selected fight, candidates are deduped by the fight JSON (first
occurrence wins). Every distinct candidate k (including when only one distinct
candidate remains) is run as

    python3 -I tools/c-engine/cbridge_batch.py <i> <config> <games> <first> <procs>

with CBRIDGE_FIXTURE set to that candidate fixture and CBRIDGE_OUT set to
<workdir>/f<i>_c<k>, stdout+stderr going to <workdir>/f<i>_c<k>.log. Wins are
records with result == "win"; clean is records with clean true. The picked
candidate has the most wins, then more clean games, then the lowest candidate
index.

The output fixture is the first --fixtures file with each selected fight
replaced by the picked candidate's fight and source suffixed with
"+cbridge_pick". League fights (LEAGUE_TRAINERS: Elite Four + Champion) are
picked as one group: every selected league fight is evaluated per distinct
candidate as above, then the single candidate with the most summed wins across
all selected league fights (tie: more summed clean, then lowest candidate index)
is chosen for all selected league fights. Non-league fights are picked per
fight. All candidates and the final output must satisfy the league move lock
(a species appearing in multiple league fights must carry the same move set).
The report is a list of
{fight, trainer, kind, evaluated, picked, scores: [{candidate, wins, clean}]}
(with "group": "league" on league fights) where picked is an index into --fixtures.
"""
import argparse
import copy
import glob
import json
import os
import subprocess
import sys

BATCH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cbridge_batch.py")

LEAGUE_TRAINERS = frozenset({
    "TRAINER_SIDNEY",
    "TRAINER_PHOEBE",
    "TRAINER_GLACIA",
    "TRAINER_DRAKE",
    "TRAINER_STEVEN",
})


def _fail(msg):
    print(msg, file=sys.stderr)
    raise SystemExit(2)


def league_violations(fixture):
    """Return one message per species whose move sets differ across league fights."""
    by_species = {}
    for fight in fixture.get("fights", []):
        if fight.get("trainer") not in LEAGUE_TRAINERS:
            continue
        for mon in fight.get("team", []):
            if not isinstance(mon, dict):
                continue
            species = mon.get("species")
            if not species:
                continue
            moves = frozenset(mon.get("moves") or ())
            by_species.setdefault(species, set()).add(moves)
    violations = []
    for species, move_sets in by_species.items():
        if len(move_sets) > 1:
            formatted = ", ".join(str(sorted(ms)) for ms in sorted(move_sets, key=sorted))
            violations.append("%s has differing move sets across league fights: %s" % (species, formatted))
    return violations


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
    """Pick the best candidate per fight (and as one group for league fights); return (output_fixture, report)."""
    paths = [str(p) for p in fixtures]
    loaded = []
    for p in paths:
        with open(p) as f:
            loaded.append(json.load(f))
    n = validate(loaded, paths)
    for path, fx in zip(paths, loaded):
        violations = league_violations(fx)
        if violations:
            _fail("league move lock violation in %s: %s" % (path, violations[0]))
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
    league_entries = []
    league_totals = [[0, 0, False] for _ in loaded]
    errored_fights = set()
    errored_candidates = {}

    for i in fights:
        trainer = loaded[0]["fights"][i].get("trainer")
        kind = loaded[0]["fights"][i].get("kind")
        is_league = trainer in LEAGUE_TRAINERS
        sig_to_rep = {}
        distinct = []
        rep_of = {}
        for k, fx in enumerate(loaded):
            sig = json.dumps(fx["fights"][i], sort_keys=True)
            if sig in sig_to_rep:
                rep_of[k] = sig_to_rep[sig]
                continue
            sig_to_rep[sig] = k
            rep_of[k] = k
            distinct.append(k)

        scores = []
        evaluated = True
        rep_stats = {}
        for k in distinct:
            outdir = os.path.join(workdir, "f%d_c%d" % (i, k))
            log_path = os.path.join(workdir, "f%d_c%d.log" % (i, k))
            os.makedirs(outdir, exist_ok=True)
            run_batch(i, config, games, first, procs, os.path.abspath(paths[k]), outdir, log_path)
            records = _read_records(outdir, i, config)
            w = sum(1 for r in records if r.get("result") == "win")
            c = sum(1 for r in records if r.get("clean") is True)
            e = max(0, games - len(records))
            scores.append({"candidate": k, "wins": w, "clean": c, "errors": e})
            rep_stats[k] = (w, c, e)
            if e > 0:
                errored_fights.add(i)
                errored_candidates.setdefault(i, k)
        cand_stats = [rep_stats[rep_of[k]] for k in range(len(loaded))]

        if not is_league:
            best = min(scores, key=lambda s: (s["errors"] == games, -s["wins"], -s["clean"],
                                              s["candidate"]))
            picked = best["candidate"]
            wins = best["wins"]
            errors = best["errors"]
            out["fights"][i] = copy.deepcopy(loaded[picked]["fights"][i])
            report.append({"fight": i, "trainer": trainer, "kind": kind, "evaluated": evaluated,
                           "picked": picked, "scores": scores})
            print("f%d %s picked c%d wins %d/%d (%s)%s" % (
                i, trainer, picked, wins, games, ",".join(str(s["wins"]) for s in scores),
                " ERRORS %d" % errors if errors > 0 else ""))
        else:
            for k, (w, c, e) in enumerate(cand_stats):
                league_totals[k][0] += w
                league_totals[k][1] += c
                if e == games:
                    league_totals[k][2] = True
            entry = {"fight": i, "trainer": trainer, "kind": kind, "evaluated": evaluated,
                     "picked": None, "group": "league", "scores": scores}
            report.append(entry)
            league_entries.append((i, trainer, entry, cand_stats))

    if league_entries:
        league_picked = min(range(len(loaded)),
                            key=lambda k: (league_totals[k][2], -league_totals[k][0],
                                           -league_totals[k][1], k))
        for i, trainer, entry, cand_stats in league_entries:
            out["fights"][i] = copy.deepcopy(loaded[league_picked]["fights"][i])
            entry["picked"] = league_picked
            wins = cand_stats[league_picked][0]
            errors = cand_stats[league_picked][2]
            print("f%d %s picked c%d (league) wins %d/%d (%s)%s" % (
                i, trainer, league_picked, wins, games,
                ",".join(str(s["wins"]) for s in entry["scores"]),
                " ERRORS %d" % errors if errors > 0 else ""))

    if errored_fights:
        fights_s = ",".join("f%d" % i for i in sorted(errored_fights))
        details = []
        for i in sorted(errored_fights):
            k = errored_candidates[i]
            log_path = os.path.join(workdir, "f%d_c%d.log" % (i, k))
            if not os.path.exists(log_path):
                continue
            with open(log_path, errors="replace") as f:
                lines = [ln.strip().splitlines()[0] for ln in f if "Error" in ln and ln.strip()]
            if lines:
                details.append("f%d_c%d: %s" % (i, k, lines[-1]))
        msg = "cbridge_pick: bridge errors in %d fight(s): %s" % (len(errored_fights), fights_s)
        if details:
            msg += " (%s)" % "; ".join(details)
        print(msg, file=sys.stderr)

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
    out_violations = league_violations(out)
    if out_violations:
        _fail("league move lock violation in %s: %s" % (args.out, out_violations[0]))
    return out, report


if __name__ == "__main__":
    main()
