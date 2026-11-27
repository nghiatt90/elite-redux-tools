"""C: for N start seeds, play turn 1 (slot T1), then at the turn-2 prompt read the foe's AI final scores and (after we pick T2) its chosen move."""
import sys, os, json, collections
os.environ.setdefault("ER_LEVEL", "80")
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from multiprocessing import Pool
import ai_c_lib as L
from policy import *

FIGHT = int(os.environ.get("FIGHT", "0"))
T1 = int(os.environ.get("T1", "3"))
T2 = int(os.environ.get("T2", "1"))


def one(seed):
    e = Eng()
    try:
        code, f, tm = start_fight(e, FIGHTS[FIGHT], seed)
        run_move(e, T1)
        pre_sc, flags = L.final_scores(e)
        pre_choice = struct.unpack("<4H", e.blob(L.GCHM, 8))[1]
        foe = e.bmon(1)
        e.tap(KA, 3, 6)
        e.cmd("frames 14")
        pick_slot(e, T2)
        e.tap(KA, 3, 4)
        e.cmd("frames 8")
        sc, flags = L.final_scores(e)
        ch = struct.unpack("<4H", e.blob(L.GCHM, 8))
        return dict(seed=seed, foe=REV_S.get(foe["species"]), pre_scores=pre_sc, scores=sc, pick=REV_M.get(ch[1]), pre_choice=REV_M.get(pre_choice), moves=[REV_M.get(m) for m in foe["moves"]])
    finally:
        e.close()


if __name__ == "__main__":
    n = int(sys.argv[1])
    with Pool(8) as p:
        res = p.map(one, [50000 + i for i in range(n)], chunksize=2)
    json.dump(res, open(os.environ.get("OUT", ER_HOME + "/ai_c2.json"), "w"))
    print("foe species", collections.Counter(r["foe"] for r in res))
    print("scores", collections.Counter(tuple(r["scores"]) for r in res).most_common(5))
    print("pick", collections.Counter(r["pick"] for r in res))
    print("pre_choice", collections.Counter(r["pre_choice"] for r in res))
