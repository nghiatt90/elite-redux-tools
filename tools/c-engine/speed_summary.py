import sys, os, json, statistics as st
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME


def wilson(w, n, z=1.96):
    if n == 0:
        return (0, 0)
    p = w / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * (p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5
    return ((c - h) / d, (c + h) / d)


def ts_row(f):
    d = json.load(open("%s/ts/speed_f%d.json" % (ER_HOME, f)))
    b = d["battles"]
    ms = [x["ms"] for x in b]
    turns = [x["turns"] for x in b]
    wins = sum(1 for x in b if x["outcome"] == "WON")
    lo, hi = wilson(wins, len(b))
    oc = {}
    for x in b:
        oc[x["outcome"]] = oc.get(x["outcome"], 0) + 1
    dec = d["decisions"]
    return dict(trainer=d["trainer"], kind=d["kind"], n=len(b), mean_ms=st.mean(ms), med_ms=st.median(ms), turns=st.mean(turns),
                ms_per_turn=sum(ms) / sum(turns), wins=wins, ci=(lo, hi), outcomes=oc, setup_ms=st.mean(d["setupMs"]), cpu_over_wall=d.get("battlesCpuMs", 0) / max(1, d.get("battlesWallMs", 1)),
                dec_n=len(dec), dec_ms=st.mean([x["ms"] for x in dec]) if dec else 0,
                roll_ms=sum(x["ms"] for x in dec) / max(1, sum(x["rollouts"] for x in dec)), dec_roll=st.mean([x["rollouts"] for x in dec]) if dec else 0,
                load=(d["load0"], d["load1"]))


if __name__ == "__main__":
    for f in range(6):
        p = "%s/ts/speed_f%d.json" % (ER_HOME, f)
        if os.path.exists(p):
            r = ts_row(f)
            print(f, json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()}))
