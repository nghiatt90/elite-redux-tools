"""diffturn_compare.py <a.jsonl> <b.jsonl>

Compare two TS-shape turn records produced by tools/c-engine/ts/diffturn.test.ts
(run mode for the TS sim, convert mode for a C raw JSONL from diffturn_c.py).
Either side may be C or TS: the file shape is identical, so this also does
C-vs-C and TS-vs-TS stability checks.

Each file starts with one {"kind":"pre", "state": ...} line and then one
{"kind":"run", "slot", "seed", "state", "first", "foeMove"} line per run.

Rule (printed in the output):
  categorical: two-proportion z per category; DIVERGE if |z| > 3.5 for any
    category whose pooled expected count is >= 5 in both samples.
  numeric: <= 20 distinct values -> treated as categorical (same rule);
    otherwise two-sample Kolmogorov-Smirnov, DIVERGE when p < 0.001.

Python stdlib only.
"""
import json
import math
import sys


def load(path):
    pre = None
    runs = []
    for line in open(path):
        line = line.strip()
        if not line:
            continue
        rec = json.loads(line)
        if rec.get("kind") == "pre":
            pre = rec["state"]
        elif rec.get("kind") == "run":
            runs.append(rec)
        elif "snapshot" in rec:  # raw diffturn_c output: not converted
            raise SystemExit("%s: raw C line found -- run diffturn.test.ts with CIN=%s first" % (path, path))
    if pre is None:
        raise SystemExit("%s: no pre line" % path)
    return pre, runs


def bmon(state, i):
    return state["battlers"][i]["mon"]


def party(state, side, idx):
    return state["sides"][side]["party"][idx]


# include/constants/battle.h:106-120: STATUS1_SLEEP is bits 0-2 (a turn
# counter), STATUS1_TOXIC_COUNTER bits 8-11 (a turn counter), and the rest are
# single flags. Printing the flag names makes a status divergence self-describing
# (8192 is STATUS1_BLEED, not an opaque number).
STATUS1_SLEEP_BITS = 0x7
STATUS1_FLAGS = (
    (1 << 3, "POISON"),
    (1 << 4, "BURN"),
    (1 << 5, "FREEZE"),
    (1 << 6, "PARALYSIS"),
    (1 << 7, "TOXIC_POISON"),
    (1 << 12, "FROSTBITE"),
    (1 << 13, "BLEED"),
)
STATUS1_KNOWN = STATUS1_SLEEP_BITS | (0xF << 8) | sum(bit for bit, _ in STATUS1_FLAGS)


def status1_label(value):
    """gBattleMons[].status1 -> readable flag names (0 -> NONE)."""
    if not value:
        return "NONE"
    parts = []
    sleep = value & STATUS1_SLEEP_BITS
    if sleep:
        parts.append("SLEEP(%d)" % sleep)
    for bit, name in STATUS1_FLAGS:
        if value & bit:
            parts.append(name)
    toxic = (value >> 8) & 0xF
    if toxic:
        parts.append("TOXIC_TURN(%d)" % toxic)
    unknown = value & ~STATUS1_KNOWN
    if unknown:
        parts.append("0x%x" % unknown)
    return "|".join(parts)


def stage_key(pre, post):
    def one(i):
        diffs = []
        for s in range(8):
            a = pre["battlers"][i]["mon"]["statStages"][s]
            b = post["battlers"][i]["mon"]["statStages"][s]
            if b != a:
                diffs.append("%d:%+d" % (s, b - a))
        return ",".join(diffs) or "-"
    return "p[%s] f[%s]" % (one(0), one(1))


