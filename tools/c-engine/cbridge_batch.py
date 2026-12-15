"""N games of one TS policy config on one fight on the real C engine, in parallel, with a 95% Wilson interval.

  CBRIDGE_FIXTURE=<path> selects the fixture JSON (absolute, or relative to the repo root); unset reads
  docs/battle-sim/role-policy-test-fights.json. Each game starts at the fight's own level cap and records it as
  "level" in its per-game JSON.

  python3 -I tools/c-engine/cbridge_batch.py <fight index> <ga|role|expectimax> <games> [first game=1] [workers=8]

Per-game records: $CBRIDGE_OUT (default ~/er-c-engine/cbridge-runs)/f<F>_<config>_g<NNN>.json; summary lines appended to
cbridge-runs/summary.jsonl. Unmapped C fields are printed with the number of games each was seen in.
"""
import json, math, os, sys, time
from collections import Counter
from multiprocessing import Pool
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cbridge as CB

BRIDGE = None


def init():
    global BRIDGE
    BRIDGE = CB.Bridge()


def job(a):
    fi, config, g = a
    try:
        return CB.Game(BRIDGE, fi, config, g).play()
    except Exception as ex:
        return dict(fight=fi, config=config, game=g, result="error:%s: %s" % (type(ex).__name__, ex), clean=False, counters={}, unmapped={})


def wilson(w, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    p = w / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (max(0.0, (c - h) / d), (c + h) / d)


if __name__ == "__main__":
    fi, config, n = int(sys.argv[1]), sys.argv[2], int(sys.argv[3])
    g0 = int(sys.argv[4]) if len(sys.argv) > 4 else 1
    workers = int(sys.argv[5]) if len(sys.argv) > 5 else 8
    t0 = time.time()
    res = []
    with Pool(min(workers, n), initializer=init) as p:
        for r in p.imap_unordered(job, [(fi, config, g) for g in range(g0, g0 + n)]):
            res.append(r)
            print("game", r["game"], r["result"], "turns", r.get("turns"), "wall", r.get("wall"), "clean", r["clean"],
                  {k: v for k, v in r["counters"].items() if v}, flush=True)
    clean = [r for r in res if r["clean"]]
    wins = sum(r["result"] == "win" for r in clean)
    lo, hi = wilson(wins, len(clean))
    unm = Counter()
    reasons = {}
    for r in res:
        for k, why in r["unmapped"].items():
            unm[k] += 1
            reasons[k] = why
    summary = dict(fight=fi, trainer=CB.FIGHTS[fi]["trainer"], kind=CB.FIGHTS[fi]["kind"], config=config, games=len(res), clean=len(clean),
                   wins=wins, wilson95=[round(lo, 3), round(hi, 3)], results=dict(Counter(r["result"] for r in res)),
                   mean_wall=round(sum(r.get("wall", 0) for r in res) / max(1, len(res)), 2),
                   mean_turns=round(sum(r.get("turns", 0) for r in res) / max(1, len(res)), 1), total_wall=round(time.time() - t0, 1))
    print("FIGHT %d %s %s config %s: wins %d/%d clean (of %d) Wilson95 [%.3f, %.3f] results %s mean wall/game %.1fs total %.0fs" % (
        fi, summary["trainer"], summary["kind"], config, wins, len(clean), len(res), lo, hi, summary["results"], summary["mean_wall"],
        summary["total_wall"]))
    print("unmapped C fields (games seen in / %d):" % len(res))
    for k, c in sorted(unm.items()):
        print("  %3d  %s  -- %s" % (c, k, reasons[k] or "NOT IN CONVERTER OR UNMAPPED_C"))
    os.makedirs(CB.OUTDIR, exist_ok=True)
    with open(CB.OUTDIR + "/summary.jsonl", "a") as f:
        f.write(json.dumps(dict(summary, unmapped=dict(unm))) + "\n")
    for r in res:
        if r["result"].startswith("error"):
            print("ERROR game", r["game"], r["result"])
