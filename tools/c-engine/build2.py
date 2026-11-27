import re, json, struct, sys
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from run2 import *
import team

FIGHTS = json.load(open(REPO + "/docs/battle-sim/role-policy-test-fights.json"))["fights"]
MOVJ = {m["id"]: m for m in json.load(open(D + "moves.json"))}
TYPEJ = json.load(open(D + "types.json"))
TRAINER_ID = {t["id"]: i + 1 for i, t in enumerate(TRAINERS)}
ABIL = consts(SRC + "generated/constants/abilities.h", "ABILITY_")


def ordered_team(fight):
    t = fight["team"]
    lead = fight["lead"]
    return [t[lead]] + [m for i, m in enumerate(t) if i != lead]


def stats_for(sp, level):
    b = SPJ[sp["species"]]["baseStats"]
    ev = {k: sp["evs"].get(k, 0) for k in ("hp", "atk", "def", "spatk", "spdef", "spe")}
    nat = NATJ[sp["nature"]]

    def st(base, e, key):
        n = (2 * base + 31 + e // 4) * level // 100 + 5
        m = nat[key]
        return n * 110 // 100 if m > 0 else (n * 90 // 100 if m < 0 else n)
    hp = (2 * b["hp"] + 31 + ev["hp"] // 4) * level // 100 + level + 10
    return dict(hp=hp, atk=st(b["atk"], ev["atk"], "ATK"), dfn=st(b["def"], ev["def"], "DEF"), spe=st(b["spe"], ev["spe"], "SPEED"),
                spa=st(b["spatk"], ev["spatk"], "SPATK"), spd=st(b["spdef"], ev["spdef"], "SPDEF")), ev


def slot_of(sp):
    ab = SPJ[sp["species"]]["abilities"]
    return ab.index(sp["ability"]) if sp["ability"] in ab else None


def give(h, species, level):
    h.cmd("call %x %x %x 0 0" % (GIVE, SPECIES[species], level))


def patch(h, i, sp, level):
    """Direct field writes into the Pokemon struct (offsets decoded against a setter-built mon: see look3.py)."""
    m = mon_addr(i)
    mv = [MOVES[x] for x in sp["moves"]] + [0] * (4 - len(sp["moves"]))
    w2 = h.r32(m + 8)
    w3 = h.r32(m + 12)
    w4 = h.r32(m + 16)
    w5 = h.r32(m + 20)
    h.cmd("w32 %x %x" % (m + 8, (w2 & ~0x7ff) | mv[0]))
    h.cmd("w32 %x %x" % (m + 12, (w3 & ~0x3fffff) | mv[1] | (mv[2] << 11)))
    h.cmd("w32 %x %x" % (m + 16, (w4 & ~(0x7ff << 16)) | (mv[3] << 16)))
    item = ITEMS[sp["item"]] if sp.get("item") else 0
    nature = NATURES[sp["nature"]]
    slot = slot_of(sp)
    h.cmd("w32 %x %x" % (m + 20, ((w5 & 0x3fff8000) | item | (nature << 10) | (slot << 30))))
    st, ev = stats_for(sp, level)
    for k, key in enumerate(("hp", "atk", "def", "spe", "spatk", "spdef")):
        h.cmd("w8 %x %x" % (m + 24 + k, ev[key]))
    for k in range(4):
        pp = MOVJ[sp["moves"][k]]["pp"] if k < len(sp["moves"]) else 0
        h.cmd("w8 %x %x" % (m + 52 + k, pp))
    h.cmd("w16 %x %x" % (m + 62, st["hp"]))
    h.cmd("w16 %x %x" % (m + 64, st["hp"]))
    for off, key in ((66, "atk"), (68, "dfn"), (70, "spe"), (72, "spa"), (74, "spd")):
        h.cmd("w16 %x %x" % (m + off, st[key]))


def build_team(h, tm, level):
    h.cmd("w8 %x 0" % PCOUNT)
    for sp in tm:
        pass
    for i, sp in enumerate(tm):
        give(h, sp["species"], level)
    for i, sp in enumerate(tm):
        patch(h, i, sp, level)


def verify(h, tm, level):
    out = []
    for i, sp in enumerate(tm):
        rb = readback(h, i)
        st, ev = stats_for(sp, level)
        bad = []
        if rb["species"] != SPECIES[sp["species"]]: bad.append("species")
        if rb["level"] != level: bad.append("level")
        if rb["moves"] != [MOVES[x] for x in sp["moves"]]: bad.append("moves")
        if rb["nature"] != NATURES[sp["nature"]]: bad.append("nature")
        if rb["item"] != ITEMS[sp["item"]]: bad.append("item")
        if rb["abilityNum"] != slot_of(sp): bad.append("abilityNum")
        if rb["evs"] != [ev[k] for k in ("hp", "atk", "def", "spe", "spatk", "spdef")]: bad.append("evs")
        if rb["pp"] != [MOVJ[x]["pp"] for x in sp["moves"]]: bad.append("pp")
        for a, b in (("maxhp", "hp"), ("hp", "hp"), ("atk", "atk"), ("dfn", "dfn"), ("spe", "spe"), ("spa", "spa"), ("spd", "spd")):
            if rb[a] != st[b]: bad.append(a)
        out.append((i, sp["species"], "OK" if not bad else bad, rb["maxhp"], rb["atk"], rb["spe"], rb["abilityNum"]))
    return out