def features(pre, rec):
    st = rec["state"]
    pre0, pre1 = pre["battlers"][0], pre["battlers"][1]
    i0, i1 = pre0["partyIndex"], pre1["partyIndex"]
    p0, p1 = party(st, 0, i0), party(st, 1, i1)
    slot = rec["slot"]
    pre_pp0 = pre0["mon"]["pp"]
    pre_pp1 = pre1["mon"]["pp"]
    f = {}
    # HP after and damage dealt, from the party rows so a faint/replacement does
    # not hide the damage the original mon took.
    f["playerHp"] = bmon(st, 0)["hp"]
    f["foeHp"] = bmon(st, 1)["hp"]
    f["playerDmg"] = pre0["mon"]["hp"] - p0["hp"]
    f["foeDmg"] = pre1["mon"]["hp"] - p1["hp"]
    f["playerKo"] = "yes" if p0["hp"] == 0 else "no"
    f["foeKo"] = "yes" if p1["hp"] == 0 else "no"
    f["first"] = "none" if rec.get("first") is None else str(rec.get("first"))
    f["foeMove"] = str(rec.get("foeMove") or "NONE")
    f["playerStatus1"] = status1_label(bmon(st, 0)["status1"])
    f["foeStatus1"] = status1_label(bmon(st, 1)["status1"])
    f["statStages"] = stage_key(pre, st)
    f["playerSpeciesAfter"] = bmon(st, 0)["speciesId"]
    f["foeSpeciesAfter"] = bmon(st, 1)["speciesId"]
    # PP spent, read from the still-active battler's own mon. A battler replaced
    # after a faint is excluded (None): the sim does not sync reserve-party PP
    # with the active battler's PP, while the C does, so the party row is not a
    # comparable source. See REPORT.md.
    if st["battlers"][0]["partyIndex"] == i0 and 0 <= slot < len(pre_pp0):
        f["playerPpSpent"] = pre_pp0[slot] - bmon(st, 0)["pp"][slot]
    else:
        f["playerPpSpent"] = None
    if st["battlers"][1]["partyIndex"] == i1:
        f["foePpSpent"] = sum(pre_pp1) - sum(bmon(st, 1)["pp"])
    else:
        f["foePpSpent"] = None
    return f


CATEGORICAL = {
    "playerKo", "foeKo", "first", "foeMove", "statStages",
    "playerSpeciesAfter", "foeSpeciesAfter",
}
NUMERIC = {
    "playerHp", "foeHp", "playerDmg", "foeDmg", "playerStatus1", "foeStatus1",
    "playerPpSpent", "foePpSpent",
}


def two_proportion(cat_a, cat_b):
    """Return (diverges, worst_category, worst_z) for two dicts Counter-like."""
    na = sum(cat_a.values())
    nb = sum(cat_b.values())
    worst = None
    worst_z = 0.0
    diverges = False
    tested = 0
    for cat in sorted(set(cat_a) | set(cat_b), key=str):
        ca = cat_a.get(cat, 0)
        cb = cat_b.get(cat, 0)
        pooled = (ca + cb) / (na + nb) if (na + nb) else 0.0
        if pooled * na < 5 or pooled * nb < 5:
            continue
        tested += 1
        se = math.sqrt(pooled * (1 - pooled) * (1.0 / na + 1.0 / nb))
        z = 0.0 if se == 0 else ((ca / na) - (cb / nb)) / se
        if abs(z) > abs(worst_z):
            worst_z, worst = z, cat
        if abs(z) > 3.5:
            diverges = True
    return diverges, worst, worst_z, tested


def ks_2samp(a, b):
    a = sorted(a)
    b = sorted(b)
    na, nb = len(a), len(b)
    ia = ib = 0
    d = 0.0
    # Step over distinct values, counting every tied observation before reading
    # the ECDFs. The one-at-a-time walk (the continuous-data form) reads the
    # ECDF in the middle of a tie block, which inflates D for discrete data and
    # turns a one-observation difference in a 45-vs-46 atom into D=0.54. HP,
    # damage and PP values are integers and repeat heavily, so this matters.
    while ia < na or ib < nb:
        if ia < na and ib < nb:
            v = a[ia] if a[ia] < b[ib] else b[ib]
        elif ia < na:
            v = a[ia]
        else:
            v = b[ib]
        while ia < na and a[ia] == v:
            ia += 1
        while ib < nb and b[ib] == v:
            ib += 1
        diff = abs(ia / na - ib / nb)
        if diff > d:
            d = diff
    en = math.sqrt(na * nb / (na + nb))
    lam = (en + 0.12 + 0.11 / en) * d
    # Q_KS(lambda) = 2 sum_{k>=1} (-1)^(k-1) e^{-2 k^2 lambda^2}
    p = 0.0
    if lam > 0:
        for k in range(1, 101):
            term = 2 * ((-1) ** (k - 1)) * math.exp(-2.0 * k * k * lam * lam)
            p += term
            if abs(term) < 1e-12:
                break
    return max(0.0, min(1.0, p)), d


