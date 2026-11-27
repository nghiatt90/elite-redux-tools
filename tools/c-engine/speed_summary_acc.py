import sys, os, json, glob
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME

# where wall time goes inside one C-side process: emulation commands (advance/frames/tap), snapshot commands (save/load), other harness
# round trips (reads/writes), and the remainder (Python compute + process start)
for name, pat in (("battles, no lookahead (serial)", "speed_c_f*_k0_serial.jsonl"), ("battles + K=4 lookahead (serial)", "speed_c_f*_k4_ser.jsonl")):
    rows = [json.loads(l) for p in sorted(glob.glob(ER_HOME + "/" + pat)) for l in open(p)]
    rows = [r for r in rows if "acc" in r]
    wall = sum(r["wall_s"] for r in rows)
    t = {c: sum(r["acc"].get(c, [0, 0])[0] for r in rows) for c in ("emu", "snap", "io")}
    n = {c: sum(r["acc"].get(c, [0, 0])[1] for r in rows) for c in ("emu", "snap", "io")}
    rest = wall - sum(t.values())
    print(name, "battles", len(rows), "wall %.1fs" % wall)
    for c in t:
        print("  %-5s %6.2fs %5.2f%%  %d commands, %.3f ms each" % (c, t[c], 100 * t[c] / wall, n[c], 1000 * t[c] / max(1, n[c])))
    print("  python/other %6.2fs %5.2f%%" % (rest, 100 * rest / wall))
