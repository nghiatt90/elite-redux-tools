import json, re, struct, subprocess, sys, time, random
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO, SYMS_MAP
import team as T          # constants tables only (SPECIES, MOVES, ITEMS, NATURES, TRAINERS, SPJ)
from build2 import FIGHTS, ordered_team, slot_of, MOVJ, TYPEJ, TRAINER_ID, ABIL

S = ER_HOME
ROM = S + "/built_patched/pokeemerald_modern.gba"
SYM = json.load(open(SYMS_MAP))


def A(n):
    return int(SYM[n], 16)


def A_opt(n):
    """Like A(), but None when the symbol is missing (e.g. a ROM built before the symbol existed)."""
    return A(n) if n in SYM else None


GMAIN = A("gMain")
CB2 = GMAIN + 4
CTRL = A("gBattlerControllerFuncs")
MAINF = A("gBattleMainFunc")
OUTCOME = A("gBattleOutcome")
MOVECUR = A("gMoveSelectionCursor")
BMONS = A("gBattleMons")
RNG = A("gRngValue")
BPI = A("gBattlerPartyIndexes")
PARTY = A("gPlayerParty")
ENEMY = A("gEnemyParty")
PMSLOT = A("gPartyMenu") + 9
HARN = A("gHarness")
HPICK = A("gHarnessPick")
HCARRY = A_opt("gHarnessCarry")  # optional: a ROM built before the carry struct lacks this symbol
HSCRIPT = A_opt("gHarnessScript")  # optional: a ROM built before the script struct lacks this symbol
ACTION_FN = A("HandleInputChooseActionPlayer") | 1
MOVE_FN = A("HandleInputChooseMove") | 1
TURNSEL_FN = A("HandleTurnActionSelectionState") | 1
BM_CB2 = A("BattleMainCB2") | 1
INIT_CB2 = A("CB2_InitBattle") | 1
OVERWORLD = A("CB2_Overworld") | 1
PM_CB2 = A("CB2_UpdatePartyMenu") | 1
MONSZ = 76
KA, KB, KRIGHT, KLEFT, KUP, KDOWN = 1, 2, 0x10, 0x20, 0x40, 0x80
REV_S = {v: k for k, v in T.SPECIES.items()}
REV_M = {v: k for k, v in T.MOVES.items()}


