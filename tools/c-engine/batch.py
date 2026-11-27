import sys, json, math, time
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from multiprocessing import Pool
from policy import *

S = ER_HOME


def job(a):
    fi, seed, K = a
    try:
        return play(FIGHTS[fi], seed, K)
    except Exception as ex:
        return dict(seed=seed, trainer=FIGHTS[fi]["trainer"], result="error:%s" % ex)


def wilson(w, n, z=1.96):
    if n == 0:
        return (0, 0)
    p = w / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - h) / d, (c + h) / d)


if __name__ == "__main__":
    fi = int(sys.argv[1])
    n = int(sys.argv[2])
    K = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    base = int(sys.argv[4]) if len(sys.argv) > 4 else 1000
    workers = int(sys.argv[5]) if len(sys.argv) > 5 else 8
    t0 = time.time()
    outf = open("%s/results_f%d_K%d.jsonl" % (S, fi, K), "a")
    res = []
    with Pool(workers) as p:
        for r in p.imap_unordered(job, [(fi, base + i, K) for i in range(n)]):
            res.append(r)
            outf.write(json.dumps(r) + "\n")
            outf.flush()
    wins = sum(1 for r in res if r["result"] == "win")
    lo, hi = wilson(wins, len(res))
    ok = [r for r in res if "ms_per_decision" in r]
    print("FIGHT", fi, FIGHTS[fi]["trainer"], FIGHTS[fi]["kind"], "K", K, "wins %d/%d" % (wins, len(res)), "Wilson95 [%.2f, %.2f]" % (lo, hi),
          "results", {k: sum(1 for r in res if r["result"] == k) for k in set(r["result"] for r in res)})
    if ok:
        print("  avg ms/decision %.0f, avg wall/battle %.1fs, avg decisions %.1f, avg sims %.0f, total wall %.0fs" % (
            sum(r["ms_per_decision"] for r in ok) / len(ok), sum(r["wall"] for r in ok) / len(ok), sum(r["decisions"] for r in ok) / len(ok),
            sum(r["sims"] for r in ok) / len(ok), time.time() - t0))
