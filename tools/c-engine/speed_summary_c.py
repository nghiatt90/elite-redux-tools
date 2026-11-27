import sys, os, json, glob, statistics as st
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME
from speed_summary import wilson


def load(path):
    return [json.loads(l) for l in open(path)]


def summ(rows, key="battle_nodec_s"):
    ok = [r for r in rows if "turns" in r]
    if not ok:
        return None
    t = [r[key] for r in ok]
    turns = [r["turns"] for r in ok]
    fr = [r["battle_frames"] - r["dec_frames"] for r in ok]
    wins = sum(1 for r in ok if r["result"] == "win")
    lo, hi = wilson(wins, len(ok))
    oc = {}
    for r in ok:
        oc[r["result"]] = oc.get(r["result"], 0) + 1
    return dict(n=len(ok), mean_s=st.mean(t), med_s=st.median(t), turns=st.mean(turns), s_per_turn=sum(t) / max(1, sum(turns)), frames=st.mean(fr),
                frames_per_turn=sum(fr) / max(1, sum(turns)), setup_s=st.mean([r["setup_s"] for r in ok]), wins=wins, ci=(round(lo, 3), round(hi, 3)), outcomes=oc,
                procs=ok[0].get("procs"), load0=ok[0].get("load0"), cpu_s=st.mean([r.get("cpu_s", 0) for r in ok]), wall_s=st.mean([r["wall_s"] for r in ok]), emu_share=sum(r["acc"].get("emu", [0])[0] for r in ok) / sum(r["wall_s"] for r in ok))


if __name__ == "__main__":
    pat = sys.argv[1] if len(sys.argv) > 1 else "_serial"
    for f in range(6):
        for p in sorted(glob.glob("%s/speed_c_f%d_k0%s.jsonl" % (ER_HOME, f, pat))):
            s = summ(load(p))
            print(f, os.path.basename(p), json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in s.items()}))
