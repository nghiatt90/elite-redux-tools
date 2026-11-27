import sys, os
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
import json, sys, collections, statistics as st
S = ER_HOME + "/"
fi = sys.argv[1] if len(sys.argv) > 1 else "0"
C = json.load(open(S + "spike/conf_c_f%s.json" % fi))
T = json.load(open(S + "ts/turn1.json"))
print("TS trainer", T["trainer"], "level", T["level"], "lead", T["lead"], T["moves"])


def q(x):
    if not x:
        return "n/a"
    x = sorted(x)
    return "mean %.1f min %d p10 %d med %d p90 %d max %d" % (st.mean(x), x[0], x[len(x) // 10], x[len(x) // 2], x[9 * len(x) // 10], x[-1])


def summ(name, recs):
    foe_dmg, me_dmg = [], []
    first, fm, sp = collections.Counter(), collections.Counter(), collections.Counter()
    ko = 0
    for r in recs:
        pre = r["pre"]
        sp[r["foeSp"]] += 1
        first[r["first"]] += 1
        fm[r["foeMove"]] += 1
        if r["foe"] <= pre["foe"] and r["foe"] > 0:
            foe_dmg.append(pre["foe"] - r["foe"])
        else:
            ko += 1
        if r["me"] > 0:
            me_dmg.append(pre["me"] - r["me"])
    print("  %s n=%d  foe KO'd/replaced: %d" % (name, len(recs), ko))
    print("    foe dmg (not-KO'd runs):", q(foe_dmg))
    print("    our dmg:", q(me_dmg))
    print("    first mover (0=us):", dict(first), " foe move:", dict(fm.most_common(4)), " foe sp after:", dict(sp.most_common(3)))


for k, mv in enumerate(T["moves"]):
    print("MOVE slot", k, mv)
    tsr = []
    for r in T["runs"][mv]:
        pre = dict(r["pre"])
        pre["foeSp"] = r["pre"]["foeSpecies"]
        tsr.append(dict(pre=pre, me=r["meAfter"], foe=r["foeAfter"], foeSp=r["foeSpeciesAfter"], first=r["first"], foeMove=(r["oppAction"] or "").split(":")[-1]))
    cr = [r for r in C if r["slot"] == k and "pre" in r]
    for r in cr:
        r["pre"]["foeSp"] = r["pre"]["foeSp"]
    summ("C engine", cr)
    summ("TS sim  ", tsr)
