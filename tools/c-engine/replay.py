import sys, json, time, random, math
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from multiprocessing import Pool
from policy import *

S = ER_HOME + "/"
CAP = json.load(open(S + "ts/capture.json"))
FIGHT_I = 0


def forced_to(e, species_name):
    party = decode_party(e)
    cur = e.r16(BPI)
    tgt = None
    if species_name:
        for p in party:
            if p["species"] and p["hp"] > 0 and p["i"] != cur and REV_S.get(p["species"]) == species_name:
                tgt = p["i"]
    if tgt is None:
        return forced_switch(e, e.bmon(1)["species"])
    e.cmd("frames 40")
    pm_goto(e, tgt)
    e.tap(KA, 3, 15)
    e.tap(KA, 3, 30)
    e.cmd("frames 30")
    return tgt


def replay_game(args):
    gi, seed, K = args
    script = CAP["games"][gi]
    acts = script["actions"]
    fx = FIGHTS[FIGHT_I]
    rng = random.Random(seed ^ 0x51ed)
    e = Eng()
    t0 = time.perf_counter()
    try:
        code, f, tm = start_fight(e, fx, seed)
        t = 0
        desync = None
        fallbacks = 0
        stats = dict(sims=0)
        prev_foe_ts = None
        while True:
            if time.perf_counter() - t0 > 400:
                res = "timeout"; break
            if code == 1:
                res = {1: "win", 2: "loss"}.get(e.r8(OUTCOME), "other"); break
            if code == 2:
                nxt = acts[t]["me"] if t < len(acts) else None
                forced_to(e, nxt)
                code, _ = e.advance(5000)
                continue
            if code == 3:
                e.tap(KB, 3, 10); code, _ = e.advance(5000); continue
            if code == 4:
                e.cmd("savefile replay_hang_%d_%d.state" % (gi, seed)); res = "hang"; break
            me, foe = e.bmon(0), e.bmon(1)
            a = acts[t] if t < len(acts) else None
            if a is not None and desync is None:
                if REV_S.get(me["species"]) != a["me"] or REV_S.get(foe["species"]) != a["foe"]:
                    desync = dict(turn=t + 1, why="species", c=(REV_S.get(me["species"]), REV_S.get(foe["species"])), ts=(a["me"], a["foe"]),
                                  c_hp=(me["hp"], foe["hp"]), ts_hp=(a["meHp"], a["foeHp"]), c_prev_foe=REV_M.get(LAST.get("foe_move")), ts_prev_foe=prev_foe_ts)
                elif abs(me["hp"] - a["meHp"]) > 0.2 * me["maxhp"] or abs(foe["hp"] - a["foeHp"]) > 0.2 * foe["maxhp"]:
                    desync = dict(turn=t + 1, why="hp", c_hp=(me["hp"], foe["hp"]), ts_hp=(a["meHp"], a["foeHp"]), c_prev_foe=REV_M.get(LAST.get("foe_move")),
                                  ts_prev_foe=prev_foe_ts, species=(a["me"], a["foe"]))
            prev_foe_ts = a.get("foeAct") if a else None
            done = None
            nxt = acts[t + 1]["me"] if t + 1 < len(acts) else None
            LAST["pref_override"] = [T.SPECIES[nxt]] if nxt else None
            if a is not None and a["kind"] == "move":
                names = [REV_M.get(x) for x in me["moves"]]
                if a["move"] in names and me["pp"][names.index(a["move"])] > 0:
                    r = run_move(e, names.index(a["move"]))
                    if r is not None and r[0] != 3:
                        done = r
                    else:
                        e.tap(KB, 3, 10)
            elif a is not None and a["kind"] == "switch":
                party = decode_party(e)
                cur = e.r16(BPI)
                idx = [p["i"] for p in party if p["species"] and p["hp"] > 0 and p["i"] != cur and REV_S.get(p["species"]) == a["species"]]
                if idx:
                    r = run_switch(e, idx[0])
                    if r is not None:
                        done = r
            if done is None:
                fallbacks += 1
                LAST["pref_override"] = None
                opt, _ = decide(e, K, rng, stats)
                r = run_move(e, opt[1]) if opt[0] == "m" else run_switch(e, opt[1])
                if r is None or r[0] == 3:
                    e.tap(KB, 3, 10)
                    r = None
                    for k in range(4):
                        rr = run_move(e, k)
                        if rr is not None and rr[0] != 3:
                            r = rr; break
                        e.tap(KB, 3, 10)
                    if r is None:
                        code = 4; continue
                done = r
            code = done[0]
            t += 1
        mine, foes = totals(e)
        return dict(gi=gi, seed=seed, result=res, turns=t, ts_turns=script["turns"], desync=desync, fallbacks=fallbacks, wall=round(time.perf_counter() - t0, 1),
                    our_hp=[p["hp"] for p in mine if p["species"]], foe_hp=[p["hp"] for p in foes if p["species"]])
    except Exception as ex:
        return dict(gi=gi, seed=seed, result="error:%s" % ex)
    finally:
        e.close()


def wilson(w, n, z=1.96):
    p = w / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (c - h) / d, (c + h) / d


if __name__ == "__main__":
    per = int(sys.argv[1]) if len(sys.argv) > 1 else 20
    K = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    jobs = [(gi, 20000 + gi * 100 + j, K) for gi in range(len(CAP["games"])) for j in range(per)]
    t0 = time.time()
    with Pool(8) as p:
        res = p.map(replay_game, jobs, chunksize=1)
    json.dump(res, open(S + "spike/replay_results.json", "w"))
    wins = sum(1 for r in res if r["result"] == "win")
    lo, hi = wilson(wins, len(res))
    print("replay wins %d/%d  Wilson [%.2f, %.2f]  wall %.0fs" % (wins, len(res), lo, hi, time.time() - t0))
    for gi in range(len(CAP["games"])):
        rs = [r for r in res if r["gi"] == gi]
        print(" script", gi, "ts seed", CAP["games"][gi]["seed"], "ts turns", CAP["games"][gi]["turns"], "C wins", sum(1 for r in rs if r["result"] == "win"), "/", len(rs),
              "avg fallbacks %.1f" % (sum(r.get("fallbacks", 0) for r in rs) / len(rs)))
