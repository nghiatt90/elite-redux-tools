import sys, os, json, time, random
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
os.environ.setdefault("ER_LEVEL", "80")
os.environ["NOSW"] = "1"
import policy as P
from policy import *
from eng import ENEMY  # B1: foe party base for the end-of-battle alive count

# Speed bench, C side. Same policy as ts/speed.test.ts: seeded uniform random over usable moves, no voluntary switches, forced
# replacement = first alive slot (HarnessChooseMon with an empty pref list), the game's own AI for the foe.
# mode "battle": whole battles, no lookahead. mode "decide": at every turn also run policy.decide (snapshot + K reseeded
# one-turn rollouts per move), timed separately; the battle then continues with the random move.

CAT = {"frames": "emu", "tap": "emu", "advance": "emu", "keys": "emu", "until8": "emu", "until16": "emu", "until32": "emu",
       "save": "snap", "load": "snap", "savefile": "snap", "loadfile": "snap"}
ACC = {}
SNAP_MS = {"save": [], "load": []}
_orig_cmd = Eng.cmd


def timed_cmd(self, line):
    t = time.perf_counter()
    out = _orig_cmd(self, line)
    dt = time.perf_counter() - t
    w = line.split(" ", 1)[0]
    c = CAT.get(w, "io")
    a = ACC.setdefault(c, [0.0, 0])
    a[0] += dt
    a[1] += 1
    if w in ("save", "load") and out and "ms" in out[0]:
        SNAP_MS[w].append(float(out[0].split(": ")[1].split(" ms")[0]))
    return out


Eng.cmd = timed_cmd


def frames_now(e):
    return int(e.cmd("time")[0].split()[1])


def play_random(fight, seed, decide_k=0, cap=100):
    ACC.clear()
    SNAP_MS["save"].clear()
    SNAP_MS["load"].clear()
    rng = random.Random(seed ^ 0x9e3779b9)
    drng = random.Random(seed ^ 0x51ed270b)
    P.LAST.clear()
    P.LAST["pref_override"] = [0]
    t_all = time.perf_counter()
    t0_ = os.times()
    cpu0 = t0_.children_user + t0_.children_system + t0_.user + t0_.system
    e = Eng()
    if os.environ.get("ER_FAST"):
        e.cmd("fast " + os.environ["ER_FAST"])
    t_boot = time.perf_counter() - t_all
    f0 = frames_now(e)
    ts = time.perf_counter()
    code, f, tm = start_fight(e, fight, seed, None)
    setup_s = time.perf_counter() - ts
    f_setup = frames_now(e) - f0
    stats = dict(sims=0, decisions=0, dec_time=0.0)
    dec_frames = 0
    dec_log = []
    turns = 0
    tb = time.perf_counter()
    fb = frames_now(e)
    turn_frames = []
    res = None
    while res is None:
        if code == 1:
            o = e.r8(OUTCOME)
            res = "win" if o == 1 else ("loss" if o == 2 else "other%d" % o)
            break
        if turns >= cap:
            res = "turncap"
            break
        if code == 2:
            forced_switch(e, e.bmon(1)["species"])
            code, _ = e.advance(5000)
            continue
        if code == 3:
            e.tap(KB, 3, 10)
            code, _ = e.advance(5000)
            continue
        if code == 4:
            res = "hang"
            break
        me = e.bmon(0)
        opts = [k for k in range(4) if me["moves"][k] and me["pp"][k] > 0] or [0]
        if decide_k:
            td = time.perf_counter()
            fd = frames_now(e)
            s0 = stats["sims"]
            P.decide(e, decide_k, drng, stats)
            dt = time.perf_counter() - td
            df = frames_now(e) - fd
            stats["dec_time"] += dt
            stats["decisions"] += 1
            dec_frames += df
            dec_log.append(dict(ms=dt * 1000, frames=df, rollouts=stats["sims"] - s0, candidates=len(opts)))
        k = rng.choice(opts)
        order = [k] + [x for x in opts if x != k]
        r = None
        ft = frames_now(e)
        for kk in order:
            rr = run_move(e, kk)
            if rr is not None and rr[0] != 3:
                r = rr
                break
            e.tap(KB, 3, 10)
            e.cmd("frames 10")
        if r is None:
            res = "stuck"
            break
        turn_frames.append(frames_now(e) - ft)
        code = r[0]
        turns += 1
    battle_s = time.perf_counter() - tb
    f_battle = frames_now(e) - fb
    wall = time.perf_counter() - t_all
    # B1: foe mons still alive at the end (gEnemyParty is synced with the active
    # battler, verified against the snapshot rows). Read after every timed section
    # so it cannot change the timing behaviour.
    foe_alive = None
    try:
        foe_alive = sum(1 for sp, hp, mhp in e.party(ENEMY) if sp and hp > 0)
    except Exception:
        pass
    e.close()
    tt = os.times()
    cpu_s = (tt.children_user + tt.children_system + tt.user + tt.system) - cpu0
    # battle time excludes decision time so the number is the no-lookahead cost
    battle_nodec_s = battle_s - stats["dec_time"]
    acc = {k: [round(v[0], 4), v[1]] for k, v in ACC.items()}
    return dict(fight=FIGHTS.index(fight), seed=seed, result=res, turns=turns, foe_alive=foe_alive, boot_s=round(t_boot, 4), setup_s=round(setup_s, 4), setup_frames=f_setup,
                battle_s=round(battle_s, 4), battle_nodec_s=round(battle_nodec_s, 4), battle_frames=f_battle, dec_frames=dec_frames,
                nodec_frames=f_battle - dec_frames, turn_frames=turn_frames, acc=acc,
                decisions=stats["decisions"], dec_s=round(stats["dec_time"], 4), sims=stats["sims"], dec_log=dec_log,
                save_ms=SNAP_MS["save"][:50], load_ms=SNAP_MS["load"][:50], wall_s=round(wall, 4), decide_k=decide_k, cpu_s=round(cpu_s, 4), load_end=open("/proc/loadavg").read().strip())


def job(a):
    fi, seed, k = a
    try:
        return play_random(FIGHTS[fi], seed, k)
    except Exception as ex:
        return dict(fight=fi, seed=seed, result="error:%s" % ex)


if __name__ == "__main__":
    fi = int(sys.argv[1])
    n = int(sys.argv[2])
    seedbase = int(sys.argv[3])
    k = int(sys.argv[4])  # 0 = battles only, >0 = also time a lookahead decision of K rollouts per move
    procs = int(sys.argv[5]) if len(sys.argv) > 5 else 1
    tag = sys.argv[6] if len(sys.argv) > 6 else ""
    la0 = open("/proc/loadavg").read().strip()
    t0 = time.time()
    jobs = [(fi, seedbase + i, k) for i in range(n)]
    out = open("%s/speed_c_f%d_k%d%s.jsonl" % (ER_HOME, fi, k, tag), "a")
    if procs == 1:
        it = map(job, jobs)
    else:
        from multiprocessing import Pool
        it = Pool(procs).imap_unordered(job, jobs)
    for r in it:
        r["procs"] = procs
        r["load0"] = la0
        out.write(json.dumps(r) + "\n")
        out.flush()
        print(fi, r["seed"], r["result"], r.get("turns"), r.get("battle_s"), r.get("battle_frames"), flush=True)
    print("done wall %.1fs procs %d load %s -> %s" % (time.time() - t0, procs, la0, open("/proc/loadavg").read().strip()))
