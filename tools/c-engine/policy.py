import sys, time, json, random, struct
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from eng import *

SPJ = T.SPJ
LAST = {}


def decode_party(e, base=PARTY):
    b = e.blob(base, 6 * MONSZ)
    out = []
    for i in range(6):
        m = b[i * MONSZ:(i + 1) * MONSZ]
        w2, w3, w4, w5 = struct.unpack_from("<4I", m, 8)
        sp = w4 & 0xffff
        status = struct.unpack_from("<I", m, 56)[0]   # struct Pokemon (include/pokemon.h:132-133): pp[4] at 52, u32 status at 56
        hp, mhp = struct.unpack_from("<HH", m, 62)
        out.append(dict(i=i, species=sp, hp=hp, mhp=mhp, status=status, moves=[w2 & 0x7ff, w3 & 0x7ff, (w3 >> 11) & 0x7ff, (w4 >> 16) & 0x7ff], pp=list(m[52:56])))
    return out


def eff(mv_type, def_types):
    e = 1.0
    for t in def_types:
        e *= TYPEJ[mv_type.replace("TYPE_", "")][t.replace("TYPE_", "")]
    return e


def mscore(mid, user_sp, foe_sp):
    nm = REV_M.get(mid)
    m = MOVJ.get(nm)
    if not m or not m.get("power"):
        return 0.0
    s = m["power"] * (m["accuracy"] or 100) / 100.0 * eff(m["type"], SPJ[REV_S[foe_sp]]["types"])
    if m["type"] in SPJ[REV_S[user_sp]]["types"]:
        s *= 1.5
    return s


def pm_goto(e, tgt):
    for _ in range(14):
        c = e.r8(PMSLOT)
        if c == tgt:
            e.cmd("frames 30")   # a press right after the cursor lands is ignored
            return True
        if (c >> 1) != (tgt >> 1):
            e.tap(KDOWN if (tgt >> 1) > (c >> 1) else KUP, 3, 8)
        else:
            e.tap(KRIGHT if (tgt & 1) else KLEFT, 3, 8)
    return e.r8(PMSLOT) == tgt


def forced_switch(e, foe_sp):
    party = decode_party(e)
    cur = e.r16(BPI)
    cands = [p for p in party if p["species"] and p["hp"] > 0 and p["i"] != cur]
    if not cands:
        e.tap(KA, 3, 10)
        return None
    best = max(cands, key=lambda p: max([mscore(m, p["species"], foe_sp) for m in p["moves"] if m] + [0]) * (0.5 + p["hp"] / max(1, p["mhp"])))
    e.cmd("frames 40")
    pm_goto(e, best["i"])
    e.tap(KA, 3, 15)
    e.tap(KA, 3, 30)
    e.cmd("frames 30")
    return best["i"]


def run_move(e, slot):
    set_bench_pref(e)
    e.tap(KA, 3, 6)
    e.cmd("frames 14")
    pick_slot(e, slot)
    e.tap(KA, 3, 4)
    e.cmd("frames 10")
    LAST["foe_move"] = struct.unpack("<4H", e.blob(A("gChosenMoveByBattler"), 8))[1]
    return finish_turn(e)


def pick_slot(e, slot):
    """the move menu is a vertical list of 4 rows (not 2x2): move the cursor by row."""
    for _ in range(4):
        cur = e.r8(MOVECUR)
        if cur == slot:
            return
        e.tap(KDOWN if slot > cur else KUP, 3, 6)


def set_bench_pref(e):
    """order of replacements the game's send-out will use after a faint this turn (answered inside the game, no menu)."""
    if LAST.get("pref_override"):
        e.set_pref(LAST["pref_override"])
        return
    party = decode_party(e)
    cur = e.r16(BPI)
    foe_sp = e.bmon(1)["species"]
    cands = [p for p in party if p["species"] and p["hp"] > 0 and p["i"] != cur]
    cands.sort(key=lambda p: -max([mscore(m, p["species"], foe_sp) for m in p["moves"] if m] + [0]) * (0.5 + p["hp"] / max(1, p["mhp"])))
    e.set_pref([p["species"] for p in cands])


def run_switch(e, tgt):
    """voluntary switch: the game's CHOOSEPOKEMON command is answered by HarnessChooseMon (src/harness.c), no party menu."""
    set_bench_pref(e)
    e.set_pick(tgt)
    cnt0 = e.pick_count()
    e.tap(KDOWN, 3, 6)
    e.tap(KA, 3, 6)
    e.cmd("frames 30")
    if e.pick_count() == cnt0:
        e.tap(KB, 3, 10)
        e.set_pick(0xFF)
        return None
    if e.last_pick() == 0xFE:      # CANT_SWITCH / ability prevents: the game cancelled, we are back at the prompt
        code, _ = e.advance(3000)
        return None
    return finish_turn(e)


def finish_turn(e, depth=0):
    """advance to next prompt, handling forced switches. returns (code, frames)"""
    tot = 0
    for _ in range(8):
        code, f = e.advance(5000)
        tot += f
        if code == 2:
            foe = e.bmon(1)["species"]
            if forced_switch(e, foe) is None:
                return 1, tot
            e.cmd("frames 10")
            continue
        return code, tot
    return 4, tot


