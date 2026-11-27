import sys, os, json, glob, statistics as st
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME

tag = sys.argv[1] if len(sys.argv) > 1 else "_par"
for f in range(6):
    p = "%s/speed_c_f%d_k4%s.jsonl" % (ER_HOME, f, tag)
    if not os.path.exists(p):
        continue
    rows = [json.loads(l) for l in open(p)]
    rows = [r for r in rows if "dec_log" in r]
    d = [x for r in rows for x in r["dec_log"]]
    if not d:
        continue
    ms = [x["ms"] for x in d]
    roll = sum(x["rollouts"] for x in d)
    fr = sum(x["frames"] for x in d)
    sv = [v for r in rows for v in r["save_ms"]]
    ld = [v for r in rows for v in r["load_ms"]]
    cpu = sum(r["cpu_s"] for r in rows)
    wall = sum(r["wall_s"] for r in rows)
    print(f, json.dumps(dict(battles=len(rows), decisions=len(d), mean_dec_s=round(st.mean(ms) / 1000, 2), med_dec_s=round(st.median(ms) / 1000, 2),
                             rollouts_per_dec=round(roll / len(d), 1), s_per_rollout=round(sum(ms) / 1000 / roll, 3), frames_per_dec=round(fr / len(d)),
                             frames_per_rollout=round(fr / roll), save_ms=round(st.mean(sv), 3) if sv else None, load_ms=round(st.mean(ld), 3) if ld else None,
                             cpu_over_wall=round(cpu / wall, 3), turns=round(st.mean([r["turns"] for r in rows]), 1),
                             dec_share_of_wall=round(sum(r["dec_s"] for r in rows) / wall, 3), results={k: sum(1 for r in rows if r["result"] == k) for k in set(r["result"] for r in rows)},
                             load_end=rows[0]["load_end"])))
