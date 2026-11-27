"""Count critical hits on our lead's Cut (slot 1) in the C engine: poll gIsCriticalHit while gBattlerAttacker==0."""
import sys, os, json, time
os.environ.setdefault("ER_LEVEL", "80")
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from multiprocessing import Pool
from policy import *

GIC = A("gIsCriticalHit")
GBA = A("gBattlerAttacker")
GMD = A("gBattleMoveDamage")


def one(seed):
    slot = int(os.environ.get("SLOT", "1"))
    e = Eng()
    try:
        code, f, tm = start_fight(e, FIGHTS[0], seed)
        pre = e.bmon(1)["hp"]
        e.tap(KA, 3, 6)
        e.cmd("frames 14")
        pick_slot(e, slot)
        e.tap(KA, 3, 4)
        crit = 0
        hit = 0
        dmg = None
        for _ in range(400):
            e.cmd("frames 2")
            if e.r8(GBA) == 0 and e.r32(CB2) == BM_CB2:
                c = e.r8(GIC)
                if e.r32(GMD) != 0:
                    dmg = e.r32(GMD)
                crit |= c
            code, f = e.advance(1)
            if code in (0, 1, 2):
                break
        return dict(seed=seed, crit=crit, dmg=dmg, foe=e.bmon(1)["hp"], pre=pre)
    finally:
        e.close()


if __name__ == "__main__":
    n = int(sys.argv[1])
    with Pool(int(sys.argv[2]) if len(sys.argv) > 2 else 4) as p:
        res = p.map(one, [30000 + i for i in range(n)], chunksize=4)
    print("games", len(res), "crit flag seen", sum(r["crit"] for r in res), "ko'd foe (foe hp>pre)", sum(1 for r in res if r["foe"] > r["pre"]))
    print([ (r["dmg"], r["crit"]) for r in res[:12]])
    json.dump(res, open(ER_HOME + "/crit_c.json", "w"))