def totals(e):
    mine = decode_party(e)
    foe = decode_party(e, ENEMY)
    return mine, foe


def evaluate(base, mine, foe, code, e):
    bm, bf = base
    fmax = sum(p["mhp"] for p in bf) or 1
    omax = sum(p["mhp"] for p in bm) or 1
    dF = (sum(p["hp"] for p in bf) - sum(p["hp"] for p in foe)) / fmax
    dO = (sum(p["hp"] for p in bm) - sum(p["hp"] for p in mine)) / omax
    kF = sum(1 for p in bf if p["species"] and p["hp"] > 0) - sum(1 for p in foe if p["species"] and p["hp"] > 0)
    kO = sum(1 for p in bm if p["species"] and p["hp"] > 0) - sum(1 for p in mine if p["species"] and p["hp"] > 0)
    s = dF - dO + 0.15 * kF - 0.15 * kO
    if code != 1:
        raw0 = e.blob(BMONS, 0x68)
        raw1 = e.blob(BMONS + 0x68, 0x68)
        st0 = [x - 6 if x < 128 else x - 256 - 6 for x in raw0[0x3C + 1:0x3C + 6]]
        st1 = [x - 6 if x < 128 else x - 256 - 6 for x in raw1[0x3C + 1:0x3C + 6]]
        s += 0.03 * sum(st0) - 0.03 * sum(st1)
        s += 0.06 * (1 if struct.unpack_from("<I", raw1, 8)[0] else 0)
    if code == 1:
        out = e.r8(OUTCOME)
        s += 5 if out == 1 else -5
    return s


def decide(e, K, rng, stats):
    e.cmd("save 0")
    base = totals(e)
    me = e.bmon(0)
    cur = e.r16(BPI)
    opts = [("m", k) for k in range(4) if me["moves"][k] and me["pp"][k] > 0]
    if not os.environ.get("NOSW"):
        opts += [("s", p["i"]) for p in base[0] if p["species"] and p["hp"] > 0 and p["i"] != cur]
    results = []
    for o in opts:
        tot = 0.0
        n = 0
        legal = True
        for k in range(K):
            e.cmd("load 0")
            e.cmd("w32 %x %x" % (RNG, rng.getrandbits(32) | 1))
            stats["sims"] += 1
            r = run_move(e, o[1]) if o[0] == "m" else run_switch(e, o[1])
            if r is None:
                legal = False
                break
            code, _ = r
            if code == 3 and o[0] == "m":   # rejected (choice lock / disabled / no pp)
                legal = False
                break
            mine, foe = totals(e)
            tot += evaluate(base, mine, foe, code, e)
            n += 1
        if legal and n:
            results.append((tot / n, o))
    e.cmd("load 0")
    if not results:
        return ("m", 0), []
    results.sort(key=lambda x: -x[0])
    return results[0][1], results


def play(fight, seed, K=4, level=None, verbose=False):
    rng = random.Random(seed ^ 0x9e3779b9)
    e = Eng()
    stats = dict(sims=0, decisions=0, dec_time=0.0)
    t0 = time.perf_counter()
    code, f, tm = start_fight(e, fight, seed, level)
    turns = 0
    log = []
    while True:
        if time.perf_counter() - t0 > 600:
            res = "timeout"
            break
        if code == 1:
            res = "win" if e.r8(OUTCOME) == 1 else ("loss" if e.r8(OUTCOME) == 2 else "other%d" % e.r8(OUTCOME))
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
            e.cmd("savefile hang_%d.state" % seed)
            res = "hang"
            break
        td = time.perf_counter()
        opt, results = decide(e, K, rng, stats)
        stats["decisions"] += 1
        stats["dec_time"] += time.perf_counter() - td
        r = run_move(e, opt[1]) if opt[0] == "m" else run_switch(e, opt[1])
        if r is None or (r[0] == 3):
            # chosen option failed for real: fall back to first move that works
            e.tap(KB, 3, 10)
            r = None
            for k in range(4):
                e.cmd("frames 10")
                rr = run_move(e, k)
                if rr is not None and rr[0] != 3:
                    r = rr
                    break
                e.tap(KB, 3, 10)
            if r is None:
                code = 4
                continue
        code = r[0]
        turns += 1
        if verbose:
            print("turn", turns, opt, [round(x[0], 2) for x in results[:3]])
    wall = time.perf_counter() - t0
    mine, foe = totals(e)
    out = dict(seed=seed, trainer=fight["trainer"], kind=fight["kind"], result=res, turns=turns, wall=round(wall, 2), decisions=stats["decisions"],
               sims=stats["sims"], ms_per_decision=round(1000 * stats["dec_time"] / max(1, stats["decisions"]), 1),
               our_hp=[p["hp"] for p in mine if p["species"]], foe_hp=[p["hp"] for p in foe if p["species"]])
    e.close()
    return out


if __name__ == "__main__":
    fi = int(sys.argv[1])
    seed = int(sys.argv[2])
    K = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    print(json.dumps(play(FIGHTS[fi], seed, K, verbose=True)))
