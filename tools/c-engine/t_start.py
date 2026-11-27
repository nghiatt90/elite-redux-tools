import sys, time
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from eng import *
from build2 import stats_for

fi = int(sys.argv[1]) if len(sys.argv) > 1 else 0
N = int(sys.argv[2]) if len(sys.argv) > 2 else 20
fx = FIGHTS[fi]
tm = ordered_team(fx)
ok = 0
t0 = time.time()
for k in range(N):
    e = Eng()
    seed = random.Random(k).getrandbits(32) or 1
    code, f, _ = start_fight(e, fx, seed)
    pb = e.blob(PARTY, 6 * MONSZ)
    bad = []
    for i, sp in enumerate(tm):
        m = pb[i * MONSZ:(i + 1) * MONSZ]
        w2, w3, w4, w5 = struct.unpack_from("<4I", m, 8)
        got = dict(species=w4 & 0xffff, moves=[w2 & 0x7ff, w3 & 0x7ff, (w3 >> 11) & 0x7ff, (w4 >> 16) & 0x7ff], item=w5 & 0x3ff, nature=(w5 >> 10) & 31, ab=w5 >> 30,
                   ev=list(m[24:30]), level=m[60], pp=list(m[52:56]))
        hp, mhp, atk, dfn, spe, spa, spd = struct.unpack_from("<7H", m, 62)
        st, ev = stats_for(sp, LEVEL)
        exp_ev = [ev[x] for x in ("hp", "atk", "def", "spe", "spatk", "spdef")]
        if got["species"] != T.SPECIES[sp["species"]]: bad.append((i, "species"))
        if got["moves"] != [T.MOVES[x] for x in sp["moves"]]: bad.append((i, "moves"))
        if got["item"] != T.ITEMS[sp["item"]]: bad.append((i, "item"))
        if got["nature"] != T.NATURES[sp["nature"]]: bad.append((i, "nature"))
        if got["ab"] != slot_of(sp): bad.append((i, "abilityNum"))
        if got["ev"] != exp_ev: bad.append((i, "ev"))
        if got["level"] != LEVEL: bad.append((i, "level"))
        if [mhp, atk, dfn, spe, spa, spd] != [st["hp"], st["atk"], st["dfn"], st["spe"], st["spa"], st["spd"]] or (hp != mhp and i != 0): bad.append((i, "stats", [mhp, atk, dfn, spe, spa, spd], st))
    eb = e.party(ENEMY)
    enemy = [REV_S[s] for s, h, m in eb if s]
    jelite = [m["species"] for m in T.TRAINERS[TRAINER_ID[fx["trainer"]] - 1]["parties"]["elite"]]
    if enemy != jelite: bad.append(("enemy", enemy, jelite))
    b0 = e.bmon(0)
    if b0["species"] != T.SPECIES[tm[0]["species"]]: bad.append(("bmon0",))
    good = code == 0 and not bad
    ok += good
    if k < 3 or not good:
        print("run", k, "seed", hex(seed), "code", code, "frames", f, "bad", bad[:3])
    e.close()
print("started+verified OK: %d/%d" % (ok, N), "wall %.1fs" % (time.time() - t0))
