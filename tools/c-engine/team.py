import re, json, sys
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from drive import *

SRC = S + "/prev/eliteredux-source/include/"
D = REPO + "/data/v2.65beta/"

BUF = 0x0203FC00
START_MODE = "sync"
GIVE = 0x081f893c
SETMON = 0x081a992c
GETMON = 0x081a96ec      # BL target used for MON_DATA_MOVE1+i reads in CalculateMonStatsMaster (0x81a8a3c)
CALCSTATS = 0x081a88b0   # CalculateMonStatsMaster(mon, restorePP, isEnemy)
PARTY = 0x02039908
PCOUNT = 0x02039905
MONSZ = 76
SB2 = 0x03003410         # gSaveBlock2Ptr


def consts(path, prefix):
    d = {}
    for l in open(path):
        m = re.match(r"#define (%s\w+) (\d+)\s*(//.*)?$" % prefix, l.strip())
        if m:
            d[m.group(1)] = int(m.group(2))
    return d


SPECIES = consts(SRC + "generated/constants/species.h", "SPECIES_")
MOVES = consts(SRC + "generated/constants/moves.h", "MOVE_")
ITEMS = consts(SRC + "generated/constants/items.h", "ITEM_")
NATURES = consts(SRC + "constants/pokemon.h", "NATURE_")
SPJ = {s["id"]: s for s in json.load(open(D + "species.json"))}
TRAINERS = json.load(open(D + "trainers.json"))
NATJ = json.load(open(D + "natures.json"))["natureStatTable"]

F = dict(SPECIES=11, ITEM=12, MOVE1=13, PP1=17, EVHP=26, EVATK=27, EVDEF=28, EVSPE=29, EVSPA=30, EVSPD=31,
         ABNUM=46, LEVEL=56, HP=57, MAXHP=58, ATK=59, DEF=60, SPE=61, SPA=62, SPD=63, NATURE=84)


def sb2_ptr(h):
    return h.r32(SB2)


def set_difficulty(h, d):
    p = sb2_ptr(h) + 0xC89
    b = h.r8(p)
    h.cmd("w8 %x %x" % (p, (b & 0x0F) | (d << 4)))


def set_evs_enabled(h, on):
    p = sb2_ptr(h) + 0xC8C
    b = h.r8(p)
    h.cmd("w8 %x %x" % (p, (b | 4) if on else (b & ~4)))


def setd(h, mon, field, val, size):
    h.cmd("w%d %x %x" % (size * 8, BUF, val))
    h.cmd("call %x %x %x %x" % (SETMON, mon, field, BUF))


def getd(h, mon, field):
    o = h.cmd("call %x %x %x 0" % (GETMON, mon, field))
    return int(re.search(r"r0=([0-9a-f]+)", o[0]).group(1), 16)


def mon_addr(i):
    return PARTY + i * MONSZ


def build_mon(h, i, sp):
    """sp: dict from trainers.json party entry plus 'level'."""
    species = SPECIES[sp["species"]]
    item = ITEMS[sp["item"]] if sp.get("item") else 0
    h.cmd("call %x %x %x %x 0" % (GIVE, species, sp["level"], 0))
    m = mon_addr(i)
    for k, mv in enumerate(sp["moves"]):
        setd(h, m, F["MOVE1"] + k, MOVES[mv], 2)
    for k in range(len(sp["moves"]), 4):
        setd(h, m, F["MOVE1"] + k, 0, 2)
    setd(h, m, F["NATURE"], NATURES[sp["nature"]], 1)
    ev = sp["evs"]
    for key, fld in (("hp", "EVHP"), ("atk", "EVATK"), ("def", "EVDEF"), ("spe", "EVSPE"), ("spatk", "EVSPA"), ("spdef", "EVSPD")):
        if ev[key]:
            setd(h, m, F[fld], ev[key], 1)
    abl = SPJ[sp["species"]]["abilities"]
    slot = abl.index(sp["ability"]) if sp["ability"] in abl else 0
    setd(h, m, F["ABNUM"], slot, 1)
    setd(h, m, F["ITEM"], item, 2)
    h.cmd("call %x %x 1 0 0" % (CALCSTATS, m))
    # full HP after recompute
    mh = getd(h, m, F["MAXHP"])
    setd(h, m, F["HP"], mh, 2)
    return slot


def readback(h, i):
    m = mon_addr(i)
    g = lambda k: getd(h, m, F[k])
    return dict(species=g("SPECIES"), level=g("LEVEL"), moves=[getd(h, m, F["MOVE1"] + k) for k in range(4)],
                pp=[getd(h, m, F["PP1"] + k) for k in range(4)], nature=g("NATURE"),
                evs=[g(k) for k in ("EVHP", "EVATK", "EVDEF", "EVSPE", "EVSPA", "EVSPD")], abilityNum=g("ABNUM"), item=g("ITEM"),
                hp=g("HP"), maxhp=g("MAXHP"), atk=g("ATK"), dfn=g("DEF"), spe=g("SPE"), spa=g("SPA"), spd=g("SPD"))


def expected(sp):
    b = SPJ[sp["species"]]["baseStats"]
    L = sp["level"]
    ev = sp["evs"]
    nat = NATJ[sp["nature"]]

    def st(base, e, key):
        n = (2 * base + 31 + e // 4) * L // 100 + 5
        mod = nat[key]
        return n * 110 // 100 if mod > 0 else (n * 90 // 100 if mod < 0 else n)
    hp = (2 * b["hp"] + 31 + ev["hp"] // 4) * L // 100 + L + 10
    return dict(maxhp=hp, atk=st(b["atk"], ev["atk"], "ATK"), dfn=st(b["def"], ev["def"], "DEF"), spe=st(b["spe"], ev["spe"], "SPEED"),
                spa=st(b["spatk"], ev["spatk"], "SPATK"), spd=st(b["spdef"], ev["spdef"], "SPDEF"))


def start_battle(h, trainer):
    h.cmd("w32 0201c3f4 8")
    h.cmd("w16 0201cbce %x" % trainer)
    h.cmd("w32 03003428 0818484d")
    if START_MODE == "sync":
        h.cmd("sync")
        h.cmd("w32 03003424 080892bd")
        h.cmd("w8 03003858 0")
    else:
        h.cmd("call 08168b10 080892bd 0 0 0")


def prep(h):
    h.cmd("loadfile prev/st_room.state")
    h.cmd("frames 5")
    h.cmd("w8 %x 0" % PCOUNT)
    for i in range(6):
        h.cmd("call 081a7508 %x 0 0 0" % mon_addr(i))  # ZeroMonData
