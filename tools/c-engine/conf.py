import sys, json, time, os
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from multiprocessing import Pool
from policy import *

GCM = A("gChosenMoveByBattler")
GBT = A("gBattlerByTurnOrder")
S = ER_HOME


def one(a):
    fi, slot, seed = a
    fx = FIGHTS[fi]
    e = Eng()
    try:
        code, f, tm = start_fight(e, fx, seed)
        if code != 0:
            return dict(slot=slot, seed=seed, err="start code %d" % code)
        b0, b1 = e.bmon(0), e.bmon(1)
        pre = dict(me=b0["hp"], meMax=b0["maxhp"], foe=b1["hp"], foeMax=b1["maxhp"], foeSp=REV_S.get(b1["species"]))
        e.tap(KA, 3, 6)
        e.cmd("frames 14")
        pick_slot(e, slot)
        e.tap(KA, 3, 4)
        e.cmd("frames 6")
        chosen = struct.unpack("<4H", e.blob(GCM, 8))
        order = list(e.blob(GBT, 4))
        e.cmd("frames 4")
        r = finish_turn(e)
        code2 = r[0] if r else -1
        a0, a1 = e.bmon(0), e.bmon(1)
        pre["pp"] = b0["pp"]
        pre["ppAfter"] = a0["pp"]
        return dict(slot=slot, seed=seed, code=code2, pre=pre, me=a0["hp"], foe=a1["hp"], foeSp=REV_S.get(a1["species"]), foeMax=a1["maxhp"],
                    foeMove=REV_M.get(chosen[1]), myMove=REV_M.get(chosen[0]), first=order[0])
    finally:
        e.close()


if __name__ == "__main__":
    fi = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 200
    out = {}
    slots = [int(x) for x in os.environ.get("SLOTS", "0,1,2,3").split(",")]
    jobs = [(fi, slot, 7000 + g) for slot in slots for g in range(n)]
    t0 = time.time()
    with Pool(8) as p:
        res = p.map(one, jobs, chunksize=8)
    json.dump(res, open("%s/conf_c_f%d.json" % (S, fi), "w"))
    print("done", len(res), "%.0fs" % (time.time() - t0))