class Eng:
    def __init__(self):
        self.p = subprocess.Popen([S + "/" + os.environ.get("ER_HARNESS", "harness2"), ROM], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self.cmd("cfg %x %x %x %x %x %x %x %x %x %x" % (CTRL, ACTION_FN, MAINF, TURNSEL_FN, CB2, BM_CB2, INIT_CB2, OUTCOME, MOVE_FN, PM_CB2))
        self.nsim = 0

    def cmd(self, line):
        self.p.stdin.write(line + "\necho @@\n")
        self.p.stdin.flush()
        out = []
        while True:
            l = self.p.stdout.readline()
            if l.strip() == "@@":
                return out
            if l == "":
                raise RuntimeError("harness died")
            out.append(l.rstrip())

    def r32(self, a):
        return int(self.cmd("r32 %x" % a)[0].split(": ")[1], 16)

    def r16(self, a):
        return int(self.cmd("r16 %x" % a)[0].split(": ")[1], 16)

    def r8(self, a):
        return int(self.cmd("r8 %x" % a)[0].split(": ")[1], 16)

    def blob(self, a, n):
        return bytes.fromhex(self.cmd("rblob %x %d" % (a, n))[0])

    def close(self):
        try:
            self.p.stdin.write("quit\n")
            self.p.stdin.flush()
            self.p.wait(timeout=5)
        except Exception:
            self.p.kill()

    def advance(self, maxf=4000):
        o = self.cmd("advance %d" % maxf)[0].split()
        return int(o[1]), int(o[2])

    def init_pick(self):
        # gHarnessPick: pickSlot=0xFF, autoPick=1, lastPicked, pad, pref[6], pickCount
        self.cmd("wblob %x %s" % (HPICK, "ff010000" + "00" * 12 + "00000000"))

    def set_pick(self, slot):
        self.cmd("w8 %x %x" % (HPICK, slot))

    def set_pref(self, species_ids):
        ids = (list(species_ids) + [0] * 6)[:6]
        self.cmd("wblob %x %s" % (HPICK + 4, "".join(struct.pack("<H", x).hex() for x in ids)))

    def pick_count(self):
        return self.r32(HPICK + 16)

    def last_pick(self):
        return self.r8(HPICK + 2)

    def tap(self, keys, hold=3, rel=8):
        self.cmd("tap %x %d %d" % (keys, hold, rel))

    # ---- state
    def party(self, base=PARTY):
        b = self.blob(base, 6 * MONSZ)
        out = []
        for i in range(6):
            m = b[i * MONSZ:(i + 1) * MONSZ]
            sp = struct.unpack_from("<H", m, 16)[0]
            hp, mhp = struct.unpack_from("<HH", m, 62)
            out.append((sp, hp, mhp))
        return out

    def bmon(self, bt):
        d = self.blob(BMONS + bt * 0x68, 0x68)
        u16 = lambda o: struct.unpack_from("<H", d, o)[0]
        return dict(species=u16(0x14), stats=[u16(0x16 + 2 * k) for k in range(5)], moves=[u16(0x20 + 2 * k) for k in range(4)],
                    abilities=[u16(0x28 + 2 * k) for k in range(4)], extra=[u16(0x30 + 2 * k) for k in range(3)], hp=u16(0x36), maxhp=u16(0x38),
                    item=u16(0x3A), pp=list(d[0x47:0x4B]), level=d[0x4B])


def pack_team(tm, level, trainer, difficulty, seed):
    mons = b""
    for sp in tm:
        mv = [T.MOVES[x] for x in sp["moves"]] + [0] * (4 - len(sp["moves"]))
        ev = sp["evs"]
        mons += struct.pack("<H4HHBB6BBB", T.SPECIES[sp["species"]], *mv, T.ITEMS[sp["item"]], T.NATURES[sp["nature"]], slot_of(sp),
                            ev.get("hp", 0), ev.get("atk", 0), ev.get("def", 0), ev.get("spe", 0), ev.get("spatk", 0), ev.get("spdef", 0), level, 1 if sp.get("ironPill") else 0) + b"\0\0"  # C struct stride is 24 (nm -S gHarness = 0xa0)
    mons += b"\0" * (24 * (6 - len(tm)))
    head = struct.pack("<IHBBII", 0, trainer, difficulty, len(tm), seed, 0)
    return head + mons


def pack_carry(hp, status):
    """struct HarnessCarry: u32 enabled, u32 status[6], u16 hp[6] (40 bytes); shorter parties pad with 0."""
    hp = list(hp) + [0] * (6 - len(hp))
    status = list(status) + [0] * (6 - len(status))
    assert len(hp) == 6 and len(status) == 6
    return struct.pack("<I6I6H", 1, *status, *hp)


def write_carry(e, hp, status):
    if HCARRY is None:
        raise RuntimeError("gHarnessCarry missing: rebuild the ROM (tools/c-engine/README.md)")
    e.cmd("wblob %x %s" % (HCARRY, pack_carry(hp, status).hex()))


def pack_script(battle_type, field_effect_type, field_id, battle_event, inverse):
    """struct HarnessScript: u32 enabled, u32 battleType, u16 fieldEffectType, u16 fieldId, u16 battleEvent, u8 inverse, u8 pad (16 bytes)."""
    return struct.pack("<IIHHHBB", 1, battle_type, field_effect_type, field_id, battle_event, inverse, 0)


def write_script(e, battle_type, field_effect_type, field_id, battle_event, inverse):
    if HSCRIPT is None:
        raise RuntimeError("gHarnessScript missing: rebuild the ROM (tools/c-engine/README.md)")
    e.cmd("wblob %x %s" % (HSCRIPT, pack_script(battle_type, field_effect_type, field_id, battle_event, inverse).hex()))


def reset_script(e):
    if HSCRIPT is None:
        raise RuntimeError("gHarnessScript missing: rebuild the ROM (tools/c-engine/README.md)")
    e.cmd("wblob %x %s" % (HSCRIPT, "00" * 16))


MAX_BATTLE_EVENTS = 16


def pack_events(events):
    """Pack battle events into struct BattleEvent[16]: id u8, data0/data1 packed into byte 1, 2 pad bytes."""
    assert len(events) <= MAX_BATTLE_EVENTS, "at most %d battle events (got %d)" % (MAX_BATTLE_EVENTS, len(events))
    from snap import BEV
    ids = {name: i for i, name in BEV.items()}
    out = bytearray()
    for ev in events:
        name = ev["event"]
        if name not in ids:
            raise ValueError("unknown battle event %r" % name)
        data0 = int(ev.get("data0") or 0) & 0xF
        data1 = int(ev.get("data1") or 0) & 0xF
        out += struct.pack("<BBxx", ids[name], data0 | (data1 << 4))
    return bytes(out)


def write_events(e, events):
    """Write gBattleEvents and gNbBattleEvents directly into game memory."""
    blob = pack_events(events)
    if blob:
        e.cmd("wblob %x %s" % (A("gBattleEvents"), blob.hex()))
    e.cmd("w8 %x %x" % (A("gNbBattleEvents"), len(events)))


import os
LEVEL = int(os.environ.get("ER_LEVEL", "100"))


def start_fight(e, fight, seed, level=None, difficulty=2, events=None):
    level = LEVEL if level is None else level
    tm = ordered_team(fight)
    e.cmd("loadfile " + S + "/built_patched/boot.state")
    e.init_pick()
    blob = pack_team(tm, level, TRAINER_ID[fight["trainer"]], difficulty, seed)
    e.cmd("wblob %x %s" % (HARN, blob.hex()))
    if events is not None:
        write_events(e, events)
    e.cmd("w32 %x 1" % HARN)
    code, f = e.advance(6000)
    return code, f, tm
