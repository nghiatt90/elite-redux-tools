"""Ground-truth turn order on the C engine: poll every frame after selecting our move, record the order in which battlers
actually start moves (gBattlerAttacker/gCurrentMove changes), the order array right after it is computed, and speed inputs."""
import sys, os, json, time
os.environ.setdefault("ER_LEVEL", "80")
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from multiprocessing import Pool
from policy import *

S2 = ER_HOME
GBA = A("gBattlerAttacker")
GCM = A("gCurrentMove")
GBT = A("gBattlerByTurnOrder")
GCAN = A("gCurrentTurnActionNumber")
GCHM = A("gChosenMoveByBattler")
GACT = A("gActionsByTurnOrder")
FIGHT = int(os.environ.get("FIGHT", "5"))
SLOT = int(os.environ.get("SLOT", "1"))


def one(seed):
    e = Eng()
    try:
        code, f, tm = start_fight(e, FIGHTS[FIGHT], seed)
        b0, b1 = e.bmon(0), e.bmon(1)
        raw = [e.blob(BMONS + b * 0x68, 0x68) for b in (0, 1)]
        info = {}
        for b, r in ((0, raw[0]), (1, raw[1])):
            info[b] = dict(species=REV_S.get(struct.unpack_from("<H", r, 0x14)[0]), speed=struct.unpack_from("<H", r, 0x1a)[0], stages=list(r[0x3C:0x44]),
                           item=struct.unpack_from("<H", r, 0x3A)[0], abil=struct.unpack_from("<4H", r, 0x28), status1=struct.unpack_from("<I", r, 8)[0],
                           hp=struct.unpack_from("<H", r, 0x36)[0])
        e.tap(KA, 3, 6)
        e.cmd("frames 14")
        pick_slot(e, SLOT)
        e.tap(KA, 3, 4)
        seq = []
        order_seen = None
        last = (None, None)
        for fr in range(1500):
            e.cmd("frames 1")
            cm = struct.unpack("<H", e.blob(GCM, 2))[0]
            ba = e.r8(GBA)
            ordr = list(e.blob(GBT, 2))
            acts = list(e.blob(GACT, 2))
            can = e.r8(GCAN)
            ch = struct.unpack("<4H", e.blob(GCHM, 8))
            if order_seen is None and e.r32(MAINF) != TURNSEL_FN and ch[0] and ch[1]:
                order_seen = dict(frame=fr, order=ordr, acts=acts, chosen=[REV_M.get(ch[0]), REV_M.get(ch[1])])
            if (ba, cm) != last and cm in (ch[0], ch[1]) and cm != 0:
                seq.append((fr, ba, REV_M.get(cm), ordr, acts, can))
                last = (ba, cm)
            if len(seq) >= 2:
                break
        return dict(seed=seed, info=info, order_seen=order_seen, seq=seq)
    finally:
        e.close()


if __name__ == "__main__":
    n = int(sys.argv[1])
    with Pool(8) as p:
        res = p.map(one, [40000 + i for i in range(n)], chunksize=2)
    json.dump(res, open(S2 + "/order_c_f%d_s%d.json" % (FIGHT, SLOT), "w"))
    import collections
    print("first actual mover:", collections.Counter(r["seq"][0][1] if r["seq"] else None for r in res))
    print("order array when both chosen:", collections.Counter(tuple(r["order_seen"]["order"]) if r["order_seen"] else None for r in res))
    print("example", res[0])