def summarize(values):
    vals = [v for v in values if v is not None]
    if not vals:
        return {"n": 0}
    return {"n": len(vals), "distinct": len(set(vals)),
            "mean": round(sum(vals) / len(vals), 2), "min": min(vals), "max": max(vals)}


def compare_feature(name, avals, bvals):
    avals = [v for v in avals if v is not None]
    bvals = [v for v in bvals if v is not None]
    if not avals or not bvals:
        return "PASS", {"n": len(avals)}, {"n": len(bvals)}, "no data"
    distinct = len(set(avals) | set(bvals))
    treat_as_categorical = name in CATEGORICAL or (name in NUMERIC and distinct <= 20)
    if treat_as_categorical:
        ca, cb = {}, {}
        for v in avals:
            ca[v] = ca.get(v, 0) + 1
        for v in bvals:
            cb[v] = cb.get(v, 0) + 1
        div, worst, z, tested = two_proportion(ca, cb)
        note = "categorical, z-worst=%s %+.2f over %d tested" % (worst, z, tested)
        sa = {str(k): v for k, v in sorted(ca.items(), key=lambda kv: str(kv[0]))}
        sb = {str(k): v for k, v in sorted(cb.items(), key=lambda kv: str(kv[0]))}
        return ("DIVERGE" if div else "PASS"), sa, sb, note
    p, d = ks_2samp([float(v) for v in avals], [float(v) for v in bvals])
    return ("DIVERGE" if p < 0.001 else "PASS"), summarize(avals), summarize(bvals), "numeric, KS p=%.4g D=%.3f" % (p, d)


def main(argv):
    if len(argv) < 3:
        print("usage: diffturn_compare.py <a.jsonl> <b.jsonl>")
        return 2
    pre_a, runs_a = load(argv[1])
    pre_b, runs_b = load(argv[2])
    print("# diffturn_compare  A=%s (%d runs)  B=%s (%d runs)" % (argv[1], len(runs_a), argv[2], len(runs_b)))
    print("# rule: categorical -> two-proportion z, DIVERGE if |z|>3.5 for a category with pooled expected count >=5 in both; "
          "numeric -> categorical if <=20 distinct values, else two-sample KS, DIVERGE if p<0.001")
    if pre_a != pre_b:
        print("# NOTE: the two pre states differ")
    # Slot order: the union, sorted.
    slots = sorted({r["slot"] for r in runs_a} | {r["slot"] for r in runs_b})
    # Keep a deterministic, readable feature order.
    order = ["playerHp", "foeHp", "playerDmg", "foeDmg", "playerKo", "foeKo", "first", "foeMove",
             "playerStatus1", "foeStatus1", "statStages", "playerSpeciesAfter", "foeSpeciesAfter",
             "playerPpSpent", "foePpSpent"]
    npass = ndiv = 0
    for slot in slots:
        ra = [r for r in runs_a if r["slot"] == slot]
        rb = [r for r in runs_b if r["slot"] == slot]
        fa = [features(pre_a, r) for r in ra]
        fb = [features(pre_b, r) for r in rb]
        for name in order:
            av = [x.get(name) for x in fa]
            bv = [x.get(name) for x in fb]
            verdict, sa, sb, note = compare_feature(name, av, bv)
            if verdict == "DIVERGE":
                ndiv += 1
            else:
                npass += 1
            print("%-7s slot=%d feature=%-18s C:%s  TS:%s  (%s)" % (verdict, slot, name, json.dumps(sa), json.dumps(sb), note))
    print("SUMMARY  features=%d pass=%d diverge=%d slots=%s" % (npass + ndiv, npass, ndiv, slots))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
